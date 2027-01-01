import * as T from 'three'

/**
 * Zero-model-quality-loss rendering performance helpers.
 *
 * - tuneOfficeShadowCasters: removes sub-pixel furniture micro-casters, flat floor
 *   rugs and transparent decals from shadow map passes (character castShadow kept).
 * - AdaptivePixelRatio: hysteresis pixel-ratio controller for hardware GPUs.
 */

export type ShadowTuneReport = {
  castersBefore: number
  castersAfter: number
  removedCasters: number
  mapSizeBefore: number | null
  mapSizeAfter: number | null
}

export function tuneOfficeShadowCasters(scene: T.Scene, shadowMapTarget = 1536): ShadowTuneReport {
  let castersBefore = 0
  let removedCasters = 0
  let mapSizeBefore: number | null = null
  let mapSizeAfter: number | null = null

  scene.updateMatrixWorld(true)
  const box3 = new T.Box3()
  const size = new T.Vector3()
  const pos = new T.Vector3()

  scene.traverse(obj => {
    const mesh = obj as T.Mesh
    if (!mesh.isMesh) return
    if (!mesh.castShadow) return
    castersBefore++

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    const anyTransparent = mats.some(m => !!m && m.transparent)
    box3.setFromObject(mesh)
    box3.getSize(size)
    box3.getCenter(pos)
    const dims = [Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)].sort((a, b) => a - b)
    const minDim = dims[0]
    const maxDim = dims[2]
    const volume = dims[0] * dims[1] * dims[2]

    const isTinyDetail = maxDim < 0.06
    const isMicroTag = volume < 0.00035 && maxDim < 0.16
    const isFlatFloorRug = minDim < 0.024 && pos.y < 0.06
    if (isTinyDetail || isMicroTag || isFlatFloorRug || anyTransparent) {
      mesh.castShadow = false
      removedCasters++
    }
  })
  const castersAfter = castersBefore - removedCasters

  scene.traverse(obj => {
    const light = obj as T.DirectionalLight
    if (light.isDirectionalLight && light.castShadow && light.shadow) {
      if (mapSizeBefore === null) mapSizeBefore = light.shadow.mapSize.x
      light.shadow.mapSize.set(shadowMapTarget, shadowMapTarget)
      if (light.shadow.map) {
        light.shadow.map.dispose()
        light.shadow.map = null
      }
      mapSizeAfter = light.shadow.mapSize.x
    }
  })

  return { castersBefore, castersAfter, removedCasters, mapSizeBefore, mapSizeAfter }
}

export type AdaptivePixelRatioOptions = {
  software: boolean
  maxRatio: number
  minRatio: number
  onApply: (ratio: number) => void
  slowThresholdMs?: number
  fastThresholdMs?: number
}

export class AdaptivePixelRatio {
  private current: number
  private emaMs = 16.6
  private cooldown = 0
  private readonly baseMin: number
  private readonly baseMax: number
  private readonly slowMs: number
  private readonly fastMs: number
  private readonly software: boolean
  private readonly onApply: (r: number) => void

  constructor(opts: AdaptivePixelRatioOptions) {
    this.software = opts.software
    this.baseMax = opts.maxRatio
    this.baseMin = opts.minRatio
    this.current = Math.min(opts.maxRatio, opts.maxRatio)
    this.slowMs = opts.slowThresholdMs ?? 21
    this.fastMs = opts.fastThresholdMs ?? 13.5
    this.onApply = opts.onApply
  }

  get ratio(): number {
    return this.current
  }

  resetToMax(): void {
    this.current = this.baseMax
    this.emaMs = 16.6
    this.cooldown = 1.0
    this.onApply(this.current)
  }

  /** Feed real (unclamped) rAF frame interval in ms. Returns new ratio when changed, else null. */
  sample(frameMsRaw: number, dtSec: number): number | null {
    if (this.software || !Number.isFinite(frameMsRaw) || frameMsRaw <= 0) return null
    if (frameMsRaw > 250) {
      this.cooldown = 1.0
      return null
    }
    this.emaMs = this.emaMs * 0.85 + frameMsRaw * 0.15
    this.cooldown = Math.max(0, this.cooldown - Math.max(0, dtSec))

    if (this.cooldown > 0) return null
    if (this.emaMs > this.slowMs && this.current > this.minBound() + 1e-6) {
      this.current = Math.max(this.minBound(), Math.round((this.current - 0.12) * 100) / 100)
      this.cooldown = 1.0
      this.onApply(this.current)
      return this.current
    }
    if (this.emaMs < this.fastMs && this.current < this.baseMax - 1e-6) {
      this.current = Math.min(this.baseMax, Math.round((this.current + 0.06) * 100) / 100)
      this.cooldown = 2.5
      this.onApply(this.current)
      return this.current
    }
    return null
  }

  private minBound(): number {
    return Math.min(this.baseMin, this.baseMax)
  }
}
