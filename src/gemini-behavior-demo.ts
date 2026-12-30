/**
 * Minimal demo adapter for the AI-Avatars/VRM/04_Gemini_V2.vrm character.
 *
 * This file intentionally has no model-loading or rendering code. The avatar
 * host owns the VRM and calls `update(nowMs)` from its own loop, then maps the
 * returned action to the character animation. Keeping that boundary explicit
 * lets the behavior machine remain reusable for every role.
 */

import {
  createBehaviorMachine,
  type BehaviorEvent,
  type BehaviorMachineOptions,
  type BehaviorSnapshot,
  type BehaviorStateMachine,
  type TransitionResult,
} from './behavior.ts'

export const GEMINI_CAT_DEMO_ROLE = 'gemini-cat' as const
export const GEMINI_CAT_DEMO_MODEL = 'AI-Avatars/VRM/04_Gemini_V2.vrm' as const

export type GeminiCatBehaviorDemo = {
  readonly role: typeof GEMINI_CAT_DEMO_ROLE
  readonly modelPath: typeof GEMINI_CAT_DEMO_MODEL
  readonly machine: BehaviorStateMachine
  update(nowMs: number): BehaviorSnapshot
  send(event: BehaviorEvent | string, payload?: unknown, at?: number): TransitionResult | null
  snapshot(): BehaviorSnapshot
}

/**
 * Build a small, deterministic Gemini cat behavior adapter. `options` can
 * customize transitions, timeouts, or actions without coupling this demo to a
 * Three.js scene or to a particular avatar implementation.
 */
export function createGeminiCatBehaviorDemo(options: BehaviorMachineOptions = {}): GeminiCatBehaviorDemo {
  const machine = createBehaviorMachine({ ...options, initialState: options.initialState ?? 'idle' })
  return {
    role: GEMINI_CAT_DEMO_ROLE,
    modelPath: GEMINI_CAT_DEMO_MODEL,
    machine,
    update: nowMs => machine.advance(nowMs),
    send: (event, payload, at) => machine.send(event, payload, at),
    snapshot: () => machine.snapshot,
  }
}

