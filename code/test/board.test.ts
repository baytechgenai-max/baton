import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BOARD_DEFAULT_WIDTH, BOARD_LIMITS, BOARD_STATES, buildBoard, renderBoard, runBoard, shortBoardId } from '../src/board.js';
import type { BoardReport } from '../src/board.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton board`: the folder's local handoffs as a board by state (waiting, picked up, sent),
 * newest first in each column. Read-only, masked as in the brief.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const ago = (days: number, from = NOW): string => new Date(from - days * DAY).toISOString();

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

// Synthetic records: two waiting (newest first), one picked up, one sent.
const H1 = 'lh_m1a2b01_00a001';
const H2 = 'lh_m1a2b01_00a002';
const H3 = 'lh_m1a2b02_00a003';
const H4 = 'lh_m1a2b03_00a004';

function fixtureHandoffs(): LocalHandoff[] {
  // Deliberately out of order: buildBoard sorts newest first within each column.
  return [
    handoff(H2, ago(4), { name: 'handoff/for-erin', from: { user: 'bob', agent: 'codex', machine: 'b1' } }),
    handoff(H4, ago(3), {
      name: 'handoff/for-dave',
      from: { user: 'bob', agent: 'codex', machine: 'b1' },
      sent: { hub: 'http://127.0.0.1:8787', id: 'a3', name: 'handoff/for-dave', version: 1, at: ago(2.5), by: { user: 'bob', agent: 'codex', machine: 'b1' } },
    }),
    handoff(H1, ago(0.5), { name: 'handoff/for-bob', to: 'codex' }),
    handoff(H3, ago(2), {
      name: 'handoff/for-carol',
      picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(1.5), note: 'resumed' },
    }),
  ];
}

const ids = (report: BoardReport): Record<string, string[]> => Object.fromEntries(report.columns.map((c) => [c.state, c.items.map((i) => i.id)]));

// ---------------------------------------------------------------------------------------------
// Unit

test('buildBoard puts handoffs in their state column: newest first, counts, ages and the JSON shape', () => {
  const report = buildBoard(fixtureHandoffs(), { now: NOW });
  assert.deepEqual(report.columns.map((c) => c.state), ['waiting', 'picked_up', 'sent']);
  assert.deepEqual(report.columns.map((c) => c.count), [2, 1, 1]);
  assert.deepEqual(ids(report), { waiting: [H1, H2], picked_up: [H3], sent: [H4] });
  assert.equal(report.total, 4);

  assert.deepEqual(Object.keys(report), ['columns', 'total']);
  for (const c of report.columns) assert.deepEqual(Object.keys(c), ['state', 'count', 'items']);

  const [first, second] = report.columns[0]!.items;
  assert.deepEqual(Object.keys(first!), ['id', 'name', 'from', 'to', 'ageDays', 'createdAt']);
  assert.deepEqual(first, {
    id: H1,
    name: 'handoff/for-bob',
    from: 'alice/claude-code@a1',
    to: 'codex',
    ageDays: 0,
    createdAt: ago(0.5),
  });
  // No addressee: the `to` key is left out, as in `baton digest`.
  assert.deepEqual(Object.keys(second!), ['id', 'name', 'from', 'ageDays', 'createdAt']);
  assert.equal(second!.ageDays, 4);
  assert.equal(report.columns[1]!.items[0]!.ageDays, 2);
  assert.equal(report.columns[2]!.items[0]!.ageDays, 3);
  assert.equal(report.columns[2]!.items[0]!.from, 'bob/codex@b1');
});

