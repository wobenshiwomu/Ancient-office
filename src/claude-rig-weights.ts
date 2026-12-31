/**
 * Pure, deterministic, idempotent skin-weight repair for built-in Xiao Ke (02_Claude_V3.vrm).
 *
 * Used directly at runtime by `src/claude-fix.ts` on the original embedded VRM bytes.
 * Self-contained (no dependency on `claude-rig-spec.ts` or `prepare-claude-rig.mjs`).
 *
 * Hard guarantees:
 *  - Only computes JOINTS / WEIGHTS arrays. Never reads or writes POSITION, NORMAL, UV,
 *    morph geometry, bone transforms, or boneInverses.
 *  - Bone reference axes use the ORIGINAL bind bone origins (passed via `boneBindPositions`
 *    from `boneInverses`, with original-model constants as fallback). Bone pivots are NOT moved.
 *  - Envelope / target fields are pure functions of `position`, `uv` (pre-smoothed color
 *    probability) and `boneNames`, smoothed on short-edge triangle adjacency (distance-weighted,
 *    including 0 neighbors) so envelopes never bleed across long bridging triangles onto
 *    collars, neck skin, or hip/skirt cloth. Never multiplied by raw per-pixel color afterwards.
 *  - Constraint pipeline is a one-way DAG (chin Head floor -> upper-arm stray cap -> forearm
 *    stray cap -> hair arm cap to Head), so `F` is idempotent: a second pass changes 0 weights.
 *  - Outer T-pose lateral hair locks (|x| far out along horizontal arms in bind) intentionally
 *    keep their original smooth Arm/ForeArm rig so they continue to hang down along the arms;
 *    only inner shoulder-hair arm tug is converged smoothly to Head. This avoids Head-pivot
 *    horizontal fan wings (a 27cm bind-x strand rigidly attached to Head stays horizontal).
 */

