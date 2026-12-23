import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildDiff, renderDiff } from '../src/diff.js';
import { parseSession } from '../src/session.js';
import { writeClaude } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton diff`: two sessions compared across agents. The unit cases build the records directly;
 * the CLI cases drive the real binary the way `baton handoff --from-session` finds sessions
 * (newest, an agent's newest, an id or id prefix, a transcript path) with a scratch HOME, so no
 * real agent store is read.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const A_ID = 'aaaa1111-2222-4333-8444-555566667777';
const B_ID = 'bbbb1111-2222-4333-8444-555566667777';
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

interface Spec {
  id: string;
  prompts: string[];
  todos: { content: string; status: string }[];
  edits: { path: string; create?: boolean }[];
  runs: { command: string; exit?: number }[];
}

/** A Claude Code transcript with just what the diff reads: prompts, TodoWrite, edits, Bash runs. */
function transcript(cwd: string, spec: Spec): string {
  let t = Date.parse('2026-12-20T09:00:00.000Z');
  const lines: Record<string, unknown>[] = [];
  const base = (type: string): Record<string, unknown> => ({ type, sessionId: spec.id, cwd, gitBranch: 'main', isSidechain: false, uuid: `u${t}`, timestamp: new Date((t += 1000)).toISOString() });
  const user = (content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...base('user'), message: { role: 'user', content }, ...extra });
  const assistant = (blocks: unknown[]): Record<string, unknown> => ({ ...base('assistant'), message: { role: 'assistant', content: blocks } });
  const result = (id: string, failed: boolean, toolUseResult: unknown = {}): Record<string, unknown> => ({
    ...base('user'),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: failed ? 'Error: Exit code 1' : 'ok', is_error: failed }] },
    toolUseResult,
  });
  for (const text of spec.prompts) lines.push(user(text));
  lines.push(assistant([{ type: 'tool_use', id: 'todo-1', name: 'TodoWrite', input: { todos: spec.todos.map((x) => ({ content: x.content, status: x.status, activeForm: x.content })) } }]));
  lines.push(result('todo-1', false));
  spec.edits.forEach((edit, i) => {
    const id = `edit-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: edit.create ? 'Write' : 'Edit', input: { file_path: path.join(cwd, edit.path), content: 'x', old_string: 'a', new_string: 'b' } }]));
    lines.push(result(id, false, edit.create ? { type: 'create', filePath: path.join(cwd, edit.path) } : { filePath: path.join(cwd, edit.path) }));
  });
  spec.runs.forEach((run, i) => {
    const id = `run-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: run.command } }]));
    lines.push(run.exit !== undefined ? result(id, true) : result(id, false, { stdout: 'ok', stderr: '' }));
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

const SPEC_A: Spec = {
  id: A_ID,
  prompts: ['Shared: add a /health endpoint.', 'A only: also add metrics.'],
  todos: [
    { content: 'Write the handler', status: 'completed' },
    { content: 'Add tests', status: 'in_progress' },
    { content: 'Update docs', status: 'pending' },
  ],
  edits: [
    { path: 'src/shared.js' },
    { path: 'src/only-a.js', create: true },
    { path: 'src/status.js', create: true },
  ],
  runs: [
    { command: 'npm test', exit: 1 },
    { command: 'npm run lint' },
    { command: `git push https://${SECRET}@example.com/r.git`, exit: 1 },
  ],
};

const SPEC_B: Spec = {
  id: B_ID,
  prompts: ['Shared: add a /health endpoint.', 'B only: also add tracing.'],
  todos: [
    { content: 'Write the handler', status: 'completed' },
    { content: 'Add tests', status: 'pending' },
    { content: 'Add tracing', status: 'pending' },
  ],
  edits: [
    { path: 'src/shared.js' },
    { path: 'src/only-b.js', create: true },
    { path: 'src/status.js', create: true },
  ],
  runs: [
    { command: 'npm test', exit: 1 },
    { command: 'npm run lint' },
    { command: 'rm src/status.js' },
    { command: 'b-only-cmd' },
  ],
};

/** The repo both synthetic sessions ran in. */
const REPO = '/Users/me/app';
const recA = () => parseSession('claude-code', transcript(REPO, SPEC_A), REPO);
const recB = () => parseSession('claude-code', transcript(REPO, SPEC_B), REPO);

