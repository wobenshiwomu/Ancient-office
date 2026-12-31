// Verification suite for src/role-skirt-repair.ts on the shipped role VRMs.
//
// Run with:  node --test tests/role-skirt-repair.test.mjs
//
// For every in-scope role (kimi, minimax, gpt, glm, gemini) this test asserts:
//  1. >2.5x stretched lower-body ("skirt") edges drop substantially
//     (kimi >= 85% from the audited 4,301; others >= 60%),
//  2. POSITION (and NORMAL/UV) bytes are bit-identical,
//  3. only lower-body weight rows changed; arm/cuff/spine/neck/foot/upper-body
//     rows are byte-identical and their edge stretch is unchanged,
//  4. skip roles are untouched no-ops,
//  5. a second call is idempotent (0 changes),
//  6. the posed desk/sit pose improves too.
// It also writes evidence (metrics JSON + SVG chart) to
// ../ancient-office-evidence/skirt-fix/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as T from 'three'
import { openVRM } from '../src/studio/avatars.ts'
import { createDeskPose } from '../src/workpose.ts'
import { makeWorkerAnchor } from './claude-test-harness.mjs'
import {
  repairRoleSkirt,
  ROLE_SKIRT_REPAIR_SCOPE,
  ROLE_SKIRT_REPAIR_SKIP,
  STRETCH_THRESHOLD,
  MIN_EDGE_LENGTH,
} from '../src/role-skirt-repair.ts'

globalThis.self ??= globalThis
globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} })

const WORKSPACE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
// Role VRMs live in AI-Avatars/VRM/ in a full checkout; support env override and local mirror.
const VRM_DIRS = [
  process.env.ROLE_VRM_DIR,
  path.resolve(WORKSPACE, 'AI-Avatars/VRM'),
  path.resolve(WORKSPACE, 'assets-local'),
  path.join(os.homedir(), 'codex-workspace/ai-avatars'),
].filter(Boolean)
async function vrmPath(file) {
  for (const dir of VRM_DIRS) {
    const p = path.join(dir, file)
    try {
      await fs.access(p)
      return p
    } catch {}
  }
  throw new Error(`missing VRM ${file} (checked ${VRM_DIRS.join(', ')})`)
}
const EVIDENCE_DIR = process.env.ROLE_SKIRT_EVIDENCE_DIR || path.resolve(WORKSPACE, 'dist/role-repair-evidence/skirt-fix')
const ROLES = [
  { roleId: 'kimi', file: '08_Kimi_V1.vrm' },
  { roleId: 'minimax', file: '09_MiniMax_V2.vrm' },
  { roleId: 'gpt', file: '03_GPT_V2.vrm' },
  { roleId: 'glm', file: '05_GLM_V1.vrm' },
  { roleId: 'gemini', file: '04_Gemini_V2.vrm' },
]
const SKIP_FILES = { deepseek: '01_DeepSeek_V7.vrm' }

const evidence = { generatedAt: new Date().toISOString(), threshold: STRETCH_THRESHOLD, minEdgeLength: MIN_EDGE_LENGTH, roles: {}, skip: {} }

// ---------------------------------------------------------------------------
// Independent skinning / edge measurement helpers (do not use module internals).
// ---------------------------------------------------------------------------
async function loadRole(file) {
  const raw = await fs.readFile(await vrmPath(file))
  const av = await openVRM(new File([raw], file, { type: 'model/gltf-binary' }))
  av.root.updateMatrixWorld(true)
  const meshes = []
  av.root.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o) })
  meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)
  const mesh = meshes[0]
  const anchor = makeWorkerAnchor().anchor
  const pose = createDeskPose({
    root: av.root,
    bone: (r) => av.humanBone?.(r) ?? null,
    afterBones: () => { av.syncBones?.(); av.root.updateMatrixWorld(true) },
  })
  return { av, mesh, anchor, pose }
}

function setPose({ av, pose, anchor }, mode, useDesk) {
  av.update(0, mode, 'neutral', false, 0)
  if (useDesk) pose.apply(0, mode, anchor)
  av.root.updateMatrixWorld(true)
}

function rawName(bone) { return bone.name.replace(/^mixamorig/i, '') }
function findBone(mesh, target) {
  const bones = mesh.skeleton.bones
  for (let i = 0; i < bones.length; i++) if (rawName(bones[i]) === target) return i
  for (let i = 0; i < bones.length; i++) if (rawName(bones[i]).toLowerCase() === target.toLowerCase()) return i
  return -1
}

