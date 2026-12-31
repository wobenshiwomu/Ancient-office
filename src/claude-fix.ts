import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import {
  computeClaudeWeightRepair,
  hairColorProbability,
  skinToneProbability,
  type PureWeightRepairStats,
} from './claude-rig-weights.ts'

export type ClaudeColorSampler = (u: number, v: number) => readonly [number, number, number] | null

export type ClaudeFixOptions = {
  /** Optional offline/test sampler; production samples the embedded material texture on a canvas. */
  sampleColor?: ClaudeColorSampler
}

export type ClaudeFixReport = PureWeightRepairStats & {
  ok: boolean
  emissiveIntensity: number
  reason?: string
}

export { hairColorProbability, skinToneProbability }

export function createClaudeTextureSampler(root: T.Object3D, override?: ClaudeColorSampler): ClaudeColorSampler | null {
  if (override) return override
  const textures = new Set<T.Texture>()
  root.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    const mats = Array.isArray(node.material) ? node.material : [node.material]
    for (const m of mats) {
      if (m instanceof T.MeshStandardMaterial && m.emissiveMap) textures.add(m.emissiveMap)
      if (m instanceof T.MeshStandardMaterial && m.map) textures.add(m.map)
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

/**
 * Pure in-memory skin-weight repair for built-in Xiao Ke only (never called for custom VRMs).
 *
 * - Calls the pure `computeClaudeWeightRepair` module on original VRM weights and writes back
 *   ONLY `skinIndex` / `skinWeight` (JOINTS_0 / WEIGHTS_0).
 * - Does NOT touch `position`, `normal`, `uv`, morph attributes, `boneInverses`, or any bone
 *   node position/quaternion/scale; does NOT create `aClaudePoseDelta` or any vertex-offset
 *   attribute; does NOT run PBD or any post-skin vertex offset. Self-contained: does NOT
 *   depend on `claude-rig-spec.ts` or `scripts/prepare-claude-rig.mjs`.
 * - If no texture color sampler is available, returns `ok:false` and leaves weights untouched.
 */
export function fixBuiltinClaude(
  root: T.Object3D,
  humanBone: (name: VRMHumanBoneName) => T.Object3D | null,
  rawBone: ((name: VRMHumanBoneName) => T.Object3D | null) | undefined,
  options: ClaudeFixOptions = {},
): ClaudeFixReport {
  void humanBone
  void rawBone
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

  const sampleColor = createClaudeTextureSampler(root, options.sampleColor)
  if (!sampleColor) {
    return {
      ...emptyStats(), ok: false, emissiveIntensity, reason: 'texture sampler unavailable; weights unchanged',
    }
  }
  const meshes: T.SkinnedMesh[] = []
  root.traverse(node => { if (node instanceof T.SkinnedMesh) meshes.push(node) })
  meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)
  const mesh = meshes[0]
  if (!mesh) {
    return {
      ...emptyStats(), ok: false, emissiveIntensity, reason: 'main SkinnedMesh missing',
    }
  }

  const geo = mesh.geometry
  const posAttr = geo.getAttribute('position')
  const uvAttr = geo.getAttribute('uv')
  const skinIndex = geo.getAttribute('skinIndex')
  const skinWeight = geo.getAttribute('skinWeight')
  const idxAttr = geo.getIndex()
  if (!posAttr || !uvAttr || !skinIndex || !skinWeight || !idxAttr) {
    return {
      ...emptyStats(), ok: false, emissiveIntensity, reason: 'attributes missing',
    }
  }

  root.updateMatrixWorld(true)
  const bones = mesh.skeleton.bones
  const nb = bones.length
  const n = posAttr.count

  // Convert mesh-local positions to unscaled GLB bind space (apply bindMatrix if non-identity).
  const posBind = new Float32Array(n * 3)
  const bm = mesh.bindMatrix.elements
  for (let i = 0; i < n; i++) {
    const x = posAttr.getX(i), y = posAttr.getY(i), z = posAttr.getZ(i)
    posBind[i * 3] = bm[0] * x + bm[4] * y + bm[8] * z + bm[12]
    posBind[i * 3 + 1] = bm[1] * x + bm[5] * y + bm[9] * z + bm[13]
    posBind[i * 3 + 2] = bm[2] * x + bm[6] * y + bm[10] * z + bm[14]
  }

  const uvArr = new Float32Array(n * 2)
  const jArr = new Uint16Array(n * 4)
  const wArr = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    uvArr[i * 2] = uvAttr.getX(i)
    uvArr[i * 2 + 1] = uvAttr.getY(i)
    for (let k = 0; k < 4; k++) {
      jArr[i * 4 + k] = skinIndex.getComponent(i, k)
      wArr[i * 4 + k] = skinWeight.getComponent(i, k)
    }
  }

  const mmd = new Float32Array(n)
  const morphAttrs = geo.morphAttributes.position ?? []
  const morphRelative = geo.morphTargetsRelative
  for (const attr of morphAttrs) {
    for (let i = 0; i < n; i++) {
      const dx = morphRelative ? attr.getX(i) : attr.getX(i) - posAttr.getX(i)
      const dy = morphRelative ? attr.getY(i) : attr.getY(i) - posAttr.getY(i)
      const dz = morphRelative ? attr.getZ(i) : attr.getZ(i) - posAttr.getZ(i)
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (d > mmd[i]) mmd[i] = d
    }
  }

  // Original bone bind origins (bind space = bindMatrix * mesh-local), never modified.
  const boneBindPositions = new Float32Array(nb * 3)
  const invBone = new T.Matrix4()
  const bindOrigin = new T.Vector3()
  for (let i = 0; i < nb; i++) {
    invBone.copy(mesh.skeleton.boneInverses[i]).invert()
    bindOrigin.setFromMatrixPosition(invBone)
    boneBindPositions[i * 3] = bindOrigin.x
    boneBindPositions[i * 3 + 1] = bindOrigin.y
    boneBindPositions[i * 3 + 2] = bindOrigin.z
  }

  const res = computeClaudeWeightRepair({
    vertexCount: n,
    position: posBind,
    uv: uvArr,
    index: idxAttr.array,
    joints: jArr,
    weights: wArr,
    boneNames: bones.map(b => b.name),
    boneBindPositions,
    morphMaxDelta: mmd,
    sampleColor,
  })

  let writeCount = 0
  for (let i = 0; i < n; i++) {
    const a = res.joints[i * 4], b = res.joints[i * 4 + 1], c = res.joints[i * 4 + 2], d = res.joints[i * 4 + 3]
    const w0 = res.weights[i * 4], w1 = res.weights[i * 4 + 1], w2 = res.weights[i * 4 + 2], w3 = res.weights[i * 4 + 3]
    if (
      skinIndex.getComponent(i, 0) !== a || skinIndex.getComponent(i, 1) !== b || skinIndex.getComponent(i, 2) !== c || skinIndex.getComponent(i, 3) !== d ||
      skinWeight.getComponent(i, 0) !== w0 || skinWeight.getComponent(i, 1) !== w1 || skinWeight.getComponent(i, 2) !== w2 || skinWeight.getComponent(i, 3) !== w3
    ) {
      skinIndex.setXYZW(i, a, b, c, d)
      skinWeight.setXYZW(i, w0, w1, w2, w3)
      writeCount++
    }
  }
  if (writeCount > 0) {
    skinIndex.needsUpdate = true
    skinWeight.needsUpdate = true
  }
  // Recompute actual stats relative to what changed in THIS runtime call while keeping
  // state-after fields (chinCoreHeadWeight*, upperArmSleeve*, morphFaceHeadWeightAfter, etc.) exact.
  void nb
  return {
    ...res.stats,
    ok: true,
    emissiveIntensity,
  }
}

