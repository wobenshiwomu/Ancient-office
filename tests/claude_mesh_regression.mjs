import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import * as T from 'three'

globalThis.self ??= globalThis
globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} })

const rootDir = fileURLToPath(new URL('../', import.meta.url))
const { openVRM, disposeAvatar } = await import('../src/studio/avatars.ts')
const { fixBuiltinClaude } = await import('../src/claude-fix.ts')
const { createClaudeCleanPose } = await import('../src/claude-pose.ts')
const { createVrmTextureSampler } = await import('./vrm-texture-sampler.mjs')
const { makeWorkerAnchor } = await import('./claude-test-harness.mjs')

const EXPECTED_VRM_SHA = '68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c'

function existingVrmPath() {
  for (const p of [
    process.env.CLAUDE_VRM_PATH,
    path.join(rootDir, 'assets-local/claude.vrm'),
    path.join(os.homedir(), 'codex-workspace/ai-avatars/02_Claude_V3.vrm'),
  ]) {
    if (p && existsSync(p)) return path.resolve(p)
  }
  throw new Error('找不到小克测试 VRM：请设置 CLAUDE_VRM_PATH=/path/to/02_Claude_V3.vrm')
}
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')
const quantileSorted = (arr, q) => arr.length ? arr[Math.floor((arr.length - 1) * q)] : 0

function mainMeshOf(root) {
  let main = null
  root.traverse(o => { if (o.isSkinnedMesh && o.geometry.attributes.position.count > 10000) main = o })
  if (!main) throw new Error('主 SkinnedMesh 未找到')
  return main
}

function worldPositions(mesh) {
  mesh.skeleton.update()
  mesh.updateMatrixWorld(true)
  const n = mesh.geometry.attributes.position.count
  const out = new Float32Array(n * 3)
  const v = new T.Vector3()
  for (let i = 0; i < n; i++) {
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z
  }
  return out
}

async function loadBindPositions(vrmPath) {
  const raw = await fs.readFile(vrmPath)
  const av = await openVRM(new File([raw], 'bind.vrm'))
  av.root.updateMatrixWorld(true)
  const main = mainMeshOf(av.root)
  main.skeleton.pose()
  // Recompute world matrices AFTER pose(): Skeleton.pose() writes bind matrices directly into
  // bone.matrixWorld; force-propagating from root keeps head world matrix and skinned world
  // positions in the same (root-scaled) frame.
  av.root.updateMatrixWorld(true)
  const pos = worldPositions(main)
  const headW = av.rawBone('head').getWorldPosition(new T.Vector3())
  const headMat = av.rawBone('head').matrixWorld.clone()
  disposeAvatar(av)
  return { pos, headW, headMat }
}

async function loadClean({ mode, time, withFix, texSampler, anchor }) {
  const raw = await fs.readFile(existingVrmPath())
  const av = await openVRM(new File([raw], '02_Claude_V3.vrm', { type: 'model/gltf-binary' }))
  const main = mainMeshOf(av.root)
  const posAttr = main.geometry.attributes.position
  const posBytesBefore = Buffer.from(posAttr.array.buffer, posAttr.array.byteOffset, posAttr.array.byteLength).slice()

  let fixReport = null
  if (withFix) {
    fixReport = fixBuiltinClaude(av.root, n => av.humanBone ? av.humanBone(n) : null, av.rawBone, { sampleColor: texSampler })
  }
  // Geometry position attribute must be byte-for-byte untouched by weight-only fix
  const posBytesAfter = Buffer.from(posAttr.array.buffer, posAttr.array.byteOffset, posAttr.array.byteLength)
  assert.equal(Buffer.compare(posBytesBefore, posBytesAfter), 0, '纯权重修复不得改动 POSITION 顶点数组')
  assert.equal(main.geometry.getAttribute('aClaudePoseDelta'), undefined, '不得挂载蒙皮后 PBD 位移属性')

  const pose = createClaudeCleanPose({
    root: av.root,
    humanBone: r => av.humanBone ? av.humanBone(r) : null,
    rawBone: r => av.rawBone ? av.rawBone(r) : null,
    syncBones: av.syncBones,
  })
  av.update(time, mode, 'neutral', false, 0)
  const stats = pose.apply(time, mode, anchor)
  av.root.updateMatrixWorld(true)
  main.skeleton.update()
  return { av, main, pose, anchor, stats, fixReport, mode, time }
}

