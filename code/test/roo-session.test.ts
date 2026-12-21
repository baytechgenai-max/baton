import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, ROO_FALLBACK, ROO_RULES, buildBrief, formatBrief, formatFor, knownAgent, parseBrief } from '../src/brief.js';
import { briefNextStep, callingAgent, renderHandoff, writeOpenCodeInstructions, writeRooRules } from '../src/handoff.js';
import { kiloStores, parseRooSession, rooStores, rooTaskFile, rooTodos } from '../src/roo-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { openCodeV1Sql, openCodeV1Story, sqliteWriter, writeOpenCodeDb, writeOpenCodeStorage } from './opencode-fixtures.js';
import { clineApi } from './cline-fixtures.js';
import { ROO_BASE, ROO_CHILD_ID, ROO_TASK_ID, rooApi, rooChildApi, rooEditedTodos, rooUi, rooXmlApi, writeRooTask } from './roo-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Roo Code tasks, Kilo Code's earlier extension's tasks and Kilo Code 7's sessions in a brief, and the briefs
 * written where each reads its rules: the plan from `update_todo_list`, files from the edit tools once their
 * results show they applied, commands with the exit codes Roo writes in a result, open `ask_followup_question`
 * calls, finding a folder's tasks under BATON_ROO_DIR / BATON_KILO_DIR, a delegated task read with its parent,
 * `.roo/rules/baton-handoff.md` written beside a repository's own rules (and in AGENTS.local.md when a new
 * rules folder would hide its `.roorules`), Kilo 7 (an OpenCode fork) read from its own data folder. Every path
 * here is under a temp folder.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-roo-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Roo storage is `<home>/roo` and Kilo's `<home>/kilo` (BATON_ROO_DIR, BATON_KILO_DIR), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; roo: string; kilo: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, roo: path.join(h, 'roo'), kilo: path.join(h, 'kilo'), repo };
}

function assertStory(rec: SessionRecord, repo: string, agent: 'roo' | 'kilo' = 'roo'): void {
  assert.equal(rec.agent, agent);
  assert.equal(rec.id, ROO_TASK_ID);
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make the port configurable with PORT and keep the tests green.', 'Also read PORT from the environment.']);
  // The last to-do list that ran: [x] done, [-] in progress, [ ] to do.
  assert.deepEqual(rec.plan, [
    { step: 'Read PORT in src/server.js', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document PORT in the README', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'the Roo Code to-do list (update_todo_list)');
  // Applied edits only: the rejected README diff and the skipped search_replace changed nothing; operation "created" and an empty old_string are new files.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/server.js', 'edited'],
      ['src/config.js', 'created'],
      ['docs/port.md', 'created'],
      ['docs/notes.md', 'created'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false },
    { command: 'npm run e2e', failed: false, unrecorded: true }, // `Exit code: <undefined, notify user>`
    { command: 'node src/server.js', failed: false, unrecorded: true }, // still running in the terminal
    { command: 'sleep 30', failed: true }, // killed by a signal: no exit code
    // `rm -rf dist` was refused and `npm run build` had no such folder: neither ran
    { command: 'npm run package', failed: false, unrecorded: true }, // the task stopped while it ran: no result
  ]);
  // The first question was answered and the second set aside by the agent going on; the last one waits.
  assert.deepEqual(rec.questions, ['Should the README mention PORT as well?']);
  assert.equal(rec.toolCalls, 20);
}

test('a Roo Code task: prompts, the to-do list, edits, every way a command ends, open questions; reasoning, file bodies and outputs never read', async () => {
  const { env, roo, repo } = await home('story');
  const file = await writeRooTask(roo, ROO_TASK_ID, rooApi(repo), rooUi());
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['roo', ROO_TASK_ID, file, repo]]);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo);
  assert.equal(rec.start, ROO_BASE);
  assert.equal(rec.end, ROO_BASE + 41 * 60_000);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  assert.equal(brief.agent, 'roo');
  for (const format of ['codex', 'roo', 'claude-code'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/roo@m1' }));
  // Without the UI file: the task from the API file, no later message of the person's, the same record otherwise.
  const bare = parseRooSession(JSON.stringify(rooApi(repo)), repo);
  bare.id = ROO_TASK_ID;
  assert.deepEqual(bare.prompts, ['Make the port configurable with PORT and keep the tests green.']);
  assert.equal(bare.commands.length, 6);
  assert.equal(bare.toolCalls, 20);
  // In memory, through parseSession: the API file's text.
  assert.equal(parseSession('roo', JSON.stringify(rooApi(repo)), repo).agent, 'roo');
  assert.equal(parseSession('kilo', JSON.stringify(rooApi(repo)), repo).agent, 'kilo');
});

