import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import { hairColorProbability, skinToneProbability, type ClaudeColorSampler } from './claude-fix.ts'
import type { ArmrestBox, DeskAnchor, PoseStats } from './workpose.ts'

export type ClaudeSkirtOptions = {
  rawBone: (name: VRMHumanBoneName) => T.Object3D | null
  sampleColor?: ClaudeColorSampler | null
  /** Mild forward shear of skirt initial attraction (metres per leg fraction). */
  forwardPull?: number
  /** Mild lift of hanging skirt toward thigh plane. */
  liftPull?: number
}

export type ClaudeSkirtReport = {
  ok: boolean
  skirtMobileVertices: number
  legSkinWeightModified: number
  constrainedEdges: number
  solveCount?: number
  cacheHits?: number
  lastSolveMs?: number
  reason?: string
}

export type ClaudeSkirtAudit = {
  targetEdgesCm: number[]
  skirtEdgeCount: number
  skirtEdgeRatioP50: number
  skirtEdgeRatioP95: number
  skirtEdgeRatioP99: number
  skirtEdgeMaxRatio: number
  skirtEdgeCurrentP95Cm: number
  skirtEdgeCurrentMaxCm: number
  maxEdgeResidualCm: number
  skirtArmrestVertexHits: number
  armrestTriangleHits: number
  skirtSideProgressLeft: number
  skirtSideProgressRight: number
  maxCorrectionCm: number
  meanCorrectionCm: number
  lastSolveMs: number
  profileMs: { skin: number; setup: number; edges: number; pointCollisions: number; triangleCollisions: number; write: number }
}

export type ClaudeSkirtCorrection = {
  report: ClaudeSkirtReport
  apply: (mode: 'sit' | 'type', stats: PoseStats, anchor: DeskAnchor) => void
  audit: () => ClaudeSkirtAudit
  /** Optional cloth topology/pose bridge consumed by the NeDO WebGPU sidecar. */
  clothSource?: ClaudeClothSource
  dispose: () => void
}

export type ClaudeClothSource = {
  /** Active skirt vertices in world space, packed xyz. */
  positions: Float32Array
  /** Local triangle topology for the packed active-vertex positions. */
  triangles: Uint32Array
  /** Boundary and non-cloth active vertices held by the skin pose. */
  pinnedVertices: Uint32Array
  /** Vertices that NeDO may move and that are written back to the skirt delta shader. */
  mobileVertices: Uint32Array
  /** Refresh the current skinned target pose into the supplied output buffer. */
  getPositions: (out: Float32Array) => void
  /** Apply a packed NeDO world-space snapshot to the existing skirt delta attribute. */
  applyPositions: (positions: Float32Array) => void
}

const ARM_ROLES: VRMHumanBoneName[] = [
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
]
const TARGET_PAIRS: [number, number][] = [
  [21301, 21303], [21310, 21317], [4661, 4706], [27778, 27839],
]
const UP = new T.Vector3(0, 1, 0)

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
function smoothstep(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a || 1e-9), 0, 1)
  return t * t * (3 - 2 * t)
}
function worldPos(o: T.Object3D | null) {
  return o ? o.getWorldPosition(new T.Vector3()) : new T.Vector3()
}
function projectionT(p: T.Vector3, a: T.Vector3, b: T.Vector3) {
  const ab = b.clone().sub(a)
  return ab.lengthSq() > 1e-10 ? p.clone().sub(a).dot(ab) / ab.lengthSq() : 0
}
function closestSegmentScalar(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: Float64Array) {
  const dx = bx - ax, dy = by - ay, dz = bz - az
  const l2 = dx * dx + dy * dy + dz * dz
  const t = l2 > 1e-12 ? clamp(((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2, 0, 1) : 0
  const cx = ax + dx * t, cy = ay + dy * t, cz = az + dz * t
  out[0] = cx; out[1] = cy; out[2] = cz
  out[3] = Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy) + (pz - cz) * (pz - cz))
}

function writeTopFour(
  row: Float32Array,
  i: number,
  skinIndex: T.BufferAttribute | T.InterleavedBufferAttribute,
  skinWeight: T.BufferAttribute | T.InterleavedBufferAttribute,
) {
  const top: [number, number][] = []
  for (let s = 0; s < row.length; s++) if (row[s] > 1e-5) top.push([s, row[s]])
  top.sort((a, b) => b[1] - a[1])
  const four = top.slice(0, 4)
  const sum = four.reduce((acc, x) => acc + x[1], 0)
  if (sum <= 0) return
  skinIndex.setXYZW(i, four[0]?.[0] ?? 0, four[1]?.[0] ?? 0, four[2]?.[0] ?? 0, four[3]?.[0] ?? 0)
  skinWeight.setXYZW(i, (four[0]?.[1] ?? 0) / sum, (four[1]?.[1] ?? 0) / sum, (four[2]?.[1] ?? 0) / sum, (four[3]?.[1] ?? 0) / sum)
}

const invBoxQuats = new WeakMap<ArmrestBox, T.Quaternion>()
const insideTmp = new T.Vector3()
const locA = new T.Vector3(), locB = new T.Vector3(), locC = new T.Vector3()
const halfTmp = new T.Vector3()
const satAxes = Array.from({ length: 10 }, () => new T.Vector3())
const satEdges = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
const projQ = new T.Vector3()
const boxWorldBoundsCache = new WeakMap<ArmrestBox, Float64Array>()

