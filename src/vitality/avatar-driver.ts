import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import type { Avatar } from '../studio/avatars.ts'
import type { DeskAnchor, DeskPose, PoseStats } from '../workpose.ts'
import { resetClaudeBakedSkirt } from '../claude-pose.ts'
import { CLIP_MAP, SEATED_OVERLAY_ROLES, applyPoseToBones, sampleClipPose } from './motion.ts'
import type { VitalitySnapshot } from './director.ts'

/**
 * Bridges VitalityDirector snapshots onto a live Avatar + DeskPose solver.
 *
 * Frame pipeline:
 *  1. `avatar.update` advances expressions (blink) and VRM spring bones.
 *  2. Evaluate standing VRMA pose (if needed) on clean rest restored normalized
 *     bones with ankle-height floor alignment, and evaluate seated desk pose
 *     (if needed) via `pose.apply`. Blend normalized bone quaternions by
 *     `standWeight` and blend root Y while director owns horizontal XZ and yaw.
 *  3. Apply seated upper-body overlays and procedural wrist wave oscillation,
 *     plus short crossfades when standing clip id switches.
 *  4. Sync normalized -> raw once so GPU skinning matches final blended pose.
 */

const HUMANOID_ROLES: readonly VRMHumanBoneName[] = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'rightShoulder',
  'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
  'leftHand', 'rightHand',
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
  'leftFoot', 'rightFoot',
]

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

export type VitalityApplyInput = {
  avatar: Avatar
  pose: DeskPose
  anchor: DeskAnchor
  snapshot: VitalitySnapshot
  time: number
  dt: number
  physics?: boolean
}

export type VitalityApplyResult = {
  stats: PoseStats
  measuredSeatRoot: { x: number; z: number } | null
}

export class VitalityAvatarDriver {
  private capturedAvatar: Avatar | null = null
  private readonly restLocal = new Map<T.Object3D, { pos: T.Vector3; quat: T.Quaternion }>()
  private readonly nodes: T.Object3D[] = []
  private readonly standPoseMap = new Map<string, T.Quaternion>()
  private readonly overlayMap = new Map<string, T.Quaternion>()
  private readonly deskQuats = new Map<T.Object3D, T.Quaternion>()
  private readonly standQuats = new Map<T.Object3D, T.Quaternion>()
  private standRootPos = new T.Vector3()
  private standBaseRootY: number | null = null
  private standRestAnkleY = 0
  private lastStandClipId = ''
  private crossT = 1
  private crossDur = 0.32
  private readonly crossFromQuats = new Map<T.Object3D, T.Quaternion>()

  private captureRest(av: Avatar): void {
    if (this.capturedAvatar === av) return
    this.capturedAvatar = av
    this.restLocal.clear()
    this.nodes.length = 0
    for (const role of HUMANOID_ROLES) {
      const node = av.humanBone ? av.humanBone(role) : null
      if (node && !this.restLocal.has(node)) {
        this.restLocal.set(node, { pos: node.position.clone(), quat: node.quaternion.clone() })
        this.nodes.push(node)
      }
    }
    // Include finger roles present on richer VRMs so crossfades restore them too
    const prefixes = ['leftThumb', 'leftIndex', 'leftMiddle', 'leftRing', 'leftLittle',
      'rightThumb', 'rightIndex', 'rightMiddle', 'rightRing', 'rightLittle']
    for (const pre of prefixes) {
      for (const suf of ['Proximal', 'Intermediate', 'Distal']) {
        const node = av.humanBone ? av.humanBone((pre + suf) as VRMHumanBoneName) : null
        if (node && !this.restLocal.has(node)) {
          this.restLocal.set(node, { pos: node.position.clone(), quat: node.quaternion.clone() })
          this.nodes.push(node)
        }
      }
    }
    this.standBaseRootY = null
    this.lastStandClipId = ''
    this.crossT = 1
  }

  private restoreRestPose(): void {
    for (const [node, rp] of this.restLocal.entries()) {
      node.position.copy(rp.pos)
      node.quaternion.copy(rp.quat)
    }
  }

  private sync(av: Avatar): void {
    if (av.syncBones) av.syncBones()
    else av.root.updateMatrixWorld(true)
  }

  private minAnkleWorldY(humanBone: (r: VRMHumanBoneName) => T.Object3D | null): number {
    const al = humanBone('leftFoot')?.getWorldPosition(new T.Vector3()).y ?? 0
    const ar = humanBone('rightFoot')?.getWorldPosition(new T.Vector3()).y ?? 0
    return Math.min(al, ar)
  }

  private ensureStandingCalibration(av: Avatar, anchor: DeskAnchor, humanBone: (r: VRMHumanBoneName) => T.Object3D | null): void {
    if (this.standBaseRootY !== null) return
    const root = av.root
    // av.update('idle') places root at standingBaseY where soles rest on world y=0 by openVRM's construction
    av.update(0, 'idle', 'neutral', false, 0)
    this.restoreRestPose()
    resetClaudeBakedSkirt(av.root)
    this.sync(av)
    // Record base root Y that aligns standing rest with floorY: shift by anchor.floorY
    root.position.y += anchor.floorY
    this.standBaseRootY = root.position.y
    this.standRestAnkleY = this.minAnkleWorldY(humanBone)
  }

