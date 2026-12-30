// Shared zero-dependency ZIP (.zip deflate/store) and .tar.gz (ustar+gzip) writers.
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, relative, sep } from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

export const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'dist-ssr', 'logs', '.cache', '.turbo', '.output',
  '__pycache__', '.pytest_cache', '.idea', '.vscode', 'assets-local', '.analysis',
])
export const ASSET_EXT = /\.(vrm|vrm\.gz|vrm\.br|glb|gltf|fbx|pmx|blend|obj|stl)$/i

export function isExcluded(rel) {
  const parts = rel.split('/')
  if (parts.some(p => SKIP_DIRS.has(p))) return true
  const name = parts[parts.length - 1]
  if (name === '.DS_Store' || name === 'Thumbs.db') return true
  if (name === '.env' || name.startsWith('.env.')) return true
  if (name.endsWith('.local') || name.endsWith('.log') || name.endsWith('.tsbuildinfo')) return true
  if (name.endsWith('.pyc') || name.endsWith('.pyo')) return true
  if (ASSET_EXT.test(name)) return true
  if (name === 'office-kimi-src.zip' || name === 'office-kimi-src.tar.gz') return true
  return false
}

export function collectFiles(dir, base, list = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = resolve(dir, entry.name)
    const rel = relative(base, abs).split(sep).join('/')
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectFiles(abs, base, list)
    } else if (entry.isFile() && !isExcluded(rel)) {
      list.push({ rel, abs })
    }
  }
  return list.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
}

export const sha256 = buf => createHash('sha256').update(buf).digest('hex')

const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  crcTable[n] = c >>> 0
}
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dataOf(item) {
  return item.data ? Buffer.from(item.data) : readFileSync(item.abs)
}

export function buildZip(entries) {
  const chunks = []
  const central = []
  let offset = 0
  const dosTime = 0
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1 // fixed 2026-01-01 for reproducibility
  const sorted = [...entries].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  for (const item of sorted) {
    const nameBuf = Buffer.from(item.rel, 'utf8')
    const data = dataOf(item)
    let compressed = deflateRawSync(data, { level: 9 })
    let method = 8
    if (compressed.length >= data.length) {
      compressed = data
      method = 0
    }
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBuf, compressed)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(0x0314, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt16LE(dosTime, 12)
    cd.writeUInt16LE(dosDate, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(compressed.length, 20)
    cd.writeUInt32LE(data.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30) // extra length
    cd.writeUInt16LE(0, 32) // comment length
    cd.writeUInt16LE(0, 34) // disk number start
    cd.writeUInt16LE(0, 36) // internal attrs
    cd.writeUInt32LE(0o100644 * 65536, 38)
    cd.writeUInt32LE(offset, 42)
    central.push(Buffer.concat([cd, nameBuf]))
    offset += local.length + nameBuf.length + compressed.length
  }
  const centralBuf = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(sorted.length, 8)
  eocd.writeUInt16LE(sorted.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, centralBuf, eocd])
}

function writeOctal(buf, offset, length, value) {
  const str = value.toString(8).padStart(length - 1, '0') + '\0'
  buf.write(str, offset, length, 'ascii')
}

function tarHeader(name, size, mode) {
  const h = Buffer.alloc(512, 0)
  h.write(name, 0, Math.min(name.length, 100), 'utf8')
  writeOctal(h, 100, 8, mode)
  writeOctal(h, 108, 8, 0)
  writeOctal(h, 116, 8, 0)
  writeOctal(h, 124, 12, size)
  writeOctal(h, 136, 12, 0)
  h.fill(0x20, 148, 156)
  h.write('0', 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'utf8')
  h.write('00', 263, 2, 'utf8')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += h[i]
  const chk = sum.toString(8).padStart(6, '0') + '\0 '
  h.write(chk, 148, 8, 'ascii')
  return h
}

export function buildTarGz(entries) {
  const blocks = []
  const sorted = [...entries].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  for (const item of sorted) {
    const data = dataOf(item)
    blocks.push(tarHeader(item.rel, data.length, 0o644))
    const pad = (512 - (data.length % 512)) % 512
    blocks.push(pad ? Buffer.concat([data, Buffer.alloc(pad)]) : data)
  }
  blocks.push(Buffer.alloc(1024, 0))
  return gzipSync(Buffer.concat(blocks), { level: 9 })
}
