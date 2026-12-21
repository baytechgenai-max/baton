import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { GOOSE_AGENTS, GOOSE_FALLBACK, GOOSE_HINTS, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, writeGooseHints } from '../src/handoff.js';
import { gooseDir, gooseTime, parseGooseSession, todoSteps } from '../src/goose-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';
import { GOOSE_BASE, GOOSE_CHILD_ID, GOOSE_ID, gooseChildMessages, gooseLegacyJsonl, gooseMessages, writeGooseDb, writeLegacy } from './goose-fixtures.js';
import type { GooseSessionRow } from './goose-fixtures.js';

/**
 * Goose sessions in a brief, and the brief written where Goose reads project hints: edits and commands from the
 * developer extension's own results (declined and refused calls left out, every way a command ends), the plan from the
 * todo extension's note, open elicitations and a last question, a sub-agent's work read with its parent, finding a
 * folder's sessions under BATON_GOOSE_DIR (sessions.db, an older schema, pre-1.10 .jsonl files), `.goosehints` written
 * unless the repository has its own (then AGENTS.md, then .baton/handoff.md), kept out of git. Every path is under a temp
 * folder; no real Goose folder is read.
 */

const noWriter = sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false;
const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-goose-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Goose data folder is `<home>/goose` (BATON_GOOSE_DIR), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; goose: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_ZED_DIR: path.join(h, 'zed'),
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
  return { env, goose: path.join(h, 'goose'), repo };
}

/** The story's rows: the session, its sub-agent, and sessions that must not be listed (another folder, hidden, empty). */
function rows(repo: string, extra: Partial<GooseSessionRow> = {}): GooseSessionRow[] {
  return [
    { id: GOOSE_ID, cwd: repo, messages: gooseMessages(), updated: 20 * 60, ...extra },
    { id: GOOSE_CHILD_ID, cwd: repo, type: 'sub_agent', parent: GOOSE_ID, messages: gooseChildMessages(), updated: 19 * 60 },
    { id: '20261220_3', cwd: path.join(repo, '..', 'elsewhere'), messages: gooseChildMessages() },
    { id: '20261220_4', cwd: repo, type: 'hidden', messages: gooseChildMessages(), updated: 30 * 60 },
    { id: '20261220_5', cwd: repo, messages: [], updated: 40 * 60 },
  ];
}

function assertStory(rec: SessionRecord, repo: string, withChild: boolean): void {
  assert.equal(rec.agent, 'goose');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['make sum handle empty arguments, then add a test', 'also run the linter']);
  // The last todo_write wins; its note's checklist is the plan.
  assert.deepEqual(rec.plan, [
    { step: 'fix sum', status: 'completed' },
    { step: 'add test', status: 'completed' },
    { step: 'run the linter', status: 'in_progress' },
    { step: 'update the docs', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo_write');
  // Results that say they ran: the failed write changed nothing, an overwrite is an edit, the legacy text_editor is an edit, `sed -i` is read off the command line.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/sum.ts', 'edited'],
      ['tests/sum.test.ts', 'created'],
      ['src/avg.ts', 'edited'],
      ['src/old.ts', 'edited'],
      ...(withChild ? [['lint-report.txt', 'created']] : []),
      ['src/sed.ts', 'command'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'cat src/sum.ts', failed: false },
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'sleep 600', failed: true }, // timed out: no exit code
    { command: 'npm run lint', failed: false },
    // `git push --force origin main` was declined and `rm -rf dist` refused: neither ran
    { command: 'npm run build', failed: false, unrecorded: true }, // no result: the session ended while it ran
    { command: "sed -i 's/a/b/' src/sed.ts", failed: false },
    { command: 'make', failed: false, unrecorded: true }, // a result with no exit code (a release that kept none)
    ...(withChild ? [{ command: 'npm run lint:deep', failed: true, exit: 2 }] : []),
  ]);
  // The first elicitation was answered; the second was not; the last message asks one more.
  assert.deepEqual(rec.questions, ['Should the README mention PORT too?', 'Do you want the tests split into two files?']);
  assert.equal(rec.toolCalls, 17);
}

