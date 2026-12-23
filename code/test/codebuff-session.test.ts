import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { CODEBUFF_CONTEXT, CODEBUFF_FALLBACK, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeCodebuffContext } from '../src/handoff.js';
import { codebuffChatFile, codebuffChatTime, codebuffConfigDir, codebuffToolValue, parseCodebuffSession } from '../src/codebuff-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { CODEBUFF_ID, CODEBUFF_START, codebuffShortStory, codebuffStory, writeCodebuffChat } from './codebuff-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Codebuff (the Freebuff CLI) chats in a brief, and the brief written where Codebuff reads project context: prompts,
 * the write_todos list, applied edits (write_file, str_replace, apply_patch; propose_* writes nothing), command
 * outcomes (exit code from the JSON/YAML the chat keeps, "not recorded" where the chat kept only the output), open
 * questions; finding a folder's chats by its basename, run-state cwd and recent-projects.json; the brief in AGENTS.md
 * (or .baton/handoff.md beside the repository's own AGENTS.md / CLAUDE.md), kept out of git. Every path is under a
 * temp folder and BATON_CODEBUFF_DIR points into it; no real Codebuff folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-codebuff-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Codebuff's store is `<home>/.config/manicode` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; store: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_QWEN_DIR: path.join(h, 'qwen'),
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
    BATON_KIMI_DIR: path.join(h, 'kimi'),
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, h, repo, store: path.join(h, '.config', 'manicode') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'codebuff');
  assert.equal(rec.cwd, repo);
  // The person's prompts; the slash command is not one.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.', 'Go on, ask me what you need.']);
  // The root write_todos list as it last stood (the sub-agent's list is its own).
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'completed' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'write_todos');
  // Applied edits only: failed and refused-by-output ones change nothing; propose_* writes nothing; the sub-agent's edit counts once.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['greet.js', 'edited'],
      ['test/trim.test.js', 'created'],
      ['new/patch.js', 'created'],
      ['old/old.js', 'deleted'],
      ['lib/util.js', 'edited'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm run lint', failed: false, unrecorded: true }, // the sub-agent's; output kept, exit code not
    { command: 'node test.js', failed: false, unrecorded: true },
    { command: 'npm run build', failed: false, unrecorded: true },
    { command: 'npm run noop', failed: false }, // YAML exitCode 0
    { command: 'GREETING=" hi " node test.js', failed: true, exit: 1 }, // YAML exitCode 1
    { command: 'git status', failed: true, exit: 1 }, // the person's own run: JSON tool result with exitCode
    { command: 'sleep 999', failed: true }, // timed out
    { command: 'npm run e2e', failed: false, unrecorded: true }, // background: its end is not in the chat
    { command: 'node slow.js', failed: false, unrecorded: true }, // aborted
    { command: 'npm run legacy', failed: true, exit: 2 }, // outputRaw kept the exit code
    { command: 'npm run spawnerr', failed: false, unrecorded: true }, // errorMessage: could not be started
    // `npm run never` had no result: not a command that ran.
  ]);
  // The answered question is not open; the open one and the last message's question are.
  assert.deepEqual(rec.questions, ['Do we keep the flag on by default?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 28);
}

test('a Codebuff chat: prompts, the write_todos list, applied edits, every command outcome the chat keeps, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, store } = await home('read');
  const file = await writeCodebuffChat(store, repo, CODEBUFF_ID, codebuffStory(repo));
  // Parsed in memory: the array alone.
  assertStory(parseSession('codebuff', JSON.stringify(codebuffStory(repo)), repo), repo);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['codebuff', CODEBUFF_ID, file, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, CODEBUFF_ID);
  assert.equal(rec.start, CODEBUFF_START);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'cody/codebuff@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Codebuff session/);
  assert.match(md, /- `GREETING=" hi " node test\.js` \(exit 1\)/);
  assert.match(md, /- `git status` \(exit 1\)/);
  assert.match(md, /- `npm run legacy` \(exit 2\)/);
  assert.match(md, /outcome not recorded by Codebuff[\s\S]*- `npm run e2e`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'codebuff');
});

