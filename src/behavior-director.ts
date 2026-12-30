/**
 * Behaviour planning for office characters.
 *
 * This module deliberately has no Three.js dependency.  It turns the small
 * set of state values produced by the office UI (and richer state from a
 * future simulation) into render-friendly names.  A renderer can use
 * `animation.clip` with an AnimationMixer, while a controller can consume the
 * transition events emitted by `createBehaviorDirector`.
 */

export const ACTION_TAGS = [
  'idle',
  'typing',
  'using-mouse',
  'looking-at-screen',
  'drinking',
  'resting',
  'walking',
  'visiting-workstation',
] as const

export type ActionTag = typeof ACTION_TAGS[number]

export const INTERACTION_TARGETS = [
  'none',
  'keyboard',
  'mouse',
  'screen',
  'water-dispenser',
  'rest-area',
  'other-workstation',
] as const

export type InteractionTarget = typeof INTERACTION_TARGETS[number]

export type BehaviorMode =
  | 'idle' | 'sit' | 'type' | 'typing' | 'mouse' | 'screen'
  | 'drink' | 'drinking' | 'rest' | 'resting' | 'walk' | 'walking'
  | 'visit' | 'visiting-workstation'

/**
 * The index signature is intentional.  The director can be fed directly from
 * a simulation state object without requiring that simulation to import this
 * module's types.  Named fields document the values understood by the mapper.
 */
export type BehaviorState = {
  mode?: BehaviorMode | string
  action?: ActionTag | string
  posture?: 'sit' | 'stand' | 'rest' | string
  moving?: boolean
  walking?: boolean
  focused?: boolean
  interacting?: boolean
  interaction?: boolean | string | { target?: unknown; active?: boolean; kind?: unknown }
  target?: unknown
  interactionTarget?: unknown
  targetKind?: unknown
  stationId?: number | string
  otherStationId?: number | string
  event?: string
  trigger?: string
  [key: string]: unknown
}

export type AnimationSpec = {
  /** Name to pass to an AnimationMixer or another clip registry. */
  clip: ActionTag
  loop: 'repeat' | 'once'
  blendIn: number
  blendOut: number
  /** A useful default weight for a cross-fade based renderer. */
  weight: number
}

export type InteractionTargetInfo = {
  kind: InteractionTarget
  label: string
  stationId?: number
}

export type BehaviorEventType =
  | 'action-start'
  | 'action-change'
  | 'action-end'
  | 'target-enter'
  | 'target-leave'
  | 'interaction-start'
  | 'interaction-end'
  | 'interact'

export type BehaviorEvent = {
  type: BehaviorEventType
  action?: ActionTag
  previousAction?: ActionTag
  target?: InteractionTarget
  previousTarget?: InteractionTarget
  stationId?: number
  time?: number
}

export type BehaviorDirective = {
  /** Compact tag for animation selection. */
  action: ActionTag
  /** Alias useful for code that names the field explicitly. */
  actionTag: ActionTag
  label: string
  animation: AnimationSpec
  /** Compact target for interaction logic. */
  target: InteractionTarget
  targetInfo: InteractionTargetInfo
  /** Station associated with a workstation target, when known. */
  stationId?: number
  events: readonly BehaviorEvent[]
}

const labels: Record<ActionTag, string> = {
  idle: 'Idle',
  typing: 'Typing',
  'using-mouse': 'Using mouse',
  'looking-at-screen': 'Looking at screen',
  drinking: 'Drinking',
  resting: 'Resting',
  walking: 'Walking',
  'visiting-workstation': 'Visiting workstation',
}

const targetLabels: Record<InteractionTarget, string> = {
  none: 'None',
  keyboard: 'Keyboard',
  mouse: 'Mouse',
  screen: 'Screen',
  'water-dispenser': 'Water dispenser',
  'rest-area': 'Rest area',
  'other-workstation': 'Other workstation',
}

const actionSpecs: Record<ActionTag, AnimationSpec> = {
  idle: { clip: 'idle', loop: 'repeat', blendIn: .18, blendOut: .18, weight: 1 },
  typing: { clip: 'typing', loop: 'repeat', blendIn: .16, blendOut: .2, weight: 1 },
  'using-mouse': { clip: 'using-mouse', loop: 'repeat', blendIn: .16, blendOut: .2, weight: 1 },
  'looking-at-screen': { clip: 'looking-at-screen', loop: 'repeat', blendIn: .2, blendOut: .2, weight: 1 },
  drinking: { clip: 'drinking', loop: 'once', blendIn: .14, blendOut: .2, weight: 1 },
  resting: { clip: 'resting', loop: 'repeat', blendIn: .22, blendOut: .22, weight: 1 },
  walking: { clip: 'walking', loop: 'repeat', blendIn: .12, blendOut: .16, weight: 1 },
  'visiting-workstation': { clip: 'visiting-workstation', loop: 'repeat', blendIn: .16, blendOut: .2, weight: 1 },
}

