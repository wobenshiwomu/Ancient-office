import * as T from 'three'

/**
 * Runtime-only limb repair for the bundled role VRMs.
 *
 * Scope (verified against the original role VRMs):
 * - Cuff-band vertices of gpt / gemini / glm / grok / minimax / kimi / qwen carry
 *   stray Hips/Spine weights that pull cuffs toward the pelvis when arms or legs
 *   move. Those weights are redistributed onto the forearm's own arm chain.
 * - Upper-arm stray Spine/Neck weights in gemini / grok were investigated, but the
 *   arm-region vertices with pure Spine/Neck weights are long purple hair cards
 *   that overlap the arm in T-pose, and a weight-only transfer creates new
 *   stretched edges (>2.5x) between the repaired sleeve and its neighbours.
 *   The upper-arm repair is therefore intentionally NOT applied; residuals are
 *   measured and reported (`upperArmApplied: false`).
 * - Qwen's right-leg rest pivots differ from the left (thigh 47.79cm vs 59.11cm).
 *   Mirrored raw pivots preserve the bind-pose mesh only by rewriting
 *   `skeleton.boneInverses`/bind matrices, which is forbidden here, so the leg
 *   repair is skipped and reported (`qwenLegFixed: false`).
 *
 * Guarantees:
 * - Only `skinIndex`/`skinWeight` attribute values are written.
 * - `POSITION`, `NORMAL`, UVs, morph targets, `boneInverses`, bind matrices and
 *   bounds are never touched.
 * - Every touched row is rewritten as normalized top-4 influences (sum ~= 1).
 * - A second call on the same avatar is a no-op.
 * - Healthy roles (`doubao`, `deepseek`) and unknown roles are skipped untouched.
 */

export type RoleLimbRepairOptions = {
  /** Internal test aid: request the experimental upper-arm transfer (default off). */
  experimentalUpperArm?: boolean
  /** Internal test aid: skip cuff cleanup. */
  skipCuff?: boolean
}

export type LimbSideMetrics = {
  /** Forearm core: vertices within 8.5cm of the forearm segment with ForeArm>0.5. */
  coreVertices: number
  coreAvgHips: number
  coreMaxHips: number
  coreHipsGt003: number
  /** Cuff band: vertices within 10cm of the forearm segment with arm-chain>0.3. */
  bandVertices: number
  bandAvgHips: number
  bandMaxHips: number
  bandAvgSpine: number
  bandStrayGt012: number
}

export type CuffMetrics = {
  left: LimbSideMetrics
  right: LimbSideMetrics
}

export type UpperArmSideMetrics = {
  /** Geometric band t in [0.2, 0.8] within 6cm of the upper-arm axis. */
  bandVertices: number
  bandAvgUpperArm: number
  bandAvgSpineNeck: number
  /** Vertices in the band that already carry UpperArm>=0.2 (sleeve candidates). */
  armClaimedVertices: number
  armClaimedAvgSpineNeck: number
  armClaimedStrayGt012: number
  /** Pure Spine/Neck vertices in the band (hair cards / torso skin). */
  hairLikeVertices: number
  hairLikeAvgSpineNeck: number
}

export type UpperArmMetrics = {
  left: UpperArmSideMetrics
  right: UpperArmSideMetrics
}

export type QwenLegMetrics = {
  leftThighM: number
  rightThighM: number
  leftShinM: number
  rightShinM: number
  hipZDiffM: number
  kneeZDiffM: number
  ankleZDiffM: number
  symmetric: boolean
}

export type RoleLimbRepairReport = {
  ok: boolean
  roleId: string
  skipped: boolean
  reason?: string
  applied: boolean
  upperArmApplied: boolean
  upperArmReason?: string
  qwenLegFixed: boolean
  qwenLegReason?: string
  qwenLeg: QwenLegMetrics | null
  cuff: {
    applied: boolean
    modifiedVertices: number
    modifiedMeshes: number
    removedHipsWeight: number
    removedSpineWeight: number
    before: CuffMetrics
    after: CuffMetrics
  }
  upperArm: {
    applied: boolean
    before: UpperArmMetrics
    after: UpperArmMetrics
  }
  /** Structural guarantees; tests verify POSITION bytes and bind-pose deltas directly. */
  geometryTouched: false
  bonesTouched: false
  bindMatricesTouched: false
  weightsNormalized: boolean
  notes: string[]
}

type RawBoneFn = (name: string) => T.Object3D | null

type AvatarLike = {
  isObject3D?: boolean
  root?: T.Object3D
  scene?: T.Object3D
  humanoid?: {
    getRawBoneNode?: (name: string) => T.Object3D | null
    getNormalizedBoneNode?: (name: string) => T.Object3D | null
  }
  rawBone?: (name: string) => T.Object3D | null
  humanBone?: (name: string) => T.Object3D | null
  meta?: unknown
}

/** Roots already repaired, per role; a second call is a guaranteed no-op. */
const repairedRoots = new WeakMap<object, Set<string>>()

type MeshInfo = {
  mesh: T.SkinnedMesh
  pos: T.BufferAttribute | T.InterleavedBufferAttribute
  skinIndex: T.BufferAttribute | T.InterleavedBufferAttribute
  skinWeight: T.BufferAttribute | T.InterleavedBufferAttribute
  bones: T.Object3D[]
  slots: BoneSlots
}

