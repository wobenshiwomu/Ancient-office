import {
  createElement,
  Building2,
  Camera,
  Upload,
  Pause,
  Play,
  Scan,
  ScanFace,
  Rotate3D,
  Focus,
  ShieldCheck,
  RotateCcw,
  Sun,
  Users,
  SlidersHorizontal,
  PersonStanding,
  Footprints,
  Hand,
  Armchair,
  Keyboard,
  Meh,
  Smile,
  Frown,
  Angry,
  Laugh,
  CirclePlus,
  Check,
  Sparkles,
  X,
  type IconNode,
} from 'lucide'

const icons: Record<string, IconNode> = {
  office: Building2,
  camera: Camera,
  upload: Upload,
  pause: Pause,
  play: Play,
  full: Scan,
  face: ScanFace,
  rotate: Rotate3D,
  reset: Focus,
  shield: ShieldCheck,
  undo: RotateCcw,
  sun: Sun,
  people: Users,
  control: SlidersHorizontal,
  idle: PersonStanding,
  walk: Footprints,
  wave: Hand,
  sit: Armchair,
  type: Keyboard,
  neutral: Meh,
  happy: Smile,
  sad: Frown,
  angry: Angry,
  surprised: Laugh,
  plus: CirclePlus,
  check: Check,
  sample: Sparkles,
  x: X,
}
export const ui = (id: string) => document.getElementById(id)!
export const input = (id: string) => ui(id) as HTMLInputElement
export const icon = (name: string) => createElement(icons[name])
document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => el.replaceWith(icon(el.dataset.icon!)))
export const choices = {
  actions: { idle: '待机', walk: '行走', wave: '挥手', sit: '入座', type: '打字' },
  expressions: { neutral: '自然', happy: '开心', sad: '难过', angry: '生气', surprised: '惊讶' },
  lighting: { day: '日光', warm: '暖光', cool: '冷光' },
}
export function highlight(id: string, key: string) {
  for (const btn of ui(id).querySelectorAll('button')) {
    const selected = btn.dataset.key === key
    btn.classList.toggle('selected', selected)
    btn.setAttribute('aria-pressed', String(selected))
  }
}
export function buildChoices(id: keyof typeof choices, change: (key: string) => void) {
  Object.entries(choices[id]).forEach(([key, name]) => {
    const btn = document.createElement('button')
    btn.dataset.key = key
    btn.append(id === 'lighting' ? document.createElement('i') : icon(key), name)
    btn.onclick = () => {
      highlight(id, key)
      change(key)
    }
    ui(id).append(btn)
  })
  highlight(id, Object.keys(choices[id])[0])
}
let timer = 0
export function notify(text: string, stays = false) {
  clearTimeout(timer)
  ui('message').textContent = text
  ui('message').hidden = !text
  if (!stays) timer = window.setTimeout(() => (ui('message').hidden = true), 3600)
}
export function drawer(target = '') {
  const container = document.querySelector('main')!
  container.dataset.panel = container.dataset.panel === target ? '' : target
  for (const key of ['control', 'library'])
    ui(key).classList.toggle('selected', container.dataset.panel === key)
}
ui('library').onclick = () => drawer('library')
ui('control').onclick = () => drawer('control')