test('a Goose session in sessions.db: prompts, edits and commands from the tools\' results, the todo note as the plan, open elicitations, a sub-agent read with its parent; reasoning, file bodies and outputs never read', { skip: noWriter }, async () => {
  const { env, goose, repo } = await home('story');
  const db = await writeGooseDb(goose, rows(repo));
  assert.ok(db);
  // The sub-agent, the hidden session, the other folder's and the empty one are not listed.
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['goose', GOOSE_ID, db, repo]]);
  assert.equal(sessions[0]!.modified, (GOOSE_BASE + 20 * 60) * 1000);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo, true);
  assert.equal(rec.id, GOOSE_ID);
  assert.equal(rec.start, GOOSE_BASE * 1000);
  assert.equal(rec.end, (GOOSE_BASE + 20 * 60) * 1000);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  assert.equal(brief.agent, 'goose');
  assert.equal(brief.plan.length, 4);
  for (const format of ['codex', 'goose', 'claude-code'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/goose@m1' }));
  // By agent name and by id prefix, as for the others.
  assert.equal((await pickSession(sessions, 'goose', repo)).id, GOOSE_ID);
  assert.equal((await pickSession(sessions, '20261220_1', repo)).id, GOOSE_ID);
});

test('a session database of an older Goose (no session_type, no parent_session_id) with times in milliseconds, and a file given by path', { skip: noWriter }, async () => {
  const { env, goose, repo } = await home('old-schema');
  const db = await writeGooseDb(goose, rows(repo, { millis: true }).slice(0, 1), true);
  assert.ok(db);
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id]), [['goose', GOOSE_ID]]);
  assert.equal(sessions[0]!.modified, (GOOSE_BASE + 20 * 60) * 1000);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo, false);
  assert.equal(rec.start, GOOSE_BASE * 1000, 'milliseconds are read as they are');
  // The database itself: its newest session; a file that is not one is refused.
  const picked = await pickSession([], db, repo);
  assert.deepEqual([picked.agent, picked.id, picked.file, picked.cwd], ['goose', GOOSE_ID, db, repo]);
  await writeFile(path.join(goose, 'sessions.db'), 'not sqlite');
  await assert.rejects(pickSession([], path.join(goose, 'sessions.db'), repo), /is not Goose's session database/);
});

test('a session before Goose 1.10 (sessions/<id>.jsonl): found by its folder, older tool shapes, and a database copy of the same id wins', async () => {
  const { env, goose, repo } = await home('legacy');
  const file = await writeLegacy(goose, '20250601_090000', gooseLegacyJsonl(repo));
  await writeLegacy(goose, '20250601_090001', gooseLegacyJsonl(path.join(dir, 'elsewhere'), '20250601_090001'));
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['goose', '20250601_090000', file, repo]]);
  const rec = await readSession(sessions[0]!, env);
  assert.equal(rec.agent, 'goose');
  assert.equal(rec.id, '20250601_090000');
  assert.deepEqual(rec.prompts, ['rename the helper']);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['src/helper.ts', 'edited']]);
  // The old shell kept no exit code: not recorded, never guessed.
  assert.deepEqual(rec.commands, [{ command: 'npm test', failed: false, unrecorded: true }]);
  assert.deepEqual(rec.questions, ['Should I update the changelog?']);
  assert.equal(rec.start, Date.UTC(2025, 5, 1, 9, 0, 0));
  // The same text parsed in memory, and a file given by path is told from Claude Code's and Codex's .jsonl.
  const parsed = parseSession('goose', await readFile(file, 'utf8'), repo);
  assert.deepEqual([parsed.prompts, parsed.commands], [rec.prompts, rec.commands]);
  assert.deepEqual(parseGooseSession(await readFile(file, 'utf8')).cwd, repo);
  const picked = await pickSession([], file, repo);
  assert.deepEqual([picked.agent, picked.id, picked.cwd], ['goose', '20250601_090000', repo]);
  const claude = path.join(dir, 'claude-like.jsonl');
  await writeFile(claude, `${JSON.stringify({ type: 'user', cwd: repo, sessionId: 's', message: { role: 'user', content: 'hi' } })}\n`);
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  if (noWriter) return;
  // The database wins over the file of the same id.
  await writeGooseDb(goose, [{ id: '20250601_090000', cwd: repo, messages: gooseMessages().slice(0, 1), updated: 5 }]);
  const both = await findSessions(repo, env);
  assert.deepEqual(both.map((s) => [s.id, path.basename(s.file)]), [['20250601_090000', 'sessions.db']]);
});

