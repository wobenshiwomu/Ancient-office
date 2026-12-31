// Build the end-user offline release ZIP: extract all and double-click to use.
// Top-level layout inside the ZIP (no wrapper directory):
//   office.html            离线办公室（内置小克默认在工位 01 打字，可切小折/小克/本地 VRM）
//   index.html             离线员工试衣间（原创小折，不含小克嵌入数据）
//   使用说明.txt            中文使用说明（UTF-8 BOM，Windows 记事本直接可读）
//   许可证.txt / LICENSES.txt 模型 CC BY-NC-SA 4.0 署名许可与第三方 MIT 许可全文（与代码许可分离）
//   source/                完整项目源码（不含模型二进制；含 NOTICE-CLAUDE.txt 与重建说明）
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectFiles, buildZip, sha256 } from './zip-utils.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const argv = process.argv.slice(2)
let outArg = ''
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') outArg = argv[++i] || ''
  else if (!argv[i].startsWith('--')) outArg = argv[i]
}
const outPath = resolve(root, outArg || 'dist/release/Foldline-Office-Offline.zip')

const officeBuilt = resolve(root, 'dist/portable/office.html')
const studioBuilt = resolve(root, 'dist/portable/index.html')
for (const p of [officeBuilt, studioBuilt]) {
  if (!existsSync(p)) throw new Error(`Missing built offline file: ${p}. Run npm run build:offline first.`)
}
const noticeClaudePath = resolve(root, 'NOTICE-CLAUDE.txt')
if (!existsSync(noticeClaudePath)) throw new Error('Missing NOTICE-CLAUDE.txt attribution file.')

function readDepLicense(name) {
  for (const file of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
    const p = resolve(root, 'node_modules', name, file)
    if (existsSync(p)) return { text: readFileSync(p, 'utf8'), file }
  }
  throw new Error(`Cannot find license text for dependency ${name} under node_modules/.`)
}

const depParts = ['three', 'lucide', '@pixiv/three-vrm'].map(name => {
  const r = readDepLicense(name)
  return `================================================================\n第三方开源组件：${name}（${r.file}）\n================================================================\n${r.text.trim()}\n`
})

let projectLicense = ''
for (const name of ['LICENSE', 'LICENSE.txt', 'LICENSE.md']) {
  const p = resolve(root, name)
  if (existsSync(p)) projectLicense = readFileSync(p, 'utf8').trim()
}

const noticeClaude = readFileSync(noticeClaudePath, 'utf8').trim()
const motionNoticesPath = resolve(root, 'NOTICE-MOTIONS.txt')
const motionNotices = existsSync(motionNoticesPath) ? readFileSync(motionNoticesPath, 'utf8').trim() : ''

const licenseText = [
  '折线工作室 · 离线发行包 许可证与第三方声明',
  '（重要：模型资产许可 CC BY-NC-SA 4.0 与软件代码许可证分开适用，不混用）',
  '',
  '================================================================',
  '第一部分：小克（Claude）三维模型资产 —— CC BY-NC-SA 4.0',
  '================================================================',
  noticeClaude,
  '',
  '================================================================',
  '第二部分：项目代码与原创示范角色「小折」',
  '================================================================',
  '本发行包中的软件代码、构建与测试脚本以及原创示范角色「小折」随项目源码提供（源码见 source/）。',
  '代码许可证仅适用于代码，不授予小克模型资产的权利；反之，小克的 CC BY-NC-SA 4.0 也不改变代码许可。',
  projectLicense ? '\n项目随附许可文本：\n' + projectLicense + '\n' : '',
  '',
  '================================================================',
  '第三部分：随附开源代码组件许可证（MIT License 全文）',
  '================================================================',
  '离线页面内联打包 three、lucide、@pixiv/three-vrm 代码，按各自 MIT 许可证保留声明。',
  '',
  ...depParts,
  motionNotices ? '================================================================' : '',
  motionNotices ? '第四部分：办公室活力动作素材许可与署名（Apache-2.0 / CC0）' : '',
  motionNotices ? '================================================================' : '',
  motionNotices || '',
  '',
  '================================================================',
  '第五部分：用户自行导入的其他本地 VRM',
  '================================================================',
  '除已按上述 CC BY-NC-SA 4.0 内嵌的小克外，发行包不内置其他第三方角色模型。使用者在页面中自行导入的 .vrm 文件仅在本机浏览器内存读取，其授权由模型原作者条款决定，请自行遵守。',
  '',
].join('\n')