export type ClaudeColorSampler = (u: number, v: number) => readonly [number, number, number] | null

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function shortBoneName(name: string): string {
  return name.replace(/^mixamorig:?/i, '')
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

const HEAD_BIND_POS: readonly [number, number, number] = [
  -0.0018667037824062968,
  0.34533333554557605,
  0.03178423981855788,
]
const FACE_CENTER_X = 0.0002441480755805969
const FACE_X0_CM = (FACE_CENTER_X - HEAD_BIND_POS[0]) * 100
const MIDLINE_X = -0.001866665176219801

/** Exact original bind bone origins (unscaled bind space, from original boneInverses). */
const ORIG_BONE_BIND: Record<string, readonly [number, number, number]> = {
  Hips: [-0.0018666616280216641, 0.09893333086022271, 0.06724165528264733],
  Spine: [-0.0018666612084538765, 0.1418666671157607, 0.07518934169167213],
  Spine1: [-0.001866658613242296, 0.19226666742860712, 0.08780421261181026],
  Spine2: [-0.001866665176219801, 0.2669332944700699, 0.08375497922754137],
  Neck: [-0.0018666757357995367, 0.3248000150204559, 0.06312707262196622],
  Head: HEAD_BIND_POS,
  LeftShoulder: [0.01866666704050543, 0.27159999517898203, 0.0731436820518608],
  LeftArm: [0.08026665314547475, 0.2855999828106317, 0.041309851367110864],
  LeftForeArm: [0.21022838888565298, 0.28559999527182955, 0.04130983012977298],
  LeftHand: [0.32687313098236503, 0.28559995183675113, 0.04130981415250617],
  RightShoulder: [-0.022400002800927705, 0.27159998986397343, 0.08379852376961361],
  RightArm: [-0.08399997803645849, 0.2855999877256715, 0.0839292391829248],
  RightForeArm: [-0.21396173045576067, 0.2855999613648002, 0.0839292843723236],
  RightHand: [-0.33060647341126315, 0.285599937329839, 0.08392931502505617],
}

export type PureWeightRepairInput = {
  vertexCount: number
  /** Length 3*n in unscaled GLB bind space (mesh local * bindMatrix). */
  position: ArrayLike<number>
  /** Length 2*n. */
  uv: ArrayLike<number>
  /** Triangle list indices. */
  index: ArrayLike<number>
  /** Length 4*n joint slot indices. */
  joints: ArrayLike<number>
  /** Length 4*n joint weights. */
  weights: ArrayLike<number>
  /** Slot -> bone node name (mixamorig:Head or mixamorigLeftArm). */
  boneNames: readonly string[]
  /** Optional length 3*nb original bone bind origins in the same bind space (from boneInverses). */
  boneBindPositions?: ArrayLike<number> | null
  /** Optional per-vertex max morph displacement in unscaled meters. */
  morphMaxDelta?: ArrayLike<number> | null
  sampleColor?: ClaudeColorSampler | null
}

export type PureWeightRepairStats = {
  modifiedVertices: number
  removedArmWeight: number
  creamSleeveTouched: number
  colorRejectedVertices: number
  hairFixVertices: number
  hairApplied: boolean
  faceCoreCount: number
  faceCoreBefore: number
  faceCoreAfter: number
  morphFaceVertices: number
  morphFaceHeadWeightBefore: number
  morphFaceHeadWeightAfter: number
  morphFaceWeightMaxDelta: number
  jawCandidateCount: number
  jawFixVertices: number
  jawHeadWeightBefore: number
  jawHeadWeightAfter: number
  jawWeightMaxDelta: number
  jawGeometryVertices: number
  jawGeometryLiftMax: number
  chinCoreCount: number
  chinCoreHeadWeightBefore: number
  chinCoreHeadWeightAfter: number
  chinCoreHeadWeightMinAfter: number
  upperArmSleeveLeftBefore: number
  upperArmSleeveLeftAfter: number
  upperArmSleeveRightBefore: number
  upperArmSleeveRightAfter: number
  upperArmSleeveStrayLeftBefore: number
  upperArmSleeveStrayLeftAfter: number
  upperArmSleeveStrayRightBefore: number
  upperArmSleeveStrayRightAfter: number
  upperArmSleeveCountLeft: number
  upperArmSleeveCountRight: number
  upperArmStrayRemovedWeight: number
  forearmStrayBefore: number
  forearmStrayAfter: number
  forearmStrayBandCount: number
  forearmStrayHighBefore: number
  forearmStrayHighAfter: number
  forearmStrayRemovedWeight: number
  hairArmWeightBefore: number
  hairArmWeightAfter: number
  hairCandidateCount: number
  hairInnerArmWeightBefore: number
  hairInnerArmWeightAfter: number
}

export type PureWeightRepairResult = {
  joints: Uint16Array
  weights: Float32Array
  stats: PureWeightRepairStats
}

type Csr = { start: Int32Array; list: Int32Array }
type WeightedCsr = { start: Int32Array; list: Int32Array; weight: Float32Array }

/** Fast allocation-free CSR topology adjacency over original triangle indices. */
export function buildTopologyCsr(vertexCount: number, index: ArrayLike<number>): Csr {
  const triCount = Math.floor(index.length / 3)
  const cap = triCount * 6
  const edgesA = new Int32Array(cap)
  const edgesB = new Int32Array(cap)
  let e = 0
  for (let t = 0; t < triCount; t++) {
    const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2]
    if (a === b || b === c || a === c) continue
    edgesA[e] = a; edgesB[e] = b; e++
    edgesA[e] = b; edgesB[e] = c; e++
    edgesA[e] = a; edgesB[e] = c; e++
    edgesA[e] = b; edgesB[e] = a; e++
    edgesA[e] = c; edgesB[e] = a; e++
    edgesA[e] = c; edgesB[e] = b; e++
  }
  const start = new Int32Array(vertexCount + 1)
  for (let i = 0; i < e; i++) start[edgesA[i] + 1]++
  for (let i = 0; i < vertexCount; i++) start[i + 1] += start[i]
  const cursor = start.slice(0, vertexCount)
  const list = new Int32Array(e)
  for (let i = 0; i < e; i++) {
    const s = edgesA[i]
    list[cursor[s]++] = edgesB[i]
  }
  let outN = 0
  const outStart = new Int32Array(vertexCount + 1)
  const outList = new Int32Array(e)
  for (let v = 0; v < vertexCount; v++) {
    const s0 = start[v], s1 = start[v + 1]
    const slice = list.subarray(s0, s1)
    for (let i = 1; i < slice.length; i++) {
      const val = slice[i]
      let j = i - 1
      while (j >= 0 && slice[j] > val) {
        slice[j + 1] = slice[j]
        j--
      }
      slice[j + 1] = val
    }
    outStart[v] = outN
    let prev = -1
    for (let i = 0; i < slice.length; i++) {
      const nb = slice[i]
      if (nb === prev || nb === v) continue
      prev = nb
      outList[outN++] = nb
    }
  }
  outStart[vertexCount] = outN
  return { start: outStart, list: outList.subarray(0, outN) }
}

/**
 * Short-edge Gaussian-weighted CSR for envelope smoothing.
 * Long bridging triangles (hair cards / skirt panels up to 19cm) are excluded so local
 * smoothing never hops across body parts onto collars, necks, or hip cloth. Neighbor values
 * of 0 participate normally in the weighted average (no mask-only renormalization).
 */
function buildSmoothCsr(vertexCount: number, pos: ArrayLike<number>, index: ArrayLike<number>, maxEdge: number, sigma: number): WeightedCsr {
  const csr = buildTopologyCsr(vertexCount, index)
  const maxE2 = maxEdge * maxEdge
  const inv2s2 = 1 / (2 * sigma * sigma)
  const start = new Int32Array(vertexCount + 1)
  const list = new Int32Array(csr.list.length)
  const weight = new Float32Array(csr.list.length)
  let outN = 0
  for (let v = 0; v < vertexCount; v++) {
    start[v] = outN
    const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2]
    for (let k = csr.start[v]; k < csr.start[v + 1]; k++) {
      const nb = csr.list[k]
      const dx = pos[nb * 3] - px, dy = pos[nb * 3 + 1] - py, dz = pos[nb * 3 + 2] - pz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 > maxE2 || d2 <= 0) continue
      list[outN] = nb
      weight[outN] = Math.exp(-d2 * inv2s2)
      outN++
    }
  }
  start[vertexCount] = outN
  return { start, list: list.subarray(0, outN), weight: weight.subarray(0, outN) }
}

