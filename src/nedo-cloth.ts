import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import type { ClaudeClothSource } from './claude-skirt'
import type { DeskAnchor, PoseStats } from './workpose'

type NedoModule = typeof import('nedo-web-sim')
type NedoWorld = Awaited<ReturnType<NedoModule['createWorld']>>
type NedoCloth = ReturnType<NedoWorld['addCloth']>
type NedoCollider = ReturnType<NedoWorld['addCollider']>

export type NedoClothReport = {
  state: 'pending' | 'active' | 'disabled' | 'error'
  reason?: string
  vertexCount: number
  triangleCount: number
  readbackFrames: number
  readbackInFlight: boolean
  lastAdvanceMs: number
}

export type NedoClothDriver = {
  readonly report: NedoClothReport
  start: () => Promise<void>
  apply: (dt: number, mode: 'sit' | 'type', stats: PoseStats, anchor: DeskAnchor) => void
  dispose: () => void
}

type CapsuleSpec = {
  a: T.Object3D | null
  b: T.Object3D | null
  radius: number
  label: string
}

const finite = (v: number) => Number.isFinite(v) ? v : 0

function quatTuple(q: T.Quaternion): [number, number, number, number] {
  return [finite(q.x), finite(q.y), finite(q.z), finite(q.w)]
}

function vecTuple(v: T.Vector3): [number, number, number] {
  return [finite(v.x), finite(v.y), finite(v.z)]
}

function worldPos(node: T.Object3D | null, out = new T.Vector3()) {
  return node ? node.getWorldPosition(out) : out.set(0, 0, 0)
}

