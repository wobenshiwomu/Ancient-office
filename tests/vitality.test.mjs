import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CLIP_MAP, SEATED_OVERLAY_ROLES, sampleClipPose, sampleTrackInto, wrapClipTime, overlayEnvelope,
} from '../src/vitality/motion.ts'
import { VitalityDirector } from '../src/vitality/director.ts'
import { createOfficeNavigation } from '../src/navigation.ts'
import * as T from 'three'

function makeTestWorld() {
  // Simulated office room with furniture obstacles and a partition forcing detours
  const obstacles = [
    // desk row 1 (in front of seat)
    { minX: -3.6, maxX: 0.4, minZ: 2.4, maxZ: 3.4 },
    // chair box at seat (-1.6, 0) -> keep behind-chair stand point (-1.6, -1.05) clear
    { minX: -1.88, maxX: -1.32, minZ: -0.28, maxZ: 0.28 },
    // partition wall partially separating north and south requiring detour around right end
    { minX: -6.5, maxX: 0.2, minZ: 5.0, maxZ: 5.5 },
    // lounge sofa cluster
    { minX: 5.5, maxX: 6.6, minZ: 4.0, maxZ: 4.8 },
  ]
  const bounds = { minX: -6.8, maxX: 8.0, minZ: -5.0, maxZ: 8.2 }
  const nav = createOfficeNavigation({
    bounds,
    cellSize: 0.25,
    obstacles: obstacles.map(o => ({ ...o, clearance: 0.05 })),
  })
  const isWalkable = (x, z) => {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return false
    const r = 0.24
    return !obstacles.some(o => {
      const dx = x - Math.max(o.minX, Math.min(x, o.maxX))
      const dz = z - Math.max(o.minZ, Math.min(z, o.maxZ))
      return dx * dx + dz * dz < r * r
    })
  }
  const seatAnchor = { x: -1.6, z: 0 }
  const seatForward = { x: 0, z: 1 }
  const standPoint = { x: -1.6, z: -1.05 }
  const destinations = [
    {
      id: 'lounge', label: '休息区',
      position: { x: 4.5, z: 6.6 },
      faceYaw: Math.PI * 0.85,
      activities: [
        { clipId: 'stretch', duration: 3.5 },
        { clipId: 'thinkLook', duration: 2.5 },
      ],
    },
    {
      id: 'window', label: '窗边走廊',
      position: { x: -5.6, z: -2.5 },
      faceYaw: -Math.PI * 0.5,
      activities: [{ clipId: 'thinkLook', duration: 3.0 }],
    },
    {
      id: 'blocked', label: '封闭死角',
      position: { x: 7.6, z: 7.9 },
      faceYaw: 0,
      activities: [{ clipId: 'idle', duration: 2 }],
    },
  ]
  // Box the 'blocked' destination in walls so findPath cannot reach it
  obstacles.push(
    { minX: 6.8, maxX: 7.0, minZ: 6.8, maxZ: 8.3 },
    { minX: 7.4, maxX: 8.2, minZ: 6.8, maxZ: 7.0 },
    { minX: 6.8, maxX: 8.2, minZ: 6.7, maxZ: 6.9 },
  )
  nav.setObstacles([...obstacles].map(o => ({ ...o, clearance: 0.05 })))

  return { nav, isWalkable, seatAnchor, seatForward, standPoint, destinations, obstacles }
}

function makeDirector(extra = {}) {
  const w = makeTestWorld()
  const d = new VitalityDirector({
    navigation: w.nav,
    seatAnchor: w.seatAnchor,
    seatForward: w.seatForward,
    standPoint: w.standPoint,
    destinations: w.destinations,
    isWalkable: w.isWalkable,
    seed: 42,
    walkSpeed: 0.9,
    ...extra,
  })
  return { d, w }
}

