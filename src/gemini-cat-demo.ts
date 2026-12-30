/**
 * Deterministic second-stage behavior demo for the Gemini cat character.
 *
 * The VRM remains an external asset. The demo only supplies the character
 * identity, a scripted behavior timeline, and a navigation path so a renderer
 * can drive the real model without coupling the behavior system to Three.js.
 */
import { BehaviorStateMachine, type BehaviorSnapshot, type BehaviorState } from './behavior.ts'
import { createBehaviorDirector, type BehaviorDirective } from './behavior-director.ts'
import { OfficeNavigation, type NavigationPath, type NavigationPoint } from './navigation.ts'

export const GEMINI_CAT_CHARACTER = Object.freeze({
  id: 'gemini-cat',
  name: 'Gemini 猫猫',
  modelPath: 'AI-Avatars/VRM/04_Gemini_V2.vrm',
  sha256: 'c3ad47c001fb1e0b4dfcad4549ef85a8dabe010510e208922e2587264bf6fccf',
})

export type GeminiCatDemoSnapshot = {
  character: typeof GEMINI_CAT_CHARACTER
  state: BehaviorState
  action: BehaviorSnapshot['action']
  elapsedMs: number
  directive: BehaviorDirective
  position: NavigationPoint
  path: NavigationPath | null
}

export type GeminiCatDemo = {
  readonly character: typeof GEMINI_CAT_CHARACTER
  readonly navigation: OfficeNavigation
  readonly machine: BehaviorStateMachine
  readonly director: ReturnType<typeof createBehaviorDirector>
  update: (deltaMs: number) => GeminiCatDemoSnapshot
  send: (event: string) => GeminiCatDemoSnapshot
  snapshot: () => GeminiCatDemoSnapshot
}

const demoNodes = [
  { id: 'gemini-desk', label: 'Gemini 猫猫工位', kind: 'workstation' as const, position: { x: -3.5, z: -1.5 } },
  { id: 'break-area', label: '休息区', kind: 'break-area' as const, position: { x: 3.5, z: 2.25 } },
  { id: 'partner-desk', label: '协作工位', kind: 'workstation' as const, position: { x: 3.5, z: 2.25 } },
]

function makeNavigation() {
  return new OfficeNavigation({
    bounds: { minX: -6, maxX: 6, minZ: -4, maxZ: 4 },
    cellSize: 0.5,
    nodes: demoNodes,
    obstacles: [{ minX: -1.25, maxX: 1.25, minZ: -0.75, maxZ: 0.75, clearance: 0.15 }],
    occupants: [{ id: GEMINI_CAT_CHARACTER.id, position: { x: -3.5, z: -1.5 }, radius: 0.28 }],
  })
}

function behaviorInput(state: BehaviorState) {
  // Keep the state machine vocabulary separate from renderer actions. These
  // hints make the director select a useful clip even when a state itself has
  // no physical target, such as thinking or waiting.
  if (state === 'thinking') return { mode: state, action: 'looking-at-screen', target: 'screen', focused: true, interacting: false }
  if (state === 'working') return { mode: state, action: 'typing', target: 'keyboard', interacting: true }
  if (state === 'searching') return { mode: state, action: 'looking-at-screen', target: 'screen', interacting: true }
  // Waiting is a seated pause at the current desk, so it intentionally has no
  // interaction target. The page supplies the relaxed waiting pose itself.
  if (state === 'waiting') return { mode: state, action: 'resting', posture: 'rest', interacting: false }
  if (state === 'collaborating') return { mode: state, moving: true, target: 'other-workstation', otherStationId: 2 }
  if (state === 'break') return { mode: state, action: 'resting', target: 'rest-area', interacting: true }
  return { mode: state, action: 'idle' }
}

export function createGeminiCatDemo(): GeminiCatDemo {
  const navigation = makeNavigation()
  const machine = new BehaviorStateMachine({
    initialState: 'idle',
    timeouts: {
      idle: [{ afterMs: 1800, to: 'thinking' }],
      thinking: [{ afterMs: 1400, to: 'working' }],
      working: [{ afterMs: 4200, to: 'searching' }],
      searching: [{ afterMs: 2600, to: 'completed' }],
      completed: [{ afterMs: 900, to: 'break' }],
      break: [{ afterMs: 2400, to: 'idle' }],
    },
  })
  const director = createBehaviorDirector()
  let nowMs = 0
  let position: NavigationPoint = { x: -3.5, z: -1.5 }
  let path: NavigationPath | null = null
  let lastState: BehaviorState = machine.state

  const makeSnapshot = (): GeminiCatDemoSnapshot => {
    const state = machine.state
    if (state !== lastState) {
      // A route belongs to one collaboration handoff. Clearing it on the next
      // state avoids showing a stale path after the character has resumed work.
      if (state !== 'collaborating') path = null
      lastState = state
    }
    const directive = director.update(behaviorInput(state), nowMs)
    if (state === 'collaborating' && !path) {
      path = navigation.pathToWorkstation(GEMINI_CAT_CHARACTER.id, 'partner-desk', { from: position })
    }
    return {
      character: GEMINI_CAT_CHARACTER,
      state,
      action: machine.action,
      elapsedMs: machine.elapsedMs,
      directive,
      position: { ...position },
      path: path ? { ...path, points: path.points.map(point => ({ ...point })) } : null,
    }
  }

  const update = (deltaMs: number) => {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new RangeError('deltaMs must be finite and >= 0')
    nowMs += deltaMs
    machine.advance(nowMs)
    return makeSnapshot()
  }

  const send = (event: string) => {
    machine.send(event, undefined, nowMs)
    return makeSnapshot()
  }

  return {
    character: GEMINI_CAT_CHARACTER,
    navigation,
    machine,
    director,
    update,
    send,
    snapshot: makeSnapshot,
  }
}