type BoneSlots = {
  hips: number
  spine: number[]
  neck: number
  head: number
  upperArm: { left: number; right: number }
  lowerArm: { left: number; right: number }
  hand: { left: number; right: number }
  shoulder: { left: number; right: number }
}

/** Roles with verified cuff stray weights. */
const CUFF_ROLES = new Set(['gpt', 'gemini', 'glm', 'grok', 'minimax', 'kimi', 'qwen'])
/** Roles that were verified healthy by the lead's audit and must stay untouched. */
const HEALTHY_ROLES = new Set(['doubao', 'deepseek'])
/** Roles that also carry upper-arm stray Spine/Neck weights (reported, not repaired). */
const UPPER_ARM_ROLES = new Set(['gemini', 'grok'])

const ROLE_ALIASES: Record<string, string> = {
  chatgpt: 'gpt',
  'mini-max': 'minimax',
  mini_max: 'minimax',
  'mini max': 'minimax',
  deepseekv7: 'deepseek',
  '豆包': 'doubao',
}

const BONE_FALLBACK: Record<string, RegExp[]> = {
  hips: [/^mixamorig:?hips$/i, /(^|[^a-z])hips$/i],
  spine: [/^mixamorig:?spine$/i, /(^|[^a-z])spine$/i],
  chest: [/^mixamorig:?spine1$/i, /spine1$|chest$/i],
  upperChest: [/^mixamorig:?spine2$/i, /spine2$|upperchest$/i],
  neck: [/^mixamorig:?neck$/i, /neck$/i],
  head: [/^mixamorig:?head$/i, /head$/i],
  leftUpperArm: [/^mixamorig:?leftarm$/i, /left.*upperarm|left.*arm$/i],
  rightUpperArm: [/^mixamorig:?rightarm$/i, /right.*upperarm|right.*arm$/i],
  leftLowerArm: [/^mixamorig:?leftforearm$/i, /left.*forearm|left.*lowerarm/i],
  rightLowerArm: [/^mixamorig:?rightforearm$/i, /right.*forearm|right.*lowerarm/i],
  leftHand: [/^mixamorig:?lefthand$/i, /left.*hand/i],
  rightHand: [/^mixamorig:?righthand$/i, /right.*hand/i],
  leftShoulder: [/^mixamorig:?leftshoulder$/i, /left.*shoulder/i],
  rightShoulder: [/^mixamorig:?rightshoulder$/i, /right.*shoulder/i],
  leftUpperLeg: [/^mixamorig:?leftupleg$/i, /left.*upperleg|left.*upleg/i],
  rightUpperLeg: [/^mixamorig:?rightupleg$/i, /right.*upperleg|right.*upleg/i],
  leftLowerLeg: [/^mixamorig:?leftleg$/i, /left.*lowerleg|left.*(?<!up)leg$/i],
  rightLowerLeg: [/^mixamorig:?rightleg$/i, /right.*lowerleg|right.*(?<!up)leg$/i],
  leftFoot: [/^mixamorig:?leftfoot$/i, /left.*foot/i],
  rightFoot: [/^mixamorig:?rightfoot$/i, /right.*foot/i],
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function normalizeRoleId(roleId: unknown): string {
  const raw = String(roleId ?? '').trim().toLowerCase()
  if (!raw) return ''
  const base = raw.replace(/\.vrm$/i, '').replace(/^\d+[_-]/, '').trim()
  const alias = ROLE_ALIASES[raw] ?? ROLE_ALIASES[base]
  if (alias) return alias
  for (const role of [...CUFF_ROLES, ...HEALTHY_ROLES]) {
    if (raw === role || base === role || raw.includes(role) || base.includes(role)) return role
  }
  return base || raw
}

function isUnderNormalizedRig(node: T.Object3D): boolean {
  let cur: T.Object3D | null = node
  while (cur) {
    if (cur.name === 'VRMHumanoidRig' || /^Normalized_/.test(cur.name)) return true
    cur = cur.parent
  }
  return false
}

function makeRawBoneLookup(input: AvatarLike, root: T.Object3D): RawBoneFn {
  if (typeof input.rawBone === 'function') {
    return (name) => {
      try {
        return input.rawBone!(name) ?? null
      } catch {
        return null
      }
    }
  }
  const humanoid = input.humanoid
  if (humanoid && typeof humanoid.getRawBoneNode === 'function') {
    return (name) => {
      try {
        return humanoid.getRawBoneNode!(name) ?? null
      } catch {
        return null
      }
    }
  }
  // Raw three root fallback: locate raw humanoid nodes by name, never the
  // `Normalized_*` nodes that three-vrm keeps alongside the raw skeleton.
  const nodes: T.Object3D[] = []
  const seen = new Set<T.Object3D>()
  const collect = (o: T.Object3D) => {
    if (seen.has(o)) return
    seen.add(o)
    if (!isUnderNormalizedRig(o)) nodes.push(o)
  }
  root.traverse(collect)
  return (name) => {
    const patterns = BONE_FALLBACK[name]
    if (!patterns) return null
    // Prefer bones that actually drive a skeleton.
    for (const p of patterns) {
      const hit = nodes.find((n) => p.test(n.name) && (n as T.Bone).isBone)
      if (hit) return hit
    }
    for (const p of patterns) {
      const hit = nodes.find((n) => p.test(n.name))
      if (hit) return hit
    }
    return null
  }
}

function resolveAvatar(avatarOrRoot: unknown): { root: T.Object3D; rawBone: RawBoneFn; input: AvatarLike } | null {
  if (!avatarOrRoot || typeof avatarOrRoot !== 'object') return null
  const input = avatarOrRoot as AvatarLike
  let root: T.Object3D | null = null
  if (input.isObject3D) root = input as unknown as T.Object3D
  else if (input.root?.isObject3D) root = input.root
  else if (input.scene?.isObject3D) root = input.scene
  if (!root) return null
  return { root, rawBone: makeRawBoneLookup(input, root), input }
}

function slotOf(bones: T.Object3D[], rawBone: RawBoneFn, canonical: string): number {
  const raw = rawBone(canonical)
  if (raw) {
    const j = bones.indexOf(raw)
    if (j >= 0) return j
  }
  const patterns = BONE_FALLBACK[canonical] ?? []
  for (const p of patterns) {
    const j = bones.findIndex((b) => p.test(b.name))
    if (j >= 0) return j
  }
  return -1
}

function findSlots(bones: T.Object3D[], rawBone: RawBoneFn): BoneSlots {
  const spine = [
    slotOf(bones, rawBone, 'spine'),
    slotOf(bones, rawBone, 'chest'),
    slotOf(bones, rawBone, 'upperChest'),
  ].filter((i, k, arr) => i >= 0 && arr.indexOf(i) === k)
  return {
    hips: slotOf(bones, rawBone, 'hips'),
    spine,
    neck: slotOf(bones, rawBone, 'neck'),
    head: slotOf(bones, rawBone, 'head'),
    upperArm: { left: slotOf(bones, rawBone, 'leftUpperArm'), right: slotOf(bones, rawBone, 'rightUpperArm') },
    lowerArm: { left: slotOf(bones, rawBone, 'leftLowerArm'), right: slotOf(bones, rawBone, 'rightLowerArm') },
    hand: { left: slotOf(bones, rawBone, 'leftHand'), right: slotOf(bones, rawBone, 'rightHand') },
    shoulder: { left: slotOf(bones, rawBone, 'leftShoulder'), right: slotOf(bones, rawBone, 'rightShoulder') },
  }
}

function collectMeshes(root: T.Object3D, rawBone: RawBoneFn): MeshInfo[] {
  const out: MeshInfo[] = []
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    const mesh = o as T.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.skeleton || !mesh.geometry) return
    const geo = mesh.geometry
    const pos = geo.getAttribute('position')
    const skinIndex = geo.getAttribute('skinIndex')
    const skinWeight = geo.getAttribute('skinWeight')
    if (!pos || !skinIndex || !skinWeight) return
    const bones = mesh.skeleton.bones
    if (!bones || !bones.length) return
    out.push({ mesh, pos, skinIndex, skinWeight, bones, slots: findSlots(bones, rawBone) })
  })
  return out
}