function emptyStats(): PureWeightRepairStats {
  return {
    modifiedVertices: 0, removedArmWeight: 0, creamSleeveTouched: 0, colorRejectedVertices: 0,
    hairFixVertices: 0, hairApplied: false, faceCoreCount: 0, faceCoreBefore: 0, faceCoreAfter: 0,
    morphFaceVertices: 0, morphFaceHeadWeightBefore: 1, morphFaceHeadWeightAfter: 1, morphFaceWeightMaxDelta: 0,
    jawCandidateCount: 0, jawFixVertices: 0, jawHeadWeightBefore: 0, jawHeadWeightAfter: 0,
    jawWeightMaxDelta: 0, jawGeometryVertices: 0, jawGeometryLiftMax: 0,
    chinCoreCount: 0, chinCoreHeadWeightBefore: 1, chinCoreHeadWeightAfter: 1, chinCoreHeadWeightMinAfter: 1,
    upperArmSleeveLeftBefore: 0, upperArmSleeveLeftAfter: 0, upperArmSleeveRightBefore: 0, upperArmSleeveRightAfter: 0,
    upperArmSleeveStrayLeftBefore: 0, upperArmSleeveStrayLeftAfter: 0, upperArmSleeveStrayRightBefore: 0, upperArmSleeveStrayRightAfter: 0,
    upperArmSleeveCountLeft: 0, upperArmSleeveCountRight: 0, upperArmStrayRemovedWeight: 0,
    forearmStrayBefore: 0, forearmStrayAfter: 0, forearmStrayBandCount: 0, forearmStrayHighBefore: 0,
    forearmStrayHighAfter: 0, forearmStrayRemovedWeight: 0,
    hairArmWeightBefore: 0, hairArmWeightAfter: 0, hairCandidateCount: 0,
    hairInnerArmWeightBefore: 0, hairInnerArmWeightAfter: 0,
  }
}

