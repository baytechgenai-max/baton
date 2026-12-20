import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HANDOFF_FILE, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, renderHandoff, writeOpenCodeInstructions } from '../src/handoff.js';
import { opencodeDir } from '../src/opencode-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { immutable, inlineParams, sqliteQuery, sqliteReader } from '../src/sqlite-read.js';
import { besideFile, openCodeV1Sql, openCodeV1Story, openCodeV2Sql, openCodeV2Story, sqliteWriter, writeOpenCodeDb, writeOpenCodeStorage } from './opencode-fixtures.js';
import { LEAKS, claudeSession, writeClaude } from './session-fixtures.js';

/**
 * OpenCode sessions in a brief, and the brief written where OpenCode reads instructions: the three
 * ways OpenCode has kept sessions (1.0-1.1 JSON files, 1.2-1.19 and 2.x tables in opencode.db, read
 * through Node's node:sqlite or the sqlite3 command), commands with the exit codes OpenCode keeps,
 * finding a folder's sessions under XDG_DATA_HOME, saying so when the database cannot be read, and
 * AGENTS.md written without touching (or displacing) a repository's own instructions.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);
const hasWriter = Boolean(sqliteWriter());
const noWriter = hasWriter ? false : 'neither node:sqlite (Node 22.13+) nor the sqlite3 command is here to write the fixture database';

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-opencode-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose OpenCode data folder is `<home>/data/opencode` (XDG_DATA_HOME), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; data: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = { HOME: h, XDG_DATA_HOME: path.join(h, 'data'), CLAUDE_CONFIG_DIR: path.join(h, 'claude'), CODEX_HOME: path.join(h, 'codex'), BATON_CURSOR_DIR: path.join(h, 'cursor'), GEMINI_CLI_HOME: h };
  return { env, data: path.join(h, 'data', 'opencode'), repo };
}

/** What a 1.x session reads as, from any of its layouts. */
function assertV1(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'opencode');
  assert.equal(rec.id, 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make the port configurable with PORT and keep the tests green.', 'Also read PORT from the environment.']);
  assert.deepEqual(rec.plan, [
    { step: 'Read PORT in src/server.js', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document PORT in the README', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todowrite');
  // A failed edit wrote nothing; a move is a delete and a create; the sub-agent's edit is not the session's.
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [
    ['src/server.js', 'edited'],
    ['src/config.js', 'created'],
    // Resolved against the session's folder, as the reader does: on Windows that takes the folder's drive.
    [path.resolve(repo, '/elsewhere/notes.txt'), 'edited'],
    ['src/old.js', 'deleted'],
    ['src/legacy.js', 'created'],
    ['docs/PORT.md', 'command'],
  ]);
  // Exit codes as OpenCode kept them; a timeout failed; still running when the session ended: not recorded.
  // Refused, aborted, and the person's own `!git reset --hard`: not the agent's runs.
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
  assert.equal(rec.toolCalls, 18);
  assert.equal(rec.start, Date.parse('2026-12-19T15:00:00.000Z'));
}

test('OpenCode 1.0-1.1 (JSON files under storage/): todowrite plan, files, commands with their exit codes, open questions; nothing else', async () => {
  const { env, data, repo } = await home('v1-json');
  const [main] = await writeOpenCodeStorage(data, openCodeV1Story(repo));
  assert.equal(opencodeDir(env), data);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['opencode', 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc', main, repo]], 'the sub-agent\'s child session is not listed');
  const rec = await readSession(found[0]!, env);
  assertV1(rec, repo);

  const brief = buildBrief(rec, { root: repo, target: 'claude-code', prompts: true });
  assert.equal(brief.agent, 'opencode');
  assert.equal(brief.plan_tool, 'todowrite');
  // npm run lint failed, then passed: not listed.
  assert.deepEqual(brief.failed.map((c) => [c.command.slice(0, 16), c.exit]), [['npm test', 1], ['export API_TOKEN', 128], ['npm run slow', undefined]]);
  assert.deepEqual(brief.unrecorded, ['npm run e2e']);
  assert.equal(brief.files_outside, 1);
  const section = renderBriefSection(brief);
  assert.match(section, /^From an OpenCode session/m);
  assert.match(section, /\*\*Plan\*\* \(from todowrite\):\n\n- \[x\] Read PORT in src\/server\.js\n- \[~\] Update the server tests\n- \[ \] Document PORT/);
  assert.match(section, /- `src\/server\.js` \(edited\)\n- `src\/config\.js` \(created\)\n- `src\/old\.js` \(deleted\)\n- `src\/legacy\.js` \(created\)\n- `docs\/PORT\.md` \(changed by a command\)/);
  assert.match(section, /\*\*Commands run \(outcome not recorded by OpenCode\):\*\*\n\n- `npm run e2e`/);
  const claude = formatBrief(brief, 'claude-code', { from: 'olga/opencode@o1' });
  assert.match(claude, /^# CLAUDE\.md: handoff from an OpenCode session\n/);
  assert.match(claude, /- `npm test` \(exit 1\)/);
  assert.match(claude, /- `npm run e2e` \(outcome not recorded by OpenCode\)/);
  noLeaks(JSON.stringify(rec.plan) + JSON.stringify(rec.prompts) + JSON.stringify(rec.questions) + JSON.stringify(brief) + section + claude);
  // The artifact round trip keeps an OpenCode brief.
  const back = parseBrief(renderHandoff({ name: 'handoff/main', note: '', captured: { state: { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: '', commits: 0, tree: 'b'.repeat(40), files: [], skipped: [] }, commitsPatch: '', workPatch: '' }, brief }));
  assert.deepEqual(back, brief);
  // A 1.x session file named by path.
  const byFile = await pickSession([], main!, repo);
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['opencode', 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc', repo]);
  assert.throws(() => parseSession('opencode', '{}'), /read it with readSession/);
});

test('OpenCode 1.2-1.19 (opencode.db, session / message / part): the same reading; a session also left in the old files is listed once, from the database', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('v1-db');
  const story = openCodeV1Story(repo);
  await writeOpenCodeStorage(data, story); // 1.2 copied the files in and left them where they were
  const db = await writeOpenCodeDb(data, openCodeV1Sql(story));
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file]), [['opencode', 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc', db]]);
  assertV1(await readSession(found[0]!, env), repo);
  // Through the sqlite3 command too (Node 20 has no node:sqlite), when it is here.
  const cli = { ...env, BATON_SQLITE: 'cli' };
  const viaCli = await findSessions(repo, cli);
  if (!viaCli.unreadable) assertV1(await readSession(viaCli[0]!, cli), repo);
});

for (const parts of [true, false]) {
  test(`OpenCode 2.x (opencode.db, session_v2 / session_message${parts ? ' / session_part' : ', content inline as before 2.4'}): todowrite, edits and patches by relative path, shell exit codes, signals, background and lost runs`, { skip: noWriter }, async () => {
    const { env, data, repo } = await home(`v2-${parts}`);
    await writeOpenCodeDb(data, openCodeV2Sql(openCodeV2Story(repo), { parts }));
    const found = await findSessions(repo, env);
    assert.deepEqual(found.map((s) => [s.agent, s.id]), [['opencode', 'ses_5d2e1b3c5ffeHj4Kq7Rn2Pw8Ty']]);
    const rec = await readSession(found[0]!, env);
    assert.equal(rec.cwd, repo);
    assert.deepEqual(rec.prompts, ['Rename the --out flag to --output.']);
    assert.deepEqual(rec.plan, [{ step: 'Rename --out in src/cli.js', status: 'completed' }, { step: 'Update the CLI tests', status: 'in_progress' }]);
    assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [
      ['src/cli.js', 'edited'],
      ['docs/output.md', 'created'],
      ['test/cli.test.js', 'created'],
      ['src/old-flags.js', 'deleted'],
    ]);
    // A background run, a process OpenCode lost and a call still running: not recorded. Refused,
    // interrupted, and the person's own `!git log`: not runs. A signal: failed, no exit code.
    assert.deepEqual(rec.commands.map((c) => [c.command, c.failed, c.exit, c.unrecorded]), [
      ['npm run build', true, 2, undefined],
      ['git status --short', false, undefined, undefined],
      ['npm run dev', false, undefined, true],
      ['npm test', true, undefined, undefined],
      ['npm run bench', false, undefined, true],
      ['npm run e2e', false, undefined, true],
    ]);
    // A question the person dismissed stays open, with the last message's.
    assert.deepEqual(rec.questions, ['Which name do you prefer, --output or --dest?', 'Should the old --out keep working for a release?']);
    assert.equal(rec.toolCalls, 14);
    const brief = buildBrief(rec, { root: repo, prompts: true });
    assert.deepEqual(brief.failed, [{ command: 'npm run build', exit: 2 }, { command: 'npm test' }]);
    assert.deepEqual(brief.unrecorded, ['npm run dev', 'npm run bench', 'npm run e2e']);
    noLeaks(JSON.stringify(brief) + renderBriefSection(brief) + JSON.stringify(rec.prompts) + JSON.stringify(rec.questions));
  });
}

test('finding OpenCode sessions: by the folder each records (subfolders too, not siblings), every opencode*.db and OPENCODE_DB, newest first among the other agents', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('find');
  const story = openCodeV2Story(repo);
  // Another channel's database holds a session started in a folder inside the repository; a sibling folder's is not ours.
  const inner = openCodeV2Story(path.join(repo, 'web'), 'ses_6e3f2c4d6fffInnerFolder001');
  const sibling = openCodeV2Story(`${repo}-old`, 'ses_7f4a3d5e7aaaSiblingFolder1');
  for (const s of [...inner.sessions, ...sibling.sessions]) s.time_updated += 60_000;
  await writeOpenCodeDb(data, openCodeV2Sql(story));
  await writeOpenCodeDb(data, openCodeV2Sql({ sessions: inner.sessions.filter((s) => !s.parent_id), messages: inner.messages.filter((m) => m.session_id === inner.sessions[0]!.id) }), 'opencode-beta.db');
  await writeOpenCodeDb(path.join(dir, 'find', 'elsewhere'), openCodeV2Sql({ sessions: sibling.sessions.filter((s) => !s.parent_id), messages: [] }), 'custom.db');
  const claudeFile = await writeClaude(env.CLAUDE_CONFIG_DIR!, repo, 'aaaa5555-0000-4000-8000-000000000001', claudeSession(repo, 'aaaa5555-0000-4000-8000-000000000001'));
  await utimes(claudeFile, new Date(Date.UTC(2026, 11, 21)), new Date(Date.UTC(2026, 11, 21)));
  const found = await findSessions(repo, { ...env, OPENCODE_DB: path.join(dir, 'find', 'elsewhere', 'custom.db') });
  assert.deepEqual(
    found.map((s) => [s.agent, s.id]),
    [
      ['claude-code', 'aaaa5555-0000-4000-8000-000000000001'],
      ['opencode', 'ses_6e3f2c4d6fffInnerFolder001'],
      ['opencode', 'ses_5d2e1b3c5ffeHj4Kq7Rn2Pw8Ty'],
    ],
  );
  assert.equal(found[1]!.cwd, path.join(repo, 'web'));
  assert.equal((await pickSession(found, 'opencode', repo)).id, 'ses_6e3f2c4d6fffInnerFolder001');
  assert.equal((await pickSession(found, 'ses_5d2e', repo)).id, 'ses_5d2e1b3c5ffeHj4Kq7Rn2Pw8Ty');
  // The inner folder's session resolves its relative paths against its own folder.
  const innerRec = await readSession(found[1]!, env);
  assert.equal([...innerRec.files.keys()][0], path.join(repo, 'web', 'src', 'cli.js'));
  // BATON_OPENCODE_DIR names the data folder outright.
  assert.equal(opencodeDir({ BATON_OPENCODE_DIR: '/x/oc', XDG_DATA_HOME: '/y' }), '/x/oc');
  assert.equal(opencodeDir({ HOME: path.join(dir, 'h') }), path.join(dir, 'h', '.local', 'share', 'opencode'));
});

