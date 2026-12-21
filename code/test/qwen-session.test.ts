import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, QWEN_FALLBACK, QWEN_LOCAL, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeQwenContext } from '../src/handoff.js';
import { qwenDisplay, qwenHome, qwenProjectName, qwenRuntimeDirs, qwenSessionFile } from '../src/qwen-session.js';
import { findSessions, geminiProjectHash, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { QWEN_ID, QWEN_OLD_ID, envelope, qwenOldSession, qwenSession, writeQwenSession } from './qwen-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Qwen Code sessions in a brief, and the brief written where Qwen Code reads project context: prompts (a message typed
 * while tools ran counts; notifications and a sub-agent's task do not), the todo_write list as the plan, applied edits
 * (a display in its DEFLATE envelope, a new file, a code-mode edit with its result only), every way a command ends
 * (Qwen Code's own verdict where its display has one, the `Exit Code:` line where only text came back), a sub-agent's
 * edits and commands in time order, `/branch` copies left out, an unanswered question; the older Gemini-format files;
 * finding a folder's sessions under QWEN_HOME / QWEN_RUNTIME_DIR / the runtimeOutputDir setting; the brief in
 * `.qwen/QWEN.local.md`, kept out of git, never over a file of the person's own. Every path is under a temp folder; no
 * real Qwen Code folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-qwen-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Qwen Code's folder is `<home>/.qwen` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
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
  return { env, h, repo };
}

function assertMain(rec: SessionRecord, repo: string, withSubagent: boolean): void {
  assert.equal(rec.agent, 'qwen');
  assert.equal(rec.id, QWEN_ID);
  assert.equal(rec.cwd, repo);
  // The prompt, and a message typed while tools ran; a notification is not the person.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.']);
  // The parent's to-do list: the sub-agent's own is not the session's plan.
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo_write');
  // Applied edits: a failed one changed nothing, a /branch copy ran elsewhere; a code-mode edit is named by its display.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'created'], ...(withSubagent ? [['lib/util.js', 'edited']] : []), ['src/x.js', 'edited']],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: true, exit: 1 },
    // The sub-agent's run, in time order: no display, the exit code from its text.
    ...(withSubagent ? [{ command: 'npm run lint', failed: false }] : []),
    // grep finding nothing exits 1, which Qwen Code itself calls completed.
    { command: 'grep -q TODO greet.js', failed: false },
    { command: 'npm run e2e', failed: false, unrecorded: true }, // in the background
    // `rm -rf dist` was declined: it never ran.
    { command: 'sleep 999', failed: true }, // timed out (its display in an envelope)
    { command: 'node slow.js', failed: false, unrecorded: true }, // stopped while it ran
    { command: 'git push --force origin main', failed: false, unrecorded: true }, // no result: the session ended
  ]);
  // The answered question is not open; the unanswered one and the last message's question are.
  assert.deepEqual(rec.questions, ['Which file holds the default greeting?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, withSubagent ? 17 : 14);
  assert.equal(rec.start, Date.parse('2026-12-20T09:00:02.000Z'));
}

test('a Qwen Code session with its sub-agent: prompts, the to-do list, applied edits, every way a command ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, h, repo } = await home('read');
  const runtime = path.join(h, '.qwen');
  const file = await writeQwenSession(runtime, qwenProjectName(repo), repo);
  // Parsed in memory: the main file alone.
  assertMain(parseSession('qwen', qwenSession(repo), repo), repo, false);
  // From disk: its sub-agent's file is read with it.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file]), [['qwen', QWEN_ID, file]]);
  assert.equal(found[0]!.children?.length, 1);
  const rec = await readSession(found[0]!, env);
  assertMain(rec, repo, true);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'ana/qwen@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Qwen Code session/);
  assert.match(md, /- `node test\.js` \(exit 1\)/);
  assert.match(md, /- `git push --force origin main` \(outcome not recorded by Qwen Code\)/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'qwen');
});

