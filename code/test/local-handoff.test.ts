import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { KEEP, listLocal, localDir, markPickedUp, prune, resumeLocal, saveLocal } from '../src/local.js';
import { LEAKS, claudeSession, codexExecSession, writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * One machine, no daemon: with no hub set up, `baton handoff --from-session` keeps the handoff in
 * the repository (.git/baton/handoffs, never committed) and `baton resume` finds it there, in the
 * same folder or in a worktree, checks or rebuilds the code byte for byte, writes the brief for the
 * receiving agent and records the pickup. Nothing listens anywhere in this file: no hub is started.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
let dir = '';
let home = '';
let repo = '';

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('GIT_') || k.startsWith('CODEX_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    BATON_USER: 'alice',
    BATON_MACHINE: 'a1',
    ...extra,
  };
}

function baton(args: string[], cwd: string, extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-local-handoff-')));
  home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  // A project with no remote at all: the handoff never leaves this repository.
  repo = path.join(dir, 'app');
  git(dir, 'init', '--quiet', '-b', 'main', repo);
  await mkdir(path.join(repo, 'src'));
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(80);\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(port());\n');
  await writeFile(path.join(repo, 'src', 'port.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  await writeFile(path.join(repo, '.env'), 'API_TOKEN=abc123secretvalue\n');
  await writeClaude(path.join(home, '.claude'), repo, SESSION, claudeSession(repo, SESSION, path.join(home, 'notes.txt')));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('no hub set up: handoff --from-session keeps brief and code in .git/baton, never in a commit', async () => {
  const before = git(repo, 'status', '--porcelain');
  const refused = await baton(['handoff', '--from-session'], repo);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Brief from your Claude Code session 7a1b2c3d .* for codex:/);
  assert.match(refused.stderr, /Nothing handed off\. The brief is above and in \.git[\\/]baton[\\/]review\.md \(inside \.git: never committed or sent\)\. Read it, then run again with --yes to hand it off/);
  // With no terminal to answer in, the brief is also kept where the sender can read it.
  const review = await readFile(path.join(repo, '.git', 'baton', 'review.md'), 'utf8');
  assert.match(review, /^Brief from your Claude Code session 7a1b2c3d [\s\S]*## Session brief/);
  // The heading states the session's own times, the same the brief states (not when its file was last written).
  const span = /^Brief from your Claude Code session 7a1b2c3d \((\d{4}-\d\d-\d\d \d\d:\d\d to \S+ UTC)\), for codex:/m.exec(refused.stderr)?.[1];
  assert.ok(span, refused.stderr);
  assert.ok(refused.stderr.includes(`session (\`7a1b2c3d\`, ${span};`), 'the brief states the same times');
  assert.equal(git(repo, 'status', '--porcelain'), before, 'the review copy is inside .git: nothing new in the working tree');

  const sent = await baton(['handoff', '--from-session', '--yes', '-m', 'Over to Codex, no hub.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 id=lh_\S+ by alice\/claude-code@a1 .*\| to: codex \| waiting/);
  assert.match(sent.stdout, /the next agent runs, in this folder or a worktree of this repository: {2}baton resume/);
  assert.ok(!/No space token|baton up/.test(sent.stderr), sent.stderr);

  const store = path.join(repo, '.git', 'baton', 'handoffs');
  const files = (await readdir(store)).sort();
  assert.equal(files.length, 2, files.join(','));
  const md = await readFile(path.join(store, files.find((f) => f.endsWith('.md'))!), 'utf8');
  const meta = JSON.parse(await readFile(path.join(store, files.find((f) => f.endsWith('.json'))!), 'utf8'));
  // Who sent it and to whom, and the tree the receiver must rebuild.
  assert.deepEqual(meta.from, { user: 'alice', agent: 'claude-code', machine: 'a1' });
  assert.equal(meta.to, 'codex');
  assert.match(meta.tree, /^[0-9a-f]{40,64}$/);
  // The brief and the code state (patch included) are in the file; the secret is not.
  assert.match(md, /<!-- baton-handoff:v1 /);
  assert.match(md, /<!-- baton:work -->/);
  assert.match(md, /Over to Codex, no hub\./);
  for (const leak of LEAKS) assert.ok(!md.includes(leak), `"${leak}" in the stored handoff`);
  // Inside .git: git sees no new file, and the work tree is as it was.
  assert.equal(git(repo, 'status', '--porcelain'), before);
});

test('Codex in the same folder: `baton resume` with no name takes it, in place, with an AGENTS.md brief, and records the pickup', async () => {
  const before = git(repo, 'status', '--porcelain');
  const resumed = await baton(['resume'], repo);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, /Picked up handoff\/main v1 from alice\/claude-code@a1 in place, on main\./);
  assert.match(resumed.stdout, /already has the sender's files, byte for byte .*nothing was rebuilt/);
  assert.match(resumed.stdout, /Pickup recorded as alice\/codex@a1 in this repository \(no hub\)/);
  assert.match(resumed.stdout, /# AGENTS\.md: handoff from a Claude Code session/);
  // Run by a person (no agent marks this terminal): it says how the brief reaches Codex.
  assert.match(resumed.stdout, /Next: start Codex in this folder and give it the AGENTS\.md block below/);
  assert.equal(git(repo, 'status', '--porcelain'), before, 'the folder is untouched');
  assert.equal(git(repo, 'branch', '--list', 'baton/*'), '', 'no branch made');

  const list = await baton(['resume', '--list'], repo);
  assert.match(list.stdout, /handoff\/main v1 .* by alice\/claude-code@a1 .*\| picked up by alice\/codex@a1 at /);
  // Nothing else is waiting now.
  const again = await baton(['resume'], repo);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /No handoff is waiting in this repository: the newest, handoff\/main v1, was picked up by alice\/codex@a1/);
});

test('in a worktree of the repository: found with no hub, rebuilt on a branch and checked byte for byte', async () => {
  const wt = path.join(dir, 'app-codex');
  git(repo, 'worktree', 'add', '--quiet', '--detach', wt, 'HEAD');
  const resumed = await baton(['resume', 'handoff/main', '--json'], wt);
  assert.equal(resumed.code, 0, resumed.stderr);
  const out = JSON.parse(resumed.stdout);
  assert.equal(out.resume.matches, true);
  assert.equal(out.resume.branch, 'baton/main');
  assert.equal(out.resume.files, 2);
  assert.equal(out.handoff.picked_up.by.agent, 'codex');
  assert.equal(await readFile(path.join(wt, 'src', 'port.js'), 'utf8'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  assert.ok(!existsSync(path.join(wt, '.env')), 'the secret stayed behind');
});

test('and back: a Codex session to Claude Code in the same folder, with a CLAUDE.md brief', async () => {
  await writeFile(path.join(repo, 'src', 'cache.js'), 'export const size = Number(process.env.CACHE_SIZE ?? 100);\n');
  const id = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0003';
  await writeCodex(path.join(home, '.codex'), id, codexExecSession(repo, id));
  const sent = await baton(['handoff', '--from-session', '--yes', '-m', 'Back to Claude Code.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /handoff\/main v2 .* by alice\/codex@a1 .*\| to: claude-code \| waiting/);
  const resumed = await baton(['resume'], repo);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, /Picked up handoff\/main v2 from alice\/codex@a1 in place/);
  assert.match(resumed.stdout, /Pickup recorded as alice\/claude-code@a1/);
  assert.match(resumed.stdout, /# CLAUDE\.md: handoff from a Codex session/);
  assert.match(resumed.stdout, /Handoff note from alice\/codex@a1:\n\n> Back to Claude Code\./);
});

test('several handoffs: the newest waiting one by default, any one by name or name@version, all listed', async () => {
  const a = await baton(['handoff', '-m', 'first', '--name', 'handoff/first', '--to', 'codex'], repo);
  assert.equal(a.code, 0, a.stderr);
  const b = await baton(['handoff', '-m', 'second', '--name', 'handoff/second', '--to', 'codex'], repo);
  assert.equal(b.code, 0, b.stderr);
  const list = (await baton(['resume', '--list'], repo)).stdout.split('\n').filter(Boolean);
  assert.match(list[0]!, /^handoff\/second v1 .*\| waiting$/);
  assert.match(list[1]!, /^handoff\/first v1 .*\| waiting$/);
  const newest = await baton(['resume', '--json'], repo);
  assert.equal(JSON.parse(newest.stdout).handoff.name, 'handoff/second');
  const named = await baton(['resume', 'handoff/first', '--json'], repo);
  assert.equal(JSON.parse(named.stdout).handoff.name, 'handoff/first');
  // An older version, rebuilt in a fresh worktree.
  const wt = path.join(dir, 'app-old');
  git(repo, 'worktree', 'add', '--quiet', '--detach', wt, 'HEAD');
  const old = await baton(['resume', 'handoff/main@1', '--branch', 'baton/old', '--json'], wt);
  assert.equal(old.code, 0, old.stderr);
  assert.equal(JSON.parse(old.stdout).handoff.version, 1);
  assert.equal(JSON.parse(old.stdout).resume.matches, true);
  assert.ok(!existsSync(path.join(wt, 'src', 'cache.js')), 'v1 had no cache.js');
  const missing = await baton(['resume', 'handoff/nope'], repo);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No handoff "handoff\/nope" in this repository \(it has: .*handoff\/first/);
});

test('with a hub set up, handoffs go to the hub as before; --local keeps one in the repository', async () => {
  // A hub nobody runs: the hub path is taken (and fails before the brief), --local never calls it.
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ hub: 'http://127.0.0.1:9', token: 'bt_x' }));
  const viaHub = await baton(['handoff', '-m', 'to the hub', '--name', 'handoff/hub'], repo, { BATON_CONFIG: config });
  assert.equal(viaHub.code, 1);
  assert.ok(!/in this repository/.test(viaHub.stdout + viaHub.stderr), viaHub.stdout);
  const local = await baton(['handoff', '-m', 'mine only', '--name', 'handoff/private', '--local'], repo, { BATON_CONFIG: config });
  assert.equal(local.code, 0, local.stderr);
  assert.match(local.stdout, /Handed off, in this repository \(no hub\): handoff\/private v1/);
  // --local takes one from this repository by name, with a hub set up.
  const resumed = await baton(['resume', 'handoff/private', '--local', '--json'], repo, { BATON_CONFIG: config });
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(JSON.parse(resumed.stdout).handoff.name, 'handoff/private');
  const both = await baton(['handoff', '-m', 'x', '--local', '--hub', 'http://127.0.0.1:9'], repo);
  assert.equal(both.code, 1);
  assert.match(both.stderr, /--local keeps the handoff in this repository; --hub sends it to a hub/);
});

test('history: the newest picked-up handoffs are kept, older ones removed, waiting ones never', async () => {
  const scratch = path.join(dir, 'scratch');
  git(dir, 'init', '--quiet', '-b', 'main', scratch);
  const who = { user: 'alice', agent: 'cli', machine: 'a1' };
  const ids: string[] = [];
  for (let i = 0; i < KEEP + 3; i++) {
    const { handoff } = await saveLocal(scratch, { name: `n${i}`, content: `x${i}`, from: who, tree: 'a'.repeat(40), branch: 'main' });
    ids.push(handoff.id);
  }
  const waiting = await saveLocal(scratch, { name: 'open', content: 'open', from: who, tree: 'a'.repeat(40), branch: 'main' });
  for (const id of ids) await markPickedUp(scratch, id, who, 'done');
  const left = await listLocal(scratch);
  assert.equal(left.filter((h) => h.picked_up).length, KEEP);
  assert.ok(left.some((h) => h.id === waiting.handoff.id && !h.picked_up), 'the waiting one stays');
  assert.ok(!left.some((h) => h.id === ids[0]), 'the oldest picked-up one is gone');
  assert.equal((await readdir(await localDir(scratch))).length, 2 * (KEEP + 1));
  assert.equal(await prune(scratch), 0);
});

test('a symlinked .git/baton is refused: handoffs and sessions are never written through a link out of the repository', async () => {
  const room = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-local-link-')));
  try {
    const repo2 = path.join(room, 'repo');
    const outside = path.join(room, 'outside');
    await mkdir(repo2);
    await mkdir(outside);
    git(room, 'init', '--quiet', '-b', 'main', repo2);
    await symlink(outside, path.join(repo2, '.git', 'baton'));
    await assert.rejects(localDir(repo2), /\.git[\\/]baton is a symbolic link/);
    await assert.rejects(
      saveLocal(repo2, { name: 'handoff/x', content: '# x\n', from: { user: 'a', agent: 'b', machine: 'c' }, tree: 't', branch: 'main' }),
      /\.git[\\/]baton is a symbolic link/,
    );
    assert.deepEqual(await readdir(outside), []);
    // Also a linked `handoffs` folder under a real `.git/baton`.
    const repo3 = path.join(room, 'repo3');
    await mkdir(repo3);
    git(room, 'init', '--quiet', '-b', 'main', repo3);
    await mkdir(path.join(repo3, '.git', 'baton'));
    await symlink(outside, path.join(repo3, '.git', 'baton', 'handoffs'));
    await assert.rejects(localDir(repo3), /handoffs is a symbolic link/);
    assert.deepEqual(await readdir(outside), []);
  } finally {
    await rm(room, { recursive: true, force: true });
  }
});

test('a handoff whose code-state header is the wrong shape is refused as carrying no code state, not a raw TypeError', async () => {
  const room = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-local-head-')));
  try {
    const repo4 = path.join(room, 'repo');
    await mkdir(repo4);
    git(room, 'init', '--quiet', '-b', 'main', repo4);
    await writeFile(path.join(repo4, 'a.txt'), 'hi\n');
    git(repo4, 'add', '-A');
    git(repo4, 'commit', '--quiet', '-m', 'base');
    const dir = await localDir(repo4);
    await mkdir(dir, { recursive: true });
    const states = [
      { v: 1, base: 'a'.repeat(40) },
      { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: '', commits: 0, tree: 'b'.repeat(40), files: [], skipped: 'nope' },
      { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: '', commits: '0', tree: 'b'.repeat(40), files: [], skipped: [] },
    ];
    const record = { v: 1, name: 'handoff/bad-header', version: 1, from: { user: 'alice', agent: 'claude-code', machine: 'a1' }, created_at: '2026-12-28T00:00:00.000Z', tree: 'b'.repeat(40), branch: 'main' };
    for (const [i, state] of states.entries()) {
      const hid = `lh_test_${i}abcde`;
      await writeFile(path.join(dir, `${hid}.json`), JSON.stringify({ ...record, id: hid }, null, 2));
      await writeFile(path.join(dir, `${hid}.md`), `<!-- baton-handoff:v1 ${JSON.stringify(state)} -->\n\nbad header ${i}\n`);
      await assert.rejects(
        resumeLocal(repo4, { ref: 'handoff/bad-header', me: { user: 'bob', agent: 'codex', machine: 'b1' } }),
        (err: Error) => !(err instanceof TypeError) && /carries no code state/.test(err.message),
      );
    }
  } finally {
    await rm(room, { recursive: true, force: true });
  }
});
