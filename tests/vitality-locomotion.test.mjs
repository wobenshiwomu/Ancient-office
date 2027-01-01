import test from 'node:test'
import assert from 'node:assert/strict'
import { VitalityDirector, wrapPi } from '../src/vitality/director.ts'
import { createOfficeNavigation } from '../src/navigation.ts'

// Geometry matching the real office workstation 01 layout:
// seatAnchor (-5.022, 0.752), facing +Z toward desk at z=1.29..2.81;
// chair footprint x[-5.29,-4.75], z[0.47,0.99]; backrest z[0.47,0.60], height y[0.47,0.99].
function makeOfficeLikeWorld(extraOpts = {}) {
  const obstacles = [
    { minX: -5.29, maxX: -4.75, minZ: 0.47, maxZ: 0.99 },   // own chair
    { minX: -6.03, maxX: -2.87, minZ: 1.29, maxZ: 2.81 },    // own desk bench
    { minX: -4.15, maxX: -3.61, minZ: 3.11, maxZ: 3.63 },    // neighbor chair
    { minX: -6.03, maxX: -2.87, minZ: 3.29, maxZ: 4.81 },    // neighbor desk
    { minX: -8.85, maxX: -8.35, minZ: -2.6, maxZ: 2.3 },     // west cabinet
  ]
  const bounds = { minX: -9.2, maxX: 9.2, minZ: -8.6, maxZ: 8.4 }
  const nav = createOfficeNavigation({
    bounds,
    cellSize: 0.25,
    obstacles: obstacles.map(o => ({ ...o, clearance: 0.06 })),
  })
  const isWalkable = (x, z) => {
    if (x < -8.9 || x > 9.0 || z < -8.4 || z > 8.2) return false
    return !obstacles.some(o => {
      const dx = x - Math.max(o.minX, Math.min(x, o.maxX))
      const dz = z - Math.max(o.minZ, Math.min(z, o.maxZ))
      return dx * dx + dz * dz < 0.24 * 0.24
    })
  }
  const seatAnchor = { x: -5.022, z: 0.752 }
  const seatForward = { x: 0.018, z: 1 }
  const standPoint = { x: -5.04, z: -0.098 }
  const destinations = [
    { id: 'window', label: '窗边走廊', position: { x: -8.1, z: 2.4 }, faceYaw: -Math.PI / 2, activities: [{ clipId: 'thinkLook', duration: 2.5 }] },
    { id: 'lounge', label: '休息区', position: { x: 4.6, z: 4.8 }, faceYaw: Math.PI, activities: [{ clipId: 'stretch', duration: 3.0 }] },
    { id: 'meeting', label: '会议室', position: { x: 5.6, z: -2.5 }, faceYaw: 0, activities: [{ clipId: 'nod', duration: 2.0 }] },
  ]
  const d = new VitalityDirector({
    navigation: nav, seatAnchor, seatForward, standPoint, destinations,
    isWalkable, seed: 7, walkSpeed: 0.85, aisleOffset: 0.68,
    seatLateral: { x: seatForward.z, z: -seatForward.x },
    ...extraOpts,
  })
  return { d, isWalkable, seatAnchor }
}

function advanceUntil(d, pred, maxSec = 90, stepSec = 0.05) {
  const n = Math.ceil(maxSec / stepSec)
  for (let i = 0; i < n; i++) {
    const s = d.step(stepSec)
    if (pred(s)) return { ok: true, s, time: (i + 1) * stepSec }
  }
  return { ok: false, s: d.getSnapshot(), time: maxSec }
}

test('side-exit rise and lateral-approach sit-down never cross the chair backrest zone', () => {
  for (const destId of ['window', 'lounge', 'meeting']) {
    const { d } = makeOfficeLikeWorld()
    assert.ok(d.triggerStroll(destId), `stroll to ${destId} starts`)
    // Backrest band relative to seatAnchor (0.752 - 0.47 = 0.282 behind -> offset -0.282; front -0.152)
    // In local forward offset f relative to seatAnchor: backrest occupies f in [-0.282, -0.152], lateral |l| < 0.26.
    let backViolations = 0
    let maxTransYawRate = 0
    let prevYaw = d.getSnapshot().yaw
    const seen = new Set()
    for (let i = 0; i < 4000; i++) {
      const s = d.step(0.05)
      seen.add(s.mode)
      if (s.mode === 'rise' || s.mode === 'sit-down') {
        const relX = s.pos.x - (-5.022), relZ = s.pos.z - 0.752
        const fl = Math.hypot(0.018, 1)
        const fx = 0.018 / fl, fz = 1 / fl
        const f = relX * fx + relZ * fz
        const l = Math.abs(relX * fz - relZ * fx)
        // While overlapping backrest height/lateral region, root must stay in front of backrest band
        if (l < 0.25 && f < -0.155 && f > -0.32) backViolations++
        const yawRate = Math.abs(wrapPi(s.yaw - prevYaw)) / 0.05 * 180 / Math.PI
        maxTransYawRate = Math.max(maxTransYawRate, yawRate)
      }
      prevYaw = s.yaw
      if (i > 30 && s.mode === 'type') break
    }
    assert.ok(seen.has('walk-out') && seen.has('walk-back') && seen.has('sit-down') && d.mode === 'type', `${destId} completed full roundtrip, end mode=${d.mode}`)
    assert.equal(backViolations, 0, `${destId}: zero root entries into backrest band during rise/sit-down`)
    assert.ok(maxTransYawRate <= 200, `${destId}: transition turn rate bounded (${maxTransYawRate.toFixed(1)} deg/s, no violent spin)`)
  }
})

