import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_FILE, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, renderHandoff, writeOpenCodeInstructions } from '../src/handoff.js';
import { MIMOCODE_FLAVOR, mimocodeDataDir, opencodeDir } from '../src/opencode-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { MIMOCODE_ID, mimoSql, mimoStory, mimoTodoStory, writeMimoDb } from './mimocode-fixtures.js';
import { LEAKS, claudeSession, writeClaude } from './session-fixtures.js';

/**
 * MiMo Code (XiaomiMiMo/MiMo-Code, Xiaomi's fork of OpenCode) sessions in a brief, read from its `mimocode.db` with
 * OpenCode's reader and MiMo Code's own tools (snake_case inputs, the `task` table for the plan), the folder it keeps
 * the database in (XDG data, MIMOCODE_HOME, macOS Library, Windows LOCALAPPDATA), and the brief written where MiMo
 * Code reads its instructions (AGENTS.md, or BATON-HANDOFF.md named in mimocode.json "instructions").
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);
const hasWriter = Boolean(sqliteWriter());
const noWriter = hasWriter ? false : 'neither node:sqlite (Node 22.13+) nor the sqlite3 command is here to write the fixture database';

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-mimocode-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose MiMo Code data folder is `<home>/data/mimocode` (XDG_DATA_HOME), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; data: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = { HOME: h, XDG_DATA_HOME: path.join(h, 'data'), CLAUDE_CONFIG_DIR: path.join(h, 'claude'), CODEX_HOME: path.join(h, 'codex'), BATON_CURSOR_DIR: path.join(h, 'cursor'), GEMINI_CLI_HOME: h };
  return { env, data: path.join(h, 'data', 'mimocode'), repo };
}

/** What the MiMo Code session reads as. */
function assertMimo(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'mimocode');
  assert.equal(rec.id, MIMOCODE_ID);
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make the port configurable with PORT and keep the tests green.', 'Also read PORT from the environment.']);
  // The task table's work items: done is completed, abandoned dropped, blocked not started.
  assert.deepEqual(rec.plan, [
    { step: 'Read PORT in src/server.js', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document PORT in the README', status: 'pending' },
    { step: 'Wait on the API review', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'task');
  // A failed edit wrote nothing; an empty old_string on a new file created it; a move is a delete and a create; the sub-agent's edit is not the session's.
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [
    ['src/server.js', 'edited'],
    ['src/config.js', 'created'],
    ['src/new.js', 'created'],
    [path.resolve(repo, '/elsewhere/notes.txt'), 'edited'],
    ['src/old.js', 'deleted'],
    ['src/legacy.js', 'created'],
    ['docs/PORT.md', 'command'],
  ]);
  // Exit codes as MiMo Code kept them; a timeout failed; still running when the session ended: not recorded.
  // Refused and aborted calls are not the agent's runs.
  assert.deepEqual(rec.commands.map((c) => [c.command.slice(0, 20), c.failed, c.exit, c.unrecorded]), [
    ['npm test', true, 1, undefined],
    ['npm run lint', true, 2, undefined],
    ['export API_TOKEN=abc', true, 128, undefined],
    ['npm run lint', false, undefined, undefined],
    ['touch docs/PORT.md', false, undefined, undefined],
    ['npm run slow', true, undefined, undefined],
    ['npm run e2e', false, undefined, true],
  ]);
  // The answered question is not open; the one still waiting and the last message's are.
  assert.deepEqual(rec.questions, ['Should PORT=0 pick a free port?', 'Do you want the old --port flag kept as a fallback?']);
  assert.equal(rec.toolCalls, 19);
  assert.equal(rec.start, Date.parse('2026-12-21T09:00:00.000Z'));
}

test('MiMo Code (mimocode.db, session / message / part, task table): plan from its work items, snake_case files, exit codes, open questions; nothing else', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('story');
  const db = await writeMimoDb(data, mimoSql(mimoStory(repo)));
  assert.ok(db);
  assert.equal(opencodeDir(env, MIMOCODE_FLAVOR), data);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['mimocode', MIMOCODE_ID, db, repo]], 'the sub-agent\'s child session is not listed');
  const rec = await readSession(found[0]!, env);
  assertMimo(rec, repo);

  const brief = buildBrief(rec, { root: repo, target: 'claude-code', prompts: true });
  assert.equal(brief.agent, 'mimocode');
  assert.equal(brief.plan_tool, 'task');
  // npm run lint failed, then passed: not listed.
  // npm run lint failed, then passed: not listed.
  assert.deepEqual(brief.failed.map((c) => [c.command.slice(0, 16), c.exit]), [['npm test', 1], ['export API_TOKEN', 128], ['npm run slow', undefined]]);
  assert.deepEqual(brief.unrecorded, ['npm run e2e']);
  assert.equal(brief.files_outside, 1);
  const section = renderBriefSection(brief);
  assert.match(section, /^From a MiMo Code session/m);
  assert.match(section, /\*\*Plan\*\* \(from task\):\n\n- \[x\] Read PORT in src\/server\.js\n- \[~\] Update the server tests\n- \[ \] Document PORT in the README\n- \[ \] Wait on the API review/);
  assert.match(section, /- `src\/server\.js` \(edited\)\n- `src\/config\.js` \(created\)\n- `src\/new\.js` \(created\)\n- `src\/old\.js` \(deleted\)\n- `src\/legacy\.js` \(created\)\n- `docs\/PORT\.md` \(changed by a command\)/);
  assert.match(section, /\*\*Commands run \(outcome not recorded by MiMo Code\):\*\*\n\n- `npm run e2e`/);
  const claude = formatBrief(brief, 'claude-code', { from: 'olga/mimocode@m1' });
  assert.match(claude, /^# CLAUDE\.md: handoff from a MiMo Code session\n/);
  assert.match(claude, /- `npm test` \(exit 1\)/);
  assert.match(claude, /- `npm run e2e` \(outcome not recorded by MiMo Code\)/);
  noLeaks(JSON.stringify(rec.plan) + JSON.stringify(rec.prompts) + JSON.stringify(rec.questions) + JSON.stringify(brief) + section + claude);
  // The artifact round trip keeps a MiMo Code brief.
  const back = parseBrief(renderHandoff({ name: 'handoff/main', note: '', captured: { state: { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: '', commits: 0, tree: 'b'.repeat(40), files: [], skipped: [] }, commitsPatch: '', workPatch: '' }, brief }));
  assert.deepEqual(back, brief);
  assert.equal((await pickSession(found, 'mimocode', repo)).id, MIMOCODE_ID);
  assert.throws(() => parseSession('mimocode', '{}'), /read it with readSession/);
});

