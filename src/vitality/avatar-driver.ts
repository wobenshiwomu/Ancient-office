import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import type { Avatar } from '../studio/avatars.ts'
import type { DeskAnchor, DeskPose, PoseStats } from '../workpose.ts'
import { resetClaudeBakedSkirt } from '../claude-pose.ts'
import { CLIP_MAP, SEATED_OVERLAY_ROLES, applyPoseToBones, sampleClipPose } from './motion.ts'
import type { VitalitySnapshot } from './director.ts'
import type { BakedClip } from './clip-data.ts'

/**
 * Bridges VitalityDirector snapshots onto a live Avatar + DeskPose solver.
 *
 * Frame pipeline:
 *  1. Capture canonical rest pose ONCE from `avatar.resetRest()` (never from the
 *     live desk IK pose — otherwise seated leg bends become "rest" and lift the
 *     walking character off the floor by ~0.4 m).
 *  2. Evaluate standing VRMA pose on restored canonical rest and align the
 *     lowest shoe sole sample (foot + toe skinned vertices) to `anchor.floorY`.
 *  3. Blend standing vs seated normalized bone quaternions by `standWeight`,
 *     then apply seated overlays, wrist wave and short clip crossfades.
 *  4. Sync normalized -> raw once so GPU skinning matches the final pose.
 */

const HUMANOID_ROLES: readonly VRMHumanBoneName[] = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'rightShoulder',
  'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
  'leftHand', 'rightHand',
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
  'leftFoot', 'rightFoot', 'leftToes', 'rightToes',
]

const FINGER_ROLES: readonly VRMHumanBoneName[] = (() => {
  const out: VRMHumanBoneName[] = []
  const prefixes = ['leftThumb', 'leftIndex', 'leftMiddle', 'leftRing', 'leftLittle',
    'rightThumb', 'rightIndex', 'rightMiddle', 'rightRing', 'rightLittle']
  for (const pre of prefixes) {
    for (const suf of ['Metacarpal', 'Proximal', 'Intermediate', 'Distal']) {
      out.push((pre + suf) as VRMHumanBoneName)
    }
  }
  return out
})()

