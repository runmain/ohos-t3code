import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveOhosSendDispatchMode } from '../src/sendDispatch.ts';

const turns = (overrides = {}) => ({
  supportsActiveSteering: true,
  supportsInterrupt: false,
  supportsSteeringByInterruptRestart: false,
  ...overrides,
});

const projection = ({
  status = 'running',
  capabilities = turns(),
  stopRequested = false,
  compactCommand = false,
  compactionRunning = false,
  providerAttached = true,
} = {}) => ({
  thread: { id: 'thread', activeProviderThreadId: 'provider-thread' },
  runs: status === null ? [] : [{
    id: 'run', ordinal: 1, status, userMessageId: 'message', providerThreadId: 'provider-thread',
  }],
  providerThreads: providerAttached ? [{ id: 'provider-thread', appThreadId: 'thread', providerSessionId: 'session' }] : [],
  providerSessions: providerAttached ? [{ id: 'session', capabilities: { turns: capabilities } }] : [],
  turnItems: stopRequested ? [{ runId: 'run', type: 'run_interrupt_request', status: 'pending' }] : [],
  messages: compactCommand ? [{ id: 'message', role: 'user', text: '/compact', attachments: [] }] : [],
  visibleTurnItems: compactionRunning ? [{ item: { runId: 'run', type: 'compaction', status: 'running' } }] : [],
});

test('OHOS send dispatch chooses auto without an active run', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({ status: null })), 'auto');
});

test('OHOS send dispatch queues while a run is preparing or starting', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({ status: 'preparing' })), 'queue');
  assert.equal(resolveOhosSendDispatchMode(projection({ status: 'starting' })), 'queue');
});

test('OHOS send dispatch steers a provider-capable running turn', () => {
  assert.equal(resolveOhosSendDispatchMode(projection()), 'steer');
});

test('OHOS send dispatch steers a provider-capable waiting turn', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({ status: 'waiting' })), 'steer');
});

test('OHOS send dispatch steers before the provider session attaches', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({ providerAttached: false })), 'steer');
});

test('OHOS send dispatch queues when the provider cannot steer', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({
    capabilities: turns({ supportsActiveSteering: false }),
  })), 'queue');
});

test('OHOS send dispatch queues after a stop request', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({ stopRequested: true })), 'queue');
});

test('OHOS send dispatch queues while /compact is active or compaction is running', () => {
  assert.equal(resolveOhosSendDispatchMode(projection({ compactCommand: true })), 'queue');
  assert.equal(resolveOhosSendDispatchMode(projection({ compactionRunning: true })), 'queue');
});