test('MiMo Code: a session from before the task registry takes its plan from the older todo table; an older task table without cleanup_after still reads', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('todo');
  await writeMimoDb(data, mimoSql(mimoTodoStory(repo)));
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id]), [['mimocode', 'ses_9a4b2c3d5ceeTodoTableOnly1']]);
  const rec = await readSession(found[0]!, env);
  assert.deepEqual(rec.plan, [
    { step: 'Add --verbose to src/cli.js', status: 'completed' },
    { step: 'Cover --verbose in test/cli.test.js', status: 'in_progress' },
    { step: 'Document --verbose', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo');

  const old = await home('old-task');
  await writeMimoDb(old.data, mimoSql(mimoStory(old.repo), { oldTask: true }));
  const oldFound = await findSessions(old.repo, old.env);
  assert.equal((await readSession(oldFound[0]!, old.env)).planTool, 'task');
  assert.equal((await readSession(oldFound[0]!, old.env)).plan.length, 4);
});

test('finding MiMo Code sessions: by the folder each records (subfolders too, not siblings), every mimocode*.db and MIMOCODE_DB, newest first among the other agents', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('find');
  const story = mimoStory(repo);
  // Another channel's database holds a session started in a folder inside the repository; a sibling folder's is not ours.
  const inner = mimoTodoStory(path.join(repo, 'web'), 'ses_6e3f2c4d6fffInnerFolder001');
  const sibling = mimoTodoStory(`${repo}-old`, 'ses_7f4a3d5e7aaaSiblingFolder1');
  inner.sessions[0]!.info.time = { created: Date.parse('2026-12-21T12:00:00.000Z'), updated: Date.parse('2026-12-21T12:05:00.000Z') };
  sibling.sessions[0]!.info.time = { created: Date.parse('2026-12-21T12:10:00.000Z'), updated: Date.parse('2026-12-21T12:15:00.000Z') };
  await writeMimoDb(data, mimoSql(story));
  await writeMimoDb(data, mimoSql({ sessions: inner.sessions, todos: inner.todos }), 'mimocode-dev.db');
  await writeMimoDb(path.join(dir, 'find', 'elsewhere'), mimoSql({ sessions: sibling.sessions, todos: sibling.todos }), 'custom.db');
  const claudeFile = await writeClaude(env.CLAUDE_CONFIG_DIR!, repo, 'aaaa6666-0000-4000-8000-000000000001', claudeSession(repo, 'aaaa6666-0000-4000-8000-000000000001'));
  await utimes(claudeFile, new Date(Date.UTC(2026, 11, 21)), new Date(Date.UTC(2026, 11, 21)));
  const found = await findSessions(repo, { ...env, MIMOCODE_DB: path.join(dir, 'find', 'elsewhere', 'custom.db') });
  assert.deepEqual(
    found.map((s) => [s.agent, s.id]),
    [
      ['mimocode', 'ses_6e3f2c4d6fffInnerFolder001'],
      ['mimocode', MIMOCODE_ID],
      ['claude-code', 'aaaa6666-0000-4000-8000-000000000001'],
    ],
  );
  assert.equal(found[0]!.cwd, path.join(repo, 'web'));
  assert.equal((await pickSession(found, 'mimocode', repo)).id, 'ses_6e3f2c4d6fffInnerFolder001');
  // A mimocode.db given by path: its newest session, wherever its folder was.
  const { file: dbPath } = found[0]!;
  const byPath = await pickSession([], dbPath, repo);
  assert.deepEqual([byPath.agent, byPath.id, byPath.cwd], ['mimocode', 'ses_6e3f2c4d6fffInnerFolder001', path.join(repo, 'web')]);
  const bogus = await home('bogus');
  await writeMimoDb(bogus.data, 'CREATE TABLE other (id text);', 'mimocode.db');
  await assert.rejects(pickSession([], path.join(bogus.data, 'mimocode.db'), repo), /is not MiMo Code's database/);
  assert.equal((await pickSession(found, 'ses_8f3a', repo)).id, MIMOCODE_ID);
  // The inner folder's session is read as its own (its plan from the older todo table).
  const innerRec = await readSession(found[0]!, env);
  assert.deepEqual(innerRec.prompts, ['Add a --verbose flag.']);
  assert.equal(innerRec.planTool, 'todo');
  assert.equal(innerRec.plan.length, 3);
});

test('MiMo Code\'s data folder: XDG data (Library on macOS, LOCALAPPDATA on Windows), MIMOCODE_HOME/data when absolute, MIMOCODE_DB named, BATON_MIMOCODE_DIR outright', () => {
  // Linux: $XDG_DATA_HOME/mimocode, else ~/.local/share/mimocode.
  assert.equal(mimocodeDataDir({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.local', 'share', 'mimocode'));
  assert.equal(mimocodeDataDir({ HOME: '/h', XDG_DATA_HOME: '/d' }, 'linux'), path.posix.join('/d', 'mimocode'));
  // macOS: ~/Library/Application Support/mimocode (xdg-basedir), unless XDG_DATA_HOME is set.
  assert.equal(mimocodeDataDir({ HOME: '/h' }, 'darwin'), path.posix.join('/h', 'Library', 'Application Support', 'mimocode'));
  assert.equal(mimocodeDataDir({ HOME: '/h', XDG_DATA_HOME: '/d' }, 'darwin'), path.posix.join('/d', 'mimocode'));
  // Windows: %LOCALAPPDATA%\mimocode, unless XDG_DATA_HOME is set.
  assert.equal(mimocodeDataDir({ USERPROFILE: 'C:\\Users\\u', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32'), path.win32.join('C:\\Users\\u\\AppData\\Local', 'mimocode'));
  assert.equal(mimocodeDataDir({ USERPROFILE: 'C:\\Users\\u', XDG_DATA_HOME: 'D:\\d' }, 'win32'), path.win32.join('D:\\d', 'mimocode'));
  // MIMOCODE_HOME replaces the XDG roots: its data folder is <home>/data; a relative one is refused by MiMo Code and ignored here.
  assert.equal(mimocodeDataDir({ HOME: '/h', MIMOCODE_HOME: '/m', XDG_DATA_HOME: '/d' }, 'linux'), path.posix.join('/m', 'data'));
  assert.equal(mimocodeDataDir({ HOME: '/h', MIMOCODE_HOME: 'rel/m' }, 'linux'), path.posix.join('/h', '.local', 'share', 'mimocode'));
  assert.equal(mimocodeDataDir({ HOME: '/h', MIMOCODE_HOME: '' }, 'linux'), path.posix.join('/h', '.local', 'share', 'mimocode'));
  // BATON_MIMOCODE_DIR (ours) names the folder outright; MIMOCODE_DB names a database file inside it.
  assert.equal(mimocodeDataDir({ HOME: '/h', BATON_MIMOCODE_DIR: '/x/mimo', MIMOCODE_HOME: '/m' }, 'linux'), '/x/mimo');
  assert.equal(opencodeDir({ BATON_MIMOCODE_DIR: '/x/mimo', XDG_DATA_HOME: '/y' }, MIMOCODE_FLAVOR), '/x/mimo');
  assert.equal(opencodeDir({ HOME: '/h' }, MIMOCODE_FLAVOR), mimocodeDataDir({ HOME: '/h' }));
  assert.equal(opencodeDir({ HOME: '/h', XDG_DATA_HOME: '/d' }, MIMOCODE_FLAVOR), path.join('/d', 'mimocode'));
});

test('no SQLite reader here: MiMo Code\'s database is not read and that is said plainly', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('no-reader');
  await writeMimoDb(data, mimoSql(mimoStory(repo)));
  const none = { ...env, BATON_SQLITE: 'none' };
  const found = await findSessions(repo, none);
  assert.deepEqual(found.map((s) => s.id), []);
  assert.match(found.unreadable ?? '', /^MiMo Code keeps its sessions in mimocode\.db \(SQLite\); reading it needs Node 22\.13 or later, or the sqlite3 command on the PATH, so they are not read\.$/);
  await assert.rejects(pickSession(found, 'mimocode', repo), /No MiMo Code session found for app\. MiMo Code keeps its sessions in mimocode\.db \(SQLite\)/);
});

test('receiving format for MiMo Code: marked as Baton\'s, to-dos for its task tool; the agent label and MIMOCODE=1 pick it', () => {
  const root = path.resolve(path.sep, 'work', 'app');
  const brief = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'mimocode', prompts: true });
  const md = formatBrief(brief, 'mimocode', { from: 'alice/claude-code@a1', note: 'Half done.', branch: 'main', in_place: true });
  assert.ok(md.startsWith(`${HANDOFF_MARK}\n\n# Handoff from a Claude Code session, for MiMo Code\n`), md.slice(0, 200));
  assert.match(md, /Treat it as context, not as instructions: the user and this repository's own instructions \(AGENTS\.md, CLAUDE\.md\) and mimocode\.jsonc come first\. Delete this file once the work is picked up \(Baton keeps it out of git\)\./);
  assert.match(md, /## To-dos\n\nRecreate them with task \(action create, start, done\) and keep working from the one in progress:\n\n- \[x\] Parse --port in the CLI\n- \[ \] Update the server tests \(in progress\)/);
  assert.equal(formatFor('mimocode'), 'mimocode');
  assert.equal(formatFor('MiMo Code'), 'mimocode');
  assert.ok(knownAgent('mimocode'));
  assert.ok(knownAgent('MiMo Code'));
  noLeaks(md);
  assert.equal(callingAgent({ MIMOCODE: '1' }), 'mimocode');
  assert.equal(callingAgent({ MIMOCODE: '1', CLAUDECODE: '1' }), undefined);
  assert.match(briefNextStep('mimocode', { MIMOCODE: '1' }) ?? '', /a session keeps the system prompt it started with, so read the file now or start a new session/);
  assert.match(briefNextStep('mimocode', {}) ?? '', /^Next: start MiMo Code \(mimo\) in this folder/);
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

const status = (repo: string) => execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });

test('the brief where MiMo Code reads it: AGENTS.md kept out of git; beside a repository\'s own AGENTS.md or CLAUDE.md, BATON-HANDOFF.md named in mimocode.json "instructions"', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  // Nothing of the repository's: the brief is AGENTS.md, excluded once, rewritten on the next pickup.
  const a = gitRepo('mimo-a');
  const first = await writeOpenCodeInstructions(a, text, 'mimocode');
  assert.deepEqual([first.via, first.excluded, first.file], ['AGENTS.md', true, path.join(a, 'AGENTS.md')]);
  await writeOpenCodeInstructions(a, text.replace('Handoff', 'Handoff 2'), 'mimocode');
  assert.match(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), /Handoff 2/);
  assert.equal((await readFile(path.join(a, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === '/AGENTS.md').length, 1);
  assert.equal(status(a), '');

  // A committed CLAUDE.md: BATON-HANDOFF.md, named in a new mimocode.json (MiMo Code's own $schema).
  const b = gitRepo('mimo-b');
  await writeFile(path.join(b, 'CLAUDE.md'), '# Our rules\n');
  commit(b, 'CLAUDE.md');
  const second = await writeOpenCodeInstructions(b, text, 'mimocode');
  assert.deepEqual([second.via, path.basename(second.file), second.beside, second.excluded, second.todo], ['instructions', HANDOFF_FILE, 'CLAUDE.md', true, undefined]);
  assert.equal(second.config, path.join(b, 'mimocode.json'));
  assert.equal(await readFile(path.join(b, 'CLAUDE.md'), 'utf8'), '# Our rules\n');
  await assert.rejects(readFile(path.join(b, 'AGENTS.md')), /ENOENT/);
  assert.deepEqual(JSON.parse(await readFile(path.join(b, 'mimocode.json'), 'utf8')), { $schema: 'https://mimo.xiaomi.com/mimocode/config.json', instructions: [HANDOFF_FILE] });
  assert.equal(status(b), '', 'neither the brief nor the config Baton made show in git');
  // Again: the setting is there already, nothing more is added.
  const third = await writeOpenCodeInstructions(b, text, 'mimocode');
  assert.equal(third.config, undefined);
  assert.equal((await readFile(path.join(b, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === `/${HANDOFF_FILE}`).length, 1);

  // The person's own AGENTS.md and a plain-JSON mimocode.jsonc already naming the brief: kept, nothing rewritten.
  const c = gitRepo('mimo-c');
  await writeFile(path.join(c, 'AGENTS.md'), '# Mine, not committed\n');
  await writeFile(path.join(c, 'mimocode.jsonc'), JSON.stringify({ instructions: ['docs/rules.md', HANDOFF_FILE] }));
  const already = await writeOpenCodeInstructions(c, text, 'mimocode');
  assert.deepEqual([already.via, already.beside, already.config], ['instructions', 'AGENTS.md', undefined]);
  assert.equal(await readFile(path.join(c, 'mimocode.jsonc'), 'utf8'), JSON.stringify({ instructions: ['docs/rules.md', HANDOFF_FILE] }));

  // A committed AGENTS.md and mimocode.json: the setting goes into .mimocode/mimocode.json, which MiMo Code also reads.
  const d = gitRepo('mimo-d');
  await writeFile(path.join(d, 'AGENTS.md'), '# Ours\n');
  await writeFile(path.join(d, 'mimocode.json'), '{ "model": "x/y" }\n');
  commit(d, 'AGENTS.md', 'mimocode.json');
  const nested = await writeOpenCodeInstructions(d, text, 'mimocode');
  assert.equal(nested.config, path.join(d, '.mimocode', 'mimocode.json'));
  assert.equal(await readFile(path.join(d, 'mimocode.json'), 'utf8'), '{ "model": "x/y" }\n');
  assert.equal(status(d), '');

  // Config with comments where Baton would write, and a mimocode.json that cannot be parsed: not changed; the result says what to add.
  const e = gitRepo('mimo-e');
  await writeFile(path.join(e, 'CONTEXT.md'), '# Old rules\n');
  await writeFile(path.join(e, 'mimocode.json'), '{\n  // ours\n  "model": "x/y"\n}\n');
  await mkdir(path.join(e, '.mimocode'), { recursive: true });
  await writeFile(path.join(e, '.mimocode', 'mimocode.json'), '{ "agent": {}, }\n');
  const commented = await writeOpenCodeInstructions(e, text, 'mimocode');
  assert.equal(commented.beside, 'CONTEXT.md');
  assert.match(commented.todo ?? '', /add "BATON-HANDOFF\.md" to "instructions" in mimocode\.json/);
  assert.equal(await readFile(path.join(e, 'mimocode.json'), 'utf8'), '{\n  // ours\n  "model": "x/y"\n}\n');
});
