import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { HubClient } from '../src/client.js';
import type { HubConfig } from '../src/config.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { SPACE_STATS_LIMITS, buildSpaceStats, renderSpaceStats, runHubSpaceStats, runLocalSpaceStats, spaceFileType } from '../src/space-stats.js';
import type { SpaceStatsArtifact, SpaceStatsReport } from '../src/space-stats.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton space-stats`: the space's stats — bundle (artifact) count, total bytes, publishers,
 * agents, first and last activity and the top file types — through a hub or, with no hub set up
 * (or `--local`), for this repository's local handoffs. Read-only, masked as in the brief.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const TOKEN = `bt_${'0123456789'}_${'a'.repeat(48)}`;
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const who = (user: string, agent: string, machine: string) => ({ user, agent, machine });

function artifact(
  name: string,
  version: number,
  size: number,
  author: { user: string; agent: string; machine: string },
  created_at: string,
  mime = 'text/plain',
): SpaceStatsArtifact {
  return { name, version, size, mime, author, created_at };
}

// Synthetic hub-style listing: two versions of notes.md, a pdf, a text handoff and a PNG.
function fixtureArtifacts(): SpaceStatsArtifact[] {
  return [
    // Deliberately unsorted: first and last activity must not depend on the listing order.
    artifact('shot.PNG', 1, 3000, who('alice', 'claude-code', 'a1'), '2026-12-19T07:00:00.000Z', 'image/png'),
    artifact('docs/notes.md', 2, 1500, who('alice', 'claude-code', 'a1'), '2026-12-22T09:00:00.000Z', 'text/markdown'),
    artifact('report.pdf', 1, 4000, who('bob', 'codex', 'b1'), '2026-12-21T10:00:00.000Z', 'application/pdf'),
    artifact('handoff/for-carol', 1, 500, who('bob', 'claude-code', 'b1'), '2026-12-26T11:30:00.000Z', 'text/plain'),
    artifact('docs/notes.md', 1, 1000, who('alice', 'claude-code', 'a1'), '2026-12-20T08:00:00.000Z', 'text/markdown'),
  ];
}

// ---------------------------------------------------------------------------------------------
// Unit: file type

test('spaceFileType takes the name\'s extension, else the MIME type without parameters, else unknown', () => {
  assert.equal(spaceFileType('docs/notes.md', 'text/plain'), 'md');
  assert.equal(spaceFileType('REPORT.PDF', 'application/pdf'), 'pdf');
  assert.equal(spaceFileType('dir.v2/archive.tar.gz', 'application/gzip'), 'gz');
  assert.equal(spaceFileType('handoff/for-bob', 'text/plain'), 'text/plain');
  assert.equal(spaceFileType('handoff/for-bob', 'text/plain; charset=utf-8'), 'text/plain');
  assert.equal(spaceFileType('handoff/for-bob', ' TEXT/Markdown '), 'text/markdown');
  // No usable extension: a dot at the start, a trailing dot, a too-long or non-alphanumeric one.
  assert.equal(spaceFileType('.gitignore', 'text/plain'), 'text/plain');
  assert.equal(spaceFileType('notes.', 'text/plain'), 'text/plain');
  assert.equal(spaceFileType('notes.abcdefghijklmnop', 'text/plain'), 'text/plain');
  assert.equal(spaceFileType('notes.tar-gz', 'text/plain'), 'text/plain');
  assert.equal(spaceFileType('notes.é', 'text/plain'), 'text/plain');
  // No usable MIME type either.
  assert.equal(spaceFileType('handoff/for-bob', ''), 'unknown');
  assert.equal(spaceFileType('handoff/for-bob', 'not a mime'), 'unknown');
  assert.equal(spaceFileType('handoff/for-bob', undefined), 'unknown');
  // A long MIME type is capped with an ellipsis like any other text.
  const longType = spaceFileType('x', `text/${'a'.repeat(80)}`);
  assert.equal(longType.length, 60);
  assert.ok(longType.startsWith('text/aaa') && longType.endsWith('…'), longType);
});

// ---------------------------------------------------------------------------------------------
// Unit: buildSpaceStats