test('baked motion clips are valid, unit-length, hemisphere-continuous and finite', () => {
  const expected = ['idle', 'walk', 'raiseHand', 'thinkLook', 'headTilt', 'nod', 'stretch', 'cheer', 'pump']
  for (const id of expected) {
    const c = CLIP_MAP[id]
    assert.ok(c, `missing baked clip ${id}`)
    assert.ok(c.duration > 0.2, `${id} duration too short`)
    assert.ok(c.license && c.credit && c.source, `${id} license/provenance metadata required`)
    const roles = Object.keys(c.tracks)
    assert.ok(roles.length >= 10, `${id} has too few bone tracks: ${roles.length}`)
    for (const role of roles) {
      const tr = c.tracks[role]
      assert.equal(tr.v.length, tr.t.length * 4, `${id}.${role} value/time length mismatch`)
      for (let i = 0; i < tr.t.length; i++) {
        if (i > 0) assert.ok(tr.t[i] >= tr.t[i - 1], `${id}.${role} times not monotonic`)
        const k = i * 4
        const len = Math.hypot(tr.v[k], tr.v[k + 1], tr.v[k + 2], tr.v[k + 3])
        assert.ok(Math.abs(len - 1) < 0.002, `${id}.${role} quat not unit (${len})`)
        if (i > 0) {
          const dot = tr.v[k] * tr.v[k - 4] + tr.v[k + 1] * tr.v[k - 3] + tr.v[k + 2] * tr.v[k - 2] + tr.v[k + 3] * tr.v[k - 1]
          assert.ok(dot >= -1e-4, `${id}.${role} adjacent quats flip hemisphere`)
        }
      }
    }
  }
})

test('manual sampler matches endpoints and overlay filter excludes hips/legs/spine', () => {
  const q = new T.Quaternion()
  const w = CLIP_MAP.walk
  const tr = w.tracks[Object.keys(w.tracks)[0]]
  sampleTrackInto(tr, 0, q)
  assert.ok(Math.abs(q.x - tr.v[0]) < 1e-3)
  sampleTrackInto(tr, tr.t[tr.t.length - 1], q)
  assert.ok(Math.abs(q.w - tr.v[tr.v.length - 1]) < 1e-3)
  assert.ok(wrapClipTime(w, w.duration * 2 + 0.25) < w.duration)
  assert.equal(wrapClipTime(CLIP_MAP.nod, 999), CLIP_MAP.nod.duration)

  assert.ok(!SEATED_OVERLAY_ROLES.has('hips'))
  assert.ok(!SEATED_OVERLAY_ROLES.has('leftUpperLeg'))
  assert.ok(!SEATED_OVERLAY_ROLES.has('rightLowerLeg'))
  assert.ok(!SEATED_OVERLAY_ROLES.has('leftFoot'))
  assert.ok(!SEATED_OVERLAY_ROLES.has('spine'))

  const map = new Map()
  sampleClipPose(CLIP_MAP.raiseHand, 1.5, map, SEATED_OVERLAY_ROLES)
  assert.ok(map.has('rightUpperArm'))
  assert.ok(!map.has('hips'))
  assert.ok(!map.has('leftUpperLeg'))

  assert.equal(overlayEnvelope(0, 4, 0.4, 0.5), 0)
  assert.equal(overlayEnvelope(4, 4, 0.4, 0.5), 0)
  assert.ok(overlayEnvelope(2, 4, 0.4, 0.5) > 0.99)
})

test('default state stays at desk typing indefinitely when autoVitality is off', () => {
  const { d } = makeDirector()
  assert.equal(d.getSnapshot().mode, 'type')
  assert.equal(d.getSnapshot().atDesk, true)
  assert.equal(d.getSnapshot().standWeight, 0)
  for (let i = 0; i < 2400; i++) d.step(0.1) // 240 simulated seconds
  const s = d.getSnapshot()
  assert.equal(s.mode, 'type')
  assert.equal(s.atDesk, true)
  assert.equal(s.standWeight, 0)
  assert.equal(s.deskOverlay, null)
})

test('A* stroll around obstacles goes out, performs activities and returns to exact seat cleanly', () => {
  const { d, w } = makeDirector()
  assert.ok(d.triggerStroll('lounge'), 'stroll to lounge should plan a complete route')

  const seenModes = new Set()
  let maxStepJump = 0
  let prevPos = d.getSnapshot().pos
  let walkSteps = 0
  let collisions = 0

  for (let i = 0; i < 8000; i++) {
    const s = d.step(0.05)
    seenModes.add(s.mode)
    if (s.mode === 'walk-out' || s.mode === 'walk-back') {
      walkSteps++
      if (!w.isWalkable(s.pos.x, s.pos.z)) collisions++
      const jump = Math.hypot(s.pos.x - prevPos.x, s.pos.z - prevPos.z)
      if (jump > maxStepJump) maxStepJump = jump
    }
    prevPos = s.pos
    if (i > 20 && s.mode === 'type' && seenModes.has('sit-down')) break
  }

  for (const m of ['rise', 'walk-out', 'activity', 'walk-back', 'sit-down', 'type']) {
    assert.ok(seenModes.has(m), `expected to visit state ${m}, saw ${[...seenModes].join(',')}`)
  }
  assert.ok(walkSteps > 50, 'walked along path steps')
  assert.equal(collisions, 0, `zero obstacle collisions on walked path, got ${collisions}`)
  assert.ok(maxStepJump < 0.12, `no teleport jumps during walking, max step=${maxStepJump.toFixed(4)}m`)

  const end = d.getSnapshot()
  assert.equal(end.mode, 'type')
  assert.equal(end.atDesk, true)
  assert.equal(end.standWeight, 0)
  assert.ok(Math.abs(end.yaw - d.seatYaw) < 1e-3, 'heading restored to seat yaw')
})

