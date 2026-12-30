/**
 * Browser acceptance for the eight generic AI roles in the office path.
 *
 * This deliberately drives the same `window.__officeWorker` hooks used by
 * the existing office acceptance suite. It does not rewrite any VRM file.
 * Run from this directory with `node tests/office_roles_batch.mjs`.
 * The script starts Vite, loads each checked-in model once, and exercises all
 * supported office motion-debug actions before writing validation reports.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import playwright from '/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js'

const { chromium } = playwright

const root = path.resolve(new URL('..', import.meta.url).pathname)
const outDir = path.join(root, 'validation')
const port = Number(process.env.OFFICE_BATCH_PORT || 4173)
const baseUrl = process.env.OFFICE_BATCH_URL || `http://127.0.0.1:${port}`
const headless = process.env.OFFICE_BATCH_HEADED !== '1'

const roles = [
  ['deepseek', '01_DeepSeek_V7.vrm'],
  ['gpt', '03_GPT_V2.vrm'],
  ['gemini', '04_Gemini_V2.vrm'],
  ['glm', '05_GLM_V1.vrm'],
  ['grok', '06_Grok_V1.vrm'],
  ['qwen', '07_Qwen_V1.vrm'],
  ['kimi', '08_Kimi_V1.vrm'],
  ['minimax', '09_MiniMax_V2.vrm'],
]
const actions = ['idle', 'sit', 'type', 'walk', 'wave', 'search', 'wait', 'error', 'completed']
const finite = value => Number.isFinite(value)
const vectorFinite = value => Array.isArray(value) && value.length === 3 && value.every(finite)
const expectedProfile = file => file.toLowerCase().replace(/^\d+_/, '').replace(/_v\d+\.vrm$/, '').replace(/[^a-z]+/g, '')

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`Vite exited before startup (${child.exitCode})`)
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // The dev server is still starting.
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function launchVite() {
  if (process.env.OFFICE_BATCH_URL) return null
  const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port), '--bypass-lock'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BROWSER: 'none' },
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return child
}

function stateError(state, role, action) {
  if (action !== 'sit' && action !== 'type') return null
  const required = ['hipMid', 'head', 'wristLeft', 'wristRight', 'tipLeft', 'tipRight', 'ikErrorMax']
  const missing = required.filter(key => key === 'ikErrorMax' ? !finite(state[key]) : !vectorFinite(state[key]))
  if (missing.length) return `${role}/${action}: non-finite diagnostics (${missing.join(', ')})`
  if (state.head[1] <= state.hipMid[1] + 0.12) return `${role}/${action}: head is not above hip`
  if (finite(state.seatTopY) && Math.abs(state.hipMid[1] - state.seatTopY) > 0.22) return `${role}/${action}: hip misses seat by ${Math.abs(state.hipMid[1] - state.seatTopY).toFixed(3)}m`
  if (state.ikErrorMax > 0.26) return `${role}/${action}: IK error ${state.ikErrorMax.toFixed(3)}m`
  return null
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true })
  const vite = launchVite()
  const browser = await chromium.launch({
    headless,
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--disable-gpu', '--use-gl=swiftshader', '--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 1 })
  const browserErrors = []
  page.on('pageerror', error => browserErrors.push(`pageerror: ${error.message}`))
  page.on('console', message => {
    if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`)
  })
  const result = {
    generatedAt: new Date().toISOString(),
    page: `${baseUrl}/index.html`,
    actions,
    roles: [],
    browserErrors,
    ok: true,
  }
  try {
    await waitForServer(`${baseUrl}/index.html`, vite)
    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForFunction(() => window.__officeWorker?.getState?.().ready === true, null, { timeout: 60_000 })

    for (const [role, file] of roles) {
      const row = { role, file, expectedProfile: expectedProfile(file), profile: null, actions: [], ok: true }
      const loaded = await page.evaluate(async fileName => {
        const response = await fetch(`/AI-Avatars/VRM/${fileName}`)
        if (!response.ok) throw new Error(`fetch ${fileName}: ${response.status}`)
        const blob = await response.blob()
        await window.__officeWorker.importFile(new File([blob], fileName, { type: 'model/gltf-binary' }))
      }, file)
      void loaded
      await page.waitForFunction(expected => {
        const state = window.__officeWorker.getState()
        return state.characterName.includes(expected) || state.motionProfile === expected
      }, row.expectedProfile, { timeout: 90_000 })
      const loadedState = await page.evaluate(() => window.__officeWorker.getState())
      row.profile = loadedState.motionProfile ?? null
      if (row.profile && row.profile !== row.expectedProfile) {
        row.ok = false
        row.profileError = `expected ${row.expectedProfile}, got ${row.profile}`
      }
      for (const action of actions) {
        await page.evaluate(mode => window.__officeWorker.setAction(mode), action)
        await page.waitForTimeout(100)
        const state = await page.evaluate(() => window.__officeWorker.getState())
        const error = state.action === action ? stateError(state, role, action) : `${role}/${action}: office action is ${state.action}`
        const sample = {
          action,
          observedAction: state.action,
          hipMid: state.hipMid,
          head: state.head,
          wristLeft: state.wristLeft,
          wristRight: state.wristRight,
          tipLeft: state.tipLeft,
          tipRight: state.tipRight,
          ikErrorMax: state.ikErrorMax,
          leanRad: state.leanRad,
          error,
        }
        row.actions.push(sample)
        if (error) row.ok = false
      }
      result.roles.push(row)
      await page.evaluate(() => window.__officeWorker.switchToSample?.())
      await page.waitForTimeout(80)
    }
    result.ok = result.roles.every(row => row.ok) && browserErrors.length === 0
  } finally {
    await browser.close()
    if (vite) vite.kill('SIGTERM')
  }

  const jsonPath = path.join(outDir, 'office_roles_batch.json')
  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2) + '\n')
  const lines = [
    '# Office role browser batch',
    '',
    `Generated ${result.generatedAt}.`,
    '',
    `Result: **${result.ok ? 'PASS' : 'FAIL'}**`,
    '',
    '| Role | Motion profile | Actions | Result |',
    '| --- | --- | ---: | --- |',
    ...result.roles.map(row => `| ${row.role} | ${row.profile ?? 'missing'} | ${row.actions.length}/${actions.length} | ${row.ok ? 'PASS' : 'FAIL'} |`),
    '',
    'Each model was loaded into office station 01 through `window.__officeWorker.importFile` and checked after every action.',
    'The script checks finite pose diagnostics, head-above-hip orientation, seat placement, and IK error. VRM bytes are read only.',
    '',
  ]
  if (result.browserErrors.length) lines.push('## Browser errors', '', ...result.browserErrors.map(error => `- ${error}`), '')
  const failures = result.roles.flatMap(row => row.actions.filter(sample => sample.error).map(sample => `- ${sample.error}`))
  if (failures.length) lines.push('## Failures', '', ...failures, '')
  const mdPath = path.join(outDir, 'office_roles_batch.md')
  fs.writeFileSync(mdPath, lines.join('\n'))
  console.log(`Office role batch ${result.ok ? 'PASS' : 'FAIL'}`)
  console.log(`JSON ${jsonPath}`)
  console.log(`Report ${mdPath}`)
  if (!result.ok) process.exitCode = 1
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack : error)
  process.exitCode = 1
})
