import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { tuneOfficeShadowCasters, AdaptivePixelRatio } from '../src/render-perf.ts'

test('tuneOfficeShadowCasters removes sub-pixel details, rugs and glass but keeps chair/table and character', () => {
  const scene = new T.Scene()
  const mkBox = (w, h, d, x, y, z, cast = true) => {
    const m = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshStandardMaterial())
    m.position.set(x, y, z)
    m.castShadow = cast
    scene.add(m)
    return m
  }
  const chair = mkBox(0.5, 0.5, 0.5, -1, 0.25, 0, true)
  const keyCap = mkBox(0.018, 0.012, 0.018, 0, 0.8, 0, true)
  const rug = mkBox(3.5, 0.015, 3.0, 0, 0.01, 0, true)
  const glass = mkBox(2.0, 2.5, 0.08, 3, 1.2, 0, true)
  glass.material.transparent = true
  // Character mesh with SkinnedMesh flag simulated via regular Mesh marked isCharacter skip? We keep normal box sized >6cm
  const body = mkBox(0.4, 1.0, 0.25, -4, 0.5, 0, true)
  const light = new T.DirectionalLight()
  light.castShadow = true
  light.shadow.mapSize.set(2048, 2048)
  scene.add(light)

  const rep = tuneOfficeShadowCasters(scene, 1536)
  assert.equal(chair.castShadow, true, 'chair keeps casting shadow')
  assert.equal(body.castShadow, true, 'character-sized body keeps casting shadow')
  assert.equal(keyCap.castShadow, false, 'key cap micro-caster disabled')
  assert.equal(rug.castShadow, false, 'flat floor rug disabled')
  assert.equal(glass.castShadow, false, 'transparent glass disabled')
  assert.equal(rep.mapSizeAfter, 1536)
  assert.equal(rep.mapSizeBefore, 2048)
  assert.ok(rep.removedCasters >= 3 && rep.castersBefore === 5, `report counts consistent: ${JSON.stringify(rep)}`)
})

test('AdaptivePixelRatio scales down on sustained slow frames and recovers on fast ones; disabled on software', () => {
  const applied = []
  const ap = new AdaptivePixelRatio({
    software: false, maxRatio: 1.6, minRatio: 1.1,
    onApply: r => applied.push(r),
  })
  assert.equal(ap.ratio, 1.6)
  // Feed slow 30ms frames for 10 seconds -> must step down
  for (let i = 0; i < 400; i++) ap.sample(30, 0.03)
  assert.ok(ap.ratio < 1.6, `scaled down under load (ratio ${ap.ratio})`)
  assert.ok(ap.ratio >= 1.1 - 1e-6, `never drops below minRatio (ratio ${ap.ratio})`)
  assert.ok(applied.length > 0)

  // Feed fast 11ms frames for 15 seconds -> must recover back up toward 1.6
  for (let i = 0; i < 1500; i++) ap.sample(11, 0.011)
  assert.ok(ap.ratio > 1.5, `recovered toward max ratio (got ${ap.ratio})`)

  // Software mode never changes ratio (screenshot tests stay deterministic)
  let softApplied = 0
  const soft = new AdaptivePixelRatio({ software: true, maxRatio: 1.6, minRatio: 1.0, onApply: () => { softApplied++ } })
  for (let i = 0; i < 1000; i++) soft.sample(120, 0.12)
  assert.equal(softApplied, 0)
  assert.equal(soft.ratio, 1.6)
})
