import assert from 'node:assert/strict'
import {
  BEHAVIOR_STATES,
  DEFAULT_ACTIONS,
  BehaviorStateMachine,
  createBehaviorMachine,
} from '../src/behavior.ts'
import {
  GEMINI_CAT_DEMO_MODEL,
  GEMINI_CAT_DEMO_ROLE,
  createGeminiCatBehaviorDemo,
} from '../src/gemini-behavior-demo.ts'

assert.deepEqual([...BEHAVIOR_STATES], [
  'idle', 'thinking', 'working', 'searching', 'waiting',
  'error', 'completed', 'collaborating', 'break',
])

// Default transitions cover the complete role lifecycle.
const machine = createBehaviorMachine()
assert.equal(machine.state, 'idle')
assert.equal(machine.chooseAction(), 'idle')
machine.send('start')
assert.equal(machine.state, 'thinking')
machine.send('work')
assert.equal(machine.state, 'working')
machine.send('search')
assert.equal(machine.state, 'searching')
machine.send('collaborate')
assert.equal(machine.state, 'collaborating')
machine.send('wait')
assert.equal(machine.state, 'waiting')
machine.send('complete')
assert.equal(machine.state, 'completed')
machine.send('reset')
assert.equal(machine.state, 'idle')
machine.send('error')
assert.equal(machine.state, 'error')
assert.equal(machine.action, 'error')
machine.send('retry')
assert.equal(machine.state, 'thinking')

// Queue processing is explicit and FIFO. A future event stays queued.
const queueMachine = new BehaviorStateMachine()
queueMachine.enqueue('work')
queueMachine.enqueue({ type: 'complete', at: 100 })
assert.equal(queueMachine.queueSize, 2)
queueMachine.advance(0)
assert.equal(queueMachine.state, 'working')
assert.equal(queueMachine.queueSize, 1)
queueMachine.advance(99)
assert.equal(queueMachine.state, 'working')
queueMachine.advance(100)
assert.equal(queueMachine.state, 'completed')
assert.equal(queueMachine.drainEvents().length, 0)

// Break/resume returns to the state that was active before the break.
const breakMachine = new BehaviorStateMachine()
breakMachine.send('work')
breakMachine.send('break')
assert.equal(breakMachine.state, 'break')
breakMachine.send('resume')
assert.equal(breakMachine.state, 'working')

// Timeouts are deterministic and only run when logical time is advanced.
const timed = new BehaviorStateMachine({
  timeouts: { thinking: [{ afterMs: 500, to: 'working', event: 'think-timeout' }] },
})
timed.send('start')
timed.advance(499)
assert.equal(timed.state, 'thinking')
timed.advance(500)
assert.equal(timed.state, 'working')
assert.equal(timed.transitionHistory.at(-1)?.event, 'think-timeout')

// Action selection is data-driven and can be replaced without touching state logic.
const actionMachine = new BehaviorStateMachine({
  actions: { working: context => context.elapsedMs >= 100 ? 'collaborate' : 'work' },
})
actionMachine.send('work')
assert.equal(actionMachine.chooseAction(), 'work')
actionMachine.advance(100)
assert.equal(actionMachine.chooseAction(), 'collaborate')
assert.equal(DEFAULT_ACTIONS.error, 'error')

// Time is monotonic, and invalid events are rejected at the queue boundary.
assert.throws(() => actionMachine.advance(99), /backwards/)
assert.throws(() => actionMachine.enqueue({ type: '' }), /non-empty/)

// The Gemini cat adapter is intentionally a thin, model-host-facing wrapper.
const gemini = createGeminiCatBehaviorDemo()
assert.equal(gemini.role, GEMINI_CAT_DEMO_ROLE)
assert.equal(gemini.modelPath, GEMINI_CAT_DEMO_MODEL)
gemini.send('work')
assert.equal(gemini.update(250).state, 'working')
assert.equal(gemini.snapshot().action, 'work')

console.log('behavior state machine tests passed')