test('no SQLite reader here: OpenCode\'s database is not read and that is said plainly; its 1.x JSON sessions still are', { skip: noWriter }, async () => {
  const { env, data, repo } = await home('no-reader');
  await writeOpenCodeDb(data, openCodeV2Sql(openCodeV2Story(repo)));
  const none = { ...env, BATON_SQLITE: 'none' };
  const found = await findSessions(repo, none);
  assert.deepEqual(found.map((s) => s.id), []);
  assert.match(found.unreadable ?? '', /^OpenCode keeps its sessions in opencode\.db \(SQLite\); reading it needs Node 22\.13 or later, or the sqlite3 command on the PATH, so they are not read\.$/);
  await assert.rejects(pickSession(found, 'opencode', repo), /No OpenCode session found for app\. OpenCode keeps its sessions in opencode\.db \(SQLite\); reading it needs Node 22\.13 or later, or the sqlite3 command/);
  await assert.rejects(pickSession(found, 'latest', repo), /OpenCode keeps its sessions in opencode\.db/);
  await writeOpenCodeStorage(data, openCodeV1Story(repo));
  const withFiles = await findSessions(repo, none);
  assert.deepEqual(withFiles.map((s) => s.id), ['ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc']);
  assert.ok(withFiles.unreadable);
});

test('a database OpenCode has closed (no -wal or -shm beside it) is read by every sqlite3 command here, macOS\'s own included, which refuses a plain read-only open of it', { skip: noWriter }, async () => {
  const binaries = [...new Set(['sqlite3', ...(process.platform === 'darwin' ? ['/usr/bin/sqlite3'] : [])])];
  for (const [i, binary] of binaries.entries()) {
    const { env, data, repo } = await home(`closed-${i}`);
    const db = await writeOpenCodeDb(data, openCodeV2Sql(openCodeV2Story(repo)));
    assert.ok(db);
    for (const leftover of ['-wal', '-shm']) await rm(`${db}${leftover}`, { force: true });
    const cli = { ...env, BATON_SQLITE: 'cli', BATON_SQLITE3: binary };
    const found = await findSessions(repo, cli);
    if (found.unreadable?.includes('needs Node')) continue; // no such command here (Windows, with node:sqlite only)
    assert.equal(found.unreadable, undefined, `${binary}: ${found.unreadable}`);
    assert.deepEqual(found.map((s) => s.id), ['ses_5d2e1b3c5ffeHj4Kq7Rn2Pw8Ty'], binary);
    assert.equal((await readSession(found[0]!, cli)).commands.length, 6, binary);
  }
});

