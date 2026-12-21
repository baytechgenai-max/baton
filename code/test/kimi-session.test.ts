import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, KIMI_CONTEXT, KIMI_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeKimiContext } from '../src/handoff.js';
import { kimiFolderName, kimiShareDir, kimiWireFile, parseKimiSession } from '../src/kimi-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { BG_AGENT, FG_AGENT, KIMI_FORK_ID, KIMI_ID, kimiBackgroundStory, kimiFolder, kimiForegroundStory, kimiForkStory, kimiLines, kimiStory, ts, writeKimiSession } from './kimi-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Kimi CLI sessions in a brief, and the brief written where Kimi CLI reads project context: prompts (a message typed
 * while it worked counts; Kimi CLI's own reminders, slash commands and a sub-agent's task do not), the SetTodoList list
 * as the plan, applied edits (a new file by its diff blocks), every way a command ends (background runs by their
 * notification or TaskOutput report), a step tried again, a foreground and a background sub-agent (each read once),
 * /fork copies left out, open questions; finding a folder's sessions by the MD5 of its path and through kimi.json; the
 * brief in `.kimi/AGENTS.md`, kept out of git, never over a file of the person's own. Every path is under a temp folder;
 * no real Kimi CLI folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-kimi-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Kimi CLI's share folder is `<home>/.kimi` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; share: string }> {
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
  };
  return { env, h, repo, share: path.join(h, '.kimi') };
}

function assertStory(rec: SessionRecord, repo: string, withBackground: boolean): void {
  assert.equal(rec.agent, 'kimi');
  assert.equal(rec.cwd, repo);
  // The prompts, a message typed while it worked; Kimi CLI's reminder, /compact and a sub-agent's task are not the person's.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.', 'Go on, ask me what you need.']);
  // The session's own list (done is completed); the sub-agent's list and a SetTodoList that only read it are not the plan.
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'SetTodoList');
  // Applied edits only: the failed and the refused ones changed nothing; a new file by its empty diff blocks; the
  // foreground sub-agent's edit once (its own log is not read again); an append to a file that had text is an edit.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'created'], ['lib/util.js', 'edited'], ...(withBackground ? [['notes.md', 'edited']] : [])],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false }, // the foreground sub-agent's, in time order
    { command: 'git push --force origin main', failed: false },
    { command: 'npm run e2e', failed: false }, // background: its notification says completed
    { command: 'npm run build', failed: true, exit: 2 }, // background: TaskOutput's final report (the snapshot before said running)
    { command: 'npm run serve', failed: false, unrecorded: true }, // background: nobody looked
    ...(withBackground ? [{ command: 'npm test -- helpers', failed: true, exit: 3 }] : []), // the background sub-agent's
    // `rm -rf dist` was refused: it never ran.
    { command: 'sleep 999', failed: true }, // killed by its timeout
    { command: 'node slow.js', failed: false, unrecorded: true }, // Kimi CLI could not run it to the end
    // `npm run never` was streamed in a step tried again: it never ran.
    { command: 'npm run lint -- --fix', failed: false, unrecorded: true }, // stopped: no result
  ]);
  // The answered question is not open; the dismissed one and the last message's question are.
  assert.deepEqual(rec.questions, ['Keep the flag on by default?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, withBackground ? 26 : 24);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:00.250Z'));
}

test('a Kimi CLI session with its sub-agents: prompts, the to-do list, applied edits, every way a command ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, share } = await home('read');
  const file = await writeKimiSession(share, repo, KIMI_ID, kimiStory(repo), { subagents: { [FG_AGENT]: kimiForegroundStory(repo), [BG_AGENT]: kimiBackgroundStory(repo) } });
  // Parsed in memory: the log alone (the session id is its folder's name).
  assertStory(parseSession('kimi', kimiLines(kimiStory(repo)), repo), repo, false);
  // From disk: the background sub-agent's own log is read with it, the foreground one's is not read twice.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['kimi', KIMI_ID, file, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, KIMI_ID);
  assertStory(rec, repo, true);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'kim/kimi@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Kimi CLI session/);
  assert.match(md, /- `node test\.js` \(exit 1\)/);
  assert.match(md, /- `npm run build` \(exit 2\)/);
  assert.match(md, /outcome not recorded by Kimi CLI[\s\S]*- `npm run serve`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'kimi');
});

test('a session made by /fork or /undo: the turns copied from the other session (up to wire_mtime) are left out; a log not marked as a fork counts all its turns', async () => {
  const { env, repo, share } = await home('fork');
  await writeKimiSession(share, repo, KIMI_FORK_ID, kimiForkStory(repo), { state: { custom_title: 'Fork: Trim the greeting', title_generated: true, wire_mtime: ts(0, 8) } });
  const [s] = await findSessions(repo, env);
  const rec = await readSession(s!, env);
  assert.deepEqual(rec.prompts, ['Now update the docs.']);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['docs.md', 'edited']]);
  assert.equal(rec.toolCalls, 1);
  // The same log, not a fork (no fork title): every turn is its own.
  const plain = parseKimiSession(kimiLines(kimiForkStory(repo)), repo);
  assert.deepEqual([...plain.files].map(([f, c]) => [rel(repo, f), c]), [['copied.js', 'created'], ['docs.md', 'edited']]);
});

