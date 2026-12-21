import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildBrief, formatBrief, renderBriefSection } from '../src/brief.js';
import { clineSdkDirs, isSdkMessagesFile } from '../src/cline-sdk-store.js';
import { ClineSession, clinePrompt, clineStores } from '../src/cline-session.js';
import { findSessions, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { sqliteReader } from '../src/sqlite-read.js';
import { writeClineTask, clineApi, clineUi } from './cline-fixtures.js';
import { SDK_BASE, at, migratedStory, sdkStory, writeSdkStore, writeSession } from './cline-sdk-fixtures.js';
import { besideFile, sqliteWriter } from './opencode-fixtures.js';
import { LEAKS } from './session-fixtures.js';

/**
 * Cline 4.x sessions in a brief: `<data>/db/sessions.db` and `<data>/sessions/<id>/<id>.messages.json`
 * (SDK-shaped messages), listed with the 3.x tasks, a task resumed in 4.x listed once, and the 4.x tools
 * (`editor`, `apply_patch`, `run_commands`, `ask_question`) read into the same brief. Every Cline path
 * here is under a temp folder; the fixtures are written by hand (see `cline-sdk-fixtures.ts`).
 */

const rel = (root: string, f: string): string => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);
const noWriter = sqliteWriter() ? false : 'no SQLite writer here (node:sqlite needs Node 22.13 or later, else the sqlite3 command)';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-cline4-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Cline data folder is `<home>/cline` (BATON_CLINE_DIR: `db/`, `sessions/`, `tasks/` under it). */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; cline: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
    BATON_CLINE_DIR: path.join(h, 'cline'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
  };
  return { env, cline: path.join(h, 'cline'), repo };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'cline');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Fix the parser bug and add a test']);
  // The 4.x SDK has no to-do tool: no plan.
  assert.deepEqual(rec.plan, []);
  assert.equal(rec.planTool, undefined);
  // Edits that ran: the README edit failed (not a change); the sub-agent's notes file is read with the session.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/parser.ts', 'edited'],
      ['tests/parser.test.ts', 'created'],
      ['.github/workflows/ci.yml', 'edited'],
      ['docs/NOTES.md', 'created'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm test', failed: false },
    { command: 'npm run lint', failed: false },
    { command: './scripts/check', failed: true, exit: 127 }, // the second command of one call
    { command: 'git push --force origin fix', failed: false }, // { command, args } joined
    // `rm -rf build` was refused (is_error): it never ran
    { command: 'sleep 999', failed: true }, // timed out: no exit code
    // `node never-starts.js` did not start: it never ran
    { command: './slow.sh', failed: true }, // killed by a signal: no exit code
    { command: 'npm run build', failed: false, unrecorded: true }, // the session stopped while it ran: no result
  ]);
  assert.deepEqual(rec.questions, []); // the question was answered
  assert.equal(rec.toolCalls, 16);
  assert.equal(rec.start, SDK_BASE);
  assert.equal(rec.end, at(8));
}

