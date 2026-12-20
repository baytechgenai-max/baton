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
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** A short Claude Code transcript for `cwd`, in the shape Claude Code writes (see code/test/session-fixtures.ts). */
async function writeSession(cwd) {
  const id = '0b7a7e2c-5d1f-4c3e-9a64-2f1e8d9c0a11';
  let t = Date.now() - 5 * 60_000;
  const entry = (type, extra) => ({ type, sessionId: id, cwd, gitBranch: 'main', isSidechain: false, uuid: `u${t}`, timestamp: new Date((t += 7000)).toISOString(), ...extra });
  const user = (content, extra = {}) => entry('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content) => entry('assistant', { message: { role: 'assistant', content } });
  const use = (tid, name, input) => ({ type: 'tool_use', id: tid, name, input });
  const result = (tid, isError, toolUseResult, text) => user([{ type: 'tool_result', tool_use_id: tid, content: text, is_error: isError }], { toolUseResult });
  const lines = [
    user([{ type: 'text', text: 'Make the greeting configurable with GREETING, and keep the tests green.' }]),
    assistant([
      { type: 'text', text: 'I will read the env var in greet.js first.' },
      use('t1', 'TodoWrite', {
        todos: [
          { content: 'Read GREETING in greet.js', status: 'completed', activeForm: 'Reading GREETING' },
          { content: 'Update test.js for the new default', status: 'in_progress', activeForm: 'Updating the test' },
          { content: 'Mention GREETING in README.md', status: 'pending', activeForm: 'Documenting GREETING' },
        ],
      }),
    ]),
    result('t1', false, { oldTodos: [], newTodos: [] }, 'ok'),
    assistant([use('t2', 'Edit', { file_path: path.join(cwd, 'greet.js'), old_string: "'hello'", new_string: "process.env.GREETING ?? 'hello'" })]),
    result('t2', false, { filePath: path.join(cwd, 'greet.js') }, 'ok'),
    assistant([use('t3', 'Write', { file_path: path.join(cwd, 'NOTES.md'), content: '...' })]),
    result('t3', false, { type: 'create', filePath: path.join(cwd, 'NOTES.md') }, 'ok'),
    assistant([use('t4', 'Bash', { command: 'node test.js', description: 'run the test' })]),
    result('t4', true, 'Error: Exit code 1', 'Error: Exit code 1'),
    assistant([{ type: 'text', text: 'The test still expects the old default. Should GREETING be empty-string aware?' }]),
  ];
  const dir = path.join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const then = new Date(t);
  await utimes(file, then, then);
}

/**
 * A short Codex rollout for `cwd`, in the shape current Codex releases write under
 * $CODEX_HOME/sessions/YYYY/MM/DD (see codexSession in code/test/session-fixtures.ts): session_meta,
 * turn_context, the prompt, `update_plan`, `exec_command` calls (one of them `apply_patch`), and the
 * `item_completed` events for the prompt, commands, file change and final answer.
 */
async function writeCodexRollout(cwd) {
  const id = '01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6a7b';
  let t = Date.now() - 60_000;
  const at = () => new Date((t += 4000)).toISOString();
  const item = (payload) => ({ timestamp: at(), type: 'response_item', payload });
  const done = (it) => ({ timestamp: at(), type: 'event_msg', payload: { type: 'item_completed', item: it } });
  const call = (call_id, name, args) => item({ type: 'function_call', name, arguments: JSON.stringify(args), call_id });
  const out = (call_id, code) => item({ type: 'function_call_output', call_id, output: `Chunk ID: ${call_id}\nWall time: 0.1 seconds\nProcess exited with code ${code}\nOutput:\n` });
  const ran = (cmd, code) => done({ type: 'CommandExecution', id: `cmd-${t}`, command: ['/bin/zsh', '-lc', cmd], cwd, exit_code: code, status: code === 0 ? 'completed' : 'failed', aggregated_output: '', source: 'agent' });
  const prompt = 'Finish what Claude Code started: test.js should pass with and without GREETING.';
  const patch = "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: test.js\n@@\n-if (greeting() !== 'hello') process.exit(1);\n+if (greeting() !== (process.env.GREETING ?? 'hello')) process.exit(1);\n*** End Patch\nEOF";
  const lines = [
    { timestamp: at(), type: 'session_meta', payload: { id, timestamp: at(), cwd, originator: 'codex_cli_rs', cli_version: '0.177.0', source: 'cli', thread_source: 'user' } },
    { timestamp: at(), type: 'turn_context', payload: { cwd, approval_policy: 'on-request', model: 'gpt' } },
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }] }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }),
    done({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: prompt, text_elements: [] }] }),
    call('c1', 'update_plan', {
      plan: [
        { step: 'Update test.js for the new default', status: 'completed' },
        { step: 'Decide what an empty GREETING means', status: 'in_progress' },
        { step: 'Mention GREETING in README.md', status: 'pending' },
      ],
    }),
    item({ type: 'function_call_output', call_id: 'c1', output: 'Plan updated' }),
    call('c2', 'exec_command', { cmd: 'node test.js' }),
    out('c2', 1),
    ran('node test.js', 1),
    call('c3', 'exec_command', { cmd: patch }),
    out('c3', 0),
    done({ type: 'FileChange', id: 'f1', status: 'completed', changes: { [path.join(cwd, 'test.js')]: { type: 'update', unified_diff: '@@', move_path: null } } }),
    call('c4', 'exec_command', { cmd: 'node test.js' }),
    out('c4', 0),
    ran('node test.js', 0),
    call('c5', 'exec_command', { cmd: 'GREETING= node test.js' }),
    out('c5', 1),
    ran('GREETING= node test.js', 1),
    done({ type: 'AgentMessage', id: 'a1', phase: 'final_answer', content: [{ type: 'Text', text: 'test.js passes now. An empty GREETING prints an empty line. Should an empty GREETING fall back to hello?' }] }),
  ];
  const day = new Date();
  const dir = path.join(env.CODEX_HOME, 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `rollout-${day.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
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
  await writeSession(project);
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
  await writeCodexRollout(project);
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
