/**
 * Pure, deterministic behavior state machine for an office character.
 *
 * The machine has no timers and does not read the clock. Call `advance(nowMs)`
 * (or `step(deltaMs)`) from the owner of the render/update loop. Events can be
 * queued with `enqueue()` and are consumed in FIFO order on the next advance.
 * `send()` is a convenience for queueing an event and advancing at the current
 * time immediately.
 */

export type BehaviorState =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'searching'
  | 'waiting'
  | 'error'
  | 'completed'
  | 'collaborating'
  | 'break'

export const BEHAVIOR_STATES = [
  'idle', 'thinking', 'working', 'searching', 'waiting',
  'error', 'completed', 'collaborating', 'break',
] as const satisfies readonly BehaviorState[]

export type BehaviorAction =
  | 'idle'
  | 'think'
  | 'work'
  | 'search'
  | 'wait'
  | 'error'
  | 'complete'
  | 'collaborate'
  | 'break'

export const DEFAULT_ACTIONS: Readonly<Record<BehaviorState, BehaviorAction>> = Object.freeze({
  idle: 'idle',
  thinking: 'think',
  working: 'work',
  searching: 'search',
  waiting: 'wait',
  error: 'error',
  completed: 'complete',
  collaborating: 'collaborate',
  break: 'break',
})

export type BehaviorEventName = string

export type BehaviorEvent = {
  type: BehaviorEventName
  payload?: unknown
  /** Logical time in milliseconds. Events without `at` run at the next advance. */
  at?: number
}

export type BehaviorTransitionTarget = BehaviorState | 'previous'

export type BehaviorTransition = {
  event: BehaviorEventName
  to: BehaviorTransitionTarget
  /** When present this rule is an automatic timeout in the current state. */
  afterMs?: number
}

export type BehaviorTransitionTable = Partial<Record<BehaviorState, readonly BehaviorTransition[]>>
export type BehaviorTransitionMap = Partial<Record<
  BehaviorState,
  Readonly<Record<string, BehaviorTransitionTarget>>
>>

export type BehaviorTimeout = {
  afterMs: number
  to: BehaviorTransitionTarget
  event?: string
  payload?: unknown
}
export type BehaviorTimeoutTable = Partial<Record<BehaviorState, readonly BehaviorTimeout[]>>

export type BehaviorSnapshot = {
  state: BehaviorState
  previousState: BehaviorState | null
  nowMs: number
  enteredAtMs: number
  elapsedMs: number
  version: number
  queueSize: number
  action: BehaviorAction
}

export type BehaviorTransitionRecord = {
  from: BehaviorState
  to: BehaviorState
  event: string
  atMs: number
  elapsedMs: number
  payload?: unknown
}

export type BehaviorActionContext = {
  state: BehaviorState
  previousState: BehaviorState | null
  nowMs: number
  elapsedMs: number
  snapshot: BehaviorSnapshot
}

export type BehaviorActionSelector = BehaviorAction | ((context: BehaviorActionContext) => BehaviorAction)
export type BehaviorActionTable = Partial<Record<BehaviorState, BehaviorActionSelector>>

export type BehaviorMachineOptions = {
  initialState?: BehaviorState
  initialTimeMs?: number
  /** Event rules are merged with the defaults. Same event names override defaults. */
  transitions?: BehaviorTransitionTable | BehaviorTransitionMap
  /** Automatic time rules. They are also accepted as `afterMs` transition rules. */
  timeouts?: BehaviorTimeoutTable
  actions?: BehaviorActionTable
  maxQueueSize?: number
}

export type TransitionResult = {
  accepted: boolean
  from: BehaviorState
  to: BehaviorState
  event: string
  atMs: number
}

const eventRule = (event: string, to: BehaviorTransitionTarget): BehaviorTransition => ({ event, to })

