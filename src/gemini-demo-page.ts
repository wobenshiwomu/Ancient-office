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

// A small workstation keeps the behavior demo grounded in the office. The
// props are simple primitives so they stay lightweight and avoid another
// asset dependency while still giving the working pose a real target.
function addOfficeWorkstation() {
  const group = new T.Group()
  group.name = 'GeminiWorkstation'

  const wood = new T.MeshStandardMaterial({ color: 0x3c2b52, roughness: .72, metalness: .08 })
  const woodEdge = new T.MeshStandardMaterial({ color: 0x6e4a83, roughness: .62, metalness: .1 })
  const dark = new T.MeshStandardMaterial({ color: 0x171a2b, roughness: .42, metalness: .35 })
  const screen = new T.MeshStandardMaterial({ color: 0x676dff, emissive: 0x272a7d, emissiveIntensity: 1.3, roughness: .3, metalness: .15 })
  const screenDetail = new T.MeshStandardMaterial({ color: 0xd5d8ff, emissive: 0x777dff, emissiveIntensity: .65, roughness: .4, metalness: .05 })
  const keycap = new T.MeshStandardMaterial({ color: 0x9097e6, roughness: .58, metalness: .12 })

  const mesh = (geometry: T.BufferGeometry, material: T.Material, position: [number, number, number]) => {
    const item = new T.Mesh(geometry, material)
    item.position.set(...position)
    item.castShadow = true
    item.receiveShadow = true
    group.add(item)
    return item
  }

  // Desk top, apron and legs. The raised front edge stays readable without
  // hiding the cat's face or upper torso from the camera.
  mesh(new T.BoxGeometry(1.45, .08, .56), wood, [0, .32, .28])
  mesh(new T.BoxGeometry(1.36, .07, .07), woodEdge, [0, .25, .54])
  for (const x of [-.6, .6]) mesh(new T.BoxGeometry(.08, .32, .08), wood, [x, .16, .28])
  mesh(new T.BoxGeometry(1.22, .06, .07), wood, [0, .015, .28])

  // Monitor, stand and a softly emissive screen.
  mesh(new T.BoxGeometry(.46, .29, .05), dark, [.52, .60, .22])
  mesh(new T.BoxGeometry(.39, .2, .012), screen, [.52, .61, .252])
  mesh(new T.BoxGeometry(.24, .012, .006), screenDetail, [.44, .66, .26])
  mesh(new T.BoxGeometry(.17, .012, .006), screenDetail, [.425, .61, .26])
  mesh(new T.BoxGeometry(.11, .012, .006), screenDetail, [.395, .56, .26])
  mesh(new T.BoxGeometry(.05, .15, .05), dark, [.52, .43, .22])
  mesh(new T.BoxGeometry(.22, .03, .12), dark, [.52, .35, .24])

  // Keyboard and mouse are separate silhouettes for the working state.
  mesh(new T.BoxGeometry(.4, .022, .16), dark, [-.08, .37, .43])
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 7; col++) {
      mesh(new T.BoxGeometry(.035, .007, .025), keycap, [-.24 + col * .052, .388, .385 + row * .038])
    }
  }
  mesh(new T.SphereGeometry(.045, 16, 10), keycap, [.27, .38, .43])
  mesh(new T.BoxGeometry(.14, .2, .22), dark, [-.54, .2, .27])

  // Keep the desktop at the cat's waist line. The original value placed the
  // tabletop through the lower torso because this demo model is standing in
  // its neutral VRM pose while the state machine drives only the upper body.
  // Lowering the complete workstation preserves the monitor and keyboard
  // relationship and leaves the character readable above the desk.
  group.position.y = -0.16
  scene.add(group)
  return group
}

addOfficeWorkstation()

const camera = new T.PerspectiveCamera(31, 1, .01, 30)
camera.position.set(0, 1.05, 3.2)
camera.lookAt(0, .86, 0)
const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false })
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.8))
renderer.shadowMap.enabled = true

const demo = createGeminiCatDemo()
const localGeminiModelUrl = '/AI-Avatars/VRM/04_Gemini_V2.vrm'
const hostedGeminiModelUrl = 'https://raw.githubusercontent.com/wobenshiwomu/Ancient-office/master/AI-Avatars/VRM/04_Gemini_V2.vrm'
const geminiModelUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  ? localGeminiModelUrl
  : hostedGeminiModelUrl
