import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { WalkFollowCamera } from '../src/vitality/follow-camera.ts'

test('WalkFollowCamera aims camera -Z toward character and keeps her inside viewport while following path corners', () => {
  const cam = new T.PerspectiveCamera(66, 1280 / 800, 0.05, 100)
  // Simulate office entry camera
  cam.position.set(-6.6, 1.36, 1.95)
  cam.lookAt(-5.0, 1.0, 0.75)
  cam.updateMatrixWorld(true)

  const fc = new WalkFollowCamera({
    isCameraClear: (x, y, z) => y >= 1.5 && Math.abs(x) < 9 && Math.abs(z) < 8.4,
  })

  // Walk a square loop of headings (0 -> +Z, 90 -> +X, 180 -> -Z, -90 -> -X)
  const legs = [
    { yaw: 0, start: [0, 0] },
    { yaw: Math.PI / 2, start: [0, 5] },
    { yaw: Math.PI, start: [5, 5] },
    { yaw: -Math.PI / 2, start: [5, 0] },
  ]
  for (const leg of legs) {
    let [x, z] = leg.start
    for (let i = 0; i < 60; i++) {
      const dt = 1 / 30
      x += Math.sin(leg.yaw) * 0.8 * dt
      z += Math.cos(leg.yaw) * 0.8 * dt
      fc.apply(cam, true, dt, { x, z }, 0.98, leg.yaw)
      cam.updateMatrixWorld(true)
    }
    // Character hips/upper torso point
    const hips = new T.Vector3(x, 1.05, z)
    const camDir = cam.getWorldDirection(new T.Vector3())
    const toHip = hips.clone().sub(cam.position).normalize()
    const cosAngle = camDir.dot(toHip)
    assert.ok(cosAngle > 0.92, `camera looks toward character (cos=${cosAngle.toFixed(3)}), not away/backwards`)
    const ndc = hips.clone().project(cam)
    assert.ok(ndc.z > -1 && ndc.z < 1, 'character in front of near/far planes')
    assert.ok(Math.abs(ndc.x) < 0.45 && Math.abs(ndc.y) < 0.55, `character inside central viewport region (ndc=${ndc.x.toFixed(2)},${ndc.y.toFixed(2)})`)
    // Camera is behind character along heading
    const behindDist = Math.hypot(cam.position.x - x, cam.position.z - z)
    assert.ok(behindDist > 1.8 && behindDist < 5.0, `follow distance reasonable (${behindDist.toFixed(2)}m)`)
  }

  // Disengage: once weight decays, apply returns false and leaves manual camera alone
  let lastRes = true
  for (let i = 0; i < 60; i++) lastRes = fc.apply(cam, false, 1 / 30, { x: 0, z: 0 }, 1, 0)
  assert.equal(lastRes, false, 'follow camera disengages cleanly when inactive')
  const manualPos = cam.position.clone()
  assert.equal(fc.apply(cam, false, 1 / 30, { x: 0, z: 0 }, 1, 0), false)
  assert.ok(cam.position.distanceTo(manualPos) < 1e-9, 'inactive follow camera does not touch manual camera')
})
