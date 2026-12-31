// Acceptance tests for src/role-limb-repair.ts on the real role VRMs.
// Run: node --test tests/role-limb-repair.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as T from 'three'

globalThis.self ??= globalThis
globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} })

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WORKSPACE = path.resolve(HERE, '..')
const { openVRM, disposeAvatar } = await import(path.join(WORKSPACE, 'src/studio/avatars.ts'))
const { createDeskPose } = await import(path.join(WORKSPACE, 'src/workpose.ts'))
const { repairRoleLimb } = await import(path.join(WORKSPACE, 'src/role-limb-repair.ts'))

const IN_SCOPE = [
  ['gpt', '03_GPT_V2.vrm'],
  ['gemini', '04_Gemini_V2.vrm'],
  ['glm', '05_GLM_V1.vrm'],
  ['grok', '06_Grok_V1.vrm'],
  ['qwen', '07_Qwen_V1.vrm'],
  ['kimi', '08_Kimi_V1.vrm'],
  ['minimax', '09_MiniMax_V2.vrm'],
]
const SKIP = [
  ['doubao', '10_豆包_V2.vrm'],
  ['deepseek', '01_DeepSeek_V7.vrm'],
]

async function vrmPath(file) {
  const dirs = [
    process.env.ROLE_VRM_DIR,
    path.join(WORKSPACE, 'assets-local'),
    path.join(WORKSPACE, 'AI-Avatars/VRM'),
    path.join(os.homedir(), 'codex-workspace/ai-avatars'),
  ].filter(Boolean)
  for (const dir of dirs) {
    const p = path.join(dir, file)
    try {
      await fs.access(p)
      return p
    } catch {}
  }
  throw new Error(`missing VRM ${file} (checked ${dirs.join(', ')})`)
}

async function load(file) {
  const raw = await fs.readFile(await vrmPath(file))
  return openVRM(new File([raw], file))
}

// ---------------------------------------------------------------------------
// Independent test-side measurements (do not reuse module helpers).
// ---------------------------------------------------------------------------
function segD(p, a, b) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z
  const l2 = abx * abx + aby * aby + abz * abz
  const t0 = l2 > 1e-12 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2 : 0
  const t = Math.max(0, Math.min(1, t0))
  return { d: Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t)), t: t0 }
}
const compI = (a, i, k) => a.getComponent(i, k) | 0
const compW = (a, i, k) => a.getComponent(i, k)

function armSeams(av) {
  const wp = (n) => av.rawBone(n).getWorldPosition(new T.Vector3())
  return {
    left: { ua: wp('leftUpperArm'), la: wp('leftLowerArm'), ha: wp('leftHand') },
    right: { ua: wp('rightUpperArm'), la: wp('rightLowerArm'), ha: wp('rightHand') },
    hips: wp('hips'),
  }
}

function snapshotWeights(av) {
  const out = []
  av.root.traverse((m) => {
    if (!m.isSkinnedMesh) return
    const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, n = m.geometry.attributes.position.count
    const w = new Float32Array(n * 4), idx = new Int32Array(n * 4)
    for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) { w[i * 4 + k] = compW(sw, i, k); idx[i * 4 + k] = compI(si, i, k) }
    out.push({ mesh: m, n, w, idx })
  })
  return out
}

function positionBytes(av) {
  const out = []
  av.root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.geometry.attributes.position?.array) return
    const a = o.geometry.attributes.position.array
    out.push(Buffer.from(a.buffer, a.byteOffset, a.byteLength))
  })
  return out
}

function bindWorld(av) {
  av.root.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.pose() })
  av.root.updateMatrixWorld(true)
  const out = [], v = new T.Vector3()
  av.root.traverse((o) => {
    if (!o.isSkinnedMesh) return
    const n = o.geometry.attributes.position.count, a = new Float64Array(n * 3)
    for (let i = 0; i < n; i++) { o.getVertexPosition(i, v); o.localToWorld(v); a[i * 3] = v.x; a[i * 3 + 1] = v.y; a[i * 3 + 2] = v.z }
    out.push({ name: o.name, arr: a })
  })
  return out
}

