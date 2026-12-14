import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

/**
 * Randomised consistency test. Runs a long, seeded mix of operations and checks:
 *   1. the incrementally maintained totals match a full scan of the space,
 *   2. every live artifact's bytes are still readable (blob reference counting),
 *   3. the whole state is identical after a restart replays the log.
 */

interface Who {
  user: string;
  agent: string;
  machine: string;
}

const people: Who[] = [
  { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
  { user: 'bob', agent: 'codex', machine: 'bob-linux' },
  { user: 'ci', agent: 'cursor', machine: 'build-01' },
];
const NAMES = Array.from({ length: 12 }, (_, i) => `dir-${i % 3}/file-${i}.md`);
// A small pool, so identical content is often shared between names and re-published unchanged.
const BODIES = Array.from({ length: 6 }, (_, i) => `body ${i} `.repeat(10 + i * 7));
const TARGETS = [undefined, undefined, 'alice', 'bob', 'codex', 'bob/codex', 'ci@build-01', '*', 'alice, cursor'];

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

async function call(base: string, token: string, method: string, p: string, who?: Who, json?: unknown): Promise<{ status: number; body: any; bytes: number }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (who) {
    headers['x-baton-user'] = who.user;
    headers['x-baton-agent'] = who.agent;
    headers['x-baton-machine'] = who.machine;
  }
  if (json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  const buf = Buffer.from(await res.arrayBuffer());
  let body: any = null;
  try {
    body = JSON.parse(buf.toString('utf8'));
  } catch {
    body = null;
  }
  return { status: res.status, body, bytes: buf.length };
}

async function snapshot(base: string, token: string): Promise<any> {
  const list = await call(base, token, 'GET', '/v1/artifacts?all_versions=1&limit=500');
  assert.equal(list.status, 200);
  const all = list.body.artifacts as any[];
  assert.ok(all.length < 500, 'the test must stay under the list page limit');

  const inbox: Record<string, string[]> = {};
  for (const who of people) {
    const res = await call(base, token, 'GET', '/v1/inbox?limit=500', who);
    inbox[who.user] = (res.body.artifacts as any[]).map((a) => a.id);
    assert.equal(res.body.total, inbox[who.user]!.length);
  }

  const space = (await call(base, token, 'GET', '/v1/space')).body;

  // 1. Incremental totals must equal what a full scan says.
  assert.equal(space.stats.versions, all.length, 'live version count');
  assert.equal(space.stats.artifacts, new Set(all.map((a) => a.name)).size, 'live name count');
  assert.equal(space.stats.bytes, all.reduce((n, a) => n + a.size, 0), 'byte total');
  for (const m of space.members as any[]) {
    const scanned = all.filter((a) => a.author.user === m.who.user && a.author.agent === m.who.agent && a.author.machine === m.who.machine).length;
    assert.equal(m.published, scanned, `published count for ${m.who.user}`);
  }

  // 2. Every live artifact can still be downloaded in full.
  for (const a of all) {
    const raw = await call(base, token, 'GET', `/v1/artifacts/${a.id}/raw`);
    assert.equal(raw.status, 200, `raw download of ${a.name} v${a.version}`);
    assert.equal(raw.bytes, a.size, `size of ${a.name} v${a.version}`);
  }

  return {
    seq: list.body.seq,
    versions: all
      .map((a) => [a.id, a.name, a.version, a.sha256, a.to ?? '', a.ack_count, a.share ?? ''].join(' '))
      .sort(),
    stats: { artifacts: space.stats.artifacts, versions: space.stats.versions, bytes: space.stats.bytes },
    published: (space.members as any[]).map((m) => `${m.who.user}/${m.who.agent}@${m.who.machine}=${m.published}`).sort(),
    inbox,
  };
}

for (const seed of [1, 7, 20261203]) {
  test(`random operations stay consistent and survive a restart (seed ${seed})`, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-consistency-test-'));
    let hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
    try {
      const made = await call(hub.url, '', 'POST', '/v1/spaces', undefined, { name: 'random' });
      const token = made.body.token as string;
      const rand = rng(seed);
      const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)]!;
      const live: string[] = [];
      const counts = { published: 0, unchanged: 0, deleted: 0, acked: 0, shared: 0, unshared: 0 };

      for (let i = 0; i < 320; i++) {
        const who = i < people.length ? people[i]! : pick(people);
        const r = i < people.length ? 0 : rand();
        if (r < 0.6 || live.length === 0) {
          const res = await call(hub.url, token, 'POST', '/v1/artifacts', who, {
            name: pick(NAMES),
            content: pick(BODIES),
            to: pick(TARGETS),
            message: rand() < 0.3 ? `note ${Math.floor(rand() * 3)}` : undefined,
          });
          assert.ok(res.status === 200 || res.status === 201, `publish status ${res.status}`);
          if (res.body.unchanged) counts.unchanged++;
          else {
            counts.published++;
            live.push(res.body.artifact.id);
          }
        } else if (r < 0.75) {
          const at = Math.floor(rand() * live.length);
          const res = await call(hub.url, token, 'DELETE', `/v1/artifacts/${live[at]}`, who);
          assert.equal(res.status, 200);
          live.splice(at, 1);
          counts.deleted++;
        } else if (r < 0.9) {
          const res = await call(hub.url, token, 'POST', `/v1/artifacts/${pick(live)}/ack`, who, { note: rand() < 0.5 ? 'ok' : undefined });
          assert.equal(res.status, 200);
          counts.acked++;
        } else if (r < 0.96) {
          assert.equal((await call(hub.url, token, 'POST', `/v1/artifacts/${pick(live)}/share`, who, {})).status, 200);
          counts.shared++;
        } else {
          assert.equal((await call(hub.url, token, 'DELETE', `/v1/artifacts/${pick(live)}/share`, who)).status, 200);
          counts.unshared++;
        }
      }
      // The mix must actually exercise every path, or the test proves little.
      for (const [op, n] of Object.entries(counts)) assert.ok(n > 0, `expected at least one ${op} operation`);

      const before = await snapshot(hub.url, token);
      assert.equal(before.versions.length, live.length);

      // 3. Replaying the log must rebuild exactly the same state.
      await hub.close();
      hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
      const after = await snapshot(hub.url, token);
      assert.deepEqual(after, before);
    } finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
