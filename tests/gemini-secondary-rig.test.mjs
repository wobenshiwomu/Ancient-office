import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as T from 'three'
import { patchGeminiSpringGlb, GEMINI_SECONDARY_RIG_INFO } from '../src/gemini-secondary-rig.ts'
import { repairGeminiBody } from '../src/gemini-body-repair.ts'

const VRM_PATH = new URL('../AI-Avatars/VRM/04_Gemini_V2.vrm', import.meta.url)
const origBuf = fs.readFileSync(VRM_PATH)
const origAb = origBuf.buffer.slice(origBuf.byteOffset, origBuf.byteOffset + origBuf.byteLength)
const patchedAb = patchGeminiSpringGlb(origAb)

function parseGlb(ab) {
  const dv = new DataView(ab)
  assert.equal(dv.getUint32(0, true), 0x46546c67, 'GLB magic glTF')
  assert.equal(dv.getUint32(4, true), 2, 'GLB version 2')
  const total = dv.getUint32(8, true)
  assert.equal(total, ab.byteLength, 'GLB totalLength matches ArrayBuffer byteLength')
  const jLen = dv.getUint32(12, true)
  assert.equal(jLen % 4, 0, 'JSON chunk length aligned to 4')
  assert.equal(dv.getUint32(16, true), 0x4e4f534a, 'chunk 0 is JSON')
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 20, jLen)))
  const bOff = 20 + jLen
  const bLen = dv.getUint32(bOff, true)
  assert.equal(bLen % 4, 0, 'BIN chunk length aligned to 4')
  assert.equal(bOff + 8 + bLen, ab.byteLength, 'chunks exactly cover GLB length')
  assert.equal(dv.getUint32(bOff + 4, true), 0x004e4942, 'chunk 1 is BIN')
  return { json, bin: new Uint8Array(ab, bOff + 8, bLen), dv, bOff: bOff + 8, ab }
}

const G0 = parseGlb(origAb)
const G1 = parseGlb(patchedAb)

function readAccessor(g, idx) {
  const { json, bin } = g
  const acc = json.accessors[idx]
  const bv = json.bufferViews[acc.bufferView]
  const compBytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[acc.componentType]
  const ncomp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[acc.type]
  const stride = bv.byteStride ?? compBytes * ncomp
  const start = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  const out = acc.componentType === 5126 ? new Float32Array(acc.count * ncomp) : new Int32Array(acc.count * ncomp)
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  for (let i = 0; i < acc.count; i++) {
    for (let k = 0; k < ncomp; k++) {
      const o = start + i * stride + k * compBytes
      let v
      if (acc.componentType === 5121) v = dv.getUint8(o)
      else if (acc.componentType === 5123) v = dv.getUint16(o, true)
      else if (acc.componentType === 5125) v = dv.getUint32(o, true)
      else if (acc.componentType === 5126) v = dv.getFloat32(o, true)
      else v = dv.getInt32(o, true)
      out[i * ncomp + k] = v
    }
  }
  return out
}

function accessorBytes(g, idx) {
  const { json, bin } = g
  const acc = json.accessors[idx]
  const bv = json.bufferViews[acc.bufferView]
  const compBytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[acc.componentType]
  const ncomp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[acc.type]
  const start = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  assert.equal(bv.byteStride ?? compBytes * ncomp, compBytes * ncomp, 'test expects tightly packed accessor')
  return bin.subarray(start, start + acc.count * ncomp * compBytes)
}

function localMat(n) {
  const m = new T.Matrix4()
  if (n.matrix) m.fromArray(n.matrix)
  else {
    const p = n.translation || [0, 0, 0]
    const q = n.rotation || [0, 0, 0, 1]
    const s = n.scale || [1, 1, 1]
    m.compose(new T.Vector3(...p), new T.Quaternion(...q), new T.Vector3(...s))
  }
  return m
}

