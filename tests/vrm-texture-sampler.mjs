import fs from 'node:fs/promises'
import { rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * Decodes the VRM's embedded image into RGB bytes in an OS temporary directory for
 * Node tests. No model or decoded texture is written into the repository.
 * Requires Python 3 + Pillow only for this Node test sampler; browser tests use canvas.
 */
export async function createVrmTextureSampler(vrmPath) {
  const raw = await fs.readFile(vrmPath)
  const jsonLen = raw.readUInt32LE(12)
  const json = JSON.parse(raw.subarray(20, 20 + jsonLen).toString('utf8'))
  const binHeader = 20 + jsonLen
  const binStart = binHeader + 8
  const image = json.images?.[0]
  if (!image?.bufferView && image?.bufferView !== 0) throw new Error('VRM has no embedded texture image bufferView')
  const view = json.bufferViews[image.bufferView]
  const start = binStart + (view.byteOffset || 0)
  const imageBytes = raw.subarray(start, start + view.byteLength)
  const ext = image.mimeType === 'image/png' || imageBytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? '.png' : '.jpg'
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'foldline-claude-tex-'))
  const cleanup = () => rmSync(tempDir, { recursive: true, force: true })
  try {
    const imgPath = path.join(tempDir, 'embedded' + ext)
    const rgbPath = path.join(tempDir, 'texture.rgb')
    const metaPath = path.join(tempDir, 'meta.json')
    await fs.writeFile(imgPath, imageBytes)
    const py = [
      'import sys, json',
      'from PIL import Image',
      'im = Image.open(sys.argv[1]).convert("RGB")',
      'open(sys.argv[2], "wb").write(im.tobytes())',
      'open(sys.argv[3], "w").write(json.dumps({"width": im.width, "height": im.height}))',
    ].join('\n')
    const run = spawnSync('python3', ['-c', py, imgPath, rgbPath, metaPath], { encoding: 'utf8' })
    if (run.status !== 0) {
      throw new Error('Node 蒙皮回归需要 python3 + Pillow 解码内嵌贴图（或改跑浏览器套件 6）。Pillow 错误: ' + (run.stderr || run.stdout).slice(0, 400))
    }
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'))
    const data = await fs.readFile(rgbPath)
    const w = meta.width, h = meta.height
    if (data.length !== w * h * 3) throw new Error('Decoded texture RGB byte count mismatch')
    const sampler = (u, v) => {
      u %= 1; v %= 1
      if (u < 0) u += 1
      if (v < 0) v += 1
      const x = Math.min(w - 1, Math.max(0, Math.floor(u * w)))
      const y = Math.min(h - 1, Math.max(0, Math.floor(v * h)))
      const i = (y * w + x) * 3
      return [data[i], data[i + 1], data[i + 2]]
    }
    return { sampler, cleanup, width: w, height: h }
  } catch (err) {
    cleanup()
    throw err
  }
}
