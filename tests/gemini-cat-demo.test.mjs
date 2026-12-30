import assert from 'node:assert/strict'
import test from 'node:test'
const { createGeminiCatDemo, GEMINI_CAT_CHARACTER } = await import('../src/gemini-cat-demo.ts')

test('Gemini 猫猫 demo uses the checked-in VRM identity', () => {
  const demo = createGeminiCatDemo()
  assert.equal(demo.character.id, 'gemini-cat')
  assert.equal(demo.character.name, 'Gemini 猫猫')
  assert.match(demo.character.modelPath, /04_Gemini_V2\.vrm$/)
  assert.equal(demo.snapshot().state, 'idle')
})

test('script advances through office states and maps interactions', () => {
  const demo = createGeminiCatDemo()
  demo.update(1800)
  assert.equal(demo.snapshot().state, 'thinking')
  demo.update(1400)
  assert.equal(demo.snapshot().state, 'working')
  assert.equal(demo.snapshot().directive.target, 'keyboard')
  demo.update(4200)
  assert.equal(demo.snapshot().state, 'searching')
  assert.equal(demo.snapshot().directive.target, 'screen')
})

test('navigation path is available for a collaboration handoff', () => {
  const demo = createGeminiCatDemo()
  demo.send('collaborate')
  const snapshot = demo.snapshot()
  assert.equal(snapshot.state, 'collaborating')
  assert.equal(snapshot.directive.action, 'walking')
  assert.ok(snapshot.path?.complete)
  assert.ok((snapshot.path?.points.length ?? 0) > 1)
})

assert.equal(GEMINI_CAT_CHARACTER.id, 'gemini-cat')