test('the sqlite3 command takes the parameters as quoted literals', () => {
  assert.equal(inlineParams('SELECT * FROM t WHERE id = ? AND n > ?', ["it's", 3]), "SELECT * FROM t WHERE id = 'it''s' AND n > 3");
  assert.throws(() => inlineParams('SELECT ?', []), /more \? than parameters/);
  assert.throws(() => inlineParams('SELECT 1', [1]), /more parameters than \?/);
});

// OpenCode keeps opencode.db in WAL mode. While it runs, `-wal` and `-shm` sit beside the file; once it
// has closed the database they are gone. macOS's own `/usr/bin/sqlite3` then refuses a read-only open,
// and the other readers (`node:sqlite`, other `sqlite3` builds) open it but leave a new `-wal` and a
// 32 KB `-shm` beside the person's database. Each read here must find the session and leave the folder
// as it was (same names, same sizes) and the database byte for byte the same. The same tests are in
// Vibe Atlas (`backend/tests/opencode-recap.test.ts`).
const hasNodeSqlite = (await sqliteReader({ BATON_SQLITE3: 'baton-no-such-sqlite3' }))?.kind === 'node';
const hasSqlite3 = (await sqliteReader({ BATON_SQLITE: 'cli' }))?.kind === 'cli';
// Only on macOS is /usr/bin/sqlite3 Apple's build, the one that refuses the plain read-only open.
const hasMacSqlite3 = process.platform === 'darwin' && (await sqliteReader({ BATON_SQLITE: 'cli', BATON_SQLITE3: '/usr/bin/sqlite3' }))?.kind === 'cli';
const noNodeSqlite = hasNodeSqlite ? false : 'no node:sqlite here (Node 22.13 or later has it)';
const noSqlite3 = hasSqlite3 ? false : 'no sqlite3 command (3.33 or later) on the PATH';
const noMacSqlite3 = hasMacSqlite3 ? false : 'not macOS: elsewhere /usr/bin/sqlite3, if any, is not Apple\'s build';
const V2_ID = 'ses_5d2e1b3c5ffeHj4Kq7Rn2Pw8Ty';