type WRow = { idx: number[]; weight: number[] }

function readRow(info: MeshInfo, i: number): WRow {
  const idx: number[] = []
  const weight: number[] = []
  for (let k = 0; k < 4; k++) {
    idx.push(info.skinIndex.getComponent(i, k) | 0)
    weight.push(info.skinWeight.getComponent(i, k))
  }
  return { idx, weight }
}

function rowWeight(row: WRow, slots: number[]): number {
  let s = 0
  for (let k = 0; k < 4; k++) {
    if (row.weight[k] > 0 && slots.includes(row.idx[k])) s += row.weight[k]
  }
  return s
}

/** Write a normalized top-4 row. Returns true when the bytes/values changed. */
function writeTopFour(info: MeshInfo, i: number, map: Map<number, number>, orig: WRow): boolean {
  const entries = [...map.entries()]
    .filter(([, w]) => w > 1e-7)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
  if (!entries.length) return false
  let sum = 0
  for (const [, w] of entries) sum += w
  if (!(sum > 0)) return false
  const idx = [0, 0, 0, 0]
  const w = [0, 0, 0, 0]
  for (let k = 0; k < entries.length; k++) {
    idx[k] = entries[k][0]
    w[k] = entries[k][1] / sum
  }
  // Detect whether this would actually change the row.
  const origMap = new Map<number, number>()
  for (let k = 0; k < 4; k++) if (orig.weight[k] > 0) origMap.set(orig.idx[k], (origMap.get(orig.idx[k]) ?? 0) + orig.weight[k])
  let diff = 0
  for (let k = 0; k < 4; k++) diff = Math.max(diff, Math.abs(w[k] - (origMap.get(idx[k]) ?? 0)))
  for (const [bi, ow] of origMap) if (!idx.includes(bi)) diff = Math.max(diff, ow)
  if (diff < 1e-6) return false
  info.skinIndex.setXYZW(i, idx[0], idx[1], idx[2], idx[3])
  info.skinWeight.setXYZW(i, w[0], w[1], w[2], w[3])
  return true
}

type Topo = {
  m: number
  offsets: Int32Array
  nbrs: Int32Array
  vertCluster: Int32Array
  clusterVerts: number[][]
}