test('no Goose folder, no sessions; a database nobody can read says so', async () => {
  const { env, repo } = await home('none');
  assert.equal((await findSessions(repo, env)).filter((s) => s.agent === 'goose').length, 0);
  await assert.rejects(pickSession(await findSessions(repo, env), 'goose', repo), /No Goose session found for app\./);
  const sessions = await findSessions(path.join(dir, 'nowhere'), { ...env, BATON_GOOSE_DIR: path.join(dir, 'no-such-folder') });
  assert.equal(sessions.length, 0);
});

test('where Goose keeps its data: BATON_GOOSE_DIR, GOOSE_PATH_ROOT (absolute), %APPDATA% on Windows, else XDG_DATA_HOME / ~/.local/share', () => {
  const abs = (...p: string[]) => path.join(dir, ...p);
  assert.equal(gooseDir({ BATON_GOOSE_DIR: abs('x', 'goose'), GOOSE_PATH_ROOT: abs('r') }, 'linux'), abs('x', 'goose'));
  assert.equal(gooseDir({ GOOSE_PATH_ROOT: abs('root'), HOME: abs('h') }, 'linux'), path.join(abs('root'), 'data'));
  // A relative root is ignored, as Goose does.
  assert.equal(gooseDir({ GOOSE_PATH_ROOT: 'rel', HOME: abs('h') }, 'linux'), path.join(abs('h'), '.local', 'share', 'goose'));
  assert.equal(gooseDir({ HOME: abs('h') }, 'darwin'), path.join(abs('h'), '.local', 'share', 'goose'));
  assert.equal(gooseDir({ HOME: abs('h'), XDG_DATA_HOME: abs('xdg') }, 'linux'), path.join(abs('xdg'), 'goose'));
  assert.equal(gooseDir({ HOME: abs('h'), XDG_DATA_HOME: 'relative' }, 'linux'), path.join(abs('h'), '.local', 'share', 'goose'));
  assert.equal(gooseDir({ APPDATA: abs('roaming'), HOME: abs('h') }, 'win32'), path.join(abs('roaming'), 'Block', 'goose', 'data'));
  assert.equal(gooseDir({ USERPROFILE: abs('u') }, 'win32'), path.join(abs('u'), 'AppData', 'Roaming', 'Block', 'goose', 'data'));
});

test('times: Unix seconds or milliseconds, SQLite datetime() (UTC), RFC 3339; the todo note as a checklist', () => {
  const t = Date.UTC(2026, 11, 20, 10, 0, 0);
  assert.equal(gooseTime(t / 1000), t);
  assert.equal(gooseTime(t), t);
  assert.equal(gooseTime('2026-12-20 10:00:00'), t);
  assert.equal(gooseTime('2026-12-20T10:00:00Z'), t);
  assert.equal(gooseTime('2026-12-20T12:00:00+02:00'), t);
  assert.equal(gooseTime(''), undefined);
  assert.equal(gooseTime(null), undefined);
  assert.deepEqual(todoSteps('# Plan\n- [x] one\n* [ ] two\n3. three\n- ~~four~~\n- [-] five'), [
    { step: 'one', status: 'completed' },
    { step: 'two', status: 'pending' },
    { step: 'three', status: 'pending' },
    { step: 'four', status: 'completed' },
    { step: 'five', status: 'in_progress' },
  ]);
  assert.deepEqual(todoSteps('check the logs\nthen fix it'), [
    { step: 'check the logs', status: 'pending' },
    { step: 'then fix it', status: 'pending' },
  ]);
});

