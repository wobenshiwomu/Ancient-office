import * as T from 'three'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import { BAKED_CLIPS, type BakedClip, type BakedTrack } from './clip-data.ts'

export const CLIP_MAP: Readonly<Record<string, BakedClip>> = Object.freeze(
  Object.fromEntries(BAKED_CLIPS.map(clip => [clip.id, clip])),
)

export function getBakedClip(id: string): BakedClip | undefined {
  return CLIP_MAP[id]
}

/**
 * Bone subsets used to layer standing gestures onto a seated pose so hips,
 * legs and feet remain governed by the desk/seat solver.
 */
export const UPPER_BODY_ROLES: ReadonlySet<string> = new Set<string>([
  'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'rightShoulder',
  'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
  'leftHand', 'rightHand',
  'leftThumbProximal', 'leftThumbIntermediate', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  'rightThumbProximal', 'rightThumbIntermediate', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
])

/**
 * Seated upper-body overlay roles: shoulders/arms/head/neck. Chest is handled
 * with a lighter blend weight by callers so torso lean stays comfortable.
 */
export const SEATED_OVERLAY_ROLES: ReadonlySet<string> = new Set<string>(
  [...UPPER_BODY_ROLES].filter(role => role !== 'chest' && role !== 'upperChest'),
)

const q0 = new T.Quaternion()
const q1 = new T.Quaternion()

/** Wraps or clamps local playback time for a clip. */
export function wrapTimeFor(duration: number, loop: boolean, timeSec: number): number {
  if (!Number.isFinite(timeSec)) return 0
  const dur = Math.max(1e-4, duration)
  if (loop) return ((timeSec % dur) + dur) % dur
  return Math.max(0, Math.min(dur, timeSec))
}

export function wrapClipTime(clip: BakedClip, timeSec: number): number {
  return wrapTimeFor(clip.duration, clip.loop, timeSec)
}

/**
 * Samples one quaternion track at local time `timeSec` (already wrapped to clip).
 * Writes into `out` and returns `out`.
 */
export function sampleTrackInto(track: BakedTrack, timeSec: number, out: T.Quaternion): T.Quaternion {
  const t = track.t, v = track.v
  const n = t.length
  if (n === 0) return out.identity()
  if (n === 1 || timeSec <= t[0]) return out.set(v[0], v[1], v[2], v[3]).normalize()
  if (timeSec >= t[n - 1]) {
    const k = (n - 1) * 4
    return out.set(v[k], v[k + 1], v[k + 2], v[k + 3]).normalize()
  }
  let lo = 0, hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (t[mid] <= timeSec) lo = mid
    else hi = mid
  }
  const span = t[hi] - t[lo]
  const u = span > 1e-8 ? (timeSec - t[lo]) / span : 0
  const a = lo * 4, b = hi * 4
  q0.set(v[a], v[a + 1], v[a + 2], v[a + 3]).normalize()
  q1.set(v[b], v[b + 1], v[b + 2], v[b + 3]).normalize()
  return out.copy(q0).slerp(q1, u).normalize()
}

/**
 * Samples a baked clip into a caller-supplied map keyed by humanoid bone role.
 * Reuses Quaternion instances stored in the map to avoid per-frame allocation.
 */
export function sampleClipPose(
  clip: BakedClip,
  timeSec: number,
  out: Map<string, T.Quaternion>,
  roleFilter?: ReadonlySet<string>,
  loopOverride?: boolean,
): Map<string, T.Quaternion> {
  const tLocal = wrapTimeFor(clip.duration, loopOverride ?? clip.loop, timeSec)
  for (const key of Object.keys(clip.tracks)) {
    if (roleFilter && !roleFilter.has(key)) continue
    let target = out.get(key)
    if (!target) {
      target = new T.Quaternion()
      out.set(key, target)
    }
    sampleTrackInto(clip.tracks[key], tLocal, target)
  }
  return out
}

/**
 * Applies sampled role quaternions onto normalized bones with uniform blend weight
 * in [0, 1]. `humanBone` resolves VRM humanoid role names to normalized bone nodes.
 */
export function applyPoseToBones(
  pose: ReadonlyMap<string, T.Quaternion>,
  humanBone: (role: VRMHumanBoneName) => T.Object3D | null,
  weight = 1,
): number {
  const w = Math.max(0, Math.min(1, weight))
  if (w <= 0) return 0
  let applied = 0
  for (const [role, quat] of pose.entries()) {
    const node = humanBone(role as VRMHumanBoneName)
    if (!node) continue
    if (w >= 1) node.quaternion.copy(quat)
    else node.quaternion.slerp(quat, w)
    applied++
  }
  return applied
}

/** Smooth 0..1 envelope with fade-in and fade-out windows for gesture overlays. */
export function overlayEnvelope(elapsedSec: number, durationSec: number, fadeInSec = 0.35, fadeOutSec = 0.45): number {
  if (durationSec <= 0) return 0
  if (elapsedSec <= 0 || elapsedSec >= durationSec) return 0
  const fi = fadeInSec > 0 ? Math.min(1, elapsedSec / fadeInSec) : 1
  const fo = fadeOutSec > 0 ? Math.min(1, (durationSec - elapsedSec) / fadeOutSec) : 1
  const s = (x: number) => x * x * (3 - 2 * x)
  return s(fi) * s(fo)
}