function boxWorldBounds(box: ArmrestBox) {
  let b = boxWorldBoundsCache.get(box)
  if (b) return b
  b = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
  const h = box.halfExtents
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    projQ.set(sx * h.x, sy * h.y, sz * h.z).applyQuaternion(box.quaternion).add(box.center)
    b[0] = Math.min(b[0], projQ.x); b[3] = Math.max(b[3], projQ.x)
    b[1] = Math.min(b[1], projQ.y); b[4] = Math.max(b[4], projQ.y)
    b[2] = Math.min(b[2], projQ.z); b[5] = Math.max(b[5], projQ.z)
  }
  boxWorldBoundsCache.set(box, b)
  return b
}

function boxInvQuat(box: ArmrestBox) {
  let q = invBoxQuats.get(box)
  if (!q) {
    q = box.quaternion.clone().invert()
    invBoxQuats.set(box, q)
  }
  return q
}

function insideOBB(p: T.Vector3, box: ArmrestBox, margin = 0) {
  const q = insideTmp.copy(p).sub(box.center).applyQuaternion(boxInvQuat(box))
  return Math.abs(q.x) < box.halfExtents.x + margin
    && Math.abs(q.y) < box.halfExtents.y + margin
    && Math.abs(q.z) < box.halfExtents.z + margin
}

function triangleAABB(p0: T.Vector3, p1: T.Vector3, p2: T.Vector3, h: T.Vector3) {
  if (Math.max(p0.x, p1.x, p2.x) < -h.x || Math.min(p0.x, p1.x, p2.x) > h.x
    || Math.max(p0.y, p1.y, p2.y) < -h.y || Math.min(p0.y, p1.y, p2.y) > h.y
    || Math.max(p0.z, p1.z, p2.z) < -h.z || Math.min(p0.z, p1.z, p2.z) > h.z) return false
  satEdges[0].copy(p1).sub(p0)
  satEdges[1].copy(p2).sub(p1)
  satEdges[2].copy(p0).sub(p2)
  const e0 = satEdges[0], e1 = satEdges[1]
  satAxes[0].set(0, 0, 0)
  let k = 1
  for (const e of satEdges) {
    satAxes[k++].set(0, -e.z, e.y)
    satAxes[k++].set(e.z, 0, -e.x)
    satAxes[k++].set(-e.y, e.x, 0)
  }
  satAxes[k].copy(e0).cross(e1)
  for (const ax of satAxes) {
    if (ax.lengthSq() < 1e-16) continue
    const a = ax.dot(p0), b = ax.dot(p1), c = ax.dot(p2)
    const lo = Math.min(a, b, c), hi = Math.max(a, b, c)
    const r = h.x * Math.abs(ax.x) + h.y * Math.abs(ax.y) + h.z * Math.abs(ax.z)
    if (lo > r || hi < -r) return false
  }
  return true
}

function triangleOBB(p0: T.Vector3, p1: T.Vector3, p2: T.Vector3, box: ArmrestBox, margin = 0) {
  const wb = boxWorldBounds(box), m = margin
  if (Math.max(p0.x, p1.x, p2.x) < wb[0] - m || Math.min(p0.x, p1.x, p2.x) > wb[3] + m
    || Math.max(p0.y, p1.y, p2.y) < wb[1] - m || Math.min(p0.y, p1.y, p2.y) > wb[4] + m
    || Math.max(p0.z, p1.z, p2.z) < wb[2] - m || Math.min(p0.z, p1.z, p2.z) > wb[5] + m) return false
  const inv = boxInvQuat(box)
  locA.copy(p0).sub(box.center).applyQuaternion(inv)
  locB.copy(p1).sub(box.center).applyQuaternion(inv)
  locC.copy(p2).sub(box.center).applyQuaternion(inv)
  halfTmp.set(box.halfExtents.x + margin, box.halfExtents.y + margin, box.halfExtents.z + margin)
  return triangleAABB(locA, locB, locC, halfTmp)
}

function projectPointArmrest(p: T.Vector3, box: ArmrestBox, margin: number, out: T.Vector3): T.Vector3 {
  const wb = boxWorldBounds(box)
  if (p.x < wb[0] - margin || p.x > wb[3] + margin || p.y < wb[1] - margin || p.y > wb[4] + margin || p.z < wb[2] - margin || p.z > wb[5] + margin) return out.copy(p)
  const q = projQ.copy(p).sub(box.center).applyQuaternion(boxInvQuat(box))
  const hx = box.halfExtents.x + margin, hy = box.halfExtents.y + margin, hz = box.halfExtents.z + margin
  if (Math.abs(q.x) >= hx || Math.abs(q.y) >= hy || Math.abs(q.z) >= hz) return out.copy(p)
  const d0 = hx - q.x, d1 = q.x + hx, d2 = hy - q.y, d3 = q.y + hy, d4 = hz - q.z, d5 = q.z + hz
  let best = 0, score = d0
  if (d1 < score) { best = 1; score = d1 }
  if (d2 < score) { best = 2; score = d2 }
  const sd3 = d3 * 1.6
  if (sd3 < score) { best = 3; score = sd3 }
  if (d4 < score) { best = 4; score = d4 }
  if (d5 < score) { best = 5 }
  if (best === 0) q.x = hx
  else if (best === 1) q.x = -hx
  else if (best === 2) q.y = hy
  else if (best === 3) q.y = -hy
  else if (best === 4) q.z = hz
  else q.z = -hz
  return out.copy(q).applyQuaternion(box.quaternion).add(box.center)
}

