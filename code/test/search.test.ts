import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { renderSearch, searchAgent, searchSessions } from '../src/search.js';
import { parseSession } from '../src/session.js';
import { writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton search`: prompts, file paths and commands across this folder's sessions, every agent
 * Baton reads. The unit cases build the records directly; the CLI cases drive the real binary
 * with a scratch HOME, so no real agent store is read.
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

/** A Claude Code transcript with just what search reads: prompts, edits and Bash runs (plus leaks). */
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
  const result = (id: string, failed: boolean, toolUseResult: unknown = {}): Record<string, unknown> => ({
    ...base('user'),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: failed ? 'Error: Exit code 1 LEAK-TOOL-OUTPUT health' : 'ok LEAK-TOOL-OUTPUT health', is_error: failed }] },
    toolUseResult,
  });
  for (const text of spec.prompts) lines.push(user(text));
  lines.push(assistant([{ type: 'thinking', thinking: 'LEAK-REASONING health', signature: 'x' }]));
  spec.edits.forEach((edit, i) => {
    const id = `edit-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: edit.create ? 'Write' : 'Edit', input: { file_path: path.join(cwd, edit.path), content: 'LEAK-FILE-BODY health', old_string: 'LEAK-FILE-BODY health', new_string: 'LEAK-FILE-BODY health' } }]));
    lines.push(result(id, false, edit.create ? { type: 'create', filePath: path.join(cwd, edit.path) } : { filePath: path.join(cwd, edit.path) }));
  });
  spec.runs.forEach((command, i) => {
    const id = `run-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: 'Bash', input: { command } }]));
    lines.push(result(id, false, { stdout: 'LEAK-TOOL-OUTPUT health', stderr: '' }));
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
  item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'LEAK-REASONING health' }], encrypted_content: 'LEAK-REASONING health' });
  let n = 0;
  for (const command of spec.runs ?? []) {
    const id = `call-${++n}`;
    item({ type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', command], workdir: cwd }), call_id: id });
    item({ type: 'function_call_output', call_id: id, output: JSON.stringify({ output: 'LEAK-TOOL-OUTPUT health', metadata: { exit_code: 0 } }) });
  }
  for (const file of spec.edits ?? []) {
    const id = `call-${++n}`;
    item({ type: 'custom_tool_call', name: 'apply_patch', call_id: id, input: `*** Begin Patch\n*** Add File: ${file}\n+LEAK-FILE-BODY health\n*** End Patch\n` });
    item({ type: 'custom_tool_call_output', call_id: id, output: JSON.stringify({ output: 'Success.', metadata: { exit_code: 0 } }) });
  }
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/** The repo all three synthetic sessions ran in. */
const REPO = '/Users/me/app';

const SPEC_A: Spec = {
  id: A_ID,
  at: '2026-12-20T10:00:00.000Z',
  prompts: ['Shared: add a /health endpoint.', 'A only: check HEALTH.'],
  edits: [
    { path: 'src/health.js', create: true },
    { path: 'src/only-a.js', create: true },
    { path: '../outside/health-notes.txt', create: true },
  ],
  runs: ['npm test', 'curl -s http://localhost:3000/health', `git push https://${SECRET}@example.com/r.git`],
};

const SPEC_B: Spec = {
  id: B_ID,
  at: '2026-12-20T09:00:00.000Z',
  prompts: ['B only: health health health.'],
  edits: [{ path: 'src/health-old.js', create: true }],
  runs: ['npm run health'],
};

const SPEC_C: CodexSpec = {
  id: C_ID,
  at: '2026-12-20T11:00:00.000Z',
  prompts: ['Fix the health probe'],
  edits: ['scripts/health.sh'],
  runs: ['npm test -- health'],
};

const recA = () => parseSession('claude-code', transcript(REPO, SPEC_A), REPO);
const recB = () => parseSession('claude-code', transcript(REPO, SPEC_B), REPO);
const recC = () => parseSession('codex', codexTranscript(REPO, SPEC_C), REPO);

const inputs = () => [
  { record: recA(), root: REPO, modified: Date.parse(SPEC_A.at) },
  { record: recB(), root: REPO, modified: Date.parse(SPEC_B.at) },
  { record: recC(), root: REPO, modified: Date.parse(SPEC_C.at) },
];

test('searchSessions finds prompts, files and commands across two agents, ranked by matches then newest', () => {
  const r = searchSessions(inputs(), 'health');
  assert.equal(r.query, 'health');
  assert.equal(r.sessions, 3);
  assert.equal(r.total, 10);
  assert.equal(r.results.length, 10);
  assert.equal(r.masked, 1);
  assert.equal(r.truncated, false);

  // B's prompt has the most matches (3); the rest have one each, newest session first (C 11:00, A 10:00, B 09:00).
  assert.deepEqual(
    r.results.map((h) => [h.session.slice(0, 4), h.kind, h.matches]),
    [
      ['bbbb', 'prompt', 3],
      ['cccc', 'prompt', 1],
      ['cccc', 'file', 1],
      ['cccc', 'command', 1],
      ['aaaa', 'prompt', 1],
      ['aaaa', 'prompt', 1],
      ['aaaa', 'file', 1],
      ['aaaa', 'command', 1],
      ['bbbb', 'file', 1],
      ['bbbb', 'command', 1],
    ],
  );
  const first = r.results[0]!;
  assert.equal(first.session, B_ID);
  assert.equal(first.agent, 'claude-code');
  assert.equal(first.label, 'Claude Code');
  assert.equal(first.time, '2026-12-20T09:00:00.000Z');
  assert.equal(first.snippet, 'B only: health health health.');

  const codex = r.results.find((h) => h.kind === 'file' && h.agent === 'codex')!;
  assert.equal(codex.session, C_ID);
  assert.equal(codex.label, 'Codex');
  assert.equal(codex.time, '2026-12-20T11:00:00.000Z');
  assert.equal(codex.snippet, 'scripts/health.sh');

  // File paths are relative to the repository, as in a brief; files outside it are never named.
  assert.ok(r.results.some((h) => h.kind === 'file' && h.snippet === 'src/health.js'));
  assert.ok(!r.results.some((h) => h.snippet.includes('outside')));
  // Never reasoning, tool output or file contents.
  assert.ok(!JSON.stringify(r).includes('LEAK'), 'no reasoning, tool output or file body');
});

test('searchSessions is case-insensitive and matches unicode', () => {
  const rec = parseSession(
    'claude-code',
    transcript(REPO, { id: A_ID, at: SPEC_A.at, prompts: ['Café ☕ Ünïcode — ПРИВЕТ — 日本語のテスト'], edits: [], runs: [] }),
    REPO,
  );
  const one = [{ record: rec, root: REPO }];
  for (const [query, shown] of [
    ['café', 'Café'],
    ['CAFÉ', 'Café'],
    ['ünïcode', 'Ünïcode'],
    ['ПРИВЕТ', 'ПРИВЕТ'],
    ['привет', 'ПРИВЕТ'],
    ['日本語', '日本語'],
    ['café ☕', 'Café ☕'],
  ] as const) {
    const r = searchSessions(one, query);
    assert.equal(r.total, 1, query);
    assert.equal(r.results[0]!.kind, 'prompt', query);
    assert.equal(r.results[0]!.matches, 1, query);
    assert.ok(r.results[0]!.snippet.includes(shown), `${query}: ${r.results[0]!.snippet}`);
  }
});

test('searchSessions filters by agent and applies the limit while reporting the total', () => {
  const codex = searchSessions(inputs(), 'health', { agent: 'codex' });
  assert.equal(codex.sessions, 1);
  assert.equal(codex.total, 3);
  assert.ok(codex.results.every((h) => h.agent === 'codex'));

  const claude = searchSessions(inputs(), 'health', { agent: 'claude-code', limit: 2 });
  assert.equal(claude.sessions, 2);
  assert.equal(claude.total, 7);
  assert.equal(claude.results.length, 2);
  assert.ok(claude.results.every((h) => h.agent === 'claude-code'));
  assert.equal(claude.results[0]!.matches, 3);

  assert.equal(searchAgent('claude-code'), 'claude-code');
  assert.equal(searchAgent('Claude Code'), 'claude-code');
  assert.equal(searchAgent('CODEX'), 'codex');
  assert.throws(() => searchAgent('nope'), /Unknown agent "nope"\. Use one of: claude-code, codex,/);
});

test('searchSessions returns no matches for an absent query, an empty query is an error, and a bad limit is an error', () => {
  const none = searchSessions(inputs(), 'zzzznope');
  assert.equal(none.total, 0);
  assert.deepEqual(none.results, []);
  assert.equal(none.sessions, 3);

  // Reasoning, tool output and file bodies are not searched.
  assert.equal(searchSessions(inputs(), 'LEAK-REASONING').total, 0);
  assert.equal(searchSessions(inputs(), 'LEAK-TOOL-OUTPUT').total, 0);
  assert.equal(searchSessions(inputs(), 'LEAK-FILE-BODY').total, 0);

  assert.throws(() => searchSessions(inputs(), '   '), /What to search for: baton search <query>/);
  assert.throws(() => searchSessions(inputs(), 'health', { limit: 0 }), /--limit must be a positive whole number/);
  assert.throws(() => searchSessions(inputs(), 'health', { limit: 1.5 }), /--limit must be a positive whole number/);
});

test('searchSessions masks secrets and home directories before matching', () => {
  const rec = parseSession(
    'claude-code',
    transcript(REPO, {
      id: A_ID,
      at: SPEC_A.at,
      prompts: ['Look in /Users/me/app/src/health.js and keep going'],
      edits: [],
      runs: [`git push https://${SECRET}@example.com/r.git`],
    }),
    REPO,
  );
  const one = [{ record: rec, root: REPO }];

  // A home directory is not searchable by its user name; the masked form is.
  assert.equal(searchSessions(one, '/Users/me').total, 0);
  const home = searchSessions(one, '~/app');
  assert.equal(home.total, 1);
  assert.ok(home.results[0]!.snippet.includes('~/app/src/health.js'));
  assert.ok(home.masked > 0);

  // A secret token is not searchable, and a matching command shows it masked.
  assert.equal(searchSessions(one, 'LEAKLEAK').total, 0);
  const push = searchSessions(one, 'push');
  assert.equal(push.total, 1);
  assert.ok(!JSON.stringify(push).includes(SECRET));
  assert.match(push.results[0]!.snippet, /gh_\*\*\*/);
  assert.ok(push.masked > 0);
});

test('searchSessions escapes regex characters, dedupes repeated items and keeps snippets short', () => {
  const rec = parseSession(
    'claude-code',
    transcript(REPO, {
      id: A_ID,
      at: SPEC_A.at,
      prompts: [
        'npm test -- retry (flaky)?',
        'npm test -- retry (flaky)?',
        `${'x'.repeat(500)} needle ${'y'.repeat(500)}`,
        `needle ${'z'.repeat(2500)}`,
      ],
      edits: [],
      runs: ['npm test -- retry (flaky)?', 'npm test -- retry (flaky)?'],
    }),
    REPO,
  );
  const one = [{ record: rec, root: REPO }];

  // Regex characters are literal, and a repeated prompt or command is reported once.
  const q = searchSessions(one, '(flaky)?');
  assert.equal(q.total, 2);
  assert.ok(q.results.every((h) => h.matches === 1));
  assert.equal(searchSessions(one, '.*').total, 0);

  // A long prompt is cut to a one-line snippet around the match, with … where text was cut.
  const around = searchSessions(one, 'needle');
  assert.equal(around.total, 2);
  assert.ok(around.results.every((h) => h.snippet.length <= 160 && h.snippet.includes('needle')));
  assert.ok(around.results.some((h) => h.snippet.startsWith('…') && h.snippet.endsWith('…')));
  assert.equal(around.truncated, true);
});

test('renderSearch prints session, agent, time, kind, snippet and match count, and a no-matches line', () => {
  const r = searchSessions(inputs(), 'health');
  const text = renderSearch(r);
  assert.match(text, /^baton search: "health" \(10 results in 3 sessions\)$/m);
  assert.match(text, /^  bbbb1111  Claude Code  2026-12-20 09:00 UTC  prompt  \(3 matches\)$/m);
  assert.match(text, /^    B only: health health health\.$/m);
  assert.match(text, /^  cccc1111  Codex  2026-12-20 11:00 UTC  file  \(1 match\)$/m);
  assert.match(text, /^    scripts\/health\.sh$/m);

  const limited = searchSessions(inputs(), 'health', { limit: 2 });
  assert.match(renderSearch(limited), /^baton search: "health" \(2 of 10 results in 3 sessions\)$/m);

  const none = searchSessions(inputs(), 'zzzznope');
  assert.equal(renderSearch(none), 'No matches for "zzzznope" in 3 sessions.');
  assert.equal(renderSearch(searchSessions([], 'zzzznope')), 'No sessions found here.');
  assert.equal(renderSearch(searchSessions([], 'zzzznope', { agent: 'codex' })), 'No Codex sessions found here.');

  const push = searchSessions(inputs(), 'push');
  assert.match(renderSearch(push), /Secrets masked: 1\./);
  assert.ok(!renderSearch(push).includes(SECRET));
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';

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

const CLI_A: Spec = {
  id: A_ID,
  at: '2026-12-20T09:00:00.000Z',
  prompts: ['Shared: add a /health endpoint.', 'Check HEALTH twice: health health.'],
  edits: [{ path: 'src/health.js', create: true }, { path: '../outside/health-notes.txt', create: true }],
  runs: ['npm test', 'curl -s http://localhost:3000/health', `git push https://${SECRET}@example.com/r.git`],
};

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-search-'));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  await mkdir(other, { recursive: true });
  const aFile = await writeClaude(path.join(home, '.claude'), repo, A_ID, transcript(repo, CLI_A));
  await utimes(aFile, new Date('2026-12-20T09:00:00Z'), new Date('2026-12-20T09:00:00Z'));
  const cFile = await writeCodex(path.join(home, '.codex'), C_ID, codexTranscript(repo, SPEC_C));
  await utimes(cFile, new Date('2026-12-20T11:00:00Z'), new Date('2026-12-20T11:00:00Z'));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('baton search finds prompts, files and commands in this folder across agents', async () => {
  const res = await baton(['search', 'health']);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /^baton search: "health" \(7 results in 2 sessions\)$/m);
  assert.match(res.stdout, /^  aaaa1111  Claude Code  2026-12-20 09:00 UTC  prompt  \(3 matches\)$/m);
  assert.match(res.stdout, /^  cccc1111  Codex  2026-12-20 11:00 UTC  prompt  \(1 match\)$/m);
  assert.match(res.stdout, /src\/health\.js/);
  assert.match(res.stdout, /npm test -- health/);
  assert.ok(!res.stdout.includes(SECRET), res.stdout);
  assert.ok(!res.stdout.includes('LEAK'), res.stdout);

  // The query is case-insensitive on the CLI too, and --repo points at the folder from elsewhere.
  const upper = await baton(['search', 'HEALTH', '--repo', repo], {}, other);
  assert.equal(upper.code, 0, upper.stderr);
  assert.match(upper.stdout, /^baton search: "HEALTH" \(7 results in 2 sessions\)$/m);
});

test('baton search --json has the query, total, sessions, results and per-result shape', async () => {
  const res = await baton(['search', 'health', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const r = JSON.parse(res.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(r).sort(), ['masked', 'query', 'results', 'sessions', 'total', 'truncated']);
  assert.equal(r.query, 'health');
  assert.equal(r.total, 7);
  assert.equal(r.sessions, 2);
  assert.equal(r.results.length, 7);
  assert.deepEqual(Object.keys(r.results[0]).sort(), ['agent', 'kind', 'label', 'matches', 'session', 'snippet', 'time']);
  assert.equal(r.results[0].session, A_ID);
  assert.equal(r.results[0].agent, 'claude-code');
  assert.equal(r.results[0].label, 'Claude Code');
  assert.equal(r.results[0].time, '2026-12-20T09:00:00.000Z');
  assert.equal(r.results[0].kind, 'prompt');
  assert.equal(r.results[0].matches, 3);
  assert.equal(r.results[0].snippet, 'Check HEALTH twice: health health.');
  assert.ok(r.results.some((h: any) => h.agent === 'codex' && h.kind === 'file' && h.snippet === 'scripts/health.sh'));
  assert.ok(r.results.some((h: any) => h.agent === 'claude-code' && h.kind === 'command' && h.snippet.includes('/health')));
  assert.ok(!res.stdout.includes(SECRET));
});

test('baton search --agent filters (id or label), --limit caps results and reports the total', async () => {
  const codex = await baton(['search', 'health', '--agent', 'codex']);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /^baton search: "health" \(3 results in 1 session\)$/m);
  assert.ok(!codex.stdout.includes('Claude Code'), codex.stdout);

  const claude = await baton(['search', 'health', '--agent', 'Claude Code']);
  assert.equal(claude.code, 0, claude.stderr);
  assert.match(claude.stdout, /^baton search: "health" \(4 results in 1 session\)$/m);
  assert.ok(!claude.stdout.includes('Codex'), claude.stdout);

  const limited = await baton(['search', 'health', '--limit', '2', '--json']);
  assert.equal(limited.code, 0, limited.stderr);
  const r = JSON.parse(limited.stdout) as Record<string, any>;
  assert.equal(r.results.length, 2);
  assert.equal(r.total, 7);
  const limitedText = await baton(['search', 'health', '--limit', '2']);
  assert.match(limitedText.stdout, /^baton search: "health" \(2 of 7 results in 2 sessions\)$/m);

  const unknown = await baton(['search', 'health', '--agent', 'nope']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^baton: Unknown agent "nope"\. Use one of: claude-code, codex,/m);
  assert.equal(unknown.stdout, '');

  for (const bad of [['--limit', '0'], ['--limit', 'abc'], ['--limit', '1.5'], ['--limit=-1']]) {
    const res = await baton(['search', 'health', ...bad]);
    assert.equal(res.code, 1, bad.join(' '));
    assert.match(res.stderr, /^baton: --limit must be a positive whole number\.$/m, bad.join(' '));
    assert.equal(res.stdout, '', bad.join(' '));
  }
});

test('baton search says when nothing matches and when no query is given', async () => {
  const none = await baton(['search', 'zzzznope']);
  assert.equal(none.code, 0, none.stderr);
  assert.equal(none.stdout, 'No matches for "zzzznope" in 2 sessions.\n');

  const noneJson = await baton(['search', 'zzzznope', '--json']);
  assert.equal(noneJson.code, 0, noneJson.stderr);
  const r = JSON.parse(noneJson.stdout) as Record<string, any>;
  assert.equal(r.total, 0);
  assert.deepEqual(r.results, []);
  assert.equal(r.sessions, 2);

  const noSessions = await baton(['search', 'health', '--repo', other]);
  assert.equal(noSessions.code, 0, noSessions.stderr);
  assert.equal(noSessions.stdout, 'No sessions found here.\n');

  const missing = await baton(['search']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /^baton: What to search for: baton search <query>/m);
  assert.equal(missing.stdout, '');
});

test('baton search masks secrets in what it prints', async () => {
  const res = await baton(['search', 'push']);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /gh_\*\*\*/);
  assert.ok(!res.stdout.includes(SECRET), res.stdout);
  assert.match(res.stdout, /Secrets masked: 1\./);
});