  apply(input: VitalityApplyInput): VitalityApplyResult {
    const { avatar: av, pose, anchor, snapshot, time, dt } = input
    const physics = input.physics ?? true
    this.captureRest(av)
    const root = av.root
    root.rotation.order = 'YXZ'
    const humanBone = (r: VRMHumanBoneName) => av.humanBone ? av.humanBone(r) : null

    // Snapshot current displayed quats BEFORE av.update resets them for crossfades
    if (snapshot.standClipId !== this.lastStandClipId && snapshot.standWeight > 0.85) {
      this.crossFromQuats.clear()
      for (const node of this.nodes) this.crossFromQuats.set(node, node.quaternion.clone())
      this.crossT = 0
      this.crossDur = snapshot.mode === 'walk-out' || snapshot.mode === 'walk-back' ? 0.28 : 0.36
    }
    this.lastStandClipId = snapshot.standClipId

    // 1. Base avatar tick (blink, spring bones, normalized reset)
    const baseAction = snapshot.atDesk ? snapshot.deskMode : (snapshot.mode === 'walk-out' || snapshot.mode === 'walk-back' ? 'walk' : 'idle')
    av.update(time, baseAction, 'neutral', physics, dt)

    const sw = Math.max(0, Math.min(1, snapshot.standWeight))

    // 2a. Standing pose evaluation into standQuats + standRootPos
    this.standQuats.clear()
    if (sw > 0.0001) {
      this.ensureStandingCalibration(av, anchor, humanBone)
      const baseY = this.standBaseRootY ?? anchor.floorY
      root.position.set(snapshot.pos.x, baseY, snapshot.pos.z)
      root.rotation.set(0, snapshot.yaw, 0, 'YXZ')
      this.restoreRestPose()
      resetClaudeBakedSkirt(root)
      const clip = CLIP_MAP[snapshot.standClipId] ?? CLIP_MAP.idle
      sampleClipPose(clip, snapshot.standClipTime, this.standPoseMap, undefined, snapshot.standLoop)
      applyPoseToBones(this.standPoseMap, humanBone, 1)
      this.sync(av)
      // Keep ankles at calibrated rest ankle height (soles stay on floor without sinking)
      const minAnkle = this.minAnkleWorldY(humanBone)
      root.position.y = baseY + (this.standRestAnkleY - minAnkle)
      this.sync(av)
      for (const node of this.nodes) this.standQuats.set(node, node.quaternion.clone())
      this.standRootPos.copy(root.position)
    }

    // 2b. Desk pose evaluation into deskQuats + deskRootPos
    let stats: PoseStats | null = null
    let measuredSeatRoot: { x: number; z: number } | null = null
    const deskRootPos = new T.Vector3()
    this.deskQuats.clear()
    if (sw < 0.9999) {
      stats = pose.apply(time, snapshot.deskMode, anchor)
      this.sync(av)
      deskRootPos.copy(root.position)
      measuredSeatRoot = { x: deskRootPos.x, z: deskRootPos.z }
      for (const node of this.nodes) this.deskQuats.set(node, node.quaternion.clone())
    }

    // 2c. Blend standing vs seated normalized bone quats and root Y
    if (sw > 0.0001) {
      for (const node of this.nodes) {
        const sq = this.standQuats.get(node)
        const dq = this.deskQuats.get(node)
        if (sq) {
          if (sw >= 0.9999 || !dq) node.quaternion.copy(sq)
          else node.quaternion.slerpQuaternions(dq, sq, sw)
        } else if (dq) {
          node.quaternion.copy(dq)
        }
      }
      const rootY = sw >= 0.9999 ? this.standRootPos.y : deskRootPos.y + (this.standRootPos.y - deskRootPos.y) * sw
      root.position.set(snapshot.pos.x, rootY, snapshot.pos.z)
      root.rotation.set(0, snapshot.yaw, 0, 'YXZ')
    }

    // 3. Seated upper-body overlay (raise hand, think, cheer)
    if (sw === 0 && snapshot.deskOverlay && snapshot.deskOverlay.weight > 0.001) {
      const clip = CLIP_MAP[snapshot.deskOverlay.clipId]
      if (clip) {
        sampleClipPose(clip, snapshot.deskOverlay.time, this.overlayMap, SEATED_OVERLAY_ROLES, snapshot.deskOverlay.loop)
        applyPoseToBones(this.overlayMap, humanBone, snapshot.deskOverlay.weight)
      }
    }

    // 4. Procedural wrist wave oscillation on raised hand
    if (snapshot.waveAmp > 0.001) {
      const fwdAxis = new T.Vector3(Math.sin(snapshot.yaw), 0, Math.cos(snapshot.yaw)).normalize()
      const osc = Math.sin(time * 9.0) * snapshot.waveAmp
      const applyWorldRot = (node: T.Object3D | null, angle: number) => {
        if (!node || Math.abs(angle) < 1e-6 || !node.parent) return
        node.parent.updateWorldMatrix(true, false)
        const pq = node.parent.getWorldQuaternion(new T.Quaternion())
        const qd = new T.Quaternion().setFromAxisAngle(fwdAxis, angle)
        node.quaternion.premultiply(pq.clone().invert().multiply(qd).multiply(pq))
        node.updateMatrixWorld(true)
      }
      applyWorldRot(humanBone('rightLowerArm'), osc * 0.32)
      applyWorldRot(humanBone('rightHand'), osc)
    }

    // Standing clip-switch crossfade (bone quaternion blend from pre-change pose)
    const qTmp = new T.Quaternion()
    if (this.crossT < 1) {
      this.crossT = Math.min(1, this.crossT + dt / Math.max(0.05, this.crossDur))
      const w = smoothstep01(this.crossT)
      for (const [node, qFrom] of this.crossFromQuats.entries()) {
        qTmp.copy(node.quaternion)
        node.quaternion.slerpQuaternions(qFrom, qTmp, w)
      }
    }

    // 5. Final sync normalized -> raw for GPU skinning
    this.sync(av)
    root.updateMatrixWorld(true)

    const hasOverlay = !!(snapshot.deskOverlay && snapshot.deskOverlay.weight > 0.001) || snapshot.waveAmp > 0.001
    if (stats && sw === 0 && this.crossT >= 1 && !hasOverlay) {
      return { stats, measuredSeatRoot }
    }

    stats = computeStandingStats(av, humanBone, root, anchor, snapshot, stats)
    return { stats, measuredSeatRoot }
  }