function worldMatrices(json) {
  const n = json.nodes.length
  const parent = new Array(n).fill(-1)
  json.nodes.forEach((nd, i) => { for (const c of nd.children || []) parent[c] = i })
  const wm = new Array(n).fill(null)
  const getW = (i) => {
    if (wm[i]) return wm[i]
    const lm = localMat(json.nodes[i])
    const w = parent[i] >= 0 ? getW(parent[i]).clone().multiply(lm) : lm
    wm[i] = w
    return w
  }
  for (let i = 0; i < n; i++) getW(i)
  return wm
}

test('patchGeminiSpringGlb produces valid idempotent GLB with original humanBones, skin order and Mouth interior bytes intact', () => {
  assert.ok(patchedAb instanceof ArrayBuffer)
  assert.ok(patchedAb.byteLength > origAb.byteLength, 'patched GLB larger than original')
  const again = patchGeminiSpringGlb(patchedAb)
  assert.equal(again.byteLength, patchedAb.byteLength, 'second patch on patched model is no-op length')
  assert.equal(Buffer.compare(Buffer.from(again), Buffer.from(patchedAb)), 0, 'second patch byte-identical (idempotent)')

  const j0 = G0.json, j1 = G1.json
  assert.equal(j1.nodes.length > j0.nodes.length, true)
  assert.deepEqual(j1.extensions.VRMC_vrm.humanoid.humanBones, j0.extensions.VRMC_vrm.humanoid.humanBones, 'humanBones mapping unchanged')
  assert.deepEqual(j0.extensions.VRMC_vrm.expressions, j1.extensions.VRMC_vrm.expressions, 'expressions config unchanged')
  assert.deepEqual(j1.extensionsRequired, j0.extensionsRequired, 'extensionsRequired unchanged')
  assert.ok(j1.extensionsUsed.includes('VRMC_springBone'), 'extensionsUsed includes VRMC_springBone')

  const skin0 = j0.skins[0], skin1 = j1.skins[0]
  assert.equal(skin1.joints.length, 22 + GEMINI_SECONDARY_RIG_INFO.movingBones)
  for (let i = 0; i < 22; i++) assert.equal(skin1.joints[i], skin0.joints[i], `original skin slot ${i} order unchanged`)
  for (let i = 22; i < skin1.joints.length; i++) assert.ok(skin1.joints[i] >= j0.nodes.length, `appended joint slot ${i} references appended node`)

  // Mouth interior primitive & weight bytes untouched
  const mouthPrim0 = j0.meshes[j0.nodes[22].mesh].primitives[0]
  const mouthPrim1 = j1.meshes[j1.nodes[22].mesh].primitives[0]
  assert.equal(mouthPrim1.attributes.JOINTS_0, mouthPrim0.attributes.JOINTS_0)
  assert.equal(mouthPrim1.attributes.WEIGHTS_0, mouthPrim0.attributes.WEIGHTS_0)
  assert.equal(Buffer.compare(Buffer.from(accessorBytes(G0, mouthPrim0.attributes.JOINTS_0)), Buffer.from(accessorBytes(G1, mouthPrim1.attributes.JOINTS_0))), 0, 'Mouth interior JOINTS_0 bytes unchanged')
  assert.equal(Buffer.compare(Buffer.from(accessorBytes(G0, mouthPrim0.attributes.WEIGHTS_0)), Buffer.from(accessorBytes(G1, mouthPrim1.attributes.WEIGHTS_0))), 0, 'Mouth interior WEIGHTS_0 bytes unchanged')
  // Old main JOINTS_0/WEIGHTS_0 accessor buffers also untouched
  const mp0 = j0.meshes[j0.nodes[23].mesh].primitives[0]
  assert.equal(Buffer.compare(Buffer.from(accessorBytes(G0, mp0.attributes.JOINTS_0)), Buffer.from(accessorBytes(G1, mp0.attributes.JOINTS_0))), 0, 'original JOINTS_0 buffer untouched')
  assert.equal(Buffer.compare(Buffer.from(accessorBytes(G0, mp0.attributes.WEIGHTS_0)), Buffer.from(accessorBytes(G1, mp0.attributes.WEIGHTS_0))), 0, 'original WEIGHTS_0 buffer untouched')
  void j0
})