test('buildBoard orders ties by id, floors ages, clamps a future timestamp to 0 and knows every state', () => {
  assert.deepEqual(BOARD_STATES, ['waiting', 'picked_up', 'sent']);
  const same = ago(1);
  const report = buildBoard(
    [
      handoff('lh_a_000001', same, { name: 'a' }),
      handoff('lh_a_000002', same, { name: 'b' }),
      handoff('lh_a_000003', ago(-2), { name: 'from-the-future' }),
      handoff('lh_a_000004', ago(1.9), { name: 'almost-two' }),
    ],
    { now: NOW },
  );
  assert.deepEqual(report.columns[0]!.items.map((i) => i.name), ['from-the-future', 'b', 'a', 'almost-two']);
  assert.deepEqual(report.columns[0]!.items.map((i) => i.ageDays), [0, 1, 1, 1]);
  // Picked up wins over sent if a record ever carries both, as in `baton digest`.
  const both = handoff('lh_a_000005', ago(1), {
    picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(0.5), note: 'resumed' },
    sent: { hub: 'http://127.0.0.1:8787', id: 'a1', name: 'handoff/for-bob', version: 1, at: ago(0.4), by: { user: 'bob', agent: 'codex', machine: 'b1' } },
  });
  assert.deepEqual(ids(buildBoard([both], { now: NOW })), { waiting: [], picked_up: ['lh_a_000005'], sent: [] });
  // An empty store still has all three columns.
  const empty = buildBoard([], { now: NOW });
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.columns, [
    { state: 'waiting', count: 0, items: [] },
    { state: 'picked_up', count: 0, items: [] },
    { state: 'sent', count: 0, items: [] },
  ]);
});

test('buildBoard masks secrets and home folders in the id, name, sender and addressee', () => {
  const report = buildBoard(
    [
      handoff('lh_a_000001', ago(1), {
        name: `handoff/for-bob ${SECRET} /Users/me/notes.txt`,
        from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
        to: `/Users/me/${SECRET}`,
      }),
    ],
    { now: NOW },
  );
  const card = report.columns[0]!.items[0]!;
  assert.equal(card.name, 'handoff/for-bob gh_*** ~/notes.txt');
  assert.equal(card.from, 'alice/claude-code@~/laptop');
  assert.equal(card.to, '~/gh_***');
  assert.equal(card.id, 'lh_a_000001');
  // The id goes through masking too (a home path in a hand-edited record).
  assert.equal(buildBoard([handoff('lh_a_/Users/me/x', ago(1))], { now: NOW }).columns[0]!.items[0]!.id, 'lh_a_~/x');
  const text = renderBoard(report, { width: 200 });
  const json = JSON.stringify(report);
  for (const out of [text, json]) {
    noLeaks(out);
    assert.ok(!out.includes(SECRET), `secret leaked into:\n${out}`);
    assert.ok(!out.includes('/Users/me'), `home path leaked into:\n${out}`);
    assert.ok(out.includes('gh_***'));
  }
  // A very long name is capped with an ellipsis.
  const long = buildBoard([handoff('lh_a_000001', ago(1), { name: 'x'.repeat(500) })], { now: NOW });
  assert.equal(long.columns[0]!.items[0]!.name.length, BOARD_LIMITS.name);
  assert.ok(long.columns[0]!.items[0]!.name.endsWith('…'));
});

