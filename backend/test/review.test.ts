import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';
import type { RunningHub } from '../src/server.js';
import { Store } from '../src/store.js';

/**
 * Behaviours pinned down by the 2026-12-03 security and correctness review:
 * handoff semantics, what a public share reveals, bounded metadata, and the
 * blob-deletion race in its publish-then-delete ordering.
 */

/** Resolve once `check()` holds, re-checking on each turn of the event loop (no sleeps). */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

interface Who {
  user: string;
  agent: string;
  machine: string;
}
const alice: Who = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const bob: Who = { user: 'bob', agent: 'codex', machine: 'b1' };
const dave: Who = { user: 'dave', agent: 'cursor', machine: 'd1' };

interface Ctx {
  base: string;
  token: string;
  readToken: string;
  hub: RunningHub;
  call: (method: string, p: string, who?: Who, json?: unknown, token?: string) => Promise<{ status: number; body: any; headers: Headers }>;
}

async function withHub(fn: (c: Ctx) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-review-test-'));
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"review"}' })).json()) as any;
    const call = async (method: string, p: string, who?: Who, json?: unknown, token?: string) => {
      const headers: Record<string, string> = { authorization: `Bearer ${token ?? made.token}` };
      if (who) {
        headers['x-baton-user'] = who.user;
        headers['x-baton-agent'] = who.agent;
        headers['x-baton-machine'] = who.machine;
      }
      if (json !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(hub.url + p, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      return { status: res.status, body, headers: res.headers };
    };
    await fn({ base: hub.url, token: made.token, readToken: made.read_token, hub, call });
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('handoffs: an acknowledged handoff is re-delivered by the next identical publish', async () => {
  await withHub(async ({ call }) => {
    const first = await call('POST', '/v1/artifacts', alice, { name: 'plan.md', content: 'v1', to: 'bob' });
    assert.equal(first.body.artifact.version, 1);
    assert.equal(first.body.unchanged, false);
    await call('POST', `/v1/artifacts/${first.body.artifact.id}/ack`, bob, { note: 'done' });
    assert.equal((await call('GET', '/v1/inbox', bob)).body.total, 0);

    // The agent retries the same publish: that must reach bob again, not be swallowed.
    const again = await call('POST', '/v1/artifacts', alice, { name: 'plan.md', content: 'v1', to: 'bob' });
    assert.equal(again.status, 201);
    assert.equal(again.body.unchanged, false);
    assert.equal(again.body.artifact.version, 2);
    const inbox = await call('GET', '/v1/inbox', bob);
    assert.equal(inbox.body.total, 1);
    assert.equal(inbox.body.artifacts[0].version, 2);

    // A genuine retry (nobody has picked it up yet) is still idempotent.
    const retry = await call('POST', '/v1/artifacts', alice, { name: 'plan.md', content: 'v1', to: 'bob' });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.unchanged, true);
  });
});

test('handoffs: a new version without "to" keeps the open handoff; a new addressee replaces it', async () => {
  await withHub(async ({ call }) => {
    const v1 = await call('POST', '/v1/artifacts', alice, { name: 'spec.md', content: 'v1', to: 'bob' });
    assert.equal(v1.body.artifact.to, 'bob');

    // A typo fix by the author, no addressee given: bob should still get it.
    const v2 = await call('POST', '/v1/artifacts', alice, { name: 'spec.md', content: 'v2 fixed' });
    assert.equal(v2.status, 201);
    assert.equal(v2.body.artifact.version, 2);
    assert.equal(v2.body.artifact.to, 'bob', 'the open handoff carries to the new version');
    assert.equal((await call('GET', '/v1/inbox', bob)).body.total, 1);

    // Re-addressing to dave moves the handoff.
    const v3 = await call('POST', '/v1/artifacts', alice, { name: 'spec.md', content: 'v3', to: 'dave' });
    assert.equal(v3.body.artifact.to, 'dave');
    assert.equal((await call('GET', '/v1/inbox', bob)).body.total, 0);
    assert.equal((await call('GET', '/v1/inbox', dave)).body.total, 1);

    // A different parent is a different artifact lineage, not a retry.
    const v4 = await call('POST', '/v1/artifacts', alice, { name: 'spec.md', content: 'v3', to: 'dave', parent: v1.body.artifact.id });
    assert.equal(v4.status, 201);
    assert.equal(v4.body.artifact.version, 4);
  });
});

test('acknowledgements are capped per version', async () => {
  await withHub(async ({ call }) => {
    const pub = await call('POST', '/v1/artifacts', alice, { name: 'crowd.md', content: 'x' });
    const id = pub.body.artifact.id as string;
    for (let i = 0; i < 50; i++) {
      const res = await call('POST', `/v1/artifacts/${id}/ack`, { user: `u${i}`, agent: 'agent', machine: 'm' }, {});
      assert.equal(res.status, 200);
    }
    const overflow = await call('POST', `/v1/artifacts/${id}/ack`, dave, {});
    assert.equal(overflow.status, 409);
    assert.equal(overflow.body.error.code, 'too_many_acks');
  });
});

test('a public share reveals the artifact and its author, never the addressee or acknowledgements', async () => {
  await withHub(async ({ call }) => {
    const pub = await call('POST', '/v1/artifacts', alice, { name: 'notes/shared.md', content: 'hello', to: 'bob', message: 'for bob' });
    const id = pub.body.artifact.id as string;
    await call('POST', `/v1/artifacts/${id}/ack`, bob, { note: 'private reply' });
    const shared = await call('POST', `/v1/artifacts/${id}/share`, alice, {});
    const share = shared.body.share as string;
    const res = await call('GET', `/v1/shared/${share}?content=1`, undefined, undefined, '');
    // An empty token is irrelevant here: the route is public by design.
    assert.equal(res.status, 200);
    const a = res.body.artifact;
    assert.equal(a.name, 'notes/shared.md');
    assert.equal(a.content, 'hello');
    assert.deepEqual(a.author, alice);
    for (const key of ['acks', 'ack_count', 'to', 'parent', 'share', 'id', 'seq', 'space', 'preview']) {
      assert.ok(!(key in a), `share payload must not expose "${key}"`);
    }
  });
});

test('listings stay compact: counts instead of acknowledgement contents, no previews', async () => {
  await withHub(async ({ call }) => {
    const pub = await call('POST', '/v1/artifacts', alice, { name: 'big.md', content: 'word '.repeat(500), to: 'bob' });
    await call('POST', `/v1/artifacts/${pub.body.artifact.id}/ack`, bob, { note: 'x'.repeat(900) });
    const check = async (p: string, who: Who, expected: number): Promise<void> => {
      const res = await call('GET', p, who);
      const item = (res.body.artifacts ?? res.body.versions)[0];
      assert.ok(item, `${p} returned no item: ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.equal(item.ack_count, expected, p);
      assert.ok(!('acks' in item), `${p} must not include acknowledgement contents`);
      assert.ok(!('preview' in item), `${p} must not include the content preview`);
    };
    await check('/v1/artifacts', alice, 1);
    await check('/v1/history?name=big.md', alice, 1);
    await call('POST', '/v1/artifacts', alice, { name: 'open.md', content: 'x', to: 'dave' });
    await check('/v1/inbox', dave, 0);
    // The single-artifact response still carries them.
    const one = await call('GET', `/v1/artifacts/${pub.body.artifact.id}`, bob);
    assert.equal(one.body.artifact.acks.length, 1);
    assert.equal(one.body.artifact.acks[0].note.length, 900);
  });
});

test('content truncation never splits a character', async () => {
  await withHub(async ({ call }) => {
    const pub = await call('POST', '/v1/artifacts', alice, { name: 'euro.txt', content: '€€€€' });
    const id = pub.body.artifact.id as string;
    const res = await call('GET', `/v1/artifacts/${id}?content=1&max_bytes=4`, alice);
    assert.equal(res.body.artifact.content, '€');
    assert.equal(res.body.artifact.truncated, true);
    assert.ok(!res.body.artifact.content.includes('�'));
  });
});

test('a read-only token cannot create members just by reading', async () => {
  await withHub(async ({ call, readToken }) => {
    await call('POST', '/v1/artifacts', alice, { name: 'real.md', content: 'x' });
    const before = await call('GET', '/v1/space', alice);
    for (let i = 0; i < 3; i++) {
      await call('GET', '/v1/space', { user: `ghost${i}`, agent: 'fake', machine: 'nowhere' }, undefined, readToken);
    }
    const after = await call('GET', '/v1/space', alice);
    assert.equal(after.body.stats.users, before.body.stats.users);
    assert.ok(!after.body.members.some((m: any) => m.who.user.startsWith('ghost')));
  });
});

test('the inbox long-poll only wakes for handoffs addressed to the caller', { timeout: 120_000 }, async () => {
  await withHub(async ({ call, base, token, hub }) => {
    const controller = new AbortController();
    const listeners = hub.store.listenerCount('event');
    // An expired wait (the hub's cap is 30 s) answers with nothing and fails the asserts below:
    // only a publish for dave passes them. The test timeout is a hang guard.
    const waiting = fetch(`${base}/v1/inbox?wait=30`, {
      headers: { authorization: `Bearer ${token}`, 'x-baton-user': 'dave', 'x-baton-agent': 'cursor', 'x-baton-machine': 'd1' },
      signal: controller.signal,
    }).then((r) => r.json() as Promise<any>).catch(() => 'aborted');

    // The long-poll is waiting inside the hub: it holds one store listener.
    await until(() => hub.store.listenerCount('event') === listeners + 1);
    await call('POST', '/v1/artifacts', alice, { name: 'unrelated.md', content: 'nobody in particular' });
    // Nobody has handed dave anything yet, so the long-poll must still be waiting. A wake
    // drops its listener during the publish, before the publish is answered.
    assert.equal(hub.store.listenerCount('event'), listeners + 1);

    await call('POST', '/v1/artifacts', alice, { name: 'for-dave.md', content: 'yours', to: 'dave' });
    const got = await waiting;
    assert.notEqual(got, 'aborted');
    assert.equal(got.total, 1);
    assert.equal(got.artifacts[0].name, 'for-dave.md');
    controller.abort();
  });
});

test('the web UI refuses to be framed, and its CSP is intact', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-frames-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const res = await fetch(hub.url + '/');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.ok(res.headers.get('content-security-policy')!.includes("frame-ancestors 'none'"));
    await res.text();
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('blob deletion cannot race a publish of the same bytes (publish first, then delete)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-blob-race-test-'));
  const store = new Store(dir);
  await store.init();
  try {
    const spaceA = (await store.createSpace('a')).space.id;
    const spaceB = (await store.createSpace('b')).space.id;
    const bytes = Buffer.from('shared bytes between two spaces');
    const inA = await store.put(spaceA, { name: 'a.txt', data: bytes }, alice);

    // Hold space B's publish inside writeBlob, after it has reserved the blob.
    const impl = store as unknown as { writeBlob: (digest: string, data: Buffer) => Promise<void> };
    const original = impl.writeBlob.bind(store);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    impl.writeBlob = async (digest, data) => {
      entered();
      await gate;
      return original(digest, data);
    };

    const publishing = store.put(spaceB, { name: 'b.txt', data: bytes }, bob);
    await inside;
    // Space A deletes its only copy while B is mid-publish of the same bytes.
    await store.remove(spaceA, inA.artifact.id, alice);
    release();
    const result = await publishing;
    impl.writeBlob = original;

    const read = await store.readBlob(result.artifact);
    assert.deepEqual(read, bytes, 'space B must still be able to read what it published');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('logs are compacted on restart without losing versions, acknowledgements, shares or the sequence', async () => {
  const { stat, readFile } = await import('node:fs/promises');
  const { Store } = await import('../src/store.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-compact-test-'));
  const logFile = (space: string): string => path.join(dir, 'spaces', space, 'log.jsonl');
  try {
    let store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('compact')).space.id;
    const kept: string[] = [];
    for (let i = 0; i < 60; i++) {
      const { artifact } = await store.put(space, { name: `f/${i}.txt`, data: Buffer.from(`content ${i}`) }, alice);
      if (i % 3 === 0) kept.push(artifact.id);
    }
    // Enough deletes and acks that the log is mostly garbage.
    for (let i = 0; i < 60; i++) {
      if (i % 3 === 0) continue;
      const latest = store.list(space, { name: `f/${i}.txt` })[0]!;
      await store.remove(space, latest.id, alice);
    }
    const shared = await store.share(space, kept[0]!, );
    await store.ack(space, kept[0]!, bob, 'noted');
    const seqBefore = store.seq(space);
    const listBefore = store.list(space, { limit: 500 }).map((a) => `${a.id} v${a.version} ack${a.acks.length}`).sort();
    const sizeBefore = (await stat(logFile(space))).size;

    // A restart replays the log and compacts it.
    store = new Store(dir);
    await store.init();
    const sizeAfter = (await stat(logFile(space))).size;
    assert.ok(sizeAfter < sizeBefore / 2, `log should shrink a lot: ${sizeBefore} -> ${sizeAfter}`);
    assert.equal(store.seq(space), seqBefore, 'the sequence counter survives a rewrite');
    const listAfter = store.list(space, { limit: 500 }).map((a) => `${a.id} v${a.version} ack${a.acks.length}`).sort();
    assert.deepEqual(listAfter, listBefore, 'live versions and acknowledgement counts are unchanged');
    assert.equal(store.get(space, kept[0]!).acks[0]!.note, 'noted');
    assert.deepEqual(store.getShared(shared.share).id, kept[0]!, 'share links survive a rewrite');
    const log = await readFile(logFile(space), 'utf8');
    assert.ok(log.trimEnd().split('\n').length <= 21 + 1, 'one record per live version plus the sequence');

    // A second restart is a no-op (already compact) and still consistent.
    store.removeAllListeners();
    store = new Store(dir);
    await store.init();
    assert.equal(store.seq(space), seqBefore);
    assert.equal(store.list(space, { limit: 500 }).length, listBefore.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('handoffs: a broadcast update keeps everyone who has not picked it up, and an empty "to" drops it', async () => {
  await withHub(async ({ call }) => {
    const v1 = await call('POST', '/v1/artifacts', alice, { name: 'broadcast.md', content: 'v1', to: '*' });
    await call('POST', `/v1/artifacts/${v1.body.artifact.id}/ack`, bob, {});
    // bob is done; carol is not. An update without "to" must still reach carol.
    const v2 = await call('POST', '/v1/artifacts', alice, { name: 'broadcast.md', content: 'v2' });
    assert.equal(v2.body.artifact.to, '*');
    assert.equal((await call('GET', '/v1/inbox', { user: 'carol', agent: 'cursor', machine: 'c' })).body.total, 1);

    // An explicit empty "to" means "no handoff this time".
    const v3 = await call('POST', '/v1/artifacts', alice, { name: 'broadcast.md', content: 'v3', to: '' });
    assert.equal(v3.status, 201);
    assert.ok(!v3.body.artifact.to);
    assert.equal((await call('GET', '/v1/inbox', { user: 'carol', agent: 'cursor', machine: 'c' })).body.total, 0);

    // With no addressee left, a later update stays unaddressed.
    const v4 = await call('POST', '/v1/artifacts', alice, { name: 'broadcast.md', content: 'v4' });
    assert.ok(!v4.body.artifact.to);
  });
});

test('version numbers never repeat, even after deletes and a compacted restart', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-versions-test-'));
  try {
    let store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('versions')).space.id;
    const put = (s: Store, content: string) => s.put(space, { name: 'doc.md', data: Buffer.from(content) }, alice);
    // Enough deleted records that the next restart compacts the log.
    const churn = async (s: Store): Promise<void> => {
      for (let i = 0; i < 50; i++) {
        const { artifact } = await s.put(space, { name: 'junk.txt', data: Buffer.from(`junk ${i} ${Math.random()}`) }, alice);
        await s.remove(space, artifact.id, alice);
      }
    };

    const v1 = await put(store, 'one');
    await put(store, 'two');
    await put(store, 'three');
    await store.remove(space, v1.artifact.id, alice);
    await churn(store);

    store = new Store(dir);
    await store.init();
    const v4 = await put(store, 'four');
    assert.equal(v4.artifact.version, 4, 'a deleted v1 must not make the next version reuse number 3');
    assert.deepEqual(store.history(space, 'doc.md').map((a) => a.version), [4, 3, 2]);

    // Delete the highest version, compact again: its number is still never reused.
    await store.remove(space, v4.artifact.id, alice);
    await churn(store);
    store = new Store(dir);
    await store.init();
    const v5 = await put(store, 'five');
    assert.equal(v5.artifact.version, 5);
    // A name with no live versions left keeps counting too.
    const junk = await store.put(space, { name: 'junk.txt', data: Buffer.from('again') }, alice);
    assert.equal(junk.artifact.version, 101);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('old versions of a name are pruned past the retention limit, and numbers keep counting', async () => {
  const { Store } = await import('../src/store.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-retention-test-'));
  try {
    const store = new Store(dir, { ...(await import('../src/store.js')).DEFAULT_LIMITS, versionsPerName: 10 });
    await store.init();
    const space = (await store.createSpace('retention')).space.id;
    const results = [];
    for (let i = 0; i < 15; i++) {
      results.push(await store.put(space, { name: 'chatty.md', data: Buffer.from(`round ${i}`) }, alice));
    }
    const history = store.history(space, 'chatty.md');
    assert.equal(history.length, 10, 'only the newest ten versions stay');
    assert.deepEqual(history.map((a) => a.version), [15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
    assert.equal(results[14]!.artifact.version, 15);
    assert.throws(() => store.resolve(space, 'chatty.md', 1), /No artifact named/);
    const stats = store.stats(space);
    assert.equal(stats.versions, 10);
    assert.equal(stats.bytes, history.reduce((n, a) => n + a.size, 0), 'pruned bytes are freed');
    // The pruned versions' blobs are gone too, and the remaining ones are readable.
    for (const a of history) assert.deepEqual(await store.readBlob(a), Buffer.from(`round ${a.version - 1}`));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
