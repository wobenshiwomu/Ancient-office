import type { OfficeNavigation, NavigationPoint } from '../navigation.ts'

/**
 * Pure office vitality state machine + A* path follower.
 *
 * This module has NO DOM or WebGL dependency and is deterministic given the same
 * seed and dt sequence. It decides where the character is, where she is walking,
 * which standing/seated motion to play and how much to blend desk vs stand pose.
 * `avatar-driver.ts` turns the snapshot into actual bone transforms.
 *
 * Movement geometry notes:
 * - Seated root faces `seatForward`; the chair backrest lies behind it at roughly
 *   -0.21 m along `seatForward`. Rising straight back to a point behind the chair
 *   walks through the backrest, so departure lifts near the seat front and then
 *   steps sideways into the aisle (`seatLateral`), and return walks A* to a lateral
 *   aisle approach point, turns toward the desk and steps sideways onto the seat.
 * - `walk-out` / `walk-back` positions always move in straight sub-steps along
 *   validated route segments (`planRoute` samples every 8 cm with `isWalkable`).
 */
export type VitalityMode =
  | 'type'        // seated typing at workstation
  | 'sit'         // seated idle at workstation
  | 'desk-think'  // seated thinking overlay
  | 'desk-raise'  // seated raise hand / wave / cheer overlay
  | 'rise'        // standing up from seat to lateral aisle point
  | 'walk-out'    // following A* path from aisle exit to destination
  | 'activity'    // standing at destination performing activity playlist (or lingering)
  | 'walk-back'   // following A* path back to chair side aisle approach
  | 'sit-down'    // turning toward desk and lowering onto chair seat

export type DeskActivityItem = {
  clipId: string
  duration: number
  /** If set, loop playback time inside [start, end] seconds of the clip. */
  loopWindow?: readonly [number, number]
  /** Procedural wrist wave amplitude applied while item is active. */
  waveAmp?: number
}

export type VitalityDestination = {
  id: string
  label: string
  /** Walkable floor standing point near the destination (not inside chair/desks). */
  position: NavigationPoint
  /** Horizontal yaw in radians (local +Z forward) to face during activity. */
  faceYaw: number
  activities: readonly DeskActivityItem[]
}

export type DeskOverlaySnapshot = {
  clipId: string
  time: number
  loop: boolean
  weight: number
}

export type VitalitySnapshot = {
  mode: VitalityMode
  deskMode: 'type' | 'sit'
  atDesk: boolean
  /** Horizontal root position XZ (world floor plane). */
  pos: NavigationPoint
  /** Root Y rotation in radians (local +Z forward maps to (sin(yaw), 0, cos(yaw))). */
  yaw: number
  /** 0 = seated desk pose, 1 = standing VRMA pose. Smoothly blended on rise/sit-down. */
  standWeight: number
  standClipId: string
  standClipTime: number
  standLoop: boolean
  /** Procedural wave oscillation amplitude on the raised hand (0 = none). */
  waveAmp: number
  /** Overlay applied on top of seated desk pose (upper-body roles only). */
  deskOverlay: DeskOverlaySnapshot | null
  destinationLabel: string
  statusText: string
  autoVitality: boolean
  /** Remaining path waypoints ahead of current position (visualization / tests). */
  remainingPath?: readonly NavigationPoint[]
  /** Current horizontal ground speed in m/s. */
  speed?: number
  /** Destination floor point while walking or staying at a stop. */
  goalPos?: NavigationPoint
}

export type VitalityDirectorOptions = {
  navigation: OfficeNavigation
  seatAnchor: NavigationPoint
  /** Normalized horizontal forward direction from seat toward keyboard. */
  seatForward: NavigationPoint
  /** Pre-verified walkable point behind the chair where she stands after rising (fallback). */
  standPoint: NavigationPoint
  destinations: readonly VitalityDestination[]
  walkSpeed?: number
  agentRadius?: number
  seed?: number
  autoVitality?: boolean
  /** Fallback horizontal root XZ of seated desk pose (driver refines with measured value). */
  initialSeatRoot?: NavigationPoint
  /** Optional exact floor walkability predicate (e.g. office floorWalkable) for route safety. */
  isWalkable?: (x: number, z: number) => boolean
  /** Optional normalized horizontal lateral direction perpendicular to seatForward. */
  seatLateral?: NavigationPoint
  /** Lateral aisle offset from seat center for side exit / side approach (default 0.66 m). */
  aisleOffset?: number
  /** Max planar acceleration m/s^2 and deceleration m/s^2 (defaults 2.4 / 3.2). */
  acceleration?: number
  deceleration?: number
  /** Seconds to stand still at named stroll destination before walking back (default 3.0). */
  stillHoldDuration?: number
}

export type WalkToOptions = {
  label?: string
  faceYaw?: number
  /** Stay at the destination until next command instead of returning to desk. Default true. */
  stay?: boolean
  activities?: readonly DeskActivityItem[]
}

type ManualHold = {
  clipId: string
  time: number
  duration: number
  loopWindow?: readonly [number, number]
  waveAmp: number
}

type DeparturePlan = {
  dest: VitalityDestination
  lateral: boolean
  sideSign: number
  liftXZ: NavigationPoint
  exitXZ: NavigationPoint
  route: NavigationPoint[]
}

const AT_DESK_MODES: ReadonlySet<VitalityMode> = new Set<VitalityMode>(['type', 'sit', 'desk-think', 'desk-raise'])