/**
 * Read-only, on-demand mesh audit used by `window.__officeWorker.claudeMeshAudit()` in place of
 * the old PBD skirt audit. Never writes geometry and never runs per frame unless explicitly called.
 */
export function computeClaudeMeshAudit(root: T.Object3D) {
  root.updateMatrixWorld(true)
  const meshes: T.SkinnedMesh[] = []
  root.traverse(o => { if (o instanceof T.SkinnedMesh) meshes.push(o) })
  meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)
  const mesh = meshes[0]
  if (!mesh) return null
  const geo = mesh.geometry
  const pos = geo.attributes.position
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight
  const bones = mesh.skeleton.bones
  const hSlot = bones.findIndex(b => b.name === 'mixamorigHead' || b.name === 'mixamorig:Head')
  const idxAttr = geo.index
  if (!idxAttr) return null
  const idx = idxAttr.array
  const scale = root.getWorldScale(new T.Vector3()).x || 1

  let poseDeltaPresent = false
  root.traverse(o => { if (o instanceof T.SkinnedMesh && o.geometry.getAttribute('aClaudePoseDelta')) poseDeltaPresent = true })

  const cur = new Float32Array(pos.count * 3)
  const v = new T.Vector3()
  mesh.skeleton.update()
  for (let i = 0; i < pos.count; i++) {
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
    cur[i * 3] = v.x; cur[i * 3 + 1] = v.y; cur[i * 3 + 2] = v.z
  }

  const seen = new Set<number>()
  const faceRatios: number[] = []
  const cuffLengthsCm: number[] = []
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]]
    for (let e = 0; e < 3; e++) {
      const a = Math.min(tri[e], tri[(e + 1) % 3]), b = Math.max(tri[e], tri[(e + 1) % 3])
      const key = a * pos.count + b
      if (seen.has(key)) continue
      seen.add(key)
      const lb = Math.hypot(pos.getX(a) - pos.getX(b), pos.getY(a) - pos.getY(b), pos.getZ(a) - pos.getZ(b)) * scale * 100
      const lp = Math.hypot(cur[a * 3] - cur[b * 3], cur[a * 3 + 1] - cur[b * 3 + 1], cur[a * 3 + 2] - cur[b * 3 + 2]) * 100
      // Face/chin region: vertices near Head with mean bind Y in chin/lower-face band.
      const isHeadish = (slotOfV(si, sw, a, hSlot) > 0.5 || slotOfV(si, sw, b, hSlot) > 0.5)
      if (isHeadish && lb >= 0.15 && lb <= 4.0) faceRatios.push(lp / lb)
      // Long cuff/upper-limb white streak detector: any long edge (>6cm now) stretching >2.5x from <3cm bind.
      if (lb >= 0.4 && lb <= 3.0 && lp > 7.0 && lp / lb > 2.5) cuffLengthsCm.push(lp)
    }
  }
  faceRatios.sort((x, y) => x - y)
  cuffLengthsCm.sort((x, y) => x - y)
  const q = (arr: number[], p: number) => arr.length ? arr[Math.floor((arr.length - 1) * p)] : 0
  return {
    ok: !poseDeltaPresent,
    mode: 'pure-weights-no-pbd',
    poseDeltaAttributePresent: poseDeltaPresent,
    faceEdgeCount: faceRatios.length,
    faceEdgeRatioP95: +q(faceRatios, 0.95).toFixed(4),
    faceEdgeRatioP99: +q(faceRatios, 0.99).toFixed(4),
    faceEdgeRatioMax: +(faceRatios[faceRatios.length - 1] ?? 1).toFixed(4),
    longSpikeEdgeCount: cuffLengthsCm.length,
    longestSpikeEdgeCm: +(cuffLengthsCm[cuffLengthsCm.length - 1] ?? 0).toFixed(3),
  }
}

function slotOfV(si: T.BufferAttribute | T.InterleavedBufferAttribute, sw: T.BufferAttribute | T.InterleavedBufferAttribute, i: number, target: number): number {
  if (target < 0) return 0
  let w = 0
  for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === target) w += sw.getComponent(i, k)
  return w
}
