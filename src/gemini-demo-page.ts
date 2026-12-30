import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMLoaderPlugin } from '@pixiv/three-vrm'
import { createGeminiCatDemo } from './gemini-cat-demo.ts'
import type { BehaviorState } from './behavior.ts'

const canvas = document.querySelector('#view') as HTMLCanvasElement
const loading = document.querySelector('#loading') as HTMLElement
const stateLabel = document.querySelector('#state') as HTMLElement
const detail = document.querySelector('#detail') as HTMLElement
const statesRoot = document.querySelector('#states') as HTMLElement
const autoButton = document.querySelector('#auto') as HTMLButtonElement
const collaborateButton = document.querySelector('#collaborate') as HTMLButtonElement

const scene = new T.Scene()
scene.background = new T.Color('#171a2d')
scene.add(new T.HemisphereLight(0xdce1ff, 0x28314f, 2.1))
const key = new T.DirectionalLight(0xffffff, 3.4)
key.position.set(2.8, 4.3, 3.2)
scene.add(key)
const fill = new T.PointLight(0x7a7cff, 26, 8)
fill.position.set(-2.2, 1.8, 1.5)
scene.add(fill)
const floor = new T.Mesh(new T.CircleGeometry(1.8, 64), new T.MeshStandardMaterial({ color: 0x252a4c, roughness: .9, metalness: 0 }))
floor.rotation.x = -Math.PI / 2
floor.position.y = -0.02
scene.add(floor)

const camera = new T.PerspectiveCamera(31, 1, .01, 30)
camera.position.set(0, 1.05, 3.2)
camera.lookAt(0, .86, 0)
const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false })
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.8))
renderer.shadowMap.enabled = true

const demo = createGeminiCatDemo()
const geminiModelUrl = 'https://raw.githubusercontent.com/wobenshiwomu/Ancient-office/master/AI-Avatars/VRM/04_Gemini_V2.vrm'
let vrm: any = null
let root: T.Object3D | null = null
let auto = false
let last = performance.now()
let logicalNow = 0
let bob = 0
const rest = new Map<string, T.Quaternion>()

const labels: Record<BehaviorState, string> = {
  idle: '空闲', thinking: '思考', working: '工作', searching: '搜索资料', waiting: '等待回复',
  error: '遇到错误', completed: '完成任务', collaborating: '协作', break: '休息',
}
const descriptions: Record<BehaviorState, string> = {
  idle: '发呆、喝水、伸懒腰', thinking: '托腮、看屏幕', working: '敲键盘、操作鼠标', searching: '浏览网页、翻阅文件',
  waiting: '靠在椅背上', error: '挠头、疑惑', completed: '开心、举手示意', collaborating: '前往其他 AI 的工位', break: '前往休息区',
}
const buttons: Array<[BehaviorState, string]> = [
  ['idle', '空闲'], ['thinking', '思考'], ['working', '工作'], ['searching', '搜索资料'], ['waiting', '等待回复'],
  ['error', '遇到错误'], ['completed', '完成任务'], ['collaborating', '协作'], ['break', '休息'],
]

for (const [state, text] of buttons) {
  const button = document.createElement('button')
  button.textContent = text
  button.dataset.state = state
  button.onclick = () => { auto = false; autoButton.textContent = '开始自动循环'; demo.machine.transitionTo(state, 'manual'); updateUi() }
  statesRoot.append(button)
}

function bone(name: string) {
  return vrm?.humanoid?.getNormalizedBoneNode(name) as T.Object3D | null | undefined
}