test('renderBoard lays columns side by side when they fit and stacks them when they do not', () => {
  assert.equal(renderBoard(buildBoard([], { now: NOW })), 'No handoffs.');
  const report = buildBoard(fixtureHandoffs(), { now: NOW });

  const wide = renderBoard(report, { width: 200 });
  const wideLines = wide.split('\n');
  assert.match(wideLines[0]!, /^Waiting \(2\)\s+Picked up \(1\)\s+Sent \(1\)$/);
  assert.ok(wideLines[1]!.includes(shortBoardId(H1)), wideLines[1]);
  assert.ok(wideLines[1]!.includes(shortBoardId(H3)), wideLines[1]);
  assert.ok(wideLines[1]!.includes(shortBoardId(H4)), wideLines[1]);
  assert.ok(wide.includes(`  ${shortBoardId(H1)}  0d`));
  assert.ok(wide.includes('  handoff/for-bob'));
  assert.ok(wide.includes('  alice/claude-code@a1 -> codex'));
  assert.ok(wide.includes('  bob/codex@b1 -> anyone'));
  assert.ok(!wide.includes('lh_'), wide);
  assert.equal(shortBoardId(H1), 'm1a2b01_00a001');

  // Narrow (and the default 80): stacked sections, waiting first, a blank line between columns.
  for (const width of [20, BOARD_DEFAULT_WIDTH]) {
    const stacked = renderBoard(report, { width }).split('\n');
    assert.equal(stacked[0], 'Waiting (2)');
    const picked = stacked.indexOf('Picked up (1)');
    const sent = stacked.indexOf('Sent (1)');
    assert.ok(picked > 0 && sent > picked, stacked.join('\n'));
    assert.equal(stacked[picked - 1], '');
    assert.equal(stacked[sent - 1], '');
    assert.ok(stacked.slice(1, picked).join('\n').includes(shortBoardId(H1)));
    assert.ok(stacked.slice(1, picked).indexOf(`  ${shortBoardId(H1)}  0d`) < stacked.slice(1, picked).indexOf(`  ${shortBoardId(H2)}  4d`));
    assert.ok(stacked.slice(1, picked).indexOf(`  ${shortBoardId(H2)}  4d`) < stacked.slice(1, picked).indexOf('  handoff/for-erin'));
  }
  // No width given: the default is used (80), so a realistic board stacks.
  assert.equal(renderBoard(report), renderBoard(report, { width: BOARD_DEFAULT_WIDTH }));
  // An empty column shows (none) under its header; zero or negative widths fall back to the default.
  const partial = buildBoard([handoff(H1, ago(0.5))], { now: NOW });
  const text = renderBoard(partial, { width: 200 });
  assert.match(text.split('\n')[0]!, /^Waiting \(1\)\s+Picked up \(0\)\s+Sent \(0\)$/);
  assert.ok(text.includes('  (none)'), text);
  assert.equal(renderBoard(partial, { width: 0 }), renderBoard(partial));
});

