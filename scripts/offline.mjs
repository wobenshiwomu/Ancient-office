import { readFileSync, writeFileSync, mkdirSync, existsSync as existsSyncLocal } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (name) => readFileSync(resolve(root, name), 'utf8')
const icon = Buffer.from(read('dist/studio.svg')).toString('base64')
const motionNoticeFile = resolve(root, 'NOTICE-MOTIONS.txt')
const motionNotice = existsSyncLocal(motionNoticeFile) ? read('NOTICE-MOTIONS.txt') : ''
const license = ['three', 'lucide', '@pixiv/three-vrm']
  .map((name) => name + '\n' + read('node_modules/' + name + '/LICENSE'))
  .join('\n') + (motionNotice ? '\n\n' + motionNotice : '')
mkdirSync(resolve(root, 'dist/portable'), { recursive: true })

const CLAUDE_SHA = process.env.CLAUDE_VRM_SHA256 || '68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c'
const vrmPath = process.env.CLAUDE_VRM_PATH || resolve(root, 'assets-local/claude.vrm')
const CLAUDE_RIG_SHA = process.env.CLAUDE_RIG_VRM_SHA256 || '8231d0f287edad71bf74d8d67939153b248c5aa6d1c5316a8895c180d11f4469'
const claudeRigPath = process.env.CLAUDE_RIG_VRM_PATH || resolve(root, 'assets-claude/claude-office.vrm')

// Strip inline script/style bodies with linear indexOf scans (no heavy regex on base64).
function stripInlineBodies(html) {
  let out = ''
  let pos = 0
  while (pos < html.length) {
    const si = html.indexOf('<script', pos)
    const ti = html.indexOf('<style', pos)
    const next = si < 0 ? ti : ti < 0 ? si : Math.min(si, ti)
    if (next < 0) {
      out += html.slice(pos)
      break
    }
    const tag = next === si ? 'script' : 'style'
    out += html.slice(pos, next)
    const openEnd = html.indexOf('>', next)
    if (openEnd < 0) break
    const close = html.indexOf('</' + tag + '>', openEnd)
    if (close < 0) break
    pos = close + tag.length + 3
  }
  return out
}

function removeModulePreloadLinks(html) {
  // Only run on small pre-embed HTML, never on the multi-MB base64 payload.
  return html.replace(/<link\b[^>]*modulepreload[^>]*>/gi, '')
}

function bundle(input, output, embedClaude) {
  const page = read('dist/' + input)
  const js = page.match(/<script [^>]*src="\/(assets\/[^"]+\.js)"[^>]*><\/script>/)
  const css = page.match(/<link [^>]*href="\/(assets\/[^"]+\.css)"[^>]*>/)
  if (!js || !css) throw new Error('Missing built entry or stylesheet. Run npm run build first.')
  const script = read('dist/' + js[1]).replace(/<\/script/gi, '<\\/script')
  let offline = page
    .replace('/studio.svg', 'data:image/svg+xml;base64,' + icon)
    .replace('href="./index.html"', 'href="./office.html"')
    .replace('href="./studio.html"', 'href="./index.html"')
    .replace(css[0], () => '<style>' + read('dist/' + css[1]) + '</style>')
    .replace(js[0], () => '<script type="module">\n/*! ' + license + '*/\n' + script + '\n</script>')
  offline = removeModulePreloadLinks(offline)

  if (embedClaude) {
    const raw = readFileSync(vrmPath)
    const sha = createHash('sha256').update(raw).digest('hex')
    if (sha !== CLAUDE_SHA) {
      throw new Error(`Claude VRM SHA-256 mismatch at ${vrmPath}: expected ${CLAUDE_SHA}, got ${sha}. Copy the user-provided 02_Claude_V3.vrm to ${vrmPath}.`)
    }
    if (raw.subarray(0, 4).toString('ascii') !== 'glTF') throw new Error('Claude VRM is not a GLB container.')
    const gz = gzipSync(raw, { level: 9 })
    const b64 = gz.toString('base64')
    const dataTag = `<script type="application/octet-stream" id="claude-vrm-b64" data-raw-bytes="${raw.length}">${b64}</script>\n`
    const anchor = offline.indexOf('<script type="module">')
    if (anchor < 0) throw new Error('Inline module script tag not found for embedding Claude VRM.')
    offline = offline.slice(0, anchor) + dataTag + offline.slice(anchor)
    console.log(`Embedded Claude VRM gzip+base64: raw=${raw.length} B, gzip=${gz.length} B, base64=${b64.length} B`)

    // Second block: rig-fixed Xiao Ke (finger + skirt helper bones, baked seated pose).
    // The original block above stays byte-identical for provenance/audit; runtime prefers this one.
    if (existsSyncLocal(claudeRigPath)) {
      const rigRaw = readFileSync(claudeRigPath)
      const rigSha = createHash('sha256').update(rigRaw).digest('hex')
      if (rigSha !== CLAUDE_RIG_SHA) {
        throw new Error(`Rig-fixed Claude VRM SHA-256 mismatch at ${claudeRigPath}: expected ${CLAUDE_RIG_SHA}, got ${rigSha}.`)
      }
      if (rigRaw.subarray(0, 4).toString('ascii') !== 'glTF') throw new Error('Rig-fixed Claude VRM is not a GLB container.')
      const rigGz = gzipSync(rigRaw, { level: 9 })
      const rigB64 = rigGz.toString('base64')
      const rigTag = `<script type="application/octet-stream" id="claude-rig-b64" data-raw-bytes="${rigRaw.length}">${rigB64}</script>\n`
      const rigAnchor = offline.indexOf('<script type="module">')
      if (rigAnchor < 0) throw new Error('Inline module script tag not found for embedding rig-fixed Claude VRM.')
      offline = offline.slice(0, rigAnchor) + rigTag + offline.slice(rigAnchor)
      console.log(`Embedded rig-fixed Claude VRM gzip+base64: raw=${rigRaw.length} B, gzip=${rigGz.length} B, base64=${rigB64.length} B`)
    } else if (!process.env.CLAUDE_RIG_VRM_PATH) {
      console.warn('assets-claude/claude-office.vrm not found; office.html will use the legacy original Claude block only.')
    }
  }

  const markup = stripInlineBodies(offline)
  if (/<script\b[^>]*\bsrc=/i.test(markup) || /<link\b[^>]*\brel=["']stylesheet["']/i.test(markup) || /<link\b[^>]*\brel=["']modulepreload["']/i.test(markup)) {
    throw new Error('Offline export still contains external script/stylesheet/preload tags: ' + output)
  }
  const outPath = resolve(root, 'dist/portable/' + output)
  writeFileSync(outPath, offline)
  const size = readFileSync(outPath).length
  console.log(`Created dist/portable/${output} (${size} bytes)`)
}

bundle('index.html', 'office.html', true)
bundle('studio.html', 'index.html', false)
