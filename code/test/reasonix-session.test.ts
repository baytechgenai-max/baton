import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, REASONIX_CONTEXT, REASONIX_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent } from '../src/brief.js';
import { CLIENTS, CLIENT_NAMES, GLOBAL_CLIENTS, configFile, entryFor, planReasonixConfig, removeReasonixConfig, runConnect, type ConnectInput } from '../src/connect.js';
import { briefNextStep, callingAgent, writeReasonixContext } from '../src/handoff.js';
import {
  isReasonixTranscriptName,
  parseReasonixSession,
  reasonixEventLogPath,
  reasonixHome,
  reasonixMetaPath,
  reasonixProjectSessionDir,
  reasonixSessionDir,
  reasonixSessionFile,
  reasonixStateRoot,
  reasonixStateRootFor,
  reasonixWorkspaceSlug,
  reasonixWorkspaceInText,
  reasonixUserSaidText,
  reasonixTodoPlan,
  replayReasonixEvents,
  stripTransientBlocks,
  findReasonixSessions,
  readReasonixSession,
} from '../src/reasonix-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import {
  REASONIX_ID,
  REASONIX_MODEL,
  REASONIX_SECOND_ID,
  at,
  jsonl,
  nativeEvents,
  reasonixFileName,
  reasonixStory,
  writeReasonixSession,
} from './reasonix-fixtures.js';
import { LEAKS } from './session-fixtures.js';

/**
 * Reasonix sessions (esengine/DeepSeek-Reasonix studio v2.61.0, commit cd20bb5: ~/.reasonix, REASONIX_HOME /
 * REASONIX_STATE_HOME, projects/<slug>/sessions and sessions transcripts, native events.jsonl), the brief written to
 * REASONIX.md (fallback .baton/handoff.md), the agent detected from REASONIX_AGENT_CHILD, and the MCP config
 * (.mcp.json in the project, or --global a [[plugins]] entry in the home's config.toml). Every path is under a temp
 * folder; no real ~/.reasonix is read.
 */

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  for (const leak of ['LEAK-REASONING', 'LEAK-TOOL-OUTPUT', 'LEAK-FILE-BODY', 'LEAK-AGENT-CHATTER', 'LEAK-SYSTEM', 'LEAK-CONTEXT', 'LEAK-SUMMARY', 'LEAK-DIFF']) {
    assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  }
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-reasonix-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; state: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  // Nothing of any agent's: the Reasonix home is <home>/.reasonix, its state root the home.
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    BATON_REASONIX_DIR: path.join(h, 'rxn'),
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_QWEN_DIR: path.join(h, 'qwen'),
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
    BATON_OMP_DIR: path.join(h, 'omp'),
    BATON_PI_DIR: path.join(h, 'pi'),
    BATON_JCODE_DIR: path.join(h, 'jcode'),
    BATON_JANUS_DIR: path.join(h, 'janus'),
    BATON_MIMOCODE_DIR: path.join(h, 'mimocode'),
    BATON_FORGE_DIR: path.join(h, 'forge'),
    BATON_VIBE_DIR: path.join(h, 'vibe'),
    BATON_OPENHANDS_DIR: path.join(h, 'openhands'),
    BATON_CODEBUFF_DIR: path.join(h, 'codebuff'),
    BATON_CODEWHALE_DIR: path.join(h, 'codewhale'),
    BATON_FREEHAND_DIR: path.join(h, 'freehand'),
    BATON_DEEPCODE_DIR: path.join(h, 'deepcode'),
    BATON_AMAZONQ_DIR: path.join(h, 'amazonq'),
    BATON_OI_DIR: path.join(h, 'oi'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
  };
  return { env, h, repo, state: path.join(h, 'rxn') };
}