const isActionTag = (value: unknown): value is ActionTag =>
  typeof value === 'string' && (ACTION_TAGS as readonly string[]).includes(value)

const isTarget = (value: unknown): value is InteractionTarget =>
  typeof value === 'string' && (INTERACTION_TARGETS as readonly string[]).includes(value)

function normaliseText(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function stationNumber(value: unknown) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return undefined
}

function stationIdFromState(state: BehaviorState) {
  const targetRecord = state.target && typeof state.target === 'object'
    ? state.target as { stationId?: unknown }
    : undefined
  const interactionRecord = state.interaction && typeof state.interaction === 'object'
    ? state.interaction as { stationId?: unknown }
    : undefined
  return stationNumber(
    state.otherStationId
    ?? targetRecord?.stationId
    ?? interactionRecord?.stationId
    ?? state.stationId,
  )
}

/** Convert UI/simulation naming variants to the director's target vocabulary. */
export function resolveInteractionTarget(state: BehaviorState): InteractionTarget {
  const candidates: unknown[] = [state.target, state.interactionTarget, state.targetKind]
  // Ray-pickers commonly return `{ kind: 'monitor' }` or `{ type: 'screen' }`.
  // Accept those records directly so callers do not need an adapter object.
  if (state.target && typeof state.target === 'object') {
    const targetRecord = state.target as { kind?: unknown; type?: unknown }
    candidates.unshift(targetRecord.kind, targetRecord.type)
  }
  if (state.interaction && typeof state.interaction === 'object') {
    candidates.unshift(state.interaction.target, state.interaction.kind)
  }
  for (const candidate of candidates) {
    const value = normaliseText(candidate)
    if (!value) continue
    if (isTarget(value)) return value
    if (value === 'monitor' || value === 'display' || value === 'screen') return 'screen'
    if (value === 'key' || value === 'keys' || value === 'keyboard') return 'keyboard'
    if (value === 'mouse' || value === 'pointer' || value === 'touchpad') return 'mouse'
    if (value === 'water' || value === 'dispenser' || value === 'water-cooler' || value === 'waterdispenser') return 'water-dispenser'
    if (value === 'rest' || value === 'lounge' || value === 'break' || value === 'restarea') return 'rest-area'
    if (value === 'station' || value === 'workstation' || value === 'other-desk' || value === 'otherworkstation') return 'other-workstation'
  }
  return 'none'
}

function interactionIsActive(state: BehaviorState) {
  if (typeof state.interacting === 'boolean') return state.interacting
  if (typeof state.interaction === 'boolean') return state.interaction
  if (state.interaction && typeof state.interaction === 'object' && typeof state.interaction.active === 'boolean') return state.interaction.active
  const mode = normaliseText(state.mode)
  if (state.moving === true || state.walking === true || mode === 'walk' || mode === 'walking') return false
  // Use the mapped target so an explicit action such as `drinking` also
  // supplies its conventional target when the input omitted one.
  return mapBehaviorState(state).target !== 'none'
}

function actionFromState(state: BehaviorState, target: InteractionTarget): ActionTag {
  if (isActionTag(state.action)) return state.action
  const actionText = normaliseText(state.action)
  if (actionText === 'drink' || actionText === 'drinking') return 'drinking'
  if (actionText === 'rest' || actionText === 'resting') return 'resting'
  if (actionText === 'walk' || actionText === 'walking') return 'walking'
  if (actionText === 'type' || actionText === 'typing') return 'typing'
  if (actionText === 'mouse' || actionText === 'using-mouse') return 'using-mouse'
  if (actionText === 'screen' || actionText === 'looking-at-screen') return 'looking-at-screen'
  if (actionText === 'visit' || actionText === 'visiting-workstation') return 'visiting-workstation'

  // Explicit locomotion/mode state wins over the object currently in view. A
  // character walking past the dispenser is still walking until it arrives.
  const mode = normaliseText(state.mode)
  if (mode === 'walk' || mode === 'walking') return 'walking'
  if (state.moving === true || state.walking === true) return 'walking'
  if (mode === 'drink' || mode === 'drinking') return 'drinking'
  if (mode === 'rest' || mode === 'resting') return 'resting'
  if (mode === 'visit' || mode === 'visiting-workstation') return 'visiting-workstation'

  if (target === 'water-dispenser') return 'drinking'
  if (target === 'rest-area') return 'resting'
  if (target === 'other-workstation') return 'visiting-workstation'
  if (target === 'mouse') return 'using-mouse'
  if (target === 'keyboard') return 'typing'
  if (target === 'screen' || state.focused === true) return 'looking-at-screen'

  if (mode === 'type' || mode === 'typing') return 'typing'
  if (mode === 'mouse') return 'using-mouse'
  if (mode === 'screen') return 'looking-at-screen'
  if (mode === 'drink' || mode === 'drinking') return 'drinking'
  if (mode === 'rest' || mode === 'resting') return 'resting'
  if (mode === 'walk' || mode === 'walking') return 'walking'
  if (mode === 'visit' || mode === 'visiting-workstation') return 'visiting-workstation'
  return 'idle'
}

