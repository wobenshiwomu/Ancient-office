/**
 * Self-contained Node test for Xiao Ke's pure skin-weight repair.
 *
 * Run from work-claude-rig (or repo root with node_modules present):
 *   node --test tests/claude_weights_only.test.mjs
 *
 * Requires only Node (>=22.6 with native TS type stripping), `three` in node_modules,
 * and python3 + Pillow to decode the embedded VRM texture for UV color sampling.
 * No browser / Playwright, no PBD, no claude-skirt.ts, no GLB pivot surgery.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as T from 'three'

globalThis.self ??= globalThis
globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} })

const { openVRM } = await import('../src/studio/avatars.ts')
const { createDeskPose, createClaudePoseRig } = await import('../src/workpose.ts')
const { fixBuiltinClaude, hairColorProbability, skinToneProbability } = await import('../src/claude-fix.ts')
const { computeClaudeWeightRepair } = await import('../src/claude-rig-weights.ts')

const EXPECTED_SHA256 = '68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c'
const VRM_PATH = path.resolve(new URL('../assets-local/claude.vrm', import.meta.url).pathname)

function sha256OfFile(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

/** Decode the VRM's embedded texture into a pure Node UV sampler (Pillow via temp dir). */
function createEmbeddedTextureSampler(vrmPath) {
  const raw = fs.readFileSync(vrmPath)
  const jsonLen = raw.readUInt32LE(12)
  const json = JSON.parse(raw.subarray(20, 20 + jsonLen).toString('utf8'))
  const binStart = 20 + jsonLen + 8
  const image = json.images[0]
  const view = json.bufferViews[image.bufferView]
  const start = binStart + (view.byteOffset || 0)
  const imageBytes = raw.subarray(start, start + view.byteLength)
  const ext = image.mimeType === 'image/png' ? '.png' : '.jpg'
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wonly-tex-'))
  const cleanup = () => fs.rmSync(tempDir, { recursive: true, force: true })
  const imgPath = path.join(tempDir, 'embedded' + ext)
  const rgbPath = path.join(tempDir, 'tex.rgb')
  const metaPath = path.join(tempDir, 'meta.json')
  fs.writeFileSync(imgPath, imageBytes)
  const py = [
    'import sys, json',
    'from PIL import Image',
    'im = Image.open(sys.argv[1]).convert("RGB")',
    'open(sys.argv[2], "wb").write(im.tobytes())',
    'open(sys.argv[3], "w").write(json.dumps({"width": im.width, "height": im.height}))',
  ].join('\n')
  const run = spawnSync('python3', ['-c', py, imgPath, rgbPath, metaPath], { encoding: 'utf8' })
  if (run.status !== 0) {
    cleanup()
    throw new Error('python3 + Pillow required to decode embedded VRM texture: ' + (run.stderr || run.stdout))
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  const data = fs.readFileSync(rgbPath)
  const w = meta.width, h = meta.height
  const sampler = (u, v) => {
    u %= 1; v %= 1
    if (u < 0) u += 1
    if (v < 0) v += 1
    const x = Math.min(w - 1, Math.max(0, Math.floor(u * w)))
    const y = Math.min(h - 1, Math.max(0, Math.floor(v * h)))
    const i = (y * w + x) * 3
    return [data[i], data[i + 1], data[i + 2]]
  }
  return { sampler, cleanup }
}

function mainMeshOf(av) {
  let mesh = null
  av.root.traverse(o => {
    if (o.isSkinnedMesh && o.geometry.attributes.position.count > 10000) mesh = o
  })
  assert.ok(mesh, 'main SkinnedMesh exists')
  return mesh
}

function snapshotBytes(attr) {
  const arr = attr.array
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)
}

