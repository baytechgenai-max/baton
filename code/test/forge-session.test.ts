import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { FORGE_CONTEXT, FORGE_FALLBACK, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent } from '../src/brief.js';
import { briefNextStep, writeForgeContext } from '../src/handoff.js';
import { forgeBaseDir, forgeTime, forgeWorkspaceId, forgeWorkspaceSql, rustPathHash } from '../src/forge-session.js';
import { findSessions, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { LEAKS } from './session-fixtures.js';
import { FORGE_BASE, FORGE_ID, FORGE_OTHER_ID, forgeRows, writeForgeDb } from './forge-fixtures.js';

/**
 * Forge sessions in a brief, and the brief written where Forge reads AGENTS.md: edits and commands from its tools'
 * results (failed and refused calls left out, every way a command ends), the plan from todo_write's incremental
 * updates, open questions and a last one, finding a checkout's sessions in `.forge.db` by Forge's workspace hash
 * (Rust's `Hash for Path`); AGENTS.md written unless the repository has its own (then .baton/handoff.md), kept out of
 * git. Every path is under a temp folder; no real Forge folder is read.
 */

const noWriter = sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false;
const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);
const hex = (v: bigint) => `0x${v.toString(16).padStart(16, '0')}`;

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-RENDERED', 'LEAK-FILE-BODY', 'LEAK-PLAN', 'LEAK-ANSWERED', 'LEAK-INTERRUPTED', 'LEAK-PIPED', 'LEAK-TASK', 'LEAK-OTHER', 'LEAK-TOOL-OUTPUT']) {
    assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  }
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-forge-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Forge's base folder inside it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; base: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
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
    BATON_CRUSH_DIR: path.join(h, 'crush-empty'),
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    BATON_KIMI_DIR: path.join(h, 'kimi'),
  };
  return { env, h, repo, base: path.join(h, '.forge') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'forge');
  assert.equal(rec.cwd, repo);
  assert.equal(rec.id, FORGE_ID);
  assert.deepEqual([rec.start, rec.end], [FORGE_BASE, FORGE_BASE + 60_000]);
  // The compaction summary, the pending-todos reminder and piped input are not prompts; raw_content is what was typed.
  assert.deepEqual(rec.prompts, ['make greet() ignore spaces around GREETING.', 'also add a test for empty input']);
  // todo_write sends changes by content: the last list applied, cancelled items gone.
  assert.deepEqual(rec.plan, [
    { step: 'trim GREETING in greet.js', status: 'completed' },
    { step: 'run the linter', status: 'in_progress' },
  ]);
  assert.equal(rec.planTool, 'todo_write');
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['NOTES.md', 'created'],
      ['greet.js', 'edited'], // write with overwrite, then patch
      ['src/avg.ts', 'edited'], // multi_patch
      ['old.txt', 'deleted'], // remove
      ['scratch.ts', 'edited'], // undo of a modification: restored
      ['made.ts', 'deleted'], // undo of a creation: removed
      ['plans/2026-12-20-greet-v1.md', 'created'], // plan
      ['src/sed.ts', 'command'], // sed -i, read off the command line
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false },
    { command: 'GREETING=hi node test.js', failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'node slow.js', failed: false, unrecorded: true }, // killed by a signal: no exit_code
    { command: 'npm run dev', failed: false, unrecorded: true }, // no result: the session ended with it running
    { command: "sed -i 's/a/b/' src/sed.ts", failed: false },
  ]);
  // `rm -rf build` was refused (permission_denied) and the empty command failed before running: neither is a run.
  // The answered followup is not open; the interrupted one is; the last message asks one more.
  assert.deepEqual(rec.questions, ['should the README mention GREETING too?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 25);
}

test('Forge\'s workspace hash is Rust\'s Hash for Path (DefaultHasher, SipHash-1-3 with zero keys): vectors from rustc, and Windows drive and separator rules', () => {
  const posix: [string, string][] = [
    ['', '0xbd60acb658c79e45'],
    ['/', '0xbd60acb658c79e45'],
    ['/a', '0x5efaa56e1b6d9df7'],
    ['/a/b', '0xe5f5d81d1bcc96f1'],
    ['/a/b/', '0xe5f5d81d1bcc96f1'],
    ['a/b', '0xe5f5d81d1bcc96f1'], // a relative path hashes as its components
    ['/a/./b', '0xe5f5d81d1bcc96f1'], // `.` is dropped
    ['/a/b//c', '0xda512403de630c20'],
    ['/a/b/c', '0xda512403de630c20'],
    ['/a/b/c/d', '0x2bd3442d061f64ba'],
    ['/a/b/c/d/e', '0xd46adf71f0a65e88'],
    ['/home/x/proj', '0xf28dfab5a270d417'],
    ['/with space/dir', '0x92029b006d6ab626'],
    ['/tmp/ünïcode/项目', '0x5881e56cb974b0db'],
    ['/a/../b', '0x2eac7dba4791980a'], // `..` is a component
    ['../a', '0xb8d086e93bb81a60'],
    ['./a', '0xd9127419e9f03fd2'],
    ['/a/bb', '0xdc22a20649eed65a'],
    ['/abcdefghij/klmnopqrst/uvwxyz', '0x7d77557e376da691'],
    ['C:/x/y', '0x059d924a1d354672'], // on Unix `C:` is a component
  ];
  for (const [p, want] of posix) assert.equal(hex(rustPathHash(p, 'linux')), want, p);
  // Over 16 components, the packed lengths rotate round: the usize wraps.
  assert.equal(hex(rustPathHash(Array.from({ length: 20 }, (_, i) => `d${i % 10}`).join('/'), 'linux')), '0x9b7b3dbe6b999959');
  assert.equal(hex(rustPathHash(Array.from({ length: 40 }, (_, i) => `component${i}`).join('/'), 'linux')), '0x137075fd09535527');

  // Windows: a drive prefix hashes as Prefix::Disk (discriminant 5, the letter upper-cased); / and \ both separate.
  assert.equal(rustPathHash('c:\\u\\app', 'win32'), rustPathHash('C:\\u\\app', 'win32'), 'drive letter upper-cased');
  assert.equal(rustPathHash('C:/u/app', 'win32'), rustPathHash('C:\\u\\app', 'win32'), '/ and \\ alike');
  assert.notEqual(rustPathHash('C:\\u\\app', 'win32'), rustPathHash('C:\\u\\app', 'linux'), 'a prefix is hashed on Windows');
  assert.equal(rustPathHash('C:\\u\\app\\.\\x', 'win32'), rustPathHash('C:\\u\\app\\x', 'win32'), '. dropped');
  assert.equal(forgeWorkspaceId('/a/b', 'linux'), 0xe5f5d81d1bcc96f1n);
  // SQLite holds the u64 as a signed i64.
  assert.equal(forgeWorkspaceSql(0xe5f5d81d1bcc96f1n), BigInt.asIntN(64, 0xe5f5d81d1bcc96f1n).toString());
  assert.ok(BigInt(forgeWorkspaceSql(0xe5f5d81d1bcc96f1n)) < 0n);
  assert.equal(forgeWorkspaceSql(5n), '5');
});

test('Forge\'s times: SQLite TIMESTAMP text (UTC), with or without a fraction, and Unix numbers', () => {
  assert.equal(forgeTime('2026-12-20 10:00:00'), Date.UTC(2026, 11, 20, 10, 0, 0));
  assert.equal(forgeTime('2026-12-20 10:00:00.123456789'), Date.UTC(2026, 11, 20, 10, 0, 0) + 123);
  assert.equal(forgeTime('2026-12-20T10:00:00Z'), Date.UTC(2026, 11, 20, 10, 0, 0));
  assert.equal(forgeTime(1766224800), 1766224800000);
  assert.equal(forgeTime(1766224800000), 1766224800000);
  assert.equal(forgeTime('not a time'), undefined);
  assert.equal(forgeTime(null), undefined);
});

test('a Forge session in .forge.db: prompts from raw_content, edits and commands from the tool results, todo_write\'s updates as the plan, open questions; outputs, file bodies and reasoning never read', { skip: noWriter }, async () => {
  const { env, h, repo, base } = await home('story');
  const db = await writeForgeDb(base, forgeRows(repo));
  assert.ok(db);
  // Only this folder's conversation: another folder's, the task sub-agent's (initiator "agent") and the one without a context are not listed.
  const sessions = await findSessions(repo, env);
  assert.deepEqual(
    sessions.map((s) => [s.agent, s.id, s.file, s.cwd]),
    [['forge', FORGE_ID, db, repo]],
  );
  const picked = await pickSession(sessions, 'forge', repo);
  const rec = await readSession(picked, env);
  assertStory(rec, repo);

  // The brief built from it never carries tool output, file content or the rest of the conversation; the plan is Forge's todo_write list.
  const brief = buildBrief(rec, { root: repo, target: 'forge', prompts: false });
  const text = formatBrief(brief, 'forge', { from: 'alice/claude-code@a1' });
  assert.match(text, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Forge session, for Forge\n/);
  assert.match(text, /Recreate them with todo_write and keep working from the one in progress:\n\n- \[x\] trim GREETING in greet\.js\n- \[ \] run the linter \(in progress\)/);
  assert.match(text, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(text, /Files the session changed: .*`NOTES\.md`.*/);
  noLeaks(text);
  noLeaks(JSON.stringify({ prompts: rec.prompts, plan: rec.plan, commands: rec.commands, questions: rec.questions }));
  // The temporary home is the one the database was written in.
  assert.ok(db.startsWith(h));
});

test('a Forge conversation in the older direct shape (no message wrapper, no raw_content): content is the prompt; a :command prompt; attempts to pick it by id', { skip: noWriter }, async () => {
  const { env, repo, base } = await home('older');
  const id = '11111111-2222-4333-8444-555555555555';
  const old = JSON.stringify({
    messages: [
      { text: { role: 'User', content: 'fix the build' } },
      { text: { role: 'Assistant', content: '', tool_calls: [{ name: 'Shell', call_id: null, arguments: '{"command":"npm run build"}' }] } },
      { tool: { name: 'shell', call_id: null, output: { is_error: false, values: [{ text: '<shell_output\n  command="npm run build"\n  shell="/bin/sh"\n  exit_code="2"\n>\n</shell_output>' }] } } },
      { text: { role: 'User', content: 'rendered', raw_content: { Command: { name: 'review', template: 'x', parameters: ['HEAD~1', 'src'] } } } },
      { text: { role: 'Assistant', content: 'All set.' } },
    ],
  });
  await writeForgeDb(base, [{ id, workspace: repo, context: old, created: Date.UTC(2026, 11, 20, 10, 0, 0) }]);
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => s.id), [id]);
  const rec = await readSession(await pickSession(sessions, 'latest', repo), env);
  assert.deepEqual(rec.prompts, ['fix the build', ':review HEAD~1 src']);
  // Arguments stored as a JSON string, and a result with no call_id: matched by name.
  assert.deepEqual(rec.commands, [{ command: 'npm run build', failed: true, exit: 2 }]);
  assert.equal(rec.toolCalls, 1);
  // By id, a prefix included; and the .forge.db path picks the newest session of this folder.
  assert.equal((await pickSession(sessions, id.slice(0, 8), repo)).id, id);
  const viaPath = await pickSession(sessions, path.join(base, '.forge.db'), repo);
  assert.equal(viaPath.id, id);
});

