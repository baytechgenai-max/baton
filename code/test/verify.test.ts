import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BUNDLE_FORMAT, BUNDLE_LIMITS, BUNDLE_VERSION, bundleChecksum, makeBundle, serializeBundle } from '../src/bundle.js';
import type { HandoffBundle } from '../src/bundle.js';
import { parseSession } from '../src/session.js';
import { renderVerify, verifyBundleFile, verifyBundleText } from '../src/verify.js';
import { LEAKS, claudeSession, codexCliSession } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton verify`: check a handoff bundle (format, version, checksum recomputed the way bundle.ts
 * does, fields and caps) and print a masked summary of what it holds; never imports or writes
 * anything. Unit cases build bundles directly; the CLI cases drive the real binary with a scratch
 * HOME, so no real agent store is read.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = path.resolve('/Users/me/app');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
const NOW = new Date('2026-12-23T01:02:03.000Z');

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const claudeBundle = (): HandoffBundle => makeBundle(parseSession('claude-code', claudeSession(ROOT, SESSION)), { cwd: ROOT, now: NOW });
const codexBundle = (): HandoffBundle => makeBundle(parseSession('codex', codexCliSession(ROOT, CODEX_ID)), { cwd: ROOT, now: NOW });

/** Recompute the checksum after editing a bundle, so field validation is what gets tested. */
const resign = (b: Omit<HandoffBundle, 'checksum'>): HandoffBundle => ({ ...b, checksum: bundleChecksum(b) });

test('a real bundle made by makeBundle/serializeBundle verifies ok and summarizes what it holds', () => {
  const bundle = claudeBundle();
  const text = serializeBundle(bundle);
  const result = verifyBundleText(text);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  const s = result.summary!;
  assert.equal(s.format, BUNDLE_FORMAT);
  assert.equal(s.version, BUNDLE_VERSION);
  assert.equal(s.checksum, bundle.checksum);
  assert.equal(s.computed_checksum, bundle.checksum);
  assert.equal(s.checksum_ok, true);
  assert.equal(s.session, SESSION);
  assert.equal(s.agent, 'claude-code');
  assert.equal(s.agent_label, 'Claude Code');
  assert.equal(s.title, '3 files changed in src');
  assert.match(s.time, /^2026-12-19 09:00 to \d\d:\d\d UTC$/);
  assert.equal(s.files_changed, 3);
  assert.equal(s.commands, 4);
  assert.equal(s.next_steps, 2, 'in-progress and pending plan steps, not the completed one');
  assert.equal(s.questions, 2);
  assert.equal(s.prompts, 2);
  assert.equal(s.exported_at, '2026-12-23T01:02:03.000Z');
  assert.equal(s.masked, bundle.masked);
  assert.ok(s.masked > 0);
  assert.equal(s.truncated, false);
  assert.equal(s.cwd, path.join('~', 'app'));
  assert.equal(s.started, new Date(bundle.record.start!).toISOString());
  assert.equal(s.ended, new Date(bundle.record.end!).toISOString());
  assert.deepEqual(Object.keys(result), ['ok', 'errors', 'summary']);

  const out = renderVerify(s, { file: 'claude.baton.json' });
  assert.match(out, /^OK: valid Baton handoff bundle: claude\.baton\.json \(format "baton-handoff-bundle" v1, checksum [0-9a-f]{64}\)\.$/m);
  assert.match(out, /^  session id: 7a1b2c3d-0000-4000-8000-00000000abcd$/m);
  assert.match(out, /^  agent: Claude Code$/m);
  assert.match(out, /^  title: 3 files changed in src$/m);
  assert.match(out, /^  time: 2026-12-19 09:00 to \d\d:\d\d UTC$/m);
  assert.match(out, /^  files changed: 3$/m);
  assert.match(out, /^  commands: 4$/m);
  assert.match(out, /^  next steps: 2$/m);
  assert.match(out, /^  exported at: 2026-12-23 01:02:03 UTC; \d+ secrets? masked$/m);
  noLeaks(out);
  assert.ok(!out.includes('/Users/me'));

  // A Codex bundle too: its own agent label, files, commands and plan.
  const codex = verifyBundleText(serializeBundle(codexBundle()));
  assert.equal(codex.ok, true);
  assert.equal(codex.summary!.agent, 'codex');
  assert.equal(codex.summary!.agent_label, 'Codex');
  assert.equal(codex.summary!.session, CODEX_ID);
  assert.equal(codex.summary!.title, '2 files changed in src, test');
  assert.equal(codex.summary!.files_changed, 2);
  assert.equal(codex.summary!.commands, 2);
  assert.equal(codex.summary!.next_steps, 2);
  assert.equal(codex.summary!.questions, 1);
  assert.equal(codex.summary!.prompts, 1);

  // A bundle shortened to fit still verifies, and says so.
  const big = makeBundle(
    { ...parseSession('claude-code', claudeSession(ROOT, SESSION)), prompts: ['x'.repeat(BUNDLE_LIMITS.prompt * 4)] },
    { cwd: ROOT, now: NOW },
  );
  assert.equal(big.truncated, true);
  const capped = verifyBundleText(serializeBundle(big));
  assert.equal(capped.ok, true);
  assert.equal(capped.summary!.truncated, true);
  assert.match(renderVerify(capped.summary!), /; shortened to fit$/m);
});

test('tampering with a field is reported as a checksum mismatch, with the recomputed checksum', () => {
  const good = claudeBundle();
  const tampered = JSON.parse(JSON.stringify(good)) as HandoffBundle;
  tampered.record.prompts[0] = 'Do something else.';
  const result = verifyBundleText(serializeBundle(tampered));
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!, /^Handoff bundle checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\.$/);
  const s = result.summary!;
  assert.equal(s.checksum, good.checksum);
  assert.equal(s.computed_checksum, bundleChecksum(tampered));
  assert.notEqual(s.computed_checksum, s.checksum);
  assert.equal(s.checksum_ok, false);
  // The summary still describes what the damaged file claims to hold, masked as always.
  assert.equal(s.session, SESSION);
  assert.equal(s.files_changed, 3);
  assert.equal(s.commands, 4);
  assert.equal(s.next_steps, 2);

  // Any field breaks it: metadata, a file path, the plan.
  for (const mutate of [
    (b: HandoffBundle) => void (b.masked = 0),
    (b: HandoffBundle) => void (b.created_at = '2026-12-24T00:00:00.000Z'),
    (b: HandoffBundle) => void (b.record.files[0]!.path = 'src/other.js'),
    (b: HandoffBundle) => void (b.record.plan[0]!.status = 'pending'),
    (b: HandoffBundle) => void (b.record.commands.pop()),
  ]) {
    const b = JSON.parse(JSON.stringify(good)) as HandoffBundle;
    mutate(b);
    const r = verifyBundleText(serializeBundle(b));
    assert.equal(r.ok, false);
    assert.match(r.errors[0]!, /checksum does not match/);
    assert.equal(r.summary!.checksum_ok, false);
  }
});

test('wrong format, wrong version, bad JSON, non-objects, bad checksums, field errors and oversize are reported', () => {
  const good = claudeBundle();
  const { checksum: _c, ...body } = good;
  const one = (text: string) => {
    const r = verifyBundleText(text);
    assert.equal(r.ok, false);
    assert.equal(r.errors.length, 1);
    return r;
  };

  const notJson = one('{"format":"baton-handoff-bundle"');
  assert.match(notJson.errors[0]!, /^Not a handoff bundle: the file is not valid JSON\.$/);
  assert.equal(notJson.summary, null);
  assert.equal(one('not json at all').summary, null);
  assert.equal(one('[]').errors[0], 'Not a handoff bundle: the file must hold a JSON object.');
  assert.equal(one('null').summary, null);

  const wrongFormat = one(JSON.stringify({ ...good, format: 'something-else' }));
  assert.equal(wrongFormat.errors[0], 'Invalid handoff bundle: format must be "baton-handoff-bundle" (got "something-else"). This is not a Baton handoff bundle.');
  assert.equal(wrongFormat.summary, null);

  const newer = one(JSON.stringify({ ...good, version: 2 }));
  assert.equal(newer.errors[0], 'Unsupported handoff bundle version 2: this Baton reads version 1 (the bundle was made by a newer Baton).');
  assert.equal(newer.summary, null);
  const older = one(JSON.stringify({ ...good, version: 0 }));
  assert.equal(older.errors[0], 'Unsupported handoff bundle version 0: this Baton reads version 1.');
  assert.equal(one(JSON.stringify({ ...good, version: '1' })).errors[0], 'Invalid handoff bundle: version must be an integer.');

  const badChecksum = one(JSON.stringify({ ...good, checksum: 'abc' }));
  assert.equal(badChecksum.errors[0], 'Invalid handoff bundle: checksum must be a 64-character sha256 hex string.');
  assert.equal(badChecksum.summary!.checksum_ok, false);
  const { checksum: _omit, ...noChecksum } = good;
  assert.equal(one(JSON.stringify(noChecksum)).errors[0], 'Invalid handoff bundle: checksum must be a 64-character sha256 hex string.');
  assert.equal(one(JSON.stringify({ ...noChecksum, record: undefined })).summary, null);

  // A valid checksum over invalid fields still fails the field checks, and the summary says checksum_ok.
  const badAgent = one(serializeBundle(resign({ ...body, record: { ...body.record, agent: 'not-an-agent' as never } })));
  assert.match(badAgent.errors[0]!, /^Invalid handoff bundle: record\.agent must be one of:/);
  assert.equal(badAgent.summary!.checksum_ok, true);
  assert.equal(badAgent.summary!.agent_label, 'not-an-agent');
  assert.match(one(serializeBundle(resign({ ...body, record: { ...body.record, prompts: 'nope' as never } }))).errors[0]!, /record\.prompts must be an array/);
  assert.match(one(serializeBundle(resign({ ...body, record: { ...body.record, files: [{ path: 'a', change: 'renamed' as never }] } }))).errors[0]!, /record\.files\[0\]\.change must be edited, created, deleted or command/);
  assert.match(one(serializeBundle(resign({ ...body, record: { ...body.record, id: '' } }))).errors[0]!, /record\.id must not be empty/);
  assert.match(one(serializeBundle(resign({ ...body, created_at: 'yesterday' }))).errors[0]!, /created_at must be an ISO date/);

  const huge = one(' '.repeat(BUNDLE_LIMITS.bytes + 1));
  assert.match(huge.errors[0]!, /^The handoff bundle is too large \(\d+ bytes; the limit is 2097152 bytes\)\.$/);
  assert.equal(huge.summary, null);
});

test('summary text is masked like the rest: secrets and home folders never show', () => {
  const good = claudeBundle();
  const { checksum: _c, ...body } = good;
  const secret = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';
  const raw = resign({
    ...body,
    record: {
      ...body.record,
      id: secret,
      cwd: '/Users/me/app',
      files: [{ path: `${secret}/src/x.js`, change: 'edited' }],
      prompts: [`export API_TOKEN=abc123secretvalue ${secret}`],
    },
  });
  const result = verifyBundleText(serializeBundle(raw));
  assert.equal(result.ok, true);
  assert.equal(result.summary!.session, 'gh_***');
  assert.equal(result.summary!.cwd, path.join('~', 'app'));
  assert.equal(result.summary!.title, '1 file changed in gh_***');
  const json = JSON.stringify(result);
  noLeaks(json);
  assert.ok(!json.includes('/Users/me'));
  const text = renderVerify(result.summary!, { file: 'leaky.baton.json' });
  noLeaks(text);
  assert.ok(!text.includes('/Users/me'));

  // A damaged (checksum-mismatched) file is masked too: the summary describes it without leaking.
  const tampered = JSON.parse(serializeBundle(raw)) as HandoffBundle;
  tampered.record.id = `${secret}-changed`;
  tampered.record.cwd = '/Users/me/other';
  const bad = verifyBundleText(serializeBundle(tampered));
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0]!, /checksum does not match/);
  assert.equal(bad.summary!.session, 'gh_***-changed');
  assert.equal(bad.summary!.cwd, '~/other');
  noLeaks(JSON.stringify(bad));
  assert.ok(!JSON.stringify(bad).includes('/Users/me'));
});

test('title falls back like the timeline: files outside the folder, commands only, or nothing', () => {
  const good = claudeBundle();
  const { checksum: _c, ...body } = good;
  const titleOf = (record: Partial<HandoffBundle['record']>): string => {
    const r = verifyBundleText(serializeBundle(resign({ ...body, record: { ...body.record, ...record } })));
    assert.equal(r.ok, true, r.errors.join('\n'));
    return r.summary!.title;
  };
  assert.equal(titleOf({ files: [{ path: '../elsewhere/notes.txt', change: 'edited' }] }), '1 file changed outside the folder');
  assert.equal(titleOf({ files: [] }), 'no files changed; 4 commands run');
  assert.equal(titleOf({ files: [], commands: [] }), 'no files changed');
  assert.equal(titleOf({ files: [{ path: 'README.md', change: 'edited' }] }), '1 file changed in root');
  assert.equal(titleOf({ files: [{ path: 'a/1.js', change: 'edited' }, { path: 'b/2.js', change: 'edited' }, { path: 'c/3.js', change: 'edited' }] }), '3 files changed in a, b +1');
  // The title is capped at 80 characters.
  const long = titleOf({ files: [{ path: `${'a'.repeat(120)}/f.js`, change: 'edited' }] });
  assert.equal(long.length, 80);
  assert.ok(long.endsWith('…'));
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let bundleFile = '';
let codexFile = '';

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return { ...out, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), BATON_USER: 'alice', BATON_MACHINE: 'a1', ...extra };
}

function baton(args: string[], extra: Record<string, string> = {}, cwd = repo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-verify-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  await mkdir(other, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { cwd: dir, env: env(), stdio: 'ignore' });
  bundleFile = path.join(dir, 'claude.baton.json');
  codexFile = path.join(dir, 'codex.baton.json');
  await writeFile(bundleFile, serializeBundle(claudeBundle()));
  await writeFile(codexFile, serializeBundle(codexBundle()));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: verify prints OK and the summary, --json prints { ok, errors, summary }, and nothing is imported or written', async () => {
  const beforeText = await readFile(bundleFile, 'utf8');
  const ok = await baton(['verify', bundleFile]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stderr, '');
  assert.match(ok.stdout, /^OK: valid Baton handoff bundle: .*claude\.baton\.json \(format "baton-handoff-bundle" v1, checksum [0-9a-f]{64}\)\.$/m);
  assert.match(ok.stdout, /^  session id: 7a1b2c3d-0000-4000-8000-00000000abcd$/m);
  assert.match(ok.stdout, /^  agent: Claude Code$/m);
  assert.match(ok.stdout, /^  title: 3 files changed in src$/m);
  assert.match(ok.stdout, /^  time: 2026-12-19 09:00 to \d\d:\d\d UTC$/m);
  assert.match(ok.stdout, /^  files changed: 3$/m);
  assert.match(ok.stdout, /^  commands: 4$/m);
  assert.match(ok.stdout, /^  next steps: 2$/m);
  assert.match(ok.stdout, /^  exported at: 2026-12-23 01:02:03 UTC; \d+ secrets? masked$/m);
  noLeaks(ok.stdout);
  assert.ok(!ok.stdout.includes('/Users/me'));

  // --json is exactly { ok, errors, summary }, in that order.
  const json = await baton(['verify', bundleFile, '--json']);
  assert.equal(json.code, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(parsed), ['ok', 'errors', 'summary']);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.summary.session, SESSION);
  assert.equal(parsed.summary.agent, 'claude-code');
  assert.equal(parsed.summary.agent_label, 'Claude Code');
  assert.equal(parsed.summary.title, '3 files changed in src');
  assert.equal(parsed.summary.files_changed, 3);
  assert.equal(parsed.summary.commands, 4);
  assert.equal(parsed.summary.next_steps, 2);
  assert.equal(parsed.summary.exported_at, '2026-12-23T01:02:03.000Z');
  assert.equal(parsed.summary.checksum_ok, true);
  assert.equal(parsed.summary.checksum, parsed.summary.computed_checksum);
  noLeaks(json.stdout);

  // A Codex bundle from another folder (no git repository needed): verify works anywhere.
  const codex = await baton(['verify', codexFile, '--json'], {}, other);
  assert.equal(codex.code, 0, codex.stderr);
  const c = JSON.parse(codex.stdout);
  assert.equal(c.ok, true);
  assert.equal(c.summary.agent_label, 'Codex');
  assert.equal(c.summary.title, '2 files changed in src, test');
  assert.equal(c.summary.files_changed, 2);
  assert.equal(c.summary.commands, 2);
  assert.equal(c.summary.next_steps, 2);

  // Nothing was imported or written: no .git/baton, clean status, the bundle unchanged.
  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false, 'verify must not import the bundle into .git/baton');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim(), '');
  assert.equal(await readFile(bundleFile, 'utf8'), beforeText);
});

test('CLI: a tampered bundle, wrong format, missing file and truncated JSON exit 1 with a clear message', async () => {
  const tampered = JSON.parse(await readFile(bundleFile, 'utf8')) as HandoffBundle;
  tampered.record.prompts[0] = 'changed after export';
  const tamperedFile = path.join(dir, 'tampered.baton.json');
  await writeFile(tamperedFile, serializeBundle(tampered));

  const bad = await baton(['verify', tamperedFile]);
  assert.equal(bad.code, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^baton: Handoff bundle checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\.$/m);
  assert.ok(!bad.stderr.includes('changed after export'));

  // --json on the same file: the shape, ok false, and what the damaged file claims to hold.
  const badJson = await baton(['verify', tamperedFile, '--json']);
  assert.equal(badJson.code, 1);
  const parsed = JSON.parse(badJson.stdout);
  assert.deepEqual(Object.keys(parsed), ['ok', 'errors', 'summary']);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0], /checksum does not match/);
  assert.equal(parsed.summary.checksum_ok, false);
  assert.equal(parsed.summary.checksum, (JSON.parse(await readFile(bundleFile, 'utf8')) as HandoffBundle).checksum);
  assert.notEqual(parsed.summary.computed_checksum, parsed.summary.checksum);
  assert.equal(parsed.summary.session, SESSION);

  const wrongFormatFile = path.join(dir, 'wrong.baton.json');
  await writeFile(wrongFormatFile, JSON.stringify({ ...tampered, format: 'not-a-bundle' }));
  const wrongFormat = await baton(['verify', wrongFormatFile]);
  assert.equal(wrongFormat.code, 1);
  assert.match(wrongFormat.stderr, /baton: Invalid handoff bundle: format must be "baton-handoff-bundle" \(got "not-a-bundle"\)\. This is not a Baton handoff bundle\./);
  const wrongJson = await baton(['verify', wrongFormatFile, '--json']);
  assert.equal(wrongJson.code, 1);
  assert.deepEqual(JSON.parse(wrongJson.stdout), {
    ok: false,
    errors: ['Invalid handoff bundle: format must be "baton-handoff-bundle" (got "not-a-bundle"). This is not a Baton handoff bundle.'],
    summary: null,
  });

  const truncatedFile = path.join(dir, 'truncated.baton.json');
  await writeFile(truncatedFile, (await readFile(bundleFile, 'utf8')).slice(0, 120));
  const truncated = await baton(['verify', truncatedFile]);
  assert.equal(truncated.code, 1);
  assert.match(truncated.stderr, /baton: Not a handoff bundle: the file is not valid JSON\./);

  const missing = await baton(['verify', path.join(dir, 'nope.baton.json')]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /baton: Handoff bundle not found: .*nope\.baton\.json/);
  const missingJson = await baton(['verify', path.join(dir, 'nope.baton.json'), '--json']);
  assert.equal(missingJson.code, 1);
  assert.deepEqual(JSON.parse(missingJson.stdout), { ok: false, errors: [`Handoff bundle not found: ${path.join(dir, 'nope.baton.json')}`], summary: null });

  const newerFile = path.join(dir, 'newer.baton.json');
  await writeFile(newerFile, JSON.stringify({ ...JSON.parse(await readFile(bundleFile, 'utf8')), version: 2 }));
  const newer = await baton(['verify', newerFile]);
  assert.equal(newer.code, 1);
  assert.match(newer.stderr, /baton: Unsupported handoff bundle version 2: this Baton reads version 1 \(the bundle was made by a newer Baton\)\./);

  const hugeFile = path.join(dir, 'huge.baton.json');
  await writeFile(hugeFile, ' '.repeat(BUNDLE_LIMITS.bytes + 1));
  const huge = await baton(['verify', hugeFile]);
  assert.equal(huge.code, 1);
  assert.match(huge.stderr, /baton: The handoff bundle is too large \(\d+ bytes; the limit is 2097152 bytes\): .*huge\.baton\.json/);

  const noArg = await baton(['verify']);
  assert.equal(noArg.code, 1);
  assert.match(noArg.stderr, /baton: Missing bundle file: baton verify <file\.baton\.json> \[--json\]\./);

  // verify still wrote nothing anywhere.
  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim(), '');

  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('verify <FILE.baton.json>'), help.stdout);
  assert.ok(help.stdout.includes('{ ok, errors, summary }'), help.stdout);
});