const usageText = [
  '折线工作室 · 离线包使用说明',
  '',
  '一、解压与打开（完全离线，无需联网，无需安装 Node.js）',
  '1. 请把压缩包【完整解压】到同一个文件夹，不要在压缩软件预览窗口里直接打开。',
  '2. 双击 office.html：进入三维办公室。首个工位 01（界面 01 / 场景设计）默认由「小克」（Claude 拟人角色）坐在椅上打字。',
  '3. 双击 index.html：进入员工试衣间（原创示范角色小折，不含小克嵌入数据）。',
  '4. 请使用支持 WebGL 2 的现代浏览器（推荐最新版 Edge、Chrome、Firefox 或 Safari），并开启硬件加速。',
  '5. 若浏览器限制本地 HTML 页面之间点击跳转，直接到文件夹双击 office.html 或 index.html 即可独立打开。',
  '',
  '二、办公室操作（office.html）',
  '- 移动：WASD 或方向键移动，按住 Shift 加速；鼠标左键拖拽画面环视。',
  '- 查看工位：点击显示器屏幕或外壳/背板，或走近面向屏幕时按 E；再按 E 或 Esc 关闭。点击键盘、水杯、桌面等其他物件不会误触打开。',
  '- 手机操作：按住左下方向键移动，滑动场景环视，点按显示器查看岗位。',
  '- 返回入口：点右上角「返回入口」恢复首屏初始视角（首屏即可看到 01 工位上的小克）。',
  '',
  '三、01 号工位在岗与角色切换',
  '- 聚焦与近看：点顶部「聚焦工位 01」（窄屏显示「工位 01」）进入近看；支持「近看工位」「正面近景」按钮、拖拽环视、滚轮缩放。正面近景为接近正面的面部近景，可清楚看到小克面部。',
  '  手机上聚焦时面板靠底部紧凑显示，自动隐藏移动方向键和底部提示避免遮挡脸部；恢复漫游后方向键自动出现。',
  '- 动作切换：在工位面板「动作」中切换「入座待机」与「打字」，坐姿、腿脚与手部落点均按椅面和键盘自动调整。',
  '- 内置角色切换：在「角色模型」中点击「小克」或「小折」，可随时在小克与小折之间切换（内置模型已在本机缓存，来回切换即时完成）。',
  '- 导入其他本地 VRM：点「导入其他本地 VRM」选择 .vrm 文件，或直接把 .vrm 拖进窗口（仅本机浏览器内存读取，不上传网络）。',
  '  导入自定义 VRM 后仍可点「小折」或「小克」切回内置角色；再点小克按钮即可切回小克。',
  '- 错误保护：导入损坏文件或非 .vrm 文件时仅提示错误并保留当前在岗角色（无论是小克、小折还是当前导入模型）。',
  '- 恢复漫游：点「恢复漫游」（或面板右上角 ×、Esc，或直接按 WASD）退出近看继续走动。',
  '- 活力动作：点动作面板里的「思考」「举手」「溜达」小按钮（或「动作调试」下拉中的活力选项），可让角色思考、举手打招呼、自动寻路去休息区或窗边活动后返回工位打字。「自动」按钮切换自动生活循环（默认关闭，首屏稳定打字）。',
  '',
  '四、员工试衣间（index.html）',
  '- 默认展示原创角色「小折」，可切换十套配色与配饰；支持导入本地 .vrm（最多十个槽位）、拖拽批量导入。',
  '- 拖动旋转、滚轮/双指缩放、右键平移；工具栏可暂停、切换全身/面部、自动旋转、重置视角与保存 PNG。',
  '- 右侧可切换动作、表情、灯光与布料测试披肩。试衣间与办公室导入互相独立，刷新页面后需重新导入自定义文件。',
  '',
  '五、授权与署名提醒（务必阅读）',
  '1. 小克模型采用 CC BY-NC-SA 4.0：仅限非商业性使用、须保留署名与来源、公开分享衍生模型须相同方式共享并注明修改。',
  '   署名：角色设计 ZipZipPipe；三维模型 ApprenTice；VRM 转制 VA 项目贡献者。完整来源链接、修改说明及完整条款见《许可证.txt》。',
  '2. 模型资产许可（CC BY-NC-SA 4.0）与代码许可证（项目代码及 MIT/Apache-2.0 等）严格分开，不混用。',
  '3. 本软件完全离线运行，不会把你的模型文件上传到任何服务器。',
  '',
].join('\r\n')

const bom = Buffer.from([0xef, 0xbb, 0xbf])
const usageBuf = Buffer.concat([bom, Buffer.from(usageText, 'utf8')])
const licenseBuf = Buffer.concat([bom, Buffer.from(licenseText, 'utf8')])

const sourceFiles = collectFiles(root, root).map(item => ({ rel: 'source/' + item.rel, abs: item.abs }))
const entries = [
  { rel: 'office.html', abs: officeBuilt },
  { rel: 'index.html', abs: studioBuilt },
  { rel: '使用说明.txt', data: usageBuf },
  { rel: '许可证.txt', data: licenseBuf },
  { rel: 'LICENSES.txt', data: licenseBuf },
  ...sourceFiles,
]

mkdirSync(dirname(outPath), { recursive: true })
const zipBuf = buildZip(entries)
writeFileSync(outPath, zipBuf)
console.log(`Created release ZIP: ${outPath}`)
console.log(`  size=${zipBuf.length} bytes, entries=${entries.length} (${sourceFiles.length} source files), sha256=${sha256(zipBuf)}`)