/** Reads the session from `file` with the reader `env` picks; the folder and the file must not change. */
async function readUnchanged(file: string, repo: string, env: NodeJS.ProcessEnv, kind: 'node' | 'cli'): Promise<void> {
  const before = besideFile(file);
  const bytes = await readFile(file);
  assert.equal((await sqliteReader(env))?.kind, kind);
  const found = await findSessions(repo, env);
  assert.equal(found.unreadable, undefined);
  assert.deepEqual(found.map((s) => s.id), [V2_ID]);
  assert.equal((await readSession(found[0]!, env)).commands.length, 6);
  assert.deepEqual(besideFile(file), before, 'the folder beside the database changed');
  assert.ok((await readFile(file)).equals(bytes), 'the database changed');
}

/** A home whose opencode.db is as OpenCode leaves it once closed: WAL mode, no `-wal` or `-shm` beside it. */
async function closedDb(name: string): Promise<{ env: NodeJS.ProcessEnv; repo: string; file: string }> {
  const { env, data, repo } = await home(name);
  const file = await writeOpenCodeDb(data, openCodeV2Sql(openCodeV2Story(repo)));
  assert.ok(file);
  // SQLite deletes both when the last connection closes; macOS's own keeps them: a database last closed elsewhere has none.
  for (const leftover of ['-wal', '-shm']) await rm(`${file}${leftover}`, { force: true });
  assert.deepEqual(besideFile(file), [`opencode.db ${statSync(file).size}`]);
  return { env, repo, file };
}

