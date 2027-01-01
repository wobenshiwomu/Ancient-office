import './style.css'
import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import { createOffice, type Workstation } from './office'
import { stations } from './materials'
import { batchFurniture } from './batch'
import { createSample } from './studio/sample'
import { openVRM, disposeAvatar, type Avatar } from './studio/avatars'
import { createDeskPose, type BoneRole, type DeskAnchor, type DeskPose, type PoseStats } from './workpose'
import { createClaudeCleanPose, resetClaudeBakedSkirt } from './claude-pose'
import { fixBuiltinClaude, createClaudeTextureSampler, type ClaudeFixReport } from './claude-fix'
import { repairRoleLimb, type RoleLimbRepairReport } from './role-limb-repair'
import { repairRoleSkirt, type RoleSkirtRepairReport } from './role-skirt-repair'
import { repairGeminiBody, type GeminiBodyRepairReport } from './gemini-body-repair'
import { patchGeminiSpringGlb } from './gemini-secondary-rig'
import type { ClaudeSkirtCorrection } from './claude-skirt'
import type { NedoClothDriver } from './nedo-cloth'
import { createOfficeNavigation } from './navigation'
import type { NavigationPoint } from './navigation'
import { VitalityDirector, type VitalityDestination, type VitalityMode } from './vitality/director'
import { VitalityAvatarDriver } from './vitality/avatar-driver'
import { NavOverlay } from './vitality/nav-overlay'
import { WalkFollowCamera } from './vitality/follow-camera'
import { tuneOfficeShadowCasters, AdaptivePixelRatio } from './render-perf'

const byId = (name: string) => document.getElementById(name)!
const canvas = byId('view') as HTMLCanvasElement
const panel = byId('desk-panel')
const prompt = byId('prompt')
const workerPanel = byId('worker-panel')
const workerFileInput = byId('worker-file') as HTMLInputElement
const camera = new T.PerspectiveCamera(66, 1, .045, 140)
camera.rotation.order = 'YXZ'

function startRenderer() {
  try {
    return new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  } catch (error) {
    byId('render-error').hidden = false
    throw error
  }
}
const renderer = startRenderer()
const gl = renderer.getContext()
const debug = gl.getExtension('WEBGL_debug_renderer_info')
const software = !!debug && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
renderer.shadowMap.autoUpdate = false
renderer.shadowMap.needsUpdate = true
const { scene, workstations, obstacles } = createOffice()
if (software) {
  // Use simple diffuse surfaces on devices without hardware acceleration.
  const flat = new Map<T.Material,T.MeshLambertMaterial>()
  scene.traverse(obj => {
    if (obj instanceof T.DirectionalLight) obj.shadow.mapSize.set(1024, 1024)
    if (!(obj instanceof T.Mesh)) return
    const mat = obj.material
    if (mat.map) mat.map.anisotropy = 1
    if (!(mat instanceof T.MeshStandardMaterial)) return
    if (!flat.has(mat)) flat.set(mat, new T.MeshLambertMaterial({ color: mat.color, map: mat.map }))
    obj.material = flat.get(mat)!
  })
}
const batchReport = batchFurniture(scene)
const shadowTuneReport = tuneOfficeShadowCasters(scene, 1536)

// ---------------------------------------------------------------------------
// Workstation 01 (id=0) resident: original sample Xiao Zhe + generic local VRM.
// Uses only local in-memory files and never reads or loads external model URLs.
// ---------------------------------------------------------------------------
const workerStation = workstations.find(w => w.id === 0) ?? workstations[0]
const workerAnchor: DeskAnchor = {
  seatAnchor: workerStation.seatAnchor,
  seatTopY: workerStation.seatTopY,
  seatDepth: workerStation.seatDepth,
  keyboard: workerStation.keyboard,
  screen: workerStation.screen,
  forward: workerStation.forward,
  lateral: workerStation.lateral,
  floorY: 0,
  armrests: workerStation.armrests,
}

// ---------------------------------------------------------------------------
// Office vitality: A* navigation + baked humanoid motion templates (offline).
// Default state stays seated typing (autoVitality off) so initial view & tests
// are deterministic; users opt in via quick buttons, dropdown or __officeWorker.
// ---------------------------------------------------------------------------
const VITALITY_UI_MODES: ReadonlySet<string> = new Set(['think', 'raise', 'greet', 'cheer', 'stroll'])

const floorWalkable = (x: number, z: number): boolean => {
  if (x < -8.9 || x > 9.0 || z < -8.44 || z > 8.2) return false
  const radius = .24
  return !obstacles.some(o => {
    const dx = x - T.MathUtils.clamp(x, o.minX, o.maxX)
    const dz = z - T.MathUtils.clamp(z, o.minZ, o.maxZ)
    return dx * dx + dz * dz < radius * radius
  })
}
const snapFloorPoint = (x: number, z: number): NavigationPoint => {
  const ok = (px: number, pz: number) => floorWalkable(px, pz)
    && floorWalkable(px + .08, pz) && floorWalkable(px - .08, pz)
    && floorWalkable(px, pz + .08) && floorWalkable(px, pz - .08)
  if (ok(x, z)) return { x, z }
  for (let r = .1; r <= 3.5; r += .1) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r
      if (ok(px, pz)) return { x: px, z: pz }
    }
  }
  return { x: workerAnchor.seatAnchor.x - workerAnchor.forward.x * .85, z: workerAnchor.seatAnchor.z - workerAnchor.forward.z * .85 }
}
const seatFwdH = (() => {
  const v = new T.Vector3(workerAnchor.forward.x, 0, workerAnchor.forward.z)
  if (v.lengthSq() < 1e-8) v.set(0, 0, 1)
  return v.normalize()
})()
const vitalityStandPoint = snapFloorPoint(
  workerAnchor.seatAnchor.x - seatFwdH.x * .85,
  workerAnchor.seatAnchor.z - seatFwdH.z * .85,
)
const makeDestination = (id: string, label: string, x: number, z: number, lookX: number, lookZ: number, activities: VitalityDestination['activities']): VitalityDestination => {
  const p = snapFloorPoint(x, z)
  return { id, label, position: p, faceYaw: Math.atan2(lookX - p.x, lookZ - p.z), activities }
}
const vitalityDestinations: readonly VitalityDestination[] = [
  makeDestination('lounge', '休息区', 6.45, 3.75, workerAnchor.seatAnchor.x, workerAnchor.seatAnchor.z, [
    { clipId: 'stretch', duration: 4.6 },
    { clipId: 'pump', duration: 3.4 },
  ]),
  makeDestination('window', '窗边走廊', -8.2, 2.4, -9.4, 2.4, [
    { clipId: 'thinkLook', duration: 3.8 },
    { clipId: 'headTilt', duration: 3.4 },
  ]),
  makeDestination('hall', '大厅南侧', 0.5, 6.5, -2.0, 1.0, [
    { clipId: 'cheer', duration: 2.6 },
    { clipId: 'raiseHand', duration: 3.6, loopWindow: [1.2, 4.2], waveAmp: .2 },
  ]),
  makeDestination('meeting', '会议室', 5.6, -2.5, 6.8, -8.2, [
    { clipId: 'thinkLook', duration: 3.8, loopWindow: [0, 3.2] as const },
    { clipId: 'nod', duration: 1.8 },
  ]),
  makeDestination('shelf', '北侧书柜', -2.2, -7.4, -2.2, -8.6, [
    { clipId: 'thinkLook', duration: 3.8, loopWindow: [0, 3.2] as const },
    { clipId: 'headTilt', duration: 3.2 },
  ]),
  makeDestination('buddy', '邻座串门', -3.3, -0.25, -3.88, 2.5, [
    { clipId: 'raiseHand', duration: 3.8, loopWindow: [1.2, 3.5] as const, waveAmp: .22 },
    { clipId: 'thinkLook', duration: 3.2, loopWindow: [0, 3.0] as const },
  ]),
  makeDestination('center', '中庭过道', 0.2, -0.35, -4.4, 0.75, [
    { clipId: 'thinkLook', duration: 3.6, loopWindow: [0, 3.2] as const },
    { clipId: 'stretch', duration: 4.2, loopWindow: [0.6, 4.2] as const },
  ]),
]
const officeNavigation = createOfficeNavigation({
  bounds: { minX: -8.92, maxX: 9.02, minZ: -8.46, maxZ: 8.22 },
  cellSize: .25,
  obstacles: obstacles.map(o => ({ minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ, clearance: .06 })),
})
const vitalityDirector = new VitalityDirector({
  navigation: officeNavigation,
  seatAnchor: { x: workerAnchor.seatAnchor.x, z: workerAnchor.seatAnchor.z },
  seatForward: { x: seatFwdH.x, z: seatFwdH.z },
  standPoint: vitalityStandPoint,
  destinations: vitalityDestinations,
  walkSpeed: .85,
  agentRadius: .24,
  seed: 20261231,
  autoVitality: false,
  isWalkable: floorWalkable,
  seatLateral: { x: seatFwdH.z, z: -seatFwdH.x },
  aisleOffset: .68,
})
const vitalityDriver = new VitalityAvatarDriver()
let vitalityActive = false
let lastVitalityStatusText = ''

const navOverlay = new NavOverlay(scene, {
  bounds: { minX: -8.92, maxX: 9.02, minZ: -8.46, maxZ: 8.22 },
  obstacles,
  isWalkable: floorWalkable,
  cellSize: .25,
})
const isFollowCameraClear = (x: number, y: number, z: number) => {
  if (x < -8.85 || x > 9.0 || z < -8.35 || z > 8.15 || y < 1.56 || y > 3.05) return false
  if (Math.abs(z - -1.73) < .28 && x > 3.85 && x < 9.4) {
    const inDoor = x > 4.96 && x < 6.25
    if (!inDoor) return false
  }
  if (Math.abs(x - 4.17) < .28 && z > -8.85 && z < -1.65) return false
  return true
}
const followCam = new WalkFollowCamera({ isCameraClear: isFollowCameraClear, distance: 3.3, height: 1.86 })
let navFollowEnabled = true
let navClickMove = false
let navShowPath = true
let navShowGrid = false
let activeNavDestId = ''

function resetVitalityToSeat() {
  vitalityActive = false
  activeNavDestId = ''
  followCam.reset()
  vitalityDriver.reset()
  vitalityDirector.resetImmediateToSeat('type')
  lastVitalityStatusText = ''
}

function uiModeFromVitality(mode: VitalityMode): WorkerMode {
  if (mode === 'type' || mode === 'sit') return mode
  if (mode === 'desk-think') return 'think'
  if (mode === 'desk-raise') return 'raise'
  return 'stroll'
}

