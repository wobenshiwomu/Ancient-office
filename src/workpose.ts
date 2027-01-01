import * as T from 'three'

export type BoneRole =
  | 'hips' | 'spine' | 'chest' | 'upperChest' | 'head'
  | 'leftUpperArm' | 'leftLowerArm' | 'leftHand'
  | 'rightUpperArm' | 'rightLowerArm' | 'rightHand'
  | 'leftUpperLeg' | 'leftLowerLeg' | 'leftFoot'
  | 'rightUpperLeg' | 'rightLowerLeg' | 'rightFoot'

export type HandInfo = {
  tipLocal?: T.Vector3
  tipOffsetLocal?: T.Vector3
  palmLocal?: T.Vector3
  tipLength?: number
  fingers?: T.Object3D[]
}

export type PoseRig = {
  root: T.Group
  bone: (role: BoneRole) => T.Object3D | null | undefined
  afterBones?: () => void
  beforeLimbs?: (ctx: { charX: T.Vector3; forward: T.Vector3 }) => void
  handInfo?: (side: 'left' | 'right') => HandInfo | undefined
}

export type ArmrestBox = {
  center: T.Vector3
  halfExtents: T.Vector3
  quaternion: T.Quaternion
}

export type DeskAnchor = {
  seatAnchor: T.Vector3
  seatTopY: number
  seatDepth: number
  keyboard: T.Vector3
  screen: T.Vector3
  forward: T.Vector3
  lateral: T.Vector3
  floorY: number
  /** Fixed chair armrests, used by the built-in Xiao Ke collision correction only. */
  armrests?: ArmrestBox[]
}

export type DeskPoseOptions = {
  /** 'claude' is only passed for the built-in Xiao Ke, never for imported/custom rigs. */
  profile?: 'default' | 'claude'
  /** Optional cap on adaptive torso forward lean (rad). Default preserves original candidates up to 0.76 (claude) / 0.48 (others). */
  maxExtraLean?: number
  /** Optional gaze y component for typing head direction. Default -0.03. */
  gazeVyType?: number
  /** Optional gaze y component for sitting head direction. Default -0.02. */
  gazeVySit?: number
}

export type PoseStats = {
  hipMid: T.Vector3
  head: T.Vector3
  wrist: Record<'left' | 'right', T.Vector3>
  tip: Record<'left' | 'right', T.Vector3>
  knee: Record<'left' | 'right', T.Vector3>
  sole: Record<'left' | 'right', T.Vector3>
  elbow: Record<'left' | 'right', T.Vector3>
  forward: T.Vector3
  faceForward: T.Vector3
  facePoint: T.Vector3
  ikErrorMax: number
  leanRad: number
}

type SideMetrics = {
  armL1: number
  armL2: number
  legL1: number
  legL2: number
  ankleDrop: number
  soleOffsetLocal: T.Vector3
  footRelQuat: T.Quaternion
  tipLocal: T.Vector3
  palmLocal?: T.Vector3
  tipOffsetLocal: T.Vector3
  tipLength: number
  fingers?: T.Object3D[]
}

const UP = new T.Vector3(0, 1, 0)
const DOWN = new T.Vector3(0, -1, 0)

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function syncTree(root: T.Object3D) {
  root.updateWorldMatrix(true, true)
}

function shiftNodeWorld(node: T.Object3D, deltaWorld: T.Vector3) {
  const parent = node.parent
  if (!parent) {
    node.position.add(deltaWorld)
    return
  }
  parent.updateWorldMatrix(true, false)
  const inv = new T.Matrix4().copy(parent.matrixWorld).invert()
  const e = inv.elements
  const x = deltaWorld.x, y = deltaWorld.y, z = deltaWorld.z
  // Linear part of inverse parent matrix maps world delta to parent-local delta.
  node.position.x += e[0] * x + e[4] * y + e[8] * z
  node.position.y += e[1] * x + e[5] * y + e[9] * z
  node.position.z += e[2] * x + e[6] * y + e[10] * z
}

function parentWorldQuat(node: T.Object3D) {
  if (!node.parent) return new T.Quaternion()
  node.parent.updateWorldMatrix(true, false)
  return node.parent.getWorldQuaternion(new T.Quaternion())
}