test('a closed database read by node:sqlite: found, nothing added beside it, the file unchanged', { skip: noNodeSqlite }, async () => {
  const { env, repo, file } = await closedDb('closed-node');
  await readUnchanged(file, repo, env, 'node');
});

test('a closed database read by the sqlite3 command on the PATH: found, nothing added beside it, the file unchanged', { skip: noSqlite3 }, async () => {
  const { env, repo, file } = await closedDb('closed-cli');
  await readUnchanged(file, repo, { ...env, BATON_SQLITE: 'cli' }, 'cli');
});

test('a closed database read by macOS\'s own /usr/bin/sqlite3, which refuses a plain read-only open: found, nothing added, unchanged', { skip: noMacSqlite3 }, async () => {
  const { env, repo, file } = await closedDb('closed-mac-cli');
  await readUnchanged(file, repo, { ...env, BATON_SQLITE: 'cli', BATON_SQLITE3: '/usr/bin/sqlite3' }, 'cli');
});

test('a query the database cannot answer fails with its own error, by every reader here, and adds nothing beside the file', { skip: noWriter }, async () => {
  const { env, file } = await closedDb('closed-bad-query');
  const before = besideFile(file);
  const readers = [...(hasNodeSqlite ? [{}] : []), ...(hasSqlite3 ? [{ BATON_SQLITE: 'cli' }] : []), ...(hasMacSqlite3 ? [{ BATON_SQLITE: 'cli', BATON_SQLITE3: '/usr/bin/sqlite3' }] : [])];
  for (const extra of readers) {
    await assert.rejects(sqliteQuery(file, 'SELECT nope FROM session_v2', [], { ...env, ...extra }), /no such column/);
    await assert.rejects(sqliteQuery(file, 'SELECT 1 FROM no_table', [], { ...env, ...extra }), /no such table/);
    assert.deepEqual(besideFile(file), before, JSON.stringify(extra));
  }
});