test('walkToPoint reaches arbitrary walkable floor point and lingers until commanded back', () => {
  const { d } = makeOfficeLikeWorld()
  const target = { x: -6.9, z: -3.8 }
  assert.ok(d.walkToPoint(target, { label: '自由点A', stay: true }), 'walkToPoint accepted')
  const arr = advanceUntil(d, s => s.mode === 'activity' && Math.hypot(s.pos.x - target.x, s.pos.z - target.z) < 0.15, 60)
  assert.ok(arr.ok, `reached clicked point vicinity, got ${JSON.stringify(arr.s.pos)}`)
  // Linger for 30 simulated seconds — must NOT auto-return to seat
  for (let i = 0; i < 600; i++) d.step(0.05)
  assert.equal(d.getSnapshot().mode, 'activity', 'lingers at custom point instead of walking back')
  assert.equal(d.atDesk, false)
  // Now command return
  d.returnToDesk('type')
  const back = advanceUntil(d, s => s.mode === 'type' && s.atDesk, 60)
  assert.ok(back.ok, 'returned to desk cleanly from linger state')
})

test('walkToPoint rejects unreachable targets atomically', () => {
  const { d } = makeOfficeLikeWorld()
  // Point deep inside desk box is not walkable
  assert.equal(d.walkToPoint({ x: -4.45, z: 2.05 }), false)
  assert.equal(d.getSnapshot().mode, 'type')
  assert.equal(d.atDesk, true)
  // NaN / out-of-bounds guarded
  assert.equal(d.walkToPoint({ x: NaN, z: 1 }), false)
})

test('retargeting and early-return interruptions never strand character in non-desk states', () => {
  // Case 1: cancel during rise
  {
    const { d } = makeOfficeLikeWorld()
    assert.ok(d.triggerStroll('window'))
    for (let i = 0; i < 10; i++) d.step(0.05) // 0.5s into rise
    d.returnToDesk('type')
    const r = advanceUntil(d, s => s.mode === 'type' && s.atDesk, 20)
    assert.ok(r.ok, `cancel during rise returns to seat, end=${r.s.mode}`)
  }
  // Case 2: cancel during sit-down
  {
    const { d } = makeOfficeLikeWorld()
    d.triggerStroll('window')
    advanceUntil(d, s => s.mode === 'sit-down', 60)
    for (let i = 0; i < 6; i++) d.step(0.05)
    d.returnToDesk('type')
    const r = advanceUntil(d, s => s.mode === 'type' && s.atDesk, 20)
    assert.ok(r.ok, `cancel during sit-down returns to seat, end=${r.s.mode}`)
  }
  // Case 3: walkToPoint redirect while walking to lounge, then redirect again mid-walk-back
  {
    const { d, isWalkable } = makeOfficeLikeWorld()
    d.triggerStroll('lounge')
    advanceUntil(d, s => s.mode === 'walk-out', 20)
    assert.ok(d.walkToPoint({ x: -6.5, z: -4.5 }), 'redirect mid-walk-out')
    const r1 = advanceUntil(d, s => s.mode === 'activity', 60)
    assert.ok(r1.ok, 'reached redirected point')
    assert.ok(d.walkToPoint({ x: -1.2, z: -6.0 }), 'redirect again while lingering')
    let collisions = 0
    for (let i = 0; i < 2000; i++) {
      const s = d.step(0.05)
      if (s.mode === 'walk-out' || s.mode === 'walk-back') {
        assert.ok(isWalkable(s.pos.x, s.pos.z), `redirected walk pos (${s.pos.x.toFixed(2)},${s.pos.z.toFixed(2)}) stays walkable`)
      }
      if (s.mode === 'activity' && Math.hypot(s.pos.x + 1.2, s.pos.z + 6.0) < 0.2) break
      if (i === 1999) collisions = 1
    }
    assert.equal(collisions, 0, 'second redirect reached destination')
  }
})