test('where Forge keeps .forge.db: ~/.forge, the legacy ~/forge when it exists, FORGE_CONFIG, and Baton\'s BATON_FORGE_DIR; an empty or unreadable database is said so', { skip: noWriter }, async () => {
  const p = path.posix;
  assert.equal(forgeBaseDir({ HOME: '/h' }, 'linux', '/p', () => false), p.join('/h', '.forge'));
  assert.equal(forgeBaseDir({ HOME: '/h' }, 'linux', '/p', (d) => d === p.join('/h', 'forge')), p.join('/h', 'forge'), 'the legacy folder wins when it exists');
  assert.equal(forgeBaseDir({ HOME: '/h', FORGE_CONFIG: '/custom/forge' }, 'linux', '/p', () => true), '/custom/forge');
  assert.equal(forgeBaseDir({ HOME: '/h', FORGE_CONFIG: 'rel/forge' }, 'linux', '/p', () => false), '/p/rel/forge', 'FORGE_CONFIG as Forge takes it: from where it starts');
  assert.equal(forgeBaseDir({ HOME: '/h', FORGE_CONFIG: '/c', BATON_FORGE_DIR: '/b' }, 'linux', '/p', () => true), '/b', 'BATON_FORGE_DIR replaces them all');
  assert.equal(forgeBaseDir({ HOME: 'C:\\Users\\u' }, 'win32', 'C:\\p', () => false), 'C:\\Users\\u\\.forge');
  assert.equal(forgeBaseDir({ USERPROFILE: 'C:\\Users\\u', FORGE_CONFIG: 'D:\\forge' }, 'win32', 'C:\\p', () => false), 'D:\\forge');

  // FORGE_CONFIG moves the database; a legacy ~/forge folder is read when FORGE_CONFIG is not set.
  const { env, h, repo } = await home('where');
  const custom = path.join(h, 'custom-forge');
  await writeForgeDb(custom, [{ id: FORGE_OTHER_ID, workspace: repo, context: JSON.stringify({ messages: [{ text: { role: 'User', content: 'in FORGE_CONFIG', raw_content: { Text: 'in FORGE_CONFIG' } } }] }), created: FORGE_BASE }]);
  assert.deepEqual((await findSessions(repo, env)).filter((s) => s.agent === 'forge'), [], 'nothing in ~/.forge');
  const withConfig = { ...env, FORGE_CONFIG: custom };
  const found = (await findSessions(repo, withConfig)).filter((s) => s.agent === 'forge');
  assert.deepEqual(found.map((s) => [s.id, s.file]), [[FORGE_OTHER_ID, path.join(custom, '.forge.db')]]);
  assert.deepEqual((await readSession(found[0]!, withConfig)).prompts, ['in FORGE_CONFIG']);

  // A database with no table of this shape, and a reader that is not there, say why nothing is read.
  const { env: env2, repo: repo2, base: base2 } = await home('broken');
  await mkdir(base2, { recursive: true });
  sqliteWriter()!(path.join(base2, '.forge.db'), 'CREATE TABLE other (x TEXT);');
  const broken = await findSessions(repo2, env2);
  assert.equal(broken.filter((s) => s.agent === 'forge').length, 0);
  assert.match(broken.unreadable ?? '', /Forge's \.forge\.db could not be read/);
  const { env: env3, repo: repo3, base: base3 } = await home('noreader');
  await writeForgeDb(base3, forgeRows(repo3));
  const none = await findSessions(repo3, { ...env3, BATON_SQLITE: 'none' });
  assert.equal(none.filter((s) => s.agent === 'forge').length, 0);
  assert.match(none.unreadableBy?.forge ?? '', /Forge keeps its sessions in \.forge\.db \(SQLite\); reading it needs Node 22\.13 or later/);
});

test('a .forge.db given by path: its newest session for this folder, else its newest at all; one that is not Forge\'s is refused', { skip: noWriter }, async () => {
  const { env, repo } = await home('bypath');
  const dbDir = path.join(repo, 'exported');
  const db = await writeForgeDb(dbDir, [
    ...forgeRows(path.join(dir, 'some-other-folder')),
    { id: 'aaaaaaaa-1111-4222-8333-444444444444', workspace: repo, context: JSON.stringify({ messages: [{ text: { role: 'User', content: 'mine', raw_content: { Text: 'mine' } } }] }), created: FORGE_BASE - 1000 },
  ]);
  assert.ok(db);
  const sessions = await findSessions(repo, env);
  // The database is not in Forge's folder: only what --from-session <path> finds is read.
  assert.equal(sessions.filter((s) => s.agent === 'forge').length, 0);
  const picked = await pickSession([], db, repo);
  assert.equal(picked.id, 'aaaaaaaa-1111-4222-8333-444444444444');
  assert.equal(picked.cwd, repo);
  // Not a Forge database: a file of that name that is not a SQLite database.
  const notForge = path.join(dbDir, 'fake', '.forge.db');
  await mkdir(path.dirname(notForge), { recursive: true });
  await writeFile(notForge, 'not sqlite');
  await assert.rejects(pickSession([], notForge, repo), /is not Forge's database \(a SQLite file named \.forge\.db\)/);
  const empty = path.join(repo, 'zero', '.forge.db');
  await mkdir(path.dirname(empty), { recursive: true });
  sqliteWriter()!(empty, 'CREATE TABLE conversations (conversation_id TEXT);');
  await assert.rejects(pickSession([], empty, repo), /has no Forge session with messages/);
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

test('the brief where Forge reads it: AGENTS.md at the top of the repository; with the repository\'s own, .baton/handoff.md; kept out of git; never over the repository\'s files; the format and next step for Forge', async () => {
  assert.equal(formatFor('forge'), 'forge');
  assert.equal(formatFor('forgecode'), 'forge');
  assert.ok(knownAgent('forge'));
  assert.match(briefNextStep('forge') ?? '', /^Next: start a new Forge session \(forge\) in this repository \(its AGENTS\.md files are read once, when the session first asks for them, so start a new session\): when the line above says AGENTS\.md, the new session has the brief with its AGENTS\.md files\. Otherwise tell Forge "read \.baton\/handoff\.md" in your first message\./);

  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string, name: string) => path.join(repo, ...name.split('/'));

  // Nothing of the repository's: AGENTS.md, rewritten by a second resume, never committed.
  const a = gitRepo('fg-a');
  const first = await writeForgeContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded], [target(a, FORGE_CONTEXT), 'agents', true]);
  assert.equal(await readFile(target(a, FORGE_CONTEXT), 'utf8'), text);
  await writeForgeContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a, FORGE_CONTEXT), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, FORGE_CONTEXT), 1);
  assert.equal(status(a), '');

  // The repository's own AGENTS.md (tracked or not) stays as it is: the brief is a plain file Forge is told to read.
  for (const [i, tracked] of [true, false].entries()) {
    const b = gitRepo(`fg-b${i}`);
    await writeFile(target(b, 'AGENTS.md'), '# Ours\n');
    if (tracked) commit(b, 'AGENTS.md');
    const rb = await writeForgeContext(b, text);
    assert.deepEqual([rb.file, rb.via, rb.excluded], [target(b, FORGE_FALLBACK), 'file', true]);
    assert.equal(await readFile(target(b, 'AGENTS.md'), 'utf8'), '# Ours\n');
    assert.equal(status(b), tracked ? '' : '?? AGENTS.md\n', 'only their own untracked file shows');
  }

  // A tracked AGENTS.md with Baton's mark is still never rewritten.
  const d = gitRepo('fg-d');
  await writeFile(target(d, FORGE_CONTEXT), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(d, FORGE_CONTEXT);
  assert.equal((await writeForgeContext(d, text)).via, 'file');
  assert.match(await readFile(target(d, FORGE_CONTEXT), 'utf8'), /# Tracked/);

  // Everything taken: nothing is written and the error says so.
  const e = gitRepo('fg-e');
  await writeFile(target(e, 'AGENTS.md'), '# Mine\n');
  await mkdir(path.join(e, '.baton'));
  await writeFile(target(e, FORGE_FALLBACK), '# Not ours\n');
  await assert.rejects(writeForgeContext(e, text), /Baton overwrites neither/);
  assert.match(await readFile(target(e, '.baton/handoff.md'), 'utf8'), /# Not ours/);
});