function toggleVitalityAuto() {
  if (current.kind !== 'vrm') {
    openWorkerPanel()
    setWorkerStatus('活力寻路动作支持 VRM 角色（小克、各 AI 角色或本地导入 VRM）。')
    return
  }
  const next = !vitalityDirector.getSnapshot().autoVitality
  vitalityDirector.setAutoVitality(next)
  vitalityActive = true
  if (!next) vitalityDirector.returnToDesk('type')
  openWorkerPanel()
  setWorkerStatus(next ? '已开启自动生活：会在打字、思考、举手与寻路休息之间自主切换。' : '已关闭自动生活，角色将返回工位打字。')
  updateWorkerUI()
}

type WorkerMode = 'idle' | 'sit' | 'type' | 'walk' | 'wave' | 'search' | 'wait' | 'error' | 'completed' | 'think' | 'raise' | 'greet' | 'cheer' | 'stroll'
type GenericRoleId = 'deepseek' | 'gpt' | 'gemini' | 'glm' | 'grok' | 'qwen' | 'kimi' | 'minimax' | 'doubao'
type CharId = 'claude' | 'sample' | GenericRoleId | 'custom'
type OfficeRoleDefinition = {
  id: Exclude<CharId, 'custom'>
  label: string
  file?: string
}
const officeRoleRegistry: readonly OfficeRoleDefinition[] = [
  { id: 'claude', label: '小克 · Claude' },
  { id: 'sample', label: '小折 · 原创示范' },
  { id: 'deepseek', label: 'DeepSeek', file: '01_DeepSeek_V7.vrm' },
  { id: 'gpt', label: 'GPT', file: '03_GPT_V2.vrm' },
  { id: 'gemini', label: 'Gemini', file: '04_Gemini_V2.vrm' },
  { id: 'glm', label: 'GLM', file: '05_GLM_V1.vrm' },
  { id: 'grok', label: 'Grok', file: '06_Grok_V1.vrm' },
  { id: 'qwen', label: 'Qwen', file: '07_Qwen_V1.vrm' },
  { id: 'kimi', label: 'Kimi', file: '08_Kimi_V1.vrm' },
  { id: 'minimax', label: 'MiniMax', file: '09_MiniMax_V2.vrm' },
  { id: 'doubao', label: '豆包', file: '10_豆包_V2.vrm' },
]
function deskModeFor(action: WorkerMode): 'sit' | 'type' | null {
  if (action === 'type') return 'type'
  if (action === 'sit') return 'sit'
  return null
}
type ActiveWorker = {
  kind: 'sample' | 'vrm'
  charId: CharId
  avatar: Avatar
  pose: DeskPose
  label: string
  versionLabel: string
  /** Pure skin-weight repairs applied to built-in AI roles (custom VRMs never get these). */
  roleRepair?: { limb: RoleLimbRepairReport | null; skirt: RoleSkirtRepairReport | null; body?: GeminiBodyRepairReport | null }
  skirtFix?: ClaudeSkirtCorrection
  nedoCloth?: NedoClothDriver
}

const disposedAvatars = new WeakSet<Avatar>()
const customAvatars = new Set<Avatar>()
const lifecycle = { vrmCreated: 0, vrmDisposed: 0, renderCount: 0, builtinClaudeCreated: 0 }
function disposeTrackedAvatar(av: Avatar) {
  if (disposedAvatars.has(av)) return
  disposedAvatars.add(av)
  av.root.removeFromParent()
  if (customAvatars.has(av)) {
    customAvatars.delete(av)
    lifecycle.vrmDisposed++
  }
  disposeAvatar(av)
}

const sampleRaw = createSample()
sampleRaw.root.userData.noBatch = true
sampleRaw.root.traverse(node => {
  if (node instanceof T.Mesh) {
    node.castShadow = true
    node.receiveShadow = true
  }
})
const sampleAvatar: Avatar = {
  root: sampleRaw.root,
  update: (t, action, face, physics) => sampleRaw.update(t, action, face, physics),
}

function buildSamplePose(): DeskPose {
  const bones = sampleRaw.bones as Record<string, T.Object3D>
  const fingers = sampleRaw.fingers as Record<'left' | 'right', T.Object3D[]>
  return createDeskPose({
    root: sampleRaw.root,
    bone: (role: BoneRole) => bones[role],
    afterBones: () => sampleRaw.root.updateMatrixWorld(true),
    handInfo: side => ({
      tipLocal: new T.Vector3(0, -1, 0),
      palmLocal: new T.Vector3(0, 0, 1),
      tipOffsetLocal: new T.Vector3(0, -0.08, 0.002),
      tipLength: 0.08,
      fingers: fingers[side],
    }),
  })
}

sampleRaw.root.position.set(0, 0, 0)
sampleRaw.root.rotation.set(0, 0, 0)
sampleRaw.update(0, 'idle', 'neutral', false)
const sampleWorker: ActiveWorker = {
  kind: 'sample',
  charId: 'sample',
  avatar: sampleAvatar,
  pose: buildSamplePose(),
  label: '小折',
  versionLabel: '原创示范角色',
}
let current: ActiveWorker = sampleWorker
let claudeWorker: ActiveWorker | null = null
let claudeFixReport: ClaudeFixReport | null = null
let claudeLoadPromise: Promise<ActiveWorker> | null = null
let defaultReady = false
let defaultError = ''
let workerMode: WorkerMode = 'type'
let workerTime = 0
let lastStats: PoseStats | null = null
let importTicket = 0

let geminiChairBlend = 0

function updateGeminiChairCollider(seated: boolean, dt: number) {
  const av = current.avatar
  if (!av.setChairCollider) return
  const target = seated ? 1 : 0
  if (dt > 0) geminiChairBlend += (target - geminiChairBlend) * Math.min(1, dt * 6)
  if (geminiChairBlend < 0.02) {
    geminiChairBlend = Math.max(0, geminiChairBlend)
    if (target === 0) { geminiChairBlend = 0; av.setChairCollider(false); return }
  }
  const seatA = workerAnchor.seatAnchor
  const fwd = workerStation.forward.clone().setY(0).normalize()
  const lat = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), fwd).normalize()
  // Backrest pad front sits ~0.17 m behind seatAnchor; horizontal capsules have radius 0.105 m -> axis at 0.275 m.
  const extraBack = (1 - geminiChairBlend) * 0.25
  const worldPos = seatA.clone().addScaledVector(fwd, -(0.275 + extraBack))
  worldPos.y = workerAnchor.seatTopY + 0.15
  const zAxis = fwd.clone()
  const xAxis = lat.clone()
  const yAxis = new T.Vector3().crossVectors(zAxis, xAxis).normalize()
  if (yAxis.y < 0) { xAxis.negate(); yAxis.crossVectors(zAxis, xAxis).normalize() }
  const worldQuat = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(xAxis, yAxis, zAxis))
  av.setChairCollider(geminiChairBlend > 0.02 || target === 1, worldPos, worldQuat)
}

function updateGeminiSpringsAfterPose(dt: number) {
  const av = current.avatar
  // Only Gemini uses manual post-IK spring stepping; other roles already step inside av.update().
  if (!av.updateSprings || current.charId !== 'gemini' || !av.manualSpring) return
  if (current.charId === 'gemini') {
    let seated: boolean
    if (vitalityActive) {
      const snap = vitalityDirector.getSnapshot()
      seated = !!snap.atDesk && (snap.standWeight ?? 0) < 0.25
    } else {
      seated = workerMode === 'type' || workerMode === 'sit'
    }
    updateGeminiChairCollider(seated, dt)
  }
  av.root.updateMatrixWorld(true)
  av.updateSprings(dt)
}

function updateWorkerPose(dt: number) {
  workerTime += Math.max(0, Math.min(dt, 0.1))
  if (vitalityActive && current.kind === 'vrm') {
    const snap = vitalityDirector.step(dt)
    const res = vitalityDriver.apply({
      avatar: current.avatar,
      pose: current.pose,
      anchor: workerAnchor,
      snapshot: snap,
      time: workerTime,
      dt,
      physics: true,
    })
    lastStats = res.stats
    if (res.measuredSeatRoot) vitalityDirector.setMeasuredSeatRoot(res.measuredSeatRoot.x, res.measuredSeatRoot.z)
    const uiMode = uiModeFromVitality(snap.mode)
    if (uiMode !== workerMode) {
      workerMode = uiMode
      updateWorkerUI()
    }
    if (snap.statusText !== lastVitalityStatusText) {
      lastVitalityStatusText = snap.statusText
      setWorkerStatus(snap.statusText)
    }
    updateGeminiSpringsAfterPose(dt)
    return
  }
  current.avatar.update(workerTime, workerMode, 'neutral', true, dt)
  const poseMode = deskModeFor(workerMode)
  if (!poseMode) {
    // DeskPose is an IK solver for the seated workstation. Skip it for
    // locomotion and gestures so the avatar motion profile remains visible.
    resetClaudeBakedSkirt(current.avatar.root)
    lastStats = null
    updateGeminiSpringsAfterPose(dt)
    return
  }
  lastStats = current.pose.apply(workerTime, poseMode, workerAnchor)
  current.skirtFix?.apply(poseMode, lastStats, workerAnchor)
  current.nedoCloth?.apply(dt, poseMode, lastStats, workerAnchor)
  updateGeminiSpringsAfterPose(dt)
}

scene.add(current.avatar.root)
updateWorkerPose(0)