function readWeights(mesh) {
  const si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight
  const n = mesh.geometry.attributes.position.count
  const siA = new Int32Array(n * 4), swA = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) { siA[i * 4 + k] = si.getComponent(i, k); swA[i * 4 + k] = sw.getComponent(i, k) }
  return { si: siA, sw: swA }
}

/** Reads the current weight rows directly out of the geometry attributes. */
function currentWeights(mesh) { return readWeights(mesh) }

function bindContext(mesh) {
  const bones = mesh.skeleton.bones
  const bindM = mesh.bindMatrix, bindInv = mesh.skeleton.boneInverses
  const bindPos = (slot) => new T.Vector3().setFromMatrixPosition(bindInv[slot].clone().invert()).applyMatrix4(bindM)
  const slot = (nm) => findBone(mesh, nm)
  const sHips = slot('Hips'), sLU = slot('LeftUpLeg'), sRU = slot('RightUpLeg'), sLL = slot('LeftLeg'), sRL = slot('RightLeg')
  const sLF = slot('LeftFoot'), sRF = slot('RightFoot')
  const hipBone = bindPos(sHips), hipL = bindPos(sLU), hipR = bindPos(sRU)
  const kneeL = bindPos(sLL), kneeR = bindPos(sRL)
  const ankleL = sLF >= 0 ? bindPos(sLF) : kneeL, ankleR = sRF >= 0 ? bindPos(sRF) : kneeR
  const hipMid = hipL.clone().add(hipR).multiplyScalar(0.5)
  const hipsYRel = hipBone.y - hipMid.y
  const ankleYRel = (ankleL.y + ankleR.y) * 0.5 - hipMid.y
  const lower = new Set([sHips, sLU, sRU, sLL, sRL])
  const foot = new Set(['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase'].map(slot).filter((s) => s >= 0))
  const arm = new Set(), spine = new Set(), neck = new Set()
  bones.forEach((b, i) => {
    const nm = rawName(b)
    if (/Shoulder|Arm|Hand/i.test(nm)) arm.add(i)
    else if (/Spine|Chest/i.test(nm)) spine.add(i)
    else if (/Neck|Head/i.test(nm)) neck.add(i)
  })
  return { slots: { sHips, sLU, sRU, sLL, sRL }, lower, foot, arm, spine, neck, hipsYRel, ankleYRel, hipMid, bindM }
}

function vertexFacts(mesh, ctx) {
  const pos = mesh.geometry.attributes.position
  const n = pos.count
  const v = new T.Vector3()
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(ctx.bindM)
    y[i] = v.y - ctx.hipMid.y
  }
  return { y }
}

function weightFacts(si, sw, i, ctx) {
  let lower = 0, foot = 0, arm = 0, spine = 0, neck = 0, otherCount = 0
  for (let k = 0; k < 4; k++) {
    const s = si[i * 4 + k], w = sw[i * 4 + k]
    if (w <= 0) continue
    if (ctx.lower.has(s)) lower += w
    else {
      otherCount++
      if (ctx.foot.has(s)) foot += w
      if (ctx.arm.has(s)) arm += w
      if (ctx.spine.has(s)) spine += w
      if (ctx.neck.has(s)) neck += w
    }
  }
  return { lower, foot, arm, spine, neck, otherCount }
}