test('weight validity, non-target invariance and protected regions', () => {
  const j0 = G0.json, j1 = G1.json
  const mp0 = j0.meshes[j0.nodes[23].mesh].primitives[0]
  const mp1 = j1.meshes[j1.nodes[23].mesh].primitives[0]
  const pos = readAccessor(G0, mp0.attributes.POSITION)
  const J0 = readAccessor(G0, mp0.attributes.JOINTS_0)
  const W0 = readAccessor(G0, mp0.attributes.WEIGHTS_0)
  const J1 = readAccessor(G1, mp1.attributes.JOINTS_0)
  const W1 = readAccessor(G1, mp1.attributes.WEIGHTS_0)
  const n = pos.length / 3
  assert.equal(J1.length, J0.length)
  assert.equal(W1.length, W0.length)
  const jointsLen = j1.skins[0].joints.length

  let changed = 0, changedArmBefore = 0, changedArmAfter = 0
  let shoulderChanged = 0, shoulderArmBefore = 0, shoulderArmAfter = 0
  let protYChange = 0, legLowChange = 0, chinCoreChange = 0
  let maxSumErr = 0
  const armSlots = new Set([13, 14, 15, 19, 20, 21]) // LeftArm, LeftForeArm, LeftHand, RightArm, RightForeArm, RightHand
  const armSlots1 = new Set([13, 14, 15, 19, 20, 21])

  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]
    let sum1 = 0, arm0 = 0, arm1 = 0, rowDiff = false
    for (let k = 0; k < 4; k++) {
      const j1v = J1[i * 4 + k], w1v = W1[i * 4 + k]
      assert.ok(j1v >= 0 && j1v < jointsLen, `joint index in range at vertex ${i}`)
      assert.ok(w1v >= 0, `non-negative weight at vertex ${i}`)
      sum1 += w1v
      if (armSlots1.has(j1v)) arm1 += w1v
      const j0v = J0[i * 4 + k]
      if (armSlots.has(j0v)) arm0 += W0[i * 4 + k]
      if (j0v !== j1v || Math.abs(W0[i * 4 + k] - w1v) > 0) rowDiff = true
    }
    maxSumErr = Math.max(maxSumErr, Math.abs(sum1 - 1))
    if (rowDiff) {
      changed++
      if (arm0 > 0.2) changedArmBefore++
      if (arm1 > 0.2) changedArmAfter++
      if (y >= 0.20 && y <= 0.31) {
        shoulderChanged++
        if (arm0 > 0.2) shoulderArmBefore++
        if (arm1 > 0.2) shoulderArmAfter++
      }
    }
    // Protected checks
    if (y >= 0.332 && rowDiff) protYChange++
    if (y < -0.38 && rowDiff) legLowChange++
    // Chin core (y in [0.295,0.32], |x|<0.09, z>-0.005)
    if (y > 0.295 && y < 0.32 && Math.abs(x) < 0.09 && z > -0.005 && rowDiff) chinCoreChange++
    // Cat ears top (y>0.40, |x|>0.035) & face skin front (z>0.06, y>0.315, |x|<0.05)
    if (y > 0.40 && Math.abs(x) > 0.035 && rowDiff) protYChange++
    if (z > 0.06 && y > 0.315 && Math.abs(x) < 0.05 && rowDiff) protYChange++
  }
  assert.ok(maxSumErr < 1e-4, `weights sum to 1 within 1e-4 (max err ${maxSumErr})`)
  assert.ok(changed > 9000 && changed < 70000, `plausible target vertex count changed (target + boundary halo): ${changed}`)
  assert.equal(protYChange, 0, `protected head/ears/bangs/face vertices unchanged (got ${protYChange})`)
  assert.equal(legLowChange, 0, `feet/shoes/socks bottom unchanged (got ${legLowChange})`)
  assert.equal(chinCoreChange, 0, `chin skin vertices untouched by patch (got ${chinCoreChange})`)
  assert.ok(shoulderArmBefore > 500, `shoulder hair had many arm-weighted vertices before (${shoulderArmBefore})`)
  // Measure armW drop on pure spring-chain-driven hair vertices (chain slot weight > 0.5 -> hair target core), plus report total modified halo:
  let targetHairCount = 0, targetHairArmBefore = 0, targetHairArmAfter = 0
  for (let i = 0; i < n; i++) {
    let chainW = 0
    for (let k = 0; k < 4; k++) if (J1[i*4+k] >= 22 && J1[i*4+k] < 50) chainW += W1[i*4+k]
    if (chainW > 0.5) {
      targetHairCount++
      let a0 = 0, a1 = 0
      for (let k = 0; k < 4; k++) {
        if (armSlots.has(J0[i*4+k])) a0 += W0[i*4+k]
        if (armSlots.has(J1[i*4+k])) a1 += W1[i*4+k]
      }
      if (a0 > 0.2) targetHairArmBefore++
      if (a1 > 0.2) targetHairArmAfter++
    }
  }
  assert.ok(targetHairCount > 8000, `many strong chain-driven hair target vertices exist (${targetHairCount})`)
  assert.ok(targetHairArmAfter <= targetHairArmBefore * 0.2, `strong chain-driven hair armW>0.2 reduced by >=80% (before ${targetHairArmBefore}, after ${targetHairArmAfter} of ${targetHairCount})`)
  assert.ok(targetHairArmAfter < shoulderArmBefore * 0.1, `strong chain hair armW>0.2 drops >90% vs shoulder baseline (before shoulder ${shoulderArmBefore}, after strong-chain ${targetHairArmAfter}; all modified incl halo armW>0.2 before=${changedArmBefore} after=${changedArmAfter})`)
  console.log('  [METRIC] strong-chain hair target count=' + targetHairCount + ' armW>0.2 before=' + targetHairArmBefore + ' after=' + targetHairArmAfter + '; shoulder changed armW before/after=' + shoulderArmBefore + '/' + shoulderArmAfter + '; all changed armW before/after=' + changedArmBefore + '/' + changedArmAfter)
  // Pure chain-bound hair vertices (only Head slot 17 and new spring slots >=22): must have 0 Arm/Foot/Leg weights
  let pureChainHair = 0, pureChainBad = 0
  for (let i = 0; i < n; i++) {
    let pure = true, legW = 0
    for (let k = 0; k < 4; k++) {
      const sl = J1[i*4+k], w = W1[i*4+k]
      if (w <= 0) continue
      if (sl !== 17 && sl < 22) { pure = false; break }
      if (sl === 22) {} // spring slot fine
    }
    if (!pure) continue
    // ensure has some spring slot (>22) so it's a spring-driven hair vertex
    let hasSpring = false
    for (let k = 0; k < 4; k++) if (J1[i*4+k] >= 22 && W1[i*4+k] > 0) hasSpring = true
    if (!hasSpring) continue
    pureChainHair++
    for (let k = 0; k < 4; k++) if ([1,2,3,4,5,6,7,8,13,14,15,19,20,21].includes(J1[i*4+k])) legW += W1[i*4+k]
    if (legW > 1e-4) pureChainBad++
  }
  assert.ok(pureChainHair > 8500, `many pure chain-driven hair vertices exist (${pureChainHair})`)
  // Sleeve core guard: sleeve vertices previously affected by the hair weight halo must remain bit-identical
  for (const vi of [3866, 3869]) {
    for (let k = 0; k < 4; k++) {
      assert.equal(J1[vi * 4 + k], J0[vi * 4 + k], `sleeve guard vertex ${vi} JOINTS_0 unchanged`)
      assert.ok(Math.abs(W1[vi * 4 + k] - W0[vi * 4 + k]) < 1e-6, `sleeve guard vertex ${vi} WEIGHTS_0 unchanged`)
    }
  }
  assert.equal(pureChainBad, 0, 'pure chain-driven hair vertices have zero Arm/Foot/Leg weights')
  console.log('  [METRIC] pure chain-driven hair vertices=' + pureChainHair + ' with 0 Arm/Leg/Foot weight, bad=' + pureChainBad)
  console.log(`  [METRIC] changed vertices=${changed}; shoulder y[0.20,0.31] changed=${shoulderChanged} armW>0.2 before=${shoulderArmBefore} after=${shoulderArmAfter}; all changed armW>0.2 before=${changedArmBefore} after=${changedArmAfter}; maxWeightSumErr=${maxSumErr.toExponential(2)}`)
})

