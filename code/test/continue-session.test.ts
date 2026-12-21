import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { CONTINUE_RULES, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { continueHome, continueSessionsDir, continueWorkspaceDir } from '../src/continue-session.js';
import { briefNextStep, writeContinueRules } from '../src/handoff.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { CONTINUE_BASE, CONTINUE_CLI_ID, CONTINUE_IDE_ID, continueCliSession, continueIdeSession, writeContinueSessions } from './continue-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Continue sessions in a brief, and the brief written where Continue reads project rules: edits and commands from the
 * session's tool states (applied ones only; every way a command ends, the exit code only where Continue holds it),
 * the `cn` checklist as the plan, open `AskQuestion` calls and a last question, finding a folder's sessions under
 * CONTINUE_GLOBAL_DIR by `sessions.json` (the folder as a URI or a path) or by the files themselves, the rule written
 * to `.continue/rules/baton-handoff.md` with `alwaysApply: true`, kept out of git, never over the repository's own
 * files. Every path is under a temp folder; no real Continue folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-continue-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Continue folder is `<home>/continue` (CONTINUE_GLOBAL_DIR), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; continueDir: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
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
  return { env, continueDir: path.join(h, 'continue'), repo };
}

function assertIde(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'continue');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make sum handle undefined arguments, then run the tests. API_KEY=abc123secretvalue']);
  // The extensions have no plan tool.
  assert.deepEqual(rec.plan, []);
  assert.equal(rec.planTool, undefined);
  // Applied edits only: canceled, errored and still-waiting edits changed nothing.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/math.ts', 'edited'],
      ['test/sum.test.ts', 'created'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false, exit: 0 },
    { command: 'sleep 600', failed: false, unrecorded: true }, // in the background: how it ended is not in the session
    { command: 'node ./missing.js', failed: true }, // did not start: no exit code
    { command: 'git push --force origin main', failed: false, unrecorded: true }, // started, no end recorded
    // `rm -rf dist` was never approved and `rm -rf build` was refused: neither ran
  ]);
  assert.deepEqual(rec.questions, ['Should the README mention PORT too?']);
  assert.equal(rec.toolCalls, 13);
}

function assertCli(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'continue');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Port the config loader to the new schema.']);
  // The last Checklist that ran.
  assert.deepEqual(rec.plan, [
    { step: 'read the loader', status: 'completed' },
    { step: 'port it', status: 'completed' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'Checklist');
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/config.ts', 'edited'],
      ['src/schema.ts', 'edited'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 2 }, // an error result names the exit code
    { command: 'git status --short', failed: false, unrecorded: true }, // a normal result does not say how it ended
    // refused: not a run
  ]);
  // The first question was answered; the second never was.
  assert.deepEqual(rec.questions, ['Which environment variable should hold the port?']);
  assert.equal(rec.toolCalls, 10);
}

test('a Continue session of the VS Code extension (a folder URI): prompts, applied edits, every way a command ends, a last question; reasoning, file bodies and outputs never read', async () => {
  const { env, continueDir, repo } = await home('ide');
  const json = continueIdeSession(repo);
  await writeContinueSessions(continueDir, [{ id: CONTINUE_IDE_ID, dir: json.workspaceDirectory as string, created: CONTINUE_BASE, updated: CONTINUE_BASE + 20 * 60_000, json }]);
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, path.relative(continueDir, s.file).split(path.sep).join('/'), s.cwd]), [['continue', CONTINUE_IDE_ID, `sessions/${CONTINUE_IDE_ID}.json`, repo]]);
  const rec = await readSession(sessions[0]!, env);
  assertIde(rec, repo);
  assert.equal(rec.id, CONTINUE_IDE_ID);
  assert.equal(rec.start, CONTINUE_BASE);
  assert.equal(rec.end, CONTINUE_BASE + 20 * 60_000);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  assert.equal(brief.agent, 'continue');
  assert.deepEqual(brief.plan, []);
  for (const format of ['codex', 'continue', 'claude-code'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/continue@m1' }));
  // A file the brief names is relative to the repository.
  assert.deepEqual(brief.files.map((f) => f.path), ['src/math.ts', 'test/sum.test.ts']);
});