function updatePoseState(st, mode, time) {
  st.mode = mode; st.time = time
  st.av.update(time, mode, 'neutral', false, 0)
  st.stats = st.pose.apply(time, mode, st.anchor)
  st.av.root.updateMatrixWorld(true)
  st.main.skeleton.update()
  return st.stats
}

function assertSeatedClean(st, mode) {
  const s = st.stats, a = st.anchor
  assert.ok(s.hipMid.y >= a.seatTopY + 0.005 && s.hipMid.y <= a.seatTopY + 0.13, `${mode} 髋高不在坐垫范围: ${s.hipMid.y}`)
  assert.ok(Math.abs(s.sole.left.y - a.floorY) < 0.025 && Math.abs(s.sole.right.y - a.floorY) < 0.025, `${mode} 鞋底未贴地: ${s.sole.left.y}, ${s.sole.right.y}`)
  for (const side of ['left', 'right']) {
    const tip = s.tip[side], wrist = s.wrist[side]
    assert.ok(tip.y >= a.keyboard.y - 0.05 && tip.y <= a.keyboard.y + 0.08, `${mode} ${side} 指尖高度偏离键盘: ${tip.y}`)
    assert.ok(Math.hypot(tip.x - a.keyboard.x, tip.z - a.keyboard.z) < 0.22, `${mode} ${side} 指尖偏离键盘 XZ`)
    assert.ok(wrist.y >= a.keyboard.y - 0.07 && wrist.y <= a.keyboard.y + 0.14, `${mode} ${side} 手腕高度异常: ${wrist.y}`)
    assert.ok(Math.hypot(wrist.x - a.keyboard.x, wrist.z - a.keyboard.z) < 0.3, `${mode} ${side} 手腕偏离键盘 XZ`)
  }
  const elbowYDiff = Math.abs(s.elbow.left.y - s.elbow.right.y)
  assert.ok(elbowYDiff < 0.12, `${mode} 左右肘高度差过大: ${elbowYDiff}`)
  for (const side of ['left', 'right']) {
    const ey = s.elbow[side].y - a.seatTopY
    assert.ok(ey > 0.15 && ey < 0.5, `${mode} ${side} 肘高不适合坐姿: ${ey}`)
  }
  assert.ok(s.ikErrorMax < 0.02, `${mode} IK 目标误差过大: ${s.ikErrorMax}`)
  assert.ok(s.faceForward.y >= -0.4 && s.faceForward.y <= 0.03, `${mode} 面部俯仰角异常: ${s.faceForward.y}`)

  // Neck vs head world orientation bend angle (must not have 48 deg cervical dead kink)
  const neck = st.av.humanBone('neck'), head = st.av.humanBone('head')
  if (neck && head) {
    const qn = neck.getWorldQuaternion(new T.Quaternion())
    const qh = head.getWorldQuaternion(new T.Quaternion())
    const rel = qn.invert().multiply(qh)
    const bendDeg = 2 * Math.acos(Math.min(1, Math.abs(rel.w))) * 180 / Math.PI
    assert.ok(bendDeg < 25, `${mode} 颈头相对折角过大（不得再出现 50° 折颈）: ${bendDeg.toFixed(1)}°`)
  }

  // Normalized -> raw sync idempotence: running human.update() again must not change skinned vertices
  const p1 = worldPositions(st.main)
  st.av.syncBones()
  const p2 = worldPositions(st.main)
  let maxSyncDiff = 0
  for (let i = 0; i < p1.length; i++) maxSyncDiff = Math.max(maxSyncDiff, Math.abs(p1[i] - p2[i]))
  assert.ok(maxSyncDiff < 1e-4, `${mode} 姿态对 human.update() 不幂等，maxDiff=${maxSyncDiff}`)
}

