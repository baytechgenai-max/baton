import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { CRUSH_FALLBACK, CRUSH_LOCAL, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeCrushContext } from '../src/handoff.js';
import { crushDataDirs, crushGlobalConfigDir, crushGlobalDataDir, crushRunEnd, crushTime } from '../src/crush-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';
import { CRUSH_BASE, CRUSH_CHILD_ID, CRUSH_ID, CRUSH_LAST_TODOS, CRUSH_OLDER_ID, crushRows, writeCrushDb } from './crush-fixtures.js';

/**
 * Crush sessions in a brief, and the brief written where Crush reads project context: edits and commands from its tools'
 * results (refused and failed calls left out, every way a command ends, background jobs by their later output), the plan
 * from the todos tool (and `sessions.todos`), open questions and a last one, a sub-agent's work read with its parent,
 * finding a checkout's sessions in `.crush/crush.db` and wherever projects.json, CRUSH_DATA_DIR or data_directory put
 * them; CRUSH.local.md written unless the person has their own (then .baton/handoff.md), kept out of git. Every path is
 * under a temp folder; no real Crush folder is read.
 */

const noWriter = sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false;
const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-crush-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Crush's global folders inside it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; data: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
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
  return { env, h, repo, data: path.join(repo, '.crush') };
}

function assertStory(rec: SessionRecord, repo: string, withChild: boolean): void {
  assert.equal(rec.agent, 'crush');
  assert.equal(rec.cwd, repo);
  // The summary, the re-sent prompt after it, the hidden continuation, the job report and the `!` command are not prompts.
  assert.deepEqual(rec.prompts, ['make sum handle empty arguments, then add a test', 'also run the linter']);
  assert.deepEqual(
    rec.plan,
    CRUSH_LAST_TODOS.map((t) => ({ step: t.content, status: t.status })),
  );
  assert.equal(rec.planTool, 'todos');
  // Results that say they ran: the refused write and the failed edit changed nothing; `File created` (inside the `<result>` wrapper) is a new file; write is an edit.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/sum.ts', 'edited'],
      ['tests/sum.test.ts', 'created'],
      ['docs/usage.md', 'edited'],
      ['src/avg.ts', 'edited'],
      ['src/avg.test.ts', 'created'], // multiedit whose first edit made the file
      ...(withChild ? [['lint-report.txt', 'edited']] : []),
      ['src/sed.ts', 'command'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'cat src/sum.ts', failed: false },
    { command: 'npm test', failed: true, exit: 1 },
    // `git push --force origin main` was refused: it never ran
    { command: 'npm run build', failed: false, unrecorded: true }, // no result: the session ended while it ran
    { command: 'ls dist', failed: false }, // `no output`: exited 0
    { command: 'npm run dev', failed: false }, // in the background; its job's report says it completed
    { command: 'sleep 600', failed: false, unrecorded: true }, // interrupted
    { command: 'node scripts/check.js', failed: false, unrecorded: true }, // last line `Error: ...`: stderr or Crush's verdict
    { command: 'npm run long', failed: true, exit: 2 }, // moved to the background; job_output read its end
    { command: 'git status', failed: false }, // the person's `!` command
    { command: "sed -i 's/a/b/' src/sed.ts", failed: false },
    ...(withChild ? [{ command: 'npm run lint:deep', failed: true, exit: 2 }] : []),
  ]);
  // The first question was answered; the second was cancelled; the last message asks one more.
  assert.deepEqual(rec.questions, ['Should the README mention PORT too?', 'Do you want the tests split into two files?']);
  assert.equal(rec.toolCalls, 23);
}