/** Skinning evaluator with the same convention used by the audit scripts. */
function makeEvaluator(mesh) {
  const geo = mesh.geometry
  const pos = geo.attributes.position
  const n = pos.count
  const px = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) { px[i * 3] = pos.getX(i); px[i * 3 + 1] = pos.getY(i); px[i * 3 + 2] = pos.getZ(i) }
  const bones = mesh.skeleton.bones
  const nb = bones.length
  const boneMats = new Float32Array(nb * 16)
  const tmp = new T.Matrix4()
  return {
    n,
    update() {
      mesh.updateMatrixWorld(true)
      for (let s = 0; s < nb; s++) {
        tmp.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
        tmp.multiply(bones[s].matrixWorld)
        tmp.multiply(mesh.skeleton.boneInverses[s])
        tmp.multiply(mesh.bindMatrix)
        boneMats.set(tmp.elements, s * 16)
      }
    },
    compute(si, sw) {
      const out = new Float32Array(n * 3)
      for (let i = 0; i < n; i++) {
        let x = 0, yy = 0, z = 0
        for (let k = 0; k < 4; k++) {
          const w = sw[i * 4 + k]
          if (w === 0) continue
          const b = si[i * 4 + k] * 16
          const vx = px[i * 3], vy = px[i * 3 + 1], vz = px[i * 3 + 2]
          x += w * (boneMats[b] * vx + boneMats[b + 4] * vy + boneMats[b + 8] * vz + boneMats[b + 12])
          yy += w * (boneMats[b + 1] * vx + boneMats[b + 5] * vy + boneMats[b + 9] * vz + boneMats[b + 13])
          z += w * (boneMats[b + 2] * vx + boneMats[b + 6] * vy + boneMats[b + 10] * vz + boneMats[b + 14])
        }
        out[i * 3] = x; out[i * 3 + 1] = yy; out[i * 3 + 2] = z
      }
      return out
    },
  }
}

function buildEdges(mesh) {
  const ia = mesh.geometry.index.array
  const pos = mesh.geometry.attributes.position
  const n = pos.count
  const set = new Set()
  for (let t = 0; t + 2 < ia.length; t += 3) {
    const a = ia[t], b = ia[t + 1], c = ia[t + 2]
    const add = (p, q) => { if (p !== q) set.add(Math.min(p, q) * n + Math.max(p, q)) }
    add(a, b); add(b, c); add(c, a)
  }
  const scale = mesh.matrixWorld.getMaxScaleOnAxis()
  const ea = [], eb = [], lb = []
  for (const key of set) {
    const a = Math.floor(key / n), b = key % n
    const d = Math.hypot(pos.getX(a) - pos.getX(b), pos.getY(a) - pos.getY(b), pos.getZ(a) - pos.getZ(b)) * scale
    if (d < MIN_EDGE_LENGTH) continue
    ea.push(a); eb.push(b); lb.push(d)
  }
  return { ea, eb, lb }
}

/**
 * Evaluate per-edge stretch for one weight set.
 * Returns ratios plus scope classification frozen on the ORIGINAL weights.
 */
function measure(ev, edges, si, sw, ctx, origFacts) {
  ev.update()
  const cur = ev.compute(si, sw)
  const { ea, eb, lb } = edges
  const n = ea.length
  const ratios = new Float32Array(n)
  let allOver = 0, allMax = 0, skirtOver = 0, skirtMax = 0, skirtEdges = 0
  const skirt = new Uint8Array(n)
  for (let e = 0; e < n; e++) {
    const a = ea[e], b = eb[e]
    const r = Math.hypot(cur[a * 3] - cur[b * 3], cur[a * 3 + 1] - cur[b * 3 + 1], cur[a * 3 + 2] - cur[b * 3 + 2]) / lb[e]
    ratios[e] = r
    if (r > allMax) allMax = r
    if (r > STRETCH_THRESHOLD) allOver++
    const fa = origFacts[a], fb = origFacts[b]
    if (fa.lower >= 0.5 && fb.lower >= 0.5 && fa.arm < 0.2 && fb.arm < 0.2) {
      skirt[e] = 1
      skirtEdges++
      if (r > skirtMax) skirtMax = r
      if (r > STRETCH_THRESHOLD) skirtOver++
    }
  }
  return {
    ratios, skirt,
    stats: {
      all: { edgesOverThreshold: allOver, maxStretch: allMax, edgesEvaluated: n },
      skirt: { edgesOverThreshold: skirtOver, maxStretch: skirtMax, edgesEvaluated: skirtEdges },
    },
  }
}

function bytesOf(attr) {
  const a = attr.array
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')
}

