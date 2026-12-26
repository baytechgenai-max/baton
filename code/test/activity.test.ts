import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import type { ActivityResponse } from 'baton-protocol';
import { ACTIVITY_LIMITS, buildActivity, renderActivity } from '../src/activity.js';
import type { ActivityReport } from '../src/activity.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton activity`: the space's stored event log as a chronological timeline — who joined,
 * published, acknowledged or deleted an artifact, oldest first — from `GET /v1/activity`.
 * Read-only, masked as in the brief.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

const A = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const B = { user: 'bob', agent: 'codex', machine: 'b1' };
const SPACE = { id: 'sp00000000', name: 'team space', created_at: '2026-12-26T09:00:00.000Z' };

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

function fixtureResponse(): ActivityResponse {
  return {
    space: SPACE,
    events: [
      { action: 'joined', at: '2026-12-26T10:00:00.000Z', actor: A },
      { action: 'published', at: '2026-12-26T10:00:00.000Z', actor: A, name: 'handoff/for-bob', version: 1, to: 'bob/codex' },
      { action: 'joined', at: '2026-12-26T10:05:00.000Z', actor: B },
      { action: 'acked', at: '2026-12-26T10:05:00.000Z', actor: B, name: 'handoff/for-bob', version: 1, note: 'resumed' },
      { action: 'deleted', at: '2026-12-26T10:06:00.000Z', actor: A, name: 'handoff/for-bob', version: 1 },
    ],
    total: 5,
  };
}

const expectedEvents = [
  { action: 'joined', at: '2026-12-26T10:00:00.000Z', actor: 'alice/claude-code@a1' },
  { action: 'published', at: '2026-12-26T10:00:00.000Z', actor: 'alice/claude-code@a1', name: 'handoff/for-bob', version: 1, to: 'bob/codex' },
  { action: 'joined', at: '2026-12-26T10:05:00.000Z', actor: 'bob/codex@b1' },
  { action: 'acked', at: '2026-12-26T10:05:00.000Z', actor: 'bob/codex@b1', name: 'handoff/for-bob', version: 1, note: 'resumed' },
  { action: 'deleted', at: '2026-12-26T10:06:00.000Z', actor: 'alice/claude-code@a1', name: 'handoff/for-bob', version: 1 },
];

// ---------------------------------------------------------------------------------------------
// Unit

test('buildActivity masks and caps nothing it should not, and gives the exact JSON shape', () => {
  const report = buildActivity(fixtureResponse());
  assert.deepEqual(report, { space: { id: 'sp00000000', name: 'team space' }, events: expectedEvents, total: 5 });
  // joined events carry only action, at and actor; the rest carry what the log had.
  for (const item of report.events) {
    if (item.action === 'joined') assert.deepEqual(Object.keys(item), ['action', 'at', 'actor']);
  }
  assert.deepEqual(Object.keys(report.events[1]!), ['action', 'at', 'actor', 'name', 'version', 'to']);
  assert.deepEqual(Object.keys(report.events[3]!), ['action', 'at', 'actor', 'name', 'version', 'note']);
  assert.deepEqual(Object.keys(report.events[4]!), ['action', 'at', 'actor', 'name', 'version']);
});

test('buildActivity --limit keeps the newest N events, oldest first, with total over the whole log', () => {
  for (const [limit, last] of [
    [1, [expectedEvents[4]]],
    [2, [expectedEvents[3], expectedEvents[4]]],
    [5, expectedEvents],
    [50, expectedEvents],
  ] as const) {
    const report = buildActivity(fixtureResponse(), { limit });
    assert.deepEqual(report.events, last, `limit ${limit}`);
    assert.equal(report.total, 5);
  }
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => buildActivity(fixtureResponse(), { limit: bad }), /--limit must be a positive whole number\./);
  }
  // Nothing in the log: an empty report, not an error.
  assert.deepEqual(buildActivity({ space: SPACE, events: [], total: 0 }), { space: { id: 'sp00000000', name: 'team space' }, events: [], total: 0 });
});