test('a Cline 4.x session from sessions.db: prompt, edits, patches, new files, every way a command ends; reasoning, outputs and file bodies never read', { skip: noWriter }, async () => {
  const { env, cline, repo } = await home('story');
  const story = sdkStory(repo);
  const dbFile = writeSdkStore(cline, [story]);
  assert.ok(dbFile);
  const found = await findSessions(repo, env);
  assert.equal(found.unreadable, undefined);
  // The sub-agent's row is not a session of its own.
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['cline', story.id, path.join(cline, 'sessions', story.id, `${story.id}.messages.json`), repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, story.id);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const section = renderBriefSection(brief);
  assert.match(section, /^From a Cline session/m);
  assert.match(section, /- `src\/parser\.ts` \(edited\)\n- `tests\/parser\.test\.ts` \(created\)\n- `\.github\/workflows\/ci\.yml` \(edited\)\n- `docs\/NOTES\.md` \(created\)/);
  // `npm test` failed, then passed: not listed.
  assert.deepEqual(brief.failed.map((c) => [c.command, c.exit]), [['./scripts/check', 127], ['sleep 999', undefined], ['./slow.sh', undefined]]);
  assert.deepEqual(brief.unrecorded, ['npm run build']);
  assert.match(section, /\*\*Commands run \(outcome not recorded by Cline\):\*\*\n\n- `npm run build`/);
  noLeaks(JSON.stringify(rec.prompts) + JSON.stringify(brief) + section + formatBrief(brief, 'cline', { from: 'ana/cline@m1' }));
  // Named by its messages file: the manifest next to it names the folder.
  const byPath = await pickSession([], found[0]!.file, path.join(dir, 'elsewhere'));
  assert.deepEqual([byPath.agent, byPath.id, byPath.cwd], ['cline', story.id, repo]);
  assert.equal(isSdkMessagesFile(found[0]!.file), true);
  assert.equal(isSdkMessagesFile(path.join(path.dirname(found[0]!.file), story.childName)), false);
  assertStory(await readSession(byPath, env), repo);
});

test('a session whose folder is in the repository\'s subfolder, or only its workspace_root: listed; another folder\'s: not; a bare-array messages file reads the same', async () => {
  const { env, cline, repo } = await home('folders');
  const inner = path.join(repo, 'pkg');
  const story = sdkStory(inner);
  story.manifest.workspace_root = repo; // cwd is pkg/, the workspace is the repository
  writeSession(cline, story, true);
  const other = sdkStory(path.join(dir, 'elsewhere'));
  other.id = `${at(1)}_zzzzz`;
  other.manifest.session_id = other.id;
  writeSession(cline, other);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.id, s.cwd]), [[story.id, inner]]);
  const rec = await readSession(found[0]!, env);
  assert.deepEqual(rec.prompts, ['Fix the parser bug and add a test']);
  assert.equal(rec.commands.length, 8);
});

test('a 3.x task resumed in 4.x is listed once, as the 4.x session; the newest comes first; its carried-over messages read with their old tool names and its focus chain', async () => {
  const { env, cline, repo } = await home('resumed');
  const resumedId = '1797760800000';
  const olderId = '1797700000000';
  const task = await writeClineTask(cline, resumedId, clineApi(repo), clineUi());
  const older = await writeClineTask(cline, olderId, clineApi(repo), clineUi());
  const old = new Date('2026-12-19T00:00:00Z');
  for (const f of [older, path.join(path.dirname(older), 'ui_messages.json')]) await utimes(f, old, old);
  const story = migratedStory(repo, resumedId);
  writeSession(cline, story); // manifests alone: the same listing with or without a database
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id]), [['cline', resumedId], ['cline', olderId]]);
  assert.equal(found[0]!.file, path.join(cline, 'sessions', resumedId, `${resumedId}.messages.json`));
  assert.notEqual(found[0]!.file, task);
  const rec = await readSession(found[0]!, env);
  assert.deepEqual(rec.prompts, ['Add a changelog entry', 'Also add the date']);
  assert.deepEqual(rec.plan, [
    { step: 'Create the changelog', status: 'completed' },
    { step: 'Run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'the Cline focus chain');
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['CHANGELOG.md', 'edited']]);
  assert.deepEqual(rec.commands, [{ command: 'npm test', failed: true, exit: 2 }]);
  assert.equal(rec.toolCalls, 3);
  noLeaks(JSON.stringify(rec.prompts) + JSON.stringify(rec.plan) + JSON.stringify([...rec.files]) + JSON.stringify(rec.commands));
  // The 3.x task that no 4.x session carries over is still listed, and still reads as a 3.x task.
  assert.equal((await readSession(found[1]!, env)).commands.length, 6);
  assert.equal((await pickSession(found, 'cline', repo)).id, resumedId);
});

