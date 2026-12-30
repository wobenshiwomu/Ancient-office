import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'

export type ClaudeColorSampler = (u: number, v: number) => readonly [number, number, number] | null

export type ClaudeFixOptions = {
  /** Optional offline/test sampler; production samples the embedded material texture on a canvas. */
  sampleColor?: ClaudeColorSampler
}

export type ClaudeFixReport = {
  ok: boolean
  modifiedVertices: number
  removedArmWeight: number
  creamSleeveTouched: number
  emissiveIntensity: number
  /** Kept for schema compatibility; spatial face-weight rewriting is disabled. */
  faceCoreBefore: number
  faceCoreAfter: number
  faceCoreCount: number
  colorRejectedVertices: number
  morphFaceVertices: number
  morphFaceHeadWeightBefore: number
  morphFaceHeadWeightAfter: number
  morphFaceWeightMaxDelta: number
  jawFixVertices: number
  jawHeadWeightBefore: number
  jawHeadWeightAfter: number
  jawWeightMaxDelta: number
  jawGeometryVertices: number
  jawGeometryLiftMax: number
  reason?: string
}

const ARM_ROLES: VRMHumanBoneName[] = [
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
]

function smoothstep(edge0: number, edge1: number, x: number) {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** Saturated orange-red hair, excluding pale skin, white cloth and dark trim. */
export function hairColorProbability(color: readonly [number, number, number] | null): number {
  if (!color) return 0
  const [r, g, b] = color
  const mx = Math.max(r, g, b, 1)
  const mn = Math.min(r, g, b)
  const saturation = (mx - mn) / mx
  return smoothstep(1.24, 1.58, r / (g + 1))
    * smoothstep(1.45, 1.95, r / (b + 1))
    * smoothstep(0.24, 0.43, saturation)
    * smoothstep(80, 130, r)
}

/** Skin hue used to separate leg/arm skin from white skirt cloth and dark trim. */
export function skinToneProbability(color: readonly [number, number, number] | null): number {
  if (!color) return 0
  const [r, g, b] = color
  const rg = r - g
  const gb = g - b
  return smoothstep(14, 28, rg)
    * (1 - smoothstep(72, 96, rg))
    * smoothstep(-2, 8, gb)
    * (1 - smoothstep(42, 62, gb))
    * smoothstep(155, 190, r)
}

export function createClaudeTextureSampler(root: T.Object3D, override?: ClaudeColorSampler): ClaudeColorSampler | null {
  if (override) return override
  const textures = new Set<T.Texture>()
  root.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    const mats = Array.isArray(node.material) ? node.material : [node.material]
    for (const m of mats) {
      if (m instanceof T.MeshStandardMaterial && m.emissiveMap) textures.add(m.emissiveMap)
    }
  })
  for (const tex of textures) {
    const img = tex.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | undefined
    const w = img ? (img.width || img.naturalWidth || 0) : 0
    const h = img ? (img.height || img.naturalHeight || 0) : 0
    if (!img || w <= 0 || h <= 0 || typeof document === 'undefined') continue
    try {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.drawImage(img as CanvasImageSource, 0, 0, w, h)
      const pixels = ctx.getImageData(0, 0, w, h).data
      return (u: number, v: number) => {
        let uu = u % 1, vv = v % 1
        if (uu < 0) uu += 1
        if (vv < 0) vv += 1
        const x = Math.min(w - 1, Math.max(0, Math.floor(uu * w)))
        const y = Math.min(h - 1, Math.max(0, Math.floor(vv * h)))
        const i = (y * w + x) * 4
        return [pixels[i], pixels[i + 1], pixels[i + 2]] as const
      }
    } catch {
      // Never fall back to geometry-only hair guesses when pixels are unavailable.
    }
  }
  return null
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
  let sum = 0
  for (const entry of four) sum += entry[1]
  if (sum <= 0) return
  skinIndex.setXYZW(i, four[0]?.[0] ?? 0, four[1]?.[0] ?? 0, four[2]?.[0] ?? 0, four[3]?.[0] ?? 0)
  skinWeight.setXYZW(i, (four[0]?.[1] ?? 0) / sum, (four[1]?.[1] ?? 0) / sum, (four[2]?.[1] ?? 0) / sum, (four[3]?.[1] ?? 0) / sum)
}

