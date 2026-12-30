import * as T from 'three'

export function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

export function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  draw(ctx)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

function woodTexture() {
  const rand = seededRandom(791)
  return canvasTexture(512, 512, ctx => {
    ctx.fillStyle = '#bc9267'
    ctx.fillRect(0, 0, 512, 512)
    for (let plank = 0; plank < 6; plank++) {
      const y = plank * 512 / 6
      const offset = (plank * 103) % 256
      ctx.fillStyle = ['#cba477', '#c59c70', '#cda77b', '#c69b6e', '#bf9569', '#d0a57a'][plank]
      ctx.fillRect(0, y, 512, 86)
      ctx.fillStyle = '#96734e'
      ctx.fillRect(0, y, 512, 1.2)
      ctx.fillRect(offset, y, 1.35, 85)
      ctx.fillRect(offset + 256, y, 1.35, 85)
      ctx.fillStyle = '#f1d3a6'
      ctx.fillRect(0, y + 1.3, 512, 0.8)
      for (let grain = 0; grain < 80; grain++) {
        const x = rand() * 512
        const grainY = y + rand() * 83
        const length = 14 + rand() * 205
        ctx.strokeStyle = rand() > .72 ? '#efd0a46a' : '#7b513528'
        ctx.lineWidth = .35 + rand() * .55
        ctx.beginPath()
        ctx.moveTo(x, grainY)
        ctx.bezierCurveTo(x + length * .35, grainY + 1, x + length * .66, grainY - 1, x + length, grainY)
        ctx.stroke()
      }
    }
  })
}

export const floorWood = woodTexture()
floorWood.wrapS = floorWood.wrapT = T.RepeatWrapping
floorWood.repeat.set(4, 12)

export const cabinetWood = woodTexture()
cabinetWood.wrapS = cabinetWood.wrapT = T.RepeatWrapping
cabinetWood.repeat.set(1, .16)

export function textile(base: string, seed: number) {
  const rand = seededRandom(seed)
  const texture = canvasTexture(128, 128, ctx => {
    ctx.fillStyle = base
    ctx.fillRect(0, 0, 128, 128)
    for (let index = 0; index < 7000; index++) {
      ctx.fillStyle = rand() > .55 ? '#e0e3cf24' : '#15150c26'
      ctx.fillRect(rand() * 128, rand() * 128, 1 + rand() * 3, .8 + rand() * 1.5)
    }
  })
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.repeat.set(4, 4)
  return texture
}

export const contactTexture = canvasTexture(64, 64, ctx => {
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  gradient.addColorStop(0, '#22190987')
  gradient.addColorStop(.4, '#22190970')
  gradient.addColorStop(.7, '#22190932')
  gradient.addColorStop(1, '#22190900')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 64, 64)
})

export const stations = [
  { name: '场景设计', english: 'ENVIRONMENT', color: '#bad0a7', description: '梳理空间布局、材质和光线，为场景确定视觉方向。' },
  { name: '概念美术', english: 'CONCEPT ART', color: '#e3ab86', description: '探索造型、配色与构图，把初步想法画成可讨论的方向。' },
  { name: '交互原型', english: 'INTERACTION', color: '#abd1cc', description: '试做移动、探索和近距交互，检查每一步操作的反馈。' },
  { name: '技术美术', english: 'TECH ART', color: '#c4bdde', description: '调校材质、渲染和性能，让视觉设计在实时场景里稳定运行。' },
  { name: '声音设计', english: 'SOUND DESIGN', color: '#e5c78d', description: '规划环境氛围与交互反馈的声音，定义每个空间的听觉特征。' },
  { name: '玩法设计', english: 'GAME DESIGN', color: '#b7cc9d', description: '整理交互规则和体验节奏，验证想法能否转化为可玩的机制。' },
  { name: '体验测试', english: 'PLAYTEST', color: '#e6a88a', description: '记录试用反馈，复查操作、可读性和场景中的细节。' },
  { name: '制作统筹', english: 'PRODUCTION', color: '#a7c7d2', description: '维护任务安排、交付节奏与跨工位协作记录。' },
]

export function screenTexture(id: number) {
  const station = stations[id]
  const rand = seededRandom(id + 44)
  return canvasTexture(512, 288, ctx => {
    ctx.fillStyle = '#152525'
    ctx.fillRect(0, 0, 512, 288)
    ctx.fillStyle = '#253936'
    ctx.fillRect(0, 0, 512, 33)
    ctx.fillRect(0, 33, 88, 255)
    ctx.fillStyle = station.color
    ctx.font = '600 12px monospace'
    ctx.fillText('FOLDLINE / ' + station.english, 18, 21)
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = i === 2 ? station.color : '#60736c'
      ctx.fillRect(14, 49 + i * 17, 28 + rand() * 42, 3)
    }
    if (id % 2 === 0) {
      ctx.lineWidth = 1
      ctx.strokeStyle = '#526b5e'
      for (let x = 108; x <= 486; x += 21) {
        ctx.beginPath()
        ctx.moveTo(x, 48)
        ctx.lineTo(x, 240)
        ctx.stroke()
      }
      for (let y = 52; y <= 241; y += 21) {
        ctx.beginPath()
        ctx.moveTo(106, y)
        ctx.lineTo(489, y)
        ctx.stroke()
      }
      ctx.lineWidth = 3
      ctx.strokeStyle = station.color
      ctx.beginPath()
      for (let point = 0; point < 14; point++) {
        const px = 112 + point * 28
        const py = 213 - point * 8 + Math.sin(point * 1.65 + id) * 23
        if (point === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.stroke()
    } else {
      for (let line = 0; line < 11; line++) {
        const y = 52 + line * 17
        const x = 109 + rand() * 40
        ctx.fillStyle = line % 3 === 0 ? station.color : '#89b4a1'
        ctx.fillRect(x, y, 22 + rand() * 52, 3)
        ctx.fillStyle = '#6a847f'
        ctx.fillRect(x + 82, y, 30 + rand() * 122, 3)
      }
    }
    ctx.fillStyle = '#253936'
    ctx.fillRect(88, 252, 424, 36)
    ctx.fillStyle = '#94b0a4'
    ctx.font = '10px monospace'
    ctx.fillText('WORKSPACE / ' + String(id + 1).padStart(2, '0'), 106, 274)
  })
}

export function labelTexture(title: string, subtitle: string, foreground = '#e7edda') {
  return canvasTexture(1024, 256, ctx => {
    ctx.fillStyle = foreground
    ctx.font = '700 102px "Noto Sans CJK SC", "Noto Sans SC", sans-serif'
    ctx.fillText(title, 21, 112)
    ctx.font = '500 40px monospace'
    ctx.fillText(subtitle, 25, 187)
  })
}