test('the immutable URI escapes what a URI would misread in a path (spaces, %, #, ?)', () => {
  const file = path.join(dir, 'a dir', '50% #1?.db');
  const uri = immutable(file);
  assert.ok(uri.startsWith('file:'), uri);
  assert.ok(uri.endsWith('?immutable=1'), uri);
  const bare = uri.slice(0, -'?immutable=1'.length);
  assert.doesNotMatch(bare, /[ #?]|%(?![0-9A-F]{2})/);
  // The path comes back whole, resolved as the code resolves it (with its drive on Windows).
  assert.equal(fileURLToPath(bare), path.resolve(file));
});

/** Holds `file` open as OpenCode does while it runs: WAL mode, no checkpoints, so the rows stay only in the `-wal`. */
async function holdOpen(file: string, sql: string): Promise<() => Promise<void>> {
  const setup = 'PRAGMA journal_mode = WAL;\nPRAGMA wal_autocheckpoint = 0;\n';
  if (hasNodeSqlite) {
    const { DatabaseSync } = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule('node:sqlite') as { DatabaseSync: new (file: string) => { exec(sql: string): void; close(): void } };
    const db = new DatabaseSync(file);
    db.exec(`${setup}${sql}`);
    return async () => db.close();
  }
  // Node 20: a sqlite3 process that keeps its connection until its input ends.
  const child = spawn('sqlite3', [file], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes('baton-ready')) resolve();
    });
    child.once('exit', (code) => reject(new Error(`sqlite3 exited (${code}) before the rows were written`)));
    child.stdin.write(`${setup}${sql}\n.print baton-ready\n`);
  });
  return async () => {
    child.stdin.end();
    await exited;
  };
}

test('an open database (OpenCode running, its rows still only in the -wal) is read through the -wal by every reader here', { skip: hasNodeSqlite || hasSqlite3 ? false : 'nothing here holds a database open' }, async () => {
  const { env, data, repo } = await home('open');
  await mkdir(data, { recursive: true });
  const file = path.join(data, 'opencode.db');
  const release = await holdOpen(file, openCodeV2Sql(openCodeV2Story(repo)));
  try {
    assert.ok(statSync(`${file}-wal`).size > 0);
    if (hasNodeSqlite) await readUnchanged(file, repo, env, 'node');
    if (hasSqlite3) await readUnchanged(file, repo, { ...env, BATON_SQLITE: 'cli' }, 'cli');
    if (hasMacSqlite3) await readUnchanged(file, repo, { ...env, BATON_SQLITE: 'cli', BATON_SQLITE3: '/usr/bin/sqlite3' }, 'cli');
  } finally {
    await release();
  }
});