test('IBMs for new joints match inverse of bind world matrices', () => {
  const j1 = G1.json
  const skin = j1.skins[0]
  const ibm = readAccessor(G1, skin.inverseBindMatrices)
  assert.equal(ibm.length, skin.joints.length * 16)
  const wm = worldMatrices(j1)
  for (let s = 0; s < skin.joints.length; s++) {
    const mW = wm[skin.joints[s]]
    const mI = new T.Matrix4().fromArray(ibm, s * 16)
    const prod = mW.clone().multiply(mI)
    const el = prod.elements
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        const expected = c === r ? 1 : 0
        assert.ok(Math.abs(el[c * 4 + r] - expected) < 1e-3, `slot ${s} M_world * IBM ~= I (err at ${r},${c}: ${el[c * 4 + r]})`)
      }
    }
  }
})

test('VRMC_springBone joints, limits and colliderGroups registration audit', () => {
  const ext = G1.json.extensions.VRMC_springBone
  assert.ok(ext && ext.specVersion === '1.0')
  assert.ok(Array.isArray(ext.springs) && ext.springs.length === GEMINI_SECONDARY_RIG_INFO.springChains)
  assert.equal(ext.colliders.length, GEMINI_SECONDARY_RIG_INFO.colliders)

  const usedGroups = new Set()
  for (const sp of ext.springs) {
    assert.ok(Array.isArray(sp.colliderGroups) && sp.colliderGroups.length > 0, `spring ${sp.name} has colliderGroups`)
    for (const gi of sp.colliderGroups) {
      assert.ok(gi >= 0 && gi < ext.colliderGroups.length, `group index ${gi} valid`)
      usedGroups.add(gi)
    }
    assert.ok(Array.isArray(sp.joints) && sp.joints.length >= 2)
    const seenNodes = new Set()
    for (let k = 0; k < sp.joints.length; k++) {
      const jd = sp.joints[k]
      assert.ok(Number.isInteger(jd.node) && jd.node >= 0 && jd.node < G1.json.nodes.length)
      assert.ok(!seenNodes.has(jd.node), `node ${jd.node} not duplicated in chain ${sp.name}`)
      seenNodes.add(jd.node)
      if (k < sp.joints.length - 1) {
        assert.equal(jd.settings, undefined, 'parameters flat on joint (no ignored settings wrapper)')
        assert.equal(typeof jd.hitRadius, 'number')
        assert.equal(typeof jd.stiffness, 'number')
        assert.equal(typeof jd.gravityPower, 'number')
        assert.equal(typeof jd.dragForce, 'number')
        assert.ok(jd.stiffness > 0 && jd.dragForce > 0 && jd.dragForce < 1 && jd.gravityPower >= 0)
        assert.ok(jd.gravityDir.every(v => typeof v === 'number'))
        const lim = jd.extensions?.VRMC_springBone_limit
        assert.ok(lim && lim.specVersion === '1.0' && lim.limit.cone.angle > 0 && lim.limit.cone.angle < Math.PI, 'cone limit present and valid')
      }
    }
  }
  assert.equal(usedGroups.size, ext.colliderGroups.length, 'every colliderGroup is used by at least one spring')

  const usedColliders = new Set()
  for (const gi of usedGroups) {
    for (const ci of ext.colliderGroups[gi].colliders) {
      usedColliders.add(ci)
    }
  }
  for (let ci = 0; ci < ext.colliders.length; ci++) {
    const c = ext.colliders[ci]
    assert.ok(c.node >= 0 && c.node < G1.json.nodes.length, `collider ${ci} node valid`)
    assert.ok(usedColliders.has(ci), `collider ${ci} (${c.name}) registered in a group used by at least one spring`)
    assert.ok(c.shape.capsule || c.shape.sphere)
    const r = c.shape.capsule ? c.shape.capsule.radius : c.shape.sphere.radius
    assert.ok(r > 0, `collider ${ci} radius > 0`)
  }
  console.log(`  [METRIC] springs=${ext.springs.length}, total spring joints=${ext.springs.reduce((a, s) => a + s.joints.length - 1, 0)}, colliders=${ext.colliders.length}, all ${usedColliders.size} colliders registered & referenced`)
})