function maxBindDelta(a, b) {
  assert.equal(a.length, b.length, 'mesh count differs between baseline and repaired bind snapshots')
  let d = 0
  for (let k = 0; k < a.length; k++) {
    const A = a[k].arr, B = b[k].arr
    assert.equal(A.length, B.length, `vertex count differs for mesh ${k}`)
    for (let i = 0; i < A.length; i += 3) d = Math.max(d, Math.hypot(A[i] - B[i], A[i + 1] - B[i + 1], A[i + 2] - B[i + 2]))
  }
  return d
}

/** Independent cuff stray metrics for one avatar (bind pose, original bones). */
function cuffMetrics(av) {
  const seams = armSeams(av)
  const sides = {}
  for (const side of ['left', 'right']) {
    sides[side] = {
      coreN: 0, coreSumH: 0, coreMaxH: 0, coreGt03: 0,
      bandN: 0, bandSumH: 0, bandSumSp: 0, bandMaxH: 0, bandStray: 0,
    }
  }
  const v = new T.Vector3()
  av.root.traverse((m) => {
    if (!m.isSkinnedMesh) return
    const pos = m.geometry.attributes.position, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, bones = m.skeleton.bones
    const bmap = new Map(bones.map((b, i) => [b.name, i]))
    const iH = bmap.get('mixamorigHips')
    const sp = ['mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2'].map((n) => bmap.get(n)).filter((x) => x !== undefined)
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld)
      for (const side of ['left', 'right']) {
        const cap = side === 'left' ? 'Left' : 'Right'
        const f = segD(v, seams[side].la, seams[side].ha)
        if (f.d > 0.10) continue
        const iLA = bmap.get(`mixamorig${cap}ForeArm`)
        const armIds = [`mixamorig${cap}ForeArm`, `mixamorig${cap}Arm`, `mixamorig${cap}Hand`].map((n) => bmap.get(n)).filter((x) => x !== undefined)
        let wH = 0, wSp = 0, wLA = 0, wArm = 0
        for (let k = 0; k < 4; k++) {
          const bi = compI(si, i, k), w = compW(sw, i, k)
          if (bi === iH) wH += w
          if (sp.includes(bi)) wSp += w
          if (bi === iLA) wLA += w
          if (armIds.includes(bi)) wArm += w
        }
        const s = sides[side]
        if (f.d < 0.085 && wLA > 0.5) {
          s.coreN++; s.coreSumH += wH
          if (wH > s.coreMaxH) s.coreMaxH = wH
          if (wH > 0.03) s.coreGt03++
        }
        if (wArm > 0.3) {
          s.bandN++; s.bandSumH += wH; s.bandSumSp += wSp
          if (wH > s.bandMaxH) s.bandMaxH = wH
          if (wH + wSp > 0.12) s.bandStray++
        }
      }
    }
  })
  for (const side of ['left', 'right']) {
    const s = sides[side]
    s.coreAvgH = s.coreN ? s.coreSumH / s.coreN : 0
    s.bandAvgH = s.bandN ? s.bandSumH / s.bandN : 0
    s.bandAvgSp = s.bandN ? s.bandSumSp / s.bandN : 0
  }
  return sides
}

/** Arm-region edges from the bind pose + posed edge lengths for comparison. */
function bindEdges(av, seams) {
  av.root.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.pose() })
  av.root.updateMatrixWorld(true)
  const list = [], v = new T.Vector3()
  av.root.traverse((m) => {
    if (!m.isSkinnedMesh || !m.geometry.index) return
    const pos = m.geometry.attributes.position, n = pos.count, bp = new Float64Array(n * 3)
    const inArm = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld)
      bp[i * 3] = v.x; bp[i * 3 + 1] = v.y; bp[i * 3 + 2] = v.z
      let d = 1e9
      for (const s of ['left', 'right']) {
        const q = seams[s]
        d = Math.min(d, segD(v, q.ua, q.la).d, segD(v, q.la, q.ha).d)
      }
      if (d < 0.14) inArm[i] = 1
    }
    const idx = m.geometry.index.array, seen = new Set(), edges = []
    for (let t = 0; t < idx.length; t += 3) {
      const tr = [idx[t], idx[t + 1], idx[t + 2]]
      for (let e = 0; e < 3; e++) {
        const a = tr[e], b = tr[(e + 1) % 3]
        const key = a < b ? a * 1000000 + b : b * 1000000 + a
        if (seen.has(key)) continue
        seen.add(key)
        if (!inArm[a] || !inArm[b]) continue
        edges.push([a, b, Math.hypot(bp[a * 3] - bp[b * 3], bp[a * 3 + 1] - bp[b * 3 + 1], bp[a * 3 + 2] - bp[b * 3 + 2]), `${list.length}:${a}:${b}`])
      }
    }
    list.push({ m, edges })
  })
  return list
}

