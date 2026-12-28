import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BUNDLE_FORMAT, BUNDLE_LIMITS, BUNDLE_VERSION, bundleChecksum, bundleToRecord, makeBundle, parseBundle, readBundleFile, serializeBundle } from '../src/bundle.js';
import type { HandoffBundle } from '../src/bundle.js';
import { buildBrief, formatBrief } from '../src/brief.js';
import { parseSession } from '../src/session.js';
import { LEAKS, claudeSession, codexCliSession, writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * Portable handoff bundles: `baton export` writes one versioned, masked, checksummed JSON file
 * from a session; `baton import` registers it as a local session of a repository; `baton brief
 * --from-bundle` builds the brief for an agent from the bundle alone (no session store, no hub).
 */

const ROOT = path.resolve('/Users/me/app');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const resign = (b: Omit<HandoffBundle, 'checksum'>): HandoffBundle => ({ ...b, checksum: bundleChecksum(b) });

test('a Claude Code bundle carries the brief fields, masks secrets and home folders, and round-trips to the same brief', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT));
  const bundle = makeBundle(rec, { cwd: ROOT, now: new Date('2026-12-23T01:02:03.000Z') });
  assert.equal(bundle.format, BUNDLE_FORMAT);
  assert.equal(bundle.version, BUNDLE_VERSION);
  assert.equal(bundle.created_at, '2026-12-23T01:02:03.000Z');
  assert.match(bundle.checksum, /^[0-9a-f]{64}$/);
  const { checksum: _c, ...body } = bundle;
  assert.equal(bundle.checksum, bundleChecksum(body));

  // Everything a brief needs is there; nothing else is.
  assert.equal(bundle.record.id, rec.id);
  assert.equal(bundle.record.agent, 'claude-code');
  assert.equal(bundle.record.cwd, path.join('~', 'app'));
  assert.equal(bundle.record.start, rec.start);
  assert.equal(bundle.record.end, rec.end);
  assert.deepEqual(bundle.record.prompts, rec.prompts);
  assert.deepEqual(bundle.record.plan, rec.plan);
  assert.equal(bundle.record.plan_tool, 'TodoWrite');
  assert.deepEqual(bundle.record.files, [
    { path: 'src/server.js', change: 'edited' },
    { path: 'src/port.js', change: 'created' },
    { path: '../../../elsewhere/notes.txt', change: 'created' },
  ]);
  assert.equal(bundle.record.commands.length, rec.commands.length);
  assert.deepEqual(bundle.record.questions, rec.questions);
  assert.equal(bundle.record.tool_calls, rec.toolCalls);
  assert.ok(bundle.masked > 0, 'secrets and the home folder were masked');

  const text = serializeBundle(bundle);
  noLeaks(text);
  assert.ok(!text.includes('/Users/me'), 'home folder masked in the bundle');
  assert.ok(!text.includes('LEAK-'), 'no reasoning, tool output, file body or agent chatter');
  // The secret command is masked, not dropped.
  assert.match(text, /API_TOKEN=\*\*\*/);

  const parsed = parseBundle(text);
  assert.deepEqual(parsed, bundle);
  const fromBundle = bundleToRecord(parsed, { root: ROOT });
  assert.equal(fromBundle.id, rec.id);
  assert.equal(fromBundle.cwd, ROOT);
  assert.deepEqual([...fromBundle.files.keys()].map((f) => path.relative(ROOT, f)), [...rec.files.keys()].map((f) => path.relative(ROOT, f)));

  const direct = buildBrief(rec, { root: ROOT, prompts: true, target: 'codex' });
  const rebuilt = buildBrief(fromBundle, { root: ROOT, prompts: true, target: 'codex' });
  for (const key of ['agent', 'session', 'target', 'started', 'ended', 'goal', 'latest', 'prompts', 'plan', 'plan_tool', 'files', 'files_outside', 'failed', 'questions', 'commands', 'tool_calls'] as const) {
    assert.deepEqual(rebuilt[key], direct[key], `brief.${key}`);
  }
  const codex = formatBrief(rebuilt, 'codex', { from: 'a handoff bundle' });
  assert.match(codex, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(codex, /## Task\n\n> Add a --port flag/);
  assert.match(codex, /Latest request:\n\n> Also accept PORT from the environment\./);
  assert.match(codex, /update_plan/);
  assert.match(codex, /`src\/server\.js` \(edited\), `src\/port\.js` \(created\)/);
  assert.match(codex, /- `npm test` \(exit 1\)/);
  assert.match(codex, /- Should --port accept 0 for a random port\?/);
  noLeaks(codex);

  const claude = formatBrief(rebuilt, 'claude-code', { from: 'a handoff bundle' });
  assert.match(claude, /# CLAUDE\.md: handoff from a Claude Code session/);
  assert.match(claude, /TodoWrite/);
  assert.match(claude, /Add a --port flag/);
  noLeaks(claude);
});

test('a Codex bundle round-trips to a Claude Code brief', () => {
  const rec = parseSession('codex', codexCliSession(ROOT, CODEX_ID));
  const bundle = makeBundle(rec, { cwd: ROOT });
  const text = serializeBundle(bundle);
  noLeaks(text);
  assert.equal(bundle.record.agent, 'codex');
  assert.deepEqual(bundle.record.files, [
    { path: 'src/retry.js', change: 'edited' },
    { path: 'test/clock.js', change: 'created' },
  ]);
  const parsed = parseBundle(text);
  const rebuilt = buildBrief(bundleToRecord(parsed, { root: ROOT }), { root: ROOT, prompts: true, target: 'claude-code' });
  assert.equal(rebuilt.agent, 'codex');
  assert.equal(rebuilt.goal, 'Fix the flaky retry test in test/retry.test.js.');
  assert.equal(rebuilt.target, 'claude-code');
  const claude = formatBrief(rebuilt, 'claude-code', { from: 'a handoff bundle' });
  assert.match(claude, /# CLAUDE\.md: handoff from a Codex session/);
  assert.match(claude, /TodoWrite/);
  assert.match(claude, /Fix the flaky retry test/);
  assert.match(claude, /`src\/retry\.js` \(edited\), `test\/clock\.js` \(created\)/);
  assert.match(claude, /- `npm test -- retry` \(exit 1\)/);
  assert.match(claude, /- `git push origin HEAD` \(exit 128\)/);
  assert.match(claude, /- Should the retry count come from config instead of a constant\?/);
  noLeaks(claude);
});

test('malformed, wrong-version, wrong-checksum, oversized and badly typed bundles are rejected', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT));
  const good = makeBundle(rec, { cwd: ROOT });
  const { checksum: _c, ...body } = good;

  assert.throws(() => parseBundle('not json'), /not valid JSON/);
  assert.throws(() => parseBundle('[]'), /must hold a JSON object/);
  assert.throws(() => parseBundle(JSON.stringify({ ...body, format: 'something-else', checksum: good.checksum })), /format must be "baton-handoff-bundle"/);
  assert.throws(() => parseBundle(JSON.stringify({ ...body, version: 2, checksum: good.checksum })), /Unsupported handoff bundle version 2: this Baton reads version 1/);
  assert.throws(() => parseBundle(JSON.stringify({ ...body, version: 0, checksum: good.checksum })), /Unsupported handoff bundle version 0/);
  assert.throws(() => parseBundle(JSON.stringify({ ...body, version: '1', checksum: good.checksum })), /version must be an integer/);
  assert.throws(() => parseBundle(JSON.stringify({ ...body, checksum: 'abc' })), /checksum must be a 64-character/);
  const { checksum: _omit, ...noChecksum } = good;
  assert.throws(() => parseBundle(JSON.stringify(noChecksum)), /checksum must be a 64-character/);

  // Tampering with any field breaks the checksum.
  const tampered = JSON.parse(JSON.stringify(good)) as HandoffBundle;
  tampered.record.prompts[0] = 'Do something else.';
  assert.throws(() => parseBundle(JSON.stringify(tampered)), /checksum does not match/);
  const tamperedMeta = JSON.parse(JSON.stringify(good)) as HandoffBundle;
  tamperedMeta.masked = 0;
  assert.throws(() => parseBundle(JSON.stringify(tamperedMeta)), /checksum does not match/);

  // A valid checksum over malformed fields still fails field validation.
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, agent: 'not-an-agent' as never } }))), /record\.agent must be one of/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, prompts: 'nope' as never } }))), /record\.prompts must be an array/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, prompts: [1 as never] } }))), /record\.prompts\[0\] must be a string/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, plan: [{ step: 'x', status: 'done' as never }] } }))), /record\.plan\[0\]\.status must be pending, in_progress or completed/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, files: [{ path: 'a', change: 'renamed' as never }] } }))), /record\.files\[0\]\.change must be edited, created, deleted or command/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, files: [{ change: 'edited' } as never] } }))), /record\.files\[0\]\.path must be a string/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, commands: [{ command: 'x', failed: 'no' as never }] } }))), /record\.commands\[0\]\.failed must be true or false/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, tool_calls: -1 } }))), /record\.tool_calls must not be negative/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, tool_calls: 1.5 } }))), /record\.tool_calls must be an integer/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, id: '' } }))), /record\.id must not be empty/);

  // Caps.
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, prompts: ['x'.repeat(BUNDLE_LIMITS.prompt + 1)] } }))), /record\.prompts\[0\] is too long/);
  assert.throws(() => parseBundle(serializeBundle(resign({ ...body, record: { ...body.record, questions: Array.from({ length: BUNDLE_LIMITS.questions + 1 }, () => 'q') } }))), /record\.questions has too many entries/);
  assert.throws(() => parseBundle(' '.repeat(BUNDLE_LIMITS.bytes + 1)), /too large/);

  // Exporting caps a huge session rather than writing an oversized file.
  const huge = { ...rec, prompts: [rec.prompts[0]!, 'x'.repeat(BUNDLE_LIMITS.prompt * 4)], commands: Array.from({ length: 50 }, () => ({ command: 'x'.repeat(BUNDLE_LIMITS.command), failed: false })) };
  const capped = makeBundle(huge, { cwd: ROOT });
  assert.equal(capped.truncated, true);
  assert.ok(Buffer.byteLength(serializeBundle(capped), 'utf8') <= BUNDLE_LIMITS.bytes);
  assert.equal(parseBundle(serializeBundle(capped)).truncated, true);
});