function smoothstep(a: number, b: number, x: number): number {
  if (b <= a) return x < a ? 0 : 1
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export function wrapPi(angle: number): number {
  let a = angle
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapPi(b - a) * t
}

function moveAngleToward(current: number, target: number, maxStep: number): number {
  const diff = wrapPi(target - current)
  if (Math.abs(diff) <= maxStep) return target
  return current + Math.sign(diff) * maxStep
}

function lerpPoint(a: NavigationPoint, b: NavigationPoint, t: number): NavigationPoint {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
}

function dist2(a: NavigationPoint, b: NavigationPoint): number {
  return Math.hypot(b.x - a.x, b.z - a.z)
}

/** Deterministic Mulberry32 PRNG so tests and replays are reproducible. */
function createRng(seed: number): () => number {
  let s = (seed >>> 0) || 0x9e3779b9
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export class VitalityDirector {
  readonly options: VitalityDirectorOptions
  mode: VitalityMode = 'type'
  deskMode: 'type' | 'sit' = 'type'
  resumeDeskMode: 'type' | 'sit' = 'type'
  autoVitality: boolean
  stateTime = 0
  stateDuration = 0
  pos: NavigationPoint
  yaw: number
  readonly seatYaw: number
  standClipId = 'idle'
  standClipTime = 0
  standLoop = true
  waveAmp = 0
  overlayTime = 0
  overlayDuration = 0
  overlayClipId = 'thinkLook'
  overlayLoop = true
  overlayWaveAmp = 0
  overlayPeakWeight = 0.95
  measuredSeatRoot: NavigationPoint

  path: NavigationPoint[] = []
  pathIndex = 0
  destination: VitalityDestination | null = null
  activityQueue: DeskActivityItem[] = []
  activityIndex = 0
  activityTime = 0
  manual: ManualHold | null = null
  manualQueueReturnMode: VitalityMode | null = null
  autoTimer = 12

  currentSpeed = 0
  /** Side (+1 / -1 along lateral) used for side exit and preferred return. */
  exitSide = 1
  private stayOnArrive = false
  private returnAfterRise = false
  private readonly rng: () => number
  private readonly speed: number
  private readonly agentRadius: number
  private readonly accel: number
  private readonly decel: number
  private readonly fwd: NavigationPoint
  private readonly lat: NavigationPoint
  private lastLabel = '在岗打字'

  // Transition interpolation endpoints (captured at mode entry so direction is continuous)
  private riseStartXZ: NavigationPoint = { x: 0, z: 0 }
  private riseLiftXZ: NavigationPoint = { x: 0, z: 0 }
  private riseExitXZ: NavigationPoint = { x: 0, z: 0 }
  private riseTargetYaw = 0
  private riseStartSw = 0
  private riseLateral = false
  private sitStartXZ: NavigationPoint = { x: 0, z: 0 }
  private sitMidXZ: NavigationPoint = { x: 0, z: 0 }
  private sitStartSw = 1
  private sitLateral = false

  constructor(options: VitalityDirectorOptions) {
    if (!options || !options.navigation) throw new Error('VitalityDirector requires navigation')
    if (!options.seatAnchor || !options.seatForward || !options.standPoint) {
      throw new Error('VitalityDirector requires seatAnchor, seatForward and standPoint')
    }
    this.options = options
    this.navigation = options.navigation
    this.rng = createRng(options.seed ?? 20261231)
    this.speed = options.walkSpeed && options.walkSpeed > 0.1 ? options.walkSpeed : 0.85
    this.agentRadius = options.agentRadius && options.agentRadius > 0.05 ? options.agentRadius : 0.24
    this.accel = options.acceleration && options.acceleration > 0.2 ? options.acceleration : 2.4
    this.decel = options.deceleration && options.deceleration > 0.2 ? options.deceleration : 3.2
    this.autoVitality = options.autoVitality ?? false

    const fl = Math.hypot(options.seatForward.x, options.seatForward.z) || 1
    this.fwd = { x: options.seatForward.x / fl, z: options.seatForward.z / fl }
    const rawLat = options.seatLateral ?? { x: this.fwd.z, z: -this.fwd.x }
    const ll = Math.hypot(rawLat.x, rawLat.z) || 1
    this.lat = { x: rawLat.x / ll, z: rawLat.z / ll }

    this.seatYaw = Math.atan2(this.fwd.x, this.fwd.z)
    this.yaw = this.seatYaw
    this.measuredSeatRoot = options.initialSeatRoot
      ? { ...options.initialSeatRoot }
      : {
        x: options.seatAnchor.x + this.fwd.x * 0.1,
        z: options.seatAnchor.z + this.fwd.z * 0.1,
      }
    this.pos = { ...this.measuredSeatRoot }
  }

  private readonly navigation: OfficeNavigation

  get atDesk(): boolean {
    return AT_DESK_MODES.has(this.mode)
  }

  /** Called by avatar driver with actual root XZ produced by the desk pose solver. */
  setMeasuredSeatRoot(x: number, z: number): void {
    if (Number.isFinite(x) && Number.isFinite(z)) this.measuredSeatRoot = { x, z }
  }

  setAutoVitality(enabled: boolean): void {
    this.autoVitality = !!enabled
    if (this.autoVitality) this.autoTimer = 10 + this.rng() * 6
  }

  private pointWalkable(x: number, z: number): boolean {
    return this.options.isWalkable ? this.options.isWalkable(x, z) : true
  }

  /** Lateral aisle point beside the chair that clears its footprint and armrest. */
  private sideAislePoint(sideSign: number): { point: NavigationPoint; sideSign: number } | null {
    const baseOffset = this.options.aisleOffset && this.options.aisleOffset > 0.3 ? this.options.aisleOffset : 0.66
    for (const L of [baseOffset, baseOffset + 0.1, baseOffset + 0.22, baseOffset - 0.06]) {
      if (L < 0.45) continue
      // Forward offset +0.05 m relative to seatAnchor keeps clear of backrest (-0.15 m) and armrest (-0.14..+0.05 m).
      const p = {
        x: this.options.seatAnchor.x + this.fwd.x * 0.05 + this.lat.x * sideSign * L,
        z: this.options.seatAnchor.z + this.fwd.z * 0.05 + this.lat.z * sideSign * L,
      }
      if (this.pointWalkable(p.x, p.z)) return { point: p, sideSign }
    }
    return null
  }

  /** Candidate sides ordered by alignment toward a target point. */
  private orderedSides(target?: NavigationPoint): number[] {
    let preferred = this.exitSide || 1
    if (target) {
      const dx = target.x - this.options.seatAnchor.x
      const dz = target.z - this.options.seatAnchor.z
      const dotLat = dx * this.lat.x + dz * this.lat.z
      if (Math.abs(dotLat) > 0.2) preferred = dotLat > 0 ? 1 : -1
    }
    return [preferred, -preferred]
  }

  /** Build a departure plan (lateral side exit preferred, legacy behind-chair fallback). */
  private buildDeparture(dest: VitalityDestination, targetOverride?: NavigationPoint): DeparturePlan | null {
    const goal = targetOverride ?? dest.position
    for (const side of this.orderedSides(goal)) {
      const ap = this.sideAislePoint(side)
      if (!ap) continue
      const route = this.planRoute(ap.point, goal)
      if (!route) continue
      const s = side
      const liftXZ = {
        x: this.options.seatAnchor.x + this.fwd.x * 0.08 + this.lat.x * s * 0.18,
        z: this.options.seatAnchor.z + this.fwd.z * 0.08 + this.lat.z * s * 0.18,
      }
      return { dest, lateral: true, sideSign: s, liftXZ, exitXZ: ap.point, route }
    }
    // Legacy fallback for maps where lateral aisles beside the chair are obstructed
    if (this.pointWalkable(this.options.standPoint.x, this.options.standPoint.z)) {
      const route = this.planRoute(this.options.standPoint, goal)
      if (route) {
        return {
          dest, lateral: false, sideSign: 0,
          liftXZ: { ...this.options.standPoint },
          exitXZ: { ...this.options.standPoint },
          route,
        }
      }
    }
    return null
  }

  private commitDeparture(plan: DeparturePlan, targetOverride: NavigationPoint | null, stay: boolean): void {
    this.stayOnArrive = stay
    this.destination = plan.dest
    this.lastLabel = `前往${plan.dest.label}`
    this.resumeDeskMode = this.atDesk ? (this.mode === 'sit' ? 'sit' : this.resumeDeskMode) : this.resumeDeskMode
    this.manual = null
    this.clearDeskOverlay()

    if (targetOverride) {
      this.destination = { ...plan.dest, position: { ...targetOverride } }
    }

    const r = plan.route
    // Path for walk-out begins at exitXZ; end of rise snaps to exitXZ continuously.
    this.path = r.map(p => ({ x: p.x, z: p.z }))
    if (!this.path.length || dist2(this.path[0], plan.exitXZ) > 1e-4) this.path.unshift({ ...plan.exitXZ })
    else this.path[0] = { ...plan.exitXZ }
    this.pathIndex = this.path.length > 1 ? 1 : 0

    this.riseStartSw = this.computeStandWeight()
    if (plan.lateral) {
      this.riseStartXZ = { ...this.pos }
      this.riseLiftXZ = { ...plan.liftXZ }
      this.riseExitXZ = { ...plan.exitXZ }
    } else {
      // Legacy non-lateral fallback rise
      this.riseStartXZ = { x: this.options.seatAnchor.x + this.fwd.x * 0.1, z: this.options.seatAnchor.z + this.fwd.z * 0.1 }
      this.riseLiftXZ = { ...this.riseStartXZ }
      this.riseExitXZ = { ...plan.exitXZ }
    }
    this.riseLateral = plan.lateral
    this.exitSide = plan.sideSign || this.exitSide
    const nextPt = this.path[Math.min(this.path.length - 1, this.path.length > 1 ? 1 : 0)]
    this.riseTargetYaw = nextPt
      ? Math.atan2(nextPt.x - plan.exitXZ.x, nextPt.z - plan.exitXZ.z)
      : plan.dest.faceYaw

    this.enterMode('rise', plan.lateral ? 1.45 : 0.95)
  }

  private planRoute(from: NavigationPoint, to: NavigationPoint): NavigationPoint[] | null {
    if (!this.pointWalkable(to.x, to.z)) return null
    const result = this.navigation.findPath(from, to, { agentRadius: this.agentRadius, allowDiagonal: true })
    if (!result.complete || !result.points.length) return null
    const pts = result.points.map(p => ({ x: p.x, z: p.z }))
    if (pts.length > 1 && dist2(pts[0], from) < 0.08) pts.shift()
    pts.unshift({ x: from.x, z: from.z })
    if (dist2(pts[pts.length - 1], to) > 0.02) pts.push({ x: to.x, z: to.z })
    else pts[pts.length - 1] = { x: to.x, z: to.z }
    // Deduplicate near-identical consecutive points to avoid zero-length corners
    const clean: NavigationPoint[] = []
    for (const p of pts) {
      if (!clean.length || dist2(clean[clean.length - 1], p) > 0.03) clean.push(p)
    }
    if (clean.length > 1 && dist2(clean[clean.length - 1], to) < 0.03) clean[clean.length - 1] = { x: to.x, z: to.z }
    for (let i = 0; i < clean.length - 1; i++) {
      const a = clean[i], b = clean[i + 1]
      const segLen = Math.hypot(b.x - a.x, b.z - a.z)
      const samples = Math.max(1, Math.ceil(segLen / 0.08))
      for (let k = 1; k <= samples; k++) {
        const x = a.x + (b.x - a.x) * (k / samples)
        const z = a.z + (b.z - a.z) * (k / samples)
        if (!this.pointWalkable(x, z)) return null
      }
    }
    return clean
  }

  private chooseDestination(preferredId?: string, from?: NavigationPoint): VitalityDestination | null {
    const dests = this.options.destinations
    if (!dests.length) return null
    const origin = from ?? this.options.standPoint
    if (preferredId) {
      const exact = dests.find(d => d.id === preferredId)
      if (!exact || !this.pointWalkable(exact.position.x, exact.position.z)) return null
      if (from) return this.planRoute(origin, exact.position) ? exact : null
      return this.buildDeparture(exact) ? exact : null
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const cand = dests[Math.floor(this.rng() * dests.length)]
      if (cand.id === this.destination?.id && dests.length > 1) continue
      const ok = from ? this.planRoute(origin, cand.position) : this.buildDeparture(cand)
      if (ok) return cand
    }
    for (const cand of dests) {
      const ok = from ? this.planRoute(origin, cand.position) : this.buildDeparture(cand)
      if (ok) return cand
    }
    return null
  }

  /** Trigger a leisure stroll with A* pathfinding to a landmark and back to seat. */
  triggerStroll(destinationId?: string): boolean {
    if (this.atDesk) {
      const dest = this.chooseDestination(destinationId)
      if (!dest) return false
      const plan = this.buildDeparture(dest)
      if (!plan) return false
      this.resumeDeskMode = this.mode === 'sit' ? 'sit' : 'type'
      this.commitDeparture(plan, null, false)
      return true
    }
    if (this.mode === 'walk-out' || this.mode === 'activity' || this.mode === 'walk-back' || this.mode === 'sit-down') {
      const dest = this.chooseDestinationFrom(this.pos, destinationId)
      if (!dest) return false
      const route = this.planRoute(this.pos, dest.position)
      if (!route) return false
      this.stayOnArrive = false
      this.returnAfterRise = false
      this.destination = dest
      this.path = route
      this.pathIndex = route.length > 1 ? 1 : 0
      this.manual = null
      this.enterMode('walk-out', 0)
      return true
    }
    return false
  }

  private chooseDestinationFrom(from: NavigationPoint, preferredId?: string): VitalityDestination | null {
    const dests = this.options.destinations
    if (!dests.length) return null
    if (preferredId) {
      const exact = dests.find(d => d.id === preferredId)
      return exact && this.planRoute(from, exact.position) ? exact : null
    }
    for (let i = 0; i < dests.length; i++) {
      const idx = Math.floor(this.rng() * dests.length)
      const cand = dests[idx]
      if (cand.id === this.destination?.id) continue
      if (this.planRoute(from, cand.position)) return cand
    }
    for (const cand of dests) if (this.planRoute(from, cand.position)) return cand
    return null
  }

  /**
   * Point-and-go locomotion to an arbitrary walkable floor coordinate.
   * By default she walks there, looks around briefly and lingers until the next command.
   */
  walkToPoint(target: NavigationPoint, options: WalkToOptions = {}): boolean {
    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return false
    if (!this.pointWalkable(target.x, target.z)) return false

    const label = options.label ?? '指定地点'
    const acts = options.activities && options.activities.length
      ? options.activities
      : [{ clipId: 'thinkLook', duration: 4.2, loopWindow: [0, 3.3] as const }, { clipId: 'headTilt', duration: 3.2 }]
    // Keep current heading by default: never rotate back toward origin on arrival
    const faceYaw = options.faceYaw ?? this.yaw

    if (this.atDesk) {
      const customDest: VitalityDestination = { id: '__walkto', label, position: { x: target.x, z: target.z }, faceYaw, activities: acts }
      const plan = this.buildDeparture(customDest, target)
      if (!plan) return false
      this.resumeDeskMode = this.mode === 'sit' ? 'sit' : this.resumeDeskMode
      this.commitDeparture(plan, target, options.stay ?? true)
      return true
    }

    if (this.mode === 'rise') {
      // Still inside chair rise envelope: only accept if current pos is walkable or route still valid
      const route = this.planRoute(this.pos, target)
      if (!route) return false
      this.stayOnArrive = options.stay ?? true
      this.returnAfterRise = false
      this.destination = { id: '__walkto', label, position: { x: target.x, z: target.z }, faceYaw, activities: acts }
      this.lastLabel = `前往${label}`
      this.path = route
      this.pathIndex = route.length > 1 ? 1 : 0
      this.manual = null
      this.enterMode('walk-out', 0)
      return true
    }

    const route = this.planRoute(this.pos, target)
    if (!route) return false
    this.stayOnArrive = options.stay ?? true
    this.returnAfterRise = false
    this.destination = { id: '__walkto', label, position: { x: target.x, z: target.z }, faceYaw, activities: acts }
    this.lastLabel = `前往${label}`
    this.path = route
    this.pathIndex = route.length > 1 ? 1 : 0
    this.manual = null
    this.clearDeskOverlay()
    this.enterMode('walk-out', 0)
    return true
  }

  /** Seated or standing thinking. */
  triggerThink(): void {
    if (this.atDesk) {
      this.startDeskOverlay('thinkLook', 4.6, true, 0, 0.95)
      this.mode = 'desk-think'
      this.stateTime = 0
      this.lastLabel = '思考中'
      return
    }
    if (this.mode === 'walk-out' || this.mode === 'walk-back' || this.mode === 'activity') {
      this.manual = { clipId: 'thinkLook', time: 0, duration: 3.6, waveAmp: 0 }
      this.lastLabel = '停下来思考一下'
    }
  }

  /** Raise hand (举手). Optional stronger wave makes it a friendly greeting. */
  triggerRaiseHand(): void {
    if (this.atDesk) {
      this.startDeskOverlay('raiseHand', 4.8, false, 0.12, 1.0)
      this.mode = 'desk-raise'
      this.stateTime = 0
      this.lastLabel = '举手'
      return
    }
    if (this.mode === 'walk-out' || this.mode === 'walk-back' || this.mode === 'activity') {
      this.manual = { clipId: 'raiseHand', time: 0, duration: 4.4, waveAmp: 0 }
      this.lastLabel = '举手'
    }
  }

  /** Friendly wave while raising hand beside head. */
  triggerWave(): void {
    if (this.atDesk) {
      this.startDeskOverlay('raiseHand', 5.0, false, 0.4, 1.0)
      this.mode = 'desk-raise'
      this.stateTime = 0
      this.lastLabel = '挥手打招呼'
      return
    }
    if (this.mode === 'walk-out' || this.mode === 'walk-back' || this.mode === 'activity') {
      this.manual = { clipId: 'raiseHand', time: 0, duration: 4.6, waveAmp: 0.38 }
      this.lastLabel = '挥手打招呼'
    }
  }

  /** Enthusiastic both-hands cheer (举手欢呼). */
  triggerCheer(): void {
    if (this.atDesk) {
      this.startDeskOverlay('cheer', 2.6, true, 0, 1.0)
      this.mode = 'desk-raise'
      this.stateTime = 0
      this.lastLabel = '举手欢呼'
      return
    }
    if (this.mode === 'walk-out' || this.mode === 'walk-back' || this.mode === 'activity') {
      this.manual = { clipId: 'cheer', time: 0, duration: 2.6, waveAmp: 0 }
      this.lastLabel = '举手欢呼'
    }
  }

  /** Return to workstation and sit down typing from any state. */
  returnToDesk(targetDeskMode: 'type' | 'sit' = 'type'): void {
    this.resumeDeskMode = targetDeskMode
    this.manual = null
    this.stayOnArrive = false
    this.clearDeskOverlay()
    if (this.atDesk) {
      this.mode = targetDeskMode
      this.deskMode = targetDeskMode
      this.stateTime = 0
      this.pos = { ...this.measuredSeatRoot }
      this.yaw = this.seatYaw
      this.standClipTime = 0
      this.currentSpeed = 0
      this.autoTimer = 14 + this.rng() * 10
      this.lastLabel = targetDeskMode === 'type' ? '在岗打字' : '入座待机'
      return
    }
    // Rising near the chair (or midway through sit-down): reverse smoothly straight into sit-down
    // rather than trying to A* from a non-walkable seat footprint point.
    const nearSeat = dist2(this.pos, this.measuredSeatRoot) < 1.05
    if (this.mode === 'sit-down') {
      this.lastLabel = '回到工位坐下'
      return
    }
    if (this.mode === 'rise' && nearSeat) {
      this.beginSitDown(true)
      return
    }
    if (this.mode === 'rise') {
      // Too far into lateral step to reverse safely: finish stepping out then turn back immediately
      this.returnAfterRise = true
      return
    }
    if (this.mode !== 'walk-back') {
      this.startReturnToStandPoint()
    } else {
      this.lastLabel = '返回工位途中'
    }
    this.autoTimer = 18 + this.rng() * 10
  }

  /** Switch base seated action ('type' or 'sit'), cancelling any active stroll cleanly. */
  setDeskBase(mode: 'type' | 'sit'): void {
    this.returnToDesk(mode)
  }

  /** Immediate clean reset back to the workstation seat (used by direct action buttons & role switches). */
  resetImmediateToSeat(mode: 'type' | 'sit' = 'type'): void {
    this.resumeDeskMode = mode
    this.deskMode = mode
    this.mode = mode
    this.manual = null
    this.stayOnArrive = false
    this.returnAfterRise = false
    this.clearDeskOverlay()
    this.path = []
    this.pathIndex = 0
    this.stateTime = 0
    this.stateDuration = 0
    this.standClipTime = 0
    this.standClipId = 'idle'
    this.standLoop = true
    this.waveAmp = 0
    this.currentSpeed = 0
    this.pos = { ...this.measuredSeatRoot }
    this.yaw = this.seatYaw
    this.lastLabel = mode === 'type' ? '在岗打字' : '入座待机'
  }

  getSnapshot(): VitalitySnapshot {
    const standWeight = this.computeStandWeight()
    const activeOverlay = this.atDesk && (this.mode === 'desk-think' || this.mode === 'desk-raise')
      ? {
        clipId: this.overlayClipId,
        time: this.overlayTime,
        loop: this.overlayLoop,
        weight: this.overlayDuration > 0
          ? overlayWeight(this.overlayTime, this.overlayDuration) * this.overlayPeakWeight
          : 0,
      }
      : null

    let clipId = this.standClipId
    let clipTime = this.standClipTime
    let loop = this.standLoop
    let wave = this.waveAmp

    if (this.manual && !this.atDesk) {
      clipId = this.manual.clipId
      if (this.manual.loopWindow) {
        const [a, b] = this.manual.loopWindow
        clipTime = this.manual.time < a ? this.manual.time : a + ((this.manual.time - a) % Math.max(0.1, b - a))
      } else {
        clipTime = this.manual.time
      }
      loop = false
      wave = this.manual.waveAmp * smoothstep(0.6, 1.1, this.manual.time) * smoothstep(0, 0.4, this.manual.duration - this.manual.time)
    } else if (this.mode === 'activity') {
      // Stand straight and still at destination (idle micro-motion / playlist deferred)
      clipId = 'idle'
      clipTime = 0
      loop = false
      wave = 0
    } else if (this.mode === 'walk-out' || this.mode === 'walk-back') {
      clipId = 'walk'
      loop = true
    } else if (this.mode === 'rise' || this.mode === 'sit-down') {
      clipId = standWeight > 0.6 ? 'idle' : this.standClipId
      loop = true
    }

    let remaining: NavigationPoint[] | undefined
    if (this.mode === 'walk-out' || this.mode === 'walk-back') {
      remaining = [{ ...this.pos }, ...this.path.slice(this.pathIndex).map(p => ({ ...p }))]
    }

    return {
      mode: this.mode,
      deskMode: this.deskMode,
      atDesk: this.atDesk,
      pos: { ...this.pos },
      yaw: this.yaw,
      standWeight,
      standClipId: clipId,
      standClipTime: clipTime,
      standLoop: loop,
      waveAmp: activeOverlay ? this.overlayWaveAmp * activeOverlay.weight : wave,
      deskOverlay: activeOverlay,
      destinationLabel: this.destination?.label ?? '',
      statusText: this.computeStatusText(),
      autoVitality: this.autoVitality,
      remainingPath: remaining,
      speed: +this.currentSpeed.toFixed(4),
      goalPos: this.destination ? { ...this.destination.position } : undefined,
    }
  }

  step(dtRaw: number): VitalitySnapshot {
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtRaw) ? dtRaw : 0))
    this.stateTime += dt
    this.deskMode = this.resumeDeskMode

    if (this.manual && !this.atDesk) {
      this.manual.time += dt
      this.currentSpeed = 0
      if (this.manual.time >= this.manual.duration) {
        this.manual = null
        this.manualQueueReturnMode = null
      }
      return this.getSnapshot()
    }

    if (this.atDesk) {
      this.pos = { ...this.measuredSeatRoot }
      this.yaw = lerpAngle(this.yaw, this.seatYaw, Math.min(1, dt * 8))
      this.waveAmp = 0
      this.currentSpeed = 0

      if (this.mode === 'desk-think' || this.mode === 'desk-raise') {
        this.overlayTime += dt
        if (this.overlayTime >= this.overlayDuration) {
          this.clearDeskOverlay()
          this.mode = this.resumeDeskMode
          this.stateTime = 0
          this.lastLabel = this.resumeDeskMode === 'type' ? '在岗打字' : '入座待机'
        }
      } else if (this.autoVitality) {
        this.autoTimer -= dt
        if (this.autoTimer <= 0) {
          const roll = this.rng()
          if (roll < 0.32) this.triggerThink()
          else if (roll < 0.5) this.triggerRaiseHand()
          else this.triggerStroll()
          this.autoTimer = 16 + this.rng() * 12
          this.lastLabel = this.computeStatusText()
        }
      }
      return this.getSnapshot()
    }

    switch (this.mode) {
      case 'rise': {
        const u = Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration))
        if (this.riseLateral) {
          // Phase A: push up and straighten near front of seat (avoid backrest); Phase B: step sideways to aisle
          if (u <= 0.36) {
            this.pos = lerpPoint(this.riseStartXZ, this.riseLiftXZ, smoothstep(0, 0.36, u))
          } else {
            this.pos = lerpPoint(this.riseLiftXZ, this.riseExitXZ, smoothstep(0.36, 1, u))
          }
          // Keep facing desk during initial lift; turn toward exit direction while stepping out
          const targetYaw = u < 0.28 ? this.seatYaw : this.riseTargetYaw
          this.yaw = moveAngleToward(this.yaw, targetYaw, dt * (u < 0.28 ? 1.6 : 3.2))
          this.currentSpeed = u <= 0.36 ? 0.25 : this.speed * 0.45
        } else {
          const moveU = smoothstep(0, 0.86, u)
          this.pos = lerpPoint(this.riseStartXZ, this.riseExitXZ, moveU)
          this.yaw = lerpAngle(this.yaw, this.riseTargetYaw, Math.min(1, dt * 5))
          this.currentSpeed = 0.3
        }
        if (u >= 1) {
          this.pos = { ...this.riseExitXZ }
          this.currentSpeed = 0
          this.standClipId = 'walk'
          this.standLoop = true
          this.standClipTime = 0
          if (this.returnAfterRise) {
            this.returnAfterRise = false
            this.beginSitDown(false)
          } else {
            this.enterMode('walk-out', 0)
          }
        }
        break
      }
      case 'walk-out': {
        this.advanceAlongPath(dt)
        if (this.pathIndex >= this.path.length) {
          this.beginDestinationActivity()
        }
        break
      }
      case 'activity': {
        this.activityTime += dt
        this.currentSpeed = 0
        // Hold current position and arrival heading — stand straight and still
        if (this.stayOnArrive) break
        const holdSec = this.options.stillHoldDuration && this.options.stillHoldDuration > 0.2
          ? this.options.stillHoldDuration
          : 3.0
        if (this.activityTime >= holdSec) {
          this.startReturnToStandPoint()
        }
        break
      }
      case 'walk-back': {
        this.advanceAlongPath(dt)
        if (this.pathIndex >= this.path.length) {
          this.beginSitDown(false)
        }
        break
      }
      case 'sit-down': {
        const u = Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration))
        const targetSeat = this.measuredSeatRoot
        if (this.sitLateral) {
          if (u <= 0.35) {
            this.pos = lerpPoint(this.sitStartXZ, this.sitMidXZ, smoothstep(0, 0.35, u))
          } else {
            this.pos = lerpPoint(this.sitMidXZ, targetSeat, smoothstep(0.35, 1, u))
          }
          this.yaw = moveAngleToward(this.yaw, this.seatYaw, dt * 3.3)
        } else {
          const moveU = smoothstep(0.06, 0.88, u)
          this.pos = lerpPoint(this.sitStartXZ, targetSeat, moveU)
          this.yaw = lerpAngle(this.yaw, this.seatYaw, smoothstep(0, 0.6, u))
        }
        this.currentSpeed = 0
        if (u >= 1) {
          this.mode = this.resumeDeskMode
          this.deskMode = this.resumeDeskMode
          this.stateTime = 0
          this.pos = { ...this.measuredSeatRoot }
          this.yaw = this.seatYaw
          this.standClipTime = 0
          this.stayOnArrive = false
          this.lastLabel = this.resumeDeskMode === 'type' ? '在岗打字' : '入座待机'
          this.autoTimer = 14 + this.rng() * 12
        }
        break
      }
      default:
        break
    }

    return this.getSnapshot()
  }

  private computeStandWeight(): number {
    if (this.atDesk) return 0
    if (this.mode === 'rise') {
      const u = Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration))
      if (this.riseLateral) {
        const target = smoothstep(0.02, 0.42, u)
        return Math.max(0, Math.min(1, this.riseStartSw + (1 - this.riseStartSw) * target))
      }
      return this.riseStartSw + (1 - this.riseStartSw) * smoothstep(0.05, 0.68, u)
    }
    if (this.mode === 'sit-down') {
      const u = Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration))
      if (this.sitLateral) {
        // Stay standing while turning beside chair, then lower onto seat
        const drop = 1 - smoothstep(0.25, 0.95, u)
        return Math.max(0, Math.min(1, this.sitStartSw * drop))
      }
      return this.sitStartSw * (1 - smoothstep(0.12, 0.96, u))
    }
    return 1
  }

  private advanceAlongPath(dt: number): void {
    // Consume waypoints already inside arrival snap radius BEFORE computing speed/budget.
    // Otherwise braking to desiredSpeed=0 within 0.055m yields budget=0 and skips the snap inside the loop below.
    while (this.pathIndex < this.path.length) {
      const wp = this.path[this.pathIndex]
      if (dist2(this.pos, wp) >= 0.055) break
      if (this.pathIndex === this.path.length - 1) this.pos = { x: wp.x, z: wp.z }
      this.pathIndex++
    }
    if (this.pathIndex >= this.path.length) {
      this.currentSpeed = 0
      return
    }
    // Remaining polyline distance for braking curve
    let remaining = dist2(this.pos, this.path[this.pathIndex])
    for (let i = this.pathIndex; i < this.path.length - 1; i++) remaining += dist2(this.path[i], this.path[i + 1])

    // Heading toward next waypoint
    const target0 = this.path[this.pathIndex]
    const desiredYaw0 = Math.atan2(target0.x - this.pos.x, target0.z - this.pos.z)
    const headingErr = Math.abs(wrapPi(desiredYaw0 - this.yaw))
    const align = Math.max(0.16, Math.cos(headingErr))
    const turnFactor = Math.pow(align, 1.35)

    // Corner slowdown + terminal braking distance
    const distToNext = dist2(this.pos, target0)
    const cornerFactor = this.pathIndex < this.path.length - 1 && distToNext < 0.75
      ? 0.55 + 0.45 * (distToNext / 0.75)
      : 1
    const brakeCap = Math.sqrt(2 * this.decel * Math.max(0, remaining - 0.05))
    let desiredSpeed = Math.min(this.speed, brakeCap) * turnFactor * cornerFactor
    // Keep a minimum creep speed until inside arrival snap radius (avoid braking deadzone short of goal)
    if (remaining > 0.055) desiredSpeed = Math.max(0.1, desiredSpeed)
    else desiredSpeed = 0

    if (desiredSpeed > this.currentSpeed) this.currentSpeed = Math.min(desiredSpeed, this.currentSpeed + this.accel * dt)
    else this.currentSpeed = Math.max(desiredSpeed, this.currentSpeed - this.decel * dt)

    let budget = this.currentSpeed * dt
    let movedTotal = 0
    while (budget > 1e-7 && this.pathIndex < this.path.length) {
      const target = this.path[this.pathIndex]
      const dx = target.x - this.pos.x, dz = target.z - this.pos.z
      const d = Math.hypot(dx, dz)
      if (d < 0.055) {
        this.pos = { x: target.x, z: target.z }
        this.pathIndex++
        continue
      }
      const step = Math.min(d, budget)
      const stepYaw = Math.atan2(dx, dz)
      this.yaw = moveAngleToward(this.yaw, stepYaw, dt * (this.currentSpeed < 0.15 ? 4.4 : 3.4))
      // Move strictly along segment direction so route walkability is preserved
      this.pos = { x: this.pos.x + (dx / d) * step, z: this.pos.z + (dz / d) * step }
      movedTotal += step
      budget -= step
      if (step >= d - 1e-5) this.pathIndex++
    }

    this.standClipId = 'walk'
    this.standLoop = true
    // Fallback clip time for pure-director consumers; driver syncs phase by ground speed
    this.standClipTime = (this.standClipTime + (movedTotal / Math.max(0.2, this.speed)) * (this.speed / 0.92)) % (CLIP_WALK_DURATION_FALLBACK)

    if (this.mode === 'walk-out') {
      if (this.stayOnArrive) this.lastLabel = `前往${this.destination?.label ?? '目的地'}`
      else this.lastLabel = `前往${this.destination?.label ?? '休息区'}途中`
    } else if (this.mode === 'walk-back') {
      this.lastLabel = '沿过道返回工位'
    }
  }

  private beginDestinationActivity(): void {
    const dest = this.destination
    this.currentSpeed = 0
    this.standClipId = 'idle'
    this.standLoop = false
    this.standClipTime = 0
    this.activityQueue = []
    this.activityIndex = 0
    this.activityTime = 0
    if (!dest || (!this.stayOnArrive && !dest.activities.length)) {
      if (this.stayOnArrive) {
        this.lastLabel = `在${dest?.label ?? '目的地'}站立`
        this.enterMode('activity', 0)
        return
      }
      this.startReturnToStandPoint()
      return
    }
    this.lastLabel = this.stayOnArrive ? `在${dest.label}站立停留` : `在${dest.label}稍事停留`
    this.enterMode('activity', 0)
  }

  private beginSitDown(reverseEarly: boolean): void {
    this.manual = null
    this.sitStartXZ = { ...this.pos }
    this.sitStartSw = reverseEarly ? this.computeStandWeight() : 1
    // Lateral sit-down is valid whenever current position is in front of the backrest plane
    const relX = this.pos.x - this.options.seatAnchor.x
    const relZ = this.pos.z - this.options.seatAnchor.z
    const fOffset = relX * this.fwd.x + relZ * this.fwd.z
    const lOffset = relX * this.lat.x + relZ * this.lat.z
    const sideSign = Math.abs(lOffset) > 0.12 ? (lOffset > 0 ? 1 : -1) : this.exitSide
    const useLateral = fOffset > -0.1 && sideSign !== 0
    this.sitLateral = useLateral
    if (useLateral) {
      this.sitMidXZ = {
        x: this.options.seatAnchor.x + this.fwd.x * 0.06 + this.lat.x * sideSign * 0.22,
        z: this.options.seatAnchor.z + this.fwd.z * 0.06 + this.lat.z * sideSign * 0.22,
      }
    } else {
      this.sitMidXZ = { ...this.pos }
    }
    this.lastLabel = '回到工位坐下'
    this.enterMode('sit-down', useLateral ? 1.45 : 1.05)
  }

  private startReturnToStandPoint(): void {
    this.manual = null
    this.stayOnArrive = false
    const from = this.pos

    // Prefer returning to a lateral aisle point beside the chair (never through backrest)
    const sides = this.orderedSides(from)
    // If currently far out, prefer side closer to current position laterally
    for (const side of sides) {
      const ap = this.sideAislePoint(side)
      if (!ap) continue
      const route = this.planRoute(from, ap.point)
      if (route) {
        this.path = route
        this.pathIndex = route.length > 1 ? 1 : 0
        this.lastLabel = '沿过道返回工位'
        this.enterMode('walk-back', 0)
        return
      }
    }

    // Fallback to legacy behind-chair standPoint if lateral approach unreachable
    const route = this.planRoute(from, this.options.standPoint)
    if (!route) {
      if (this.mode !== 'activity') {
        this.destination = {
          id: 'wait-recover', label: '原地休息',
          position: { ...this.pos }, faceYaw: this.yaw,
          activities: [{ clipId: 'idle', duration: 1.2, loopWindow: [0, 1.2] }],
        }
        this.activityQueue = [{ clipId: 'idle', duration: 1.2, loopWindow: [0, 1.2] }]
        this.activityIndex = 0
        this.activityTime = 0
        this.stayOnArrive = false
        this.enterMode('activity', 0)
      }
      return
    }
    this.path = route
    this.pathIndex = route.length > 1 ? 1 : 0
    // Store non-lateral approach marker by placing temporary destination pos
    this.lastLabel = '沿过道返回工位'
    this.enterMode('walk-back', 0)
  }


  private enterMode(mode: VitalityMode, duration: number): void {
    this.mode = mode
    this.stateTime = 0
    this.stateDuration = duration
  }

  private startDeskOverlay(clipId: string, duration: number, loop: boolean, waveAmp: number, peakWeight: number): void {
    this.overlayClipId = clipId
    this.overlayDuration = duration
    this.overlayLoop = loop
    this.overlayTime = 0
    this.overlayWaveAmp = waveAmp
    this.overlayPeakWeight = peakWeight
    this.manual = null
  }

  private clearDeskOverlay(): void {
    this.overlayTime = 0
    this.overlayDuration = 0
    this.overlayWaveAmp = 0
  }

  private computeStatusText(): string {
    switch (this.mode) {
      case 'type': return this.autoVitality ? '在岗打字 · 自动生活已开启' : '在岗打字'
      case 'sit': return this.autoVitality ? '入座休息 · 自动生活已开启' : '入座待机'
      case 'desk-think': return '坐在工位思考方案…'
      case 'desk-raise': return this.overlayWaveAmp > 0.25 ? '坐在工位举手打招呼' : '坐在工位举手'
      case 'rise': return '起身离开工位'
      case 'walk-out': return this.lastLabel || `前往${this.destination?.label ?? '目的地'}途中`
      case 'activity': return this.manual ? this.lastLabel : (this.stayOnArrive ? `在${this.destination?.label ?? '指定地点'}站立 · 可点击地面继续前往` : `在${this.destination?.label ?? '目的地'}站立稍歇`)
      case 'walk-back': return '沿过道走回工位'
      case 'sit-down': return '回到工位坐下'
      default: return '在岗打字'
    }
  }
}

const CLIP_WALK_DURATION_FALLBACK = 1.0

function overlayWeight(elapsed: number, duration: number): number {
  if (duration <= 0 || elapsed <= 0 || elapsed >= duration) return 0
  const fadeIn = smoothstep(0, Math.min(0.5, duration * 0.25), elapsed)
  const fadeOut = smoothstep(0, Math.min(0.6, duration * 0.25), duration - elapsed)
  return fadeIn * fadeOut
}
