import fs from 'node:fs/promises'
import * as T from 'three'

globalThis.self ??= globalThis
globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} })

const { openVRM } = await import('../src/studio/avatars.ts')
const { createDeskPose, createClaudePoseRig } = await import('../src/workpose.ts')

export function makeWorkerAnchor() {
  const bench = new T.Object3D()
  bench.position.set(-4.45, 0, 2.05)
  const station = new T.Object3D()
  station.position.set(-0.57, 0, -0.28)
  station.rotation.y = Math.PI
  bench.add(station)
  const chair = new T.Object3D()
  chair.position.set(0, 0, 1.04)
  chair.rotation.y = -0.085
  station.add(chair)
  bench.updateMatrixWorld(true)

  const seatAnchor = chair.localToWorld(new T.Vector3(0, .534, -.022))
  const seatFront = chair.localToWorld(new T.Vector3(0, .534, -.022 - .465 / 2))
  const seatBack = chair.localToWorld(new T.Vector3(0, .534, -.022 + .465 / 2))
  const keyboard = station.localToWorld(new T.Vector3(-.0105, .848, .312))
  const screen = station.localToWorld(new T.Vector3(0, 1.17, -.094))
  const forward = keyboard.clone().sub(seatAnchor).setY(0).normalize()
  const lateral = new T.Vector3(1, 0, 0).applyQuaternion(station.getWorldQuaternion(new T.Quaternion())).setY(0).normalize()
  const armrests = [-1, 1].map(side => ({
    side,
    center: chair.localToWorld(new T.Vector3(.258 * side, .626, .025)),
    halfExtents: new T.Vector3(.026, .0175, .104),
    quaternion: chair.getWorldQuaternion(new T.Quaternion()),
  }))
  const seatTopY = seatAnchor.y
  return {
    anchor: { seatAnchor, seatTopY, seatDepth: seatFront.distanceTo(seatBack), keyboard, screen, forward, lateral, floorY: 0, armrests },
    chair,
  }
}

let cachedRaw = null
export async function rawVrm() {
  if (!cachedRaw) cachedRaw = await fs.readFile(process.env.HOME + '/codex-workspace/ai-avatars/02_Claude_V3.vrm')
  return cachedRaw
}

export async function loadClaude(options = {}) {
  const {
    mode = 'type',
    time = 0,
    fixWeights = null,
    seatFix = null,
    poseProfile = 'claude',
    poseOptions = {},
    sampler = null,
  } = options
  const raw = await rawVrm()
  const av = await openVRM(new File([raw], '02_Claude_V3.vrm', { type: 'model/gltf-binary' }))
  let fixReport = null
  if (fixWeights) fixReport = fixWeights(av, sampler)
  const seatInstance = typeof seatFix === 'function' ? seatFix(av) : seatFix

  const { anchor } = makeWorkerAnchor()
  const useRawLimbs = poseProfile === 'claude'
  const pose = useRawLimbs
    ? createDeskPose(createClaudePoseRig({
      root: av.root,
      humanBone: role => av.humanBone?.(role) ?? null,
      rawBone: role => av.rawBone?.(role) ?? null,
      syncBones: av.syncBones,
    }), { profile: 'claude', ...poseOptions })
    : createDeskPose({
      root: av.root,
      bone: role => av.humanBone?.(role) ?? null,
      afterBones: () => {
        if (av.syncBones) av.syncBones()
        else av.root.updateMatrixWorld(true)
      },
    }, poseOptions)

  av.update(time, mode, 'neutral', false, 0)
  const stats = pose.apply(time, mode, anchor)
  av.root.updateMatrixWorld(true)
  const meshes = []
  av.root.traverse(o => { if (o instanceof T.SkinnedMesh) meshes.push(o) })
  const main = meshes.find(m => m.geometry.attributes.position.count > 10000)
  main.skeleton.update()
  seatInstance?.apply?.(mode, stats, anchor)
  return { av, main, meshes, pose, anchor, stats, fixReport, seatFix: seatInstance, mode, time }
}

export function updatePose(state, mode = state.mode, time = state.time) {
  state.mode = mode
  state.time = time
  state.av.update(time, mode, 'neutral', false, 0)
  state.stats = state.pose.apply(time, mode, state.anchor)
  state.av.root.updateMatrixWorld(true)
  state.main.skeleton.update()
  if (state.seatFix?.apply) state.seatFix.apply(mode, state.stats, state.anchor)
  return state.stats
}

export function worldPositions(mesh) {
  const n = mesh.geometry.attributes.position.count
  const out = new Float32Array(n * 3)
  const v = new T.Vector3()
  const delta = mesh.geometry.getAttribute('aClaudePoseDelta')
  mesh.skeleton.update()
  mesh.updateMatrixWorld(true)
  for (let i = 0; i < n; i++) {
    mesh.getVertexPosition(i, v)
    if (delta) v.x += delta.getX(i), v.y += delta.getY(i), v.z += delta.getZ(i)
    v.applyMatrix4(mesh.matrixWorld)
    out[i * 3] = v.x
    out[i * 3 + 1] = v.y
    out[i * 3 + 2] = v.z
  }
  return out
}

export function edgeLengthCm(pos, a, b) {
  return Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]) * 100
}

export function edgeSummary(pos, pairs) {
  return pairs.map(([a, b]) => +edgeLengthCm(pos, a, b).toFixed(3))
}