test('a to-do list the person edited is the list; a declined or failed update is not; a truncated file is an empty record', () => {
  const cwd = path.join(dir, 'todo');
  const api = rooApi(cwd);
  // t5's result carries the person's edits (core/tools/UpdateTodoListTool.ts).
  (api[10] as { content: { content: string }[] }).content[0]!.content = rooEditedTodos();
  assert.deepEqual(parseRooSession(JSON.stringify(api), cwd).plan, [
    { step: 'Read PORT in src/server.js', status: 'completed' },
    { step: 'Update the server tests', status: 'completed' },
    { step: 'Document PORT in the README (edited)', status: 'in_progress' },
  ]);
  (api[10] as { content: { content: string }[] }).content[0]!.content = 'User declined to update the todoList.';
  assert.deepEqual(parseRooSession(JSON.stringify(api), cwd).plan.map((s) => s.status), ['pending', 'pending', 'pending'], 'the first list stands');
  assert.deepEqual(parseRooSession('{not json').plan, []);
  assert.deepEqual(rooTodos('[X] a\n- [-]  b\n[~] c\nnot an item\n* [x] d'), [
    { step: 'a', status: 'completed' },
    { step: 'b', status: 'in_progress' },
    { step: 'c', status: 'in_progress' },
  ]);
});

test('the older XML era: calls in the assistant\'s text, results headed [tool ...] Result:, a multi-file apply_diff where one file was not approved', () => {
  const cwd = path.join(dir, 'xml');
  const rec = parseRooSession(JSON.stringify(rooXmlApi(cwd)));
  assert.equal(rec.cwd, cwd);
  assert.deepEqual(rec.prompts, ['Fix the parser']);
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(cwd, f), c]),
    [
      ['src/a.ts', 'edited'],
      ['src/new.ts', 'created'],
    ],
    'src/b.ts was not approved',
  );
  assert.deepEqual(rec.commands, [{ command: 'npm test', failed: true, exit: 2 }]);
  noLeaks(JSON.stringify(rec));
});

test('a task Roo delegated (new_task) is read with its parent, not listed; its to-do list and first message are not the task\'s', async () => {
  const { env, roo, repo } = await home('child');
  await writeRooTask(roo, ROO_TASK_ID, rooApi(repo), rooUi(), { workspace: repo });
  await writeRooTask(roo, ROO_CHILD_ID, rooChildApi(repo), undefined, { workspace: repo, parentTaskId: ROO_TASK_ID });
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => s.id), [ROO_TASK_ID]);
  const rec = await readSession(sessions[0]!, env);
  assert.deepEqual(
    [...rec.files].map(([f]) => rel(repo, f)),
    ['src/server.js', 'src/config.js', 'docs/port.md', 'docs/notes.md', 'docs/child.md'],
  );
  assert.deepEqual(rec.commands.at(-1), { command: 'npm run docs', failed: false });
  assert.equal(rec.toolCalls, 23);
  assert.equal(rec.plan[0]!.step, 'Read PORT in src/server.js');
  assert.equal(rec.prompts.length, 2);
  assert.deepEqual(rec.questions, ['Should the README mention PORT as well?']);
  noLeaks(JSON.stringify(rec));
  // A task given by path reads its children from the storage's history.
  const byPath = await pickSession([], path.join(roo, 'tasks', ROO_TASK_ID, 'api_conversation_history.json'), repo);
  assert.equal((await readSession(byPath, env)).toolCalls, 23);
});

