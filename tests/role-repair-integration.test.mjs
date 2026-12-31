// Integration check for the exact order used by office `loadOfficeRole`:
// apply desk pose first, then pure-weight limb (cuff) repair, then pure-weight skirt/lower-body repair.
// Verifies both modules compose cleanly on the same avatar, stay idempotent, and leave geometry untouched.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

globalThis.self ??= globalThis
globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} })

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WORKSPACE = path.resolve(HERE, '..')
const { openVRM, disposeAvatar } = await import(path.join(WORKSPACE, 'src/studio/avatars.ts'))
const { createDeskPose } = await import(path.join(WORKSPACE, 'src/workpose.ts'))
const { repairRoleLimb } = await import(path.join(WORKSPACE, 'src/role-limb-repair.ts'))
const { repairRoleSkirt } = await import(path.join(WORKSPACE, 'src/role-skirt-repair.ts'))
const { makeWorkerAnchor } = await import('./claude-test-harness.mjs')

const VRM_DIRS = [
  process.env.ROLE_VRM_DIR,
  path.join(WORKSPACE, 'assets-local'),
  path.join(WORKSPACE, 'AI-Avatars/VRM'),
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

function snapshot(av) {
  const out = []
  av.root.traverse((o) => {
    if (!o.isSkinnedMesh) return
    const g = o.geometry
    out.push({
      mesh: o,
      pos: Buffer.from(g.attributes.position.array.buffer, g.attributes.position.array.byteOffset, g.attributes.position.array.byteLength).slice(),
      si: new Uint16Array(g.attributes.skinIndex.array),
      sw: new Float32Array(g.attributes.skinWeight.array),
    })
  })
  return out
}

async function loadAvatar(file) {
  const raw = await fs.readFile(await vrmPath(file))
  return openVRM(new File([raw], file, { type: 'model/gltf-binary' }))
}

function poseDesk(av) {
  const anchor = makeWorkerAnchor().anchor
  const pose = createDeskPose({
    root: av.root,
    bone: (r) => av.humanBone?.(r) ?? null,
    afterBones: () => { av.syncBones?.(); av.root.updateMatrixWorld(true) },
  })
  av.update(0, 'type', 'neutral', false, 0)
  pose.apply(0, 'type', anchor)
  av.root.updateMatrixWorld(true)
}

test('gemini: limb cuff (bind pose) then pose then skirt/lower-body repair compose like loadOfficeRole', async () => {
  const av = await loadAvatar('04_Gemini_V2.vrm')
  try {
    const before = snapshot(av)
    // Same order as main.ts loadOfficeRole: limb repair on the fresh bind pose, then desk pose,
    // then skirt/lower-body repair (which reports stretch on the posed bones).
    const limb = repairRoleLimb('gemini', av)
    assert.equal(limb.ok, true)
    assert.equal(limb.applied, true)
    assert.equal(limb.upperArmApplied, false, 'upper-arm transfer stays honestly disabled')
    assert.equal(limb.geometryTouched, false)
    assert.equal(limb.bonesTouched, false)
    assert.equal(limb.bindMatricesTouched, false)
    assert.equal(limb.weightsNormalized, true)

    poseDesk(av)
    const skirt = repairRoleSkirt('gemini', av)
    assert.equal(skirt.ok, true)
    assert.equal(skirt.skipped, false)
    assert.ok(skirt.modifiedVertices > 0)
    assert.ok(skirt.skirtReduction >= 0.6, `gemini skirt reduction ${skirt.skirtReduction}`)
    assert.ok(skirt.after.skirt.edgesOverThreshold < skirt.before.skirt.edgesOverThreshold)
    // Whole-mesh >2.5x edges include non-skirt leg/cuff edges; the composed desk pose still
    // removes a large fraction of them (measured ~46.5% here; skirt-scope drops >90%).
    assert.ok(skirt.allReduction >= 0.4, `gemini all-edge reduction ${skirt.allReduction}`)

    // Geometry bytes untouched; every weight row still normalized to ~1.
    for (const s of before) {
      const g = s.mesh.geometry
      const pos = g.attributes.position
      const now = Buffer.from(pos.array.buffer, pos.array.byteOffset, pos.array.byteLength)
      assert.equal(Buffer.compare(s.pos, now), 0, 'POSITION bytes must stay identical')
      const sw = g.attributes.skinWeight
      for (let i = 0; i < pos.count; i++) {
        let sum = 0
        for (let k = 0; k < 4; k++) sum += sw.getComponent(i, k)
        if (Math.abs(sum - 1) > 1e-3) assert.fail(`row ${i} of ${s.mesh.name} sums to ${sum}`)
      }
    }

    // Second calls are no-ops even after the other module ran.
    const limb2 = repairRoleLimb('gemini', av)
    assert.equal(limb2.cuff.modifiedVertices, 0, 'limb second call must be idempotent')
    const skirt2 = repairRoleSkirt('gemini', av)
    assert.equal(skirt2.modifiedVertices, 0, 'skirt second call must be idempotent')
    assert.equal(skirt2.reason, 'already-repaired')

    // Reports must be JSON-serializable for the debug state API.
    const round = JSON.parse(JSON.stringify({ limb, skirt }))
    assert.equal(round.limb.applied, true)
    assert.equal(round.skirt.ok, true)
  } finally {
    disposeAvatar(av)
  }
})

test('doubao: both role repairs are untouched no-ops', async () => {
  const av = await loadAvatar('10_豆包_V2.vrm')
  try {
    const before = snapshot(av)
    const limb = repairRoleLimb('doubao', av)
    poseDesk(av)
    const skirt = repairRoleSkirt('doubao', av)
    assert.equal(limb.ok, true)
    assert.equal(limb.skipped, true)
    assert.equal(skirt.ok, true)
    assert.equal(skirt.skipped, true)
    for (const s of before) {
      const g = s.mesh.geometry
      const si = g.attributes.skinIndex, sw = g.attributes.skinWeight
      for (let i = 0; i < s.si.length; i++) {
        assert.equal(si.array[i], s.si[i])
        assert.equal(sw.array[i], s.sw[i])
      }
    }
  } finally {
    disposeAvatar(av)
  }
})