test('runBoard reads the local store: newest first, unrelated files ignored, non-git and missing folders empty, bad space refused', async () => {
  const repo = await gitRepo('baton-board-run-');
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  for (const h of fixtureHandoffs()) await writeHandoff(repo, h);
  await writeFile(path.join(dir, 'notes.txt'), 'not a handoff\n');
  await writeFile(path.join(dir, 'lh_m1a2b09_00a009.json'), '{ broken\n');
  try {
    const report = await runBoard(repo, { now: NOW });
    assert.deepEqual(ids(report), { waiting: [H1, H2], picked_up: [H3], sent: [H4] });
    assert.equal(report.total, 4);
    assert.equal(report.columns[0]!.items[0]!.ageDays, 0);
    assert.equal(report.columns[0]!.items[1]!.ageDays, 4);

    const plain = await scratch('baton-board-plain-');
    const missing = path.join(plain, 'no-such-folder');
    try {
      assert.equal((await runBoard(plain)).total, 0);
      assert.equal((await runBoard(missing)).total, 0);
      // A file where a folder is expected is no store either.
      const file = path.join(plain, 'a-file');
      await writeFile(file, 'x');
      assert.equal((await runBoard(file)).total, 0);
    } finally {
      await rm(plain, { recursive: true, force: true });
    }

    assert.equal((await runBoard(repo, { space: 'local', now: NOW })).total, 4);
    const err = await runBoard(repo, { space: 'team' }).catch((e: unknown) => e);
    assert.equal(
      (err as Error).message,
      'Unknown space "team": baton board only reads this repository\'s local store (space "local"); it never reads a hub or another space.',
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let nonGit = '';
let maskRepo = '';
let files: string[] = [];

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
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
}

function baton(args: string[], cwd = repo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-board-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  nonGit = path.join(dir, 'plain');
  maskRepo = path.join(dir, 'masked');
  for (const d of [home, repo, other, nonGit, maskRepo]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(maskRepo, 'init', '--quiet', '-b', 'main');

  const t = Date.now();
  const at = (days: number) => new Date(t - days * DAY).toISOString();
  await writeHandoff(repo, handoff(H1, at(0.8), { name: 'handoff/for-bob', to: 'codex' }));
  await writeHandoff(repo, handoff(H2, at(1.9), { name: 'handoff/for-erin', from: { user: 'bob', agent: 'codex', machine: 'b1' } }));
  await writeHandoff(
    repo,
    handoff(H3, at(2.1), {
      name: 'handoff/for-carol',
      picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: at(1.5), note: 'resumed' },
    }),
  );
  await writeHandoff(
    repo,
    handoff(H4, at(3), {
      name: 'handoff/for-dave',
      from: { user: 'bob', agent: 'codex', machine: 'b1' },
      sent: { hub: 'http://127.0.0.1:8787', id: 'a3', name: 'handoff/for-dave', version: 1, at: at(2.5), by: { user: 'bob', agent: 'codex', machine: 'b1' } },
    }),
  );
  files = [H1, H2, H3, H4];

  await writeHandoff(
    maskRepo,
    handoff('lh_m1a2b50_00e050', at(1), {
      name: `handoff/for-bob ${SECRET} /Users/me/notes.txt`,
      from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
      to: `/Users/me/${SECRET}`,
    }),
  );
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: board prints the handoffs by state as text, newest first in each column, and changes nothing', async () => {
  const store = await localDir(repo);
  const beforeFiles = await Promise.all(files.map((id) => readFile(path.join(store, `${id}.json`), 'utf8')));
  const statusBefore = git(repo, 'status', '--porcelain');
  const r = await baton(['board']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  // Piped output has no terminal width, so it uses 80 and stacks the three sections.
  const lines = r.stdout.trimEnd().split('\n');
  const waiting = lines.indexOf('Waiting (2)');
  const picked = lines.indexOf('Picked up (1)');
  const sent = lines.indexOf('Sent (1)');
  assert.equal(waiting, 0, r.stdout);
  assert.ok(picked > waiting && sent > picked, r.stdout);
  assert.equal(lines[picked - 1], '');
  assert.equal(lines[sent - 1], '');
  assert.ok(lines[waiting + 1]!.startsWith('  m1a2b01_00a001  0d'), lines[waiting + 1]);
  assert.equal(lines[waiting + 2], '  handoff/for-bob');
  assert.equal(lines[waiting + 3], '  alice/claude-code@a1 -> codex');
  // Newest first: H1 (0.8 days) comes before H2 (1.9 days).
  assert.ok(r.stdout.indexOf(H1.slice(3)) < r.stdout.indexOf(H2.slice(3)));
  assert.ok(r.stdout.includes('  handoff/for-erin\n  bob/codex@b1 -> anyone'));
  assert.ok(lines[picked + 1]!.startsWith('  m1a2b02_00a003  2d'));
  assert.ok(r.stdout.includes('  handoff/for-carol'));
  assert.ok(r.stdout.includes('  alice/claude-code@a1 -> anyone'));
  assert.ok(lines[sent + 1]!.startsWith('  m1a2b03_00a004  3d'));
  assert.ok(r.stdout.endsWith('  bob/codex@b1 -> anyone\n'), r.stdout);
  noLeaks(r.stdout);

  // Read-only: the store and the working tree are untouched.
  const afterFiles = await Promise.all(files.map((id) => readFile(path.join(store, `${id}.json`), 'utf8')));
  assert.deepEqual(afterFiles, beforeFiles);
  assert.equal(git(repo, 'status', '--porcelain'), statusBefore);
});

test('CLI: board --json prints { columns, total } with the exact card shape', async () => {
  const r = await baton(['board', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const parsed = JSON.parse(r.stdout) as BoardReport;
  assert.deepEqual(Object.keys(parsed), ['columns', 'total']);
  assert.equal(parsed.total, 4);
  assert.deepEqual(parsed.columns.map((c) => c.state), ['waiting', 'picked_up', 'sent']);
  assert.deepEqual(parsed.columns.map((c) => c.count), [2, 1, 1]);
  assert.deepEqual(parsed.columns.map((c) => c.items.map((i) => i.id)), [[H1, H2], [H3], [H4]]);
  for (const c of parsed.columns) assert.deepEqual(Object.keys(c), ['state', 'count', 'items']);

  const h1 = parsed.columns[0]!.items[0]!;
  assert.deepEqual(Object.keys(h1), ['id', 'name', 'from', 'to', 'ageDays', 'createdAt']);
  assert.equal(h1.name, 'handoff/for-bob');
  assert.equal(h1.from, 'alice/claude-code@a1');
  assert.equal(h1.to, 'codex');
  assert.equal(h1.ageDays, 0);
  assert.equal(typeof h1.createdAt, 'string');
  assert.equal(new Date(h1.createdAt).toISOString(), h1.createdAt);

  const h2 = parsed.columns[0]!.items[1]!;
  assert.deepEqual(Object.keys(h2), ['id', 'name', 'from', 'ageDays', 'createdAt']);
  assert.equal(h2.ageDays, 1);
  assert.equal(h2.from, 'bob/codex@b1');
  assert.equal(parsed.columns[1]!.items[0]!.ageDays, 2);
  assert.equal(parsed.columns[2]!.items[0]!.ageDays, 3);
  assert.equal(parsed.columns[2]!.items[0]!.from, 'bob/codex@b1');
  noLeaks(r.stdout);

  // --repo points at this folder from elsewhere.
  const elsewhere = await baton(['board', '--json', '--repo', repo], other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.deepEqual(JSON.parse(elsewhere.stdout), parsed);
});

test('CLI: an empty board prints "No handoffs." (exit 0) in text, JSON, a non-git folder and a missing one; bad flags refused', async () => {
  for (const args of [['board', '--repo', other], ['board', '--repo', nonGit], ['board', '--repo', path.join(dir, 'missing')]]) {
    const r = await baton(args, other);
    assert.equal(r.code, 0, args.join(' '));
    assert.equal(r.stderr, '', args.join(' '));
    assert.equal(r.stdout, 'No handoffs.\n', args.join(' '));
  }
  const emptyJson = await baton(['board', '--json', '--repo', other], other);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout), {
    columns: [
      { state: 'waiting', count: 0, items: [] },
      { state: 'picked_up', count: 0, items: [] },
      { state: 'sent', count: 0, items: [] },
    ],
    total: 0,
  });

  // --space: only the local store, "local", is read; any other name is refused.
  const spaced = await baton(['board', '--space', 'local', '--json']);
  assert.equal(spaced.code, 0, spaced.stderr);
  assert.equal((JSON.parse(spaced.stdout) as BoardReport).total, 4);
  const badSpace = await baton(['board', '--space', 'team']);
  assert.equal(badSpace.code, 1);
  assert.equal(badSpace.stdout, '');
  assert.equal(
    badSpace.stderr.trimEnd(),
    'baton: Unknown space "team": baton board only reads this repository\'s local store (space "local"); it never reads a hub or another space.',
  );
});

test('CLI: board masks secrets and home folders in text and JSON', async () => {
  const text = await baton(['board'], maskRepo);
  assert.equal(text.code, 0, text.stderr);
  const json = await baton(['board', '--json'], maskRepo);
  assert.equal(json.code, 0, json.stderr);
  for (const out of [text.stdout, json.stdout]) {
    noLeaks(out);
    assert.ok(!out.includes(SECRET), `secret leaked into:\n${out}`);
    assert.ok(!out.includes('/Users/me'), `home path leaked into:\n${out}`);
    assert.ok(out.includes('gh_***'));
    assert.ok(out.includes('~/notes.txt'));
    assert.ok(out.includes('alice/claude-code@~/laptop'));
    assert.ok(out.includes('~/gh_***'));
  }
  assert.ok(text.stdout.includes('  alice/claude-code@~/laptop -> ~/gh_***'), text.stdout);
  const parsed = JSON.parse(json.stdout) as BoardReport;
  assert.equal(parsed.columns[0]!.items[0]!.name, 'handoff/for-bob gh_*** ~/notes.txt');
  assert.equal(parsed.columns[0]!.items[0]!.from, 'alice/claude-code@~/laptop');
  assert.equal(parsed.columns[0]!.items[0]!.to, '~/gh_***');
});

test('CLI: --help lists board and its flags', async () => {
  const help = await baton(['--help'], other);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  board\s+the handoffs in this repository's local store \(\.git\/baton\/handoffs\) as a$/m);
  assert.ok(help.stdout.includes('[--space S] [--repo DIR] [--json]'), help.stdout);
  assert.ok(help.stdout.includes('[--json: { columns: [{ state, count, items: [{ id, name, from, to, ageDays,'), help.stdout);
  assert.ok(help.stdout.includes('createdAt }] }], total }]'), help.stdout);
  assert.ok(help.stdout.includes('empty store prints "No handoffs."'), help.stdout);
});