test('buildSpaceStats totals, publishers, agents, activity and top file types from the listing', () => {
  const report = buildSpaceStats({ source: 'hub', space: 'team space', hub: 'http://127.0.0.1:8787', artifacts: fixtureArtifacts() });
  assert.deepEqual(Object.keys(report), [
    'source',
    'space',
    'hub',
    'artifacts',
    'versions',
    'bytes',
    'publishers',
    'users',
    'agents',
    'machines',
    'first_activity',
    'last_activity',
    'top_publishers',
    'top_agents',
    'top_file_types',
    'truncated',
    'listed',
  ]);
  assert.equal(report.source, 'hub');
  assert.equal(report.space, 'team space');
  assert.equal(report.hub, 'http://127.0.0.1:8787');
  // 4 names (notes.md twice), 5 versions, 1000+1500+4000+500+3000 bytes.
  assert.equal(report.artifacts, 4);
  assert.equal(report.versions, 5);
  assert.equal(report.bytes, 10000);
  assert.equal(report.publishers, 3);
  assert.equal(report.users, 2);
  assert.equal(report.agents, 2); // claude-code, codex
  assert.equal(report.machines, 2); // a1, b1
  assert.equal(report.first_activity, '2026-12-19T07:00:00.000Z');
  assert.equal(report.last_activity, '2026-12-26T11:30:00.000Z');
  assert.equal(report.truncated, false);
  assert.equal(report.listed, 5);

  // Publishers: versions, then bundles, then bytes; the identity is `user/agent@machine`.
  assert.deepEqual(report.top_publishers, [
    { who: 'alice/claude-code@a1', bundles: 2, versions: 3, bytes: 5500, first: '2026-12-19T07:00:00.000Z', last: '2026-12-22T09:00:00.000Z' },
    { who: 'bob/codex@b1', bundles: 1, versions: 1, bytes: 4000, first: '2026-12-21T10:00:00.000Z', last: '2026-12-21T10:00:00.000Z' },
    { who: 'bob/claude-code@b1', bundles: 1, versions: 1, bytes: 500, first: '2026-12-26T11:30:00.000Z', last: '2026-12-26T11:30:00.000Z' },
  ]);
  assert.deepEqual(Object.keys(report.top_publishers[0]!), ['who', 'bundles', 'versions', 'bytes', 'first', 'last']);

  // Agents: claude-code has 4 versions across 3 names; codex 1 version.
  assert.deepEqual(report.top_agents, [
    { agent: 'claude-code', label: 'Claude Code', bundles: 3, versions: 4, bytes: 6000 },
    { agent: 'codex', label: 'Codex', bundles: 1, versions: 1, bytes: 4000 },
  ]);
  assert.deepEqual(Object.keys(report.top_agents[0]!), ['agent', 'label', 'bundles', 'versions', 'bytes']);

  // File types: md (2 versions); then pdf, png, text/plain (1 version each, by bytes).
  assert.deepEqual(report.top_file_types, [
    { type: 'md', bundles: 1, versions: 2, bytes: 2500 },
    { type: 'pdf', bundles: 1, versions: 1, bytes: 4000 },
    { type: 'png', bundles: 1, versions: 1, bytes: 3000 },
    { type: 'text/plain', bundles: 1, versions: 1, bytes: 500 },
  ]);
  assert.deepEqual(Object.keys(report.top_file_types[0]!), ['type', 'bundles', 'versions', 'bytes']);
  // The type bytes add up to the total.
  assert.equal(report.top_file_types.reduce((n, t) => n + t.bytes, 0), report.bytes);
});

test('buildSpaceStats takes exact headline totals from the hub and marks a capped listing truncated', () => {
  const report = buildSpaceStats({
    source: 'hub',
    space: 'big space',
    hub: 'https://hub.example:8443',
    artifacts: fixtureArtifacts(),
    totals: { artifacts: 9, versions: 612, bytes: 99999 },
    truncated: true,
  });
  // From the hub's own SpaceStats, not the pulled listing.
  assert.equal(report.artifacts, 9);
  assert.equal(report.versions, 612);
  assert.equal(report.bytes, 99999);
  assert.equal(report.truncated, true);
  assert.equal(report.listed, 5);
  // The breakdowns come from the listing only.
  assert.equal(report.publishers, 3);
  assert.equal(report.top_publishers[0]!.versions, 3);
  assert.equal(report.top_file_types[0]!.bytes, 2500);
  assert.equal(report.first_activity, '2026-12-19T07:00:00.000Z');
  // Totals that all equal the listing are not marked truncated.
  const whole = buildSpaceStats({ source: 'hub', space: 's', hub: 'http://h', artifacts: fixtureArtifacts(), totals: { artifacts: 4, versions: 5, bytes: 10000 } });
  assert.equal(whole.truncated, false);
});

