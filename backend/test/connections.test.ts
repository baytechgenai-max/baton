import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MAX_WAITERS_PER_SPACE, createApp } from '../src/app.js';
import { startHub } from '../src/server.js';
import type { HubOptions, RunningHub } from '../src/server.js';
import { Store } from '../src/store.js';

/**
 * Engine loop 2 (2026-12-11): what a slow, stalled or greedy client can hold on a hub.
 * Slow-loris headers and trickled bodies are cut off; event streams and long-polls are
 * not; small endpoints refuse big bodies; long-polls and stalled streams are bounded;
 * close() ends streams and long-polls instead of waiting on them.
 *
 * No test sleeps or compares wall-clock time: each waits for an observable event (a
 * socket closing, a listener registering). The hub's timeouts are set far below the
 * defaults (15 s headers, 5 s close grace) and each test has a timeout, so a regression
 * fails instead of hanging, and load can only slow a test down, not flip its result.
 */

/**
 * A hang guard, not a speed budget: every wait below normally takes well under a second, and
 * none races this clock (at load ~60 on 2026-12-19, the old 30 s fired on the backlog test,
 * which then pushed 110 MB of events whatever happened).
 */
const LIMIT = { timeout: 120_000 };

const alice = { user: 'alice', agent: 'claude-code', machine: 'a1' };

async function withHub(opts: Partial<HubOptions>, fn: (hub: RunningHub, token: string, space: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-conn-'));
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9, ...opts });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"c"}' })).json()) as any;
    await fn(hub, made.token, made.space.id);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Open a raw TCP connection, send `data`, and resolve with everything the hub sent once it
 * closes the connection. The socket keeps reading: a socket that does not read never
 * sees the other side hang up.
 */
function rawUntilClosed(port: number, data: string): Promise<string> {
  return new Promise((resolve) => {
    let reply = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(data));
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => (reply += chunk));
    socket.on('error', () => {});
    socket.on('close', () => resolve(reply));
  });
}

/** Resolve once `check()` holds, re-checking on each turn of the event loop. */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

/** A request with headers sent and a body that never arrives: only the request timeout ends it. */
function trickledBody(token: string): string {
  return `POST /v1/artifacts HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"name":`;
}

test('slow-loris: a client that never finishes its headers is cut off with 408', LIMIT, async () => {
  // 2 s, not 200 ms (round 46): the client has to connect and write its first bytes inside the headers deadline.
  // At 200-300 ms a stalled event loop on a loaded runner could let the server time out and close before the write,
  // so the test saw an empty reply instead of the 408.
  await withHub({ timeouts: { headersMs: 2000 } }, async (hub) => {
    const reply = await rawUntilClosed(hub.port, 'GET /healthz HTTP/1.1\r\nHost: x\r\nX-Slow: 1\r\n');
    assert.match(reply, /^HTTP\/1\.1 408/);
  });
});

test('a body trickled slower than the request timeout is cut off with 408', LIMIT, async () => {
  await withHub({ timeouts: { headersMs: 2000, requestMs: 2500 } }, async (hub, token) => {
    assert.match(await rawUntilClosed(hub.port, trickledBody(token)), /^HTTP\/1\.1 408/);
  });
});