let vrm: any = null
let root: T.Object3D | null = null
let auto = false
let last = performance.now()
let logicalNow = 0
let bob = 0
let poseState: BehaviorState = demo.machine.state
let poseEnteredAt = 0
const rest = new Map<string, T.Quaternion>()
const aimDirection = new T.Vector3()
const aimRestAxis = new T.Vector3()
const aimParentInverse = new T.Quaternion()
const aimTarget = new T.Quaternion()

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

function pose(state: BehaviorState, t: number, elapsedMs: number, dt: number) {
  if (!vrm || !root) return
  const elapsed = Math.max(0, elapsedMs) / 1000
  const blend = T.MathUtils.smoothstep(Math.min(elapsed, .42), 0, .42)
  const breath = Math.sin(t * 1.55)
  const walk = Math.sin(t * 7.2)
  const walkOpposite = Math.sin(t * 7.2 + Math.PI)
  const scan = Math.sin(elapsed * 1.65) * .82 + Math.sin(elapsed * 3.1 + .8) * .18
  const errorShake = Math.sin(elapsed * 13) * Math.exp(-elapsed * .7)
  const celebration = Math.sin(elapsed * 5.2)
  // The workstation states are seated. The source VRM's feet sit below its
  // origin, so a small lift keeps the hips at the chair/desk line while the
  // legs fold under the desktop instead of reading as a standing body clipped
  // by the desk. Collaboration remains the only locomotion state.
  const seated = state !== 'collaborating'
  const targetRootY = state === 'collaborating' ? Math.abs(walk) * .018 : .12 + breath * .006
  const targetRootRotationY = state === 'searching'
    ? scan * .10
    : state === 'collaborating' ? Math.sin(t * .7) * .08 : 0
  const damping = Math.min(1, 1 - Math.exp(-10 * Math.max(dt, 1 / 120)))
  root.position.y = T.MathUtils.lerp(root.position.y, targetRootY, damping)
  root.rotation.y = T.MathUtils.lerp(root.rotation.y, targetRootRotationY, damping)
  const rotations: Record<string, T.Euler> = {
    head: new T.Euler(0, 0, 0), neck: new T.Euler(0, 0, 0), spine: new T.Euler(0, 0, 0), chest: new T.Euler(0, 0, 0),
    leftUpperArm: new T.Euler(0, 0, 0), rightUpperArm: new T.Euler(0, 0, 0), leftLowerArm: new T.Euler(0, 0, 0), rightLowerArm: new T.Euler(0, 0, 0),
    leftHand: new T.Euler(0, 0, 0), rightHand: new T.Euler(0, 0, 0),
    leftUpperLeg: new T.Euler(0, 0, 0), rightUpperLeg: new T.Euler(0, 0, 0),
    leftLowerLeg: new T.Euler(0, 0, 0), rightLowerLeg: new T.Euler(0, 0, 0),
    leftFoot: new T.Euler(0, 0, 0), rightFoot: new T.Euler(0, 0, 0),
  }
  if (seated) {
    // Match the chair posture used by the office workstation.
    for (const side of ['left', 'right']) {
      rotations[`${side}UpperLeg`].x = -1.38
      rotations[`${side}LowerLeg`].x = 1.38
      rotations[`${side}Foot`].x = .04
    }
  }
  if (state === 'idle') {
    // A quiet seated loop with a slow look-around keeps the neutral pose alive.
    rotations.spine.z = breath * .025
    rotations.chest.x = Math.sin(t * .78) * .012
    rotations.head.y = Math.sin(t * .42) * .045
  }
  if (state === 'thinking') {
    const nod = Math.sin(elapsed * 2.2) * .025
    rotations.head.z = -.12
    rotations.head.x = -.035 + nod
    rotations.neck.z = .025
    rotations.leftUpperArm.z = -.72
    rotations.leftLowerArm.z = -.56 + Math.sin(t * 1.7) * .035
    rotations.leftHand.y = .18
    rotations.rightUpperArm.z = .14
    rotations.rightLowerArm.x = -.18
  }
  if (state === 'working') {
    const keyTap = Math.sin(t * 9)
    const keyTapOpposite = Math.sin(t * 9 + 1.4)
    rotations.spine.x = -.10 + breath * .006
    rotations.head.x = -.075 + Math.sin(t * 1.2) * .018
    rotations.leftUpperArm.z = -.92
    rotations.rightUpperArm.z = .92
    rotations.leftLowerArm.x = -.56 + keyTap * .12
    rotations.rightLowerArm.x = -.56 + keyTapOpposite * .12
    rotations.leftHand.y = Math.max(0, keyTap) * .035
    rotations.rightHand.y = Math.max(0, keyTapOpposite) * .035
  }
  if (state === 'searching') {
    rotations.head.y = scan * .22
    rotations.head.x = -.055 + Math.sin(t * 1.1) * .018
    rotations.spine.y = scan * .045
    rotations.leftUpperArm.z = -.68
    rotations.rightUpperArm.z = .68
    rotations.leftLowerArm.x = -.46
    rotations.rightLowerArm.x = -.46
    rotations.leftHand.y = -.12
    rotations.rightHand.y = .12
  }
  if (state === 'waiting') {
    rotations.head.x = -.10 + Math.sin(t * .35) * .025
    rotations.head.z = Math.sin(t * .28) * .02
    rotations.spine.x = -.075
    rotations.chest.x = breath * .012
    rotations.leftUpperArm.z = -.66
    rotations.rightUpperArm.z = .66
  }
  if (state === 'error') {
    rotations.head.z = .16 + errorShake * .13
    rotations.head.x = .035
    rotations.spine.x = -.045 + Math.abs(errorShake) * .025
    rotations.leftUpperArm.z = -.64
    rotations.rightUpperArm.z = .82
    rotations.rightLowerArm.z = -.82 + errorShake * .16
    rotations.rightHand.y = .10
  }
  if (state === 'completed') {
    const wave = .78 + Math.max(0, celebration) * .20
    rotations.head.y = Math.sin(elapsed * 3.2) * .07
    rotations.leftUpperArm.z = -wave
    rotations.rightUpperArm.z = wave
    rotations.leftLowerArm.z = -.24 + celebration * .08
    rotations.rightLowerArm.z = .24 - celebration * .08
    rotations.leftHand.y = .12
    rotations.rightHand.y = -.12
  }
  if (state === 'collaborating') {
    rotations.leftUpperArm.z = -.18 + walkOpposite * .22
    rotations.rightUpperArm.z = .18 + walk * .22
    rotations.leftLowerArm.x = -.12 + walk * .08
    rotations.rightLowerArm.x = -.12 + walkOpposite * .08
    rotations.spine.y = Math.sin(t * .7) * .06
    rotations.head.y = Math.sin(t * .7) * .035
  }
  if (state === 'break') {
    rotations.head.x = .12 + Math.sin(t * .55) * .02
    rotations.head.z = Math.sin(t * .38) * .025
    rotations.spine.x = .13
    rotations.chest.x = breath * .014
    rotations.leftUpperArm.z = -.60
    rotations.rightUpperArm.z = .60
    rotations.leftLowerArm.x = -.10
    rotations.rightLowerArm.x = -.10
  }
  for (const target of Object.values(rotations)) {
    target.x *= blend
    target.y *= blend
    target.z *= blend
  }
  for (const [name, target] of Object.entries(rotations)) {
    const b = bone(name), base = rest.get(name)
    if (!b || !base) continue
    const q = base.clone().multiply(new T.Quaternion().setFromEuler(target))
    b.quaternion.slerp(q, damping)
  }
  // Aim the forearms at the workstation instead of relying on a fixed Euler
  // offset. The source cat's arms have a non-standard rest roll, so this
  // normalized target keeps both hands over the keyboard across states.
  const aimBone = (name: string, sign: number, x: number, y: number, z: number) => {
    const b = bone(name)
    if (!b?.parent) return
    b.parent.getWorldQuaternion(aimParentInverse).invert()
    aimDirection.set(x, y, z).normalize().applyQuaternion(aimParentInverse)
    aimTarget.setFromUnitVectors(aimRestAxis.set(sign, 0, 0), aimDirection)
    b.quaternion.slerp(aimTarget, Math.min(1, damping * blend * 1.35))
  }
  if (state === 'working' || state === 'searching' || state === 'waiting') {
    aimBone('leftUpperArm', 1, .14, -1, .38)
    aimBone('rightUpperArm', -1, -.14, -1, .38)
    aimBone('leftLowerArm', 1, -.17, -.11, 1)
    aimBone('rightLowerArm', -1, .17, -.11, 1)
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
  const state = demo.machine.state
  if (state !== poseState) {
    poseState = state
    poseEnteredAt = bob
  }
  pose(state, bob, (bob - poseEnteredAt) * 1000, dt)
  vrm?.update(dt)
  renderer.render(scene, camera)
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