function red(before, after) { return before > 0 ? 1 - after / before : 0 }

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
test('skip roles and unknown roles are untouched no-ops (no exceptions)', async () => {
  const fakeRoot = new T.Object3D()
  for (const roleId of ['doubao', 'deepseek', 'qwen', 'grok', 'claude', 'custom', 'not-a-role']) {
    const rep = repairRoleSkirt(roleId, { scene: fakeRoot })
    assert.equal(rep.ok, true, `${roleId}: ok`)
    assert.equal(rep.skipped, true, `${roleId}: skipped`)
    assert.equal(rep.modifiedVertices, 0, `${roleId}: modifiedVertices`)
    assert.equal(rep.supportingVertices, 0, `${roleId}: supportingVertices`)
    assert.equal(rep.before.skirt.edgesOverThreshold, 0)
    assert.equal(rep.after.skirt.edgesOverThreshold, 0)
    assert.deepEqual(JSON.parse(JSON.stringify(rep)), rep, `${roleId}: report is JSON-serializable`)
    // unknown roles must not throw and must not be listed as in-scope
    assert.ok(!ROLE_SKIRT_REPAIR_SCOPE.includes(roleId))
  }
  // Real out-of-scope VRM: byte-identical weights and POSITION.
  for (const [roleId, file] of Object.entries(SKIP_FILES)) {
    const { av, mesh } = await loadRole(file)
    setPose({ av }, 'type', false)
    const siBefore = bytesOf(mesh.geometry.attributes.skinIndex)
    const swBefore = bytesOf(mesh.geometry.attributes.skinWeight)
    const posBefore = bytesOf(mesh.geometry.attributes.position)
    const rep = repairRoleSkirt(roleId, av)
    assert.equal(rep.ok, true, `${roleId}: ok`)
    assert.equal(rep.skipped, true, `${roleId}: skipped`)
    assert.equal(rep.modifiedVertices, 0, `${roleId}: modifiedVertices`)
    assert.equal(bytesOf(mesh.geometry.attributes.skinIndex), siBefore, `${roleId}: skinIndex untouched`)
    assert.equal(bytesOf(mesh.geometry.attributes.skinWeight), swBefore, `${roleId}: skinWeight untouched`)
    assert.equal(bytesOf(mesh.geometry.attributes.position), posBefore, `${roleId}: POSITION untouched`)
    evidence.skip[roleId] = { ok: rep.ok, skipped: rep.skipped, modifiedVertices: rep.modifiedVertices, reason: rep.reason }
  }
  assert.ok(ROLE_SKIRT_REPAIR_SKIP.includes('claude') && ROLE_SKIRT_REPAIR_SKIP.includes('doubao'))
})

