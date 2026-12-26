import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { activityFromLog } from '../src/store.js';
import { startHub } from '../src/server.js';
import type { RunningHub } from '../src/server.js';

/**
 * `baton activity`'s hub side: the space's stored event log (`log.jsonl`) read back as a
 * chronological timeline — published, acked, deleted, and joined (the first time an
 * identity appears in the log).
 */

interface Who {
  user: string;
  agent: string;
  machine: string;
}

const alice: Who = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const bob: Who = { user: 'bob', agent: 'codex', machine: 'b1' };

interface Art {
  id: string;
  space: string;
  seq: number;
  name: string;
  version: number;
  kind: 'text';
  mime: string;
  text: true;
  size: number;
  sha256: string;
  tags: string[];
  author: Who;
  created_at: string;
  acks: { by: Who; note?: string; at: string }[];
  to?: string;
  deleted?: boolean;
}

function art(id: string, name: string, version: number, extra: Partial<Art> = {}): Art {
  return {
    id,
    space: 'sp00000000',
    seq: version,
    name,
    version,
    kind: 'text',
    mime: 'text/plain',
    text: true,
    size: 3,
    sha256: 'f'.repeat(64),
    tags: [],
    author: alice,
    created_at: '2026-12-26T10:00:00.000Z',
    acks: [],
    ...extra,
  };
}

const line = (rec: unknown): string => JSON.stringify(rec);

// ---------------------------------------------------------------------------------------------
// The log reader (pure)

test('activityFromLog reads put, ack and del records oldest first and derives who joined when', () => {
  const raw = [
    line({ t: 'put', a: art('art_1', 'handoff/for-bob', 1, { to: 'bob/codex' }) }),
    line({ t: 'share', id: 'art_1', share: 'sh_1' }),
    line({ t: 'ack', id: 'art_1', ack: { by: bob, note: 'resumed', at: '2026-12-26T10:05:00.000Z' } }),
    line({ t: 'unshare', id: 'art_1' }),
    line({ t: 'del', id: 'art_1', by: alice, at: '2026-12-26T10:06:00.000Z' }),
  ].join('\n');
  assert.deepEqual(activityFromLog(`${raw}\n`), [
    { action: 'joined', at: '2026-12-26T10:00:00.000Z', actor: alice },
    { action: 'published', at: '2026-12-26T10:00:00.000Z', actor: alice, name: 'handoff/for-bob', version: 1, to: 'bob/codex' },
    { action: 'joined', at: '2026-12-26T10:05:00.000Z', actor: bob },
    { action: 'acked', at: '2026-12-26T10:05:00.000Z', actor: bob, name: 'handoff/for-bob', version: 1, note: 'resumed' },
    { action: 'deleted', at: '2026-12-26T10:06:00.000Z', actor: alice, name: 'handoff/for-bob', version: 1 },
  ]);
  // Nothing in the log: no events, not even a join.
  assert.deepEqual(activityFromLog(''), []);
});

test('activityFromLog reads a compacted put with acknowledgements inside it, without listing an ack twice', () => {
  const raw = [
    line({ t: 'seq', n: 9 }),
    line({ t: 'names', v: { 'a.md': 3 } }),
    line({
      t: 'put',
      a: art('art_2', 'a.md', 2, {
        created_at: '2026-12-26T09:00:00.000Z',
        author: bob,
        acks: [{ by: alice, at: '2026-12-26T09:30:00.000Z' }],
      }),
    }),
    // The same acknowledgement as a record (written after the compaction): kept once.
    line({ t: 'ack', id: 'art_2', ack: { by: alice, at: '2026-12-26T09:30:00.000Z' } }),
    line({ t: 'ack', id: 'art_2', ack: { by: bob, at: '2026-12-26T09:40:00.000Z' } }),
    line({ t: 'del', id: 'art_missing', by: bob, at: '2026-12-26T09:50:00.000Z' }),
  ].join('\n');
  assert.deepEqual(activityFromLog(`${raw}\n`), [
    { action: 'joined', at: '2026-12-26T09:00:00.000Z', actor: bob },
    { action: 'published', at: '2026-12-26T09:00:00.000Z', actor: bob, name: 'a.md', version: 2 },
    { action: 'joined', at: '2026-12-26T09:30:00.000Z', actor: alice },
    { action: 'acked', at: '2026-12-26T09:30:00.000Z', actor: alice, name: 'a.md', version: 2 },
    // No note: the `note` key is left out, and bob's own ack is not his join.
    { action: 'acked', at: '2026-12-26T09:40:00.000Z', actor: bob, name: 'a.md', version: 2 },
    // The deleted artifact is not in the log: still listed, without a name.
    { action: 'deleted', at: '2026-12-26T09:50:00.000Z', actor: bob },
  ]);
});

test('activityFromLog skips torn lines and junk, and takes each join from the earliest moment an identity appears', () => {
  const raw = [
    '{not json',
    '#',
    line({ t: 'ack', id: 'art_9', ack: { by: alice, at: '2026-12-26T12:00:00.000Z' } }),
    '',
    line({ t: 'ack', id: 'art_9', ack: { by: alice, at: '2026-12-26T11:00:00.000Z' } }),
    line({ t: 'put', a: { id: 'bad', name: 'x.md', version: 1 } }), // no author, no time: ignored
    line({ t: 'del', id: 'art_3', by: { user: 'carol' }, at: '2026-12-26T11:30:00.000Z' }), // an identity needs all three
    '{"t":"put","a":{"id":"cut"', // a torn tail without its newline: ignored
  ].join('\n');
  assert.deepEqual(activityFromLog(raw), [
    { action: 'joined', at: '2026-12-26T11:00:00.000Z', actor: alice },
    { action: 'acked', at: '2026-12-26T11:00:00.000Z', actor: alice },
    { action: 'acked', at: '2026-12-26T12:00:00.000Z', actor: alice },
  ]);
  // The same user on two agents is two members, joined separately.
  const two = [
    line({ t: 'ack', id: 'art_1', ack: { by: alice, at: '2026-12-26T10:00:00.000Z' } }),
    line({ t: 'ack', id: 'art_1', ack: { by: { ...alice, agent: 'codex' }, at: '2026-12-26T10:01:00.000Z' } }),
  ].join('\n');
  assert.deepEqual(
    activityFromLog(`${two}\n`).filter((e) => e.action === 'joined'),
    [
      { action: 'joined', at: '2026-12-26T10:00:00.000Z', actor: alice },
      { action: 'joined', at: '2026-12-26T10:01:00.000Z', actor: { ...alice, agent: 'codex' } },
    ],
  );
});