test('without a SQLite reader: the sessions with a manifest file are listed, and it is said that sessions.db is not read', { skip: noWriter }, async () => {
  const { env, cline, repo } = await home('no-reader');
  const story = sdkStory(repo);
  writeSdkStore(cline, [story]);
  const none = { ...env, BATON_SQLITE: 'none' };
  const found = await findSessions(repo, none);
  assert.deepEqual(found.map((s) => s.id), [story.id]);
  assert.match(found.unreadable ?? '', /^Cline 4\.x keeps its sessions in sessions\.db \(SQLite\); reading it needs Node 22\.13 or later, or the sqlite3 command on the PATH, so only the sessions whose manifest files are on disk are listed\.$/);
  assert.deepEqual(Object.keys(found.unreadableBy ?? {}), ['cline']);
  await assert.rejects(pickSession(await findSessions(path.join(dir, 'nobody'), none), 'cline', path.join(dir, 'nobody')), /No Cline session found for nobody\. Cline 4\.x keeps its sessions in sessions\.db/);
  // A database that is not a database: said too, and the manifests are listed.
  const bad = await home('bad-db');
  writeSession(bad.cline, sdkStory(bad.repo));
  await mkdir(path.join(bad.cline, 'db'), { recursive: true });
  await writeFile(path.join(bad.cline, 'db', 'sessions.db'), 'this is not a database');
  const listed = await findSessions(bad.repo, bad.env);
  assert.equal(listed.length, 1);
  assert.match(listed.unreadable ?? '', /^Cline's sessions\.db could not be read \(.+\), so only the sessions whose manifest files are on disk are listed\.$/);
});

test('sessions.db is read without leaving anything beside it or changing it, as OpenCode\'s is', { skip: noWriter }, async () => {
  const hasCli = (await sqliteReader({ BATON_SQLITE: 'cli' }))?.kind === 'cli';
  const hasNode = (await sqliteReader({ BATON_SQLITE3: 'baton-no-such-sqlite3' }))?.kind === 'node';
  const kinds = [...(hasNode ? [{}] : []), ...(hasCli ? [{ BATON_SQLITE: 'cli' }] : []), ...(process.platform === 'darwin' && hasCli ? [{ BATON_SQLITE: 'cli', BATON_SQLITE3: '/usr/bin/sqlite3' }] : [])];
  assert.ok(kinds.length > 0);
  for (const [i, extra] of kinds.entries()) {
    const { env, cline, repo } = await home(`closed-${i}`);
    const story = sdkStory(repo);
    const db = writeSdkStore(cline, [story]);
    assert.ok(db);
    // Cline has closed the database: no `-wal` or `-shm` beside it.
    for (const leftover of ['-wal', '-shm']) await rm(`${db}${leftover}`, { force: true });
    const before = besideFile(db);
    const bytes = await readFile(db);
    const withReader = { ...env, ...extra };
    const found = await findSessions(repo, withReader);
    assert.equal(found.unreadable, undefined, JSON.stringify(extra));
    assert.deepEqual(found.map((s) => s.id), [story.id], JSON.stringify(extra));
    assert.equal((await readSession(found[0]!, withReader)).commands.length, 8);
    assert.deepEqual(besideFile(db), before, `the folder beside the database changed (${JSON.stringify(extra)})`);
    assert.ok((await readFile(db)).equals(bytes), 'the database changed');
  }
});

test('where 4.x keeps its data: CLINE_DATA_DIR, CLINE_DB_DATA_DIR and CLINE_SESSION_DATA_DIR move it, BATON_CLINE_DIR replaces them; tests never reach the real folder', async () => {
  const h = path.join(dir, 'dirs-home');
  const real = path.join(h, '.cline', 'data');
  assert.deepEqual(clineSdkDirs({ HOME: h }), { data: real, db: path.join(real, 'db'), sessions: path.join(real, 'sessions') });
  const moved = path.join(dir, 'moved');
  assert.deepEqual(clineSdkDirs({ HOME: h, CLINE_DIR: moved }), { data: path.join(moved, 'data'), db: path.join(moved, 'data', 'db'), sessions: path.join(moved, 'data', 'sessions') });
  assert.deepEqual(clineSdkDirs({ HOME: h, CLINE_DIR: moved, CLINE_DATA_DIR: path.join(dir, 'data-dir') }), { data: path.join(dir, 'data-dir'), db: path.join(dir, 'data-dir', 'db'), sessions: path.join(dir, 'data-dir', 'sessions') });
  const split = { HOME: h, CLINE_DATA_DIR: path.join(dir, 'd'), CLINE_DB_DATA_DIR: path.join(dir, 'where-db'), CLINE_SESSION_DATA_DIR: path.join(dir, 'where-sessions') };
  assert.deepEqual(clineSdkDirs(split), { data: path.join(dir, 'd'), db: path.join(dir, 'where-db'), sessions: path.join(dir, 'where-sessions') });
  // BATON_CLINE_DIR is the data folder outright, and no CLINE_* variable is looked at then.
  assert.deepEqual(clineSdkDirs({ ...split, BATON_CLINE_DIR: moved }), { data: moved, db: path.join(moved, 'db'), sessions: path.join(moved, 'sessions') });
  // The 3.x tasks sit in the same data folder.
  assert.ok(clineStores({ HOME: h, CLINE_DATA_DIR: path.join(dir, 'data-dir') }).includes(path.join(dir, 'data-dir')));
  assert.ok(!clineStores({ HOME: h, CLINE_DATA_DIR: path.join(dir, 'data-dir') }).includes(real));

  // Database and sessions folders apart, none of them the default: found through the variables alone.
  const { env, cline, repo } = await home('split');
  const story = sdkStory(repo);
  writeSdkStore(cline, [story]);
  const { BATON_CLINE_DIR: _drop, ...rest } = env;
  void _drop;
  const through = { ...rest, CLINE_DATA_DIR: path.join(dir, 'empty-data'), CLINE_DB_DATA_DIR: path.join(cline, 'db'), CLINE_SESSION_DATA_DIR: path.join(cline, 'sessions') };
  const found = (await findSessions(repo, through)).filter((s) => s.agent === 'cline');
  assert.deepEqual(found.map((s) => s.id), [story.id]);
  assert.equal(found[0]!.file, path.join(cline, 'sessions', story.id, `${story.id}.messages.json`));
  // The default folders are HOME's: an empty home finds nothing.
  assert.deepEqual((await findSessions(repo, { ...rest })).filter((s) => s.agent === 'cline'), []);
});

test('the 4.x tools into a record: editor creates or edits, run_commands one result per command, ask_question and a closing question left open, results that say nothing are "not recorded"', () => {
  const root = path.join(dir, 'tools');
  const f = (...p: string[]): string => path.join(root, ...p);
  const use = (id: string, name: string, input: unknown): Record<string, unknown> => ({ type: 'tool_use', id, name, input });
  const msg = (role: string, ts: number, ...content: Record<string, unknown>[]): Record<string, unknown> => ({ role, content, ts });
  const res = (id: string, content: unknown, is_error = false): Record<string, unknown> => ({ type: 'tool_result', tool_use_id: id, content, ...(is_error ? { is_error } : {}) });
  const run = (messages: Record<string, unknown>[]): SessionRecord => {
    const parser = new ClineSession(root);
    parser.sdk(messages);
    return parser.finish();
  };
  const json = (o: unknown): string => JSON.stringify(o);

  const rec = run([
    msg('user', 1, { type: 'text', text: '<mode_notice>plan</mode_notice><user_input mode="act">Do it</user_input>' }),
    // an insertion into an existing file is an edit; no old_text and no insert_line is a new file; a new file whose write failed is nothing
    msg('assistant', 2, use('a', 'editor', { path: 'src/a.ts', insert_line: 3, new_text: 'x' }), use('b', 'editor', { path: 'src/b.ts', new_text: 'LEAK-FILE-BODY' }), use('c', 'editor', { path: 'src/c.ts', new_text: 'y' })),
    msg('user', 3, res('a', json({ query: 'edit:a', result: 'ok', success: true })), res('b', json({ query: 'edit:b', result: 'ok', success: true })), res('c', json({ query: 'edit:c', result: '', error: 'refused', success: false }))),
    // one result for two commands; a command whose result is plain text; a call that never got a result
    msg('assistant', 4, use('d', 'run_commands', { commands: ['make a', 'make b'] }), use('e', 'run_commands', { commands: ['make c'] }), use('f', 'run_commands', { commands: ['make d'] })),
    msg('user', 5, res('d', [{ query: 'make a', result: '', success: true }, { query: 'make b', result: '', error: 'Command exited with code 2', success: false }]), res('e', 'LEAK-TOOL-OUTPUT it ran')),
    // a command cut to 200 characters in the result: the whole command is the call's
    msg('assistant', 6, use('g', 'run_commands', { commands: [`echo ${'x'.repeat(250)}`] })),
    msg('user', 7, res('g', [{ query: `echo ${'x'.repeat(190)} ... [command truncated: 250 chars]`, result: '', success: true }])),
    // a question nobody answered: open; the model going on with another tool closes it
    msg('assistant', 8, use('h', 'ask_question', { question: 'Which database should the tests use?', options: ['sqlite', 'postgres'] })),
  ]);
  assert.deepEqual(rec.prompts, ['Do it']);
  assert.deepEqual([...rec.files].map(([p, c]) => [rel(root, p), c]), [['src/a.ts', 'edited'], ['src/b.ts', 'created']]);
  assert.deepEqual(rec.commands, [
    { command: 'make a', failed: false },
    { command: 'make b', failed: true, exit: 2 },
    { command: 'make c', failed: false, unrecorded: true }, // a result that is not one per command
    { command: 'make d', failed: false, unrecorded: true }, // no result
    { command: `echo ${'x'.repeat(250)}`, failed: false },
  ]);
  assert.deepEqual(rec.questions, ['Which database should the tests use?']);
  assert.equal(rec.toolCalls, 8);
  noLeaks(JSON.stringify(rec.commands) + JSON.stringify(rec.prompts) + JSON.stringify([...rec.files]));

  // A question the person answered is closed; one that threw (is_error) is open; a closing message with a question is open until a reply.
  const answered = run([msg('assistant', 1, use('q', 'ask_question', { question: 'Tabs or spaces?', options: ['tabs', 'spaces'] })), msg('user', 2, res('q', 'tabs'))]);
  assert.deepEqual(answered.questions, []);
  const threw = run([msg('assistant', 1, use('q', 'ask_question', { question: 'Tabs or spaces?', options: ['tabs', 'spaces'] })), msg('user', 2, res('q', json({ error: 'no one to ask' }), true))]);
  assert.deepEqual(threw.questions, ['Tabs or spaces?']);
  const closing = [msg('user', 1, { type: 'text', text: 'Fix it' }), msg('assistant', 2, { type: 'text', text: 'LEAK-REASONING Done. Should I also update the changelog?' })];
  assert.deepEqual(run(closing).questions, ['Should I also update the changelog?']);
  assert.deepEqual(run([...closing, msg('user', 3, { type: 'text', text: 'Yes' })]).questions, []);
  // A messages file with nothing usable is an empty record, not a failure.
  assert.deepEqual(run([{ role: 'assistant' }, 'not a message', { role: 'user', content: 7 }] as never).commands, []);
  assert.equal(clinePrompt('<user_command slash="fix" >the parser</user_command>'), '/fix the parser');
});