let dir = '';
let homeA = '';
let homeB = '';
let repoA = '';
let repoB = '';
let bundleA = '';
let bundleC = '';

function env(home: string, user: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('GIT_') || k.startsWith('CODEX_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR' || k === 'USER' || k === 'LOGNAME') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: user,
    GIT_AUTHOR_EMAIL: `${user}@example.invalid`,
    GIT_COMMITTER_NAME: user,
    GIT_COMMITTER_EMAIL: `${user}@example.invalid`,
    BATON_USER: user,
    BATON_MACHINE: `${user}-machine`,
  };
}

function baton(home: string, user: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(home, user), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, user: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(user === 'alice' ? homeA : homeB, user), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function initRepo(repo: string, user: string): Promise<void> {
  git(dir, user, 'init', '--quiet', '-b', 'main', repo);
  await mkdir(path.join(repo, 'src'));
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(80);\n');
  git(repo, user, 'add', '-A');
  git(repo, user, 'commit', '--quiet', '-m', 'base');
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(port());\n');
  await writeFile(path.join(repo, 'src', 'port.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-bundle-')));
  homeA = path.join(dir, 'home-alice');
  homeB = path.join(dir, 'home-bob');
  await mkdir(homeA, { recursive: true });
  await mkdir(homeB, { recursive: true });
  repoA = path.join(dir, 'repo-alice');
  repoB = path.join(dir, 'repo-bob');
  await initRepo(repoA, 'alice');
  await initRepo(repoB, 'bob');
  await writeClaude(path.join(homeA, '.claude'), repoA, SESSION, claudeSession(repoA, SESSION, path.join(homeA, 'notes.txt')));
  await writeCodex(path.join(homeA, '.codex'), CODEX_ID, codexCliSession(repoA, CODEX_ID));
  bundleA = path.join(dir, 'claude.baton.json');
  bundleC = path.join(dir, 'codex.baton.json');
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: export -> import -> brief for Codex and Claude Code, then handoff and resume from the imported session', async () => {
  // Export both sessions from Alice's machine.
  const expA = await baton(homeA, 'alice', ['export', SESSION.slice(0, 8), '--out', bundleA, '--repo', repoA], repoA);
  assert.equal(expA.code, 0, expA.stderr);
  assert.match(expA.stdout, /Exported Claude Code session 7a1b2c3d to .*claude\.baton\.json/);
  const textA = await readFile(bundleA, 'utf8');
  noLeaks(textA);
  const jsonA = JSON.parse(textA) as HandoffBundle;
  assert.equal(jsonA.format, BUNDLE_FORMAT);
  assert.equal(jsonA.version, BUNDLE_VERSION);
  assert.equal(jsonA.record.id, SESSION);
  assert.equal(jsonA.record.agent, 'claude-code');

  const expC = await baton(homeA, 'alice', ['export', 'codex', '--out', bundleC, '--repo', repoA], repoA);
  assert.equal(expC.code, 0, expC.stderr);
  assert.match(expC.stdout, /Exported Codex session 0193aaaa to .*codex\.baton\.json/);
  const textC = await readFile(bundleC, 'utf8');
  noLeaks(textC);
  assert.equal((JSON.parse(textC) as HandoffBundle).record.agent, 'codex');

  // Bob's machine has no session store at all: import registers the bundle in his repository (.git/baton/sessions).
  const statusBefore = git(repoB, 'bob', 'status', '--porcelain');
  const impA = await baton(homeB, 'bob', ['import', bundleA, '--repo', repoB], repoB);
  assert.equal(impA.code, 0, impA.stderr);
  assert.match(impA.stdout, /Imported Claude Code session 7a1b2c3d/);
  assert.match(impA.stdout, /inside \.git: never committed/);
  const again = await baton(homeB, 'bob', ['import', bundleA, '--repo', repoB], repoB);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /Already imported Claude Code session 7a1b2c3d/);
  assert.equal(git(repoB, 'bob', 'status', '--porcelain'), statusBefore, 'the imported bundle is inside .git: nothing new in the working tree');
  const impC = await baton(homeB, 'bob', ['import', bundleC, '--repo', repoB], repoB);
  assert.equal(impC.code, 0, impC.stderr);
  assert.match(impC.stdout, /Imported Codex session 0193aaaa/);

  // Brief for Codex from the Claude Code bundle: an AGENTS.md block.
  const briefCodex = await baton(homeB, 'bob', ['brief', '--from-bundle', bundleA, '--agent', 'codex', '--prompts', '--repo', repoB], repoB);
  assert.equal(briefCodex.code, 0, briefCodex.stderr);
  assert.match(briefCodex.stdout, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(briefCodex.stdout, /## Task\n\n> Add a --port flag to the server, default 8080, and make the tests pass\./);
  assert.match(briefCodex.stdout, /Latest request:\n\n> Also accept PORT from the environment\./);
  assert.match(briefCodex.stdout, /update_plan/);
  assert.match(briefCodex.stdout, /`src\/server\.js` \(edited\), `src\/port\.js` \(created\)/);
  assert.match(briefCodex.stdout, /- `npm test` \(exit 1\)/);
  assert.match(briefCodex.stdout, /- Should --port accept 0 for a random port\?/);
  noLeaks(briefCodex.stdout);

  // Brief for Claude Code from the same bundle: a CLAUDE.md block.
  const briefClaude = await baton(homeB, 'bob', ['brief', '--from-bundle', bundleA, '--agent', 'claude-code', '--prompts', '--repo', repoB], repoB);
  assert.equal(briefClaude.code, 0, briefClaude.stderr);
  assert.match(briefClaude.stdout, /# CLAUDE\.md: handoff from a Claude Code session/);
  assert.match(briefClaude.stdout, /TodoWrite/);
  assert.match(briefClaude.stdout, /Add a --port flag/);
  noLeaks(briefClaude.stdout);

  // Brief for Claude Code from the Codex bundle.
  const briefFromCodex = await baton(homeB, 'bob', ['brief', '--from-bundle', bundleC, '--agent', 'claude-code', '--prompts', '--repo', repoB], repoB);
  assert.equal(briefFromCodex.code, 0, briefFromCodex.stderr);
  assert.match(briefFromCodex.stdout, /# CLAUDE\.md: handoff from a Codex session/);
  assert.match(briefFromCodex.stdout, /Fix the flaky retry test in test\/retry\.test\.js\./);
  assert.match(briefFromCodex.stdout, /`src\/retry\.js` \(edited\), `test\/clock\.js` \(created\)/);
  assert.match(briefFromCodex.stdout, /- `npm test -- retry` \(exit 1\)/);
  noLeaks(briefFromCodex.stdout);

  // Without --prompts the goal and latest prompt stay out, as with handoff --from-session.
  const quiet = await baton(homeB, 'bob', ['brief', '--from-bundle', bundleA, '--agent', 'codex', '--repo', repoB], repoB);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.match(quiet.stdout, /The sender left the prompts out of this handoff\./);
  assert.ok(!quiet.stdout.includes('Add a --port flag'));

  // handoff --from-session finds the imported bundle; resume then picks up the handoff as usual.
  const sent = await baton(homeB, 'bob', ['handoff', '--from-session', SESSION.slice(0, 8), '--to', 'codex', '--prompts', '--yes', '-m', 'From the imported bundle.', '--repo', repoB], repoB);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\)/);
  assert.match(sent.stdout, /brief: goal, 3 plan step\(s\), 2 file\(s\), 2 failing command\(s\), 2 open question\(s\)/);
  const resumed = await baton(homeB, 'bob', ['resume', '--repo', repoB], repoB);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, /in place, on main/);
  assert.match(resumed.stdout, /already has the sender's files, byte for byte/);
  assert.match(resumed.stdout, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(resumed.stdout, /Add a --port flag/);
  assert.match(resumed.stdout, /Should --port accept 0 for a random port\?/);
  noLeaks(resumed.stdout);
});

test('CLI: help lists export, import and brief; bad files and bad arguments fail clearly', async () => {
  const help = await baton(homeB, 'bob', ['--help'], repoB);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('export <session-id|latest|AGENT> --out FILE.baton.json'), help.stdout);
  assert.ok(help.stdout.includes('import <FILE.baton.json>'), help.stdout);
  assert.ok(help.stdout.includes('brief --from-bundle <FILE.baton.json> --agent <target>'), help.stdout);

  const noOut = await baton(homeA, 'alice', ['export', 'latest', '--repo', repoA], repoA);
  assert.equal(noOut.code, 1);
  assert.match(noOut.stderr, /Missing --out <file\.baton\.json>/);

  const noBundle = await baton(homeB, 'bob', ['brief', '--agent', 'codex'], repoB);
  assert.equal(noBundle.code, 1);
  assert.match(noBundle.stderr, /baton brief needs --from-bundle/);

  const noAgent = await baton(homeB, 'bob', ['brief', '--from-bundle', bundleA], repoB);
  assert.equal(noAgent.code, 1);
  assert.match(noAgent.stderr, /Missing --agent <target>/);

  const missing = await baton(homeB, 'bob', ['import', path.join(dir, 'nope.baton.json'), '--repo', repoB], repoB);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Handoff bundle not found/);

  const badFile = path.join(dir, 'bad.baton.json');
  await writeFile(badFile, '{"format":"baton-handoff-bundle"');
  const badJson = await baton(homeB, 'bob', ['import', badFile, '--repo', repoB], repoB);
  assert.equal(badJson.code, 1);
  assert.match(badJson.stderr, /not valid JSON/);

  const tampered = JSON.parse(await readFile(bundleA, 'utf8')) as HandoffBundle;
  tampered.record.prompts[0] = 'tampered';
  const tamperedFile = path.join(dir, 'tampered.baton.json');
  await writeFile(tamperedFile, JSON.stringify(tampered));
  const badSum = await baton(homeB, 'bob', ['brief', '--from-bundle', tamperedFile, '--agent', 'codex', '--repo', repoB], repoB);
  assert.equal(badSum.code, 1);
  assert.match(badSum.stderr, /checksum does not match/);

  const newer = { ...JSON.parse(await readFile(bundleA, 'utf8')), version: 2 };
  const newerFile = path.join(dir, 'newer.baton.json');
  await writeFile(newerFile, JSON.stringify(newer));
  const badVersion = await baton(homeB, 'bob', ['import', newerFile, '--repo', repoB], repoB);
  assert.equal(badVersion.code, 1);
  assert.match(badVersion.stderr, /Unsupported handoff bundle version 2: this Baton reads version 1/);

  const hugeFile = path.join(dir, 'huge.baton.json');
  await writeFile(hugeFile, ' '.repeat(BUNDLE_LIMITS.bytes + 1));
  const tooBig = await baton(homeB, 'bob', ['import', hugeFile, '--repo', repoB], repoB);
  assert.equal(tooBig.code, 1);
  assert.match(tooBig.stderr, /too large/);
  await assert.rejects(readBundleFile(hugeFile), /too large/);
});

test('a deeply nested bundle value is refused with a clear error, never a stack overflow', () => {
  const deep = (n: number): string => '['.repeat(n) + '1' + ']'.repeat(n);
  const body = { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, created_at: '2026-01-01T00:00:00.000Z', masked: 0, truncated: false, checksum: '0'.repeat(64) };
  const text = JSON.stringify({ ...body, record: { id: 'x', agent: 'claude-code', prompts: [], plan: [], files: [], commands: [], questions: [], tool_calls: 0 } }).replace('"prompts":[]', `"prompts":${deep(50_000)}`);
  assert.throws(
    () => parseBundle(text),
    (err: Error) => !(err instanceof RangeError) && /^Invalid handoff bundle: .*nested too deeply/.test(err.message),
  );
  const fmt = `{"format":${deep(50_000)},"version":1}`;
  assert.throws(
    () => parseBundle(fmt),
    (err: Error) => err.message.startsWith(`Invalid handoff bundle: format must be "${BUNDLE_FORMAT}" (got an array). This is not a Baton handoff bundle.`),
  );
  assert.throws(() => parseBundle(JSON.stringify({ ...body, format: 'nope' })), /format must be "baton-handoff-bundle" \(got "nope"\)/);
});
