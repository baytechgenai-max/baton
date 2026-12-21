import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { AIDER_CONF_MARK, AIDER_HANDOFF, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { aiderHistoryFile, confHistoryFile, findAiderSessions, parseAiderHistory } from '../src/aider-session.js';
import { briefNextStep, writeAiderHandoff } from '../src/handoff.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import { AIDER_ID, aiderStory, crlf, olderSession, reply, started, tool, writeAiderHistory, you } from './aider-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Aider chat histories in a brief, and the brief written where Aider can be told to read it: the
 * last session of `.aider.chat.history.md` (prompts, applied edits, commits, `/test` outcomes, the
 * commands Aider records no exit code for, an open question), finding the file at the top of a
 * repository, and `.baton/handoff.md` with a `.aider.conf.yml` Baton makes only when there is none.
 * Every path here is under a temp folder; BATON_AIDER_HOME stands in for the home folder.
 */

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-OLD-SESSION', 'LEAK-FILE-BODY', 'LEAK-AGENT-CHATTER']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-aider-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The environment of a person with no agent folders: nothing here can reach a real one. */
function env(name: string, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const h = path.join(dir, `home-${name}`);
  return { HOME: h, USERPROFILE: h, BATON_AIDER_HOME: h, CLAUDE_CONFIG_DIR: path.join(h, 'claude'), CODEX_HOME: path.join(h, 'codex'), BATON_CURSOR_DIR: path.join(h, 'cursor'), GEMINI_CLI_HOME: path.join(h, 'gemini'), XDG_DATA_HOME: path.join(h, 'data'), COPILOT_HOME: path.join(h, 'copilot'), BATON_CLINE_DIR: path.join(h, 'cline'), ...more };
}

function assertStory(rec: ReturnType<typeof parseAiderHistory>): void {
  assert.equal(rec.agent, 'aider');
  assert.equal(rec.id, AIDER_ID);
  assert.equal(rec.start, new Date(2026, 11, 20, 10, 0, 0).getTime());
  // The last session only: the older one's prompt and edit are not here.
  assert.deepEqual(rec.prompts, ['Make the port configurable with PORT and keep the tests green.', 'Fix the failing test: it expects 8080.', 'Check the build, then lint it.', 'Now document PORT in the README.']);
  assert.deepEqual(rec.plan, []);
  // The fix of test/server.test.js was taken back with /undo: its file and commit are gone.
  assert.deepEqual([...rec.files], [['src/config.js', 'created'], ['src/server.js', 'edited'], ['README.md', 'edited']]);
  assert.deepEqual(rec.commits, ['3f2a9c1 feat: read PORT from the environment', '5c4d3e2 docs: document PORT']);
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true },
    { command: 'npm test', failed: false },
    { command: 'npm run build', failed: false, unrecorded: true },
    { command: 'npm run e2e', failed: false, unrecorded: true },
    { command: 'npm test', failed: true },
    { command: "aider's auto-lint", failed: true },
  ]);
  assert.deepEqual(rec.questions, ['Should the README also list the default port, 3000?']);
}

test('the last session of a history: prompts, applied edits, commits, /test outcomes, commands with no recorded outcome, an open question', () => {
  assertStory(parseAiderHistory(aiderStory()));
  // Windows writes the file with CRLF line ends.
  assertStory(parseAiderHistory(crlf(aiderStory())));
  assertStory(parseSession('aider', aiderStory()));
});