test('where Codebuff keeps its chats: BATON_CODEBUFF_DIR, else FREEBUFF_CONFIG_DIR when absolute, else ~/.config/manicode (with a dev-build suffix); the chat id in an ISO shape gives the start', () => {
  assert.equal(codebuffConfigDir({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.config', 'manicode'));
  assert.equal(codebuffConfigDir({ HOME: '/h' }, 'darwin'), path.posix.join('/h', '.config', 'manicode'));
  assert.equal(codebuffConfigDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), path.win32.join('C:\\Users\\a', '.config', 'manicode'));
  assert.equal(codebuffConfigDir({ HOME: '/h', FREEBUFF_CONFIG_DIR: '/k' }, 'linux'), '/k');
  // The CLI refuses a relative FREEBUFF_CONFIG_DIR; it is not used.
  assert.equal(codebuffConfigDir({ HOME: '/h', FREEBUFF_CONFIG_DIR: 'rel/k' }, 'linux'), path.posix.join('/h', '.config', 'manicode'));
  assert.equal(codebuffConfigDir({ HOME: '/h', NEXT_PUBLIC_CB_ENVIRONMENT: 'dev' }, 'linux'), path.posix.join('/h', '.config', 'manicode-dev'));
  assert.equal(codebuffConfigDir({ HOME: '/h', NEXT_PUBLIC_CB_ENVIRONMENT: 'prod' }, 'linux'), path.posix.join('/h', '.config', 'manicode'));
  assert.equal(codebuffConfigDir({ HOME: '/h', FREEBUFF_CONFIG_DIR: '/k', BATON_CODEBUFF_DIR: '/b' }, 'linux'), '/b');
  // An environment that names no home folder of its own takes this process's BATON_CODEBUFF_DIR.
  if (process.env.BATON_CODEBUFF_DIR) assert.equal(codebuffConfigDir({}, 'linux', '/p'), process.env.BATON_CODEBUFF_DIR);
  assert.equal(codebuffChatTime('2026-12-20T10-00-00.000Z'), CODEBUFF_START);
  assert.equal(codebuffChatTime('my-chat'), undefined);
});

test('finding Codebuff chats: by the basename of the checkout and of folders inside it named in recent-projects.json; empty chats and other projects left out; by id, name or chat-messages.json; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo } = await home('find');
  const store = path.join(h, 'store');
  const e = { ...env, BATON_CODEBUFF_DIR: store };
  const now = Date.now();
  const main = await writeCodebuffChat(store, repo, CODEBUFF_ID, codebuffStory(repo));
  await utimes(main, new Date((now - 60_000) / 1000), new Date((now - 60_000) / 1000));
  // A chat started in a folder inside the repository, listed in recent-projects.json (same basename not needed).
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerId = '2026-12-21T09-15-30.000Z';
  const innerFile = await writeCodebuffChat(store, inner, innerId, codebuffShortStory());
  await writeFile(path.join(store, 'recent-projects.json'), JSON.stringify([{ path: inner, lastOpened: now }, { path: path.join(h, 'elsewhere'), lastOpened: now }]));
  // A chat opened with no message, and another project's.
  await writeCodebuffChat(store, repo, '2026-12-19T01-02-03.000Z', []);
  await writeCodebuffChat(store, path.join(h, 'elsewhere'), '2026-12-19T04-05-06.000Z', codebuffShortStory());
  const found = await findSessions(repo, e);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [
    ['codebuff', innerId, innerFile, inner],
    ['codebuff', CODEBUFF_ID, main, repo],
  ]);
  // The real ~/.config/manicode of this home is not where these are.
  assert.deepEqual(await findSessions(repo, env), []);
  assert.equal((await pickSession(found, 'codebuff', repo)).file, innerFile);
  assert.equal((await pickSession(found, innerId.slice(0, 16), repo)).file, innerFile);
  // A chat-messages.json by path: its id is its folder; the cwd comes from the sibling run-state.json when present.
  // Without a run-state.json the folder is the one given as root.
  const other = path.join(h, 'other');
  const byFile = await pickSession([], main, other);
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['codebuff', CODEBUFF_ID, other]);
  const withState = await writeCodebuffChat(store, repo, '2026-12-18T01-02-03.000Z', codebuffShortStory(), { cwd: repo });
  assert.equal((await codebuffChatFile(withState))?.cwd, repo);
  // A Claude Code transcript is not a Codebuff chat.
  const claude = path.join(dir, 'claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal(await codebuffChatFile(claude), undefined);
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // None here: the message says where Codebuff's chats are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'codebuff', none.repo), /No Codebuff session found for app\..*~\/\.config\/manicode\/projects\/<folder>\/chats \(Codebuff, FREEBUFF_CONFIG_DIR\).*FREEBUFF_CONFIG_DIR \/ BATON_CODEBUFF_DIR/);
});

