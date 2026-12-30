/**
 * Lightweight, Three.js-independent office navigation.
 *
 * Coordinates use the office floor plane: `x` and `z` are horizontal axes and
 * increasing `y` is intentionally not represented here. The planner operates
 * on a regular grid and accepts named landmarks such as workstations, break
 * areas, and meeting areas.
 */

export type NavigationPoint = Readonly<{ x: number; z: number }>

export type NavigationNodeKind =
  | 'workstation'
  | 'break-area'
  | 'meeting-area'
  | 'entrance'
  | 'custom'

export type NavigationNode = {
  id: string
  label: string
  kind: NavigationNodeKind
  position: NavigationPoint
}

export type NavigationBounds = {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export type NavigationObstacle = {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  /** Extra margin around this obstacle, in floor units. */
  clearance?: number
}

export type NavigationOccupant = {
  id: string
  position: NavigationPoint
  /** Radius used for collision avoidance. Defaults to the planner agent radius. */
  radius?: number
  /** Inactive occupants are retained but ignored by the planner. */
  active?: boolean
}

export type OccupancyProvider = (point: NavigationPoint, radius: number) => boolean

export type NavigationMap = {
  bounds: NavigationBounds
  /** Grid spacing in floor units. Defaults to 0.5. */
  cellSize?: number
  nodes?: readonly NavigationNode[]
  obstacles?: readonly NavigationObstacle[]
  occupants?: readonly NavigationOccupant[]
  occupancy?: OccupancyProvider
}

export type NavigationRequestOptions = {
  /** Radius of the moving agent. Defaults to 0.28. */
  agentRadius?: number
  /** Allow diagonal grid moves. Defaults to true. */
  allowDiagonal?: boolean
  /** Ignore these occupants while checking dynamic occupancy. */
  ignoreOccupantIds?: readonly string[]
  /** Maximum number of expanded cells. Defaults to 100000. */
  maxExpanded?: number
}

export type NavigationPath = {
  complete: boolean
  points: NavigationPoint[]
  /** IDs of named nodes represented by this path, in travel order. */
  nodeIds: string[]
  distance: number
  expanded: number
  reason?: 'invalid-target' | 'no-route' | 'search-limit'
}

type GridCell = { x: number; z: number }
type QueueEntry = { key: string; f: number; order: number }
type ResolvedTarget = { point: NavigationPoint; node?: NavigationNode }

const EPSILON = 1e-9
const DEFAULT_CELL_SIZE = 0.5
const DEFAULT_AGENT_RADIUS = 0.28
const DEFAULT_MAX_EXPANDED = 100_000

function finite(value: number): boolean {
  return Number.isFinite(value)
}

function validPoint(point: NavigationPoint): boolean {
  return finite(point.x) && finite(point.z)
}

function distance(a: NavigationPoint, b: NavigationPoint): number {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

function key(cell: GridCell): string {
  return `${cell.x},${cell.z}`
}

function copyPoint(point: NavigationPoint): NavigationPoint {
  return { x: point.x, z: point.z }
}


/**
 * A grid A* planner for a small office floor.
 *
 * Occupancy is deliberately mutable. A simulation can call `setOccupants` on
 * each frame, or provide an `occupancy` callback when another system owns the
 * live positions of agents. `reserve` and `release` are convenience methods
 * for collaborative agents that need short-lived reservations.
 */
export class OfficeNavigation {
  readonly bounds: NavigationBounds
  readonly cellSize: number

  private readonly nodes = new Map<string, NavigationNode>()
  private obstacles: NavigationObstacle[]
  private occupants = new Map<string, NavigationOccupant>()
  private occupancy?: OccupancyProvider
  private readonly reservations = new Map<string, NavigationOccupant>()

  constructor(map: NavigationMap) {
    if (!map || !map.bounds) throw new Error('Navigation bounds are required')
    const { minX, maxX, minZ, maxZ } = map.bounds
    if (![minX, maxX, minZ, maxZ].every(finite) || maxX <= minX || maxZ <= minZ) {
      throw new Error('Navigation bounds must be finite and have positive size')
    }
    const cellSize = map.cellSize ?? DEFAULT_CELL_SIZE
    if (!finite(cellSize) || cellSize <= 0) throw new Error('Navigation cellSize must be greater than zero')

    this.bounds = { minX, maxX, minZ, maxZ }
    this.cellSize = cellSize
    this.obstacles = [...(map.obstacles ?? [])].map(obstacle => ({ ...obstacle }))
    this.setNodes(map.nodes ?? [])
    this.setOccupants(map.occupants ?? [])
    this.occupancy = map.occupancy
  }

  setNodes(nodes: readonly NavigationNode[]): void {
    for (const node of nodes) this.addNode(node)
  }

  addNode(node: NavigationNode): void {
    if (!node || !node.id || !validPoint(node.position)) throw new Error('Navigation node requires an id and finite position')
    if (!this.inBounds(node.position)) throw new Error(`Navigation node is outside bounds: ${node.id}`)
    this.nodes.set(node.id, {
      id: node.id,
      label: node.label || node.id,
      kind: node.kind || 'custom',
      position: copyPoint(node.position),
    })
  }

  removeNode(id: string): boolean {
    return this.nodes.delete(id)
  }

  getNode(id: string): NavigationNode | undefined {
    const node = this.nodes.get(id)
    return node && { ...node, position: copyPoint(node.position) }
  }

  listNodes(): NavigationNode[] {
    return [...this.nodes.values()].map(node => ({ ...node, position: copyPoint(node.position) }))
  }

  setObstacles(obstacles: readonly NavigationObstacle[]): void {
    this.obstacles = obstacles.map(obstacle => ({ ...obstacle }))
  }

  setOccupancyProvider(provider?: OccupancyProvider): void {
    this.occupancy = provider
  }

  setOccupants(occupants: readonly NavigationOccupant[]): void {
    this.occupants.clear()
    for (const occupant of occupants) this.setOccupant(occupant)
  }

  setOccupant(occupant: NavigationOccupant): void {
    if (!occupant || !occupant.id || !validPoint(occupant.position)) throw new Error('Occupant requires an id and finite position')
    this.occupants.set(occupant.id, {
      id: occupant.id,
      position: copyPoint(occupant.position),
      radius: occupant.radius,
      active: occupant.active,
    })
  }

  removeOccupant(id: string): boolean {
    this.reservations.delete(id)
    return this.occupants.delete(id)
  }

  /** Reserve a temporary circular area for a collaborating agent. */
  reserve(id: string, position: NavigationPoint, radius = DEFAULT_AGENT_RADIUS): void {
    if (!id || !validPoint(position)) throw new Error('A reservation requires an id and finite position')
    if (!finite(radius) || radius < 0) throw new Error('Reservation radius must be non-negative')
    const reservation = { id, position: copyPoint(position), radius, active: true }
    this.reservations.set(id, reservation)
  }

  release(id: string): void {
    this.reservations.delete(id)
  }

  inBounds(point: NavigationPoint): boolean {
    return validPoint(point)
      && point.x >= this.bounds.minX - EPSILON
      && point.x <= this.bounds.maxX + EPSILON
      && point.z >= this.bounds.minZ - EPSILON
      && point.z <= this.bounds.maxZ + EPSILON
  }

  /** Find a route between coordinates or named landmarks. */
  findPath(from: string | NavigationPoint, to: string | NavigationPoint, options: NavigationRequestOptions = {}): NavigationPath {
    const start = this.resolveTarget(from)
    const goal = this.resolveTarget(to)
    if (!start || !goal) return { complete: false, points: [], nodeIds: [], distance: 0, expanded: 0, reason: 'invalid-target' }
    return this.findPointPath(start, goal, options)
  }

  /** Convenience API used by collaborating agents travelling to an AI workstation. */
  pathToWorkstation(agentId: string, workstationId: string, options: NavigationRequestOptions & { from?: NavigationPoint | string } = {}): NavigationPath {
    const from = options.from ?? this.occupants.get(agentId)?.position
    if (!from) return { complete: false, points: [], nodeIds: [], distance: 0, expanded: 0, reason: 'invalid-target' }
    const ignore = new Set(options.ignoreOccupantIds ?? [])
    ignore.add(agentId)
    return this.findPath(from, workstationId, { ...options, ignoreOccupantIds: [...ignore] })
  }

  private resolveTarget(target: string | NavigationPoint): ResolvedTarget | undefined {
    if (typeof target === 'string') {
      const node = this.nodes.get(target)
      return node ? { node, point: copyPoint(node.position) } : undefined
    }
    return validPoint(target) && this.inBounds(target) ? { point: copyPoint(target) } : undefined
  }

  private findPointPath(start: ResolvedTarget, goal: ResolvedTarget, options: NavigationRequestOptions): NavigationPath {
    const agentRadius = options.agentRadius ?? DEFAULT_AGENT_RADIUS
    const allowDiagonal = options.allowDiagonal ?? true
    const maxExpanded = options.maxExpanded ?? DEFAULT_MAX_EXPANDED
    if (!finite(agentRadius) || agentRadius < 0 || !Number.isInteger(maxExpanded) || maxExpanded <= 0) {
      return { complete: false, points: [], nodeIds: [], distance: 0, expanded: 0, reason: 'invalid-target' }
    }

    const startCell = this.nearestWalkableCell(start.point, agentRadius, options)
    const goalCell = this.nearestWalkableCell(goal.point, agentRadius, options)
    if (!startCell || !goalCell) return { complete: false, points: [], nodeIds: [], distance: 0, expanded: 0, reason: 'no-route' }

    const open: QueueEntry[] = []
    const gScore = new Map<string, number>()
    const cameFrom = new Map<string, string>()
    const startKey = key(startCell)
    const goalKey = key(goalCell)
    let insertionOrder = 0
    gScore.set(startKey, 0)
    open.push({ key: startKey, f: this.heuristic(startCell, goalCell, allowDiagonal), order: insertionOrder++ })
    const closed = new Set<string>()
    let expanded = 0
    let found = false

    while (open.length > 0) {
      open.sort((a, b) => a.f - b.f || a.order - b.order)
      const currentEntry = open.shift() as QueueEntry
      if (closed.has(currentEntry.key)) continue
      closed.add(currentEntry.key)
      expanded++
      if (expanded > maxExpanded) return { complete: false, points: [], nodeIds: [], distance: 0, expanded, reason: 'search-limit' }
      if (currentEntry.key === goalKey) {
        found = true
        break
      }
      const current = this.parseKey(currentEntry.key)
      for (const next of this.neighbors(current, allowDiagonal, agentRadius, options)) {
        const nextKey = key(next)
        if (closed.has(nextKey) || !this.cellWalkable(next, agentRadius, options)) continue
        const stepCost = Math.hypot(next.x - current.x, next.z - current.z)
        const tentative = (gScore.get(currentEntry.key) ?? Infinity) + stepCost
        if (tentative < (gScore.get(nextKey) ?? Infinity)) {
          cameFrom.set(nextKey, currentEntry.key)
          gScore.set(nextKey, tentative)
          open.push({ key: nextKey, f: tentative + this.heuristic(next, goalCell, allowDiagonal), order: insertionOrder++ })
        }
      }
    }

    if (!found) return { complete: false, points: [], nodeIds: [], distance: 0, expanded, reason: 'no-route' }

    const cells: GridCell[] = []
    let currentKey = goalKey
    cells.push(this.parseKey(currentKey))
    while (currentKey !== startKey) {
      const previous = cameFrom.get(currentKey)
      if (!previous) return { complete: false, points: [], nodeIds: [], distance: 0, expanded, reason: 'no-route' }
      currentKey = previous
      cells.push(this.parseKey(currentKey))
    }
    cells.reverse()
    const rawPoints = cells.map(cell => this.cellPoint(cell))
    rawPoints[0] = copyPoint(start.point)
    rawPoints[rawPoints.length - 1] = copyPoint(goal.point)
    const smooth = this.smoothPath(rawPoints, agentRadius, options)
    const nodeIds = this.pathNodeIds(smooth, start.node, goal.node)
    return { complete: true, points: smooth, nodeIds, distance: this.pathDistance(smooth), expanded }
  }

  private nearestWalkableCell(point: NavigationPoint, radius: number, options: NavigationRequestOptions): GridCell | undefined {
    const ideal = this.pointCell(point)
    if (this.cellWalkable(ideal, radius, options)) return ideal
    // Search outward in rings so landmarks can sit directly beside furniture.
    const maxRing = Math.ceil(Math.max(this.bounds.maxX - this.bounds.minX, this.bounds.maxZ - this.bounds.minZ) / this.cellSize)
    for (let ring = 1; ring <= maxRing; ring++) {
      let best: GridCell | undefined
      let bestDistance = Infinity
      for (let x = ideal.x - ring; x <= ideal.x + ring; x++) {
        for (let z = ideal.z - ring; z <= ideal.z + ring; z++) {
          if (Math.max(Math.abs(x - ideal.x), Math.abs(z - ideal.z)) !== ring) continue
          const cell = { x, z }
          if (!this.cellWalkable(cell, radius, options)) continue
          const candidateDistance = Math.hypot(x - ideal.x, z - ideal.z)
          if (candidateDistance < bestDistance) {
            best = cell
            bestDistance = candidateDistance
          }
        }
      }
      if (best) return best
    }
    return undefined
  }

  private pointCell(point: NavigationPoint): GridCell {
    return {
      x: Math.round((point.x - this.bounds.minX) / this.cellSize),
      z: Math.round((point.z - this.bounds.minZ) / this.cellSize),
    }
  }

  private cellPoint(cell: GridCell): NavigationPoint {
    return {
      x: this.bounds.minX + cell.x * this.cellSize,
      z: this.bounds.minZ + cell.z * this.cellSize,
    }
  }

  private parseKey(value: string): GridCell {
    const [x, z] = value.split(',').map(Number)
    return { x, z }
  }

  private cellInBounds(cell: GridCell): boolean {
    return this.inBounds(this.cellPoint(cell))
  }

  private cellWalkable(cell: GridCell, radius: number, options: NavigationRequestOptions): boolean {
    const point = this.cellPoint(cell)
    if (!this.cellInBounds(cell) || this.isObstacle(point, radius) || this.isOccupied(point, radius, options.ignoreOccupantIds ?? [])) return false
    return true
  }

  private isObstacle(point: NavigationPoint, radius: number): boolean {
    return this.obstacles.some(obstacle => {
      const clearance = Math.max(0, obstacle.clearance ?? 0) + radius
      const minX = obstacle.minX - clearance
      const maxX = obstacle.maxX + clearance
      const minZ = obstacle.minZ - clearance
      const maxZ = obstacle.maxZ + clearance
      return point.x >= minX - EPSILON && point.x <= maxX + EPSILON && point.z >= minZ - EPSILON && point.z <= maxZ + EPSILON
    })
  }

  private isOccupied(point: NavigationPoint, radius: number, ignored: readonly string[]): boolean {
    const ignoredSet = new Set(ignored)
    for (const occupant of [...this.occupants.values(), ...this.reservations.values()]) {
      if (occupant.active === false || ignoredSet.has(occupant.id)) continue
      if (distance(point, occupant.position) <= radius + (occupant.radius ?? radius)) return true
    }
    return this.occupancy?.(point, radius) ?? false
  }

  private neighbors(cell: GridCell, allowDiagonal: boolean, radius: number, options: NavigationRequestOptions): GridCell[] {
    const result: GridCell[] = []
    const directions = allowDiagonal
      ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
      : [[1, 0], [-1, 0], [0, 1], [0, -1]]
    for (const [dx, dz] of directions) {
      const next = { x: cell.x + dx, z: cell.z + dz }
      if (dx !== 0 && dz !== 0 && allowDiagonal) {
        // A diagonal move may not squeeze between two blocked orthogonal cells.
        const horizontal = { x: cell.x + dx, z: cell.z }
        const vertical = { x: cell.x, z: cell.z + dz }
        if (!this.cellWalkable(horizontal, radius, options) || !this.cellWalkable(vertical, radius, options)) continue
      }
      if (this.cellInBounds(next)) result.push(next)
    }
    return result
  }

  private heuristic(a: GridCell, b: GridCell, allowDiagonal: boolean): number {
    const dx = Math.abs(a.x - b.x)
    const dz = Math.abs(a.z - b.z)
    return this.cellSize * (allowDiagonal ? Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz) : dx + dz)
  }

  private smoothPath(points: NavigationPoint[], radius: number, options: NavigationRequestOptions): NavigationPoint[] {
    if (points.length <= 2) return points.map(copyPoint)
    const result: NavigationPoint[] = [copyPoint(points[0])]
    let anchor = 0
    while (anchor < points.length - 1) {
      let furthest = anchor + 1
      for (let candidate = points.length - 1; candidate > furthest; candidate--) {
        if (this.lineWalkable(points[anchor], points[candidate], radius, options)) {
          furthest = candidate
          break
        }
      }
      result.push(copyPoint(points[furthest]))
      anchor = furthest
    }
    return result
  }

  private lineWalkable(a: NavigationPoint, b: NavigationPoint, radius: number, options: NavigationRequestOptions): boolean {
    const length = distance(a, b)
    const samples = Math.max(1, Math.ceil(length / (this.cellSize * 0.45)))
    for (let index = 1; index < samples; index++) {
      const t = index / samples
      const point = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
      if (!this.inBounds(point) || this.isObstacle(point, radius) || this.isOccupied(point, radius, options.ignoreOccupantIds ?? [])) return false
    }
    return true
  }

  private pathDistance(points: readonly NavigationPoint[]): number {
    let result = 0
    for (let index = 1; index < points.length; index++) result += distance(points[index - 1], points[index])
    return result
  }

  private pathNodeIds(points: readonly NavigationPoint[], start?: NavigationNode, goal?: NavigationNode): string[] {
    const result: string[] = []
    const add = (id: string) => {
      if (!result.includes(id)) result.push(id)
    }
    if (start) add(start.id)
    for (const node of this.nodes.values()) {
      if (node === start || node === goal) continue
      if (points.some(point => distance(point, node.position) <= this.cellSize * 0.7)) add(node.id)
    }
    if (goal) add(goal.id)
    return result
  }
}

export function createOfficeNavigation(map: NavigationMap): OfficeNavigation {
  return new OfficeNavigation(map)
}
