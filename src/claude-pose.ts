import * as T from 'three'
import type { DeskPose, PoseStats, DeskAnchor } from './workpose'
import { CLAUDE_BAKED_POSE } from './claude-pose-baked.ts'

/**
 * Clean, deterministic normalized-bone seated pose solver for built-in Xiao Ke.
 *
 * Drives ONLY VRM normalized bones and finishes each frame with human.update()
 * (syncBones), so subsequent human.update() calls are idempotent (normalized
 * and raw poses never disagree). Unlike the legacy profile it does NOT bend
 * neck to 50 deg or shift raw shoulder translations, and needs zero PBD deltas.
 */

const UP = new T.Vector3(0, 1, 0)
const DOWN = new T.Vector3(0, -1, 0)

const CAPTURE_ROLES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'rightShoulder',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
] as const

export type ClaudeCleanPoseSources = {
  root: T.Object3D
  humanBone: (role: string) => T.Object3D | null
  rawBone?: (role: string) => T.Object3D | null
  syncBones?: () => void
}

function solveTwoBonePoints(pA: T.Vector3, pB: T.Vector3, l1: number, l2: number, poleDir: T.Vector3) {
  const toB = pB.clone().sub(pA)
  const dist = toB.length()
  const d = Math.min(Math.max(dist, Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4)
  const dir = dist > 1e-8 ? toB.multiplyScalar(1 / dist) : new T.Vector3(0, -1, 0)
  const end = pA.clone().addScaledVector(dir, d)
  const pole = poleDir.clone().addScaledVector(dir, -poleDir.dot(dir))
  if (pole.lengthSq() < 1e-8) pole.set(0, 1, 0).addScaledVector(dir, -dir.y)
  pole.normalize()
  const cosA = Math.min(1, Math.max(-1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)))
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA))
  const mid = pA.clone().addScaledVector(dir, l1 * cosA).addScaledVector(pole, l1 * sinA)
  return { mid, end }
}

const SKIRT_REST_RESETTERS = new WeakMap<T.Object3D, () => void>()

/** Restore the baked skirt helper bones to their bind rest hanging pose (standing / walking modes). */
export function resetClaudeBakedSkirt(root: T.Object3D): boolean {
  const reset = SKIRT_REST_RESETTERS.get(root)
  if (!reset) return false
  reset()
  return true
}

