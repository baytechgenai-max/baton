import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DEEPCODE_CONTEXT, DEEPCODE_FALLBACK, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeDeepCodeContext } from '../src/handoff.js';
import { deepCodeDir, deepCodeProjectCode, deepCodeSessionFile, parseDeepCodeSession } from '../src/deepcode-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { DEEPCODE_ID, deepCodeLines, deepCodeStory, writeDeepCodeSession } from './deepcode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Deep Code CLI sessions in a brief, and the brief written where Deep Code CLI reads project context: prompts (an
 * answers message and a follow-up note are not prompts), the UpdatePlan markdown list as the plan, applied edits (a new
 * file by write's type), every way a command ends (background runs by their completion message), refused and invalid
 * calls left out, open questions; finding a folder's sessions by its project code and sessions-index.json; the brief
 * in `.deepcode/AGENTS.md`, kept out of git, never over a file of the person's own. Every path is under a temp folder;
 * no real Deep Code CLI folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-deepcode-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Deep Code CLI's folder is `<home>/.deepcode` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; deepcode: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    BATON_CRUSH_DIR: path.join(h, 'crush'),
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
    BATON_KIMI_DIR: path.join(h, 'kimi'),
  };
  return { env, h, repo, deepcode: path.join(h, '.deepcode') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'deepcode');
  assert.equal(rec.cwd, repo);
  // The prompts; an answers message, a tool follow-up note and system prompts are not the person's.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.']);
  // The UpdatePlan markdown list: [x] done, [>] in progress, [ ] to do.
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'UpdatePlan');
  // Applied edits only: the failed and the refused ones changed nothing; a new file stays created after an edit.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'created']],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false }, // `Bash`, aliased to `bash`
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'npm run lint -- --fix', failed: false, unrecorded: true }, // no result: the session went on
    { command: 'sleep 999', failed: true }, // timed out: no exit code
    { command: 'node hang.js', failed: true }, // terminated by a signal: no exit code
    // `rm -rf dist` was refused, `git push --force` not authorized, a call without `command` invalid: they never ran.
    { command: 'npm run e2e', failed: false }, // background: its completion message says completed
    { command: 'npm run build', failed: true, exit: 2 }, // background: failed with exit code 2
    { command: 'npm run serve', failed: false, unrecorded: true }, // background: nobody saw it end
  ]);
  // The answered question is not open; the open one and the last message's question are.
  assert.deepEqual(rec.questions, ['Keep the flag on by default?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 23);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:01.000Z'));
}