// ---------------------------------------------------------------------------------------------
// The hub route

let dir = '';
let hub: RunningHub;

interface Reply {
  status: number;
  body: any;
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
  const res = await fetch(hub.url + p, { method, headers, body: opts.json === undefined ? undefined : JSON.stringify(opts.json) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-activity-test-'));
  hub = await startHub({ dataDir: dir, port: 0 });
});

after(async () => {
  await hub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('GET /v1/activity is the space\'s activity, oldest first, from the stored log, for write and read tokens', async () => {
  // A token is required.
  assert.equal((await api('GET', '/v1/activity')).status, 401);

  const created = await api('POST', '/v1/spaces', { json: { name: 'activity space' } });
  assert.equal(created.status, 201);
  const token = created.body.token as string;
  const readToken = created.body.read_token as string;
  const space = created.body.space as { id: string; name: string; created_at: string };

  // A new space has nothing in its log yet.
  const empty = await api('GET', '/v1/activity', { token });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { space, events: [], total: 0 });
  assert.deepEqual((await api('GET', '/v1/activity', { token: readToken })).body, empty.body);

  const pub = await api('POST', '/v1/artifacts', { token, who: alice, json: { name: 'handoff/for-bob', content: 'ship it', to: 'bob/codex', message: 'read me' } });
  assert.equal(pub.status, 201);
  const id = pub.body.artifact.id as string;
  const ack = await api('POST', `/v1/artifacts/${id}/ack`, { token, who: bob, json: { note: 'resumed on branch' } });
  assert.equal(ack.status, 200);
  const del = await api('DELETE', `/v1/artifacts/${id}`, { token, who: alice });
  assert.equal(del.status, 200);

  const res = await api('GET', '/v1/activity', { token });
  assert.equal(res.status, 200);
  const body = res.body as { space: typeof space; events: any[]; total: number };
  assert.deepEqual(body.space, space);
  assert.equal(body.total, body.events.length);
  assert.equal(body.events.length, 5);
  // Oldest first.
  for (let i = 1; i < body.events.length; i++) assert.ok(body.events[i].at >= body.events[i - 1].at, JSON.stringify(body.events));
  const who = (e: any): string => `${e.actor.user}/${e.actor.agent}@${e.actor.machine}`;
  assert.deepEqual(body.events.map((e) => e.action).sort(), ['acked', 'deleted', 'joined', 'joined', 'published']);
  const at = (action: string, actor: string): number => body.events.findIndex((e) => e.action === action && who(e) === actor);
  const joinedAlice = at('joined', 'alice/claude-code@a1');
  const joinedBob = at('joined', 'bob/codex@b1');
  const publishedAt = at('published', 'alice/claude-code@a1');
  const ackedAt = at('acked', 'bob/codex@b1');
  const deletedAt = at('deleted', 'alice/claude-code@a1');
  assert.equal(joinedAlice, 0, JSON.stringify(body.events));
  assert.ok(joinedAlice < publishedAt && publishedAt < ackedAt && ackedAt < deletedAt, JSON.stringify(body.events));
  assert.ok(joinedBob >= 0 && joinedBob < ackedAt, JSON.stringify(body.events));
  const published = body.events[publishedAt];
  const acked = body.events[ackedAt];
  const deleted = body.events[deletedAt];
  assert.deepEqual(Object.keys(published).sort(), ['action', 'actor', 'at', 'name', 'to', 'version']);
  assert.equal(published.name, 'handoff/for-bob');
  assert.equal(published.version, 1);
  assert.equal(published.to, 'bob/codex');
  assert.equal(published.at, pub.body.artifact.created_at);
  assert.deepEqual(published.actor, alice);
  assert.equal(acked.name, 'handoff/for-bob');
  assert.equal(acked.version, 1);
  assert.equal(acked.note, 'resumed on branch');
  assert.equal(acked.at, ack.body.artifact.acks[0].at);
  assert.deepEqual(acked.actor, bob);
  assert.deepEqual(Object.keys(deleted).sort(), ['action', 'actor', 'at', 'name', 'version']);
  assert.equal(deleted.name, 'handoff/for-bob');
  assert.equal(deleted.version, 1);
  assert.deepEqual(deleted.actor, alice);
  assert.ok(Number.isFinite(Date.parse(deleted.at)) && deleted.at >= acked.at, deleted.at);
  // The message never appears: activity carries who, what and when, not content.
  assert.ok(!JSON.stringify(body).includes('read me'));
  assert.ok(!JSON.stringify(body).includes('ship it'));

  // The read-only token reads the same activity.
  assert.deepEqual((await api('GET', '/v1/activity', { token: readToken })).body, body);

  // It comes from the stored log: a hub restarted on the same data returns the same activity.
  await hub.close();
  hub = await startHub({ dataDir: dir, port: 0 });
  const again = await api('GET', '/v1/activity', { token });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, body);
});