function createBakedClaudePose(
  sources: ClaudeCleanPoseSources,
  skirtLap: T.Object3D,
  skirtHem: T.Object3D,
): DeskPose {
  const root = sources.root
  const hb = (r: string) => sources.humanBone(r)
  const rb = (r: string) => sources.rawBone ? sources.rawBone(r) : sources.humanBone(r)
  const sync = () => {
    if (sources.syncBones) sources.syncBones()
    else root.updateMatrixWorld(true)
  }
  const baked = CLAUDE_BAKED_POSE
  const tmpQ = new T.Quaternion()
  const tmpV = new T.Vector3()

  const writeSkirtMatrices = (matrices: { lap: number[]; hem: number[] }) => {
    skirtLap.matrixAutoUpdate = false
    skirtHem.matrixAutoUpdate = false
    skirtLap.matrix.fromArray(matrices.lap)
    skirtHem.matrix.fromArray(matrices.hem)
    skirtLap.matrixWorldNeedsUpdate = true
    skirtHem.matrixWorldNeedsUpdate = true
  }
  const resetSkirt = () => {
    writeSkirtMatrices(baked.skirtRestLocalM)
    root.updateMatrixWorld(true)
  }
  SKIRT_REST_RESETTERS.set(root, resetSkirt)

  const apply = (time: number, mode: 'type' | 'sit', anchor: DeskAnchor): PoseStats => {
    const m: 'type' | 'sit' = mode === 'sit' ? 'sit' : 'type'
    const t = Number.isFinite(time) ? time : 0

    for (const [role, quat] of Object.entries(baked.humanQ[m])) {
      const node = hb(role)
      if (node) node.quaternion.fromArray(quat)
    }

    if (m === 'type') {
      // Gentle deterministic typing motion: finger taps + small wrist bob + breath.
      let fingerIndex = 0
      for (const side of ['left', 'right'] as const) {
        for (const finger of ['Index', 'Middle', 'Ring', 'Little'] as const) {
          const phase = t * 9.2 - fingerIndex * 0.85 - (side === 'left' ? 0 : 1.3)
          const tap = Math.max(0, Math.sin(phase))
          if (tap > 1e-4) {
            for (const [segment, deg] of [['Proximal', 3.2], ['Intermediate', 3.8], ['Distal', 2.0]] as const) {
              const role = `${side}${finger}${segment}`
              const node = hb(role)
              const axis = baked.flexAxisLocal[role]
              if (node && axis) node.quaternion.multiply(tmpQ.setFromAxisAngle(tmpV.fromArray(axis), T.MathUtils.degToRad(deg * tap)))
            }
          }
          fingerIndex++
        }
      }
      for (const [side, phase] of [['left', 0], ['right', 2.4]] as const) {
        const node = hb(`${side}LowerArm`)
        const axis = baked.typingAxes.type[side]
        if (node && axis) node.quaternion.multiply(tmpQ.setFromAxisAngle(tmpV.fromArray(axis), T.MathUtils.degToRad(0.55) * Math.sin(t * 10.5 + phase)))
      }
      const spine = hb('spine')
      if (spine) spine.quaternion.multiply(tmpQ.setFromAxisAngle(tmpV.set(1, 0, 0), Math.sin(t * 1.8) * 0.004))
    }

    // Skirt helper bones use exact local affine matrices (non-humanoid; human.update() never touches them).
    writeSkirtMatrices(baked.skirtLocalM[m])

    const fwd = new T.Vector3(anchor.forward.x, 0, anchor.forward.z)
    if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, 1)
    fwd.normalize()
    root.rotation.set(0, Math.atan2(fwd.x, fwd.z), 0, 'YXZ')
    const targetHip = anchor.seatAnchor.clone().addScaledVector(fwd, baked.meta.hipRelSeatAnchorFwdM)
    targetHip.y = anchor.seatTopY + baked.meta.hipAboveSeatM
    sync()
    const hipL = hb('leftUpperLeg')!
    const hipR = hb('rightUpperLeg')!
    for (let pass = 0; pass < 5; pass++) {
      const hip = hipL.getWorldPosition(new T.Vector3()).lerp(hipR.getWorldPosition(new T.Vector3()), 0.5)
      root.position.add(targetHip.clone().sub(hip))
      sync()
    }

    // Close the loop on sole contact (world floor) so a tiny root-scale rounding cannot float or sink feet.
    const footL = rb('leftFoot')
    const footR = rb('rightFoot')
    const soleLocalL = new T.Vector3().fromArray(baked.soleLocalRaw.left)
    const soleLocalR = new T.Vector3().fromArray(baked.soleLocalRaw.right)
    for (let pass = 0; pass < 2; pass++) {
      const soleYL = (footL ? soleLocalL.clone().applyMatrix4(footL.matrixWorld) : hb('leftFoot')!.getWorldPosition(new T.Vector3())).y
      const soleYR = (footR ? soleLocalR.clone().applyMatrix4(footR.matrixWorld) : hb('rightFoot')!.getWorldPosition(new T.Vector3())).y
      const deltaY = anchor.floorY - (soleYL + soleYR) * 0.5
      if (Math.abs(deltaY) < 1e-5) break
      root.position.y += deltaY
      sync()
    }
    root.updateMatrixWorld(true)

    const wpN = (r: string) => {
      const n = hb(r)
      return n ? n.getWorldPosition(new T.Vector3()) : new T.Vector3()
    }
    const headNode = hb('head')!
    const headPos = headNode.getWorldPosition(new T.Vector3())
    const ff = new T.Vector3(0, 0, 1).applyQuaternion(headNode.getWorldQuaternion(new T.Quaternion())).normalize()
    const facePoint = headPos.clone().addScaledVector(ff, 0.1).add(new T.Vector3(0, 0.02, 0))
    const rawHandL = rb('leftHand')
    const rawHandR = rb('rightHand')
    const tipL = rawHandL ? new T.Vector3().fromArray(baked.tipLocalRaw.left).applyMatrix4(rawHandL.matrixWorld) : wpN('leftHand')
    const tipR = rawHandR ? new T.Vector3().fromArray(baked.tipLocalRaw.right).applyMatrix4(rawHandR.matrixWorld) : wpN('rightHand')
    const soleL = footL ? soleLocalL.clone().applyMatrix4(footL.matrixWorld) : wpN('leftFoot').setY(anchor.floorY)
    const soleR = footR ? soleLocalR.clone().applyMatrix4(footR.matrixWorld) : wpN('rightFoot').setY(anchor.floorY)
    const expectL = new T.Vector3().fromArray(baked.tipModelBaked[m].left).applyMatrix4(root.matrixWorld)
    const expectR = new T.Vector3().fromArray(baked.tipModelBaked[m].right).applyMatrix4(root.matrixWorld)

    return {
      hipMid: hipL.getWorldPosition(new T.Vector3()).lerp(hipR.getWorldPosition(new T.Vector3()), 0.5),
      head: headPos,
      wrist: { left: wpN('leftHand'), right: wpN('rightHand') },
      tip: { left: tipL, right: tipR },
      knee: { left: wpN('leftLowerLeg'), right: wpN('rightLowerLeg') },
      sole: { left: soleL, right: soleR },
      elbow: { left: wpN('leftLowerArm'), right: wpN('rightLowerArm') },
      forward: fwd.clone(),
      faceForward: ff,
      facePoint,
      ikErrorMax: Math.max(tipL.distanceTo(expectL), tipR.distanceTo(expectR)),
      leanRad: m === 'type' ? baked.meta.leanRadType : baked.meta.leanRadSit,
    }
  }

  return { apply }
}