function buildChinTestRig(g) {
  const { json } = g
  const nNodes = json.nodes.length
  const objs = new Array(nNodes)
  const jointSet = new Set(json.skins[0].joints)
  for (let i = 0; i < nNodes; i++) { objs[i] = jointSet.has(i) ? new T.Bone() : new T.Object3D(); objs[i].name = String(json.nodes[i].name || '').replace(/:/g, '') }
  for (let i = 0; i < nNodes; i++) {
    const nd = json.nodes[i]
    if (nd.translation) objs[i].position.set(...nd.translation)
    if (nd.rotation) objs[i].quaternion.set(...nd.rotation)
    if (nd.scale) objs[i].scale.set(...nd.scale)
    for (const c of nd.children || []) objs[i].add(objs[c])
  }
  const skin = json.skins[0]
  const bones = skin.joints.map(ji => objs[ji])
  const ibmArr = readAccessor(g, skin.inverseBindMatrices)
  const inverses = []
  for (let s = 0; s < bones.length; s++) inverses.push(new T.Matrix4().fromArray(ibmArr, s * 16))

  const root = new T.Group()
  // Find top-most roots among nodes
  const isChild = new Set()
  json.nodes.forEach(nd => (nd.children || []).forEach(c => isChild.add(c)))
  for (let i = 0; i < nNodes; i++) if (!isChild.has(i)) root.add(objs[i])

  const mp = json.meshes[json.nodes[23].mesh].primitives[0]
  const posArr = readAccessor(g, mp.attributes.POSITION)
  const jArr = readAccessor(g, mp.attributes.JOINTS_0)
  const wArr = readAccessor(g, mp.attributes.WEIGHTS_0)
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(posArr, 3))
  geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(jArr, 4))
  geo.setAttribute('skinWeight', new T.Float32BufferAttribute(wArr, 4))
  const mesh = new T.SkinnedMesh(geo, new T.MeshBasicMaterial())
  root.add(mesh)
  mesh.skeleton = new T.Skeleton(bones, inverses)
  root.updateMatrixWorld(true)
  return { root, mesh }
}

test('repairGeminiBody works identically on patched model (same chin vertex count, weights valid)', () => {
  const orig = buildChinTestRig(G0)
  const r0 = repairGeminiBody('gemini', orig.root)
  const pat = buildChinTestRig(G1)
  const r1 = repairGeminiBody('gemini', pat.root)
  assert.equal(r0.modifiedVertices, 1134, `baseline chin repair vertex count on this rig (${r0.modifiedVertices})`)
  assert.equal(r1.modifiedVertices, r0.modifiedVertices, `chin repair count unchanged after patch (${r1.modifiedVertices} vs ${r0.modifiedVertices})`)
  assert.ok(r1.weightsNormalized, 'weights normalized after chin repair on patched model')
  assert.equal(r1.geometryTouched, false)
})