function extractInput(mesh, bones, morphMaxDelta, sampleColor) {
  const geo = mesh.geometry
  const pos = geo.attributes.position, uv = geo.attributes.uv
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight
  const n = pos.count
  const position = new Float32Array(n * 3), uvArr = new Float32Array(n * 2)
  const joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4)
  const bm = mesh.bindMatrix.elements
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    position[i * 3] = bm[0] * x + bm[4] * y + bm[8] * z + bm[12]
    position[i * 3 + 1] = bm[1] * x + bm[5] * y + bm[9] * z + bm[13]
    position[i * 3 + 2] = bm[2] * x + bm[6] * y + bm[10] * z + bm[14]
    uvArr[i * 2] = uv.getX(i); uvArr[i * 2 + 1] = uv.getY(i)
    for (let k = 0; k < 4; k++) {
      joints[i * 4 + k] = si.getComponent(i, k)
      weights[i * 4 + k] = sw.getComponent(i, k)
    }
  }
  const boneBindPositions = new Float32Array(bones.length * 3)
  const im = new T.Matrix4(), pv = new T.Vector3()
  for (let i = 0; i < bones.length; i++) {
    im.copy(mesh.skeleton.boneInverses[i]).invert()
    pv.setFromMatrixPosition(im)
    boneBindPositions[i * 3] = pv.x; boneBindPositions[i * 3 + 1] = pv.y; boneBindPositions[i * 3 + 2] = pv.z
  }
  return {
    vertexCount: n, position, uv: uvArr, index: geo.index.array, joints, weights,
    boneNames: bones.map(b => b.name), boneBindPositions, morphMaxDelta, sampleColor,
  }
}

function makeAnchor(forward) {
  const seatAnchor = new T.Vector3(0, 0.535, 0)
  const up = new T.Vector3(0, 1, 0)
  const lateral = new T.Vector3().crossVectors(up, forward).normalize()
  return {
    seatAnchor, seatTopY: 0.535, seatDepth: 0.45,
    keyboard: seatAnchor.clone().addScaledVector(forward, 0.30).addScaledVector(up, 0.31),
    screen: seatAnchor.clone().addScaledVector(forward, 0.40).addScaledVector(up, 0.63),
    forward: forward.clone(), lateral, floorY: 0, armrests: [],
  }
}

function applyWeightArrays(mesh, jArr, wArr) {
  const si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight
  for (let i = 0; i < si.count; i++) {
    si.setXYZW(i, jArr[i * 4], jArr[i * 4 + 1], jArr[i * 4 + 2], jArr[i * 4 + 3])
    sw.setXYZW(i, wArr[i * 4], wArr[i * 4 + 1], wArr[i * 4 + 2], wArr[i * 4 + 3])
  }
  si.needsUpdate = true
  sw.needsUpdate = true
}

/** Pure linear-blend skinning position in world space (no morphs, no vertex offsets). */
function pureSkinPositions(mesh, out) {
  const geo = mesh.geometry, pos = geo.attributes.position
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight
  const bm = mesh.skeleton.boneMatrices
  mesh.skeleton.update()
  mesh.updateMatrixWorld(true)
  const full = new T.Matrix4(), tmp = new T.Matrix4(), v = new T.Vector3(), acc = new T.Vector3()
  for (let i = 0; i < pos.count; i++) {
    acc.set(0, 0, 0)
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k)
      if (w === 0) continue
      const s = si.getComponent(i, k)
      tmp.fromArray(bm, s * 16)
      full.multiplyMatrices(mesh.bindMatrixInverse, tmp).multiply(mesh.bindMatrix)
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(full)
      acc.addScaledVector(v, w)
    }
    acc.applyMatrix4(mesh.matrixWorld)
    out[i * 3] = acc.x; out[i * 3 + 1] = acc.y; out[i * 3 + 2] = acc.z
  }
  return out
}

function pureHeadRigidPositions(mesh, headSlot, out) {
  const pos = mesh.geometry.attributes.position
  const bm = mesh.skeleton.boneMatrices
  mesh.skeleton.update()
  mesh.updateMatrixWorld(true)
  const full = new T.Matrix4().fromArray(bm, headSlot * 16)
  full.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix).premultiply(mesh.matrixWorld)
  const v = new T.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(full)
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z
  }
  return out
}

const state = {}

