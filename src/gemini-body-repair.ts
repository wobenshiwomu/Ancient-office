import * as T from 'three'

/**
 * Gemini 猫猫 (04_Gemini_V2.vrm, VRM 1.0, meta.name "Gemini 娘") 运行时纯权重修复模块。
 *
 * 原则：最小侵入、do no harm，保护猫猫原版最好的脸型与服装廓形观感。
 * - 只改 `skinIndex` / `skinWeight`，绝不改 POSITION / NORMAL / UV / COLOR / morph target /
 *   bindMatrix / boneInverses / 骨骼层级与静止旋转。
 * - 唯一启用的修复范围是「下巴底与下颌前缘皮肤」：
 *   原模型下巴底 1cm（相对下巴底局部 y≈0.314）的顶点平均 Head 权重只有 ~0.59（最低 ~0.47），
 *   混入约 Spine1(chest) ~0.15、Spine2(upperChest) ~0.19、Neck ~0.08。办公室坐姿
 *   `createDeskPose` 让颈部前倾 ~35° 同时把头骨回正看屏幕，胸腔骨权重把下巴尖往下拽，
 *   把原本 26.52mm 的下唇-下巴尖距离拉长到 60.4mm（type）甚至 70.3mm（type 转头 30°），
 *   形成用户看到的“尖锥长下巴”。本模块按平滑场把这部分非 Head 权重单调归回 Head
 *   （`Head = max(Head_orig, targetH_field)`，其余非 Head 权重按比例缩小），
 *   完全保留 T-pose 几何与原本尖俏可爱的下巴形状。
 * - 袖子、膝盖、腿与裙摆权重刻意一行不动：实测猫猫原版权重（O0）在袖子与膝盖上已经很干净，
 *   通用 `repairRoleLimb('gemini')` 和 `repairRoleSkirt('gemini')` 反而会在袖口与腰臀布料制造新拉伸
 *   尖刺。办公室接入建议对 Gemini 跳过这两个通用补丁（详见交付 REPORT.md）。
 *
 * 幂等性（三重保证）：
 * 1. 目标场 `targetH` 只由焊接拓扑上的顶点几何坐标决定，与当前权重无关；
 * 2. 采用单调 `max` 地板（Head 只增不减），已满足 `Head >= targetH` 的顶点直接保留原行字节，
 *    因此在全新实例（无缓存）上对 `gemini-office.vrm` 再跑一遍也是 `modifiedVertices === 0`；
 * 3. 模块内部另有 WeakMap 记录已修复 root，同一 root 重复调用立即返回 no-op。
 */

export type GeminiBodyRepairOptions = {
  /** 设为 true 时跳过下巴权重归一（默认 false）。 */
  skipChin?: boolean
  /** 自定义幂等缓存标签（默认 'gemini-chin-v2'）。 */
  label?: string
}

export type GeminiBodyRepairReport = {
  ok: boolean
  skipped: boolean
  reason?: string
  applied: boolean
  chinApplied: boolean
  modifiedVertices: number
  modifiedMeshes: number
  perMesh: { name: string; modifiedVertices: number }[]
  weightMassDeltaByBone: Record<string, number>
  geometryTouched: false
  bonesTouched: false
  bindMatricesTouched: false
  morphTargetsTouched: false
  weightsNormalized: boolean
  notes: string[]
}

/** 与离线生成 gemini-office.vrm 完全一致的参数（K2 单调 max 平滑场）。 */
export const GEMINI_CHIN_PARAMS = Object.freeze({
  weldTol: 0.0008,   // UV 缝局部位置焊接容差
  y0: 0.298,         // 前颈下缘平滑衰减起点（低于 y0 的下巴场为 0）
  y1: 0.311,         // 高于 y1 达到全 Head 归属（覆盖下巴底与下颌前部）
  x0: 0.042,         // 面中线向两侧保持全强度的半宽
  x1: 0.085,         // 向脸侧/颈侧平滑衰减到 0 的半宽
  z0: 0.0,           // 颈后/后侧排除起点 z
  z1: 0.035,         // 前向包络达到 1 的 z（下巴与下颌前皮 z>=0.035）
  neckShiftScale: 2.0, // 非 Head 池中胸骨权重向 Neck 转移的单调系数
})