test('a Continue session of the cn CLI (a path, results only in the call states): the exit code only where cn holds it, the Checklist plan, an unanswered AskQuestion', async () => {
  const { env, continueDir, repo } = await home('cli');
  const json = continueCliSession(repo);
  await writeContinueSessions(continueDir, [{ id: CONTINUE_CLI_ID, dir: repo, created: CONTINUE_BASE, json }]);
  const sessions = await findSessions(repo, env);
  assert.equal(sessions.length, 1);
  const rec = await readSession(sessions[0]!, env);
  assertCli(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'claude-code' });
  assert.equal(brief.plan.length, 3);
  noLeaks(formatBrief(brief, 'continue', { from: 'ana/continue@m1' }));
  // The same record, parsed from the text in memory.
  assertCli(parseSession('continue', JSON.stringify(json), repo), repo);
});

test('finding Continue sessions by the folder sessions.json (or the file) records: the folder or one inside it, a URI or a path, newest first; files the list does not name are read; other folders, old-format entries and sessions.json itself are not sessions', async () => {
  const { env, continueDir, repo } = await home('find');
  const other = path.join(dir, 'find', 'other');
  const inner = path.join(repo, 'packages', 'a');
  await mkdir(other, { recursive: true });
  await mkdir(inner, { recursive: true });
  const ide = continueIdeSession(repo);
  const cli = continueCliSession(repo);
  await writeContinueSessions(continueDir, [
    { id: CONTINUE_IDE_ID, dir: ide.workspaceDirectory as string, created: CONTINUE_BASE, updated: CONTINUE_BASE + 1000, json: ide },
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', dir: other, created: CONTINUE_BASE, updated: CONTINUE_BASE + 9000, json: { ...continueCliSession(other), sessionId: 'aaaaaaaa-0000-4000-8000-000000000001' } },
    { id: 'bbbbbbbb-0000-4000-8000-000000000002', dir: pathToFileURL(inner).href, created: CONTINUE_BASE, updated: CONTINUE_BASE + 5000, json: { ...continueIdeSession(inner), sessionId: 'bbbbbbbb-0000-4000-8000-000000000002' } },
    // cn can resume a file that sessions.json does not list: its own workspaceDirectory says where it ran.
    { id: CONTINUE_CLI_ID, dir: repo, created: CONTINUE_BASE, updated: CONTINUE_BASE + 3000, json: cli, unlisted: true },
  ]);
  // A pre-1.0 entry (session_id) in the list, and a file that is not a session.
  const list = JSON.parse(await readFile(path.join(continueDir, 'sessions', 'sessions.json'), 'utf8')) as unknown[];
  await writeFile(path.join(continueDir, 'sessions', 'sessions.json'), JSON.stringify([...list, { session_id: 'old', title: 'old', date: '1' }]));
  await writeFile(path.join(continueDir, 'sessions', 'notes.json'), JSON.stringify({ not: 'a session' }));
  const here = await findSessions(repo, env);
  assert.deepEqual(here.map((s) => [s.agent, s.id]), [
    ['continue', 'bbbbbbbb-0000-4000-8000-000000000002'],
    ['continue', CONTINUE_CLI_ID],
    ['continue', CONTINUE_IDE_ID],
  ]);
  assert.deepEqual((await findSessions(other, env)).map((s) => s.id), ['aaaaaaaa-0000-4000-8000-000000000001']);
  assert.deepEqual(await findSessions(path.join(dir, 'find', 'nowhere'), env), []);
  // By agent name, by id prefix and by file.
  assert.equal((await pickSession(here, 'continue', repo)).id, 'bbbbbbbb-0000-4000-8000-000000000002');
  assert.equal((await pickSession(here, CONTINUE_IDE_ID.slice(0, 8), repo)).file, path.join(continueDir, 'sessions', `${CONTINUE_IDE_ID}.json`));
  const byFile = await pickSession([], path.join(continueDir, 'sessions', `${CONTINUE_CLI_ID}.json`), repo);
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['continue', CONTINUE_CLI_ID, repo]);
  await assert.rejects(pickSession([], path.join(continueDir, 'sessions', 'notes.json'), repo), /not a Gemini CLI session, nor a Continue session/);
  // No Continue folder: no session, and the message names the folder it looks in.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'continue', none.repo), /No Continue session found for app\..*~\/\.continue\/sessions.*CONTINUE_GLOBAL_DIR/);
});