before(async () => {
  state.shaBefore = sha256OfFile(VRM_PATH)
  state.rawBytes = fs.readFileSync(VRM_PATH)
  state.tex = createEmbeddedTextureSampler(VRM_PATH)

  // Avatar A: missing sampler -> must return ok:false and leave weights untouched.
  const avNoTex = await openVRM(new File([state.rawBytes], 'no-tex.vrm', { type: 'model/gltf-binary' }))
  const meshNoTex = mainMeshOf(avNoTex)
  const swBefore = snapshotBytes(meshNoTex.geometry.attributes.skinWeight)
  const siBefore = snapshotBytes(meshNoTex.geometry.attributes.skinIndex)
  const repNoTex = fixBuiltinClaude(avNoTex.root, n => avNoTex.humanBone?.(n) ?? null, n => avNoTex.rawBone?.(n) ?? null, {})
  state.repNoTex = repNoTex
  state.noTexWeightsUnchanged = swBefore.equals(snapshotBytes(meshNoTex.geometry.attributes.skinWeight))
    && siBefore.equals(snapshotBytes(meshNoTex.geometry.attributes.skinIndex))

  // Avatar B: real repair on original VRM bytes.
  const av = await openVRM(new File([state.rawBytes], 'orig.vrm', { type: 'model/gltf-binary' }))
  const mesh = mainMeshOf(av)
  mesh.skeleton.update()
  state.av = av
  state.mesh = mesh

  const bones = mesh.skeleton.bones
  state.bones = bones
  state.boneLocalBefore = bones.map(b => ({
    p: b.position.toArray(), q: b.quaternion.toArray(), s: b.scale.toArray(),
  }))
  state.boneInversesBefore = mesh.skeleton.boneInverses.map(m => m.elements.slice())

  const geo = mesh.geometry
  state.posBeforeBytes = Buffer.from(snapshotBytes(geo.attributes.position))
  state.uvBeforeBytes = Buffer.from(snapshotBytes(geo.attributes.uv))
  state.morphBeforeBytes = (geo.morphAttributes.position || []).map(a => Buffer.from(snapshotBytes(a)))
  state.siOrigBytes = Buffer.from(snapshotBytes(geo.attributes.skinIndex))
  state.swOrigBytes = Buffer.from(snapshotBytes(geo.attributes.skinWeight))
  state.n = posCount(geo)

  state.jOrig = new Uint16Array(state.n * 4)
  state.wOrig = new Float32Array(state.n * 4)
  for (let i = 0; i < state.n; i++) {
    for (let k = 0; k < 4; k++) {
      state.jOrig[i * 4 + k] = geo.attributes.skinIndex.getComponent(i, k)
      state.wOrig[i * 4 + k] = geo.attributes.skinWeight.getComponent(i, k)
    }
  }

  state.fixReport = fixBuiltinClaude(av.root, n => av.humanBone?.(n) ?? null, n => av.rawBone?.(n) ?? null, { sampleColor: state.tex.sampler })
  state.jFixed = new Uint16Array(state.n * 4)
  state.wFixed = new Float32Array(state.n * 4)
  for (let i = 0; i < state.n; i++) {
    for (let k = 0; k < 4; k++) {
      state.jFixed[i * 4 + k] = geo.attributes.skinIndex.getComponent(i, k)
      state.wFixed[i * 4 + k] = geo.attributes.skinWeight.getComponent(i, k)
    }
  }

  // Second runtime call idempotency
  state.fixReport2 = fixBuiltinClaude(av.root, n => av.humanBone?.(n) ?? null, n => av.rawBone?.(n) ?? null, { sampleColor: state.tex.sampler })
  state.secondRuntimeWeightsUnchanged = state.siOrigBytes.length === snapshotBytes(geo.attributes.skinIndex).length
    && Buffer.from(snapshotBytes(geo.attributes.skinWeight)).equals(Buffer.from(state.wFixed.buffer, state.wFixed.byteOffset, state.wFixed.byteLength))

  // Pure function idempotency & cross-check against runtime output
  state.mmd = new Float32Array(state.n)
  const mmd = state.mmd
  for (const at of geo.morphAttributes.position || []) {
    for (let i = 0; i < state.n; i++) {
      const dx = geo.morphTargetsRelative ? at.getX(i) : at.getX(i) - geo.attributes.position.getX(i)
      const dy = geo.morphTargetsRelative ? at.getY(i) : at.getY(i) - geo.attributes.position.getY(i)
      const dz = geo.morphTargetsRelative ? at.getZ(i) : at.getZ(i) - geo.attributes.position.getZ(i)
      mmd[i] = Math.max(mmd[i], Math.hypot(dx, dy, dz))
    }
  }
  state.pureInput = extractInput(mesh, bones, mmd, state.tex.sampler)
  state.pureInput.joints = state.jOrig
  state.pureInput.weights = state.wOrig
  const pure1 = computeClaudeWeightRepair(state.pureInput)
  const pure2 = computeClaudeWeightRepair({ ...state.pureInput, joints: pure1.joints, weights: pure1.weights })
  state.pure1 = pure1
  state.pure2 = pure2

  // Static checks right after repair (before posing moves bones)
  state.shaAfterStatic = sha256OfFile(VRM_PATH)
  state.posAfterStaticBytes = Buffer.from(snapshotBytes(geo.attributes.position))

  // Restore original weights on mesh B for orig-vs-fixed pose comparisons.
  applyWeightArrays(mesh, state.jOrig, state.wOrig)
})

