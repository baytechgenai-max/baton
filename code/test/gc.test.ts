import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { importBundle, listBundleFiles, listBundles, makeBundle } from '../src/bundle.js';
import type { HandoffBundle } from '../src/bundle.js';
import { GC_DEFAULT_DAYS, GC_OLDEST_SHOWN, renderGc, runGc } from '../src/gc.js';
import type { GcReport } from '../src/gc.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { humanSize } from '../src/server.js';
import { parseSession } from '../src/session.js';
import { LEAKS, claudeSession, codexCliSession } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton gc`: clean up old handoffs and imported sessions in this repository's local store
 * (.git/baton). Dry-run by default; --apply deletes only those local files.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = path.resolve('/Users/me/app');
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
const DAY = 24 * 60 * 60 * 1000;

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

async function writeHandoff(repo: string, h: LocalHandoff, note = `handoff ${h.id}\n`): Promise<{ json: string; md: string }> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  const json = path.join(dir, `${h.id}.json`);
  const md = path.join(dir, `${h.id}.md`);
  await writeFile(json, JSON.stringify(h, null, 2) + '\n');
  await writeFile(md, note);
  return { json, md };
}

const bundleAt = (id: string, iso: string, kind: 'claude' | 'codex' = 'claude'): HandoffBundle => {
  const rec = kind === 'codex' ? parseSession('codex', codexCliSession(ROOT, id)) : parseSession('claude-code', claudeSession(ROOT, id));
  return makeBundle(rec, { cwd: ROOT, now: new Date(iso) });
};

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(prefix: string): Promise<string> {
  const root = await scratch(prefix);
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

async function size(file: string): Promise<number> {
  return (await stat(file)).size;
}

// The old records, oldest first: 60d handoff (sent), 50d session, 45d handoff (picked up),
// 40d handoff (waiting), 35d handoff (picked up), 31d handoff (picked up).
const H60 = 'lh_m1a2b60_00b060';
const H45 = 'lh_m1a2b45_00a045';
const H40 = 'lh_m1a2b40_00a040';
const H35 = 'lh_m1a2b35_00a035';
const H31 = 'lh_m1a2b31_00a031';
const H_FRESH2 = 'lh_m1a2bf2_00f002';
const H_FRESH0 = 'lh_m1a2bf0_00f000';

async function seed(repo: string): Promise<void> {
  await writeHandoff(repo, handoff(H60, ago(60), { name: 'handoff/old-sent', sent: { hub: 'http://127.0.0.1:8787', id: 'a1', name: 'handoff/old-sent', version: 1, at: ago(59), by: { user: 'alice', agent: 'claude-code', machine: 'a1' } } }));
  await writeHandoff(repo, handoff(H45, ago(45), { picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(44), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H40, ago(40))); // waiting: still old enough to be a candidate
  await writeHandoff(repo, handoff(H35, ago(35), { picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(34), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H31, ago(31), { picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(30), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H_FRESH2, ago(2), { picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(1), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H_FRESH0, ago(0.05)));
  await importBundle(repo, bundleAt(CODEX_ID, ago(50), 'codex'));
  await importBundle(repo, bundleAt(SESSION, ago(1), 'claude'));
}

function candidateIds(report: GcReport): string[] {
  return report.candidates.map((c) => `${c.kind}:${c.id}`);
}

// ---------------------------------------------------------------------------------------------
// Unit

test('runGc dry-run lists only the old handoffs and sessions, oldest first, and deletes nothing', async () => {
  assert.equal(GC_DEFAULT_DAYS, 30);
  const repo = await gitRepo('baton-gc-unit-');
  try {
    await seed(repo);
    // Unrelated files the store must never touch.
    const batonDir = path.dirname(await localDir(repo));
    await writeFile(path.join(batonDir, 'config.json'), '{"keep":true}\n');
    await writeFile(path.join(await localDir(repo), 'notes.json'), 'not a handoff\n');
    await writeFile(path.join(await localDir(repo), 'lh_bad.json'), '{"v":1}\n');
    await mkdir(path.join(batonDir, 'sessions'), { recursive: true });
    await writeFile(path.join(batonDir, 'sessions', 'damaged.baton.json'), '{"format":');

    const report = await runGc(repo, { now: NOW });
    assert.equal(report.days, 30);
    assert.equal('removed' in report, false);
    assert.deepEqual(candidateIds(report), [
      `handoff:${H60}`,
      `session:${CODEX_ID}`,
      `handoff:${H45}`,
      `handoff:${H40}`,
      `handoff:${H35}`,
      `handoff:${H31}`,
    ]);
    assert.deepEqual(report.candidates.map((c) => c.ageDays), [60, 50, 45, 40, 35, 31]);

    // Each candidate has exactly the four fields --json prints, and its bytes are the files it owns.
    const dir = await localDir(repo);
    const bundleFile = (await listBundleFiles(repo)).find((b) => b.bundle.record.id === CODEX_ID)!.file;
    const expected = new Map<string, number>([
      [H60, (await size(path.join(dir, `${H60}.json`))) + (await size(path.join(dir, `${H60}.md`)))],
      [CODEX_ID, await size(bundleFile)],
      [H45, (await size(path.join(dir, `${H45}.json`))) + (await size(path.join(dir, `${H45}.md`)))],
      [H40, (await size(path.join(dir, `${H40}.json`))) + (await size(path.join(dir, `${H40}.md`)))],
      [H35, (await size(path.join(dir, `${H35}.json`))) + (await size(path.join(dir, `${H35}.md`)))],
      [H31, (await size(path.join(dir, `${H31}.json`))) + (await size(path.join(dir, `${H31}.md`)))],
    ]);
    for (const c of report.candidates) {
      assert.deepEqual(Object.keys(c), ['kind', 'id', 'ageDays', 'bytes']);
      assert.equal(c.bytes, expected.get(c.id), `bytes for ${c.id}`);
    }
    const totalBytes = [...expected.values()].reduce((a, b) => a + b, 0);
    assert.deepEqual(report.totals, { count: 6, handoffs: 5, sessions: 1, bytes: totalBytes });

    // Dry run: everything is still there, fresh and old alike.
    assert.ok(existsSync(path.join(dir, `${H60}.json`)));
    assert.ok(existsSync(bundleFile));
    assert.equal((await listBundles(repo)).length, 2);
    assert.ok(existsSync(path.join(batonDir, 'config.json')));
    assert.ok(existsSync(path.join(dir, 'notes.json')));
    assert.ok(existsSync(path.join(batonDir, 'sessions', 'damaged.baton.json')));

    // Text: counts by kind, total bytes, the oldest five with age, and how many are not shown.
    const text = renderGc(report);
    const lines = text.split('\n');
    assert.equal(lines[0], `Would remove 6 items older than 30 days: 5 handoffs, 1 session, ${humanSize(totalBytes)} total.`);
    assert.equal(GC_OLDEST_SHOWN, 5);
    assert.equal(lines[1], `  handoff  ${H60}  60 days  ${humanSize(expected.get(H60)!)}`);
    assert.equal(lines[2], `  session  ${CODEX_ID}  50 days  ${humanSize(expected.get(CODEX_ID)!)}`);
    assert.equal(lines[3], `  handoff  ${H45}  45 days  ${humanSize(expected.get(H45)!)}`);
    assert.equal(lines[4], `  handoff  ${H40}  40 days  ${humanSize(expected.get(H40)!)}`);
    assert.equal(lines[5], `  handoff  ${H35}  35 days  ${humanSize(expected.get(H35)!)}`);
    assert.equal(lines[6], '  ... and 1 more');
    assert.equal(lines[7], 'Run again with --apply to remove them (this repository only; the hub and other machines are not touched).');
    assert.equal(lines.length, 8);
    assert.ok(!text.includes(H_FRESH2), 'a fresh handoff is not listed');
    assert.ok(!text.includes(H_FRESH0), 'a fresh handoff is not listed');
    assert.ok(!text.includes(SESSION), 'a fresh session is not listed');
    noLeaks(text);
    noLeaks(JSON.stringify(report));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('runGc --apply removes the old handoff files and session bundles, keeps fresh records and unrelated files, and reports what it removed', async () => {
  const repo = await gitRepo('baton-gc-apply-');
  try {
    await seed(repo);
    const dir = await localDir(repo);
    const batonDir = path.dirname(dir);
    await writeFile(path.join(batonDir, 'config.json'), '{"keep":true}\n');
    await writeFile(path.join(dir, 'notes.json'), 'not a handoff\n');
    await writeFile(path.join(batonDir, 'sessions', 'damaged.baton.json'), '{"format":');
    const freshBundle = (await listBundleFiles(repo)).find((b) => b.bundle.record.id === SESSION)!.file;
    const oldBundle = (await listBundleFiles(repo)).find((b) => b.bundle.record.id === CODEX_ID)!.file;

    const dry = await runGc(repo, { now: NOW });
    const report = await runGc(repo, { now: NOW, apply: true });
    assert.deepEqual(report.candidates, dry.candidates);
    assert.deepEqual(report.totals, dry.totals);
    assert.deepEqual(report.removed, dry.totals);

    for (const id of [H60, H45, H40, H35, H31]) {
      assert.equal(existsSync(path.join(dir, `${id}.json`)), false, `${id}.json removed`);
      assert.equal(existsSync(path.join(dir, `${id}.md`)), false, `${id}.md removed`);
    }
    assert.equal(existsSync(oldBundle), false, 'old session bundle removed');
    assert.equal(existsSync(freshBundle), true, 'fresh session bundle kept');
    for (const id of [H_FRESH2, H_FRESH0]) {
      assert.equal(existsSync(path.join(dir, `${id}.json`)), true, `${id} kept`);
      assert.equal(existsSync(path.join(dir, `${id}.md`)), true, `${id} kept`);
    }
    // The folder's own config and unrelated files are never touched.
    assert.equal(await readFile(path.join(batonDir, 'config.json'), 'utf8'), '{"keep":true}\n');
    assert.equal(await readFile(path.join(dir, 'notes.json'), 'utf8'), 'not a handoff\n');
    assert.equal(await readFile(path.join(batonDir, 'sessions', 'damaged.baton.json'), 'utf8'), '{"format":');

    const text = renderGc(report);
    const lines = text.split('\n');
    assert.equal(lines[0], `Removed 6 items older than 30 days: 5 handoffs, 1 session, ${humanSize(dry.totals.bytes)} total.`);
    assert.ok(!text.includes('Run again with --apply'));
    assert.ok(!text.includes(H_FRESH2));

    // Running again finds only the fresh ones left: nothing to remove.
    const again = await runGc(repo, { now: NOW, apply: true });
    assert.deepEqual(again.candidates, []);
    assert.deepEqual(again.totals, { count: 0, handoffs: 0, sessions: 0, bytes: 0 });
    assert.deepEqual(again.removed, { count: 0, handoffs: 0, sessions: 0, bytes: 0 });
    assert.equal(
      renderGc(again),
      'Nothing to remove: no handoffs or sessions older than 30 days in this repository\'s local store.',
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('--days picks the cutoff: 35 keeps the 31-day-old record, and --days 0 is older than now (a record stamped now is kept)', async () => {
  const repo = await gitRepo('baton-gc-days-');
  try {
    await seed(repo);
    await writeHandoff(repo, handoff('lh_m1a2bnow_00a000', new Date(NOW).toISOString()));
    await writeHandoff(repo, handoff('lh_m1a2bfut_00a001', new Date(NOW + 60_000).toISOString()));

    const d35 = await runGc(repo, { now: NOW, days: 35 });
    assert.deepEqual(d35.candidates.map((c) => c.id), [H60, CODEX_ID, H45, H40]);

    // 0 days: cutoff is now, so everything already stored (stamped before now) is older; a record
    // stamped now or later is fresh and kept.
    const d0 = await runGc(repo, { now: NOW, days: 0 });
    assert.ok(d0.candidates.some((c) => c.id === H_FRESH0));
    assert.ok(!d0.candidates.some((c) => c.id === 'lh_m1a2bnow_00a000'));
    assert.ok(!d0.candidates.some((c) => c.id === 'lh_m1a2bfut_00a001'));
    assert.equal(d0.candidates.length, 9);

    // A record of exactly 30 days is not "older than 30 days"; one millisecond more is.
    const repo2 = await gitRepo('baton-gc-edge-');
    try {
      await writeHandoff(repo2, handoff('lh_m1a2bed_000001', new Date(NOW - 30 * DAY).toISOString()));
      await writeHandoff(repo2, handoff('lh_m1a2bed_000002', new Date(NOW - 30 * DAY - 1).toISOString()));
      const r = await runGc(repo2, { now: NOW });
      assert.deepEqual(r.candidates.map((c) => c.id), ['lh_m1a2bed_000002']);
      assert.equal(r.candidates[0]!.ageDays, 30);
    } finally {
      await rm(repo2, { recursive: true, force: true });
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('--space only accepts the local store ("local"); bad days and unknown spaces are refused', async () => {
  const repo = await gitRepo('baton-gc-space-');
  try {
    await seed(repo);
    const ok = await runGc(repo, { now: NOW, space: 'local' });
    assert.equal(ok.candidates.length, 6);
    await assert.rejects(() => runGc(repo, { now: NOW, space: 'team' }), /Unknown space "team": baton gc only cleans this repository's local store \(space "local"\); it never touches a hub, another space or another machine\./);
    await assert.rejects(() => runGc(repo, { now: NOW, space: 'local2' }), /Unknown space "local2"/);
    await assert.rejects(() => runGc(repo, { now: NOW, days: -1 }), /--days must be a whole number of days, 0 or more\./);
    await assert.rejects(() => runGc(repo, { now: NOW, days: 1.5 }), /--days must be a whole number of days, 0 or more\./);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('an empty store, a store with only fresh records, and a folder that is not a git checkout have nothing to remove', async () => {
  const repo = await gitRepo('baton-gc-empty-');
  const plain = await scratch('baton-gc-plain-');
  try {
    assert.deepEqual(await runGc(repo, { now: NOW }), { days: 30, candidates: [], totals: { count: 0, handoffs: 0, sessions: 0, bytes: 0 } });
    assert.equal(renderGc(await runGc(repo, { now: NOW })), 'Nothing to remove: no handoffs or sessions older than 30 days in this repository\'s local store.');
    assert.equal(renderGc(await runGc(repo, { now: NOW, days: 1 })), 'Nothing to remove: no handoffs or sessions older than 1 day in this repository\'s local store.');
    assert.equal(renderGc(await runGc(repo, { now: NOW, apply: true })), 'Nothing to remove: no handoffs or sessions older than 30 days in this repository\'s local store.');
    assert.equal('removed' in (await runGc(repo, { now: NOW, apply: true })), true);

    await writeHandoff(repo, handoff(H_FRESH2, ago(2)));
    assert.deepEqual((await runGc(repo, { now: NOW })).candidates, []);

    // Not a git checkout: no local store, nothing to remove, no error.
    const plainReport = await runGc(plain, { now: NOW });
    assert.deepEqual(plainReport.candidates, []);
    assert.deepEqual(plainReport.totals, { count: 0, handoffs: 0, sessions: 0, bytes: 0 });
    // A folder that does not exist either.
    assert.deepEqual((await runGc(path.join(plain, 'no-such-folder'), { now: NOW })).candidates, []);
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

test('renderGc uses singular forms and shows every candidate when five or fewer', () => {
  const one: GcReport = {
    days: 1,
    candidates: [{ kind: 'handoff', id: 'lh_a_b00001', ageDays: 1, bytes: 40 }],
    totals: { count: 1, handoffs: 1, sessions: 0, bytes: 40 },
  };
  assert.equal(
    renderGc(one),
    ['Would remove 1 item older than 1 day: 1 handoff, 0 sessions, 40 B total.', '  handoff  lh_a_b00001  1 day  40 B', 'Run again with --apply to remove them (this repository only; the hub and other machines are not touched).'].join('\n'),
  );
  const applied: GcReport = { ...one, removed: one.totals };
  assert.equal(
    renderGc(applied),
    ['Removed 1 item older than 1 day: 1 handoff, 0 sessions, 40 B total.', '  handoff  lh_a_b00001  1 day  40 B'].join('\n'),
  );
  const five: GcReport = {
    days: 30,
    candidates: Array.from({ length: 5 }, (_, i) => ({ kind: i === 0 ? 'session' : 'handoff', id: `id${i}`, ageDays: 50 - i, bytes: 10 })),
    totals: { count: 5, handoffs: 4, sessions: 1, bytes: 50 },
  };
  const text = renderGc(five);
  assert.equal(text.split('\n').length, 7); // header + 5 rows + hint
  assert.ok(!text.includes('more'));
  assert.ok(!text.includes('id5'));
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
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

function baton(args: string[], cwd = repo, extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-gc-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  for (const d of [home, repo, other]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');

  // A fixed "now" close to the real clock, so the CLI's Date.now() gives whole-day ages.
  const t = Date.now();
  await seed(repo);
  // seed() used NOW (2026-12-24T12:00Z); restamp with the real clock so CLI ages are exact whole days.
  const local = await localDir(repo);
  const { readdir } = await import('node:fs/promises');
  for (const name of await readdir(local)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(local, name);
    const h = JSON.parse(await readFile(file, 'utf8')) as LocalHandoff;
    const days = h.id === H60 ? 60 : h.id === H45 ? 45 : h.id === H40 ? 40 : h.id === H35 ? 35 : h.id === H31 ? 31 : h.id === H_FRESH2 ? 2 : 0.05;
    h.created_at = new Date(t - days * DAY).toISOString();
    await writeFile(file, JSON.stringify(h, null, 2) + '\n');
  }
  await rm(path.join(await localDir(repo), '..', 'sessions'), { recursive: true, force: true });
  await importBundle(repo, bundleAt(CODEX_ID, new Date(t - 50 * DAY).toISOString(), 'codex'));
  await importBundle(repo, bundleAt(SESSION, new Date(t - 1 * DAY).toISOString(), 'claude'));
  await writeFile(path.join(path.dirname(await localDir(repo)), 'config.json'), '{"keep":true}\n');
  await writeFile(path.join(await localDir(repo), 'notes.json'), 'not a handoff\n');
  files = [H60, H45, H40, H35, H31, H_FRESH2, H_FRESH0];
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: gc dry-run prints the count by kind, total bytes and the oldest five, and deletes nothing', async () => {
  const dirNow = await localDir(repo);
  const readAll = () => Promise.all(files.map((id) => readFile(path.join(dirNow, `${id}.json`), 'utf8')));
  const beforeFiles = await readAll();
  const r = await baton(['gc']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0]!, /^Would remove 6 items older than 30 days: 5 handoffs, 1 session, [\d.]+ (B|KB) total\.$/);
  assert.match(lines[1]!, new RegExp(`^  handoff  ${H60}  60 days  [\\d.]+ (B|KB)$`));
  assert.match(lines[2]!, new RegExp(`^  session  ${CODEX_ID}  50 days  [\\d.]+ (B|KB)$`));
  assert.match(lines[3]!, new RegExp(`^  handoff  ${H45}  45 days  [\\d.]+ (B|KB)$`));
  assert.match(lines[4]!, new RegExp(`^  handoff  ${H40}  40 days  [\\d.]+ (B|KB)$`));
  assert.match(lines[5]!, new RegExp(`^  handoff  ${H35}  35 days  [\\d.]+ (B|KB)$`));
  assert.equal(lines[6], '  ... and 1 more');
  assert.equal(lines[7], 'Run again with --apply to remove them (this repository only; the hub and other machines are not touched).');
  assert.equal(lines.length, 8);
  assert.ok(!r.stdout.includes(H_FRESH2));
  assert.ok(!r.stdout.includes(H_FRESH0));
  assert.ok(!r.stdout.includes(SESSION));
  noLeaks(r.stdout);

  // Nothing was deleted.
  const afterFiles = await readAll();
  assert.deepEqual(afterFiles, beforeFiles);
  assert.equal((await listBundles(repo)).length, 2);
  assert.equal(await readFile(path.join(path.dirname(dirNow), 'config.json'), 'utf8'), '{"keep":true}\n');
});

test('CLI: gc --json prints { days, candidates: [{ kind, id, ageDays, bytes }], totals } with no removed key on a dry run', async () => {
  const r = await baton(['gc', '--json']);
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as GcReport;
  assert.deepEqual(Object.keys(parsed), ['days', 'candidates', 'totals']);
  assert.equal(parsed.days, 30);
  assert.deepEqual(parsed.candidates.map((c) => c.id), [H60, CODEX_ID, H45, H40, H35, H31]);
  for (const c of parsed.candidates) assert.deepEqual(Object.keys(c), ['kind', 'id', 'ageDays', 'bytes']);
  assert.deepEqual(parsed.candidates.map((c) => c.kind), ['handoff', 'session', 'handoff', 'handoff', 'handoff', 'handoff']);
  assert.deepEqual(parsed.candidates.map((c) => c.ageDays), [60, 50, 45, 40, 35, 31]);
  assert.deepEqual(Object.keys(parsed.totals), ['count', 'handoffs', 'sessions', 'bytes']);
  assert.equal(parsed.totals.count, 6);
  assert.equal(parsed.totals.handoffs, 5);
  assert.equal(parsed.totals.sessions, 1);
  assert.equal(parsed.totals.bytes, parsed.candidates.reduce((a, c) => a + c.bytes, 0));
  assert.ok(parsed.totals.bytes > 0);
  noLeaks(r.stdout);
});

test('CLI: gc --apply deletes the old records, keeps fresh ones and the folder config, and --json reports removed', async () => {
  const dirBefore = await localDir(repo);
  const batonDir = path.dirname(dirBefore);
  const oldBundle = (await listBundleFiles(repo)).find((b) => b.bundle.record.id === CODEX_ID)!.file;
  const freshBundle = (await listBundleFiles(repo)).find((b) => b.bundle.record.id === SESSION)!.file;

  const r = await baton(['gc', '--apply', '--json']);
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as GcReport;
  assert.deepEqual(Object.keys(parsed), ['days', 'candidates', 'totals', 'removed']);
  assert.equal(parsed.days, 30);
  assert.equal(parsed.candidates.length, 6);
  assert.deepEqual(parsed.removed, parsed.totals);
  assert.deepEqual(Object.keys(parsed.removed!), ['count', 'handoffs', 'sessions', 'bytes']);

  for (const id of [H60, H45, H40, H35, H31]) {
    assert.equal(existsSync(path.join(dirBefore, `${id}.json`)), false);
    assert.equal(existsSync(path.join(dirBefore, `${id}.md`)), false);
  }
  assert.equal(existsSync(oldBundle), false);
  assert.equal(existsSync(freshBundle), true);
  for (const id of [H_FRESH2, H_FRESH0]) {
    assert.ok(existsSync(path.join(dirBefore, `${id}.json`)));
    assert.ok(existsSync(path.join(dirBefore, `${id}.md`)));
  }
  assert.equal(await readFile(path.join(batonDir, 'config.json'), 'utf8'), '{"keep":true}\n');
  assert.equal(await readFile(path.join(dirBefore, 'notes.json'), 'utf8'), 'not a handoff\n');
  assert.equal((await listBundles(repo)).length, 1);

  // Now nothing old is left: the text says so, and --json has empty candidates (removed zeros with --apply).
  const empty = await baton(['gc']);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout.trimEnd(), "Nothing to remove: no handoffs or sessions older than 30 days in this repository's local store.");
  const emptyJson = await baton(['gc', '--json', '--apply']);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout), {
    days: 30,
    candidates: [],
    totals: { count: 0, handoffs: 0, sessions: 0, bytes: 0 },
    removed: { count: 0, handoffs: 0, sessions: 0, bytes: 0 },
  });
});

test('CLI: gc --days, --space, --repo and bad arguments', async () => {
  // The fresh handoff from the previous test is 2 days old and the fresh session 1 day old.
  const d3 = await baton(['gc', '--days', '3', '--json']);
  assert.equal(d3.code, 0, d3.stderr);
  assert.deepEqual((JSON.parse(d3.stdout) as GcReport).candidates, []);
  const d1 = await baton(['gc', '--days', '1', '--json']);
  assert.equal(d1.code, 0, d1.stderr);
  assert.deepEqual((JSON.parse(d1.stdout) as GcReport).candidates.map((c) => c.id), [H_FRESH2, SESSION]);
  const d0 = await baton(['gc', '--days', '0', '--json']);
  assert.equal(d0.code, 0, d0.stderr);
  const d0Report = JSON.parse(d0.stdout) as GcReport;
  assert.equal(d0Report.days, 0);
  assert.ok(d0Report.candidates.some((c) => c.id === H_FRESH2));
  assert.ok(d0Report.candidates.some((c) => c.id === SESSION));
  // H_FRESH0 was stamped 0.05 days ago, so it is older than now and is a candidate too.
  assert.ok(d0Report.candidates.some((c) => c.id === H_FRESH0));

  const spaced = await baton(['gc', '--space', 'local', '--json']);
  assert.equal(spaced.code, 0, spaced.stderr);
  assert.equal((JSON.parse(spaced.stdout) as GcReport).days, 30);
  const badSpace = await baton(['gc', '--space', 'team']);
  assert.equal(badSpace.code, 1);
  assert.equal(badSpace.stderr.trimEnd(), 'baton: Unknown space "team": baton gc only cleans this repository\'s local store (space "local"); it never touches a hub, another space or another machine.');

  const badDays = await baton(['gc', '--days=-3']);
  assert.equal(badDays.code, 1);
  assert.equal(badDays.stderr.trimEnd(), 'baton: --days must be a whole number of days (0 or more).');
  const badDays2 = await baton(['gc', '--days', '1.5']);
  assert.equal(badDays2.code, 1);
  assert.equal(badDays2.stderr.trimEnd(), 'baton: --days must be a whole number of days (0 or more).');

  // --repo from another folder: the other folder is not a git checkout, so there is nothing to remove.
  const fromOther = await baton(['gc', '--repo', other]);
  assert.equal(fromOther.code, 0, fromOther.stderr);
  assert.match(fromOther.stdout, /^Nothing to remove: no handoffs or sessions older than 30 days/);

  // --help lists the command and its flags.
  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  gc\s+/m);
  assert.ok(help.stdout.includes('[--days N] [--space S] [--repo DIR] [--json] [--apply]'));
});

test('CLI: gc --apply in another folder removes that folder\'s old handoff and a second run finds nothing', async () => {
  // Seed one old handoff and run gc --apply; the second run finds nothing and reports removed zeros.
  const r2 = await gitRepo('baton-gc-race-');
  try {
    const t = Date.now();
    const h = handoff('lh_m1a2bra_00c0de', new Date(t - 50 * DAY).toISOString());
    await writeHandoff(r2, h);
    const first = await baton(['gc', '--apply', '--json'], r2);
    assert.equal(first.code, 0, first.stderr);
    const parsed = JSON.parse(first.stdout) as GcReport;
    assert.equal(parsed.removed!.count, 1);
    assert.equal(parsed.removed!.handoffs, 1);
    assert.equal(parsed.removed!.bytes, parsed.totals.bytes);
    const second = await baton(['gc', '--apply', '--json'], r2);
    assert.equal(second.code, 0, second.stderr);
    const again = JSON.parse(second.stdout) as GcReport;
    assert.deepEqual(again.removed, { count: 0, handoffs: 0, sessions: 0, bytes: 0 });
  } finally {
    await rm(r2, { recursive: true, force: true });
  }
});