test('finding Roo Code tasks under BATON_ROO_DIR by the folder they record: history_item.json or the first message; newest first; by name, path or id; Cline\'s tasks are not Roo\'s', async () => {
  const { env, roo, repo } = await home('find');
  const elsewhere = path.join(dir, 'elsewhere');
  const inner = path.join(repo, 'pkg');
  const named = await writeRooTask(roo, 'aaaa1111-0000-0000-0000-000000000001', [{ role: 'user', content: 'no environment details' }], undefined, { workspace: repo });
  const first = await writeRooTask(roo, 'aaaa2222-0000-0000-0000-000000000002', rooApi(repo), rooUi());
  await writeRooTask(roo, 'aaaa3333-0000-0000-0000-000000000003', rooApi(elsewhere), rooUi());
  const deep = await writeRooTask(roo, 'aaaa4444-0000-0000-0000-000000000004', rooApi(inner));
  await utimes(named, new Date('2026-12-19T00:00:00Z'), new Date('2026-12-19T00:00:00Z'));
  await utimes(deep, new Date('2026-12-19T12:00:00Z'), new Date('2026-12-19T12:00:00Z'));
  const sessions = await findSessions(repo, env);
  assert.deepEqual(
    sessions.map((s) => [s.agent, s.id.slice(0, 8)]),
    [
      ['roo', 'aaaa2222'],
      ['roo', 'aaaa4444'],
      ['roo', 'aaaa1111'],
    ],
  );
  assert.equal(sessions[0]!.file, first);
  assert.equal((await pickSession(sessions, 'roo', repo)).id.slice(0, 8), 'aaaa2222');
  assert.equal((await pickSession(sessions, 'aaaa4444', repo)).id.slice(0, 8), 'aaaa4444');
  // By path: either file of the task, named by its folder; the UI file reads the whole task too.
  const byApi = await pickSession(sessions, first, repo);
  assert.deepEqual([byApi.agent, byApi.id.slice(0, 8), byApi.cwd], ['roo', 'aaaa2222', repo]);
  const byUi = await pickSession(sessions, path.join(path.dirname(first), 'ui_messages.json'), repo);
  assert.deepEqual([byUi.agent, byUi.id.slice(0, 8)], ['roo', 'aaaa2222']);
  assert.equal((await readSession(byUi, env)).prompts.length, 2);

  // A Cline task is not Roo's: its file name is the same, its first message has no `ts`; and a Roo copy elsewhere is told by its first message.
  const cline = path.join(dir, 'cline-copy', 'api_conversation_history.json');
  await mkdir(path.dirname(cline), { recursive: true });
  await writeFile(cline, JSON.stringify(clineApi(repo)));
  assert.equal(await rooTaskFile(cline), null);
  assert.equal((await pickSession([], cline, repo)).agent, 'cline');
  const copy = path.join(dir, 'roo-copy', 'api_conversation_history.json');
  await mkdir(path.dirname(copy), { recursive: true });
  await writeFile(copy, JSON.stringify(rooApi(repo)));
  assert.equal((await rooTaskFile(copy))?.family, 'roo');
  assert.equal((await pickSession([], copy, repo)).agent, 'roo');

  // Where Roo Code keeps tasks: VS Code and its forks' globalStorage for each id Roo has used, and its CLI's ~/.vscode-mock/global-storage; BATON_ROO_DIR replaces them all.
  const at = (...p: string[]) => path.resolve(...p);
  const ids = ['rooveterinaryinc.roo-cline', 'rooveterinaryinc.roo-code', 'rooveterinaryinc.roo-code-nightly', 'roovscode.roo-cline', 'roovscode.roo-code'];
  assert.deepEqual(rooStores({ BATON_ROO_DIR: roo }), [roo]);
  assert.deepEqual(rooStores({ HOME: '/h' }, 'darwin'), [
    ...['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'].flatMap((p) => ids.map((id) => at('/h/Library/Application Support', p, 'User/globalStorage', id))),
    at('/h/.vscode-mock/global-storage'),
  ]);
  assert.equal(rooStores({ HOME: '/h', XDG_CONFIG_HOME: '/x' }, 'linux')[0], at('/x/Code/User/globalStorage/rooveterinaryinc.roo-cline'));
  assert.equal(rooStores({ HOME: '/h', APPDATA: '/a' }, 'win32')[0], at('/a/Code/User/globalStorage/rooveterinaryinc.roo-cline'));
  assert.deepEqual(kiloStores({ HOME: '/h' }, 'darwin').slice(0, 2), [at('/h/Library/Application Support/Code/User/globalStorage/kilocode.kilo-code'), at('/h/Library/Application Support/Code - Insiders/User/globalStorage/kilocode.kilo-code')]);
  assert.deepEqual(kiloStores({ BATON_KILO_DIR: '/k' }), [at('/k')]);

  const none = await findSessions(path.join(dir, 'nobody'), env);
  await assert.rejects(pickSession(none, 'roo', 'nobody'), /No Roo Code session found for nobody\. .*Roo Code and Kilo Code ones .*BATON_ROO_DIR/);
});