after(() => {
  state.tex?.cleanup()
})

function posCount(geo) {
  return geo.attributes.position.count
}

function poseRunner(kind) {
  const { av, mesh } = state
  av.update(0, 'type', 'neutral', false, 0)
  av.root.updateMatrixWorld(true)
  const headW = av.humanBone('head').getWorldPosition(new T.Vector3())
  // Face forward from bind chin direction: in this model face forward is +Z world.
  const forward = new T.Vector3(0.029, 0, 1).normalize()
  const anchor = makeAnchor(forward)
  let pose = null
  if (kind === 'deskDefault') {
    pose = createDeskPose({
      root: av.root,
      bone: role => av.humanBone?.(role) ?? null,
      afterBones: () => { if (av.syncBones) av.syncBones() },
    }, {})
  } else if (kind === 'deskProd') {
    pose = createDeskPose(createClaudePoseRig({
      root: av.root,
      humanBone: role => av.humanBone?.(role) ?? null,
      rawBone: role => av.rawBone?.(role) ?? null,
      syncBones: av.syncBones,
    }), { profile: 'claude' })
  }
  return () => {
    av.update(0, 'type', 'neutral', false, 0)
    if (pose) pose.apply(0, 'type', anchor)
    av.root.updateMatrixWorld(true)
    mesh.skeleton.update()
  }
}

function buildUniqueEdges(geo) {
  const idx = geo.index.array, n = geo.attributes.position.count
  const pairs = [], seen = new Set()
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]]
    for (let e = 0; e < 3; e++) {
      const a = Math.min(tri[e], tri[(e + 1) % 3]), b = Math.max(tri[e], tri[(e + 1) % 3])
      const key = a * n + b
      if (!seen.has(key)) { seen.add(key); pairs.push([a, b]) }
    }
  }
  return pairs
}

test('original VRM SHA-256 unchanged and pure helper exports intact', () => {
  assert.equal(state.shaBefore, EXPECTED_SHA256)
  assert.equal(state.shaAfterStatic, EXPECTED_SHA256)
  assert.equal(sha256OfFile(VRM_PATH), EXPECTED_SHA256)
  assert.equal(typeof hairColorProbability, 'function')
  assert.equal(typeof skinToneProbability, 'function')
})

test('fixBuiltinClaude returns ok:false and leaves weights untouched without sampleColor', () => {
  assert.equal(state.repNoTex.ok, false)
  assert.equal(state.noTexWeightsUnchanged, true)
  assert.ok(state.repNoTex.emissiveIntensity <= 0.62)
})

test('repair touches ONLY skinIndex/skinWeight (position/morph/uv/boneInverses bytes identical)', () => {
  assert.equal(Buffer.compare(state.posBeforeBytes, state.posAfterStaticBytes), 0)
  assert.equal(Buffer.compare(state.uvBeforeBytes, Buffer.from(snapshotBytes(state.mesh.geometry.attributes.uv))), 0)
  state.morphBeforeBytes.forEach((b, i) => {
    assert.equal(Buffer.compare(b, Buffer.from(snapshotBytes(state.mesh.geometry.morphAttributes.position[i]))), 0)
  })
  state.bones.forEach((bone, i) => {
    assert.deepEqual(bone.position.toArray(), state.boneLocalBefore[i].p)
    assert.deepEqual(bone.quaternion.toArray(), state.boneLocalBefore[i].q)
    assert.deepEqual(bone.scale.toArray(), state.boneLocalBefore[i].s)
    assert.deepEqual(Array.from(state.mesh.skeleton.boneInverses[i].elements), state.boneInversesBefore[i])
  })
  // Emissive cap 0.62 applied and poseDelta attribute never created
  assert.ok(state.fixReport.emissiveIntensity <= 0.62)
  assert.equal(state.mesh.geometry.getAttribute('aClaudePoseDelta'), undefined)
})

