#!/usr/bin/env node
// Try the main job before pointing it at your own work: hand a Claude Code session to Codex on this
// machine and back again, with the real `baton` commands, in a sandbox that is removed afterwards.
//
// It starts `baton up --local` on a free port, makes a scratch git project with an origin, puts a
// short Claude Code session transcript for it where Claude Code keeps them (in the sandbox, not in
// your ~/.claude), and then runs what you would run:
//   1. baton handoff --from-session --yes -m   in the project (the brief is printed before it is sent)
//   2. baton resume handoff/main               Codex, in the same folder: picked up in place
//   3. baton resume handoff/main               in a separate clone (another folder or machine): rebuilt
// and back: Codex works on (its rollout goes where Codex keeps them, in the sandbox's CODEX_HOME), then
//   4. baton handoff --from-session --yes -m   the newest session is now Codex's: published as <you>/codex
//   5. baton resume handoff/main               Claude Code, in the same folder: a CLAUDE.md brief for TodoWrite
// Nothing touches your ~/.baton, ~/.claude, ~/.codex or git config, and nothing listens beyond 127.0.0.1.
//
//   npm run build && npm run try          (add -- --keep to keep the sandbox and print its path)
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeClaudeSession, writeCodexRollout } from './synthetic-sessions.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'code', 'dist', 'cli.js');
const keep = process.argv.includes('--keep');
const started = performance.now();

const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-try-')));
const env = {
  ...process.env,
  BATON_CONFIG: path.join(sandbox, 'baton', 'config.json'),
  CLAUDE_CONFIG_DIR: path.join(sandbox, 'claude'),
  CODEX_HOME: path.join(sandbox, 'codex'),
  // A scratch identity for the scratch project's commits; your own git config is not read or changed.
  GIT_CONFIG_GLOBAL: path.join(sandbox, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'You',
  GIT_AUTHOR_EMAIL: 'you@example.invalid',
  GIT_COMMITTER_NAME: 'You',
  GIT_COMMITTER_EMAIL: 'you@example.invalid',
};
// BATON_* would point at your own hub; CLAUDECODE / CODEX_* say which agent runs the command (when you
// run this inside one), and the try plays both agents itself.
for (const name of ['BATON_HUB', 'BATON_TOKEN', 'BATON_PIN', 'BATON_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED']) delete env[name];

let hub;
async function cleanup() {
  if (hub && hub.exitCode === null) {
    hub.kill('SIGINT');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        hub.kill('SIGKILL');
        resolve();
      }, 5000);
      hub.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (!keep) await rm(sandbox, { recursive: true, force: true });
}
process.on('SIGINT', () => void cleanup().then(() => process.exit(130)));