test('Reasonix home, state root and workspace slug: REASONIX_HOME, REASONIX_STATE_HOME, BATON_REASONIX_DIR, APPDATA on win32, ~ and relative paths', () => {
  const base = { HOME: '/Users/me' };
  // Default: ~/.reasonix; the state root is the home unless REASONIX_STATE_HOME moves it.
  assert.equal(reasonixHome(base, 'darwin', '/w'), '/Users/me/.reasonix');
  assert.equal(reasonixHome(base, 'linux', '/w'), '/Users/me/.reasonix');
  assert.equal(reasonixStateRoot(base, 'darwin', '/w'), '/Users/me/.reasonix');
  assert.equal(reasonixHome({ ...base, REASONIX_HOME: '/data/r' }, 'darwin', '/w'), '/data/r');
  assert.equal(reasonixHome({ ...base, REASONIX_HOME: '~/rxn-home' }, 'darwin', '/w'), '/Users/me/rxn-home');
  assert.equal(reasonixHome({ ...base, REASONIX_HOME: 'rel' }, 'darwin', '/w'), path.posix.resolve('/w', 'rel'));
  assert.equal(reasonixStateRoot({ ...base, REASONIX_HOME: '/data/r', REASONIX_STATE_HOME: '/state' }, 'darwin', '/w'), '/state');
  assert.equal(reasonixStateRoot({ ...base, REASONIX_HOME: '/data/r', REASONIX_STATE_HOME: '~/st' }, 'darwin', '/w'), '/Users/me/st');
  // Baton's own override replaces the home (and so the state root).
  assert.equal(reasonixHome({ ...base, BATON_REASONIX_DIR: '/b/rxn', REASONIX_HOME: '/data/r' }, 'darwin', '/w'), '/b/rxn');
  assert.equal(reasonixStateRoot({ ...base, BATON_REASONIX_DIR: '/b/rxn' }, 'darwin', '/w'), '/b/rxn');
  // ${VAR} and ${VAR:-default} are expanded as Reasonix's ExpandVars does (an unset variable with no default is '').
  assert.equal(reasonixHome({ ...base, RXN: '/data', REASONIX_HOME: '${RXN}/rxn' }, 'darwin', '/w'), '/data/rxn');
  assert.equal(reasonixHome({ ...base, REASONIX_HOME: '${RXN:-/fallback}/rxn' }, 'darwin', '/w'), '/fallback/rxn');
  assert.equal(reasonixHome({ ...base, RXN: '', REASONIX_HOME: '${RXN:-/fallback}/rxn' }, 'darwin', '/w'), '/fallback/rxn');
  assert.equal(reasonixHome({ ...base, REASONIX_HOME: '${RXN}/rxn' }, 'darwin', '/w'), '/rxn');
  assert.equal(reasonixStateRoot({ ...base, RXN: '/data', REASONIX_HOME: '/h', REASONIX_STATE_HOME: '${RXN}/st' }, 'darwin', '/w'), '/data/st');
  // Windows: %APPDATA%\reasonix, %USERPROFILE%\AppData\Roaming\reasonix without APPDATA.
  assert.equal(reasonixHome({ USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', 'C:\\w'), 'C:\\Users\\me\\AppData\\Roaming\\reasonix');
  assert.equal(reasonixHome({ USERPROFILE: 'C:\\Users\\me' }, 'win32', 'C:\\w'), 'C:\\Users\\me\\AppData\\Roaming\\reasonix');
  assert.equal(reasonixHome({ USERPROFILE: 'C:\\Users\\me', REASONIX_HOME: 'D:\\rxn' }, 'win32', 'C:\\w'), 'D:\\rxn');
  assert.equal(reasonixSessionDir({ USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', 'C:\\w'), 'C:\\Users\\me\\AppData\\Roaming\\reasonix\\sessions');
});

test('Reasonix workspace slug and session folders: projects/<path with separators as ->/sessions, lowercased and hashed on win32', () => {
  assert.equal(reasonixWorkspaceSlug('/Users/me/app', 'darwin'), '-Users-me-app');
  assert.equal(reasonixWorkspaceSlug('/Users/me/my-app', 'darwin'), '-Users-me-my-app');
  assert.equal(reasonixWorkspaceSlug('C:\\Users\\Me\\App', 'win32'), 'c--users-me-app');
  assert.equal(reasonixWorkspaceSlug('D:\\w\\app', 'win32'), 'd--w-app');
  // A path over 255 bytes is cut at a rune boundary with an FNV-1a 64 suffix (16 hex digits).
  const long = `/Users/me/${'x'.repeat(300)}`;
  const slug = reasonixWorkspaceSlug(long, 'darwin');
  assert.equal(Buffer.byteLength(slug, 'utf8') <= 255, true);
  assert.match(slug, /-[0-9a-f]{16}$/);
  assert.notEqual(slug, reasonixWorkspaceSlug(`${long}y`, 'darwin'));
  const env = { HOME: '/Users/me' };
  assert.equal(reasonixSessionDir(env, 'darwin', '/w'), '/Users/me/.reasonix/sessions');
  assert.equal(reasonixProjectSessionDir('/Users/me/app', env, 'darwin', '/w'), '/Users/me/.reasonix/projects/-Users-me-app/sessions');
  assert.equal(reasonixProjectSessionDir('/Users/me/app', { HOME: '/Users/me', REASONIX_STATE_HOME: '/state' }, 'darwin', '/w'), '/state/projects/-Users-me-app/sessions');
  assert.equal(reasonixProjectSessionDir('C:\\Users\\Me\\App', { USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', 'C:\\w'), 'C:\\Users\\me\\AppData\\Roaming\\reasonix\\projects\\c--users-me-app\\sessions');
  // Transcript names: sidecars (.events.jsonl, .context.json, .meta) and subagent-*.jsonl are not transcripts.
  assert.equal(isReasonixTranscriptName('20261220-100000.000000000-deepseek-flash.jsonl'), true);
  assert.equal(isReasonixTranscriptName('20261220-100000.000000000-deepseek-flash.events.jsonl'), false);
  assert.equal(isReasonixTranscriptName('x.guardian.jsonl'), false);
  assert.equal(isReasonixTranscriptName('x.turns.jsonl'), false);
  assert.equal(isReasonixTranscriptName('x.context.json'), false);
  assert.equal(reasonixEventLogPath('/s/20261220-100000.000000000-deepseek-flash.jsonl'), '/s/20261220-100000.000000000-deepseek-flash.events.jsonl');
  assert.equal(reasonixMetaPath('/s/a.jsonl'), '/s/a.jsonl.meta');
});

test('Reasonix prompts: transient blocks stripped as Reasonix does, synthetic turns and steers not prompts', () => {
  assert.equal(stripTransientBlocks('<workspace>\nCurrent workspace: "/x"\n</workspace>\n\n<response-language>\nReply in English.\n</response-language>\n\nDo the thing.'), 'Do the thing.');
  assert.equal(stripTransientBlocks('<session-scratch>tmp</session-scratch>\nHi <workspace>inline</workspace> there'), 'Hi <workspace>inline</workspace> there');
  assert.equal(stripTransientBlocks('Fix it.\n<execution-policy mode="plan">x</execution-policy>'), 'Fix it.');
  assert.equal(stripTransientBlocks('Fix it.\n<memory-recall>fact</memory-recall>'), 'Fix it.');
  assert.equal(reasonixUserSaidText('[Plan mode: read only] Rename the flag.'), 'Rename the flag.');
  assert.equal(reasonixUserSaidText('<memory-compiler-execution>{"source_event":"Old prompt"}</memory-compiler-execution>'), '');
  assert.equal(reasonixWorkspaceInText('x\nCurrent workspace: "/Users/me/my app"\n'), '/Users/me/my app');
  assert.equal(reasonixWorkspaceInText('nothing'), undefined);
  assert.deepEqual(reasonixTodoPlan([{ content: 'A', status: 'completed' }, { content: 'B', status: 'in_progress' }, { content: 'C' }]), [
    { step: 'A', status: 'completed' },
    { step: 'B', status: 'in_progress' },
    { step: 'C', status: 'pending' },
  ]);
});

test('Reasonix sessions found and read: project folder by workspace slug, global folder by workspace, legacy sub-folder, superseded and subagent files left out', async () => {
  const { env, repo, state } = await home('find');
  const projectDir = reasonixProjectSessionDir(repo, env);
  const story = reasonixStory(repo);
  const file = await writeReasonixSession(projectDir, repo, { id: REASONIX_ID, name: reasonixFileName(1), messages: story });
  // Sidecars and sub-agent transcripts beside it are not sessions.
  await writeFile(path.join(projectDir, '20261220-100000.000000000-deepseek-flash.events.jsonl'), '');
  await writeFile(path.join(projectDir, 'subagent-abc.jsonl'), jsonl(story.slice(2, 4)));
  // A superseded branch is hidden from Reasonix's own lists.
  await writeReasonixSession(projectDir, repo, { id: 'sup', name: reasonixFileName(2), messages: story.slice(2, 4), superseded: true });
  // A global session whose .meta names the checkout (e.g. a move, or an older build).
  const globalDir = reasonixSessionDir(env);
  const globalMeta = await writeReasonixSession(globalDir, repo, { id: REASONIX_SECOND_ID, name: reasonixFileName(3), messages: story.slice(2, 4) });
  // A global session with no .meta whose transcript's <workspace> block names the checkout.
  const globalWs = await writeReasonixSession(globalDir, repo, { id: REASONIX_ID, name: reasonixFileName(4), messages: story.slice(0, 4), meta: false });
  // A global session for another folder: not ours.
  await writeReasonixSession(globalDir, '/elsewhere/other', { id: 'other', name: reasonixFileName(5), messages: [{ role: 'user', id: 'x', content: 'hi' }] });
  // The older layout: a workspace-slug sub-folder of the global sessions folder.
  const legacyDir = path.join(globalDir, reasonixWorkspaceSlug(repo));
  const legacy = await writeReasonixSession(legacyDir, repo, { id: 'legacy', name: reasonixFileName(6), messages: story.slice(2, 4), meta: false });

  const found = await findReasonixSessions(repo, env);
  const files = found.map((s) => s.file).sort();
  assert.deepEqual(files, [file, globalMeta, globalWs, legacy].sort());
  for (const s of found) {
    assert.equal(s.agent, 'reasonix');
    assert.equal(s.cwd, repo);
  }
  assert.equal(found.find((s) => s.file === file)!.id, REASONIX_ID);

  // findSessions lists it as reasonix; picked by agent name and by path.
  const all = await findSessions(repo, env);
  assert.deepEqual(all.filter((s) => s.agent === 'reasonix').map((s) => s.file).sort(), files);
  const byAgent = await pickSession(all, 'reasonix', repo, env);
  assert.equal(byAgent.agent, 'reasonix');
  assert.ok(files.includes(byAgent.file));
  const byPath = await pickSession([], file, repo, env);
  assert.equal(byPath.agent, 'reasonix');
  assert.equal(byPath.id, REASONIX_ID);
  assert.equal((await pickSession([], globalWs, repo, env)).agent, 'reasonix');

  // Read the story: prompts, files, commands, plan, open questions; no leaks.
  const rec = await readSession(byPath, env);
  assertStory(rec, repo);
  assertStory(parseSession('reasonix', jsonl(story), repo), repo);
  assertStory(parseReasonixSession(jsonl(story), repo), repo);
  noLeaks(JSON.stringify({ ...rec, files: [...rec.files] }));
  // A transcript outside any Reasonix sessions folder is not taken as Reasonix's.
  const elsewhere = path.join(repo, 'random.jsonl');
  await writeFile(elsewhere, jsonl(story));
  assert.equal(await reasonixSessionFile(elsewhere, env), undefined);
  assert.deepEqual(await reasonixSessionFile(file, env), { id: REASONIX_ID, cwd: repo });
});

function assertStory(rec: SessionRecord, repo: string): void {
  const j = (...p: string[]) => path.join(repo, ...p);
  assert.equal(rec.agent, 'reasonix');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.']);
  // Files: edits, writes, moves, deletes; the failed edit and the unchanged write changed nothing.
  assert.deepEqual([...rec.files.entries()].sort(), [
    [j('big.js'), 'edited'],
    [j('greet.js'), 'edited'],
    [j('lib.js'), 'edited'],
    [j('nb.ipynb'), 'edited'],
    [j('new.js'), 'created'],
    [j('old.js'), 'deleted'],
    [j('sym.go'), 'edited'],
    [j('test.js'), 'edited'],
  ].sort());
  assert.equal(rec.files.has(j('nope.js')), false);
  assert.equal(rec.files.has(j('same.txt')), false);
  assert.equal(rec.files.has(j('greet.js')), true);
  assert.equal(rec.files.get(j('greet.js')), 'edited');
  // Commands: exit 0, exit 2, timed out, background (outcome not recorded), refused (not run), exit 0.
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: false, exit: 0 },
    { command: 'node test.js', failed: true, exit: 2 },
    { command: 'sleep 999', failed: true },
    { command: 'npm run watch', failed: false, unrecorded: true },
    { command: 'echo hi', failed: false, exit: 0 },
  ]);
  // Plan: the last successful todo_write list (phases and sub-steps).
  assert.equal(rec.planTool, 'todo_write');
  assert.deepEqual(rec.plan, [
    { step: 'Trim GREETING in greet.js', status: 'completed' },
    { step: 'Cover GREETING=" hi " in test.js', status: 'completed' },
    { step: 'Run the suite', status: 'in_progress' },
  ]);
  // Open questions: the unanswered ask, then the question in the model's last words.
  assert.deepEqual(rec.questions, ['Should test.js trim GREETING too?', 'Run lint on the changed files?']);
  assert.equal(rec.toolCalls, 19);
  assert.equal(rec.start, at(0));
}

test('Reasonix native event log: replace then append records replayed; a torn tail stops; a schema 2 (1.x DAG) log falls back to the checkpoint', async () => {
  const { env, repo } = await home('events');
  const story = reasonixStory(repo);
  const projectDir = reasonixProjectSessionDir(repo, env);
  // Native schema 3: replace + appends equal the checkpoint; the checkpoint is stale (only the first 4 messages).
  const file = await writeReasonixSession(projectDir, repo, { id: 'ev', name: reasonixFileName(7), messages: story.slice(0, 4), events: nativeEvents(story, 3) });
  const rec = await readSession({ agent: 'reasonix', id: 'ev', file, modified: 1, cwd: repo }, env);
  assertStory(rec, repo);
  // A torn last line ends the replay; the prefix stands (the prompts and the plan before the torn line are kept).
  const lines = nativeEvents(story, 3).split('\n');
  const torn = [...lines.slice(0, -2), lines[lines.length - 2]!.slice(0, 20)].join('\n');
  await writeFile(reasonixEventLogPath(file), torn);
  const partial = await readSession({ agent: 'reasonix', id: 'ev', file, modified: 1, cwd: repo }, env);
  assert.ok(partial.prompts.length >= 1);
  // An append that does not land at the current end ends the replay there.
  const bad = [JSON.stringify({ schema_version: 3, type: 'replace', messages: story.slice(0, 2) }), JSON.stringify({ schema_version: 3, type: 'append', message_index: 5, messages: [story[2]] })].join('\n');
  await writeFile(reasonixEventLogPath(file), bad);
  assert.deepEqual(replayReasonixEvents(bad)!.length, 2);
  // A schema 2 log (Reasonix 1.x's DAG) is not replayed here: the checkpoint is read instead.
  const dag = [JSON.stringify({ schema_version: 2, type: 'log', writer: 'w', at: '2026-09-29T04:39:58Z', generation: 1 }), JSON.stringify({ schema_version: 2, type: 'message', id: 'x', head: 'main', writer: 'w', at: '2026-09-29T04:39:58Z', msgs: [story[2]] })].join('\n') + '\n';
  await writeFile(file, jsonl(story));
  await writeFile(reasonixEventLogPath(file), dag);
  assert.equal(replayReasonixEvents(dag), undefined);
  assertStory(await readSession({ agent: 'reasonix', id: 'ev', file, modified: 1, cwd: repo }, env), repo);
});

test('Reasonix event log edges: append at index 0, omitted message_index, schema 1/4/5, an empty replace is an empty session, non-array messages or a future schema fall back to the checkpoint', async () => {
  const { env, repo } = await home('events2');
  const story = reasonixStory(repo);
  const projectDir = reasonixProjectSessionDir(repo, env);
  const file = await writeReasonixSession(projectDir, repo, { id: 'ev2', name: reasonixFileName(9), messages: story.slice(0, 4) });
  const rec = () => readSession({ agent: 'reasonix', id: 'ev2', file, modified: 1, cwd: repo }, env);
  const line = (o: Record<string, unknown>) => JSON.stringify(o);
  // An append at the empty start (message_index omitted means 0) is a native log too.
  const atZero = line({ schema_version: 3, type: 'append', messages: [{ role: 'user', id: 'u', content: 'Hello from zero', raw_content: 'Hello from zero', createdAt: at(0) }] });
  assert.equal(replayReasonixEvents(atZero)!.length, 1);
  await writeFile(reasonixEventLogPath(file), atZero + '\n');
  assert.deepEqual((await rec()).prompts, ['Hello from zero']);
  // An append without message_index after a non-empty transcript lands at 0, not at the end: the replay stops there.
  const omitted = [line({ schema_version: 1, type: 'replace', messages: story.slice(0, 1) }), line({ schema_version: 1, type: 'append', messages: [story[2]] })].join('\n');
  assert.equal(replayReasonixEvents(omitted)!.length, 1);
  // Schema 1, 4 and 5 are native too.
  for (const schema of [1, 4, 5]) {
    const log = line({ schema_version: schema, type: 'replace', messages: story.slice(0, 4) });
    assert.equal(replayReasonixEvents(log)!.length, 4, `schema ${schema}`);
  }
  // A replace with no messages is an empty transcript: the event log is authoritative over the checkpoint.
  const empty = line({ schema_version: 3, type: 'replace', messages: [] });
  assert.deepEqual(replayReasonixEvents(empty), []);
  await writeFile(reasonixEventLogPath(file), empty + '\n');
  const none = await rec();
  assert.deepEqual(none.prompts, []);
  assert.equal(none.toolCalls, 0);
  assert.equal(none.id, 'ev2');
  // A record whose messages are not an array ends the replay, and the checkpoint is read.
  const badShape = [line({ schema_version: 3, type: 'replace', messages: { nope: true } }), line({ schema_version: 3, type: 'append', message_index: 0, messages: [story[2]] })].join('\n');
  assert.equal(replayReasonixEvents(badShape), undefined);
  await writeFile(reasonixEventLogPath(file), badShape + '\n');
  assert.ok((await rec()).prompts.length >= 1);
  // A future schema (6+) is not replayed here: Reasonix refuses the log, and Baton reads the checkpoint beside it.
  const future = line({ schema_version: 6, type: 'replace', messages: story.slice(0, 4) });
  assert.equal(replayReasonixEvents(future), undefined);
  await writeFile(reasonixEventLogPath(file), future + '\n');
  assert.ok((await rec()).prompts.length >= 1);
  // An empty event log is no event log: the checkpoint.
  await writeFile(reasonixEventLogPath(file), '');
  assert.ok((await rec()).prompts.length >= 1);
});

test('Reasonix plan: the last todo_write advanced by each successful complete_step, as the host rebuilds it; an empty todo_write clears it', () => {
  const tc = (id: string, name: string, args: unknown) => ({ id, name, arguments: JSON.stringify(args) });
  const step = (id: string, name: string, args: unknown, content: string, extra: Record<string, unknown> = {}) => [
    { role: 'assistant', id: `a-${id}`, createdAt: at(1), tool_calls: [tc(id, name, args)] },
    { role: 'tool', id: `t-${id}`, tool_call_id: id, name, content, createdAt: at(1, 1), ...extra },
  ];
  const phase = { content: 'Phase one', status: 'pending', level: 0, step_id: 'plan_step_01' };
  const sub1 = { content: 'Trim GREETING in greet.js', status: 'in_progress', level: 1, step_id: 'plan_step_02' };
  const sub2 = { content: 'Cover GREETING in test.js', status: 'pending', level: 1, step_id: 'plan_step_03' };
  const phase2 = { content: 'Phase two', status: 'pending', level: 0, step_id: 'plan_step_04' };
  const msgs: Record<string, unknown>[] = [{ role: 'user', id: 'u', content: 'go', raw_content: 'go', createdAt: at(0) }];
  const plan = () => parseReasonixSession(jsonl(msgs as never[]), '/w/app');
  // A complete_step before any todo_write has no list to advance.
  msgs.push(...step('cs0', 'complete_step', { step_id: 'plan_step_02', result: 'x' }, 'Step "plan_step_02" done.'));
  assert.deepEqual(plan().plan, []);
  assert.equal(plan().planTool, undefined);
  msgs.push(...step('td1', 'todo_write', { todos: [phase, sub1, sub2, phase2] }, 'Todos updated: 4 total — 0 completed, 1 in progress, 3 pending.'));
  // A sign-off on a step that is not in progress (the pending phase) leaves the list as it is.
  msgs.push(...step('cs1', 'complete_step', { step_id: 'plan_step_01', result: 'done' }, 'Step "plan_step_01" done. The matched todo was already completed; the task list is unchanged.'));
  // Sign off sub1 by step_id: it completes and promotes sub2.
  msgs.push(...step('cs2', 'complete_step', { step_id: 'plan_step_02', result: 'trimmed' }, 'Step "plan_step_02" done. The host advanced the task list; the next step is 3 "Cover GREETING in test.js".'));
  // A failed complete_step (refused) changes nothing.
  msgs.push(...step('cs3', 'complete_step', { step_id: 'plan_step_03', result: 'no' }, 'error: refused', { tool_failure: { refusalCode: 'plan.stale', blocked: false } }));
  assert.equal(plan().planTool, 'todo_write');
  assert.deepEqual(plan().plan, [
    { step: 'Phase one', status: 'pending' },
    { step: 'Trim GREETING in greet.js', status: 'completed' },
    { step: 'Cover GREETING in test.js', status: 'in_progress' },
    { step: 'Phase two', status: 'pending' },
  ]);
  // sub2 by 1-based step_index: no sibling left, so its phase becomes the current item.
  msgs.push(...step('cs4', 'complete_step', { step_index: 3, result: 'tested' }, 'Step "3" done.'));
  assert.deepEqual(plan().plan.map((s) => s.status), ['in_progress', 'completed', 'completed', 'pending']);
  // The phase by title completes; the next phase starts.
  msgs.push(...step('cs5', 'complete_step', { step: 'Phase one', result: 'phase done' }, 'Step "Phase one" done.'));
  assert.deepEqual(plan().plan.map((s) => s.status), ['completed', 'completed', 'completed', 'in_progress']);
  msgs.push(...step('cs6', 'complete_step', { step_id: 'plan_step_04', result: 'done' }, 'Step "plan_step_04" done. Every step in the task list is now complete.'));
  assert.deepEqual(plan().plan.map((s) => s.status), ['completed', 'completed', 'completed', 'completed']);
  // A later todo_write is the new base (the host's sign-off list); an empty one clears the plan.
  msgs.push(...step('td2', 'todo_write', { todos: [phase2] }, 'Todos updated: 1 total — 0 completed, 1 in progress, 0 pending.'));
  assert.deepEqual(plan().plan, [{ step: 'Phase two', status: 'pending' }]);
  msgs.push(...step('td3', 'todo_write', { todos: [] }, 'Todos updated: 0 total — 0 completed, 0 in progress, 0 pending.'));
  assert.deepEqual(plan().plan, []);
  assert.equal(plan().planTool, 'todo_write');
  msgs.push(...step('cs7', 'complete_step', { step_index: 1, result: 'x' }, 'Step "1" done.'));
  assert.deepEqual(plan().plan, []);
});

test('Reasonix discovery: a global session run in a sub-folder of the checkout counts, a sibling folder does not; --from-session without .meta reads the transcript workspace, else the slug', async () => {
  const { env, h, repo } = await home('sub');
  const sub = path.join(repo, 'packages', 'app');
  await mkdir(sub, { recursive: true });
  const globalDir = reasonixSessionDir(env);
  const inSub = await writeReasonixSession(globalDir, sub, { id: 'sub-1', name: reasonixFileName(10), messages: reasonixStory(sub).slice(0, 4) });
  const sibling = path.join(h, 'app-other');
  await mkdir(sibling, { recursive: true });
  const outside = await writeReasonixSession(globalDir, sibling, { id: 'sib-1', name: reasonixFileName(11), messages: reasonixStory(sibling).slice(0, 4) });
  const found = await findReasonixSessions(repo, env);
  assert.deepEqual(found.map((s) => s.file), [inSub]);
  assert.ok(!found.some((s) => s.file === outside));
  // A project transcript with no .meta: the <workspace> text in the transcript names the folder.
  const projectDir = reasonixProjectSessionDir(repo, env);
  const story = reasonixStory(repo);
  const noMeta = await writeReasonixSession(projectDir, repo, { id: 'nm', name: reasonixFileName(12), messages: story.slice(0, 4), meta: false });
  assert.deepEqual(await reasonixSessionFile(noMeta, env), { cwd: repo });
  // A global transcript with no .meta and no workspace text has no folder.
  const bareGlobal = await writeReasonixSession(globalDir, repo, { id: 'bg', name: reasonixFileName(14), messages: [{ role: 'user', id: 'x', content: 'hi' }], meta: false });
  assert.deepEqual(await reasonixSessionFile(bareGlobal, env), {});
  // No .meta and no workspace text in a project folder: the slug folder's name is the best reading (a hyphen-free path).
  const clean = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rxslug')));
  try {
    const cleanRepo = path.join(clean, 'app');
    await mkdir(cleanRepo, { recursive: true });
    const cleanEnv = { ...env, HOME: clean };
    const bare = await writeReasonixSession(reasonixProjectSessionDir(cleanRepo, cleanEnv), cleanRepo, { id: 'bare', name: reasonixFileName(13), messages: [{ role: 'user', id: 'x', content: 'hi' }], meta: false });
    // The slug is lowercased on win32, so the folder-name fallback reads back with an upper-case drive and lower-case rest.
    assert.deepEqual(await reasonixSessionFile(bare, cleanEnv), { cwd: process.platform === 'win32' ? cleanRepo[0]!.toUpperCase() + cleanRepo.slice(1).toLowerCase() : cleanRepo });
  } finally {
    await rm(clean, { recursive: true, force: true });
  }
});

test('Reasonix fork and rewind: a forked branch is listed with its parent; a rewind version (superseded, no id) is hidden', async () => {
  const { env, repo } = await home('fork');
  const projectDir = reasonixProjectSessionDir(repo, env);
  const story = reasonixStory(repo);
  const parent = await writeReasonixSession(projectDir, repo, { id: 'branch-parent', name: reasonixFileName(16), messages: story.slice(0, 4) });
  // A fork: a new transcript with its own meta and parent_id, not superseded (save.go SaveSession with OriginalPath).
  const fork = await writeReasonixSession(projectDir, repo, { id: 'branch-fork', name: reasonixFileName(17), messages: story.slice(0, 5) });
  await writeFile(`${fork}.meta`, JSON.stringify({ id: 'branch-fork', parent_id: 'branch-parent', created_at: '2026-12-20T10:17:00Z', updated_at: '2026-12-20T10:18:00Z', scope: 'project', workspace_root: repo, model: REASONIX_MODEL }));
  // A rewind version: <timestamp>-version.jsonl whose meta has parent_id and superseded, and no id (versions.go SaveSupersededVersion).
  const version = await writeReasonixSession(projectDir, repo, { id: 'unused', name: reasonixFileName(18, 'version'), messages: story.slice(0, 3), meta: false });
  await writeFile(`${version}.meta`, JSON.stringify({ parent_id: 'branch-parent', superseded: true, created_at: '2026-12-20T10:18:00Z', scope: 'project', workspace_root: repo, model: REASONIX_MODEL, turns: 1, preview: 'x' }));
  const found = await findReasonixSessions(repo, env);
  assert.deepEqual(found.map((s) => s.file).sort(), [parent, fork].sort());
  // Passed directly, the version still reads (it is a whole session), and its id is the file stem.
  const direct = await pickSession([], version, repo, env);
  assert.equal(direct.agent, 'reasonix');
  assert.equal(direct.id, reasonixFileName(18, 'version').slice(0, -'.jsonl'.length));
  assert.equal((await readSession(direct, env)).prompts.length, 1);
});

test('Reasonix state root: [storage] state in the home\'s config.toml moves sessions; REASONIX_STATE_HOME wins; malformed TOML is ignored', async () => {
  const { env, h, repo } = await home('statecfg');
  const rxnHome = env.BATON_REASONIX_DIR!;
  await mkdir(rxnHome, { recursive: true });
  const moved = path.join(h, 'moved-state');
  const env2 = { ...env, HOME: h };
  // An inline table works too; a table is the usual form.
  await writeFile(path.join(rxnHome, 'config.toml'), 'config_version = 1\n\n[storage]\nstate = "~/moved-state"\n');
  assert.equal(await reasonixStateRootFor(env2, process.platform, h), moved);
  const file = await writeReasonixSession(reasonixProjectSessionDir(repo, { ...env2, REASONIX_STATE_HOME: moved }), repo, { id: 'moved', name: reasonixFileName(8), messages: reasonixStory(repo).slice(0, 4) });
  assert.deepEqual((await findReasonixSessions(repo, env2)).map((s) => s.file), [file]);
  assert.deepEqual(await reasonixSessionFile(file, env2), { id: 'moved', cwd: repo });
  // REASONIX_STATE_HOME outranks the config file.
  const env3 = { ...env2, REASONIX_STATE_HOME: path.join(h, 'env-state') };
  assert.equal(await reasonixStateRootFor(env3, process.platform, h), path.join(h, 'env-state'));
  assert.deepEqual(await findReasonixSessions(repo, env3), []);
  // Malformed config.toml: the [storage] table is ignored and the home is the state root.
  await writeFile(path.join(rxnHome, 'config.toml'), '[storage\nstate = "/x"\n');
  assert.equal(await reasonixStateRootFor(env2, process.platform, h), rxnHome);
  // An inline table, and a relative path (from the working folder, as Reasonix resolves it).
  await writeFile(path.join(rxnHome, 'config.toml'), 'storage = { state = "rel-state" }\n');
  assert.equal(await reasonixStateRootFor(env2, process.platform, h), path.resolve(h, 'rel-state'));
  // No config.toml: the home.
  await rm(path.join(rxnHome, 'config.toml'));
  assert.equal(await reasonixStateRootFor(env2, process.platform, h), rxnHome);
});

test('Reasonix brief: format reasonix, REASONIX.md loaded with AGENTS.md and CLAUDE.md, to-dos for todo_write; callingAgent reads REASONIX_AGENT_CHILD', () => {
  assert.equal(formatFor('reasonix'), 'reasonix');
  assert.equal(formatFor('Reasonix'), 'reasonix');
  assert.equal(formatFor('reasonix-cli'), 'reasonix');
  assert.equal(knownAgent('reasonix'), true);
  assert.equal(REASONIX_CONTEXT, 'REASONIX.md');
  assert.equal(REASONIX_FALLBACK, '.baton/handoff.md');
  assert.equal(callingAgent({ REASONIX_AGENT_CHILD: '1' }), 'reasonix');
  assert.equal(callingAgent({ REASONIX_AGENT_CHILD: '1', CLAUDECODE: '1' }), undefined);
  assert.equal(callingAgent({}), undefined);
  assert.match(briefNextStep('reasonix', {})!, /start a new Reasonix session \(reasonix\)/);
  assert.match(briefNextStep('reasonix', { REASONIX_AGENT_CHILD: '1' })!, /Reasonix reads it when a session starts/);
  const rec = parseReasonixSession(jsonl(reasonixStory('/w/app')), '/w/app');
  const brief = buildBrief(rec, { root: '/w/app', target: 'reasonix', prompts: true });
  const text = formatBrief(brief, 'reasonix', { from: 'ana/claude-code@laptop' });
  assert.match(text, /# Handoff from a Reasonix session, for Reasonix/);
  assert.match(text, /REASONIX\.md, AGENTS\.md, CLAUDE\.md and reasonix\.toml come first/);
  assert.match(text, /todo_write \(send the complete list each call/);
  assert.ok(text.startsWith(HANDOFF_MARK));
});

test('Reasonix resume: brief in REASONIX.md at the top (kept out of git); a REASONIX.md of the person\'s is left alone and the brief goes to .baton/handoff.md', async () => {
  const { repo } = await home('resume');
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const text = `${HANDOFF_MARK}\n\n# Handoff from a Codex session, for Reasonix\n\nBody.\n`;
  const r = await writeReasonixContext(repo, text);
  assert.equal(r.via, 'instructions');
  assert.equal(r.file, path.join(repo, 'REASONIX.md'));
  assert.equal(r.excluded, true);
  assert.equal(await readFile(path.join(repo, 'REASONIX.md'), 'utf8'), text);
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });
  assert.ok(!/REASONIX\.md/.test(status), status);
  // Baton's own file is replaced on the next resume.
  const again = await writeReasonixContext(repo, `${HANDOFF_MARK}\n\nSecond brief.\n`);
  assert.equal(again.via, 'instructions');
  assert.match(await readFile(path.join(repo, 'REASONIX.md'), 'utf8'), /Second brief\./);
  // The person's own REASONIX.md: left as it is; the brief goes to .baton/handoff.md.
  await writeFile(path.join(repo, 'REASONIX.md'), '# Our rules\n\nBe careful.\n');
  const fallback = await writeReasonixContext(repo, text);
  assert.equal(fallback.via, 'file');
  assert.equal(fallback.file, path.join(repo, '.baton', 'handoff.md'));
  assert.equal(await readFile(path.join(repo, 'REASONIX.md'), 'utf8'), '# Our rules\n\nBe careful.\n');
  // A tracked REASONIX.md is never overwritten.
  await rm(path.join(repo, '.baton'), { recursive: true, force: true });
  await writeFile(path.join(repo, 'REASONIX.md'), text);
  execFileSync('git', ['add', '-f', 'REASONIX.md'], { cwd: repo });
  const tracked = await writeReasonixContext(repo, `${HANDOFF_MARK}\n\nThird.\n`);
  assert.equal(tracked.via, 'file');
  // Case-insensitive disk: an existing reasonix.md counts as the person's.
  await rm(path.join(repo, '.baton'), { recursive: true, force: true });
  execFileSync('git', ['rm', '--cached', '-q', 'REASONIX.md'], { cwd: repo });
  await rm(path.join(repo, 'REASONIX.md'));
  await writeFile(path.join(repo, 'reasonix.md'), '# theirs\n');
  const lower = await writeReasonixContext(repo, text);
  assert.equal(lower.via, 'file');
  assert.equal(await readFile(path.join(repo, 'reasonix.md'), 'utf8'), '# theirs\n');
});

test('Reasonix mcp-config: the project\'s .mcp.json (Claude Code\'s file) by default, --global a [[plugins]] entry in the home\'s config.toml; other entries and comments kept', () => {
  const env = { HOME: '/Users/me' };
  const opts = { home: '/Users/me', env, exists: () => false };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  assert.equal(CLIENTS.includes('reasonix'), true);
  assert.equal(CLIENT_NAMES.reasonix, 'Reasonix');
  assert.equal(GLOBAL_CLIENTS.includes('reasonix'), true);
  assert.equal(configFile('reasonix', mac, opts), path.posix.join('/p', '.mcp.json'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true }), path.posix.join('/Users/me', '.reasonix', 'config.toml'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true, env: { REASONIX_HOME: '/rh' } }), path.posix.join('/rh', 'config.toml'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true, env: { REASONIX_HOME: 'rel/rh' } }), path.posix.join('/p', 'rel', 'rh', 'config.toml'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true, env: { REASONIX_HOME: '/rh', REASONIX_STATE_HOME: '/st' } }), path.posix.join('/rh', 'config.toml'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true, env: { REASONIX_HOME: '/rh', BATON_REASONIX_DIR: '/b' } }), path.posix.join('/b', 'config.toml'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true, env: { RXN: '/rh', REASONIX_HOME: '${RXN}/home' } }), path.posix.join('/rh', 'home', 'config.toml'));
  assert.equal(configFile('reasonix', mac, { ...opts, global: true, env: { REASONIX_HOME: '${RXN:-/fb}/home' } }), path.posix.join('/fb', 'home', 'config.toml'));
  assert.equal(configFile('reasonix', win, { home: 'C:\\Users\\u', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } }), path.win32.join('C:\\p', '.mcp.json'));
  assert.equal(configFile('reasonix', win, { home: 'C:\\Users\\u', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, global: true }), path.win32.join('C:\\Users\\u\\AppData\\Roaming', 'reasonix', 'config.toml'));
  assert.equal(configFile('reasonix', win, { home: 'C:\\Users\\u', env: {}, global: true }), path.win32.join('C:\\Users\\u', 'AppData', 'Roaming', 'reasonix', 'config.toml'));

  const input: ConnectInput = { mcp: '/mcp.js', agent: 'reasonix', node: 'node', nodeAbsolute: '/node', project: '/p', platform: 'darwin' };
  const entry = entryFor('reasonix', input);
  assert.deepEqual(entry, { command: 'node', args: ['/mcp.js', '--agent', 'reasonix'] });

  // [[plugins]] splicing: add to an empty file, then to a file with another plugin and comments; same; update; remove.
  const added = planReasonixConfig(null, entry);
  assert.equal(added.status, 'add');
  assert.equal(added.text, '[[plugins]]\nname = "baton"\ncommand = "node"\nargs = ["/mcp.js", "--agent", "reasonix"]\n');
  const other = '# my config\nconfig_version = 1\n\n[[plugins]]\nname = "example"\ncommand = "example-mcp"\nargs = ["--flag"]\n';
  const withBaton = planReasonixConfig(other, entry);
  assert.equal(withBaton.status, 'add');
  assert.ok(withBaton.text.startsWith(other));
  assert.ok(withBaton.text.endsWith('[[plugins]]\nname = "baton"\ncommand = "node"\nargs = ["/mcp.js", "--agent", "reasonix"]\n'));
  assert.equal(planReasonixConfig(withBaton.text, entry).status, 'same');
  const updated = planReasonixConfig(withBaton.text, { command: 'node', args: ['/new/mcp.js', '--agent', 'reasonix'] });
  assert.equal(updated.status, 'update');
  assert.match(updated.text, /# my config\nconfig_version = 1\n\n\[\[plugins\]\]\nname = "example"\ncommand = "example-mcp"\nargs = \["--flag"\]\n/);
  assert.match(updated.text, /name = "baton"\ncommand = "node"\nargs = \["\/new\/mcp\.js", "--agent", "reasonix"\]\n/);
  assert.equal(removeReasonixConfig(updated.text).status, 'remove');
  assert.equal(removeReasonixConfig(updated.text).text, other);
  assert.equal(removeReasonixConfig(other).status, 'absent');
  assert.throws(() => planReasonixConfig('plugins = [{ name = "baton", command = "node" }]\n', entry), /inline value/);
});

