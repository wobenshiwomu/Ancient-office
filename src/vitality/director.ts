import type { OfficeNavigation, NavigationPoint } from '../navigation.ts'

/**
 * Pure office vitality state machine + A* path follower.
 *
 * This module has NO DOM or WebGL dependency and is deterministic given the same
 * seed and dt sequence. It decides where the character is, where she is walking,
 * which standing/seated motion to play and how much to blend desk vs stand pose.
 * `avatar-driver.ts` turns the snapshot into actual bone transforms.
 */
export type VitalityMode =
  | 'type'        // seated typing at workstation
  | 'sit'         // seated idle at workstation
  | 'desk-think'  // seated thinking overlay
  | 'desk-raise'  // seated raise hand / wave / cheer overlay
  | 'rise'        // standing up from seat toward behind-seat point
  | 'walk-out'    // following A* path from behind-seat to destination
  | 'activity'    // standing at destination performing activity playlist
  | 'walk-back'   // following A* path back to behind-seat
  | 'sit-down'    // transitioning back onto chair seat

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
}

export type VitalityDirectorOptions = {
  navigation: OfficeNavigation
  seatAnchor: NavigationPoint
  /** Normalized horizontal forward direction from seat toward keyboard. */
  seatForward: NavigationPoint
  /** Pre-verified walkable point behind the chair where she stands after rising. */
  standPoint: NavigationPoint
  destinations: readonly VitalityDestination[]
  walkSpeed?: number
  agentRadius?: number
  seed?: number
  autoVitality?: boolean
  /** Fallback horizontal root XZ of seated desk pose (driver refines with measured value). */
  initialSeatRoot?: NavigationPoint
  /** Optional exact floor walkability predicate (e.g. office clearAt) for route safety. */
  isWalkable?: (x: number, z: number) => boolean
}