test('buildDiff splits prompts, files, commands and plan into only A, only B, shared and status changes', () => {
  const d = buildDiff(recA(), recB(), { aRoot: REPO, bRoot: REPO });
  assert.equal(d.a.session, A_ID);
  assert.equal(d.b.session, B_ID);
  assert.equal(d.a.label, 'Claude Code');
  assert.equal(d.same, false);

  assert.deepEqual(d.prompts.shared, ['Shared: add a /health endpoint.']);
  assert.deepEqual(d.prompts.only_a, ['A only: also add metrics.']);
  assert.deepEqual(d.prompts.only_b, ['B only: also add tracing.']);
  assert.deepEqual({ a: d.prompts.a, b: d.prompts.b }, { a: 2, b: 2 });

  assert.deepEqual(d.files.only_a, [{ path: 'src/only-a.js', change: 'created' }]);
  assert.deepEqual(d.files.only_b, [{ path: 'src/only-b.js', change: 'created' }]);
  assert.deepEqual(d.files.changed, [{ path: 'src/status.js', a: 'created', b: 'deleted' }]);
  assert.deepEqual(d.files.shared, [{ path: 'src/shared.js', change: 'edited' }]);
  assert.deepEqual({ a: d.files.a, b: d.files.b }, { a: 3, b: 3 });

  assert.deepEqual(d.commands.shared, ['npm test', 'npm run lint']);
  assert.equal(d.commands.only_a.length, 1);
  assert.ok(!d.commands.only_a[0]!.includes(SECRET), 'the token is masked from the command');
  assert.match(d.commands.only_a[0]!, /gh_\*\*\*/);
  assert.deepEqual(d.commands.only_b, ['rm src/status.js', 'b-only-cmd']);
  assert.ok(d.masked > 0);

  assert.deepEqual(d.plan.shared, [{ step: 'Write the handler', status: 'completed' }]);
  assert.deepEqual(d.plan.only_a, [{ step: 'Update docs', status: 'pending' }]);
  assert.deepEqual(d.plan.only_b, [{ step: 'Add tracing', status: 'pending' }]);
  assert.deepEqual(d.plan.changed, [{ step: 'Add tests', a: 'in_progress', b: 'pending' }]);

  const text = renderDiff(d);
  assert.match(text, /^baton diff: Claude Code aaaa1111 vs Claude Code bbbb1111$/m);
  assert.match(text, /^Prompts \(2 in A, 2 in B; 1 shared\)$/m);
  assert.match(text, /^Files \(3 in A, 3 in B; 1 shared\)$/m);
  assert.match(text, /^Commands \(3 in A, 4 in B; 2 shared\)$/m);
  assert.match(text, /^Plan \(3 steps in A, 3 in B; 1 shared\)$/m);
  assert.match(text, /^Summary: prompts 1 shared, 1 only in A, 1 only in B;/m);
  assert.match(text, /src\/status\.js: created in A, deleted in B/);
  assert.match(text, /Add tests: in progress in A, pending in B/);
  assert.ok(!text.includes(SECRET), 'the token was masked from the text');
  assert.ok(!text.includes('LEAK'), 'no reasoning or tool output');
});

test('the same session given twice is no differences', () => {
  const d = buildDiff(recA(), recA(), { aRoot: REPO, bRoot: REPO });
  assert.equal(d.same, true);
  assert.equal(d.summary, 'no differences');
  for (const list of [d.prompts.only_a, d.prompts.only_b, d.files.only_a, d.files.only_b, d.files.changed, d.commands.only_a, d.commands.only_b, d.plan.only_a, d.plan.only_b, d.plan.changed]) assert.deepEqual(list, []);
  assert.deepEqual(d.prompts.shared, ['Shared: add a /health endpoint.', 'A only: also add metrics.']);
  const text = renderDiff(d);
  assert.match(text, /^No differences\.$/m);
  assert.match(text, /^Summary: no differences$/m);
});

test('buildDiff ignores files outside the repository and counts them apart', () => {
  const text = transcript(REPO, {
    id: 'cccc1111-2222-4333-8444-555566667777',
    prompts: ['one'],
    todos: [],
    edits: [
      { path: 'src/inside.js', create: true },
      { path: '../outside/notes.txt', create: true },
    ],
    runs: [],
  });
  const rec = parseSession('claude-code', text, REPO);
  const d = buildDiff(rec, rec, { aRoot: REPO, bRoot: REPO });
  assert.equal(d.a.files, 1);
  assert.equal(d.a.files_outside, 1);
  assert.equal(d.same, true);
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let aFile = '';
let bFile = '';

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return { ...out, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), BATON_USER: 'alice', BATON_MACHINE: 'a1', ...extra };
}

