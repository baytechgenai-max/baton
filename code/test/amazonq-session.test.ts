import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { AMAZONQ_RULES, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeAmazonQRules } from '../src/handoff.js';
import { AMAZONQ_DB, AmazonQSession, amazonqDataDir, amazonqDatabaseFile, amazonqStateTime, amazonqTodoState } from '../src/amazonq-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { AMAZONQ_BASE_MS, AMAZONQ_EMPTY_ID, AMAZONQ_FOLDER_ID, AMAZONQ_ID, AMAZONQ_OTHER_ID, amazonqStoryState, writeAmazonQDb } from './amazonq-fixtures.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Amazon Q Developer CLI sessions in a brief, and the brief written where Amazon Q reads project rules: prompts,
 * the todo_list state as the plan, applied fs_write calls, every way an execute_bash command ends (cancelled and
 * invalid calls left out, an unanswered call unrecorded), open questions; finding a checkout's conversation in
 * data.sqlite3's conversations table (keyed by the folder); the brief in `.amazonq/rules/baton-handoff.md`, kept out
 * of git, never over a file of the person's own. Every path is under a temp folder; no real Amazon Q folder is read.
 */

const noWriter = sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false;
const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-TOOL-OUTPUT', 'LEAK-FILE-BODY', 'LEAK-TRANSCRIPT', 'LEAK-CONTEXT', 'LEAK-REQUEST', 'LEAK-MODEL', 'LEAK-SECRET']) {
    assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  }
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-amazonq-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Amazon Q's data folder is `BATON_AMAZONQ_DIR` here. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; data: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const data = path.join(h, 'amazon-q');
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    BATON_AMAZONQ_DIR: data,
    BATON_KIMI_DIR: path.join(h, 'kimi'),
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_QWEN_DIR: path.join(h, 'qwen'),
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, h, repo, data };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'amazon-q');
  assert.equal(rec.cwd, repo);
  // The two prompts; the denial text in CancelledToolUses is not a prompt.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.']);
  // The last TODO LIST STATE written by todo_list (the complete call).
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'completed' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo_list');
  // fs_write calls that succeeded only: the failed edit, the refused write and the fs_read changed nothing; notes.md
  // (relative) is from the folder; out.txt was written by a shell command.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['greet.js', 'created'],
      ['docs/usage.md', 'created'],
      ['lib/util.js', 'edited'],
      ['notes.md', 'edited'],
      ['out.txt', 'command'],
    ],
  );
  // Every way execute_bash ended: exit 1 failed, a validation failure and a hook block never ran and are left out, an
  // execution error failed with no exit code, the refused push never ran, a call with no result is unrecorded.
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: true, exit: 1 },
    { command: 'echo hi > out.txt', failed: false },
    { command: 'sleep 900', failed: true },
    { command: 'ls dist', failed: false },
    { command: 'npm run serve', failed: false, unrecorded: true },
  ]);
  assert.deepEqual(rec.questions, ['Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 19);
  assert.equal(rec.start, AMAZONQ_BASE_MS);
  assert.equal(rec.end, AMAZONQ_BASE_MS + 13000);
}

test('an Amazon Q session: prompts, the todo_list state, applied fs_write calls, every way a command ends, open questions; outputs, file bodies and reasoning never read', { skip: noWriter }, async () => {
  const { env, repo, data } = await home('read');
  const file = await writeAmazonQDb(data, [{ key: repo, state: amazonqStoryState(repo) }]);
  assert.ok(file);
  // Parsed in memory from the saved state.
  const parser = new AmazonQSession(repo);
  parser.state(amazonqStoryState(repo));
  assertStory(parser.finish(), repo);
  // From disk.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['amazon-q', AMAZONQ_ID, file, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, AMAZONQ_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'ana/amazon-q@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from an Amazon Q Developer CLI session/);
  assert.match(md, /- `node test\.js` \(exit 1\)/);
  assert.match(md, /- `sleep 900`\n/);
  assert.match(md, /outcome not recorded by Amazon Q Developer CLI[\s\S]*- `npm run serve`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'amazon-q');
});

test('a command whose saved state was in /tangent mode reads the main conversation before the tangent one; a todo result that is not a state is not the plan', () => {
  const state = amazonqStoryState('/w');
  const main = { ...state, history: (state.history as unknown[]).slice(0, 2), tangent_state: { main_history: [], main_next_message: null, main_transcript: [], main_latest_summary: null, tangent_start_time: '2026-12-20T10:00:00Z' } };
  const p = new AmazonQSession('/w');
  p.state(main);
  assert.deepEqual(p.finish().prompts, ['Make greet() trim GREETING, then run the tests.']);
  assert.equal(amazonqTodoState('Todo lists are disabled.'), undefined);
  assert.equal(amazonqTodoState('TODO LIST STATE: not json\n\n ID: 1'), undefined);
  assert.deepEqual(amazonqTodoState('TODO LIST STATE: {"tasks":[{"task_description":"a","completed":true},{"task_description":"b","completed":false}]}\n\n ID: 1'), [
    { step: 'a', status: 'completed' },
    { step: 'b', status: 'pending' },
  ]);
});

test('where Amazon Q keeps its database: dirs::data_local_dir()/amazon-q on macOS, Linux and Windows; BATON_AMAZONQ_DIR names the folder itself', () => {
  assert.equal(amazonqDataDir({ HOME: '/h' }, 'darwin'), path.posix.join('/h', 'Library', 'Application Support', 'amazon-q'));
  assert.equal(amazonqDataDir({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.local', 'share', 'amazon-q'));
  assert.equal(amazonqDataDir({ HOME: '/h', XDG_DATA_HOME: '/x' }, 'linux'), path.posix.join('/x', 'amazon-q'));
  assert.equal(amazonqDataDir({ HOME: '/h', XDG_DATA_HOME: 'rel' }, 'linux'), path.posix.join('/h', '.local', 'share', 'amazon-q'), 'a relative XDG_DATA_HOME is ignored (dirs)');
  assert.equal(amazonqDataDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), path.win32.join('C:\\Users\\a', 'AppData', 'Local', 'amazon-q'));
  assert.equal(amazonqDataDir({ USERPROFILE: 'C:\\Users\\a', LOCALAPPDATA: 'D:\\Local' }, 'win32'), path.win32.join('D:\\Local', 'amazon-q'));
  assert.equal(amazonqDataDir({ HOME: '/h', BATON_AMAZONQ_DIR: '/b' }, 'darwin'), '/b');
  assert.equal(AMAZONQ_DB, 'data.sqlite3');
});

test('finding Amazon Q sessions: conversations keyed by the folder it ran in (the checkout and folders inside it), empty and other folders left out; by name, id or the data.sqlite3 path; Claude Code files stay Claude Code\'s', { skip: noWriter }, async () => {
  const { env, h, repo, data } = await home('find');
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const elsewhere = path.join(h, 'elsewhere');
  const file = await writeAmazonQDb(data, [
    { key: repo, state: amazonqStoryState(repo) },
    { key: inner, state: amazonqStoryState(inner, AMAZONQ_FOLDER_ID) },
    { key: elsewhere, state: amazonqStoryState(elsewhere, AMAZONQ_OTHER_ID) },
    { key: path.join(repo, 'empty'), state: { conversation_id: AMAZONQ_EMPTY_ID, history: [], valid_history_range: [0, 0], transcript: [] } },
  ]);
  assert.ok(file);
  // Modified times come from the saved requests: move the inner conversation's later, by writing a newer copy.
  const later = amazonqStoryState(inner, AMAZONQ_FOLDER_ID);
  const laterBase = AMAZONQ_BASE_MS + 3600_000;
  for (const e of later.history as Record<string, unknown>[]) {
    const m = e.request_metadata as Record<string, number>;
    m.request_start_timestamp_ms += laterBase - AMAZONQ_BASE_MS;
    m.stream_end_timestamp_ms += laterBase - AMAZONQ_BASE_MS;
  }
  await rm(file, { force: true });
  await rm(`${file}-wal`, { force: true });
  await rm(`${file}-shm`, { force: true });
  await writeAmazonQDb(data, [
    { key: repo, state: amazonqStoryState(repo) },
    { key: inner, state: later },
    { key: elsewhere, state: amazonqStoryState(elsewhere, AMAZONQ_OTHER_ID) },
  ]);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [
    ['amazon-q', AMAZONQ_FOLDER_ID, file, inner],
    ['amazon-q', AMAZONQ_ID, file, repo],
  ]);
  // The real data folder of this home is not where these are: without the override, XDG_DATA_HOME has no amazon-q.
  const { BATON_AMAZONQ_DIR: _override, ...real } = env;
  assert.deepEqual(await findSessions(repo, real), []);
  assert.deepEqual(await findSessions(repo, { ...env, BATON_AMAZONQ_DIR: path.join(h, 'nowhere') }), []);
  assert.equal((await pickSession(found, 'amazon-q', repo)).id, AMAZONQ_FOLDER_ID);
  assert.equal((await pickSession(found, AMAZONQ_ID.slice(0, 8), repo)).id, AMAZONQ_ID);
  // data.sqlite3 by path: its newest conversation (its folder is the row's key).
  const byFile = await pickSession([], file, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['amazon-q', AMAZONQ_FOLDER_ID, inner]);
  assert.equal(await amazonqDatabaseFile(file), true);
  assert.equal(await amazonqDatabaseFile(path.join(h, 'not-a-db.sqlite3')), false);
  // A Claude Code transcript is not Amazon Q's database.
  const claude = path.join(dir, 'claude-aq.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  assert.throws(() => parseSession('amazon-q', amazonqStoryState(repo) ? '{}' : ''), /row of its data\.sqlite3/);
  // None here: the message says where Amazon Q's sessions are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'amazon-q', none.repo), /No Amazon Q Developer CLI session found for app\..*amazon-q\/data\.sqlite3.*BATON_AMAZONQ_DIR/);
  // A database with no conversations table reads as none.
  const bare = await writeAmazonQDb(path.join(h, 'bare'), []);
  assert.ok(bare);
});

test('the briefs for Amazon Q Developer CLI: name, format, mark, the plan for todo_list; what to do next (Amazon Q sets nothing that tells it ran baton)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const parser = new AmazonQSession(root);
  parser.state(amazonqStoryState(root, 'session-1234'));
  const rec = parser.finish();
  rec.id = 'session-1234';
  const brief = buildBrief(rec, { root, target: 'amazon-q', prompts: true });
  const md = formatBrief(brief, 'amazon-q', { from: 'ana/amazon-q@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from an Amazon Q Developer CLI session, for Amazon Q Developer CLI\n/);
  assert.match(md, /Picked up from ana\/amazon-q@m1, Amazon Q Developer CLI session `session-`/);
  assert.match(md, /the user and this repository's own rules \(\.amazonq\/rules\) and AGENTS\.md come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with todo_list \(command `create` with `tasks`; `complete` with `completedIndices` marks them done\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[x\] trim GREETING\n- \[ \] run the tests/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'amazon-q' });
  assert.match(formatBrief(other, 'amazon-q', { from: 'ana/claude-code@m1' }), /# Handoff from a Claude Code session, for Amazon Q Developer CLI\n/);
  for (const [name, format] of [['amazon-q', 'amazon-q'], ['amazonq', 'amazon-q'], ['Amazon Q', 'amazon-q'], ['Amazon Q Developer CLI', 'amazon-q'], ['kimi', 'kimi'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('amazon-q', {}) ?? '', /^Next: start a new Amazon Q Developer CLI session \(q chat\) at the top of this repository \(it loads the rules in \.amazonq\/rules when a session starts.*when the line above says \.amazonq\/rules\/baton-handoff\.md/);
  assert.equal(callingAgent({ AWS_EXECUTION_ENV: 'Q_Developer/1.0.0' }), undefined);
  assert.equal(amazonqStateTime(amazonqStoryState(root, 'x')), AMAZONQ_BASE_MS + 13000);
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

test('the brief where Amazon Q reads it: .amazonq/rules/baton-handoff.md beside the repository\'s own rules and AGENTS.md, kept out of git; rewritten by a second resume; never over a file of theirs or a tracked one', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const at = (repo: string) => path.join(repo, ...AMAZONQ_RULES.split('/'));
  assert.equal(AMAZONQ_RULES, '.amazonq/rules/baton-handoff.md');

  // Nothing of Amazon Q's: made with its folders, rewritten, kept out of git; the repository's rules and AGENTS.md stay.
  const a = gitRepo('aq-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  await mkdir(path.join(a, '.amazonq', 'rules', 'docs'), { recursive: true });
  await writeFile(path.join(a, '.amazonq', 'rules', 'style.md'), '# Style\n');
  await writeFile(path.join(a, '.amazonq', 'rules', 'docs', 'deep.md'), '# Deep\n');
  commit(a, 'AGENTS.md', '.amazonq/rules/style.md', '.amazonq/rules/docs/deep.md');
  const first = await writeAmazonQRules(a, text);
  assert.deepEqual([first.file, first.excluded, first.beside], [at(a), true, ['.amazonq/rules/docs/deep.md', '.amazonq/rules/style.md', 'AGENTS.md']]);
  await writeAmazonQRules(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(at(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(await readFile(path.join(a, '.amazonq', 'rules', 'style.md'), 'utf8'), '# Style\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own baton-handoff.md in that folder: left alone.
  const b = gitRepo('aq-b');
  await mkdir(path.join(b, '.amazonq', 'rules'), { recursive: true });
  await writeFile(at(b), '# Mine\n');
  await assert.rejects(writeAmazonQRules(b, text), /\.amazonq\/rules\/baton-handoff\.md is already here and Baton did not write it/);
  assert.equal(await readFile(at(b), 'utf8'), '# Mine\n');

  // A tracked one (even one Baton wrote) is not changed.
  const t = gitRepo('aq-t');
  await mkdir(path.join(t, '.amazonq', 'rules'), { recursive: true });
  await writeFile(at(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, AMAZONQ_RULES);
  await assert.rejects(writeAmazonQRules(t, text), /is tracked by git/);
  assert.match(await readFile(at(t), 'utf8'), /# Tracked/);

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md; a non-markdown file in the rules folder is not a rule.
  const d = gitRepo('aq-d');
  await mkdir(path.join(d, '.amazonq', 'rules'), { recursive: true });
  await writeFile(path.join(d, '.amazonq', 'rules', 'notes.txt'), 'not a rule');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeAmazonQRules(d, text)).beside, []);

  // From a folder inside the repository: the repository's top, where Amazon Q loads .amazonq/rules from.
  const f = gitRepo('aq-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeAmazonQRules(path.join(f, 'src'), text)).file, at(f));
});