function smoothWeightedCsr(src: Float32Array, csr: WeightedCsr, iters: number, selfW: number): Float32Array {
  const n = src.length
  let cur: Float32Array = src
  const { start, list, weight } = csr
  for (let it = 0; it < iters; it++) {
    const next = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const s0 = start[i], s1 = start[i + 1]
      if (s0 === s1) {
        next[i] = cur[i]
        continue
      }
      let num = selfW * cur[i], den = selfW
      for (let k = s0; k < s1; k++) {
        const w = weight[k]
        num += w * cur[list[k]]
        den += w
      }
      next[i] = num / den
    }
    cur = next
  }
  return cur
}

type SegOut = { t: number; d: number }
function segDistT(px: number, py: number, pz: number, A: readonly number[], B: readonly number[], out: SegOut): SegOut {
  const abx = B[0] - A[0], aby = B[1] - A[1], abz = B[2] - A[2]
  const l2 = abx * abx + aby * aby + abz * abz || 1
  const t = ((px - A[0]) * abx + (py - A[1]) * aby + (pz - A[2]) * abz) / l2
  const tc = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = px - (A[0] + abx * tc), dy = py - (A[1] + aby * tc), dz = pz - (A[2] + abz * tc)
  out.t = t
  out.d = Math.sqrt(dx * dx + dy * dy + dz * dz)
  return out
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

export function computeClaudeWeightRepair(input: PureWeightRepairInput): PureWeightRepairResult {
  const {
    vertexCount: n, position: pos, uv, index, joints, weights, boneNames,
    morphMaxDelta, sampleColor, boneBindPositions,
  } = input
  const boneNamesShort = boneNames.map(shortBoneName)
  const nb = boneNames.length
  const slotOf = (short: string) => boneNamesShort.indexOf(short)
  const hSlot = slotOf('Head')

  const outJ = new Uint16Array(n * 4)
  const outW = new Float32Array(n * 4)
  for (let i = 0; i < n * 4; i++) {
    outJ[i] = joints[i]
    outW[i] = weights[i]
  }

  const W = new Float32Array(n * Math.max(1, nb))
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      const s = joints[i * 4 + k], w = weights[i * 4 + k]
      if (s >= 0 && s < nb && w > 0) W[i * nb + s] += w
    }
  }

  const allArmSlots = [
    'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
    'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  ].map(slotOf).filter(s => s >= 0)
  const upperArmStraySlots = ['Neck', 'Spine', 'Spine1', 'Spine2'].map(slotOf).filter(s => s >= 0)
  const foreStraySlots = ['Hips', 'Spine', 'Spine1', 'Spine2'].map(slotOf).filter(s => s >= 0)

  if (hSlot < 0 || nb === 0 || !n) {
    return { joints: outJ, weights: outW, stats: { ...emptyStats(), hairApplied: typeof sampleColor === 'function' } }
  }

  const lArmS = slotOf('LeftArm'), rArmS = slotOf('RightArm')
  const lFaS = slotOf('LeftForeArm'), rFaS = slotOf('RightForeArm')

  const bonePos = (short: string): readonly [number, number, number] => {
    const s = slotOf(short)
    if (boneBindPositions && s >= 0 && boneBindPositions.length >= (s + 1) * 3) {
      return [boneBindPositions[s * 3], boneBindPositions[s * 3 + 1], boneBindPositions[s * 3 + 2]]
    }
    return ORIG_BONE_BIND[short] || HEAD_BIND_POS
  }

  const segs = {
    uaL: { A: bonePos('LeftArm'), B: bonePos('LeftForeArm') },
    uaR: { A: bonePos('RightArm'), B: bonePos('RightForeArm') },
    faL: { A: bonePos('LeftForeArm'), B: bonePos('LeftHand') },
    faR: { A: bonePos('RightForeArm'), B: bonePos('RightHand') },
  }

  // Short-edge smoothing graph (<= 3cm bind edges, sigma 1.3cm) prevents cross-part envelope bleed.
  const smoothCsr = buildSmoothCsr(n, pos, index, 0.045, 0.018)

  // 1. Chin / lower-mandible Head target field (position-only, monotone max -> idempotent).
  const tChinRaw = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const dx = (pos[i * 3] - HEAD_BIND_POS[0]) * 100 - FACE_X0_CM
    const y = (pos[i * 3 + 1] - HEAD_BIND_POS[1]) * 100
    const z = (pos[i * 3 + 2] - HEAD_BIND_POS[2]) * 100
    if (y < -1.2 || y > 3.5 || Math.abs(dx) > 4.2 || z < 4.0) continue
    const u = y - (0.02 * dx * dx)
    const fY = smoothstep(-0.85, -0.05, u)
    const fX = 1 - smoothstep(2.4, 3.6, Math.abs(dx))
    const fZ = smoothstep(4.8, 5.7, z - 0.12 * dx * dx)
    tChinRaw[i] = fY * fX * fZ
  }
  const tChinSmooth = smoothWeightedCsr(tChinRaw, smoothCsr, 3, 0.5)
  const tChin = new Float32Array(n)
  for (let i = 0; i < n; i++) tChin[i] = smoothstep(0.18, 0.86, tChinSmooth[i])

  // Pre-smoothed hair color probability (never multiply by raw per-pixel color later).
  const hairApplied = typeof sampleColor === 'function'
  const hairRawProb = new Float32Array(n)
  let hairSmoothProb: Float32Array = new Float32Array(n)
  if (hairApplied) {
    for (let i = 0; i < n; i++) hairRawProb[i] = hairColorProbability(sampleColor!(uv[i * 2], uv[i * 2 + 1]))
    hairSmoothProb = smoothWeightedCsr(hairRawProb, smoothCsr, 5, 0.5)
  }

  // Non-hair gate for sleeve cleanups (fully 0 for hairSmoothProb >= 0.25; disjoint from hair gate).
  const nonHairGate = new Float32Array(n)
  for (let i = 0; i < n; i++) nonHairGate[i] = hairApplied ? (1 - smoothstep(0.1, 0.26, hairSmoothProb[i])) : 1

  // 2. Upper-arm sleeve stray cap field (Neck/Spine/Spine1/Spine2 total cap -> side UpperArm).
  // Separate left/right fields with disjoint side gates so adjacent vertices can never be
  // sent to opposite arms, and compact tube around original bone axis excludes torso blouse.
  const capUASlots = new Float32Array(n).fill(1)
  const sideUATarget: number[] = new Array(n).fill(-1)
  {
    const fL = new Float32Array(n), fR = new Float32Array(n)
    const envRawL = new Float32Array(n), envRawR = new Float32Array(n)
    const tubeL = new Float32Array(n), tubeR = new Float32Array(n)
    const out: SegOut = { t: 0, d: 0 }
    for (let i = 0; i < n; i++) {
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2]
      const sideX = px - MIDLINE_X
      const sideGateL = smoothstep(0.015, 0.06, sideX)
      const sideGateR = smoothstep(0.015, 0.06, -sideX)
      // Left (+X)
      {
        const { t, d } = segDistT(px, py, pz, segs.uaL.A, segs.uaL.B, out)
        if (t >= -0.1 && t <= 1.15 && d <= 0.08) {
          const tube = smoothstep(0.0, 0.14, t) * (1 - smoothstep(0.84, 1.04, t)) * (1 - smoothstep(0.03, 0.062, d))
          tubeL[i] = tube
          envRawL[i] = tube * nonHairGate[i] * sideGateL
        }
      }
      // Right (-X)
      {
        const { t, d } = segDistT(px, py, pz, segs.uaR.A, segs.uaR.B, out)
        if (t >= -0.1 && t <= 1.15 && d <= 0.08) {
          const tube = smoothstep(0.0, 0.14, t) * (1 - smoothstep(0.84, 1.04, t)) * (1 - smoothstep(0.03, 0.062, d))
          tubeR[i] = tube
          envRawR[i] = tube * nonHairGate[i] * sideGateR
        }
      }
    }
    const smL = smoothWeightedCsr(envRawL, smoothCsr, 6, 0.4)
    const smR = smoothWeightedCsr(envRawR, smoothCsr, 6, 0.4)
    for (let i = 0; i < n; i++) {
      const sideGateL = smoothstep(0.015, 0.06, pos[i * 3] - MIDLINE_X)
      const sideGateR = smoothstep(0.015, 0.06, MIDLINE_X - pos[i * 3])
      fL[i] = Math.max(0, Math.min(1, (smL[i] * tubeL[i] - 0.05) * 1.7)) * sideGateL
      fR[i] = Math.max(0, Math.min(1, (smR[i] * tubeR[i] - 0.05) * 1.7)) * sideGateR
      sideUATarget[i] = pos[i * 3] >= MIDLINE_X ? lArmS : rArmS
      if (sideUATarget[i] < 0) sideUATarget[i] = lArmS >= 0 ? lArmS : rArmS
    }
    const fFinalL = smoothWeightedCsr(fL, smoothCsr, 5, 0.4)
    const fFinalR = smoothWeightedCsr(fR, smoothCsr, 5, 0.4)
    for (let i = 0; i < n; i++) {
      const fUA = Math.max(fFinalL[i], fFinalR[i])
      capUASlots[i] = 1 - 0.85 * fUA
    }
  }

  // 3. Forearm / cuff stray cap field (Hips/Spine/Spine1/Spine2 total cap -> side ForeArm).
  // Compact tube strictly around original forearm axis + side gate excludes hip/skirt panels.
  const capFASlots = new Float32Array(n).fill(1)
  const sideFATarget: number[] = new Array(n).fill(-1)
  {
    const envRawL = new Float32Array(n), envRawR = new Float32Array(n)
    const tubeL = new Float32Array(n), tubeR = new Float32Array(n)
    const out: SegOut = { t: 0, d: 0 }
    for (let i = 0; i < n; i++) {
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2]
      const sideX = px - MIDLINE_X
      const sideGateL = smoothstep(0.04, 0.11, sideX)
      const sideGateR = smoothstep(0.04, 0.11, -sideX)
      {
        const { t, d } = segDistT(px, py, pz, segs.faL.A, segs.faL.B, out)
        if (t >= -0.1 && t <= 1.32 && d <= 0.095) {
          const tube = smoothstep(-0.04, 0.08, t) * (1 - smoothstep(1.02, 1.26, t)) * (1 - smoothstep(0.038, 0.078, d))
          tubeL[i] = tube
          envRawL[i] = tube * nonHairGate[i] * sideGateL
        }
      }
      {
        const { t, d } = segDistT(px, py, pz, segs.faR.A, segs.faR.B, out)
        if (t >= -0.1 && t <= 1.32 && d <= 0.095) {
          const tube = smoothstep(-0.04, 0.08, t) * (1 - smoothstep(1.02, 1.26, t)) * (1 - smoothstep(0.038, 0.078, d))
          tubeR[i] = tube
          envRawR[i] = tube * nonHairGate[i] * sideGateR
        }
      }
    }
    const smL = smoothWeightedCsr(envRawL, smoothCsr, 7, 0.35)
    const smR = smoothWeightedCsr(envRawR, smoothCsr, 7, 0.35)
    const fRawL = new Float32Array(n), fRawR = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const sideX = pos[i * 3] - MIDLINE_X
      const sideGateL = smoothstep(0.04, 0.11, sideX)
      const sideGateR = smoothstep(0.04, 0.11, -sideX)
      fRawL[i] = Math.max(0, Math.min(1, (smL[i] * tubeL[i] - 0.05) * 1.7)) * sideGateL
      fRawR[i] = Math.max(0, Math.min(1, (smR[i] * tubeR[i] - 0.05) * 1.7)) * sideGateR
      sideFATarget[i] = sideX >= 0 ? lFaS : rFaS
      if (sideFATarget[i] < 0) sideFATarget[i] = lFaS >= 0 ? lFaS : rFaS
    }
    const fFinalL = smoothWeightedCsr(fRawL, smoothCsr, 6, 0.35)
    const fFinalR = smoothWeightedCsr(fRawR, smoothCsr, 6, 0.35)
    for (let i = 0; i < n; i++) {
      // Side-specific cap & target pairing via side-weighted sum cap
      const fFA = Math.max(fFinalL[i], fFinalR[i])
      capFASlots[i] = 1 - 0.85 * fFA
    }
  }

  // 4. Inner shoulder-hair arm-weight cap -> Head (position & pre-smoothed color only).
  // Outer lateral T-pose locks (|x| far out along arms) stay on original smooth arm rig.
  const capHairArm = new Float32Array(n).fill(1)
  const fHairField = new Float32Array(n)
  const protectedSleeve = new Uint8Array(n)
  if (hairApplied) {
    const remRaw = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2]
      const ax = Math.abs(px - MIDLINE_X)
      const fY = smoothstep(0.145, 0.205, py) * (1 - smoothstep(0.295, 0.345, py))
      const fX = 1 - smoothstep(0.062, 0.124, ax)
      const fZ = 1 - smoothstep(0.08, 0.13, pz)
      const gateH = smoothstep(0.32, 0.65, hairSmoothProb[i])
      remRaw[i] = fY * fX * fZ * gateH
      if (hairSmoothProb[i] < 0.12) protectedSleeve[i] = 1
    }
    const remSm = smoothWeightedCsr(remRaw, smoothCsr, 12, 0.3)
    const fRaw = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const gateSm = smoothstep(0.22, 0.48, hairSmoothProb[i])
      fRaw[i] = Math.max(0, Math.min(1, (remSm[i] - 0.05) * 1.6)) * gateSm
    }
    const fHair = smoothWeightedCsr(fRaw, smoothCsr, 5, 0.4)
    for (let i = 0; i < n; i++) {
      // Smooth dead-zone floor on the smoothed field: hair cap is identically 1 outside the
      // hair core (fHair < 0.035), so pale non-hair boundary vertices lose zero arm weight.
      const fe = smoothstep(0.035, 0.22, fHair[i])
      fHairField[i] = fe
      capHairArm[i] = 1 - 0.92 * fe
    }
  }

  const row = new Float32Array(nb)
  let modifiedVertices = 0, removedArmWeightTotal = 0, protectedSleeveChanged = 0
  let hairFixVertices = 0

  const applyConstraints = (i: number, base: number, r: Float32Array): number => {
    // 1. Chin Head floor (Head is never reduced by any later step).
    const targetH = Math.max(r[hSlot], Math.min(1, tChin[i]))
    if (targetH > r[hSlot] + 1e-9) {
      const scaleOther = (1 - targetH) / Math.max(1e-6, 1 - r[hSlot])
      for (let s = 0; s < nb; s++) if (s !== hSlot) r[s] *= scaleOther
      r[hSlot] = targetH
    }

    // 2. Upper-arm stray total cap -> side UpperArm (one-way: adds only to Arm).
    let sumUA = 0
    for (const s of upperArmStraySlots) sumUA += r[s]
    const capUA = capUASlots[i]
    if (sumUA > capUA && sumUA > 1e-6) {
      const scale = capUA / sumUA
      const freed = sumUA - capUA
      for (const s of upperArmStraySlots) r[s] *= scale
      if (sideUATarget[i] >= 0) r[sideUATarget[i]] += freed
    }

    // 3. Forearm stray total cap -> side ForeArm (never touches Neck or Arm; adds to ForeArm).
    let sumFA = 0
    for (const s of foreStraySlots) sumFA += r[s]
    const capFA = capFASlots[i]
    if (sumFA > capFA && sumFA > 1e-6) {
      const scale = capFA / sumFA
      const freed = sumFA - capFA
      for (const s of foreStraySlots) r[s] *= scale
      if (sideFATarget[i] >= 0) r[sideFATarget[i]] += freed
    }

    // 4. Inner shoulder-hair arm sum cap -> Head (removes arm weight; adds only to Head).
    let removedHairArm = 0
    const ch = capHairArm[i]
    if (ch < 0.999999) {
      let sArm = 0
      for (const s of allArmSlots) sArm += r[s]
      if (sArm > ch && sArm > 1e-6) {
        const scale = ch / sArm
        const excess = sArm - ch
        for (const s of allArmSlots) r[s] *= scale
        r[hSlot] += excess
        removedHairArm = excess
      }
    }
    void base
    return removedHairArm
  }

  for (let i = 0; i < n; i++) {
    const base = i * nb
    for (let s = 0; s < nb; s++) row[s] = W[base + s]
    const removedHairArmFirst = applyConstraints(i, base, row)

    let preDelta = 0
    for (let s = 0; s < nb; s++) preDelta = Math.max(preDelta, Math.abs(row[s] - W[base + s]))
    if (preDelta < 0.004) continue

    let sumR = 0
    for (let s = 0; s < nb; s++) sumR += row[s]
    if (sumR > 1e-6) for (let s = 0; s < nb; s++) row[s] /= sumR

    const prevRow = new Float32Array(nb)
    for (let it = 0; it < 24; it++) {
      prevRow.set(row)
      const idx: number[] = []
      for (let s = 0; s < nb; s++) if (row[s] > 0) idx.push(s)
      idx.sort((a, b) => (row[b] - row[a]) || (a - b))
      const keep = new Set(idx.slice(0, 4))
      for (let s = 0; s < nb; s++) if (!keep.has(s)) row[s] = 0
      let sBefore = 0
      for (const s of keep) sBefore += row[s]
      if (sBefore <= 1e-6) break
      for (let s = 0; s < nb; s++) row[s] /= sBefore
      applyConstraints(i, base, row)
      let dIter = 0
      for (let s = 0; s < nb; s++) dIter = Math.max(dIter, Math.abs(row[s] - prevRow[s]))
      if (it >= 1 && dIter < 1e-6) break
    }
    let sEnd = 0
    for (let s = 0; s < nb; s++) sEnd += row[s]
    if (sEnd > 1e-6) for (let s = 0; s < nb; s++) row[s] /= sEnd

    const idx: number[] = []
    for (let s = 0; s < nb; s++) if (row[s] > 1e-6) idx.push(s)
    idx.sort((a, b) => (row[b] - row[a]) || (a - b))
    const four = idx.slice(0, 4)
    const wFour = [0, 0, 0, 0]
    let fourSum = 0
    for (const s of four) fourSum += row[s]
    if (fourSum <= 1e-6) continue
    let maxDelta = 0
    for (let k = 0; k < 4; k++) {
      if (k < four.length) {
        wFour[k] = Math.fround(row[four[k]] / fourSum)
        maxDelta = Math.max(maxDelta, Math.abs(wFour[k] - W[base + four[k]]))
      }
    }
    if (maxDelta >= 0.004) {
      let s4 = 0
      for (let k = 0; k < 4; k++) {
        outJ[i * 4 + k] = k < four.length ? four[k] : 0
        outW[i * 4 + k] = wFour[k]
        s4 += outW[i * 4 + k]
      }
      outW[i * 4] = Math.fround(outW[i * 4] + (1 - s4))
      let armBefore = 0, armAfter = 0
      for (const s of allArmSlots) {
        armBefore += W[base + s]
        for (let k = 0; k < 4; k++) if (outJ[i * 4 + k] === s) armAfter += outW[i * 4 + k]
      }
      if (armBefore > armAfter) removedArmWeightTotal += armBefore - armAfter
      if (protectedSleeve[i] && armAfter < armBefore - 0.004) protectedSleeveChanged++
      modifiedVertices++
      if (removedHairArmFirst > 0.01) hairFixVertices++
    }
  }

  let upperArmStrayRemovedWeight = 0, forearmStrayRemovedWeight = 0
  for (let i = 0; i < n; i++) {
    for (const s of upperArmStraySlots) {
      let wa = 0
      for (let k = 0; k < 4; k++) if (outJ[i * 4 + k] === s) wa += outW[i * 4 + k]
      upperArmStrayRemovedWeight += Math.max(0, W[i * nb + s] - wa)
    }
    for (const s of foreStraySlots) {
      let wa = 0
      for (let k = 0; k < 4; k++) if (outJ[i * 4 + k] === s) wa += outW[i * 4 + k]
      forearmStrayRemovedWeight += Math.max(0, W[i * nb + s] - wa)
    }
  }

  const metrics = computeClaudeWeightMetrics({
    position: pos, vertexCount: n, morphMaxDelta, hSlot, allArmSlots, upperArmStraySlots, foreStraySlots,
    slotOf, W, outJ, outW, hairApplied, hairSmoothProb, hairRawProb, fHairField, segs,
  })

  return {
    joints: outJ,
    weights: outW,
    stats: {
      ...metrics,
      modifiedVertices,
      removedArmWeight: removedArmWeightTotal,
      creamSleeveTouched: protectedSleeveChanged,
      hairFixVertices,
      hairApplied,
      upperArmStrayRemovedWeight,
      forearmStrayRemovedWeight,
    },
  }
}