test('the briefs for Goose: name, format, the plan with a note that Goose keeps one free-text note; what to do next', () => {
  const root = path.join(dir, 'fmt', 'app');
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'goose' });
  const out = formatBrief(other, 'goose', { from: 'ana/claude-code@m1', note: 'Over to you.' });
  assert.equal(out.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  assert.match(out, /# Handoff from a Claude Code session, for Goose\n/);
  assert.match(out, /the user and this repository's own hints \(\.goosehints, AGENTS\.md\) come first\. Delete this file once the work is picked up/);
  assert.match(out, /## Plan\n\nGoose's todo extension keeps one free-text note \(`todo__todo_write` overwrites it whole\)[^\n]*:\n\n- \[/);
  noLeaks(out);
  // A Goose brief in a handoff names Goose.
  const rec = parseGooseSession(gooseLegacyJsonl(root), root);
  const brief = buildBrief(rec, { root, target: 'codex', prompts: true });
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'goose');
  const md = formatBrief(brief, 'codex', { from: 'ana/goose@m1' });
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Goose/);
  for (const [name, format] of [['goose', 'goose'], ['Goose', 'goose'], ['goose-cli', 'goose'], ['zed', 'zed'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('goose', {}) ?? '', /^Next: start Goose \(goose session, or its desktop app\) in this folder/);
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

test('the brief where Goose reads it: .goosehints; with the repository\'s own, AGENTS.md (Goose reads both), else .baton/handoff.md; kept out of git; never over the repository\'s own files', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string, name: string) => path.join(repo, ...name.split('/'));

  // Nothing of Goose's: `.goosehints`, rewritten by a second resume, never committed.
  const a = gitRepo('gh-a');
  const first = await writeGooseHints(a, text);
  assert.deepEqual([first.file, first.via, first.excluded], [target(a, GOOSE_HINTS), 'goosehints', true]);
  await writeGooseHints(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a, GOOSE_HINTS), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, GOOSE_HINTS), 1);
  assert.equal(status(a), '');

  // The repository's own AGENTS.md is not displaced: Goose reads it and `.goosehints` both.
  const b = gitRepo('gh-b');
  await writeFile(target(b, 'AGENTS.md'), '# Ours\n');
  commit(b, 'AGENTS.md');
  assert.equal((await writeGooseHints(b, text)).via, 'goosehints');
  assert.equal(await readFile(target(b, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(b), '');

  // The repository's own `.goosehints`, tracked or not: left alone; the brief goes to AGENTS.md, which Goose reads by default.
  for (const [i, tracked] of [true, false].entries()) {
    const c = gitRepo(`gh-c${i}`);
    await writeFile(target(c, GOOSE_HINTS), '# Our hints\n');
    if (tracked) commit(c, GOOSE_HINTS);
    const r = await writeGooseHints(c, text);
    assert.deepEqual([r.file, r.via, r.excluded], [target(c, GOOSE_AGENTS), 'agents', true]);
    assert.equal(await readFile(target(c, GOOSE_HINTS), 'utf8'), '# Our hints\n');
    assert.equal(await excluded(c, GOOSE_AGENTS), 1);
    assert.equal(status(c), tracked ? '' : `?? ${GOOSE_HINTS}\n`, 'only their own untracked file shows');
  }

  // Both of their own: a plain file Goose is told to read.
  const d = gitRepo('gh-d');
  await writeFile(target(d, GOOSE_HINTS), '# Our hints\n');
  await writeFile(target(d, 'AGENTS.md'), '# Our rules\n');
  commit(d, GOOSE_HINTS, 'AGENTS.md');
  const fb = await writeGooseHints(d, text);
  assert.deepEqual([fb.file, fb.via, fb.excluded], [target(d, GOOSE_FALLBACK), 'file', true]);
  assert.equal(await readFile(target(d, 'AGENTS.md'), 'utf8'), '# Our rules\n');
  assert.equal(status(d), '');

  // A brief Baton wrote for another agent (AGENTS.md for OpenCode) is not the repository's own: it is replaced.
  const e = gitRepo('gh-e');
  await writeFile(target(e, GOOSE_HINTS), '# Our hints\n');
  await writeFile(target(e, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.equal((await writeGooseHints(e, text)).via, 'agents');
  assert.match(await readFile(target(e, 'AGENTS.md'), 'utf8'), /^<!-- baton-handoff/);
  assert.ok(!(await readFile(target(e, 'AGENTS.md'), 'utf8')).includes('For OpenCode'));

  // Everything taken, or tracked: nothing is written and the error says so.
  const f = gitRepo('gh-f');
  await writeFile(target(f, GOOSE_HINTS), '# Our hints\n');
  await writeFile(target(f, 'AGENTS.md'), '# Our rules\n');
  await mkdir(path.join(f, '.baton'));
  await writeFile(target(f, GOOSE_FALLBACK), '# Not ours\n');
  await assert.rejects(writeGooseHints(f, text), /Baton overwrites none of them/);
  const g = gitRepo('gh-g');
  await writeFile(target(g, GOOSE_HINTS), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(g, GOOSE_HINTS);
  assert.equal((await writeGooseHints(g, text)).via, 'agents', 'a tracked .goosehints is never rewritten, even one with our mark');
  assert.match(await readFile(target(g, GOOSE_HINTS), 'utf8'), /# Tracked/);
});
