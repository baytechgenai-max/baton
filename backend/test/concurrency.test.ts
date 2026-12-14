import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

async function call(base: string, token: string, method: string, p: string, json?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function withHub(fn: (base: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-concurrency-test-'));
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
  try {
    await fn(hub.url);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('simultaneous publishes to one name get distinct, gapless versions', async () => {
  await withHub(async (base) => {
    const token = (await call(base, '', 'POST', '/v1/spaces', { name: 'race' })).body.token as string;
    const N = 40;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) => call(base, token, 'POST', '/v1/artifacts', { name: 'shared/plan.md', content: `draft ${i}` })),
    );
    assert.ok(results.every((r) => r.status === 201));
    const versions = results.map((r) => r.body.artifact.version as number).sort((a, b) => a - b);
    assert.deepEqual(versions, Array.from({ length: N }, (_, i) => i + 1));
    const seqs = new Set(results.map((r) => r.body.artifact.seq as number));
    assert.equal(seqs.size, N, 'every publish gets its own sequence number');
    const history = await call(base, token, 'GET', '/v1/history?name=' + encodeURIComponent('shared/plan.md'));
    assert.equal(history.body.versions.length, N);
  });
});

test('deleting in one space never removes content another space is publishing', async () => {
  await withHub(async (base) => {
    const a = (await call(base, '', 'POST', '/v1/spaces', { name: 'space a' })).body.token as string;
    const b = (await call(base, '', 'POST', '/v1/spaces', { name: 'space b' })).body.token as string;
    const kept: string[] = [];
    for (let i = 0; i < 120; i++) {
      // Identical bytes in both spaces share one content-addressed blob.
      const content = `identical content, round ${i}`;
      const first = await call(base, a, 'POST', '/v1/artifacts', { name: `a/${i}.txt`, content });
      assert.equal(first.status, 201);
      // Space A deletes its copy at the same moment space B publishes the same bytes.
      const [del, pub] = await Promise.all([
        call(base, a, 'DELETE', `/v1/artifacts/${first.body.artifact.id}`),
        call(base, b, 'POST', '/v1/artifacts', { name: `b/${i}.txt`, content }),
      ]);
      assert.equal(del.status, 200);
      assert.equal(pub.status, 201);
      kept.push(pub.body.artifact.id);
    }
    let missing = 0;
    for (const id of kept) {
      const res = await fetch(`${base}/v1/artifacts/${id}/raw`, { headers: { authorization: `Bearer ${b}` } });
      if (res.status !== 200) missing++;
      await res.arrayBuffer();
    }
    assert.equal(missing, 0, `${missing} of ${kept.length} artifacts in space B lost their content`);
  });
});
