import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

async function call(base: string, token: string, method: string, p: string, json?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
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

test('writes are rate limited per space, and reads are not', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-rate-test-'));
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 5 });
  try {
    const made = (await call(hub.url, '', 'POST', '/v1/spaces', { name: 'limited' })).body;
    const token = made.token as string;
    for (let i = 0; i < 5; i++) {
      assert.equal((await call(hub.url, token, 'POST', '/v1/artifacts', { name: `f${i}.txt`, content: 'x' })).status, 201);
    }
    const limited = await call(hub.url, token, 'POST', '/v1/artifacts', { name: 'f5.txt', content: 'x' });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, 'rate_limited');
    assert.equal((await call(hub.url, token, 'GET', '/v1/artifacts')).status, 200);
    // A different space has its own budget.
    const other = (await call(hub.url, '', 'POST', '/v1/spaces', { name: 'other' })).body.token as string;
    assert.equal((await call(hub.url, other, 'POST', '/v1/artifacts', { name: 'a.txt', content: 'x' })).status, 201);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a read-only invite reads and downloads but cannot write, ack or share', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-readonly-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const made = (await call(hub.url, '', 'POST', '/v1/spaces', { name: 'shared' })).body;
    const write = made.token as string;
    const read = made.read_token as string;
    assert.match(made.read_invite_url, /#t=br_/);
    const pub = await call(hub.url, write, 'POST', '/v1/artifacts', { name: 'doc.md', content: '# doc', to: 'someone' });
    assert.equal(pub.status, 201);
    const id = pub.body.artifact.id as string;

    const space = await call(hub.url, read, 'GET', '/v1/space');
    assert.equal(space.status, 200);
    assert.equal(space.body.role, 'read');
    assert.equal((await call(hub.url, read, 'GET', `/v1/artifacts/${id}/raw`)).status, 200);
    assert.equal((await call(hub.url, read, 'GET', '/v1/inbox')).status, 200);

    for (const [method, p, json] of [
      ['POST', '/v1/artifacts', { name: 'nope.md', content: 'x' }],
      ['POST', `/v1/artifacts/${id}/ack`, {}],
      ['POST', `/v1/artifacts/${id}/share`, {}],
      ['DELETE', `/v1/artifacts/${id}`, undefined],
    ] as const) {
      const res = await call(hub.url, read, method, p, json);
      assert.equal(res.status, 403, `${method} ${p}`);
      assert.equal(res.body.error.code, 'read_only');
    }
    assert.equal((await call(hub.url, read, 'GET', '/v1/artifacts')).body.artifacts.length, 1);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a token in the query string works for reads and never authorises a write', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-query-token-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const made = (await call(hub.url, '', 'POST', '/v1/spaces', { name: 'query' })).body;
    const token = made.token as string;
    const pub = await call(hub.url, token, 'POST', '/v1/artifacts', { name: 'q.md', content: 'x' });
    const id = pub.body.artifact.id as string;

    const read = await fetch(`${hub.url}/v1/artifacts?token=${token}`);
    assert.equal(read.status, 200);
    assert.equal(((await read.json()) as any).artifacts.length, 1);

    const del = await fetch(`${hub.url}/v1/artifacts/${id}?token=${token}`, { method: 'DELETE' });
    assert.equal(del.status, 401);
    const post = await fetch(`${hub.url}/v1/artifacts/${id}/ack?token=${token}`, { method: 'POST' });
    assert.equal(post.status, 401);
    assert.equal((await call(hub.url, token, 'GET', '/v1/artifacts')).body.artifacts.length, 1, 'the artifact is untouched');
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});