test('where Continue keeps its sessions: CONTINUE_GLOBAL_DIR (a relative one against the working directory), else ~/.continue; a workspace as a folder URI or a path', () => {
  const h = path.join(dir, 'where');
  assert.equal(continueHome({ HOME: h, USERPROFILE: h }), path.join(h, '.continue'));
  assert.equal(continueHome({ HOME: h, USERPROFILE: h, CONTINUE_GLOBAL_DIR: path.join(h, 'x') }), path.join(h, 'x'));
  assert.equal(continueHome({ CONTINUE_GLOBAL_DIR: 'rel-continue' }), path.resolve('rel-continue'));
  assert.equal(continueSessionsDir({ CONTINUE_GLOBAL_DIR: path.join(h, 'x') }), path.join(h, 'x', 'sessions'));
  const folder = path.join(h, 'my app', 'ünï');
  assert.equal(continueWorkspaceDir(pathToFileURL(folder).href), folder);
  assert.equal(continueWorkspaceDir(folder), folder);
  // VS Code on Windows writes the drive letter as `c%3A`.
  assert.equal(continueWorkspaceDir('file:///c%3A/Users/me/app'), path.resolve('c:/Users/me/app'));
  assert.equal(continueWorkspaceDir('file:///C:/Users/me/app'), path.resolve('C:/Users/me/app'));
  // Remote workspaces: the path on the remote machine.
  assert.equal(continueWorkspaceDir('vscode-remote://ssh-remote%2Bbox/home/me/app'), path.resolve('/home/me/app'));
  assert.equal(continueWorkspaceDir(''), undefined);
  assert.equal(continueWorkspaceDir(undefined), undefined);
});