test('Kilo Code\'s earlier extension (a Roo Code fork) keeps tasks the same way in kilocode.kilo-code: listed as Kilo Code, read like a Roo task', async () => {
  const { env, kilo, repo } = await home('kilo-old');
  const file = await writeRooTask(kilo, ROO_TASK_ID, rooApi(repo), rooUi());
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file]), [['kilo', ROO_TASK_ID, file]]);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo, 'kilo');
  const brief = buildBrief(rec, { root: repo, target: 'kilo', prompts: true });
  const md = formatBrief(brief, 'kilo', { from: 'ana/kilo@m1' });
  assert.match(md, /Kilo Code session `0194a3c2`/);
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Kilo Code/);
  noLeaks(md);
  // A copy under a folder named for the extension is told by that.
  const kept = path.join(dir, 'x', 'User', 'globalStorage', 'kilocode.kilo-code', 'tasks', 'one', 'api_conversation_history.json');
  await mkdir(path.dirname(kept), { recursive: true });
  await writeFile(kept, JSON.stringify(rooApi(repo)));
  assert.equal((await rooTaskFile(kept))?.family, 'kilo');
});

/** The 1.x OpenCode story with the shell metadata block named as Kilo 7 writes it. */
const kiloStory = (repo: string) => JSON.parse(JSON.stringify(openCodeV1Story(repo)).replaceAll('<bash_metadata>', '<shell_metadata>').replaceAll('</bash_metadata>', '</shell_metadata>')) as ReturnType<typeof openCodeV1Story>;