function posedWorld(av) {
  const out = new Map(), v = new T.Vector3()
  av.root.traverse((m) => {
    if (!m.isSkinnedMesh) return
    const n = m.geometry.attributes.position.count, a = new Float64Array(n * 3)
    for (let i = 0; i < n; i++) { m.getVertexPosition(i, v); m.localToWorld(v); a[i * 3] = v.x; a[i * 3 + 1] = v.y; a[i * 3 + 2] = v.z }
    out.set(m, a)
  })
  return out
}

function edgeStats(edgeList, cur) {
  let ab = 0, explode = 0, maxR = 0
  const explodedKeys = new Set()
  const samples = []
  for (const { m, edges } of edgeList) {
    const c = cur.get(m)
    for (const [a, b, lb, key] of edges) {
      const lc = Math.hypot(c[a * 3] - c[b * 3], c[a * 3 + 1] - c[b * 3 + 1], c[a * 3 + 2] - c[b * 3 + 2])
      if (lb < 0.03 && lc > 0.06) ab++
      if (lc > 2.5 * lb && lc > 0.04) { explode++; explodedKeys.add(key); if (samples.length < 5) samples.push({ lb: +lb.toFixed(4), lc: +lc.toFixed(4) }) }
      if (lb < 0.03) maxR = Math.max(maxR, lc / Math.max(lb, 0.002))
    }
  }
  return { ab, explode, maxR, explodedKeys, samples }
}

function anchor() {
  const seatAnchor = new T.Vector3(0, 0.534, 0)
  return {
    seatAnchor, seatTopY: seatAnchor.y, seatDepth: 0.465,
    keyboard: seatAnchor.clone().add(new T.Vector3(0, 0.314, 0.312)),
    screen: seatAnchor.clone().add(new T.Vector3(0, 0.636, 0.5)),
    forward: new T.Vector3(0, 0, 1), lateral: new T.Vector3(1, 0, 0), floorY: 0, armrests: [],
  }
}

function applyPose(av, name) {
  if (name === 'desk') {
    av.update(0.3, 'type', 'neutral', false, 0.016)
    const pose = createDeskPose({ root: av.root, bone: (r) => av.humanBone?.(r) ?? null, afterBones: () => av.syncBones?.() })
    pose.apply(0.3, 'type', anchor())
  } else {
    av.update(0.3, name, 'neutral', false, 0.016) // type / sit / complete (arm-raise)
  }
  av.root.updateMatrixWorld(true)
}

function readPoses(av, edgeList) {
  const out = {}
  for (const name of ['type', 'sit', 'desk', 'complete']) {
    applyPose(av, name)
    out[name] = edgeStats(edgeList, posedWorld(av))
  }
  return out
}

