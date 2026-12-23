import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, QODERCN_FALLBACK, QODERCN_RULES, buildBrief, formatBrief, formatFor, knownAgent } from '../src/brief.js';
import { CLIENTS, CLIENT_NAMES, GLOBAL_CLIENTS, QODERCN_KEEP, QODER_KEEP, configFile, entryFor, runConnect, sameEntry, type ConnectInput } from '../src/connect.js';
import { briefNextStep, callingAgent, writeQoderCNContext, writeQoderContext } from '../src/handoff.js';
import { findQodercnSessions, parseQodercnSession, qodercnFolderName, qodercnHome, qodercnProjectDir, qodercnSessionAt, qodercnSessionFile, qodercnStateFile } from '../src/qodercn-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { QODERCN_ID, QODERCN_SECOND_ID, jsonl, qodercnStory, writeQodercnSession } from './qodercn-fixtures.js';
import { LEAKS } from './session-fixtures.js';

/**
 * Qoder CLI CN sessions (npm `@qodercn-ai/qoderclicn` 1.2.3: ~/.qoder-cn/projects/<folder>/<session id>.jsonl, Claude
 * Code's JSONL shape with Qoder CLI's tools and Bash results), the brief written to `.qoder/rules/baton-handoff.md`
 * (the CN build's project config folder is `.qoder`; fallback .baton/handoff.md), the agent detected from QODERCN_CLI,
 * and the MCP config (.qoder/settings.local.json in the project, or --global ~/.qoder-cn/settings.json). Every path is
 * under a temp folder; no real ~/.qoder-cn is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  for (const leak of ['LEAK-STATE', 'LEAK-SIDECHAIN']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-qodercn-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Qoder CLI CN's folder is `<home>/.qoder-cn` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; qodercn: string }> {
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
  return { env, h, repo, qodercn: path.join(h, '.qoder-cn') };
}

function assertStory(rec: SessionRecord, repo: string, outside = path.resolve(repo, '/elsewhere/notes.txt')): void {
  assert.equal(rec.agent, 'qodercn');
  assert.equal(rec.cwd, repo);
  // The prompts; the meta caveat, the notification and the sidechain are not the person's.
  assert.deepEqual(rec.prompts, ['Add a --port flag to the server, default 8080, and make the tests pass.', 'Also keep the old behaviour behind a flag.']);
  assert.deepEqual(rec.plan, [
    { step: 'Parse --port in the CLI', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document the flag in the README', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'TodoWrite');
  // Applied edits only: the failed edit changed nothing; a new file (Write, toolUseResult.type "create") stays created.
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['src/server.js', 'edited'], ['src/port.js', 'created'], [outside, 'created']]);
  // Bash: the failed call's exit code from toolUseResult.exitCode; a call with no result yet: the session went on.
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false },
    { command: 'npm run build', failed: false },
  ]);
  // The answered question is not open; the open one and the last message's question are.
  // (A new prompt answers whatever was asked before it; the last message's question is open.)
  assert.deepEqual(rec.questions, ['Should the port flag also work for --host?']);
  assert.equal(rec.toolCalls, 10);
  assert.equal(rec.start, Date.parse('2026-12-21T10:00:01.000Z'));
}

test('a Qoder CLI CN session: prompts, TodoWrite plan, applied edits, Bash exit codes, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, qodercn } = await home('read');
  const file = await writeQodercnSession(qodercn, repo, QODERCN_ID, qodercnStory(repo));
  // Parsed in memory (Claude Code's JSONL shape, Qoder CLI's tools).
  assertStory(parseSession('qodercn', jsonl(qodercnStory(repo)), repo), repo);
  assertStory(parseQodercnSession(jsonl(qodercnStory(repo)), repo), repo);
  // From disk.
  const found = await findSessions(repo, env);
  const mine = found.filter((s) => s.agent === 'qodercn');
  assert.deepEqual(mine.map((s) => [s.agent, s.id, s.file, s.cwd]), [['qodercn', QODERCN_ID, file, repo]]);
  // The state folder and its sub-agent transcript are not listed as sessions.
  assert.equal(found.filter((s) => s.file.includes('agent-1')).length, 0);
  const rec = await readSession(mine[0]!, env);
  assert.equal(rec.id, QODERCN_ID);
  assertStory(rec, repo);

  // The brief for Qoder CLI CN: its header, the TodoWrite to-dos, its files and commands; never a leak.
  const brief = buildBrief(rec, { root: repo, target: 'qodercn', prompts: true });
  const md = formatBrief(brief, 'qodercn', { from: 'dan/qodercn@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /^<!-- baton-handoff/);
  assert.match(md, /# Handoff from a Qoder CLI CN session, for Qoder CLI CN/);
  assert.match(md, /Recreate it with TodoWrite/);
  assert.match(md, /- \[x\] Parse --port in the CLI/);
  assert.match(md, /- `npm test` \(exit 1\)/);
  assert.match(md, /src\/port\.js` \(created\)/);
  assert.match(md, /Should the port flag also work for --host\?/);
  assert.match(md, /rules \(\.qoder\/rules\) and AGENTS\.md come first/);
  assert.match(md, /Delete this file once the work is picked up/);
  // No other agent's brief is affected, and Qoder CLI CN is told apart from Qoder CLI.
  assert.equal(formatFor('qodercn'), 'qodercn');
  assert.equal(formatFor('qoderclicn'), 'qodercn');
  assert.equal(formatFor('qodercn-cli'), 'qodercn');
  assert.equal(formatFor('Qoder CLI CN 1.2.3'), 'qodercn');
  assert.equal(formatFor('qoder'), 'qoder');
  assert.equal(formatFor('qoder-cli'), 'qoder');
  assert.equal(formatFor('Qoder CLI 1.2.3'), 'qoder');
  assert.equal(formatFor('claude-code'), 'claude-code');
  assert.equal(knownAgent('qodercn'), true);
  assert.equal(knownAgent('qoderclicn'), true);
  assert.equal(knownAgent('Qoder CLI CN'), true);
  assert.equal(knownAgent('qoder'), true);
  assert.equal(knownAgent('qodercnx'), false);
});

test('Qoder CLI CN paths: home (QODERCN_CONFIG_DIR, QODERCN_CLI_HOME, QODERCN_CONFIG_DIR_NAME, BATON_QODERCN_DIR), project folder name (posix and win32), session file and state file', () => {
  // Home: ~/.qoder-cn on every platform (also Windows: not under %APPDATA%).
  assert.equal(qodercnHome({ HOME: '/Users/me' }, 'darwin'), path.posix.join('/Users/me', '.qoder-cn'));
  assert.equal(qodercnHome({ HOME: '/home/me' }, 'linux'), path.posix.join('/home/me', '.qoder-cn'));
  assert.equal(qodercnHome({ USERPROFILE: 'C:\\Users\\me' }, 'win32'), 'C:\\Users\\me\\.qoder-cn');
  assert.equal(qodercnHome({ HOME: '/home/x', USERPROFILE: 'C:\\Users\\me' }, 'win32'), 'C:\\Users\\me\\.qoder-cn');
  assert.equal(qodercnHome({ HOME: '/Users/me', USERPROFILE: 'C:\\Users\\me' }, 'darwin'), path.posix.join('/Users/me', '.qoder-cn'));
  // QODERCN_CONFIG_DIR wins and is resolved against the working folder (the CN build's si()).
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CONFIG_DIR: '/var/qodercn' }, 'darwin'), '/var/qodercn');
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CONFIG_DIR: 'rel/q' }, 'darwin'), path.posix.resolve('rel/q'));
  // QODERCN_CLI_HOME is the base folder; QODERCN_CONFIG_DIR_NAME its name.
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CLI_HOME: '/opt/qcli' }, 'darwin'), path.posix.join('/opt/qcli', '.qoder-cn'));
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CLI_HOME: '/opt/qcli', QODERCN_CONFIG_DIR_NAME: '.qoder-cn-alt' }, 'darwin'), path.posix.join('/opt/qcli', '.qoder-cn-alt'));
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CONFIG_DIR_NAME: '.qoder-cn-alt' }, 'darwin'), path.posix.join('/Users/me', '.qoder-cn-alt'));
  // BATON_QODERCN_DIR (Baton's own) wins over everything, for tests and unusual installs.
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CONFIG_DIR: '/var/qodercn', BATON_QODERCN_DIR: '/b/q' }, 'darwin'), '/b/q');
  // An empty QODERCN_CONFIG_DIR is unset (as the CLI's env helper treats it).
  assert.equal(qodercnHome({ HOME: '/Users/me', QODERCN_CONFIG_DIR: '  ' }, 'darwin'), path.posix.join('/Users/me', '.qoder-cn'));
  // Qoder CLI's own variables do not move the CN home, and the CN variables do not move Qoder CLI's.
  assert.equal(qodercnHome({ HOME: '/Users/me', QODER_CONFIG_DIR: '/var/qoder', QODER_CLI_HOME: '/opt/qoder', QODER_CONFIG_DIR_NAME: '.qoder-x' }, 'darwin'), path.posix.join('/Users/me', '.qoder-cn'));
  assert.equal(configFile('qoder', { platform: 'darwin', project: '/p' }, { home: '/Users/me', env: { QODERCN_CONFIG_DIR: '/var/qodercn' }, global: true }), path.posix.join('/Users/me', '.qoder', 'settings.json'));

  // Project folder name: the same Dg as Qoder CLI; every character outside A-Za-z0-9 becomes '-', case is kept.
  assert.equal(qodercnFolderName('/Users/me/app'), '-Users-me-app');
  assert.equal(qodercnFolderName('/Users/me/My.App'), '-Users-me-My-App');
  assert.equal(qodercnFolderName('C:\\Users\\me\\app'), 'C--Users-me-app');
  assert.equal(qodercnFolderName('/tmp/a b/c_d'), '-tmp-a-b-c-d');
  // Over 200 characters: the first 200, '-', and the base-36 of the djb2 hash of the whole path (h = 33*h ^ charCode).
  const long = `/Users/me/${'a'.repeat(210)}`;
  const slug = long.replace(/[^a-zA-Z0-9]/g, '-');
  let h = 5381;
  for (let i = 0; i < long.length; i++) h = (33 * h) ^ long.charCodeAt(i);
  assert.equal(qodercnFolderName(long), `${slug.slice(0, 200)}-${Math.abs(h).toString(36)}`);
  assert.equal(qodercnFolderName(long).length, 200 + 1 + Math.abs(h).toString(36).length);
  assert.equal(qodercnFolderName(`/Users/me/${'a'.repeat(186)}`), `/Users/me/${'a'.repeat(186)}`.replace(/[^a-zA-Z0-9]/g, '-'));

  // Session and state files: <home>/projects/<folder>/<id>.jsonl and <id>/state.json.
  assert.equal(qodercnProjectDir('/q', '/Users/me/app'), path.join('/q', 'projects', '-Users-me-app'));
  assert.equal(qodercnSessionFile('/q', '/Users/me/app', QODERCN_ID), path.join('/q', 'projects', '-Users-me-app', `${QODERCN_ID}.jsonl`));
  assert.equal(qodercnStateFile('/q', '/Users/me/app', QODERCN_ID), path.join('/q', 'projects', '-Users-me-app', QODERCN_ID, 'state.json'));
});

test('Qoder CLI CN sessions on disk: the project folder from the folder aliases (real path, /private), the newest first, the explicit path picked as the CN CLI\'s, sub-agent files never; Qoder CLI\'s own home is separate', async () => {
  const { env, h, repo, qodercn } = await home('find');
  const first = await writeQodercnSession(qodercn, repo, QODERCN_ID, qodercnStory(repo, QODERCN_ID));
  const second = await writeQodercnSession(qodercn, repo, QODERCN_SECOND_ID, qodercnStory(repo, QODERCN_SECOND_ID));
  // A session of a sibling folder that only shares a name prefix is not this folder's.
  const sibling = path.join(h, 'app2');
  await mkdir(sibling, { recursive: true });
  await writeQodercnSession(qodercn, sibling, '11111111-2222-4333-8444-555555555555', qodercnStory(sibling, '11111111-2222-4333-8444-555555555555'));
  // Older write first, so the second is the newest.
  const past = new Date(Date.now() - 60_000);
  const { utimes } = await import('node:fs/promises');
  await utimes(first, past, past);

  const found = (await findQodercnSessions([repo], env)).filter((s) => s.agent === 'qodercn');
  assert.deepEqual(found.map((s) => s.id), [QODERCN_SECOND_ID, QODERCN_ID]);
  assert.equal(found[0]!.file, second);
  assert.equal(found[0]!.cwd, repo);
  // findSessions lists it with the others.
  const all = await findSessions(repo, env);
  assert.deepEqual(all.filter((s) => s.agent === 'qodercn').map((s) => s.id), [QODERCN_SECOND_ID, QODERCN_ID]);
  // A Qoder CLI session filed in ~/.qoder is Qoder CLI's, not Qoder CLI CN's (and the reverse).
  const { writeQoderSession } = await import('./qoder-fixtures.js');
  const qoderFile = await writeQoderSession(path.join(h, '.qoder'), repo, '77777777-1111-4222-8333-444444444444', qodercnStory(repo, '77777777-1111-4222-8333-444444444444'));
  const both = await findSessions(repo, env);
  assert.deepEqual(both.filter((s) => s.agent === 'qoder').map((s) => s.id), ['77777777-1111-4222-8333-444444444444']);
  assert.deepEqual(both.filter((s) => s.agent === 'qodercn').map((s) => s.id), [QODERCN_SECOND_ID, QODERCN_ID]);
  assert.equal((await qodercnSessionAt(qoderFile, env)), undefined);
  assert.equal(await pickSession(all, qoderFile, repo, env).then((s) => s.agent), 'qoder');

  // --from-session qodercn = the newest; an id prefix; an explicit path (told apart by its folder under the CN home).
  const picked = await pickSession(all, 'qodercn', repo, env);
  assert.equal(picked.agent, 'qodercn');
  assert.equal(picked.id, QODERCN_SECOND_ID);
  const byId = await pickSession(all, QODERCN_ID.slice(0, 8), repo, env);
  assert.equal(byId.id, QODERCN_ID);
  const byPath = await pickSession(all, first, repo, env);
  assert.equal(byPath.agent, 'qodercn');
  assert.equal(byPath.id, QODERCN_ID);
  assert.equal((await qodercnSessionAt(first, env))?.id, QODERCN_ID);
  // A transcript outside the CN home's projects folders is not Qoder CLI CN's (a Claude Code file stays Claude Code's).
  assert.equal(await qodercnSessionAt(path.join(h, 'elsewhere', `${QODERCN_ID}.jsonl`), env), undefined);
  // A sub-agent transcript inside a session's state folder is not a session.
  assert.equal(await qodercnSessionAt(path.join(path.dirname(first), QODERCN_ID, 'subagents', 'agent-1.jsonl'), env), undefined);

  // QODERCN_CONFIG_DIR moves the home the sessions are read from.
  const moved = path.join(h, 'moved-qodercn');
  await writeQodercnSession(moved, repo, '22222222-3333-4444-8555-666666666666', qodercnStory(repo, '22222222-3333-4444-8555-666666666666'));
  const fromEnv = await findQodercnSessions([repo], { ...env, QODERCN_CONFIG_DIR: moved });
  assert.deepEqual(fromEnv.map((s) => s.id), ['22222222-3333-4444-8555-666666666666']);
});

test('Qoder CLI CN brief: format qodercn, the same .qoder/rules/baton-handoff.md read with AGENTS.md (fallback .baton/handoff.md), kept out of git; callingAgent reads QODERCN_CLI', async () => {
  assert.equal(callingAgent({ QODERCN_CLI: '1' }), 'qodercn');
  assert.equal(callingAgent({ QODERCN_CLI: '1', CLAUDECODE: '1' }), undefined);
  assert.equal(callingAgent({ QODERCN_CLI: '1', QODER_CLI: '1' }), undefined);
  assert.equal(callingAgent({ QODERCN_CLI: '0' }), undefined);
  assert.equal(callingAgent({ QODER_CLI: '1' }), 'qoder');
  assert.equal(callingAgent({}), undefined);
  // The CN build's names pick the qodercn brief; Qoder CLI's own names still pick qoder.
  for (const name of ['qodercn', 'qoderclicn', 'Qoder CLI CN', 'QoderCN']) {
    assert.equal(formatFor(name), 'qodercn', name);
    assert.equal(knownAgent(name), true, name);
  }
  for (const name of ['qoder', 'Qoder CLI']) assert.equal(formatFor(name), 'qoder', name);
  assert.match(briefNextStep('qodercn', {})!, /start a new Qoder CLI CN session \(qoderclicn\)/);
  assert.match(briefNextStep('qodercn', {})!, /trust the folder/);
  assert.match(briefNextStep('qodercn', { QODERCN_CLI: '1' })!, /Qoder CLI CN reads \.qoder\/rules when a session starts/);
  assert.match(briefNextStep('qoder', { QODERCN_CLI: '1' })!, /start a new Qoder CLI session \(qoder\)/);

  const { h } = await home('brief');
  const repo = path.join(h, 'repo');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  await mkdir(repo, { recursive: true });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  const text = `${HANDOFF_MARK}\n\n# Handoff from a Qoder CLI CN session\n`;
  // The repository's own AGENTS.md is read beside the brief and left alone; reported as beside.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our rules\n');
  git('add', 'AGENTS.md');
  git('commit', '-q', '-m', 'init');

  const r = await writeQoderCNContext(repo, text);
  assert.equal(r.via, 'rules');
  assert.equal(r.file, path.join(repo, '.qoder', 'rules', 'baton-handoff.md'));
  assert.deepEqual(r.beside, ['AGENTS.md']);
  assert.equal(r.excluded, true);
  assert.equal(await readFile(r.file, 'utf8'), text);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our rules\n');
  assert.match(await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.qoder\/rules\/baton-handoff\.md/);
  // Twice: still ours, rewritten.
  const again = await writeQoderCNContext(repo, `${HANDOFF_MARK}\n\nSecond brief.\n`);
  assert.equal(again.via, 'rules');
  assert.equal(again.file, r.file);
  assert.equal(await readFile(r.file, 'utf8'), `${HANDOFF_MARK}\n\nSecond brief.\n`);
  // Qoder CLI and Qoder CLI CN read the same rule file: a brief written for one is rewritten for the other.
  const qoder = await writeQoderContext(repo, `${HANDOFF_MARK}\n\nFor Qoder CLI.\n`);
  assert.equal(qoder.via, 'rules');
  assert.equal(qoder.file, r.file);
  assert.equal(await readFile(r.file, 'utf8'), `${HANDOFF_MARK}\n\nFor Qoder CLI.\n`);

  // The person's own baton-handoff.md rule is not ours: the brief goes to .baton/handoff.md.
  const own = path.join(repo, '.qoder', 'rules', 'Baton-Handoff.md');
  await rm(r.file);
  await writeFile(own, '# my own rule\n');
  const fallback = await writeQoderCNContext(repo, text);
  assert.equal(fallback.via, 'file');
  assert.equal(fallback.file, path.join(repo, '.baton', 'handoff.md'));
  assert.equal(fallback.excluded, true);
  assert.equal(await readFile(own, 'utf8'), '# my own rule\n');
  assert.match(await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\.baton\/handoff\.md/);

  // A git-tracked brief file is left alone too: with both taken, an error and nothing overwritten.
  const repo2 = path.join(h, 'repo2');
  await mkdir(repo2, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo2 });
  await mkdir(path.join(repo2, '.qoder', 'rules'), { recursive: true });
  await writeFile(path.join(repo2, '.qoder', 'rules', 'baton-handoff.md'), '# a rule of the person\'s\n');
  await mkdir(path.join(repo2, '.baton'), { recursive: true });
  await writeFile(path.join(repo2, '.baton', 'handoff.md'), '# someone else\'s handoff\n');
  await assert.rejects(() => writeQoderCNContext(repo2, text), /Baton overwrites neither/);
  // A symlinked .qoder/rules is not written through: the fallback is used.
  const repo3 = path.join(h, 'repo3');
  await mkdir(path.join(repo3, 'real-rules'), { recursive: true });
  await mkdir(repo3, { recursive: true });
  const { symlink } = await import('node:fs/promises');
  await symlink(path.join(repo3, 'real-rules'), path.join(repo3, '.qoder'));
  const linked = await writeQoderCNContext(repo3, text);
  assert.equal(linked.via, 'file');
  assert.equal(await readFile(path.join(repo3, 'real-rules', 'rules', 'baton-handoff.md'), 'utf8').catch(() => ''), '');
});

test('Qoder CLI CN mcp-config: the project\'s .qoder/settings.local.json (default scope of `qoderclicn mcp add`) and --global ~/.qoder-cn/settings.json; other settings and keys kept', () => {
  const env = { HOME: '/Users/me' };
  const opts = { home: '/Users/me', env, exists: () => false };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  assert.equal(CLIENTS.includes('qodercn'), true);
  assert.equal(CLIENT_NAMES.qodercn, 'Qoder CLI CN');
  assert.equal(GLOBAL_CLIENTS.includes('qodercn'), true);
  assert.equal(QODERCN_KEEP, QODER_KEEP);
  // Project: <project>/.qoder/settings.local.json; --global: <home>/.qoder-cn/settings.json.
  assert.equal(configFile('qodercn', mac, opts), path.posix.join('/p', '.qoder', 'settings.local.json'));
  assert.equal(configFile('qodercn', mac, { ...opts, global: true }), path.posix.join('/Users/me', '.qoder-cn', 'settings.json'));
  // QODERCN_CONFIG_DIR moves the user file (resolved against the project when relative); QODERCN_CLI_HOME and QODERCN_CONFIG_DIR_NAME too.
  assert.equal(configFile('qodercn', mac, { ...opts, global: true, env: { QODERCN_CONFIG_DIR: '/var/q' } }), path.posix.join('/var', 'q', 'settings.json'));
  assert.equal(configFile('qodercn', mac, { ...opts, global: true, env: { QODERCN_CONFIG_DIR: 'rel/q' } }), path.posix.join('/p', 'rel', 'q', 'settings.json'));
  assert.equal(configFile('qodercn', mac, { ...opts, global: true, env: { QODERCN_CLI_HOME: '/opt/q' } }), path.posix.join('/opt', 'q', '.qoder-cn', 'settings.json'));
  assert.equal(configFile('qodercn', mac, { ...opts, global: true, env: { QODERCN_CLI_HOME: '/opt/q', QODERCN_CONFIG_DIR_NAME: '.qoder-cn2' } }), path.posix.join('/opt', 'q', '.qoder-cn2', 'settings.json'));
  assert.equal(configFile('qodercn', mac, { ...opts, global: true, env: { BATON_QODERCN_DIR: '/b/q' } }), path.posix.join('/b', 'q', 'settings.json'));
  // QODERCN_CONFIG_DIR_NAME renames the CLI's project config folder too (Sle()); Baton keeps the default .qoder for
  // the project file, as for Qoder CLI, and honours the variable only for the user home.
  assert.equal(configFile('qodercn', mac, { ...opts, env: { QODERCN_CLI_HOME: '/opt/q', QODERCN_CONFIG_DIR_NAME: '.qoder-cn2' } }), path.posix.join('/p', '.qoder', 'settings.local.json'));
  // Windows: ~/.qoder-cn too (not %APPDATA%); the project file under .qoder\settings.local.json.
  assert.equal(configFile('qodercn', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\p', '.qoder', 'settings.local.json'));
  assert.equal(configFile('qodercn', win, { home: 'C:\\Users\\u', env: {}, global: true }), path.win32.join('C:\\Users\\u', '.qoder-cn', 'settings.json'));
  assert.equal(configFile('qodercn', win, { home: 'C:\\Users\\u', env: { QODERCN_CONFIG_DIR: 'D:\\qcfg' }, global: true }), path.win32.join('D:\\qcfg', 'settings.json'));

  const input: ConnectInput = { mcp: '/mcp.js', agent: 'qodercn', node: 'node', nodeAbsolute: '/node', project: '/p', platform: 'darwin' };
  const entry = entryFor('qodercn', input);
  assert.deepEqual(entry, { command: 'node', args: ['/mcp.js', '--agent', 'qodercn'] });
});

test('Qoder CLI CN mcp-config --write / --remove: project .qoder/settings.local.json and --global .qoder-cn/settings.json (plain JSON, other settings kept)', async () => {
  const root = path.join(dir, 'connect');
  const project = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const env: Record<string, string> = { HOME: homeDir, USERPROFILE: homeDir, APPDATA: path.join(homeDir, 'AppData', 'Roaming') };
  const input: ConnectInput = { mcp: path.join(root, 'mcp.js'), agent: 'qodercn', node: 'node', nodeAbsolute: '/node/bin/node', project, platform: process.platform };
  const run = (action: 'write' | 'remove', extra: { global?: boolean } = {}) => {
    let out = '';
    return runConnect({
      action,
      client: 'qodercn',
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
  // Project: .qoder/settings.local.json under "mcpServers", the entry { command, args }; other settings and entry keys kept.
  const projFile = path.join(project, '.qoder', 'settings.local.json');
  await mkdir(path.dirname(projFile), { recursive: true });
  await writeFile(projFile, JSON.stringify({ outputStyle: 'concise', mcpServers: { other: { command: 'other', args: [] }, baton: { command: 'node', args: ['/old.js'], trust: true } } }, null, 2));
  const w = await run('write');
  assert.equal(w.code, 0, w.out);
  const parsed = JSON.parse(await readFile(projFile, 'utf8'));
  assert.equal(parsed.outputStyle, 'concise');
  assert.deepEqual(parsed.mcpServers.other, { command: 'other', args: [] });
  assert.deepEqual(parsed.mcpServers.baton, { ...entryFor('qodercn', input), trust: true });
  assert.match(w.out, /\.qoder[/\\]settings\.local\.json/);
  assert.match(w.out, /trusted|trust/i);
  assert.match(w.out, /does not draw MCP Apps views/);
  const same = await run('write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  const rm = await run('remove');
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(JSON.parse(await readFile(projFile, 'utf8')), { outputStyle: 'concise', mcpServers: { other: { command: 'other', args: [] } } });

  // --global: the user settings.json under the Qoder CLI CN home (~/.qoder-cn), read for every project; the project's file untouched.
  const userFile = path.join(homeDir, '.qoder-cn', 'settings.json');
  await mkdir(path.dirname(userFile), { recursive: true });
  await writeFile(userFile, JSON.stringify({ language: 'English', mcpServers: { other: { command: 'other', args: [] } } }, null, 2));
  const gw = await run('write', { global: true });
  assert.equal(gw.code, 0, gw.out);
  const gparsed = JSON.parse(await readFile(userFile, 'utf8'));
  assert.equal(gparsed.language, 'English');
  assert.deepEqual(gparsed.mcpServers.baton, entryFor('qodercn', input));
  assert.deepEqual(gparsed.mcpServers.other, { command: 'other', args: [] });
  assert.match(gw.out, /apply to every project/);
  const gsame = await run('write', { global: true });
  assert.equal(gsame.code, 0, gsame.out);
  assert.match(gsame.out, /nothing to change/);
  const grm = await run('remove', { global: true });
  assert.equal(grm.code, 0, grm.out);
  assert.deepEqual(JSON.parse(await readFile(userFile, 'utf8')), { language: 'English', mcpServers: { other: { command: 'other', args: [] } } });
  // A fresh project gets its .qoder/settings.local.json created.
  const fresh = path.join(root, 'fresh');
  await mkdir(fresh, { recursive: true });
  const freshRun = await runConnect({
    action: 'write', client: 'qodercn', yes: true, global: false,
    input: { ...input, project: fresh }, home: homeDir, env, confirm: null,
    out: () => {}, claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) }, self: 'baton', configFile: path.join(homeDir, '.baton', 'config.json'),
  });
  assert.equal(freshRun, 0);
  assert.deepEqual(JSON.parse(await readFile(path.join(fresh, '.qoder', 'settings.local.json'), 'utf8')), { mcpServers: { baton: entryFor('qodercn', input) } });
});

test('Qoder CLI CN mcp-config: an existing baton entry keeps every user key of the 1.2.3 MCPServerConfig schema (no-op write, update, remove)', async () => {
  const root = path.join(dir, 'keep');
  const project = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const env: Record<string, string> = { HOME: homeDir, USERPROFILE: homeDir };
  const input: ConnectInput = { mcp: path.join(root, 'mcp.js'), agent: 'qodercn', node: 'node', nodeAbsolute: '/node/bin/node', project, platform: process.platform };
  const run = (action: 'write' | 'remove', use: ConnectInput = input) => {
    let out = '';
    return runConnect({
      action, client: 'qodercn', yes: true, global: false, input: use, home: homeDir, env, confirm: null,
      out: (t) => { out += t; }, claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) }, self: 'baton',
      configFile: path.join(homeDir, '.baton', 'config.json'),
    }).then((code) => ({ code, out }));
  };
  // Every field the bundle's MCPServerConfig schema names (besides command and args), set by the user on the entry.
  const mine = {
    command: 'node', args: [path.join(root, 'mcp.js'), '--agent', 'qodercn'],
    type: 'stdio', env: { TOKEN: 'x' }, cwd: project, url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer x' }, tcp: '127.0.0.1:9',
    timeout: 5000, trust: true, description: 'team baton', includeTools: ['baton_*'], excludeTools: ['baton_admin'], toolOverrides: { baton_push: { readOnly: true } },
    extension: { exposedName: 'baton' }, disabled: false, headersHelper: '/bin/headers.sh', alwaysAllow: ['baton_status'], deferred: true,
    protocolVersion: '2025-06-18', oauth: { clientId: 'c' }, qoder_url: 'https://example.invalid/q',
  };
  // None of them makes the entry a different server.
  assert.equal(sameEntry(mine, entryFor('qodercn', input), QODERCN_KEEP), true);
  const projFile = path.join(project, '.qoder', 'settings.local.json');
  await mkdir(path.dirname(projFile), { recursive: true });
  const before = JSON.stringify({ theme: 'dark', mcp: { enableAllProjectMcpServers: true }, mcpServers: { baton: mine, other: { command: 'other', args: [] } } }, null, 2);
  await writeFile(projFile, before);
  // Same entry: nothing to change, and not one key is dropped.
  const same = await run('write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  assert.equal(await readFile(projFile, 'utf8'), before);
  // Another server path: command and args change, every user key stays; other settings and entries stay.
  const moved = { ...input, mcp: path.join(root, 'new-mcp.js') };
  const updated = await run('write', moved);
  assert.equal(updated.code, 0, updated.out);
  assert.match(updated.out, /Update the baton entry/);
  const after = JSON.parse(await readFile(projFile, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.deepEqual(after.mcp, { enableAllProjectMcpServers: true });
  assert.deepEqual(after.mcpServers.baton, { ...mine, args: [path.join(root, 'new-mcp.js'), '--agent', 'qodercn'] });
  assert.deepEqual(after.mcpServers.other, { command: 'other', args: [] });
  // Remove takes only baton out.
  const rm = await run('remove');
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(JSON.parse(await readFile(projFile, 'utf8')), { theme: 'dark', mcp: { enableAllProjectMcpServers: true }, mcpServers: { other: { command: 'other', args: [] } } });
});

test('Qoder CLI CN mcp-config on malformed settings: says what is wrong, writes nothing (no backup), leaves the file as it was', async () => {
  const root = path.join(dir, 'malformed');
  const project = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const env: Record<string, string> = { HOME: homeDir, USERPROFILE: homeDir };
  const input: ConnectInput = { mcp: path.join(root, 'mcp.js'), agent: 'qodercn', node: 'node', nodeAbsolute: '/node/bin/node', project, platform: process.platform };
  const projFile = path.join(project, '.qoder', 'settings.local.json');
  await mkdir(path.dirname(projFile), { recursive: true });
  const bad: [string, string, RegExp][] = [
    ['broken JSON', '{"mcpServers": {', /not valid JSON/],
    ['an array', '[1, 2]', /not a JSON object/],
    ['mcpServers an array', '{"mcpServers": []}', /"mcpServers" is not an object/],
    ['mcpServers a string', '{"mcpServers": "baton"}', /"mcpServers" is not an object/],
    ['mcpServers null', '{"mcpServers": null}', /"mcpServers" is not an object/],
    ['baton twice', '{"mcpServers": {"baton": {"command": "a", "args": []}, "baton": {"command": "b", "args": []}}}', /names "baton" 2 times/],
  ];
  for (const [what, text, why] of bad) {
    for (const action of ['write', 'remove'] as const) {
      await writeFile(projFile, text);
      let out = '';
      const code = await runConnect({
        action, client: 'qodercn', yes: true, global: false, input, home: homeDir, env, confirm: null,
        out: (t) => { out += t; }, claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) }, self: 'baton',
        configFile: path.join(homeDir, '.baton', 'config.json'),
      });
      assert.equal(code, 1, `${what} (${action}): ${out}`);
      assert.match(out, why, `${what} (${action}): ${out}`);
      assert.match(out, /Nothing changed\. Fix the file/, `${what} (${action})`);
      assert.equal(await readFile(projFile, 'utf8'), text, `${what} (${action}): the file changed`);
      assert.deepEqual(await readdir(path.dirname(projFile)), ['settings.local.json'], `${what} (${action}): a backup was made`);
    }
  }
  // An empty file and a file with only whitespace are an empty settings file: the entry is added.
  for (const text of ['', '  \n']) {
    await writeFile(projFile, text);
    const code = await runConnect({
      action: 'write', client: 'qodercn', yes: true, global: false, input, home: homeDir, env, confirm: null,
      out: () => {}, claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) }, self: 'baton',
      configFile: path.join(homeDir, '.baton', 'config.json'),
    });
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(await readFile(projFile, 'utf8')), { mcpServers: { baton: entryFor('qodercn', input) } });
  }
});

test('Qoder CLI CN edge cases: an empty or junk-only session reads as an empty record; a missing home lists nothing; a relative QODERCN_CONFIG_DIR resolves against the working folder', async () => {
  const { env, h, repo, qodercn } = await home('edges');
  const proj = qodercnProjectDir(qodercn, repo);
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'empty.jsonl'), '');
  await writeFile(path.join(proj, 'junk.jsonl'), 'not json\n{"type":"summary","summary":"LEAK-SIDECHAIN","leafUuid":"u"}\n{"type":"system","subtype":"init"}\n');
  const found = await findQodercnSessions([repo], env);
  assert.deepEqual(found.map((s) => s.id).sort(), ['empty', 'junk']);
  for (const s of found) {
    const rec = await readSession(s, env);
    assert.equal(rec.agent, 'qodercn');
    assert.equal(rec.id, s.id);
    assert.equal(rec.cwd, repo);
    assert.deepEqual(rec.prompts, []);
    assert.deepEqual(rec.commands, []);
    assert.equal(rec.files.size, 0);
    assert.equal(rec.toolCalls, 0);
    const md = formatBrief(buildBrief(rec, { root: repo, target: 'qodercn', prompts: true }), 'qodercn', { from: 'dan/qodercn@m1' });
    assert.match(md, /# Handoff from a Qoder CLI CN session, for Qoder CLI CN/);
    assert.ok(!md.includes('LEAK-SIDECHAIN'));
  }

  // A home (or projects folder) that does not exist: no Qoder CLI CN sessions, no error; the other readers still run.
  const missing = path.join(h, 'no-such-home');
  const nowhere = { ...env, HOME: missing, USERPROFILE: missing };
  assert.deepEqual(await findQodercnSessions([repo], nowhere), []);
  assert.equal((await findSessions(repo, nowhere)).filter((s) => s.agent === 'qodercn').length, 0);
  assert.equal(configFile('qodercn', { platform: 'darwin', project: repo }, { home: missing, env: nowhere, global: true }), path.posix.join(missing, '.qoder-cn', 'settings.json'));

  // A relative QODERCN_CONFIG_DIR is resolved against the working folder (the CN build's si(): resolve($QODERCN_CONFIG_DIR)).
  const relDir = path.join(h, 'relwork');
  await mkdir(relDir, { recursive: true });
  const cwd0 = process.cwd();
  process.chdir(relDir);
  try {
    const renv = { ...env, QODERCN_CONFIG_DIR: 'relq' };
    assert.equal(qodercnHome(renv), path.join(relDir, 'relq'));
    const relId = '33333333-4444-4555-8666-777777777777';
    const relFile = await writeQodercnSession(path.join(relDir, 'relq'), repo, relId, qodercnStory(repo, relId));
    const fromRel = await findQodercnSessions([repo], renv);
    assert.deepEqual(fromRel.map((s) => s.id), [relId]);
    assert.equal(fromRel[0]!.file, relFile);
    assert.equal((await qodercnSessionAt(relFile, renv))?.id, relId);
    assert.equal(configFile('qodercn', { platform: process.platform, project: relDir }, { home: h, env: renv, global: true }), path.join(relDir, 'relq', 'settings.json'));
  } finally {
    process.chdir(cwd0);
  }
});

test('Qoder CLI CN worktree sessions: a worktree folder\'s own sessions are found from the worktree, a session filed under the main folder (its own worktree: originalCwd) from main, and an explicit path from anywhere', async () => {
  const { env, h, qodercn } = await home('worktree');
  const main = path.join(h, 'repo');
  await mkdir(main, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: main, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  await writeFile(path.join(main, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const wt = path.join(main, '.claude', 'worktrees', 'feat');
  await mkdir(path.dirname(wt), { recursive: true });
  git('worktree', 'add', '-q', '-b', 'feat', wt);
  const wtId = 'aaaaaaaa-1111-4222-8333-444444444444';
  const ownId = 'bbbbbbbb-1111-4222-8333-444444444444';
  // Started inside the worktree (targetDir = the worktree): filed under the worktree's own folder.
  const wtFile = await writeQodercnSession(qodercn, wt, wtId, qodercnStory(wt, wtId));
  // Started in a worktree the CLI made (getSessionArtifactProjectRoot() = originalCwd): filed under the main folder, the transcript's cwd the worktree.
  const ownFile = await writeQodercnSession(qodercn, main, ownId, qodercnStory(wt, ownId));

  const inWt = await findQodercnSessions([wt], env);
  assert.deepEqual(inWt.map((s) => s.id), [wtId]);
  assert.equal(inWt[0]!.file, wtFile);
  const inMain = await findQodercnSessions([main], env);
  assert.deepEqual(inMain.map((s) => s.id), [ownId]);
  assert.equal(inMain[0]!.file, ownFile);
  const rec = await readSession(inMain[0]!, env);
  assert.equal(rec.cwd, wt);
  assert.equal(rec.prompts.length, 2);

  // Baton looks under the folder it is run in (as for Claude Code): the other folder's session is reached by its path.
  assert.equal((await pickSession(inWt, wtFile, main, env)).id, wtId);
  assert.equal((await pickSession(inMain, ownFile, wt, env)).id, ownId);
  assert.equal((await qodercnSessionAt(wtFile, env))?.cwd, wt);
});