test('blocked destination is rejected without leaving the seat', () => {
  const { d } = makeDirector()
  const ok = d.triggerStroll('blocked')
  assert.equal(ok, false)
  for (let i = 0; i < 100; i++) d.step(0.05)
  assert.equal(d.getSnapshot().mode, 'type')
  assert.equal(d.getSnapshot().atDesk, true)
})

test('seated think and raise-hand overlays play and return to typing automatically', () => {
  const { d } = makeDirector()
  d.triggerThink()
  assert.equal(d.getSnapshot().mode, 'desk-think')
  let peakOverlay = 0
  for (let i = 0; i < 120; i++) {
    const s = d.step(0.05)
    if (s.deskOverlay) peakOverlay = Math.max(peakOverlay, s.deskOverlay.weight)
  }
  assert.ok(peakOverlay > 0.8, `thinking overlay peaked at ${peakOverlay}`)
  assert.equal(d.getSnapshot().mode, 'type')

  d.triggerRaiseHand()
  assert.equal(d.getSnapshot().mode, 'desk-raise')
  assert.equal(d.getSnapshot().deskOverlay?.clipId, 'raiseHand')
  let sawWaveOrHold = false
  for (let i = 0; i < 120; i++) {
    const s = d.step(0.05)
    if (s.deskOverlay && s.deskOverlay.time > 1.2 && s.deskOverlay.weight > 0.8) sawWaveOrHold = true
  }
  assert.ok(sawWaveOrHold)
  assert.equal(d.getSnapshot().mode, 'type')
  assert.equal(d.getSnapshot().deskOverlay, null)
})

test('manual wave while walking pauses path, waves in place and resumes journey', () => {
  const { d } = makeDirector()
  assert.ok(d.triggerStroll('window'))
  // Advance into walking
  for (let i = 0; i < 200; i++) {
    const s = d.step(0.05)
    if (s.mode === 'walk-out') break
  }
  assert.equal(d.getSnapshot().mode, 'walk-out')
  d.triggerWave()
  const startPos = { ...d.getSnapshot().pos }
  let movedWhileManual = 0
  let sawManualPose = false
  // Manual wave lasts 4.6s -> first 4.0s (80 steps) must be stationary in place
  for (let i = 0; i < 80; i++) {
    const s = d.step(0.05)
    movedWhileManual = Math.max(movedWhileManual, Math.hypot(s.pos.x - startPos.x, s.pos.z - startPos.z))
    if (s.standClipId === 'raiseHand' && s.standWeight === 1) sawManualPose = true
  }
  assert.ok(sawManualPose, 'manual standing wave clip played')
  assert.ok(movedWhileManual < 1e-6, `character stayed still during manual wave, moved ${movedWhileManual}`)
  // Now let manual finish -> should resume walk-out and move again
  const beforeResume = { ...d.getSnapshot().pos }
  for (let i = 0; i < 40; i++) d.step(0.05)
  assert.equal(d.getSnapshot().mode, 'walk-out', 'resumed walk-out after manual wave')
  const sAfter = d.getSnapshot().pos
  assert.ok(Math.hypot(sAfter.x - beforeResume.x, sAfter.z - beforeResume.z) > 0.1, 'moved forward along path after wave finished')

  // Now returnToDesk from mid-walk
  d.returnToDesk('type')
  let backModes = new Set()
  for (let i = 0; i < 6000; i++) {
    const s = d.step(0.05)
    backModes.add(s.mode)
    if (s.mode === 'type' && i > 30) break
  }
  assert.ok(backModes.has('walk-back') || backModes.has('sit-down'), `return path entered, saw ${[...backModes].join(',')}`)
  assert.equal(d.getSnapshot().mode, 'type')
  assert.equal(d.getSnapshot().atDesk, true)
})