test('a display in its envelope is opened; a broken one is no display', () => {
  const display = { type: 'shell_result', exitCode: 2, outcome: 'failed' };
  assert.deepEqual(qwenDisplay(envelope(display)), display);
  assert.deepEqual(qwenDisplay(display), display);
  assert.equal(qwenDisplay({ $qwenDisplayEnvelope: 1, enc: 'deflate', data: 'not deflate' }), undefined);
  assert.equal(qwenDisplay({ $qwenDisplayEnvelope: 1, enc: 'gzip', data: '' }), undefined);
});

test('a session written before Qwen Code 0.4.0 (Gemini CLI\'s older format, `qwen` messages) is read by the Gemini reader', async () => {
  const { env, h, repo } = await home('old');
  const rec = parseSession('qwen', qwenOldSession(geminiProjectHash(repo)), repo);
  assert.equal(rec.agent, 'qwen');
  assert.equal(rec.id, QWEN_OLD_ID);
  assert.deepEqual(rec.prompts, ['Fix the parser.']);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['parser.js', 'edited']]);
  assert.deepEqual(rec.plan, [
    { step: 'fix the parser', status: 'completed' },
    { step: 'add a test', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo_write');
  assert.deepEqual(rec.commands, [{ command: 'npm test', failed: true, exit: 1 }]);
  assert.deepEqual(rec.questions, ['Should the parser accept tabs?']);
  // On disk: <global>/tmp/<SHA-256 of the folder>/chats/session-*.json, found and named by its file too.
  const chats = path.join(h, '.qwen', 'tmp', geminiProjectHash(repo), 'chats');
  await mkdir(chats, { recursive: true });
  const file = path.join(chats, 'session-2025-08-01T10-00-5d2f8e10.json');
  await writeFile(file, qwenOldSession(geminiProjectHash(repo)));
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id]), [['qwen', QWEN_OLD_ID]]);
  assert.deepEqual((await readSession(found[0]!, env)).commands, [{ command: 'npm test', failed: true, exit: 1 }]);
  const picked = await pickSession([], file, repo);
  assert.deepEqual([picked.agent, picked.id], ['qwen', QWEN_OLD_ID]);
  // A Gemini CLI file of the same older shape stays Gemini's.
  const gemini = path.join(dir, 'gemini-old.json');
  await writeFile(gemini, qwenOldSession('abc').replace(/"type": "qwen"/g, '"type": "gemini"'));
  assert.equal((await pickSession([], gemini, repo)).agent, 'gemini');
});