test('renderActivity prints a header, then one aligned line per event with its detail', () => {
  const report = buildActivity(fixtureResponse());
  assert.equal(
    renderActivity(report),
    [
      'Activity in "team space" (5 events):',
      '2026-12-26T10:00:00.000Z  alice/claude-code@a1  joined',
      '2026-12-26T10:00:00.000Z  alice/claude-code@a1  published  handoff/for-bob v1 -> bob/codex',
      '2026-12-26T10:05:00.000Z  bob/codex@b1          joined',
      '2026-12-26T10:05:00.000Z  bob/codex@b1          acked      handoff/for-bob v1  "resumed"',
      '2026-12-26T10:06:00.000Z  alice/claude-code@a1  deleted    handoff/for-bob v1',
    ].join('\n'),
  );
  // No trailing spaces on a join line.
  for (const line of renderActivity(report).split('\n')) assert.equal(line, line.trimEnd());
  // --limit header says how many of how many, and keeps the newest events oldest first.
  const limited = renderActivity(buildActivity(fixtureResponse(), { limit: 2 }));
  assert.equal(
    limited,
    [
      'Activity in "team space" (last 2 of 5 events):',
      '2026-12-26T10:05:00.000Z  bob/codex@b1          acked      handoff/for-bob v1  "resumed"',
      '2026-12-26T10:06:00.000Z  alice/claude-code@a1  deleted    handoff/for-bob v1',
    ].join('\n'),
  );
  // One event: singular; a deleted artifact the log no longer names has no detail.
  const one: ActivityReport = buildActivity({
    space: SPACE,
    events: [{ action: 'deleted', at: '2026-12-26T10:06:00.000Z', actor: A }],
    total: 1,
  });
  assert.equal(renderActivity(one), ['Activity in "team space" (1 event):', '2026-12-26T10:06:00.000Z  alice/claude-code@a1  deleted'].join('\n'));
  // Nothing yet.
  assert.equal(renderActivity(buildActivity({ space: { ...SPACE, name: 'quiet' }, events: [], total: 0 })), 'No activity in "quiet" yet.');
});

test('buildActivity masks secrets and home folders and caps long text in every field', () => {
  const res: ActivityResponse = {
    space: { id: 'sp1', name: `team ${SECRET} /Users/me/notes`, created_at: '' },
    events: [
      { action: 'published', at: '2026-12-26T10:00:00.000Z', actor: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' }, name: `handoff/for-bob ${SECRET}`, version: 1, to: `/Users/me/${SECRET}` },
      { action: 'acked', at: '2026-12-26T10:01:00.000Z', actor: B, name: 'handoff/for-bob', version: 1, note: `resumed in /Users/me/app with ${SECRET}` },
    ],
    total: 2,
  };
  const report = buildActivity(res);
  assert.equal(report.space.name, 'team gh_*** ~/notes');
  assert.equal(report.events[0]!.actor, 'alice/claude-code@~/laptop');
  assert.equal(report.events[0]!.name, 'handoff/for-bob gh_***');
  assert.equal(report.events[0]!.to, '~/gh_***');
  assert.equal(report.events[1]!.note, 'resumed in ~/app with gh_***');
  const text = renderActivity(report);
  const json = JSON.stringify(report);
  for (const out of [text, json]) {
    noLeaks(out);
    assert.ok(!out.includes(SECRET), `secret leaked into:\n${out}`);
    assert.ok(!out.includes('/Users/me'), `home path leaked into:\n${out}`);
    assert.ok(out.includes('gh_***'));
  }
  // Long text is capped with an ellipsis.
  const long = buildActivity({
    space: { id: 'sp1', name: 'x'.repeat(500), created_at: '' },
    events: [
      {
        action: 'acked',
        at: '2026-12-26T10:00:00.000Z',
        actor: { user: 'u'.repeat(500), agent: 'a', machine: 'm' },
        name: 'n'.repeat(500),
        version: 1,
        note: 'z'.repeat(500),
        to: 't'.repeat(500),
      },
    ],
    total: 1,
  });
  assert.equal(long.space.name.length, ACTIVITY_LIMITS.space);
  assert.ok(long.space.name.endsWith('…'));
  assert.equal(long.events[0]!.actor.length, ACTIVITY_LIMITS.who);
  assert.equal(long.events[0]!.name!.length, ACTIVITY_LIMITS.name);
  assert.equal(long.events[0]!.note!.length, ACTIVITY_LIMITS.note);
  // `to` is only kept on a publish; acked drops it.
  assert.equal(long.events[0]!.to, undefined);
  assert.equal(buildActivity({ ...res, events: [{ ...res.events[0]!, to: 't'.repeat(500) }], total: 1 }).events[0]!.to!.length, ACTIVITY_LIMITS.to);
});

// ---------------------------------------------------------------------------------------------
// The CLI, against a real hub

let dir = '';
let home = '';
let hub: RunningHub;
let aliceConfig = '';
let bobConfig = '';
let maskAlice = '';
let maskBob = '';
const INVITE: { value: string } = { value: '' };

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function baton(args: string[], config = aliceConfig, extra: Record<string, string> = {}): Promise<Result> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CLAUDECODE') || k === 'CODEX_THREAD_ID') continue;
    env[k] = v;
  }
  return new Promise((resolve) => {
    execFile(process.execPath, [...cli, ...args], { env: { ...env, HOME: home, USERPROFILE: home, ...(config ? { BATON_CONFIG: config } : {}), ...extra }, cwd: dir }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, stdout, stderr });
    });
  });
}