test('repair stats meet required thresholds (chin, morph, cuffs, hair arm removal)', () => {
  const r = state.fixReport
  assert.equal(r.ok, true)
  assert.equal(r.jawGeometryVertices, 0)
  assert.equal(r.jawGeometryLiftMax, 0)
  assert.equal(r.creamSleeveTouched, 0)
  assert.ok(r.modifiedVertices > 300 && r.modifiedVertices < 6000, `modifiedVertices=${r.modifiedVertices}`)
  assert.ok(r.removedArmWeight > 100, `removedArmWeight=${r.removedArmWeight}`)
  assert.ok(r.morphFaceHeadWeightAfter >= r.morphFaceHeadWeightBefore - 1e-4)
  assert.ok(r.chinCoreHeadWeightAfter > 0.95)
  assert.ok(r.chinCoreHeadWeightMinAfter > 0.92, `chinMin=${r.chinCoreHeadWeightMinAfter}`)
  assert.ok(r.jawFixVertices > 0)
  assert.ok(r.hairArmWeightAfter < r.hairArmWeightBefore, 'hair arm weight reduced')

  // Independently verify chinCore Head weight from the arrays written by fixBuiltinClaude.
  const pos = state.mesh.geometry.attributes.position, siArr = state.jFixed, swArr = state.wFixed
  const hSlot = state.bones.findIndex(b => /(?:mixamorig:?)?Head$/i.test(b.name))
  let cnt = 0, minH = 1
  for (let i = 0; i < state.n; i++) {
    const dx = (pos.getX(i) + 0.0018667037824062968) * 100 - ((0.0002441480755805969 + 0.0018667037824062968) * 100)
    const hy = (pos.getY(i) - 0.34533333554557605) * 100
    const hz = (pos.getZ(i) - 0.03178423981855788) * 100
    if (Math.abs(dx) <= 1.8 && hy >= 0.2 && hy <= 1.8 && hz >= 6.9) {
      cnt++
      let hW = 0
      for (let k = 0; k < 4; k++) if (siArr[i * 4 + k] === hSlot) hW += swArr[i * 4 + k]
      minH = Math.min(minH, hW)
    }
  }
  assert.ok(cnt > 20 && minH > 0.92, `independent chinCore count=${cnt} minHead=${minH}`)
})

test('idempotency: second pure pass and second runtime call make zero weight changes', () => {
  assert.equal(state.pure2.stats.modifiedVertices, 0)
  assert.equal(state.pure2.stats.removedArmWeight, 0)
  let maxDiff = 0
  for (let i = 0; i < state.pure1.weights.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(state.pure1.weights[i] - state.pure2.weights[i]))
  }
  assert.ok(maxDiff < 1e-5, `pass2 max weight diff=${maxDiff}`)
  assert.equal(state.fixReport2.modifiedVertices, 0)
  assert.equal(state.secondRuntimeWeightsUnchanged, true)
})