export function createClaudeSkirtCorrection(root: T.Object3D, options: ClaudeSkirtOptions): ClaudeSkirtCorrection {
  const rawBoneFn = options.rawBone
  const forwardPullDefault = options.forwardPull ?? 0.22
  const liftPullDefault = options.liftPull ?? 0.28
  root.updateMatrixWorld(true)
  const meshes: T.SkinnedMesh[] = []
  root.traverse(o => { if (o instanceof T.SkinnedMesh) meshes.push(o) })
  meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)
  const mesh = meshes[0]
  const zeroAudit = (): ClaudeSkirtAudit => ({
    targetEdgesCm: [0, 0, 0, 0], skirtEdgeCount: 0,
    skirtEdgeRatioP50: 0, skirtEdgeRatioP95: 0, skirtEdgeRatioP99: 0, skirtEdgeMaxRatio: 0,
    skirtEdgeCurrentP95Cm: 0, skirtEdgeCurrentMaxCm: 0, maxEdgeResidualCm: 0,
    skirtArmrestVertexHits: 0, armrestTriangleHits: 0,
    skirtSideProgressLeft: 0, skirtSideProgressRight: 0,
    maxCorrectionCm: 0, meanCorrectionCm: 0, lastSolveMs: 0,
    profileMs: { skin: 0, setup: 0, edges: 0, pointCollisions: 0, triangleCollisions: 0, write: 0 },
  })
  const fail = (reason: string): ClaudeSkirtCorrection => ({
    report: { ok: false, skirtMobileVertices: 0, legSkinWeightModified: 0, constrainedEdges: 0, reason },
    apply: () => {}, audit: zeroAudit, dispose: () => {},
  })
  if (!mesh) return fail('main SkinnedMesh missing')

  const geo = mesh.geometry
  const posAttr = geo.getAttribute('position')
  const uvAttr = geo.getAttribute('uv')
  const skinIndex = geo.getAttribute('skinIndex')
  const skinWeight = geo.getAttribute('skinWeight')
  const idxAttr = geo.getIndex()
  if (!posAttr || !uvAttr || !skinIndex || !skinWeight || !idxAttr || !options.sampleColor) {
    return fail('required geometry or sampler missing')
  }

  mesh.skeleton.update()
  root.updateMatrixWorld(true)
  const bones = mesh.skeleton.bones
  const nb = bones.length
  const n = posAttr.count
  const slotRaw = (o: T.Object3D | null) => o ? bones.findIndex(b => b === o) : -1
  const hipsSlot = slotRaw(options.rawBone('hips'))
  const ulL = slotRaw(options.rawBone('leftUpperLeg')), ulR = slotRaw(options.rawBone('rightUpperLeg'))
  const llL = slotRaw(options.rawBone('leftLowerLeg')), llR = slotRaw(options.rawBone('rightLowerLeg'))
  const footL = slotRaw(options.rawBone('leftFoot')), footR = slotRaw(options.rawBone('rightFoot'))
  if ([hipsSlot, ulL, ulR, llL, llR].some(s => s < 0)) return fail('leg bone slots missing')

  const armSlots = new Uint8Array(nb)
  for (const role of ARM_ROLES) {
    const s = slotRaw(options.rawBone(role))
    if (s >= 0) armSlots[s] = 1
  }
  const W = new Float32Array(n * nb)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      const s = skinIndex.getComponent(i, k), w = skinWeight.getComponent(i, k)
      if (s >= 0 && s < nb) W[i * nb + s] += w
    }
  }

  const tmp = new T.Vector3()
  const restP = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    mesh.getVertexPosition(i, tmp).applyMatrix4(mesh.matrixWorld)
    restP[i * 3] = tmp.x; restP[i * 3 + 1] = tmp.y; restP[i * 3 + 2] = tmp.z
  }

  const uL = worldPos(options.rawBone('leftUpperLeg')), kL = worldPos(options.rawBone('leftLowerLeg'))
  const uR = worldPos(options.rawBone('rightUpperLeg')), kR = worldPos(options.rawBone('rightLowerLeg'))
  const midHip = uL.clone().add(uR).multiplyScalar(0.5)
  const hipsBind = worldPos(options.rawBone('hips'))
  const legRef = Math.max(.1, (uL.distanceTo(kL) + uR.distanceTo(kR)) * 0.5)

  const adj: Set<number>[] = Array.from({ length: n }, () => new Set<number>())
  const link = (a: number, b: number) => { if (a !== b) { adj[a].add(b); adj[b].add(a) } }
  const ia = idxAttr.array
  for (let t = 0; t + 2 < ia.length; t += 3) {
    link(ia[t], ia[t + 1]); link(ia[t + 1], ia[t + 2]); link(ia[t + 2], ia[t])
  }

  const hairProtect = new Float32Array(n)
  const skinP = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const c = options.sampleColor(uvAttr.getX(i), uvAttr.getY(i))
    hairProtect[i] = hairColorProbability(c)
    skinP[i] = skinToneProbability(c)
  }
  for (let iter = 0; iter < 6; iter++) {
    const next = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      if (!adj[i].size) { next[i] = hairProtect[i]; continue }
      let sum = 0
      for (const q of adj[i]) sum += hairProtect[q]
      next[i] = hairProtect[i] * 0.5 + (sum / adj[i].size) * 0.5
    }
    hairProtect.set(next)
  }

  // Mobility: 1 on skirt/cloth, 0 on leg skin and non-lower vertices. A small
  // smoothing pass gives boundary vertices a gentle transition without moving legs.
  const mobility = new Float32Array(n)
  const lowerRegion = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const base = i * nb
    const p = new T.Vector3(restP[i * 3], restP[i * 3 + 1], restP[i * 3 + 2])
    const tAvg = (projectionT(p, uL, kL) + projectionT(p, uR, kR)) * 0.5
    const rXZ = Math.hypot(p.x - midHip.x, p.z - midHip.z)
    const reg = smoothstep(0.0, 0.28, tAvg) * (1 - smoothstep(1.12, 1.45, tAvg))
      * (1 - smoothstep(0.68 * legRef, 1.02 * legRef, rXZ))
      * (1 - smoothstep(0.25, 0.6, hairProtect[i]))
    lowerRegion[i] = reg
    let hw = 0, legW = 0, fw = 0
    for (let s = 0; s < nb; s++) {
      if (s === hipsSlot) hw += W[base + s]
      if (s === ulL || s === ulR || s === llL || s === llR) legW += W[base + s]
    }
    for (const fs of [footL, footR]) if (fs >= 0) fw += W[base + fs]
    const clothEvidence = Math.max(clamp((hw - 0.25) / 0.45, 0, 1), (1 - skinP[i]) * 0.72)
    const skinExclusion = 1 - smoothstep(0.58, 0.85, legW)
    mobility[i] = reg * clothEvidence * skinExclusion * (1 - smoothstep(0.4, 0.8, fw))
  }

  // Specific weight repair: pale inner-leg skin whose source weights are mostly hips.
  // Blend only a narrow anatomical skin mask into upper/lower leg, never skirt cloth.
  const WT = new Float32Array(W)
  let legSkinWeightModified = 0
  for (let i = 0; i < n; i++) {
    const base = i * nb
    let hw = 0
    for (let s = 0; s < nb; s++) if (s === hipsSlot) hw += W[base + s]
    if (skinP[i] < 0.65 || hw < 0.65 || hairProtect[i] > 0.3 || lowerRegion[i] < 0.3) continue
    const p = new T.Vector3(restP[i * 3], restP[i * 3 + 1], restP[i * 3 + 2])
    const tL = projectionT(p, uL, kL), tR = projectionT(p, uR, kR)
    const tAvg = (tL + tR) * 0.5
    const dirRight = uR.clone().sub(uL).setY(0).normalize()
    const uShare = p.clone().sub(midHip).dot(dirRight)
    const shareR = smoothstep(-0.15 * legRef, 0.15 * legRef, uShare), shareL = 1 - shareR
    const kneeL = smoothstep(0.8, 1.1, tL), kneeR = smoothstep(0.8, 1.1, tR)
    const strength = smoothstep(0.65, 0.95, hw) * smoothstep(0.2, 0.5, tAvg) * lowerRegion[i] * 0.85
    if (strength < 0.05) continue
    for (let s = 0; s < nb; s++) WT[base + s] *= 1 - strength
    WT[base + ulL] += strength * shareL * (1 - kneeL)
    WT[base + llL] += strength * shareL * kneeL
    WT[base + ulR] += strength * shareR * (1 - kneeR)
    WT[base + llR] += strength * shareR * kneeR
    writeTopFour(WT.subarray(base, base + nb), i, skinIndex, skinWeight)
    legSkinWeightModified++
  }
  if (legSkinWeightModified) {
    skinIndex.needsUpdate = true
    skinWeight.needsUpdate = true
  }

  // Build constrained edges and active vertex union. Edges with at least one mobile
  // vertex are position-based constraints; immobile leg vertices are anchors.
  const edgeA: number[] = [], edgeB: number[] = []
  const restLen: number[] = [], mobA: number[] = [], mobB: number[] = []
  const seenEdge = new Set<string>()
  for (let t = 0; t + 2 < ia.length; t += 3) {
    const tri = [ia[t], ia[t + 1], ia[t + 2]]
    for (let e = 0; e < 3; e++) {
      const x = tri[e], y = tri[(e + 1) % 3]
      const a = Math.min(x, y), b = Math.max(x, y)
      if (a === b) continue
      const key = `${a},${b}`
      if (seenEdge.has(key)) continue
      seenEdge.add(key)
      const ma = mobility[a], mb = mobility[b]
      if (Math.max(ma, mb) < 0.015) continue
      const lb = Math.hypot(restP[a * 3] - restP[b * 3], restP[a * 3 + 1] - restP[b * 3 + 1], restP[a * 3 + 2] - restP[b * 3 + 2])
      if (lb < 0.0015 || lb > 0.32) continue
      edgeA.push(a); edgeB.push(b); restLen.push(lb); mobA.push(ma); mobB.push(mb)
    }
  }
  const m = edgeA.length
  const eA = new Uint32Array(edgeA), eB = new Uint32Array(edgeB), eL = new Float32Array(restLen)
  const eMA = new Float32Array(mobA), eMB = new Float32Array(mobB)
  const mobileList = new Uint32Array(Array.from({ length: n }, (_, i) => i).filter(i => mobility[i] > 0.015))
  const mobileSet = new Uint8Array(n)
  for (const i of mobileList) mobileSet[i] = 1

  const activeMark = new Uint8Array(n)
  for (let k = 0; k < m; k++) { activeMark[eA[k]] = 1; activeMark[eB[k]] = 1 }
  const activeList = Array.from({ length: n }, (_, i) => i).filter(i => activeMark[i])
  const nAct = activeList.length
  const slotAct = new Int32Array(n).fill(-1)
  const globalAct = new Uint32Array(activeList)
  for (let s = 0; s < nAct; s++) slotAct[globalAct[s]] = s

  // Compact edge indices into active slots.
  const eaS = new Uint32Array(m), ebS = new Uint32Array(m)
  for (let k = 0; k < m; k++) { eaS[k] = slotAct[eA[k]]; ebS[k] = slotAct[eB[k]] }

  const baseWorld = new Float32Array(nAct * 3)
  const sBone = new Uint32Array(nAct * 4), sWeight = new Float32Array(nAct * 4)
  for (let s = 0; s < nAct; s++) {
    const i = globalAct[s]
    tmp.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(mesh.bindMatrix)
    baseWorld[s * 3] = tmp.x; baseWorld[s * 3 + 1] = tmp.y; baseWorld[s * 3 + 2] = tmp.z
    for (let k = 0; k < 4; k++) {
      sBone[s * 4 + k] = skinIndex.getComponent(i, k)
      sWeight[s * 4 + k] = skinWeight.getComponent(i, k)
    }
  }

  const currentW = new Float32Array(nAct * 3)
  const work = new Float32Array(nAct * 3)
  const desired = new Float32Array(nAct * 3)
  const deltaAttr = new T.BufferAttribute(new Float32Array(n * 3), 3)
  deltaAttr.setUsage(T.DynamicDrawUsage)
  geo.setAttribute('aClaudePoseDelta', deltaAttr)

  const patchShader = (shader: { vertexShader: string }) => {
    if (shader.vertexShader.includes('aClaudePoseDelta')) return
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aClaudePoseDelta;')
      .replace('#include <skinning_vertex>', '#include <skinning_vertex>\n#ifdef USE_SKINNING\n\ttransformed += aClaudePoseDelta;\n#endif')
  }
  const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(mat => mat instanceof T.MeshStandardMaterial) as T.MeshStandardMaterial[]
  const undoMaterials: (() => void)[] = []
  for (const mat of materials) {
    const prevCompile = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey
    mat.onBeforeCompile = function (shader, renderer) {
      prevCompile.call(this, shader, renderer)
      patchShader(shader)
    }
    mat.customProgramCacheKey = () => `${prevKey.call(mat)}|claude-skirt-pbd-v1`
    mat.needsUpdate = true
    undoMaterials.push(() => {
      mat.onBeforeCompile = prevCompile
      mat.customProgramCacheKey = prevKey
      mat.needsUpdate = true
    })
  }
  const prevDepthMaterial = mesh.customDepthMaterial
  const depthMaterial = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking })
  depthMaterial.onBeforeCompile = shader => patchShader(shader)
  depthMaterial.customProgramCacheKey = () => 'claude-skirt-depth-pbd-v1'
  mesh.customDepthMaterial = depthMaterial
  undoMaterials.push(() => {
    mesh.customDepthMaterial = prevDepthMaterial
    depthMaterial.dispose()
  })

  // Triangle list for collision relaxation (only triangles touching mobile skirt).
  const skirtTriangles: number[] = []
  for (let t = 0; t + 2 < ia.length; t += 3) {
    if (mobileSet[ia[t]] || mobileSet[ia[t + 1]] || mobileSet[ia[t + 2]]) skirtTriangles.push(t)
  }
  const triOffsets = new Uint32Array(skirtTriangles)

  // NeDO receives a compact manifold-like cloth patch. The active union already
  // contains every endpoint of every triangle touching a mobile skirt vertex, so
  // these triangles can be remapped without exposing unrelated body vertices.
  const clothTriList: number[] = []
  for (let ti = 0; ti < triOffsets.length; ti++) {
    const t = triOffsets[ti]
    const a = slotAct[ia[t]], b = slotAct[ia[t + 1]], c = slotAct[ia[t + 2]]
    if (a >= 0 && b >= 0 && c >= 0 && a !== b && b !== c && c !== a) clothTriList.push(a, b, c)
  }
  const clothTriangles = new Uint32Array(clothTriList)
  const pinnedVertices = new Uint32Array(activeList.filter(i => mobility[i] <= 0.015).map(i => slotAct[i]))
  const mobileVertices = new Uint32Array(activeList.filter(i => mobility[i] > 0.015).map(i => slotAct[i]))

  const rawUL = [options.rawBone('leftUpperLeg'), options.rawBone('rightUpperLeg')]
  const rawLL = [options.rawBone('leftLowerLeg'), options.rawBone('rightLowerLeg')]
  const boneM = bones.map(() => new T.Matrix4())
  const skinBase = new T.Vector3(), skinQ = new T.Vector3(), skinSum = new T.Vector3()
  const invWorld = new T.Matrix4(), curL = new T.Vector3(), finL = new T.Vector3(), fwdWork = new T.Vector3()
  const segScratch = new Float64Array(4), pushPoint = new T.Vector3(), outPoint = new T.Vector3()
  const triP0 = new T.Vector3(), triP1 = new T.Vector3(), triP2 = new T.Vector3(), triCent = new T.Vector3(), triOut = new T.Vector3()
  const pushAcc = new Float32Array(nAct * 3)
  const uNow = [new T.Vector3(), new T.Vector3()], kNow = [new T.Vector3(), new T.Vector3()]

  function fastSkinActive() {
    root.updateMatrixWorld(true)
    mesh.skeleton.update()
    for (let b = 0; b < nb; b++) boneM[b].multiplyMatrices(bones[b].matrixWorld, mesh.skeleton.boneInverses[b])
    const base = skinBase, q = skinQ, sum = skinSum
    for (let s = 0; s < nAct; s++) {
      base.set(baseWorld[s * 3], baseWorld[s * 3 + 1], baseWorld[s * 3 + 2])
      sum.set(0, 0, 0)
      for (let k = 0; k < 4; k++) {
        const w = sWeight[s * 4 + k], b = sBone[s * 4 + k]
        if (w > 0 && b < nb) sum.addScaledVector(q.copy(base).applyMatrix4(boneM[b]), w)
      }
      currentW[s * 3] = sum.x; currentW[s * 3 + 1] = sum.y; currentW[s * 3 + 2] = sum.z
    }
  }

  function collisions(mode: 'sit' | 'type', anchor: DeskAnchor) {
    if (rawUL[0]) rawUL[0].getWorldPosition(uNow[0])
    if (rawUL[1]) rawUL[1].getWorldPosition(uNow[1])
    if (rawLL[0]) rawLL[0].getWorldPosition(kNow[0])
    if (rawLL[1]) rawLL[1].getWorldPosition(kNow[1])
    const segs = [
      [uNow[0].x, uNow[0].y, uNow[0].z, kNow[0].x, kNow[0].y, kNow[0].z],
      [uNow[1].x, uNow[1].y, uNow[1].z, kNow[1].x, kNow[1].y, kNow[1].z],
    ]
    for (let s = 0; s < nAct; s++) {
      const gi = globalAct[s]
      const mob = mobility[gi]
      if (mob <= 0.001) continue
      const px = work[s * 3], py = work[s * 3 + 1], pz = work[s * 3 + 2]
      let ox = px, oy = py, oz = pz
      if (mode === 'type' || mode === 'sit') {
        let bestD = Infinity, bestCx = 0, bestCy = 0, bestCz = 0
        for (let j = 0; j < 2; j++) {
          const sg = segs[j]
          closestSegmentScalar(px, py, pz, sg[0], sg[1], sg[2], sg[3], sg[4], sg[5], segScratch)
          if (segScratch[3] < bestD) {
            bestD = segScratch[3]
            bestCx = segScratch[0]; bestCy = segScratch[1]; bestCz = segScratch[2]
          }
        }
        const minR = 0.068
        if (bestD < minR && bestD > 1e-5) {
          ox = bestCx + (px - bestCx) * (minR / bestD)
          oy = bestCy + (py - bestCy) * (minR / bestD)
          oz = bestCz + (pz - bestCz) * (minR / bestD)
        }
      }
      if (anchor.armrests) {
        pushPoint.set(ox, oy, oz)
        for (const box of anchor.armrests) {
          projectPointArmrest(pushPoint, box, 0.008, outPoint)
          pushPoint.copy(outPoint)
        }
        ox = outPoint.x; oy = outPoint.y; oz = outPoint.z
      }
      work[s * 3] += (ox - px) * mob
      work[s * 3 + 1] += (oy - py) * mob
      work[s * 3 + 2] += (oz - pz) * mob
    }
  }

  function edgePass(stiffness: number, anchorAttract = 0) {
    for (let k = 0; k < m; k++) {
      const a = eaS[k], b = ebS[k]
      const wa = eMA[k], wb = eMB[k]
      const wsum = wa + wb
      if (wsum <= 1e-6) continue
      const ax = a * 3, bx = b * 3
      const dx = work[bx] - work[ax], dy = work[bx + 1] - work[ax + 1], dz = work[bx + 2] - work[ax + 2]
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (len < 1e-7) continue
      const rest = eL[k]
      // Allow modest cloth slack (up to ~10%) while forbidding sharp elongation.
      const target = rest * 1.04
      const err = (len - target) / len
      if (Math.abs(err) < 0.015) continue
      const f = stiffness * err
      const fa = wa / wsum, fb = wb / wsum
      work[ax] += dx * f * fa; work[ax + 1] += dy * f * fa; work[ax + 2] += dz * f * fa
      work[bx] -= dx * f * fb; work[bx + 1] -= dy * f * fb; work[bx + 2] -= dz * f * fb
    }
    if (anchorAttract > 0) {
      for (let s = 0; s < nAct; s++) {
        const mob = mobility[globalAct[s]]
        if (mob <= 0) continue
        const w = anchorAttract * mob
        work[s * 3] += (desired[s * 3] - work[s * 3]) * w
        work[s * 3 + 1] += (desired[s * 3 + 1] - work[s * 3 + 1]) * w
        work[s * 3 + 2] += (desired[s * 3 + 2] - work[s * 3 + 2]) * w
      }
    }
  }

  let lastAnchor: DeskAnchor | null = null
  let lastStats: PoseStats | null = null
  let lastSolveMs = 0
  let lastProfile = { skin: 0, setup: 0, edges: 0, pointCollisions: 0, triangleCollisions: 0, write: 0 }

  function triangleCollisionPass(anchor: DeskAnchor, margin: number) {
    if (!anchor.armrests?.length) return
    pushAcc.fill(0)
    for (let ti = 0; ti < triOffsets.length; ti++) {
      const t = triOffsets[ti]
      const sa = slotAct[ia[t]], sb = slotAct[ia[t + 1]], sc = slotAct[ia[t + 2]]
      if (sa < 0 || sb < 0 || sc < 0) continue
      triP0.set(work[sa * 3], work[sa * 3 + 1], work[sa * 3 + 2])
      triP1.set(work[sb * 3], work[sb * 3 + 1], work[sb * 3 + 2])
      triP2.set(work[sc * 3], work[sc * 3 + 1], work[sc * 3 + 2])
      for (const box of anchor.armrests) {
        if (!triangleOBB(triP0, triP1, triP2, box, margin)) continue
        triCent.copy(triP0).add(triP1).add(triP2).multiplyScalar(1 / 3)
        projectPointArmrest(triCent, box, margin + 0.008, triOut)
        const dx = (triOut.x - triCent.x) * 0.45, dy = (triOut.y - triCent.y) * 0.45, dz = (triOut.z - triCent.z) * 0.45
        const m0 = mobility[globalAct[sa]], m1 = mobility[globalAct[sb]], m2 = mobility[globalAct[sc]]
        pushAcc[sa * 3] += dx * m0; pushAcc[sa * 3 + 1] += dy * m0; pushAcc[sa * 3 + 2] += dz * m0
        pushAcc[sb * 3] += dx * m1; pushAcc[sb * 3 + 1] += dy * m1; pushAcc[sb * 3 + 2] += dz * m1
        pushAcc[sc * 3] += dx * m2; pushAcc[sc * 3 + 1] += dy * m2; pushAcc[sc * 3 + 2] += dz * m2
      }
    }
    for (let s = 0; s < nAct; s++) {
      work[s * 3] += pushAcc[s * 3]
      work[s * 3 + 1] += pushAcc[s * 3 + 1]
      work[s * 3 + 2] += pushAcc[s * 3 + 2]
    }
  }

  const report: ClaudeSkirtReport = {
    ok: true, skirtMobileVertices: mobileList.length, legSkinWeightModified, constrainedEdges: m,
    solveCount: 0, cacheHits: 0, lastSolveMs: 0,
  }
  const sigBones = [
    rawBoneFn('hips'),
    rawBoneFn('leftUpperLeg'), rawBoneFn('leftLowerLeg'), rawBoneFn('leftFoot'),
    rawBoneFn('rightUpperLeg'), rawBoneFn('rightLowerLeg'), rawBoneFn('rightFoot'),
  ].filter((o): o is T.Object3D => o !== null)
  let lastSigMode: 'sit' | 'type' | null = null
  let lastSigHash = 0
  function poseHash() {
    root.updateMatrixWorld(true)
    let h = 2166136261
    const idxs = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14]
    for (const b of sigBones) {
      const e = b.matrixWorld.elements
      for (const k of idxs) h = Math.imul(h ^ Math.round(e[k] * 10000), 16777619)
    }
    return h
  }

  function apply(mode: 'sit' | 'type', stats: PoseStats, anchor: DeskAnchor) {
    lastAnchor = anchor
    lastStats = stats
    const sig = poseHash()
    if (mode === lastSigMode && sig === lastSigHash) {
      report.cacheHits = (report.cacheHits ?? 0) + 1
      return
    }
    const t0 = performance.now()
    const p0 = performance.now()
    fastSkinActive()
    const p1 = performance.now()
    const fwd = fwdWork.copy(anchor.forward).setY(0).normalize()
    const forwardPull = forwardPullDefault
    const liftPull = liftPullDefault
    for (let s = 0; s < nAct; s++) {
      const gi = globalAct[s]
      const mob = mobility[gi]
      work[s * 3] = currentW[s * 3]; work[s * 3 + 1] = currentW[s * 3 + 1]; work[s * 3 + 2] = currentW[s * 3 + 2]
      const sDown = clamp((hipsBind.y - restP[gi * 3 + 1]) / legRef, 0, 1.4)
      desired[s * 3] = currentW[s * 3] + fwd.x * forwardPull * sDown * mob
      desired[s * 3 + 1] = currentW[s * 3 + 1] + liftPull * sDown * mob
      desired[s * 3 + 2] = currentW[s * 3 + 2] + fwd.z * forwardPull * sDown * mob
      work[s * 3] += (desired[s * 3] - currentW[s * 3]) * 0.55 * mob
      work[s * 3 + 1] += (desired[s * 3 + 1] - currentW[s * 3 + 1]) * 0.55 * mob
      work[s * 3 + 2] += (desired[s * 3 + 2] - currentW[s * 3 + 2]) * 0.55 * mob
    }

    const p2 = performance.now()
    let edgesMs = 0, pointsMs = 0, trisMs = 0
    for (let cycle = 0; cycle < 4; cycle++) {
      const e0 = performance.now()
      edgePass(0.8, 0.025)
      edgePass(0.8, 0)
      const e1 = performance.now()
      collisions(mode, anchor)
      const e2 = performance.now()
      edgesMs += e1 - e0
      pointsMs += e2 - e1
    }
    const t1 = performance.now()
    triangleCollisionPass(anchor, 0.003)
    const t2 = performance.now()
    const e3 = performance.now()
    edgePass(0.55, 0)
    const t3 = performance.now()
    triangleCollisionPass(anchor, 0.002)
    const t4 = performance.now()
    const e4 = performance.now()
    edgePass(0.35, 0)
    const e5 = performance.now()
    edgesMs += (e5 - e4) + (e3 - t2)
    trisMs += (t2 - t1) + (t4 - t3)

    const w0 = performance.now()
    invWorld.copy(mesh.matrixWorld).invert()
    for (let s = 0; s < nAct; s++) {
      const gi = globalAct[s]
      curL.set(currentW[s * 3], currentW[s * 3 + 1], currentW[s * 3 + 2]).applyMatrix4(invWorld)
      finL.set(work[s * 3], work[s * 3 + 1], work[s * 3 + 2]).applyMatrix4(invWorld)
      deltaAttr.setXYZ(gi, finL.x - curL.x, finL.y - curL.y, finL.z - curL.z)
    }
    deltaAttr.needsUpdate = true

    lastSolveMs = performance.now() - t0
    lastSigMode = mode
    lastSigHash = sig
    report.solveCount = (report.solveCount ?? 0) + 1
    report.lastSolveMs = lastSolveMs
    lastProfile = { skin: p1 - p0, setup: p2 - p1, edges: edgesMs, pointCollisions: pointsMs, triangleCollisions: trisMs, write: lastSolveMs ? performance.now() - w0 : 0 }
  }

  function exactPositions() {
    root.updateMatrixWorld(true)
    mesh.skeleton.update()
    mesh.updateMatrixWorld(true)
    const out = new Float32Array(n * 3), v = new T.Vector3()
    for (let i = 0; i < n; i++) {
      mesh.getVertexPosition(i, v)
      v.x += deltaAttr.getX(i); v.y += deltaAttr.getY(i); v.z += deltaAttr.getZ(i)
      v.applyMatrix4(mesh.matrixWorld)
      out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z
    }
    return out
  }

  function getClothPositions(out: Float32Array) {
    fastSkinActive()
    if (out.length !== nAct * 3) throw new Error('cloth position buffer length mismatch')
    out.set(currentW)
  }

  function applyClothPositions(positions: Float32Array) {
    if (positions.length !== nAct * 3) return
    // Refresh the skinned pose first. The NeDO snapshot is world-space while the
    // render correction is injected after Three.js skinning in mesh-local space.
    fastSkinActive()
    invWorld.copy(mesh.matrixWorld).invert()
    for (const slot of mobileVertices) {
      const gi = globalAct[slot]
      curL.set(currentW[slot * 3], currentW[slot * 3 + 1], currentW[slot * 3 + 2]).applyMatrix4(invWorld)
      finL.set(positions[slot * 3], positions[slot * 3 + 1], positions[slot * 3 + 2]).applyMatrix4(invWorld)
      deltaAttr.setXYZ(gi, finL.x - curL.x, finL.y - curL.y, finL.z - curL.z)
    }
    deltaAttr.needsUpdate = true
  }

  function audit(): ClaudeSkirtAudit {
    const pos = exactPositions()
    const targetEdgesCm = TARGET_PAIRS.map(([a, b]) => Math.hypot(
      pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2],
    ) * 100)
    const ratios: number[] = [], lengths: number[] = []
    let maxRatio = 0, maxResidual = 0
    for (let k = 0; k < m; k++) {
      const a = eA[k], b = eB[k]
      const lp = Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2])
      const ratio = lp / eL[k]
      ratios.push(ratio); lengths.push(lp * 100)
      maxRatio = Math.max(maxRatio, ratio)
      maxResidual = Math.max(maxResidual, Math.abs(lp - eL[k]) * 100)
    }
    ratios.sort((a, b) => a - b); lengths.sort((a, b) => a - b)
    const q = (arr: number[], f: number) => arr.length ? arr[Math.floor((arr.length - 1) * f)] : 0

    let skirtHits = 0, triHits = 0
    if (lastAnchor?.armrests) {
      for (const gi of mobileList) {
        const p = new T.Vector3(pos[gi * 3], pos[gi * 3 + 1], pos[gi * 3 + 2])
        for (const box of lastAnchor.armrests) if (insideOBB(p, box, -0.001)) { skirtHits++; break }
      }
      for (let ti = 0; ti < triOffsets.length; ti++) {
        const t = triOffsets[ti]
        const a = ia[t], b = ia[t + 1], c = ia[t + 2]
        const p0 = new T.Vector3(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2])
        const p1 = new T.Vector3(pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2])
        const p2 = new T.Vector3(pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2])
        for (const box of lastAnchor.armrests) if (triangleOBB(p0, p1, p2, box, 0)) { triHits++; break }
      }
    }

    let progressL = 0, progressR = 0
    if (lastAnchor && lastStats) {
      const fwd = lastAnchor.forward.clone().setY(0).normalize()
      const charX = new T.Vector3().crossVectors(UP, fwd).normalize()
      const sideProg = (sign: number, upper: T.Object3D | null, lower: T.Object3D | null) => {
        const u = worldPos(upper), k = worldPos(lower)
        const hipF = u.clone().sub(lastAnchor!.seatAnchor).dot(fwd)
        const kneeF = k.clone().sub(lastAnchor!.seatAnchor).dot(fwd)
        const vals: number[] = []
        for (const gi of mobileList) {
          const p = new T.Vector3(pos[gi * 3], pos[gi * 3 + 1], pos[gi * 3 + 2])
          const lat = p.clone().sub(lastAnchor!.seatAnchor).dot(charX)
          if (lat * sign <= 0.015) continue
          vals.push(p.clone().sub(lastAnchor!.seatAnchor).dot(fwd))
        }
        vals.sort((a, b) => a - b)
        return (q(vals, 0.85) - hipF) / Math.max(0.1, kneeF - hipF)
      }
      progressL = sideProg(1, rawBoneFn('leftUpperLeg'), rawBoneFn('leftLowerLeg'))
      progressR = sideProg(-1, rawBoneFn('rightUpperLeg'), rawBoneFn('rightLowerLeg'))
    }

    let maxCorr = 0, sumCorr = 0
    for (let s = 0; s < nAct; s++) {
      const gi = globalAct[s]
      const d = Math.hypot(deltaAttr.getX(gi), deltaAttr.getY(gi), deltaAttr.getZ(gi)) * 100
      maxCorr = Math.max(maxCorr, d); sumCorr += d
    }
    return {
      targetEdgesCm, skirtEdgeCount: ratios.length,
      skirtEdgeRatioP50: q(ratios, .5), skirtEdgeRatioP95: q(ratios, .95), skirtEdgeRatioP99: q(ratios, .99),
      skirtEdgeMaxRatio: maxRatio, skirtEdgeCurrentP95Cm: q(lengths, .95), skirtEdgeCurrentMaxCm: q(lengths, 1),
      maxEdgeResidualCm: maxResidual,
      skirtArmrestVertexHits: skirtHits, armrestTriangleHits: triHits,
      skirtSideProgressLeft: progressL, skirtSideProgressRight: progressR,
      maxCorrectionCm: maxCorr, meanCorrectionCm: nAct ? sumCorr / nAct : 0, lastSolveMs, profileMs: lastProfile,
    }
  }

  // Populate the initial world-space skin pose before exposing the NeDO source.
  // The correction is normally applied immediately after construction, but the
  // async sidecar may start before the first animation frame.
  fastSkinActive()
  return {
    report,
    apply,
    audit,
    clothSource: {
      positions: new Float32Array(currentW),
      triangles: clothTriangles,
      pinnedVertices,
      mobileVertices,
      getPositions: getClothPositions,
      applyPositions: applyClothPositions,
    },
    dispose: () => {
      for (const undo of undoMaterials) undo()
      geo.deleteAttribute('aClaudePoseDelta')
    },
  }
}