test('autoVitality autonomously thinks, strolls and returns; disabling stops further strolls', () => {
  const { d } = makeDirector({ autoVitality: true })
  let sawStroll = false, sawDeskAction = false, returnedCount = 0
  for (let i = 0; i < 16000; i++) {
    const s = d.step(0.05)
    if (s.mode === 'walk-out' || s.mode === 'activity') sawStroll = true
    if (s.mode === 'desk-think' || s.mode === 'desk-raise') sawDeskAction = true
    if (s.mode === 'type' && (sawStroll || sawDeskAction)) returnedCount++
    if (sawStroll && returnedCount > 200) break
  }
  assert.ok(sawStroll || sawDeskAction, 'auto vitality triggered at least one autonomous action within budget')
  assert.equal(d.getSnapshot().mode, 'type')

  d.setAutoVitality(false)
  d.returnToDesk('type')
  for (let i = 0; i < 6000; i++) d.step(0.1)
  assert.equal(d.getSnapshot().mode, 'type', 'after disabling autoVitality stays at desk')
  assert.equal(d.getSnapshot().atDesk, true)
})

test('same seed and inputs produce identical trajectories (deterministic replay)', () => {
  const a = makeDirector({ autoVitality: true }).d
  const b = makeDirector({ autoVitality: true }).d
  let maxDiff = 0
  for (let i = 0; i < 6000; i++) {
    const sa = a.step(0.05), sb = b.step(0.05)
    assert.equal(sa.mode, sb.mode)
    maxDiff = Math.max(maxDiff, Math.hypot(sa.pos.x - sb.pos.x, sa.pos.z - sb.pos.z))
  }
  assert.ok(maxDiff < 1e-12, `max trajectory divergence ${maxDiff}`)
})

test('planRoute preserves intermediate corner waypoints in narrow L-corridor', () => {
  // L-shaped corridor: walls force route through corner around wall tip (x=0, z=2)
  const obstacles = [
    { minX: -4.0, maxX: 0.0, minZ: -0.5, maxZ: 2.0 }, // big block to the left-center
    { minX: -4.2, maxX: -4.0, minZ: -4.0, maxZ: 5.0 },
  ]
  const bounds = { minX: -4.0, maxX: 5.0, minZ: -3.5, maxZ: 5.0 }
  const nav = createOfficeNavigation({
    bounds, cellSize: 0.25,
    obstacles: obstacles.map(o => ({ ...o, clearance: 0.05 })),
  })
  const isWalkable = (x, z) => {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return false
    return !obstacles.some(o => {
      const dx = x - Math.max(o.minX, Math.min(x, o.maxX))
      const dz = z - Math.max(o.minZ, Math.min(z, o.maxZ))
      return dx*dx + dz*dz < 0.24*0.24
    })
  }
  // Start left of block at (-2.0, -2.0), destination above-right at (2.0, 3.5) -> must go around right edge x=0
  const dests = [{ id: 'top', label: '上方', position: { x: 2.0, z: 3.5 }, faceYaw: 0, activities: [{ clipId: 'idle', duration: 2 }] }]
  // Custom director starting near (-2, -2): put seatAnchor & standPoint at (-2, -2.2) & (-2, -2)
  const d = new VitalityDirector({
    navigation: nav, seatAnchor: { x: -2.0, z: -2.2 }, seatForward: { x: 1, z: 0 },
    standPoint: { x: -2.0, z: -2.0 }, destinations: dests, isWalkable, walkSpeed: 1.2, seed: 7,
  })
  assert.ok(isWalkable(-2.0, -2.0))
  assert.ok(isWalkable(2.0, 3.5))
  assert.ok(d.triggerStroll('top'), 'L-shaped corridor route should be accepted with corners preserved')
  let sawWalkOut = false
  for (let i = 0; i < 6000; i++) {
    const s = d.step(0.05)
    if (s.mode === 'walk-out') {
      sawWalkOut = true
      assert.ok(isWalkable(s.pos.x, s.pos.z), `walk pos (${s.pos.x.toFixed(2)},${s.pos.z.toFixed(2)}) must be walkable`)
    }
    if (s.mode === 'activity' || s.mode === 'walk-back') break
  }
  assert.ok(sawWalkOut, 'reached walk-out and traversed corridor')
})