test('Kilo Code 7 (a fork of OpenCode: its own data folder, <shell_metadata>): found by folder, read as OpenCode\'s sessions are, labelled Kilo Code', async () => {
  const { env, kilo, repo } = await home('kilo7-json');
  const [main] = await writeOpenCodeStorage(kilo, kiloStory(repo));
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['kilo', 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc', main, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.agent, 'kilo');
  assert.equal(rec.planTool, 'todowrite');
  // The aborted run is not the agent's, the timed-out one failed: the block is `<shell_metadata>`, not `<bash_metadata>`.
  assert.deepEqual(rec.commands.map((c) => [c.command.slice(0, 14), c.failed, c.exit, c.unrecorded]).slice(5), [
    ['npm run slow', true, undefined, undefined],
    ['npm run e2e', false, undefined, true],
  ]);
  assert.equal(rec.commands.some((c) => c.command === 'npm run watch'), false);
  assert.deepEqual(rec.questions, ['Should PORT=0 pick a free port?', 'Do you want the old --port flag kept as a fallback?']);
  const brief = buildBrief(rec, { root: repo, target: 'kilo', prompts: true });
  assert.equal(brief.agent, 'kilo');
  const md = formatBrief(brief, 'kilo', { from: 'ana/kilo@m1' });
  assert.match(md, /^<!-- baton-handoff: .*-->\n\n# Handoff from a Kilo Code session, for Kilo Code\n/);
  assert.match(md, /## To-dos\n\nRecreate them with todowrite and keep working from the one in progress:\n\n- \[x\] Read PORT/);
  assert.match(md, /the user and this repository's own instructions and kilo\.json come first\./);
  noLeaks(md);
  // OpenCode's own folder is not Kilo's: OpenCode finds nothing here.
  assert.deepEqual((await findSessions(repo, env)).filter((s) => s.agent === 'opencode'), []);
  // The brief survives the artifact round trip.
  const back = parseBrief(renderHandoff({ name: 'handoff/main', note: '', captured: { state: { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: '', commits: 0, tree: 'b'.repeat(40), files: [], skipped: [] }, commitsPatch: '', workPatch: '' }, brief }));
  assert.deepEqual(back, brief);
});

const noWriter = sqliteWriter() ? false : 'neither node:sqlite (Node 22.13+) nor the sqlite3 command is here to write the fixture database';

test('Kilo Code 7\'s kilo.db (and kilo-<channel>.db, and $KILO_DB): found and read through the same SQLite readers; no OpenCode database is mistaken for it', { skip: noWriter }, async () => {
  const { env, kilo, repo } = await home('kilo7-db');
  const db = await writeOpenCodeDb(kilo, openCodeV1Sql(kiloStory(repo)), 'kilo.db');
  assert.ok(db);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file]), [['kilo', 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc', db]]);
  assert.equal((await readSession(found[0]!, env)).commands.length, 7);
  // Another channel's database and one named by $KILO_DB are read too; an opencode.db in the same folder is not Kilo's.
  await writeOpenCodeDb(kilo, openCodeV1Sql(kiloStory(path.join(dir, 'elsewhere'))), 'opencode.db');
  const other = await home('kilo7-db2');
  const beta = await writeOpenCodeDb(other.kilo, openCodeV1Sql(kiloStory(other.repo)), 'kilo-beta.db');
  assert.deepEqual((await findSessions(other.repo, other.env)).map((s) => [s.agent, s.file]), [['kilo', beta]]);
  const named = await home('kilo7-db3');
  const custom = await writeOpenCodeDb(named.kilo, openCodeV1Sql(kiloStory(named.repo)), 'mine.sqlite');
  assert.deepEqual((await findSessions(named.repo, { ...named.env, KILO_DB: 'mine.sqlite' })).map((s) => [s.agent, s.file]), [['kilo', custom]]);
});

test('the briefs for Roo Code and Kilo Code: names, formats, the calling agent, what to do next', () => {
  const root = path.join(dir, 'fmt');
  const rec = parseRooSession(JSON.stringify(rooApi(root)), root, JSON.stringify(rooUi()));
  rec.id = ROO_TASK_ID;
  const brief = buildBrief(rec, { root, target: 'roo', prompts: true });
  assert.equal(brief.plan_tool, 'the Roo Code to-do list (update_todo_list)');
  const md = formatBrief(brief, 'roo', { from: 'ana/roo@m1', note: 'Over to you.' });
  assert.equal(md.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  assert.match(md, /# Handoff from a Roo Code session, for Roo Code\n/);
  assert.match(md, /Picked up from ana\/roo@m1, Roo Code session `0194a3c2`/);
  assert.match(md, /the user and this repository's own rules and AGENTS\.md come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRoo Code's own to-do list\. Put it in `update_todo_list` \(\[ \] to do, \[-\] in progress, \[x\] done\)[^\n]*:\n\n- \[x\] Read PORT in src\/server\.js\n- \[-\] Update the server tests\n- \[ \] Document PORT in the README/);
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Roo Code/);
  noLeaks(md);
  // Another agent's session handed to Roo Code or Kilo Code.
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'roo' });
  assert.match(formatBrief(other, 'roo', { from: 'ana/claude-code@m1' }), /# Handoff from a Claude Code session, for Roo Code\n/);
  assert.match(formatBrief(other, 'kilo', { from: 'ana/claude-code@m1' }), /# Handoff from a Claude Code session, for Kilo Code\n/);
  for (const [name, format] of [['roo', 'roo'], ['Roo Code', 'roo'], ['roo-code', 'roo'], ['kilo', 'kilo'], ['Kilo Code', 'kilo'], ['kilocode', 'kilo'], ['opencode', 'opencode'], ['cline', 'cline'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  // Roo puts ROO_ACTIVE=true in its terminals; Kilo 7 sets KILO=1 and, as OpenCode does, OPENCODE=1: that is Kilo, not OpenCode.
  assert.equal(callingAgent({ ROO_ACTIVE: 'true' }), 'roo');
  assert.equal(callingAgent({ KILO: '1', OPENCODE: '1' }), 'kilo');
  assert.equal(callingAgent({ OPENCODE: '1' }), 'opencode');
  assert.equal(callingAgent({ ROO_ACTIVE: 'true', CLAUDECODE: '1' }), undefined);
  assert.match(briefNextStep('roo', {}) ?? '', /^Next: open this folder in Roo Code /);
  assert.match(briefNextStep('roo', { ROO_ACTIVE: 'true' }) ?? '', /^The brief is in Roo Code's rules now/);
  assert.match(briefNextStep('kilo', {}) ?? '', /^Next: open this folder in Kilo Code /);
  assert.match(briefNextStep('kilo', { KILO: '1', OPENCODE: '1' }) ?? '', /^The brief is in Kilo Code's instructions now: AGENTS\.md is read again/);
});

function gitRepo(name: string): string {
  const repo = path.join(dir, name);
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  return repo;
}

function commit(repo: string, ...files: string[]): void {
  execFileSync('git', ['add', ...files], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'own files'], { cwd: repo });
}

const status = (repo: string) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });
const excluded = async (repo: string, line: string) => (await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === `/${line}`).length;

test('the brief where Roo Code reads it: .roo/rules/baton-handoff.md beside the repository\'s own rules and AGENTS.md; AGENTS.local.md when a rules folder would hide its .roorules; kept out of git; never over the repository\'s own files', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string, name = ROO_RULES) => path.join(repo, ...name.split('/'));
  const env = { HOME: path.join(dir, 'roo-home') };
  // No rules of its own: the folder is made, the file is rewritten by a second resume.
  const a = gitRepo('ro-a');
  const first = await writeRooRules(a, text, env);
  assert.deepEqual([first.file, first.excluded, first.fallback, first.beside], [target(a), true, false, []]);
  await writeRooRules(a, text.replace('# Handoff', '# Handoff 2'), env);
  assert.match(await readFile(target(a), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, ROO_RULES), 1);
  assert.equal(status(a), '');

  // The repository's own .roo/rules and AGENTS.md: untouched, read together.
  const b = gitRepo('ro-b');
  await mkdir(path.join(b, '.roo', 'rules'), { recursive: true });
  await writeFile(path.join(b, '.roo', 'rules', '01-style.md'), '# Tabs\n');
  await writeFile(path.join(b, '.roorules'), 'Older rules, already unread beside .roo/rules.\n');
  await writeFile(path.join(b, 'AGENTS.md'), '# Agents\n');
  commit(b, '.roo', '.roorules', 'AGENTS.md');
  const second = await writeRooRules(b, text, env);
  assert.deepEqual([second.file, second.fallback, second.beside], [target(b), false, ['.roo/rules/', 'AGENTS.md']]);
  assert.equal(await readFile(path.join(b, '.roo', 'rules', '01-style.md'), 'utf8'), '# Tabs\n');
  assert.equal(status(b), '', 'the brief is not a change git sees');

  // A .roorules file and no .roo/rules/ of its own: a file in .roo/rules/ would take its place, so the brief goes to AGENTS.local.md (Roo reads it with AGENTS.md).
  const c = gitRepo('ro-c');
  await writeFile(path.join(c, '.roorules'), 'Always be terse.\n');
  await writeFile(path.join(c, 'AGENTS.md'), '# Agents\n');
  commit(c, '.roorules', 'AGENTS.md');
  const third = await writeRooRules(c, text, env);
  assert.deepEqual([third.file, third.fallback, third.excluded, third.beside], [target(c, ROO_FALLBACK), true, true, ['.roorules', 'AGENTS.md']]);
  assert.equal(await readFile(path.join(c, '.roorules'), 'utf8'), 'Always be terse.\n');
  assert.equal(await excluded(c, ROO_FALLBACK), 1);
  assert.equal(status(c), '');
  await assert.rejects(readFile(target(c), 'utf8'), /ENOENT/, 'nothing in .roo/rules/');
  // The same with a .clinerules FILE; a .clinerules folder (which Roo does not read as a legacy file) is no reason to move.
  const d = gitRepo('ro-d');
  await writeFile(path.join(d, '.clinerules'), 'Be kind.\n');
  assert.equal((await writeRooRules(d, text, env)).fallback, true);
  const e = gitRepo('ro-e');
  await mkdir(path.join(e, '.clinerules'));
  await writeFile(path.join(e, '.clinerules', 'a.md'), 'x\n');
  assert.equal((await writeRooRules(e, text, env)).fallback, false);
  // Rules in the home folder's ~/.roo/rules already hide a legacy file: no reason to move either.
  const h = path.join(dir, 'roo-home-rules');
  await mkdir(path.join(h, '.roo', 'rules'), { recursive: true });
  await writeFile(path.join(h, '.roo', 'rules', 'mine.md'), 'x\n');
  const f = gitRepo('ro-f');
  await writeFile(path.join(f, '.roorules'), 'Be kind.\n');
  assert.equal((await writeRooRules(f, text, { HOME: h })).fallback, false);

  // A brief Baton wrote into AGENTS.md for another agent is not the repository's own rule.
  const g = gitRepo('ro-g');
  await writeFile(path.join(g, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeRooRules(g, text, env)).beside, []);

  // A tracked file of the chosen name, or one Baton did not write: left alone, and said so.
  const i = gitRepo('ro-i');
  await mkdir(path.dirname(target(i)), { recursive: true });
  await writeFile(target(i), '# Theirs\n');
  await assert.rejects(writeRooRules(i, text, env), /Baton did not write it; Baton does not overwrite it/);
  commit(i, ROO_RULES);
  await assert.rejects(writeRooRules(i, text, env), /is tracked by git in this repository; Baton does not overwrite it/);
  assert.equal(await readFile(target(i), 'utf8'), '# Theirs\n');
  // Their own AGENTS.local.md, with a .roorules that needs it: not overwritten, and the reason is the .roorules.
  const j = gitRepo('ro-j');
  await writeFile(path.join(j, '.roorules'), 'Rules.\n');
  await writeFile(path.join(j, 'AGENTS.local.md'), 'Mine.\n');
  await assert.rejects(writeRooRules(j, text, env), /AGENTS\.local\.md is already here and Baton did not write it; Baton does not overwrite it, and putting the brief in \.roo\/rules\/baton-handoff\.md would make Roo Code stop reading this repository's \.roorules/);
  assert.equal(await readFile(path.join(j, 'AGENTS.local.md'), 'utf8'), 'Mine.\n');
});

test('the brief where Kilo Code 7 reads it: AGENTS.md, or BATON-HANDOFF.md named in kilo.json "instructions" beside the repository\'s own AGENTS.md / CLAUDE.md; kept out of git', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const a = gitRepo('ki-a');
  const first = await writeOpenCodeInstructions(a, text, 'kilo');
  assert.deepEqual([first.file, first.via, first.excluded], [path.join(a, 'AGENTS.md'), 'AGENTS.md', true]);
  assert.equal(status(a), '');
  // The repository's own CLAUDE.md (a new AGENTS.md would be read in its place): the brief is BATON-HANDOFF.md, named in a new kilo.json.
  const b = gitRepo('ki-b');
  await writeFile(path.join(b, 'CLAUDE.md'), '# Claude rules\n');
  commit(b, 'CLAUDE.md');
  const second = await writeOpenCodeInstructions(b, text, 'kilo');
  assert.deepEqual([path.basename(second.file), second.via, second.beside], ['BATON-HANDOFF.md', 'instructions', 'CLAUDE.md']);
  const config = JSON.parse(await readFile(path.join(b, 'kilo.json'), 'utf8')) as { $schema: string; instructions: string[] };
  assert.deepEqual(config, { $schema: 'https://app.kilo.ai/config.json', instructions: ['BATON-HANDOFF.md'] });
  assert.equal(await readFile(path.join(b, 'CLAUDE.md'), 'utf8'), '# Claude rules\n');
  assert.equal(status(b), '');
  assert.equal(await excluded(b, 'kilo.json'), 1);
  // A tracked kilo.json is not edited: the next place (.kilo/kilo.json) is made; the repository's own opencode.json is not Kilo's to change.
  const c = gitRepo('ki-c');
  await writeFile(path.join(c, 'CLAUDE.md'), '# Claude rules\n');
  await writeFile(path.join(c, 'kilo.json'), '{ "instructions": ["docs/rules.md"] }\n');
  commit(c, 'CLAUDE.md', 'kilo.json');
  const third = await writeOpenCodeInstructions(c, text, 'kilo');
  assert.equal(third.config, path.join(c, '.kilo', 'kilo.json'));
  assert.equal(await readFile(path.join(c, 'kilo.json'), 'utf8'), '{ "instructions": ["docs/rules.md"] }\n');
  assert.equal(status(c), '');
  // OpenCode's version of the same call is unchanged: opencode.json.
  const d = gitRepo('ki-d');
  await writeFile(path.join(d, 'CLAUDE.md'), '# Claude rules\n');
  assert.equal((await writeOpenCodeInstructions(d, text)).config, path.join(d, 'opencode.json'));
});