test('Codebuff edges: an empty or unreadable chat is skipped, a missing store lists nothing, a symlinked checkout finds the same chats, junk run-state falls back to the checkout, win32 forms', async () => {
  const { env, h, repo, store } = await home('edges');
  const e = { ...env, BATON_CODEBUFF_DIR: store };
  const chat = await writeCodebuffChat(store, repo, CODEBUFF_ID, codebuffShortStory());
  await writeFile(path.join(path.dirname(chat), 'run-state.json'), 'not json');
  const chats = path.join(store, 'projects', path.basename(repo), 'chats');
  const empty = path.join(chats, '2026-12-23T00-00-00.000Z');
  await mkdir(empty, { recursive: true });
  await writeFile(path.join(empty, 'chat-messages.json'), '[]');
  const found = (await findSessions(repo, e)).filter((s) => s.agent === 'codebuff');
  assert.deepEqual(found.map((s) => [s.id, s.cwd]), [[CODEBUFF_ID, repo]]);
  assert.equal((await readSession(found[0]!, e)).cwd, repo, 'junk run-state.json falls back to the checkout');

  const link = path.join(h, 'app-link');
  await symlink(repo, link);
  assert.deepEqual((await findSessions(link, e)).filter((s) => s.agent === 'codebuff').map((s) => s.id), [CODEBUFF_ID]);

  assert.deepEqual((await findSessions(repo, { ...e, BATON_CODEBUFF_DIR: path.join(h, 'none') })).filter((s) => s.agent === 'codebuff'), []);

  // An unreadable chat-messages.json is skipped (on a platform where mode 000 denies the owner's read).
  if (process.platform !== 'win32') {
    const badDir = path.join(chats, 'unreadable');
    await mkdir(badDir, { recursive: true });
    const bad = path.join(badDir, 'chat-messages.json');
    await writeFile(bad, JSON.stringify([{ id: 'm1', variant: 'user', content: 'x' }]));
    await chmod(bad, 0o000);
    try {
      assert.deepEqual((await findSessions(repo, e)).filter((s) => s.agent === 'codebuff').map((s) => s.id), [CODEBUFF_ID]);
    } finally {
      await chmod(bad, 0o600);
    }
  }

  assert.equal(codebuffConfigDir({ USERPROFILE: 'C:\\Users\\me' }, 'win32'), path.win32.join('C:\\Users\\me', '.config', 'manicode'));
});

test('the structured tool value behind a block: outputRaw, a JSON output (the person\'s own terminal run), or the YAML of a no-output result; plain output has none', () => {
  assert.deepEqual(codebuffToolValue({ output: '[{"type":"json","value":{"command":"ls","exitCode":3}}]' }), { command: 'ls', exitCode: 3 });
  assert.deepEqual(codebuffToolValue({ output: 'command: ls\nstdout: ""\nexitCode: 1' }), { command: 'ls', stdout: '', exitCode: '1' });
  assert.deepEqual(codebuffToolValue({ outputRaw: [{ type: 'json', value: { command: 'ls', errorMessage: 'no' } }] }), { command: 'ls', errorMessage: 'no' });
  assert.equal(codebuffToolValue({ output: 'just some stdout\n' }), undefined);
  // A JSON output that is the command's own output (no tool result keys) is not mistaken for a result.
  assert.equal(codebuffToolValue({ output: '{"name":"pkg","version":"1.0.0"}' }), undefined);
});

