import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseReplay, shiftTimes, staticSource, type Replay, type ReplayStep } from '../src/data/static-source';
import { capabilities } from '../src/ui/policy';
import type { Artifact } from '../src/types';

// The static demo's adapter (data/static-source.ts) and its leak check (infra/check-demo.mjs).

function artifact(over: Partial<Artifact> = {}): Artifact {
  return {
    id: 'art_1',
    space: 'spc_1',
    seq: 1,
    name: 'plans/auth.md',
    version: 1,
    kind: 'markdown',
    mime: 'text/markdown',
    text: true,
    size: 10,
    sha256: 'x',
    tags: ['plan'],
    author: { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
    created_at: '2026-01-01T11:00:00.000Z',
    ack_count: 0,
    ...over,
  };
}

const you = { user: 'maya', agent: 'web', machine: 'browser' };

function step(artifacts: Artifact[], inbox: Artifact[] = []): ReplayStep {
  const space = {
    space: { id: 'spc_1', name: 'demo', created_at: '2026-01-01T10:00:00.000Z' },
    role: 'write' as const,
    you,
    hub: 'https://demo.invalid',
    stats: { artifacts: artifacts.length, versions: artifacts.length, bytes: 10, users: 1, agents: 1, machines: 1 },
    members: [],
  };
  return {
    title: 't',
    caption: 'c',
    route: {},
    snapshot: { space, artifacts, inbox, seq: artifacts.length, inboxTotal: inbox.length, listLimit: 200 },
    history: Object.fromEntries(artifacts.map((a) => [a.name, [a]])),
    records: Object.fromEntries(artifacts.map((a) => [a.id, { ...a, acks: [], ack_count: 0 }])),
  };
}

const v1 = artifact();
const v2 = artifact({ id: 'art_2', version: 2, seq: 2, to: 'maya', message: 'second pass' });
const diff = artifact({ id: 'art_3', name: 'review/x.diff', kind: 'diff', tags: ['review'], message: 'please look' });

function replay(): Replay {
  const one = step([v1]);
  const two = step([v2, diff], [v2]);
  two.history['plans/auth.md'] = [v2, v1];
  two.records[v1.id] = { ...v1, acks: [], ack_count: 0 };
  return { format: 1, story_end: '2026-01-01T12:00:00.000Z', steps: [one, two], bodies: { art_1: '# one', art_2: '# two', art_3: '-a\n+b' } };
}

test('static source: answers for the step on screen, without a new source', async () => {
  let at = 0;
  const source = staticSource(replay(), () => at);
  assert.deepEqual((await source.load('')).artifacts.map((a) => a.id), ['art_1']);
  at = 1;
  const s = await source.load('');
  assert.deepEqual(s.artifacts.map((a) => a.id), ['art_2', 'art_3']);
  assert.deepEqual(s.inbox.map((a) => a.id), ['art_2']);
  assert.deepEqual((await source.history('plans/auth.md')).map((a) => a.version), [2, 1]);
  // An older version is not listed but opens by id (a deep link to v1).
  assert.equal((await source.get!('art_1')).content, '# one');
  assert.deepEqual(await source.read(diff), { content: '-a\n+b' });
  assert.equal(await (await source.raw!(diff)).text(), '-a\n+b');
  // Out-of-range steps clamp instead of failing.
  at = 9;
  assert.equal((await source.load('')).artifacts.length, 2);
});

test('static source: search filters the listing and the inbox, and the inbox total follows', async () => {
  const source = staticSource(replay(), () => 1);
  const byTag = await source.load('review');
  assert.deepEqual(byTag.artifacts.map((a) => a.id), ['art_3']);
  assert.deepEqual(byTag.inbox, []);
  assert.equal(byTag.inboxTotal, 0);
  assert.deepEqual((await source.load('SECOND')).artifacts.map((a) => a.id), ['art_2']);
});

test('static source: read-only, so the gallery offers no pickup and no public link', async () => {
  const source = staticSource(replay(), () => 0);
  assert.equal(source.ack, undefined);
  assert.equal(source.share, undefined);
  const caps = capabilities(source, { saveFile: async () => {}, copyText: async () => {} });
  assert.equal(caps.ack, false);
  assert.equal(caps.share, false);
  await assert.rejects(source.get!('art_9'), /not part of this step/);
  // Answers are copies: the gallery cannot change the recording.
  const s = await source.load('');
  s.artifacts[0]!.name = 'changed';
  assert.equal((await source.load('')).artifacts[0]!.name, 'plans/auth.md');
});

test('shiftTimes moves every ISO timestamp and nothing else', () => {
  const moved = shiftTimes({ at: '2026-01-01T12:00:00.000Z', list: [{ t: '2026-01-01T11:59:00.000Z', name: '2026 plan' }], n: 3 }, 60_000);
  assert.deepEqual(moved, { at: '2026-01-01T12:01:00.000Z', list: [{ t: '2026-01-01T12:00:00.000Z', name: '2026 plan' }], n: 3 });
});

test('parseReplay rejects a missing or malformed recording', () => {
  assert.ok(parseReplay(replay()));
  assert.throws(() => parseReplay(null), /missing or in an unknown format/);
  assert.throws(() => parseReplay({ ...replay(), format: 2 }), /unknown format/);
  assert.throws(() => parseReplay({ ...replay(), steps: [] }), /unknown format/);
  assert.throws(() => parseReplay({ ...replay(), steps: [{ title: 'x' }] }), /malformed step/);
  const withTerminal = (terminal: unknown) => ({ ...replay(), steps: [{ ...step([v1]), terminal }] });
  assert.ok(parseReplay(withTerminal({ cwd: 'greeter', command: 'baton resume handoff/main', output: 'Picked up' })));
  assert.throws(() => parseReplay(withTerminal({ cwd: 'greeter', command: 'baton resume handoff/main' })), /malformed terminal step/);
  assert.throws(() => parseReplay(withTerminal(null)), /malformed terminal step/);
});

test('story check: the replay must open on the handoff (brief, sent to codex, resumed with AGENTS.md and the pickup)', async () => {
  const mod = '../../infra/check-demo.mjs';
  const { findStoryProblems } = (await import(mod)) as { findStoryProblems(dir: string): string[] };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-story-'));
  try {
    assert.deepEqual(findStoryProblems(dir), [], 'no replay.json, nothing to check');
    // The old gallery-only story fails.
    await writeFile(path.join(dir, 'replay.json'), JSON.stringify(replay()));
    assert.ok(findStoryProblems(dir).length >= 5);
    // The handoff story, in the shape export-demo.mjs records it.
    const brief = '## Session brief\n\n**Plan** (from TodoWrite):\n\n- [~] a\n\n**Files the session changed:**\n\n- `a.js` (edited)\n\n**Commands whose last run failed:**\n\n- `node test.js` (exit 1)\n\n**Open questions the agent asked:**\n\n- Why?\n';
    const h = artifact({ id: 'art_h', name: 'handoff/main', to: 'codex', tags: ['handoff', 'session'], author: { user: 'alice', agent: 'claude-code', machine: 'm' } });
    const record = (acks: unknown[]) => ({ art_h: { ...h, acks, ack_count: acks.length } });
    const story = {
      ...replay(),
      bodies: { art_h: `note\n\n${brief}` },
      steps: [
        { ...step([]), terminal: { cwd: 'g', command: 'baton handoff --from-session -m note', output: `${brief}\nbaton: Nothing published.`, exit: 1 } },
        { ...step([h]), route: { artifact: 'art_h' }, records: record([]), terminal: { cwd: 'g', command: 'baton handoff --from-session --yes -m note', output: 'Handed off' } },
        { ...step([h]), route: { artifact: 'art_h' }, records: record([{ by: { user: 'alice', agent: 'codex', machine: 'm' }, at: v1.created_at }]), terminal: { cwd: 'g', command: 'baton resume handoff/main', output: 'Acknowledged as alice/codex@m.\n\n# AGENTS.md: handoff from a Claude Code session\n' } },
      ],
    };
    await writeFile(path.join(dir, 'replay.json'), JSON.stringify(story));
    assert.deepEqual(findStoryProblems(dir), []);
    // Addressed to someone else, or never picked up by codex: named.
    story.steps[1]!.records = { art_h: { ...h, to: 'maya', acks: [], ack_count: 0 } } as never;
    story.steps[2]!.records = record([]) as never;
    await writeFile(path.join(dir, 'replay.json'), JSON.stringify(story));
    const problems = findStoryProblems(dir).join('\n');
    assert.match(problems, /not addressed to codex/);
    assert.match(problems, /no pickup by codex/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('leak check: finds tokens, invite links, loopback hubs, local paths, the host name and given secrets', async () => {
  const mod = '../../infra/check-demo.mjs';
  const { findLeaks } = (await import(mod)) as { findLeaks(dir: string, secrets?: string[]): string[] };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-leak-'));
  try {
    await writeFile(path.join(dir, 'index.html'), '<p>this.#t=this.#o (minified code is fine)</p>');
    await writeFile(path.join(dir, 'replay.json'), JSON.stringify(replay()));
    assert.deepEqual(findLeaks(dir), []);
    const planted = [
      ['token', `{"t":"bt_spc1_${'ab'.repeat(24)}"}`],
      ['read token', `br_spc1_${'cd'.repeat(24)}`],
      ['invite', 'https://hub.example/#t=bt_x'],
      ['loopback', 'http://127.0.0.1:8787/v1/space'],
      ['mac path', '/Users/someone/project'],
      ['linux path', '/home/someone/x'],
      ['temp dir', '/var/folders/ab/xyz'],
      ['secret', 'sekrit-value-123'],
    ];
    for (const [what, text] of planted) {
      await writeFile(path.join(dir, 'extra.txt'), text);
      assert.equal(findLeaks(dir, ['sekrit-value-123']).length, 1, `${what} should be found`);
    }
    const host = os.hostname().replace(/\.(local|lan|home|localdomain)$/i, '');
    if (host.length >= 4 && !['localhost', 'runner'].includes(host.toLowerCase())) {
      await writeFile(path.join(dir, 'extra.txt'), `made on ${host} today`);
      assert.ok(findLeaks(dir).some((f) => f.includes('local host name')), 'this machine\'s host name should be found');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