function buildTopology(info: MeshInfo, matrixWorld: T.Matrix4, weld = 0.00025): Topo {
  const n = info.pos.count
  const v = new T.Vector3()
  const repX = new Float64Array(n)
  const repY = new Float64Array(n)
  const repZ = new Float64Array(n)
  const map = new Map<string, number[]>()
  const vertCluster = new Int32Array(n)
  const reps: number[] = []
  const cell = (x: number) => Math.floor(x / weld)
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(info.pos as T.BufferAttribute, i).applyMatrix4(matrixWorld)
    const gx = cell(v.x)
    const gy = cell(v.y)
    const gz = cell(v.z)
    let found = -1
    outer: for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const arr = map.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!arr) continue
          for (const c of arr) {
            const ri = reps[c]
            if (Math.abs(v.x - repX[ri]) < weld && Math.abs(v.y - repY[ri]) < weld && Math.abs(v.z - repZ[ri]) < weld) {
              found = c
              break outer
            }
          }
        }
      }
    }
    if (found < 0) {
      found = reps.length
      const key = `${gx},${gy},${gz}`
      let arr = map.get(key)
      if (!arr) {
        arr = []
        map.set(key, arr)
      }
      arr.push(found)
      reps.push(i)
      repX[i] = v.x
      repY[i] = v.y
      repZ[i] = v.z
    }
    vertCluster[i] = found
  }
  const m = reps.length
  const adjSets: Set<number>[] = Array.from({ length: m }, () => new Set<number>())
  const index = info.mesh.geometry.getIndex()
  if (index) {
    const arr = index.array
    for (let t = 0; t < arr.length; t += 3) {
      const a = vertCluster[arr[t]]
      const b = vertCluster[arr[t + 1]]
      const c = vertCluster[arr[t + 2]]
      if (a !== b) {
        adjSets[a].add(b)
        adjSets[b].add(a)
      }
      if (b !== c) {
        adjSets[b].add(c)
        adjSets[c].add(b)
      }
      if (a !== c) {
        adjSets[a].add(c)
        adjSets[c].add(a)
      }
    }
  }
  const offsets = new Int32Array(m + 1)
  let total = 0
  for (let c = 0; c < m; c++) {
    offsets[c] = total
    total += adjSets[c].size
  }
  offsets[m] = total
  const nbrs = new Int32Array(total)
  for (let c = 0; c < m; c++) {
    let p = offsets[c]
    for (const nb of adjSets[c]) nbrs[p++] = nb
  }
  const clusterVerts: number[][] = Array.from({ length: m }, () => [])
  for (let i = 0; i < n; i++) clusterVerts[vertCluster[i]].push(i)
  return { m, offsets, nbrs, vertCluster, clusterVerts }
}

function diffuseField(field: Float64Array, topo: Topo, iterations: number, selfWeight: number): Float64Array {
  let cur = Float64Array.from(field)
  let next = new Float64Array(cur.length)
  const { m, offsets, nbrs } = topo
  for (let it = 0; it < iterations; it++) {
    for (let c = 0; c < m; c++) {
      const a = offsets[c]
      const b = offsets[c + 1]
      const d = b - a
      if (d === 0) {
        next[c] = cur[c]
        continue
      }
      let s = 0
      for (let k = a; k < b; k++) s += cur[nbrs[k]]
      next[c] = selfWeight * cur[c] + (1 - selfWeight) * (s / d)
    }
    const tmp = cur
    cur = next
    next = tmp
  }
  return cur
}

function segDist(p: T.Vector3, a: T.Vector3, b: T.Vector3): { d: number; t: number } {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const abz = b.z - a.z
  const l2 = abx * abx + aby * aby + abz * abz
  const t0 = l2 > 1e-12 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2 : 0
  const t = Math.max(0, Math.min(1, t0))
  return { d: Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t)), t: t0 }
}

function armPositions(root: T.Object3D, rawBone: RawBoneFn, side: 'left' | 'right') {
  const ua = rawBone(`${side}UpperArm`)
  const la = rawBone(`${side}LowerArm`)
  const ha = rawBone(`${side}Hand`)
  if (!ua || !la || !ha) return null
  root.updateMatrixWorld(true)
  return {
    upperArm: ua.getWorldPosition(new T.Vector3()),
    lowerArm: la.getWorldPosition(new T.Vector3()),
    hand: ha.getWorldPosition(new T.Vector3()),
  }
}

function emptyCuffSide(): LimbSideMetrics {
  return {
    coreVertices: 0, coreAvgHips: 0, coreMaxHips: 0, coreHipsGt003: 0,
    bandVertices: 0, bandAvgHips: 0, bandMaxHips: 0, bandAvgSpine: 0, bandStrayGt012: 0,
  }
}

function emptyArmSide(): UpperArmSideMetrics {
  return {
    bandVertices: 0, bandAvgUpperArm: 0, bandAvgSpineNeck: 0,
    armClaimedVertices: 0, armClaimedAvgSpineNeck: 0, armClaimedStrayGt012: 0,
    hairLikeVertices: 0, hairLikeAvgSpineNeck: 0,
  }
}