// Chin/lower-lip band in mesh-local bind coordinates (same honest band as tests/claude_weights_only.test.mjs):
// head bind origin; face forward is +Z. Band: |dx| <= 1.8cm, hy in [0.2, 1.8]cm, hz >= 6.9cm -> 85 vertices.
const CHIN_HEAD_ORIGIN = [0.0002441480755805969, 0.34533333554557605, 0.03178423981855788]
function measureChinDroop(st, bindPos, bindHeadMat) {
  const pb = worldPositions(st.main)
  const headCur = st.av.rawBone('head').matrixWorld.clone()
  const rigid = headCur.clone().multiply(bindHeadMat.clone().invert())
  const localPos = st.main.geometry.attributes.position
  const si = st.main.geometry.attributes.skinIndex, sw = st.main.geometry.attributes.skinWeight
  const headSlot = st.main.skeleton.bones.findIndex(b => b === st.av.rawBone('head'))
  let sum = 0, maxDroop = -Infinity, cnt = 0, headMin = 1
  const tmp = new T.Vector3()
  for (let i = 0; i < localPos.count; i++) {
    const dx = (localPos.getX(i) - CHIN_HEAD_ORIGIN[0]) * 100
    const hy = (localPos.getY(i) - CHIN_HEAD_ORIGIN[1]) * 100
    const hz = (localPos.getZ(i) - CHIN_HEAD_ORIGIN[2]) * 100
    if (!(Math.abs(dx) <= 1.8 && hy >= 0.2 && hy <= 1.8 && hz >= 6.9)) continue
    let hw = 0
    for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === headSlot) hw += sw.getComponent(i, k)
    headMin = Math.min(headMin, hw)
    tmp.set(bindPos[i * 3], bindPos[i * 3 + 1], bindPos[i * 3 + 2]).applyMatrix4(rigid)
    const d = (tmp.y - pb[i * 3 + 1]) * 100
    sum += d; maxDroop = Math.max(maxDroop, d); cnt++
  }
  return { samples: cnt, meanDroopCm: sum / cnt, maxDroopCm: maxDroop, headMin }
}

const vrmPath = existingVrmPath()
const rawBefore = await fs.readFile(vrmPath)
assert.equal(rawBefore.length, 22693548, '输入 VRM 字节数不是原文件')
assert.equal(sha256(rawBefore), EXPECTED_VRM_SHA, '输入 VRM SHA-256 不匹配')
const tex = await createVrmTextureSampler(vrmPath)
const outIdx = process.argv.indexOf('--out')
const outPath = path.resolve(rootDir, outIdx >= 0 ? process.argv[outIdx + 1] : (process.env.CLAUDE_MESH_REPORT || 'dist/claude-mesh-regression.json'))
const { anchor } = makeWorkerAnchor()

const report = {
  generatedAt: new Date().toISOString(),
  architecture: 'original-vrm-pure-skin-weights + clean-normalized-pose (no PBD / no geometry lift / no bone pivot moves)',
  vrm: { path: vrmPath, sha256: EXPECTED_VRM_SHA, originalFileUnchanged: false },
  allPassed: false,
  modes: {},
}