test('where Qwen Code keeps its sessions: QWEN_RUNTIME_DIR, the runtimeOutputDir setting (project over user, comments allowed), QWEN_HOME (~ and relative), else ~/.qwen; folder names', async () => {
  assert.equal(qwenProjectName('/home/ana/my app', 'darwin'), '-home-ana-my-app');
  assert.equal(qwenProjectName('C:\\Work\\App', 'win32'), 'c--work-app');
  assert.equal(qwenHome({ HOME: '/h' }, 'linux', '/p'), path.posix.join('/h', '.qwen'));
  assert.equal(qwenHome({ HOME: '/h', QWEN_HOME: '/q' }, 'darwin', '/p'), '/q');
  assert.equal(qwenHome({ HOME: '/h', QWEN_HOME: '~/q' }, 'darwin', '/p'), path.posix.join('/h', 'q'));
  assert.equal(qwenHome({ HOME: '/h', QWEN_HOME: 'q' }, 'linux', '/p'), path.posix.join('/p', 'q'));
  assert.equal(qwenHome({ USERPROFILE: 'C:\\Users\\a' }, 'win32', 'C:\\p'), path.win32.join('C:\\Users\\a', '.qwen'));
  assert.equal(qwenHome({ USERPROFILE: 'C:\\Users\\a', QWEN_HOME: '~\\q' }, 'win32', 'C:\\p'), path.win32.join('C:\\Users\\a', 'q'));
  assert.equal(qwenHome({ USERPROFILE: 'C:\\Users\\a', QWEN_HOME: 'q' }, 'win32', 'C:\\p'), path.win32.join('C:\\p', 'q'));
  // On disk, with the host's paths.
  const { h, repo } = await home('dirs');
  const env = { HOME: h, USERPROFILE: h };
  const global = path.join(h, '.qwen');
  assert.deepEqual(await qwenRuntimeDirs(repo, env), [global]);
  await mkdir(global, { recursive: true });
  await writeFile(path.join(global, 'settings.json'), '{\n  // mine\n  "advanced": { "runtimeOutputDir": "~/qwen-runtime" }\n}\n');
  assert.deepEqual(await qwenRuntimeDirs(repo, env), [path.join(h, 'qwen-runtime'), global]);
  await mkdir(path.join(repo, '.qwen'), { recursive: true });
  await writeFile(path.join(repo, '.qwen', 'settings.json'), '{ "advanced": { "runtimeOutputDir": "out/rt" } }');
  assert.deepEqual(await qwenRuntimeDirs(repo, env), [path.join(repo, 'out', 'rt'), global]);
  const rt = path.join(h, 'rt-env');
  assert.deepEqual(await qwenRuntimeDirs(repo, { ...env, QWEN_RUNTIME_DIR: rt }), [rt, path.join(repo, 'out', 'rt'), global]);
  assert.deepEqual(await qwenRuntimeDirs(repo, { ...env, QWEN_HOME: path.join(h, 'qh') }), [path.join(repo, 'out', 'rt'), path.join(h, 'qh')]);
  // BATON_QWEN_DIR replaces all of them; an environment that names no home folder takes this process's.
  assert.deepEqual(await qwenRuntimeDirs(repo, { ...env, BATON_QWEN_DIR: path.join(h, 'b') }), [path.join(h, 'b')]);
  if (process.env.BATON_QWEN_DIR) assert.deepEqual(await qwenRuntimeDirs(repo, {}), [process.env.BATON_QWEN_DIR]);
});

test('finding Qwen Code sessions: by the folder name and the folder the records name (a twin folder name is not taken), a folder inside the repository, QWEN_RUNTIME_DIR; by name, id or file; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo } = await home('find');
  const runtime = path.join(h, 'runtime');
  const e = { ...env, QWEN_RUNTIME_DIR: runtime };
  const now = Date.now();
  const main = await writeQwenSession(runtime, qwenProjectName(repo), repo, now - 60_000);
  // A session started in a folder inside the repository.
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerDir = path.join(runtime, 'projects', qwenProjectName(inner), 'chats');
  await mkdir(innerDir, { recursive: true });
  const innerFile = path.join(innerDir, '11111111-2222-4333-8444-555555555555.jsonl');
  await writeFile(innerFile, qwenSession(inner).replaceAll(QWEN_ID, '11111111-2222-4333-8444-555555555555'));
  await utimes(innerFile, now / 1000, now / 1000);
  // `app-x` folds into the same name as `app/x`... a session whose records name another folder is not this one's.
  const twin = path.join(runtime, 'projects', qwenProjectName(repo), 'chats', '99999999-2222-4333-8444-555555555555.jsonl');
  await writeFile(twin, qwenSession(path.join(h, 'elsewhere')));
  const found = await findSessions(repo, e);
  assert.deepEqual(found.map((s) => [s.agent, s.file]), [['qwen', innerFile], ['qwen', main]]);
  assert.equal((await pickSession(found, 'qwen', repo)).file, innerFile);
  assert.equal((await pickSession(found, '7c1e9a42', repo)).file, main);
  const byFile = await pickSession([], main, repo);
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['qwen', QWEN_ID, repo]);
  // A Claude Code transcript shares the record keys but holds message.content: not a Qwen Code session.
  const claude = path.join(dir, 'claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal(await qwenSessionFile(claude), null);
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // None here: the message says where Qwen Code's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'qwen', none.repo), /No Qwen Code session found for app\..*~\/\.qwen\/projects \(Qwen Code\).*QWEN_HOME \/ QWEN_RUNTIME_DIR/);
});

