import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { repairGeminiBody } from '../src/gemini-body-repair.ts'

function makeChinRig() {
  const root = new T.Group()
  const bones = [new T.Bone(), new T.Bone(), new T.Bone()]
  bones[0].name = 'mixamorigSpine1'
  bones[1].name = 'mixamorigHead'
  bones[2].name = 'mixamorigNeck'
  bones.forEach(b => root.add(b))

  const pts = [
    // chin shell bottom center (y ~0.314, x 0, z front 0.04) -> strong field
    [0, 0.314, 0.04],
    [0.005, 0.313, 0.038],
    [-0.005, 0.3125, 0.039],
    // far cheek/forehead (y ~0.38, far outside y1) -> untouched
    [0, 0.2, 0.04],
    [0.04, 0.21, 0.03],
    // side far lateral (|x| = 0.1 > x1=0.06) -> outside field -> untouched
    [0.1, 0.312, 0.04],
  ]
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pts.flat(), 3))
  // skin slots: 0 = spine1 (0.3), 2 = neck (0.15), 1 = head (0.55)
  geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Array(pts.length).fill([0, 2, 1, 0]).flat(), 4))
  const w = []
  for (let i = 0; i < pts.length; i++) w.push(0.3, 0.15, 0.55, 0)
  geo.setAttribute('skinWeight', new T.Float32BufferAttribute(w, 4))
  const mesh = new T.SkinnedMesh(geo, new T.MeshBasicMaterial())
  mesh.name = 'tripo_test'
  mesh.skeleton = new T.Skeleton(bones)
  root.add(mesh)
  return { root, mesh }
}

test('repairGeminiBody normalizes chin non-head weights, leaves outside vertices untouched and is idempotent', () => {
  const { root, mesh } = makeChinRig()
  const posBefore = new Float32Array(mesh.geometry.attributes.position.array)

  const r1 = repairGeminiBody('gemini', root)
  assert.equal(r1.ok, true)
  assert.equal(r1.applied, true)
  assert.ok(r1.modifiedVertices >= 3 && r1.modifiedVertices <= 4, `modified chin vertices only, got ${r1.modifiedVertices}`)

  const posAfter = mesh.geometry.attributes.position.array
  assert.deepEqual(Array.from(posAfter), Array.from(posBefore), 'POSITION completely untouched')

  const sw = mesh.geometry.attributes.skinWeight
  const si = mesh.geometry.attributes.skinIndex
  for (let v = 0; v < 3; v++) {
    let h = 0, sum = 0
    for (let k = 0; k < 4; k++) {
      if (si.getComponent(v, k) === 1) h += sw.getComponent(v, k)
      sum += sw.getComponent(v, k)
    }
    assert.ok(h > 0.9, `chin vertex ${v} mostly bound to Head (h=${h})`)
    assert.ok(Math.abs(sum - 1) < 1e-4, `weights normalized (sum=${sum})`)
  }
  // Outside vertices (3,4,5) unchanged
  for (let v = 3; v < 6; v++) {
    assert.ok(Math.abs(sw.getComponent(v, 2) - 0.55) < 1e-6)
    assert.ok(Math.abs(sw.getComponent(v, 0) - 0.3) < 1e-6)
  }

  // Same root second call skipped via WeakMap
  const r2 = repairGeminiBody('gemini', root)
  assert.equal(r2.skipped, true)
  assert.equal(r2.modifiedVertices, 0)

  // Non-gemini role skipped
  const { root: root2 } = makeChinRig()
  const rg = repairGeminiBody('gpt', root2)
  assert.equal(rg.skipped, true)
  assert.equal(rg.reason, 'non-gemini-role')
})

test('repairGeminiBody is a fixed point on a brand-new root carrying already-repaired weights', () => {
  const a = makeChinRig()
  repairGeminiBody('gemini', a.root)
  const b = makeChinRig()
  b.mesh.geometry.attributes.skinIndex.array.set(a.mesh.geometry.attributes.skinIndex.array)
  b.mesh.geometry.attributes.skinWeight.array.set(a.mesh.geometry.attributes.skinWeight.array)
  const r = repairGeminiBody('gemini', b.root)
  assert.equal(r.modifiedVertices, 0, `expected 0 modified on fresh root with repaired weights, got ${r.modifiedVertices}`)
})