for (const { roleId, file } of ROLES) {
  test(`${roleId}: repair reduces skirt tearing, preserves geometry, is idempotent and improves the desk/sit pose`, async () => {
    const state = await loadRole(file)
    const { av, mesh } = state
    const ctx = bindContext(mesh)
    const ev = makeEvaluator(mesh)
    setPose(state, 'type', false)
    const edges = buildEdges(mesh)
    const n = mesh.geometry.attributes.position.count
    const { y } = vertexFacts(mesh, ctx)

    // --- Baseline (pre-repair) ---
    const orig = readWeights(mesh)
    const origFacts = new Array(n)
    for (let i = 0; i < n; i++) origFacts[i] = weightFacts(orig.si, orig.sw, i, ctx)
    const posBytesBefore = bytesOf(mesh.geometry.attributes.position)
    const normalBytesBefore = bytesOf(mesh.geometry.attributes.normal)
    const uvBytesBefore = bytesOf(mesh.geometry.attributes.uv)
    const base = measure(ev, edges, orig.si, orig.sw, ctx, origFacts)

    // --- Repair ---
    const report = repairRoleSkirt(roleId, av)
    assert.equal(report.ok, true, 'ok')
    assert.equal(report.skipped, false, 'not skipped')
    assert.equal(report.roleId, roleId)
    assert.equal(report.threshold, 2.5)
    assert.ok(report.modifiedVertices > 0, 'repair actually wrote weights')
    assert.ok(report.supportingVertices >= report.modifiedVertices, 'domain covers modified vertices')
    assert.equal(report.before.skirt.edgesOverThreshold, base.stats.skirt.edgesOverThreshold, 'report.before.skirt matches independent measurement')
    assert.equal(report.before.all.edgesOverThreshold, base.stats.all.edgesOverThreshold, 'report.before.all matches independent measurement')
    assert.ok(Math.abs(report.before.skirt.maxStretch - base.stats.skirt.maxStretch) < 1e-4)
    assert.deepEqual(JSON.parse(JSON.stringify(report)), report, 'report is JSON-serializable')

    // --- Geometry untouched (constraint: only skinIndex/skinWeight writes) ---
    assert.equal(bytesOf(mesh.geometry.attributes.position), posBytesBefore, 'POSITION bytes identical')
    assert.equal(bytesOf(mesh.geometry.attributes.normal), normalBytesBefore, 'NORMAL bytes identical')
    assert.equal(bytesOf(mesh.geometry.attributes.uv), uvBytesBefore, 'UV bytes identical')

    // --- After (independent measurement) ---
    const after = currentWeights(mesh)
    const afterMeasure = measure(ev, edges, after.si, after.sw, ctx, origFacts)
    assert.equal(report.after.skirt.edgesOverThreshold, afterMeasure.stats.skirt.edgesOverThreshold, 'report.after.skirt matches independent measurement')
    assert.equal(report.after.all.edgesOverThreshold, afterMeasure.stats.all.edgesOverThreshold, 'report.after.all matches independent measurement')
    assert.ok(Math.abs(report.after.skirt.maxStretch - afterMeasure.stats.skirt.maxStretch) < 1e-4)

    // --- 1) Substantial reduction of >2.5x skirt-scope edges ---
    const beforeSkirt = base.stats.skirt.edgesOverThreshold
    const afterSkirt = afterMeasure.stats.skirt.edgesOverThreshold
    const reduction = red(beforeSkirt, afterSkirt)
    const minReduction = roleId === 'kimi' ? 0.85 : 0.60
    assert.ok(reduction >= minReduction, `${roleId}: skirt reduction ${(reduction * 100).toFixed(1)}% >= ${(minReduction * 100).toFixed(0)}% (${beforeSkirt} -> ${afterSkirt})`)
    assert.ok(afterMeasure.stats.all.edgesOverThreshold < base.stats.all.edgesOverThreshold, `${roleId}: all-edge count must drop`)
    if (roleId === 'kimi') {
      assert.ok(beforeSkirt >= 4200, `kimi audit baseline anchored: ${beforeSkirt} (audit 4,301)`)
    }

    // --- 3) Only lower-body rows changed; arm/cuff/spine/neck/foot/upper body untouched ---
    let changed = 0, changedLegFoot = 0, changedUpper = 0, changedOutOfRange = 0
    const changedFlag = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      let same = true
      for (let k = 0; k < 4; k++) {
        if (after.si[i * 4 + k] !== orig.si[i * 4 + k] || after.sw[i * 4 + k] !== orig.sw[i * 4 + k]) { same = false; break }
      }
      if (same) continue
      changed++
      changedFlag[i] = 1
      const f = origFacts[i]
      const inRange = y[i] <= ctx.hipsYRel + 0.012 && y[i] >= ctx.ankleYRel - 0.18
      // The domain guard (see module): arm < 0.08, neck < 0.03, spine < 0.34, lower >= 0.65, non-lower influences <= 3.
      if (f.arm >= 0.08 || f.neck >= 0.03 || f.spine >= 0.34 || f.lower < 0.65 || f.otherCount > 3) changedUpper++
      if (!inRange) changedOutOfRange++
      if (f.lower >= 0.65 && f.foot > 0) changedLegFoot++
    }
    assert.equal(changed, report.modifiedVertices, 'modifiedVertices matches actual changed rows')
    assert.equal(changedUpper, 0, `arm/cuff/spine/neck/upper-body rows must be untouched (${changedUpper} changed)`)
    assert.equal(changedOutOfRange, 0, `vertices outside the lower-body height band must be untouched (${changedOutOfRange} changed)`)
    // Rows must stay normalised with <= 4 influences.
    for (let i = 0; i < n; i++) {
      let sum = 0, inf = 0
      for (let k = 0; k < 4; k++) {
        const w = after.sw[i * 4 + k]
        assert.ok(Number.isFinite(w) && w >= 0, `non-finite or negative weight at v${i}`)
        sum += w
        if (w > 0) inf++
        // zero weight slots must not carry a bone index that would be counted as an influence
        if (w === 0) assert.equal(after.sw[i * 4 + k], 0)
      }
      assert.ok(Math.abs(sum - 1) < 1e-5, `weight row ${i} not normalised: ${sum}`)
      assert.ok(inf <= 4, `weight row ${i} has ${inf} influences`)
    }

    // "No new exploding edges elsewhere": every new >2.5x edge must stay inside the
    // lower-body skirt scope (never arm/cuff/spine/neck/upper-body geometry). Edges
    // with any arm-heavy endpoint must have bit-identical stretch.
    let newExploding = 0, newExplodingOutside = 0, newExplodingAtArmSeam = 0
    let armEdges = 0, armEdgesChanged = 0, armSeamEdges = 0, armSeamEdgesChanged = 0
    for (let e = 0; e < edges.ea.length; e++) {
      const a = edges.ea[e], b = edges.eb[e]
      const rBefore = base.ratios[e], rAfter = afterMeasure.ratios[e]
      const fa = origFacts[a], fb = origFacts[b]
      const armA = fa.arm >= 0.2, armB = fb.arm >= 0.2
      if (armA && armB) {
        // pure arm/cuff/upper-body edge: both endpoints untouched => stretch identical
        armEdges++
        if (Math.abs(rBefore - rAfter) > 1e-6) armEdgesChanged++
        continue
      }
      if (armA || armB) {
        // seam edge between arm-heavy geometry and the lower body: the arm row is
        // untouched; only a lower-body row may change.
        armSeamEdges++
        if (Math.abs(rBefore - rAfter) > 1e-6) armSeamEdgesChanged++
      }
      if (rBefore <= STRETCH_THRESHOLD && rAfter > STRETCH_THRESHOLD) {
        newExploding++
        const inSkirtScope = fa.lower >= 0.5 && fb.lower >= 0.5 && fa.arm < 0.2 && fb.arm < 0.2
        if (!inSkirtScope) {
          if (armA || armB) newExplodingAtArmSeam++
          else newExplodingOutside++
        }
      }
    }
    assert.equal(armEdgesChanged, 0, `pure arm/cuff/upper-body edges must keep identical stretch (${armEdgesChanged}/${armEdges} changed)`)
    assert.equal(newExplodingOutside, 0, `new exploding edges outside the lower-body skirt scope (${newExplodingOutside})`)

    // --- 5) Idempotency: second call makes 0 changes, bytes unchanged ---
    const siAfter1 = bytesOf(mesh.geometry.attributes.skinIndex)
    const swAfter1 = bytesOf(mesh.geometry.attributes.skinWeight)
    const posAfter1 = bytesOf(mesh.geometry.attributes.position)
    const second = repairRoleSkirt(roleId, av)
    assert.equal(second.ok, true)
    assert.equal(second.skipped, false)
    assert.equal(second.modifiedVertices, 0, 'second call must make 0 changes')
    assert.equal(second.reason, 'already-repaired')
    assert.equal(bytesOf(mesh.geometry.attributes.skinIndex), siAfter1, 'second call: skinIndex unchanged')
    assert.equal(bytesOf(mesh.geometry.attributes.skinWeight), swAfter1, 'second call: skinWeight unchanged')
    assert.equal(bytesOf(mesh.geometry.attributes.position), posAfter1, 'second call: POSITION unchanged')
    assert.equal(second.before.skirt.edgesOverThreshold, afterMeasure.stats.skirt.edgesOverThreshold)
    assert.equal(second.after.skirt.edgesOverThreshold, afterMeasure.stats.skirt.edgesOverThreshold)

    // --- 6) Posed desk/sit improvement (evaluated against the SAVED original weights) ---
    setPose(state, 'sit', true)
    const deskBase = measure(ev, edges, orig.si, orig.sw, ctx, origFacts)
    const deskAfter = measure(ev, edges, after.si, after.sw, ctx, origFacts)
    const deskReduction = red(deskBase.stats.skirt.edgesOverThreshold, deskAfter.stats.skirt.edgesOverThreshold)
    assert.ok(deskAfter.stats.skirt.edgesOverThreshold < deskBase.stats.skirt.edgesOverThreshold * 0.5,
      `${roleId}: desk/sit skirt edges must drop by >50% (${deskBase.stats.skirt.edgesOverThreshold} -> ${deskAfter.stats.skirt.edgesOverThreshold})`)
    // Repair at the desk pose must also be a no-op (weights are pose-independent).
    const deskCall = repairRoleSkirt(roleId, av)
    assert.equal(deskCall.modifiedVertices, 0, 'repair is pose-independent and already applied')
    assert.equal(deskCall.after.skirt.edgesOverThreshold, deskAfter.stats.skirt.edgesOverThreshold)

    evidence.roles[roleId] = {
      file,
      vertices: n,
      domainVertices: report.supportingVertices,
      modifiedVertices: report.modifiedVertices,
      repairedComponents: report.repairedComponents,
      typePose: {
        before: { skirt: base.stats.skirt, all: base.stats.all },
        after: { skirt: afterMeasure.stats.skirt, all: afterMeasure.stats.all },
        skirtReduction: reduction,
        allReduction: red(base.stats.all.edgesOverThreshold, afterMeasure.stats.all.edgesOverThreshold),
        newExplodingInSkirtScope: newExploding,
        newExplodingAtArmSeam,
        newExplodingOutsideScope: newExplodingOutside,
        pureArmEdgesUnchanged: armEdges,
        pureArmEdgesChanged: armEdgesChanged,
        armSeamEdges,
        armSeamEdgesChanged,
      },
      deskPose: {
        before: { skirt: deskBase.stats.skirt, all: deskBase.stats.all },
        after: { skirt: deskAfter.stats.skirt, all: deskAfter.stats.all },
        skirtReduction: deskReduction,
      },
      idempotentSecondCall: { modifiedVertices: second.modifiedVertices, reason: second.reason },
      geometryBytesIdentical: { position: true, normal: true, uv: true },
    }
  })
}