  reset(): void {
    this.capturedAvatar = null
    this.lastStandClipId = ''
    this.crossT = 1
    this.standBaseRootY = null
  }
}

function computeStandingStats(
  av: Avatar,
  humanBone: (r: VRMHumanBoneName) => T.Object3D | null,
  root: T.Object3D,
  anchor: DeskAnchor,
  snapshot: VitalitySnapshot,
  deskStats: PoseStats | null,
): PoseStats {
  const wp = (r: VRMHumanBoneName) => {
    const n = humanBone(r) ?? (av.rawBone ? av.rawBone(r) : null)
    return n ? n.getWorldPosition(new T.Vector3()) : new T.Vector3()
  }
  const head = wp('head')
  const hq = humanBone('head')?.getWorldQuaternion(new T.Quaternion()) ?? new T.Quaternion()
  const faceForward = new T.Vector3(0, 0, 1).applyQuaternion(hq).normalize()
  const facePoint = head.clone().addScaledVector(faceForward, 0.1).add(new T.Vector3(0, 0.02, 0))
  const hipL = wp('leftUpperLeg'), hipR = wp('rightUpperLeg')
  const hipMid = deskStats && sw0(snapshot) ? deskStats.hipMid.clone() : (hipL.lengthSq() && hipR.lengthSq() ? hipL.clone().lerp(hipR, 0.5) : root.getWorldPosition(new T.Vector3()))
  const rwL = av.rawBone ? (av.rawBone('leftHand')?.getWorldPosition(new T.Vector3()) ?? wp('leftHand')) : wp('leftHand')
  const rwR = av.rawBone ? (av.rawBone('rightHand')?.getWorldPosition(new T.Vector3()) ?? wp('rightHand')) : wp('rightHand')
  const footL = humanBone('leftFoot')?.getWorldPosition(new T.Vector3()) ?? new T.Vector3()
  const footR = humanBone('rightFoot')?.getWorldPosition(new T.Vector3()) ?? new T.Vector3()
  const fwd = new T.Vector3(Math.sin(snapshot.yaw), 0, Math.cos(snapshot.yaw)).normalize()
  return {
    hipMid,
    head,
    wrist: { left: rwL, right: rwR },
    tip: { left: deskStats && sw0(snapshot) ? deskStats.tip.left : rwL.clone(), right: deskStats && sw0(snapshot) ? deskStats.tip.right : rwR.clone() },
    knee: { left: wp('leftLowerLeg'), right: wp('rightLowerLeg') },
    sole: deskStats ? { left: deskStats.sole.left.clone(), right: deskStats.sole.right.clone() } : { left: footL.setY(anchor.floorY), right: footR.setY(anchor.floorY) },
    elbow: { left: wp('leftLowerArm'), right: wp('rightLowerArm') },
    forward: fwd,
    faceForward,
    facePoint,
    ikErrorMax: deskStats?.ikErrorMax ?? 0,
    leanRad: 0,
  }
}

function sw0(s: VitalitySnapshot): boolean { return s.standWeight === 0 }
