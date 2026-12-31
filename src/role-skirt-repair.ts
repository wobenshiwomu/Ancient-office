import * as T from 'three'

/**
 * Role-scoped lower-body / skirt weight repair.
 *
 * Root cause (verified on the shipped role VRMs): below the hips the skirt cloth
 * and the upper-leg surface carry hard, mixed weight boundaries between `Hips`
 * and the leg chain (`LeftUpLeg`/`RightUpLeg`/`LeftLeg`/`RightLeg`). When a
 * character sits, the thigh/shin transforms diverge from `Hips` by tens of
 * centimetres while adjacent vertices keep almost the same bind position, so
 * short edges stretch 3x-15x and the cloth visibly tears.
 *
 * Fix: replace only the lower-body channels of the vertices in a topologically
 * classified lower-body domain with a smooth anatomical field:
 *   - `Hips` fades into `UpLeg` around the hip joint (where the two transforms
 *     agree, so the transition is safe),
 *   - `UpLeg` fades into `LowerLeg` around the knee joint,
 *   - left/right sides blend smoothly across the mid-line,
 *   - cloth that is far from the leg axes stays `Hips`-anchored (with a mild
 *     leg follow) while geometry that hugs the leg axes follows the leg chain.
 * The lower-body domain is the set of vertices below the hips whose weights are
 * dominated by the lower body (arm < 0.08, spine < 0.34, neck < 0.03, lower-body
 * sum >= 0.65) and that keep at most 3 non-lower influences. The domain is split
 * into connected components over *short* edges (index edges <= 4.5 cm plus
 * welded 1.5 mm seams); components of < 4 vertices are ignored. Each component
 * is classified from its bind geometry and weight distribution: pieces that hug
 * the leg axes, carry foot weights, sit below the knee, or were leg-weighted
 * follow the leg chain; far, Hips-dominated skirt panels stay draped from the
 * pelvis (38% leg follow). Because the classification is per component, no
 * weight cliff is introduced inside a piece of cloth.
 *
 * Non-lower-body channels (spine, arms, neck, feet, auxiliary) are preserved
 * verbatim per vertex; the remaining lower-body mass is redistributed over
 * {Hips, UpLeg, LowerLeg}. Only `skinIndex`/`skinWeight` are written; every row
 * stays normalised with <= 4 influences. The target depends only on bind
 * geometry and the preserved channels, and the component classification is a
 * fixed point on the shipped models, so a second call rewrites 0 rows
 * (idempotent) and the repair is pose-independent.
 */

export const ROLE_SKIRT_REPAIR_SCOPE = ['kimi', 'minimax', 'gpt', 'glm', 'gemini'] as const
export const ROLE_SKIRT_REPAIR_SKIP = ['doubao', 'deepseek', 'qwen', 'grok', 'claude', 'custom'] as const

export const STRETCH_THRESHOLD = 2.5
export const MIN_EDGE_LENGTH = 0.008

export type StretchStats = {
  /** Number of evaluated edges stretched beyond the threshold. */
  edgesOverThreshold: number
  /** Largest post-skinning length ratio on the evaluated edges (1 = rigid). */
  maxStretch: number
  /** Number of edges that passed the minimum bind-length filter. */
  edgesEvaluated: number
}

export type RoleSkirtRepairReport = {
  ok: boolean
  roleId: string
  skipped: boolean
  reason: string
  threshold: number
  minEdgeLength: number
  /** Number of vertices whose skinIndex/skinWeight row was rewritten. */
  modifiedVertices: number
  /** Vertices classified into the lower-body repair domain. */
  supportingVertices: number
  /** Vertices in the lower-body domain that were already at the target. */
  unchangedVertices: number
  /** Number of connected lower-body components that were repaired. */
  repairedComponents: number
  before: { skirt: StretchStats; all: StretchStats }
  after: { skirt: StretchStats; all: StretchStats }
  /** Relative reduction of >threshold skirt-scope edges, 0..1. */
  skirtReduction: number
  /** Relative reduction of >threshold edges over the whole mesh, 0..1. */
  allReduction: number
  /** Pose state used for the before/after metrics. */
  poseSource: 'current'
}

