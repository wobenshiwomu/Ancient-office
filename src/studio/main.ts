import './studio.css'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { wardrobe } from './looks'
import { createRoom } from './room'
import { createSample } from './sample'
import { furniture, makeCape } from './props'
import { modelInfo, openVRM, disposeAvatar, toonStyle, type Avatar } from './avatars'
import { ui, input, icon, buildChoices, highlight, notify, drawer } from './ui'

const canvas = ui('view') as HTMLCanvasElement
function init() {
  try {
    return new T.WebGLRenderer({ canvas, antialias: true })
  } catch (e) {
    notify('需要 WebGL 2。请启用浏览器硬件加速后刷新。', true)
    throw e
  }
}
const renderer = init()
const gl = renderer.getContext(),
  debug = gl.getExtension('WEBGL_debug_renderer_info')
const software =
  debug && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
const scene = new T.Scene()
const camera = new T.PerspectiveCamera(37, 1, 0.025, 100)
const controls = new OrbitControls(camera, canvas)
controls.minDistance = 0.33
controls.maxDistance = 6.8
controls.maxPolarAngle = Math.PI * 0.535
controls.minPolarAngle = 0.14
controls.autoRotateSpeed = 1.6
controls.enableDamping = true
controls.dampingFactor = 0.12
const room = createRoom(scene)
const chair = furniture(scene)
const cape = makeCape(scene)
const sample: Avatar = createSample()
const dress = wardrobe(sample.root)
let current = sample,
  style = toonStyle(sample.root)
let action = 'idle',
  expression = 'neutral',
  mode: 'day' | 'warm' | 'cool' = 'day'
let close = false,
  paused = false,
  dirty = true,
  time = 0
const seated = () => action === 'sit' || action === 'type'
function frameModel(face = false) {
  close = face
  const y = face ? (current.eye?.() ?? (seated() ? 1.03 : 1.37)) : seated() ? 0.63 : 0.77
  const d = face ? 1.05 : seated() ? 3.12 : 3.57
  controls.reset()
  controls.target.set(0, y, 0)
  camera.position.set(
    face ? 0 : seated() ? 1.32 : 0.22,
    y + (face ? 0.025 : seated() ? 0.82 : 0.39),
    seated() && !face ? 2.59 : d,
  )
  controls.update()
  ui('face').classList.toggle('selected', face)
  ui('full').classList.toggle('selected', !face)
  dirty = true
}
function resize() {
  const stage = ui('stage')
  const w = stage.clientWidth,
    h = stage.clientHeight
  if (!w || !h) return
  const css = getComputedStyle(stage)
  const offset =
    (parseFloat(css.getPropertyValue('--right')) - parseFloat(css.getPropertyValue('--left'))) / 2
  camera.fov = h < 390 ? 43 : 37
  camera.setViewOffset(w, h, offset, Math.min(h * 0.04, 23), w, h)
  camera.updateProjectionMatrix()
  renderer.setPixelRatio(Math.min(devicePixelRatio, software ? 1 : 1.8))
  renderer.setSize(w, h, false)
  dirty = true
}
new ResizeObserver(resize).observe(ui('stage'))
window.addEventListener('resize', resize)
resize()
controls.addEventListener('change', () => (dirty = true))
function setLight() {
  room.setLight(mode, input('brightness').valueAsNumber / 100)
  ui('amount').textContent = input('brightness').value + '%'
  dirty = true
}
function setAction(key: string) {
  const before = seated()
  action = key
  chair(action)
  current.update(time, action, expression, input('spring').checked, 0)
  if (before !== seated()) frameModel(close)
  dirty = true
}
buildChoices('actions', setAction)
buildChoices('expressions', (key) => {
  expression = key
  dirty = true
})
buildChoices('lighting', (key) => {
  mode = key as typeof mode
  setLight()
})
input('brightness').oninput = setLight
input('toon').onchange = () => {
  style.apply(input('toon').checked)
  dirty = true
}
input('spring').onchange = () => (dirty = true)
input('cape').onchange = () => {
  ui('windrow').hidden = !input('cape').checked
  if (input('cape').checked) {
    frameModel()
    camera.position.set(2.1, 1.12, -2.46)
    controls.update()
    notify('测试披肩使用独立网格。调节风力可观察摆动。')
  }
  dirty = true
}
input('wind').oninput = () => (dirty = true)
function pause(value: boolean) {
  paused = value
  ui('pause').replaceChildren(icon(value ? 'play' : 'pause'))
  const label = value ? '播放动画' : '暂停动画'
  ui('pause').title = label
  ui('pause').setAttribute('aria-label', label)
}
function spin(value: boolean) {
  controls.autoRotate = value
  ui('spin').classList.toggle('selected', value)
  ui('spin').setAttribute('aria-pressed', String(value))
}
ui('pause').onclick = () => pause(!paused)
ui('spin').onclick = () => spin(!controls.autoRotate)
ui('full').onclick = () => frameModel()
ui('face').onclick = () => frameModel(true)
ui('reset').onclick = () => {
  spin(false)
  frameModel()
}
ui('defaults').onclick = () => {
  time = 0
  pause(false)
  spin(false)
  mode = 'day'
  expression = 'neutral'
  input('brightness').value = '100'
  input('wind').value = '45'
  input('spring').checked = !input('spring').disabled
  input('toon').checked = input('cape').checked = false
  ui('windrow').hidden = true
  style.apply(false)
  highlight('actions', 'idle')
  highlight('expressions', expression)
  highlight('lighting', mode)
  setAction('idle')
  setLight()
  frameModel()
}
ui('save').onclick = () => {
  renderer.render(scene, camera)
  const a = document.createElement('a')
  a.href = canvas.toDataURL('image/png')
  a.download = 'Foldline-' + ui('title').textContent + '-' + action + '.png'
  a.click()
}
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') drawer()
  if (e.code === 'Space' && e.target === document.body) {
    e.preventDefault()
    pause(!paused)
  }
})

