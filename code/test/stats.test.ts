import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildStats, formatDuration, renderStats } from '../src/stats.js';
import type { StatsInput } from '../src/stats.js';
import { parseSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton stats`: per-agent totals for this folder's sessions — sessions, prompts, files changed
 * inside the repository (outside counted apart), commands run, first and last activity and the
 * average session length, with a totals row and the busiest agent. Counts and times only: never a
 * prompt, title, command line or file path. The unit cases build the records directly; the CLI
 * cases drive the real binary with a scratch HOME, so no real agent store is read.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const A_ID = 'aaaa1111-2222-4333-8444-555566667777';
const B_ID = 'bbbb1111-2222-4333-8444-555566667777';
const C_ID = 'cccc1111-2222-4333-8444-555566667777';
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

interface Spec {
  id: string;
  /** First timestamp of the session. */
  at: string;
  prompts: string[];
  edits: { path: string; create?: boolean }[];
  runs: string[];
}

/** A Claude Code transcript with just what stats reads: prompts, edits and Bash runs (plus leaks). */
function transcript(cwd: string, spec: Spec): string {
  let t = Date.parse(spec.at);
  const lines: Record<string, unknown>[] = [];
  const base = (type: string): Record<string, unknown> => {
    const at = t;
    t += 1000;
    return { type, sessionId: spec.id, cwd, gitBranch: 'main', isSidechain: false, uuid: `u${at}`, timestamp: new Date(at).toISOString() };
  };
  const user = (content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...base('user'), message: { role: 'user', content }, ...extra });
  const assistant = (blocks: unknown[]): Record<string, unknown> => ({ ...base('assistant'), message: { role: 'assistant', content: blocks } });
  const result = (id: string, toolUseResult: unknown = {}): Record<string, unknown> => ({
    ...base('user'),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok LEAK-TOOL-OUTPUT', is_error: false }] },
    toolUseResult,
  });
  for (const text of spec.prompts) lines.push(user(text));
  lines.push(assistant([{ type: 'thinking', thinking: 'LEAK-REASONING', signature: 'x' }]));
  spec.edits.forEach((edit, i) => {
    const id = `edit-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: edit.create ? 'Write' : 'Edit', input: { file_path: path.join(cwd, edit.path), content: 'LEAK-FILE-BODY', old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY' } }]));
    lines.push(result(id, edit.create ? { type: 'create', filePath: path.join(cwd, edit.path) } : { filePath: path.join(cwd, edit.path) }));
  });
  spec.runs.forEach((command, i) => {
    const id = `run-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: 'Bash', input: { command } }]));
    lines.push(result(id, { stdout: 'LEAK-TOOL-OUTPUT', stderr: '' }));
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

interface CodexSpec {
  id: string;
  at: string;
  prompts: string[];
  edits?: string[];
  runs?: string[];
}

/** A Codex CLI rollout: `user_message` events, `shell` calls and `apply_patch` files (plus leaks). */
function codexTranscript(cwd: string, spec: CodexSpec): string {
  let t = Date.parse(spec.at);
  const at = () => {
    const iso = new Date(t).toISOString();
    t += 1000;
    return iso;
  };
  const lines: Record<string, unknown>[] = [];
  const item = (payload: unknown): void => void lines.push({ timestamp: at(), type: 'response_item', payload });
  const event = (payload: unknown): void => void lines.push({ timestamp: at(), type: 'event_msg', payload });
  const started = at();
  lines.push({ timestamp: started, type: 'session_meta', payload: { id: spec.id, timestamp: started, cwd, originator: 'codex_cli_rs', cli_version: '0.0.0', instructions: null } });
  lines.push({ timestamp: at(), type: 'turn_context', payload: { cwd, approval_policy: 'on-request', model: 'x' } });
  for (const prompt of spec.prompts) event({ type: 'user_message', message: prompt, images: [] });
  item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'LEAK-REASONING' }], encrypted_content: 'LEAK-REASONING' });
  let n = 0;
  for (const command of spec.runs ?? []) {
    const id = `call-${++n}`;
    item({ type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', command], workdir: cwd }), call_id: id });
    item({ type: 'function_call_output', call_id: id, output: JSON.stringify({ output: 'LEAK-TOOL-OUTPUT', metadata: { exit_code: 0 } }) });
  }
  for (const file of spec.edits ?? []) {
    const id = `call-${++n}`;
    item({ type: 'custom_tool_call', name: 'apply_patch', call_id: id, input: `*** Begin Patch\n*** Add File: ${file}\n+LEAK-FILE-BODY\n*** End Patch\n` });
    item({ type: 'custom_tool_call_output', call_id: id, output: JSON.stringify({ output: 'Success.', metadata: { exit_code: 0 } }) });
  }
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/** The repo all three synthetic sessions ran in. */
const REPO = '/Users/me/app';

const SPEC_A: Spec = {
  id: A_ID,
  at: '2026-12-20T09:00:00.000Z',
  prompts: ['Shared: add a /health endpoint.', 'A only: check HEALTH.'],
  edits: [
    { path: 'src/health.js', create: true },
    { path: 'src/only-a.js', create: true },
    { path: '../outside/notes.txt', create: true },
  ],
  runs: ['npm test', 'curl -s http://localhost:3000/health', `git push https://${SECRET}@example.com/r.git`],
};

const SPEC_B: Spec = {
  id: B_ID,
  at: '2026-12-20T10:00:00.000Z',
  prompts: ['B only: health health health.'],
  edits: [{ path: 'scripts/health.sh', create: true }],
  runs: ['npm run health'],
};

const SPEC_C: CodexSpec = {
  id: C_ID,
  at: '2026-12-20T11:00:00.000Z',
  prompts: ['Fix the health probe'],
  edits: ['scripts/health.sh', 'lib/probe.js'],
  runs: ['npm test -- health'],
};

const recA = () => parseSession('claude-code', transcript(REPO, SPEC_A), REPO);
const recB = () => parseSession('claude-code', transcript(REPO, SPEC_B), REPO);
const recC = () => parseSession('codex', codexTranscript(REPO, SPEC_C), REPO);

const input = (record: SessionRecord, at: string): StatsInput => ({ record, root: REPO, modified: Date.parse(at) });

test('buildStats totals each agent, sums them into the totals row and names the busiest', () => {
  const stats = buildStats([input(recC(), SPEC_C.at), input(recA(), SPEC_A.at), input(recB(), SPEC_B.at)]);

  // Two agents, busiest first: Claude Code has 3 prompts in 2 sessions, Codex 1 prompt in 1.
  assert.equal(stats.busiest, 'claude-code');
  assert.deepEqual(stats.agents.map((a) => a.agent), ['claude-code', 'codex']);
  assert.deepEqual(stats.agents.map((a) => a.label), ['Claude Code', 'Codex']);

  const [claude, codex] = stats.agents as [typeof stats.agents[0], typeof stats.agents[0]];
  assert.deepEqual(claude, {
    agent: 'claude-code',
    label: 'Claude Code',
    sessions: 2,
    prompts: 3,
    files: 3,
    files_outside: 1,
    commands: 4,
    first: '2026-12-20T09:00:00.000Z',
    last: '2026-12-20T10:00:05.000Z',
    avg_session_ms: 9500,
  });
  assert.deepEqual(codex, {
    agent: 'codex',
    label: 'Codex',
    sessions: 1,
    prompts: 1,
    files: 2,
    files_outside: 0,
    commands: 1,
    first: '2026-12-20T11:00:00.000Z',
    last: '2026-12-20T11:00:09.000Z',
    avg_session_ms: 9000,
  });

  // The totals are the sums of the rows; the average is over every session, not an average of averages.
  const t = stats.totals;
  for (const key of ['sessions', 'prompts', 'files', 'files_outside', 'commands'] as const) {
    assert.equal(t[key], stats.agents.reduce((n, a) => n + a[key], 0), key);
  }
  assert.deepEqual(t, {
    sessions: 3,
    prompts: 4,
    files: 5,
    files_outside: 1,
    commands: 5,
    first: '2026-12-20T09:00:00.000Z',
    last: '2026-12-20T11:00:09.000Z',
    avg_session_ms: 9333,
  });
  assert.equal(stats.days, undefined);
  assert.equal(stats.agent, undefined);

  // Counts and times only: no prompt, title, command line, file path, session id or secret.
  const all = JSON.stringify(stats);
  for (const leak of ['Shared: add', 'A only', 'B only', 'Fix the health probe', 'npm test', 'npm run health', 'git push', 'LEAK', SECRET, '/Users/me', 'src/', 'health.js', A_ID, B_ID, C_ID]) {
    assert.ok(!all.includes(leak), `leaked ${leak}`);
  }
});

test('buildStats filters by agent and days, with the timeline window and the same tie-breaks', () => {
  const inputs = [input(recA(), SPEC_A.at), input(recB(), SPEC_B.at), input(recC(), SPEC_C.at)];
  const codexOnly = buildStats(inputs, { agent: 'codex' });
  assert.deepEqual(codexOnly.agents.map((a) => a.agent), ['codex']);
  assert.equal(codexOnly.agent, 'codex');
  assert.equal(codexOnly.busiest, 'codex');
  assert.equal(codexOnly.totals.sessions, 1);

  // now 2026-12-21 09:30 UTC: one day back is 2026-12-20 09:30, two days back is 2026-12-19 09:30.
  const now = Date.parse('2026-12-21T09:30:00.000Z');
  const oneDay = buildStats(inputs, { days: 1, now });
  assert.equal(oneDay.days, 1);
  assert.deepEqual(oneDay.agents.map((a) => a.agent), ['codex', 'claude-code']);
  // One prompt each, one session each: the tie goes to the agent with more files changed (Codex: 2, Claude Code: 1).
  assert.equal(oneDay.busiest, 'codex');
  assert.equal(oneDay.agents[1]!.sessions, 1);
  assert.equal(oneDay.agents[1]!.prompts, 1);
  assert.equal(oneDay.agents[1]!.files, 1);
  assert.equal(oneDay.totals.sessions, 2);
  assert.equal(oneDay.totals.prompts, 2);
  assert.equal(oneDay.totals.files, 3);
  assert.equal(oneDay.totals.commands, 2);
  assert.equal(oneDay.totals.avg_session_ms, 7000);

  const twoDays = buildStats(inputs, { days: 2, now });
  assert.equal(twoDays.totals.sessions, 3);
  assert.equal(twoDays.totals.prompts, 4);

  // A session that started before the window but ran into it is kept; one in the future and an untimed one are not.
  const straddle: StatsInput = { record: { ...recB(), id: 'eeee1111-2222-4333-8444-555566667777', start: Date.parse('2026-12-19T23:00:00.000Z'), end: Date.parse('2026-12-20T10:00:00.000Z') }, root: REPO };
  const future: StatsInput = { record: { ...recB(), id: 'ffff1111-2222-4333-8444-555566667777', start: Date.parse('2026-12-22T00:00:00.000Z'), end: undefined }, root: REPO };
  const untimed: StatsInput = { record: { ...recB(), id: 'dddd1111-2222-4333-8444-555566667777', start: undefined, end: undefined }, root: REPO };
  const windowed = buildStats([straddle, future, untimed], { days: 1, now });
  assert.equal(windowed.totals.sessions, 1);
  assert.equal(windowed.agents[0]!.first, '2026-12-19T23:00:00.000Z');
  assert.equal(windowed.agents[0]!.last, '2026-12-20T10:00:00.000Z');
  assert.equal(windowed.agents[0]!.avg_session_ms, 11 * 60 * 60 * 1000);

  // Without a window, an untimed session is still counted: no first or last, no length.
  const all = buildStats([untimed, { record: { ...recB(), id: 'gggg1111-2222-4333-8444-555566667777', start: undefined, end: undefined }, root: REPO, modified: Date.parse('2026-12-18T08:00:00.000Z') }]);
  assert.equal(all.totals.sessions, 2);
  assert.equal(all.totals.first, '2026-12-18T08:00:00.000Z');
  assert.equal(all.totals.last, '2026-12-18T08:00:00.000Z');
  assert.equal(all.totals.avg_session_ms, null);
  assert.equal(buildStats([untimed]).agents[0]!.first, null);
  assert.equal(buildStats([untimed]).agents[0]!.last, null);

  // A session with only a start has an activity time but no known length, so it is left out of the average.
  const onlyStart: StatsInput = { record: { ...recB(), id: 'hhhh1111-2222-4333-8444-555566667777', start: Date.parse('2026-12-20T12:00:00.000Z'), end: undefined }, root: REPO };
  const mixed = buildStats([onlyStart, input(recC(), SPEC_C.at)]);
  assert.equal(mixed.totals.sessions, 2);
  assert.equal(mixed.totals.avg_session_ms, 9000);
  assert.equal(mixed.agents.find((a) => a.agent === 'claude-code')!.avg_session_ms, null);

  assert.throws(() => buildStats(inputs, { days: 0 }), /--days must be a positive whole number/);
  assert.throws(() => buildStats(inputs, { days: 1.5 }), /--days must be a positive whole number/);
  assert.throws(() => buildStats(inputs, { days: -1 }), /--days must be a positive whole number/);
});

test('buildStats counts each file inside the repository once and files outside it apart', () => {
  const base = recB();
  const rec: SessionRecord = {
    ...base,
    files: new Map([
      ['src/a.js', 'edited'],
      ['./src/a.js', 'edited'],
      ['src/b.js', 'created'],
      ['../outside/x.txt', 'created'],
      ['/elsewhere/y.txt', 'created'],
    ]),
    start: Date.parse('2026-12-20T10:00:00.000Z'),
    end: Date.parse('2026-12-20T10:00:10.000Z'),
  };
  const stats = buildStats([{ record: rec, root: [REPO, '/Users/me/other'] }]);
  assert.equal(stats.agents[0]!.files, 2);
  assert.equal(stats.agents[0]!.files_outside, 2);
  assert.equal(stats.agents[0]!.avg_session_ms, 10000);
});

test('formatDuration prints short lengths and renderStats prints an aligned table with a totals row and busiest agent', () => {
  assert.equal(formatDuration(null), '—');
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(999), '1s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(59_600), '1m');
  assert.equal(formatDuration(65_000), '1m 5s');
  assert.equal(formatDuration(3_600_000), '1h');
  assert.equal(formatDuration(3_600_000 + 12 * 60_000), '1h 12m');
  assert.equal(formatDuration(86_400_000), '1d');
  assert.equal(formatDuration(2 * 86_400_000 + 3 * 3_600_000), '2d 3h');

  const stats = buildStats([input(recA(), SPEC_A.at), input(recB(), SPEC_B.at), input(recC(), SPEC_C.at)]);
  const text = renderStats(stats);
  assert.deepEqual(text.split('\n'), [
    'Agent        Sessions  Prompts  Files  Outside  Commands  First                 Last                  Avg session',
    '-----------  --------  -------  -----  -------  --------  --------------------  --------------------  -----------',
    'Claude Code         2        3      3        1         4  2026-12-20 09:00 UTC  2026-12-20 10:00 UTC          10s',
    'Codex               1        1      2        0         1  2026-12-20 11:00 UTC  2026-12-20 11:00 UTC           9s',
    '-----------  --------  -------  -----  -------  --------  --------------------  --------------------  -----------',
    'Total               3        4      5        1         5  2026-12-20 09:00 UTC  2026-12-20 11:00 UTC           9s',
    'Busiest agent: Claude Code (3 prompts in 2 sessions).',
  ]);
  for (const leak of ['Shared: add', 'npm test', 'LEAK', SECRET, '/Users/me']) assert.ok(!text.includes(leak), `leaked ${leak}`);

  // Empty states, worded as `baton timeline` words them.
  assert.equal(renderStats(buildStats([])), 'No sessions found here.');
  assert.equal(renderStats(buildStats([], { agent: 'codex' })), 'No Codex sessions found here.');
  assert.equal(renderStats(buildStats([], { days: 7 })), 'No sessions in the last 7 days.');
  assert.equal(renderStats(buildStats([], { agent: 'claude-code', days: 1 })), 'No Claude Code sessions in the last 1 day.');

  // A session with no time at all: dashes for its times and length, still counted.
  const untimed = buildStats([{ record: { ...recB(), id: 'dddd1111-2222-4333-8444-555566667777', start: undefined, end: undefined }, root: REPO }]);
  const untimedText = renderStats(untimed);
  assert.match(untimedText, /^Claude Code\s+1\s+1\s+1\s+0\s+1\s+—\s+—\s+—$/m);
  assert.match(untimedText, /^Total\s+1\s+1\s+1\s+0\s+1\s+—\s+—\s+—$/m);
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let recent = '';
let home2 = '';
let bobRepo = '';

function env(extra: Record<string, string> = {}, scratchHome = home): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: scratchHome,
    USERPROFILE: scratchHome,
    XDG_DATA_HOME: path.join(scratchHome, '.local', 'share'),
    CLAUDE_CONFIG_DIR: path.join(scratchHome, '.claude'),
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

function baton(args: string[], extra: Record<string, string> = {}, cwd = repo, scratchHome = home): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra, scratchHome), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const CLI_A: Spec = {
  id: A_ID,
  at: '2026-12-20T09:00:00.000Z',
  prompts: ['Shared: add a /health endpoint.', 'A only: check HEALTH.'],
  edits: [{ path: 'src/health.js', create: true }, { path: 'src/only-a.js', create: true }, { path: '../outside/notes.txt', create: true }],
  runs: ['npm test', 'curl -s http://localhost:3000/health', `git push https://${SECRET}@example.com/r.git`],
};
const CLI_B: Spec = {
  id: B_ID,
  at: '2026-12-20T10:00:00.000Z',
  prompts: ['B only: health health health.'],
  edits: [{ path: 'scripts/health.sh', create: true }],
  runs: ['npm run health'],
};

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-stats-')));
  home = path.join(dir, 'home');
  home2 = path.join(dir, 'home2');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  recent = path.join(dir, 'recent');
  await mkdir(home, { recursive: true });
  await mkdir(home2, { recursive: true });
  await mkdir(other, { recursive: true });
  git(dir, 'init', '--quiet', '-b', 'main', repo);
  await mkdir(path.join(repo, 'src'), { recursive: true });
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(80);\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');

  const aFile = await writeClaude(path.join(home, '.claude'), repo, A_ID, transcript(repo, CLI_A));
  await utimes(aFile, new Date(CLI_A.at), new Date(CLI_A.at));
  const bFile = await writeClaude(path.join(home, '.claude'), repo, B_ID, transcript(repo, CLI_B));
  await utimes(bFile, new Date(CLI_B.at), new Date(CLI_B.at));
  const cFile = await writeCodex(path.join(home, '.codex'), C_ID, codexTranscript(repo, SPEC_C));
  await utimes(cFile, new Date(SPEC_C.at), new Date(SPEC_C.at));

  // A second folder with sessions relative to now, for --days.
  await mkdir(recent, { recursive: true });
  bobRepo = path.join(dir, 'bob-repo');
  git(dir, 'init', '--quiet', '-b', 'main', bobRepo);
  const now = Date.now();
  const recentSpec = (id: string, at: number): Spec => ({ id, at: new Date(at).toISOString(), prompts: ['p'], edits: [], runs: [] });
  const r1 = recentSpec('11111111-2222-4333-8444-555566667777', now - 20 * 3600 * 1000);
  const r2 = recentSpec('22222222-2222-4333-8444-555566667777', now - 3 * 24 * 3600 * 1000);
  const r3 = recentSpec('33333333-2222-4333-8444-555566667777', now + 24 * 3600 * 1000);
  for (const spec of [r1, r2, r3]) {
    const f = await writeClaude(path.join(home2, '.claude'), recent, spec.id, transcript(recent, spec));
    await utimes(f, new Date(spec.at), new Date(spec.at));
  }

  // A Codex session exported from `repo` and imported into another repository (bundle only there).
  const bundleFile = path.join(dir, 'codex.baton.json');
  const exported = await baton(['export', C_ID.slice(0, 8), '--out', bundleFile], {}, repo);
  assert.equal(exported.code, 0, exported.stderr);
  const imported = await baton(['import', bundleFile, '--repo', bobRepo], {}, bobRepo, home2);
  assert.equal(imported.code, 0, imported.stderr);
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('baton stats prints an aligned per-agent table with a totals row and the busiest agent', async () => {
  const res = await baton(['stats']);
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.stdout.trimEnd().split('\n'), [
    'Agent        Sessions  Prompts  Files  Outside  Commands  First                 Last                  Avg session',
    '-----------  --------  -------  -----  -------  --------  --------------------  --------------------  -----------',
    'Claude Code         2        3      3        1         4  2026-12-20 09:00 UTC  2026-12-20 10:00 UTC          10s',
    'Codex               1        1      2        0         1  2026-12-20 11:00 UTC  2026-12-20 11:00 UTC           9s',
    '-----------  --------  -------  -----  -------  --------  --------------------  --------------------  -----------',
    'Total               3        4      5        1         5  2026-12-20 09:00 UTC  2026-12-20 11:00 UTC           9s',
    'Busiest agent: Claude Code (3 prompts in 2 sessions).',
  ]);
  for (const leak of ['Shared: add', 'B only', 'Fix the health probe', 'npm test', 'git push', 'LEAK', SECRET, '/Users/me']) {
    assert.ok(!res.stdout.includes(leak), `leaked ${leak}`);
  }
  assert.ok(!res.stderr.includes('warning:'), res.stderr);

  // --repo points at the folder from elsewhere.
  const elsewhere = await baton(['stats', '--repo', repo], {}, other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.equal(elsewhere.stdout, res.stdout);
});

test('baton stats --json has the agents, totals and busiest shape, and the totals equal the sums', async () => {
  const res = await baton(['stats', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const stats = JSON.parse(res.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(stats).sort(), ['agents', 'busiest', 'totals']);
  assert.equal(stats.busiest, 'claude-code');
  assert.ok(Array.isArray(stats.agents));
  assert.equal(stats.agents.length, 2);

  assert.deepEqual(Object.keys(stats.agents[0]).sort(), ['agent', 'avg_session_ms', 'commands', 'files', 'files_outside', 'first', 'label', 'last', 'prompts', 'sessions']);
  assert.deepEqual(stats.agents[0], {
    agent: 'claude-code',
    label: 'Claude Code',
    sessions: 2,
    prompts: 3,
    files: 3,
    files_outside: 1,
    commands: 4,
    first: '2026-12-20T09:00:00.000Z',
    last: '2026-12-20T10:00:05.000Z',
    avg_session_ms: 9500,
  });
  assert.deepEqual(Object.keys(stats.totals).sort(), ['avg_session_ms', 'commands', 'files', 'files_outside', 'first', 'last', 'prompts', 'sessions']);
  assert.deepEqual(stats.totals, {
    sessions: 3,
    prompts: 4,
    files: 5,
    files_outside: 1,
    commands: 5,
    first: '2026-12-20T09:00:00.000Z',
    last: '2026-12-20T11:00:09.000Z',
    avg_session_ms: 9333,
  });
  for (const key of ['sessions', 'prompts', 'files', 'files_outside', 'commands'] as const) {
    assert.equal(stats.totals[key], stats.agents.reduce((n: number, a: Record<string, any>) => n + a[key], 0), key);
  }
  assert.equal(stats.days, undefined);
  assert.equal(stats.agent, undefined);

  for (const leak of ['Shared: add', 'B only', 'npm test', 'LEAK', SECRET, '/Users/me', 'src/']) assert.ok(!res.stdout.includes(leak), `leaked ${leak}`);
});

test('baton stats filters by --agent (id or label) and --days, and rejects bad values', async () => {
  const codex = await baton(['stats', '--agent', 'codex']);
  assert.equal(codex.code, 0, codex.stderr);
  assert.ok(!codex.stdout.includes('Claude Code'), codex.stdout);
  assert.match(codex.stdout, /^Codex\s+1\s+1\s+2\s+0\s+1\s+2026-12-20 11:00 UTC\s+2026-12-20 11:00 UTC\s+9s$/m);
  assert.match(codex.stdout, /^Total\s+1\s+1\s+2\s+0\s+1\s/m);
  assert.match(codex.stdout, /^Busiest agent: Codex \(1 prompt in 1 session\)\.$/m);

  const claude = await baton(['stats', '--agent', 'Claude Code', '--json']);
  assert.equal(claude.code, 0, claude.stderr);
  const only = JSON.parse(claude.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(only).sort(), ['agent', 'agents', 'busiest', 'totals']);
  assert.equal(only.agent, 'claude-code');
  assert.deepEqual(only.agents.map((a: { agent: string }) => a.agent), ['claude-code']);
  assert.equal(only.totals.sessions, 2);

  const unknown = await baton(['stats', '--agent', 'nope']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^baton: Unknown agent "nope"\. Use one of: claude-code, codex,/m);
  assert.equal(unknown.stdout, '');

  // --days: sessions at now - 20 h, now - 3 days and now + 1 day (future, left out of a window).
  const one = await baton(['stats', '--days', '1', '--json'], {}, recent, home2);
  assert.equal(one.code, 0, one.stderr);
  const oneStats = JSON.parse(one.stdout) as Record<string, any>;
  assert.equal(oneStats.days, 1);
  assert.equal(oneStats.totals.sessions, 1);
  assert.equal(oneStats.totals.prompts, 1);
  assert.equal(oneStats.agents[0].avg_session_ms, 1000);
  const two = await baton(['stats', '--days', '2', '--json'], {}, recent, home2);
  assert.equal(two.code, 0, two.stderr);
  assert.equal((JSON.parse(two.stdout) as Record<string, any>).totals.sessions, 1);
  const five = await baton(['stats', '--days', '5', '--json'], {}, recent, home2);
  assert.equal(five.code, 0, five.stderr);
  assert.equal((JSON.parse(five.stdout) as Record<string, any>).totals.sessions, 2);
  const fiveText = await baton(['stats', '--days', '5'], {}, recent, home2);
  assert.equal(fiveText.code, 0, fiveText.stderr);
  assert.match(fiveText.stdout, /^Total\s+2\s+2\s+0\s+0\s+0\s/m);

  for (const bad of [['--days', '0'], ['--days', 'abc'], ['--days', '1.5'], ['--days=-1']]) {
    const res = await baton(['stats', ...bad]);
    assert.equal(res.code, 1, bad.join(' '));
    assert.match(res.stderr, /^baton: --days must be a positive whole number\.$/m, bad.join(' '));
    assert.equal(res.stdout, '', bad.join(' '));
  }
});

test('baton stats in a folder with no sessions says so, in text and as an empty JSON report', async () => {
  const res = await baton(['stats', '--repo', other], {}, other);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, 'No sessions found here.\n');

  const json = await baton(['stats', '--repo', other, '--json'], {}, other);
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), {
    agents: [],
    totals: { sessions: 0, prompts: 0, files: 0, files_outside: 0, commands: 0, first: null, last: null, avg_session_ms: null },
    busiest: null,
  });

  const agent = await baton(['stats', '--repo', other, '--agent', 'codex'], {}, other);
  assert.equal(agent.code, 0, agent.stderr);
  assert.equal(agent.stdout, 'No Codex sessions found here.\n');

  const days = await baton(['stats', '--repo', other, '--days', '7'], {}, other);
  assert.equal(days.code, 0, days.stderr);
  assert.equal(days.stdout, 'No sessions in the last 7 days.\n');

  const both = await baton(['stats', '--repo', other, '--agent', 'codex', '--days', '1'], {}, other);
  assert.equal(both.code, 0, both.stderr);
  assert.equal(both.stdout, 'No Codex sessions in the last 1 day.\n');
});

test('baton stats counts a session kept only as a bundle in the repository', async () => {
  const res = await baton(['stats', '--repo', bobRepo, '--json'], {}, other, home2);
  assert.equal(res.code, 0, res.stderr);
  const stats = JSON.parse(res.stdout) as Record<string, any>;
  assert.deepEqual(stats.agents.map((a: { agent: string }) => a.agent), ['codex']);
  assert.equal(stats.busiest, 'codex');
  assert.equal(stats.agents[0].sessions, 1);
  assert.equal(stats.agents[0].prompts, 1);
  assert.equal(stats.agents[0].files, 2);
  assert.equal(stats.agents[0].files_outside, 0);
  assert.equal(stats.agents[0].commands, 1);
  assert.equal(stats.agents[0].avg_session_ms, 9000);
  assert.equal(stats.totals.sessions, 1);
  assert.ok(!res.stdout.includes('Fix the health probe'), 'no prompt text');

  const text = await baton(['stats', '--repo', bobRepo], {}, other, home2);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /^Codex\s+1\s+1\s+2\s+0\s+1\s/m);
  assert.match(text.stdout, /^Busiest agent: Codex \(1 prompt in 1 session\)\.$/m);
});

test('baton --help names stats beside timeline', async () => {
  const help = await baton(['--help'], {}, other);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /stats\s+per-agent totals for this folder's sessions/);
  assert.ok(help.stdout.includes('[--agent A] [--repo DIR] [--days N] [--json]'));
});
