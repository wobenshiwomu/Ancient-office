import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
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
const { createClaudeSkirtCorrection } = await import('../src/claude-skirt.ts')
const { loadClaude, updatePose, worldPositions, rawVrm } = await import('./claude-test-harness.mjs')
const { createVrmTextureSampler } = await import('./vrm-texture-sampler.mjs')

const TARGET_PAIRS = [[21301, 21303], [21310, 21317], [4661, 4706], [27778, 27839]]
const EXPECTED_VRM_SHA = '68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c'

import { existsSync } from 'node:fs'
function existingVrmPath() {
  for (const p of [process.env.CLAUDE_VRM_PATH, path.join(os.homedir(), 'codex-workspace/ai-avatars/02_Claude_V3.vrm'), path.join(rootDir, 'assets-local/claude.vrm')]) {
    if (p && existsSync(p)) return path.resolve(p)
  }
  throw new Error('找不到测试 VRM：请设置 CLAUDE_VRM_PATH=/path/to/02_Claude_V3.vrm')
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function quantileSorted(sorted, q) {
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * q)] : 0
}

function makeEdgeTable(geo) {
  const idx = geo.index.array
  const seen = new Set(), pairs = []
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]]
    for (let e = 0; e < 3; e++) {
      const x = tri[e], y = tri[(e + 1) % 3]
      const a = Math.min(x, y), b = Math.max(x, y)
      if (a === b) continue
      const k = `${a},${b}`
      if (seen.has(k)) continue
      seen.add(k)
      pairs.push([a, b])
    }
  }
  return pairs
}

function lengthCm(pos, a, b) {
  return Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]) * 100
}

function dist2d(a, b) {
  return Math.hypot(a[0] - b[0], a[2] - b[2])
}

function assertSeatedPose(state, mode) {
  const s = state.stats, a = state.anchor
  const kb = a.keyboard.toArray()
  assert.equal(state.stats === s, true)
  assert.ok(s.hipMid.y >= a.seatTopY + 0.005 && s.hipMid.y <= a.seatTopY + 0.13, `髋高异常 ${s.hipMid.y}`)
  assert.ok(Math.abs(s.sole.left.y - a.floorY) < 0.025 && Math.abs(s.sole.right.y - a.floorY) < 0.025, '鞋底未贴地')
  for (const side of ['left', 'right']) {
    const tip = s.tip[side].toArray(), wrist = s.wrist[side].toArray()
    assert.ok(tip[1] >= kb[1] - 0.05 && tip[1] <= kb[1] + 0.08, `${mode} ${side} 指尖高度不在键盘区: ${tip[1]}`)
    assert.ok(dist2d(tip, kb) < 0.22, `${mode} ${side} 指尖偏离键盘: ${dist2d(tip, kb)}`)
    assert.ok(wrist[1] >= kb[1] - 0.07 && wrist[1] <= kb[1] + 0.14, `${mode} ${side} 手腕高度异常`)
    assert.ok(dist2d(wrist, kb) < 0.3, `${mode} ${side} 手腕偏离键盘`)
  }
  const elbowYDiff = Math.abs(s.elbow.left.y - s.elbow.right.y)
  assert.ok(elbowYDiff < 0.025, `${mode} 左右肘高度差过大: ${elbowYDiff}`)
  for (const side of ['left', 'right']) {
    const ey = s.elbow[side].y - a.seatTopY
    assert.ok(ey > 0.15 && ey < 0.5, `${mode} ${side} 肘部高度不适合坐姿: ${ey}`)
  }
  assert.ok(s.ikErrorMax < 0.02, `IK 真实目标误差过大: ${s.ikErrorMax}`)
  assert.ok(s.faceForward.y >= -0.4 && s.faceForward.y <= 0.03, `面部俯仰角异常: ${s.faceForward.y}`)
}