const LOWER_NAMES = ['Hips', 'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg'] as const
const FOOT_NAMES = ['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase'] as const

function smoothstep(e0: number, e1: number, x: number): number {
  if (e0 === e1) return x < e0 ? 0 : 1
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

function distToSegment(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const l2 = abx * abx + aby * aby + abz * abz || 1e-12
  let t = (apx * abx + apy * aby + apz * abz) / l2
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = apx - t * abx, dy = apy - t * aby, dz = apz - t * abz
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function emptyStats(): StretchStats {
  return { edgesOverThreshold: 0, maxStretch: 0, edgesEvaluated: 0 }
}

function emptyReport(roleId: string, skipped: boolean, reason: string, ok: boolean): RoleSkirtRepairReport {
  return {
    ok,
    roleId,
    skipped,
    reason,
    threshold: STRETCH_THRESHOLD,
    minEdgeLength: MIN_EDGE_LENGTH,
    modifiedVertices: 0,
    supportingVertices: 0,
    unchangedVertices: 0,
    repairedComponents: 0,
    before: { skirt: emptyStats(), all: emptyStats() },
    after: { skirt: emptyStats(), all: emptyStats() },
    skirtReduction: 0,
    allReduction: 0,
    poseSource: 'current',
  }
}

type RootLike = T.Object3D & { scene?: T.Object3D; root?: T.Object3D; humanoid?: unknown }
type AvatarLike = RootLike | { root?: T.Object3D; scene?: T.Object3D; humanoid?: unknown; meta?: unknown }

function resolveRoot(avatarOrRoot: AvatarLike): T.Object3D | null {
  const a = avatarOrRoot as RootLike
  const candidates = [a?.scene, a?.root, a]
  for (const c of candidates) {
    if (c && (c as T.Object3D).isObject3D) return c as T.Object3D
  }
  return null
}

type MeshInfo = {
  mesh: T.SkinnedMesh
  position: T.BufferAttribute | T.InterleavedBufferAttribute
  skinIndex: T.BufferAttribute | T.InterleavedBufferAttribute
  skinWeight: T.BufferAttribute | T.InterleavedBufferAttribute
  index: ArrayLike<number>
  n: number
}

function pickMainMesh(root: T.Object3D): MeshInfo | null {
  const meshes: T.SkinnedMesh[] = []
  root.traverse((o) => {
    if ((o as T.SkinnedMesh).isSkinnedMesh) meshes.push(o as T.SkinnedMesh)
  })
  let best: MeshInfo | null = null
  for (const mesh of meshes) {
    const geo = mesh.geometry
    const position = geo?.attributes?.position
    const skinIndex = geo?.attributes?.skinIndex
    const skinWeight = geo?.attributes?.skinWeight
    const index = geo?.index?.array
    if (!position || !skinIndex || !skinWeight || !index || !mesh.skeleton?.bones?.length) continue
    if (!best || position.count > best.n) {
      best = { mesh, position, skinIndex, skinWeight, index, n: position.count }
    }
  }
  return best
}

function readRow(attr: T.BufferAttribute | T.InterleavedBufferAttribute, i: number, k: number): number {
  return attr.getComponent(i, k)
}

function writeRow(
  siAttr: T.BufferAttribute | T.InterleavedBufferAttribute,
  swAttr: T.BufferAttribute | T.InterleavedBufferAttribute,
  i: number, bones: ArrayLike<number>, weights: ArrayLike<number>,
): void {
  for (let k = 0; k < 4; k++) {
    siAttr.setComponent(i, k, k < bones.length ? bones[k] : 0)
    swAttr.setComponent(i, k, k < weights.length ? weights[k] : 0)
  }
}

/**
 * Repair the role skirt / lower-body deformation weights in place.
 *
 * @param roleId role identifier (`kimi`, `minimax`, `gpt`, `glm`, `gemini` are in scope).
 * @param avatarOrRoot loaded VRM avatar (`{ scene | root, humanoid, meta }`) or a raw three.js root.
 * @returns JSON-serializable report; out-of-scope roles are a no-op (`skipped: true`).
 */
export function repairRoleSkirt(roleId: string, avatarOrRoot: AvatarLike): RoleSkirtRepairReport {
  const normalized = String(roleId ?? '').trim().toLowerCase()
  if (!(ROLE_SKIRT_REPAIR_SCOPE as readonly string[]).includes(normalized)) {
    return emptyReport(normalized, true, (ROLE_SKIRT_REPAIR_SKIP as readonly string[]).includes(normalized) ? 'out-of-scope-role' : 'unsupported-role', true)
  }
  try {
    return repairInScope(normalized, avatarOrRoot)
  } catch (err) {
    return emptyReport(normalized, false, `error: ${err instanceof Error ? err.message : String(err)}`, false)
  }
}

function repairInScope(roleId: string, avatarOrRoot: AvatarLike): RoleSkirtRepairReport {
  const root = resolveRoot(avatarOrRoot)
  if (!root) return emptyReport(roleId, false, 'no-three-root', false)
  root.updateMatrixWorld(true)
  const info = pickMainMesh(root)
  if (!info) return emptyReport(roleId, false, 'no-skinned-mesh', false)

  const { mesh, n } = info
  const { bones } = mesh.skeleton
  const nb = bones.length
  const bindM = mesh.bindMatrix
  const bindInv = mesh.skeleton.boneInverses
  const bindBonePos = (slot: number) => {
    const m = bindInv[slot].clone().invert()
    return new T.Vector3().setFromMatrixPosition(m).applyMatrix4(bindM)
  }
  const rawName = (b: T.Bone) => b.name.replace(/^mixamorig/i, '')
  const find = (target: string) => {
    for (let i = 0; i < bones.length; i++) if (rawName(bones[i]) === target) return i
    for (let i = 0; i < bones.length; i++) if (rawName(bones[i]).toLowerCase() === target.toLowerCase()) return i
    return -1
  }
  const sHips = find(LOWER_NAMES[0]), sLU = find(LOWER_NAMES[1]), sRU = find(LOWER_NAMES[2]), sLL = find(LOWER_NAMES[3]), sRL = find(LOWER_NAMES[4])
  if (sHips < 0 || sLU < 0 || sRU < 0 || sLL < 0 || sRL < 0) return emptyReport(roleId, false, 'missing-lower-body-bones', false)
  const footSet = new Set<number>(FOOT_NAMES.map(find).filter((s) => s >= 0))
  const armSet = new Set<number>(), spineSet = new Set<number>(), neckSet = new Set<number>()
  const lowerSet = new Set<number>([sHips, sLU, sRU, sLL, sRL])
  for (let i = 0; i < nb; i++) {
    const nm = rawName(bones[i])
    if (/Shoulder|Arm|Hand/i.test(nm)) armSet.add(i)
    else if (/Spine|Chest/i.test(nm)) spineSet.add(i)
    else if (/Neck|Head/i.test(nm)) neckSet.add(i)
  }

  // ---- Bind skeleton frame (matches the audit scripts). ----
  const hipBone = bindBonePos(sHips)
  const hipL = bindBonePos(sLU), hipR = bindBonePos(sRU)
  const kneeL = bindBonePos(sLL), kneeR = bindBonePos(sRL)
  const lf = find('LeftFoot'), rf = find('RightFoot')
  const ankLp = lf >= 0 ? bindBonePos(lf) : kneeL
  const ankRp = rf >= 0 ? bindBonePos(rf) : kneeR
  const tl = find('LeftToeBase'), tr = find('RightToeBase')
  const toeL = tl >= 0 ? bindBonePos(tl) : null
  const toeR = tr >= 0 ? bindBonePos(tr) : null
  const hipMid = hipL.clone().add(hipR).multiplyScalar(0.5)
  const leftDir = hipL.clone().sub(hipR).setY(0)
  if (leftDir.lengthSq() < 1e-8) leftDir.set(1, 0, 0)
  leftDir.normalize()
  const fwdDir = new T.Vector3()
  if (toeL) fwdDir.add(toeL.clone().sub(ankLp))
  if (toeR) fwdDir.add(toeR.clone().sub(ankRp))
  fwdDir.setY(0)
  if (fwdDir.lengthSq() < 1e-8) fwdDir.set(0, 0, 1)
  fwdDir.normalize()
  fwdDir.addScaledVector(leftDir, -fwdDir.dot(leftDir))
  if (fwdDir.lengthSq() < 1e-8) fwdDir.set(0, 0, 1)
  fwdDir.normalize()
  const hipsYRel = hipBone.y - hipMid.y
  const kneeYRel = (kneeL.y + kneeR.y) * 0.5 - hipMid.y
  const ankleYRel = (ankLp.y + ankRp.y) * 0.5 - hipMid.y

  // ---- Read weights and bind coordinates. ----
  const origSi = new Int32Array(n * 4)
  const origSw = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      origSi[i * 4 + k] = readRow(info.skinIndex, i, k) | 0
      origSw[i * 4 + k] = readRow(info.skinWeight, i, k)
    }
  }

  const coord = new Float32Array(n * 3) // x: left+, y: up from hipMid, z: forward
  const dLeg = new Float32Array(n)
  const v = new T.Vector3()
  const pos = info.position
  for (let i = 0; i < n; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(bindM)
    const dx = v.x - hipMid.x, dz = v.z - hipMid.z
    coord[i * 3] = dx * leftDir.x + dz * leftDir.z
    coord[i * 3 + 1] = v.y - hipMid.y
    coord[i * 3 + 2] = dx * fwdDir.x + dz * fwdDir.z
    const dL = Math.min(
      distToSegment(v.x, v.y, v.z, hipL.x, hipL.y, hipL.z, kneeL.x, kneeL.y, kneeL.z),
      distToSegment(v.x, v.y, v.z, kneeL.x, kneeL.y, kneeL.z, ankLp.x, ankLp.y, ankLp.z),
    )
    const dR = Math.min(
      distToSegment(v.x, v.y, v.z, hipR.x, hipR.y, hipR.z, kneeR.x, kneeR.y, kneeR.z),
      distToSegment(v.x, v.y, v.z, kneeR.x, kneeR.y, kneeR.z, ankRp.x, ankRp.y, ankRp.z),
    )
    dLeg[i] = Math.min(dL, dR)
  }

  // ---- Per-vertex classification: lower-body domain D + preserved non-lower channels. ----
  // D membership depends only on geometry and the *preserved* channels, so it is
  // stable across calls (idempotency).
  const inDomain = new Uint8Array(n)
  const otherRows: { bones: number[]; weights: number[] }[] = new Array(n)
  for (let i = 0; i < n; i++) {
    let wLower = 0, wArm = 0, wSpine = 0, wNeck = 0
    const ob: number[] = [], ow: number[] = []
    let nonLowerCount = 0
    for (let k = 0; k < 4; k++) {
      const s = origSi[i * 4 + k], w = origSw[i * 4 + k]
      if (w <= 0) continue
      if (lowerSet.has(s)) { wLower += w; continue }
      // Every non-lower channel (feet, arms, spine, neck, auxiliary) is preserved
      // verbatim; up to 3 such influences leave at least one lower-body slot.
      if (armSet.has(s)) wArm += w
      else if (spineSet.has(s)) wSpine += w
      else if (neckSet.has(s)) wNeck += w
      ob.push(s); ow.push(w); nonLowerCount++
    }
    otherRows[i] = { bones: ob, weights: ow }
    const y = coord[i * 3 + 1]
    if (
      y <= hipsYRel + 0.012 && y >= ankleYRel - 0.18 &&
      wArm < 0.08 && wNeck < 0.03 && wSpine < 0.34 &&
      wLower >= 0.65 && nonLowerCount <= 3
    ) inDomain[i] = 1
  }

  // ---- Short-edge topology: index edges (<= 4.5 cm) plus welded seams (<= 1.5 mm). ----
  const maxEdge = 0.045
  const nbrSets: Set<number>[] = new Array(n)
  const addEdge = (a: number, b: number) => {
    if (a === b || !inDomain[a] || !inDomain[b]) return
    let sa = nbrSets[a]
    if (!sa) { sa = new Set<number>(); nbrSets[a] = sa }
    let sb = nbrSets[b]
    if (!sb) { sb = new Set<number>(); nbrSets[b] = sb }
    sa.add(b); sb.add(a)
  }
  const idx = info.index
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2]
    if (!inDomain[a] && !inDomain[b] && !inDomain[c]) continue
    const pairs: [number, number][] = [[a, b], [b, c], [c, a]]
    for (const [p, q] of pairs) {
      if (!inDomain[p] || !inDomain[q]) continue
      const d = Math.hypot(
        coord[p * 3] - coord[q * 3],
        coord[p * 3 + 1] - coord[q * 3 + 1],
        coord[p * 3 + 2] - coord[q * 3 + 2],
      )
      if (d <= maxEdge) addEdge(p, q)
    }
  }
  // Weld split vertices that sit at the same bind position (UV / material seams).
  const weld = 0.0015
  const grid = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    if (!inDomain[i]) continue
    const key = `${Math.round(coord[i * 3] / weld)},${Math.round(coord[i * 3 + 1] / weld)},${Math.round(coord[i * 3 + 2] / weld)}`
    const cell = grid.get(key)
    if (cell) { for (const j of cell) addEdge(i, j); cell.push(i) } else grid.set(key, [i])
  }
  // Adjacency CSR over domain vertices.
  const adjStart = new Int32Array(n + 1)
  for (let i = 0; i < n; i++) adjStart[i + 1] = adjStart[i] + (nbrSets[i]?.size ?? 0)
  const adjList = new Int32Array(adjStart[n])
  for (let i = 0; i < n; i++) {
    const s = nbrSets[i]
    if (!s) continue
    let k = adjStart[i]
    for (const j of s) adjList[k++] = j
  }

  // ---- Connected components over short edges; drop tiny disconnected fragments. ----
  const comp = new Int32Array(n).fill(-1)
  const comps: { id: number; verts: number[]; meanDleg: number; meanWHips: number; meanWFoot: number; meanY: number; footVerts: number }[] = []
  const queue: number[] = []
  for (let i = 0; i < n; i++) {
    if (!inDomain[i] || comp[i] !== -1) continue
    const id = comps.length
    queue.length = 0
    queue.push(i)
    comp[i] = id
    let dSum = 0, wHSum = 0, wFootSum = 0, ySum = 0, footVerts = 0
    for (let h = 0; h < queue.length; h++) {
      const u = queue[h]
      dSum += dLeg[u]
      ySum += coord[u * 3 + 1]
      let fw = 0
      for (let k = 0; k < 4; k++) if (footSet.has(origSi[u * 4 + k])) fw += origSw[u * 4 + k]
      if (fw > 0.02) footVerts++
      for (let k = 0; k < 4; k++) {
        if (origSi[u * 4 + k] === sHips) wHSum += origSw[u * 4 + k]
        if (footSet.has(origSi[u * 4 + k])) wFootSum += origSw[u * 4 + k]
      }
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const w = adjList[k]
        if (comp[w] === -1) { comp[w] = id; queue.push(w) }
      }
    }
    const verts = queue.slice()
    if (verts.length < 4) {
      for (const u of verts) { inDomain[u] = 0; comp[u] = -2 }
      continue
    }
    comps.push({ id, verts, meanDleg: dSum / verts.length, meanWHips: wHSum / verts.length, meanWFoot: wFootSum / verts.length, meanY: ySum / verts.length, footVerts })
  }

  // ---- Target field: anatomical lower-body weights (absolute, sum = 1 - otherMass). ----
  // Component-classified near/far behaviour: leg-hugging components follow the leg
  // chain fully; cloth far from the leg axes stays Hips-anchored with a mild leg follow.
  const target = new Float32Array(n * 5) // Hips, LU, RU, LL, RL
  const FAR_FOLLOW = 0.38
  for (const c of comps) {
    // Component classification: pieces hugging the leg axes (leg skin, tights,
    // footwear uppers, a leg-hugging layer) follow the leg chain; panels that are
    // far from the legs and/or were Hips-dominated stay draped from the pelvis.
    const hasFoot = c.footVerts >= 2 || c.meanWFoot > 0.001
    const belowKneeLeg = c.meanY < kneeYRel + 0.03 && c.meanDleg < 0.1
    const near = c.meanDleg < 0.065 || (c.meanWHips < 0.55 && c.meanDleg < 0.12) || hasFoot || belowKneeLeg
    const nearness = near ? 1 : 0
    const aMax = FAR_FOLLOW + (1 - FAR_FOLLOW) * nearness
    const rampBottom = hipsYRel - (0.1 + 0.25 * (1 - nearness))
    const hipTop = hipsYRel + 0.012
    const hw = 0.03 + 0.05 * (1 - nearness)
    for (const i of c.verts) {
      const x = coord[i * 3], y = coord[i * 3 + 1]
      // lower mass = 1 - (preserved non-lower channels)
      let wOther = 0
      for (let k = 0; k < 4; k++) {
        const s = origSi[i * 4 + k], w = origSw[i * 4 + k]
        if (w > 0 && !lowerSet.has(s)) wOther += w
      }
      const Lm = Math.max(0, 1 - wOther)
      const a = aMax * smoothstep(hipTop, rampBottom, y)
      const tK = smoothstep(kneeYRel + 0.075, kneeYRel - 0.075, y)
      const bL = smoothstep(-hw, hw, x)
      target[i * 5] = (1 - a) * Lm
      target[i * 5 + 1] = a * (1 - tK) * bL * Lm
      target[i * 5 + 2] = a * (1 - tK) * (1 - bL) * Lm
      target[i * 5 + 3] = a * tK * bL * Lm
      target[i * 5 + 4] = a * tK * (1 - bL) * Lm
    }
  }

  // Short-edge smoothing of the target field inside the domain: removes any
  // residual discontinuity (e.g. where a leg-hugging piece meets far cloth).
  let cur = target
  let nxt = new Float32Array(n * 5)
  const smoothIters = 4
  for (let it = 0; it < smoothIters; it++) {
    for (let i = 0; i < n; i++) {
      if (!inDomain[i]) continue
      const deg = adjStart[i + 1] - adjStart[i]
      if (deg === 0) {
        for (let c = 0; c < 5; c++) nxt[i * 5 + c] = cur[i * 5 + c]
        continue
      }
      for (let c = 0; c < 5; c++) nxt[i * 5 + c] = 0
      for (let k = adjStart[i]; k < adjStart[i + 1]; k++) {
        const j = adjList[k]
        for (let c = 0; c < 5; c++) nxt[i * 5 + c] += cur[j * 5 + c]
      }
      const inv = 1 / deg
      for (let c = 0; c < 5; c++) nxt[i * 5 + c] = 0.5 * cur[i * 5 + c] + 0.5 * nxt[i * 5 + c] * inv
    }
    const t = cur; cur = nxt; nxt = t
  }

  // ---- Compose final rows, compare with current weights, write only changes. ----
  const newSi = origSi.slice()
  const newSw = origSw.slice()
  let modified = 0, unchanged = 0
  const lowerSlots = [sHips, sLU, sRU, sLL, sRL]
  for (let i = 0; i < n; i++) {
    if (!inDomain[i]) continue
    // Preserve every non-lower channel verbatim (at most 3 by the domain guard) and
    // fill the remaining influence slots with the strongest lower-body channels.
    // Kept lower channels are renormalised to the vertex's original lower mass so
    // the row stays a fixed point on a second call.
    const other = otherRows[i]
    const nOther = other.bones.length
    let wOther = 0
    const selected: { bone: number; w: number }[] = []
    for (let k = 0; k < nOther; k++) { selected.push({ bone: other.bones[k], w: other.weights[k] }); wOther += other.weights[k] }
    const lowerCand: { bone: number; w: number }[] = []
    for (let c = 0; c < 5; c++) {
      const w = cur[i * 5 + c]
      if (w > 1e-6) lowerCand.push({ bone: lowerSlots[c], w })
    }
    lowerCand.sort((a, b) => b.w - a.w)
    const keep = Math.max(1, 4 - nOther)
    let keptSum = 0
    for (let k = 0; k < Math.min(keep, lowerCand.length); k++) keptSum += lowerCand[k].w
    const lowerMassNow = Math.max(0, 1 - wOther)
    if (keptSum > 1e-9) {
      for (let k = 0; k < Math.min(keep, lowerCand.length); k++) {
        selected.push({ bone: lowerCand[k].bone, w: lowerCand[k].w * (lowerMassNow / keptSum) })
      }
    } else {
      selected.push({ bone: sHips, w: lowerMassNow })
    }
    selected.sort((a, b) => b.w - a.w)
    const normBones = selected.map((p) => p.bone)
    const normWeights = selected.map((p) => p.w)

    // Compare against the current row as a bone->weight map (order-insensitive).
    const curMap = new Map<number, number>()
    for (let k = 0; k < 4; k++) {
      const w = origSw[i * 4 + k]
      if (w > 0) curMap.set(origSi[i * 4 + k], (curMap.get(origSi[i * 4 + k]) ?? 0) + w)
    }
    let same = curMap.size === normBones.length
    if (same) {
      for (let k = 0; k < normBones.length; k++) {
        const cw = curMap.get(normBones[k])
        if (cw === undefined || Math.abs(cw - normWeights[k]) > 1e-5) { same = false; break }
      }
    }
    if (same) { unchanged++; continue }
    for (let k = 0; k < 4; k++) {
      newSi[i * 4 + k] = k < normBones.length ? normBones[k] : 0
      newSw[i * 4 + k] = k < normWeights.length ? normWeights[k] : 0
    }
    modified++
  }
  if (modified > 0) {
    for (let i = 0; i < n; i++) {
      // A row was rewritten only when its content differed; detect by comparing to orig arrays.
      if (newSi[i * 4] === origSi[i * 4] && newSi[i * 4 + 1] === origSi[i * 4 + 1] &&
          newSi[i * 4 + 2] === origSi[i * 4 + 2] && newSi[i * 4 + 3] === origSi[i * 4 + 3] &&
          newSw[i * 4] === origSw[i * 4] && newSw[i * 4 + 1] === origSw[i * 4 + 1] &&
          newSw[i * 4 + 2] === origSw[i * 4 + 2] && newSw[i * 4 + 3] === origSw[i * 4 + 3]) continue
      writeRow(info.skinIndex, info.skinWeight, i, newSi.subarray(i * 4, i * 4 + 4), newSw.subarray(i * 4, i * 4 + 4))
    }
    info.skinIndex.needsUpdate = true
    info.skinWeight.needsUpdate = true
  }

  // ---- Before/after stretch metrics at the current pose. ----
  root.updateMatrixWorld(true)
  mesh.updateMatrixWorld(true)
  const boneMats = new Float32Array(nb * 16)
  const tmpA = new T.Matrix4()
  for (let s = 0; s < nb; s++) {
    tmpA.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
    tmpA.multiply(bones[s].matrixWorld)
    tmpA.multiply(bindInv[s])
    tmpA.multiply(bindM)
    boneMats.set(tmpA.elements, s * 16)
  }
  const computePositions = (si: Int32Array, sw: Float32Array): Float32Array => {
    const out = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      let x = 0, y = 0, z = 0
      for (let k = 0; k < 4; k++) {
        const w = sw[i * 4 + k]
        if (w === 0) continue
        const b = si[i * 4 + k] * 16
        const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i)
        x += w * (boneMats[b] * vx + boneMats[b + 4] * vy + boneMats[b + 8] * vz + boneMats[b + 12])
        y += w * (boneMats[b + 1] * vx + boneMats[b + 5] * vy + boneMats[b + 9] * vz + boneMats[b + 13])
        z += w * (boneMats[b + 2] * vx + boneMats[b + 6] * vy + boneMats[b + 10] * vz + boneMats[b + 14])
      }
      out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z
    }
    return out
  }

  // Edge list + bind lengths (identical convention to the audit scripts).
  const edgeSet = new Set<number>()
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2]
    const add = (p: number, q: number) => { if (p !== q) edgeSet.add(Math.min(p, q) * n + Math.max(p, q)) }
    add(a, b); add(b, c); add(c, a)
  }
  const edgeA: number[] = [], edgeB: number[] = [], edgeLb: number[] = []
  const scale = mesh.matrixWorld.getMaxScaleOnAxis()
  for (const key of edgeSet) {
    const a = Math.floor(key / n), b = key % n
    const lb = Math.hypot(pos.getX(a) - pos.getX(b), pos.getY(a) - pos.getY(b), pos.getZ(a) - pos.getZ(b)) * scale
    if (lb < MIN_EDGE_LENGTH) continue
    edgeA.push(a); edgeB.push(b); edgeLb.push(lb)
  }
  // Skirt-scope predicate frozen on the pre-repair weights.
  const lowerAt = (si: Int32Array, sw: Float32Array, i: number) => {
    let w = 0
    for (let k = 0; k < 4; k++) if (lowerSet.has(si[i * 4 + k])) w += sw[i * 4 + k]
    return w
  }
  const armAt = (si: Int32Array, sw: Float32Array, i: number) => {
    let w = 0
    for (let k = 0; k < 4; k++) if (armSet.has(si[i * 4 + k])) w += sw[i * 4 + k]
    return w
  }
  const lowerBefore = new Float32Array(n), armBefore = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    lowerBefore[i] = lowerAt(origSi, origSw, i)
    armBefore[i] = armAt(origSi, origSw, i)
  }
  const isSkirtEdge = (e: number) => {
    const a = edgeA[e], b = edgeB[e]
    return lowerBefore[a] >= 0.5 && lowerBefore[b] >= 0.5 && armBefore[a] < 0.2 && armBefore[b] < 0.2
  }
  const measure = (curPos: Float32Array): { skirt: StretchStats; all: StretchStats } => {
    const skirt = emptyStats(), all = emptyStats()
    for (let e = 0; e < edgeA.length; e++) {
      const a = edgeA[e], b = edgeB[e]
      const r = Math.hypot(curPos[a * 3] - curPos[b * 3], curPos[a * 3 + 1] - curPos[b * 3 + 1], curPos[a * 3 + 2] - curPos[b * 3 + 2]) / edgeLb[e]
      all.edgesEvaluated++
      if (r > all.maxStretch) all.maxStretch = r
      if (r > STRETCH_THRESHOLD) all.edgesOverThreshold++
      if (isSkirtEdge(e)) {
        skirt.edgesEvaluated++
        if (r > skirt.maxStretch) skirt.maxStretch = r
        if (r > STRETCH_THRESHOLD) skirt.edgesOverThreshold++
      }
    }
    return { skirt, all }
  }
  const posBefore = computePositions(origSi, origSw)
  const posAfter = computePositions(newSi, newSw)
  const before = measure(posBefore)
  const after = measure(posAfter)
  const red = (b: number, a: number) => (b > 0 ? Math.max(0, Math.min(1, 1 - a / b)) : 0)

  return {
    ok: true,
    roleId,
    skipped: false,
    reason: modified > 0 ? 'repaired' : 'already-repaired',
    threshold: STRETCH_THRESHOLD,
    minEdgeLength: MIN_EDGE_LENGTH,
    modifiedVertices: modified,
    supportingVertices: comps.reduce((s, c) => s + c.verts.length, 0),
    unchangedVertices: unchanged,
    repairedComponents: comps.length,
    before,
    after,
    skirtReduction: red(before.skirt.edgesOverThreshold, after.skirt.edgesOverThreshold),
    allReduction: red(before.all.edgesOverThreshold, after.all.edgesOverThreshold),
    poseSource: 'current',
  }
}