test('the brief: no exit codes, failed means non-zero, nothing the session printed or wrote', () => {
  const root = path.join(dir, 'story');
  const brief = buildBrief(parseAiderHistory(aiderStory()), { root, prompts: true, target: 'codex' });
  assert.equal(brief.agent, 'aider');
  assert.equal(brief.goal, 'Make the port configurable with PORT and keep the tests green.');
  assert.equal(brief.latest, 'Now document PORT in the README.');
  assert.deepEqual(brief.files.map((f) => [f.path, f.change]), [['src/config.js', 'created'], ['src/server.js', 'edited'], ['README.md', 'edited']]);
  assert.deepEqual(brief.failed, [{ command: 'npm test' }, { command: "aider's auto-lint" }]);
  assert.deepEqual(brief.unrecorded, ['npm run build', 'npm run e2e']);
  assert.deepEqual(brief.commits, ['3f2a9c1 feat: read PORT from the environment', '5c4d3e2 docs: document PORT']);
  assert.deepEqual(brief.questions, ['Should the README also list the default port, 3000?']);
  assert.equal(brief.commands, 6);
  const section = renderBriefSection(brief);
  assert.match(section, /From an Aider session \(`20261220`/);
  assert.match(section, /\*\*Commits the session made:\*\*\n\n- `3f2a9c1 feat: read PORT from the environment`\n- `5c4d3e2 docs: document PORT`/);
  assert.match(section, /\*\*Commands run \(outcome not recorded by Aider\):\*\*\n\n- `npm run build`\n- `npm run e2e`/);
  assert.match(section, /- `npm test`\n- `aider's auto-lint`/);
  noLeaks(JSON.stringify(brief) + section);
  // The artifact round-trips, commits included; one without them (another agent's) has none.
  assert.deepEqual(parseBrief(section)?.commits, brief.commits);
  assert.equal(parseBrief(renderBriefSection(buildBrief(parseSession('claude-code', claudeSession(root)), { root })))?.commits, undefined);
});

test('the brief for Aider: a file for /read, the previous agent\'s record, never instructions', () => {
  const root = path.join(dir, 'fmt');
  const brief = buildBrief(parseAiderHistory(aiderStory()), { root, prompts: true, target: 'aider' });
  const md = formatBrief(brief, 'aider', { from: 'ana/aider@m1', note: 'Over to you.', branch: 'baton/x', matches: true });
  assert.equal(md.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  assert.match(md, /# Handoff from an Aider session, for Aider\n/);
  assert.match(md, /the user and this repository's own conventions and instructions come first\. Delete this file once the work is picked up/);
  assert.match(md, /- Commits the session made \(Aider commits each edit itself\): `3f2a9c1 feat: read PORT from the environment`, `5c4d3e2 docs: document PORT`\./);
  assert.match(md, /Commands whose last run failed[^\n]*:\n\n- `npm test`\n- `aider's auto-lint`\n/);
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Aider/);
  assert.match(md, /- Should the README also list the default port, 3000\?/);
  noLeaks(md);
  // Another agent's session handed to Aider has the same shape.
  const other = formatBrief(buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'aider' }), 'aider', { from: 'ana/claude-code@m1' });
  assert.match(other, /# Handoff from a Claude Code session, for Aider\n/);
  for (const name of ['aider', 'Aider', 'aider-chat']) {
    assert.equal(formatFor(name), 'aider', name);
    assert.ok(knownAgent(name), name);
  }
  assert.equal(formatFor('claude-code'), 'claude-code');
  assert.match(briefNextStep('aider', {}) ?? '', /^Next: start Aider \(aider\) in this folder/);
});

test('the file is read the way Aider writes it: only lines with its two trailing spaces are its own, a session with no input is passed over, the last wins', () => {
  // A reply may hold a Markdown heading and a quote: neither is the person's message nor a tool line.
  const text = [
    started('2026-12-20 11:00:00'),
    you('Explain the build.'),
    reply('#### Build steps\n\n> a quote from the docs\n\nIt compiles with tsc. Anything else?'),
    '',
  ].join('\n');
  const rec = parseAiderHistory(text);
  assert.deepEqual(rec.prompts, ['Explain the build.']);
  assert.deepEqual(rec.questions, ['Anything else?']);
  assert.deepEqual([rec.commands.length, rec.files.size], [0, 0]);
  // Aider started and closed again after the work: the session with input is the one read.
  const emptied = `${text}${started('2026-12-20 12:00:00')}\n${you('/exit')}\n`;
  assert.equal(parseAiderHistory(emptied).id, '20261220-110000');
  assert.deepEqual(parseAiderHistory(emptied).prompts, ['Explain the build.']);
  // An empty history, and text that is not one, give an empty record.
  assert.deepEqual(parseAiderHistory('').prompts, []);
  assert.equal(parseAiderHistory('# just notes\n').id, '');
  // A multi-line message, a blank line in it, and `<blank>`.
  const multi = `${started('2026-12-20 13:00:00')}\n${you('First line\n\nthird line')}\n\n${you('')}\n`;
  assert.deepEqual(parseAiderHistory(multi).prompts, ['First line\n\nthird line']);
  // /ask counts as a request, other /commands do not, and `!cmd` is /run.
  const cmds = `${started('2026-12-20 14:00:00')}\n${you('/add src/a.js')}\n${tool('Added src/a.js to the chat')}\n\n${you('/ask why is it slow?')}\n${reply('The loop is quadratic.')}\n${you('!git status')}\n`;
  const r = parseAiderHistory(cmds);
  assert.deepEqual(r.prompts, ['why is it slow?']);
  assert.deepEqual(r.commands, [{ command: 'git status', failed: false, unrecorded: true }]);
});

test('an open question needs the last reply to end in one and no message after it; a /command is no answer; auto-test and lint failures stand until a fix applies', () => {
  const asked = `${started('2026-12-20 15:00:00')}\n${you('Add caching.')}\n${reply('Which cache should I use, Redis or an in-memory map?')}\n`;
  assert.deepEqual(parseAiderHistory(asked).questions, ['Which cache should I use, Redis or an in-memory map?']);
  assert.deepEqual(parseAiderHistory(`${asked}\n${you('/exit')}\n`).questions, ['Which cache should I use, Redis or an in-memory map?']);
  assert.deepEqual(parseAiderHistory(`${asked}\n${you('An in-memory map.')}\n`).questions, []);
  // A question in the middle of a reply that goes on is not open.
  assert.deepEqual(parseAiderHistory(`${started('2026-12-20 15:30:00')}\n${you('Add caching.')}\n${reply('Should I use Redis? I will use a map for now.\n\nDone.')}\n`).questions, []);
  // --auto-test: the fix was offered and taken, applied, and nothing failed after it.
  const fixed = [
    started('2026-12-20 16:00:00'),
    you('Make it pass.'),
    reply('Changing it.'),
    tool('Applied edit to a.js'),
    tool('Added 12 lines of output to the chat.'),
    tool('Attempt to fix test errors? (Y)es/(N)o [Yes]: y'),
    reply('Trying again.'),
    tool('Applied edit to a.js'),
    '',
  ].join('\n');
  const f = parseAiderHistory(fixed);
  assert.deepEqual(f.commands.at(-1), { command: "aider's auto-test (--test-cmd)", failed: false });
  // Declined: still failing.
  const declined = fixed.replace('[Yes]: y', '[Yes]: n');
  assert.deepEqual(parseAiderHistory(declined).commands, [{ command: "aider's auto-test (--test-cmd)", failed: true }]);
  // The same file again with a fix applied: the brief lists nothing failing.
  const root = path.join(dir, 'fx');
  assert.deepEqual(buildBrief(f, { root }).failed, []);
  assert.deepEqual(buildBrief(parseAiderHistory(declined), { root }).failed, [{ command: "aider's auto-test (--test-cmd)" }]);
  // /lint: a failure shows in the question to fix it; "Create new file?" answered no is no new file.
  const lint = [started('2026-12-20 17:00:00'), you('/lint'), tool('Fix lint errors in src/a.js? (Y)es/(N)o [Yes]: n'), '', you('Make b.js'), reply('ok'), tool('b.js'), tool('Create new file? (Y)es/(N)o [Yes]: n'), tool('Skipping edits to b.js'), ''].join('\n');
  const l = parseAiderHistory(lint);
  assert.deepEqual(l.commands, [{ command: '/lint', failed: true }]);
  assert.equal(l.files.size, 0);
});

test('where the history is: the top of the repository, or the file AIDER_CHAT_HISTORY_FILE or .aider.conf.yml names; found next to the other agents', async () => {
  const e = env('find');
  const repo = path.join(dir, 'find-repo');
  const sub = path.join(repo, 'pkg');
  await mkdir(sub, { recursive: true });
  const file = await writeAiderHistory(repo, aiderStory());
  const sessions = await findSessions([repo, sub], e);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['aider', AIDER_ID, file, repo]]);
  // Another folder's history is not this one's.
  assert.deepEqual((await findSessions(path.join(dir, 'find-other'), e)).filter((s) => s.agent === 'aider'), []);
  // --chat-history-file in .aider.conf.yml, relative to the repository; AIDER_CHAT_HISTORY_FILE, absolute.
  const moved = path.join(dir, 'find-moved');
  await writeAiderHistory(moved, '', '.aider.conf.yml');
  await writeFile(path.join(moved, '.aider.conf.yml'), "# comment\nchat-history-file: 'logs/aider.md'   # where it goes\nread: [CONVENTIONS.md]\n");
  const there = await writeAiderHistory(moved, aiderStory(), 'logs/aider.md');
  assert.deepEqual((await findAiderSessions(moved, e)).map((s) => s.file), [there]);
  const elsewhere = await writeAiderHistory(path.join(dir, 'find-env'), aiderStory(), 'my.md');
  assert.deepEqual((await findAiderSessions(path.join(dir, 'find-empty'), { ...e, AIDER_CHAT_HISTORY_FILE: elsewhere })).map((s) => s.file), [elsewhere]);
  assert.equal(confHistoryFile('chat-history-file: a/b.md\n'), 'a/b.md');
  assert.equal(confHistoryFile('chat-history-file: "c d.md"\r\n'), 'c d.md');
  assert.equal(confHistoryFile('model: x\n'), undefined);
  // The session is read from the file: readSession fills the end from the file's time.
  const rec = await readSession(sessions[0]!, e);
  assert.equal(rec.agent, 'aider');
  assert.deepEqual(rec.prompts.length, 4);
  assert.ok(rec.end !== undefined && rec.start !== undefined && rec.end >= rec.start);
  assert.equal(rec.cwd, repo);
  // --from-session <path>: only a file with Aider's header counts; `aider` names the newest.
  const byPath = await pickSession(sessions, file, repo);
  assert.deepEqual([byPath.agent, byPath.id, byPath.cwd], ['aider', AIDER_ID, repo]);
  assert.equal((await pickSession(sessions, 'aider', repo)).file, file);
  const notes = path.join(dir, 'notes.md');
  await writeFile(notes, '# My notes\n');
  assert.equal(await aiderHistoryFile(notes), false);
  assert.equal(await aiderHistoryFile(file), true);
  await assert.rejects(pickSession(sessions, notes, repo), /is not an Aider chat history/);
  await assert.rejects(pickSession(sessions, 'codex', repo), /No Codex session found/);
});