const repairedRoots = new WeakMap<object, Set<string>>()

type AvatarLike = {
  root?: T.Object3D
  scene?: T.Object3D
  meta?: unknown
  isObject3D?: boolean
}

function resolveRoot(input: unknown): T.Object3D | null {
  if (!input || typeof input !== 'object') return null
  const a = input as AvatarLike & T.Object3D
  if (a.isObject3D) return a
  if (a.root && (a.root as T.Object3D).isObject3D) return a.root
  if (a.scene && (a.scene as T.Object3D).isObject3D) return a.scene
  return null
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

function normalizeRoleId(roleId: unknown): string {
  const raw = String(roleId ?? '').trim().toLowerCase()
  return raw.replace(/\.vrm$/i, '').replace(/^\d+[_-]/, '').trim()
}

function findHeadSlot(bones: T.Object3D[]): number {
  let s = bones.findIndex(b => /mixamorig:?head$/i.test(b.name))
  if (s < 0) s = bones.findIndex(b => /(^|:)head$/i.test(b.name))
  if (s < 0) s = bones.findIndex(b => /head/i.test(b.name))
  return s
}

function findNeckSlot(bones: T.Object3D[]): number {
  let s = bones.findIndex(b => /mixamorig:?neck$/i.test(b.name))
  if (s < 0) s = bones.findIndex(b => /(^|:)neck$/i.test(b.name))
  if (s < 0) s = bones.findIndex(b => /neck/i.test(b.name))
  return s
}

function findChestSlots(bones: T.Object3D[]): Set<number> {
  const out = new Set<number>()
  bones.forEach((b, i) => {
    if (/Spine1$|Spine2$|(^|:)Spine$/i.test(b.name) || b.name === 'Spine') out.add(i)
  })
  return out
}

type WeldGraph = {
  m: number
  repOf: Int32Array
  clusters: number[][]
  offsets: Int32Array
  nbrs: Int32Array
}

/** 局部 POSITION 空间焊接图（不乘 matrixWorld，确保与离线烘焙脚本逐簇一致）。 */
function buildLocalWeldGraph(
  pos: T.BufferAttribute | T.InterleavedBufferAttribute,
  idx: ArrayLike<number> | null,
  weldTol: number,
): WeldGraph {
  const n = pos.count
  const inv = 1 / weldTol
  const cellMap = new Map<string, number[]>()
  const repOf = new Int32Array(n)
  const repX: number[] = []
  const repY: number[] = []
  const repZ: number[] = []
  const clusters: number[][] = []
  for (let i = 0; i < n; i++) {
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i)
    const gx = Math.floor(px * inv), gy = Math.floor(py * inv), gz = Math.floor(pz * inv)
    let found = -1
    outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const arr = cellMap.get(`${gx + dx},${gy + dy},${gz + dz}`)
      if (!arr) continue
      for (const c of arr) {
        if (Math.abs(px - repX[c]) <= weldTol && Math.abs(py - repY[c]) <= weldTol && Math.abs(pz - repZ[c]) <= weldTol) {
          found = c
          break outer
        }
      }
    }
    if (found < 0) {
      found = repX.length
      repX.push(px); repY.push(py); repZ.push(pz)
      const k = `${gx},${gy},${gz}`
      if (!cellMap.has(k)) cellMap.set(k, [])
      cellMap.get(k)!.push(found)
      clusters.push([])
    }
    repOf[i] = found
    clusters[found].push(i)
  }
  const m = clusters.length
  const adjSets: Set<number>[] = Array.from({ length: m }, () => new Set<number>())
  const addEdge = (a: number, b: number) => {
    if (a === b) return
    adjSets[a].add(b); adjSets[b].add(a)
  }
  if (idx) {
    for (let t = 0; t + 2 < idx.length; t += 3) {
      addEdge(repOf[idx[t]], repOf[idx[t + 1]])
      addEdge(repOf[idx[t + 1]], repOf[idx[t + 2]])
      addEdge(repOf[idx[t]], repOf[idx[t + 2]])
    }
  }
  const offsets = new Int32Array(m + 1)
  for (let c = 0; c < m; c++) offsets[c + 1] = offsets[c] + adjSets[c].size
  const nbrs = new Int32Array(offsets[m])
  for (let c = 0; c < m; c++) {
    let p = offsets[c]
    for (const nb of adjSets[c]) nbrs[p++] = nb
  }
  return { m, repOf, clusters, offsets, nbrs }
}