function updateWorkerUI() {
  byId('worker-title').textContent = current.label
  byId('worker-sub').textContent = current.charId === 'claude'
    ? '内置小克（Claude 拟人） · VRM 1.0 · 场景设计工位'
    : current.charId === 'sample'
      ? '原创示范角色 · 场景设计工位'
      : current.charId === 'custom'
        ? current.versionLabel + ' · 本地导入 · 场景设计工位'
        : current.versionLabel + ' · 办公室 motion profile · 场景设计工位'
  byId('worker-credit').textContent = current.charId === 'claude'
    ? 'CC BY-NC-SA 4.0（非商业·同方式共享） · 角色设计 ZipZipPipe · 3D ApprenTice · VRM 转制 VA 贡献者 · 坐姿与打包形式改编，详见许可证.txt'
    : current.charId === 'sample'
      ? '项目原创示范角色小折 · 随项目代码提供'
      : '自定义本地 VRM 版权归模型原作者所有，请遵守其授权条款'
  byId('action-sit').setAttribute('aria-pressed', String(workerMode === 'sit'))
  byId('action-type').setAttribute('aria-pressed', String(workerMode === 'type'))
  const actionSelect = document.getElementById('worker-action') as HTMLSelectElement | null
  if (actionSelect) {
    const hasOpt = Array.from(actionSelect.options).some(o => o.value === workerMode)
    actionSelect.value = hasOpt ? workerMode : 'type'
    document.getElementById('vit-think')?.setAttribute('aria-pressed', String(workerMode === 'think'))
    document.getElementById('vit-raise')?.setAttribute('aria-pressed', String(workerMode === 'raise'))
  }
  document.getElementById('vit-auto')?.setAttribute('aria-pressed', String(vitalityDirector.getSnapshot().autoVitality))
  byId('worker-claude').setAttribute('aria-pressed', String(current.charId === 'claude'))
  byId('worker-demo').setAttribute('aria-pressed', String(current.charId === 'sample'))
  document.getElementById('worker-gemini')?.setAttribute('aria-pressed', String(current.charId === 'gemini'))
  const roleSelect = document.getElementById('worker-role') as HTMLSelectElement | null
  if (roleSelect) roleSelect.value = current.charId === 'custom' ? '' : current.charId
}

function setWorkerStatus(text: string, isError = false) {
  const el = byId('worker-status')
  el.textContent = text
  el.classList.toggle('error', isError)
}


function setNavCheckbox(id: string, value: boolean) {
  const el = document.getElementById(id) as HTMLInputElement | null
  if (el) el.checked = value
}

let navDestBtnCache: HTMLButtonElement[] | null = null
function syncNavButtons() {
  if (!navDestBtnCache) navDestBtnCache = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-nav-dest]'))
  for (const btn of navDestBtnCache) {
    const id = btn.dataset.navDest ?? ''
    const on = activeNavDestId && (id === activeNavDestId || (id === 'random' && activeNavDestId === 'random'))
    const val = String(!!on && vitalityActive && !vitalityDirector.atDesk)
    if (btn.getAttribute('aria-pressed') !== val) btn.setAttribute('aria-pressed', val)
  }
}

function triggerNavDestination(destId?: string): boolean {
  if (current.kind !== 'vrm') {
    setWorkerStatus('正在切换到 Gemini 猫猫以进行寻路走动…')
    void switchToOfficeRole('gemini').then(() => { if (current.kind === 'vrm') triggerNavDestination(destId) })
    return true
  }
  const explicitId = destId && destId !== 'random' ? destId : undefined
  const ok = vitalityDirector.triggerStroll(explicitId)
  if (!ok) {
    setWorkerStatus('该目的地当前不可达，角色保持原动作。', true)
    return false
  }
  vitalityActive = true
  activeNavDestId = destId || 'random'
  workerMode = 'stroll'
  updateWorkerUI()
  syncNavButtons()
  openWorkerPanel()
  setWorkerStatus(vitalityDirector.getSnapshot().statusText)
  return true
}

function walkCharacterTo(target: NavigationPoint): boolean {
  if (current.kind !== 'vrm') {
    void switchToOfficeRole('gemini').then(() => { if (current.kind === 'vrm') walkCharacterTo(target) })
    return true
  }
  const ok = vitalityDirector.walkToPoint(target, { label: '指定地点', stay: true })
  if (!ok) {
    navOverlay.flashAt(target, false, workerTime)
    setWorkerStatus('该点暂时无法规划路径（可能被障碍封住），角色保持当前动作。', true)
    return false
  }
  vitalityActive = true
  activeNavDestId = 'walkto'
  workerMode = 'stroll'
  navOverlay.flashAt(target, true, workerTime)
  updateWorkerUI()
  syncNavButtons()
  setWorkerStatus(`正在寻路前往 (${target.x.toFixed(1)}, ${target.z.toFixed(1)})…`)
  return true
}

function floorWalkFromScreen(clientX: number, clientY: number): boolean {
  const ray = computeCameraRay(clientX, clientY)
  if (!ray.valid || Math.abs(ray.dir.y) < 1e-4) return false
  const t = (workerAnchor.floorY - ray.origin.y) / ray.dir.y
  if (t <= 0.1 || t > 50) return false
  const hit = ray.origin.clone().addScaledVector(ray.dir, t)
  const p = { x: hit.x, z: hit.z }
  if (!floorWalkable(p.x, p.z)) {
    navOverlay.flashAt(p, false, workerTime)
    setWorkerStatus('点击处位于桌椅/墙体障碍内，请点选可通行的地面。', true)
    return true
  }
  walkCharacterTo(p)
  return true
}

const navDestButtons = document.querySelectorAll<HTMLButtonElement>('[data-nav-dest]')
navDestButtons.forEach(btn => {
  btn.onclick = () => {
    const id = btn.dataset.navDest || 'random'
    triggerNavDestination(id)
  }
})
document.getElementById('worker-gemini')?.addEventListener('click', () => { void switchToOfficeRole('gemini') })

const navFollowInput = document.getElementById('nav-follow') as HTMLInputElement | null
navFollowInput?.addEventListener('change', () => {
  navFollowEnabled = !!navFollowInput.checked
  if (!navFollowEnabled) followCam.reset()
})
const navClickInput = document.getElementById('nav-click-move') as HTMLInputElement | null
navClickInput?.addEventListener('change', () => {
  navClickMove = !!navClickInput.checked
  canvas.style.cursor = navClickMove ? 'crosshair' : ''
  if (navClickMove) setWorkerStatus('已开启「点地移动」：点击任意可通行地面，角色会用 A* 走过去。')
})
const navPathInput = document.getElementById('nav-show-path') as HTMLInputElement | null
navPathInput?.addEventListener('change', () => {
  navShowPath = !!navPathInput.checked
  navOverlay.setShowPath(navShowPath)
})
const navGridInput = document.getElementById('nav-grid-debug') as HTMLInputElement | null
navGridInput?.addEventListener('change', () => {
  navShowGrid = !!navGridInput.checked
  navOverlay.setShowGrid(navShowGrid)
})


function setWorkerAction(mode: WorkerMode) {
  if (VITALITY_UI_MODES.has(mode)) {
    if (current.kind !== 'vrm') {
      const fallback: Record<string, WorkerMode> = { think: 'search', raise: 'wave', greet: 'wave', cheer: 'completed', stroll: 'walk' }
      vitalityActive = false
      workerMode = fallback[mode] ?? 'type'
      updateWorkerUI()
      updateWorkerPose(0)
      return
    }
    vitalityActive = true
    if (mode === 'think') vitalityDirector.triggerThink()
    else if (mode === 'raise') vitalityDirector.triggerRaiseHand()
    else if (mode === 'greet') vitalityDirector.triggerWave()
    else if (mode === 'cheer') vitalityDirector.triggerCheer()
    else if (mode === 'stroll') {
      if (!vitalityDirector.triggerStroll()) {
        vitalityActive = false
        vitalityDirector.resetImmediateToSeat('type')
        setWorkerStatus('当前暂时无法规划散步路线，角色继续留在工位打字。')
      }
    }
    workerMode = mode
    updateWorkerUI()
    updateWorkerPose(0)
    renderer.shadowMap.needsUpdate = true
    return
  }
  // Legacy actions (including 'type' and 'sit') run their original code path untouched.
  vitalityActive = false
  activeNavDestId = ''
  vitalityDriver.reset()
  vitalityDirector.resetImmediateToSeat(mode === 'sit' ? 'sit' : 'type')
  lastVitalityStatusText = ''
  workerMode = mode
  updateWorkerUI()
  updateWorkerPose(0)
  renderer.shadowMap.needsUpdate = true
}

// ---------------------------------------------------------------------------
// Camera roaming and focus-on-workstation modes.
// ---------------------------------------------------------------------------
const keys = new Set<string>()
let target: Workstation | undefined
let focused = false
let focusTarget = new T.Vector3()
let orbitYaw = 0
let orbitPitch = 0
let orbitDist = 1.8
let savedRoamView: { pos: T.Vector3; rot: T.Euler } | null = null
const forward = new T.Vector3()
const delta = new T.Vector3()
const baseSeat = workerStation.seatAnchor

const presets = {
  close: {
    pos: baseSeat.clone().add(new T.Vector3(-1.58, 0.83, 1.2)),
    target: baseSeat.clone().add(new T.Vector3(0.02, 0.45, 0.5)),
  },
  front: {
    pos: baseSeat.clone().add(new T.Vector3(-1.4, 0.79, 1.6)),
    target: baseSeat.clone().add(new T.Vector3(0, 0.47, 0.6)),
  },
}
// Initial / entry view: proven unobstructed west-aisle camera (passes head and hand visibility, monitor click and mobile checks).
const entryPos = baseSeat.clone().add(new T.Vector3(-1.66, 0.89, 1.35))
const entryTarget = baseSeat.clone().add(new T.Vector3(0, 0.49, 0.37))

function rotateHoriz(v: T.Vector3, angle: number) {
  const c = Math.cos(angle), s = Math.sin(angle)
  return new T.Vector3(v.x * c + v.z * s, 0, -v.x * s + v.z * c)
}

function syncFocusState() {
  byId('office').classList.toggle('is-focused', focused)
}

function applyOrbitCamera() {
  const cp = new T.Vector3(
    Math.sin(orbitYaw) * Math.cos(orbitPitch),
    Math.sin(orbitPitch),
    Math.cos(orbitYaw) * Math.cos(orbitPitch),
  ).multiplyScalar(orbitDist).add(focusTarget)
  if (cp.y >= 0.6) {
    camera.position.copy(cp)
  }
  const lookPt = focusTarget.clone()
  if (innerWidth < innerHeight) lookPt.y -= 0.07
  camera.lookAt(lookPt)
  camera.updateMatrixWorld(true)
}

function applyEntryView() {
  camera.position.copy(entryPos)
  camera.lookAt(entryTarget)
  camera.updateMatrixWorld(true)
}

function openWorkerPanel() {
  closeDesk()
  workerPanel.hidden = false
  updateWorkerUI()
}

function closeWorkerPanel() {
  workerPanel.hidden = true
}