function rememberBones() {
  for (const name of ['head', 'neck', 'spine', 'chest', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand']) {
    const b = bone(name)
    if (b) rest.set(name, b.quaternion.clone())
  }
}

function pose(state: BehaviorState, t: number) {
  if (!vrm || !root) return
  const sway = Math.sin(t * 1.6) * .035
  root.position.y = Math.sin(t * 1.3) * .008
  root.rotation.y = state === 'searching' ? Math.sin(t * 1.2) * .12 : state === 'collaborating' ? Math.sin(t * .7) * .08 : 0
  const rotations: Record<string, T.Euler> = {
    head: new T.Euler(0, 0, 0), neck: new T.Euler(0, 0, 0), spine: new T.Euler(0, 0, 0), chest: new T.Euler(0, 0, 0),
    leftUpperArm: new T.Euler(0, 0, 0), rightUpperArm: new T.Euler(0, 0, 0), leftLowerArm: new T.Euler(0, 0, 0), rightLowerArm: new T.Euler(0, 0, 0),
    leftHand: new T.Euler(0, 0, 0), rightHand: new T.Euler(0, 0, 0),
  }
  if (state === 'idle') rotations.spine.z = sway
  if (state === 'thinking') { rotations.head.z = -.12; rotations.leftUpperArm.z = -.35; rotations.leftLowerArm.z = -.35; rotations.leftHand.y = .18 }
  if (state === 'working') { rotations.spine.x = -.08; rotations.leftUpperArm.z = -.4; rotations.rightUpperArm.z = .4; rotations.leftLowerArm.x = -.35 + Math.sin(t * 8) * .12; rotations.rightLowerArm.x = -.35 + Math.sin(t * 8 + 1.4) * .12 }
  if (state === 'searching') { rotations.head.y = Math.sin(t * 2.4) * .22; rotations.leftHand.y = -.12; rotations.rightHand.y = .12 }
  if (state === 'waiting') { rotations.head.x = -.12; rotations.spine.x = -.06 }
  if (state === 'error') { rotations.head.z = .18; rotations.rightUpperArm.z = .8; rotations.rightLowerArm.z = -.9 }
  if (state === 'completed') { rotations.leftUpperArm.z = -.9; rotations.rightUpperArm.z = .9; rotations.leftLowerArm.z = -.25; rotations.rightLowerArm.z = .25 }
  if (state === 'collaborating') { rotations.leftUpperArm.z = -.18; rotations.rightUpperArm.z = .18; rotations.spine.y = sway }
  if (state === 'break') { rotations.head.x = .12; rotations.spine.x = .12; rotations.leftUpperArm.z = -.12; rotations.rightUpperArm.z = .12 }
  for (const [name, target] of Object.entries(rotations)) {
    const b = bone(name), base = rest.get(name)
    if (!b || !base) continue
    const q = base.clone().multiply(new T.Quaternion().setFromEuler(target))
    b.quaternion.slerp(q, .12)
  }
}

function updateUi() {
  const snapshot = demo.snapshot()
  stateLabel.textContent = labels[snapshot.state]
  detail.textContent = `${descriptions[snapshot.state]} · ${snapshot.directive.label}${snapshot.path ? ` · 路径 ${snapshot.path.points.length} 个节点` : ''}`
  statesRoot.querySelectorAll('button').forEach(button => button.classList.toggle('active', button.dataset.state === snapshot.state))
}

autoButton.onclick = () => { auto = !auto; autoButton.textContent = auto ? '暂停自动循环' : '开始自动循环' }
collaborateButton.onclick = () => { auto = false; autoButton.textContent = '开始自动循环'; demo.machine.transitionTo('collaborating', 'collaborate'); updateUi() }

function resize() {
  const width = canvas.clientWidth || canvas.parentElement?.clientWidth || 800
  const height = canvas.clientHeight || canvas.parentElement?.clientHeight || 600
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  renderer.setSize(width, height, false)
}
new ResizeObserver(resize).observe(canvas.parentElement!)
resize()

const loader = new GLTFLoader()
loader.register(parser => new VRMLoaderPlugin(parser))
loader.load(geminiModelUrl, gltf => {
  vrm = gltf.userData.vrm
  const sceneRoot = vrm.scene as T.Object3D
  root = sceneRoot
  sceneRoot.position.y = 0
  sceneRoot.scale.setScalar(1.45)
  scene.add(sceneRoot)
  rememberBones()
  loading.remove()
  updateUi()
}, undefined, error => {
  loading.textContent = `Gemini VRM 加载失败：${String(error)}`
})

function frame(now: number) {
  const dt = Math.min(.05, (now - last) / 1000)
  last = now
  logicalNow += dt * 1000
  if (auto) { demo.update(logicalNow); updateUi() }
  bob += dt
  pose(demo.machine.state, bob)
  vrm?.update(dt)
  renderer.render(scene, camera)
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