function run(file, args, cwd) {
  return new Promise((resolve) => {
    execFile(file, args, { cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

async function git(cwd, ...args) {
  const r = await run('git', args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

const indent = (text) => text.trimEnd().split('\n').map((l) => `    ${l}`).join('\n');

/** Run `baton <args>` in `cwd`, print it the way a terminal would, and fail unless `expect` matches. */
async function baton(step, args, cwd, expect, { headOnly = 0 } = {}) {
  console.log(`\n${step}\n  $ baton ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
  const r = await run(process.execPath, [cli, ...args], cwd);
  const out = [r.stderr, r.stdout].filter((s) => s.trim()).join('\n');
  const shown = headOnly ? out.split('\n').slice(0, headOnly).join('\n') + '\n(then the same brief as in step 2)' : out;
  console.log(indent(shown));
  if (r.code !== 0 || !expect.test(r.stdout)) throw new Error(`\`baton ${args.join(' ')}\` did not do what it should (exit ${r.code}).`);
  return r.stdout;
}

let ok = false;
try {
  // The hub, for this machine only (what you would leave running in another terminal).
  console.log(`Sandbox: ${sandbox}${keep ? ' (kept)' : ' (removed at the end)'}`);
  console.log('\nIn another terminal you would leave running:\n  $ baton up --local');
  hub = spawn(process.execPath, [cli, 'up', '--local', '--port', '0', '--mcp-port', '0', '--data', path.join(sandbox, 'hub'), '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const info = await new Promise((resolve, reject) => {
    let buf = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`baton up --local did not start in 30 s: ${err.trim()}`)), 30_000);
    hub.stderr.on('data', (d) => (err += d));
    hub.stdout.on('data', (d) => {
      buf += d;
      const line = buf.split('\n').find((l) => l.startsWith('{'));
      if (line && buf.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      }
    });
    hub.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`baton up --local exited (${code}): ${err.trim()}`));
    });
  });
  console.log(indent(`Baton is up on this machine only: space "${info.space.name}", hub ${info.localHub}.`));

  // A project Claude Code has been working in: pushed once, then edited and not committed.
  const origin = path.join(sandbox, 'origin.git');
  const project = path.join(sandbox, 'greeter');
  await git(sandbox, 'init', '--quiet', '--bare', '-b', 'main', origin);
  await git(sandbox, 'clone', '--quiet', origin, project);
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => 'hello';\n");
  await writeFile(path.join(project, 'test.js'), "import { greeting } from './greet.js';\nif (greeting() !== 'hello') process.exit(1);\n");
  await git(project, 'add', '-A');
  await git(project, 'commit', '--quiet', '-m', 'greeter');
  await git(project, 'push', '--quiet', 'origin', 'HEAD:main');
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => process.env.GREETING ?? 'hello';\n");
  await writeFile(path.join(project, 'NOTES.md'), 'GREETING overrides the default greeting.\n');
  await writeClaudeSession(env.CLAUDE_CONFIG_DIR, project);
  console.log(`\nA project Claude Code worked in, with uncommitted edits: ${path.basename(project)}/ (greet.js changed, NOTES.md new), and its session transcript.`);

  const handed = await baton(
    '1. Claude Code stops (out of quota, or you want a second opinion). In its folder:',
    ['handoff', '--from-session', '--yes', '-m', 'GREETING should override the default greeting; test.js is still red.'],
    project,
    /Handed off: handoff\/main/,
  );
  const name = /Handed off: (\S+)/.exec(handed)[1];
  await baton('2. Codex, in the same folder (or ask Codex to call baton_resume):', ['resume', name], project, /in place.*\n.*byte for byte[\s\S]*Acknowledged as \S+\/codex@/);
  const clone = path.join(sandbox, 'greeter-codex');
  await git(sandbox, 'clone', '--quiet', origin, clone);
  console.log(`\n   (Another folder, or a teammate's machine, works too: a clean clone, ${path.basename(clone)}/, gets the code rebuilt.)`);
  await baton('3. In that clone:', ['resume', name], clone, /matches the sender's byte for byte/, { headOnly: 4 });

  // And back: Codex works on in the first folder, then hands its session to Claude Code.
  await writeFile(path.join(project, 'test.js'), "import { greeting } from './greet.js';\nif (greeting() !== (process.env.GREETING ?? 'hello')) process.exit(1);\n");
  await writeCodexRollout(env.CODEX_HOME, project);
  console.log(`\n   (Codex works on in ${path.basename(project)}/: it fixes test.js and leaves its own session record.)`);
  await baton('4. Codex stops. In the same folder, the newest session is now Codex\'s:', ['handoff', '--from-session', '--yes', '-m', 'Back to Claude Code: decide the empty GREETING case.'], project, /Handed off: handoff\/main v2 .* by \S+\/codex@/);
  await baton('5. Claude Code, in the same folder:', ['resume', name], project, /in place[\s\S]*as \S+\/claude-code@[\s\S]*# CLAUDE\.md: handoff from a Codex session[\s\S]*TodoWrite[\s\S]*\[ \] Decide what an empty GREETING means \(in progress\)[\s\S]*`test\.js` \(edited\)[\s\S]*`GREETING= node test\.js` \(exit 1\)[\s\S]*Should an empty GREETING fall back to hello\?/);

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    [
      '',
      `Done in ${seconds} s: Claude Code to Codex (picked up twice) and back to Claude Code, each pickup checked byte for byte.`,
      '',
      'Your turn, with your own project (after `npm link -w code` puts baton and baton-mcp on your PATH;',
      `without it, run alias baton="node '${cli}'" in each terminal, or type that path):`,
      '  terminal 2:                                baton up --local',
      '  in the folder Claude Code worked in:       baton handoff --from-session',
      `  Codex, in the same folder:                 baton resume ${name.startsWith('handoff/') ? 'handoff/<your branch>' : name}`,
      '  and back: the same two commands; the newest session (Claude Code or Codex) is the one handed off.',
    ].join('\n'),
  );
  ok = true;
} catch (err) {
  console.error(`\ntry-handoff: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  if (!ok) process.exitCode = 1;
}