type SoleSample = { mesh: T.SkinnedMesh; index: number }

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) * 0.5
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
  private readonly standRootPos = new T.Vector3()
  private standBaseRootY: number | null = null
  private standRestAnkleY = 0
  private walkNaturalSpeed = 0.85
  private walkPhaseTime = 0
  private inWalkClip = false
  private lastSoleLeftY = 0
  private lastSoleRightY = 0
  private readonly lastSoleLeftXZ = new T.Vector2()
  private readonly lastSoleRightXZ = new T.Vector2()
  private leftSoleSamples: SoleSample[] = []
  private rightSoleSamples: SoleSample[] = []
  private lastStandClipId = ''
  private crossT = 1
  private crossDur = 0.32
  private readonly crossFromQuats = new Map<T.Object3D, T.Quaternion>()
  private readonly tmpV = new T.Vector3()
  private prevX: number | null = null
  private prevZ: number | null = null

  /** Measured natural ground speed (m/s at playbackRate=1) of the `walk` clip on this rig. */
  get measuredWalkNaturalSpeed(): number {
    return this.walkNaturalSpeed
  }

  private captureRest(av: Avatar): void {
    if (this.capturedAvatar === av) return
    this.capturedAvatar = av
    this.restLocal.clear()
    this.nodes.length = 0
    for (const role of [...HUMANOID_ROLES, ...FINGER_ROLES]) {
      const node = av.humanBone ? av.humanBone(role) : null
      if (node && !this.restLocal.has(node)) {
        this.restLocal.set(node, { pos: node.position.clone(), quat: node.quaternion.clone() })
        this.nodes.push(node)
      }
    }

    // Snapshot live pose, switch to canonical VRM rest pose to record restLocal,
    // then restore the caller's live pose so nothing visibly pops.
    const saved = this.nodes.map(node => ({ pos: node.position.clone(), quat: node.quaternion.clone() }))
    if (av.resetRest) av.resetRest()
    else if (av.update) av.update(0, 'idle', 'neutral', false, 0)
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i]
      this.restLocal.set(node, { pos: node.position.clone(), quat: node.quaternion.clone() })
    }
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].position.copy(saved[i].pos)
      this.nodes[i].quaternion.copy(saved[i].quat)
    }
    this.sync(av)
    this.collectSoleSamples(av)
    this.standBaseRootY = null
    this.lastStandClipId = ''
    this.crossT = 1
    this.inWalkClip = false
  }

  private collectSoleSamples(av: Avatar): void {
    this.leftSoleSamples = []
    this.rightSoleSamples = []
    const groups: { mesh: T.SkinnedMesh; leftIdx: Set<number>; rightIdx: Set<number> }[] = []
    av.root.traverse(obj => {
      const m = obj as T.SkinnedMesh
      if (!m.isSkinnedMesh || !m.skeleton || !m.geometry?.attributes?.skinIndex || !m.geometry?.attributes?.skinWeight) return
      const boneIndices = (names: VRMHumanBoneName[]) => {
        const set = new Set<number>()
        for (const n of names) {
          const rb = av.rawBone ? av.rawBone(n) : null
          if (rb) {
            const i = m.skeleton.bones.indexOf(rb as T.Bone)
            if (i >= 0) set.add(i)
          }
        }
        return set
      }
      const leftIdx = boneIndices(['leftFoot', 'leftToes'])
      const rightIdx = boneIndices(['rightFoot', 'rightToes'])
      if (leftIdx.size || rightIdx.size) groups.push({ mesh: m, leftIdx, rightIdx })
    })
    for (const g of groups) {
      const si = g.mesh.geometry.attributes.skinIndex
      const sw = g.mesh.geometry.attributes.skinWeight
      const l: number[] = [], r: number[] = []
      for (let v = 0; v < si.count; v++) {
        const i0 = si.getX(v), i1 = si.getY(v), i2 = si.getZ(v), i3 = si.getW(v)
        const w0 = sw.getX(v), w1 = sw.getY(v), w2 = sw.getZ(v), w3 = sw.getW(v)
        const lw = (g.leftIdx.has(i0) ? w0 : 0) + (g.leftIdx.has(i1) ? w1 : 0) + (g.leftIdx.has(i2) ? w2 : 0) + (g.leftIdx.has(i3) ? w3 : 0)
        const rw = (g.rightIdx.has(i0) ? w0 : 0) + (g.rightIdx.has(i1) ? w1 : 0) + (g.rightIdx.has(i2) ? w2 : 0) + (g.rightIdx.has(i3) ? w3 : 0)
        if (lw >= 0.45) l.push(v)
        if (rw >= 0.45) r.push(v)
      }
      if (l.length) {
        const stride = Math.max(1, Math.ceil(l.length / 420))
        for (let k = 0; k < l.length; k += stride) this.leftSoleSamples.push({ mesh: g.mesh, index: l[k] })
      }
      if (r.length) {
        const stride = Math.max(1, Math.ceil(r.length / 420))
        for (let k = 0; k < r.length; k += stride) this.rightSoleSamples.push({ mesh: g.mesh, index: r[k] })
      }
    }
  }

  /** Returns real sole minima (world Y and XZ) for left and right shoe. */
  private measureSole(humanBone: (r: VRMHumanBoneName) => T.Object3D | null): {
    leftY: number; rightY: number; leftX: number; leftZ: number; rightX: number; rightZ: number; hasSamples: boolean
  } {
    const measureGroup = (list: SoleSample[]) => {
      if (!list.length) return null
      let minY = Infinity, mx = 0, mz = 0
      for (let i = 0; i < list.length; i++) {
        const s = list[i]
        s.mesh.getVertexPosition(s.index, this.tmpV)
        this.tmpV.applyMatrix4(s.mesh.matrixWorld)
        if (this.tmpV.y < minY) { minY = this.tmpV.y; mx = this.tmpV.x; mz = this.tmpV.z }
      }
      return { y: minY, x: mx, z: mz }
    }
    const l = measureGroup(this.leftSoleSamples)
    const r = measureGroup(this.rightSoleSamples)
    if (l && r) {
      return { leftY: l.y, rightY: r.y, leftX: l.x, leftZ: l.z, rightX: r.x, rightZ: r.z, hasSamples: true }
    }
    // Fallback: foot + toe bones minus calibrated ankle-to-sole vertical offset
    const fl = humanBone('leftFoot')?.getWorldPosition(new T.Vector3()) ?? new T.Vector3()
    const fr = humanBone('rightFoot')?.getWorldPosition(new T.Vector3()) ?? new T.Vector3()
    const tl = humanBone('leftToes')?.getWorldPosition(new T.Vector3()) ?? fl.clone()
    const tr = humanBone('rightToes')?.getWorldPosition(new T.Vector3()) ?? fr.clone()
    const off = (this.standRestAnkleY || 0.12) - ((this.standBaseRootY ?? 0) + 0.08)
    const floorL = Math.min(fl.y, tl.y - 0.03) - Math.max(0, off - 0.06)
    const floorR = Math.min(fr.y, tr.y - 0.03) - Math.max(0, off - 0.06)
    return { leftY: floorL, rightY: floorR, leftX: fl.x, leftZ: fl.z, rightX: fr.x, rightZ: fr.z, hasSamples: false }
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

  /** Measure natural ground speed of `walk` clip from stance-phase foot backward speed in root space. */
  private measureWalkSpeed(av: Avatar, root: T.Object3D, clip: BakedClip, humanBone: (r: VRMHumanBoneName) => T.Object3D | null): number {
    const N = 40
    const footL: T.Vector3[] = [], footR: T.Vector3[] = []
    const map = new Map<string, T.Quaternion>()
    for (let k = 0; k < N; k++) {
      const ct = (k / N) * clip.duration
      this.restoreRestPose()
      sampleClipPose(clip, ct, map, undefined, true)
      applyPoseToBones(map, humanBone, 1)
      this.sync(av)
      root.updateMatrixWorld(true)
      const rootPos = root.getWorldPosition(new T.Vector3())
      const l = humanBone('leftFoot')?.getWorldPosition(new T.Vector3()) ?? new T.Vector3()
      const r = humanBone('rightFoot')?.getWorldPosition(new T.Vector3()) ?? new T.Vector3()
      footL.push(l.sub(rootPos))
      footR.push(r.sub(rootPos))
    }
    // Forward axis is the axis with largest horizontal excursion of feet
    const range = (pts: T.Vector3[]) => {
      let mnx = Infinity, mxx = -Infinity, mnz = Infinity, mxz = -Infinity
      for (const p of pts) { mnx = Math.min(mnx, p.x); mxx = Math.max(mxx, p.x); mnz = Math.min(mnz, p.z); mxz = Math.max(mxz, p.z) }
      return { rx: mxx - mnx, rz: mxz - mnz }
    }
    const rL = range(footL), rR = range(footR)
    const axis: 'x' | 'z' = (rL.rx + rR.rx) > (rL.rz + rR.rz) ? 'x' : 'z'
    const dt = clip.duration / N
    const speeds: number[] = []
    for (const pts of [footL, footR]) {
      const ys = pts.map(p => p.y)
      const yMin = Math.min(...ys), yMax = Math.max(...ys)
      const thresh = yMin + (yMax - yMin) * 0.45
      for (let k = 0; k < N; k++) {
        const a = pts[k], b = pts[(k + 1) % N]
        if (a.y <= thresh && b.y <= thresh) {
          const back = axis === 'z' ? (a.z - b.z) : (a.x - b.x)
          const spd = back / dt
          if (spd > 0.05) speeds.push(spd)
        }
      }
    }
    const m = median(speeds)
    return m > 0.2 && m < 3 ? m : 0.85
  }

  private ensureStandingCalibration(av: Avatar, anchor: DeskAnchor, humanBone: (r: VRMHumanBoneName) => T.Object3D | null): void {
    if (this.standBaseRootY !== null) return
    const root = av.root
    // Evaluate calibration in a canonical local frame (root at origin, yaw 0) so
    // measured sole offsets are independent of wherever she currently sits.
    const savedPos = root.position.clone(), savedRot = root.rotation.clone()
    root.position.set(0, 0, 0)
    root.rotation.set(0, 0, 0, 'YXZ')
    this.restoreRestPose()
    resetClaudeBakedSkirt(root)
    this.sync(av)

    const s0 = this.measureSole(humanBone)
    // Root Y that puts rest sole minimum exactly on anchor.floorY
    this.standBaseRootY = anchor.floorY - Math.min(s0.leftY, s0.rightY)
    this.standRestAnkleY = this.minAnkleWorldY(humanBone) + this.standBaseRootY

    // Measure walk clip natural ground speed with root fixed at origin
    this.walkNaturalSpeed = this.measureWalkSpeed(av, root, CLIP_MAP.walk, humanBone)

    root.position.copy(savedPos)
    root.rotation.copy(savedRot)
    this.sync(av)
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
    this.ensureStandingCalibration(av, anchor, humanBone)

    // Distance-coupled walk phase (reduces foot skating during turns and braking)
    let walkClipTime = snapshot.standClipTime
    if (snapshot.standClipId === 'walk' && sw > 0.5) {
      if (!this.inWalkClip) {
        this.walkPhaseTime = snapshot.standClipTime
        this.inWalkClip = true
      } else if (this.prevX !== null && dt > 1e-5) {
        const moved = Math.hypot(snapshot.pos.x - this.prevX, snapshot.pos.z - (this.prevZ ?? snapshot.pos.z))
        const actualSpeed = moved / dt
        const rate = Math.max(0.12, Math.min(2.2, actualSpeed / Math.max(0.2, this.walkNaturalSpeed)))
        const dur = CLIP_MAP.walk?.duration || 1
        this.walkPhaseTime = (this.walkPhaseTime + dt * rate) % dur
      }
      walkClipTime = this.walkPhaseTime
    } else {
      this.inWalkClip = false
    }
    this.prevX = snapshot.pos.x
    this.prevZ = snapshot.pos.z

    // 2a. Standing pose evaluation into standQuats + standRootPos
    this.standQuats.clear()
    let soleL = { x: snapshot.pos.x, y: anchor.floorY, z: snapshot.pos.z }
    let soleR = { x: snapshot.pos.x, y: anchor.floorY, z: snapshot.pos.z }
    if (sw > 0.0001) {
      const baseY = this.standBaseRootY ?? anchor.floorY
      root.position.set(snapshot.pos.x, baseY, snapshot.pos.z)
      root.rotation.set(0, snapshot.yaw, 0, 'YXZ')
      this.restoreRestPose()
      resetClaudeBakedSkirt(root)
      const clip = CLIP_MAP[snapshot.standClipId] ?? CLIP_MAP.idle
      sampleClipPose(clip, walkClipTime, this.standPoseMap, undefined, snapshot.standLoop)
      applyPoseToBones(this.standPoseMap, humanBone, 1)
      this.sync(av)
      // Pin lowest shoe sole vertex (both shoes, including heels/toes) to floorY
      const s = this.measureSole(humanBone)
      const minSole = Math.min(s.leftY, s.rightY)
      const deltaY = anchor.floorY - minSole
      root.position.y = baseY + deltaY
      root.updateMatrixWorld(true)
      this.lastSoleLeftY = s.leftY + deltaY
      this.lastSoleRightY = s.rightY + deltaY
      this.lastSoleLeftXZ.set(s.leftX, s.leftZ)
      this.lastSoleRightXZ.set(s.rightX, s.rightZ)
      soleL = { x: s.leftX, y: this.lastSoleLeftY, z: s.leftZ }
      soleR = { x: s.rightX, y: this.lastSoleRightY, z: s.rightZ }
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

    stats = computeStandingStats(av, humanBone, root, snapshot, stats, soleL, soleR)
    return { stats, measuredSeatRoot }
  }

  reset(): void {
    this.capturedAvatar = null
    this.lastStandClipId = ''
    this.crossT = 1
    this.standBaseRootY = null
    this.inWalkClip = false
    this.walkPhaseTime = 0
    this.prevX = null
    this.prevZ = null
  }
}

function computeStandingStats(
  av: Avatar,
  humanBone: (r: VRMHumanBoneName) => T.Object3D | null,
  root: T.Object3D,
  snapshot: VitalitySnapshot,
  deskStats: PoseStats | null,
  soleL: { x: number; y: number; z: number },
  soleR: { x: number; y: number; z: number },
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
  const fwd = new T.Vector3(Math.sin(snapshot.yaw), 0, Math.cos(snapshot.yaw)).normalize()
  const standing = sw0(snapshot) || snapshot.mode === 'walk-out' || snapshot.mode === 'walk-back'
  const sole = standing || !deskStats
    ? { left: new T.Vector3(soleL.x, soleL.y, soleL.z), right: new T.Vector3(soleR.x, soleR.y, soleR.z) }
    : { left: deskStats.sole.left.clone(), right: deskStats.sole.right.clone() }
  return {
    hipMid,
    head,
    wrist: { left: rwL, right: rwR },
    tip: { left: deskStats && sw0(snapshot) ? deskStats.tip.left : rwL.clone(), right: deskStats && sw0(snapshot) ? deskStats.tip.right : rwR.clone() },
    knee: { left: wp('leftLowerLeg'), right: wp('rightLowerLeg') },
    sole,
    elbow: { left: wp('leftLowerArm'), right: wp('rightLowerArm') },
    forward: fwd,
    faceForward,
    facePoint,
    ikErrorMax: deskStats?.ikErrorMax ?? 0,
    leanRad: 0,
  }
}

function sw0(s: VitalitySnapshot): boolean { return s.standWeight === 0 }