// Runtime-only repairs for built-in Xiao Ke (original .vrm bytes never modified):
// - Cap emissive intensity for indoor exposure and repair the lower-jaw skin rows.
//   The small jaw loop has neck/spine influence in the source rig, which pulls the
//   chin during the desk lean. Facial morph attributes themselves remain intact.
// - Hair arm-weight transfer requires orange-red texture evidence AND hair spatial
//   envelope. Geometry alone never authorizes a transfer. Only scalar envelopes are
//   smoothed on topology; full weight vectors are never cross-averaged.
export function fixBuiltinClaude(
  root: T.Object3D,
  humanBone: (name: VRMHumanBoneName) => T.Object3D | null,
  rawBone: ((name: VRMHumanBoneName) => T.Object3D | null) | undefined,
  options: ClaudeFixOptions = {},
): ClaudeFixReport {
  let emissiveIntensity = -1
  root.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    const mats = Array.isArray(node.material) ? node.material : [node.material]
    for (const m of mats) {
      if (m instanceof T.MeshStandardMaterial && m.emissiveMap) {
        m.emissiveIntensity = Math.min(m.emissiveIntensity, 0.62)
        emissiveIntensity = m.emissiveIntensity
      }
    }
  })

  const emptyFace = {
    faceCoreBefore: 0, faceCoreAfter: 0, faceCoreCount: 0,
    morphFaceVertices: 0, morphFaceHeadWeightBefore: 0, morphFaceHeadWeightAfter: 0, morphFaceWeightMaxDelta: 0,
    jawFixVertices: 0, jawHeadWeightBefore: 0, jawHeadWeightAfter: 0, jawWeightMaxDelta: 0,
    jawGeometryVertices: 0, jawGeometryLiftMax: 0,
  }
  const sampleColor = createClaudeTextureSampler(root, options.sampleColor)
  if (!sampleColor) {
    return { ok: false, modifiedVertices: 0, removedArmWeight: 0, creamSleeveTouched: 0, emissiveIntensity, colorRejectedVertices: 0, ...emptyFace, reason: 'texture pixels unavailable' }
  }

  root.updateMatrixWorld(true)
  const rawFn = rawBone ?? humanBone
  const headNode = rawFn('head')
  const ucNode = rawFn('upperChest') ?? rawFn('chest')
  if (!headNode || !ucNode) {
    return { ok: false, modifiedVertices: 0, removedArmWeight: 0, creamSleeveTouched: 0, emissiveIntensity, colorRejectedVertices: 0, ...emptyFace, reason: 'bones missing' }
  }

  const meshes: T.SkinnedMesh[] = []
  root.traverse(node => { if (node instanceof T.SkinnedMesh) meshes.push(node) })
  meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)
  const mesh = meshes[0]
  if (!mesh) {
    return { ok: false, modifiedVertices: 0, removedArmWeight: 0, creamSleeveTouched: 0, emissiveIntensity, colorRejectedVertices: 0, ...emptyFace, reason: 'main SkinnedMesh missing' }
  }

  const geo = mesh.geometry
  const posAttr = geo.getAttribute('position')
  const uvAttr = geo.getAttribute('uv')
  const skinIndex = geo.getAttribute('skinIndex')
  const skinWeight = geo.getAttribute('skinWeight')
  const idxAttr = geo.getIndex()
  if (!posAttr || !uvAttr || !skinIndex || !skinWeight || !idxAttr) {
    return { ok: false, modifiedVertices: 0, removedArmWeight: 0, creamSleeveTouched: 0, emissiveIntensity, colorRejectedVertices: 0, ...emptyFace, reason: 'attributes missing' }
  }

  mesh.skeleton.update()
  root.updateMatrixWorld(true)
  const bones = mesh.skeleton.bones
  const nb = bones.length
  const n = posAttr.count
  const headSlot = bones.findIndex(b => b === headNode)
  const ucSlot = bones.findIndex(b => b === ucNode)
  if (headSlot < 0 || ucSlot < 0) {
    return { ok: false, modifiedVertices: 0, removedArmWeight: 0, creamSleeveTouched: 0, emissiveIntensity, colorRejectedVertices: 0, ...emptyFace, reason: 'skin bone slots missing' }
  }

  const armBoneObjs = new Set<T.Object3D>()
  for (const role of ARM_ROLES) {
    const b = rawFn(role)
    if (b) armBoneObjs.add(b)
  }
  const armSlots = new Uint8Array(nb)
  for (let s = 0; s < nb; s++) if (armBoneObjs.has(bones[s])) armSlots[s] = 1
  const shoulderSlots = new Set<number>()
  for (const role of ['leftShoulder', 'rightShoulder'] as const) {
    const b = rawFn(role)
    const s = b ? bones.findIndex(x => x === b) : -1
    if (s >= 0) shoulderSlots.add(s)
  }

  const scale = root.scale.x > 0.01 && Number.isFinite(root.scale.x) ? root.scale.x : 1
  const headPos = headNode.getWorldPosition(new T.Vector3())
  const shL = rawFn('leftUpperArm')?.getWorldPosition(new T.Vector3()) ?? headPos
  const shR = rawFn('rightUpperArm')?.getWorldPosition(new T.Vector3()) ?? headPos

  const W = new Float32Array(n * nb)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      const s = skinIndex.getComponent(i, k), w = skinWeight.getComponent(i, k)
      if (s >= 0 && s < nb) W[i * nb + s] += w
    }
  }

  // Original-index topology plus weight-compatible position twins only.
  const adj: Set<number>[] = Array.from({ length: n }, () => new Set<number>())
  const link = (a: number, b: number) => { if (a !== b) { adj[a].add(b); adj[b].add(a) } }
  const ia = idxAttr.array
  for (let t = 0; t + 2 < ia.length; t += 3) {
    link(ia[t], ia[t + 1]); link(ia[t + 1], ia[t + 2]); link(ia[t + 2], ia[t])
  }

  const tmp = new T.Vector3()
  const restP = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    mesh.getVertexPosition(i, tmp).applyMatrix4(mesh.matrixWorld)
    restP[i * 3] = tmp.x; restP[i * 3 + 1] = tmp.y; restP[i * 3 + 2] = tmp.z
  }

  const hairProb = new Float32Array(n)
  const faceSkin = new Uint8Array(n)
  const morphFace = new Uint8Array(n)
  const morphAttrs = geo.morphAttributes.position ?? []
  const morphRelative = geo.morphTargetsRelative
  for (let i = 0; i < n; i++) {
    const c = sampleColor(uvAttr.getX(i), uvAttr.getY(i)) ?? [0, 0, 0]
    hairProb[i] = hairColorProbability(c)
    faceSkin[i] = skinToneProbability(c) > 0.6 && c[0] > 210 && c[1] > 160 && c[2] > 140 && c[0] - c[1] < 80 && c[1] - c[2] < 55 ? 1 : 0
    let maxDelta = 0
    for (const attr of morphAttrs) {
      const dx = morphRelative ? attr.getX(i) : attr.getX(i) - posAttr.getX(i)
      const dy = morphRelative ? attr.getY(i) : attr.getY(i) - posAttr.getY(i)
      const dz = morphRelative ? attr.getZ(i) : attr.getZ(i) - posAttr.getZ(i)
      maxDelta = Math.max(maxDelta, Math.sqrt(dx * dx + dy * dy + dz * dz) * scale)
    }
    morphFace[i] = maxDelta > 0.0008 ? 1 : 0
  }

  // The lowest facial loop carries a small amount of neck and spine weight.
  // It fits in the bind pose, then gets pulled down when the torso leans over
  // the desk. Restrict this repair to morph-support vertices on the front
  // lower face so the collar and bow stay untouched.
  const headInverse = headNode.matrixWorld.clone().invert()
  const jawFace = new Uint8Array(n)
  let jawFixVertices = 0
  let jawBeforeSum = 0
  let jawGeometryVertices = 0
  let jawGeometryLiftMax = 0
  const meshInverse = mesh.matrixWorld.clone().invert()
  const jawGeometryFace = new Uint8Array(n)
  const faceRegion = new Uint8Array(n)
  const faceQueue: number[] = []
  for (let i = 0; i < n; i++) {
    if (!morphFace[i]) continue
    const local = new T.Vector3(restP[i * 3], restP[i * 3 + 1], restP[i * 3 + 2]).applyMatrix4(headInverse)
    if (local.y < 0.09 && local.z < 0) {
      faceRegion[i] = 1
      faceQueue.push(i)
    }
  }
  for (let qi = 0; qi < faceQueue.length; qi++) {
    const i = faceQueue[qi]
    for (const q of adj[i]) {
      if (faceRegion[q] || !faceSkin[q]) continue
      const local = new T.Vector3(restP[q * 3], restP[q * 3 + 1], restP[q * 3 + 2]).applyMatrix4(headInverse)
      if (local.y < 0.03 || local.y > 0.13 || local.z < -0.09 || local.z > 0.01 || Math.abs(local.x) > 0.1) continue
      faceRegion[q] = 1
      faceQueue.push(q)
    }
  }
  let jawCenterXSum = 0
  let jawCenterXCount = 0
  for (let i = 0; i < n; i++) {
    const local = new T.Vector3(restP[i * 3], restP[i * 3 + 1], restP[i * 3 + 2]).applyMatrix4(headInverse)
    const lowerJaw = faceRegion[i] && local.y < 0.085
    if (!lowerJaw) continue
    jawGeometryFace[i] = 1
    jawCenterXSum += local.x
    jawCenterXCount++
    const headWeight = W[i * nb + headSlot]
    if (headWeight < 0.995) {
      jawFace[i] = 1
      jawFixVertices++
      jawBeforeSum += headWeight
    }
  }
  const jawCenterX = jawCenterXCount > 0 ? jawCenterXSum / jawCenterXCount : 0

  // Include the immediate facial boundary ring. The source jaw outline has a
  // few non-morph vertices that still participate in the same narrow cone.
  for (let i = 0; i < n; i++) {
    if (!jawGeometryFace[i]) continue
    for (const q of adj[i]) {
      const local = new T.Vector3(restP[q * 3], restP[q * 3 + 1], restP[q * 3 + 2]).applyMatrix4(headInverse)
      if (local.y < 0.086 && W[q * nb + headSlot] > 0.75) jawGeometryFace[q] = 1
    }
  }
  for (let i = 0; i < n; i++) {
    if (!jawGeometryFace[i]) continue
    const local = new T.Vector3(restP[i * 3], restP[i * 3 + 1], restP[i * 3 + 2]).applyMatrix4(headInverse)
    const lift = 0.012 * (1 - smoothstep(0.056, 0.072, local.y))
    const widen = 1 + 0.85 * (1 - smoothstep(0.056, 0.084, local.y))
    if (lift <= 1e-6 && widen <= 1.0001) continue
    local.y += lift
    local.x = jawCenterX + (local.x - jawCenterX) * widen
    const corrected = local.applyMatrix4(headNode.matrixWorld).applyMatrix4(meshInverse)
    posAttr.setXYZ(i, corrected.x, corrected.y, corrected.z)
    jawGeometryVertices++
    jawGeometryLiftMax = Math.max(jawGeometryLiftMax, lift)
  }

  const weightDistance = (a: number, b: number) => {
    let d = 0
    for (let s = 0; s < nb; s++) d += Math.abs(W[a * nb + s] - W[b * nb + s])
    return d
  }
  const quant = 1 / (0.0002 * scale)
  const groups = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(restP[i * 3] * quant)},${Math.round(restP[i * 3 + 1] * quant)},${Math.round(restP[i * 3 + 2] * quant)}`
    const list = groups.get(key)
    if (list) list.push(i)
    else groups.set(key, [i])
  }
  for (const ids of groups.values()) {
    if (ids.length < 2) continue
    let compatible = true
    for (let a = 0; a < ids.length && compatible; a++) {
      for (let b = a + 1; b < ids.length; b++) {
        if (weightDistance(ids[a], ids[b]) > 0.16 || Math.abs(hairProb[ids[a]] - hairProb[ids[b]]) > 0.45) {
          compatible = false
          break
        }
      }
    }
    if (compatible) for (let a = 1; a < ids.length; a++) link(ids[0], ids[a])
  }

  const hairBase = new Float32Array(n)
  const hairGate = new Float32Array(n)
  const protectedCore = new Uint8Array(n)
  let colorRejected = 0
  for (let i = 0; i < n; i++) {
    const x = restP[i * 3], y = restP[i * 3 + 1], z = restP[i * 3 + 2]
    const rLat = Math.hypot(x - headPos.x, z - headPos.z)
    const dy = y - headPos.y
    const fR = 1 - smoothstep(0.15 * scale, 0.25 * scale, rLat)
    const fTop = 1 - smoothstep(0.13 * scale, 0.19 * scale, dy)
    const fBot = smoothstep(-0.32 * scale, -0.23 * scale, dy)
    const sh = x >= headPos.x ? shL : shR
    const dyz = Math.hypot(y - sh.y, z - sh.z)
    const fArm = smoothstep(0.018 * scale, 0.036 * scale, dyz)
    const spatial = fR * fTop * fBot * fArm
    let aw = 0, shoulderW = 0
    for (let s = 0; s < nb; s++) {
      if (armSlots[s]) aw += W[i * nb + s]
      if (shoulderSlots.has(s)) shoulderW += W[i * nb + s]
    }
    if (aw > 0.8 && dyz < 0.016 * scale) protectedCore[i] = 1
    if (spatial > 0.25 && aw > 0.2 && hairProb[i] < 0.35) colorRejected++
    const shoulderFactor = 1 - smoothstep(0.32, 0.5, shoulderW)
    hairBase[i] = protectedCore[i] ? 0 : spatial * hairProb[i] * smoothstep(0.1, 0.38, aw) * shoulderFactor
    hairGate[i] = protectedCore[i] ? 0 : smoothstep(0.18, 0.48, hairProb[i]) * shoulderFactor
  }

  // Average over ALL topological neighbours (including zero entries) so an active
  // vertex is not pulled toward head while an adjacent zero neighbour stays on arm.
  let hairEnv = hairBase
  for (let iter = 0; iter < 5; iter++) {
    const next = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const nbrs = adj[i]
      if (nbrs.size === 0) { next[i] = hairEnv[i]; continue }
      let sum = 0
      for (const q of nbrs) sum += hairEnv[q]
      next[i] = hairEnv[i] * 0.5 + (sum / nbrs.size) * 0.5
    }
    hairEnv = next
  }

  const WT = new Float32Array(W)
  let jawHeadDeltaMax = 0
  let jawAfterSum = 0
  for (let i = 0; i < n; i++) {
    if (!jawFace[i]) continue
    const base = i * nb
    const before = WT[base + headSlot]
    let moved = 0
    for (let s = 0; s < nb; s++) {
      if (s === headSlot) continue
      moved += WT[base + s]
      WT[base + s] = 0
    }
    WT[base + headSlot] = before + moved
    jawAfterSum += WT[base + headSlot]
    jawHeadDeltaMax = Math.max(jawHeadDeltaMax, Math.abs(WT[base + headSlot] - before))
  }
  const remRaw = new Float32Array(n)
  for (let i = 0; i < n; i++) remRaw[i] = smoothstep(0.04, 0.6, hairEnv[i]) * 0.96
  let remField = remRaw
  for (let iter = 0; iter < 3; iter++) {
    const next = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const nbrs = adj[i]
      if (nbrs.size === 0) { next[i] = remField[i]; continue }
      let sum = 0
      for (const q of nbrs) sum += remField[q]
      next[i] = remField[i] * 0.55 + (sum / nbrs.size) * 0.45
    }
    remField = next
  }
  let gateSmooth = hairGate
  for (let iter = 0; iter < 6; iter++) {
    const next = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const nbrs = adj[i]
      if (nbrs.size === 0) { next[i] = gateSmooth[i]; continue }
      let sum = 0
      for (const q of nbrs) sum += gateSmooth[q]
      next[i] = gateSmooth[i] * 0.5 + (sum / nbrs.size) * 0.5
    }
    gateSmooth = next
  }
  const remFraction = new Float32Array(n)
  const yfac = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    remFraction[i] = protectedCore[i] ? 0 : remField[i] * gateSmooth[i]
    yfac[i] = Math.max(0.2, Math.min(0.88, 0.22 + 0.66 * smoothstep(headPos.y - 0.32 * scale, headPos.y - 0.03 * scale, restP[i * 3 + 1])))
  }
  for (let i = 0; i < n; i++) {
    if (protectedCore[i]) continue
    const base = i * nb
    const rem = remFraction[i]
    if (rem <= 0.002) continue
    let moved = 0
    for (let s = 0; s < nb; s++) {
      if (armSlots[s]) {
        const delta = W[base + s] * rem
        WT[base + s] -= delta
        moved += delta
      }
    }
    WT[base + headSlot] += moved * yfac[i]
    WT[base + ucSlot] += moved * (1 - yfac[i])
  }

  let totalModified = 0, totalRemovedArmWeight = 0, protectedSleeveChanged = 0
  let morphFaceVertices = 0, morphBeforeSum = 0, morphAfterSum = 0, morphWeightMaxDelta = 0
  for (let i = 0; i < n; i++) {
    const base = i * nb
    let maxDelta = 0
    for (let s = 0; s < nb; s++) maxDelta = Math.max(maxDelta, Math.abs(WT[base + s] - W[base + s]))
    if (maxDelta >= 0.004) {
      writeTopFour(WT.subarray(base, base + nb), i, skinIndex, skinWeight)
      totalModified++
      if (protectedCore[i]) protectedSleeveChanged++
      let awBefore = 0, awAfter = 0
      for (let s = 0; s < nb; s++) if (armSlots[s]) awBefore += W[base + s]
      for (let k = 0; k < 4; k++) {
        const s = skinIndex.getComponent(i, k)
        if (s >= 0 && s < nb && armSlots[s]) awAfter += skinWeight.getComponent(i, k)
      }
      totalRemovedArmWeight += Math.max(0, awBefore - awAfter)
    }
    if (morphFace[i]) {
      morphFaceVertices++
      morphBeforeSum += W[base + headSlot]
      let afterHead = 0
      for (let s = 0; s < nb; s++) morphWeightMaxDelta = Math.max(morphWeightMaxDelta, Math.abs(WT[base + s] - W[base + s]))
      for (let k = 0; k < 4; k++) if (skinIndex.getComponent(i, k) === headSlot) afterHead += skinWeight.getComponent(i, k)
      morphAfterSum += afterHead
    }
  }

  if (totalModified > 0) {
    skinIndex.needsUpdate = true
    skinWeight.needsUpdate = true
  }
  return {
    ok: true,
    modifiedVertices: totalModified,
    removedArmWeight: totalRemovedArmWeight,
    creamSleeveTouched: protectedSleeveChanged,
    emissiveIntensity,
    faceCoreCount: 0,
    faceCoreBefore: 0,
    faceCoreAfter: 0,
    colorRejectedVertices: colorRejected,
    morphFaceVertices,
    morphFaceHeadWeightBefore: morphFaceVertices > 0 ? morphBeforeSum / morphFaceVertices : 0,
    morphFaceHeadWeightAfter: morphFaceVertices > 0 ? morphAfterSum / morphFaceVertices : 0,
    morphFaceWeightMaxDelta: morphWeightMaxDelta,
    jawFixVertices,
    jawHeadWeightBefore: jawFixVertices > 0 ? jawBeforeSum / jawFixVertices : 0,
    jawHeadWeightAfter: jawFixVertices > 0 ? jawAfterSum / jawFixVertices : 0,
    jawWeightMaxDelta: jawHeadDeltaMax,
    jawGeometryVertices,
    jawGeometryLiftMax,
  }
}