test('the briefs for Qwen Code: name, format, mark, the plan for todo_write; what to do next, from a terminal and from inside Qwen Code', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseSession('qwen', qwenSession(root), root);
  const brief = buildBrief(rec, { root, target: 'qwen', prompts: true });
  const md = formatBrief(brief, 'qwen', { from: 'ana/qwen@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Qwen Code session, for Qwen Code\n/);
  assert.match(md, /Picked up from ana\/qwen@m1, Qwen Code session `7c1e9a42`/);
  assert.match(md, /the user and this repository's own QWEN\.md, AGENTS\.md and settings come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with todo_write and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[ \] trim GREETING \(in progress\)/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'qwen' });
  assert.match(formatBrief(other, 'qwen', { from: 'ana/claude-code@m1' }), /# Handoff from a Claude Code session, for Qwen Code\n/);
  for (const [name, format] of [['qwen', 'qwen'], ['Qwen', 'qwen'], ['qwen-cli-mcp-client-baton', 'qwen'], ['qwen-code-mcp-client', 'qwen'], ['gemini', 'gemini'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('qwen', {}) ?? '', /^Next: start Qwen Code \(qwen\) in this folder, in a folder you trust.*\.qwen\/QWEN\.local\.md.*"read \.baton\/handoff\.md"/);
  assert.equal(callingAgent({ QWEN_CODE: '1' }), 'qwen');
  assert.equal(callingAgent({ QWEN_CODE: '1', GEMINI_CLI: '1' }), undefined);
  assert.match(briefNextStep('qwen', { QWEN_CODE: '1' }) ?? '', /^The brief is in Qwen Code's context files now .*read when a session starts/);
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

test('the brief where Qwen Code reads it: .qwen/QWEN.local.md beside the repository\'s QWEN.md and AGENTS.md, kept out of git; .baton/handoff.md beside the person\'s own QWEN.local.md; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const local = (repo: string) => path.join(repo, ...QWEN_LOCAL.split('/'));
  const fallback = (repo: string) => path.join(repo, ...QWEN_FALLBACK.split('/'));
  assert.deepEqual([QWEN_LOCAL, QWEN_FALLBACK], ['.qwen/QWEN.local.md', '.baton/handoff.md']);

  // Nothing of Qwen Code's: made with its folder, rewritten by a second resume, never committed; QWEN.md and AGENTS.md read too.
  const a = gitRepo('qc-a');
  await writeFile(path.join(a, 'QWEN.md'), '# Ours\n');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours too\n');
  commit(a, 'QWEN.md', 'AGENTS.md');
  const first = await writeQwenContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [local(a), 'local', true, ['QWEN.md', 'AGENTS.md']]);
  await writeQwenContext(path.join(a), text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(local(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'QWEN.md'), 'utf8'), '# Ours\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own QWEN.local.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('qc-b');
  await mkdir(path.join(b, '.qwen'), { recursive: true });
  await writeFile(local(b), '# Mine\n');
  const r = await writeQwenContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', []]);
  assert.equal(await readFile(local(b), 'utf8'), '# Mine\n');

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md.
  const c = gitRepo('qc-c');
  await writeFile(path.join(c, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeQwenContext(c, text)).beside, []);

  // A tracked QWEN.local.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const d = gitRepo('qc-d');
  await mkdir(path.join(d, '.qwen'), { recursive: true });
  await writeFile(local(d), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(d, QWEN_LOCAL);
  assert.equal((await writeQwenContext(d, text)).via, 'file');
  await writeFile(fallback(d), '# Theirs\n');
  await assert.rejects(writeQwenContext(d, text), /has a \.qwen\/QWEN\.local\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(d), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where Qwen Code looks.
  const f = gitRepo('qc-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeQwenContext(path.join(f, 'src'), text)).file, local(f));
});