test('Reasonix mcp-config --write / --remove: project .mcp.json (JSON) and --global config.toml ([[plugins]])', async () => {
  const root = path.join(dir, 'connect');
  const project = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const env: Record<string, string> = { HOME: homeDir, USERPROFILE: homeDir, APPDATA: path.join(homeDir, 'AppData', 'Roaming') };
  const input: ConnectInput = { mcp: path.join(root, 'mcp.js'), agent: 'reasonix', node: 'node', nodeAbsolute: '/node/bin/node', project, platform: process.platform };
  const run = (action: 'write' | 'remove', extra: { global?: boolean } = {}) => {
    let out = '';
    return runConnect({
      action,
      client: 'reasonix',
      yes: true,
      global: extra.global ?? false,
      input,
      home: homeDir,
      env,
      confirm: null,
      out: (t) => { out += t; },
      claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) },
      self: 'baton',
      configFile: path.join(homeDir, '.baton', 'config.json'),
    }).then((code) => ({ code, out }));
  };
  // Project: .mcp.json under "mcpServers", the entry { command, args }; the user's fields on the entry kept.
  const projFile = path.join(project, '.mcp.json');
  await writeFile(projFile, JSON.stringify({ mcpServers: { other: { command: 'other', args: [] }, baton: { command: 'node', args: ['/old.js'], alwaysLoad: true, auto_start: true } } }, null, 2));
  const w = await run('write');
  assert.equal(w.code, 0, w.out);
  const parsed = JSON.parse(await readFile(projFile, 'utf8'));
  assert.deepEqual(parsed.mcpServers.other, { command: 'other', args: [] });
  assert.deepEqual(parsed.mcpServers.baton, { ...entryFor('reasonix', input), alwaysLoad: true, auto_start: true });
  assert.match(w.out, /reasonix mcp enable baton/);
  assert.match(w.out, /does not render MCP Apps views/);
  const same = await run('write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  const rm = await run('remove');
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(JSON.parse(await readFile(projFile, 'utf8')), { mcpServers: { other: { command: 'other', args: [] } } });

  // --global: the home's config.toml, a [[plugins]] entry named baton; the project's .mcp.json untouched.
  const cfg = process.platform === 'win32' ? path.join(env.APPDATA!, 'reasonix', 'config.toml') : path.join(homeDir, '.reasonix', 'config.toml');
  await mkdir(path.dirname(cfg), { recursive: true });
  const before = 'config_version = 1\n# keep me\n\n[[plugins]]\nname = "example"\ncommand = "example-mcp"\nargs = []\n';
  await writeFile(cfg, before);
  const gw = await run('write', { global: true });
  assert.equal(gw.code, 0, gw.out);
  const text = await readFile(cfg, 'utf8');
  assert.ok(text.startsWith(before));
  assert.match(text, /\[\[plugins\]\]\nname = "baton"\ncommand = "node"\nargs = \["[^"]*mcp\.js", "--agent", "reasonix"\]\n$/);
  assert.match(gw.out, /starts by default/);
  const gsame = await run('write', { global: true });
  assert.equal(gsame.code, 0, gsame.out);
  assert.match(gsame.out, /nothing to change/);
  const grm = await run('remove', { global: true });
  assert.equal(grm.code, 0, grm.out);
  assert.equal(await readFile(cfg, 'utf8'), before);
});

