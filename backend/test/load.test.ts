import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';
import type { RunningHub } from '../src/server.js';

/** Load-shaped checks for the endpoints that only fail under concurrency. */

/** Resolve once `check()` holds, re-checking on each turn of the event loop (no sleeps). */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

async function withHub(fn: (base: string, token: string, hub: RunningHub) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-load-test-'));
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"load"}' })).json()) as any;
    await fn(hub.url, made.token as string, hub);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

// Each test has a hang guard (not a speed budget): the waits below are on listeners, never on
// the clock, so a regression fails at the guard instead of racing a sleep.
const LIMIT = { timeout: 120_000 };

test('many event streams open at once, then close, and the space is left clean', LIMIT, async () => {
  // Each stream listens for the hub's shutdown; 40 of them must not trip Node's leak warning.
  const warnings: string[] = [];
  const onWarning = (w: Error): void => {
    if (w.name === 'MaxListenersExceededWarning') warnings.push(w.message);
  };
  process.on('warning', onWarning);
  try {
    await withHub(async (base, token, hub) => {
      const listeners = hub.store.listenerCount('event');
      const N = 40;
      const readers: { reader: ReadableStreamDefaultReader<Uint8Array>; done: boolean }[] = [];
      const responses = await Promise.all(
        Array.from({ length: N }, () => fetch(`${base}/v1/events`, { headers: { authorization: `Bearer ${token}` } })),
      );
      for (const res of responses) {
        assert.equal(res.status, 200);
        readers.push({ reader: res.body!.getReader(), done: false });
      }
      // Every stream gets the hello frame.
      await Promise.all(readers.map(async (r) => {
        const { value } = await r.reader.read();
        assert.ok(new TextDecoder().decode(value).includes('event: hello'));
      }));
      // One publish reaches all of them.
      await fetch(`${base}/v1/artifacts`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'fanout.md', content: 'to everyone', to: '*' }),
    });
    await Promise.all(readers.map(async (r) => {
      const { value } = await r.reader.read();
      assert.ok(new TextDecoder().decode(value).includes('event: published'));
    }));
    await Promise.all(readers.map(async (r) => {
      r.done = true;
      await r.reader.cancel().catch(() => {});
    }));
    // Every aborted stream unwinds and takes its listener with it.
    await until(() => hub.store.listenerCount('event') === listeners);
    const health = await (await fetch(`${base}/v1/space`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(health.stats.artifacts, 1);
    });
    // Warnings are emitted on a later tick; by now any would have arrived.
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('warning', onWarning);
  }
  assert.deepEqual(warnings, []);
});

test('the stream limit rejects the one-too-many connection instead of degrading', LIMIT, async () => {
  await withHub(async (base, token, hub) => {
    const listeners = hub.store.listenerCount('event');
    const held: AbortController[] = [];
    const responses = await Promise.all(
      Array.from({ length: 100 }, async () => {
        const controller = new AbortController();
        held.push(controller);
        return fetch(`${base}/v1/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
      }),
    );
    assert.ok(responses.every((r) => r.status === 200));
    const over = await fetch(`${base}/v1/events`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(over.status, 503);
    assert.equal(((await over.json()) as any).error.code, 'too_many_streams');
    for (const r of responses) await r.body?.cancel().catch(() => {});
    for (const c of held) c.abort();
    // A stream's slot is released with its listener, in the same step.
    await until(() => hub.store.listenerCount('event') === listeners);
    // Once they are gone, the space accepts a new stream again.
    const again = await fetch(`${base}/v1/events`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(again.status, 200);
    await again.body?.cancel().catch(() => {});
  });
});

test('one addressed publish wakes every long-poll that is waiting for it', LIMIT, async () => {
  await withHub(async (base, token, hub) => {
    const N = 20;
    const listeners = hub.store.listenerCount('event');
    // Two users, both addressed by the publish; each long-poll must wake for it.
    const waits = Array.from({ length: N }, (_, i) =>
      // An expired wait (the hub's cap is 30 s) answers with nothing, which fails the asserts
      // below: only the publish can pass them.
      fetch(`${base}/v1/inbox?wait=30`, {
        headers: {
          authorization: `Bearer ${token}`,
          'x-baton-user': i % 2 === 0 ? 'bob' : 'carol',
          'x-baton-agent': 'codex',
          'x-baton-machine': 'm',
        },
      }).then((r) => r.json() as Promise<any>),
    );
    // Every long-poll is waiting inside the hub (one listener each) before the publish.
    await until(() => hub.store.listenerCount('event') === listeners + N);
    await fetch(`${base}/v1/artifacts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-baton-user': 'alice', 'x-baton-agent': 'claude-code', 'x-baton-machine': 'a' },
      body: JSON.stringify({ name: 'everyone.md', content: 'for both', to: 'bob, carol' }),
    });
    const results = await Promise.all(waits);
    for (const res of results) {
      assert.equal(res.total, 1);
      assert.equal(res.artifacts[0].name, 'everyone.md');
    }
  });
});