function measureCuff(root: T.Object3D, rawBone: RawBoneFn, meshes: MeshInfo[]): CuffMetrics {
  const out: CuffMetrics = { left: emptyCuffSide(), right: emptyCuffSide() }
  const v = new T.Vector3()
  for (const side of ['left', 'right'] as const) {
    const p = armPositions(root, rawBone, side)
    const sideOut = out[side]
    if (!p) continue
    let coreN = 0, coreSum = 0, coreMax = 0, coreGt = 0
    let bandN = 0, bandHips = 0, bandMaxHips = 0, bandSpine = 0, bandStray = 0
    for (const info of meshes) {
      const { slots } = info
      const laSlot = slots.lowerArm[side]
      const armSlots = [laSlot, slots.upperArm[side], slots.hand[side]].filter((x) => x >= 0)
      const hipsSlots = slots.hips >= 0 ? [slots.hips] : []
      const spineSlots = slots.spine
      for (let i = 0; i < info.pos.count; i++) {
        v.fromBufferAttribute(info.pos as T.BufferAttribute, i).applyMatrix4(info.mesh.matrixWorld)
        const f = segDist(v, p.lowerArm, p.hand)
        if (f.d > 0.10) continue
        const row = readRow(info, i)
        const wH = rowWeight(row, hipsSlots)
        const wSp = rowWeight(row, spineSlots)
        const wLA = rowWeight(row, laSlot >= 0 ? [laSlot] : [])
        const wArm = rowWeight(row, armSlots)
        if (f.d < 0.085 && wLA > 0.5) {
          coreN++
          coreSum += wH
          if (wH > coreMax) coreMax = wH
          if (wH > 0.03) coreGt++
        }
        if (wArm > 0.3) {
          bandN++
          bandHips += wH
          bandSpine += wSp
          if (wH > bandMaxHips) bandMaxHips = wH
          if (wH + wSp > 0.12) bandStray++
        }
      }
    }
    sideOut.coreVertices = coreN
    sideOut.coreAvgHips = coreN ? coreSum / coreN : 0
    sideOut.coreMaxHips = coreMax
    sideOut.coreHipsGt003 = coreGt
    sideOut.bandVertices = bandN
    sideOut.bandAvgHips = bandN ? bandHips / bandN : 0
    sideOut.bandMaxHips = bandMaxHips
    sideOut.bandAvgSpine = bandN ? bandSpine / bandN : 0
    sideOut.bandStrayGt012 = bandStray
  }
  return out
}

function measureUpperArm(root: T.Object3D, rawBone: RawBoneFn, meshes: MeshInfo[]): UpperArmMetrics {
  const out: UpperArmMetrics = { left: emptyArmSide(), right: emptyArmSide() }
  const v = new T.Vector3()
  for (const side of ['left', 'right'] as const) {
    const p = armPositions(root, rawBone, side)
    const sideOut = out[side]
    if (!p) continue
    let bandN = 0, bandUA = 0, bandSpN = 0
    let armN = 0, armSpN = 0, armStray = 0
    let hairN = 0, hairSpN = 0
    for (const info of meshes) {
      const { slots } = info
      const uaSlot = slots.upperArm[side]
      const uaSlots = uaSlot >= 0 ? [uaSlot] : []
      const spNSlots = [...slots.spine, ...(slots.neck >= 0 ? [slots.neck] : [])]
      for (let i = 0; i < info.pos.count; i++) {
        v.fromBufferAttribute(info.pos as T.BufferAttribute, i).applyMatrix4(info.mesh.matrixWorld)
        const u = segDist(v, p.upperArm, p.lowerArm)
        if (u.t < 0.2 || u.t > 0.8 || u.d >= 0.06) continue
        const row = readRow(info, i)
        const wUA = rowWeight(row, uaSlots)
        const wSpN = rowWeight(row, spNSlots)
        bandN++
        bandUA += wUA
        bandSpN += wSpN
        if (wUA >= 0.2) {
          armN++
          armSpN += wSpN
          if (wSpN > 0.12) armStray++
        }
        if (wUA < 0.02) {
          hairN++
          hairSpN += wSpN
        }
      }
    }
    sideOut.bandVertices = bandN
    sideOut.bandAvgUpperArm = bandN ? bandUA / bandN : 0
    sideOut.bandAvgSpineNeck = bandN ? bandSpN / bandN : 0
    sideOut.armClaimedVertices = armN
    sideOut.armClaimedAvgSpineNeck = armN ? armSpN / armN : 0
    sideOut.armClaimedStrayGt012 = armStray
    sideOut.hairLikeVertices = hairN
    sideOut.hairLikeAvgSpineNeck = hairN ? hairSpN / hairN : 0
  }
  return out
}

function measureQwenLeg(root: T.Object3D, rawBone: RawBoneFn): QwenLegMetrics | null {
  const names = ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'] as const
  const nodes = names.map((n) => rawBone(n))
  if (nodes.some((n) => !n)) return null
  root.updateMatrixWorld(true)
  const [lH, lK, lA, rH, rK, rA] = nodes.map((n) => n!.getWorldPosition(new T.Vector3()))
  const leftThighM = lH.distanceTo(lK)
  const rightThighM = rH.distanceTo(rK)
  const leftShinM = lK.distanceTo(lA)
  const rightShinM = rK.distanceTo(rA)
  return {
    leftThighM,
    rightThighM,
    leftShinM,
    rightShinM,
    hipZDiffM: rH.z - lH.z,
    kneeZDiffM: rK.z - lK.z,
    ankleZDiffM: rA.z - lA.z,
    symmetric: Math.abs(leftThighM - rightThighM) < 0.005 && Math.abs(rH.z - lH.z) < 0.005,
  }
}