function assertSkirtAudit(audit, mode) {
  const t = audit.targetEdgesCm
  assert.ok(t[0] < 7.5, `${mode} 21301-21303 边过长: ${t[0]}`)
  assert.ok(t[1] < 9.0, `${mode} 21310-21317 边过长: ${t[1]}`)
  assert.ok(t[2] < 14.0, `${mode} 4661-4706 边过长: ${t[2]}`)
  assert.ok(t[3] < 14.5, `${mode} 27778-27839 边过长: ${t[3]}`)
  assert.ok(audit.skirtEdgeRatioP95 < 1.22, `裙区边 p95 拉伸比: ${audit.skirtEdgeRatioP95}`)
  assert.ok(audit.skirtEdgeRatioP99 < 1.65, `裙区边 p99 拉伸比: ${audit.skirtEdgeRatioP99}`)
  assert.ok(audit.skirtEdgeCurrentP95Cm < 16, `裙区当前边 p95 cm: ${audit.skirtEdgeCurrentP95Cm}`)
  assert.ok(audit.skirtEdgeCurrentMaxCm < 28, `裙区当前最大边 cm: ${audit.skirtEdgeCurrentMaxCm}`)
  assert.equal(audit.skirtArmrestVertexHits, 0, '裙区顶点穿扶手')
  assert.equal(audit.armrestTriangleHits, 0, '裙区三角形穿扶手')
  for (const p of [audit.skirtSideProgressLeft, audit.skirtSideProgressRight]) {
    assert.ok(p > 0.4 && p < 1.05, `裙摆前伸覆盖进度异常: ${p}`)
  }
  assert.ok(Math.abs(audit.skirtSideProgressLeft - audit.skirtSideProgressRight) < 0.12, '左右裙摆进度不对称')
  assert.ok(audit.maxCorrectionCm < 35 && audit.meanCorrectionCm < 5, `裙修形变过大: ${audit.maxCorrectionCm}/${audit.meanCorrectionCm}`)
}

function disposeState(state) {
  state.seatFix?.dispose?.()
  disposeAvatar(state.av)
}

async function loadBindPositions(vrmPath, samplerHint) {
  const raw = await fs.readFile(vrmPath)
  const av = await openVRM(new File([raw], 'bind.vrm'))
  av.root.updateMatrixWorld(true)
  let main
  av.root.traverse(o => { if (o.isSkinnedMesh && o.geometry.attributes.position.count > 10000) main = o })
  main.skeleton.update()
  const pos = new Float32Array(main.geometry.attributes.position.count * 3), v = new T.Vector3()
  for (let i = 0; i < main.geometry.attributes.position.count; i++) {
    main.getVertexPosition(i, v).applyMatrix4(main.matrixWorld)
    pos.set([v.x, v.y, v.z], i * 3)
  }
  void samplerHint
  disposeAvatar(av)
  return pos
}

function fixWeightsFn(av, s) {
  return fixBuiltinClaude(av.root, n => av.humanBone(n), n => av.rawBone(n), { sampleColor: s })
}
function makeSkirtFn(s, opts = {}) {
  return av => createClaudeSkirtCorrection(av.root, {
    rawBone: n => av.rawBone(n), sampleColor: s,
    forwardPull: opts.forwardPull ?? 0.22, liftPull: opts.liftPull ?? 0.28,
  })
}

const vrmPath = existingVrmPath()
const rawBefore = await fs.readFile(vrmPath)
assert.equal(rawBefore.length, 22693548, '测试输入 VRM 字节数不是用户上传的原文件')
assert.equal(sha256(rawBefore), EXPECTED_VRM_SHA, '测试输入 VRM SHA-256 不匹配')

const tex = await createVrmTextureSampler(vrmPath)
const outIdx = process.argv.indexOf('--out')
const outPath = path.resolve(rootDir, outIdx >= 0 ? process.argv[outIdx + 1] : process.env.CLAUDE_MESH_REPORT || 'dist/claude-mesh-regression.json')

const report = {
  generatedAt: new Date().toISOString(),
  vrm: { path: vrmPath, bytes: rawBefore.length, sha256: EXPECTED_VRM_SHA, originalFileUnchanged: null },
  texture: { width: tex.width, height: tex.height, sampledVia: 'python3 Pillow on VRM embedded image in temp dir (cleaned after test)' },
  browserExecuted: false,
  modes: {},
  cache: {},
  genericIsolation: {},
  allPassed: false,
}