async function makeSpace(name: string, a: string, b: string): Promise<string> {
  const init = await baton(['init', name, '--hub', hub.url, '--user', 'alice', '--agent', 'claude-code', '--machine', 'a1'], a);
  assert.equal(init.code, 0, init.stderr);
  const invite = /(http\S+#t=bt_\S+)/.exec(init.stdout)?.[1];
  assert.ok(invite, init.stdout);
  const joined = await baton(['join', invite, '--user', 'bob', '--agent', 'codex', '--machine', 'b1'], b);
  assert.equal(joined.code, 0, joined.stderr);
  return invite;
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-activity-cli-'));
  home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  aliceConfig = path.join(dir, 'alice.json');
  bobConfig = path.join(dir, 'bob.json');
  maskAlice = path.join(dir, 'mask-alice.json');
  maskBob = path.join(dir, 'mask-bob.json');
  INVITE.value = await makeSpace('team space', aliceConfig, bobConfig);
  await makeSpace('masked space', maskAlice, maskBob);
  await writeFile(path.join(dir, 'notes.md'), '# Notes\n\nship it\n');
});

after(async () => {
  await hub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: an empty space prints "No activity ... yet." (exit 0), in text and JSON', async () => {
  const text = await baton(['activity']);
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stderr, '');
  assert.equal(text.stdout, 'No activity in "team space" yet.\n');
  const json = await baton(['activity', '--json']);
  assert.equal(json.code, 0, json.stderr);
  const parsed = JSON.parse(json.stdout) as ActivityReport;
  assert.deepEqual(Object.keys(parsed), ['space', 'events', 'total']);
  assert.deepEqual(parsed.events, []);
  assert.equal(parsed.total, 0);
  assert.equal(parsed.space.name, 'team space');
  assert.match(parsed.space.id, /^[a-z0-9]{10}$/);
});

