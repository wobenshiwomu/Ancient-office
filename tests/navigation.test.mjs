import assert from 'node:assert/strict'
import test from 'node:test'
import { OfficeNavigation } from '../src/navigation.ts'

const nodes = [
  { id: 'desk-alpha', label: 'Alpha workstation', kind: 'workstation', position: { x: 1, z: 1 } },
  { id: 'break-room', label: 'Break area', kind: 'break-area', position: { x: 9, z: 1 } },
  { id: 'meeting-room', label: 'Meeting area', kind: 'meeting-area', position: { x: 9, z: 9 } },
]

function planner(overrides = {}) {
  return new OfficeNavigation({
    bounds: { minX: 0, maxX: 10, minZ: 0, maxZ: 10 },
    cellSize: 1,
    nodes,
    ...overrides,
  })
}

test('finds a named workstation route around an obstacle and smooths grid corners', () => {
  const navigation = planner({
    obstacles: [{ minX: 4, maxX: 6, minZ: 0, maxZ: 6 }],
  })
  const path = navigation.findPath('desk-alpha', 'meeting-room')
  assert.equal(path.complete, true)
  assert.deepEqual(path.nodeIds, ['desk-alpha', 'meeting-room'])
  assert.equal(path.points[0].x, 1)
  assert.equal(path.points.at(-1).z, 9)
  assert.ok(path.points.some(point => point.z > 6), 'route should go around the obstacle')
  assert.ok(path.points.length < 12, 'line-of-sight smoothing should remove redundant grid points')
  assert.ok(path.distance > 0)
})

test('supports collaboration travel to another AI workstation while ignoring the caller', () => {
  const navigation = planner({
    nodes: [
      ...nodes,
      { id: 'desk-beta', label: 'Beta workstation', kind: 'workstation', position: { x: 9, z: 1 } },
    ],
    occupants: [{ id: 'agent-gpt', position: { x: 1, z: 1 }, radius: 0.4 }],
  })
  const path = navigation.pathToWorkstation('agent-gpt', 'desk-beta')
  assert.equal(path.complete, true)
  assert.equal(path.nodeIds.at(-1), 'desk-beta')
})

test('avoids active occupants and temporary reservations', () => {
  const navigation = planner({ occupants: [{ id: 'coworker', position: { x: 5, z: 5 }, radius: 1 }] })
  const direct = navigation.findPath({ x: 1, z: 5 }, { x: 9, z: 5 })
  assert.equal(direct.complete, true)
  assert.ok(direct.points.some(point => Math.abs(point.z - 5) > 0.5), 'route should detour around coworker')

  navigation.reserve('reserved-chair', { x: 5, z: 2 }, 1)
  const reserved = navigation.findPath({ x: 1, z: 2 }, { x: 9, z: 2 })
  assert.equal(reserved.complete, true)
  assert.ok(reserved.points.some(point => Math.abs(point.z - 2) > 0.5), 'route should avoid reservation')
  navigation.release('reserved-chair')
})

test('accepts an external occupancy provider for live agent positions', () => {
  const navigation = planner({
    occupancy: point => point.x > 4 && point.x < 6 && Math.abs(point.z - 5) < 1,
  })
  const path = navigation.findPath({ x: 1, z: 5 }, { x: 9, z: 5 })
  assert.equal(path.complete, true)
  assert.ok(path.points.some(point => Math.abs(point.z - 5) > 0.5), 'route should detour around provider occupancy')
})

test('reports a no-route result when the floor is sealed', () => {
  const navigation = planner({
    obstacles: [{ minX: 4, maxX: 6, minZ: 0, maxZ: 10 }],
  })
  const path = navigation.findPath({ x: 1, z: 5 }, { x: 9, z: 5 })
  assert.equal(path.complete, false)
  assert.equal(path.reason, 'no-route')
})