test('posed typing & seated: chin droop tiny, no chin/cuff exploding edges, position bytes still static', () => {
  const { av, mesh } = state
  const geo = mesh.geometry, pos = geo.attributes.position
  const n = state.n
  const scale = av.root.getWorldScale(new T.Vector3()).x || 1
  const posArr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) posArr[i * 3] = pos.getX(i), posArr[i * 3 + 1] = pos.getY(i), posArr[i * 3 + 2] = pos.getZ(i)

  const headSlot = state.bones.findIndex(b => /(?:mixamorig:?)?Head$/i.test(b.name))
  const chinIdx = [], chinSet = new Set(), cuffSet = new Set()
  for (let i = 0; i < n; i++) {
    const dx = (posArr[i * 3] + 0.0018667037824062968) * 100 - ((0.0002441480755805969 + 0.0018667037824062968) * 100)
    const hy = (posArr[i * 3 + 1] - 0.34533333554557605) * 100
    const hz = (posArr[i * 3 + 2] - 0.03178423981855788) * 100
    if (Math.abs(dx) <= 1.8 && hy >= 0.2 && hy <= 1.8 && hz >= 6.9) { chinIdx.push(i); chinSet.add(i) }
    let faW = 0
    for (let k = 0; k < 4; k++) {
      const nm = state.bones[state.jOrig[i * 4 + k]].name
      if (/(?:Left|Right)(?:ForeArm|Hand)$/.test(nm)) faW += state.wOrig[i * 4 + k]
    }
    if (faW > 0.5) cuffSet.add(i)
  }
  const pairs = buildUniqueEdges(geo)
  const bindCm = new Float32Array(pairs.length)
  for (let e = 0; e < pairs.length; e++) {
    const [a, b] = pairs[e]
    bindCm[e] = Math.hypot(posArr[a * 3] - posArr[b * 3], posArr[a * 3 + 1] - posArr[b * 3 + 1], posArr[a * 3 + 2] - posArr[b * 3 + 2]) * scale * 100
  }

  const posOrig = new Float32Array(n * 3), posNew = new Float32Array(n * 3), posHeadRigid = new Float32Array(n * 3)
  for (const kind of ['avType', 'deskDefault', 'deskProd']) {
    const applyPose = poseRunner(kind)
    applyWeightArrays(mesh, state.jOrig, state.wOrig)
    applyPose()
    pureSkinPositions(mesh, posOrig)

    applyWeightArrays(mesh, state.jFixed, state.wFixed)
    applyPose()
    pureSkinPositions(mesh, posNew)
    pureHeadRigidPositions(mesh, headSlot, posHeadRigid)

    let droopSum = 0, droopMax = -Infinity
    for (const i of chinIdx) {
      const dropCm = (posHeadRigid[i * 3 + 1] - posNew[i * 3 + 1]) * 100
      droopSum += dropCm
      droopMax = Math.max(droopMax, dropCm)
    }
    const droopMean = droopSum / chinIdx.length

    let chinLong25 = 0, cuffExplodingNew = 0, globalExplodingNew = 0
    for (let e = 0; e < pairs.length; e++) {
      const [a, b] = pairs[e]
      const lb = bindCm[e]
      const lpO = Math.hypot(posOrig[a * 3] - posOrig[b * 3], posOrig[a * 3 + 1] - posOrig[b * 3 + 1], posOrig[a * 3 + 2] - posOrig[b * 3 + 2]) * 100
      const lpN = Math.hypot(posNew[a * 3] - posNew[b * 3], posNew[a * 3 + 1] - posNew[b * 3 + 1], posNew[a * 3 + 2] - posNew[b * 3 + 2]) * 100
      if ((chinSet.has(a) || chinSet.has(b)) && lb > 0.2 && lpN / lb > 2.5) chinLong25++
      // Exploding needles: >6cm long, >2.5x bind length, and >3cm longer than under original weights.
      const exploding = lpN > 6 && lpN / Math.max(lb, 0.05) > 2.5 && lpN > lpO + 3
      if (exploding) {
        globalExplodingNew++
        if (cuffSet.has(a) || cuffSet.has(b)) cuffExplodingNew++
      }
    }

    assert.ok(droopMean < 0.4, `${kind} chin mean droop=${droopMean.toFixed(4)}cm`)
    assert.ok(droopMax < 2.0, `${kind} chin max droop=${droopMax.toFixed(4)}cm`)
    assert.equal(chinLong25, 0, `${kind} chin >2.5x edges`)
    assert.equal(cuffExplodingNew, 0, `${kind} cuff exploding new edges`)
    assert.equal(globalExplodingNew, 0, `${kind} global exploding new edges`)

    // Restore fixed weights on mesh (post-fix static geometry check after posing too)
    assert.equal(Buffer.compare(state.posBeforeBytes, Buffer.from(snapshotBytes(pos))), 0)
  }
})