function repairChinOnMesh(mesh: T.SkinnedMesh): { modified: number; deltaByBone: Map<number, number> } {
  const geo = mesh.geometry
  const pos = geo.attributes.position
  const siAttr = geo.attributes.skinIndex as T.BufferAttribute
  const swAttr = geo.attributes.skinWeight as T.BufferAttribute
  const n = pos.count
  const bones = mesh.skeleton.bones
  const headSlot = findHeadSlot(bones)
  const neckSlot = findNeckSlot(bones)
  if (headSlot < 0 || n === 0) return { modified: 0, deltaByBone: new Map() }
  const chestSlots = findChestSlots(bones)

  const siCur = new Uint8Array(n * 4)
  const swCur = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      siCur[i * 4 + k] = siAttr.getComponent(i, k)
      swCur[i * 4 + k] = swAttr.getComponent(i, k)
    }
  }

  const p = GEMINI_CHIN_PARAMS
  const graph = buildLocalWeldGraph(pos, geo.index ? geo.index.array : null, p.weldTol)
  const m = graph.m
  const hField = new Float64Array(m)
  for (let c = 0; c < m; c++) {
    const vs = graph.clusters[c]
    let acc = 0
    for (const vi of vs) {
      const x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi)
      const fy = smoothstep(p.y0, p.y1, y)
      const fx = 1 - smoothstep(p.x0, p.x1, Math.abs(x))
      const fz = smoothstep(p.z0, p.z1, z)
      acc += (fy * fx * fz) / vs.length
    }
    hField[c] = clamp01(acc)
  }

  const newSi = Uint8Array.from(siCur)
  const newSw = Float32Array.from(swCur)
  for (let i = 0; i < n; i++) {
    const h = hField[graph.repOf[i]]
    if (h <= 1e-5) continue
    const cCeil = clamp01(1 - Math.min(1, h * p.neckShiftScale))

    let hOrig = 0, nonHOrig = 0, chestOrig = 0
    const nonChestW = new Map<number, number>()
    const chestW = new Map<number, number>()
    for (let k = 0; k < 4; k++) {
      const b = siCur[i * 4 + k]
      const w = swCur[i * 4 + k]
      if (w <= 0) continue
      if (b === headSlot) {
        hOrig += w
      } else {
        nonHOrig += w
        if (chestSlots.has(b)) {
          chestOrig += w
          chestW.set(b, (chestW.get(b) ?? 0) + w)
        } else {
          nonChestW.set(b, (nonChestW.get(b) ?? 0) + w)
        }
      }
    }

    const cMinOrig = nonHOrig > 1e-6 ? chestOrig / nonHOrig : 0
    const hSatisfied = hOrig >= h - 1e-5
    const cSatisfied = cMinOrig <= cCeil + 1e-4
    if (hSatisfied && cSatisfied) continue

    const hNew = Math.max(hOrig, h)
    const nonHNew = Math.max(0, 1 - hNew)
    const cFracNew = Math.min(cMinOrig, cCeil)
    const targetChestMass = cFracNew * nonHNew
    const targetNonChestMass = nonHNew - targetChestMass
    const nonChestOrig = nonHOrig - chestOrig
    const nonChestScale = nonChestOrig > 1e-8 ? targetNonChestMass / nonChestOrig : 0

    const outMap = new Map<number, number>()
    for (const [b, w] of nonChestW) {
      const nw = w * nonChestScale
      if (nw > 1e-7) outMap.set(b, (outMap.get(b) ?? 0) + nw)
    }
    for (const [b, w] of chestW) {
      const nw = chestOrig > 1e-8 ? (w / chestOrig) * targetChestMass : 0
      if (nw > 1e-7) outMap.set(b, (outMap.get(b) ?? 0) + nw)
    }
    let usedNon = 0
    for (const w of outMap.values()) usedNon += w
    const remNon = Math.max(0, nonHNew - usedNon)
    if (remNon > 1e-6 && neckSlot >= 0 && neckSlot !== headSlot) {
      outMap.set(neckSlot, (outMap.get(neckSlot) ?? 0) + remNon)
    }
    outMap.set(headSlot, hNew)

    let sum = 0
    for (const w of outMap.values()) sum += w
    if (!(sum > 0)) continue
    const ent = Array.from(outMap.entries()).filter(([, w]) => w > 1e-6).sort((a, b) => (b[1] - a[1]) || (a[0] - b[0])).slice(0, 4)
    let entSum = 0
    for (const [, w] of ent) entSum += w
    for (let k = 0; k < 4; k++) {
      if (k < ent.length) {
        newSi[i * 4 + k] = ent[k][0]
        newSw[i * 4 + k] = ent[k][1] / entSum
      } else {
        newSi[i * 4 + k] = 0
        newSw[i * 4 + k] = 0
      }
    }
  }

  let modified = 0
  const deltaByBone = new Map<number, number>()
  for (let i = 0; i < n; i++) {
    const curMap = new Map<number, number>()
    for (let k = 0; k < 4; k++) {
      const w = swCur[i * 4 + k], b = siCur[i * 4 + k]
      if (w > 0) curMap.set(b, (curMap.get(b) ?? 0) + w)
    }
    const dstMap = new Map<number, number>()
    for (let k = 0; k < 4; k++) {
      if (newSw[i * 4 + k] > 0) dstMap.set(newSi[i * 4 + k], (dstMap.get(newSi[i * 4 + k]) ?? 0) + newSw[i * 4 + k])
    }
    let same = curMap.size === dstMap.size
    if (same) {
      for (const [b, w] of curMap) {
        if (Math.abs((dstMap.get(b) ?? -1) - w) > 1e-6) { same = false; break }
      }
    }
    if (same) continue
    modified++
    for (const b of new Set<number>([...curMap.keys(), ...dstMap.keys()])) {
      deltaByBone.set(b, (deltaByBone.get(b) ?? 0) + (dstMap.get(b) ?? 0) - (curMap.get(b) ?? 0))
    }
    siAttr.setXYZW(i, newSi[i * 4], newSi[i * 4 + 1], newSi[i * 4 + 2], newSi[i * 4 + 3])
    swAttr.setXYZW(i, newSw[i * 4], newSw[i * 4 + 1], newSw[i * 4 + 2], newSw[i * 4 + 3])
  }
  if (modified > 0) {
    siAttr.needsUpdate = true
    swAttr.needsUpdate = true
  }
  return { modified, deltaByBone }
}

