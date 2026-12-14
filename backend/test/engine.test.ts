import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ArtifactEvent, ArtifactFull } from 'baton-protocol';
import { startHub } from '../src/server.js';
import { Store, StoreError, replaceFile } from '../src/store.js';

/**
 * Engine-stream regressions (2026-12-11): blob writes moved ahead of the per-space
 * queue, Windows-tolerant renames, and live events in the protocol's artifact shape.
 */

const alice = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const bob = { user: 'bob', agent: 'codex', machine: 'b1' };

async function tempDir(tag: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `baton-engine-${tag}-`));
}

/** Every file under the blob store: [blobs, leftover temporaries]. */
async function blobFiles(dir: string): Promise<{ blobs: string[]; tmp: string[] }> {
  const root = path.join(dir, 'blobs');
  const out = { blobs: [] as string[], tmp: [] as string[] };
  let shards: string[] = [];
  try {
    shards = await readdir(root);
  } catch {
    return out;
  }
  for (const shard of shards) {
    for (const name of await readdir(path.join(root, shard))) {
      (name.endsWith('.tmp') ? out.tmp : out.blobs).push(name);
    }
  }
  return out;
}

test('concurrent publishes to one name still get contiguous versions, and replay reproduces them', async () => {
  const dir = await tempDir('versions');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('v')).space.id;
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => store.put(space, { name: 'notes/live.md', data: Buffer.from(`# take ${i}\n`) }, alice)),
    );
    const versions = results.map((r) => r.artifact.version).sort((x, y) => x - y);
    assert.deepEqual(versions, Array.from({ length: 60 }, (_, i) => i + 1));
    // Version order follows the space sequence: the queue, not blob I/O, decides it.
    const bySeq = [...results].sort((x, y) => x.artifact.seq - y.artifact.seq).map((r) => r.artifact.version);
    assert.deepEqual(bySeq, versions);
    const before = { seq: store.seq(space), stats: store.stats(space), history: store.history(space, 'notes/live.md').map((a) => a.id) };

    const again = new Store(dir);
    await again.init();
    assert.deepEqual(
      { seq: again.seq(space), stats: again.stats(space), history: again.history(space, 'notes/live.md').map((a) => a.id) },
      before,
      'derived counters survive a restart',
    );
    const next = await again.put(space, { name: 'notes/live.md', data: Buffer.from('# after restart\n') }, alice);
    assert.equal(next.artifact.version, 61, 'no version number is reused after replay');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a publish refused inside the queue removes the bytes it wrote ahead of time', async () => {
  const dir = await tempDir('quota');
  try {
    const store = new Store(dir, { maxArtifactBytes: 1000, maxSpaceBytes: 100, maxSpaces: 10, versionsPerName: 100 });
    await store.init();
    const space = (await store.createSpace('q')).space.id;
    // Both pass the fast pre-check (the space is empty); only one fits.
    const outcomes = await Promise.allSettled([
      store.put(space, { name: 'a.txt', data: Buffer.alloc(60, 'a') }, alice),
      store.put(space, { name: 'b.txt', data: Buffer.alloc(60, 'b') }, alice),
    ]);
    const ok = outcomes.filter((o) => o.status === 'fulfilled');
    const refused = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(ok.length, 1);
    assert.equal(refused.length, 1);
    assert.ok(refused[0]!.reason instanceof StoreError && refused[0]!.reason.code === 'quota');
    const files = await blobFiles(dir);
    assert.equal(files.blobs.length, 1, 'the refused publish leaves no orphan blob');
    assert.deepEqual(files.tmp, [], 'and no temporary file');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an identical retry on a full space is still "unchanged", and a new one is refused before touching disk', async () => {
  const dir = await tempDir('full');
  try {
    const store = new Store(dir, { maxArtifactBytes: 1000, maxSpaceBytes: 100, maxSpaces: 10, versionsPerName: 100 });
    await store.init();
    const space = (await store.createSpace('f')).space.id;
    const first = await store.put(space, { name: 'a.txt', data: Buffer.alloc(60, 'a'), tags: ['x'] }, alice);
    const retry = await store.put(space, { name: 'a.txt', data: Buffer.alloc(60, 'a'), tags: ['x'] }, alice);
    assert.equal(retry.unchanged, true);
    assert.equal(retry.artifact.id, first.artifact.id);
    await assert.rejects(store.put(space, { name: 'b.txt', data: Buffer.alloc(60, 'b') }, alice), (err: unknown) => err instanceof StoreError && err.code === 'quota');
    assert.equal((await blobFiles(dir)).blobs.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('two spaces publishing the same bytes at once share one blob with no leftovers', async () => {
  const dir = await tempDir('shared');
  try {
    const store = new Store(dir);
    await store.init();
    const a = (await store.createSpace('a')).space.id;
    const b = (await store.createSpace('b')).space.id;
    const bytes = Buffer.from('identical bytes from two machines\n');
    const [inA, inB] = await Promise.all([
      store.put(a, { name: 'x.txt', data: bytes }, alice),
      store.put(b, { name: 'y.txt', data: bytes }, bob),
    ]);
    assert.deepEqual(await blobFiles(dir), { blobs: [inA.artifact.sha256], tmp: [] });
    await store.remove(a, inA.artifact.id, alice);
    assert.deepEqual(await store.readBlob(inB.artifact), bytes, 'the other space still holds a reference');
    await store.remove(b, inB.artifact.id, bob);
    assert.deepEqual((await blobFiles(dir)).blobs, [], 'the last reference removes it');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publishing recovers when the blob directory is removed under a running hub', async () => {
  const dir = await tempDir('rmblobs');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('r')).space.id;
    const first = await store.put(space, { name: 'first.txt', data: Buffer.from('first\n') }, alice);
    await rm(path.join(dir, 'blobs'), { recursive: true, force: true });
    // Content whose blob lands in the same (cached) shard directory as the first one.
    let n = 0;
    while (createHash('sha256').update(`same shard ${n}\n`).digest('hex').slice(0, 2) !== first.artifact.sha256.slice(0, 2)) n++;
    const same = await store.put(space, { name: 'same.txt', data: Buffer.from(`same shard ${n}\n`) }, alice);
    assert.deepEqual(await store.readBlob(same.artifact), Buffer.from(`same shard ${n}\n`));
    for (let i = 0; i < 5; i++) {
      const res = await store.put(space, { name: `n${i}.txt`, data: Buffer.from(`after cleanup ${i}\n`) }, alice);
      assert.deepEqual(await store.readBlob(res.artifact), Buffer.from(`after cleanup ${i}\n`));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replaceFile retries transient Windows lock errors only on Windows', async () => {
  const fail = (code: string) => Object.assign(new Error(code), { code });
  let calls = 0;
  const locked = async () => {
    if (++calls <= 2) throw fail('EBUSY');
  };
  // The backoff waits are recorded, not slept (they add up to almost 2 s).
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  await replaceFile('from', 'to', locked, 'win32', sleep);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);
  calls = 0;
  await assert.rejects(replaceFile('from', 'to', locked, 'darwin', sleep), /EBUSY/);
  assert.equal(calls, 1);
  calls = 0;
  const always = async () => {
    calls++;
    throw fail('EACCES');
  };
  waits.length = 0;
  await assert.rejects(replaceFile('from', 'to', always, 'win32', sleep), /EACCES/);
  assert.equal(calls, 9, 'gives up after a bounded number of attempts');
  assert.deepEqual(waits, [10, 20, 40, 80, 160, 320, 640, 640], 'exponential backoff, capped');
});

test('a space log rewritten with CRLF line endings (copied through Windows tooling) replays the same', async () => {
  const dir = await tempDir('crlf');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('w')).space.id;
    const a = await store.put(space, { name: 'plan.md', data: Buffer.from('# one\r\n'), to: 'bob' }, alice);
    await store.put(space, { name: 'plan.md', data: Buffer.from('# two\n') }, alice);
    await store.ack(space, a.artifact.id, bob, 'seen');
    const before = { seq: store.seq(space), stats: store.stats(space), inbox: store.inbox(space, bob).map((x) => x.id) };

    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    await writeFile(log, (await readFile(log, 'utf8')).replace(/\n/g, '\r\n'));
    const again = new Store(dir);
    await again.init();
    assert.deepEqual({ seq: again.seq(space), stats: again.stats(space), inbox: again.inbox(space, bob).map((x) => x.id) }, before);
    const next = await again.put(space, { name: 'plan.md', data: Buffer.from('# three\n') }, alice);
    assert.equal(next.artifact.version, 3);
    const third = new Store(dir);
    await third.init();
    assert.equal(third.resolve(space, 'plan.md').id, next.artifact.id, 'appends after a CRLF log still replay');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('live events carry the protocol artifact shape, including ack_count', async () => {
  const dir = await tempDir('events');
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
  const controller = new AbortController();
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"e"}' })).json()) as any;
    const headers = (who: typeof alice) => ({
      authorization: `Bearer ${made.token}`,
      'content-type': 'application/json',
      'x-baton-user': who.user,
      'x-baton-agent': who.agent,
      'x-baton-machine': who.machine,
    });
    const res = await fetch(hub.url + '/v1/events', { headers: headers(alice), signal: controller.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const next = async (): Promise<{ event: string; data: any }> => {
      for (;;) {
        const cut = buffer.indexOf('\n\n');
        if (cut >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
          const data = /^data: (.*)$/m.exec(block)?.[1] ?? 'null';
          return { event, data: JSON.parse(data) };
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += decoder.decode(value, { stream: true });
      }
    };
    assert.equal((await next()).event, 'hello');

    const pub = (await (await fetch(hub.url + '/v1/artifacts', { method: 'POST', headers: headers(alice), body: JSON.stringify({ name: 'h.md', content: '# h', to: 'bob' }) })).json()) as any;
    const published = await next();
    assert.equal(published.event, 'published');
    const p = published.data as ArtifactEvent;
    assert.equal(p.type, 'published');
    assert.equal(p.artifact.id, pub.artifact.id);
    assert.equal(p.artifact.ack_count, 0);
    assert.deepEqual(p.artifact.acks, []);

    await fetch(hub.url + `/v1/artifacts/${pub.artifact.id}/ack`, { method: 'POST', headers: headers(bob), body: '{"note":"on it"}' });
    const acked = await next();
    assert.equal(acked.event, 'acked');
    const a: ArtifactFull = acked.data.artifact;
    assert.equal(a.ack_count, 1, 'watchers see the pickup count without a second request');
    assert.equal(a.acks[0]!.note, 'on it');
  } finally {
    controller.abort();
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});
