import assert from 'node:assert/strict';
import test from 'node:test';
import { connectWithDeadline, isStandalone, type ConnectPlan } from '../src/connect';

/** A manual clock and a recorder, so the timing rules run without waiting. */
function harness(connect: () => Promise<void>, standalone = false) {
  const events: string[] = [];
  let fire: (() => void) | null = null;
  let cleared = false;
  const plan: ConnectPlan = {
    connect,
    timeoutMs: 3000,
    standalone,
    onStandalone: () => events.push('standalone'),
    onSlow: () => events.push('slow'),
    onConnected: (late) => events.push(late ? 'connected-late' : 'connected'),
    onFailed: (err) => events.push(`failed:${(err as Error).message}`),
    setTimer: (fn) => {
      fire = fn;
      return 1;
    },
    clearTimer: () => {
      cleared = true;
    },
  };
  return { plan, events, tick: () => fire?.(), wasCleared: () => cleared };
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('a prompt host connects without ever showing the slow state', async () => {
  const h = harness(() => Promise.resolve());
  assert.equal(await connectWithDeadline(h.plan), 'connected');
  h.tick(); // a timer that fires after settling must do nothing
  assert.deepEqual(h.events, ['connected']);
  assert.ok(h.wasCleared());
});

test('no answer by the deadline shows the slow state; a late answer still connects', async () => {
  const d = deferred();
  const h = harness(() => d.promise);
  const outcome = connectWithDeadline(h.plan);
  h.tick();
  assert.deepEqual(h.events, ['slow']);
  d.resolve();
  assert.equal(await outcome, 'connected');
  assert.deepEqual(h.events, ['slow', 'connected-late']);
});

test('a rejection is reported once, after or before the deadline', async () => {
  const d = deferred();
  const h = harness(() => d.promise);
  const outcome = connectWithDeadline(h.plan);
  h.tick();
  d.reject(new Error('handshake refused'));
  assert.equal(await outcome, 'failed');
  assert.deepEqual(h.events, ['slow', 'failed:handshake refused']);

  const sync = harness(() => {
    throw new Error('boom');
  });
  assert.equal(await connectWithDeadline(sync.plan), 'failed');
  assert.deepEqual(sync.events, ['failed:boom']);
});

test('standalone pages never try to connect', async () => {
  let called = false;
  const h = harness(async () => {
    called = true;
  }, true);
  assert.equal(await connectWithDeadline(h.plan), 'standalone');
  assert.equal(called, false);
  assert.deepEqual(h.events, ['standalone']);
});

test('isStandalone: top-level vs framed vs cross-origin parent', () => {
  const top: { parent?: unknown } = {};
  top.parent = top;
  assert.equal(isStandalone(top), true);
  assert.equal(isStandalone({ parent: {} }), false);
  const hostile = {
    get parent(): unknown {
      throw new Error('SecurityError');
    },
  };
  assert.equal(isStandalone(hostile), false);
});
