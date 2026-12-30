import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { batchFurniture } from '../src/batch.ts'

test('batchFurniture reports conversions and preserves guarded meshes', () => {
  const scene = new T.Scene()
  const geometry = new T.BoxGeometry(1, 1, 1)
  const material = new T.MeshBasicMaterial({ color: 0xffffff })
  for (let i = 0; i < 3; i++) {
    const mesh = new T.Mesh(geometry, material)
    mesh.position.x = i
    scene.add(mesh)
  }
  const transparent = new T.Mesh(geometry, new T.MeshBasicMaterial({ transparent: true, opacity: 0.5 }))
  scene.add(transparent)
  const hidden = new T.Mesh(geometry, material)
  hidden.visible = false
  scene.add(hidden)
  const protectedRoot = new T.Group()
  protectedRoot.userData.noBatch = true
  protectedRoot.add(new T.Mesh(geometry, material))
  scene.add(protectedRoot)

  const report = batchFurniture(scene)

  assert.equal(report.meshCount, 6)
  assert.equal(report.eligibleMeshCount, 3)
  assert.equal(report.batchedGroupCount, 1)
  assert.equal(report.batchedMeshCount, 3)
  assert.equal(report.unbatchedMeshCount, 0)
  assert.equal(report.skipped.transparent, 1)
  assert.equal(report.skipped.invisible, 1)
  assert.equal(report.skipped['no-batch'], 1)
  assert.equal(scene.children.filter(node => node instanceof T.InstancedMesh).length, 1)
})

test('batchFurniture leaves small groups in place and reports them', () => {
  const scene = new T.Scene()
  const geometry = new T.BoxGeometry(1, 1, 1)
  const material = new T.MeshBasicMaterial()
  const first = new T.Mesh(geometry, material)
  const second = new T.Mesh(geometry, material)
  scene.add(first, second)

  const report = batchFurniture(scene)

  assert.equal(report.groupCount, 1)
  assert.equal(report.batchedGroupCount, 0)
  assert.equal(report.batchedMeshCount, 0)
  assert.equal(report.unbatchedMeshCount, 2)
  assert.equal(scene.children.filter(node => node instanceof T.Mesh).length, 2)
  assert.equal(report.groups[0].batched, false)
})

test('batchFurniture classifies every structural skip guard', () => {
  const scene = new T.Scene()
  const geometry = new T.BoxGeometry(1, 1, 1)
  scene.add(new T.InstancedMesh(geometry, new T.MeshBasicMaterial(), 1))
  scene.add(new T.SkinnedMesh(geometry, new T.MeshBasicMaterial()))
  scene.add(new T.Mesh(geometry, [new T.MeshBasicMaterial(), new T.MeshBasicMaterial()]))

  const report = batchFurniture(scene)

  assert.equal(report.meshCount, 3)
  assert.equal(report.eligibleMeshCount, 0)
  assert.equal(report.skipped.instanced, 1)
  assert.equal(report.skipped.skinned, 1)
  assert.equal(report.skipped['array-material'], 1)
})