function focusOnWorker(preset: 'close' | 'front' = 'close') {
  if (!focused) {
    savedRoamView = { pos: camera.position.clone(), rot: camera.rotation.clone() }
    focused = true
  }
  syncFocusState()
  let p = presets[preset]
  if (preset === 'front' && lastStats) {
    // True/near-front close portrait along the face's gaze direction (looking at monitor):
    // camera sits between person and monitor (monitor behind camera), face large and clear.
    const ff = lastStats.faceForward
    const g = new T.Vector3(ff.x, 0, ff.z)
    if (g.lengthSq() < 1e-8) g.copy(lastStats.forward)
    g.normalize()
    const dirFromFace = rotateHoriz(g, -0.06).normalize()
    const target = lastStats.facePoint.clone()
    const pos = target.clone().addScaledVector(dirFromFace, 0.6)
    // Keep the portrait camera near the face midpoint. A high close-up angle
    // makes the lower jaw project like a long triangle even after skin repair.
    pos.y = target.y + 0.02
    p = { pos, target }
  }
  focusTarget.copy(p.target)
  const off = p.pos.clone().sub(focusTarget)
  orbitDist = off.length()
  orbitPitch = Math.asin(Math.max(-1, Math.min(1, off.y / orbitDist)))
  orbitYaw = Math.atan2(off.x, off.z)
  applyOrbitCamera()
  openWorkerPanel()
  renderer.shadowMap.needsUpdate = true
}

function restoreRoam(toEntry = false) {
  focused = false
  syncFocusState()
  keys.clear()
  closeWorkerPanel()
  if (toEntry) {
    applyEntryView()
  } else if (savedRoamView && clearAt(savedRoamView.pos.x, savedRoamView.pos.z)) {
    camera.position.copy(savedRoamView.pos)
    camera.rotation.set(savedRoamView.rot.x, savedRoamView.rot.y, savedRoamView.rot.z, 'YXZ')
  } else {
    camera.position.copy(presets.close.pos)
    camera.lookAt(presets.close.target)
  }
  camera.updateMatrixWorld(true)
}

function reset() {
  keys.clear()
  closeDesk()
  focused = false
  syncFocusState()
  savedRoamView = null
  closeWorkerPanel()
  applyEntryView()
}

function exitFocusForMove() {
  if (!focused) return
  focused = false
  if (!clearAt(camera.position.x, camera.position.z)) {
    camera.position.copy(presets.close.pos)
    camera.lookAt(presets.close.target)
  }
  syncFocusState()
}
byId('reset').onclick = reset
reset()

// ---------------------------------------------------------------------------
// Local VRM import with pre-flight validation, safe swap and resource disposal.
// ---------------------------------------------------------------------------
function fileLabel(name: string) {
  const base = name.replace(/\.vrm$/i, '').trim()
  return base || '本地 VRM'
}

function buildVrmWorker(av: Avatar, label: string, charId: 'claude' | GenericRoleId | 'custom', versionLabel?: string): ActiveWorker {
  const pose = charId === 'claude'
    ? createClaudeCleanPose({
      root: av.root,
      humanBone: role => av.humanBone ? av.humanBone(role as VRMHumanBoneName) : null,
      rawBone: role => av.rawBone ? av.rawBone(role as VRMHumanBoneName) : null,
      syncBones: av.syncBones,
    })
    : createDeskPose({
      root: av.root,
      bone: role => av.humanBone ? av.humanBone(role as VRMHumanBoneName) : null,
      afterBones: () => {
        if (av.syncBones) av.syncBones()
        else av.root.updateMatrixWorld(true)
      },
    }, charId === 'gemini'
      // Gemini 坐姿：限制上身额外前倾避免胸骨大幅前倾（原默认上限 0.48 rad=27.5° 会把带胸骨权重的下巴拽长；
      // 实测 maxExtraLean=0.10 手腕 IK 误差仍为 0mm，配平滑下巴权重保持原有圆润脸型）。其他角色保持原参数。
      ? { maxExtraLean: 0.10, gazeVyType: -0.06, gazeVySit: -0.04 }
      : undefined)
  return {
    kind: 'vrm',
    charId,
    avatar: av,
    pose,
    label,
    versionLabel: versionLabel ?? av.version ?? 'VRM',
  }
}

function activateBuiltIn(next: ActiveWorker, statusText?: string) {
  if (current !== next) {
    const prev = current
    prev.avatar.root.removeFromParent()
    if (prev.kind === 'vrm' && prev.charId !== 'claude') disposeTrackedAvatar(prev.avatar)
    if (next.charId === 'sample') sampleRaw.root.scale.set(1, 1, 1)
    current = next
    scene.add(current.avatar.root)
  }
  resetVitalityToSeat()
  updateWorkerPose(0)
  updateWorkerUI()
  if (statusText) setWorkerStatus(statusText)
  renderer.shadowMap.needsUpdate = true
}

function roleDefinition(id: Exclude<CharId, 'custom'>) {
  return officeRoleRegistry.find(role => role.id === id)
}

function roleAssetUrls(file: string): string[] {
  const rel = `AI-Avatars/VRM/${encodeURIComponent(file).replace(/%2F/g, '/')}`
  const raw = `https://raw.githubusercontent.com/wobenshiwomu/Ancient-office/master/${rel}`
  const urls: string[] = []
  // Prefer same-origin assets: self-hosted/tunnel previews and full checkouts serve
  // AI-Avatars/VRM alongside the page; fall back to raw GitHub when they are absent
  // (e.g. the standalone offline office.html opened via file://).
  try {
    if (location.protocol !== 'about:') urls.push(new URL(rel, location.href).href)
  } catch {
    // ignore malformed base URL and rely on the raw fallback
  }
  urls.push(raw)
  return urls
}

async function loadOfficeRole(id: GenericRoleId): Promise<ActiveWorker> {
  const definition = roleDefinition(id)
  if (!definition?.file) throw new Error(`未配置角色模型：${id}`)
  let response: Response | null = null
  const failures: string[] = []
  for (const url of roleAssetUrls(definition.file)) {
    try {
      const candidate = await fetch(url)
      if (candidate.ok) {
        response = candidate
        break
      }
      failures.push(`${candidate.status} ${url}`)
    } catch (error) {
      failures.push(`${error instanceof Error ? error.message : String(error)} ${url}`)
    }
  }
  if (!response) throw new Error(`角色模型请求失败（${failures.join('；')}）：${definition.label}`)
  const rawBytes = await response.arrayBuffer()
  const bytes = id === 'gemini' ? patchGeminiSpringGlb(rawBytes) : rawBytes
  const avatar = await openVRM(new File([bytes], definition.file, { type: 'model/gltf-binary' }))
  lifecycle.vrmCreated++
  if (id === 'gemini') {
    avatar.manualSpring = true
    geminiChairBlend = 1
    // Gemini baked shell uses opaque continuous geometry with DoubleSide flagged: enable backface culling
    // on main body material to avoid shading internal backfaces (verified pixel-identical on hair/skirt/body).
    avatar.root.traverse(obj => {
      const m = obj as T.Mesh
      if (!m.isMesh || m.name === 'Mouth interior') return
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      mats.forEach(mt => {
        if (mt.side === T.DoubleSide) { mt.side = T.FrontSide; mt.needsUpdate = true }
      })
    })
  }
  customAvatars.add(avatar)
  let worker: ActiveWorker
  try {
    // Gemini 猫猫原模型袖口/裙摆/膝部本身很干净，旧通用 repairRoleLimb/repairRoleSkirt 反而会在
    // 袖口与腰臀布料制造尖刺、在膝周拉起蕾丝碎片。对 Gemini 仅应用最小下巴纯权重修复
    //（约 921 个顶点，只归一 chin/jaw 混入胸/颈的权重），跳过旧的两个运行时补丁。
    let limbReport: RoleLimbRepairReport | null = null
    let skirtReport: RoleSkirtRepairReport | null = null
    let bodyReport: GeminiBodyRepairReport | null = null
    if (id === 'gemini') {
      try {
        bodyReport = repairGeminiBody('gemini', avatar)
      } catch (error) {
        console.warn('Gemini 下巴纯权重修复失败，保留原始权重：', error)
      }
    } else {
      try {
        limbReport = repairRoleLimb(id, avatar)
      } catch (error) {
        console.warn('角色大臂/袖口权重修复失败，保留原始权重：', error)
      }
    }
    worker = buildVrmWorker(avatar, definition.label, id, `${avatar.version ?? 'VRM'} · ${avatar.motionProfile ?? 'default'}`)
    avatar.update(workerTime, workerMode, 'neutral', false, 0)
    const stats = worker.pose.apply(workerTime, deskModeFor(workerMode) ?? 'sit', workerAnchor)
    if (!Number.isFinite(stats.hipMid.y) || !Number.isFinite(stats.head.y) || stats.hipMid.lengthSq() === 0) throw new Error('pose')
    if (id !== 'gemini') {
      try {
        skirtReport = repairRoleSkirt(id, avatar)
      } catch (error) {
        console.warn('角色裙摆/下体权重修复失败，保留原始权重：', error)
      }
    }
    worker.roleRepair = { limb: limbReport, skirt: skirtReport, body: bodyReport }
  } catch (error) {
    disposeTrackedAvatar(avatar)
    throw error
  }
  return worker
}