function computeClaudeWeightMetrics(ctx: {
  position: ArrayLike<number>
  vertexCount: number
  morphMaxDelta?: ArrayLike<number> | null
  hSlot: number
  allArmSlots: number[]
  upperArmStraySlots: number[]
  foreStraySlots: number[]
  slotOf: (s: string) => number
  W: Float32Array
  outJ: Uint16Array
  outW: Float32Array
  hairApplied: boolean
  hairSmoothProb: Float32Array
  hairRawProb: Float32Array
  fHairField: Float32Array
  segs: {
    uaL: { A: readonly number[]; B: readonly number[] }
    uaR: { A: readonly number[]; B: readonly number[] }
    faL: { A: readonly number[]; B: readonly number[] }
    faR: { A: readonly number[]; B: readonly number[] }
  }
}) {
  const { position: pos, vertexCount: n, morphMaxDelta, hSlot, allArmSlots, foreStraySlots, W, outJ, outW } = ctx
  const nb = W.length / Math.max(1, n)
  const sLU = ctx.slotOf('LeftArm'), sRU = ctx.slotOf('RightArm')
  const nsSlots = ['Neck', 'Spine', 'Spine1', 'Spine2'].map(ctx.slotOf).filter(s => s >= 0)
  const outL: SegOut = { t: 0, d: 0 }, outR: SegOut = { t: 0, d: 0 }

  const sumSlotsBefore = (i: number, slots: number[]) => {
    let a = 0
    for (const s of slots) if (s >= 0 && nb > 0) a += W[i * nb + s]
    return a
  }
  const sumSlotsAfter = (i: number, slots: number[]) => {
    let a = 0
    for (let k = 0; k < 4; k++) if (slots.includes(outJ[i * 4 + k])) a += outW[i * 4 + k]
    return a
  }

  let jawCandidateCount = 0, jawFixVertices = 0, jawBeforeSum = 0, jawAfterSum = 0, jawWeightMaxDelta = 0
  let chinCoreCount = 0, chinCoreBeforeSum = 0, chinCoreAfterSum = 0, chinCoreMinAfter = 1
  let morphFaceVertices = 0, morphBeforeSum = 0, morphAfterSum = 0, morphFaceWeightMaxDelta = 0
  let slLB = 0, slLA = 0, slRB = 0, slRA = 0, slLC = 0, slRC = 0
  let slSB = 0, slSA = 0, srSB = 0, srSA = 0
  let faB = 0, faA = 0, faCnt = 0, faHighB = 0, faHighA = 0
  let hairCandCnt = 0, hairAwB = 0, hairAwA = 0, colorRejected = 0
  let hairInnerCnt = 0, hairInnerB = 0, hairInnerA = 0

  const { segs } = ctx
  for (let i = 0; i < n; i++) {
    const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2]
    const origH = nb > 0 ? W[i * nb + hSlot] : 0
    let hA = 0
    for (let k = 0; k < 4; k++) if (outJ[i * 4 + k] === hSlot) hA += outW[i * 4 + k]

    const hx = (px - HEAD_BIND_POS[0]) * 100
    const hy = (py - HEAD_BIND_POS[1]) * 100
    const hz = (pz - HEAD_BIND_POS[2]) * 100
    const dx = hx - FACE_X0_CM
    if (Math.abs(dx) < 3.4 && hy >= -0.75 && hy <= 2.15 && hz > 4.95) {
      jawCandidateCount++
      jawBeforeSum += origH
      jawAfterSum += hA
      jawWeightMaxDelta = Math.max(jawWeightMaxDelta, hA - origH)
      if (hA - origH >= 0.004) jawFixVertices++
    }
    if (Math.abs(dx) <= 1.8 && hy >= 0.2 && hy <= 1.8 && hz >= 6.9) {
      chinCoreCount++
      chinCoreBeforeSum += origH
      chinCoreAfterSum += hA
      chinCoreMinAfter = Math.min(chinCoreMinAfter, hA)
    }
    if (morphMaxDelta && morphMaxDelta[i] > 0.0005) {
      morphFaceVertices++
      morphBeforeSum += origH
      morphAfterSum += hA
      for (let s = 0; s < nb; s++) {
        const before = W[i * nb + s]
        let after = 0
        for (let k = 0; k < 4; k++) if (outJ[i * 4 + k] === s) after += outW[i * 4 + k]
        morphFaceWeightMaxDelta = Math.max(morphFaceWeightMaxDelta, Math.abs(after - before))
      }
    }

    const nonHairSleeve = !ctx.hairApplied || ctx.hairSmoothProb[i] < 0.2
    const l = nonHairSleeve && py > 0.2 && py < 0.36 ? segDistT(px, py, pz, segs.uaL.A, segs.uaL.B, outL) : { t: -99, d: 99 }
    if (nonHairSleeve && l.t >= 0.2 && l.t <= 0.8 && l.d < 0.05) {
      slLB += nb > 0 ? W[i * nb + sLU] : 0; slLA += sumSlotsAfter(i, [sLU]); slLC++
      slSB += sumSlotsBefore(i, nsSlots); slSA += sumSlotsAfter(i, nsSlots)
    }
    const r = nonHairSleeve && py > 0.2 && py < 0.36 ? segDistT(px, py, pz, segs.uaR.A, segs.uaR.B, outR) : { t: -99, d: 99 }
    if (nonHairSleeve && r.t >= 0.2 && r.t <= 0.8 && r.d < 0.05) {
      slRB += nb > 0 ? W[i * nb + sRU] : 0; slRA += sumSlotsAfter(i, [sRU]); slRC++
      srSB += sumSlotsBefore(i, nsSlots); srSA += sumSlotsAfter(i, nsSlots)
    }

    const fl = py > 0.16 && py < 0.36 ? segDistT(px, py, pz, segs.faL.A, segs.faL.B, outL) : { t: -99, d: 99 }
    const fr = py > 0.16 && py < 0.36 ? segDistT(px, py, pz, segs.faR.A, segs.faR.B, outR) : { t: -99, d: 99 }
    if ((fl.t >= 0.1 && fl.t <= 1.0 && fl.d < 0.04) || (fr.t >= 0.1 && fr.t <= 1.0 && fr.d < 0.04)) {
      const sb = sumSlotsBefore(i, foreStraySlots), sa = sumSlotsAfter(i, foreStraySlots)
      faB += sb; faA += sa; faCnt++
      if (sb > 0.08) faHighB++
      if (sa > 0.08) faHighA++
    }

    if (ctx.hairApplied) {
      let awB = 0
      for (const s of allArmSlots) awB += W[i * nb + s]
      const rXZ = Math.hypot(px - 0.000244148, pz - 0.04)
      if (rXZ < 0.28 && py > 0.14 && py < 0.34 && awB > 0.2 && ctx.hairRawProb[i] < 0.35) colorRejected++
      if (ctx.hairSmoothProb[i] > 0.45 && awB > 0.1 && rXZ < 0.26 && py > 0.13 && py < 0.35) {
        hairCandCnt++
        hairAwB += awB
        hairAwA += sumSlotsAfter(i, allArmSlots)
      }
      if (ctx.fHairField[i] > 0.5) {
        hairInnerCnt++
        hairInnerB += awB
        hairInnerA += sumSlotsAfter(i, allArmSlots)
      }
    }
  }

  return {
    faceCoreCount: 0, faceCoreBefore: 0, faceCoreAfter: 0,
    jawGeometryVertices: 0, jawGeometryLiftMax: 0,
    jawCandidateCount, jawFixVertices, jawWeightMaxDelta,
    jawHeadWeightBefore: jawCandidateCount ? jawBeforeSum / jawCandidateCount : 0,
    jawHeadWeightAfter: jawCandidateCount ? jawAfterSum / jawCandidateCount : 0,
    chinCoreCount,
    chinCoreHeadWeightBefore: chinCoreCount ? chinCoreBeforeSum / chinCoreCount : 1,
    chinCoreHeadWeightAfter: chinCoreCount ? chinCoreAfterSum / chinCoreCount : 1,
    chinCoreHeadWeightMinAfter: chinCoreCount ? chinCoreMinAfter : 1,
    morphFaceVertices,
    morphFaceHeadWeightBefore: morphFaceVertices ? morphBeforeSum / morphFaceVertices : 1,
    morphFaceHeadWeightAfter: morphFaceVertices ? morphAfterSum / morphFaceVertices : 1,
    morphFaceWeightMaxDelta,
    upperArmSleeveLeftBefore: slLC ? slLB / slLC : 0,
    upperArmSleeveLeftAfter: slLC ? slLA / slLC : 0,
    upperArmSleeveRightBefore: slRC ? slRB / slRC : 0,
    upperArmSleeveRightAfter: slRC ? slRA / slRC : 0,
    upperArmSleeveStrayLeftBefore: slLC ? slSB / slLC : 0,
    upperArmSleeveStrayLeftAfter: slLC ? slSA / slLC : 0,
    upperArmSleeveStrayRightBefore: slRC ? srSB / slRC : 0,
    upperArmSleeveStrayRightAfter: slRC ? srSA / slRC : 0,
    upperArmSleeveCountLeft: slLC,
    upperArmSleeveCountRight: slRC,
    forearmStrayBefore: faCnt ? faB / faCnt : 0,
    forearmStrayAfter: faCnt ? faA / faCnt : 0,
    forearmStrayBandCount: faCnt,
    forearmStrayHighBefore: faHighB,
    forearmStrayHighAfter: faHighA,
    hairArmWeightBefore: hairCandCnt ? hairAwB / hairCandCnt : 0,
    hairArmWeightAfter: hairCandCnt ? hairAwA / hairCandCnt : 0,
    hairCandidateCount: hairCandCnt,
    hairInnerArmWeightBefore: hairInnerCnt ? hairInnerB / hairInnerCnt : 0,
    hairInnerArmWeightAfter: hairInnerCnt ? hairInnerA / hairInnerCnt : 0,
    colorRejectedVertices: colorRejected,
  }
}