test('CLI: activity prints the stored log oldest first — joined, published, acked, deleted — and changes nothing', async () => {
  // Alice publishes a handoff to Bob's Codex, Bob acknowledges it with a note, Alice deletes it.
  const pushed = await baton(['push', path.join(dir, 'notes.md'), '--name', 'handoff/for-bob', '--to', 'bob/codex', '-m', 'read me', '--json']);
  assert.equal(pushed.code, 0, pushed.stderr);
  const id = (JSON.parse(pushed.stdout) as { artifact: { id: string } }).artifact.id;
  const acked = await baton(['ack', id, 'resumed here'], bobConfig);
  assert.equal(acked.code, 0, acked.stderr);
  const removed = await baton(['rm', id]);
  assert.equal(removed.code, 0, removed.stderr);

  const json = await baton(['activity', '--json']);
  assert.equal(json.code, 0, json.stderr);
  assert.equal(json.stderr, '');
  const report = JSON.parse(json.stdout) as ActivityReport;
  assert.deepEqual(Object.keys(report), ['space', 'events', 'total']);
  assert.equal(report.space.name, 'team space');
  assert.equal(report.total, report.events.length);
  assert.equal(report.events.length, 5);
  const who = (e: { actor: string }): string => e.actor;
  const find = (action: string, actor: string): number => report.events.findIndex((e) => e.action === action && who(e) === actor);
  const joinedAlice = find('joined', 'alice/claude-code@a1');
  const joinedBob = find('joined', 'bob/codex@b1');
  const publishedAt = find('published', 'alice/claude-code@a1');
  const ackedAt = find('acked', 'bob/codex@b1');
  const deletedAt = find('deleted', 'alice/claude-code@a1');
  assert.equal(joinedAlice, 0, JSON.stringify(report.events));
  assert.ok(publishedAt > joinedAlice && ackedAt > publishedAt && deletedAt > ackedAt, JSON.stringify(report.events));
  assert.ok(joinedBob >= 0 && joinedBob < ackedAt, JSON.stringify(report.events));
  const published = report.events[publishedAt]!;
  const ackedItem = report.events[ackedAt]!;
  const deleted = report.events[deletedAt]!;
  assert.deepEqual(Object.keys(published), ['action', 'at', 'actor', 'name', 'version', 'to']);
  assert.equal(published.name, 'handoff/for-bob');
  assert.equal(published.version, 1);
  assert.equal(published.to, 'bob/codex');
  assert.equal((published as { seq?: number }).seq, undefined);
  assert.deepEqual(Object.keys(ackedItem), ['action', 'at', 'actor', 'name', 'version', 'note']);
  assert.equal(ackedItem.name, 'handoff/for-bob');
  assert.equal(ackedItem.note, 'resumed here');
  assert.deepEqual(Object.keys(deleted), ['action', 'at', 'actor', 'name', 'version']);
  for (const e of report.events) assert.equal(new Date(e.at).toISOString(), e.at, JSON.stringify(e));
  for (let i = 1; i < report.events.length; i++) assert.ok(report.events[i]!.at >= report.events[i - 1]!.at);
  assert.deepEqual(report.events[joinedAlice], { action: 'joined', at: published.at, actor: 'alice/claude-code@a1' });
  // The artifact's message and content never appear.
  assert.ok(!json.stdout.includes('read me'));
  assert.ok(!json.stdout.includes('ship it'));

  // Text: header, then one line per event, aligned, oldest first, detail after the action.
  const text = await baton(['activity']);
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stderr, '');
  const lines = text.stdout.trimEnd().split('\n');
  assert.equal(lines[0], 'Activity in "team space" (5 events):');
  assert.equal(lines[1], `${published.at}  alice/claude-code@a1  joined`);
  assert.match(lines[2]!, /^\d{4}-\d\d-\d\dT\S+ {2}alice\/claude-code@a1 {2}published {2}handoff\/for-bob v1 -> bob\/codex$/);
  assert.ok(text.stdout.includes('joined') && text.stdout.includes('handoff/for-bob v1 -> bob/codex'));
  assert.ok(text.stdout.includes('handoff/for-bob v1  "resumed here"'), text.stdout);
  assert.match(lines.at(-1)!, / {2}alice\/claude-code@a1 {2}deleted {4}handoff\/for-bob v1$/);
  for (const line of lines) assert.equal(line, line.trimEnd());
  assert.equal(lines.length, 6);

  // --limit N: the newest N, still oldest first, with the whole log's total.
  const limited = await baton(['activity', '--limit', '2', '--json']);
  assert.equal(limited.code, 0, limited.stderr);
  const limitedReport = JSON.parse(limited.stdout) as ActivityReport;
  assert.equal(limitedReport.total, 5);
  assert.deepEqual(limitedReport.events, report.events.slice(3));
  const limitedText = await baton(['activity', '--limit', '2']);
  assert.equal(limitedText.code, 0, limitedText.stderr);
  assert.equal(limitedText.stdout.split('\n')[0], 'Activity in "team space" (last 2 of 5 events):');
  assert.equal(limitedText.stdout.trimEnd().split('\n').length, 3);
  // A limit at or above the count shows everything as usual.
  assert.equal((await baton(['activity', '--limit', '50'])).stdout, text.stdout);

  // Read-only: the space's log did not change (a second read is identical), and nothing was written here.
  const again = await baton(['activity', '--json']);
  assert.deepEqual(JSON.parse(again.stdout), report);
  const refused = await baton(['activity', '--limit', '0']);
  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, '');
  assert.equal(refused.stderr, 'baton: --limit must be a positive whole number.\n');
  for (const bad of ['abc', '--limit=-1', '1.5']) {
    const r = await baton(bad.startsWith('--limit=') ? ['activity', bad] : ['activity', '--limit', bad]);
    assert.equal(r.code, 1, bad);
    assert.equal(r.stderr, 'baton: --limit must be a positive whole number.\n');
  }
});