/** Default event transitions. The table is data, so applications can inspect or extend it. */
export const DEFAULT_TRANSITIONS: Readonly<BehaviorTransitionTable> = Object.freeze({
  idle: Object.freeze([
    eventRule('start', 'thinking'), eventRule('think', 'thinking'), eventRule('work', 'working'),
    eventRule('search', 'searching'), eventRule('wait', 'waiting'), eventRule('collaborate', 'collaborating'),
    eventRule('break', 'break'), eventRule('error', 'error'), eventRule('fail', 'error'),
  ]),
  thinking: Object.freeze([
    eventRule('work', 'working'), eventRule('search', 'searching'), eventRule('wait', 'waiting'),
    eventRule('collaborate', 'collaborating'), eventRule('complete', 'completed'),
    eventRule('done', 'completed'), eventRule('error', 'error'), eventRule('fail', 'error'), eventRule('break', 'break'),
  ]),
  working: Object.freeze([
    eventRule('think', 'thinking'), eventRule('search', 'searching'), eventRule('wait', 'waiting'),
    eventRule('collaborate', 'collaborating'), eventRule('complete', 'completed'), eventRule('done', 'completed'),
    eventRule('error', 'error'), eventRule('fail', 'error'), eventRule('break', 'break'),
  ]),
  searching: Object.freeze([
    eventRule('think', 'thinking'), eventRule('work', 'working'), eventRule('wait', 'waiting'),
    eventRule('collaborate', 'collaborating'), eventRule('complete', 'completed'), eventRule('done', 'completed'),
    eventRule('error', 'error'), eventRule('fail', 'error'), eventRule('break', 'break'),
  ]),
  waiting: Object.freeze([
    eventRule('resume', 'idle'), eventRule('start', 'thinking'), eventRule('think', 'thinking'),
    eventRule('work', 'working'), eventRule('search', 'searching'), eventRule('collaborate', 'collaborating'),
    eventRule('complete', 'completed'), eventRule('done', 'completed'), eventRule('error', 'error'), eventRule('fail', 'error'), eventRule('break', 'break'),
  ]),
  collaborating: Object.freeze([
    eventRule('think', 'thinking'), eventRule('work', 'working'), eventRule('search', 'searching'),
    eventRule('wait', 'waiting'), eventRule('complete', 'completed'), eventRule('done', 'completed'), eventRule('error', 'error'), eventRule('fail', 'error'),
    eventRule('break', 'break'),
  ]),
  break: Object.freeze([
    eventRule('resume', 'previous'), eventRule('start', 'thinking'), eventRule('think', 'thinking'),
    eventRule('work', 'working'), eventRule('search', 'searching'), eventRule('wait', 'waiting'),
    eventRule('collaborate', 'collaborating'), eventRule('error', 'error'), eventRule('fail', 'error'),
  ]),
  error: Object.freeze([
    eventRule('retry', 'thinking'), eventRule('reset', 'idle'), eventRule('start', 'thinking'),
    eventRule('break', 'break'), eventRule('fail', 'error'),
  ]),
  completed: Object.freeze([
    eventRule('reset', 'idle'), eventRule('restart', 'thinking'), eventRule('start', 'thinking'),
    eventRule('break', 'break'),
  ]),
})

