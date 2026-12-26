import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from '../src/server.js';
import type { RunningHub } from '../src/server.js';

let dir = '';
let hub: RunningHub;
let token = '';
let readToken = '';

/** Resolve once `check()` holds, re-checking on each turn of the event loop (no sleeps). */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

interface Who {
  user: string;
  agent: string;
  machine: string;
}

const alice: Who = { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' };
const bob: Who = { user: 'bob', agent: 'codex', machine: 'bob-linux' };

interface Reply {
  status: number;
  body: any;
  headers: Headers;
  text: string;
}

async function api(method: string, p: string, opts: { token?: string; who?: Who; json?: unknown } = {}): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.who) {
    headers['x-baton-user'] = opts.who.user;
    headers['x-baton-agent'] = opts.who.agent;
    headers['x-baton-machine'] = opts.who.machine;
  }
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(hub.url + p, {
    method,
    headers,
    body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: res.status, body, headers: res.headers, text };
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-hub-test-'));
  hub = await startHub({ dataDir: dir, port: 0 });
  const made = await api('POST', '/v1/spaces', { json: { name: 'test space' } });
  assert.equal(made.status, 201);
  token = made.body.token;
  readToken = made.body.read_token;
  assert.match(token, /^bt_/);
  assert.match(readToken, /^br_/);
  assert.ok(made.body.invite_url.includes('#t='));
});

after(async () => {
  await hub.close();
  await rm(dir, { recursive: true, force: true });
});

test('healthz and hub info', async () => {
  const h = await api('GET', '/healthz');
  assert.equal(h.status, 200);
  assert.equal(h.body.ok, true);
  const info = await api('GET', '/v1/hub');
  assert.equal(info.body.open_signup, true);
});

test('requests without a valid token are rejected', async () => {
  assert.equal((await api('GET', '/v1/artifacts')).status, 401);
  assert.equal((await api('GET', '/v1/artifacts', { token: 'bt_aaaaaaaaaa_' + '0'.repeat(48) })).status, 401);
});

test('publish, version, idempotent re-publish and resolve', async () => {
  const first = await api('POST', '/v1/artifacts', {
    token,
    who: alice,
    json: { name: 'plans/auth.md', content: '# Auth plan\n\nv1', tags: ['plan'], message: 'first draft' },
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.artifact.version, 1);
  assert.equal(first.body.artifact.kind, 'markdown');
  assert.deepEqual(first.body.artifact.author, alice);

  const again = await api('POST', '/v1/artifacts', {
    token,
    who: alice,
    json: { name: 'plans/auth.md', content: '# Auth plan\n\nv1', tags: ['plan'], message: 'first draft' },
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  assert.equal(again.body.artifact.id, first.body.artifact.id);

  const second = await api('POST', '/v1/artifacts', {
    token,
    who: bob,
    json: { name: 'plans/auth.md', content: '# Auth plan\n\nv2', parent: first.body.artifact.id },
  });
  assert.equal(second.status, 201);
  assert.equal(second.body.artifact.version, 2);

  const latest = await api('GET', '/v1/resolve?name=' + encodeURIComponent('plans/auth.md') + '&content=1', { token });
  assert.equal(latest.body.artifact.version, 2);
  assert.ok(latest.body.artifact.content.endsWith('v2'));

  const v1 = await api('GET', '/v1/resolve?name=' + encodeURIComponent('plans/auth.md') + '&version=1&content=1', { token });
  assert.ok(v1.body.artifact.content.endsWith('v1'));

  const history = await api('GET', '/v1/history?name=' + encodeURIComponent('plans/auth.md'), { token });
  assert.deepEqual(history.body.versions.map((v: any) => v.version), [2, 1]);

  const list = await api('GET', '/v1/artifacts?q=auth', { token });
  assert.equal(list.body.artifacts.length, 1);
  assert.equal(list.body.artifacts[0].version, 2);
});

test('validation errors are clear', async () => {
  const badName = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: '../etc/passwd', content: 'x' } });
  assert.equal(badName.status, 400);
  assert.equal(badName.body.error.code, 'bad_name');
  const empty = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'a.txt', content: '' } });
  assert.equal(empty.status, 400);
  const noContent = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'a.txt' } });
  assert.equal(noContent.status, 400);
  const badTags = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'a.txt', content: 'x', tags: ['Not OK!'] } });
  assert.equal(badTags.body.error.code, 'bad_tags');
  const badParent = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'a.txt', content: 'x', parent: 'art_missing' } });
  assert.equal(badParent.body.error.code, 'bad_parent');
});