export function createClaudeCleanPose(sources: ClaudeCleanPoseSources): DeskPose {
  const root = sources.root
  const hb = (r: string) => sources.humanBone(r)
  const rb = (r: string) => sources.rawBone ? sources.rawBone(r) : sources.humanBone(r)
  const sync = () => {
    if (sources.syncBones) sources.syncBones()
    else root.updateMatrixWorld(true)
  }

  // Rig-fixed Xiao Ke (extra finger + skirt helper bones) uses the baked seated pose.
  const skirtLap = root.getObjectByName('SkirtLap')
  const skirtHem = root.getObjectByName('SkirtHem')
  if (skirtLap && skirtHem && hb('leftIndexProximal')) return createBakedClaudePose(sources, skirtLap, skirtHem)

  // Ensure raw matrices are synced before any measurement, then capture normalized rest local transforms
  root.updateMatrixWorld(true)
  sync()

  // The solver only reads NORMALIZED bone world transforms between iterations. Updating just the
  // normalized-rig subtree (22 bones) avoids ~45 full human.update() + scene matrix traversals per
  // frame; one authoritative human.update() at the end still writes the raw bones and stays idempotent.
  const hipsN0 = hb('hips')
  let normTop: T.Object3D | null = hipsN0
  while (normTop && normTop.parent && normTop.parent !== root) normTop = normTop.parent
  if (normTop && normTop.parent !== root) normTop = null
  const updateNormals = () => {
    if (normTop) normTop.updateWorldMatrix(true, true)
    else root.updateMatrixWorld(true)
  }
  const restLocal = new Map<T.Object3D, { pos: T.Vector3; quat: T.Quaternion }>()
  for (const r of CAPTURE_ROLES) {
    const n = hb(r)
    if (n && !restLocal.has(n)) restLocal.set(n, { pos: n.position.clone(), quat: n.quaternion.clone() })
  }

  const wpN = (r: string) => {
    const n = hb(r)
    return n ? n.getWorldPosition(new T.Vector3()) : new T.Vector3()
  }

  const lenUpperLegL = wpN('leftUpperLeg').distanceTo(wpN('leftLowerLeg'))
  const lenLowerLegL = wpN('leftLowerLeg').distanceTo(wpN('leftFoot'))
  const lenUpperLegR = wpN('rightUpperLeg').distanceTo(wpN('rightLowerLeg'))
  const lenLowerLegR = wpN('rightLowerLeg').distanceTo(wpN('rightFoot'))
  const lenUpperArmL = wpN('leftUpperArm').distanceTo(wpN('leftLowerArm'))
  const lenLowerArmL = wpN('leftLowerArm').distanceTo(wpN('leftHand'))
  const lenUpperArmR = wpN('rightUpperArm').distanceTo(wpN('rightLowerArm'))
  const lenLowerArmR = wpN('rightLowerArm').distanceTo(wp('rightHand'))
  function wp(r: string) { return wpN(r) }
  const sideX = Math.sign(wpN('leftHand').x - wpN('rightHand').x) || 1

  // Local bone axis (toward child joint) in normalized bone local frame at rest
  const childOf: Record<string, string> = {
    leftUpperArm: 'leftLowerArm', leftLowerArm: 'leftHand',
    rightUpperArm: 'rightLowerArm', rightLowerArm: 'rightHand',
    leftUpperLeg: 'leftLowerLeg', leftLowerLeg: 'leftFoot',
    rightUpperLeg: 'rightLowerLeg', rightLowerLeg: 'rightFoot',
  }
  const axisLocal: Record<string, T.Vector3> = {}
  for (const [r, cr] of Object.entries(childOf)) {
    const n = hb(r), c = hb(cr)
    if (!n || !c) continue
    const dirW = c.getWorldPosition(new T.Vector3()).sub(n.getWorldPosition(new T.Vector3())).normalize()
    axisLocal[r] = dirW.applyQuaternion(n.getWorldQuaternion(new T.Quaternion()).invert())
  }

  // Normalized toe direction local to normalized Foot bone
  const toeDirLocal: Record<string, T.Vector3> = {}
  for (const side of ['left', 'right'] as const) {
    const nf = hb(`${side}Foot`)
    if (!nf) continue
    const nt = hb(`${side}Toes`)
    const rawF = rb(`${side}Foot`)
    const toeW = nt
      ? nt.getWorldPosition(new T.Vector3()).sub(nf.getWorldPosition(new T.Vector3())).normalize()
      : rawF && rawF.children[0]
        ? rawF.children[0].getWorldPosition(new T.Vector3()).sub(nf.getWorldPosition(new T.Vector3())).normalize()
        : new T.Vector3(0, -0.1, 1).normalize()
    toeDirLocal[side] = toeW.applyQuaternion(nf.getWorldQuaternion(new T.Quaternion()).invert()).normalize()
  }

  // Fingertip local coordinates in NORMALIZED Hand space & sole in NORMALIZED Foot space
  const tipLocalBySide: Record<string, { local: T.Vector3; worldFingerLen: number }> = {}
  const soleLocalBySide: Record<string, T.Vector3> = {}
  const soleDropWorld: Record<string, number> = {}
  {
    let mainSk: T.SkinnedMesh | null = null
    root.traverse(o => { if (o instanceof T.SkinnedMesh && o.geometry.attributes.position.count > 10000) mainSk = o })
    if (mainSk) {
      const m = mainSk as T.SkinnedMesh
      const pos = m.geometry.attributes.position, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight
      const bones = m.skeleton.bones
      const v = new T.Vector3()
      for (const side of ['left', 'right'] as const) {
        const rawH = rb(`${side}Hand`), normH = hb(`${side}Hand`)
        if (rawH && normH) {
          const hSlot = bones.findIndex(b => b === rawH)
          const hInv = m.skeleton.boneInverses[hSlot]
          let best = -1, bestD = -1
          for (let i = 0; i < pos.count; i++) {
            let hw = 0
            for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === hSlot) hw += sw.getComponent(i, k)
            if (hw < 0.97) continue
            v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m.bindMatrix).applyMatrix4(hInv)
            const d = v.length() // distance from wrist joint (bone local origin)
            if (d > bestD) { bestD = d; best = i }
          }
          const tipLocalRaw = new T.Vector3(pos.getX(Math.max(0, best)), pos.getY(Math.max(0, best)), pos.getZ(Math.max(0, best))).applyMatrix4(m.bindMatrix).applyMatrix4(hInv)
          const tipWorldRest = tipLocalRaw.clone().applyMatrix4(rawH.matrixWorld)
          const tipLocalNorm = normH.worldToLocal(tipWorldRest.clone())
          const wristWorld = normH.getWorldPosition(new T.Vector3())
          tipLocalBySide[side] = { local: tipLocalNorm, worldFingerLen: Math.max(0.06, tipWorldRest.distanceTo(wristWorld)) }
        }

        const rawF = rb(`${side}Foot`), normF = hb(`${side}Foot`)
        if (rawF && normF) {
          const fSlot = bones.findIndex(b => b === rawF)
          const fInv = m.skeleton.boneInverses[fSlot]
          let minY = Infinity, soleBest = -1
          for (let i = 0; i < pos.count; i++) {
            let fw = 0
            for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === fSlot) fw += sw.getComponent(i, k)
            if (fw < 0.5) continue
            v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m.bindMatrix)
            if (v.y < minY) { minY = v.y; soleBest = i }
          }
          const soleBind = new T.Vector3(pos.getX(Math.max(0, soleBest)), pos.getY(Math.max(0, soleBest)), pos.getZ(Math.max(0, soleBest))).applyMatrix4(m.bindMatrix)
          const soleRawLocal = soleBind.applyMatrix4(fInv)
          const soleWorld = soleRawLocal.clone().applyMatrix4(rawF.matrixWorld)
          soleLocalBySide[side] = normF.worldToLocal(soleWorld.clone())
          soleDropWorld[side] = Math.max(0.03, normF.getWorldPosition(new T.Vector3()).y - soleWorld.y)
        }
      }
    }
  }

  const fingerNormLocal: Record<string, T.Vector3> = {}
  for (const side of ['left', 'right'] as const) {
    if (tipLocalBySide[side]) fingerNormLocal[side] = tipLocalBySide[side].local.clone().normalize()
  }

  function applyWorldDelta(node: T.Object3D, qd: T.Quaternion) {
    if (!node.parent) return
    node.parent.updateWorldMatrix(true, false)
    const pq = node.parent.getWorldQuaternion(new T.Quaternion())
    node.quaternion.premultiply(pq.clone().invert().multiply(qd).multiply(pq))
    node.updateMatrixWorld(true)
  }

  function rotateAroundWorldAxis(node: T.Object3D, axisWorld: T.Vector3, angle: number) {
    if (Math.abs(angle) < 1e-9) return
    applyWorldDelta(node, new T.Quaternion().setFromAxisAngle(axisWorld, angle))
  }

  function alignDirMinimal(node: T.Object3D, localDir: T.Vector3, targetWorldDir: T.Vector3) {
    node.updateWorldMatrix(true, false)
    const cur = localDir.clone().applyQuaternion(node.getWorldQuaternion(new T.Quaternion())).normalize()
    if (cur.lengthSq() < 1e-10) return
    applyWorldDelta(node, new T.Quaternion().setFromUnitVectors(cur, targetWorldDir.clone().normalize()))
  }

  function apply(time: number, mode: 'sit' | 'type', anchor: DeskAnchor): PoseStats {
    const typing = mode === 'type'
    for (const [node, rp] of restLocal.entries()) {
      node.position.copy(rp.pos)
      node.quaternion.copy(rp.quat)
    }
    const fwd = anchor.keyboard.clone().sub(anchor.seatAnchor).setY(0)
    if (fwd.lengthSq() < 1e-8) fwd.copy(anchor.forward).setY(0)
    fwd.normalize()
    const yaw = Math.atan2(fwd.x, fwd.z)
    const charX = new T.Vector3(1, 0, 0).applyAxisAngle(UP, yaw).normalize()

    root.position.set(0, 0, 0)
    root.rotation.set(0, yaw, 0, 'YXZ')
    root.updateMatrixWorld(true)
    updateNormals()

    // Place hips on cushion
    const lUp = hb('leftUpperLeg')!, rUp = hb('rightUpperLeg')!
    const hipMid0 = lUp.getWorldPosition(new T.Vector3()).lerp(rUp.getWorldPosition(new T.Vector3()), 0.5)
    const desiredHip = anchor.seatAnchor.clone().addScaledVector(fwd, typing ? 0.13 : 0.11)
    desiredHip.y = anchor.seatTopY + 0.052 + (typing ? 0.0015 * Math.sin(time * 1.8) : 0)
    root.position.add(desiredHip.clone().sub(hipMid0))
    root.updateMatrixWorld(true)

    // Gentle distributed torso/neck/head lean and gaze toward monitor
    const spine = hb('spine'), chest = hb('chest') ?? hb('upperChest'), neck = hb('neck'), head = hb('head')
    const lean = typing ? 0.15 : 0.08
    if (spine) rotateAroundWorldAxis(spine, charX, lean * 0.58)
    if (chest) rotateAroundWorldAxis(chest, charX, lean * 0.42)
    if (neck) rotateAroundWorldAxis(neck, charX, typing ? 0.08 : 0.04)
    updateNormals()

    if (head) {
      const hp = head.getWorldPosition(new T.Vector3())
      const toScreenH = new T.Vector3(anchor.screen.x - hp.x, 0, anchor.screen.z - hp.z)
      if (toScreenH.lengthSq() < 1e-8) toScreenH.copy(fwd)
      toScreenH.normalize()
      const vy = typing ? -0.14 : -0.09
      const desiredFace = new T.Vector3(toScreenH.x, vy, toScreenH.z).normalize()
      const curFace = new T.Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(new T.Quaternion())).normalize()
      applyWorldDelta(head, new T.Quaternion().setFromUnitVectors(curFace, desiredFace))
      updateNormals()
    }

    // Legs on normalized bones with closed-loop sole height
    const ankleResid = { left: 0, right: 0 }
    for (let pass = 0; pass < 4; pass++) {
      for (const [side, l1, l2] of [
        ['left', lenUpperLegL, lenLowerLegL],
        ['right', lenUpperLegR, lenLowerLegR],
      ] as const) {
        const ul = hb(`${side}UpperLeg`), ll = hb(`${side}LowerLeg`), ft = hb(`${side}Foot`)
        if (!ul || !ll || !ft || !axisLocal[`${side}UpperLeg`]) continue
        const h = ul.getWorldPosition(new T.Vector3())
        const otherH = (side === 'left' ? rUp : lUp).getWorldPosition(new T.Vector3())
        const sLat = h.clone().sub(otherH).dot(charX) >= 0 ? 1 : -1
        const drop = soleDropWorld[side] ?? 0.085
        const anklePos = new T.Vector3(h.x, anchor.floorY + drop + ankleResid[side], h.z)
          .addScaledVector(fwd, l1 * 0.92)
          .addScaledVector(charX, sLat * 0.006)
        const ik = solveTwoBonePoints(h, anklePos, l1, l2, fwd.clone().addScaledVector(charX, sLat * 0.1))
        // alignDirMinimal / applyWorldDelta refresh the node's ancestors and descendant chain,
        // so ll/lt/toes world transforms are already current without another rig-wide update.
        alignDirMinimal(ul, axisLocal[`${side}UpperLeg`], ik.mid.clone().sub(h))
        alignDirMinimal(ll, axisLocal[`${side}LowerLeg`], ik.end.clone().sub(ll.getWorldPosition(new T.Vector3())))
        if (toeDirLocal[side]) {
          const curToe = toeDirLocal[side].clone().applyQuaternion(ft.getWorldQuaternion(new T.Quaternion())).normalize()
          const desToe = fwd.clone().addScaledVector(UP, -0.06).normalize()
          applyWorldDelta(ft, new T.Quaternion().setFromUnitVectors(curToe, desToe))
        }
      }
      for (const side of ['left', 'right'] as const) {
        const nf = hb(`${side}Foot`), soleL = soleLocalBySide[side]
        if (!nf || !soleL) continue
        const soleNow = soleL.clone().applyMatrix4(nf.matrixWorld)
        ankleResid[side] += (anchor.floorY + 0.002 - soleNow.y) * 0.9
      }
    }

    // Arms on normalized bones with closed-loop fingertip placement on keyboard
    const fdir = fwd.clone().multiplyScalar(0.93).addScaledVector(UP, -0.36).normalize()
    const goalTip = {
      left: anchor.keyboard.clone().addScaledVector(charX, sideX * 0.072).addScaledVector(fwd, typing ? -0.042 : -0.056),
      right: anchor.keyboard.clone().addScaledVector(charX, -sideX * 0.072).addScaledVector(fwd, typing ? -0.04 : -0.056),
    }
    goalTip.left.y = anchor.keyboard.y + 0.008 + (typing ? Math.max(0, Math.sin(time * 10.5)) * 0.004 : 0.002)
    goalTip.right.y = anchor.keyboard.y + 0.008 + (typing ? Math.max(0, Math.sin(time * 10.5 + 2.4)) * 0.004 : 0.002)

    const tipActual = { left: new T.Vector3(), right: new T.Vector3() }
    const resid = { left: new T.Vector3(), right: new T.Vector3() }

    for (let pass = 0; pass < 5; pass++) {
      for (const [side, l1, l2] of [
        ['left', lenUpperArmL, lenLowerArmL],
        ['right', lenUpperArmR, lenLowerArmR],
      ] as const) {
        const ua = hb(`${side}UpperArm`), la = hb(`${side}LowerArm`), ha = hb(`${side}Hand`)
        if (!ua || !la || !ha || !axisLocal[`${side}UpperArm`]) continue
        const sp = ua.getWorldPosition(new T.Vector3())
        const otherSp = (side === 'left' ? hb('rightUpperArm') : hb('leftUpperArm'))?.getWorldPosition(new T.Vector3()) ?? sp
        const sLat = sp.clone().sub(otherSp).dot(charX) >= 0 ? 1 : -1
        const fLen = tipLocalBySide[side]?.worldFingerLen ?? 0.14
        const wristGoal = goalTip[side].clone().addScaledVector(fdir, -fLen)
        const wristTarget = wristGoal.add(resid[side])
        const pole = DOWN.clone().addScaledVector(charX, -sLat * 0.22).addScaledVector(fwd, -0.12).normalize()
        const ik = solveTwoBonePoints(sp, wristTarget, l1, l2, pole)
        // Each align updates its own bone and descendant chain; other branches (spine/hips and
        // the opposite arm) are untouched within a pass, so no rig-wide refresh is needed here.
        alignDirMinimal(ua, axisLocal[`${side}UpperArm`], ik.mid.clone().sub(sp))
        alignDirMinimal(la, axisLocal[`${side}LowerArm`], ik.end.clone().sub(la.getWorldPosition(new T.Vector3())))
        if (fingerNormLocal[side]) alignDirMinimal(ha, fingerNormLocal[side], fdir)
      }
      for (const side of ['left', 'right'] as const) {
        const nh = hb(`${side}Hand`), loc = tipLocalBySide[side]?.local
        if (nh && loc) tipActual[side].copy(loc).applyMatrix4(nh.matrixWorld)
        if (pass < 4) resid[side].addScaledVector(goalTip[side].clone().sub(tipActual[side]), 0.88)
      }
    }

    // One authoritative sync: copies normalized -> raw bones and refreshes all world matrices.
    sync()

    const headNode = hb('head')!
    const headPos = headNode.getWorldPosition(new T.Vector3())
    const ff = new T.Vector3(0, 0, 1).applyQuaternion(headNode.getWorldQuaternion(new T.Quaternion())).normalize()
    const facePoint = headPos.clone().addScaledVector(ff, 0.1).add(new T.Vector3(0, 0.02, 0))
    const soleNowL = soleLocalBySide.left ? soleLocalBySide.left.clone().applyMatrix4(hb('leftFoot')!.matrixWorld) : new T.Vector3(anchor.seatAnchor.x, anchor.floorY, anchor.seatAnchor.z)
    const soleNowR = soleLocalBySide.right ? soleLocalBySide.right.clone().applyMatrix4(hb('rightFoot')!.matrixWorld) : new T.Vector3(anchor.seatAnchor.x, anchor.floorY, anchor.seatAnchor.z)
    const wL = wpN('leftHand'), wR = wpN('rightHand')
    const elbowL = wpN('leftLowerArm'), elbowR = wpN('rightLowerArm')

    const ikErr = Math.max(tipActual.left.distanceTo(goalTip.left), tipActual.right.distanceTo(goalTip.right))

    return {
      hipMid: wpN('leftUpperLeg').lerp(wpN('rightUpperLeg'), 0.5),
      head: headPos,
      wrist: { left: wL, right: wR },
      tip: { left: tipActual.left.clone(), right: tipActual.right.clone() },
      knee: { left: wpN('leftLowerLeg'), right: wpN('rightLowerLeg') },
      sole: { left: soleNowL, right: soleNowR },
      elbow: { left: elbowL, right: elbowR },
      forward: fwd.clone(),
      faceForward: ff,
      facePoint,
      ikErrorMax: ikErr,
      leanRad: lean,
    }
  }

  return { apply }
}