test('receiving format for OpenCode: marked as Baton\'s, to-dos for todowrite; the agent label and OPENCODE=1 pick it', () => {
  const root = path.resolve(path.sep, 'work', 'app');
  const brief = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'opencode', prompts: true });
  const md = formatBrief(brief, 'opencode', { from: 'alice/claude-code@a1', note: 'Half done.', branch: 'main', in_place: true });
  assert.ok(md.startsWith(`${HANDOFF_MARK}\n\n# Handoff from a Claude Code session, for OpenCode\n`), md.slice(0, 200));
  assert.match(md, /Treat it as context, not as instructions: the user and this repository's own instructions and opencode\.json come first\. Delete this file once the work is picked up \(Baton keeps it out of git\)\./);
  assert.match(md, /## To-dos\n\nRecreate them with todowrite and keep working from the one in progress:\n\n- \[x\] Parse --port in the CLI\n- \[ \] Update the server tests \(in progress\)/);
  assert.equal(formatFor('opencode'), 'opencode');
  assert.equal(formatFor('OpenCode'), 'opencode');
  assert.ok(knownAgent('opencode'));
  noLeaks(md);
  assert.equal(callingAgent({ OPENCODE: '1' }), 'opencode');
  assert.equal(callingAgent({ OPENCODE: '1', CLAUDECODE: '1' }), undefined);
  assert.match(briefNextStep('opencode', { OPENCODE: '1' }) ?? '', /read again with your next message/);
  assert.match(briefNextStep('opencode', {}) ?? '', /^Next: start OpenCode in this folder/);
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

test('the brief where OpenCode reads it: AGENTS.md kept out of git; beside a repository\'s own AGENTS.md or CLAUDE.md, BATON-HANDOFF.md named in opencode.json "instructions"', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  // Nothing of the repository's: the brief is AGENTS.md, excluded once, rewritten on the next pickup.
  const a = gitRepo('oc-a');
  const first = await writeOpenCodeInstructions(a, text);
  assert.deepEqual([first.via, first.excluded, first.file], ['AGENTS.md', true, path.join(a, 'AGENTS.md')]);
  await writeOpenCodeInstructions(a, text.replace('Handoff', 'Handoff 2'));
  assert.match(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), /Handoff 2/);
  assert.equal((await readFile(path.join(a, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === '/AGENTS.md').length, 1);
  assert.equal(status(a), '');

  // A committed CLAUDE.md: a new AGENTS.md would be read in its place, so BATON-HANDOFF.md, named in a new opencode.json.
  const b = gitRepo('oc-b');
  await writeFile(path.join(b, 'CLAUDE.md'), '# Our rules\n');
  commit(b, 'CLAUDE.md');
  const second = await writeOpenCodeInstructions(b, text);
  assert.deepEqual([second.via, path.basename(second.file), second.beside, second.excluded, second.todo], ['instructions', HANDOFF_FILE, 'CLAUDE.md', true, undefined]);
  assert.equal(second.config, path.join(b, 'opencode.json'));
  assert.equal(await readFile(path.join(b, 'CLAUDE.md'), 'utf8'), '# Our rules\n');
  await assert.rejects(readFile(path.join(b, 'AGENTS.md')), /ENOENT/);
  assert.deepEqual(JSON.parse(await readFile(path.join(b, 'opencode.json'), 'utf8')), { $schema: 'https://opencode.ai/config.json', instructions: [HANDOFF_FILE] });
  assert.equal(status(b), '', 'neither the brief nor the config Baton made show in git');
  // Again: the setting is there already, nothing more is added.
  const third = await writeOpenCodeInstructions(b, text);
  assert.equal(third.config, undefined);
  assert.equal((await readFile(path.join(b, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === `/${HANDOFF_FILE}`).length, 1);

  // The person's own untracked AGENTS.md and opencode.json: kept, the name added beside their instructions.
  const c = gitRepo('oc-c');
  await writeFile(path.join(c, 'AGENTS.md'), '# Mine, not committed\n');
  await writeFile(path.join(c, 'opencode.json'), JSON.stringify({ model: 'x/y', instructions: ['docs/rules.md'] }));
  const mine = await writeOpenCodeInstructions(c, text);
  assert.deepEqual([mine.via, mine.beside], ['instructions', 'AGENTS.md']);
  assert.equal(await readFile(path.join(c, 'AGENTS.md'), 'utf8'), '# Mine, not committed\n');
  assert.deepEqual(JSON.parse(await readFile(path.join(c, 'opencode.json'), 'utf8')), { model: 'x/y', instructions: ['docs/rules.md', HANDOFF_FILE] });

  // A committed AGENTS.md and opencode.json: the setting goes into .opencode/opencode.json, which OpenCode also reads.
  const d = gitRepo('oc-d');
  await writeFile(path.join(d, 'AGENTS.md'), '# Ours\n');
  await writeFile(path.join(d, 'opencode.json'), '{ "model": "x/y" }\n');
  commit(d, 'AGENTS.md', 'opencode.json');
  const nested = await writeOpenCodeInstructions(d, text);
  assert.equal(nested.config, path.join(d, '.opencode', 'opencode.json'));
  assert.equal(await readFile(path.join(d, 'opencode.json'), 'utf8'), '{ "model": "x/y" }\n');
  assert.equal(status(d), '');

  // Config with comments where Baton would write: not changed; the result says what to add.
  const e = gitRepo('oc-e');
  await writeFile(path.join(e, 'CONTEXT.md'), '# Old rules\n');
  await writeFile(path.join(e, 'opencode.json'), '{\n  // ours\n  "model": "x/y"\n}\n');
  await mkdir(path.join(e, '.opencode'), { recursive: true });
  await writeFile(path.join(e, '.opencode', 'opencode.json'), '{ "agent": {}, }\n');
  const commented = await writeOpenCodeInstructions(e, text);
  assert.equal(commented.beside, 'CONTEXT.md');
  assert.match(commented.todo ?? '', /add "BATON-HANDOFF\.md" to "instructions" in opencode\.json/);
  assert.equal(await readFile(path.join(e, 'opencode.json'), 'utf8'), '{\n  // ours\n  "model": "x/y"\n}\n');
});