async function switchToOfficeRole(id: GenericRoleId) {
  const token = ++importTicket
  const definition = roleDefinition(id)
  if (!definition) return
  openWorkerPanel()
  setWorkerStatus(`正在本机加载 ${definition.label}…`)
  let worker: ActiveWorker
  try {
    worker = await loadOfficeRole(id)
  } catch (error) {
    if (token === importTicket) setWorkerStatus(`角色加载失败，已保留当前角色：${error instanceof Error ? error.message : String(error)}`, true)
    return
  }
  if (token !== importTicket) {
    disposeTrackedAvatar(worker.avatar)
    return
  }
  activateBuiltIn(worker, `已切换到 ${definition.label}（${worker.versionLabel}）。`)
  focusOnWorker('close')
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function loadBuiltInClaude(): Promise<ActiveWorker> {
  if (claudeWorker) return claudeWorker
  if (claudeLoadPromise) return claudeLoadPromise
  const task = (async () => {
    if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持 DecompressionStream，请换新版浏览器')
    // Prefer the rig-fixed model when the build embedded it; fall back to the original block.
    const rigTag = document.getElementById('claude-rig-b64')
    const tag = rigTag && (rigTag.textContent || '').length > 1000 ? rigTag : document.getElementById('claude-vrm-b64')
    const b64 = tag?.textContent || ''
    if (b64.length < 1000) throw new Error('离线页面缺少内置小克压缩数据块')
    const gzBytes = base64ToBytes(b64)
    const stream = new Blob([gzBytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
    const rawBuf = await new Response(stream).arrayBuffer()
    const expectedRaw = Number(tag?.getAttribute('data-raw-bytes') || rawBuf.byteLength)
    if (rawBuf.byteLength !== expectedRaw) throw new Error('内置模型解压长度不匹配')
    const headBytes = Array.from(new Uint8Array(rawBuf, 0, 4)).map(c => String.fromCharCode(c)).join('')
    if (headBytes !== 'glTF') throw new Error('内置模型不是有效的 GLB/VRM')
    const file = new File([rawBuf], 'Claude-小克.vrm', { type: 'model/gltf-binary' })
    const av = await openVRM(file)
    const sampleColor = createClaudeTextureSampler(av.root)
    claudeFixReport = fixBuiltinClaude(av.root, name => av.humanBone ? av.humanBone(name) : null, av.rawBone, { sampleColor: sampleColor ?? undefined })
    av.root.userData.noBatch = true
    av.root.traverse(node => {
      if (node instanceof T.Mesh) {
        node.castShadow = true
        node.receiveShadow = true
      }
    })
    const worker = buildVrmWorker(av, '小克', 'claude', (av.version ?? 'VRM 1.0') + ' · CC BY-NC-SA 4.0')
    try {
      av.update(0, workerMode, 'neutral', false, 0)
      const poseMode = deskModeFor(workerMode) ?? 'sit'
      const st = worker.pose.apply(0, poseMode, workerAnchor)
      if (!claudeFixReport?.ok || !Number.isFinite(st.hipMid.y) || !Number.isFinite(st.head.y) || st.hipMid.lengthSq() === 0) throw new Error('pose/weight-fix')
    } catch (err) {
      disposeAvatar(av)
      throw err
    }
    lifecycle.builtinClaudeCreated++
    claudeWorker = worker
    return worker
  })()
  claudeLoadPromise = task.catch(err => {
    claudeLoadPromise = null
    throw err
  })
  return claudeLoadPromise
}

async function switchToClaude() {
  const token = ++importTicket
  if (current.charId === 'claude') {
    updateWorkerUI()
    setWorkerStatus('当前已是小克在 01 工位在岗。')
    return
  }
  if (claudeWorker) {
    activateBuiltIn(claudeWorker, '已切回小克（本机缓存复用，CC BY-NC-SA 4.0 非商业模型）。')
    return
  }
  openWorkerPanel()
  setWorkerStatus('正在本机加载内置小克…')
  let w: ActiveWorker
  try {
    w = await loadBuiltInClaude()
  } catch (err) {
    if (token === importTicket) {
      setWorkerStatus('内置小克加载失败，已保留当前角色：' + (err instanceof Error ? err.message : String(err)), true)
    }
    return
  }
  if (token !== importTicket) return
  activateBuiltIn(w, '已切回小克（CC BY-NC-SA 4.0 非商业使用）。')
}

function switchToSample() {
  importTicket++
  if (current.charId === 'sample') {
    updateWorkerPose(0)
    updateWorkerUI()
    setWorkerStatus('当前已是原创示范角色小折。')
    return
  }
  const hadCustom = current.charId === 'custom'
  activateBuiltIn(sampleWorker, hadCustom ? '已切回原创示范角色小折，导入的自定义 VRM 模型资源已释放。' : '已切换到原创示范角色小折。')
}

async function importVRMFile(file: File) {
  if (!/\.vrm$/i.test(file.name)) {
    openWorkerPanel()
    setWorkerStatus('请选择 .vrm 格式的本地模型文件。已保留当前角色。', true)
    return
  }
  if (file.size <= 0 || file.size > 512 * 1024 * 1024) {
    openWorkerPanel()
    setWorkerStatus('文件为空或过大（上限 512 MB）。已保留当前角色。', true)
    return
  }
  const token = ++importTicket
  openWorkerPanel()
  setWorkerStatus('正在本机读取「' + file.name + '」…')

  let av: Avatar
  try {
    av = await openVRM(file)
  } catch {
    if (token === importTicket) {
      setWorkerStatus('无法读取「' + file.name + '」：请使用内嵌贴图的 VRM 0.x 或 1.0 文件。已保留当前角色。', true)
    }
    return
  }
  lifecycle.vrmCreated++
  customAvatars.add(av)
  if (token !== importTicket) {
    disposeTrackedAvatar(av)
    return
  }

  // Pre-flight pose check before touching the currently displayed character.
  let candidate: ActiveWorker
  try {
    candidate = buildVrmWorker(av, fileLabel(file.name), 'custom')
    av.update(workerTime, workerMode, 'neutral', false, 0)
    const stats = candidate.pose.apply(workerTime, deskModeFor(workerMode) ?? 'sit', workerAnchor)
    if (!Number.isFinite(stats.hipMid.y) || !Number.isFinite(stats.head.y) || stats.hipMid.lengthSq() === 0) {
      throw new Error('Non-finite pose')
    }
  } catch {
    disposeTrackedAvatar(av)
    if (token === importTicket) {
      setWorkerStatus('该模型的骨骼无法适配当前工位。已保留当前角色。', true)
    }
    return
  }

  const previous = current
  previous.avatar.root.removeFromParent()
  if (previous.charId === 'custom') disposeTrackedAvatar(previous.avatar)

  current = candidate
  av.root.userData.noBatch = true
  scene.add(av.root)
  resetVitalityToSeat()
  updateWorkerPose(0)
  updateWorkerUI()
  setWorkerStatus('已加载「' + file.name + '」（' + current.versionLabel + '），仅在本机内存使用，不请求外部资源。')
  focusOnWorker('close')
  renderer.shadowMap.needsUpdate = true
}

byId('focus-01').onclick = () => focusOnWorker('close')
byId('panel-focus-01').onclick = () => focusOnWorker('close')
byId('close-worker').onclick = () => restoreRoam()
byId('roam-restore').onclick = () => restoreRoam()
byId('action-sit').onclick = () => setWorkerAction('sit')
byId('action-type').onclick = () => setWorkerAction('type')
byId('walk-stop-btn').onclick = () => {
  if (current.kind === 'vrm' && vitalityActive && !vitalityDirector.atDesk) {
    vitalityDirector.returnToDesk('type')
    activeNavDestId = ''
    setWorkerStatus('正在返回工位坐下打字…')
    renderer.shadowMap.needsUpdate = true
  } else {
    setWorkerAction('type')
    setWorkerStatus('已回工位坐下打字。')
  }
}
document.querySelectorAll<HTMLButtonElement>('[data-vit-action]').forEach(btn => {
  btn.onclick = () => {
    const action = btn.dataset.vitAction || ''
    if (action === 'auto') toggleVitalityAuto()
    else setWorkerAction(action as WorkerMode)
  }
})
const workerActionSelect = document.getElementById('worker-action') as HTMLSelectElement | null
workerActionSelect?.addEventListener('change', () => setWorkerAction(workerActionSelect.value as WorkerMode))
byId('view-close').onclick = () => focusOnWorker('close')
byId('view-front').onclick = () => focusOnWorker('front')
byId('worker-import').onclick = () => {
  workerFileInput.value = ''
  workerFileInput.click()
}
byId('worker-claude').onclick = () => void switchToClaude()
byId('worker-demo').onclick = () => switchToSample()
workerFileInput.onchange = () => {
  const file = workerFileInput.files?.[0]
  workerFileInput.value = ''
  if (file) void importVRMFile(file)
}
const workerRoleSelect = document.getElementById('worker-role') as HTMLSelectElement | null
workerRoleSelect?.addEventListener('change', () => {
  const id = workerRoleSelect.value as Exclude<CharId, 'custom'>
  if (id === 'sample') switchToSample()
  else if (id === 'claude') void switchToClaude()
  else if (officeRoleRegistry.some(role => role.id === id)) void switchToOfficeRole(id as GenericRoleId)
})

// Default resident of office.html: built-in Xiao Ke seated typing at station 01.
// Show sample immediately for instant first paint, then swap once VRM is parsed
// unless the user already made a different choice in the meantime.
const bootTicket = importTicket
const bootSearch = new URLSearchParams(location.search)
const bootIsGeminiPath = location.pathname.endsWith('/gemini') || location.pathname.endsWith('/gemini.html') || location.hash === '#gemini'
const bootRoleParam = bootSearch.get('role') ?? (bootIsGeminiPath ? 'gemini' : null)
if (bootRoleParam && (bootRoleParam === 'gemini' || officeRoleRegistry.some(r => r.id === bootRoleParam && r.file))) {
  void switchToOfficeRole(bootRoleParam as GenericRoleId).then(() => {
    if (current.charId === bootRoleParam) openWorkerPanel()
  })
}
void loadBuiltInClaude().then(w => {
  defaultReady = true
  defaultError = ''
  if (importTicket !== bootTicket) return
  activateBuiltIn(w, '小克已在 01 工位上岗打字（CC BY-NC-SA 4.0 非商业使用）。')
}).catch((err: unknown) => {
  defaultReady = true
  defaultError = err instanceof Error ? err.message : String(err)
  setWorkerStatus('内置小克加载失败，暂以小折在岗：' + defaultError, true)
})

window.addEventListener('dragover', e => {
  e.preventDefault()
  byId('worker-drop').hidden = false
})
window.addEventListener('dragleave', e => {
  if (!e.relatedTarget) byId('worker-drop').hidden = true
})
window.addEventListener('drop', e => {
  e.preventDefault()
  byId('worker-drop').hidden = true
  const file = e.dataTransfer?.files?.[0]
  if (file) void importVRMFile(file)
})

window.addEventListener('pagehide', e => {
  if (e.persisted) return
  importTicket++
  if (current.charId === 'custom') disposeTrackedAvatar(current.avatar)
  if (claudeWorker) {
    claudeWorker.skirtFix?.dispose()
    claudeWorker.nedoCloth?.dispose()
    disposeTrackedAvatar(claudeWorker.avatar)
  }
})

// ---------------------------------------------------------------------------
// Original interactions: panels, prompt, keyboard, touch pad, pointer, walking.
// ---------------------------------------------------------------------------
function updateFocus() {
  camera.getWorldDirection(forward)
  let score = .82
  let selected: Workstation | undefined
  for (const desk of workstations) {
    delta.subVectors(desk.position, camera.position)
    const distance = delta.length()
    if (distance > 3.1 || (desk.seat.z - desk.position.z) * delta.z > 0) continue
    const next = forward.dot(delta.normalize()) - distance * .019
    if (next > score) {
      score = next
      selected = desk
    }
  }
  target = selected
  prompt.hidden = focused || !target || !panel.hidden
  if (target) byId('prompt-label').textContent = '查看工位 · ' + stations[target.id].name
}
function showDesk(desk = target) {
  if (!desk) return
  const touchOrPortrait = desk.id === 0 && (
    (typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || matchMedia('(any-pointer: coarse)').matches))
    || (innerWidth <= 640 && innerHeight > innerWidth)
  )
  if (touchOrPortrait) {
    focusOnWorker('close')
    return
  }
  const info = stations[desk.id]
  byId('desk-code').textContent = String(desk.id + 1).padStart(2, '0') + ' / ' + info.english
  byId('desk-title').textContent = info.name
  byId('desk-description').textContent = info.description
  byId('desk-worker-entry').hidden = desk.id !== 0
  closeWorkerPanel()
  panel.hidden = false
  prompt.hidden = true
}
function closeDesk() {
  panel.hidden = true
}
prompt.onclick = () => showDesk()
byId('close-panel').onclick = closeDesk

const movement = ['KeyW','KeyS','KeyA','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ShiftLeft','ShiftRight']
window.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  if (e.code === 'Escape') {
    if (!panel.hidden) closeDesk()
    else restoreRoam()
  }
  if (e.code === 'KeyE' && !e.repeat) panel.hidden ? showDesk() : closeDesk()
  if (movement.includes(e.code)) {
    e.preventDefault()
    keys.add(e.code)
    if (!panel.hidden) closeDesk()
    exitFocusForMove()
  }
})
window.addEventListener('keyup', e => keys.delete(e.code))
window.addEventListener('blur', () => { keys.clear(); resetJoystick() })
// Virtual thumbstick on mobile: replaces 4-way directional buttons with analog 360-degree stick
const touchPadEl = document.getElementById('touch-pad')
const joyKnobEl = document.getElementById('joy-knob')
const joyState = { x: 0, y: 0, active: false, pointerId: -1 }