function premultiplyWorldRotation(node: T.Object3D, qDeltaWorld: T.Quaternion) {
  const pq = parentWorldQuat(node)
  const qLocal = pq.clone().invert().multiply(qDeltaWorld).multiply(pq)
  node.quaternion.premultiply(qLocal)
  node.updateWorldMatrix(true, true)
}

function rotateWorldAxis(node: T.Object3D, axisWorld: T.Vector3, angle: number) {
  if (Math.abs(angle) < 1e-8) return
  premultiplyWorldRotation(node, new T.Quaternion().setFromAxisAngle(axisWorld, angle))
}

function setWorldQuaternion(node: T.Object3D, qWorld: T.Quaternion) {
  const pq = parentWorldQuat(node)
  node.quaternion.copy(pq.invert().multiply(qWorld))
  node.updateWorldMatrix(true, true)
}

function twoBoneIK(
  upper: T.Object3D,
  lower: T.Object3D,
  end: T.Object3D,
  l1: number,
  l2: number,
  target: T.Vector3,
  poleHint: T.Vector3,
  preferredElbow?: T.Vector3,
  measureRequestedTarget = false,
): number {
  syncTree(upper)
  const p = upper.getWorldPosition(new T.Vector3())
  const toTarget = target.clone().sub(p)
  const dist = toTarget.length()
  if (dist < 1e-6 || l1 < 1e-4 || l2 < 1e-4) return 0
  const reach = l1 + l2
  const d = clamp(dist, Math.abs(l1 - l2) + 1e-4, reach - 1e-4)
  const dir = toTarget.clone().multiplyScalar(1 / dist)
  const targetEff = p.clone().addScaledVector(dir, d)
  const poleProj = poleHint.clone().addScaledVector(dir, -poleHint.dot(dir))
  if (poleProj.lengthSq() < 1e-8) poleProj.set(0, 1, 0).addScaledVector(dir, -dir.y)
  poleProj.normalize()
  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1)
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA))
  const circleCenter = p.clone().addScaledVector(dir, l1 * cosA)
  let elbowDesired = circleCenter.clone().addScaledVector(poleProj, l1 * sinA)
  if (preferredElbow) {
    // Closest point on the exact l1/l2 intersection circle to a symmetric world
    // elbow target. This is independent of the incoming pose and compensates
    // small left/right clavicle offsets in Xiao Ke's source skeleton.
    const c1 = dir.clone().cross(poleProj).normalize()
    const radius = l1 * sinA
    const at = (theta: number) => circleCenter.clone()
      .addScaledVector(poleProj, radius * Math.cos(theta))
      .addScaledVector(c1, radius * Math.sin(theta))
    const cost = (theta: number) => at(theta).distanceToSquared(preferredElbow)
    let bestTheta = 0
    let bestCost = Infinity
    const slices = 64
    const step = Math.PI * 2 / slices
    for (let i = 0; i < slices; i++) {
      const theta = i * step
      const c = cost(theta)
      if (c < bestCost) { bestCost = c; bestTheta = theta }
    }
    let lo = bestTheta - step
    let hi = bestTheta + step
    for (let i = 0; i < 18; i++) {
      const m1 = lo + (hi - lo) / 3
      const m2 = hi - (hi - lo) / 3
      if (cost(m1) < cost(m2)) hi = m2
      else lo = m1
    }
    elbowDesired = at((lo + hi) * 0.5)
  }

  const cCur = lower.getWorldPosition(new T.Vector3())
  const curDir1 = cCur.sub(p).normalize()
  const desDir1 = elbowDesired.sub(p).normalize()
  premultiplyWorldRotation(upper, new T.Quaternion().setFromUnitVectors(curDir1, desDir1))

  const cNow = lower.getWorldPosition(new T.Vector3())
  const eNow = end.getWorldPosition(new T.Vector3())
  const curDir2 = eNow.clone().sub(cNow)
  const desDir2 = targetEff.clone().sub(cNow)
  if (curDir2.lengthSq() > 1e-12 && desDir2.lengthSq() > 1e-12) {
    premultiplyWorldRotation(lower, new T.Quaternion().setFromUnitVectors(curDir2.normalize(), desDir2.normalize()))
  }
  const eFinal = end.getWorldPosition(new T.Vector3())
  // Xiao Ke's profile measures the true requested target; default/custom profiles
  // keep their legacy targetEff error semantics unchanged.
  return measureRequestedTarget ? eFinal.distanceTo(target) : eFinal.distanceTo(targetEff)
}

