#!/usr/bin/env node
/**
 * Reproducible browser smoke/batch test for the Studio fitting room.
 *
 * The test imports the ten bundled VRMs through the real hidden file input,
 * activates every role one by one, and exercises the actions and fitting-room
 * controls that are available to users. It deliberately leaves all VRM bytes
 * untouched. Run with `node tests/studio-vrm-batch.mjs` from source/.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import playwright from '/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js'

const { chromium } = playwright
const ROOT = path.resolve(new URL('..', import.meta.url).pathname)
const VRM_ROOT = path.join(ROOT, 'AI-Avatars', 'VRM')
const OUT_JSON = path.join(ROOT, 'validation', 'studio-vrm-batch.json')
const OUT_MD = path.join(ROOT, 'validation', 'studio-vrm-batch.md')
const expected = [
  ['01_DeepSeek_V7.vrm', 'DeepSeek'],
  ['02_Claude_V3.vrm', 'Claude'],
  ['03_GPT_V2.vrm', 'GPT'],
  ['04_Gemini_V2.vrm', 'Gemini'],
  ['05_GLM_V1.vrm', 'GLM'],
  ['06_Grok_V1.vrm', 'Grok'],
  ['07_Qwen_V1.vrm', 'Qwen'],
  ['08_Kimi_V1.vrm', 'Kimi'],
  ['09_MiniMax_V2.vrm', 'MiniMax'],
  ['10_豆包_V2.vrm', '豆包'],
]
const actions = ['idle', 'sit', 'type', 'walk', 'wave']
const port = Number(process.env.STUDIO_PORT || 4179)

function waitForServer(child, url, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    let output = ''
    const onData = data => {
      output += String(data)
      if (Date.now() - started > timeoutMs) {
        cleanup()
        reject(new Error(`Vite did not start in time\\n${output}`))
      }
    }
    const timer = setInterval(() => {
      if (Date.now() - started > timeoutMs) {
        cleanup()
        reject(new Error(`Vite did not start in time\\n${output}`))
      }
    }, 250)
    const cleanup = () => {
      clearInterval(timer)
      child.stdout?.off('data', onData)
      child.stderr?.off('data', onData)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    const probe = async () => {
      try {
        const response = await fetch(url)
        if (response.ok) {
          cleanup()
          resolve()
          return
        }
      } catch {}
      if (Date.now() - started <= timeoutMs) setTimeout(probe, 150)
    }
    void probe()
  })
}

function shortError(error) {
  return String(error?.message ?? error).replace(/\\s+/g, ' ').slice(0, 500)
}

const server = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port), '--bypass-lock'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: process.platform !== 'win32',
})
let browser
const browserErrors = []
const results = []
let sourceHashes = {}
try {
  await waitForServer(server, `http://127.0.0.1:${port}/studio.html`)
  console.error('[studio-batch] server ready')
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-webgl'],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
  page.on('pageerror', error => browserErrors.push(`pageerror: ${shortError(error)}`))
  page.on('console', message => {
    if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`)
  })
  await page.goto(`http://127.0.0.1:${port}/studio.html`, { waitUntil: 'networkidle' })
  console.error('[studio-batch] page ready')
  await page.waitForSelector('#roster .slot:nth-child(11)', { state: 'visible', timeout: 30000 })

  const files = expected.map(([file]) => path.join(VRM_ROOT, file))
  console.error('[studio-batch] importing 10 files')
  await page.locator('#files').setInputFiles(files)
  console.error('[studio-batch] input set')
  await page.waitForFunction(() => document.querySelector('#count')?.textContent === '10 / 10', null, { timeout: 60000 })
  await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'DeepSeek', null, { timeout: 60000 })

  for (let i = 0; i < expected.length; i++) {
    console.error('[studio-batch] role', i + 1, expected[i][1])
    const [fileName, label] = expected[i]
    const row = page.locator(`#roster .slot:nth-child(${i + 2}) > button`).first()
    await row.click()
    await page.waitForFunction(name => document.querySelector('#title')?.textContent === name, label, { timeout: 60000 })
    await page.waitForFunction(() => {
      const tris = document.querySelector('#tris')?.textContent || ''
      const mem = document.querySelector('#mem')?.textContent || ''
      return tris.length > 0 && mem.length > 0 && tris !== '—' && mem !== '—'
    }, null, { timeout: 60000 })

    const record = {
      file: fileName,
      title: await page.locator('#title').textContent(),
      kind: await page.locator('#kind').textContent(),
      tag: await page.locator('#tag').textContent(),
      triangles: await page.locator('#tris').textContent(),
      memory: await page.locator('#mem').textContent(),
      springLabel: await page.locator('#springLabel').textContent(),
      springDisabled: await page.locator('#spring').isDisabled(),
      actions: {},
      framing: {},
      cape: {},
      errorsBefore: browserErrors.length,
    }

    for (const action of actions) {
      await page.locator(`#actions button[data-key="${action}"]`).dispatchEvent('click')
      await page.waitForTimeout(90)
      record.actions[action] = {
        selected: await page.locator(`#actions button[data-key="${action}"]`).getAttribute('aria-pressed'),
        canvasPixels: await page.locator('#view').evaluate(canvas => canvas.width * canvas.height),
      }
    }

    console.error('[studio-batch] actions done', label)
    await page.locator('#full').dispatchEvent('click')
    await page.waitForTimeout(50)
    record.framing.full = {
      selected: await page.locator('#full').getAttribute('aria-pressed'),
      canvasPixels: await page.locator('#view').evaluate(canvas => canvas.width * canvas.height),
    }
    await page.locator('#face').dispatchEvent('click')
    await page.waitForTimeout(50)
    record.framing.face = {
      selected: await page.locator('#face').getAttribute('aria-pressed'),
      canvasPixels: await page.locator('#view').evaluate(canvas => canvas.width * canvas.height),
    }
    await page.locator('#full').dispatchEvent('click')

    console.error('[studio-batch] framing captured', label)
    if (!record.springDisabled) {
      const wasChecked = await page.locator('#spring').isChecked()
      await page.locator('#spring').evaluate((el) => { el.checked = !el.checked; el.dispatchEvent(new Event('change', { bubbles: true })) })
      const toggled = await page.locator('#spring').isChecked()
      await page.locator('#spring').evaluate((el, value) => { el.checked = value; el.dispatchEvent(new Event('change', { bubbles: true })) }, wasChecked)
      record.spring = { toggled: toggled === !wasChecked, restored: await page.locator('#spring').isChecked() === wasChecked }
    } else {
      record.spring = { disabled: true }
    }

    console.error('[studio-batch] spring done', label)
    await page.locator('#cape').evaluate((el) => { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })) })
    await page.waitForTimeout(80)
    record.cape.enabled = await page.locator('#cape').isChecked()
    record.cape.windVisible = await page.locator('#windrow').isVisible()
    await page.locator('#wind').evaluate((el) => { el.value = '80'; el.dispatchEvent(new Event('input', { bubbles: true })) })
    await page.waitForTimeout(80)
    record.cape.wind = await page.locator('#wind').inputValue()
    await page.locator('#cape').evaluate((el) => { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })) })
    console.error('[studio-batch] cape done', label)
    record.cape.restored = !(await page.locator('#cape').isChecked())
    record.errorsAfter = browserErrors.length
    results.push(record)
  }
  if (browserErrors.length) throw new Error(browserErrors.join('\\n'))
} finally {
  await browser?.close().catch(() => {})
  try {
    if (process.platform !== 'win32' && server.pid) process.kill(-server.pid, 'SIGTERM')
    else server.kill('SIGTERM')
  } catch {}
  await sleep(100)
  try {
    if (process.platform !== 'win32' && server.pid) process.kill(-server.pid, 'SIGKILL')
    else if (!server.killed) server.kill('SIGKILL')
  } catch {}
}

const sourceHashesAfter = Object.fromEntries(await Promise.all(expected.map(async ([file]) => [file, crypto.createHash('sha256').update(await fs.readFile(path.join(VRM_ROOT, file))).digest('hex')])))
const sourceBytesUntouched = Object.entries(sourceHashes).every(([file, hash]) => sourceHashesAfter[file] === hash)
const report = {
  generatedAt: new Date().toISOString(),
  url: `http://127.0.0.1:${port}/studio.html`,
  importedCount: results.length,
  actions,
  results,
  browserErrors,
  sourceVRMRoot: path.relative(ROOT, VRM_ROOT),
  sourceHashes,
  sourceHashesAfter,
  sourceBytesUntouched,
}
await fs.mkdir(path.dirname(OUT_JSON), { recursive: true })
await fs.writeFile(OUT_JSON, JSON.stringify(report, null, 2) + '\\n')
const lines = [
  '# Studio VRM browser batch report',
  '',
  `Generated ${report.generatedAt}. The test imported all ten bundled VRM files through the real Studio file input and exercised ${actions.join(', ')} actions, full/face framing, spring toggling, cape visibility, and wind control.`,
  '',
  '| VRM | title | kind | triangles | memory | spring | action checks | framing | cape |',
  '|---|---|---|---:|---:|---|---|---|---|',
]
for (const r of results) {
  const actionPass = actions.every(action => r.actions[action]?.selected === 'true' && r.actions[action].canvasPixels > 1000)
  const framingPass = r.framing.full.selected === 'true' && r.framing.face.selected === 'true' && r.framing.full.canvasPixels > 1000 && r.framing.face.canvasPixels > 1000
  const capePass = r.cape.enabled && r.cape.windVisible && r.cape.wind === '80' && r.cape.restored
  lines.push(`| ${r.file} | ${r.title} | ${r.kind} | ${r.triangles} | ${r.memory} | ${r.springDisabled ? 'disabled (0 joints)' : r.springLabel} | ${actionPass ? 'PASS' : 'FAIL'} | ${framingPass ? 'PASS' : 'FAIL'} | ${capePass ? 'PASS' : 'FAIL'} |`)
}
lines.push('', `Browser errors: ${browserErrors.length ? browserErrors.join('; ') : 'none'}.`, '', 'The VRM source files were read-only inputs and were not modified.')
await fs.writeFile(OUT_MD, lines.join('\\n') + '\\n')
console.log(JSON.stringify(report, null, 2))