test('CLI: activity masks secrets and home folders in text and JSON', async () => {
  const pushed = await baton(['push', path.join(dir, 'notes.md'), '--name', `handoff/for-bob ${SECRET}`, '--to', 'bob/codex', '--json'], maskAlice);
  assert.equal(pushed.code, 0, pushed.stderr);
  const id = (JSON.parse(pushed.stdout) as { artifact: { id: string } }).artifact.id;
  const acked = await baton(['ack', id, `resumed in /Users/me/app with ${SECRET}`], maskBob);
  assert.equal(acked.code, 0, acked.stderr);

  const text = await baton(['activity'], maskAlice);
  assert.equal(text.code, 0, text.stderr);
  const json = await baton(['activity', '--json'], maskAlice);
  assert.equal(json.code, 0, json.stderr);
  for (const out of [text.stdout, json.stdout]) {
    noLeaks(out);
    assert.ok(!out.includes(SECRET), `secret leaked into:\n${out}`);
    assert.ok(!out.includes('/Users/me'), `home path leaked into:\n${out}`);
    assert.ok(out.includes('gh_***'));
    assert.ok(out.includes('~/app'));
  }
  const report = JSON.parse(json.stdout) as ActivityReport;
  const published = report.events.find((e) => e.action === 'published')!;
  const ackedItem = report.events.find((e) => e.action === 'acked')!;
  assert.equal(published.name, 'handoff/for-bob gh_***');
  assert.equal(ackedItem.note, 'resumed in ~/app with gh_***');
  assert.ok(text.stdout.includes('handoff/for-bob gh_*** v1 -> bob/codex'), text.stdout);
  assert.ok(text.stdout.includes('"resumed in ~/app with gh_***"'), text.stdout);
});

test('CLI: activity without a space token says how to set one up; --help lists activity and its flags', async () => {
  const none = await baton(['activity'], '');
  assert.equal(none.code, 1);
  assert.equal(none.stdout, '');
  assert.match(none.stderr, /^baton: No space token configured\./);

  const help = await baton(['--help'], '');
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  activity\s+the space's stored event log as a chronological timeline, oldest first:$/m);
  assert.ok(help.stdout.includes('[--limit N] [--json]'), help.stdout);
  assert.ok(help.stdout.includes('[--json: { space: { id, name }, events: [{ action, at, actor, name?,'), help.stdout);
  assert.ok(help.stdout.includes('version?, to?, note? }], total }]'), help.stdout);
  assert.ok(help.stdout.includes('who published, acknowledged or deleted an artifact and who joined'), help.stdout);
  // `timeline` is still this folder's sessions: the two commands stay apart.
  assert.match(help.stdout, /^  timeline\s+this folder's agent sessions, oldest first/m);
});
