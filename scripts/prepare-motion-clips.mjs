/**
 * Pre-bakes selected CC0 / Apache-2.0 / MIT licensed .vrma clips into compact
 * role-keyed quaternion keyframe tracks (src/vitality/clip-data.ts) so the
 * offline office plays them with zero network requests and no runtime GLTF loader.
 *
 * Input VRMA files are NOT committed to git (licenses embedded in output metadata).
 * Pass --src <dir> to point at a directory containing the downloaded .vrma files.
 * Expected filenames under <dir>:
 *   hanami/idle.vrma, hanami/world-walk.vrma, hanami/world-raise-hand-in.vrma,
 *   hanami/world-raise-hand-hold.vrma, hanami/world-raise-hand-out.vrma,
 *   hanami/think.vrma, hanami/relaxed.vrma, hanami/rb-wave.vrma, hanami/rb-wave-2.vrma,
 *   founden/joy.vrma, founden/optimism.vrma
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMAnimationLoaderPlugin } from '@pixiv/three-vrm-animation'

const rootDir = fileURLToPath(new URL('../', import.meta.url))
const argIdx = process.argv.indexOf('--src')
const srcDir = argIdx >= 0 ? process.argv[argIdx + 1] : path.join(process.env.HOME || '', 'office-motions-src')

// Selected clips with explicit verified per-file licenses from source NOTICE / metadata.
// Hanami NOTICE.md (vrma/NOTICE.md): §1 Overte Apache-2.0, §4 Microsoft Rocketbox MIT.
const SPECS = [
  {
    id: 'idle', file: 'hanami/idle.vrma', label: '自然站立待机', loop: true, window: null,
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`idle.fbx`), via Hanami / Undi95 (`idle.vrma`), Apache-2.0',
    source: 'https://github.com/overte-org/overte (`idle.fbx`); converted by https://github.com/Undi95/Hanami/tree/6787685c8d40e4e79bffbb0d389b478f32ef88d6/vrma',
  },
  {
    id: 'walk', file: 'hanami/world-walk.vrma', label: '日常走路', loop: true, window: null,
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`walk_fwd.fbx`), via Hanami / Undi95 (`world-walk.vrma`), Apache-2.0',
    source: 'https://github.com/overte-org/overte (`walk_fwd.fbx`); converted by https://github.com/Undi95/Hanami `vrma/world-walk.vrma` (6787685c)',
  },
  {
    id: 'raiseHand', file: 'hanami/raise-hand.vrma', label: '举手', loop: false, window: [0, 6.6],
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`emote_raisehand03_all.fbx`), via Hanami (`raise-hand.vrma`), Apache-2.0',
    source: 'https://github.com/Undi95/Hanami `vrma/raise-hand.vrma` (6787685c), source Overte Apache-2.0 (window 0–6.6s)',
  },
  {
    id: 'thinkLook', file: 'hanami/think.vrma', label: '观察思考', loop: true, window: null,
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`idle_once_lookaround.fbx`), via Hanami (`think.vrma`), Apache-2.0',
    source: 'https://github.com/Undi95/Hanami `vrma/think.vrma` (6787685c), source Overte Apache-2.0',
  },
  {
    id: 'headTilt', file: 'hanami/neutral.vrma', label: '歪头思索', loop: false, window: null,
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`idle_once_headtilt.fbx`), via Hanami (`neutral.vrma`), Apache-2.0',
    source: 'https://github.com/Undi95/Hanami `vrma/neutral.vrma` (6787685c), source Overte Apache-2.0',
  },
  {
    id: 'nod', file: 'hanami/nod.vrma', label: '点头', loop: false, window: null,
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`emote_agree_headnod.fbx`), via Hanami (`nod.vrma`), Apache-2.0',
    source: 'https://github.com/Undi95/Hanami `vrma/nod.vrma` (6787685c), source Overte Apache-2.0',
  },
  {
    id: 'stretch', file: 'hanami/relaxed.vrma', label: '伸展放松', loop: false, window: null,
    license: 'Apache-2.0', credit: 'Overte / High Fidelity (`idle_once_neckstretch.fbx`), via Hanami (`relaxed.vrma`), Apache-2.0',
    source: 'https://github.com/Undi95/Hanami `vrma/relaxed.vrma` (6787685c), source Overte Apache-2.0',
  },
  {
    id: 'cheer', file: 'founden/joy.vrma', label: '举手欢呼', loop: false, window: null,
    license: 'CC0-1.0', credit: 'founden-bot (`sillytavern-vrm-animations` `joy.vrma`), CC0 1.0 Universal',
    source: 'https://github.com/founden-bot/sillytavern-vrm-animations `animation/joy.vrma` (CC0-1.0)',
  },
  {
    id: 'pump', file: 'founden/optimism.vrma', label: '举手打气', loop: false, window: null,
    license: 'CC0-1.0', credit: 'founden-bot (`sillytavern-vrm-animations` `optimism.vrma`), CC0 1.0 Universal',
    source: 'https://github.com/founden-bot/sillytavern-vrm-animations `animation/optimism.vrma` (CC0-1.0)',
  },
]

function quatAngle(a, b) {
  // a, b are 4-tuples; angle of relative quaternion (dot absolute for hemisphere)
  const d = Math.min(1, Math.abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3]))
  return 2 * Math.acos(d)
}

function simplifyQuaternionTrack(times, values, tolRad = 0.0105) {
  // Ramer-Douglas-Peucker on quaternion sequence using slerp reference
  const n = times.length
  if (n <= 2) return { t: [...times], v: [...values] }
  const keep = new Uint8Array(n)
  keep[0] = 1; keep[n-1] = 1
  const stack = [[0, n-1]]
  const qa = new T.Quaternion(), qb = new T.Quaternion(), qi = new T.Quaternion(), qk = new T.Quaternion()
  while (stack.length) {
    const [i0, i1] = stack.pop()
    const ta = times[i0], tb = times[i1]
    qa.set(values[i0*4], values[i0*4+1], values[i0*4+2], values[i0*4+3]).normalize()
    qb.set(values[i1*4], values[i1*4+1], values[i1*4+2], values[i1*4+3]).normalize()
    let maxErr = 0, maxIdx = -1
    for (let i = i0 + 1; i < i1; i++) {
      const u = tb > ta ? (times[i] - ta) / (tb - ta) : 0
      qi.copy(qa).slerp(qb, u)
      qk.set(values[i*4], values[i*4+1], values[i*4+2], values[i*4+3]).normalize()
      const e = quatAngle(qi.toArray(), qk.toArray())
      if (e > maxErr) { maxErr = e; maxIdx = i }
    }
    if (maxErr > tolRad && maxIdx > i0) {
      keep[maxIdx] = 1
      stack.push([i0, maxIdx], [maxIdx, i1])
    }
  }
  const tOut = [], vOut = []
  let prevQ = null
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue
    let x = values[i*4], y = values[i*4+1], z = values[i*4+2], w = values[i*4+3]
    const len = Math.hypot(x, y, z, w) || 1
    x/=len; y/=len; z/=len; w/=len
    if (prevQ && (prevQ[0]*x + prevQ[1]*y + prevQ[2]*z + prevQ[3]*w) < 0) { x=-x; y=-y; z=-z; w=-w }
    prevQ = [x, y, z, w]
    tOut.push(+times[i].toFixed(4))
    vOut.push(+x.toFixed(5), +y.toFixed(5), +z.toFixed(5), +w.toFixed(5))
  }
  return { t: tOut, v: vOut }
}

function extractWindow(track, win) {
  const times = [], values = []
  const t0 = win[0], t1 = win[1]
  // Sample exact window endpoints via interpolation plus interior original keys inside window
  const sampleAt = (t, outQ) => {
    const tr = track.times, va = track.values
    if (t <= tr[0]) return outQ.set(va[0], va[1], va[2], va[3])
    if (t >= tr[tr.length-1]) return outQ.set(va[va.length-4], va[va.length-3], va[va.length-2], va[va.length-1])
    let lo = 0, hi = tr.length - 1
    while (hi - lo > 1) { const m = (lo+hi)>>1; if (tr[m] <= t) lo = m; else hi = m }
    const u = (t - tr[lo]) / (tr[hi] - tr[lo])
    const qa = new T.Quaternion().fromArray(va, lo*4), qb = new T.Quaternion().fromArray(va, hi*4)
    return outQ.copy(qa).slerp(qb, u)
  }
  const qTmp = new T.Quaternion()
  sampleAt(t0, qTmp); times.push(t0 - t0); values.push(qTmp.x, qTmp.y, qTmp.z, qTmp.w)
  for (let i = 0; i < track.times.length; i++) {
    const t = track.times[i]
    if (t > t0 + 1e-4 && t < t1 - 1e-4) {
      times.push(t - t0)
      values.push(track.values[i*4], track.values[i*4+1], track.values[i*4+2], track.values[i*4+3])
    }
  }
  sampleAt(t1, qTmp); times.push(t1 - t0); values.push(qTmp.x, qTmp.y, qTmp.z, qTmp.w)
  // Renormalize cleanly & hemisphere-continuous before simplify
  return { times, values }
}

const loader = new GLTFLoader()
loader.register(p => new VRMAnimationLoaderPlugin(p))

const outClips = []
let totalSourceBytes = 0

for (const spec of SPECS) {
  const filePath = path.join(srcDir, spec.file)
  const raw = fs.readFileSync(filePath)
  totalSourceBytes += raw.length
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  const gltf = await loader.parseAsync(ab, '')
  const va = (gltf.userData.vrmAnimations || [])[0]
  if (!va) throw new Error(`No VRMAnimation in ${spec.file}`)

  const tracks = {}
  let trackCount = 0
  for (const [role, origTrack] of va.humanoidTracks.rotation.entries()) {
    // Skip eyes/lookAt-ish bone roles (none humanoid bone named lookAt, but keep standard 20 body bones; keep jaw? none)
    let times, values
    if (spec.window) {
      const ex = extractWindow(origTrack, spec.window)
      times = ex.times; values = ex.values
    } else {
      times = Array.from(origTrack.times); values = Array.from(origTrack.values)
      // hemisphere continuity pass before simplify
      let pq = null
      for (let i = 0; i < values.length; i += 4) {
        if (pq && (pq[0]*values[i] + pq[1]*values[i+1] + pq[2]*values[i+2] + pq[3]*values[i+3]) < 0) {
          values[i] = -values[i]; values[i+1] = -values[i+1]; values[i+2] = -values[i+2]; values[i+3] = -values[i+3]
        }
        pq = [values[i], values[i+1], values[i+2], values[i+3]]
      }
    }
    const s = simplifyQuaternionTrack(times, values, 0.0105)
    // Normalize track length across bones: align all tracks to share window duration if window given
    tracks[role] = { t: s.t, v: s.v }
    trackCount++
  }

  let duration = va.duration
  if (spec.window) duration = spec.window[1] - spec.window[0]
  // For looped clips using window [t0,t1], ensure exact shared duration & trim end near window end so wrap doesn't jump early
  if (spec.window) {
    const sharedDur = +(spec.window[1] - spec.window[0]).toFixed(4)
    for (const k of Object.keys(tracks)) {
      const tArr = tracks[k].t
      tArr[tArr.length - 1] = sharedDur
    }
    duration = sharedDur
  }

  outClips.push({
    id: spec.id, label: spec.label, duration: +duration.toFixed(4), loop: spec.loop,
    license: spec.license, credit: spec.credit, source: spec.source,
    tracks,
  })
  const bytes = JSON.stringify(tracks).length
  console.log(`baked ${spec.id.padEnd(14)} dur=${duration.toFixed(2)}s bones=${trackCount} approxData=${(bytes/1024).toFixed(1)}KB source=${(raw.length/1024).toFixed(0)}KB`)
}

const header = `/**
 * Auto-generated by scripts/prepare-motion-clips.mjs — DO NOT edit by hand.
 *
 * Compact humanoid-role quaternion keyframe tracks baked from permissively
 * licensed VRM Animation (.vrma) sources (Apache-2.0 Overte via Hanami,
 * and CC0 founden-bot). Full license notices
 * and provenance are in NOTICE-MOTIONS.txt and embedded per clip below.
 * Quaternions are normalized-bone local rotations (VRM 1.0 normalized space).
 */
export type BakedTrack = { t: number[]; v: number[] }
export type BakedClip = {
  id: string
  label: string
  duration: number
  loop: boolean
  license: string
  credit: string
  source: string
  tracks: Record<string, BakedTrack>
}
export const BAKED_CLIPS: BakedClip[] = `
const tsContent = header + JSON.stringify(outClips) + '\n'
fs.writeFileSync(path.join(rootDir, 'src/vitality/clip-data.ts'), tsContent)
console.log(`Total source VRMA bytes: ${(totalSourceBytes/1024).toFixed(0)}KB -> baked TS file: ${(tsContent.length/1024).toFixed(1)}KB`)