const slots = [
  ['小折', 'FL', '#1e6655', '#fff'],
  ['ChatGPT', 'GP', '#ddf2e9', '#15765c'],
  ['Claude', 'CL', '#f8e3d8', '#b95f3b'],
  ['Gemini', 'GE', '#e8e7ff', '#5952ab'],
  ['DeepSeek', 'DS', '#dfebff', '#396bb2'],
  ['Grok', 'GR', '#e5eae9', '#304341'],
  ['Qwen', 'QW', '#efe6fd', '#8052bd'],
  ['GLM', 'GL', '#e2eeef', '#327187'],
  ['Kimi', 'KI', '#e6ecff', '#3958ab'],
  ['MiniMax', 'MM', '#fee6e0', '#b84c42'],
  ['豆包', '豆', '#f6e8d7', '#976339'],
]
const models = new Map<number, File>()
let active = 0,
  wanted = -1,
  ticket = 0
function pick(i: number) {
  wanted = i
  input('files').multiple = i === -1
  input('files').click()
}
function roster() {
  ui('count').textContent = models.size + ' / 10'
  ui('roster').replaceChildren()
  slots.forEach(([name, abbr, tint, fg], i) => {
    const file = models.get(i)
    const row = document.createElement('div')
    row.className = 'slot' + (file ? ' filled' : '')
    const btn = document.createElement('button')
    btn.classList.toggle('selected', i === active)
    btn.setAttribute('aria-pressed', String(i === active))
    btn.title = file ? file.name : i ? '用小折预览 ' + name + ' 工装配色' : '原创示范角色'
    const badge = document.createElement('em')
    badge.style.setProperty('--tint', tint)
    badge.style.setProperty('--fg', fg)
    if (i) badge.textContent = abbr
    else badge.append(icon('sample'))
    const label = document.createElement('span')
    label.textContent = name
    btn.append(badge, label)
    if (!i && i === active) btn.append(icon('check'))
    btn.onclick = () => void switchTo(i)
    row.append(btn)
    if (i && !file) {
      const add = document.createElement('button')
      add.className = 'remove'
      add.title = '为 ' + name + ' 导入 VRM'
      add.setAttribute('aria-label', add.title)
      add.append(icon('plus'))
      add.onclick = () => pick(i)
      row.append(add)
    }
    if (file) {
      const remove = document.createElement('button')
      remove.className = 'remove'
      remove.title = '移除 ' + name
      remove.setAttribute('aria-label', remove.title)
      remove.append(icon('x'))
      remove.onclick = () => {
        ticket++
        models.delete(i)
        notify('')
        if (active === i) void switchTo(0)
        else roster()
      }
      row.append(remove)
    }
    ui('roster').append(row)
  })
}
async function switchTo(i: number) {
  const token = ++ticket
  const file = models.get(i)
  if (file) notify('正在加载 ' + slots[i][0] + '…', true)
  let avatar: Avatar
  try {
    avatar = file ? await openVRM(file) : sample
  } catch {
    if (token === ticket) {
      models.delete(i)
      roster()
      notify('无法读取，请使用内嵌贴图的 VRM 0.x 或 1.0 文件。')
    }
    return
  }
  if (token !== ticket) {
    if (avatar !== sample) disposeAvatar(avatar)
    return
  }
  style.dispose()
  scene.remove(current.root)
  if (current !== sample) disposeAvatar(current)
  if (avatar === sample) dress(i)
  current = avatar
  active = i
  scene.add(current.root)
  style = toonStyle(current.root)
  style.apply(input('toon').checked)
  const info = modelInfo(current.root)
  ui('tris').textContent = info.triangles
  ui('mem').textContent = info.memory
  ui('title').textContent = slots[i][0]
  ui('tag').textContent = file ? String(i).padStart(2, '0') : 'DEMO'
  ui('kind').textContent = current.version ?? (i ? '小折 · 工装试色' : '原创示范角色')
  ui('springLabel').textContent = file ? '弹簧骨骼 · ' + current.springCount : '自然摆动'
  input('spring').disabled = current.springCount === 0
  input('spring').checked = !input('spring').disabled
  for (const b of ui('expressions').querySelectorAll('button')) {
    b.disabled =
      !!current.expressions && b.dataset.key !== 'neutral' && !current.expressions.includes(b.dataset.key!)
    if (b.disabled && expression === b.dataset.key) {
      expression = 'neutral'
      highlight('expressions', expression)
    }
  }
  roster()
  drawer()
  notify('')
  setAction(action)
  frameModel()
}
function importFiles(list: FileList, slot: number) {
  const files = Array.from(list).filter((f) => /\.vrm$/i.test(f.name))
  if (!files.length) {
    notify('请选择 .vrm 格式的本地模型。')
    return
  }
  let first = -1,
    loaded = 0
  for (const file of files) {
    const named = slots.findIndex(
      ([name], i) =>
        i > 0 && file.name.toLowerCase().includes(name === 'ChatGPT' ? 'gpt' : name.toLowerCase()),
    )
    const id =
      slot > 0
        ? slot
        : named > 0 && !models.has(named)
          ? named
          : slots.findIndex((_, i) => i > 0 && !models.has(i))
    if (id < 1) break
    models.set(id, file)
    if (first < 0) first = id
    loaded++
  }
  roster()
  if (first > 0) void switchTo(first)
  if (loaded < files.length) notify('角色位已满。请先移除暂时不用的模型。')
}
ui('import').onclick = () => pick(-1)
input('files').onchange = () => {
  const f = input('files')
  if (f.files?.length) importFiles(f.files, wanted)
  f.value = ''
}
window.ondragover = (e) => {
  e.preventDefault()
  ui('drop').hidden = false
}
window.ondragleave = (e) => {
  if (!e.relatedTarget) ui('drop').hidden = true
}
window.ondrop = (e) => {
  e.preventDefault()
  ui('drop').hidden = true
  if (e.dataTransfer) importFiles(e.dataTransfer.files, -1)
}
void switchTo(0)
let last = performance.now(),
  start = last,
  n = 0
function animate(now: number) {
  requestAnimationFrame(animate)
  const dt = Math.min(0.08, Math.max(0, (now - last) / 1000))
  last = now
  controls.update(dt)
  if (!paused || dirty) {
    if (!paused) time += dt
    current.update(time, action, expression, input('spring').checked, paused ? 0 : dt)
    const shoulder = current.eye ? current.eye() - 0.23 : seated() ? 0.775 : 1.12
    cape(input('cape').checked, paused ? 0 : dt, time, input('wind').valueAsNumber / 100, shoulder)
    renderer.render(scene, camera)
    dirty = false
    n++
  }
  if (now - start > 650) {
    ui('fps').textContent =
      paused && !controls.autoRotate
        ? '暂停'
        : ((n * 1000) / (now - start)).toFixed((n * 1000) / (now - start) < 10 ? 1 : 0)
    start = now
    n = 0
  }
}
requestAnimationFrame(animate)