function alignWristWithPalm(hand: T.Object3D, m: SideMetrics, fingerWorld: T.Vector3, palmTarget: T.Vector3) {
  const ex = m.tipLocal.clone().normalize()
  const pl = m.palmLocal!.clone()
  const ey = pl.addScaledVector(ex, -pl.dot(ex)).normalize()
  const ez = new T.Vector3().crossVectors(ex, ey).normalize()
  const tx = fingerWorld.clone().normalize()
  const ty = palmTarget.clone().addScaledVector(tx, -palmTarget.dot(tx)).normalize()
  const tz = new T.Vector3().crossVectors(tx, ty).normalize()
  const ml = new T.Matrix4().makeBasis(ex, ey, ez)
  const mt = new T.Matrix4().makeBasis(tx, ty, tz)
  const r = mt.multiply(ml.transpose())
  setWorldQuaternion(hand, new T.Quaternion().setFromRotationMatrix(r))
}

export function createDeskPose(rig: PoseRig, options: DeskPoseOptions = {}) {
  const root = rig.root
  const isClaude = options.profile === 'claude'
  syncTree(root)
  const bounds = new T.Box3().setFromObject(root)
  const soleRefY = Number.isFinite(bounds.min.y) ? bounds.min.y : 0
  const rootQuatInv = root.getWorldQuaternion(new T.Quaternion()).invert()

  const metrics: Record<'left' | 'right', SideMetrics> = {} as Record<'left' | 'right', SideMetrics>
  for (const side of ['left', 'right'] as const) {
    const ua = rig.bone(`${side}UpperArm` as BoneRole)
    const la = rig.bone(`${side}LowerArm` as BoneRole)
    const ha = rig.bone(`${side}Hand` as BoneRole)
    const ul = rig.bone(`${side}UpperLeg` as BoneRole)
    const ll = rig.bone(`${side}LowerLeg` as BoneRole)
    const ft = rig.bone(`${side}Foot` as BoneRole)
    const wp = (o: T.Object3D) => o.getWorldPosition(new T.Vector3())
    const armL1 = ua && la ? Math.max(0.05, wp(ua).distanceTo(wp(la))) : 0.22
    const armL2 = la && ha ? Math.max(0.05, wp(la).distanceTo(wp(ha))) : 0.19
    const legL1 = ul && ll ? Math.max(0.08, wp(ul).distanceTo(wp(ll))) : 0.36
    const legL2 = ll && ft ? Math.max(0.08, wp(ll).distanceTo(wp(ft))) : 0.38
    const ankleDrop = ft ? clamp(wp(ft).y - soleRefY, 0.015, 0.2) : 0.07
    const footWorldQuat = ft ? ft.getWorldQuaternion(new T.Quaternion()) : new T.Quaternion()
    const soleOffsetLocal = new T.Vector3(0, soleRefY - (ft ? wp(ft).y : ankleDrop), 0).applyQuaternion(footWorldQuat.clone().invert())
    const footRelQuat = ft ? rootQuatInv.clone().multiply(footWorldQuat).normalize() : new T.Quaternion()

    let tipLocal = new T.Vector3(0, -1, 0)
    let palmLocal: T.Vector3 | undefined
    let tipOffsetLocal: T.Vector3 | undefined
    let tipLength = clamp((armL1 + armL2) * 0.16, 0.045, 0.095)
    let fingers: T.Object3D[] | undefined
    const hint = rig.handInfo?.(side)
    if (hint?.tipLocal && hint.tipLocal.lengthSq() > 1e-8) {
      tipLocal = hint.tipLocal.clone().normalize()
    } else if (la && ha) {
      const foreDir = wp(ha).sub(wp(la)).normalize()
      if (foreDir.lengthSq() > 1e-8) {
        tipLocal = foreDir.applyQuaternion(ha.getWorldQuaternion(new T.Quaternion()).invert()).normalize()
      }
    }
    if (hint?.palmLocal) palmLocal = hint.palmLocal.clone().normalize()
    if (hint?.tipOffsetLocal) tipOffsetLocal = hint.tipOffsetLocal.clone()
    if (!tipOffsetLocal) tipOffsetLocal = tipLocal.clone().multiplyScalar(tipLength)
    if (hint?.tipLength) tipLength = hint.tipLength
    if (hint?.fingers) fingers = hint.fingers

    metrics[side] = { armL1, armL2, legL1, legL2, ankleDrop, soleOffsetLocal, footRelQuat, tipLocal, palmLocal, tipOffsetLocal, tipLength, fingers }
  }

  function hipMidWorld(): T.Vector3 | null {
    const l = rig.bone('leftUpperLeg')
    const r = rig.bone('rightUpperLeg')
    if (l && r) {
      return l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5)
    }
    const h = rig.bone('hips')
    return h ? h.getWorldPosition(new T.Vector3()) : null
  }

  function apply(time: number, mode: 'sit' | 'type', anchor: DeskAnchor): PoseStats {
    const seatedMode: 'sit' | 'type' = mode === 'type' ? 'type' : 'sit'
    const fwd = new T.Vector3(anchor.keyboard.x - anchor.seatAnchor.x, 0, anchor.keyboard.z - anchor.seatAnchor.z)
    if (fwd.lengthSq() < 1e-8) fwd.copy(anchor.forward).setY(0)
    fwd.normalize()
    const theta = Math.atan2(fwd.x, fwd.z)
    const qYaw = new T.Quaternion().setFromAxisAngle(UP, theta)
    const charX = new T.Vector3(1, 0, 0).applyQuaternion(qYaw)

    root.quaternion.copy(qYaw)
    syncTree(root)
    const hipsNode = rig.bone('hips')

    // 1. Place hip joint midpoint on the seat cushion surface. Xiao Ke's long
    // skirt and 0.44 m thighs need the hip nearer the cushion centre rather than
    // perched over the front edge; custom VRMs keep the legacy placement.
    const hipShift = isClaude
      ? Math.min(seatedMode === 'type' ? 0.11 : 0.09, anchor.seatDepth * 0.3)
      : Math.min(seatedMode === 'type' ? 0.17 : 0.125, anchor.seatDepth * 0.4)
    const legL1Ref = Math.max(metrics.left.legL1, metrics.right.legL1)
    const hipThickness = clamp(legL1Ref * 0.13, 0.035, 0.07)
    const desiredHip = new T.Vector3(
      anchor.seatAnchor.x + fwd.x * hipShift,
      anchor.seatTopY + hipThickness,
      anchor.seatAnchor.z + fwd.z * hipShift,
    )
    for (let iter = 0; iter < 4; iter++) {
      syncTree(root)
      if (hipsNode) hipsNode.updateWorldMatrix(true, false)
      const cur = hipMidWorld()
      if (!cur) break
      const err = desiredHip.clone().sub(cur)
      if (err.lengthSq() < 1e-12) break
      shiftNodeWorld(root, err)
    }
    syncTree(root)
    if (hipsNode) {
      const cur = hipMidWorld()
      if (cur && cur.distanceTo(desiredHip) > 0.003) {
        shiftNodeWorld(hipsNode, desiredHip.clone().sub(cur))
        syncTree(root)
        hipsNode.updateWorldMatrix(true, true)
      }
    }

    // Determine left/right lateral signs from actual shoulder positions along charX.
    const rootPos = root.getWorldPosition(new T.Vector3())
    const sideSign = (side: 'left' | 'right') => {
      const s = rig.bone(`${side}UpperArm` as BoneRole) || rig.bone(`${side}UpperLeg` as BoneRole)
      if (!s) return side === 'left' ? 1 : -1
      const localX = s.getWorldPosition(new T.Vector3()).sub(rootPos).dot(charX)
      return Math.abs(localX) < 1e-5 ? (side === 'left' ? 1 : -1) : Math.sign(localX)
    }

    // 2. Build per-hand wrist targets and finger direction relative to keyboard.
    const wrists: Record<'left' | 'right', T.Vector3> = { left: new T.Vector3(), right: new T.Vector3() }
    const fdirs: Record<'left' | 'right', T.Vector3> = { left: new T.Vector3(), right: new T.Vector3() }
    for (const side of ['left', 'right'] as const) {
      const m = metrics[side]
      const ss = sideSign(side)
      const typing = seatedMode === 'type'
      const fd = fwd.clone().multiplyScalar(typing ? 0.88 : 0.92)
      fd.y += typing ? -0.47 : -0.39
      fd.normalize()
      fdirs[side].copy(fd)
      const phase = side === 'left' ? 0 : Math.PI * 0.85
      const tap = typing ? Math.max(0, Math.sin(time * 11 + phase)) * 0.007 : 0.002 * Math.sin(time * 2.1)
      const sway = typing ? Math.sin(time * 5.5 + phase) * 0.004 : 0
      const kp = anchor.keyboard.clone()
        .addScaledVector(charX, ss * (typing ? 0.082 : 0.09) + sway)
        .addScaledVector(fwd, typing ? 0 : -0.015)
      wrists[side].copy(kp).addScaledVector(fd, -m.tipLength * 0.95)
      wrists[side].y += (typing ? 0.006 : 0.004) + tap
    }

    // 3. Adaptive forward lean so shoulders bring wrists within comfortable reach.
    // Xiao Ke spreads a little more of the lean through chest/upperChest instead
    // of putting all 28+ degrees into one lumbar joint and over-stretching sleeves.
    const spine = rig.bone('spine')
    let extraLean = 0
    if (spine) {
      const piv = spine.getWorldPosition(new T.Vector3())
      const threshold = isClaude ? (seatedMode === 'type' ? 0.88 : 0.91) : (seatedMode === 'type' ? 0.88 : 0.91)
      const baseCandidates = isClaude
        ? [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.76]
        : [0, 0.06, 0.12, 0.18, 0.24, 0.3, 0.36, 0.42, 0.48]
      const cap = options.maxExtraLean
      const candidates = cap !== undefined && Number.isFinite(cap)
        ? (() => { const f = baseCandidates.filter(v => v <= cap + 1e-6); if (!f.length || f[f.length - 1] < Math.min(cap, 0.76) - 1e-6) f.push(Math.max(0, Math.min(cap, isClaude ? 0.76 : 0.48))); return f })()
        : baseCandidates
      for (const ex of candidates) {
        extraLean = ex
        let maxRatio = 0
        for (const side of ['left', 'right'] as const) {
          const sh = rig.bone(`${side}UpperArm` as BoneRole)
          if (!sh) continue
          const m = metrics[side]
          const off = sh.getWorldPosition(new T.Vector3()).sub(piv).applyAxisAngle(charX, ex)
          const dist = piv.clone().add(off).distanceTo(wrists[side])
          maxRatio = Math.max(maxRatio, dist / (m.armL1 + m.armL2))
        }
        if (maxRatio <= threshold) break
      }
      if (isClaude) {
        const chest = rig.bone('chest') ?? rig.bone('upperChest')
        rotateWorldAxis(spine, charX, extraLean * (chest ? 0.58 : 1))
        if (chest) rotateWorldAxis(chest, charX, extraLean * 0.42)
      } else {
        rotateWorldAxis(spine, charX, extraLean)
      }
      syncTree(root)
    }

    // 3b. Head gaze toward monitor screen with slight downward pitch (no chin-up),
    // face forward kept level-slightly-down so close views see the face clearly.
    const headBone = rig.bone('head')
    if (headBone) {
      const hPos = headBone.getWorldPosition(new T.Vector3())
      const toScreen = new T.Vector3(anchor.screen.x - hPos.x, 0, anchor.screen.z - hPos.z)
      if (toScreen.lengthSq() < 1e-8) toScreen.copy(fwd)
      toScreen.normalize()
      const horiz = toScreen.applyAxisAngle(UP, Math.sin(time * 0.8) * 0.04)
      // Keep Xiao Ke's eyes on the monitor with a light downward pitch. The
      // previous -0.14 type pose compressed the upper face in close views even
      // though the static VRM mesh and morph weights were correct.
      const vy = seatedMode === 'type' ? (options.gazeVyType ?? -0.03) : (options.gazeVySit ?? -0.02)
      const desired = new T.Vector3(horiz.x, vy, horiz.z).normalize()
      const headQ = headBone.getWorldQuaternion(new T.Quaternion())
      const curFace = new T.Vector3(0, 0, 1).applyQuaternion(headQ).normalize()
      if (curFace.lengthSq() > 1e-8 && desired.lengthSq() > 1e-8) {
        premultiplyWorldRotation(headBone, new T.Quaternion().setFromUnitVectors(curFace, desired))
        syncTree(root)
      }
    }

    if (isClaude) rig.beforeLimbs?.({ charX: charX.clone(), forward: fwd.clone() })

    // 4. Legs IK and flat shoes on the floor.
    for (const side of ['left', 'right'] as const) {
      const ul = rig.bone(`${side}UpperLeg` as BoneRole)
      const ll = rig.bone(`${side}LowerLeg` as BoneRole)
      const ft = rig.bone(`${side}Foot` as BoneRole)
      if (!ul || !ll || !ft) continue
      const m = metrics[side]
      const ss = sideSign(side)
      const h = ul.getWorldPosition(new T.Vector3())
      const ankleY = anchor.floorY + m.ankleDrop
      const drop = Math.max(0.05, h.y - ankleY)
      const b2 = (m.legL1 + m.legL2) * 0.93
      const budget = b2 > drop ? Math.sqrt(Math.max(0.01, b2 * b2 - drop * drop)) : 0.1
      const afwd = isClaude
        ? Math.min(m.legL1 * (seatedMode === 'type' ? 0.88 : 0.86), budget)
        : Math.min(m.legL1 * (seatedMode === 'type' ? 1.06 : 1.0), budget)
      const at = h.clone().addScaledVector(fwd, afwd).addScaledVector(charX, ss * 0.012)
      at.y = ankleY
      const pole = fwd.clone().addScaledVector(charX, ss * 0.16).normalize()
      twoBoneIK(ul, ll, ft, m.legL1, m.legL2, at, pole, undefined, isClaude)
      setWorldQuaternion(ft, qYaw.clone().multiply(m.footRelQuat).normalize())
      syncTree(root)
    }

    // 5. Arms IK, wrist alignment and optional finger motion.
    let ikErrorMax = 0
    for (const side of ['left', 'right'] as const) {
      const ua = rig.bone(`${side}UpperArm` as BoneRole)
      const la = rig.bone(`${side}LowerArm` as BoneRole)
      const ha = rig.bone(`${side}Hand` as BoneRole)
      if (!ua || !la || !ha) continue
      const m = metrics[side]
      const ss = sideSign(side)
      // Closer to a symmetrical typing elbow: slightly outward and down, without
      // the legacy large backward (-0.35*fwd) pole that tucked elbows into waist/skirt.
      const pole = isClaude
        ? charX.clone().multiplyScalar(ss * 0.42).addScaledVector(DOWN, 1).addScaledVector(fwd, 0.16).normalize()
        : charX.clone().multiplyScalar(ss * 0.75).addScaledVector(DOWN, 0.9).addScaledVector(fwd, -0.35).normalize()
      const preferredElbow = isClaude
        ? anchor.seatAnchor.clone()
          .addScaledVector(charX, ss * (seatedMode === 'type' ? 0.19 : 0.185))
          .addScaledVector(fwd, seatedMode === 'type' ? 0.44 : 0.4)
          .add(new T.Vector3(0, seatedMode === 'type' ? 0.30 : 0.32, 0))
        : undefined
      const err = twoBoneIK(ua, la, ha, m.armL1, m.armL2, wrists[side], pole, preferredElbow, isClaude)
      ikErrorMax = Math.max(ikErrorMax, err)
      if (m.palmLocal) {
        alignWristWithPalm(ha, m, fdirs[side], DOWN)
      } else {
        const curFinger = m.tipLocal.clone().applyQuaternion(ha.getWorldQuaternion(new T.Quaternion())).normalize()
        if (curFinger.lengthSq() > 1e-8) {
          premultiplyWorldRotation(ha, new T.Quaternion().setFromUnitVectors(curFinger, fdirs[side]))
        }
      }
      syncTree(root)
      if (m.fingers) {
        const sidePhase = side === 'left' ? 0 : 2.3
        m.fingers.forEach((digit, k) => {
          digit.rotation.y = 0
          digit.rotation.z = 0
          if (seatedMode === 'type') {
            const tapCurl = 0.5 + 0.5 * Math.sin(time * 12 + k * 1.7 + sidePhase)
            digit.rotation.x = -0.26 - 0.26 * tapCurl
          } else {
            digit.rotation.x = -0.32 - k * 0.04
          }
        })
      }
    }

    rig.afterBones?.()
    syncTree(root)

    const zero = new T.Vector3()
    const pointOf = (role: BoneRole) => {
      const o = rig.bone(role)
      return o ? o.getWorldPosition(new T.Vector3()) : zero.clone()
    }
    const solePoint = (side: 'left' | 'right') => {
      const ft = rig.bone(`${side}Foot` as BoneRole)
      if (!ft) return pointOf('hips')
      return metrics[side].soleOffsetLocal.clone()
        .applyQuaternion(ft.getWorldQuaternion(new T.Quaternion()))
        .add(ft.getWorldPosition(new T.Vector3()))
    }
    const tipPoint = (side: 'left' | 'right') => {
      const ha = rig.bone(`${side}Hand` as BoneRole)
      if (!ha) return new T.Vector3()
      return ha.getWorldPosition(new T.Vector3()).add(
        metrics[side].tipOffsetLocal.clone().applyQuaternion(ha.getWorldQuaternion(new T.Quaternion())),
      )
    }

    return {
      hipMid: hipMidWorld() ?? new T.Vector3(),
      head: pointOf('head'),
      wrist: { left: pointOf('leftHand'), right: pointOf('rightHand') },
      tip: { left: tipPoint('left'), right: tipPoint('right') },
      knee: { left: pointOf('leftLowerLeg'), right: pointOf('rightLowerLeg') },
      sole: { left: solePoint('left'), right: solePoint('right') },
      elbow: { left: pointOf('leftLowerArm'), right: pointOf('rightLowerArm') },
      forward: fwd.clone(),
      faceForward: (() => {
        const hb = rig.bone('head')
        return hb ? new T.Vector3(0, 0, 1).applyQuaternion(hb.getWorldQuaternion(new T.Quaternion())).normalize() : fwd.clone()
      })(),
      facePoint: (() => {
        const hb = rig.bone('head')
        if (!hb) return pointOf('head')
        const q = hb.getWorldQuaternion(new T.Quaternion())
        const ff = new T.Vector3(0, 0, 1).applyQuaternion(q).normalize()
        return hb.getWorldPosition(new T.Vector3()).addScaledVector(ff, 0.10).add(new T.Vector3(0, 0.02, 0))
      })(),
      ikErrorMax,
      leanRad: extraLean,
    }
  }

  return { apply }
}