function targetForAction(action: ActionTag, target: InteractionTarget, interactionInactive = false) {
  if (target !== 'none') return target
  // A resting posture can also mean waiting at the current desk. Callers that
  // explicitly mark interaction inactive should keep the target empty instead
  // of being redirected to the break-area convention.
  if (action === 'resting' && interactionInactive) return 'none'
  if (action === 'typing') return 'keyboard'
  if (action === 'using-mouse') return 'mouse'
  if (action === 'looking-at-screen') return 'screen'
  if (action === 'drinking') return 'water-dispenser'
  if (action === 'resting') return 'rest-area'
  if (action === 'visiting-workstation') return 'other-workstation'
  return 'none'
}

/** Map a snapshot to a renderable directive. This function is stateless. */
export function mapBehaviorState(state: BehaviorState = {}): BehaviorDirective {
  const requestedTarget = resolveInteractionTarget(state)
  const action = actionFromState(state, requestedTarget)
  const interactionInactive = state.interacting === false || state.interaction === false
    || (typeof state.interaction === 'object' && state.interaction !== null && state.interaction.active === false)
  const target = targetForAction(action, requestedTarget, interactionInactive)
  const stationId = stationIdFromState(state)
  const targetInfo: InteractionTargetInfo = {
    kind: target,
    label: targetLabels[target],
    ...(target === 'other-workstation' && stationId !== undefined ? { stationId } : {}),
  }
  return {
    action,
    actionTag: action,
    label: labels[action],
    animation: { ...actionSpecs[action] },
    target,
    targetInfo,
    ...(target === 'other-workstation' && stationId !== undefined ? { stationId } : {}),
    events: [],
  }
}

/** Alias with a concise name for renderers and tests. */
export const resolveBehavior = mapBehaviorState
export const mapStateToBehavior = mapBehaviorState
export const stateToBehavior = mapBehaviorState

export type BehaviorDirector = {
  readonly current: BehaviorDirective | null
  update: (state?: BehaviorState, time?: number) => BehaviorDirective
  /** Alias for update when called from a render/update step. */
  step: (state?: BehaviorState, time?: number) => BehaviorDirective
  reset: () => void
  subscribe: (listener: (event: BehaviorEvent, directive: BehaviorDirective) => void) => () => void
}

/**
 * Stateful transition director. `update` is safe to call every render frame.
 * Events are emitted only when an action/target/interaction boundary changes,
 * with an optional `interact` pulse when the input state asks for one.
 */
export function createBehaviorDirector(): BehaviorDirector {
  let previous: BehaviorDirective | null = null
  let previousInteraction = false
  const listeners = new Set<(event: BehaviorEvent, directive: BehaviorDirective) => void>()

  const update = (state: BehaviorState = {}, time?: number) => {
    const base = mapBehaviorState(state)
    const events: BehaviorEvent[] = []
    const stationId = base.stationId
    const at = Number.isFinite(time) ? time : undefined
    const withTime = (event: BehaviorEvent): BehaviorEvent => at === undefined ? event : { ...event, time: at }

    if (!previous) {
      events.push(withTime({ type: 'action-start', action: base.action }))
      if (base.target !== 'none') events.push(withTime({ type: 'target-enter', target: base.target, ...(stationId === undefined ? {} : { stationId }) }))
    } else {
      if (previous.action !== base.action) {
        events.push(withTime({ type: 'action-end', action: previous.action, previousAction: previous.action }))
        events.push(withTime({ type: 'action-start', action: base.action, previousAction: previous.action }))
        events.push(withTime({ type: 'action-change', action: base.action, previousAction: previous.action }))
      }
      if (previous.target !== base.target) {
        if (previous.target !== 'none') events.push(withTime({ type: 'target-leave', target: previous.target, ...(previous.stationId === undefined ? {} : { stationId: previous.stationId }) }))
        if (base.target !== 'none') events.push(withTime({ type: 'target-enter', target: base.target, ...(stationId === undefined ? {} : { stationId }) }))
      }
    }

    const active = interactionIsActive(state)
    if (active !== previousInteraction) {
      events.push(withTime({ type: active ? 'interaction-start' : 'interaction-end', target: base.target, ...(stationId === undefined ? {} : { stationId }) }))
    }
    const trigger = normaliseText(state.event ?? state.trigger)
    if (trigger === 'interact' || trigger === 'click' || trigger === 'activate') {
      events.push(withTime({ type: 'interact', action: base.action, target: base.target, ...(stationId === undefined ? {} : { stationId }) }))
    }

    const directive: BehaviorDirective = { ...base, events }
    previous = directive
    previousInteraction = active
    for (const event of events) for (const listener of listeners) listener(event, directive)
    return directive
  }

  return {
    get current() { return previous },
    update,
    step: update,
    reset: () => { previous = null; previousInteraction = false },
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