/**
 * 支持两种调用方式（与 repairRoleLimb / repairRoleSkirt 对称，也可单传 avatar/root）：
 *   repairGeminiBody(avatarOrRoot, options?)
 *   repairGeminiBody(roleId, avatarOrRoot, options?)  // roleId 非 'gemini' 时跳过
 */
export function repairGeminiBody(
  roleIdOrRoot: string | AvatarLike | T.Object3D,
  avatarOrOptions?: AvatarLike | T.Object3D | GeminiBodyRepairOptions,
  maybeOptions?: GeminiBodyRepairOptions,
): GeminiBodyRepairReport {
  let roleId = 'gemini'
  let rootInput: unknown = roleIdOrRoot
  let options: GeminiBodyRepairOptions = {}
  if (typeof roleIdOrRoot === 'string') {
    roleId = normalizeRoleId(roleIdOrRoot)
    rootInput = avatarOrOptions
    options = maybeOptions ?? {}
  } else if (
    avatarOrOptions &&
    typeof avatarOrOptions === 'object' &&
    !(avatarOrOptions as T.Object3D).isObject3D &&
    !(avatarOrOptions as AvatarLike).root &&
    !(avatarOrOptions as AvatarLike).scene
  ) {
    options = avatarOrOptions as GeminiBodyRepairOptions
  }

  const label = String(options.label ?? 'gemini-chin-v3-smooth')
  const makeEmpty = (skipped: boolean, reason: string, ok = true): GeminiBodyRepairReport => ({
    ok, skipped, reason, applied: false, chinApplied: false,
    modifiedVertices: 0, modifiedMeshes: 0, perMesh: [], weightMassDeltaByBone: {},
    geometryTouched: false, bonesTouched: false, bindMatricesTouched: false, morphTargetsTouched: false,
    weightsNormalized: true, notes: [],
  })

  if (roleId !== 'gemini' && !roleId.startsWith('gemini')) return makeEmpty(true, 'non-gemini-role')
  const root = resolveRoot(rootInput)
  if (!root) return makeEmpty(true, 'no-root', false)
  if (options.skipChin) return makeEmpty(true, 'skipChin=true')

  const prev = repairedRoots.get(root)
  if (prev?.has(label)) return makeEmpty(true, 'already-repaired-on-this-root')

  root.updateMatrixWorld(true)
  const skinnedMeshes: T.SkinnedMesh[] = []
  root.traverse(o => { if ((o as T.SkinnedMesh).isSkinnedMesh) skinnedMeshes.push(o as T.SkinnedMesh) })
  skinnedMeshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)

  const perMesh: { name: string; modifiedVertices: number }[] = []
  const slotToBoneName = new Map<number, string>()
  let totalModified = 0
  const deltaByName = new Map<string, number>()
  for (const m of skinnedMeshes) {
    const r = repairChinOnMesh(m)
    perMesh.push({ name: m.name || '(unnamed)', modifiedVertices: r.modified })
    totalModified += r.modified
    for (const [slot, d] of r.deltaByBone) {
      const nm = m.skeleton.bones[slot]?.name ?? `slot${slot}`
      slotToBoneName.set(slot, nm)
      deltaByName.set(nm, (deltaByName.get(nm) ?? 0) + d)
    }
  }
  const weightMassDeltaByBone: Record<string, number> = {}
  for (const [nm, d] of deltaByName) if (Math.abs(d) > 0.01) weightMassDeltaByBone[nm] = Number(d.toFixed(4))

  if (!repairedRoots.has(root)) repairedRoots.set(root, new Set())
  repairedRoots.get(root)!.add(label)

  let normalizedOk = true
  for (const m of skinnedMeshes) {
    const sw = m.geometry.attributes.skinWeight
    for (let i = 0; i < sw.count; i++) {
      const s = sw.getComponent(i, 0) + sw.getComponent(i, 1) + sw.getComponent(i, 2) + sw.getComponent(i, 3)
      if (Math.abs(s - 1) > 1e-3) { normalizedOk = false; break }
    }
  }

  return {
    ok: true,
    skipped: totalModified === 0,
    reason: totalModified === 0 ? 'no-vertex-needed-change' : undefined,
    applied: totalModified > 0,
    chinApplied: totalModified > 0,
    modifiedVertices: totalModified,
    modifiedMeshes: perMesh.filter(p => p.modifiedVertices > 0).length,
    perMesh,
    weightMassDeltaByBone,
    geometryTouched: false,
    bonesTouched: false,
    bindMatricesTouched: false,
    morphTargetsTouched: false,
    weightsNormalized: normalizedOk,
    notes: [
      'Pure skinIndex/skinWeight edit on chin/jaw front shell only; POSITION/NORMAL/UV/morph/bind matrices untouched.',
      'Strict fixed-point weights (monotone max on pure geometric field) + per-root WeakMap guard make second calls no-ops.',
      'Sleeve, knee, leg and skirt weights intentionally left untouched; skip repairRoleLimb(\'gemini\') and repairRoleSkirt(\'gemini\') for Gemini in office runtime.',
    ],
  }
}

export default repairGeminiBody
