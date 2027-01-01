import * as T from 'three'
import type { NavigationPoint } from '../navigation.ts'

/**
 * Smooth third-person follow camera for walking characters.
 *
 * - Only drives the camera while `active` is true or while easing out (`weight > 0`).
 * - Follows travel heading with a low-pass filter so grid corners never whip the lens.
 * - Pulls in / lifts when the preferred vantage would sit inside furniture or walls.
 * - Returns false from `apply` once fully disengaged so normal roam/desk cameras run untouched.
 */

export type FollowCameraOptions = {
  /** Returns true if camera placement at (x,y,z) is unobstructed and above furniture. */
  isCameraClear: (x: number, y: number, z: number) => boolean
  distance?: number
  height?: number
}

export class WalkFollowCamera {
  private weight = 0
  private initialized = false
  private headingYaw = 0
  private readonly smoothPos = new T.Vector3()
  private readonly smoothLook = new T.Vector3()
  private readonly desiredPos = new T.Vector3()
  private readonly desiredLook = new T.Vector3()
  private readonly lookMatrix = new T.Matrix4()
  private readonly upVec = new T.Vector3(0, 1, 0)
  private readonly tmpFollowQ = new T.Quaternion()
  private readonly isClear: (x: number, y: number, z: number) => boolean
  private readonly baseDist: number
  private readonly baseHeight: number

  constructor(opts: FollowCameraOptions) {
    this.isClear = opts.isCameraClear
    this.baseDist = opts.distance ?? 3.2
    this.baseHeight = opts.height ?? 1.82
  }

  get currentWeight(): number {
    return this.weight
  }

  /** Immediately sync camera internal smoothing state (used when follow starts). */
  snapTo(pos: NavigationPoint, hipY: number, yaw: number): void {
    this.headingYaw = yaw
    this.computeDesired(pos, hipY, yaw)
    this.smoothPos.copy(this.desiredPos)
    this.smoothLook.copy(this.desiredLook)
    this.initialized = true
  }

  reset(): void {
    this.weight = 0
    this.initialized = false
  }

  apply(camera: T.PerspectiveCamera, active: boolean, dt: number, pos: NavigationPoint, hipY: number, yaw: number): boolean {
    const targetW = active ? 1 : 0
    const step = Math.max(0, Math.min(0.1, dt)) * 1.6
    if (this.weight < targetW) this.weight = Math.min(targetW, this.weight + step)
    else if (this.weight > targetW) this.weight = Math.max(targetW, this.weight - step)

    if (this.weight <= 0.001 && !active) {
      this.weight = 0
      this.initialized = false
      return false
    }

    if (active && !this.initialized) {
      this.snapTo(pos, hipY, yaw)
    }

    // Low-pass follow heading
    let diff = yaw - this.headingYaw
    while (diff > Math.PI) diff -= Math.PI * 2
    while (diff < -Math.PI) diff += Math.PI * 2
    this.headingYaw += diff * (1 - Math.exp(-Math.max(0, dt) * 1.8))

    this.computeDesired(pos, hipY, this.headingYaw)
    const kPos = 1 - Math.exp(-Math.max(0, dt) * 5.0)
    const kLook = 1 - Math.exp(-Math.max(0, dt) * 7.0)
    this.smoothPos.lerp(this.desiredPos, kPos)
    this.smoothLook.lerp(this.desiredLook, kLook)

    // Blend from current camera transform to follow transform by weight.
    // Matrix4.lookAt uses camera convention (looks down -Z toward target),
    // unlike Object3D.lookAt which orients +Z toward target.
    const w = this.weight * this.weight * (3 - 2 * this.weight)
    camera.position.lerp(this.smoothPos, w)
    this.lookMatrix.lookAt(camera.position, this.smoothLook, this.upVec)
    this.tmpFollowQ.setFromRotationMatrix(this.lookMatrix)
    camera.quaternion.slerp(this.tmpFollowQ, w)
    camera.rotation.order = 'YXZ'
    camera.updateMatrixWorld(true)
    return true
  }

  private computeDesired(pos: NavigationPoint, hipY: number, yaw: number): void {
    const portrait = typeof innerWidth !== 'undefined' && innerWidth < innerHeight
    const dist = portrait ? this.baseDist + 0.7 : this.baseDist
    const height = portrait ? this.baseHeight + 0.25 : this.baseHeight
    const sin = Math.sin(yaw), cos = Math.cos(yaw)
    // Camera sits behind-and-slightly-left of travel direction for a 3/4 view
    const latX = cos, latZ = -sin
    const sideOffset = 0.65
    const px = pos.x - sin * dist + latX * sideOffset
    const pz = pos.z - cos * dist + latZ * sideOffset

    // Try full vantage; if obstructed, pull closer along offset vector or raise camera
    let chosenX = px, chosenY = height, chosenZ = pz
    const found = (() => {
      for (const f of [1, 0.85, 0.7, 0.55, 0.42]) {
        for (const hy of [height, height + 0.35, height + 0.7]) {
          const cx = pos.x + (px - pos.x) * f
          const cz = pos.z + (pz - pos.z) * f
          if (this.isClear(cx, hy, cz)) return { x: cx, y: hy, z: cz }
        }
      }
      return null
    })()
    if (found) { chosenX = found.x; chosenY = found.y; chosenZ = found.z }

    this.desiredPos.set(chosenX, chosenY, chosenZ)
    // Look slightly ahead of character along heading so path ahead stays in frame
    this.desiredLook.set(pos.x + sin * 0.35, hipY + 0.05, pos.z + cos * 0.35)
  }
}