test('a Crush session in .crush/crush.db: prompts, edits and commands from the tools\' results, the todos as the plan, open questions, a sub-agent read with its parent; reasoning, file bodies and outputs never read', { skip: noWriter }, async () => {
  const { env, repo, data } = await home('story');
  const db = await writeCrushDb(data, crushRows(repo));
  assert.ok(db);
  // The sub-agent's and the title session are not listed, nor the empty one; the older one is.
  const sessions = await findSessions(repo, env);
  assert.deepEqual(
    sessions.map((s) => [s.agent, s.id, s.file, s.cwd]),
    [
      ['crush', CRUSH_ID, db, repo],
      ['crush', CRUSH_OLDER_ID, db, repo],
    ],
  );
  assert.equal(sessions[0]!.modified, (CRUSH_BASE + 20 * 60) * 1000);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo, true);
  assert.equal(rec.id, CRUSH_ID);
  assert.equal(rec.start, CRUSH_BASE * 1000);
  assert.equal(rec.end, (CRUSH_BASE + 20 * 60) * 1000);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  assert.equal(brief.agent, 'crush');
  assert.equal(brief.plan.length, 4);
  for (const format of ['codex', 'crush', 'claude-code'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/crush@m1' }));
  const md = formatBrief(brief, 'codex', { from: 'ana/crush@m1' });
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Crush/);
  // By agent name and by id prefix, as for the others; the sub-agent's id is not a session of its own.
  assert.equal((await pickSession(sessions, 'crush', repo)).id, CRUSH_ID);
  assert.equal((await pickSession(sessions, '5f0c2a9e', repo)).id, CRUSH_ID);
  assert.ok(!sessions.some((s) => s.id === CRUSH_CHILD_ID));
});

test('a database of an older Crush (the first migration: no todos, no is_summary_message), and the file given by path', { skip: noWriter }, async () => {
  const { env, repo, data } = await home('old-schema');
  const db = await writeCrushDb(data, crushRows(repo, true), true);
  assert.ok(db);
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id]), [['crush', CRUSH_ID], ['crush', CRUSH_OLDER_ID]]);
  const rec = await readSession(sessions[0]!, env);
  // The plan comes from the last todos call (no sessions.todos column); the rest is the same.
  assertStory(rec, repo, true);
  // The database itself: its newest session, its folder the one that holds .crush; a file that is not one is refused.
  const picked = await pickSession([], db, path.join(dir, 'elsewhere'));
  assert.deepEqual([picked.agent, picked.id, picked.file, picked.cwd], ['crush', CRUSH_ID, db, repo]);
  await writeFile(db, 'not sqlite');
  await assert.rejects(pickSession([], db, repo), /is not Crush's database/);
});

test('where Crush keeps a checkout\'s sessions: .crush, the data dirs projects.json lists for it or a folder inside it, CRUSH_DATA_DIR, data_directory; BATON_CRUSH_DIR alone when set', { skip: noWriter }, async () => {
  const { env, h, repo } = await home('where');
  // A sub-folder Crush ran in (its own .crush), listed in projects.json; another project's entry is not ours.
  const pkg = path.join(repo, 'pkg');
  await mkdir(env.CRUSH_GLOBAL_DATA!, { recursive: true });
  await writeFile(
    path.join(env.CRUSH_GLOBAL_DATA!, 'projects.json'),
    JSON.stringify({ projects: [{ path: pkg, data_dir: path.join(pkg, '.crush'), last_accessed: '2026-12-20T10:00:00Z' }, { path: path.join(h, 'other'), data_dir: path.join(h, 'other', '.crush'), last_accessed: '2026-12-20T10:00:00Z' }] }),
  );
  await writeFile(path.join(repo, '.crush.json'), JSON.stringify({ options: { data_directory: 'state/crush' } }));
  const dirs = await crushDataDirs(repo, { ...env, CRUSH_DATA_DIR: 'alt' });
  assert.deepEqual(
    dirs.map((d) => [rel(repo, d.dir), rel(repo, d.cwd)]),
    [
      ['pkg/.crush', 'pkg'],
      ['alt', ''],
      ['state/crush', ''],
      ['.crush', ''],
    ],
  );
  // Only the sub-folder's database exists: its sessions, with their folder.
  const db = await writeCrushDb(path.join(pkg, '.crush'), crushRows(pkg).slice(0, 1));
  assert.ok(db);
  await writeCrushDb(path.join(h, 'other', '.crush'), crushRows(path.join(h, 'other')).slice(0, 1));
  const sessions = (await findSessions(repo, env)).filter((s) => s.agent === 'crush');
  assert.deepEqual(sessions.map((s) => [s.id, s.file, s.cwd]), [[CRUSH_ID, db, pkg]]);
  // data_directory in crush.json (below .crush.json), and in Crush's global configs.
  await rm(path.join(repo, '.crush.json'));
  await writeFile(path.join(repo, 'crush.json'), JSON.stringify({ options: { data_directory: '~/crush-state' } }));
  assert.ok((await crushDataDirs(repo, env)).some((d) => d.dir === path.join(h, 'crush-state')));
  await rm(path.join(repo, 'crush.json'));
  await mkdir(env.CRUSH_GLOBAL_CONFIG!, { recursive: true });
  await writeFile(path.join(env.CRUSH_GLOBAL_CONFIG!, 'crush.json'), JSON.stringify({ options: { data_directory: '.state' } }));
  assert.ok((await crushDataDirs(repo, env)).some((d) => d.dir === path.join(repo, '.state')));
  // BATON_CRUSH_DIR names the one data dir to read.
  assert.deepEqual(await crushDataDirs(repo, { ...env, BATON_CRUSH_DIR: path.join(h, 'mine') }), [{ dir: path.join(h, 'mine'), cwd: repo }]);
});