test('speed ramps smoothly with acceleration and bounded turn rates (no instant full-speed pop)', () => {
  const { d } = makeOfficeLikeWorld()
  d.triggerStroll('lounge')
  let inWalk = false
  let maxSpeed = 0
  const walkSpeeds = []
  let prevPos = { ...d.pos }
  for (let i = 0; i < 1200; i++) {
    const s = d.step(0.05)
    if (s.mode === 'walk-out') {
      inWalk = true
      walkSpeeds.push(s.speed)
      maxSpeed = Math.max(maxSpeed, s.speed)
    } else if (inWalk) break
    prevPos = s.pos
  }
  assert.ok(walkSpeeds.length > 10, 'collected walk-out speeds')
  // First walking sample after standing step should start below cruise speed (accelerating, not instant pop)
  const nonZero = walkSpeeds.filter(v => v > 0.01)
  assert.ok(nonZero[0] < 0.85, `speed ramps up from standstill (first nonzero ${nonZero[0].toFixed(2)} < 0.85)`)
  assert.ok(maxSpeed > 0.5 && maxSpeed <= 0.86, `cruises at configured walkSpeed (max ${maxSpeed.toFixed(3)})`)
  void prevPos
})

test('walkToPoint updates status text label immediately on trigger', () => {
  const { d } = makeOfficeLikeWorld()
  assert.ok(d.walkToPoint({ x: -6.9, z: -3.8 }, { label: '指定地点' }))
  assert.equal(d.getSnapshot().mode, 'rise')
  const r = advanceUntil(d, s => s.mode === 'walk-out', 10)
  assert.ok(r.ok && r.s.statusText.includes('指定地点'), `walk-out status mentions target label: ${r.s.statusText}`)
})


test('walkToPoint arrival stands straight and still with zero yaw sway and no 180-degree turn back', () => {
  const { d } = makeOfficeLikeWorld()
  const target = { x: -7.2, z: -3.6 }
  assert.ok(d.walkToPoint(target, { label: '测试点' }))
  // Track average heading during the last portion of walk-out before arriving
  let lastWalkYaws = []
  let arrivalYaw = null
  const seen = []
  for (let i = 0; i < 3000; i++) {
    const s = d.step(0.05)
    if (s.mode === 'walk-out') lastWalkYaws.push(s.yaw)
    if (s.mode === 'activity') { arrivalYaw = s.yaw; seen.push(s); break }
  }
  assert.ok(arrivalYaw !== null && seen.length === 1, 'entered standing state at destination')
  // Average last few walk-out headings (unwrap around arrivalYaw)
  const sample = lastWalkYaws.slice(-10)
  let meanSin = 0, meanCos = 0
  for (const y of sample) { meanSin += Math.sin(y); meanCos += Math.cos(y) }
  const approachYaw = Math.atan2(meanSin / sample.length, meanCos / sample.length)
  const turnFromApproach = Math.abs(wrapPi(arrivalYaw - approachYaw))
  assert.ok(turnFromApproach < 0.35, `arrival heading close to walk approach heading (diff ${(turnFromApproach * 180 / Math.PI).toFixed(1)} deg, no 180 flip)`)

  // Stand for 40 simulated seconds: position, yaw, pose time, and clip must all remain completely static
  let maxYawDrift = 0, maxPosDrift = 0
  const p0 = { ...d.getSnapshot().pos }
  for (let i = 0; i < 800; i++) {
    const s = d.step(0.05)
    assert.equal(s.mode, 'activity')
    assert.equal(s.standWeight, 1)
    assert.equal(s.standClipId, 'idle')
    assert.equal(s.standLoop, false)
    assert.equal(s.standClipTime, 0)
    maxYawDrift = Math.max(maxYawDrift, Math.abs(wrapPi(s.yaw - arrivalYaw)))
    maxPosDrift = Math.max(maxPosDrift, Math.hypot(s.pos.x - p0.x, s.pos.z - p0.z))
  }
  assert.equal(maxYawDrift, 0, 'zero yaw sway/drift while standing')
  assert.ok(maxPosDrift < 1e-9, 'zero root drift while standing')
})


test('returnToDesk walks back and sits down cleanly even when replanning lands inside 5.5cm snap radius', () => {
  for (const destId of ['window', 'lounge']) {
    const { d } = makeOfficeLikeWorld()
    const seatPos0 = { ...d.getSnapshot().pos }
    assert.ok(d.triggerStroll(destId), `stroll ${destId} starts`)
    const out = advanceUntil(d, s => s.mode === 'activity', 120)
    assert.ok(out.ok, `reaches ${destId} activity state`)

    d.returnToDesk('type')
    // Repeatedly re-issue returnToDesk mid-return to force fresh path planning with first waypoint near current pos
    let calls = 0
    const res = advanceUntil(d, s => {
      calls++
      if (calls % 7 === 0 && s.mode === 'walk-back') d.returnToDesk('type')
      return s.atDesk && (s.mode === 'type' || s.mode === 'sit')
    }, 120)
    assert.ok(res.ok, `returns to seat from ${destId} (last mode=${res.s.mode}, pos=${JSON.stringify(res.s.pos)})`)
    assert.ok(Math.hypot(res.s.pos.x - seatPos0.x, res.s.pos.z - seatPos0.z) < 1e-4, 'lands on exact starting seat root')
    assert.equal(res.s.mode, 'type')
  }
})