const finiteTime = (value: number, label: string) => {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be a finite number`)
  return value
}

function validTarget(target: BehaviorTransitionTarget): BehaviorTransitionTarget {
  if (target !== 'previous' && !BEHAVIOR_STATES.includes(target)) {
    throw new RangeError(`Unknown behavior transition target: ${String(target)}`)
  }
  return target
}

function cloneEvent(event: BehaviorEvent): BehaviorEvent {
  if (!event || typeof event.type !== 'string' || event.type.length === 0) {
    throw new TypeError('Behavior events require a non-empty string type')
  }
  if (event.at !== undefined) finiteTime(event.at, 'event.at')
  return { type: event.type, payload: event.payload, at: event.at }
}

function tableToRules(source: BehaviorTransitionTable | BehaviorTransitionMap | undefined): BehaviorTransitionTable {
  if (!source) return {}
  const output: Partial<Record<BehaviorState, BehaviorTransition[]>> = {}
  for (const state of BEHAVIOR_STATES) {
    const value = source[state]
    if (!value) continue
    if (Array.isArray(value)) {
      output[state] = value.map(rule => ({ event: rule.event, to: validTarget(rule.to), afterMs: rule.afterMs }))
      continue
    }
    output[state] = Object.entries(value).map(([event, to]) => ({ event, to: validTarget(to) }))
  }
  return output
}

function mergeRules(custom: BehaviorTransitionTable | BehaviorTransitionMap | undefined): BehaviorTransitionTable {
  const result: Partial<Record<BehaviorState, BehaviorTransition[]>> = {}
  const customTable = tableToRules(custom)
  for (const state of BEHAVIOR_STATES) {
    const byEvent = new Map<string, BehaviorTransition>()
    for (const rule of DEFAULT_TRANSITIONS[state] ?? []) byEvent.set(rule.event, { ...rule })
    for (const rule of customTable[state] ?? []) {
      if (typeof rule.event !== 'string' || !rule.event) throw new TypeError('Transition event must be a non-empty string')
      if (rule.afterMs !== undefined && (!Number.isFinite(rule.afterMs) || rule.afterMs < 0)) {
        throw new RangeError('Transition afterMs must be finite and >= 0')
      }
      byEvent.set(rule.event, { ...rule })
    }
    result[state] = [...byEvent.values()]
  }
  return result
}

function normalizeTimeouts(timeouts: BehaviorTimeoutTable | undefined): BehaviorTimeoutTable {
  if (!timeouts) return {}
  const output: Partial<Record<BehaviorState, BehaviorTimeout[]>> = {}
  for (const state of BEHAVIOR_STATES) {
    const values = timeouts[state]
    if (!values) continue
    output[state] = values.map(timeout => {
      if (!Number.isFinite(timeout.afterMs) || timeout.afterMs < 0) throw new RangeError('Timeout afterMs must be finite and >= 0')
      return { ...timeout, to: validTarget(timeout.to) }
    })
  }
  return output
}

export function chooseAction(state: BehaviorState, context?: Partial<BehaviorActionContext>, actions?: BehaviorActionTable): BehaviorAction {
  const selector = actions?.[state] ?? DEFAULT_ACTIONS[state]
  if (typeof selector === 'function') {
    const nowMs = context?.nowMs ?? 0
    const elapsedMs = context?.elapsedMs ?? 0
    const snapshot: BehaviorSnapshot = context?.snapshot ?? {
      state, previousState: context?.previousState ?? null, nowMs, enteredAtMs: nowMs - elapsedMs,
      elapsedMs, version: 0, queueSize: 0, action: DEFAULT_ACTIONS[state],
    }
    return selector({ state, previousState: context?.previousState ?? null, nowMs, elapsedMs, snapshot })
  }
  return selector
}

export const selectAction = chooseAction

/**
 * Deterministic state machine. It only changes when `advance`, `step`, or an
 * explicit transition method is called, which makes it suitable for replay and
 * unit tests as well as a render loop.
 */
export class BehaviorStateMachine {
  private current: BehaviorState
  private previous: BehaviorState | null = null
  private now: number
  private enteredAt: number
  private revision = 0
  private readonly rules: BehaviorTransitionTable
  private readonly timeoutRules: BehaviorTimeoutTable
  private readonly actionRules: BehaviorActionTable
  private readonly maxQueue: number
  private readonly queue: BehaviorEvent[] = []
  private readonly records: BehaviorTransitionRecord[] = []
  private readonly firedTimeouts = new Set<string>()

  constructor(options: BehaviorMachineOptions = {}) {
    this.current = options.initialState ?? 'idle'
    if (!BEHAVIOR_STATES.includes(this.current)) throw new RangeError(`Unknown initial state: ${this.current}`)
    this.now = finiteTime(options.initialTimeMs ?? 0, 'initialTimeMs')
    this.enteredAt = this.now
    this.rules = mergeRules(options.transitions)
    this.timeoutRules = normalizeTimeouts(options.timeouts)
    this.actionRules = { ...options.actions }
    this.maxQueue = Math.max(1, Math.floor(options.maxQueueSize ?? 256))
  }

  get state(): BehaviorState { return this.current }
  get currentState(): BehaviorState { return this.current }
  get timeMs(): number { return this.now }
  get elapsedMs(): number { return this.now - this.enteredAt }
  get action(): BehaviorAction { return this.chooseAction() }
  get queueSize(): number { return this.queue.length }
  get snapshot(): BehaviorSnapshot {
    const snapshot = {
      state: this.current, previousState: this.previous, nowMs: this.now,
      enteredAtMs: this.enteredAt, elapsedMs: this.elapsedMs, version: this.revision,
      queueSize: this.queue.length, action: DEFAULT_ACTIONS[this.current],
    } satisfies Omit<BehaviorSnapshot, 'action'> & { action: BehaviorAction }
    return { ...snapshot, action: this.chooseAction(snapshot) }
  }
  get transitionHistory(): readonly BehaviorTransitionRecord[] { return this.records.slice() }
  get pendingEvents(): readonly BehaviorEvent[] { return this.queue.map(event => ({ ...event })) }
  get events(): readonly BehaviorEvent[] { return this.pendingEvents }
  getSnapshot(): BehaviorSnapshot { return this.snapshot }

  chooseAction(context: Partial<BehaviorActionContext> = {}): BehaviorAction {
    const snapshot = this.snapshotWithoutAction()
    const fullSnapshot: BehaviorSnapshot = { ...snapshot, action: DEFAULT_ACTIONS[this.current] }
    return chooseAction(this.current, { ...context, ...snapshot, snapshot: fullSnapshot }, this.actionRules)
  }

  private snapshotWithoutAction() {
    return {
      state: this.current, previousState: this.previous, nowMs: this.now,
      enteredAtMs: this.enteredAt, elapsedMs: this.elapsedMs, version: this.revision,
      queueSize: this.queue.length,
    }
  }

  /** Add an event without consuming it. Returns the resulting queue length. */
  enqueue(event: BehaviorEvent | string, payload?: unknown, at?: number): number {
    const normalized = typeof event === 'string' ? { type: event, payload, at } : cloneEvent(event)
    if (typeof event === 'string' && at !== undefined) finiteTime(at, 'event.at')
    if (this.queue.length >= this.maxQueue) throw new RangeError(`Behavior event queue is full (${this.maxQueue})`)
    this.queue.push(normalized)
    return this.queue.length
  }

  queueEvent(event: BehaviorEvent | string, payload?: unknown, at?: number): number {
    return this.enqueue(event, payload, at)
  }

  /** Queue one event and process events that are due at the current logical time. */
  send(event: BehaviorEvent | string, payload?: unknown, at?: number): TransitionResult | null {
    this.enqueue(event, payload, at)
    const before = this.records.length
    this.advance(this.now)
    if (this.records[before]) return this.toResult(this.records[before])
    const type = typeof event === 'string' ? event : event.type
    return { accepted: false, from: this.current, to: this.current, event: type, atMs: at ?? this.now }
  }

  dispatch(event: BehaviorEvent | string, payload?: unknown, at?: number): TransitionResult | null {
    return this.send(event, payload, at)
  }

  processEvent(event: BehaviorEvent | string, payload?: unknown, at?: number): TransitionResult | null {
    return this.dispatch(event, payload, at)
  }

  /** Remove and return pending events without applying them. */
  drainEvents(): BehaviorEvent[] {
    return this.queue.splice(0).map(event => ({ ...event }))
  }

  /** Advance to an absolute logical time and consume due events and timeouts. */
  advance(nowMs: number): BehaviorSnapshot {
    finiteTime(nowMs, 'nowMs')
    if (nowMs < this.now) throw new RangeError(`Cannot move behavior time backwards (${nowMs} < ${this.now})`)
    this.now = nowMs
    this.consumeEvents()
    // A custom timeout may lead to another timed state. The cap prevents a
    // malformed zero-duration cycle from locking an update loop forever.
    for (let i = 0; i < 64; i++) {
      const timeout = this.nextTimeout()
      if (!timeout) break
      const timeoutKey = `${this.current}|${timeout.event ?? 'timeout'}|${timeout.afterMs}`
      this.firedTimeouts.add(timeoutKey)
      const target = timeout.to === 'previous' ? (this.previous ?? 'idle') : timeout.to
      const atMs = Math.min(this.now, this.enteredAt + timeout.afterMs)
      this.applyTransition(target, timeout.event ?? 'timeout', atMs, timeout.payload)
      this.consumeEvents()
    }
    return this.snapshot
  }

  update(nowMs: number): BehaviorSnapshot { return this.advance(nowMs) }
  advanceTime(nowMs: number): BehaviorSnapshot { return this.advance(nowMs) }

  step(deltaMs: number): BehaviorSnapshot {
    finiteTime(deltaMs, 'deltaMs')
    if (deltaMs < 0) throw new RangeError('deltaMs must be >= 0')
    return this.advance(this.now + deltaMs)
  }

  transitionTo(state: BehaviorState, event = 'manual', atMs = this.now, payload?: unknown): TransitionResult {
    if (!BEHAVIOR_STATES.includes(state)) throw new RangeError(`Unknown state: ${state}`)
    finiteTime(atMs, 'atMs')
    if (atMs > this.now) this.now = atMs
    return this.applyTransition(state, event, atMs, payload)
  }

  transition(state: BehaviorState, event = 'manual', atMs = this.now, payload?: unknown): TransitionResult {
    return this.transitionTo(state, event, atMs, payload)
  }

  reset(atMs = this.now): TransitionResult { return this.transitionTo('idle', 'reset', atMs) }

  private consumeEvents() {
    while (this.queue.length > 0) {
      const event = this.queue[0]
      if (event.at !== undefined && event.at > this.now) break
      this.queue.shift()
      const atMs = event.at === undefined ? this.now : Math.max(this.enteredAt, event.at)
      const rule = (this.rules[this.current] ?? []).find(candidate => candidate.event === event.type && candidate.afterMs === undefined)
      if (!rule) continue
      const target = rule.to === 'previous' ? (this.previous ?? 'idle') : rule.to
      this.applyTransition(target, event.type, atMs, event.payload)
    }
  }

  private nextTimeout(): BehaviorTimeout | null {
    const elapsed = this.elapsedMs
    const inline = (this.rules[this.current] ?? [])
      .filter(rule => rule.afterMs !== undefined && elapsed >= rule.afterMs && !this.firedTimeouts.has(`${this.current}|${rule.event}|${rule.afterMs}`))
      .sort((a, b) => (a.afterMs ?? 0) - (b.afterMs ?? 0))[0]
    const table = (this.timeoutRules[this.current] ?? [])
      .filter(timeout => elapsed >= timeout.afterMs && !this.firedTimeouts.has(`${this.current}|${timeout.event ?? 'timeout'}|${timeout.afterMs}`))
      .sort((a, b) => a.afterMs - b.afterMs)[0]
    if (!inline && !table) return null
    if (inline && (!table || (inline.afterMs ?? 0) <= table.afterMs)) {
      return { afterMs: inline.afterMs ?? 0, to: inline.to, event: inline.event }
    }
    return table
  }

  private applyTransition(target: BehaviorState, event: string, atMs: number, payload?: unknown): TransitionResult {
    const from = this.current
    if (from !== target) {
      this.previous = from
      this.current = target
      this.enteredAt = atMs
      this.revision++
      this.firedTimeouts.clear()
    }
    const record: BehaviorTransitionRecord = { from, to: target, event, atMs, elapsedMs: this.now - this.enteredAt }
    if (payload !== undefined) record.payload = payload
    this.records.push(record)
    return this.toResult(record)
  }

  private toResult(record: BehaviorTransitionRecord): TransitionResult {
    return { accepted: record.from !== record.to, from: record.from, to: record.to, event: record.event, atMs: record.atMs }
  }
}

export function createBehaviorMachine(options: BehaviorMachineOptions = {}): BehaviorStateMachine {
  return new BehaviorStateMachine(options)
}