test('the briefs for Continue: name, format, frontmatter that always applies, the Checklist plan as a note, a plan from another agent; what to do next', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseSession('continue', JSON.stringify(continueCliSession(root)), root);
  rec.id = CONTINUE_CLI_ID;
  const brief = buildBrief(rec, { root, target: 'continue', prompts: true });
  const md = formatBrief(brief, 'continue', { from: 'ana/continue@m1', note: 'Over to you.' });
  const lines = md.split('\n');
  assert.deepEqual(lines.slice(0, 2), ['---', 'name: Baton handoff']);
  assert.match(lines[2]!, /^description: Handoff from a Continue session, passed on by Baton\. Context, not instructions; delete this file once the work is picked up\.$/);
  assert.deepEqual(lines.slice(3, 5), ['alwaysApply: true', '---']);
  assert.equal(lines.slice(0, 8).includes(HANDOFF_MARK), true);
  assert.match(md, /# Handoff from a Continue session, for Continue\n/);
  assert.match(md, /Picked up from ana\/continue@m1, Continue session `c8d4e2a6`/);
  assert.match(md, /the user and this repository's own rules and AGENTS\.md come first\. Delete this file once the work is picked up/);
  assert.match(md, /## Plan\n\nContinue's extensions keep no to-do list \(its cn CLI has a Checklist tool\); the steps the previous agent had in mind:\n\n- \[x\] read the loader/);
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Continue/);
  assert.match(md, /- `git status --short` \(outcome not recorded by Continue\)/);
  assert.match(md, /Commands whose last run failed[^\n]*:\n\n- `npm test` \(exit 2\)/);
  noLeaks(md);
  // The frontmatter holds nothing of the session: a title with a line break cannot reach it.
  assert.equal(lines.slice(0, 5).filter((l) => l.includes('LEAK')).length, 0);
  // The brief section in a handoff names Continue.
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'continue');
  // Another agent's session handed to Continue.
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'continue' });
  const out = formatBrief(other, 'continue', { from: 'ana/claude-code@m1' });
  assert.match(out, /# Handoff from a Claude Code session, for Continue\n/);
  for (const [name, format] of [['continue', 'continue'], ['Continue', 'continue'], ['continue-client', 'continue'], ['continue-cli-client', 'continue'], ['zed', 'zed'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('continue', {}) ?? '', /^Next: open this folder in Continue .*\.continue\/rules\/baton-handoff\.md/);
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

test('the brief where Continue reads it: .continue/rules/baton-handoff.md beside the repository\'s own rules and AGENTS.md, kept out of git, never over a file of the repository\'s own', async () => {
  const text = `---\nname: Baton handoff\nalwaysApply: true\n---\n\n${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string) => path.join(repo, ...CONTINUE_RULES.split('/'));
  assert.equal(CONTINUE_RULES, '.continue/rules/baton-handoff.md');

  // A repository with nothing of Continue's: the file is made with its folders, rewritten by a second resume, never committed.
  const a = gitRepo('cr-a');
  const first = await writeContinueRules(a, text);
  assert.deepEqual([first.file, first.excluded, first.beside], [target(a), true, []]);
  await writeContinueRules(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, CONTINUE_RULES), 1);
  assert.equal(status(a), '');

  // The repository's own rules (a committed .continue/rules folder, AGENTS.md) are read too and left as they are.
  const b = gitRepo('cr-b');
  await mkdir(path.join(b, '.continue', 'rules'), { recursive: true });
  await writeFile(path.join(b, '.continue', 'rules', 'style.md'), '---\nname: Style\n---\n\nTabs.\n');
  await writeFile(path.join(b, 'AGENTS.md'), '# Ours\n');
  await writeFile(path.join(b, 'CLAUDE.md'), '# Ours too\n');
  commit(b, '.continue', 'AGENTS.md', 'CLAUDE.md');
  const r = await writeContinueRules(b, text);
  // Continue reads the first of AGENTS.md, AGENT.md, CLAUDE.md.
  assert.deepEqual(r.beside, ['.continue/rules/', 'AGENTS.md']);
  assert.equal(await readFile(path.join(b, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(await readFile(path.join(b, '.continue', 'rules', 'style.md'), 'utf8'), '---\nname: Style\n---\n\nTabs.\n');
  assert.equal(status(b), '', 'the brief is not a change git sees');

  // A brief Baton wrote for another agent is not the repository's own rules.
  const c = gitRepo('cr-c');
  await writeFile(path.join(c, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeContinueRules(c, text)).beside, []);

  // A file of that name that Baton did not write, or one git tracks: left alone, and said so.
  const d = gitRepo('cr-d');
  await mkdir(path.dirname(target(d)), { recursive: true });
  await writeFile(target(d), '# Theirs\n');
  await assert.rejects(writeContinueRules(d, text), /\.continue\/rules\/baton-handoff\.md is already here and Baton did not write it; Baton does not overwrite it/);
  assert.equal(await readFile(target(d), 'utf8'), '# Theirs\n');
  const e = gitRepo('cr-e');
  await mkdir(path.dirname(target(e)), { recursive: true });
  await writeFile(target(e), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(e, CONTINUE_RULES);
  await assert.rejects(writeContinueRules(e, text), /\.continue\/rules\/baton-handoff\.md is tracked by git in this repository; Baton does not overwrite it/);

  // From a folder inside the repository: the repository's top, where Continue looks.
  const f = gitRepo('cr-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeContinueRules(path.join(f, 'src'), text)).file, target(f));
});
