import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { makeBundle, serializeBundle } from '../src/bundle.js';
import type { HandoffBundle } from '../src/bundle.js';
import { BUNDLE_SKIP_DIRS, BUNDLE_SUFFIX, findBundleFiles, inspectBundles, renderBundles } from '../src/bundles.js';
import { parseSession } from '../src/session.js';
import { LEAKS, claudeSession, codexCliSession } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton bundles`: the handoff bundles in this folder (*.baton.json at the top and one level
 * down, skipping node_modules and .git), checked with the same logic as `baton verify` and listed
 * newest first with ok or the checksum error. Read-only: never imports or writes.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = path.resolve('/Users/me/app');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const at = (iso: string): Date => new Date(iso);
const claudeBundle = (now: Date): HandoffBundle => makeBundle(parseSession('claude-code', claudeSession(ROOT, SESSION)), { cwd: ROOT, now });
const codexBundle = (now: Date): HandoffBundle => makeBundle(parseSession('codex', codexCliSession(ROOT, CODEX_ID)), { cwd: ROOT, now });

/** A copy of a bundle with one prompt changed, so its checksum no longer matches. */
function tampered(bundle: HandoffBundle): HandoffBundle {
  const copy = JSON.parse(JSON.stringify(bundle)) as HandoffBundle;
  copy.record.prompts[0] = 'changed after export';
  return copy;
}

const CHECKSUM_ERROR = /^Handoff bundle checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\.$/;

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

// ---------------------------------------------------------------------------------------------
// Unit: finding and verifying the bundles

test('inspectBundles finds top-level and one-level-down bundles, skips node_modules/.git and deeper folders, and lists newest first', async () => {
  assert.equal(BUNDLE_SUFFIX, '.baton.json');
  assert.deepEqual([...BUNDLE_SKIP_DIRS], ['node_modules', '.git']);
  const root = await scratch('baton-bundles-unit-');
  try {
    await mkdir(path.join(root, 'nested', 'deep'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(path.join(root, '.git', 'baton', 'sessions'), { recursive: true });

    const old = claudeBundle(at('2026-12-22T10:00:00.000Z'));
    const mid = tampered(claudeBundle(at('2026-12-23T01:02:03.000Z')));
    const nested = codexBundle(at('2026-12-23T05:00:00.000Z'));
    const newest = codexBundle(at('2026-12-23T12:00:00.000Z'));

    await writeFile(path.join(root, 'old.baton.json'), serializeBundle(old));
    await writeFile(path.join(root, 'tampered.baton.json'), serializeBundle(mid));
    await writeFile(path.join(root, 'nested', 'valid.baton.json'), serializeBundle(nested));
    await writeFile(path.join(root, 'nested', 'deep', 'deeper.baton.json'), serializeBundle(old));
    await writeFile(path.join(root, 'node_modules', 'pkg', 'ignored.baton.json'), serializeBundle(old));
    await writeFile(path.join(root, '.git', 'baton', 'sessions', 'ignored.baton.json'), serializeBundle(old));
    await writeFile(path.join(root, 'newest.baton.json'), serializeBundle(newest));
    await writeFile(path.join(root, 'notes.json'), JSON.stringify({ hello: 'world' }));
    await writeFile(path.join(root, 'readme.txt'), 'not a bundle');
    await writeFile(path.join(root, 'README.baton.txt'), 'not a bundle');

    assert.deepEqual((await findBundleFiles(root)).sort(), ['nested/valid.baton.json', 'newest.baton.json', 'old.baton.json', 'tampered.baton.json']);

    const report = await inspectBundles(root);
    assert.equal(report.total, 4);
    assert.equal(report.ok, 3);
    assert.equal(report.broken, 1);
    assert.deepEqual(report.bundles.map((b) => b.file), ['newest.baton.json', 'nested/valid.baton.json', 'tampered.baton.json', 'old.baton.json']);

    const [newestEntry, nestedEntry, tamperedEntry, oldEntry] = report.bundles;
    assert.deepEqual(Object.keys(newestEntry!), ['file', 'ok', 'session', 'agent', 'exportedAt', 'title']);
    assert.deepEqual(newestEntry, {
      file: 'newest.baton.json',
      ok: true,
      session: CODEX_ID,
      agent: 'Codex',
      exportedAt: '2026-12-23T12:00:00.000Z',
      title: '2 files changed in src, test',
    });
    assert.equal('error' in newestEntry!, false);
    assert.deepEqual(nestedEntry, {
      file: 'nested/valid.baton.json',
      ok: true,
      session: CODEX_ID,
      agent: 'Codex',
      exportedAt: '2026-12-23T05:00:00.000Z',
      title: '2 files changed in src, test',
    });

    // A tampered bundle is broken, says why, and still describes what the file claims to hold.
    assert.deepEqual(Object.keys(tamperedEntry!), ['file', 'ok', 'error', 'session', 'agent', 'exportedAt', 'title']);
    assert.equal(tamperedEntry!.ok, false);
    assert.match(tamperedEntry!.error!, CHECKSUM_ERROR);
    assert.equal(tamperedEntry!.session, SESSION);
    assert.equal(tamperedEntry!.agent, 'Claude Code');
    assert.equal(tamperedEntry!.exportedAt, '2026-12-23T01:02:03.000Z');
    assert.equal(tamperedEntry!.title, '3 files changed in src');

    assert.equal(oldEntry!.ok, true);
    assert.equal(oldEntry!.agent, 'Claude Code');
    assert.equal(oldEntry!.exportedAt, '2026-12-22T10:00:00.000Z');
    assert.equal(oldEntry!.session, SESSION);

    const text = renderBundles(report);
    const lines = text.split('\n');
    assert.match(lines[0]!, /^File\s+Session\s+Agent\s+Exported\s+Title\s+State$/);
    assert.match(lines[1]!, /^-+(\s+-+)+\s*$/);
    assert.match(lines[2]!, /^newest\.baton\.json\s+0193aaaa\s+Codex\s+2026-12-23 12:00 UTC\s+2 files changed in src, test\s+ok$/);
    assert.match(lines[3]!, /^nested\/valid\.baton\.json\s+0193aaaa\s+Codex\s+2026-12-23 05:00 UTC\s+2 files changed in src, test\s+ok$/);
    assert.match(lines[4]!, /^tampered\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-23 01:02 UTC\s+3 files changed in src\s+broken$/);
    assert.match(lines[5]!, /^  error: Handoff bundle checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\.$/);
    assert.match(lines[6]!, /^old\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-22 10:00 UTC\s+3 files changed in src\s+ok$/);
    assert.equal(lines[7], '');
    assert.equal(lines[8], 'Summary: 4 bundles, 3 ok, 1 broken.');
    assert.equal(lines.length, 9);
    assert.ok(!text.includes('notes.json'));
    assert.ok(!text.includes('ignored.baton.json'));
    assert.ok(!text.includes('deeper.baton.json'));
    noLeaks(text);
    assert.ok(!text.includes('/Users/me'));
    noLeaks(JSON.stringify(report.bundles));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bundles exported at the same time sort by file name; a file that is not a bundle sorts last and is listed broken', async () => {
  const root = await scratch('baton-bundles-tie-');
  try {
    const same = claudeBundle(at('2026-12-23T01:02:03.000Z'));
    await writeFile(path.join(root, 'b.baton.json'), serializeBundle(same));
    await writeFile(path.join(root, 'a.baton.json'), serializeBundle(same));
    await writeFile(path.join(root, 'notjson.baton.json'), '{"format":');
    await writeFile(path.join(root, 'wrong.baton.json'), JSON.stringify({ ...same, format: 'not-a-bundle' }));

    const report = await inspectBundles(root);
    assert.deepEqual(report.bundles.map((b) => b.file), ['a.baton.json', 'b.baton.json', 'notjson.baton.json', 'wrong.baton.json']);
    assert.equal(report.total, 4);
    assert.equal(report.ok, 2);
    assert.equal(report.broken, 2);

    const [notJson, wrong] = report.bundles.slice(2);
    assert.equal(notJson!.ok, false);
    assert.equal(notJson!.error, 'Not a handoff bundle: the file is not valid JSON.');
    assert.deepEqual(
      { session: notJson!.session, agent: notJson!.agent, exportedAt: notJson!.exportedAt, title: notJson!.title },
      { session: 'unknown', agent: 'unknown', exportedAt: '', title: '' },
    );
    assert.equal(wrong!.ok, false);
    assert.match(wrong!.error!, /^Invalid handoff bundle: format must be "baton-handoff-bundle"/);
    assert.equal(wrong!.session, 'unknown');

    const text = renderBundles(report);
    assert.match(text, /^notjson\.baton\.json\s+unknown\s+unknown\s+—\s+—\s+broken$/m);
    assert.match(text, /^  error: Not a handoff bundle: the file is not valid JSON\.$/m);
    assert.match(text, /^wrong\.baton\.json\s+unknown\s+unknown\s+—\s+—\s+broken$/m);
    assert.match(text, /^Summary: 4 bundles, 2 ok, 2 broken\.$/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an empty folder, a folder with only other JSON, and a folder that does not exist have no bundles', async () => {
  const root = await scratch('baton-bundles-empty-');
  try {
    assert.deepEqual(await inspectBundles(root), { bundles: [], total: 0, ok: 0, broken: 0 });
    assert.equal(renderBundles(await inspectBundles(root)), 'No handoff bundles (*.baton.json) found here.');
    assert.deepEqual(await findBundleFiles(root), []);

    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'app' }));
    await writeFile(path.join(root, 'notes.json'), JSON.stringify({ hello: 'world' }));
    assert.deepEqual(await inspectBundles(root), { bundles: [], total: 0, ok: 0, broken: 0 });

    const missing = path.join(root, 'no-such-folder');
    assert.deepEqual(await inspectBundles(missing), { bundles: [], total: 0, ok: 0, broken: 0 });
    assert.equal(renderBundles(await inspectBundles(missing)), 'No handoff bundles (*.baton.json) found here.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let empty = '';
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
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-bundles-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  empty = path.join(dir, 'empty');
  for (const d of [home, repo, other, empty, path.join(repo, 'nested', 'deeper'), path.join(repo, 'node_modules', 'pkg')]) await mkdir(d, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { cwd: dir, env: env(), stdio: 'ignore' });

  const claude = claudeBundle(at('2026-12-23T01:02:03.000Z'));
  const tamperedClaude = tampered(claudeBundle(at('2026-12-23T03:00:00.000Z')));
  const codex = codexBundle(at('2026-12-23T05:00:00.000Z'));
  const elsewhere = claudeBundle(at('2026-12-20T08:00:00.000Z'));

  await writeFile(path.join(repo, 'claude.baton.json'), serializeBundle(claude));
  await writeFile(path.join(repo, 'tampered.baton.json'), serializeBundle(tamperedClaude));
  await writeFile(path.join(repo, 'nested', 'codex.baton.json'), serializeBundle(codex));
  await writeFile(path.join(repo, 'notes.json'), JSON.stringify({ hello: 'world' }));
  await writeFile(path.join(repo, 'nested', 'deeper', 'deeper.baton.json'), serializeBundle(claude));
  await writeFile(path.join(repo, 'node_modules', 'pkg', 'ignored.baton.json'), serializeBundle(claude));
  await writeFile(path.join(repo, '.git', 'ignored.baton.json'), serializeBundle(claude));
  await writeFile(path.join(other, 'elsewhere.baton.json'), serializeBundle(elsewhere));
  await writeFile(path.join(empty, 'package.json'), JSON.stringify({ name: 'empty' }));
  files = ['claude.baton.json', 'tampered.baton.json', 'nested/codex.baton.json', 'notes.json', 'nested/deeper/deeper.baton.json', 'node_modules/pkg/ignored.baton.json', '.git/ignored.baton.json'];
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: bundles prints a small table newest first with ok or the checksum error, and a summary line', async () => {
  const r = await baton(['bundles']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0]!, /^File\s+Session\s+Agent\s+Exported\s+Title\s+State$/);
  assert.match(lines[1]!, /^-+(\s+-+)+\s*$/);
  assert.match(lines[2]!, /^nested\/codex\.baton\.json\s+0193aaaa\s+Codex\s+2026-12-23 05:00 UTC\s+2 files changed in src, test\s+ok$/);
  assert.match(lines[3]!, /^tampered\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-23 03:00 UTC\s+3 files changed in src\s+broken$/);
  assert.match(lines[4]!, /^  error: Handoff bundle checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\.$/);
  assert.match(lines[5]!, /^claude\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-23 01:02 UTC\s+3 files changed in src\s+ok$/);
  assert.equal(lines[6], '');
  assert.equal(lines[7], 'Summary: 3 bundles, 2 ok, 1 broken.');
  assert.equal(lines.length, 8);
  assert.ok(!r.stdout.includes('notes.json'), 'an unrelated json is not listed');
  assert.ok(!r.stdout.includes('ignored.baton.json'), 'node_modules and .git are skipped');
  assert.ok(!r.stdout.includes('deeper.baton.json'), 'more than one level down is not searched');
  noLeaks(r.stdout);
  assert.ok(!r.stdout.includes('/Users/me'));
});

test('CLI: bundles --json prints the array [{ file, ok, error?, session, agent, exportedAt, title }], --repo reads another folder, and an empty folder prints a clean message', async () => {
  const r = await baton(['bundles', '--json']);
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as Record<string, unknown>[];
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((b) => b.file), ['nested/codex.baton.json', 'tampered.baton.json', 'claude.baton.json']);

  const [codex, broken, claude] = parsed;
  assert.deepEqual(Object.keys(codex!), ['file', 'ok', 'session', 'agent', 'exportedAt', 'title']);
  assert.deepEqual(codex, {
    file: 'nested/codex.baton.json',
    ok: true,
    session: CODEX_ID,
    agent: 'Codex',
    exportedAt: '2026-12-23T05:00:00.000Z',
    title: '2 files changed in src, test',
  });
  assert.deepEqual(Object.keys(broken!), ['file', 'ok', 'error', 'session', 'agent', 'exportedAt', 'title']);
  assert.equal(broken!.ok, false);
  assert.match(String(broken!.error), CHECKSUM_ERROR);
  assert.equal(broken!.session, SESSION);
  assert.equal(broken!.agent, 'Claude Code');
  assert.equal(broken!.exportedAt, '2026-12-23T03:00:00.000Z');
  assert.equal(broken!.title, '3 files changed in src');
  assert.equal(claude!.ok, true);
  assert.equal('error' in claude!, false);
  assert.equal(claude!.session, SESSION);
  noLeaks(r.stdout);
  assert.ok(!r.stdout.includes('/Users/me'));

  // --repo from another folder: the same bundles, with file paths relative to that folder.
  const fromOther = await baton(['bundles', '--repo', other, '--json'], repo);
  assert.equal(fromOther.code, 0, fromOther.stderr);
  const elsewhere = JSON.parse(fromOther.stdout) as Record<string, unknown>[];
  assert.equal(elsewhere.length, 1);
  assert.equal(elsewhere[0]!.file, 'elsewhere.baton.json');
  assert.equal(elsewhere[0]!.ok, true);
  assert.equal(elsewhere[0]!.session, SESSION);
  assert.equal(elsewhere[0]!.exportedAt, '2026-12-20T08:00:00.000Z');
  const otherText = await baton(['bundles', '--repo', other], repo);
  assert.equal(otherText.code, 0, otherText.stderr);
  assert.match(otherText.stdout, /^elsewhere\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-20 08:00 UTC\s+3 files changed in src\s+ok$/m);
  assert.match(otherText.stdout, /^Summary: 1 bundle, 1 ok, 0 broken\.$/m);

  // Empty folder: a clean message in text, [] in JSON.
  const emptyText = await baton(['bundles', '--repo', empty]);
  assert.equal(emptyText.code, 0, emptyText.stderr);
  assert.equal(emptyText.stdout, 'No handoff bundles (*.baton.json) found here.\n');
  const emptyJson = await baton(['bundles', '--repo', empty, '--json']);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout), []);
});

test('CLI: bundles is read-only (nothing imported or written) and --help lists it', async () => {
  const beforeStatus = git(repo, 'status', '--porcelain');
  const beforeBytes = await Promise.all(files.map(async (f) => [f, await readFile(path.join(repo, f))] as const));
  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false);

  const text = await baton(['bundles']);
  assert.equal(text.code, 0, text.stderr);
  const json = await baton(['bundles', '--json']);
  assert.equal(json.code, 0, json.stderr);

  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false, 'bundles must not import anything into .git/baton');
  assert.equal(git(repo, 'status', '--porcelain'), beforeStatus);
  for (const [f, bytes] of beforeBytes) assert.deepEqual(await readFile(path.join(repo, f)), bytes, `${f} is unchanged`);

  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('bundles [--repo DIR] [--json]'), help.stdout);
  assert.ok(help.stdout.includes('array of { file, ok, error?, session, agent, exportedAt, title }'), help.stdout);
});
