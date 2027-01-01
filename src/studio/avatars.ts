import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRM, VRMLoaderPlugin, VRMUtils, type VRMHumanBoneName } from '@pixiv/three-vrm'

export type Avatar = {
  root: T.Group
  update: (t: number, action: string, face: string, physics: boolean, dt: number) => void
  /** Name of the low-risk body motion profile selected from the source file. */
  motionProfile?: string
  springCount?: number
  expressions?: string[]
  version?: string
  eye?: () => number
  humanBone?: (name: VRMHumanBoneName) => T.Object3D | null
  rawBone?: (name: VRMHumanBoneName) => T.Object3D | null
  syncBones?: () => void
  /** Reset normalized bones to canonical VRM rest pose and standing floor alignment. */
  resetRest?: () => void
  /** When true, update() only syncs humanoid/expression (vrm.update(0)); caller invokes updateSprings(dt) after final pose. */
  manualSpring?: boolean
  /** Fixed-substep spring integration; called once per frame after final pose and matrix update. */
  updateSprings?: (dt: number) => void
  /** Explicitly reset spring bones to rest state (never called automatically on action switches). */
  resetSprings?: () => void
  /** Programmatic spring master switch (default true). Set false to park spring bones at bind rest for pure static LBS weights. */
  springEnabled?: boolean
  /** Programmatic spring time-scale multiplier (default 1; 0 disables stepping like springEnabled=false). */
  springScale?: number
  /** Optional chair-back collider anchor control (used by models with a GemChairRig node). */
  setChairCollider?: (active: boolean, worldPos?: T.Vector3, worldQuat?: T.Quaternion) => void
}

/**
 * Small, body-only timing variations for the bundled AI character set.
 *
 * The profile deliberately contains rates and amplitudes instead of bone
 * corrections. This keeps the generic VRM importer safe for unknown rigs and
 * leaves facial expressions and the source model bytes untouched.
 */
export type AvatarMotionProfile = Readonly<{
  id: string
  filePatterns: readonly string[]
  breathRate: number
  breathAmount: number
  seatedOffset: number
  seatedLean: number
  typingRate: number
  typingTap: number
  searchRate: number
  searchTurn: number
  waitSway: number
  errorShake: number
  completionWave: number
}>

const DEFAULT_MOTION_PROFILE: AvatarMotionProfile = Object.freeze({
  id: 'default',
  filePatterns: [],
  breathRate: 2.6,
  breathAmount: 0.016,
  seatedOffset: 0,
  seatedLean: 0.12,
  typingRate: 14,
  typingTap: 0.15,
  searchRate: 1.25,
  searchTurn: 0.08,
  waitSway: 0.025,
  errorShake: 0.035,
  completionWave: 0.45,
})

/** Profiles intentionally omit Claude and 豆包, which retain the baseline pose. */
export const AVATAR_MOTION_PROFILES: readonly AvatarMotionProfile[] = Object.freeze([
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'deepseek', filePatterns: ['deepseek'], breathRate: 2.35, breathAmount: 0.019, seatedOffset: -0.008, seatedLean: 0.135, typingRate: 13, typingTap: 0.17, searchRate: 1.05, searchTurn: 0.095, waitSway: 0.019, errorShake: 0.028, completionWave: 0.42 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'gpt', filePatterns: ['gpt', 'chatgpt'], breathRate: 2.75, breathAmount: 0.014, seatedOffset: 0.004, seatedLean: 0.115, typingRate: 15, typingTap: 0.14, searchRate: 1.3, searchTurn: 0.075, waitSway: 0.022, errorShake: 0.033, completionWave: 0.48 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'gemini', filePatterns: ['gemini'], breathRate: 2.5, breathAmount: 0.017, seatedOffset: -0.002, seatedLean: 0.125, typingRate: 14.5, typingTap: 0.16, searchRate: 1.45, searchTurn: 0.105, waitSway: 0.028, errorShake: 0.04, completionWave: 0.5 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'glm', filePatterns: ['glm'], breathRate: 2.9, breathAmount: 0.013, seatedOffset: 0.002, seatedLean: 0.11, typingRate: 13.5, typingTap: 0.13, searchRate: 1.15, searchTurn: 0.07, waitSway: 0.021, errorShake: 0.03, completionWave: 0.4 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'grok', filePatterns: ['grok'], breathRate: 3.05, breathAmount: 0.02, seatedOffset: 0.006, seatedLean: 0.10, typingRate: 16, typingTap: 0.18, searchRate: 1.6, searchTurn: 0.12, waitSway: 0.034, errorShake: 0.052, completionWave: 0.56 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'qwen', filePatterns: ['qwen'], breathRate: 2.45, breathAmount: 0.015, seatedOffset: -0.006, seatedLean: 0.14, typingRate: 12.5, typingTap: 0.145, searchRate: 1.2, searchTurn: 0.085, waitSway: 0.018, errorShake: 0.026, completionWave: 0.44 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'kimi', filePatterns: ['kimi'], breathRate: 2.7, breathAmount: 0.018, seatedOffset: 0.001, seatedLean: 0.118, typingRate: 14.8, typingTap: 0.155, searchRate: 1.35, searchTurn: 0.09, waitSway: 0.027, errorShake: 0.036, completionWave: 0.46 }),
  Object.freeze({ ...DEFAULT_MOTION_PROFILE, id: 'minimax', filePatterns: ['minimax', 'mini-max'], breathRate: 2.2, breathAmount: 0.016, seatedOffset: 0.008, seatedLean: 0.105, typingRate: 12, typingTap: 0.135, searchRate: 0.98, searchTurn: 0.065, waitSway: 0.024, errorShake: 0.031, completionWave: 0.38 }),
])