test('the briefs for Codebuff: name, format, mark, the plan for write_todos; what to do next (Codebuff sets nothing that tells it ran baton)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseCodebuffSession(JSON.stringify(codebuffStory(root)), root);
  const brief = buildBrief(rec, { root, target: 'codebuff', prompts: true });
  const md = formatBrief(brief, 'codebuff', { from: 'cody/codebuff@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Codebuff session, for Codebuff\n/);
  assert.match(md, /Picked up from cody\/codebuff@m1, Codebuff session `unknown`/);
  assert.match(md, /the user and this repository's own AGENTS\.md and CLAUDE\.md files come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with write_todos and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[x\] trim GREETING\n- \[ \] run the tests/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'codebuff' });
  assert.match(formatBrief(other, 'codebuff', { from: 'cody/claude-code@m1' }), /# Handoff from a Claude Code session, for Codebuff\n/);
  for (const [name, format] of [['codebuff', 'codebuff'], ['Codebuff', 'codebuff'], ['freebuff', 'codebuff'], ['kimi', 'kimi'], ['qwen', 'qwen']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('codebuff', {}) ?? '', /^Next: start a new Codebuff chat \(freebuff\) in this repository \(a chat resumed from its saved state keeps the system prompt it began with\): when the line above says AGENTS\.md, the new chat has the brief with its AGENTS\.md \(or CLAUDE\.md\) file\. Otherwise tell Codebuff "read \.baton\/handoff\.md"/);
  assert.equal(callingAgent({ FREEBUFF_CONFIG_DIR: '/k' }), undefined);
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

test('the brief where Codebuff reads it: AGENTS.md at the top, kept out of git; .baton/handoff.md beside the person\'s own AGENTS.md or CLAUDE.md; never over a file of theirs or a tracked one', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const local = (repo: string) => path.join(repo, ...CODEBUFF_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...CODEBUFF_FALLBACK.split('/'));
  assert.deepEqual([CODEBUFF_CONTEXT, CODEBUFF_FALLBACK], ['AGENTS.md', '.baton/handoff.md']);

  // Nothing of Codebuff's: AGENTS.md is made, rewritten by a second resume, never committed.
  const a = gitRepo('cb-a');
  const first = await writeCodebuffContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [local(a), 'agents', true, []]);
  await writeCodebuffContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(local(a), 'utf8'), /# Handoff 2/);
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own AGENTS.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('cb-b');
  await writeFile(local(b), '# Mine\n');
  const r = await writeCodebuffContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', ['AGENTS.md']]);
  assert.equal(await readFile(local(b), 'utf8'), '# Mine\n');

  // Their own CLAUDE.md: Codebuff would read it, so no new AGENTS.md is put in its place.
  const c = gitRepo('cb-c');
  await writeFile(path.join(c, 'CLAUDE.md'), '# Mine (Claude)\n');
  const rc = await writeCodebuffContext(c, text);
  assert.deepEqual([rc.file, rc.via, rc.beside], [fallback(c), 'file', ['CLAUDE.md']]);
  assert.equal(await readFile(path.join(c, 'CLAUDE.md'), 'utf8'), '# Mine (Claude)\n');

  // Lower case on disk counts too.
  const c2 = gitRepo('cb-c2');
  await writeFile(path.join(c2, 'claude.md'), '# ours, lower case\n');
  assert.deepEqual((await writeCodebuffContext(c2, text)).beside, ['claude.md']);

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md; an AGENTS.md Baton wrote is rewritten in place.
  const d = gitRepo('cb-d');
  await writeFile(local(d), `${HANDOFF_MARK}\n# For another agent\n`);
  const dr = await writeCodebuffContext(d, text);
  assert.deepEqual([dr.file, dr.via, dr.beside], [local(d), 'agents', []]);
  const d2 = gitRepo('cb-d2');
  await writeFile(path.join(d2, 'agents.md'), '# ours, lower case\n');
  const d2r = await writeCodebuffContext(d2, text);
  assert.deepEqual([d2r.via, d2r.beside], ['file', ['agents.md']]);
  assert.equal(await readFile(path.join(d2, 'agents.md'), 'utf8'), '# ours, lower case\n');

  // A tracked AGENTS.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('cb-t');
  await writeFile(local(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, CODEBUFF_CONTEXT);
  assert.equal((await writeCodebuffContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeCodebuffContext(t, text), /has its own AGENTS\.md \(or git tracks a brief file\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where Codebuff reads AGENTS.md.
  const f = gitRepo('cb-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeCodebuffContext(path.join(f, 'src'), text)).file, local(f));
});