try {
  const { pos: bindPos, headMat: bindHeadMat } = await loadBindPositions(vrmPath)

  for (const mode of ['type', 'sit']) {
    const base = await loadClean({ mode, time: 0, withFix: false, anchor })
    const fixed = await loadClean({ mode, time: 0, withFix: true, texSampler: tex.sampler, anchor })
    try {
      assert.ok(fixed.fixReport.ok, `${mode} 纯权重修复报告 ok`)
      assert.equal(fixed.fixReport.jawGeometryVertices, 0, '下巴几何抬升必须为 0')
      assert.equal(fixed.fixReport.jawGeometryLiftMax, 0, '下巴几何抬升幅度必须为 0')
      assert.equal(fixed.fixReport.creamSleeveTouched, 0, '白色保护袖核心被发丝修正误伤')
      assert.ok(fixed.fixReport.modifiedVertices > 100 && fixed.fixReport.modifiedVertices < 6000, `权重修改范围异常: ${fixed.fixReport.modifiedVertices}`)
      assert.ok(fixed.fixReport.morphFaceVertices > 1000, '表情 morph 面顶点数识别异常')
      assert.ok(fixed.fixReport.morphFaceHeadWeightAfter >= fixed.fixReport.morphFaceHeadWeightBefore - 1e-4, '表情 morph 面 Head 权重下降')
      assert.ok(fixed.fixReport.emissiveIntensity >= 0 && fixed.fixReport.emissiveIntensity <= 0.62, '自发光上限异常')

      const chinStats = []
      for (const time of [0, 0.37, 0.83]) {
        updatePoseState(fixed, mode, time)
        updatePoseState(base, mode, time)
        assertSeatedClean(fixed, mode)
        // Chin droop relative to pure head-bone rigid motion from bind.
        // Clean pose is deliberately gentle (no 50° neck bend), so baseline droop is small but real
        // (type ~0.21cm, sit ~0.06cm); head-turn below amplifies the mis-bound chin.
        const mBase = measureChinDroop(base, bindPos, bindHeadMat)
        const mFix = measureChinDroop(fixed, bindPos, bindHeadMat)
        assert.ok(mFix.samples >= 20, `下巴样本数过少: ${mFix.samples}`)
        assert.ok(mFix.headMin > 0.92, `修复后下巴 Head 权重不足: min=${mFix.headMin}`)
        chinStats.push({ time, samples: mFix.samples, chinHeadMin: +mFix.headMin.toFixed(5), baseMeanDroopCm: +mBase.meanDroopCm.toFixed(3), fixedMeanDroopCm: +mFix.meanDroopCm.toFixed(3), fixedMaxDroopCm: +mFix.maxDroopCm.toFixed(3) })
      }
      const meanBaseDroop = chinStats.reduce((a, c) => a + c.baseMeanDroopCm, 0) / chinStats.length
      const meanFixDroop = chinStats.reduce((a, c) => a + c.fixedMeanDroopCm, 0) / chinStats.length
      assert.ok(meanBaseDroop > 0.04, `${mode} 基线应复现原模型下巴相对头骨下垂（实测 ${meanBaseDroop}cm）`)
      assert.ok(meanFixDroop < 0.02, `${mode} 修复后下巴相对头骨下垂仍过大: ${meanFixDroop}cm`)
      assert.ok(chinStats.every(c => c.fixedMaxDroopCm < 0.2), `${mode} 修复后下巴单点下垂过大`)

      // Head-turn amplification: rotate normalized Head ±31° (the vitality look-around range).
      // Original mixed Neck/Spine2 chin weights droop; pure-Head repaired chin must stay rigid.
      const turnStats = []
      for (const angle of [0.54, -0.54]) {
        updatePoseState(fixed, mode, 0.37)
        updatePoseState(base, mode, 0.37)
        for (const st of [base, fixed]) {
          st.av.humanBone('head').rotateY(angle)
          st.av.syncBones()
          st.av.root.updateMatrixWorld(true)
          st.main.skeleton.update()
        }
        const mBase = measureChinDroop(base, bindPos, bindHeadMat)
        const mFix = measureChinDroop(fixed, bindPos, bindHeadMat)
        const yawDeg = +(angle * 180 / Math.PI).toFixed(0)
        assert.ok(mBase.meanDroopCm > 0.06, `${mode} 转头${yawDeg}° 基线应出现下巴下垂（实测 ${mBase.meanDroopCm}cm）`)
        assert.ok(mFix.meanDroopCm < 0.02, `${mode} 转头${yawDeg}° 修复后下巴仍下垂: ${mFix.meanDroopCm}cm`)
        assert.ok(mFix.maxDroopCm < 0.1, `${mode} 转头${yawDeg}° 修复后下巴单点下垂: ${mFix.maxDroopCm}cm`)
        turnStats.push({ yawDeg, baseMeanDroopCm: +mBase.meanDroopCm.toFixed(3), baseMaxDroopCm: +mBase.maxDroopCm.toFixed(3), fixedMeanDroopCm: +mFix.meanDroopCm.toFixed(3), fixedMaxDroopCm: +mFix.maxDroopCm.toFixed(3) })
      }
      updatePoseState(fixed, mode, 0.42)
      assertSeatedClean(fixed, mode)

      // Mode switch on cached pose instance
      updatePoseState(fixed, mode === 'type' ? 'sit' : 'type', 0.41)
      assertSeatedClean(fixed, mode === 'type' ? 'sit' : 'type')
      updatePoseState(fixed, mode, 0.42)
      assertSeatedClean(fixed, mode)

      // Per-frame performance
      const times = []
      for (let k = 0; k < 30; k++) {
        const t0 = performance.now()
        updatePoseState(fixed, mode, 1 + k * 0.03)
        times.push(performance.now() - t0)
      }
      times.sort((a, b) => a - b)
      const medianMs = quantileSorted(times, 0.5)
      assert.ok(medianMs < 10, `${mode} 单帧姿态更新过慢: ${medianMs}ms`)

      report.modes[mode] = {
        passed: true,
        weightFixReport: fixed.fixReport,
        chinDroopSamples: chinStats,
        headTurnChinDroop: turnStats,
        meanBaseDroopCm: +meanBaseDroop.toFixed(3),
        meanFixedDroopCm: +meanFixDroop.toFixed(3),
        frameUpdateMedianMs: +medianMs.toFixed(3),
        humanUpdateIdempotent: true,
        poseDeltaAttributeAbsent: true,
      }
    } finally {
      disposeAvatar(base.av)
      disposeAvatar(fixed.av)
    }
  }

  // Generic deterministic check (no claude fix, no delta attribute)
  const gen = await loadClean({ mode: 'type', time: 0.2, withFix: false, anchor })
  try {
    const p1 = worldPositions(gen.main)
    updatePoseState(gen, 'type', 0.2)
    const p2 = worldPositions(gen.main)
    let diff = 0
    for (let i = 0; i < p1.length; i++) diff = Math.max(diff, Math.abs(p1[i] - p2[i]))
    assert.equal(diff, 0, '干净坐姿未开启权重修正时同时间两次结果不一致')
    assert.equal(gen.main.geometry.getAttribute('aClaudePoseDelta'), undefined)
    report.genericDeterministic = true
  } finally {
    disposeAvatar(gen.av)
  }

  report.allPassed = true
} finally {
  tex.cleanup()
  const rawAfter = await fs.readFile(vrmPath)
  assert.equal(sha256(rawAfter), EXPECTED_VRM_SHA, '测试后原 VRM 文件 SHA-256 改变！')
  report.vrm.originalFileUnchanged = true
}

await fs.mkdir(path.dirname(outPath), { recursive: true })
await fs.writeFile(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log('PASS: 小克纯权重 + 干净坐姿真实网格回归全部通过（零几何抬升、零 PBD 位移、原 VRM 哈希不变）')
for (const mode of ['type', 'sit']) {
  const m = report.modes[mode]
  console.log(`  ${mode}: 下巴平均下垂 原权重 ${m.meanBaseDroopCm}cm -> 修复后 ${m.meanFixedDroopCm}cm, 单帧更新中位 ${m.frameUpdateMedianMs}ms, 权重修改顶点 ${m.weightFixReport.modifiedVertices}, 移除手臂权重 ${(+m.weightFixReport.removedArmWeight).toFixed(1)}`)
}
console.log(`  报告: ${outPath}`)