export function resolveAvatarMotionProfile(fileName: string): AvatarMotionProfile {
  const normalized = String(fileName ?? '').toLowerCase()
  return AVATAR_MOTION_PROFILES.find(profile => profile.filePatterns.some(pattern => normalized.includes(pattern)))
    ?? DEFAULT_MOTION_PROFILE
}

export async function openVRM(file: File): Promise<Avatar> {
  const motionProfile = resolveAvatarMotionProfile(file.name)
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
  root.updateMatrixWorld(true)
  // _VRMSpringBoneLoaderPlugin calls setInitState before GLTFLoader's scene.updateMatrixWorld();
  // re-initialize at canonical rest with fresh world matrices so initial tails sit on bind positions.
  vrm.springBoneManager?.setInitState()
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
  const SPRING_SUB_DT = 1 / 60
  let springAcc = 0
  let springsParked = false
  let chairNodeCache: T.Object3D | null | undefined
  const update: Avatar['update'] = (t, action, expr, physics, dt) => {
    const actionKey = String(action ?? '').trim().toLowerCase()
    const walking = actionKey === 'walk' || actionKey === 'walking',
      typing = actionKey === 'type' || actionKey === 'typing' || actionKey === 'work' || actionKey === 'working',
      searching = actionKey === 'search' || actionKey === 'searching' || actionKey === 'screen',
      waiting = actionKey === 'wait' || actionKey === 'waiting',
      error = actionKey === 'error' || actionKey === 'fail' || actionKey === 'failed',
      completed = actionKey === 'complete' || actionKey === 'completed' || actionKey === 'done' || actionKey === 'success',
      seated = actionKey === 'sit' || typing || searching || waiting || error
    const breath = Math.sin(motionProfile.breathRate * t),
      cycle = t * 5.4
    const seatedCenter = seated ? 0.535 - hipY + motionProfile.seatedOffset : standingBaseY
    const dip = walking ? 0.028 * Math.abs(Math.cos(cycle)) : motionProfile.breathAmount * 0.19 * breath
    root.position.y = seatedCenter + dip
    human.resetNormalizedPose()
    const lean = seated ? motionProfile.seatedLean : 0.022
    const postureBreath = motionProfile.breathAmount * breath
    bone('spine').rotation.x = (typing ? lean : seated ? lean * 0.18 : lean) + postureBreath
    if (waiting) bone('spine').rotation.z = Math.sin(0.65 * t) * motionProfile.waitSway
    if (searching) bone('spine').rotation.y = Math.sin(motionProfile.searchRate * t) * motionProfile.searchTurn * 0.35
    if (error) bone('spine').rotation.z = Math.sin(10 * t) * motionProfile.errorShake * 0.5
    if (completed) bone('spine').rotation.y = Math.sin(2.4 * t) * motionProfile.completionWave * 0.12
    const headTurn = searching
      ? Math.sin(motionProfile.searchRate * t) * motionProfile.searchTurn
      : waiting
        ? Math.sin(0.55 * t) * motionProfile.waitSway
        : error
          ? Math.sin(10 * t) * motionProfile.errorShake
          : completed ? Math.sin(2.4 * t) * motionProfile.completionWave * 0.12 : Math.sin(1.2 * t) * 0.08
    bone('head').rotation.set(
      (typing ? 0.14 : searching ? 0.035 : waiting ? -0.01 : error ? 0.025 : completed ? -0.02 : -0.02) + postureBreath * 1.45,
      headTurn,
      actionKey === 'wave' || completed ? 0.09 : error ? Math.sin(10 * t) * motionProfile.errorShake : 0,
    )
    for (const side of ['left', 'right'] as const) {
      const sign = (side === 'left' ? 1 : -1) * sideX
      const stride = walking ? sign * Math.sin(cycle) : 0
      const bend = walking ? 0.62 * Math.max(0, -sign * Math.cos(cycle)) : 0
      bone(`${side}UpperLeg`).rotation.x = seated ? -1.51 : -0.45 * stride - bend * 0.42
      bone(`${side}LowerLeg`).rotation.x = seated ? 1.48 : bend
      bone(`${side}Foot`).rotation.x = seated ? 0.03 : 0.21 * stride
      const wave = side === 'right' && actionKey === 'wave'
      const tap = typing ? motionProfile.typingTap * Math.sin(t * motionProfile.typingRate + sign) : 0
      const a = `${side}UpperArm` as const,
        b = `${side}LowerArm` as const
      if (wave || completed) {
        aim(a, sign, 0.94 * sign, -0.2, 0.47)
        aim(b, sign, sign * (0.18 + motionProfile.completionWave * Math.cos(t * 6)), 1, 0.13)
      } else if (error && side === 'right') {
        aim(a, sign, 0.76 * sign, -0.35, 0.28)
        aim(b, sign, -0.12 * sign, 0.5 + 0.12 * Math.sin(10 * t), 0.82)
      } else if (searching) {
        const scan = Math.sin(motionProfile.searchRate * t) * motionProfile.searchTurn
        aim(a, sign, 0.14 * sign, -1, 0.30 + scan * sign)
        aim(b, sign, -0.17 * sign, -0.26 + scan * sign, 1)
      } else if (waiting) {
        aim(a, sign, 0.11 * sign, -1, 0.10)
        aim(b, sign, -0.12 * sign, -0.43 + Math.sin(0.55 * t) * motionProfile.waitSway, 1)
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
    // VRM.update() already performs the normalized-to-raw humanoid sync. Keep
    // it as the single authoritative sync for this phase, then refresh matrices
    // for the pose solver. A second human.update() here was redundant and made
    // the head/neck order harder to audit.
    root.updateMatrixWorld(true)
    // Never reset springs on action or physics-toggle changes: hair keeps momentum across poses.
    // With manualSpring, springs are stepped once per frame via updateSprings after the final pose.
    vrm.update(av.manualSpring ? 0 : physics ? Math.min(dt, 0.033) : 0)
    root.updateMatrixWorld(true)
  }
  const updateSprings = (dt: number) => {
    if (!av.manualSpring) return
    const springScale = av.springScale ?? 1
    if (av.springEnabled === false || springScale <= 0 || !spring) {
      if (spring && !springsParked) {
        springsParked = true
        springAcc = 0
        spring.reset()
        root.updateMatrixWorld(true)
      }
      return
    }
    springsParked = false
    if (!(dt > 0)) return
    springAcc = Math.min(springAcc + Math.min(dt, 0.1) * springScale, SPRING_SUB_DT * 6)
    let steps = 0
    root.updateMatrixWorld(true)
    while (springAcc >= SPRING_SUB_DT - 1e-7 && steps < 4) {
      spring.update(SPRING_SUB_DT)
      springAcc -= SPRING_SUB_DT
      steps++
    }
    if (springAcc > SPRING_SUB_DT * 2) springAcc = SPRING_SUB_DT
    root.updateMatrixWorld(true)
  }
  const setChairCollider = (active: boolean, worldPos?: T.Vector3, worldQuat?: T.Quaternion) => {
    if (chairNodeCache === undefined) chairNodeCache = vrm.scene.getObjectByName('GemChairRig') ?? null
    const cn = chairNodeCache
    if (!cn) return
    if (!active || !worldPos) {
      cn.position.set(0, -20, 0)
      cn.updateMatrixWorld(true)
      return
    }
    vrm.scene.updateMatrixWorld(true)
    const localP = cn.parent ? cn.parent.worldToLocal(worldPos.clone()) : worldPos.clone()
    cn.position.copy(localP)
    if (worldQuat) {
      const pq = cn.parent ? cn.parent.getWorldQuaternion(new T.Quaternion()).invert() : new T.Quaternion()
      cn.quaternion.copy(pq.multiply(worldQuat))
    }
    cn.updateMatrixWorld(true)
  }
  const av: Avatar = {
    root,
    update,
    manualSpring: false,
    springEnabled: true,
    springScale: 1,
    updateSprings,
    resetSprings: () => { spring?.reset() },
    setChairCollider,
    motionProfile: motionProfile.id,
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
    resetRest: () => {
      human.resetNormalizedPose()
      root.position.y = standingBaseY
      root.rotation.set(0, root.rotation.y, 0)
      human.update()
      root.updateMatrixWorld(true)
    },
  }
  return av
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
