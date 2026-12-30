import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRM, VRMLoaderPlugin, VRMUtils, type VRMHumanBoneName } from '@pixiv/three-vrm'

export type Avatar = {
  root: T.Group
  update: (t: number, action: string, face: string, physics: boolean, dt: number) => void
  springCount?: number
  expressions?: string[]
  version?: string
  eye?: () => number
  humanBone?: (name: VRMHumanBoneName) => T.Object3D | null
  rawBone?: (name: VRMHumanBoneName) => T.Object3D | null
  syncBones?: () => void
}

export async function openVRM(file: File): Promise<Avatar> {
  const manager = new T.LoadingManager()
  manager.setURLModifier((url) => {
    if (/^(blob:|data:)/.test(url)) return url
    throw new Error('Model requires external assets')
  })
  const loader = new GLTFLoader(manager)
  loader.register((parser) => new VRMLoaderPlugin(parser))
  const gltf = await loader.parseAsync(await file.arrayBuffer(), '')
  const vrm: VRM = gltf.userData.vrm
  if (!vrm?.humanoid) {
    VRMUtils.deepDispose(gltf.scene)
    throw new Error('Not VRM')
  }
  VRMUtils.rotateVRM0(vrm)
  vrm.scene.traverse((node) => {
    if (node instanceof T.Mesh) {
      node.frustumCulled = false
      node.castShadow = true
    }
  })
  const root = new T.Group()
  root.add(vrm.scene)
  const human = vrm.humanoid,
    face = vrm.expressionManager
  const bone = (name: VRMHumanBoneName) => human.getNormalizedBoneNode(name)!
  const pos = (name: VRMHumanBoneName) => bone(name).getWorldPosition(new T.Vector3())
  const head = pos('head')
  if (!Number.isFinite(head.y) || head.y < 0.01) {
    VRMUtils.deepDispose(root)
    throw new Error('Invalid skeleton')
  }
  // Measure sole height relative to model origin so models whose origin sits at
  // mid-body (instead of under the feet) scale and stand on the floor correctly.
  root.updateMatrixWorld(true)
  const bounds = new T.Box3().setFromObject(vrm.scene)
  const rawSoleY = Number.isFinite(bounds.min.y) ? bounds.min.y : 0
  const headAboveSole = Math.max(0.2, head.y - rawSoleY)
  const ratio = 1.46 / headAboveSole
  root.scale.setScalar(ratio)
  const standingBaseY = -rawSoleY * ratio
  const hipY = pos('hips').y
  const sideX = Math.sign(pos('leftHand').x - pos('rightHand').x) || 1
  const spring = vrm.springBoneManager
  const direction = new T.Vector3(),
    parentInverse = new T.Quaternion(),
    rest = new T.Vector3()
  function aim(name: VRMHumanBoneName, sign: number, x: number, y: number, z: number) {
    const node = bone(name)
    node.parent!.getWorldQuaternion(parentInverse).invert()
    direction.set(x, y, z).normalize().applyQuaternion(parentInverse)
    node.quaternion.setFromUnitVectors(rest.set(sign, 0, 0), direction)
  }
  let lastAction = '',
    dynamic = true
  const update: Avatar['update'] = (t, action, expr, physics, dt) => {
    const walking = action === 'walk',
      seated = action === 'sit' || action === 'type',
      typing = action === 'type'
    const breath = Math.sin(2.6 * t),
      cycle = t * 5.4
    const dip = walking ? 0.028 * Math.abs(Math.cos(cycle)) : 0.003 * breath
    root.position.y = (seated ? 0.535 - hipY : standingBaseY) + dip
    human.resetNormalizedPose()
    bone('spine').rotation.x = (typing ? 0.12 : 0.022) + 0.016 * breath
    bone('head').rotation.set(
      (typing ? 0.14 : -0.02) + 0.025 * breath,
      Math.sin(1.2 * t) * 0.08,
      action === 'wave' ? 0.09 : 0,
    )
    for (const side of ['left', 'right'] as const) {
      const sign = (side === 'left' ? 1 : -1) * sideX
      const stride = walking ? sign * Math.sin(cycle) : 0
      const bend = walking ? 0.62 * Math.max(0, -sign * Math.cos(cycle)) : 0
      bone(`${side}UpperLeg`).rotation.x = seated ? -1.51 : -0.45 * stride - bend * 0.42
      bone(`${side}LowerLeg`).rotation.x = seated ? 1.48 : bend
      bone(`${side}Foot`).rotation.x = seated ? 0.03 : 0.21 * stride
      const wave = side === 'right' && action === 'wave'
      const tap = typing ? 0.15 * Math.sin(t * 14 + sign) : 0
      const a = `${side}UpperArm` as const,
        b = `${side}LowerArm` as const
      if (wave) {
        aim(a, sign, 0.94 * sign, -0.2, 0.47)
        aim(b, sign, sign * (0.18 + 0.45 * Math.cos(t * 6)), 1, 0.13)
      } else if (seated) {
        aim(a, sign, 0.14 * sign, -1, typing ? 0.38 : 0.12)
        aim(b, sign, -0.17 * sign, typing ? -0.11 + tap : -0.47, 1)
      } else {
        aim(a, sign, 0.22 * sign, -1, -0.05 - 0.44 * stride)
        aim(b, sign, 0.03 * sign, -1, 0.18 - 0.42 * stride)
      }
    }
    face?.resetValues()
    if (expr !== 'neutral') face?.setValue(expr, 1)
    const blink = Math.max(0, 1 - Math.abs(((t + 1.2) % 3.7) - 1.9) / 0.095)
    if (face?.getExpression('blink')) face.setValue('blink', blink)
    human.update()
    root.updateMatrixWorld(true)
    if (lastAction !== action || dynamic !== physics) spring?.reset()
    dynamic = physics
    lastAction = action
    vrm.update(physics ? Math.min(dt, 0.033) : 0)
  }
  return {
    root,
    update,
    springCount: spring?.joints.size ?? 0,
    version: String(vrm.meta.metaVersion).startsWith('1') ? 'VRM 1.0' : 'VRM 0.x',
    expressions: Object.keys(face?.expressionMap ?? {}),
    eye: () => pos('head').y + 0.065,
    humanBone: (name) => {
      try {
        return human.getNormalizedBoneNode(name) ?? null
      } catch {
        return null
      }
    },
    rawBone: (name) => {
      try {
        return human.getRawBoneNode(name) ?? null
      } catch {
        return null
      }
    },
    syncBones: () => {
      human.update()
      root.updateMatrixWorld(true)
    },
  }
}