test('Reasonix mcp-config --global: an existing baton plugin keeps its own keys and sub-tables; a [plugins] table or broken TOML is refused', () => {
  const entry = { command: 'node', args: ['/mcp.js', '--agent', 'reasonix'] };
  // The person's own keys (auto_start, env, load) and sub-table on the baton entry survive an update...
  const existing = '# mine\n[[plugins]]\nname = "baton"\ncommand = "node"\nargs = ["/old.js"]\nauto_start = true\nenv = { FOO = "bar" }\nload = "always"\n[plugins.tool_timeout_seconds]\nlist = 5\n\n[[plugins]]\nname = "other"\ncommand = "o"\n';
  const updated = planReasonixConfig(existing, entry);
  assert.equal(updated.status, 'update');
  assert.equal(updated.text, '# mine\n[[plugins]]\nname = "baton"\ncommand = "node"\nargs = ["/mcp.js", "--agent", "reasonix"]\nauto_start = true\nenv = { FOO = "bar" }\nload = "always"\n[plugins.tool_timeout_seconds]\nlist = 5\n\n[[plugins]]\nname = "other"\ncommand = "o"\n');
  // ...and a baton entry with its own keys already carrying this server is left as it is.
  assert.equal(planReasonixConfig(updated.text, entry).status, 'same');
  // Removing it takes its sub-table with it and leaves the comment and the other plugin.
  assert.equal(removeReasonixConfig(updated.text).text, '# mine\n\n[[plugins]]\nname = "other"\ncommand = "o"\n');
  // A [plugins] table is not the [[plugins]] list Reasonix reads: appending to it would make the file invalid TOML.
  assert.throws(() => planReasonixConfig('[plugins]\nname = "x"\n', entry), /plugins is a table/);
  // Broken TOML is refused, never rewritten.
  assert.throws(() => planReasonixConfig('[[plugins]]\nname = "x"\nargs = ["a"\n', entry), /not valid TOML/);
  assert.throws(() => planReasonixConfig('[[plugins]]\nname = "x"\nname = "y"\n', entry), /defined twice/);
  // A baton entry written with single-quoted strings and a one-line array matches too.
  const single = '[[plugins]]\nname = \'baton\'\ncommand = \'node\'\nargs = [\'/mcp.js\', \'--agent\', \'reasonix\']\n';
  assert.equal(planReasonixConfig(single, entry).status, 'same');
});