type CuffRepairStats = {
  modifiedVertices: number
  modifiedMeshes: number
  removedHipsWeight: number
  removedSpineWeight: number
}

/**
 * Cuff repair: for vertices in a tube around the forearm/hand (arm-chain gated),
 * move stray Hips/Spine weight onto the forearm's own arm chain (ForeArm / UpperArm
 * / Hand), preserving each vertex's original arm-chain proportions. The removal
 * field is smoothed over mesh topology so neighbouring vertices change together.
 */
function repairCuffs(root: T.Object3D, rawBone: RawBoneFn, meshes: MeshInfo[]): CuffRepairStats {
  const stats: CuffRepairStats = { modifiedVertices: 0, modifiedMeshes: 0, removedHipsWeight: 0, removedSpineWeight: 0 }
  const v = new T.Vector3()
  root.updateMatrixWorld(true)
  for (const info of meshes) {
    const { mesh, slots } = info
    const hipsSlot = slots.hips
    const spineSlots = slots.spine
    const cov = slots.shoulder
    const sides = (['left', 'right'] as const).map((side) => ({
      side,
      uaSlot: slots.upperArm[side],
      laSlot: slots.lowerArm[side],
      haSlot: slots.hand[side],
      shSlot: cov[side],
      pos: armPositions(root, rawBone, side),
    }))
    if (!sides.some((s) => s.pos && s.laSlot >= 0)) continue
    const n = info.pos.count
    const topo = buildTopology(info, mesh.matrixWorld)
    const wPos = new Float64Array(n * 3)
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(info.pos as T.BufferAttribute, i).applyMatrix4(mesh.matrixWorld)
      wPos[i * 3] = v.x
      wPos[i * 3 + 1] = v.y
      wPos[i * 3 + 2] = v.z
    }
    const origRows: WRow[] = new Array(n)
    for (let i = 0; i < n; i++) origRows[i] = readRow(info, i)
    // Cluster-average weight maps are only used for arm-membership evidence.
    const clusterArm: number[][] = Array.from({ length: topo.m }, () => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    for (const s of sides) {
      const armSlots = [s.laSlot, s.uaSlot, s.haSlot].filter((x) => x >= 0)
      if (!armSlots.length) continue
      for (let c = 0; c < topo.m; c++) {
        const verts = topo.clusterVerts[c]
        let sum = 0
        for (const vi of verts) {
          for (let k = 0; k < 4; k++) {
            const bi = origRows[vi].idx[k]
            if (origRows[vi].weight[k] > 0 && armSlots.includes(bi)) sum += origRows[vi].weight[k] / verts.length
          }
        }
        clusterArm[c][s.side === 'left' ? 0 : 1] = sum
      }
    }
    const writeOps = new Map<number, Map<number, number>>()
    const touchKind = new Map<number, boolean>()

    for (const s of sides) {
      if (!s.pos || s.laSlot < 0 || s.uaSlot < 0) continue
      const E = s.pos.lowerArm
      const W = s.pos.hand
      const foreLen = E.distanceTo(W)
      if (!(foreLen > 0.02)) continue
      const sz = Math.max(0.9, Math.min(1.2, foreLen / 0.2))
      const dir = W.clone().sub(E).normalize()
      const rIn = 0.098 * sz
      const rOut = Math.min(0.136, rIn + 0.036 * sz)
      const Bend = W.clone().addScaledVector(dir, 0.026 * sz)
      const abx = Bend.x - E.x
      const aby = Bend.y - E.y
      const abz = Bend.z - E.z
      const abLen2 = abx * abx + aby * aby + abz * abz
      const fdx = W.x - E.x
      const fdy = W.y - E.y
      const fdz = W.z - E.z
      const fLen2 = fdx * fdx + fdy * fdy + fdz * fdz
      const armSlots = [s.laSlot, s.uaSlot, s.haSlot].filter((x) => x >= 0)
      const armField = new Float64Array(topo.m)
      for (let c = 0; c < topo.m; c++) armField[c] = clusterArm[c][s.side === 'left' ? 0 : 1]
      const armSmooth = diffuseField(armField, topo, 6, 0.4)
      // `cand` seeds the repair; `env` is a slightly wider geometric envelope used
      // after diffusion so the field can fade smoothly at the tube border without
      // leaking onto connected skirt/cloth/hair vertices far from the cuff.
      const cand = new Float64Array(topo.m)
      const env = new Float64Array(topo.m)
      for (let c = 0; c < topo.m; c++) {
        const vi = topo.clusterVerts[c][0]
        const px = wPos[vi * 3]
        const py = wPos[vi * 3 + 1]
        const pz = wPos[vi * 3 + 2]
        const tExt = ((px - E.x) * abx + (py - E.y) * aby + (pz - E.z) * abz) / abLen2
        const tc = clamp01(tExt)
        const d = Math.hypot(px - (E.x + abx * tc), py - (E.y + aby * tc), pz - (E.z + abz * tc))
        const sr = d <= rIn ? 1 : d >= rOut ? 0 : 1 - smoothstep(rIn, rOut, d)
        const tFore = ((px - E.x) * fdx + (py - E.y) * fdy + (pz - E.z) * fdz) / fLen2
        const sAx = smoothstep(-0.04, 0.1, tFore) * (1 - smoothstep(1.14, 1.44, tFore))
        const gate = smoothstep(0.08, 0.25, armSmooth[c])
        cand[c] = sr * sAx * gate
        const rOutWide = rOut + 0.05
        const srW = d <= rIn ? 1 : d >= rOutWide ? 0 : 1 - smoothstep(rIn, rOutWide, d)
        const sAxW = smoothstep(-0.24, 0.04, tFore) * (1 - smoothstep(1.2, 1.7, tFore))
        env[c] = srW * sAxW
      }
      const candS = diffuseField(cand, topo, 10, 0.38)
      const hipsSlots = hipsSlot >= 0 ? [hipsSlot] : []
      for (let c = 0; c < topo.m; c++) {
        const sVal = clamp01(candS[c]) * env[c]
        if (sVal <= 1e-4) continue
        for (const vi of topo.clusterVerts[c]) {
          let base = writeOps.get(vi)
          if (!base) {
            base = new Map<number, number>()
            const row = origRows[vi]
            for (let k = 0; k < 4; k++) if (row.weight[k] > 0) base.set(row.idx[k], (base.get(row.idx[k]) ?? 0) + row.weight[k])
          } else base = new Map(base)
          const wH = rowWeight({ idx: [...base.keys()], weight: [...base.values()] }, hipsSlots)
          const wS = rowWeight({ idx: [...base.keys()], weight: [...base.values()] }, spineSlots)
          const tFore = ((wPos[vi * 3] - E.x) * fdx + (wPos[vi * 3 + 1] - E.y) * fdy + (wPos[vi * 3 + 2] - E.z) * fdz) / fLen2
          const sSp = sVal * smoothstep(0.03, 0.18, tFore)
          const remH = wH * sVal
          const remS = wS * sSp
          const rem = remH + remS
          if (rem <= 1e-9) continue
          if (hipsSlot >= 0 && base.has(hipsSlot)) base.set(hipsSlot, (base.get(hipsSlot) ?? 0) * (1 - sVal))
          for (const bi of spineSlots) if (base.has(bi)) base.set(bi, (base.get(bi) ?? 0) * (1 - sSp))
          // Redistribute onto the arm chain using the vertex's pre-removal arm proportions.
          let sArm = 0
          const armW = armSlots.map((bi) => base.get(bi) ?? 0)
          for (const w of armW) sArm += w
          if (sArm > 1e-6) {
            for (let k = 0; k < armSlots.length; k++) {
              if (armW[k] > 0) base.set(armSlots[k], (base.get(armSlots[k]) ?? 0) + rem * (armW[k] / sArm))
            }
          } else base.set(s.laSlot, (base.get(s.laSlot) ?? 0) + rem)
          writeOps.set(vi, base)
          touchKind.set(vi, true)
        }
      }
    }

    let meshModified = 0
    const hipsSlots = hipsSlot >= 0 ? [hipsSlot] : []
    for (const [vi, map] of writeOps) {
      const row = origRows[vi]
      const changed = writeTopFour(info, vi, map, row)
      if (!changed) continue
      meshModified++
      // Actual removed stray weight = original stray weight - post-normalization stray weight.
      const top = [...map.entries()].filter(([, w]) => w > 1e-7).sort((a, b) => b[1] - a[1]).slice(0, 4)
      let topSum = 0
      for (const [, w] of top) topSum += w
      let postH = 0
      let postS = 0
      for (const [bi, w] of top) {
        if (topSum <= 0) break
        const nw = w / topSum
        if (hipsSlots.includes(bi)) postH += nw
        if (spineSlots.includes(bi)) postS += nw
      }
      stats.removedHipsWeight += Math.max(0, rowWeight(row, hipsSlots) - postH)
      stats.removedSpineWeight += Math.max(0, rowWeight(row, spineSlots) - postS)
    }
    if (meshModified > 0) {
      info.skinIndex.needsUpdate = true
      info.skinWeight.needsUpdate = true
      stats.modifiedMeshes++
      stats.modifiedVertices += meshModified
    }
  }
  return stats
}

