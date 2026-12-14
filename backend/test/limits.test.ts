import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

interface Reply {
  status: number;
  body: any;
}

async function req(
  base: string,
  method: string,
  p: string,
  opts: { token?: string; headers?: Record<string, string>; json?: unknown } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: opts.json === undefined ? undefined : JSON.stringify(opts.json) });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'baton-limits-test-'));
}

test('a locked hub only creates spaces for the admin token', async () => {
  const dir = await tempDir();
  const hub = await startHub({ dataDir: dir, port: 0, adminToken: 'correct-horse-battery' });
  try {
    const info = await req(hub.url, 'GET', '/v1/hub');
    assert.equal(info.body.open_signup, false);

    const none = await req(hub.url, 'POST', '/v1/spaces', { json: { name: 'x' } });
    assert.equal(none.status, 403);
    assert.equal(none.body.error.code, 'signup_closed');

    const wrong = await req(hub.url, 'POST', '/v1/spaces', { token: 'correct-horse-batterx', json: { name: 'x' } });
    assert.equal(wrong.status, 403);

    const right = await req(hub.url, 'POST', '/v1/spaces', { token: 'correct-horse-battery', json: { name: 'x' } });
    assert.equal(right.status, 201);

    // The admin token is not a space token.
    assert.equal((await req(hub.url, 'GET', '/v1/artifacts', { token: 'correct-horse-battery' })).status, 401);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('artifact size limit and space quota are enforced, and deleting frees space', async () => {
  const dir = await tempDir();
  const hub = await startHub({ dataDir: dir, port: 0, limits: { maxArtifactBytes: 1000, maxSpaceBytes: 1500 } });
  try {
    const token = (await req(hub.url, 'POST', '/v1/spaces', { json: { name: 'small' } })).body.token as string;
    const put = (name: string, content: string): Promise<Reply> => req(hub.url, 'POST', '/v1/artifacts', { token, json: { name, content } });

    const a = await put('a.txt', 'x'.repeat(800));
    assert.equal(a.status, 201);

    const tooLarge = await put('c.txt', 'z'.repeat(2000));
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.body.error.code, 'too_large');

    const full = await put('b.txt', 'y'.repeat(800));
    assert.equal(full.status, 507);
    assert.equal(full.body.error.code, 'quota');

    assert.equal((await req(hub.url, 'DELETE', `/v1/artifacts/${a.body.artifact.id}`, { token })).status, 200);
    assert.equal((await put('b.txt', 'y'.repeat(800))).status, 201);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a torn log record from a crash is skipped on restart', async () => {
  const dir = await tempDir();
  let hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const made = (await req(hub.url, 'POST', '/v1/spaces', { json: { name: 'crashy' } })).body;
    const token = made.token as string;
    assert.equal((await req(hub.url, 'POST', '/v1/artifacts', { token, json: { name: 'one.txt', content: 'one' } })).status, 201);
    await hub.close();

    // Simulate a crash in the middle of an append: a partial record with no newline.
    await appendFile(path.join(dir, 'spaces', made.space.id, 'log.jsonl'), '{"t":"put","a":{"id":');

    hub = await startHub({ dataDir: dir, port: 0 });
    const list = await req(hub.url, 'GET', '/v1/artifacts', { token });
    assert.equal(list.status, 200);
    assert.equal(list.body.artifacts.length, 1);
    assert.equal((await req(hub.url, 'POST', '/v1/artifacts', { token, json: { name: 'two.txt', content: 'two' } })).status, 201);
    await hub.close();

    // The record written after the torn one must survive another restart.
    hub = await startHub({ dataDir: dir, port: 0 });
    const again = await req(hub.url, 'GET', '/v1/artifacts', { token });
    assert.deepEqual(again.body.artifacts.map((a: any) => a.name).sort(), ['one.txt', 'two.txt']);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('identity labels: non-ASCII names survive, separators are neutralised', async () => {
  const dir = await tempDir();
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const token = (await req(hub.url, 'POST', '/v1/spaces', { json: { name: 'ids' } })).body.token as string;
    const res = await req(hub.url, 'POST', '/v1/artifacts', {
      token,
      headers: {
        'x-baton-user': encodeURIComponent('张伟'),
        'x-baton-agent': encodeURIComponent('claude/code'),
        'x-baton-machine': encodeURIComponent('box@home,lab'),
      },
      json: { name: 'hello.txt', content: 'hi' },
    });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.artifact.author, { user: '张伟', agent: 'claude-code', machine: 'box-home-lab' });

    const anon = await req(hub.url, 'POST', '/v1/artifacts', { token, json: { name: 'anon.txt', content: 'hi' } });
    assert.deepEqual(anon.body.artifact.author, { user: 'anonymous', agent: 'unknown', machine: 'unknown' });
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});