test('buildSpaceStats caps each top list at 10, breaks ties by name, and masks secrets and home folders', () => {
  assert.equal(SPACE_STATS_LIMITS.top, 10);
  // Twelve publishers (same for agents and file types), each with its own number of versions: 1..12.
  const many: SpaceStatsArtifact[] = [];
  for (let i = 0; i < 12; i++) {
    for (let v = 1; v <= i + 1; v++) {
      many.push(artifact(`f${i}.t${i}`, v, 10, who(`u${i}`, `ag${i}`, `m${i}`), `2026-12-${String(10 + i).padStart(2, '0')}T00:00:0${v % 10}.000Z`, 'text/plain'));
    }
  }
  const report = buildSpaceStats({ source: 'local', space: 'local', hub: null, artifacts: many });
  assert.equal(report.artifacts, 12);
  assert.equal(report.versions, 78);
  assert.equal(report.publishers, 12);
  assert.equal(report.top_publishers.length, 10);
  assert.equal(report.top_agents.length, 10);
  assert.equal(report.top_file_types.length, 10);
  // Biggest first: i = 11 (12 versions) down to i = 2 (3 versions); i = 1 and i = 0 fall off.
  assert.deepEqual(report.top_publishers.map((p) => p.who), Array.from({ length: 10 }, (_, k) => `u${11 - k}/ag${11 - k}@m${11 - k}`));
  assert.deepEqual(report.top_agents.map((a) => a.agent), Array.from({ length: 10 }, (_, k) => `ag${11 - k}`));
  // Unknown agent ids are shown masked as they are; known ones get their label.
  assert.equal(report.top_agents[0]!.label, 'ag11');
  assert.deepEqual(report.top_file_types.map((t) => t.type), Array.from({ length: 10 }, (_, k) => `t${11 - k}`));

  // Ties: same versions, bundles and bytes sort by name (ascending), so the order never depends on input order.
  const tied = [
    artifact('c.md', 1, 5, who('carol', 'claude-code', 'c1'), '2026-12-20T00:00:00.000Z'),
    artifact('a.md', 1, 5, who('alice', 'codex', 'a1'), '2026-12-20T00:00:00.000Z'),
    artifact('b.md', 1, 5, who('bob', 'aider', 'b1'), '2026-12-20T00:00:00.000Z'),
  ];
  const t1 = buildSpaceStats({ source: 'local', space: 'local', artifacts: tied });
  const t2 = buildSpaceStats({ source: 'local', space: 'local', artifacts: [...tied].reverse() });
  assert.deepEqual(t1.top_publishers.map((p) => p.who), ['alice/codex@a1', 'bob/aider@b1', 'carol/claude-code@c1']);
  assert.deepEqual(t1.top_agents.map((a) => a.agent), ['aider', 'claude-code', 'codex']);
  assert.deepEqual(t1.top_publishers, t2.top_publishers);
  assert.deepEqual(t1.top_agents, t2.top_agents);
  assert.equal(t1.top_file_types.length, 1); // all one type: md

  // Secrets and home folders are masked in the space name, hub, publisher, agent and file type.
  const masked = buildSpaceStats({
    source: 'hub',
    space: `team ${SECRET} /Users/me/space`,
    hub: 'https://alice:supersecret@hub.example:8443',
    artifacts: [
      artifact(`handoff/${SECRET}`, 1, 12, who('alice', SECRET, '/Users/me/laptop'), '2026-12-20T00:00:00.000Z', 'text/plain'),
      artifact('x', 1, 12, who('bob', 'codex', 'b1'), 'not-a-time', 'application/pdf'),
    ],
  });
  const json = JSON.stringify(masked);
  noLeaks(json);
  assert.ok(!json.includes('supersecret'), json);
  assert.equal(masked.space, 'team gh_*** ~/space');
  assert.equal(masked.hub, 'https://***@hub.example:8443');
  assert.equal(masked.top_publishers.find((p) => p.who.startsWith('alice/'))!.who, 'alice/gh_***@~/laptop');
  assert.deepEqual(masked.top_file_types.map((t) => t.type).sort(), ['application/pdf', 'text/plain']);
  // An unreadable time is left out of the activity: 2026-12-20 is the only one.
  assert.equal(masked.first_activity, '2026-12-20T00:00:00.000Z');
  assert.equal(masked.last_activity, '2026-12-20T00:00:00.000Z');

  // Long identities and names are capped with an ellipsis (the JSON is bounded).
  const long = buildSpaceStats({
    source: 'local',
    space: 'x'.repeat(500),
    artifacts: [artifact(`${'n'.repeat(300)}.md`, 1, 1, who('u'.repeat(200), 'a'.repeat(200), 'm'.repeat(200)), '2026-12-20T00:00:00.000Z')],
  });
  assert.equal(long.space.length, SPACE_STATS_LIMITS.space);
  assert.ok(long.space.endsWith('…'));
  assert.equal(long.top_publishers[0]!.who.length, SPACE_STATS_LIMITS.who);
  assert.ok(long.top_publishers[0]!.who.endsWith('…'));
  assert.equal(long.top_agents[0]!.agent.length, SPACE_STATS_LIMITS.who);
});

test('buildSpaceStats with no artifacts: zeros, no activity and empty top lists', () => {
  const report = buildSpaceStats({ source: 'local', space: 'local', artifacts: [] });
  assert.deepEqual(report, {
    source: 'local',
    space: 'local',
    hub: null,
    artifacts: 0,
    versions: 0,
    bytes: 0,
    publishers: 0,
    users: 0,
    agents: 0,
    machines: 0,
    first_activity: null,
    last_activity: null,
    top_publishers: [],
    top_agents: [],
    top_file_types: [],
    truncated: false,
    listed: 0,
  });
  // Every artifact lacking a readable time: activity stays null.
  const timeless = buildSpaceStats({ source: 'local', space: 'local', artifacts: [artifact('a.md', 1, 1, who('a', 'b', 'c'), '')] });
  assert.equal(timeless.first_activity, null);
  assert.equal(timeless.last_activity, null);
  assert.equal(timeless.publishers, 1);
});

// ---------------------------------------------------------------------------------------------
// Unit: renderSpaceStats

const HUB_REPORT: SpaceStatsReport = {
  source: 'hub',
  space: 'team space',
  hub: 'http://127.0.0.1:8787',
  artifacts: 3,
  versions: 4,
  bytes: 4096,
  publishers: 2,
  users: 2,
  agents: 2,
  machines: 2,
  first_activity: '2026-12-20T08:00:00.000Z',
  last_activity: '2026-12-26T09:15:00.000Z',
  top_publishers: [
    { who: 'alice/claude-code@a1', bundles: 2, versions: 3, bytes: 2000, first: '2026-12-20T08:00:00.000Z', last: '2026-12-26T09:15:00.000Z' },
    { who: 'bob/codex@b1', bundles: 1, versions: 1, bytes: 2048, first: '2026-12-21T10:00:00.000Z', last: '2026-12-21T10:00:00.000Z' },
  ],
  top_agents: [
    { agent: 'claude-code', label: 'Claude Code', bundles: 2, versions: 3, bytes: 2000 },
    { agent: 'codex', label: 'Codex', bundles: 1, versions: 1, bytes: 2048 },
  ],
  top_file_types: [
    { type: 'md', bundles: 2, versions: 3, bytes: 2000 },
    { type: 'text/plain', bundles: 1, versions: 1, bytes: 2048 },
  ],
  truncated: false,
  listed: 4,
};