test('read-only tokens can read but not write', async () => {
  const list = await api('GET', '/v1/artifacts', { token: readToken });
  assert.equal(list.status, 200);
  const write = await api('POST', '/v1/artifacts', { token: readToken, who: bob, json: { name: 'nope.txt', content: 'x' } });
  assert.equal(write.status, 403);
  assert.equal(write.body.error.code, 'read_only');
});

test('handoff: inbox addressing and ack', async () => {
  const sent = await api('POST', '/v1/artifacts', {
    token,
    who: alice,
    json: { name: 'handoff/review.diff', content: '--- a\n+++ b\n@@\n-x\n+y\n', to: 'bob', message: 'please review' },
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.artifact.kind, 'diff');
  const id = sent.body.artifact.id;

  const bobInbox = await api('GET', '/v1/inbox', { token, who: bob });
  assert.deepEqual(bobInbox.body.artifacts.map((a: any) => a.id), [id]);
  const aliceInbox = await api('GET', '/v1/inbox', { token, who: alice });
  assert.equal(aliceInbox.body.artifacts.length, 0);

  const ack = await api('POST', `/v1/artifacts/${id}/ack`, { token, who: bob, json: { note: 'on it' } });
  assert.equal(ack.status, 200);
  assert.equal(ack.body.artifact.acks.length, 1);
  assert.equal(ack.body.artifact.acks[0].note, 'on it');

  const after = await api('GET', '/v1/inbox', { token, who: bob });
  assert.equal(after.body.artifacts.length, 0);
});

test('inbox long-poll wakes up when something is published', { timeout: 120_000 }, async () => {
  const carol: Who = { user: 'carol', agent: 'cursor', machine: 'carol-pc' };
  const listeners = hub.store.listenerCount('event');
  // An expired wait (the hub's cap is 30 s) answers with nothing and fails the assert below:
  // only the publish passes it. The test timeout is a hang guard.
  const waiting = api('GET', '/v1/inbox?wait=30', { token, who: carol });
  await until(() => hub.store.listenerCount('event') === listeners + 1);
  await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'handoff/for-carol.md', content: 'hi carol', to: 'carol/cursor' } });
  const got = await waiting;
  assert.equal(got.body.artifacts.length, 1);
});

test('raw downloads never serve active HTML', async () => {
  const page = await api('POST', '/v1/artifacts', {
    token,
    who: alice,
    json: { name: 'demo/page.html', content: '<script>alert(1)</script>' },
  });
  assert.equal(page.body.artifact.kind, 'html');
  const raw = await api('GET', `/v1/artifacts/${page.body.artifact.id}/raw`, { token });
  assert.equal(raw.status, 200);
  assert.ok(raw.headers.get('content-type')!.startsWith('text/plain'));
  assert.ok(raw.headers.get('content-security-policy')!.includes('sandbox'));
  assert.equal(raw.text, '<script>alert(1)</script>');
});

test('binary artifacts round-trip through base64', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
  const put = await api('POST', '/v1/artifacts', {
    token,
    who: alice,
    json: { name: 'img/dot.png', content_base64: bytes.toString('base64') },
  });
  assert.equal(put.body.artifact.kind, 'image');
  assert.equal(put.body.artifact.text, false);
  const got = await api('GET', `/v1/artifacts/${put.body.artifact.id}?content=1&binary=1`, { token });
  assert.equal(got.body.artifact.content_base64, bytes.toString('base64'));
});

