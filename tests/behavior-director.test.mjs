import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createBehaviorDirector,
  mapBehaviorState,
  resolveInteractionTarget,
} from '../src/behavior-director.ts'

test('maps the existing type mode to keyboard typing', () => {
  const directive = mapBehaviorState({ mode: 'type' })
  assert.equal(directive.action, 'typing')
  assert.equal(directive.actionTag, 'typing')
  assert.equal(directive.target, 'keyboard')
  assert.equal(directive.animation.clip, 'typing')
  assert.equal(directive.animation.loop, 'repeat')
})

test('normalises common interaction target names', () => {
  assert.equal(resolveInteractionTarget({ target: 'monitor' }), 'screen')
  assert.equal(resolveInteractionTarget({ targetKind: 'water' }), 'water-dispenser')
  assert.equal(resolveInteractionTarget({ interaction: { kind: 'lounge' } }), 'rest-area')
  assert.equal(resolveInteractionTarget({ target: 'workstation' }), 'other-workstation')
  assert.equal(resolveInteractionTarget({ target: { kind: 'monitor' } }), 'screen')
})

test('maps non-desk activities to renderable actions and targets', () => {
  const drink = mapBehaviorState({ mode: 'drink', target: 'dispenser' })
  assert.equal(drink.action, 'drinking')
  assert.equal(drink.target, 'water-dispenser')

  const passing = mapBehaviorState({ mode: 'walk', target: 'dispenser' })
  assert.equal(passing.action, 'walking')
  assert.equal(passing.target, 'water-dispenser')

  const rest = mapBehaviorState({ action: 'resting' })
  assert.equal(rest.action, 'resting')
  assert.equal(rest.target, 'rest-area')

  const visit = mapBehaviorState({ target: 'other-workstation', otherStationId: 4 })
  assert.equal(visit.action, 'visiting-workstation')
  assert.equal(visit.stationId, 4)
  assert.equal(visit.targetInfo.stationId, 4)
})

test('emits transition events once per boundary', () => {
  const director = createBehaviorDirector()
  const first = director.update({ mode: 'sit' }, 1)
  assert.deepEqual(first.events.map(event => event.type), ['action-start'])

  const second = director.update({ mode: 'type', interacting: true }, 2)
  assert.deepEqual(second.events.map(event => event.type), [
    'action-end', 'action-start', 'action-change', 'target-enter', 'interaction-start',
  ])
  assert.deepEqual(second.events.every(event => event.time === 2), true)

  const third = director.update({ mode: 'type', interacting: true }, 3)
  assert.deepEqual(third.events, [])

  const fourth = director.update({ mode: 'sit', interacting: false, event: 'interact' }, 4)
  assert.deepEqual(fourth.events.map(event => event.type), [
    'action-end', 'action-start', 'action-change', 'target-leave', 'interaction-end', 'interact',
  ])
})

test('notifies subscribers and supports reset', () => {
  const director = createBehaviorDirector()
  const seen = []
  const unsubscribe = director.subscribe(event => seen.push(event.type))
  director.update({ action: 'drinking' })
  assert.deepEqual(seen, ['action-start', 'target-enter', 'interaction-start'])
  unsubscribe()
  director.reset()
  assert.equal(director.current, null)
})