function resetJoystick() {
  joyState.x = 0
  joyState.y = 0
  joyState.active = false
  joyState.pointerId = -1
  touchPadEl?.classList.remove('is-dragging')
  if (joyKnobEl) joyKnobEl.style.transform = 'translate3d(0, 0, 0)'
}

function updateJoystickFromPointer(clientX: number, clientY: number) {
  if (!touchPadEl) return
  const r = touchPadEl.getBoundingClientRect()
  const cx = r.left + r.width / 2
  const cy = r.top + r.height / 2
  const maxTravel = r.width * 0.33
  let dx = clientX - cx
  let dy = clientY - cy
  const dist = Math.hypot(dx, dy)
  if (dist > maxTravel && dist > 1e-6) {
    dx = (dx / dist) * maxTravel
    dy = (dy / dist) * maxTravel
  }
  if (joyKnobEl) joyKnobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`
  const nx = dx / maxTravel
  const ny = -dy / maxTravel
  const mag = Math.hypot(nx, ny)
  const dead = 0.14
  if (mag < dead) {
    joyState.x = 0
    joyState.y = 0
  } else {
    const scaled = Math.min(1, (mag - dead) / (1 - dead)) / mag
    joyState.x = nx * scaled
    joyState.y = ny * scaled
  }
}

touchPadEl?.addEventListener('pointerdown', e => {
  e.preventDefault()
  e.stopPropagation()
  try { touchPadEl.setPointerCapture(e.pointerId) } catch { /* synthetic events */ }
  joyState.pointerId = e.pointerId
  joyState.active = true
  touchPadEl.classList.add('is-dragging')
  closeDesk()
  exitFocusForMove()
  updateJoystickFromPointer(e.clientX, e.clientY)
})
touchPadEl?.addEventListener('pointermove', e => {
  if (joyState.pointerId !== e.pointerId) return
  e.preventDefault()
  updateJoystickFromPointer(e.clientX, e.clientY)
})
const endJoy = (e: PointerEvent) => {
  if (joyState.pointerId !== e.pointerId) return
  resetJoystick()
}
touchPadEl?.addEventListener('pointerup', endJoy)
touchPadEl?.addEventListener('pointercancel', endJoy)
touchPadEl?.addEventListener('lostpointercapture', endJoy)

// Mobile portrait helper: toggle fullscreen + orientation lock('portrait') with graceful fallback
const btnLandscape = document.getElementById('btn-landscape')

function updateOrientationButtonText() {
  if (btnLandscape) btnLandscape.textContent = document.fullscreenElement ? '退出全屏' : '切换竖屏'
}

btnLandscape?.addEventListener('click', async e => {
  e.stopPropagation()
  if (document.fullscreenElement) {
    try { await document.exitFullscreen() } catch { /* browser policy may reject exitFullscreen */ }
    try { screen.orientation?.unlock?.() } catch { /* unsupported orientation unlock */ }
    updateOrientationButtonText()
    return
  }
  try {
    if (document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen()
    }
  } catch { /* browser policy may reject fullscreen */ }
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('portrait')
    }
  } catch { /* iOS or embedded browser may disallow programmatic orientation lock */ }
  updateOrientationButtonText()
})
document.addEventListener('fullscreenchange', () => {
  updateOrientationButtonText()
  if (!document.fullscreenElement) {
    try { screen.orientation?.unlock?.() } catch { /* ignore */ }
  }
})
updateOrientationButtonText()

const inputDiag = {
  pointerDown: 0, pointerUp: 0, mouseDown: 0, mouseUp: 0, click: 0,
  lastDownXY: null as number[] | null,
  lastClickDistance: -1,
  lastClickSelected: -1,
  lastClickKind: 'none',
  lastClickHitDesc: '',
}
let drag: { id: number; x: number; y: number; length: number } | null = null
let downScreen: { x: number; y: number } | null = null
function markPress(x: number, y: number) {
  downScreen = { x, y }
  inputDiag.lastDownXY = [x, y]
}
canvas.onpointerdown = e => {
  inputDiag.pointerDown++
  if (e.button !== 0 || drag) return
  markPress(e.clientX, e.clientY)
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, length: 0 }
  try { canvas.setPointerCapture(e.pointerId) } catch { /* drag still tracked on element */ }
  closeDesk()
}
canvas.addEventListener('mousedown', e => {
  inputDiag.mouseDown++
  if (e.button !== 0) return
  if (!downScreen || Math.hypot(e.clientX - downScreen.x, e.clientY - downScreen.y) > 0.01) {
    markPress(e.clientX, e.clientY)
  }
  closeDesk()
})
canvas.onpointermove = e => {
  if (!drag || e.pointerId !== drag.id) return
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y
  drag.x = e.clientX
  drag.y = e.clientY
  drag.length += Math.hypot(dx, dy)
  const sensitivity = e.pointerType === 'touch' ? .006 : .004
  if (focused) {
    const nextYaw = orbitYaw - dx * sensitivity * 1.4
    const nextPitch = Math.max(-0.1, Math.min(0.95, orbitPitch + dy * sensitivity))
    const cp = new T.Vector3(
      Math.sin(nextYaw) * Math.cos(nextPitch),
      Math.sin(nextPitch),
      Math.cos(nextYaw) * Math.cos(nextPitch),
    ).multiplyScalar(orbitDist).add(focusTarget)
    if (cp.y >= 0.6) {
      orbitYaw = nextYaw
      orbitPitch = nextPitch
      applyOrbitCamera()
    }
  } else {
    if (drag.length > 5 && followCam.currentWeight > 0) followCam.reset()
    camera.rotation.y -= dx * sensitivity
    camera.rotation.x = T.MathUtils.clamp(camera.rotation.x - dy * sensitivity, -1.37, 1.32)
  }
}
const clickRaycaster = new T.Raycaster()

// Build pinhole camera ray directly from world basis vectors (avoids unproject
// and projectionMatrixInverse issues), then verify all coordinates are finite.
function computeCameraRay(clientX: number, clientY: number) {
  camera.updateMatrixWorld(true)
  const rect = canvas.getBoundingClientRect()
  const e = camera.matrixWorld.elements
  const origin = new T.Vector3(e[12], e[13], e[14])
  const right = new T.Vector3(e[0], e[1], e[2]).normalize()
  const up = new T.Vector3(e[4], e[5], e[6]).normalize()
  const viewDir = new T.Vector3(-e[8], -e[9], -e[10]).normalize()
  const nx = ((clientX - rect.left) / rect.width) * 2 - 1
  const ny = 1 - ((clientY - rect.top) / rect.height) * 2
  const tanHalf = Math.tan(T.MathUtils.degToRad(camera.fov) * 0.5)
  const dir = viewDir.clone()
    .addScaledVector(right, nx * tanHalf * camera.aspect)
    .addScaledVector(up, ny * tanHalf)
    .normalize()
  const valid = Number.isFinite(clientX) && Number.isFinite(clientY) && rect.width > 0 && rect.height > 0 && [origin.x, origin.y, origin.z, dir.x, dir.y, dir.z].every(Number.isFinite) && dir.lengthSq() > 0.5
  return { origin, dir, valid }
}

// Pick the first opaque surface under the cursor (skipping transparent decals,
// glass and labels). Only monitor housing or screen meshes open a workstation;
// clicking keyboard, cups, desk top, plants, lamps, people or floor never opens.
function pickAt(clientX: number, clientY: number) {
  scene.updateMatrixWorld(true)
  const ray = computeCameraRay(clientX, clientY)
  if (!ray.valid) {
    return { kind: 'none', stationId: -1, distance: -1, desc: 'invalid-ray', point: [] as number[], rayOrigin: ray.origin.toArray(), rayDir: ray.dir.toArray(), rawCount: -1, finiteCount: -1 }
  }
  clickRaycaster.set(ray.origin, ray.dir)
  clickRaycaster.near = 0
  clickRaycaster.far = 8
  const rawHits = clickRaycaster.intersectObjects(scene.children, true)
  const hits = rawHits
    .filter(h => Number.isFinite(h.distance) && h.distance >= 0)
    .sort((a, b) => a.distance - b.distance)
  const diag = { rayOrigin: ray.origin.toArray(), rayDir: ray.dir.toArray(), rawCount: rawHits.length, finiteCount: hits.length }
  for (const h of hits) {
    const obj = h.object
    if (!(obj instanceof T.Mesh)) continue
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
    if (mats.some(m => m.transparent)) continue
    if (obj.userData.monitorPart && typeof obj.userData.stationId === 'number') {
      const stationId = obj.userData.stationId as number
      return { kind: 'monitor', stationId, distance: h.distance, desc: 'monitor', point: h.point.toArray(), ...diag }
    }
    if (isWorkerObject(obj)) {
      return { kind: 'worker', stationId: -1, distance: h.distance, desc: 'worker', point: h.point.toArray(), ...diag }
    }
    const desc = obj.name || (Array.isArray(obj.material) ? 'multi-material' : obj.material.type)
    return { kind: 'other', stationId: -1, distance: h.distance, desc, point: h.point.toArray(), ...diag }
  }
  return { kind: 'none', stationId: -1, distance: -1, desc: 'none', point: [] as number[], ...diag }
}

function clickSceneAt(clientX: number, clientY: number) {
  const pick = pickAt(clientX, clientY)
  inputDiag.lastClickSelected = pick.kind === 'monitor' ? pick.stationId : -1
  inputDiag.lastClickKind = pick.kind
  inputDiag.lastClickHitDesc = pick.kind + ':' + (pick.stationId >= 0 ? String(pick.stationId) : pick.desc) + '@' + pick.distance.toFixed(2)
  if (pick.kind === 'monitor') {
    const desk = workstations.find(w => w.id === pick.stationId)
    if (desk) showDesk(desk)
  }
}
// Click selection uses the standard click event with down/up coordinate distance,
// independent of pointerId/pointer-capture timing; pointer/mouseup only end drag.
canvas.addEventListener('click', e => {
  inputDiag.click++
  const dist = downScreen ? Math.hypot(e.clientX - downScreen.x, e.clientY - downScreen.y) : 0
  inputDiag.lastClickDistance = dist
  if (dist > 6) return
  if ((navClickMove || e.shiftKey) && floorWalkFromScreen(e.clientX, e.clientY)) return
  clickSceneAt(e.clientX, e.clientY)
})
canvas.onpointerup = e => {
  inputDiag.pointerUp++
  if (drag?.id === e.pointerId) drag = null
}
canvas.addEventListener('mouseup', () => {
  inputDiag.mouseUp++
  drag = null
})
window.addEventListener('pointerup', () => { drag = null })
window.addEventListener('blur', () => { drag = null })
canvas.addEventListener('wheel', e => {
  if (!focused) return
  e.preventDefault()
  const nextDist = T.MathUtils.clamp(orbitDist * (1 + e.deltaY * 0.001), 0.35, 3.1)
  const cp = new T.Vector3(
    Math.sin(orbitYaw) * Math.cos(orbitPitch),
    Math.sin(orbitPitch),
    Math.cos(orbitYaw) * Math.cos(orbitPitch),
  ).multiplyScalar(nextDist).add(focusTarget)
  if (cp.y >= 0.6) {
    orbitDist = nextDist
    applyOrbitCamera()
  }
}, { passive: false })

function clearAt(x: number, z: number) {
  const radius = .23
  if (x < -8.96 || x > 9.05 || z < -8.5 || z > 8.24) return false
  return !obstacles.some(o => {
    const dx = x - T.MathUtils.clamp(x, o.minX, o.maxX)
    const dz = z - T.MathUtils.clamp(z, o.minZ, o.maxZ)
    return dx * dx + dz * dz < radius * radius
  })
}
function walk(dt: number) {
  if (followCam.currentWeight > 0) followCam.reset()
  const axis = (key: string, alt: string) => Number(keys.has(key) || keys.has(alt))
  const keySide = axis('KeyD', 'ArrowRight') - axis('KeyA', 'ArrowLeft')
  const keyAlong = axis('KeyW', 'ArrowUp') - axis('KeyS', 'ArrowDown')
  const rawSide = keySide + joyState.x
  const rawAlong = keyAlong + joyState.y
  const mag = Math.hypot(rawSide, rawAlong)
  if (mag < 1e-4) return
  const scale = Math.min(1, mag) / mag
  const side = rawSide * scale, along = rawAlong * scale
  const rotation = camera.rotation.y, pos = camera.position
  const distance = dt * (axis('ShiftLeft', 'ShiftRight') ? 4.6 : 2.75)
  const dx = distance * (Math.cos(rotation) * side - Math.sin(rotation) * along)
  const dz = distance * (-Math.sin(rotation) * side - Math.cos(rotation) * along)
  const steps = Math.ceil(Math.hypot(dx, dz) / .08)
  for (let i = 0; i < steps; i++) {
    if (clearAt(pos.x + dx/steps, pos.z)) pos.x += dx/steps
    if (clearAt(pos.x, pos.z + dz/steps)) pos.z += dz/steps
  }
}

function resize() {
  camera.aspect = innerWidth / innerHeight
  camera.fov = camera.aspect < .85 ? 79 : 66
  camera.updateProjectionMatrix()
  renderer.setPixelRatio(Math.min(devicePixelRatio, software ? 1 : 1.6))
  renderer.setSize(innerWidth, innerHeight, false)
}
window.addEventListener('resize', resize)
resize()
updateWorkerUI()

// Test/inspection hooks: read-only scene geometry queries and the same action
// functions bound to the UI buttons above. No external assets are touched.
function isWorkerObject(obj: T.Object3D) {
  for (let p: T.Object3D | null = obj; p; p = p.parent) {
    if (p === current.avatar.root) return true
  }
  return false
}
function visibilityCheck() {
  scene.updateMatrixWorld(true)
  camera.updateMatrixWorld(true)
  const v = lastStats
  if (!v) return { ok: false }
  const toNdc = (p: T.Vector3) => {
    const q = p.clone().project(camera)
    return { x: q.x, y: q.y, z: q.z }
  }
  const headTop = v.head.clone().add(new T.Vector3(0, 0.14, 0))
  const ndcHead = toNdc(v.head)
  const ndcTop = toNdc(headTop)
  const handMid = v.wrist.left.clone().add(v.wrist.right).multiplyScalar(0.5)
  const ndcHands = toNdc(handMid)
  const raycaster = new T.Raycaster()
  const lineClear = (targetPos: T.Vector3) => {
    const dir = targetPos.clone().sub(camera.position)
    const dist = dir.length()
    dir.normalize()
    raycaster.set(camera.position, dir)
    raycaster.far = dist + 0.05
    const hits = raycaster
      .intersectObjects(scene.children, true)
      .filter(h => Number.isFinite(h.distance) && h.distance >= 0)
      .sort((a, b) => a.distance - b.distance)
    for (const h of hits) {
      const obj = h.object
      if (!(obj instanceof T.Mesh)) continue
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      if (mats.some(m => m.transparent)) continue
      if (isWorkerObject(obj)) return true
      if (h.distance >= dist - 0.12) return true
      return false
    }
    return true
  }
  const headClear = lineClear(v.head)
  const handsClear = lineClear(handMid)
  const pixelSpanPx = Math.abs(ndcTop.y - toNdc(v.hipMid).y) * innerHeight * 0.5
  renderer.render(scene, camera)
  const g = renderer.getContext()
  const dw = g.drawingBufferWidth, dh = g.drawingBufferHeight
  const pxSize = 48
  const cx = Math.round((ndcHead.x * 0.5 + 0.5) * dw)
  const cyTop = Math.round((0.5 - ndcHead.y * 0.5) * dh)
  const rx = Math.max(0, Math.min(dw - pxSize, cx - pxSize / 2))
  const ryTop = Math.max(0, Math.min(dh - pxSize, cyTop - pxSize / 2))
  const ryGl = Math.max(0, dh - ryTop - pxSize)
  const buf = new Uint8Array(pxSize * pxSize * 4)
  g.readPixels(rx, ryGl, pxSize, pxSize, g.RGBA, g.UNSIGNED_BYTE, buf)
  const colors = new Set<number>()
  for (let i = 0; i < buf.length; i += 4) colors.add((buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2])
  const ndcFace = toNdc(v.facePoint)
  const faceSpanNdc = toNdc(v.facePoint.clone().add(new T.Vector3(0.18, 0, 0)))
  const faceWidthPx = Math.abs(faceSpanNdc.x - ndcFace.x) * dw * 0.5
  const fcx = Math.round((ndcFace.x * 0.5 + 0.5) * dw), fcyTop = Math.round((0.5 - ndcFace.y * 0.5) * dh)
  const frx = Math.max(0, Math.min(dw - pxSize, fcx - pxSize / 2))
  const fryTop = Math.max(0, Math.min(dh - pxSize, fcyTop - pxSize / 2))
  const fryGl = Math.max(0, dh - fryTop - pxSize)
  const fbuf = new Uint8Array(pxSize * pxSize * 4)
  g.readPixels(frx, fryGl, pxSize, pxSize, g.RGBA, g.UNSIGNED_BYTE, fbuf)
  let whiteCount = 0
  for (let i = 0; i < fbuf.length; i += 4) if (fbuf[i] > 248 && fbuf[i + 1] > 248 && fbuf[i + 2] > 248) whiteCount++
  const faceWhiteRatio = whiteCount / (pxSize * pxSize)
  return {
    ok: true,
    headNdc: ndcHead,
    handsNdc: ndcHands,
    headClear,
    handsClear,
    pixelSpanPx,
    headPixelColors: colors.size,
    faceWidthPx,
    faceWhiteRatio,
  }
}

;(window as unknown as Record<string, unknown>).__officeWorker = {
  getState: () => ({
    ready: defaultReady,
    defaultReady,
    defaultError,
    claudeCached: !!claudeWorker,
    builtinClaudeCreated: lifecycle.builtinClaudeCreated,
    focused,
    action: workerMode,
    vitality: { ...vitalityDirector.getSnapshot(), active: vitalityActive },
    characterKind: current.kind,
    characterId: current.charId,
    characterName: current.label,
    motionProfile: current.avatar.motionProfile ?? null,
    availableRoles: officeRoleRegistry.map(role => role.id),
    version: current.versionLabel,
    workstationId: workerStation.id,
    deskPosition: workerStation.position.toArray(),
    panelOpen: !workerPanel.hidden,
    deskPanelOpen: !panel.hidden,
    vrmCreated: lifecycle.vrmCreated,
    vrmDisposed: lifecycle.vrmDisposed,
    activeCustom: current.charId === 'custom' ? 1 : 0,
    renderCount: lifecycle.renderCount,
    renderPerf: { shadowCastersBefore: shadowTuneReport.castersBefore, shadowCastersAfter: shadowTuneReport.castersAfter, shadowMapSize: shadowTuneReport.mapSizeAfter, pixelRatio: renderer.getPixelRatio() },
    cameraPos: camera.position.toArray(),
    cameraRot: [camera.rotation.x, camera.rotation.y, camera.rotation.z],
    hipMid: lastStats?.hipMid.toArray() ?? [],
    head: lastStats?.head.toArray() ?? [],
    wristLeft: lastStats?.wrist.left.toArray() ?? [],
    wristRight: lastStats?.wrist.right.toArray() ?? [],
    tipLeft: lastStats?.tip.left.toArray() ?? [],
    tipRight: lastStats?.tip.right.toArray() ?? [],
    kneeLeft: lastStats?.knee.left.toArray() ?? [],
    kneeRight: lastStats?.knee.right.toArray() ?? [],
    soleLeft: lastStats?.sole.left.toArray() ?? [],
    soleRight: lastStats?.sole.right.toArray() ?? [],
    elbowLeft: lastStats?.elbow.left.toArray() ?? [],
    elbowRight: lastStats?.elbow.right.toArray() ?? [],
    charForward: new T.Vector3(0, 0, 1).applyQuaternion(current.avatar.root.getWorldQuaternion(new T.Quaternion())).toArray(),
    faceForward: lastStats?.faceForward.toArray() ?? [],
    facePoint: lastStats?.facePoint.toArray() ?? [],
    claudeHairFix: claudeFixReport,
    roleRepair: current.roleRepair ?? null,
    skirtFix: current.charId === 'claude' && current.skirtFix ? { ...current.skirtFix.report } : null,
    skirtFixActive: current.charId === 'claude' && !!current.skirtFix?.report.ok,
    nedoCloth: current.charId === 'claude' && current.nedoCloth ? { ...current.nedoCloth.report } : null,
    poseDeltaAttributePresent: (() => {
      let found = false
      current.avatar.root.traverse(o => {
        if (o instanceof T.SkinnedMesh && o.geometry.getAttribute('aClaudePoseDelta')) found = true
      })
      return found
    })(),
    emissiveIntensity: claudeFixReport ? claudeFixReport.emissiveIntensity : -1,
    ikErrorMax: lastStats?.ikErrorMax ?? 0,
    seatTopY: workerAnchor.seatTopY,
    floorY: workerAnchor.floorY,
    seatAnchor: workerAnchor.seatAnchor.toArray(),
    keyboard: workerAnchor.keyboard.toArray(),
    screen: workerAnchor.screen.toArray(),
    anchorForward: workerAnchor.forward.toArray(),
    inScene: current.avatar.root.parent === scene,
    inputDiag: { ...inputDiag },
    batchFurniture: batchReport,
  }),
  visibility: visibilityCheck,
  claudeMeshAudit: () => {
    if (current.charId !== 'claude') return null
    const kb = workerAnchor.keyboard
    let poseDelta = false
    current.avatar.root.traverse(o => {
      if (o instanceof T.SkinnedMesh && o.geometry.getAttribute('aClaudePoseDelta')) poseDelta = true
    })
    return {
      ok: !!claudeFixReport?.ok,
      jawFixVertices: claudeFixReport?.jawFixVertices ?? 0,
      jawGeometryVertices: claudeFixReport?.jawGeometryVertices ?? 0,
      jawGeometryLiftMax: claudeFixReport?.jawGeometryLiftMax ?? 0,
      morphFaceHeadWeightBefore: claudeFixReport?.morphFaceHeadWeightBefore ?? 0,
      morphFaceHeadWeightAfter: claudeFixReport?.morphFaceHeadWeightAfter ?? 0,
      poseDeltaAttributePresent: poseDelta,
      skirtPbdActive: !!current.skirtFix,
      soleLeftY: lastStats ? lastStats.sole.left.y : NaN,
      soleRightY: lastStats ? lastStats.sole.right.y : NaN,
      tipLeftKeyboardCm: lastStats ? Math.hypot(lastStats.tip.left.x - kb.x, lastStats.tip.left.z - kb.z) * 100 : NaN,
      tipRightKeyboardCm: lastStats ? Math.hypot(lastStats.tip.right.x - kb.x, lastStats.tip.right.z - kb.z) * 100 : NaN,
      ikErrorMax: lastStats?.ikErrorMax ?? 0,
    }
  },
  diagnosticView: (side: 'left' | 'right') => {
    if (!lastStats || (side !== 'left' && side !== 'right')) return false
    const fwd = lastStats.forward.clone().setY(0).normalize()
    const lat = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), fwd).normalize()
    const target = lastStats.hipMid.clone().add(new T.Vector3(0, 0.06, 0)).addScaledVector(fwd, 0.08)
    const sideSign = side === 'left' ? 1 : -1
    // Give the side diagnostic view enough lateral distance to keep both hands
    // and the skirt edge inside a narrow mobile viewport.
    camera.position.copy(target).addScaledVector(lat, sideSign * 1.68).add(new T.Vector3(0, 0.1, 0))
    camera.lookAt(target)
    camera.updateMatrixWorld(true)
    focused = false
    syncFocusState()
    closeWorkerPanel()
    prompt.hidden = true
    renderer.shadowMap.needsUpdate = true
    return true
  },
  project: (x: number, y: number, z: number) => {
    const v = new T.Vector3(x, y, z).project(camera)
    const rect = canvas.getBoundingClientRect()
    return { x: (v.x * 0.5 + 0.5) * rect.width + rect.left, y: (0.5 - v.y * 0.5) * rect.height + rect.top }
  },
  clearAt: (x: number, z: number) => clearAt(x, z),
  navigateTo: (destId?: string) => triggerNavDestination(destId),
  walkToPoint: (x: number, z: number) => walkCharacterTo({ x, z }),
  setNavOptions: (opts: { follow?: boolean; clickMove?: boolean; showPath?: boolean; showGrid?: boolean }) => {
    if (typeof opts.follow === 'boolean') { navFollowEnabled = opts.follow; setNavCheckbox('nav-follow', opts.follow); if (!opts.follow) followCam.reset() }
    if (typeof opts.clickMove === 'boolean') { navClickMove = opts.clickMove; setNavCheckbox('nav-click-move', opts.clickMove); canvas.style.cursor = opts.clickMove ? 'crosshair' : '' }
    if (typeof opts.showPath === 'boolean') { navShowPath = opts.showPath; setNavCheckbox('nav-show-path', opts.showPath); navOverlay.setShowPath(opts.showPath) }
    if (typeof opts.showGrid === 'boolean') { navShowGrid = opts.showGrid; setNavCheckbox('nav-grid-debug', opts.showGrid); navOverlay.setShowGrid(opts.showGrid) }
  },
  getInputState: () => ({ keys: [...keys], joyX: +joyState.x.toFixed(4), joyY: +joyState.y.toFixed(4), joyActive: joyState.active, camPos: camera.position.toArray().map(v => +v.toFixed(4)) }),
  getNavState: () => ({
    follow: navFollowEnabled,
    clickMove: navClickMove,
    showPath: navShowPath,
    showGrid: navShowGrid,
    followWeight: +followCam.currentWeight.toFixed(4),
    activeNavDestId,
    destinations: vitalityDestinations.map(d => ({ id: d.id, label: d.label, position: d.position })),
  }),
  probe: (clientX: number, clientY: number) => pickAt(clientX, clientY),
  isCanvasAt: (clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY)
    return el === canvas
  },
  stationLocalToWorld: (x: number, y: number, z: number) =>
    workerStation.group.localToWorld(new T.Vector3(x, y, z)).toArray(),
  focus: (preset: 'close' | 'front' = 'close') => focusOnWorker(preset),
  setAction: (mode: WorkerMode) => setWorkerAction(mode),
  vitality: (action: string) => {
    if (action === 'auto') toggleVitalityAuto()
    else if (action === 'return') setWorkerAction('type')
    else if (action === 'wave') setWorkerAction('greet')
    else if (VITALITY_UI_MODES.has(action)) setWorkerAction(action as WorkerMode)
  },
  switchToRole: (id: GenericRoleId) => void switchToOfficeRole(id),
  roles: () => officeRoleRegistry.map(role => ({ ...role })),
  restoreRoam: () => restoreRoam(),
  switchToSample: () => switchToSample(),
  switchToClaude: () => switchToClaude(),
  importFile: (file: File) => importVRMFile(file),
  obstacles: () => obstacles.map(o => ({ ...o })),
}

let adaptiveDpr: AdaptivePixelRatio | null = null
function adaptiveIntervalOk(ms: number): boolean { return ms > 0 && ms < 250 }
adaptiveDpr = new AdaptivePixelRatio({
  software,
  maxRatio: Math.min(devicePixelRatio || 1, 1.6),
  minRatio: 1.05,
  onApply: (r) => {
    renderer.setPixelRatio(r)
    renderer.setSize(innerWidth, innerHeight, false)
  },
})

let last = performance.now()
let shadowTick = 0
function frame(now: number) {
  const rawIntervalMs = now - last
  const dt = T.MathUtils.clamp(rawIntervalMs / 1000, 0, .16)
  if (adaptiveIntervalOk(rawIntervalMs)) adaptiveDpr?.sample(rawIntervalMs, Math.min(0.2, dt))

  if (keys.size || joyState.active) walk(dt)
  last = now
  updateWorkerPose(dt)
  updateFocus()
  if (focused) {
    byId('location').textContent = '工位 01 · ' + stations[0].name
  } else {
    const { x, z } = camera.position
    byId('location').textContent = x > 4.17 && z < -1.73 ? '会议室' : x > 4.5 && z > -.2 ? '休息区' : x < -7 ? '窗边走廊' : '开放办公区'
  }
  const vSnap = vitalityDirector.getSnapshot()
  const followDrive = navFollowEnabled && vitalityActive && current.kind === 'vrm' && !vSnap.atDesk && keys.size === 0
  const followEngaged = followCam.apply(camera, followDrive, dt, vSnap.pos, lastStats ? lastStats.hipMid.y : 1.0, vSnap.yaw)
  if (followEngaged) {
    if (focused) { focused = false; syncFocusState() }
    prompt.hidden = true
    byId('location').textContent = (vSnap.destinationLabel || '走动中') + ' · 跟随视角'
  }
  const routeActive = vitalityActive && !vSnap.atDesk
  navOverlay.update({
    active: routeActive,
    points: routeActive ? (vSnap.remainingPath ?? []) : [],
    goal: routeActive ? (vSnap.goalPos ?? null) : null,
    timeSec: workerTime,
  })
  if (vitalityActive && !vSnap.atDesk) {
    const statusEl = document.getElementById('worker-status')
    const liveTxt = `${vSnap.statusText} · 速度 ${(vSnap.speed ?? 0).toFixed(2)} m/s`
    if (statusEl && statusEl.textContent !== liveTxt) statusEl.textContent = liveTxt
  }
  syncNavButtons()

  shadowTick++
  if (!renderer.shadowMap.needsUpdate) {
    if (software ? shadowTick % 4 === 0 : shadowTick % 2 === 0) renderer.shadowMap.needsUpdate = true
  }
  renderer.render(scene, camera)
  lifecycle.renderCount++
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