type ManualHold = {
  clipId: string
  time: number
  duration: number
  loopWindow?: readonly [number, number]
  waveAmp: number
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
  private readonly rng: () => number
  private readonly speed: number
  private readonly agentRadius: number
  private lastLabel = '在岗打字'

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
    this.autoVitality = options.autoVitality ?? false
    this.seatYaw = Math.atan2(options.seatForward.x, options.seatForward.z)
    this.yaw = this.seatYaw
    this.measuredSeatRoot = options.initialSeatRoot
      ? { ...options.initialSeatRoot }
      : {
        x: options.seatAnchor.x + options.seatForward.x * 0.1,
        z: options.seatAnchor.z + options.seatForward.z * 0.1,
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

  /** Route planner helper; returns non-empty points array or null if unreachable. */
  private pointWalkable(x: number, z: number): boolean {
    return this.options.isWalkable ? this.options.isWalkable(x, z) : true
  }

  private planRoute(from: NavigationPoint, to: NavigationPoint): NavigationPoint[] | null {
    // Reject targets that are not genuinely walkable floor points (avoid goal-snap endpoints inside furniture)
    if (!this.pointWalkable(to.x, to.z)) return null
    const result = this.navigation.findPath(from, to, { agentRadius: this.agentRadius, allowDiagonal: true })
    if (!result.complete || !result.points.length) return null
    const pts = result.points.map(p => ({ x: p.x, z: p.z }))
    if (pts.length > 1 && dist2(pts[0], from) < 0.08) pts.shift()
    pts.unshift({ x: from.x, z: from.z })
    if (dist2(pts[pts.length - 1], to) > 0.02) pts.push({ x: to.x, z: to.z })
    else pts[pts.length - 1] = { x: to.x, z: to.z }
    // Validate every segment sample against walkability so we never follow snapped endpoints into obstacles
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      const segLen = Math.hypot(b.x - a.x, b.z - a.z)
      const samples = Math.max(1, Math.ceil(segLen / 0.08))
      for (let k = 1; k <= samples; k++) {
        const x = a.x + (b.x - a.x) * (k / samples)
        const z = a.z + (b.z - a.z) * (k / samples)
        if (!this.pointWalkable(x, z)) return null
      }
    }
    return pts
  }

  private chooseDestination(preferredId?: string): VitalityDestination | null {
    const dests = this.options.destinations
    if (!dests.length) return null
    if (preferredId) {
      const exact = dests.find(d => d.id === preferredId)
      // Explicit destination requested: only accept if that specific one is reachable
      return exact && this.planRoute(this.options.standPoint, exact.position) ? exact : null
    }
    // Try up to 4 random picks, then deterministic scan for first reachable
    for (let attempt = 0; attempt < 4; attempt++) {
      const cand = dests[Math.floor(this.rng() * dests.length)]
      if (this.planRoute(this.options.standPoint, cand.position)) return cand
    }
    for (const cand of dests) if (this.planRoute(this.options.standPoint, cand.position)) return cand
    return null
  }

  /** Trigger a leisure stroll with A* pathfinding to a landmark and back to seat. */
  triggerStroll(destinationId?: string): boolean {
    if (!this.atDesk) {
      // Already out: switch destination by re-planning from current position toward a new stop
      if (this.mode === 'walk-out' || this.mode === 'activity' || this.mode === 'walk-back') {
        this.clearManual()
        this.planOutwardFromCurrent(destinationId)
        return true
      }
      return false
    }
    const dest = this.chooseDestination(destinationId)
    if (!dest) return false
    const route = this.planRoute(this.options.standPoint, dest.position)
    if (!route) return false
    this.resumeDeskMode = this.mode === 'sit' ? 'sit' : 'type'
    this.destination = dest
    this.path = route
    this.pathIndex = Math.min(1, route.length - 1)
    this.manual = null
    this.clearDeskOverlay()
    this.enterMode('rise', 0.95)
    return true
  }

  private planOutwardFromCurrent(destinationId?: string): void {
    const dest = this.chooseDestinationFrom(this.pos, destinationId)
    if (!dest) return
    const route = this.planRoute(this.pos, dest.position)
    if (!route) return
    this.destination = dest
    this.path = route
    this.pathIndex = route.length > 1 ? 1 : 0
    this.enterMode('walk-out', 0)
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
      // raiseHand baked clip: 0–0.6s raises cleanly, 0.6–6.4s steady raised hold
      this.startDeskOverlay('raiseHand', 4.8, false, 0.12, 1.0)
      this.mode = 'desk-raise'
      this.stateTime = 0
      this.lastLabel = '举手'
      return
    }
    if (this.mode === 'walk-out' || this.mode === 'walk-back' || this.mode === 'activity') {
      this.manual = {
        clipId: 'raiseHand', time: 0, duration: 4.4, loopWindow: [1.2, 4.2], waveAmp: 0.12,
      }
      // Play intro before entering hold window by using custom manual clip timing:
      this.manual.loopWindow = undefined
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
    this.clearDeskOverlay()
    if (this.atDesk) {
      this.clearDeskOverlay()
      this.mode = targetDeskMode
      this.deskMode = targetDeskMode
      this.stateTime = 0
      this.pos = { ...this.measuredSeatRoot }
      this.yaw = this.seatYaw
      this.standClipTime = 0
      this.autoTimer = 14 + this.rng() * 10
      this.lastLabel = targetDeskMode === 'type' ? '在岗打字' : '入座待机'
      return
    }
    // Start return path to standPoint if not already in a return phase
    if (this.mode !== 'walk-back' && this.mode !== 'sit-down') {
      this.startReturnToStandPoint()
    } else {
      // Already walking back or sitting down; keep resumeDeskMode updated
      if (this.mode === 'walk-back') this.lastLabel = '返回工位途中'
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
    this.clearDeskOverlay()
    this.path = []
    this.pathIndex = 0
    this.stateTime = 0
    this.stateDuration = 0
    this.standClipTime = 0
    this.standClipId = 'idle'
    this.standLoop = true
    this.waveAmp = 0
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
      const item = this.activityQueue[this.activityIndex]
      if (item) {
        clipId = item.clipId
        if (item.loopWindow) {
          const [a, b] = item.loopWindow
          clipTime = a + (this.activityTime % Math.max(0.1, b - a))
          loop = false
        } else {
          clipTime = this.activityTime
          loop = true
        }
        wave = (item.waveAmp ?? 0) * smoothstep(0.3, 0.8, this.activityTime)
      }
    } else if (this.mode === 'walk-out' || this.mode === 'walk-back') {
      clipId = 'walk'
      loop = true
    } else if (this.mode === 'rise' || this.mode === 'sit-down') {
      clipId = 'idle'
      loop = true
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
    }
  }

  step(dtRaw: number): VitalitySnapshot {
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtRaw) ? dtRaw : 0))
    this.stateTime += dt
    this.deskMode = this.resumeDeskMode

    // Handle manual pause-hold overlays while outside seat
    if (this.manual && !this.atDesk) {
      this.manual.time += dt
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
          // Reset auto timer for the next time we are back at plain typing
          this.autoTimer = 16 + this.rng() * 12
          this.lastLabel = this.computeStatusText()
        }
      }
      return this.getSnapshot()
    }

    switch (this.mode) {
      case 'rise': {
        // Smoothly stand up and step back off chair to standPoint
        const u = Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration))
        const moveU = smoothstep(0, 0.86, u)
        const startXZ = { x: this.options.seatAnchor.x + this.options.seatForward.x * 0.1, z: this.options.seatAnchor.z + this.options.seatForward.z * 0.1 }
        this.pos = {
          x: startXZ.x + (this.options.standPoint.x - startXZ.x) * moveU,
          z: startXZ.z + (this.options.standPoint.z - startXZ.z) * moveU,
        }
        // Heading during rise turns toward first path segment
        let desiredYaw = this.seatYaw
        if (this.path.length > 1) {
          const nextPt = this.path[Math.min(this.pathIndex, this.path.length - 1)]
          desiredYaw = Math.atan2(nextPt.x - this.pos.x, nextPt.z - this.pos.z)
        }
        this.yaw = lerpAngle(this.yaw, desiredYaw, Math.min(1, dt * 6))
        if (u >= 1) {
          this.pos = { ...this.options.standPoint }
          this.standClipId = 'walk'
          this.standLoop = true
          this.standClipTime = 0
          this.enterMode('walk-out', 0)
        }
        break
      }
      case 'walk-out': {
        this.advanceAlongPath(dt)
        this.standClipId = 'walk'
        this.standLoop = true
        if (this.pathIndex >= this.path.length) {
          this.beginDestinationActivity()
        }
        break
      }
      case 'activity': {
        this.activityTime += dt
        const dest = this.destination
        if (dest) this.yaw = moveAngleToward(this.yaw, dest.faceYaw, dt * 3.2)
        while (this.activityIndex < this.activityQueue.length) {
          const item = this.activityQueue[this.activityIndex]
          if (this.activityTime < item.duration) break
          this.activityTime -= item.duration
          this.activityIndex++
        }
        if (this.activityIndex >= this.activityQueue.length) {
          this.startReturnToStandPoint()
        }
        break
      }
      case 'walk-back': {
        this.advanceAlongPath(dt)
        this.standClipId = 'walk'
        this.standLoop = true
        if (this.pathIndex >= this.path.length) {
          this.enterMode('sit-down', 1.05)
        }
        break
      }
      case 'sit-down': {
        const u = Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration))
        const moveU = smoothstep(0.06, 0.88, u)
        this.pos = {
          x: this.options.standPoint.x + (this.measuredSeatRoot.x - this.options.standPoint.x) * moveU,
          z: this.options.standPoint.z + (this.measuredSeatRoot.z - this.options.standPoint.z) * moveU,
        }
        this.yaw = lerpAngle(this.yaw, this.seatYaw, smoothstep(0, 0.6, u))
        if (u >= 1) {
          this.mode = this.resumeDeskMode
          this.deskMode = this.resumeDeskMode
          this.stateTime = 0
          this.pos = { ...this.measuredSeatRoot }
          this.yaw = this.seatYaw
          this.standClipTime = 0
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
    if (this.mode === 'rise') return smoothstep(0.05, 0.68, Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration)))
    if (this.mode === 'sit-down') return 1 - smoothstep(0.12, 0.96, Math.min(1, this.stateTime / Math.max(0.1, this.stateDuration)))
    return 1
  }

  private advanceAlongPath(dt: number): void {
    let budget = this.speed * dt
    while (budget > 0 && this.pathIndex < this.path.length) {
      const target = this.path[this.pathIndex]
      const dx = target.x - this.pos.x, dz = target.z - this.pos.z
      const d = Math.hypot(dx, dz)
      if (d < 0.04) {
        this.pathIndex++
        continue
      }
      const step = Math.min(d, budget)
      const desiredYaw = Math.atan2(dx, dz)
      this.yaw = moveAngleToward(this.yaw, desiredYaw, dt * 5.5)
      // Turn-before-stride factor: slows slightly when heading error is large, no strafing/backward walking
      const align = Math.max(0.25, Math.cos(wrapPi(desiredYaw - this.yaw)))
      const actual = step * align
      this.pos = { x: this.pos.x + (dx / d) * actual, z: this.pos.z + (dz / d) * actual }
      budget -= step
      if (actual >= d - 1e-4) this.pathIndex++
    }
    // Walk clip phase advances proportional to real ground speed to reduce foot sliding
    this.standClipTime += dt * (this.speed / 0.92)
    this.standLoop = true
    if (this.mode === 'walk-out') this.lastLabel = `前往${this.destination?.label ?? '休息区'}途中`
    else if (this.mode === 'walk-back') this.lastLabel = '沿过道返回工位'
  }

  private beginDestinationActivity(): void {
    const dest = this.destination
    if (!dest || !dest.activities.length) {
      this.startReturnToStandPoint()
      return
    }
    this.activityQueue = dest.activities.map(a => ({ ...a }))
    this.activityIndex = 0
    this.activityTime = 0
    this.enterMode('activity', 0)
  }

  private startReturnToStandPoint(): void {
    const route = this.planRoute(this.pos, this.options.standPoint)
    if (!route) {
      // If route planning failed transiently, hold current spot for 1s and retry (never walk through walls)
      if (this.mode !== 'activity') {
        // Synthesize safe idle activity holding position until route available
        this.destination = {
          id: 'wait-recover', label: '原地休息',
          position: { ...this.pos }, faceYaw: this.yaw,
          activities: [{ clipId: 'idle', duration: 1.2, loopWindow: [0, 1.2] }],
        }
        this.activityQueue = [{ clipId: 'idle', duration: 1.2, loopWindow: [0, 1.2] }]
        this.activityIndex = 0
        this.activityTime = 0
        this.enterMode('activity', 0)
      }
      return
    }
    this.path = route
    this.pathIndex = route.length > 1 ? 1 : 0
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
    this.clearManualIfNeeded()
  }

  private clearDeskOverlay(): void {
    this.overlayTime = 0
    this.overlayDuration = 0
    this.overlayWaveAmp = 0
  }

  private clearManual(): void {
    this.manual = null
  }

  private clearManualIfNeeded(): void {
    this.manual = null
  }

  private computeStatusText(): string {
    switch (this.mode) {
      case 'type': return this.autoVitality ? '在岗打字 · 自动生活已开启' : '在岗打字'
      case 'sit': return this.autoVitality ? '入座休息 · 自动生活已开启' : '入座待机'
      case 'desk-think': return '坐在工位思考方案…'
      case 'desk-raise': return this.overlayWaveAmp > 0.25 ? '坐在工位举手打招呼' : '坐在工位举手'
      case 'rise': return '起身离开工位'
      case 'walk-out': return this.lastLabel || `前往${this.destination?.label ?? '目的地'}途中`
      case 'activity': return this.manual ? this.lastLabel : `在${this.destination?.label ?? '休息区'}活动放松`
      case 'walk-back': return '沿过道走回工位'
      case 'sit-down': return '回到工位坐下'
      default: return '在岗打字'
    }
  }
}

function overlayWeight(elapsed: number, duration: number): number {
  if (duration <= 0 || elapsed <= 0 || elapsed >= duration) return 0
  const fadeIn = smoothstep(0, Math.min(0.5, duration * 0.25), elapsed)
  const fadeOut = smoothstep(0, Math.min(0.6, duration * 0.25), duration - elapsed)
  return fadeIn * fadeOut
}