try {
  const bindPos = await loadBindPositions(vrmPath)
  const edgeOwner = await loadClaude({ mode: 'type', time: 0 })
  const bindEdges = makeEdgeTable(edgeOwner.main.geometry)
  disposeState(edgeOwner)
  assert.equal(bindEdges.length > 60000, true, '唯一三角形边数量异常')

  for (const mode of ['type', 'sit']) {
    const base = await loadClaude({ mode, time: 0 })
    const hairOnly = await loadClaude({ mode, time: 0, sampler: tex.sampler, fixWeights: fixWeightsFn })
    const full = await loadClaude({ mode, time: 0, sampler: tex.sampler, fixWeights: fixWeightsFn, seatFix: makeSkirtFn(tex.sampler) })
    try {
      assert.ok(full.fixReport.ok, '发丝修复报告 ok')
      assert.ok(full.fixReport.modifiedVertices > 100 && full.fixReport.modifiedVertices < 2000, `发丝修改范围异常: ${full.fixReport.modifiedVertices}`)
      assert.ok(full.fixReport.removedArmWeight > 50, `发丝移除手臂权重不足: ${full.fixReport.removedArmWeight}`)
      assert.equal(full.fixReport.creamSleeveTouched, 0, '保护袖核心被改')
      assert.ok(full.fixReport.colorRejectedVertices > 100, '发色颜色门控未拒绝非发色候选')
      assert.equal(full.fixReport.faceCoreCount, 0, '不应再做空间面部权重改写')
      assert.ok(full.fixReport.morphFaceVertices > 1000, 'morph 面顶点识别数量异常')
      // The raw audit found the strict lower-jaw surface to be Head-only. The
      // runtime fix must leave those vertices and their morph geometry intact.
      assert.equal(full.fixReport.jawFixVertices, 0, '下巴审计后不应再做猜测式重绑')
      assert.equal(full.fixReport.jawHeadWeightBefore, 0, '下巴权重不应被运行时重写')
      assert.equal(full.fixReport.jawHeadWeightAfter, 0, '下巴权重不应被运行时重写')
      assert.equal(full.fixReport.jawWeightMaxDelta, 0, '下巴权重不应被运行时重写')
      assert.equal(full.fixReport.jawGeometryVertices, 0, '下巴几何不应被运行时抬升')
      assert.equal(full.fixReport.jawGeometryLiftMax, 0, '下巴几何不应被运行时抬升')
      assert.ok(full.fixReport.morphFaceHeadWeightAfter >= full.fixReport.morphFaceHeadWeightBefore - 1e-6, '原始 morph 面权重未被降低')
      assert.ok(full.fixReport.emissiveIntensity >= 0 && full.fixReport.emissiveIntensity <= 0.62, '自发光上限异常')
      assert.ok(full.seatFix.report.ok && full.seatFix.report.legSkinWeightModified > 0, '内腿权重专项未执行')

      // Identify hair-only modified vertices by exact original vs modified weights.
      const baseWeights = await (async () => {
        const b = await loadClaude({ mode, time: 0 })
        try { return b.main.geometry.attributes.skinWeight.array.slice() } finally { disposeState(b) }
      })()
      const n = baseWeights.length / 4
      const modified = new Uint8Array(n)
      let modifiedCount = 0
      for (let i = 0; i < n; i++) {
        let d = 0
        for (let k = 0; k < 4; k++) d += Math.abs(hairOnly.main.geometry.attributes.skinWeight.getComponent(i, k) - baseWeights[i * 4 + k])
        if (d > 0.01) { modified[i] = 1; modifiedCount++ }
      }
      const hairPairs = bindEdges.filter(([a, b]) => modified[a] && modified[b] && lengthCm(bindPos, a, b) > 0.4)
      assert.ok(hairPairs.length > 200 && modifiedCount > 100, '发丝修改区边样本太少')

      const initialSolve = full.seatFix.report.solveCount
      const samples = [], edgeIncAll = []
      for (const time of [0, 0.37, 0.83]) {
        updatePose(full, mode, time)
        updatePose(base, mode, time)
        updatePose(hairOnly, mode, time)
        assertSeatedPose(full, mode)
        const audit = full.seatFix.audit()
        assertSkirtAudit(audit, mode)
        samples.push({ time, targetEdgesCm: audit.targetEdgesCm.map(x => +x.toFixed(3)), skirtP95Ratio: +audit.skirtEdgeRatioP95.toFixed(4), skirtP99Ratio: +audit.skirtEdgeRatioP99.toFixed(4), progress: [+audit.skirtSideProgressLeft.toFixed(3), +audit.skirtSideProgressRight.toFixed(3)] })

        const pOrig = worldPositions(base.main), pNew = worldPositions(full.main), pHair = worldPositions(hairOnly.main)
        const inc = []
        for (const [a, b] of bindEdges) {
          if (lengthCm(bindPos, a, b) <= 0.4) continue
          inc.push(lengthCm(pNew, a, b) - lengthCm(pOrig, a, b))
        }
        inc.sort((a, b) => a - b)
        const incQ = [0.5, 0.95, 0.99, 0.999, 1].map(q => +quantileSorted(inc, q).toFixed(3))
        assert.ok(incQ[1] < 0.3 && incQ[2] < 1.5 && incQ[3] < 4.0 && incQ[4] < 12.0, `${mode} 全模型边增量超阈值: ${incQ}`)

        const hairDiff = hairPairs.map(([a, b]) => lengthCm(pHair, a, b) - lengthCm(pOrig, a, b)).sort((a, b) => a - b)
        const hairQ = [0.95, 0.99, 1].map(q => +quantileSorted(hairDiff, q).toFixed(3))
        assert.ok(hairQ[0] < 3.5 && hairQ[1] < 7 && hairQ[2] < 11, `${mode} 发丝修改区边增量超阈值: ${hairQ}`)
        edgeIncAll.push({ time, allEdgesChecked: inc.length, incP95P99P999MaxCm: incQ.slice(1), hairModifiedInternalEdges: hairPairs.length, hairInternalDeltaP95P99MaxCm: hairQ })
      }
      assert.equal(full.seatFix.report.solveCount, initialSolve, '同一 mode 跨打字时间不应重算裙形')
      assert.ok((full.seatFix.report.cacheHits ?? 0) >= 3, '裙形缓存命中未生效')

      // Mode switching on the same cached worker re-solves once per actual change.
      const beforeSwitch = full.seatFix.report.solveCount
      updatePose(full, mode === 'type' ? 'sit' : 'type', 0.41)
      assert.ok(full.seatFix.report.solveCount === beforeSwitch + 1, '切换 mode 未触发一次重算')
      assertSkirtAudit(full.seatFix.audit(), full.mode)
      updatePose(full, mode, 0.42)
      assert.ok(full.seatFix.report.solveCount === beforeSwitch + 2, '切回原 mode 未触发重算')

      // Cached ordinary frame timing after settling (includes avatar.update + pose + hash check).
      const times = []
      for (let k = 0; k < 20; k++) {
        const t0 = performance.now()
        updatePose(full, mode, 1 + k * 0.05)
        times.push(performance.now() - t0)
      }
      times.sort((a, b) => a - b)
      const cachedMedianMs = quantileSorted(times, 0.5)
      assert.ok(cachedMedianMs < 20, `缓存命中后帧更新过慢: ${cachedMedianMs} ms`)

      report.modes[mode] = {
        passed: true,
        hairFix: full.fixReport,
        skirtReport: { ...full.seatFix.report },
        samples,
        edgeRegression: edgeIncAll,
        cacheOrdinaryFrameUpdateMedianMs: +cachedMedianMs.toFixed(3),
        cachedTypeOrSitSolveCountStable: true,
      }
      report.cache[mode] = { medianOrdinaryUpdateMs: +cachedMedianMs.toFixed(3) }
    } finally {
      disposeState(base)
      disposeState(hairOnly)
      disposeState(full)
    }
  }

  // Legacy reference signature check (documents cloud-reproducible baseline values).
  const legacyType = await loadClaude({ mode: 'type', time: 0, poseProfile: 'default' })
  try {
    const lp = worldPositions(legacyType.main)
    report.legacyOriginalWeightsTypeBaselineCm = TARGET_PAIRS.map(([a, b]) => +lengthCm(lp, a, b).toFixed(3))
    // With original weights on legacy pose, e3/e4 are the known ~54.8/51.9 cm failures.
    assert.ok(report.legacyOriginalWeightsTypeBaselineCm[2] > 45 && report.legacyOriginalWeightsTypeBaselineCm[3] > 45)
  } finally {
    disposeState(legacyType)
  }

  // Generic profile determinism and no custom delta attribute when not running Claude fix.
  const customA = await loadClaude({ mode: 'type', time: 0.31, poseProfile: 'default' })
  const customB = await loadClaude({ mode: 'type', time: 0.31, poseProfile: 'default' })
  try {
    const pa = worldPositions(customA.main), pb = worldPositions(customB.main)
    let maxDiff = 0
    for (let i = 0; i < pa.length; i++) maxDiff = Math.max(maxDiff, Math.abs(pa[i] - pb[i]))
    assert.equal(customA.main.geometry.getAttribute('aClaudePoseDelta'), undefined, '未启用修复的通用流程不应有自定义 delta 属性')
    assert.equal(maxDiff, 0, '通用 default profile 非确定')
    report.genericIsolation = { passed: true, defaultProfileMaxDiff: maxDiff, customDeltaAttributePresent: false }
  } finally {
    disposeState(customA)
    disposeState(customB)
  }

  report.allPassed = true
} finally {
  tex.cleanup()
  const after = await fs.readFile(vrmPath)
  assert.equal(sha256(after), EXPECTED_VRM_SHA, '测试后原 VRM 哈希改变！')
  report.vrm.originalFileUnchanged = true
}

await fs.mkdir(path.dirname(outPath), { recursive: true })
await fs.writeFile(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log('PASS: 小克真实网格权重/坐姿/裙摆回归全部通过')
console.log(`  原 VRM SHA-256 不变: ${report.vrm.sha256}`)
for (const mode of ['type', 'sit']) {
  const m = report.modes[mode]
  console.log(`  ${mode}: 目标边 cm=${JSON.stringify(m.samples[0].targetEdgesCm)}, 裙区 p95 边比=${m.samples[0].skirtP95Ratio}, 扶手三角形碰撞=0, 普通缓存帧中位=${m.cacheOrdinaryFrameUpdateMedianMs}ms`)
}
console.log(`  报告: ${outPath}`)