test('event streams and long-polls outlive the request timeout', LIMIT, async () => {
  // 2 s / 2.5 s, not 200 / 300 ms (round 46): the leaner the deadline, the more a stalled client (whose fetch must
  // deliver its headers inside headersMs) looks like a slow-loris. The long-poll's wait (30 s) still exceeds 2.5 s.
  await withHub({ timeouts: { headersMs: 2000, requestMs: 2500 } }, async (hub, token, space) => {
    const controller = new AbortController();
    const res = await fetch(hub.url + '/v1/events', { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const untilSeen = async (text: string): Promise<void> => {
      while (!seen.includes(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before "${text}"`);
        seen += decoder.decode(value, { stream: true });
      }
    };
    await untilSeen('event: hello');
    const poll = fetch(hub.url + '/v1/inbox?wait=30', { headers: { authorization: `Bearer ${token}`, 'x-baton-user': 'bob' } });
    // Both are registered (one listener each) before the clock below starts.
    await until(() => hub.store.listenerCount('event') === 2);
    // A request opened after them is cut off by the request timeout, so by then the hub's
    // timeout check has run past the deadline for the stream and the long-poll as well.
    assert.match(await rawUntilClosed(hub.port, trickledBody(token)), /^HTTP\/1\.1 408/);
    await hub.store.put(space, { name: 'late.md', data: Buffer.from('# late'), to: 'bob' }, alice);
    await untilSeen('event: published');
    const inbox = (await (await poll).json()) as any;
    assert.deepEqual(inbox.artifacts.map((a: any) => a.name), ['late.md'], 'the long-poll was still waiting');
    controller.abort();
  });
});

test('creating a space and acknowledging refuse artifact-sized bodies', LIMIT, async () => {
  await withHub({}, async (hub, token, space) => {
    const a = await hub.store.put(space, { name: 'a.md', data: Buffer.from('# a') }, alice);
    const big = JSON.stringify({ name: 'x'.repeat(100_000) });
    const made = await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
    assert.equal(made.status, 413);
    assert.equal(((await made.json()) as any).error.code, 'too_large');
    const ack = await fetch(hub.url + `/v1/artifacts/${a.artifact.id}/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ note: 'n'.repeat(100_000) }),
    });
    assert.equal(ack.status, 413);
    assert.equal(hub.store.get(space, a.artifact.id).acks.length, 0);
    // A normal note (the store keeps 1,000 characters) is fine.
    const ok = await fetch(hub.url + `/v1/artifacts/${a.artifact.id}/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ note: 'é'.repeat(1500) }),
    });
    assert.equal(ok.status, 200);
  });
});

test(`long-polls are capped at ${MAX_WAITERS_PER_SPACE} per space, and a publish wakes them all`, LIMIT, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-waiters-'));
  try {
    const store = new Store(dir);
    await store.init();
    const app = createApp(store, { writesPerMinute: 1e9 });
    const made = await store.createSpace('w');
    const poll = (user: string) =>
      app.request('/v1/inbox?wait=20', { headers: { authorization: `Bearer ${made.token}`, 'x-baton-user': user } });
    const waiting = Array.from({ length: MAX_WAITERS_PER_SPACE }, (_, i) => poll(`u${i}`));
    // Every waiter holds one store listener while it waits.
    await until(() => store.listenerCount('event') === MAX_WAITERS_PER_SPACE);
    const extra = await poll('one-too-many');
    assert.equal(extra.status, 503);
    assert.equal(((await extra.json()) as any).error.code, 'too_many_waiters');
    // A plain inbox read is never refused.
    assert.equal((await app.request('/v1/inbox', { headers: { authorization: `Bearer ${made.token}` } })).status, 200);

    await store.put(made.space.id, { name: 'all.md', data: Buffer.from('# all'), to: '*' }, alice);
    const replies = await Promise.all(waiting);
    assert.equal(store.listenerCount('event'), 0, 'every waiter let go of its listener');
    for (const r of replies) assert.equal(((await r.json()) as any).total, 1);
    // The slots were released.
    const again = poll('later');
    await store.put(made.space.id, { name: 'later.md', data: Buffer.from('# later'), to: 'later' }, alice);
    assert.equal((await again).status, 200);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an event stream whose client stops reading is dropped once its backlog passes the cap', LIMIT, async () => {
  await withHub({ streamBacklogBytes: 64 * 1024 }, async (hub, token, space) => {
    const a = await hub.store.put(space, { name: 'busy.md', data: Buffer.from('# busy') }, alice);
    let received = 0;
    let response!: http.IncomingMessage;
    let markClosed!: () => void;
    const closed = new Promise<void>((resolve) => (markClosed = resolve));
    await new Promise<void>((resolve) => {
      const req = http.get(hub.url + '/v1/events', { headers: { authorization: `Bearer ${token}` } }, (res) => {
        response = res;
        res.once('data', () => {
          // Got "hello"; now stall like a client that hung without closing its socket.
          res.pause();
          resolve();
        });
        res.on('data', (chunk: Buffer) => (received += chunk.length));
        res.on('close', markClosed);
        res.on('error', markClosed);
      });
      req.on('error', markClosed);
    });
    // Big events: an artifact carrying 50 acknowledgements with long notes, shared and unshared
    // (about 55 KB per event, up to 110 MB), far more than socket buffers hold. Publishing stops
    // as soon as the hub drops the stream (it lets go of its listener), so the work is only what
    // the cap needs, not 110 MB on a loaded machine.
    for (let i = 0; i < 50; i++) await hub.store.ack(space, a.artifact.id, { ...alice, user: `u${i}` }, 'n'.repeat(1000));
    let rounds = 0;
    while (rounds < 1000 && hub.store.listenerCount('event') > 0) {
      await hub.store.share(space, a.artifact.id);
      await hub.store.unshare(space, a.artifact.id);
      rounds++;
    }
    // Without the cap the stream is still held after the whole 110 MB.
    assert.equal(hub.store.listenerCount('event'), 0, `the hub still holds the stalled stream after ${rounds} rounds`);
    // A paused socket cannot see the hub hang up until it reads what is already buffered.
    response.resume();
    await closed;
    assert.ok(received < 20 * 1024 * 1024, `the client got ${received} bytes, not the whole 110 MB backlog`);
  });
});

test('close() ends live streams and long-polls instead of waiting on them', LIMIT, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-close-'));
  // A grace period longer than the test timeout: close() must not need it.
  const hub = await startHub({ dataDir: dir, port: 0, timeouts: { closeGraceMs: 3_600_000 } });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).json()) as any;
    const auth = { authorization: `Bearer ${made.token}` };
    const stream = await fetch(hub.url + '/v1/events', { headers: auth });
    const body = stream.body!.getReader();
    await body.read();
    const poll = fetch(hub.url + '/v1/inbox?wait=30', { headers: auth });
    // The stream and the long-poll each hold a listener: both are inside the hub now.
    await until(() => hub.store.listenerCount('event') === 2);
    await hub.close();
    assert.equal((await poll).status, 200, 'the long-poll got an answer, not a reset');
    for (;;) {
      const { done } = await body.read();
      if (done) break;
    }
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('close() does not wait for connections that never sent a request', LIMIT, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-close-'));
  // A grace period longer than the test timeout: close() must not need it.
  const hub = await startHub({ dataDir: dir, port: 0, timeouts: { closeGraceMs: 3_600_000 } });
  try {
    // fetch and browsers keep spare connections open ahead of their next request. Node's
    // closeIdleConnections() leaves such a connection alone, so close() used to wait for
    // the client to drop it (about 4 s for fetch) or for the grace period.
    const spare = net.connect(hub.port, '127.0.0.1');
    spare.on('error', () => {});
    await new Promise((resolve) => spare.once('connect', resolve));
    const dropped = new Promise((resolve) => spare.once('close', resolve));
    spare.resume();
    // A served request too, so its keep-alive connection is open as well.
    assert.equal((await fetch(hub.url + '/healthz')).status, 200);
    await hub.close();
    await dropped;
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});
