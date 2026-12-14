import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

/** The web UI's live updates ride on this stream, so test its shape directly. */

/** Resolve once `check()` holds, re-checking on each turn of the event loop (no sleeps). */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

interface SseEvent {
  event: string;
  data: any;
}

function reader(body: ReadableStream<Uint8Array>): { next: (timeoutMs?: number) => Promise<SseEvent>; close: () => void } {
  const decoder = new TextDecoder();
  const it = body.getReader();
  let buffer = '';
  return {
    async next(timeoutMs = 5000): Promise<SseEvent> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const idx = buffer.indexOf('\n\n');
        if (idx >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7);
            else if (line.startsWith('data: ')) data += line.slice(6);
          }
          return { event, data: data ? JSON.parse(data) : null };
        }
        const left = deadline - Date.now();
        let timer: NodeJS.Timeout | undefined;
        const result = await Promise.race([it.read(), new Promise<{ timeout: true }>((r) => (timer = setTimeout(() => r({ timeout: true }), Math.max(left, 0))))]);
        // A pending deadline timer would keep this test process alive for up to 5 s after the last test.
        clearTimeout(timer);
        if ('timeout' in result) throw new Error(`no event within ${timeoutMs} ms`);
        if (result.done) throw new Error('stream ended');
        buffer += decoder.decode(result.value, { stream: true });
      }
    },
    close(): void {
      void it.cancel().catch(() => {});
    },
  };
}

test('the event stream reports hello, then every change in the space', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-events-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"live"}' })).json()) as any;
  const token = made.token as string;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  let open: ReturnType<typeof reader> | undefined;
  try {
    const res = await fetch(hub.url + '/v1/events', { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type')?.startsWith('text/event-stream'));
    assert.equal((await fetch(hub.url + '/v1/events')).status, 401);
    open = reader(res.body!);

    const hello = await open.next();
    assert.equal(hello.event, 'hello');
    assert.equal(hello.data.seq, 0);

    const pub = await fetch(hub.url + '/v1/artifacts', { method: 'POST', headers, body: JSON.stringify({ name: 'live.md', content: 'x', to: 'bob' }) });
    assert.equal(pub.status, 201);
    const created = (await pub.json()) as any;
    const published = await open.next();
    assert.equal(published.event, 'published');
    assert.equal(published.data.artifact.id, created.artifact.id);
    assert.equal(published.data.seq, 1);

    await fetch(`${hub.url}/v1/artifacts/${created.artifact.id}/ack`, {
      method: 'POST',
      headers: { ...headers, 'x-baton-user': 'bob' },
      body: '{}',
    });
    assert.equal((await open.next()).event, 'acked');

    const shared = await fetch(`${hub.url}/v1/artifacts/${created.artifact.id}/share`, { method: 'POST', headers, body: '{}' });
    assert.equal(shared.status, 200);
    assert.equal((await open.next()).event, 'shared');

    await fetch(`${hub.url}/v1/artifacts/${created.artifact.id}/share`, { method: 'DELETE', headers });
    assert.equal((await open.next()).event, 'unshared');

    await fetch(`${hub.url}/v1/artifacts/${created.artifact.id}`, { method: 'DELETE', headers });
    assert.equal((await open.next()).event, 'deleted');
  } finally {
    open?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('closing the stream does not leave listeners behind', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-events-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"cleanup"}' })).json()) as any;
    const base = hub.store.listenerCount('event');
    for (let i = 0; i < 5; i++) {
      const res = await fetch(hub.url + '/v1/events', { headers: { authorization: `Bearer ${made.token}` } });
      const r = reader(res.body!);
      await r.next();
      r.close();
    }
    // The aborted requests unwind their handlers; a leak would hang here until the timeout.
    await until(() => hub.store.listenerCount('event') === base);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});