test('no Crush database, no sessions; the message names Crush', async () => {
  const { env, repo } = await home('none');
  assert.equal((await findSessions(repo, env)).filter((s) => s.agent === 'crush').length, 0);
  await assert.rejects(pickSession(await findSessions(repo, env), 'crush', repo), /No Crush session found for app\./);
});

test('Crush\'s global folders: CRUSH_GLOBAL_DATA / XDG_DATA_HOME / %LOCALAPPDATA% / ~/.local/share; CRUSH_GLOBAL_CONFIG / XDG_CONFIG_HOME / ~/.config (Windows too)', () => {
  assert.equal(crushGlobalDataDir({ CRUSH_GLOBAL_DATA: '/d', XDG_DATA_HOME: '/x', HOME: '/h' }, 'linux'), '/d');
  assert.equal(crushGlobalDataDir({ XDG_DATA_HOME: '/x', HOME: '/h' }, 'darwin'), path.posix.join('/x', 'crush'));
  assert.equal(crushGlobalDataDir({ HOME: '/h' }, 'darwin'), path.posix.join('/h', '.local', 'share', 'crush'));
  assert.equal(crushGlobalDataDir({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', USERPROFILE: 'C:\\Users\\u' }, 'win32'), path.win32.join('C:\\Users\\u\\AppData\\Local', 'crush'));
  assert.equal(crushGlobalDataDir({ USERPROFILE: 'C:\\Users\\u' }, 'win32'), path.win32.join('C:\\Users\\u', 'AppData', 'Local', 'crush'));
  assert.equal(crushGlobalConfigDir({ CRUSH_GLOBAL_CONFIG: '/c', HOME: '/h' }, 'linux'), '/c');
  assert.equal(crushGlobalConfigDir({ XDG_CONFIG_HOME: '/x', HOME: '/h' }, 'linux'), path.posix.join('/x', 'crush'));
  assert.equal(crushGlobalConfigDir({ HOME: '/h' }, 'darwin'), path.posix.join('/h', '.config', 'crush'));
  assert.equal(crushGlobalConfigDir({ USERPROFILE: 'C:\\Users\\u' }, 'win32'), path.win32.join('C:\\Users\\u', '.config', 'crush'));
});

test('how a command ended, from Crush\'s own last line; times in seconds or milliseconds', () => {
  assert.deepEqual(crushRunEnd('no output'), { failed: false, exit: 0 });
  assert.deepEqual(crushRunEnd('ok\n\n<cwd>/w</cwd>'), { failed: false, exit: 0 });
  assert.deepEqual(crushRunEnd('boom\nExit code 3\n\n<cwd>C:/w</cwd>'), { failed: true, exit: 3 });
  assert.deepEqual(crushRunEnd('\nExit code 1'), { failed: true, exit: 1 });
  assert.deepEqual(crushRunEnd('partial\nCommand was aborted before completion'), { failed: false, unrecorded: true });
  assert.deepEqual(crushRunEnd('Error: exec: "x": not found'), { failed: false, unrecorded: true });
  const t = Date.UTC(2026, 11, 20, 10, 0, 0);
  assert.equal(crushTime(t / 1000), t);
  assert.equal(crushTime(t), t);
  assert.equal(crushTime(String(t / 1000)), t);
  assert.equal(crushTime(0), undefined);
  assert.equal(crushTime(null), undefined);
});

test('the briefs for Crush: name, format, the to-dos for its todos tool; what to do next, from a terminal and from inside Crush', () => {
  const root = path.join(dir, 'fmt', 'app');
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'crush' });
  const out = formatBrief(other, 'crush', { from: 'ana/claude-code@m1', note: 'Over to you.' });
  assert.equal(out.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  assert.match(out, /# Handoff from a Claude Code session, for Crush\n/);
  assert.match(out, /the user and this repository's own context files \(AGENTS\.md, CRUSH\.md\) and config come first\. Delete this file once the work is picked up/);
  assert.match(out, /## To-dos\n\nRecreate them with todos and keep working from the one in progress:\n\n- \[/);
  noLeaks(out);
  assert.throws(() => parseSession('crush', '{}'), /rows of its crush\.db/);
  for (const [name, format] of [['crush', 'crush'], ['Crush', 'crush'], ['crush-cli', 'crush'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('crush', {}) ?? '', /^Next: start Crush \(crush\) at the top of this repository/);
  // Crush marks every shell it starts with CRUSH=1, AGENT=crush, AI_AGENT=crush.
  const inside = { CRUSH: '1', AGENT: 'crush', AI_AGENT: 'crush' };
  assert.equal(callingAgent(inside), 'crush');
  assert.equal(callingAgent({ CRUSH: '1' }), undefined, 'CRUSH=1 alone may be anything');
  assert.match(briefNextStep('crush', inside) ?? '', /^The brief is in Crush's context files now/);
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

test('the brief where Crush reads it: CRUSH.local.md beside the repository\'s own context files; with the person\'s own, .baton/handoff.md; kept out of git; never over their files', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string, name: string) => path.join(repo, ...name.split('/'));

  // Nothing of Crush's: CRUSH.local.md, rewritten by a second resume, never committed.
  const a = gitRepo('cr-a');
  const first = await writeCrushContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [target(a, CRUSH_LOCAL), 'local', true, []]);
  await writeCrushContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a, CRUSH_LOCAL), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, CRUSH_LOCAL), 1);
  assert.equal(status(a), '');

  // The repository's own AGENTS.md and CRUSH.md stay as they are: Crush reads them too.
  const b = gitRepo('cr-b');
  await writeFile(target(b, 'AGENTS.md'), '# Ours\n');
  await writeFile(target(b, 'CRUSH.md'), '# Our Crush notes\n');
  commit(b, 'AGENTS.md', 'CRUSH.md');
  const rb = await writeCrushContext(b, text);
  assert.deepEqual([rb.via, rb.beside], ['local', ['AGENTS.md', 'CRUSH.md']]);
  assert.equal(await readFile(target(b, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(b), '');

  // The person's own personal file, tracked or not, in any letter case Crush reads: left alone; the brief is a plain file.
  for (const [i, [name, tracked]] of ([['CRUSH.local.md', true], ['CRUSH.local.md', false], ['crush.local.md', false]] as const).entries()) {
    const c = gitRepo(`cr-c${i}`);
    await writeFile(target(c, name), '# My notes\n');
    if (tracked) commit(c, name);
    const r = await writeCrushContext(c, text);
    assert.deepEqual([r.file, r.via, r.excluded], [target(c, CRUSH_FALLBACK), 'file', true]);
    assert.equal(await readFile(target(c, name), 'utf8'), '# My notes\n');
    assert.equal(status(c), tracked ? '' : `?? ${name}\n`, 'only their own untracked file shows');
  }

  // A tracked CRUSH.local.md with our mark is still never rewritten.
  const d = gitRepo('cr-d');
  await writeFile(target(d, CRUSH_LOCAL), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(d, CRUSH_LOCAL);
  assert.equal((await writeCrushContext(d, text)).via, 'file');
  assert.match(await readFile(target(d, CRUSH_LOCAL), 'utf8'), /# Tracked/);

  // Everything taken: nothing is written and the error says so.
  const e = gitRepo('cr-e');
  await writeFile(target(e, CRUSH_LOCAL), '# Mine\n');
  await mkdir(path.join(e, '.baton'));
  await writeFile(target(e, CRUSH_FALLBACK), '# Not ours\n');
  await assert.rejects(writeCrushContext(e, text), /Baton overwrites neither/);
});