test('a Deep Code CLI session: prompts, the UpdatePlan markdown plan, applied edits, every way a command ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, deepcode } = await home('read');
  const file = await writeDeepCodeSession(deepcode, repo, DEEPCODE_ID, deepCodeStory(repo));
  // Parsed in memory.
  assertStory(parseSession('deepcode', deepCodeLines(deepCodeStory(repo)), repo), repo);
  // From disk.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.filter((s) => s.agent === 'deepcode').map((s) => [s.agent, s.id, s.file, s.cwd]), [['deepcode', DEEPCODE_ID, file, repo]]);
  const rec = await readSession(found.find((s) => s.agent === 'deepcode')!, env);
  assert.equal(rec.id, DEEPCODE_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'dan/deepcode@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Deep Code CLI session/);
  assert.match(md, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(md, /- `npm run build` \(exit 2\)/);
  assert.match(md, /outcome not recorded by Deep Code CLI[\s\S]*- `npm run serve`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'deepcode');
});

test('where Deep Code CLI keeps its sessions: project codes for posix and win32 paths (short and long), BATON_DEEPCODE_DIR replacing ~/.deepcode', () => {
  // The short code: every / and \ turned into - and : removed.
  assert.equal(deepCodeProjectCode('/home/ana/app', 'linux'), '-home-ana-app');
  assert.equal(deepCodeProjectCode('C:\\Work\\App', 'win32'), 'C-Work-App');
  // A root over 64 characters: sanitized base name cut to 47, -, first 16 hex of the SHA-256 of the resolved path.
  const longPosix = '/home/ana/workspace/very-long-project-name-that-goes-past-the-limit/app';
  const longWin = 'C:\\Users\\ana\\workspace\\very-long-project-name-that-goes-past-the-limit\\app';
  assert.ok(longPosix.length > 64 && longWin.length > 64);
  assert.equal(deepCodeProjectCode(longPosix, 'linux'), 'app-8b301b2e51bb1aeb');
  assert.equal(deepCodeProjectCode(longWin, 'win32'), 'app-c094c6532dfe2f86');
  // Exactly 64 characters stays the legacy code; 65 is hashed.
  const at64 = `/${'a'.repeat(63)}`;
  assert.equal(at64.length, 64);
  assert.equal(deepCodeProjectCode(at64, 'linux'), `-${'a'.repeat(63)}`);
  const at65 = deepCodeProjectCode(`/${'a'.repeat(64)}`, 'linux');
  assert.match(at65, new RegExp(`^${'a'.repeat(47)}-[0-9a-f]{16}$`));
  // The folder: ~/.deepcode, or BATON_DEEPCODE_DIR; Deep Code CLI has no variable of its own.
  assert.equal(deepCodeDir({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.deepcode'));
  assert.equal(deepCodeDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), path.win32.join('C:\\Users\\a', '.deepcode'));
  assert.equal(deepCodeDir({ HOME: '/h', BATON_DEEPCODE_DIR: '/b' }, 'linux'), '/b');
  assert.equal(deepCodeDir({ HOME: '/h', BATON_DEEPCODE_DIR: '/b' }, 'darwin'), '/b');
  // An environment that names no home folder of its own takes this process's BATON_DEEPCODE_DIR.
  if (process.env.BATON_DEEPCODE_DIR) assert.equal(deepCodeDir({}, 'linux'), process.env.BATON_DEEPCODE_DIR);
});

test('finding Deep Code CLI sessions: the checkout\'s project folder, a folder inside it through sessions-index.json, non-sessions and other projects left out; by name, id or file; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo, deepcode } = await home('find');
  const now = Date.now() / 1000;
  const main = await writeDeepCodeSession(deepcode, repo, DEEPCODE_ID, deepCodeStory(repo));
  await utimes(main, now - 60, now - 60);
  // A session started in a folder inside the repository: its index names that folder.
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerId = '11111111-2222-4333-8444-555555555555';
  const innerFile = await writeDeepCodeSession(deepcode, inner, innerId, deepCodeStory(inner));
  await utimes(innerFile, now, now);
  // A non-session .jsonl in the project folder, and another project's session.
  await writeFile(path.join(path.dirname(main), 'notes.jsonl'), '{"hello":1}\n');
  await writeDeepCodeSession(deepcode, path.join(h, 'elsewhere'), '33333333-2222-4333-8444-555555555555', deepCodeStory(path.join(h, 'elsewhere')));
  const found = (await findSessions(repo, env)).filter((s) => s.agent === 'deepcode');
  assert.deepEqual(found.map((s) => [s.agent, s.file, s.cwd]), [['deepcode', innerFile, inner], ['deepcode', main, repo]]);
  assert.equal((await pickSession(found, 'deepcode', repo)).file, innerFile);
  assert.equal((await pickSession(found, DEEPCODE_ID.slice(0, 8), repo)).file, main);
  // A session file by path: its id is the file name, its folder from sessions-index.json beside it.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['deepcode', DEEPCODE_ID, repo]);
  // A Claude Code transcript is not a Deep Code CLI session.
  const claude = path.join(dir, 'claude-dc.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal(await deepCodeSessionFile(claude), undefined);
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // None here: the message says where Deep Code CLI's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'deepcode', none.repo), /No Deep Code CLI session found for app\..*~\/\.deepcode\/projects \(Deep Code CLI\).*BATON_DEEPCODE_DIR/);
});

test('the briefs for Deep Code CLI: name, format, mark, the plan for UpdatePlan; what to do next (Deep Code CLI sets nothing that tells it ran baton)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseDeepCodeSession(deepCodeLines(deepCodeStory(root)), root);
  const brief = buildBrief(rec, { root, target: 'deepcode', prompts: true });
  const md = formatBrief(brief, 'deepcode', { from: 'dan/deepcode@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Deep Code CLI session, for Deep Code CLI\n/);
  assert.match(md, /Picked up from dan\/deepcode@m1, Deep Code CLI session `unknown`/);
  assert.match(md, /the user and this repository's own AGENTS\.md files and config come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with UpdatePlan \(a markdown task list: \[x\] done, \[>\] in progress, \[ \] to do\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[>\] trim GREETING\n- \[ \] run the tests/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'deepcode' });
  assert.match(formatBrief(other, 'deepcode', { from: 'dan/claude-code@m1' }), /# Handoff from a Claude Code session, for Deep Code CLI\n/);
  for (const [name, format] of [['deepcode', 'deepcode'], ['Deep Code CLI', 'deepcode'], ['DeepCode', 'deepcode'], ['kimi', 'kimi'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('deepcode', {}) ?? '', /^Next: start a new Deep Code CLI session \(deepcode\) at the top of this repository \(a session resumed with --resume or --last keeps the system prompt it began with\): when the line above says \.deepcode\/AGENTS\.md.*"read \.baton\/handoff\.md"/);
  assert.equal(callingAgent({}), undefined);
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

test('the brief where Deep Code CLI reads it: .deepcode/AGENTS.md, kept out of git; .baton/handoff.md beside the person\'s own; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const local = (repo: string) => path.join(repo, ...DEEPCODE_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...DEEPCODE_FALLBACK.split('/'));
  assert.deepEqual([DEEPCODE_CONTEXT, DEEPCODE_FALLBACK], ['.deepcode/AGENTS.md', '.baton/handoff.md']);

  // Nothing of Deep Code CLI's: made with its folder, rewritten by a second resume, never committed; AGENTS.md left as it is.
  const a = gitRepo('dc-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  commit(a, 'AGENTS.md');
  const first = await writeDeepCodeContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [local(a), 'agents', true, ['AGENTS.md']]);
  await writeDeepCodeContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(local(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .deepcode/AGENTS.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('dc-b');
  await mkdir(path.join(b, '.deepcode'), { recursive: true });
  await writeFile(local(b), '# Mine\n');
  const r = await writeDeepCodeContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', []]);
  assert.equal(await readFile(local(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as .deepcode/AGENTS.md): left alone too.
  const c = gitRepo('dc-c');
  await mkdir(path.join(c, '.deepcode'), { recursive: true });
  await writeFile(path.join(c, '.deepcode', 'agents.md'), '# Mine, lower case\n');
  assert.equal((await writeDeepCodeContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.deepcode', 'agents.md'), 'utf8'), '# Mine, lower case\n');

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md; agents.md counts when AGENTS.md is not there.
  const d = gitRepo('dc-d');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeDeepCodeContext(d, text)).beside, []);
  const d2 = gitRepo('dc-d2');
  await writeFile(path.join(d2, 'agents.md'), '# ours, lower case\n');
  const lower = await writeDeepCodeContext(d2, text);
  assert.deepEqual([lower.via, lower.beside], ['agents', ['agents.md']]);

  // A tracked .deepcode/AGENTS.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('dc-t');
  await mkdir(path.join(t, '.deepcode'), { recursive: true });
  await writeFile(local(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, DEEPCODE_CONTEXT);
  assert.equal((await writeDeepCodeContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeDeepCodeContext(t, text), /has a \.deepcode\/AGENTS\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where deepcode is started.
  const f = gitRepo('dc-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeDeepCodeContext(path.join(f, 'src'), text)).file, local(f));
});