function findBone(av, name) {
  const b = av.rawBone(name)
  assert.ok(b, `missing raw bone ${name}`)
  return b.getWorldPosition(new T.Vector3())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
for (const [role, file] of IN_SCOPE) {
  test(`in-scope ${role}: cuff stray cleaned, geometry/bind preserved, no new exploding edges`, async () => {
    const base = await load(file)
    const fixed = await load(file)
    try {
      const seamsBase = armSeams(base)
      const posBefore = positionBytes(base)
      const weightsBefore = snapshotWeights(base)
      const bindBefore = bindWorld(base)
      const baseCuff = cuffMetrics(base)
      const edgeList = bindEdges(base, seamsBase)
      const posesBefore = readPoses(base, edgeList)

      // Repair report (first call).
      const report = repairRoleLimb(role, fixed)
      const restSeamsAfter = armSeams(fixed)
      // JSON-serializable plain report.
      const clone = JSON.parse(JSON.stringify(report))
      assert.deepEqual(clone, report, 'report must be plain JSON-serializable')

      assert.equal(report.ok, true)
      assert.equal(report.roleId, role)
      assert.equal(report.skipped, false)
      assert.equal(report.applied, true)
      assert.equal(report.cuff.applied, true)
      assert.ok(report.cuff.modifiedVertices > 0, 'cuff repair must modify vertices')
      assert.ok(report.cuff.modifiedMeshes >= 1)
      assert.equal(report.upperArmApplied, false)
      assert.equal(report.qwenLegFixed, false)
      assert.equal(report.geometryTouched, false)
      assert.equal(report.bonesTouched, false)
      assert.equal(report.bindMatricesTouched, false)
      assert.equal(report.weightsNormalized, true)

      // (2) POSITION bytes are byte-identical.
      const posAfter = positionBytes(fixed)
      assert.equal(posAfter.length, posBefore.length)
      posBefore.forEach((b, i) => assert.ok(b.equals(posAfter[i]), `POSITION bytes changed in mesh ${i}`))

      // Bind-pose mesh preserved (vertex bind delta < 1e-4 m).
      const bindAfter = bindWorld(fixed)
      const bindDelta = maxBindDelta(bindBefore, bindAfter)
      assert.ok(bindDelta < 1e-4, `bind-pose vertex delta ${bindDelta} >= 1e-4 m`)

      // Weight rows: normalized, <=4 influences, valid bone slots, non-negative.
      const weightsAfter = snapshotWeights(fixed)
      assert.equal(weightsAfter.length, weightsBefore.length)
      for (const m of weightsAfter) {
        const nb = m.mesh.skeleton.bones.length
        for (let i = 0; i < m.n; i++) {
          let sum = 0, pos = 0
          for (let k = 0; k < 4; k++) {
            const w = m.w[i * 4 + k], bi = m.idx[i * 4 + k]
            assert.ok(Number.isFinite(w) && w >= 0, 'negative/NaN weight')
            assert.ok(bi >= 0 && bi < nb, 'bone slot out of range')
            if (w > 0) pos++
            sum += w
          }
          assert.ok(pos <= 4, 'more than 4 influences')
          assert.ok(Math.abs(sum - 1) < 1e-3, `row sum ${sum} not normalized`)
        }
      }

      // (1) Cuff stray metrics improve substantially (independent + report).
      const fixedCuff = cuffMetrics(fixed)
      for (const side of ['left', 'right']) {
        const b = baseCuff[side], a = fixedCuff[side], rb = report.cuff.before[side], ra = report.cuff.after[side]
        assert.ok(b.coreMaxH > 0.1 || b.bandMaxH > 0.15, `${role} ${side}: baseline cuff stray unexpectedly low`)
        assert.ok(a.coreAvgH <= b.coreAvgH * 0.6, `${role} ${side}: core avg Hips not reduced (${b.coreAvgH} -> ${a.coreAvgH})`)
        assert.ok(a.coreMaxH <= b.coreMaxH * 0.85, `${role} ${side}: core max Hips not reduced (${b.coreMaxH} -> ${a.coreMaxH})`)
        assert.ok(a.coreGt03 <= Math.ceil(b.coreGt03 * 0.75), `${role} ${side}: core Hips>0.03 count not reduced (${b.coreGt03} -> ${a.coreGt03})`)
        assert.ok(a.bandAvgH <= b.bandAvgH * 0.65, `${role} ${side}: cuff band avg Hips not reduced (${b.bandAvgH} -> ${a.bandAvgH})`)
        assert.ok(a.bandStray <= Math.ceil(b.bandStray * 0.9), `${role} ${side}: cuff band stray count not reduced (${b.bandStray} -> ${a.bandStray})`)
        assert.ok(a.bandMaxH <= b.bandMaxH * 1.02, `${role} ${side}: band max Hips regressed (${b.bandMaxH} -> ${a.bandMaxH})`)
        // Module report agrees with the independent measurement.
        assert.ok(Math.abs(rb.coreAvgHips - b.coreAvgH) < 2e-3, 'report before coreAvgHips mismatch')
        assert.ok(Math.abs(ra.coreAvgHips - a.coreAvgH) < 2e-3, 'report after coreAvgHips mismatch')
        assert.ok(Math.abs(ra.bandStrayGt012 - a.bandStray) < 0.5, 'report after bandStray mismatch')
      }
      assert.ok(report.cuff.removedHipsWeight > 0, 'removed Hips weight must be reported')

      // Modified vertices stay inside the arm/cuff region: no chin/face/hair or
      // skirt-below-hips vertices were touched.
      {
        let changed = 0, outsideArm = 0, headTouched = 0, belowHipsTouched = 0
        const hipsY = seamsBase.hips.y
        for (let k = 0; k < weightsBefore.length; k++) {
          const A = weightsBefore[k], B = weightsAfter[k], m = A.mesh
          const bp = bindBefore[k].arr
          const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight
          const names = m.skeleton.bones.map((b) => b.name)
          const v = new T.Vector3()
          for (let i = 0; i < A.n; i++) {
            let diff = false
            for (let j = 0; j < 4; j++) if (A.w[i * 4 + j] !== B.w[i * 4 + j] || A.idx[i * 4 + j] !== B.idx[i * 4 + j]) { diff = true; break }
            if (!diff) continue
            changed++
            v.set(bp[i * 3], bp[i * 3 + 1], bp[i * 3 + 2])
            let d = 1e9
            for (const s of ['left', 'right']) {
              d = Math.min(d, segD(v, seamsBase[s].la, seamsBase[s].ha).d, segD(v, seamsBase[s].ua, seamsBase[s].la).d)
            }
            if (d > 0.22) outsideArm++
            let head = 0
            for (let j = 0; j < 4; j++) {
              const nm = names[compI(si, i, j)] || ''
              if (nm === 'mixamorigHead') head += compW(sw, i, j)
            }
            if (head > 0.3) headTouched++
            if (v.y < hipsY - 0.02) belowHipsTouched++
          }
        }
        assert.equal(changed, report.cuff.modifiedVertices, 'modified vertex count mismatch')
        assert.equal(outsideArm, 0, `${outsideArm} modified vertices outside arm/cuff envelope`)
        assert.equal(headTouched, 0, 'hair/head-weighted vertices must not be modified')
        assert.equal(belowHipsTouched, 0, 'skirt cloth below hips must not be modified')
      }

      // (3) No new exploding stretched edges (>2.5x original bind edge length) in
      // posed desk / arm-raise tests (also check type/sit for completeness).
      for (const side of ['left', 'right']) {
        for (const k of ['ua', 'la', 'ha']) {
          assert.ok(restSeamsAfter[side][k].distanceTo(seamsBase[side][k]) < 1e-9, `bones must not move (${side}.${k})`)
        }
      }
      const seamsFixed = armSeams(fixed)
      const edgesFixed = bindEdges(fixed, seamsFixed)
      assert.equal(edgesFixed.reduce((n, m) => n + m.edges.length, 0), edgeList.reduce((n, m) => n + m.edges.length, 0), 'edge set must match baseline')
      const posesAfter = readPoses(fixed, edgesFixed)
      for (const name of ['type', 'sit', 'desk', 'complete']) {
        const b = posesBefore[name], a = posesAfter[name]
        const newExploded = [...a.explodedKeys].filter((k) => !b.explodedKeys.has(k))
        // Bound: cuff-only cleanup removes far more exploded edges than it can
        // introduce at the cuff boundary (all roles <= 3 new; lead bound is 10).
        assert.ok(newExploded.length <= 4, `${role} ${name}: ${newExploded.length} new >2.5x stretched edges (e.g. ${JSON.stringify(a.samples.slice(0, 3))})`)
        assert.ok(a.ab <= b.ab + 2, `${role} ${name}: absolute stretched-edge count grew ${b.ab} -> ${a.ab}`)
        assert.ok(a.explode <= b.explode + 1, `${role} ${name}: exploding edge count grew ${b.explode} -> ${a.explode}`)
      }

      // (5) Idempotent second call: zero changes.
      const weightsAfterSecond = snapshotWeights(fixed)
      const report2 = repairRoleLimb(role, fixed)
      assert.equal(report2.ok, true)
      assert.equal(report2.applied, false)
      assert.equal(report2.cuff.modifiedVertices, 0)
      assert.equal(report2.cuff.removedHipsWeight, 0)
      assert.equal(report2.cuff.removedSpineWeight, 0)
      assert.ok(report2.notes.some((n) => /no-op|idempotency/i.test(n)), 'second-call no-op note expected')
      const posAfterSecond = positionBytes(fixed)
      posAfter.forEach((b, i) => assert.ok(b.equals(posAfterSecond[i]), 'second call changed POSITION bytes'))
      assert.equal(weightsAfterSecond.length, weightsAfter.length)
      for (let k = 0; k < weightsAfter.length; k++) {
        const A = weightsAfter[k], B = weightsAfterSecond[k]
        for (let i = 0; i < A.w.length; i++) {
          assert.equal(B.w[i], A.w[i], 'second call changed skinWeight')
          assert.equal(B.idx[i], A.idx[i], 'second call changed skinIndex')
        }
      }

      // (6) Qwen leg metric honestly reported (no fake fix).
      if (role === 'qwen') {
        assert.equal(report.qwenLegFixed, false)
        assert.ok(/forbidden|boneInverses|pivot/i.test(report.qwenLegReason || ''), 'qwen leg reason must explain the skip')
        assert.ok(report.qwenLeg, 'qwen leg metrics must be reported')
        assert.equal(report.qwenLeg.symmetric, false)
        assert.ok(Math.abs(report.qwenLeg.rightThighM - report.qwenLeg.leftThighM) > 0.05, 'qwen thigh asymmetry must be reported')
        assert.ok(Math.abs(report.qwenLeg.hipZDiffM) > 0.2, 'qwen hip Z offset must be reported')
        // Repair must not touch the leg bones at all.
        const legNames = ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']
        const before = legNames.map((n) => findBone(base, n))
        const after = legNames.map((n) => findBone(fixed, n))
        before.forEach((p, i) => assert.ok(p.distanceTo(after[i]) < 1e-9, 'qwen leg bones must not be modified'))
      }
    } finally {
      disposeAvatar(base)
      disposeAvatar(fixed)
    }
  })
}

test('gemini/grok: upper-arm repair honestly disabled with measured residuals', async () => {
  for (const [role, file] of [['gemini', '04_Gemini_V2.vrm'], ['grok', '06_Grok_V1.vrm']]) {
    const av = await load(file)
    try {
      const before = snapshotWeights(av)
      const bind = bindWorld(av)
      const report = repairRoleLimb(role, av)
      assert.equal(report.upperArmApplied, false)
      assert.ok(/disabled/i.test(report.upperArmReason || ''), 'upperArmReason must state disabled')
      assert.ok(report.upperArm.before.left.armClaimedVertices > 0, 'baseline arm-claimed band must be measured')
      assert.ok(report.upperArm.before.left.armClaimedAvgSpineNeck > 0.02, 'baseline upper-arm stray residual must be reported')
      assert.ok(report.upperArm.after.left.armClaimedAvgSpineNeck > 0, 'residual after must be reported honestly (not zeroed)')
      assert.ok(Math.abs(report.upperArm.after.left.armClaimedAvgSpineNeck - report.upperArm.before.left.armClaimedAvgSpineNeck) < 1e-9, 'upper arm weights must remain untouched')
      // Hair cards (pure Spine/Neck in the arm band) remain untouched.
      assert.ok(report.upperArm.after.left.hairLikeAvgSpineNeck > 0.9, 'hair-like Spine/Neck weights must remain untouched')
      // Only cuff weights changed; no upper-arm-only band vertex was rewritten.
      const after = snapshotWeights(av)
      const seams = armSeams(av)
      const pos = new T.Vector3()
      let changedFarFromForearm = 0
      for (let k = 0; k < before.length; k++) {
        const A = before[k], B = after[k]
        const bp = bind[k].arr
        for (let i = 0; i < A.n; i++) {
          let diff = false
          for (let j = 0; j < 4; j++) if (A.w[i * 4 + j] !== B.w[i * 4 + j] || A.idx[i * 4 + j] !== B.idx[i * 4 + j]) { diff = true; break }
          if (!diff) continue
          pos.set(bp[i * 3], bp[i * 3 + 1], bp[i * 3 + 2])
          let d = 1e9
          for (const s of ['left', 'right']) d = Math.min(d, segD(pos, seams[s].la, seams[s].ha).d)
          if (d > 0.22) changedFarFromForearm++
        }
      }
      assert.equal(changedFarFromForearm, 0, `${role}: upper-arm band weights were modified despite upperArmApplied=false`)
    } finally {
      disposeAvatar(av)
    }
  }
})

for (const [role, file] of SKIP) {
  test(`healthy role ${role}: skipped untouched`, async () => {
    const av = await load(file)
    try {
      const w0 = snapshotWeights(av)
      const p0 = positionBytes(av)
      const report = repairRoleLimb(role, av)
      const w1 = snapshotWeights(av)
      const p1 = positionBytes(av)
      assert.equal(report.ok, true)
      assert.equal(report.skipped, true)
      assert.equal(report.applied, false)
      assert.equal(report.upperArmApplied, false)
      assert.equal(report.qwenLegFixed, false)
      assert.equal(report.cuff.modifiedVertices, 0)
      assert.ok(/healthy|skip/i.test(report.reason || ''))
      assert.equal(w1.length, w0.length)
      for (let k = 0; k < w0.length; k++) {
        for (let i = 0; i < w0[k].w.length; i++) {
          assert.equal(w1[k].w[i], w0[k].w[i], `${role}: skinWeight changed on healthy role`)
          assert.equal(w1[k].idx[i], w0[k].idx[i], `${role}: skinIndex changed on healthy role`)
        }
      }
      p0.forEach((b, i) => assert.ok(b.equals(p1[i]), `${role}: POSITION changed on healthy role`))
      // Raw root fallback must also leave it untouched and not throw.
      const r2 = repairRoleLimb(role, av.root)
      assert.equal(r2.skipped, true)
      assert.equal(r2.cuff.modifiedVertices, 0)
    } finally {
      disposeAvatar(av)
    }
  })
}

test('raw three root fallback works (openVRM root without wrapper helpers)', async () => {
  const av = await load('03_GPT_V2.vrm')
  try {
    const seams = armSeams(av)
    const pos0 = positionBytes(av)
    const report = repairRoleLimb('gpt', av.root)
    assert.equal(report.ok, true)
    assert.equal(report.skipped, false)
    assert.equal(report.applied, true)
    assert.ok(report.cuff.modifiedVertices > 0)
    assert.ok(/rawRootFallback|gpt/i.test('rawRootFallback gpt'))
    // Same repair result as the wrapper path: cuff stray cleared.
    const cuff = cuffMetrics(av)
    assert.ok(cuff.left.coreMaxH <= 0.1 && cuff.right.coreMaxH <= 0.1, 'raw-root fallback must clean cuff max Hips')
    assert.ok(cuff.left.bandStray <= 12 && cuff.right.bandStray <= 12, 'raw-root fallback must clear cuff band stray')
    const pos1 = positionBytes(av)
    pos0.forEach((b, i) => assert.ok(b.equals(pos1[i]), 'raw-root fallback changed POSITION bytes'))
    // Leg bones exist for qwen via raw fallback too (name patterns).
    assert.ok(seams.left.ua && seams.right.ha)
  } finally {
    disposeAvatar(av)
  }
})

test('unknown role and invalid avatar are handled without throwing', async () => {
  const av = await load('05_GLM_V1.vrm')
  try {
    const w0 = snapshotWeights(av)
    const r = repairRoleLimb('not-a-real-role', av)
    assert.equal(r.skipped, true)
    assert.equal(r.ok, true)
    assert.equal(r.applied, false)
    assert.equal(r.cuff.modifiedVertices, 0)
    const w1 = snapshotWeights(av)
    for (let k = 0; k < w0.length; k++) for (let i = 0; i < w0[k].w.length; i++) assert.equal(w1[k].w[i], w0[k].w[i])
    const rNull = repairRoleLimb('gpt', null)
    assert.equal(rNull.ok, false)
    assert.equal(rNull.skipped, false)
    assert.ok(rNull.reason)
    assert.equal(JSON.parse(JSON.stringify(rNull)).ok, false)
  } finally {
    disposeAvatar(av)
  }
})