test('public share links work until revoked', async () => {
  const put = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'notes/public.md', content: 'hello world' } });
  const id = put.body.artifact.id;
  const shared = await api('POST', `/v1/artifacts/${id}/share`, { token, who: alice });
  assert.equal(shared.status, 200);
  assert.ok(shared.body.url.includes('/s/'));
  const pub = await api('GET', `/v1/shared/${shared.body.share}?content=1`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.artifact.content, 'hello world');
  assert.equal(pub.body.artifact.space, undefined);
  const revoked = await api('DELETE', `/v1/artifacts/${id}/share`, { token, who: alice });
  assert.equal(revoked.status, 200);
  assert.equal((await api('GET', `/v1/shared/${shared.body.share}`)).status, 404);
});

test('delete hides an artifact and falls back to the previous version', async () => {
  await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'tmp/x.txt', content: 'one' } });
  const two = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'tmp/x.txt', content: 'two' } });
  const del = await api('DELETE', `/v1/artifacts/${two.body.artifact.id}`, { token, who: alice });
  assert.equal(del.status, 200);
  const latest = await api('GET', '/v1/resolve?name=' + encodeURIComponent('tmp/x.txt') + '&content=1', { token });
  assert.equal(latest.body.artifact.content, 'one');
  assert.equal((await api('GET', `/v1/artifacts/${two.body.artifact.id}`, { token })).status, 404);
});

test('space overview lists members across users, agents and machines', async () => {
  const s = await api('GET', '/v1/space', { token, who: bob });
  assert.equal(s.status, 200);
  assert.equal(s.body.role, 'write');
  assert.ok(s.body.stats.users >= 2);
  assert.ok(s.body.stats.machines >= 2);
  assert.ok(s.body.members.some((m: any) => m.who.user === 'alice'));
});

test('list pages backwards through older artifacts with before_seq', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: `paging/${i}.md`, content: `page ${i}` } });
    assert.equal(r.status, 201);
  }
  const base = '/v1/artifacts?prefix=paging/&all_versions=1&limit=2';
  const p1 = await api('GET', base, { token });
  assert.equal(p1.status, 200);
  assert.deepEqual(p1.body.artifacts.map((a: any) => a.name), ['paging/4.md', 'paging/3.md']);
  const before1 = Math.min(...p1.body.artifacts.map((a: any) => a.seq));
  const p2 = await api('GET', `${base}&before_seq=${before1}`, { token });
  assert.deepEqual(p2.body.artifacts.map((a: any) => a.name), ['paging/2.md', 'paging/1.md']);
  const before2 = Math.min(...p2.body.artifacts.map((a: any) => a.seq));
  const p3 = await api('GET', `${base}&before_seq=${before2}`, { token });
  assert.deepEqual(p3.body.artifacts.map((a: any) => a.name), ['paging/0.md']);
  assert.equal(p3.body.artifacts[0].seq, before2 - 1);
  // A malformed before_seq is ignored, like since_seq.
  const bad = await api('GET', `${base}&before_seq=abc`, { token });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.artifacts.length, 2);
});

test('web UI route responds with a strict CSP', async () => {
  const res = await api('GET', '/');
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('content-security-policy')!.includes("default-src 'none'"));
});

test('state survives a hub restart', async () => {
  const before = await api('GET', '/v1/artifacts?limit=500', { token });
  const names = before.body.artifacts.map((a: any) => `${a.name}@${a.version}`).sort();
  await hub.close();
  hub = await startHub({ dataDir: dir, port: 0 });
  const afterRestart = await api('GET', '/v1/artifacts?limit=500', { token });
  assert.equal(afterRestart.status, 200);
  assert.deepEqual(afterRestart.body.artifacts.map((a: any) => `${a.name}@${a.version}`).sort(), names);
  const next = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'plans/auth.md', content: '# Auth plan\n\nv3' } });
  assert.equal(next.body.artifact.version, 3);
});
