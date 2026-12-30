import playwright from '/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js'
const { chromium } = playwright
const browser = await chromium.launch({headless:true, executablePath:'/usr/bin/chromium', args:['--no-sandbox']})
const page = await browser.newPage({viewport:{width:1280,height:800}, deviceScaleFactor:1})
const errors=[]
page.on('pageerror', e=>errors.push(String(e)))
await page.goto('http://localhost:3000/gemini-demo.html', {waitUntil:'networkidle', timeout:60000})
await page.waitForFunction(() => !document.querySelector('#loading'), {timeout:60000})
await page.screenshot({path:'/workspace/gemini-cat-demo.png', fullPage:true})
for (const state of ['thinking','working','searching','completed','break']) {
  await page.locator(`button[data-state="${state}"]`).click()
  const text=await page.locator('#state').innerText()
  if (!text) throw new Error(`missing state ${state}`)
}
await page.locator('#collaborate').click()
const detail=await page.locator('#detail').innerText()
if (!detail.includes('路径')) throw new Error(`missing collaboration path: ${detail}`)
await page.locator('#auto').click()
await page.waitForTimeout(300)
console.log(JSON.stringify({state:await page.locator('#state').innerText(),detail,errors},null,2))
await browser.close()
if (errors.length) process.exitCode=1