test('renderSpaceStats prints the space line, totals and the top sections as aligned text', () => {
  assert.equal(
    renderSpaceStats(HUB_REPORT),
    [
      'Space "team space" on http://127.0.0.1:8787 (hub)',
      '  Bundles      3 (4 versions, 4.0 KB)',
      '  Publishers   2 (2 users, 2 agents, 2 machines)',
      '  Activity     2026-12-20 08:00 UTC → 2026-12-26 09:15 UTC',
      '  Top file types',
      '    md          2 bundles, 3 versions, 2.0 KB',
      '    text/plain  1 bundle, 1 version, 2.0 KB',
      '  Top publishers',
      '    alice/claude-code@a1  2 bundles, 3 versions, 2.0 KB',
      '    bob/codex@b1          1 bundle, 1 version, 2.0 KB',
      '  Top agents',
      '    Claude Code  2 bundles, 3 versions, 2.0 KB',
      '    Codex        1 bundle, 1 version, 2.0 KB',
    ].join('\n'),
  );

  // Local: says where the handoffs are; a capped hub listing adds the note.
  const local = renderSpaceStats({ ...HUB_REPORT, source: 'local', space: 'local', hub: null, truncated: false });
  const lines = local.split('\n');
  assert.equal(lines[0], "Local space (this repository's handoffs, .git/baton/handoffs)");
  assert.equal(lines[2], '  Publishers   2 (2 users, 2 agents, 2 machines)');

  const capped = renderSpaceStats({ ...HUB_REPORT, versions: 612, truncated: true, listed: 500 });
  assert.ok(capped.includes('  Bundles      3 (612 versions, 4.0 KB)\n'), capped);
  assert.ok(capped.includes('  Note         breakdowns cover the newest 500 of 612 versions\n'), capped);

  // No readable activity prints unknown rather than a blank or a bogus date.
  assert.ok(renderSpaceStats({ ...HUB_REPORT, first_activity: null, last_activity: null }).includes('  Activity     unknown\n'));

  // Empty space: one line saying so, the same way `baton board` and `baton todo` do.
  const empty = { ...HUB_REPORT, artifacts: 0, versions: 0, bytes: 0, publishers: 0, users: 0, agents: 0, machines: 0, first_activity: null, last_activity: null, top_publishers: [], top_agents: [], top_file_types: [], listed: 0 };
  assert.equal(renderSpaceStats(empty), 'Space "team space" on http://127.0.0.1:8787 (hub)\n  No artifacts yet.');
  assert.equal(
    renderSpaceStats({ ...empty, source: 'local', space: 'local', hub: null }),
    "Local space (this repository's handoffs, .git/baton/handoffs)\n  No handoffs yet.",
  );
});

// ---------------------------------------------------------------------------------------------
// Unit: the runners (real git repository; fake hub fetch)

const HOUR = 60 * 60 * 1000;

function handoff(id: string, created_at: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at,
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/for-bob',
    ...extra,
  };
}

