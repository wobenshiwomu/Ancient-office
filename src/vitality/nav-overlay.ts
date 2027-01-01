import * as T from 'three'
import type { NavigationBounds, NavigationObstacle, NavigationPoint } from '../navigation.ts'

/**
 * Floor-space navigation feedback + A* occupancy debug overlay.
 *
 * Every mesh in this overlay overrides `raycast` with a no-op so clicking through
 * the path ribbon, destination ring or occupancy grid never affects workstation
 * monitor picking or floor click-to-walk picking.
 */

const NO_RAYCAST = (): void => {}

export type NavOverlayOptions = {
  bounds: NavigationBounds
  obstacles: readonly NavigationObstacle[]
  isWalkable: (x: number, z: number) => boolean
  cellSize?: number
}

export class NavOverlay {
  readonly group = new T.Group()
  private readonly pathMesh: T.Mesh
  private readonly goalGroup = new T.Group()
  private readonly goalRing: T.Mesh
  private readonly goalBeacon: T.Mesh
  private readonly gridGroup = new T.Group()
  private readonly flashRing: T.Mesh
  private readonly flashMat: T.MeshBasicMaterial
  private flashUntil = 0
  private flashOk = true
  private showPath = true
  private lastPathSig = ''

  constructor(scene: T.Scene, opts: NavOverlayOptions) {
    this.group.name = 'nav-overlay-root'

    const pathMat = new T.MeshBasicMaterial({
      color: '#20d6a8',
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: T.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    this.pathMesh = new T.Mesh(new T.BufferGeometry(), pathMat)
    this.pathMesh.renderOrder = 12
    this.pathMesh.frustumCulled = false
    this.pathMesh.raycast = NO_RAYCAST
    this.group.add(this.pathMesh)

    this.goalRing = new T.Mesh(
      new T.RingGeometry(0.2, 0.3, 40),
      new T.MeshBasicMaterial({ color: '#ffd43b', side: T.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false }),
    )
    this.goalRing.rotation.x = -Math.PI / 2
    this.goalRing.position.y = 0.035
    this.goalRing.raycast = NO_RAYCAST
    this.goalRing.renderOrder = 13

    this.goalBeacon = new T.Mesh(
      new T.CylinderGeometry(0.016, 0.016, 0.7, 10),
      new T.MeshBasicMaterial({ color: '#ffd43b', transparent: true, opacity: 0.6, depthWrite: false }),
    )
    this.goalBeacon.position.y = 0.36
    this.goalBeacon.raycast = NO_RAYCAST

    this.goalGroup.add(this.goalRing, this.goalBeacon)
    this.goalGroup.visible = false
    this.group.add(this.goalGroup)

    // Obstacle outlines for debug grid mode (drawn as yellow/red floor rectangle outlines)
    const boxPts: number[] = []
    for (const o of opts.obstacles) {
      const y = 0.04
      const corners = [
        [o.minX, y, o.minZ], [o.maxX, y, o.minZ],
        [o.maxX, y, o.minZ], [o.maxX, y, o.maxZ],
        [o.maxX, y, o.maxZ], [o.minX, y, o.maxZ],
        [o.minX, y, o.maxZ], [o.minX, y, o.minZ],
      ]
      for (const c of corners) boxPts.push(c[0], c[1], c[2])
    }
    const lineGeo = new T.BufferGeometry()
    lineGeo.setAttribute('position', new T.Float32BufferAttribute(boxPts, 3))
    const lineSegs = new T.LineSegments(lineGeo, new T.LineBasicMaterial({ color: '#ff6b6b', transparent: true, opacity: 0.85, depthWrite: false }))
    lineSegs.raycast = NO_RAYCAST
    lineSegs.renderOrder = 11
    this.gridGroup.add(lineSegs)

    // Build A* occupancy cells once (lazy on first enable)
    const cs = opts.cellSize ?? 0.25
    const half = cs * 0.34
    const okPos: number[] = []
    const badPos: number[] = []
    for (let x = opts.bounds.minX + cs * 0.5; x <= opts.bounds.maxX; x += cs) {
      for (let z = opts.bounds.minZ + cs * 0.5; z <= opts.bounds.maxZ; z += cs) {
        const target = opts.isWalkable(x, z) ? okPos : badPos
        const y = 0.018
        target.push(
          x - half, y, z - half, x + half, y, z - half, x + half, y, z + half,
          x - half, y, z - half, x + half, y, z + half, x - half, y, z + half,
        )
      }
    }
    const makeCells = (arr: number[], color: string, opacity: number) => {
      const g = new T.BufferGeometry()
      g.setAttribute('position', new T.Float32BufferAttribute(arr, 3))
      const m = new T.Mesh(g, new T.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: T.DoubleSide }))
      m.raycast = NO_RAYCAST
      m.renderOrder = 10
      m.frustumCulled = false
      return m
    }
    this.gridGroup.add(makeCells(okPos, '#2ee6a8', 0.16), makeCells(badPos, '#ff5a5f', 0.38))
    this.gridGroup.visible = false
    this.group.add(this.gridGroup)

    this.flashMat = new T.MeshBasicMaterial({ color: '#ff5a5f', side: T.DoubleSide, transparent: true, opacity: 0, depthWrite: false })
    this.flashRing = new T.Mesh(new T.RingGeometry(0.12, 0.24, 32), this.flashMat)
    this.flashRing.rotation.x = -Math.PI / 2
    this.flashRing.raycast = NO_RAYCAST
    this.flashRing.renderOrder = 14
    this.flashRing.visible = false
    this.group.add(this.flashRing)

    scene.add(this.group)
  }