export function modelInfo(root: T.Object3D) {
  const seen = new Set<unknown>()
  let triangles = 0,
    bytes = 0
  function add(data: ArrayBufferView) {
    if (!data || seen.has(data.buffer)) return
    seen.add(data.buffer)
    bytes += data.buffer.byteLength
  }
  root.traverse((node) => {
    if (!(node instanceof T.Mesh)) return
    const geo: T.BufferGeometry = node.geometry
    triangles +=
      ((geo.index?.count ?? geo.attributes.position?.count ?? 0) / 3) *
      (node instanceof T.InstancedMesh ? node.count : 1)
    if (geo.index) add(geo.index.array)
    for (const attr of Object.values(geo.attributes)) add(attr.array)
    for (const seq of Object.values(geo.morphAttributes)) for (const attr of seq ?? []) add(attr.array)
    for (const mat of [node.material].flat())
      for (const tex of Object.values(mat)) {
        if (!(tex instanceof T.Texture) || seen.has(tex) || !tex.image) continue
        seen.add(tex)
        bytes += (tex.image.width || 0) * (tex.image.height || 0) * 4 * (tex.generateMipmaps ? 4 / 3 : 1)
      }
  })
  return {
    triangles: Math.round(triangles).toLocaleString('en-US'),
    memory: (bytes / 1048576).toFixed(1) + ' MB',
  }
}

export function toonStyle(root: T.Object3D) {
  const replacements = new Map<T.Material, T.Material>()
  const originals = new Map<T.Mesh, T.Material | T.Material[]>()
  const map = new T.DataTexture(new Uint8Array([54, 125, 193, 250]), 4, 1, T.RedFormat)
  map.minFilter = map.magFilter = T.NearestFilter
  map.needsUpdate = true
  function replace(old: T.Material) {
    if (old instanceof T.MeshBasicMaterial || !('color' in old)) return old
    if (!replacements.has(old)) {
      const m = old as T.MeshStandardMaterial
      const toon = new T.MeshToonMaterial({
        color: m.color,
        map: m.map ?? null,
        gradientMap: map,
        transparent: m.transparent,
        vertexColors: m.vertexColors,
        side: m.side,
        alphaTest: m.alphaTest,
        opacity: m.opacity,
        depthWrite: m.depthWrite,
      })
      replacements.set(old, toon)
    }
    return replacements.get(old)!
  }
  root.traverse((obj) => {
    if (obj instanceof T.Mesh) originals.set(obj, obj.material)
  })
  function apply(active: boolean) {
    for (const [mesh, mat] of originals)
      mesh.material = active ? (Array.isArray(mat) ? mat.map(replace) : replace(mat)) : mat
  }
  return {
    apply,
    dispose() {
      apply(false)
      map.dispose()
      replacements.forEach((m) => m.dispose())
    },
  }
}
export const disposeAvatar = (a: Avatar) => VRMUtils.deepDispose(a.root)
