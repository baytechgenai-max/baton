import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FlushGroup } from '../src/flush-group.js';

/**
 * Loop 4 (2026-12-11): the group-commit primitive behind durable mode. Flushes are fake
 * and resolved by hand, so every case is exact and nothing is timed.
 */

/** A flush function whose calls stay pending until the test settles them. */
function manualFlush(): { flush: () => Promise<void>; calls: { resolve: () => void; reject: (e: unknown) => void }[] } {
  const calls: { resolve: () => void; reject: (e: unknown) => void }[] = [];
  return {
    calls,
    flush: () => new Promise<void>((resolve, reject) => calls.push({ resolve, reject })),
  };
}

/** Let pending promise reactions run (no timers involved). */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test('an idle group flushes at once; a lone writer pays one flush', async () => {
  const m = manualFlush();
  const g = new FlushGroup(m.flush);
  const done = g.wait(g.mark());
  await settle();
  assert.equal(m.calls.length, 1);
  m.calls[0]!.resolve();
  await done;
  assert.equal(g.flushes, 1);
  assert.equal(g.durableTicket, 1);
  // Nothing new written: waiting again costs nothing.
  await g.wait();
  assert.equal(g.flushes, 1);
});

test('writes that land while a flush runs share the next one; the running one never covers them', async () => {
  const m = manualFlush();
  const g = new FlushGroup(m.flush);
  let firstDone = false;
  const first = g.wait(g.mark()).then(() => (firstDone = true));
  await settle();
  const late = Array.from({ length: 5 }, () => g.wait(g.mark()));
  let lateDone = 0;
  for (const p of late) void p.then(() => lateDone++);
  await settle();
  assert.equal(m.calls.length, 1, 'no second flush while one runs');
  m.calls[0]!.resolve();
  await first;
  assert.equal(firstDone, true);
  await settle();
  assert.equal(lateDone, 0, 'the first flush started before their writes, so it does not count for them');
  assert.equal(m.calls.length, 2, 'one more flush for all five');
  m.calls[1]!.resolve();
  await Promise.all(late);
  assert.equal(g.flushes, 2);
  assert.equal(g.durableTicket, 6);
});

test('`at` is captured when a flush starts and kept only once it succeeds', async () => {
  const m = manualFlush();
  let size = 100;
  const g = new FlushGroup(m.flush, { at: () => size, initialAt: 100 });
  size = 140;
  const a = g.wait(g.mark());
  await settle();
  size = 180; // appended after the flush started
  assert.equal(g.durableMark, 100);
  m.calls[0]!.resolve();
  await a;
  assert.equal(g.durableMark, 140);
});

test('sticky: a failed flush fails its waiters, the queued ones, and every later wait', async () => {
  const m = manualFlush();
  const g = new FlushGroup(m.flush, { sticky: true });
  const boom = new Error('EIO');
  const covered = g.wait(g.mark());
  await settle();
  const queued = g.wait(g.mark());
  m.calls[0]!.reject(boom);
  await assert.rejects(covered, boom);
  await assert.rejects(queued, boom, 'not covered by the failed flush, but it is never retried');
  assert.equal(m.calls.length, 1, 'no flush after a failure');
  await assert.rejects(g.wait(g.mark()), boom);
  assert.equal(g.failed, boom);
});

test('not sticky: a failure fails only the writers it covered; the next writer flushes again', async () => {
  const m = manualFlush();
  const g = new FlushGroup(m.flush);
  const covered = g.wait(g.mark());
  await settle();
  const queued = g.wait(g.mark());
  m.calls[0]!.reject(new Error('EIO'));
  await assert.rejects(covered, /EIO/);
  await settle();
  assert.equal(m.calls.length, 2, 'the queued writer started a fresh flush');
  m.calls[1]!.resolve();
  await queued;
  assert.equal(g.failed, null);
  assert.equal(g.durableTicket, 2);
});

test('sticky: a flush that rejects with a falsy value still stays failed (round 39)', async () => {
  const m = manualFlush();
  const g = new FlushGroup(m.flush, { sticky: true });
  const covered = g.wait(g.mark());
  await settle();
  m.calls[0]!.reject(null);
  await assert.rejects(covered, (err: unknown) => err === null);
  assert.notEqual(g.failed, null, 'the group reports a failure, not "fine"');
  await assert.rejects(g.wait(g.mark()), (err: unknown) => err === null, 'a later write is refused, never flushed');
  assert.equal(m.calls.length, 1, 'no second flush after a failure');
});

test('a ticket that was never issued is refused instead of flushing in a loop (round 39)', async () => {
  const m = manualFlush();
  const g = new FlushGroup(m.flush);
  g.mark();
  await assert.rejects(g.wait(2), RangeError);
  assert.equal(m.calls.length, 0, 'no flush was started for a ticket that does not exist');
  // The tickets that were issued still flush normally.
  const done = g.wait();
  await settle();
  m.calls[0]!.resolve();
  await done;
  assert.equal(g.durableTicket, 1);
});