function emptyCuff(): CuffMetrics {
  return { left: emptyCuffSide(), right: emptyCuffSide() }
}

function emptyArm(): UpperArmMetrics {
  return { left: emptyArmSide(), right: emptyArmSide() }
}

export function repairRoleLimb(
  roleId: string,
  avatarOrRoot: unknown,
  options: RoleLimbRepairOptions = {},
): RoleLimbRepairReport {
  const normalized = normalizeRoleId(roleId)
  const skippedReport = (reason: string): RoleLimbRepairReport => ({
    ok: true,
    roleId: normalized || String(roleId ?? ''),
    skipped: true,
    reason,
    applied: false,
    upperArmApplied: false,
    upperArmReason: 'not evaluated: role skipped',
    qwenLegFixed: false,
    qwenLegReason: 'not evaluated: role skipped',
    qwenLeg: null,
    cuff: { applied: false, modifiedVertices: 0, modifiedMeshes: 0, removedHipsWeight: 0, removedSpineWeight: 0, before: emptyCuff(), after: emptyCuff() },
    upperArm: { applied: false, before: emptyArm(), after: emptyArm() },
    geometryTouched: false,
    bonesTouched: false,
    bindMatricesTouched: false,
    weightsNormalized: true,
    notes: [],
  })

  if (HEALTHY_ROLES.has(normalized)) return skippedReport(`healthy role (${normalized}) skipped untouched`)
  if (!CUFF_ROLES.has(normalized)) return skippedReport(`out-of-scope role (${normalized || 'unknown'}) skipped untouched`)

  const resolved = resolveAvatar(avatarOrRoot)
  if (!resolved) {
    return {
      ...skippedReport('avatar/root not provided'),
      ok: false,
      skipped: false,
    }
  }
  const { root, rawBone } = resolved
  const meshes = collectMeshes(root, rawBone)
  if (!meshes.length) {
    return {
      ...skippedReport('no skinned meshes with skinIndex/skinWeight found'),
      ok: false,
      skipped: false,
    }
  }

  root.updateMatrixWorld(true)
  const alreadyApplied = repairedRoots.get(root)?.has(normalized) === true
  const cuffBefore = measureCuff(root, rawBone, meshes)
  const armBefore = measureUpperArm(root, rawBone, meshes)
  const qwenLegBefore = normalized === 'qwen' ? measureQwenLeg(root, rawBone) : null

  let cuffStats: CuffRepairStats = { modifiedVertices: 0, modifiedMeshes: 0, removedHipsWeight: 0, removedSpineWeight: 0 }
  if (options.skipCuff !== true && !alreadyApplied) cuffStats = repairCuffs(root, rawBone, meshes)
  if (cuffStats.modifiedVertices > 0) {
    const set = repairedRoots.get(root) ?? new Set<string>()
    set.add(normalized)
    repairedRoots.set(root, set)
  }

  // Upper-arm transfer is intentionally disabled: on gemini/grok the pure
  // Spine/Neck vertices overlapping the arm are long hair cards, and moving the
  // mixed sleeve weights to UpperArm tears the sleeve at its boundary
  // (>2.5x stretched edges). Residuals are reported honestly instead.
  let upperArmApplied = false
  const upperArmReason = UPPER_ARM_ROLES.has(normalized)
    ? 'disabled: weight-only Spine/Neck->UpperArm transfer created new >2.5x stretched sleeve edges in gemini/grok; pure-Spine/Neck arm-region vertices are hair cards that must not be touched'
    : 'not applicable: no upper-arm stray weights verified for this role'
  if (options.experimentalUpperArm === true && UPPER_ARM_ROLES.has(normalized)) {
    // Deliberately not implemented in the deliverable; kept as an explicit option
    // only so tests can assert the default stays off.
    upperArmApplied = false
  }

  const cuffAfter = measureCuff(root, rawBone, meshes)
  const armAfter = measureUpperArm(root, rawBone, meshes)
  const qwenLegAfter = normalized === 'qwen' ? measureQwenLeg(root, rawBone) : null

  // Verify rows stayed normalized (sum ~= 1) for every row of every mesh.
  let weightsNormalized = true
  for (const info of meshes) {
    for (let i = 0; i < info.pos.count; i++) {
      const row = readRow(info, i)
      let sum = 0
      for (const w of row.weight) sum += w
      if (Math.abs(sum - 1) > 1e-3) {
        weightsNormalized = false
        break
      }
    }
    if (!weightsNormalized) break
  }

  const qwenLegFixed = false
  const qwenLegReason = normalized === 'qwen'
    ? 'skipped: right-leg rest pivots differ from left (thigh 47.79cm vs 59.11cm, hip Z offset -26.4cm); preserving the static bind-pose mesh requires rewriting raw skeleton.boneInverses/bind matrices (forbidden) or POSITION data (forbidden), and the normalized humanoid rig only copies rotations, so a clean pure-bone fix is not available'
    : 'not applicable'

  const notes: string[] = []
  if (alreadyApplied) notes.push('Already repaired on this avatar/root; second call is a no-op (idempotency guard).')
  notes.push('Only skinIndex/skinWeight attribute values were written; POSITION/NORMAL/UV/morph/boneInverses/bind matrices/bounds are untouched.')
  notes.push('Cuff repair is gated to arm-claimed vertices near the forearm so hair, chin/face, shoulder skin and skirt cloth are not modified.')
  if (UPPER_ARM_ROLES.has(normalized)) {
    notes.push('Upper-arm stray Spine/Neck remains as measured in upperArm.before/after; upperArmApplied=false (see upperArmReason).')
  }
  if (normalized === 'qwen') {
    notes.push('Qwen right-leg asymmetry remains; qwenLegFixed=false (see qwenLegReason).')
  }

  const report: RoleLimbRepairReport = {
    ok: true,
    roleId: normalized,
    skipped: false,
    applied: cuffStats.modifiedVertices > 0,
    upperArmApplied,
    upperArmReason,
    qwenLegFixed,
    qwenLegReason,
    qwenLeg: qwenLegAfter ?? qwenLegBefore,
    cuff: {
      applied: cuffStats.modifiedVertices > 0,
      modifiedVertices: cuffStats.modifiedVertices,
      modifiedMeshes: cuffStats.modifiedMeshes,
      removedHipsWeight: cuffStats.removedHipsWeight,
      removedSpineWeight: cuffStats.removedSpineWeight,
      before: cuffBefore,
      after: cuffAfter,
    },
    upperArm: {
      applied: upperArmApplied,
      before: armBefore,
      after: armAfter,
    },
    geometryTouched: false,
    bonesTouched: false,
    bindMatricesTouched: false,
    weightsNormalized,
    notes,
  }
  return report
}

export default repairRoleLimb
