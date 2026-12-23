import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DROID_CONTEXT, DROID_FALLBACK, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent } from '../src/brief.js';
import { CLIENTS, CLIENT_NAMES, DROID_KEEP, GLOBAL_CLIENTS, configFile, entryFor, runConnect, sameEntry, type ConnectInput } from '../src/connect.js';
import { droidHome, droidSessionAt, droidSessionsDir, findDroidSessions, parseDroidSession, readDroidSession } from '../src/droid-session.js';
import { briefNextStep, callingAgent, writeDroidContext } from '../src/handoff.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { DROID_ID, DROID_SECOND_ID, droidStory, jsonl, writeDroidSession } from './droid-fixtures.js';
import { LEAKS } from './session-fixtures.js';

/**
 * Factory Droid CLI sessions (npm `@factory/cli` 1.40.0: ~/.factory/sessions/<project-dir>/<uuid>.jsonl and the flat
 * layout, a session_start summary line then message records), the brief written to `.factory/AGENTS.md` (fallback
 * .baton/handoff.md), and the MCP config (.factory/mcp.json in the project, or --global ~/.factory/mcp.json, JSONC).
 * Every path is under a temp folder; no real ~/.factory is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  for (const leak of ['LEAK-STATE', 'LEAK-HOOK']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-droid-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Factory Droid CLI's home is `<home>/.factory` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; factory: string }> {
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
  return { env, h, repo, factory: path.join(h, '.factory') };
}

function assertStory(rec: SessionRecord, repo: string, outside = path.resolve(repo, '/elsewhere/notes.txt')): void {
  assert.equal(rec.agent, 'droid');
  assert.equal(rec.cwd, repo);
  // The person's prompts; the llm_only context, the hook run, the user_only message, the system notice and the
  // queued-answer UI message are not.
  assert.deepEqual(rec.prompts, ['Add a --port flag to the server, default 8080, and make the tests pass.', 'Also keep the old behaviour behind a flag.']);
  assert.deepEqual(rec.plan, [
    { step: 'Parse --port in the CLI', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document the flag in the README', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'TodoWrite');
  // Applied edits only: the failed Edit changed nothing; Create is `created`, Edit and MultiEdit `edited`; ApplyPatch
  // adds, updates and deletes; the hook message's Edit is not a call.
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [
    ['src/server.js', 'edited'],
    ['src/port.js', 'created'],
    [outside, 'created'],
    ['src/patch.js', 'created'],
    ['src/old.js', 'deleted'],
    ['src/multi.js', 'edited'],
  ]);
  // Execute: the failed run's exit code from "Error: Exit code 1"; a background run and one with no result are unrecorded.
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false },
    { command: 'npm run watch', failed: false, unrecorded: true },
    { command: 'npm run build', failed: false, unrecorded: true },
    { command: 'npm run typecheck', failed: false },
  ]);
  // The answered AskUser (t13) is closed by the UI's answer message; the queued one (t14) and the last message's
  // question are open.
  assert.deepEqual(rec.questions, ['Which port range is allowed here?', 'Should the port flag also work for --host?']);
  assert.equal(rec.toolCalls, 16);
  assert.equal(rec.start, Date.parse('2026-12-21T10:00:01.000Z'));
  assert.equal(rec.end, Date.parse('2026-12-21T10:00:39.000Z'));
}

test('a Factory Droid CLI session: prompts, TodoWrite plan, applied edits and ApplyPatch, Execute exit codes, queued AskUser; reasoning, outputs, hook runs and file bodies never read', async () => {
  const { env, repo, factory } = await home('read');
  const file = await writeDroidSession(factory, repo, DROID_ID, droidStory(repo));
  // Parsed in memory.
  assertStory(parseSession('droid', jsonl(droidStory(repo)), repo), repo);
  assertStory(parseDroidSession(jsonl(droidStory(repo)), repo), repo);
  // From disk.
  const found = await findSessions(repo, env);
  const mine = found.filter((s) => s.agent === 'droid');
  assert.deepEqual(mine.map((s) => [s.agent, s.id, s.file, s.cwd]), [['droid', DROID_ID, file, repo]]);
  // The session's settings.json beside the transcript is not a session.
  assert.equal(found.filter((s) => s.file.endsWith('.settings.json')).length, 0);
  const rec = await readSession(mine[0]!, env);
  assert.equal(rec.id, DROID_ID);
  assertStory(rec, repo);

  // The brief for Factory Droid CLI: its header, the TodoWrite to-dos, its files and commands; never a leak.
  const brief = buildBrief(rec, { root: repo, target: 'droid', prompts: true });
  const md = formatBrief(brief, 'droid', { from: 'dan/droid@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /^<!-- baton-handoff/);
  assert.match(md, /# Handoff from a Factory Droid CLI session, for Factory Droid CLI/);
  assert.match(md, /Recreate it with TodoWrite/);
  assert.match(md, /- \[x\] Parse --port in the CLI/);
  assert.match(md, /- `npm test` \(exit 1\)/);
  assert.match(md, /src\/port\.js` \(created\)/);
  assert.match(md, /Should the port flag also work for --host\?/);
  assert.match(md, /instructions \(AGENTS\.md, \.factory\/AGENTS\.md\) and settings come first/);
  assert.match(md, /Delete this file once the work is picked up/);
  // Format matching: the agent name and its label; other agents are unaffected.
  assert.equal(formatFor('droid'), 'droid');
  assert.equal(formatFor('Factory Droid CLI'), 'droid');
  assert.equal(formatFor('factory-droid'), 'droid');
  assert.equal(formatFor('Factory Droid CLI 1.40.0'), 'droid');
  assert.equal(formatFor('claude-code'), 'claude-code');
  assert.equal(knownAgent('droid'), true);
  assert.equal(knownAgent('Factory Droid CLI'), true);
  assert.equal(knownAgent('droidx'), false);
});

test('Factory Droid CLI transcripts: empty and junk files give an empty record; torn lines and unknown records are skipped; a first line that is not session_start is not a transcript', async () => {
  const { env, repo, factory } = await home('edges');
  // Empty and junk: an empty record, no error.
  for (const text of ['', '\n\n', 'not json\n{"broken":\n', '{}\n[]\n']) {
    const rec = parseDroidSession(text, repo);
    assert.equal(rec.agent, 'droid');
    assert.equal(rec.cwd, repo);
    assert.deepEqual(rec.prompts, []);
    assert.deepEqual(rec.commands, []);
    assert.deepEqual(rec.questions, []);
    assert.equal(rec.toolCalls, 0);
  }
  // A torn trailing line (the CLI defers it) and a bad line in the middle are skipped; the rest is read.
  const good = droidStory(repo);
  const torn = jsonl(good.slice(0, 5)) + '{"type":"message","message":{"role":"user","con' + '\n';
  const rec = parseDroidSession(torn, repo);
  assert.deepEqual(rec.prompts, ['Add a --port flag to the server, default 8080, and make the tests pass.']);
  assert.equal(rec.plan.length, 3);
  // A message with no id, a tool_result for a call this parser never saw, and a tool_use with no name: skipped or counted, no crash.
  const odd = [
    { type: 'session_start', cwd: repo },
    { type: 'message', message: { role: 'user', content: [{ type: 'tool_result', toolUseId: 'nope', content: 'x' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { file_path: path.join(repo, 'a.ts') } }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x1', input: {} }] } },
  ];
  const r2 = parseDroidSession(odd.map((e) => JSON.stringify(e)).join('\n'), repo);
  assert.equal(r2.id, '');
  // Both tool_use blocks count as calls (the nameless one changes nothing).
  assert.equal(r2.toolCalls, 2);
  assert.deepEqual(r2.prompts, []);

  // On disk: a file whose first line is not session_start is not a Droid transcript (not listed, not picked by path).
  const notDroid = path.join(factory, 'sessions', 'some-project', 'not-droid.jsonl');
  await mkdir(path.dirname(notDroid), { recursive: true });
  await writeFile(notDroid, jsonl([{ type: 'user', sessionId: 'x', cwd: repo, message: { role: 'user', content: 'hi' } }]));
  const junk = path.join(factory, 'sessions', 'some-project', 'junk.jsonl');
  await writeFile(junk, 'not json at all\n');
  // A session three folders deep is not one of Droid's layouts (sessions/<dir>/<uuid>.jsonl or flat).
  const deep = path.join(factory, 'sessions', 'a', 'b', 'deep.jsonl');
  await mkdir(path.dirname(deep), { recursive: true });
  await writeFile(deep, jsonl([{ type: 'session_start', sessionId: 'deep', cwd: repo }]));
  // An empty file, and a non-jsonl file.
  const empty = path.join(factory, 'sessions', 'empty.jsonl');
  await writeFile(empty, '');
  await writeFile(path.join(factory, 'sessions', 'notes.txt'), 'hello');
  assert.deepEqual(await findDroidSessions([repo], env), []);
  assert.equal(await droidSessionAt(notDroid, env), undefined);
  assert.equal(await droidSessionAt(junk, env), undefined);
  assert.equal(await droidSessionAt(deep, env), undefined);
  assert.equal(await droidSessionAt(path.join(factory, 'sessions', 'notes.txt'), env), undefined);
  // A missing sessions folder: nothing listed, no error.
  const nothing = await findDroidSessions([repo], { ...env, BATON_DROID_DIR: path.join(dir, 'does-not-exist') });
  assert.deepEqual(nothing, []);
});

test('Factory Droid CLI paths: home (FACTORY_HOME_OVERRIDE, BATON_DROID_DIR), sessions dir (FACTORY_SESSIONS_HOME), posix and win32', () => {
  // Home: ~/.factory on every platform (USERPROFILE on Windows, HOME elsewhere).
  assert.equal(droidHome({ HOME: '/Users/me' }, 'darwin'), path.posix.join('/Users/me', '.factory'));
  assert.equal(droidHome({ HOME: '/home/me' }, 'linux'), path.posix.join('/home/me', '.factory'));
  assert.equal(droidHome({ USERPROFILE: 'C:\\Users\\me' }, 'win32'), 'C:\\Users\\me\\.factory');
  assert.equal(droidHome({ HOME: '/home/x', USERPROFILE: 'C:\\Users\\me' }, 'win32'), 'C:\\Users\\me\\.factory');
  assert.equal(droidHome({ HOME: '/Users/me', USERPROFILE: 'C:\\Users\\me' }, 'darwin'), path.posix.join('/Users/me', '.factory'));
  // FACTORY_HOME_OVERRIDE (the binary's own) moves it when non-empty; resolved.
  assert.equal(droidHome({ HOME: '/Users/me', FACTORY_HOME_OVERRIDE: '/var/factory' }, 'darwin'), '/var/factory');
  assert.equal(droidHome({ HOME: '/Users/me', FACTORY_HOME_OVERRIDE: '  ' }, 'darwin'), path.posix.join('/Users/me', '.factory'));
  assert.equal(droidHome({ USERPROFILE: 'C:\\Users\\me', FACTORY_HOME_OVERRIDE: 'D:\\fhome' }, 'win32'), 'D:\\fhome');
  assert.equal(droidHome({ HOME: '/Users/me', FACTORY_HOME_OVERRIDE: 'rel/f' }, 'darwin'), path.posix.resolve('rel/f'));
  // BATON_DROID_DIR (Baton's own) wins over everything.
  assert.equal(droidHome({ HOME: '/Users/me', FACTORY_HOME_OVERRIDE: '/var/factory', BATON_DROID_DIR: '/b/droid' }, 'darwin'), '/b/droid');
  // Sessions folder: <home>/sessions; FACTORY_SESSIONS_HOME when non-empty is the folder itself (resolved).
  assert.equal(droidSessionsDir({ HOME: '/Users/me' }, 'darwin'), path.posix.join('/Users/me', '.factory', 'sessions'));
  assert.equal(droidSessionsDir({ USERPROFILE: 'C:\\Users\\me' }, 'win32'), 'C:\\Users\\me\\.factory\\sessions');
  assert.equal(droidSessionsDir({ HOME: '/Users/me', FACTORY_HOME_OVERRIDE: '/var/factory' }, 'darwin'), path.posix.join('/var/factory', 'sessions'));
  assert.equal(droidSessionsDir({ HOME: '/Users/me', FACTORY_SESSIONS_HOME: '/var/s' }, 'darwin'), '/var/s');
  assert.equal(droidSessionsDir({ HOME: '/Users/me', FACTORY_SESSIONS_HOME: '  ', FACTORY_HOME_OVERRIDE: '/var/factory' }, 'darwin'), path.posix.join('/var/factory', 'sessions'));
  assert.equal(droidSessionsDir({ HOME: '/Users/me', FACTORY_SESSIONS_HOME: 'rel/s' }, 'darwin'), path.posix.resolve('rel/s'));
});

test('Factory Droid CLI sessions on disk: nested and flat layouts, matched by the summary line\'s cwd (real path, /private), newest first, sibling folders and other agents excluded', async () => {
  const { env, h, repo, factory } = await home('find');
  const first = await writeDroidSession(factory, repo, DROID_ID, droidStory(repo, DROID_ID));
  const second = await writeDroidSession(factory, repo, DROID_SECOND_ID, droidStory(repo, DROID_SECOND_ID));
  // A session of a sibling folder that only shares a name prefix is not this folder's.
  const sibling = path.join(h, 'app2');
  await mkdir(sibling, { recursive: true });
  await writeDroidSession(factory, sibling, '11111111-2222-4333-8444-555555555555', droidStory(sibling, '11111111-2222-4333-8444-555555555555'));
  // The older flat layout: <sessions>/<uuid>.jsonl (a session that moved between layouts).
  const flatId = '33333333-4444-4555-8666-777777777777';
  const flat = await writeDroidSession(factory, repo, flatId, [{ type: 'session_start', sessionId: flatId, lastCwd: repo }], true);
  // Older write first, so the second is the newest.
  const past = new Date(Date.now() - 60_000);
  await utimes(first, past, past);
  await utimes(flat, new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));

  const found = await findDroidSessions([repo], env);
  assert.deepEqual(found.map((s) => s.id), [DROID_SECOND_ID, flatId, DROID_ID]);
  assert.equal(found[0]!.file, second);
  assert.equal(found[0]!.cwd, repo);
  // findSessions lists them with the others.
  const all = await findSessions(repo, env);
  assert.deepEqual(all.filter((s) => s.agent === 'droid').map((s) => s.id), [DROID_SECOND_ID, flatId, DROID_ID]);
  // The flat session reads by its lastCwd too.
  const flatRec = await readDroidSession(found[1]!);
  assert.equal(flatRec.cwd, repo);
  assert.equal(flatRec.id, flatId);
  // --from-session droid = the newest; an id prefix; an explicit path (told apart by its folder under the Droid sessions folder).
  const picked = await pickSession(all, 'droid', repo, env);
  assert.equal(picked.agent, 'droid');
  assert.equal(picked.id, DROID_SECOND_ID);
  const byId = await pickSession(all, DROID_ID.slice(0, 8), repo, env);
  assert.equal(byId.id, DROID_ID);
  const byPath = await pickSession(all, first, repo, env);
  assert.equal(byPath.agent, 'droid');
  assert.equal(byPath.id, DROID_ID);
  assert.equal((await droidSessionAt(first, env))?.id, DROID_ID);
  assert.equal((await droidSessionAt(flat, env))?.id, flatId);
  // A transcript outside the Droid sessions folder is not Factory Droid CLI's (a Claude Code file stays Claude Code's).
  assert.equal(await droidSessionAt(path.join(h, 'elsewhere', `${DROID_ID}.jsonl`), env), undefined);
  // A symlinked checkout: the session's summary names the real path; the symlink alias finds it.
  const link = path.join(h, 'app-link');
  await symlink(repo, link);
  const viaLink = await findDroidSessions([link], env);
  assert.deepEqual(viaLink.map((s) => s.id), [DROID_SECOND_ID, flatId, DROID_ID]);
  // FACTORY_SESSIONS_HOME moves the folder the sessions are read from; FACTORY_HOME_OVERRIDE moves the home.
  const moved = path.join(h, 'moved-sessions');
  await writeDroidSession(moved, repo, '22222222-3333-4444-8555-666666666666', droidStory(repo, '22222222-3333-4444-8555-666666666666'), true);
  const fromEnv = await findDroidSessions([repo], { ...env, FACTORY_SESSIONS_HOME: moved });
  assert.deepEqual(fromEnv.map((s) => s.id), ['22222222-3333-4444-8555-666666666666']);
  const movedHome = path.join(h, 'moved-home');
  await writeDroidSession(movedHome, repo, '44444444-5555-4666-8777-888888888888', droidStory(repo, '44444444-5555-4666-8777-888888888888'));
  const fromHome = await findDroidSessions([repo], { ...env, FACTORY_HOME_OVERRIDE: movedHome });
  assert.deepEqual(fromHome.map((s) => s.id), ['44444444-5555-4666-8777-888888888888']);
  // BATON_DROID_DIR wins over both.
  const fromOurs = await findDroidSessions([repo], { ...env, FACTORY_HOME_OVERRIDE: movedHome, BATON_DROID_DIR: factory });
  // FACTORY_SESSIONS_HOME is the folder itself, so it wins over the home (as the CLI's own order does).
  assert.deepEqual((await findDroidSessions([repo], { ...env, FACTORY_SESSIONS_HOME: moved, BATON_DROID_DIR: factory })).map((s) => s.id), ['22222222-3333-4444-8555-666666666666']);
  assert.deepEqual(fromOurs.map((s) => s.id), [DROID_SECOND_ID, flatId, DROID_ID]);
});

test('Factory Droid CLI brief: format droid, .factory/AGENTS.md read with AGENTS.md in a trusted folder (fallback .baton/handoff.md), kept out of git; no calling-agent marker', async () => {
  // Factory Droid CLI sets no variable that tells it ran `baton resume`: none is guessed.
  assert.equal(callingAgent({}), undefined);
  assert.equal(callingAgent({ FACTORY_PROJECT_DIR: '/p' }), undefined);
  assert.match(briefNextStep('droid', {})!, /start a new Factory Droid CLI session \(droid\)/);
  assert.match(briefNextStep('droid', {})!, /trust the folder/);
  assert.match(briefNextStep('droid', {})!, /read \.baton\/handoff\.md/);

  const { h } = await home('brief');
  const repo = path.join(h, 'repo');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  await mkdir(repo, { recursive: true });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  const text = `${HANDOFF_MARK}\n\n# Handoff from a Claude Code session\n`;
  // The repository's own AGENTS.md and CLAUDE.md are read beside the brief and left alone; reported as beside.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our rules\n');
  await writeFile(path.join(repo, 'CLAUDE.md'), '# Our Claude rules\n');
  git('add', 'AGENTS.md', 'CLAUDE.md');
  git('commit', '-q', '-m', 'init');

  const r = await writeDroidContext(repo, text);
  assert.equal(r.via, 'agents');
  assert.equal(r.file, path.join(repo, '.factory', 'AGENTS.md'));
  assert.deepEqual(r.beside, ['AGENTS.md', 'CLAUDE.md']);
  assert.equal(r.excluded, true);
  assert.equal(await readFile(r.file, 'utf8'), text);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our rules\n');
  assert.match(await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.factory\/AGENTS\.md/);
  // Twice: still ours, rewritten.
  const again = await writeDroidContext(repo, `${HANDOFF_MARK}\n\nSecond brief.\n`);
  assert.equal(again.via, 'agents');
  assert.equal(again.file, r.file);
  assert.equal(await readFile(r.file, 'utf8'), `${HANDOFF_MARK}\n\nSecond brief.\n`);

  // The person's own .factory/AGENTS.md is not ours: the brief goes to .baton/handoff.md.
  await writeFile(r.file, '# my own factory instructions\n');
  const fallback = await writeDroidContext(repo, text);
  assert.equal(fallback.via, 'file');
  assert.equal(fallback.file, path.join(repo, '.baton', 'handoff.md'));
  assert.equal(fallback.excluded, true);
  assert.equal(await readFile(r.file, 'utf8'), '# my own factory instructions\n');
  assert.match(await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.baton\/handoff\.md/);

  // A compatible name in .factory/ (CLAUDE.md) of the person's is theirs too; a .factory folder in another letter case is written in place.
  const repoCase = path.join(h, 'repo-case');
  await mkdir(path.join(repoCase, '.Factory'), { recursive: true });
  await writeFile(path.join(repoCase, '.Factory', 'CLAUDE.md'), '# their claude rules\n');
  const cased = await writeDroidContext(repoCase, text);
  assert.equal(cased.via, 'file');
  assert.equal(await readFile(path.join(repoCase, '.Factory', 'CLAUDE.md'), 'utf8'), '# their claude rules\n');
  const repoUpper = path.join(h, 'repo-upper');
  await mkdir(path.join(repoUpper, '.Factory'), { recursive: true });
  const upper = await writeDroidContext(repoUpper, text);
  assert.equal(upper.via, 'agents');
  assert.equal(upper.file, path.join(repoUpper, '.Factory', 'AGENTS.md'));

  // A .factory that is a file, not a folder: not written through; the fallback is used.
  const repoFile = path.join(h, 'repo-file');
  await mkdir(repoFile, { recursive: true });
  await writeFile(path.join(repoFile, '.factory'), 'not a folder\n');
  const asFile = await writeDroidContext(repoFile, text);
  assert.equal(asFile.via, 'file');
  assert.equal(await readFile(path.join(repoFile, '.factory'), 'utf8'), 'not a folder\n');

  // A git-tracked .factory/AGENTS.md is left alone too: with both taken, an error and nothing overwritten.
  const repo2 = path.join(h, 'repo2');
  await mkdir(path.join(repo2, '.factory'), { recursive: true });
  await mkdir(path.join(repo2, '.baton'), { recursive: true });
  await writeFile(path.join(repo2, '.factory', 'AGENTS.md'), '# a tracked factory rule\n');
  await writeFile(path.join(repo2, '.baton', 'handoff.md'), "# someone else's handoff\n");
  await assert.rejects(() => writeDroidContext(repo2, text), /Baton overwrites neither/);
  assert.equal(await readFile(path.join(repo2, '.factory', 'AGENTS.md'), 'utf8'), '# a tracked factory rule\n');
  assert.equal(await readFile(path.join(repo2, '.baton', 'handoff.md'), 'utf8'), "# someone else's handoff\n");
  // A git-tracked .factory/AGENTS.md with no fallback yet: the fallback is used.
  const repo3 = path.join(h, 'repo3');
  await mkdir(path.join(repo3, '.factory'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo3 });
  await writeFile(path.join(repo3, '.factory', 'AGENTS.md'), '# a tracked factory rule\n');
  execFileSync('git', ['-C', repo3, 'add', '.factory/AGENTS.md']);
  const tracked = await writeDroidContext(repo3, text);
  assert.equal(tracked.via, 'file');
  assert.equal(tracked.file, path.join(repo3, '.baton', 'handoff.md'));
  assert.equal(await readFile(path.join(repo3, '.factory', 'AGENTS.md'), 'utf8'), '# a tracked factory rule\n');
});

test('Factory Droid CLI mcp-config: the project\'s .factory/mcp.json and --global <factory home>/mcp.json (JSONC, comments and trailing commas kept)', () => {
  const env = { HOME: '/Users/me' };
  const opts = { home: '/Users/me', env };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  assert.equal(CLIENTS.includes('droid'), true);
  assert.equal(CLIENT_NAMES.droid, 'Factory Droid CLI');
  assert.equal(GLOBAL_CLIENTS.includes('droid'), true);
  assert.deepEqual([...DROID_KEEP], ['type', 'env', 'url', 'headers', 'oauth', 'disabled', 'enabledTools', 'disabledTools', 'timeout', 'connectTimeout']);
  // Project: <project>/.factory/mcp.json; --global: <home>/.factory/mcp.json.
  assert.equal(configFile('droid', mac, opts), path.posix.join('/p', '.factory', 'mcp.json'));
  assert.equal(configFile('droid', mac, { ...opts, global: true }), path.posix.join('/Users/me', '.factory', 'mcp.json'));
  // FACTORY_HOME_OVERRIDE moves the user file (resolved against the project when relative); BATON_DROID_DIR wins.
  assert.equal(configFile('droid', mac, { ...opts, global: true, env: { FACTORY_HOME_OVERRIDE: '/var/factory' } }), path.posix.join('/var', 'factory', 'mcp.json'));
  assert.equal(configFile('droid', mac, { ...opts, global: true, env: { FACTORY_HOME_OVERRIDE: 'rel/f' } }), path.posix.join('/p', 'rel', 'f', 'mcp.json'));
  assert.equal(configFile('droid', mac, { ...opts, global: true, env: { BATON_DROID_DIR: '/b/droid' } }), path.posix.join('/b', 'droid', 'mcp.json'));
  assert.equal(configFile('droid', mac, { ...opts, global: true, env: { BATON_DROID_DIR: 'rel/d' } }), path.posix.join('/p', 'rel', 'd', 'mcp.json'));
  // The project file does not move with the home variables.
  assert.equal(configFile('droid', mac, { ...opts, env: { FACTORY_HOME_OVERRIDE: '/var/factory', BATON_DROID_DIR: '/b/droid' } }), path.posix.join('/p', '.factory', 'mcp.json'));
  // Windows: %USERPROFILE%\.factory\mcp.json and <project>\.factory\mcp.json.
  assert.equal(configFile('droid', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\p', '.factory', 'mcp.json'));
  assert.equal(configFile('droid', win, { home: 'C:\\Users\\u', env: {}, global: true }), path.win32.join('C:\\Users\\u', '.factory', 'mcp.json'));
  assert.equal(configFile('droid', win, { home: 'C:\\Users\\u', env: { FACTORY_HOME_OVERRIDE: 'D:\\fhome' }, global: true }), path.win32.join('D:\\fhome', 'mcp.json'));

  const input: ConnectInput = { mcp: '/mcp.js', agent: 'droid', node: 'node', nodeAbsolute: '/node', project: '/p', platform: 'darwin' };
  const entry = entryFor('droid', input);
  assert.deepEqual(entry, { command: 'node', args: ['/mcp.js', '--agent', 'droid'] });
  // The entry's user keys are not a difference and are kept on update.
  assert.equal(sameEntry({ command: 'node', args: ['/mcp.js', '--agent', 'droid'], timeout: 60, disabled: false }, entry, DROID_KEEP), true);
  assert.equal(sameEntry({ command: 'node', args: ['/mcp.js', '--agent', 'droid'], timeout: 60 }, entry), false);
});

test('Factory Droid CLI mcp-config --write / --remove: project .factory/mcp.json and --global ~/.factory/mcp.json (JSONC comments and trailing commas kept, other settings and entry keys kept)', async () => {
  const root = path.join(dir, 'connect');
  const project = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const env: Record<string, string> = { HOME: homeDir, USERPROFILE: homeDir, APPDATA: path.join(homeDir, 'AppData', 'Roaming') };
  const input: ConnectInput = { mcp: path.join(root, 'mcp.js'), agent: 'droid', node: 'node', nodeAbsolute: '/node/bin/node', project, platform: process.platform };
  const run = (action: 'write' | 'remove', extra: { global?: boolean } = {}) => {
    let out = '';
    return runConnect({
      action,
      client: 'droid',
      yes: true,
      global: extra.global ?? false,
      input,
      home: homeDir,
      env,
      confirm: null,
      out: (t) => { out += t; },
      claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) },
      self: 'baton',
      configFile: path.join(homeDir, '.baton', 'config.json'),
    }).then((code) => ({ code, out }));
  };
  // Project: .factory/mcp.json under "mcpServers", the entry { command, args }; JSONC comments, trailing commas, other
  // settings and entry keys kept.
  const projFile = path.join(project, '.factory', 'mcp.json');
  await mkdir(path.dirname(projFile), { recursive: true });
  await writeFile(
    projFile,
    `{\n  // kept: my comment\n  "settings": { "model": "claude-sonnet-4-5", },\n  "mcpServers": {\n    "other": { "command": "other", "args": [], "timeout": 30, },\n    "baton": { "command": "node", "args": ["/old.js"], "disabledTools": ["x"] },\n  },\n}\n`,
  );
  const w = await run('write');
  assert.equal(w.code, 0, w.out);
  const written = await readFile(projFile, 'utf8');
  assert.match(written, /\/\/ kept: my comment/);
  assert.match(written, /"model": "claude-sonnet-4-5",/);
  assert.match(written, /"timeout": 30,/);
  const parsed = JSON.parse(written.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1'));
  assert.deepEqual(parsed.mcpServers.baton, { ...entryFor('droid', input), disabledTools: ['x'] });
  assert.deepEqual(parsed.mcpServers.other, { command: 'other', args: [], timeout: 30 });
  assert.match(w.out, /\.factory[/\\]mcp\.json/);
  assert.match(w.out, /does not draw MCP Apps views/);
  assert.match(w.out, /reloads when an mcp\.json changes/);
  const same = await run('write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  const rm = await run('remove');
  assert.equal(rm.code, 0, rm.out);
  const removedText = await readFile(projFile, 'utf8');
  assert.match(removedText, /\/\/ kept: my comment/);
  assert.ok(!removedText.includes('/old.js') && !removedText.includes('"baton"'), removedText);
  assert.deepEqual(JSON.parse(removedText.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1')).mcpServers, { other: { command: 'other', args: [], timeout: 30 } });

  // --global: the user mcp.json under the Factory home (~/.factory), read for every project; the project's file untouched.
  const userFile = path.join(homeDir, '.factory', 'mcp.json');
  await mkdir(path.dirname(userFile), { recursive: true });
  await writeFile(userFile, `{\n  "theme": "dark",\n  "mcpServers": {\n    "other": { "command": "other", "args": [] }\n  }\n}\n`);
  const gw = await run('write', { global: true });
  assert.equal(gw.code, 0, gw.out);
  const gparsed = JSON.parse(await readFile(userFile, 'utf8'));
  assert.equal(gparsed.theme, 'dark');
  assert.deepEqual(gparsed.mcpServers.baton, entryFor('droid', input));
  assert.deepEqual(gparsed.mcpServers.other, { command: 'other', args: [] });
  assert.match(gw.out, /apply to every project/);
  const gsame = await run('write', { global: true });
  assert.equal(gsame.code, 0, gsame.out);
  assert.match(gsame.out, /nothing to change/);
  const grm = await run('remove', { global: true });
  assert.equal(grm.code, 0, grm.out);
  assert.deepEqual(JSON.parse(await readFile(userFile, 'utf8')), { theme: 'dark', mcpServers: { other: { command: 'other', args: [] } } });
  // A fresh project gets its .factory/mcp.json created.
  const fresh = path.join(root, 'fresh');
  await mkdir(fresh, { recursive: true });
  const freshInput = { ...input, project: fresh };
  let freshOut = '';
  const fw = await runConnect({
    action: 'write',
    client: 'droid',
    yes: true,
    global: false,
    input: freshInput,
    home: homeDir,
    env,
    confirm: null,
    out: (t) => { freshOut += t; },
    claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) },
    self: 'baton',
    configFile: path.join(homeDir, '.baton', 'config.json'),
  });
  assert.equal(fw, 0, freshOut);
  const created = JSON.parse(await readFile(path.join(fresh, '.factory', 'mcp.json'), 'utf8'));
  assert.deepEqual(created.mcpServers.baton, entryFor('droid', freshInput));
});