  setShowPath(show: boolean): void {
    this.showPath = show
    if (!show) {
      this.pathMesh.visible = false
      this.goalGroup.visible = false
    }
  }

  setShowGrid(show: boolean): void {
    this.gridGroup.visible = show
  }

  /** Briefly flash a marker at a clicked point (green for accepted, red for rejected). */
  flashAt(p: NavigationPoint, ok: boolean, timeSec: number): void {
    this.flashOk = ok
    this.flashUntil = timeSec + 1.1
    this.flashRing.position.set(p.x, 0.045, p.z)
    this.flashMat.color.set(ok ? '#20e3a2' : '#ff5a5f')
    this.flashRing.visible = true
  }

  /** Update overlay visibility and geometry from current navigation state. */
  update(opts: { active: boolean; points: readonly NavigationPoint[]; goal?: NavigationPoint | null; timeSec: number }): void {
    const activePath = this.showPath && opts.active && opts.points.length >= 2
    if (activePath) {
      const pts = opts.points
      const last = pts[pts.length - 1]
      const sig = `${pts.length}:${pts[0].x.toFixed(2)},${pts[0].z.toFixed(2)}:${last.x.toFixed(2)},${last.z.toFixed(2)}:${pts.map(p => `${p.x.toFixed(2)},${p.z.toFixed(2)}`).join(';')}`
      if (sig !== this.lastPathSig) {
        this.lastPathSig = sig
        this.rebuildRibbon(pts)
      }
      this.pathMesh.visible = true
      if (opts.goal) {
        this.goalGroup.visible = true
        this.goalGroup.position.set(opts.goal.x, 0, opts.goal.z)
      } else {
        this.goalGroup.visible = false
      }
    } else {
      this.pathMesh.visible = false
      this.goalGroup.visible = false
    }

    if (this.goalGroup.visible) {
      const s = 1 + 0.14 * Math.sin(opts.timeSec * 5)
      this.goalRing.scale.set(s, s, 1)
    }

    if (this.flashRing.visible) {
      const rem = this.flashUntil - opts.timeSec
      if (rem <= 0) {
        this.flashRing.visible = false
      } else {
        this.flashMat.opacity = Math.min(1, rem * 1.4) * 0.9
        const s = this.flashOk ? 1 + (1.1 - rem) * 0.5 : 1
        this.flashRing.scale.set(s, s, 1)
      }
    }
  }

  private rebuildRibbon(points: readonly NavigationPoint[]): void {
    const halfW = 0.038
    const y = 0.028
    const verts: number[] = []
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1]
      const dx = b.x - a.x, dz = b.z - a.z
      const len = Math.hypot(dx, dz)
      if (len < 1e-4) continue
      const nx = (-dz / len) * halfW, nz = (dx / len) * halfW
      const ax0 = a.x + nx, az0 = a.z + nz
      const ax1 = a.x - nx, az1 = a.z - nz
      const bx0 = b.x + nx, bz0 = b.z + nz
      const bx1 = b.x - nx, bz1 = b.z - nz
      verts.push(
        ax0, y, az0, ax1, y, az1, bx1, y, bz1,
        ax0, y, az0, bx1, y, bz1, bx0, y, bz0,
      )
    }
    // Small waypoint diamonds at interior corners so turns are readable
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i], r = 0.065
      verts.push(p.x, y + 0.002, p.z - r, p.x + r, y + 0.002, p.z, p.x - r, y + 0.002, p.z)
      verts.push(p.x + r, y + 0.002, p.z, p.x, y + 0.002, p.z + r, p.x - r, y + 0.002, p.z)
    }
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
    this.pathMesh.geometry.dispose()
    this.pathMesh.geometry = geo
  }

  dispose(): void {
    this.group.removeFromParent()
    this.group.traverse(o => {
      const m = o as T.Mesh
      if (m.geometry) m.geometry.dispose()
      const mat = m.material as T.Material | T.Material[] | undefined
      if (Array.isArray(mat)) mat.forEach(mm => mm.dispose())
      else mat?.dispose()
    })
  }
}