function baton(args: string[], extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd: repo }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-diff-'));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  aFile = await writeClaude(path.join(home, '.claude'), repo, A_ID, transcript(repo, SPEC_A));
  await utimes(aFile, new Date('2026-12-20T09:00:00Z'), new Date('2026-12-20T09:00:00Z'));
  bFile = await writeClaude(path.join(home, '.claude'), repo, B_ID, transcript(repo, SPEC_B));
  await utimes(bFile, new Date('2026-12-20T10:00:00Z'), new Date('2026-12-20T10:00:00Z'));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('baton diff by id prints aligned sections and the summary line', async () => {
  const res = await baton(['diff', A_ID, B_ID]);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /^baton diff: Claude Code aaaa1111 vs Claude Code bbbb1111$/m);
  assert.match(res.stdout, /Only in A:/);
  assert.match(res.stdout, /Only in B:/);
  assert.match(res.stdout, /Shared:/);
  assert.match(res.stdout, /Summary: prompts 1 shared, 1 only in A, 1 only in B;/);
  assert.ok(!res.stdout.includes(SECRET), res.stdout);
});

test('baton diff --json has the a, b, prompts, files, commands and plan shape', async () => {
  const res = await baton(['diff', A_ID, B_ID, '--json']);
  assert.equal(res.code, 0, res.stderr);
  const d = JSON.parse(res.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(d).sort(), ['a', 'b', 'commands', 'files', 'masked', 'plan', 'prompts', 'same', 'summary', 'truncated']);
  assert.equal(d.a.session, A_ID);
  assert.equal(d.b.session, B_ID);
  assert.deepEqual(Object.keys(d.prompts).sort(), ['a', 'b', 'only_a', 'only_b', 'shared']);
  assert.deepEqual(Object.keys(d.files).sort(), ['a', 'b', 'changed', 'only_a', 'only_b', 'shared']);
  assert.deepEqual(Object.keys(d.commands).sort(), ['a', 'b', 'only_a', 'only_b', 'shared']);
  assert.deepEqual(Object.keys(d.plan).sort(), ['a', 'b', 'changed', 'only_a', 'only_b', 'shared']);
  assert.equal(d.files.changed[0].path, 'src/status.js');
  assert.equal(d.same, false);
  assert.ok(!res.stdout.includes(SECRET));
});

test('baton diff accepts an id prefix, a transcript path and an agent name, and latest', async () => {
  const byPrefix = await baton(['diff', A_ID.slice(0, 8), B_ID.slice(0, 8)]);
  assert.equal(byPrefix.code, 0, byPrefix.stderr);
  assert.match(byPrefix.stdout, /^Summary: .*only in A/m);

  const byPath = await baton(['diff', aFile, bFile]);
  assert.equal(byPath.code, 0, byPath.stderr);
  assert.match(byPath.stdout, /^baton diff: Claude Code aaaa1111 vs Claude Code bbbb1111$/m);

  // `claude-code` is that agent's newest: B was written last.
  const byAgent = await baton(['diff', 'latest', 'claude-code']);
  assert.equal(byAgent.code, 0, byAgent.stderr);
  assert.match(byAgent.stdout, /^No differences\.$/m, byAgent.stdout);

  const byLatest = await baton(['diff', A_ID, 'latest']);
  assert.equal(byLatest.code, 0, byLatest.stderr);
  assert.match(byLatest.stdout, /^baton diff: Claude Code aaaa1111 vs Claude Code bbbb1111$/m);
});

test('baton diff on the same session twice says no differences', async () => {
  const res = await baton(['diff', A_ID, A_ID]);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /^No differences\.$/m);
  assert.match(res.stdout, /^Summary: no differences$/m);
  const json = await baton(['diff', aFile, aFile, '--json']);
  assert.equal(json.code, 0, json.stderr);
  assert.equal((JSON.parse(json.stdout) as { same: boolean }).same, true);
});

test('an unknown session id is an error that names what was searched', async () => {
  const res = await baton(['diff', A_ID, 'zzzz-unknown']);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /^baton: No session matches "zzzz-unknown"\. Newest sessions here:/m);
  assert.equal(res.stdout, '');
});

test('missing arguments say how to run it', async () => {
  const res = await baton(['diff', A_ID]);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /baton: Compare two sessions: baton diff <sessionA> <sessionB>/);
});
