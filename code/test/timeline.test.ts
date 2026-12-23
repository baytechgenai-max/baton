import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { TIMELINE_LIMITS, buildTimeline, renderTimeline } from '../src/timeline.js';
import type { TimelineBundleMark, TimelineHandoffMark, TimelineInput } from '../src/timeline.js';
import { parseSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton timeline`: this folder's agent sessions oldest first, with counts, the agent's own title
 * (or one made from the files changed), and the handoffs and bundles the repository keeps in
 * .git/baton. The unit cases build the records directly; the CLI cases drive the real binary
 * with a scratch HOME and a scratch git repository, so no real agent store is read.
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
  /** Title lines the agent wrote beside the turns. */
  titles?: { kind: 'custom' | 'ai' | 'summary'; text: string }[];
  prompts: string[];
  edits: { path: string; create?: boolean }[];
  runs: string[];
}

/** A Claude Code transcript with just what the timeline reads: title lines, prompts, edits and Bash runs (plus leaks). */
function transcript(cwd: string, spec: Spec): string {
  let t = Date.parse(spec.at);
  const lines: Record<string, unknown>[] = [];
  const base = (type: string): Record<string, unknown> => {
    const at = t;
    t += 1000;
    return { type, sessionId: spec.id, cwd, gitBranch: 'main', isSidechain: false, uuid: `u${at}`, timestamp: new Date(at).toISOString() };
  };
  for (const title of spec.titles ?? []) {
    lines.push(
      title.kind === 'custom'
        ? { type: 'custom-title', customTitle: title.text, sessionId: spec.id }
        : title.kind === 'ai'
          ? { type: 'ai-title', aiTitle: title.text, sessionId: spec.id }
          : { type: 'summary', summary: title.text, leafUuid: 'leaf' },
    );
  }
  const user = (content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...base('user'), message: { role: 'user', content }, ...extra });
  const assistant = (blocks: unknown[]): Record<string, unknown> => ({ ...base('assistant'), message: { role: 'assistant', content: blocks } });
  const result = (id: string, failed: boolean, toolUseResult: unknown = {}): Record<string, unknown> => ({
    ...base('user'),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: failed ? 'Error: Exit code 1 LEAK-TOOL-OUTPUT' : 'ok LEAK-TOOL-OUTPUT', is_error: failed }] },
    toolUseResult,
  });
  for (const text of spec.prompts) lines.push(user(text));
  lines.push(assistant([{ type: 'thinking', thinking: 'LEAK-REASONING', signature: 'x' }]));
  spec.edits.forEach((edit, i) => {
    const id = `edit-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: edit.create ? 'Write' : 'Edit', input: { file_path: path.join(cwd, edit.path), content: 'LEAK-FILE-BODY', old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY' } }]));
    lines.push(result(id, false, edit.create ? { type: 'create', filePath: path.join(cwd, edit.path) } : { filePath: path.join(cwd, edit.path) }));
  });
  spec.runs.forEach((command, i) => {
    const id = `run-${i}`;
    lines.push(assistant([{ type: 'tool_use', id, name: 'Bash', input: { command } }]));
    lines.push(result(id, false, { stdout: 'LEAK-TOOL-OUTPUT', stderr: '' }));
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
  titles: [{ kind: 'ai', text: 'Health endpoint work' }],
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
  titles: [{ kind: 'custom', text: `Fix /Users/me/app health ${SECRET}` }],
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

const input = (record: SessionRecord, at: string): TimelineInput => ({ record, root: REPO, modified: Date.parse(at) });

const HANDOFFS: TimelineHandoffMark[] = [
  { id: 'lh_abc_222222', name: 'handoff/main', version: 2, state: 'picked_up', created_at: '2026-12-20T09:10:00.000Z', session: A_ID, agent: 'claude-code' },
  { id: 'lh_abc_111111', name: 'handoff/main', version: 1, state: 'waiting', created_at: '2026-12-20T09:05:00.000Z', session: A_ID, agent: 'claude-code' },
  { id: 'lh_b_333333', name: 'handoff/fix', version: 1, state: 'sent', created_at: '2026-12-20T10:05:00.000Z', session: B_ID, agent: 'claude-code' },
];
const BUNDLES: TimelineBundleMark[] = [{ session: C_ID, agent: 'codex', created_at: '2026-12-20T11:30:00.000Z' }];

test('buildTimeline lists sessions oldest first with counts, titles and repo marks', () => {
  const entries = buildTimeline([input(recC(), SPEC_C.at), input(recA(), SPEC_A.at), input(recB(), SPEC_B.at)], { handoffs: HANDOFFS, bundles: BUNDLES });
  assert.deepEqual(entries.map((e) => e.session), [A_ID, B_ID, C_ID]);

  const [a, b, c] = entries as [typeof entries[0], typeof entries[0], typeof entries[0]];
  assert.equal(a.time, '2026-12-20T09:00:00.000Z');
  assert.equal(a.agent, 'claude-code');
  assert.equal(a.label, 'Claude Code');
  assert.equal(a.title, 'Health endpoint work');
  assert.equal(a.prompts, 2);
  assert.equal(a.files, 2);
  assert.equal(a.files_outside, 1);
  assert.equal(a.commands, 3);
  // The newest handoff of a session wins; a handoff is shown with its id, name, version and state.
  assert.deepEqual(a.handoff, { id: 'lh_abc_222222', name: 'handoff/main', version: 2, state: 'picked_up', created_at: '2026-12-20T09:10:00.000Z' });
  assert.equal(a.bundle, undefined);

  // The title is masked: the home folder becomes ~ and the token gh_***.
  assert.equal(b.title, 'Fix ~/app health gh_***');
  assert.equal(b.prompts, 1);
  assert.equal(b.files, 1);
  assert.equal(b.files_outside, 0);
  assert.equal(b.commands, 1);
  assert.equal(b.handoff?.id, 'lh_b_333333');
  assert.equal(b.handoff?.state, 'sent');

  // No title from the agent: made from the files changed inside the repository.
  assert.equal(c.title, '2 files changed in lib, scripts');
  assert.equal(c.prompts, 1);
  assert.equal(c.files, 2);
  assert.equal(c.commands, 1);
  assert.equal(c.handoff, undefined);
  assert.equal(c.bundle, true);

  // Never prompt text, command lines, outputs, reasoning or file bodies; no secret.
  const all = JSON.stringify(entries);
  for (const leak of ['Shared: add', 'B only', 'Fix the health probe', 'npm test', 'npm run health', 'git push', 'LEAK', SECRET, '/Users/me']) {
    assert.ok(!all.includes(leak), `leaked ${leak}`);
  }
});

test('buildTimeline filters by agent and days, keeping a session that straddles the window', () => {
  const inputs = [input(recA(), SPEC_A.at), input(recB(), SPEC_B.at), input(recC(), SPEC_C.at)];
  assert.deepEqual(buildTimeline(inputs, { agent: 'codex' }).map((e) => e.session), [C_ID]);
  assert.deepEqual(buildTimeline(inputs, { agent: 'claude-code' }).map((e) => e.session), [A_ID, B_ID]);

  // now 2026-12-21 09:30 UTC: one day back is 2026-12-20 09:30, two days back is 2026-12-19 09:30.
  const now = Date.parse('2026-12-21T09:30:00.000Z');
  assert.deepEqual(buildTimeline(inputs, { days: 1, now }).map((e) => e.session), [B_ID, C_ID]);
  assert.deepEqual(buildTimeline(inputs, { days: 2, now }).map((e) => e.session), [A_ID, B_ID, C_ID]);
  assert.deepEqual(buildTimeline(inputs, { agent: 'claude-code', days: 1, now }).map((e) => e.session), [B_ID]);

  // A session with no time is listed oldest without a window, and left out of one.
  const untimed: TimelineInput = { record: { ...recB(), id: 'dddd1111-2222-4333-8444-555566667777', start: undefined, end: undefined }, root: REPO };
  assert.deepEqual(buildTimeline([...inputs, untimed]).map((e) => e.session.slice(0, 4)), ['dddd', 'aaaa', 'bbbb', 'cccc']);
  assert.equal(buildTimeline([...inputs, untimed], { days: 5, now })[0]!.time, '2026-12-20T09:00:00.000Z');

  // A session that started before the window but ran into it is kept, timed by its start; one in the future is not.
  const straddle: TimelineInput = { record: { ...recB(), id: 'eeee1111-2222-4333-8444-555566667777', start: Date.parse('2026-12-19T23:00:00.000Z'), end: Date.parse('2026-12-20T10:00:00.000Z') }, root: REPO };
  const future: TimelineInput = { record: { ...recB(), id: 'ffff1111-2222-4333-8444-555566667777', start: Date.parse('2026-12-22T00:00:00.000Z'), end: undefined }, root: REPO };
  const windowed = buildTimeline([straddle, future], { days: 1, now });
  assert.deepEqual(windowed.map((e) => [e.session.slice(0, 4), e.time]), [['eeee', '2026-12-19T23:00:00.000Z']]);

  assert.throws(() => buildTimeline(inputs, { days: 0 }), /--days must be a positive whole number/);
  assert.throws(() => buildTimeline(inputs, { days: 1.5 }), /--days must be a positive whole number/);
});

test('buildTimeline takes the agent\'s own title (rename over AI title over summary), masks and caps it, else describes the files', () => {
  const titleOf = (titles: Spec['titles'], prompts: string[] = [], edits: Spec['edits'] = [], runs: string[] = []): string => {
    const rec = parseSession('claude-code', transcript(REPO, { id: A_ID, at: SPEC_A.at, titles, prompts, edits, runs }), REPO);
    return buildTimeline([{ record: rec, root: REPO }])[0]!.title;
  };

  assert.equal(titleOf([{ kind: 'summary', text: 'Old summary' }, { kind: 'ai', text: 'AI title' }, { kind: 'custom', text: 'My rename' }]), 'My rename');
  assert.equal(titleOf([{ kind: 'summary', text: 'Old summary' }, { kind: 'ai', text: 'First AI' }, { kind: 'ai', text: 'Second AI' }]), 'Second AI');
  assert.equal(titleOf([{ kind: 'summary', text: 'Summary title' }]), 'Summary title');
  // A title made from the files is only used when the agent wrote none; a long one is cut to 80 characters.
  const long = titleOf([{ kind: 'ai', text: `Start ${'x'.repeat(300)}` }]);
  assert.equal(long.length, TIMELINE_LIMITS.title);
  assert.ok(long.endsWith('…'));
  assert.equal(titleOf([], ['a prompt'], [{ path: 'src/health.js', create: true }], ['npm test']), '1 file changed in src');
  assert.equal(titleOf([], ['a prompt'], [{ path: 'README.md', create: true }], []), '1 file changed in root');
  assert.equal(titleOf([], ['a prompt'], [], ['npm test', 'npm run lint']), 'no files changed; 2 commands run');
  assert.equal(titleOf([], ['a prompt'], [], []), 'no files changed');
  // A prompt is never the title.
  assert.equal(titleOf([], ['SECRET-PROMPT-TEXT'], [], []), 'no files changed');
});

test('readSession reads Codex\'s own thread name from its session index, last line for the id winning', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-timeline-title-'));
  try {
    const codexHome = path.join(dir, '.codex');
    const file = await writeCodex(codexHome, C_ID, codexTranscript(REPO, SPEC_C));
    await writeFile(
      path.join(codexHome, 'session_index.jsonl'),
      [
        JSON.stringify({ id: C_ID, thread_name: 'First name', updated_at: '2026-12-20T11:00:00.000Z' }),
        JSON.stringify({ id: 'other', thread_name: 'Someone else', updated_at: '2026-12-20T11:01:00.000Z' }),
        JSON.stringify({ id: C_ID, thread_name: 'Codex health probe', updated_at: '2026-12-20T11:02:00.000Z' }),
      ].join('\n') + '\n',
    );
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, CODEX_HOME: codexHome };
    const rec = await readSession({ agent: 'codex', id: C_ID, file, modified: Date.parse(SPEC_C.at) }, env);
    assert.equal(rec.title, 'Codex health probe');
    const entry = buildTimeline([{ record: rec, root: REPO }])[0]!;
    assert.equal(entry.title, 'Codex health probe');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renderTimeline prints one line per session oldest first with marks, and a sentence when there is none', () => {
  const entries = buildTimeline([input(recA(), SPEC_A.at), input(recB(), SPEC_B.at), input(recC(), SPEC_C.at)], { handoffs: HANDOFFS, bundles: BUNDLES });
  const text = renderTimeline(entries);
  assert.deepEqual(text.split('\n'), [
    '2026-12-20 09:00 UTC  Claude Code  aaaa1111  Health endpoint work  2 prompts, 2 files (+1 outside), 3 commands  handoff lh_abc_222222 (picked up)',
    '2026-12-20 10:00 UTC  Claude Code  bbbb1111  Fix ~/app health gh_***  1 prompt, 1 file, 1 command  handoff lh_b_333333 (sent)',
    '2026-12-20 11:00 UTC  Codex  cccc1111  2 files changed in lib, scripts  1 prompt, 2 files, 1 command  bundle',
  ]);
  for (const leak of ['Shared: add', 'npm test', 'LEAK', SECRET, '/Users/me']) assert.ok(!text.includes(leak), `leaked ${leak}`);

  const untimed = buildTimeline([{ record: { ...recB(), id: 'dddd1111-2222-4333-8444-555566667777', start: undefined, end: undefined }, root: REPO }]);
  assert.match(renderTimeline(untimed), /^time unknown  Claude Code  dddd1111  Fix ~\/app health gh_\*\*\*  1 prompt, 1 file, 1 command$/m);

  assert.equal(renderTimeline([]), 'No sessions found here.');
  assert.equal(renderTimeline([], { agent: 'codex' }), 'No Codex sessions found here.');
  assert.equal(renderTimeline([], { days: 7 }), 'No sessions in the last 7 days.');
  assert.equal(renderTimeline([], { agent: 'claude-code', days: 1 }), 'No Claude Code sessions in the last 1 day.');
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
let handoffId = '';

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
  titles: [{ kind: 'ai', text: 'Health endpoint work' }],
  prompts: ['Shared: add a /health endpoint.', 'A only: check HEALTH.'],
  edits: [{ path: 'src/health.js', create: true }, { path: 'src/only-a.js', create: true }, { path: '../outside/notes.txt', create: true }],
  runs: ['npm test', 'curl -s http://localhost:3000/health', `git push https://${SECRET}@example.com/r.git`],
};
const CLI_B: Spec = {
  id: B_ID,
  at: '2026-12-20T10:00:00.000Z',
  titles: [{ kind: 'custom', text: `Fix /Users/me/app health ${SECRET}` }],
  prompts: ['B only: health health health.'],
  edits: [{ path: 'scripts/health.sh', create: true }],
  runs: ['npm run health'],
};

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-timeline-')));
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
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(port());\n');

  const aFile = await writeClaude(path.join(home, '.claude'), repo, A_ID, transcript(repo, CLI_A));
  await utimes(aFile, new Date(CLI_A.at), new Date(CLI_A.at));
  const bFile = await writeClaude(path.join(home, '.claude'), repo, B_ID, transcript(repo, CLI_B));
  await utimes(bFile, new Date(CLI_B.at), new Date(CLI_B.at));
  const cFile = await writeCodex(path.join(home, '.codex'), C_ID, codexTranscript(repo, SPEC_C));
  await utimes(cFile, new Date(SPEC_C.at), new Date(SPEC_C.at));
  await writeFile(path.join(home, '.codex', 'session_index.jsonl'), JSON.stringify({ id: C_ID, thread_name: 'Codex health probe', updated_at: SPEC_C.at }) + '\n');

  // A handoff of A kept in .git/baton/handoffs, and a bundle of C registered in .git/baton/sessions.
  const sent = await baton(['handoff', '--from-session', A_ID.slice(0, 8), '--yes', '-m', 'Over to Codex.'], {}, repo);
  assert.equal(sent.code, 0, sent.stderr);
  handoffId = /id=(lh_\S+)/.exec(sent.stdout)?.[1] ?? '';
  assert.match(handoffId, /^lh_/);
  const bundleFile = path.join(dir, 'codex.baton.json');
  const exported = await baton(['export', C_ID.slice(0, 8), '--out', bundleFile], {}, repo);
  assert.equal(exported.code, 0, exported.stderr);
  const imported = await baton(['import', bundleFile], {}, repo);
  assert.equal(imported.code, 0, imported.stderr);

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
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('baton timeline lists this folder\'s sessions oldest first across agents, with counts, titles and marks', async () => {
  const res = await baton(['timeline']);
  assert.equal(res.code, 0, res.stderr);
  const lines = res.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 3, res.stdout);
  assert.match(lines[0]!, new RegExp(`^2026-12-20 09:00 UTC  Claude Code  aaaa1111  Health endpoint work  2 prompts, 2 files \\(\\+1 outside\\), 3 commands  handoff ${handoffId} \\(waiting\\)$`));
  assert.equal(lines[1], '2026-12-20 10:00 UTC  Claude Code  bbbb1111  Fix ~/app health gh_***  1 prompt, 1 file, 1 command');
  assert.equal(lines[2], '2026-12-20 11:00 UTC  Codex  cccc1111  Codex health probe  1 prompt, 2 files, 1 command  bundle');
  for (const leak of ['Shared: add', 'B only', 'Fix the health probe', 'npm test', 'git push', 'LEAK', SECRET, '/Users/me']) {
    assert.ok(!res.stdout.includes(leak), `leaked ${leak}`);
  }
  assert.ok(!res.stderr.includes('warning:'), res.stderr);

  // --repo points at the folder from elsewhere.
  const elsewhere = await baton(['timeline', '--repo', repo], {}, other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.equal(elsewhere.stdout, res.stdout);
});

test('baton timeline --json is an array with the time, agent, session, title, counts and marks of each session', async () => {
  const res = await baton(['timeline', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const list = JSON.parse(res.stdout) as Record<string, any>[];
  assert.ok(Array.isArray(list));
  assert.deepEqual(list.map((e) => e.session), [A_ID, B_ID, C_ID]);

  assert.deepEqual(Object.keys(list[0]!).sort(), ['agent', 'commands', 'files', 'files_outside', 'handoff', 'label', 'prompts', 'session', 'time', 'title']);
  assert.equal(list[0]!.time, '2026-12-20T09:00:00.000Z');
  assert.equal(list[0]!.agent, 'claude-code');
  assert.equal(list[0]!.label, 'Claude Code');
  assert.equal(list[0]!.title, 'Health endpoint work');
  assert.equal(list[0]!.prompts, 2);
  assert.equal(list[0]!.files, 2);
  assert.equal(list[0]!.files_outside, 1);
  assert.equal(list[0]!.commands, 3);
  assert.deepEqual(Object.keys(list[0]!.handoff).sort(), ['created_at', 'id', 'name', 'state', 'version']);
  assert.equal(list[0]!.handoff.id, handoffId);
  assert.equal(list[0]!.handoff.state, 'waiting');
  assert.equal(list[0]!.handoff.version, 1);

  assert.deepEqual(Object.keys(list[1]!).sort(), ['agent', 'commands', 'files', 'files_outside', 'label', 'prompts', 'session', 'time', 'title']);
  assert.equal(list[1]!.title, 'Fix ~/app health gh_***');

  assert.deepEqual(Object.keys(list[2]!).sort(), ['agent', 'bundle', 'commands', 'files', 'files_outside', 'label', 'prompts', 'session', 'time', 'title']);
  assert.equal(list[2]!.agent, 'codex');
  assert.equal(list[2]!.label, 'Codex');
  assert.equal(list[2]!.title, 'Codex health probe');
  assert.equal(list[2]!.bundle, true);
  assert.equal(list[2]!.handoff, undefined);

  for (const leak of ['Shared: add', 'npm test', 'LEAK', SECRET, '/Users/me']) assert.ok(!res.stdout.includes(leak), `leaked ${leak}`);
});

test('baton timeline filters by --agent (id or label) and --days, and rejects bad values', async () => {
  const codex = await baton(['timeline', '--agent', 'codex']);
  assert.equal(codex.code, 0, codex.stderr);
  assert.equal(codex.stdout.trimEnd().split('\n').length, 1);
  assert.ok(!codex.stdout.includes('Claude Code'), codex.stdout);
  assert.match(codex.stdout, /Codex health probe .* bundle$/m);

  const claude = await baton(['timeline', '--agent', 'Claude Code']);
  assert.equal(claude.code, 0, claude.stderr);
  assert.equal(claude.stdout.trimEnd().split('\n').length, 2);
  assert.ok(!claude.stdout.includes('Codex'), claude.stdout);

  const unknown = await baton(['timeline', '--agent', 'nope']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^baton: Unknown agent "nope"\. Use one of: claude-code, codex,/m);
  assert.equal(unknown.stdout, '');

  // --days: sessions at now - 20 h, now - 3 days and now + 1 day (future, left out of a window).
  const one = await baton(['timeline', '--days', '1', '--json'], {}, recent, home2);
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual((JSON.parse(one.stdout) as { session: string }[]).map((e) => e.session), ['11111111-2222-4333-8444-555566667777']);
  const two = await baton(['timeline', '--days', '2'], {}, recent, home2);
  assert.equal(two.code, 0, two.stderr);
  assert.equal(two.stdout.trimEnd().split('\n').length, 1);
  const five = await baton(['timeline', '--days', '5', '--json'], {}, recent, home2);
  assert.equal(five.code, 0, five.stderr);
  assert.deepEqual((JSON.parse(five.stdout) as { session: string }[]).map((e) => e.session), ['22222222-2222-4333-8444-555566667777', '11111111-2222-4333-8444-555566667777']);

  for (const bad of [['--days', '0'], ['--days', 'abc'], ['--days', '1.5'], ['--days=-1']]) {
    const res = await baton(['timeline', ...bad]);
    assert.equal(res.code, 1, bad.join(' '));
    assert.match(res.stderr, /^baton: --days must be a positive whole number\.$/m, bad.join(' '));
    assert.equal(res.stdout, '', bad.join(' '));
  }
});

test('baton timeline in a folder with no sessions says so, in text and as an empty array', async () => {
  const res = await baton(['timeline', '--repo', other], {}, other);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, 'No sessions found here.\n');

  const json = await baton(['timeline', '--repo', other, '--json'], {}, other);
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), []);

  const agent = await baton(['timeline', '--repo', other, '--agent', 'codex'], {}, other);
  assert.equal(agent.code, 0, agent.stderr);
  assert.equal(agent.stdout, 'No Codex sessions found here.\n');

  const days = await baton(['timeline', '--repo', other, '--days', '7'], {}, other);
  assert.equal(days.code, 0, days.stderr);
  assert.equal(days.stdout, 'No sessions in the last 7 days.\n');
});

test('baton timeline lists a session kept only as a bundle in the repository, marked bundle', async () => {
  // Another clone with no agent session of its own: the bundle imported into it is the session.
  const imp = await baton(['import', path.join(dir, 'codex.baton.json'), '--repo', bobRepo], {}, bobRepo, home2);
  assert.equal(imp.code, 0, imp.stderr);
  const res = await baton(['timeline', '--repo', bobRepo], {}, other, home2);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, '2026-12-20 11:00 UTC  Codex  cccc1111  2 files changed in lib, scripts  1 prompt, 2 files, 1 command  bundle\n');

  const json = await baton(['timeline', '--repo', bobRepo, '--json'], {}, other, home2);
  assert.equal(json.code, 0, json.stderr);
  const list = JSON.parse(json.stdout) as Record<string, any>[];
  assert.equal(list.length, 1);
  assert.equal(list[0]!.session, C_ID);
  assert.equal(list[0]!.agent, 'codex');
  assert.equal(list[0]!.time, '2026-12-20T11:00:00.000Z');
  assert.equal(list[0]!.bundle, true);
  assert.equal(list[0]!.prompts, 1);
  assert.equal(list[0]!.files, 2);
  assert.equal(list[0]!.commands, 1);
  assert.ok(!json.stdout.includes('Fix the health probe'), 'no prompt text');
});

test('baton --help names timeline beside search and diff', async () => {
  const help = await baton(['--help'], {}, other);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('timeline'), help.stdout);
  assert.match(help.stdout, /timeline\s+this folder's agent sessions, oldest first/);
  assert.ok(help.stdout.includes('[--agent A] [--repo DIR] [--days N] [--json]'));
});