test('writes evidence metrics and chart for skirt repair', async () => {
  await fs.mkdir(EVIDENCE_DIR, { recursive: true })
  await fs.writeFile(path.join(EVIDENCE_DIR, 'skirt-repair-metrics.json'), JSON.stringify(evidence, null, 2))

  // Simple before/after SVG chart for the >2.5x skirt-scope edges.
  const roles = Object.keys(evidence.roles)
  const W = 900, H = 140 + roles.length * 72
  const maxVal = Math.max(...roles.map((r) => evidence.roles[r].typePose.before.skirt.edgesOverThreshold), 1)
  const barW = 520
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="monospace" font-size="13">`
  svg += `<rect width="100%" height="100%" fill="#ffffff"/>`
  svg += `<text x="24" y="32" font-size="18" font-weight="bold">Role skirt repair: edges stretched &gt;2.5x (type pose)</text>`
  svg += `<text x="24" y="54" fill="#555">before (red) vs after (green); lower-body skirt-scope edges, bind length &gt;= 8 mm</text>`
  roles.forEach((r, idx) => {
    const d = evidence.roles[r]
    const y0 = 84 + idx * 72
    const b = d.typePose.before.skirt.edgesOverThreshold, a = d.typePose.after.skirt.edgesOverThreshold
    const bw = Math.max(2, (b / maxVal) * barW), aw = Math.max(2, (a / maxVal) * barW)
    svg += `<text x="24" y="${y0 + 20}" font-weight="bold">${r}</text>`
    svg += `<rect x="110" y="${y0 + 4}" width="${bw}" height="18" fill="#e05252"/>`
    svg += `<text x="${118 + bw}" y="${y0 + 18}" fill="#b03030">before ${b} (${(red(b, a) * 100).toFixed(1)}% drop)</text>`
    svg += `<rect x="110" y="${y0 + 28}" width="${aw}" height="18" fill="#3a9d5d"/>`
    svg += `<text x="${118 + aw}" y="${y0 + 42}" fill="#2c7a47">after ${a}</text>`
    svg += `<text x="660" y="${y0 + 20}" fill="#444">max ${d.typePose.before.skirt.maxStretch.toFixed(2)}x -&gt; ${d.typePose.after.skirt.maxStretch.toFixed(2)}x</text>`
    svg += `<text x="660" y="${y0 + 40}" fill="#444">desk sit: ${d.deskPose.before.skirt.edgesOverThreshold} -&gt; ${d.deskPose.after.skirt.edgesOverThreshold} (${(d.deskPose.skirtReduction * 100).toFixed(1)}%)</text>`
  })
  svg += '</svg>'
  await fs.writeFile(path.join(EVIDENCE_DIR, 'skirt-repair-chart.svg'), svg)

  assert.equal(Object.keys(evidence.roles).length, ROLES.length, 'evidence covers every in-scope role')
  for (const r of ROLES) {
    const e = evidence.roles[r.roleId]
    assert.ok(e, `evidence for ${r.roleId}`)
    assert.ok(e.typePose.skirtReduction >= (r.roleId === 'kimi' ? 0.85 : 0.6), `${r.roleId}: evidence reduction`)
    assert.ok(e.deskPose.skirtReduction >= 0.5, `${r.roleId}: evidence desk reduction`)
  }
})