test('where Kimi CLI keeps its sessions: KIMI_SHARE_DIR as given (relative from the folder), else ~/.kimi; BATON_KIMI_DIR replaces both; folder names are the MD5 of the path', () => {
  // `md5(path.encode("utf-8")).hexdigest()`, worked out apart from the code.
  assert.equal(kimiFolderName('/home/ana/app'), '8f8a4fc83491e0e12d672257d6821b54');
  assert.equal(kimiFolderName('C:\\Work\\App'), '86bc75967c38e2601745f21d3ce59707');
  assert.equal(kimiFolder('/home/ana/app'), kimiFolderName('/home/ana/app'), 'the fixtures file sessions where Baton looks');
  assert.notEqual(kimiFolderName('/a/b'), kimiFolderName('/a/b/'));
  assert.equal(kimiShareDir({ HOME: '/h' }, 'linux', '/p'), path.posix.join('/h', '.kimi'));
  assert.equal(kimiShareDir({ HOME: '/h', KIMI_SHARE_DIR: '/k' }, 'darwin', '/p'), '/k');
  assert.equal(kimiShareDir({ HOME: '/h', KIMI_SHARE_DIR: 'k' }, 'linux', '/p'), path.posix.join('/p', 'k'));
  // No `~` expansion: Kimi CLI takes the value as a path.
  assert.equal(kimiShareDir({ HOME: '/h', KIMI_SHARE_DIR: '~/k' }, 'linux', '/p'), path.posix.join('/p', '~', 'k'));
  assert.equal(kimiShareDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32', 'C:\\p'), path.win32.join('C:\\Users\\a', '.kimi'));
  assert.equal(kimiShareDir({ USERPROFILE: 'C:\\Users\\a', KIMI_SHARE_DIR: 'k' }, 'win32', 'C:\\p'), path.win32.join('C:\\p', 'k'));
  assert.equal(kimiShareDir({ USERPROFILE: 'C:\\Users\\a', KIMI_SHARE_DIR: 'D:\\k' }, 'win32', 'C:\\p'), 'D:\\k');
  assert.equal(kimiShareDir({ HOME: '/h', KIMI_SHARE_DIR: '/k', BATON_KIMI_DIR: '/b' }, 'linux', '/p'), '/b');
  // An environment that names no home folder of its own takes this process's BATON_KIMI_DIR.
  if (process.env.BATON_KIMI_DIR) assert.equal(kimiShareDir({}, 'linux', '/p'), process.env.BATON_KIMI_DIR);
});

test('finding Kimi CLI sessions: by the MD5 folder of the checkout and of a folder inside it named in kimi.json, under KIMI_SHARE_DIR; empty logs and other folders left out; by name, id or file; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo } = await home('find');
  const share = path.join(h, 'kimi-share');
  const e = { ...env, KIMI_SHARE_DIR: share };
  const now = Date.now() / 1000;
  const main = await writeKimiSession(share, repo, KIMI_ID, kimiStory(repo));
  await utimes(main, now - 60, now - 60);
  // A session started in a folder inside the repository: found through kimi.json.
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerId = '11111111-2222-4333-8444-555555555555';
  const innerFile = await writeKimiSession(share, inner, innerId, kimiForkStory(inner));
  await utimes(innerFile, now, now);
  // A session opened with nothing asked (the metadata line only), and another project's.
  await writeKimiSession(share, repo, '22222222-2222-4333-8444-555555555555', [{ type: 'metadata', protocol_version: '1.10' }]);
  await writeKimiSession(share, path.join(h, 'elsewhere'), '33333333-2222-4333-8444-555555555555', kimiStory(path.join(h, 'elsewhere')));
  const found = await findSessions(repo, e);
  assert.deepEqual(found.map((s) => [s.agent, s.file, s.cwd]), [['kimi', innerFile, inner], ['kimi', main, repo]]);
  // The real ~/.kimi of this home is not where these are.
  assert.deepEqual(await findSessions(repo, env), []);
  assert.equal((await pickSession(found, 'kimi', repo)).file, innerFile);
  assert.equal((await pickSession(found, KIMI_ID.slice(0, 8), repo)).file, main);
  // A wire.jsonl by path: its id is its folder, its work folder from kimi.json.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['kimi', KIMI_ID, repo]);
  // The first wire logs had no metadata line: still Kimi CLI's.
  const old = path.join(dir, 'old-wire.jsonl');
  await writeFile(old, kimiLines(kimiStory(repo).slice(1)));
  assert.equal(await kimiWireFile(old), true);
  // A Claude Code transcript is not a wire log.
  const claude = path.join(dir, 'claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal(await kimiWireFile(claude), false);
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // None here: the message says where Kimi CLI's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'kimi', none.repo), /No Kimi CLI session found for app\..*~\/\.kimi\/sessions \(Kimi CLI\).*KIMI_SHARE_DIR \/ BATON_KIMI_DIR/);
});

test('the briefs for Kimi CLI: name, format, mark, the plan for SetTodoList; what to do next (Kimi CLI sets nothing that tells it ran baton)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseKimiSession(kimiLines(kimiStory(root)), root);
  const brief = buildBrief(rec, { root, target: 'kimi', prompts: true });
  const md = formatBrief(brief, 'kimi', { from: 'kim/kimi@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Kimi CLI session, for Kimi CLI\n/);
  assert.match(md, /Picked up from kim\/kimi@m1, Kimi CLI session `unknown`/);
  assert.match(md, /the user and this repository's own AGENTS\.md files and config come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with SetTodoList \(statuses pending, in_progress, done\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[ \] trim GREETING \(in progress\)/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'kimi' });
  assert.match(formatBrief(other, 'kimi', { from: 'kim/claude-code@m1' }), /# Handoff from a Claude Code session, for Kimi CLI\n/);
  for (const [name, format] of [['kimi', 'kimi'], ['Kimi', 'kimi'], ['kimi-cli', 'kimi'], ['qwen', 'qwen'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('kimi', {}) ?? '', /^Next: start a new Kimi CLI session \(kimi\) in this repository \(a session resumed with --continue or --session keeps the system prompt it began with\): when the line above says \.kimi\/AGENTS\.md.*"read \.baton\/handoff\.md"/);
  assert.equal(callingAgent({ KIMI_SHARE_DIR: '/k' }), undefined);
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

test('the brief where Kimi CLI reads it: .kimi/AGENTS.md beside the repository\'s AGENTS.md, kept out of git; .baton/handoff.md beside the person\'s own; never over a file of theirs; a warning when AGENTS.md leaves it too little room', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const local = (repo: string) => path.join(repo, ...KIMI_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...KIMI_FALLBACK.split('/'));
  assert.deepEqual([KIMI_CONTEXT, KIMI_FALLBACK], ['.kimi/AGENTS.md', '.baton/handoff.md']);

  // Nothing of Kimi CLI's: made with its folder, rewritten by a second resume, never committed; AGENTS.md read too.
  const a = gitRepo('kc-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  commit(a, 'AGENTS.md');
  const first = await writeKimiContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside, first.cut], [local(a), 'agents', true, ['AGENTS.md'], false]);
  await writeKimiContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(local(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .kimi/AGENTS.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('kc-b');
  await mkdir(path.join(b, '.kimi'), { recursive: true });
  await writeFile(local(b), '# Mine\n');
  const r = await writeKimiContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside, r.cut], [fallback(b), 'file', [], false]);
  assert.equal(await readFile(local(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as .kimi/AGENTS.md): left alone too.
  const c = gitRepo('kc-c');
  await mkdir(path.join(c, '.kimi'), { recursive: true });
  await writeFile(path.join(c, '.kimi', 'agents.md'), '# Mine, lower case\n');
  assert.equal((await writeKimiContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.kimi', 'agents.md'), 'utf8'), '# Mine, lower case\n');

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md; agents.md counts when AGENTS.md is not there.
  const d = gitRepo('kc-d');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeKimiContext(d, text)).beside, []);
  const d2 = gitRepo('kc-d2');
  await writeFile(path.join(d2, 'agents.md'), '# ours, lower case\n');
  const lower = await writeKimiContext(d2, text);
  assert.deepEqual([lower.via, lower.beside], ['agents', ['agents.md']]);

  // A tracked .kimi/AGENTS.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('kc-t');
  await mkdir(path.join(t, '.kimi'), { recursive: true });
  await writeFile(local(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, KIMI_CONTEXT);
  assert.equal((await writeKimiContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeKimiContext(t, text), /has a \.kimi\/AGENTS\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where Kimi CLI starts its walk.
  const f = gitRepo('kc-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeKimiContext(path.join(f, 'src'), text)).file, local(f));

  // Kimi CLI reads 32 KiB of AGENTS.md files in all: a long AGENTS.md of the repository's leaves too little for the brief.
  const g = gitRepo('kc-g');
  await writeFile(path.join(g, 'AGENTS.md'), `# Long\n${'rule line\n'.repeat(3300)}`);
  assert.equal((await writeKimiContext(g, text)).cut, true);
});
