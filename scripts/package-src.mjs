// Build a clean source archive (.zip, optionally .tar.gz) without npm dependencies.
// Archives have no top-level wrapper directory and exclude node_modules, .git,
// dist, logs, local env files, and external model assets.
import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectFiles, buildZip, buildTarGz, sha256 } from './zip-utils.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out.zip = argv[++i]
    else if (argv[i] === '--targz') out.targz = argv[++i]
    else if (!argv[i].startsWith('--')) out.zip = argv[i]
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const zipPath = resolve(root, args.zip || 'office-kimi-src.zip')
const tarPath = args.targz ? resolve(root, args.targz) : null

const files = collectFiles(root, root)
if (!files.length) throw new Error('No source files found to package.')
for (const item of files) {
  if (item.abs === zipPath || (tarPath && item.abs === tarPath)) {
    throw new Error('Output archive overlaps input file: ' + item.rel)
  }
}

mkdirSync(dirname(zipPath), { recursive: true })
const zipBuf = buildZip(files)
writeFileSync(zipPath, zipBuf)
console.log(`Created ${zipPath} (${zipBuf.length} bytes, ${files.length} files, sha256=${sha256(zipBuf)})`)

if (tarPath) {
  mkdirSync(dirname(tarPath), { recursive: true })
  const tarBuf = buildTarGz(files)
  writeFileSync(tarPath, tarBuf)
  console.log(`Created ${tarPath} (${tarBuf.length} bytes, sha256=${sha256(tarBuf)})`)
}