const CLAUDE_TORSO_ROLES = new Set<BoneRole>(['hips', 'spine', 'chest', 'upperChest', 'head'])

/**
 * Xiao Ke-only rig: spine/head use VRM normalized bones, limbs are IK-driven on raw
 * skinning bones after torso sync. Custom VRM imports never use this adapter.
 */
export function createClaudePoseRig(sources: {
  root: T.Group
  humanBone: (role: BoneRole) => T.Object3D | null | undefined
  rawBone: (role: BoneRole) => T.Object3D | null | undefined
  syncBones?: () => void
}): PoseRig {
  return {
    root: sources.root,
    bone: role => CLAUDE_TORSO_ROLES.has(role) ? sources.humanBone(role) : sources.rawBone(role),
    beforeLimbs: ({ charX }) => {
      sources.syncBones?.()
      const rl = sources.rawBone('leftUpperArm')
      const rr = sources.rawBone('rightUpperArm')
      if (!rl || !rr) return
      const L = rl.getWorldPosition(new T.Vector3())
      const R = rr.getWorldPosition(new T.Vector3())
      const mid = L.clone().add(R).multiplyScalar(0.5)
      const lat = charX.clone().normalize()
      const half = Math.abs(L.clone().sub(R).dot(lat)) * 0.5
      const s = L.clone().sub(R).dot(lat) >= 0 ? 1 : -1
      for (const [node, target] of [
        [rl, mid.clone().addScaledVector(lat, s * half)],
        [rr, mid.clone().addScaledVector(lat, -s * half)],
      ] as [T.Object3D, T.Vector3][]) {
        shiftNodeWorld(node, target.sub(node.getWorldPosition(new T.Vector3())))
      }
      sources.root.updateMatrixWorld(true)
    },
    afterBones: () => {
      // Do not call human.update() here: that would overwrite raw limb IK results.
      sources.root.updateMatrixWorld(true)
    },
  }
}

export type DeskPose = ReturnType<typeof createDeskPose>