function sanitizeWeldedMesh(mesh: { simPositions: Float32Array; simTriangles: Uint32Array; renderToSim: Uint32Array }) {
  const counts = new Map<string, number>()
  const edgeKey = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`
  for (let i = 0; i + 2 < mesh.simTriangles.length; i += 3) {
    const a = mesh.simTriangles[i], b = mesh.simTriangles[i + 1], c = mesh.simTriangles[i + 2]
    for (const key of [edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)]) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const kept: number[] = []
  const used = new Uint8Array(mesh.simPositions.length / 3)
  for (let i = 0; i + 2 < mesh.simTriangles.length; i += 3) {
    const a = mesh.simTriangles[i], b = mesh.simTriangles[i + 1], c = mesh.simTriangles[i + 2]
    if (a === b || b === c || c === a) continue
    if ([edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)].some(key => (counts.get(key) ?? 0) > 2)) continue
    kept.push(a, b, c)
    used[a] = 1; used[b] = 1; used[c] = 1
  }
  const remap = new Int32Array(used.length).fill(-1)
  const oldForNew: number[] = []
  for (let old = 0; old < used.length; old++) if (used[old]) {
    remap[old] = oldForNew.length
    oldForNew.push(old)
  }
  const positions = new Float32Array(oldForNew.length * 3)
  for (let i = 0; i < oldForNew.length; i++) positions.set(mesh.simPositions.subarray(oldForNew[i] * 3, oldForNew[i] * 3 + 3), i * 3)
  const triangles = new Uint32Array(kept.length)
  for (let i = 0; i < kept.length; i++) triangles[i] = remap[kept[i]]
  return {
    positions,
    triangles,
    renderToSim: mesh.renderToSim,
    oldToNew: remap,
    oldForNew: new Uint32Array(oldForNew),
    droppedTriangles: mesh.simTriangles.length / 3 - triangles.length / 3,
  }
}

/**
 * Optional NeDO sidecar for the built-in skirt. It intentionally leaves the
 * original SkinnedMesh and the existing CPU/PBD correction in place. On a
 * WebGPU-capable browser it advances a compact welded cloth patch and writes a
 * one-frame-latency snapshot into the existing aClaudePoseDelta shader attribute.
 */
export function createNedoClothDriver(
  source: ClaudeClothSource,
  rawBone: (name: VRMHumanBoneName) => T.Object3D | null,
  initialAnchor: DeskAnchor,
): NedoClothDriver {
  const report: NedoClothReport = {
    state: 'pending', reason: '等待 WebGPU 能力检测', vertexCount: source.positions.length / 3,
    triangleCount: source.triangles.length / 3, readbackFrames: 0, readbackInFlight: false, lastAdvanceMs: 0,
  }
  let world: NedoWorld | null = null
  let cloth: NedoCloth | null = null
  let readback: ReturnType<NedoCloth['createReadbackStream']> | null = null
  let pinIndices = new Uint32Array()
  let pinTargets = new Float32Array()
  let simToSource = new Uint32Array()
  let simPositions = new Float32Array()
  let expandedPositions = new Float32Array(source.positions.length)
  const currentTargets = new Float32Array(source.positions.length)
  let lastMode: 'sit' | 'type' | null = null
  let disposed = false
  let startPromise: Promise<void> | null = null
  const colliders: { handle: NedoCollider; a: T.Object3D; b: T.Object3D; bindDir: T.Vector3 }[] = []
  const fixedColliders: NedoCollider[] = []

  const disable = (reason: string, error = false) => {
    report.state = error ? 'error' : 'disabled'
    report.reason = reason
    if (readback) readback.dispose()
    readback = null
    if (world) world.dispose()
    world = null
    cloth = null
  }

  const updatePins = () => {
    if (!cloth || pinIndices.length === 0) return
    source.getPositions(currentTargets)
    for (let i = 0; i < pinIndices.length; i++) {
      const sim = pinIndices[i]
      const src = simToSource[sim]
      pinTargets[i * 3] = currentTargets[src * 3]
      pinTargets[i * 3 + 1] = currentTargets[src * 3 + 1]
      pinTargets[i * 3 + 2] = currentTargets[src * 3 + 2]
    }
    cloth.setPinTargets(pinIndices, pinTargets)
  }

  const updateCapsule = (entry: typeof colliders[number]) => {
    const a = worldPos(entry.a)
    const b = worldPos(entry.b)
    const dir = b.clone().sub(a)
    if (dir.lengthSq() < 1e-10) return
    dir.normalize()
    const q = new T.Quaternion().setFromUnitVectors(entry.bindDir, dir)
    const mid = a.add(b).multiplyScalar(0.5)
    entry.handle.setTransform(vecTuple(mid), quatTuple(q))
  }

  const updateArmrests = (anchor: DeskAnchor) => {
    for (let i = 0; i < Math.min(anchor.armrests?.length ?? 0, fixedColliders.length); i++) {
      const box = anchor.armrests![i]
      fixedColliders[i].setTransform(vecTuple(box.center), quatTuple(box.quaternion))
    }
  }

  const start = async () => {
    if (startPromise) return startPromise
    startPromise = (async () => {
      if (disposed || typeof navigator === 'undefined' || !('gpu' in navigator)) {
        disable('当前浏览器没有 navigator.gpu，继续使用现有裙摆回退修正')
        return
      }
      try {
        const mod = await import('nedo-web-sim')
        const welded = mod.weldSurfaceMesh(source.positions, source.triangles, 1e-4)
        const safeMesh = sanitizeWeldedMesh(welded)
        const simToSourceList = new Uint32Array(safeMesh.positions.length / 3)
        for (let sim = 0; sim < simToSourceList.length; sim++) {
          const oldSim = safeMesh.oldForNew[sim]
          let sourceSlot = 0
          for (let src = 0; src < welded.renderToSim.length; src++) {
            if (welded.renderToSim[src] === oldSim) { sourceSlot = src; break }
          }
          simToSourceList[sim] = sourceSlot
        }
        simToSource = simToSourceList
        pinIndices = new Uint32Array(Array.from(source.pinnedVertices, src => {
          const oldSim = welded.renderToSim[src]
          return oldSim < safeMesh.oldToNew.length ? safeMesh.oldToNew[oldSim] : -1
        }).filter((v, i, a) => v >= 0 && a.indexOf(v) === i))
        pinTargets = new Float32Array(pinIndices.length * 3)
        simPositions = new Float32Array(safeMesh.positions)
        expandedPositions = new Float32Array(source.positions.length)
        const simWorld = await mod.createWorld({
          fixedDt: 1 / 240,
          maxSubsteps: 4,
          solverIterations: 5,
          precision: 'auto',
          kinematicInterpolation: true,
          contact: {
            refreshMode: 'dat-exact',
            analyticSurfaceContact: true,
            bodyContactRadius: 0.009,
            clothContactRadius: 0.0025,
            queryRadius: 0.015,
            restExclusionRadius: 0.004,
          },
          preloadPipelines: ['cloth', 'selfContact', 'analyticSurface'],
        })
        world = simWorld
        cloth = world.addCloth({
          positions: safeMesh.positions,
          triangles: safeMesh.triangles,
          pinnedVertices: pinIndices,
          selfContact: true,
          material: {
            ...mod.ClothPresets.cotton,
            density: 0.24,
            triKe: 18,
            triKa: 36,
            edgeKe: 4e-4,
            friction: 0.3,
            clothFriction: 0.32,
            dampingRate: 0.45,
            strainDamping: 0.0025,
            contactRadius: 0.009,
          },
          label: 'Claude skirt',
        })
        readback = cloth.createReadbackStream({ ringSize: 3 })

        const capsuleSpecs: CapsuleSpec[] = [
          { a: rawBone('leftUpperLeg'), b: rawBone('leftLowerLeg'), radius: 0.064, label: 'left thigh' },
          { a: rawBone('rightUpperLeg'), b: rawBone('rightLowerLeg'), radius: 0.064, label: 'right thigh' },
          { a: rawBone('leftUpperArm'), b: rawBone('leftLowerArm'), radius: 0.042, label: 'left arm' },
          { a: rawBone('rightUpperArm'), b: rawBone('rightLowerArm'), radius: 0.042, label: 'right arm' },
        ]
        for (const spec of capsuleSpecs) {
          if (!spec.a || !spec.b) continue
          const a = worldPos(spec.a)
          const b = worldPos(spec.b)
          const dir = b.clone().sub(a)
          if (dir.lengthSq() < 1e-10) continue
          const bindDir = dir.normalize()
          const handle = world.addCollider({ type: 'capsule', a: vecTuple(a), b: vecTuple(b), radius: spec.radius, friction: 0.28, label: spec.label })
          colliders.push({ handle, a: spec.a, b: spec.b, bindDir: bindDir.clone() })
        }
        for (const [i, box] of (initialAnchor.armrests ?? []).entries()) {
          fixedColliders.push(world.addCollider({
            type: 'box', center: vecTuple(box.center), halfExtents: vecTuple(box.halfExtents), rotation: quatTuple(box.quaternion), friction: 0.28, label: `chair armrest ${i + 1}`,
          }))
        }
        const seatCenter = initialAnchor.seatAnchor.clone().add(new T.Vector3(0, -0.024, 0))
        fixedColliders.push(world.addCollider({
          type: 'box', center: vecTuple(seatCenter), halfExtents: [0.36, 0.024, Math.max(0.28, initialAnchor.seatDepth * 0.5)], friction: 0.4, label: 'chair seat',
        }))
        updatePins()
        report.state = 'active'
        report.reason = `NeDO WebGPU 已启用，焊接 ${welded.removedDuplicates} 个 UV 重复点，过滤 ${safeMesh.droppedTriangles} 个非流形三角形`
        report.vertexCount = safeMesh.positions.length / 3
        report.triangleCount = safeMesh.triangles.length / 3
      } catch (error) {
        disable('NeDO 初始化失败，继续使用现有裙摆回退修正：' + (error instanceof Error ? error.message : String(error)), true)
      }
    })()
    return startPromise
  }

  const apply = (dt: number, mode: 'sit' | 'type', _stats: PoseStats, anchor: DeskAnchor) => {
    if (disposed || report.state !== 'active' || !world || !cloth || !readback) return
    const t0 = performance.now()
    if (lastMode !== mode) {
      source.getPositions(currentTargets)
      for (let sim = 0; sim < simToSource.length; sim++) {
        const src = simToSource[sim]
        simPositions[sim * 3] = currentTargets[src * 3]
        simPositions[sim * 3 + 1] = currentTargets[src * 3 + 1]
        simPositions[sim * 3 + 2] = currentTargets[src * 3 + 2]
      }
      cloth.reset(simPositions)
      lastMode = mode
    }
    updatePins()
    for (const entry of colliders) updateCapsule(entry)
    updateArmrests(anchor)
    world.advance(Math.min(0.05, Math.max(0, dt)))
    readback.scheduleReadback()
    report.readbackInFlight = readback.inFlight
    if (readback.consumeLatest(simPositions)) {
      source.getPositions(expandedPositions)
      for (let sim = 0; sim < simToSource.length; sim++) {
        const src = simToSource[sim]
        expandedPositions[src * 3] = simPositions[sim * 3]
        expandedPositions[src * 3 + 1] = simPositions[sim * 3 + 1]
        expandedPositions[src * 3 + 2] = simPositions[sim * 3 + 2]
      }
      source.applyPositions(expandedPositions)
      report.readbackFrames++
    }
    report.readbackInFlight = readback.inFlight
    report.lastAdvanceMs = performance.now() - t0
  }

  const dispose = () => {
    disposed = true
    if (readback) readback.dispose()
    readback = null
    if (world) world.dispose()
    world = null
    cloth = null
  }

  return { report, start, apply, dispose }
}