async function writeHandoff(repo: string, h: LocalHandoff, note = `handoff ${h.id}\n`): Promise<void> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${h.id}.json`), JSON.stringify(h, null, 2) + '\n');
  await writeFile(path.join(dir, `${h.id}.md`), note);
}

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(prefix: string): Promise<string> {
  const root = await scratch(prefix);
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

function fakeClient(
  handler: (url: URL, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response> | Response,
  cfg: Partial<HubConfig> = {},
): { client: HubClient; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: URL | string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    const url = input instanceof URL ? input : new URL(String(input));
    calls.push(url.pathname + url.search);
    return handler(url, init);
  }) as unknown as typeof fetch;
  const client = new HubClient({ hub: 'http://hub.invalid', token: TOKEN, user: 'alice', agent: 'claude-code', machine: 'a1', ...cfg }, fetchImpl);
  return { client, calls };
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('runLocalSpaceStats reads this repository\'s handoffs as artifacts: all versions, content bytes, local space only', async () => {
  const repo = await gitRepo('baton-space-stats-run-');
  const t = Date.parse('2026-12-20T08:00:00.000Z');
  const at = (hours: number) => new Date(t + hours * HOUR).toISOString();
  try {
    await writeHandoff(repo, handoff('lh_s1a2b01_00a001', at(0), { name: 'handoff/for-bob', version: 1 }), 'first note\n');
    await writeHandoff(repo, handoff('lh_s1a2b02_00a002', at(2), { name: 'handoff/for-bob', version: 2 }), 'second, longer note\n');
    await writeHandoff(
      repo,
      handoff('lh_s1a2b03_00a003', at(5), { name: 'handoff/notes.md', from: { user: 'bob', agent: 'codex', machine: 'b1' } }),
      'markdown note\n',
    );
    // A record without its content file is not an artifact (as `baton ls` reads the store).
    await writeFile(path.join(await localDir(repo), 'lh_s1a2b04_00a004.json'), JSON.stringify(handoff('lh_s1a2b04_00a004', at(9)), null, 2));
    // Unrelated files are ignored.
    await writeFile(path.join(await localDir(repo), 'notes.txt'), 'not a handoff\n');

    const report = await runLocalSpaceStats(repo);
    assert.equal(report.source, 'local');
    assert.equal(report.space, 'local');
    assert.equal(report.hub, null);
    assert.equal(report.artifacts, 2); // handoff/for-bob (v1, v2) and handoff/notes.md
    assert.equal(report.versions, 3);
    assert.equal(report.bytes, 'first note\n'.length + 'second, longer note\n'.length + 'markdown note\n'.length);
    assert.equal(report.publishers, 2);
    assert.equal(report.users, 2);
    assert.equal(report.agents, 2);
    assert.equal(report.machines, 2);
    assert.equal(report.first_activity, at(0));
    assert.equal(report.last_activity, at(5));
    assert.equal(report.truncated, false);
    assert.equal(report.listed, 3);
    // Names without an extension are text/plain (as a hub stores a handoff name); notes.md is md.
    assert.deepEqual(report.top_file_types, [
      { type: 'text/plain', bundles: 1, versions: 2, bytes: 'first note\n'.length + 'second, longer note\n'.length },
      { type: 'md', bundles: 1, versions: 1, bytes: 'markdown note\n'.length },
    ]);
    assert.deepEqual(report.top_publishers.map((p) => [p.who, p.bundles, p.versions]), [
      ['alice/claude-code@a1', 1, 2],
      ['bob/codex@b1', 1, 1],
    ]);
    assert.deepEqual(report.top_agents.map((a) => [a.label, a.versions]), [
      ['Claude Code', 2],
      ['Codex', 1],
    ]);

    // --space local is the local store; any other space is refused rather than guessed at.
    assert.deepEqual(await runLocalSpaceStats(repo, { space: 'local' }), report);
    assert.deepEqual(await runLocalSpaceStats(repo, { space: ' local ' }), report);
    const err = await runLocalSpaceStats(repo, { space: 'team' }).catch((e: unknown) => e);
    assert.match((err as Error).message, /^Unknown space "team": baton space-stats reads this repository's local store \(space "local"\)/);

    // An empty git repository is an empty space; a folder outside git is an error (as `baton ls` reads it).
    const empty = await gitRepo('baton-space-stats-empty-');
    try {
      const none = await runLocalSpaceStats(empty);
      assert.equal(none.artifacts, 0);
      assert.equal(none.versions, 0);
      assert.equal(none.first_activity, null);
      assert.deepEqual(none.top_publishers, []);
      const plain = await scratch('baton-space-stats-plain-');
      try {
        await assert.rejects(() => runLocalSpaceStats(plain), /not inside a git checkout/);
      } finally {
        await rm(plain, { recursive: true, force: true });
      }
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('runHubSpaceStats asks the space overview and the listing together; --space must match the token\'s space', async () => {
  const listed = fixtureArtifacts();
  const overview = {
    space: { id: '0123456789', name: 'team space', created_at: '2026-12-20T07:00:00.000Z' },
    role: 'write',
    you: who('alice', 'claude-code', 'a1'),
    hub: 'http://hub.invalid',
    stats: { artifacts: 4, versions: 5, bytes: 10000, users: 4, agents: 5, machines: 4 },
    members: [],
  };
  const up = fakeClient((url) => {
    if (url.pathname === '/v1/space') return json(overview);
    if (url.pathname === '/v1/artifacts') return json({ artifacts: listed, seq: 5 });
    return json({ error: { code: 'not_found', message: 'no' } }, 404);
  });
  const report = await runHubSpaceStats(up.client);
  // One round of two requests: the space's own counts and the newest 500 versions.
  assert.deepEqual(up.calls.sort(), ['/v1/artifacts?limit=500&all_versions=1', '/v1/space']);
  assert.equal(report.source, 'hub');
  assert.equal(report.space, 'team space');
  assert.equal(report.hub, 'http://hub.invalid');
  // Headline counts are the hub's own (its roster: 4 users, 5 agents, 4 machines); the breakdown counts publishers.
  assert.equal(report.artifacts, 4);
  assert.equal(report.versions, 5);
  assert.equal(report.bytes, 10000);
  assert.equal(report.publishers, 3);
  assert.equal(report.users, 2);
  assert.equal(report.agents, 2);
  assert.equal(report.machines, 2);
  assert.equal(report.truncated, false);
  assert.equal(report.top_file_types[0]!.type, 'md');

  // --space takes the token's space name or id; anything else is a clear error.
  assert.equal((await runHubSpaceStats(up.client, { space: 'team space' })).space, 'team space');
  assert.equal((await runHubSpaceStats(up.client, { space: '0123456789' })).space, 'team space');
  const wrong = await runHubSpaceStats(up.client, { space: 'other' }).catch((e: unknown) => e);
  assert.equal((wrong as Error).message, 'Unknown space "other": this token reads space "team space" (0123456789) on http://hub.invalid.');
  // `local` is this repository's handoffs, read with --local, not a hub space: refused before any request.
  const local = await runHubSpaceStats(up.client, { space: 'local' }).catch((e: unknown) => e);
  assert.equal((local as Error).message, 'Space "local" is this repository\'s handoffs, not a hub space. Pass --local to read them while a hub is set up.');

  // A space with more versions than the listing returns is marked truncated; the counts stay the hub's.
  const big = fakeClient((url) => {
    if (url.pathname === '/v1/space') return json({ ...overview, stats: { ...overview.stats, artifacts: 300, versions: 612, bytes: 99999 } });
    return json({ artifacts: listed, seq: 612 });
  });
  const capped = await runHubSpaceStats(big.client);
  assert.equal(capped.artifacts, 300);
  assert.equal(capped.versions, 612);
  assert.equal(capped.bytes, 99999);
  assert.equal(capped.truncated, true);
  assert.equal(capped.listed, 5);
  assert.equal(capped.publishers, 3);
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let nonGit = '';
let emptyRepo = '';
let maskRepo = '';
let hub: RunningHub;
let aliceCfg = '';
let bobCfg = '';
let carolCfg = '';
let invite = '';
let readInvite = '';
let spaceId = '';

const HANDOFFS = {
  h1: 'lh_s2a2b01_00b001',
  h2: 'lh_s2a2b02_00b002',
  h3: 'lh_s2a2b03_00b003',
  mask: 'lh_s2a2b50_00b050',
};

function env(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  const base: Record<string, string | undefined> = {
    ...out,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    ...extra,
  };
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  return base as Record<string, string>;
}

function baton(args: string[], extra: Record<string, string | undefined> = {}, cwd = repo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function pushText(cfg: string, name: string, content: string, file: string): Promise<void> {
  await writeFile(file, content);
  const r = await baton(['push', file, '--name', name], { BATON_CONFIG: cfg });
  assert.equal(r.code, 0, r.stderr);
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-space-stats-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  nonGit = path.join(dir, 'plain');
  emptyRepo = path.join(dir, 'empty-repo');
  maskRepo = path.join(dir, 'masked');
  for (const d of [home, repo, other, nonGit, emptyRepo, maskRepo]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(emptyRepo, 'init', '--quiet', '-b', 'main');
  git(maskRepo, 'init', '--quiet', '-b', 'main');

  const t = Date.parse('2026-12-24T10:00:00.000Z');
  const at = (hours: number) => new Date(t + hours * HOUR).toISOString();
  await writeHandoff(repo, handoff(HANDOFFS.h1, at(0), { name: 'handoff/for-bob', version: 1, to: 'codex' }), 'first note\n');
  await writeHandoff(repo, handoff(HANDOFFS.h2, at(3), { name: 'handoff/for-bob', version: 2, to: 'codex' }), 'second note\n');
  await writeHandoff(
    repo,
    handoff(HANDOFFS.h3, at(6), { name: 'handoff/notes.md', from: { user: 'bob', agent: 'codex', machine: 'b1' } }),
    'markdown note\n',
  );
  await writeHandoff(
    maskRepo,
    handoff(HANDOFFS.mask, at(1), {
      name: `handoff/for-bob ${SECRET} /Users/me/notes.txt`,
      from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    }),
    'masked note\n',
  );

  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  aliceCfg = path.join(dir, 'alice.json');
  bobCfg = path.join(dir, 'bob.json');
  carolCfg = path.join(dir, 'carol.json');
  const init = await baton(['init', 'team space', '--hub', hub.url, '--user', 'alice', '--agent', 'claude-code', '--machine', 'a1'], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(init.code, 0, init.stderr);
  const lines = init.stdout.split('\n');
  const writeLine = lines.findIndex((l) => l.includes('#t=bt_'));
  invite = lines[writeLine]!.slice(lines[writeLine]!.indexOf('http')).trim();
  readInvite = lines[writeLine + 2]!.slice(lines[writeLine + 2]!.indexOf('http')).trim();
  assert.notEqual(readInvite, invite);
  const joined = await baton(['join', invite, '--user', 'bob', '--agent', 'codex', '--machine', 'b1'], { BATON_CONFIG: bobCfg }, other);
  assert.equal(joined.code, 0, joined.stderr);
  const joinedRead = await baton(['join', readInvite, '--user', 'carol', '--agent', 'gemini', '--machine', 'c1'], { BATON_CONFIG: carolCfg }, other);
  assert.equal(joinedRead.code, 0, joinedRead.stderr);
  const space = await baton(['whoami', '--json'], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(space.code, 0, space.stderr);
  spaceId = (JSON.parse(space.stdout) as { space: { id: string } }).space.id;

  // Alice publishes notes.md twice and a PNG; Bob publishes a text handoff.
  await pushText(aliceCfg, 'docs/notes.md', '# Notes\n', path.join(dir, 'notes1.md'));
  await pushText(aliceCfg, 'docs/notes.md', '# Notes\n\nship it\n', path.join(dir, 'notes2.md'));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
  const pngFile = path.join(dir, 'shot.png');
  await writeFile(pngFile, png);
  const pushedPng = await baton(['push', pngFile, '--name', 'img/shot.png'], { BATON_CONFIG: aliceCfg });
  assert.equal(pushedPng.code, 0, pushedPng.stderr);
  await pushText(bobCfg, 'handoff/for-carol', 'handoff for carol\n', path.join(dir, 'handoff.txt'));
});

after(async () => {
  await hub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const PUSHED_BYTES = Buffer.byteLength('# Notes\n') + Buffer.byteLength('# Notes\n\nship it\n') + 208 + Buffer.byteLength('handoff for carol\n');

test('CLI: space-stats with no hub reads this repository\'s handoffs as text and --json, and writes nothing', async () => {
  const store = await localDir(repo);
  const before = await Promise.all(Object.values(HANDOFFS).map((id) => readFile(path.join(store, `${id}.json`), 'utf8').catch(() => '')));
  const statusBefore = git(repo, 'status', '--porcelain');

  const expected = {
    source: 'local',
    space: 'local',
    hub: null,
    artifacts: 2,
    versions: 3,
    bytes: Buffer.byteLength('first note\n') + Buffer.byteLength('second note\n') + Buffer.byteLength('markdown note\n'),
    publishers: 2,
    users: 2,
    agents: 2,
    machines: 2,
    first_activity: new Date(Date.parse('2026-12-24T10:00:00.000Z')).toISOString(),
    last_activity: new Date(Date.parse('2026-12-24T16:00:00.000Z')).toISOString(),
    top_publishers: [
      { who: 'alice/claude-code@a1', bundles: 1, versions: 2, bytes: Buffer.byteLength('first note\n') + Buffer.byteLength('second note\n'), first: new Date(Date.parse('2026-12-24T10:00:00.000Z')).toISOString(), last: new Date(Date.parse('2026-12-24T13:00:00.000Z')).toISOString() },
      { who: 'bob/codex@b1', bundles: 1, versions: 1, bytes: Buffer.byteLength('markdown note\n'), first: new Date(Date.parse('2026-12-24T16:00:00.000Z')).toISOString(), last: new Date(Date.parse('2026-12-24T16:00:00.000Z')).toISOString() },
    ],
    top_agents: [
      { agent: 'claude-code', label: 'Claude Code', bundles: 1, versions: 2, bytes: Buffer.byteLength('first note\n') + Buffer.byteLength('second note\n') },
      { agent: 'codex', label: 'Codex', bundles: 1, versions: 1, bytes: Buffer.byteLength('markdown note\n') },
    ],
    top_file_types: [
      { type: 'text/plain', bundles: 1, versions: 2, bytes: Buffer.byteLength('first note\n') + Buffer.byteLength('second note\n') },
      { type: 'md', bundles: 1, versions: 1, bytes: Buffer.byteLength('markdown note\n') },
    ],
    truncated: false,
    listed: 3,
  };

  const text = await baton(['space-stats']);
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stderr, '');
  assert.equal(
    text.stdout,
    [
      "Local space (this repository's handoffs, .git/baton/handoffs)",
      `  Bundles      2 (3 versions, ${expected.bytes} B)`,
      '  Publishers   2 (2 users, 2 agents, 2 machines)',
      '  Activity     2026-12-24 10:00 UTC → 2026-12-24 16:00 UTC',
      '  Top file types',
      `    text/plain  1 bundle, 2 versions, ${expected.top_file_types[0]!.bytes} B`,
      `    md          1 bundle, 1 version, ${expected.top_file_types[1]!.bytes} B`,
      '  Top publishers',
      '    alice/claude-code@a1  1 bundle, 2 versions, 23 B',
      '    bob/codex@b1          1 bundle, 1 version, 14 B',
      '  Top agents',
      '    Claude Code  1 bundle, 2 versions, 23 B',
      '    Codex        1 bundle, 1 version, 14 B',
    ].join('\n') + '\n',
  );

  const parsed = await baton(['space-stats', '--json']);
  assert.equal(parsed.code, 0, parsed.stderr);
  assert.deepEqual(JSON.parse(parsed.stdout), expected);
  assert.deepEqual(Object.keys(JSON.parse(parsed.stdout) as object), Object.keys(expected));

  // --repo reads another folder's store from anywhere; --space local names it and another space is refused.
  const elsewhere = await baton(['space-stats', '--json', '--repo', repo], {}, other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.deepEqual(JSON.parse(elsewhere.stdout), expected);
  const named = await baton(['space-stats', '--json', '--space', 'local']);
  assert.equal(named.code, 0, named.stderr);
  assert.deepEqual(JSON.parse(named.stdout), expected);
  const badSpace = await baton(['space-stats', '--space', 'team']);
  assert.equal(badSpace.code, 1);
  assert.match(badSpace.stderr, /^baton: Unknown space "team": baton space-stats reads this repository's local store \(space "local"\)/);

  // An empty git repository prints one line (exit 0); --json has zeros.
  const empty = await baton(['space-stats', '--repo', emptyRepo], {}, other);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout, "Local space (this repository's handoffs, .git/baton/handoffs)\n  No handoffs yet.\n");
  const emptyJson = await baton(['space-stats', '--json', '--repo', emptyRepo], {}, other);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  const zero = JSON.parse(emptyJson.stdout) as SpaceStatsReport;
  assert.equal(zero.artifacts, 0);
  assert.equal(zero.versions, 0);
  assert.equal(zero.first_activity, null);
  assert.deepEqual(zero.top_file_types, []);

  // No hub and not a git checkout: the same helpful error `baton ls` gives, naming this command.
  const plain = await baton(['space-stats', '--repo', nonGit], {}, other);
  assert.equal(plain.code, 1);
  assert.ok(plain.stderr.includes('With no hub, `baton space-stats` reads the handoffs kept in a repository (--repo DIR)'), plain.stderr);

  // Secrets and home folders are masked in text and JSON.
  const masked = await baton(['space-stats', '--json', '--repo', maskRepo], {}, other);
  assert.equal(masked.code, 0, masked.stderr);
  noLeaks(masked.stdout);
  const maskedReport = JSON.parse(masked.stdout) as SpaceStatsReport;
  assert.equal(maskedReport.top_publishers[0]!.who, 'alice/claude-code@~/laptop');
  assert.equal(maskedReport.top_file_types[0]!.type, 'txt'); // the name's last segment is notes.txt
  const maskedText = await baton(['space-stats', '--repo', maskRepo], {}, other);
  assert.equal(maskedText.code, 0, maskedText.stderr);
  noLeaks(maskedText.stdout);
  assert.ok(maskedText.stdout.includes('alice/claude-code@~/laptop'), maskedText.stdout);

  // Read-only: the store and the working tree are untouched.
  const afterFiles = await Promise.all(Object.values(HANDOFFS).map((id) => readFile(path.join(store, `${id}.json`), 'utf8').catch(() => '')));
  assert.deepEqual(afterFiles, before);
  assert.equal(git(repo, 'status', '--porcelain'), statusBefore);
});

test('CLI: space-stats through a hub (write or read-only token) shows the space\'s stats; --space, --local and errors', async () => {
  const expected = {
    source: 'hub',
    space: 'team space',
    hub: hub.url,
    artifacts: 3,
    versions: 4,
    bytes: PUSHED_BYTES,
    publishers: 2,
    users: 2,
    agents: 2,
    machines: 2,
    first_activity: null,
    last_activity: null,
    top_publishers: [
      { who: 'alice/claude-code@a1', bundles: 2, versions: 3, bytes: PUSHED_BYTES - Buffer.byteLength('handoff for carol\n'), first: null, last: null },
      { who: 'bob/codex@b1', bundles: 1, versions: 1, bytes: Buffer.byteLength('handoff for carol\n'), first: null, last: null },
    ],
    top_agents: [
      { agent: 'claude-code', label: 'Claude Code', bundles: 2, versions: 3, bytes: PUSHED_BYTES - Buffer.byteLength('handoff for carol\n') },
      { agent: 'codex', label: 'Codex', bundles: 1, versions: 1, bytes: Buffer.byteLength('handoff for carol\n') },
    ],
    top_file_types: [
      { type: 'md', bundles: 1, versions: 2, bytes: Buffer.byteLength('# Notes\n') + Buffer.byteLength('# Notes\n\nship it\n') },
      { type: 'png', bundles: 1, versions: 1, bytes: 208 },
      { type: 'text/plain', bundles: 1, versions: 1, bytes: Buffer.byteLength('handoff for carol\n') },
    ],
    truncated: false,
    listed: 4,
  };

  const alice = await baton(['space-stats', '--json'], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(alice.code, 0, alice.stderr);
  assert.equal(alice.stderr, '');
  const parsed = JSON.parse(alice.stdout) as SpaceStatsReport;
  assert.deepEqual(Object.keys(parsed), Object.keys(expected));
  // First and last activity are the oldest and newest publish of the listing.
  assert.equal(typeof parsed.first_activity, 'string');
  assert.equal(typeof parsed.last_activity, 'string');
  assert.ok(parsed.first_activity! <= parsed.last_activity!, `${parsed.first_activity} <= ${parsed.last_activity}`);
  assert.ok(parsed.first_activity! >= '2026-12-24T00:00:00.000Z' && parsed.last_activity! <= new Date().toISOString());
  const strip = (r: SpaceStatsReport): SpaceStatsReport => ({ ...r, first_activity: null, last_activity: null, top_publishers: r.top_publishers.map((p) => ({ ...p, first: null, last: null })) });
  assert.deepEqual(strip(parsed), expected);
  // Each publisher's first and last publish sit inside the space's activity window.
  for (const p of parsed.top_publishers) assert.ok(parsed.first_activity! <= p.first! && p.first! <= p.last! && p.last! <= parsed.last_activity!);

  // A read-only token reads the same stats (GET /v1/space and GET /v1/artifacts both need only read access).
  const carol = await baton(['space-stats', '--json'], { BATON_CONFIG: carolCfg }, other);
  assert.equal(carol.code, 0, carol.stderr);
  assert.deepEqual(JSON.parse(carol.stdout), parsed);

  // Text: the space line, the totals and the top sections.
  const text = await baton(['space-stats'], { BATON_CONFIG: bobCfg }, other);
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stderr, '');
  const lines = text.stdout.trimEnd().split('\n');
  assert.equal(lines[0], `Space "team space" on ${hub.url} (hub)`);
  assert.equal(lines[1], `  Bundles      3 (4 versions, ${PUSHED_BYTES >= 1024 ? `${(PUSHED_BYTES / 1024).toFixed(1)} KB` : `${PUSHED_BYTES} B`})`);
  assert.equal(lines[2], '  Publishers   2 (2 users, 2 agents, 2 machines)');
  const activity = lines[3]!;
  assert.match(activity, /^  Activity     \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC → \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
  assert.deepEqual(lines.slice(4, 8), [
    '  Top file types',
    '    md          1 bundle, 2 versions, 25 B',
    '    png         1 bundle, 1 version, 208 B',
    '    text/plain  1 bundle, 1 version, 18 B',
  ]);
  assert.deepEqual(lines.slice(8, 11), [
    '  Top publishers',
    '    alice/claude-code@a1  2 bundles, 3 versions, 233 B',
    '    bob/codex@b1          1 bundle, 1 version, 18 B',
  ]);
  assert.deepEqual(lines.slice(11), [
    '  Top agents',
    '    Claude Code  2 bundles, 3 versions, 233 B',
    '    Codex        1 bundle, 1 version, 18 B',
  ]);
  noLeaks(text.stdout);

  // --space names the token's space by name or id.
  const byName = await baton(['space-stats', '--json', '--space', 'team space'], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(byName.code, 0, byName.stderr);
  assert.deepEqual(JSON.parse(byName.stdout), parsed);
  const byId = await baton(['space-stats', '--json', '--space', spaceId], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(byId.code, 0, byId.stderr);
  assert.deepEqual(JSON.parse(byId.stdout), parsed);
  const wrong = await baton(['space-stats', '--space', 'another'], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(wrong.code, 1);
  assert.equal(wrong.stderr, `baton: Unknown space "another": this token reads space "team space" (${spaceId}) on ${hub.url}.\n`);
  const local = await baton(['space-stats', '--space', 'local'], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(local.code, 1);
  assert.ok(local.stderr.includes('Pass --local to read them while a hub is set up.'), local.stderr);

  // --local reads this repository's handoffs even while a hub is set up.
  const forced = await baton(['space-stats', '--local', '--json', '--repo', repo], { BATON_CONFIG: aliceCfg }, other);
  assert.equal(forced.code, 0, forced.stderr);
  const forcedReport = JSON.parse(forced.stdout) as SpaceStatsReport;
  assert.equal(forcedReport.source, 'local');
  assert.equal(forcedReport.space, 'local');
  assert.equal(forcedReport.artifacts, 2);
  assert.equal(forcedReport.versions, 3);

  // --help lists the command.
  const help = await baton(['--help'], {}, other);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('  space-stats            the space\'s stats:'), help.stdout);
  assert.ok(help.stdout.includes('Artifacts (with no hub set up, ls, space-stats and pull read the handoffs kept in this repository)'), help.stdout);
});