test('a history of many megabytes: only its end is read, as far back as the newest session with input starts', async () => {
  const e = env('big');
  const repo = path.join(dir, 'big-repo');
  // An old session of 6 MB of replies, then the story: the story's header is inside the first window.
  const filler = `${started('2026-01-02 03:04:05')}\n${you('Old goal.')}\n${reply('y'.repeat(1000)).repeat(6000)}\n`;
  await writeAiderHistory(repo, filler + aiderStory());
  const [s] = (await findSessions(repo, e)).filter((x) => x.agent === 'aider');
  assert.equal(s!.id, AIDER_ID);
  assertStory(await readSession(s!, e));
  // The last session is longer than the first window: its header is found by reading further back.
  const longTail = `${started('2026-12-21 01:00:00')}\n${you('Big one.')}\n${reply('z'.repeat(1000)).repeat(5000)}\n${tool('Applied edit to big.js')}\n`;
  await writeAiderHistory(repo, olderSession() + longTail);
  const rec = await readSession((await findSessions(repo, e)).find((x) => x.agent === 'aider')!, e);
  assert.deepEqual([rec.id, rec.prompts, [...rec.files.keys()]], ['20261221-010000', ['Big one.'], ['big.js']]);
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

test('the brief where Aider can be told to read it: .baton/handoff.md, and a .aider.conf.yml with read: only when the repository has none; the repository\'s own files untouched', async () => {
  const e = env('w');
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const at = (repo: string, rel: string) => path.join(repo, ...rel.split('/'));
  // No config at all: Baton makes one (kept out of git, first line marked) that reads the brief by its absolute path.
  const a = gitRepo('ai-a');
  const first = await writeAiderHandoff(a, text, e);
  assert.deepEqual([first.file, first.excluded, first.conf, first.confSkipped, first.command], [at(a, AIDER_HANDOFF), true, at(a, '.aider.conf.yml'), undefined, '/read .baton/handoff.md']);
  const conf = await readFile(at(a, '.aider.conf.yml'), 'utf8');
  assert.equal(conf, `${AIDER_CONF_MARK}\nread: ['${at(a, AIDER_HANDOFF)}']\n`);
  assert.equal(status(a), '', 'neither file is a change git sees');
  assert.equal(await excluded(a, AIDER_HANDOFF), 1);
  assert.equal(await excluded(a, '.aider.conf.yml'), 1);
  // Again: the brief is replaced, the config made again, no second exclude line.
  await writeAiderHandoff(a, text.replace('# Handoff', '# Handoff 2'), e);
  assert.match(await readFile(at(a, AIDER_HANDOFF), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, '.aider.conf.yml'), 1);

  // The repository's own .aider.conf.yml (tracked or not): never edited; the command to type is given.
  for (const [name, tracked] of [['ai-b', true], ['ai-c', false]] as const) {
    const b = gitRepo(name);
    await writeFile(at(b, '.aider.conf.yml'), 'model: sonnet\nread: [CONVENTIONS.md]\n');
    if (tracked) commit(b, '.aider.conf.yml');
    const r = await writeAiderHandoff(b, text, e);
    assert.equal(r.conf, undefined);
    assert.match(r.confSkipped ?? '', /this repository has its own \.aider\.conf\.yml, which Baton does not edit/);
    assert.equal(await readFile(at(b, '.aider.conf.yml'), 'utf8'), 'model: sonnet\nread: [CONVENTIONS.md]\n');
    assert.ok((await stat(at(b, AIDER_HANDOFF))).isFile());
  }
  // A home config with read: would be replaced by a new one in the repository: Baton makes none.
  const home = env('w-home');
  await mkdir(home.HOME!, { recursive: true });
  await writeFile(path.join(home.HOME!, '.aider.conf.yml'), 'read: ~/conventions.md\n');
  const d = gitRepo('ai-d');
  const viaHome = await writeAiderHandoff(d, text, home);
  assert.equal(viaHome.conf, undefined);
  assert.match(viaHome.confSkipped ?? '', /your \.aider\.conf\.yml in the home folder sets "read:"/);
  await assert.rejects(stat(at(d, '.aider.conf.yml')));
  // A home config that sets other things only does not stop it.
  await writeFile(path.join(home.HOME!, '.aider.conf.yml'), 'dark-mode: true\n');
  assert.equal((await writeAiderHandoff(d, text, home)).conf, at(d, '.aider.conf.yml'));

  // A quote in the repository's path is doubled in the YAML.
  const spaced = gitRepo("ai it's");
  const s = await writeAiderHandoff(spaced, text, e);
  assert.equal(await readFile(at(spaced, '.aider.conf.yml'), 'utf8'), `${AIDER_CONF_MARK}\nread: ['${at(spaced, AIDER_HANDOFF).replace(/'/g, "''")}']\n`);

  // A tracked brief file, or one Baton did not write: left alone.
  const f = gitRepo('ai-f');
  await mkdir(path.dirname(at(f, AIDER_HANDOFF)), { recursive: true });
  await writeFile(at(f, AIDER_HANDOFF), '# Theirs\n');
  await assert.rejects(writeAiderHandoff(f, text, e), /Baton did not write it; Baton does not overwrite it/);
  commit(f, AIDER_HANDOFF);
  await assert.rejects(writeAiderHandoff(f, text, e), /is tracked by git in this repository; Baton does not overwrite it/);
  assert.equal(await readFile(at(f, AIDER_HANDOFF), 'utf8'), '# Theirs\n');
});
