import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { COPILOT_INSTRUCTIONS, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, writeCopilotInstructions } from '../src/handoff.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { parseChatFile, parseVscodeSession, replayChatLog, uriFile, vscodeUserDirs } from '../src/vscode-session.js';
import { LEAKS } from './session-fixtures.js';
import { VSCODE_BASE, VSCODE_SESSION_ID, chatLog, folderMeta, uri, vscodeChat, writeVscodeChat } from './vscode-fixtures.js';

/**
 * Chat sessions of Copilot Chat in VS Code in a brief, and the brief written where VS Code reads custom
 * instructions: the append-only `.jsonl` log and the older `.json` file read to the same record (plan from the last
 * to-do list, files from edit parts and created files, every way a terminal command ends, a turn the person went back
 * past, a question in words and in a carousel), finding a folder's chats under BATON_VSCODE_DIR (single and
 * multi-root workspaces, remote ones left out, empty chats left out), the editors' folders per system, a path given to
 * `--from-session`. Every path is under a temp folder; no real VS Code folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON', 'LEAK-STREAMING-STAND-IN', 'LEAK-ANSWERED']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-vscode-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with the editor's user data folder at `<home>/vscode` (BATON_VSCODE_DIR), and a repository. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; user: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const user = path.join(h, 'vscode');
  const env = { HOME: h, USERPROFILE: h, APPDATA: path.join(h, 'appdata'), XDG_CONFIG_HOME: path.join(h, 'config'), BATON_VSCODE_DIR: user };
  return { env, user, repo };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'vscode');
  assert.equal(rec.id, VSCODE_SESSION_ID);
  assert.equal(rec.cwd, repo);
  // The undone turn and the turn VS Code started itself are not the person's prompts.
  assert.deepEqual(rec.prompts, ['make the port configurable from PORT, then add a test', 'also document PORT in the README']);
  // The last to-do list is the plan.
  assert.deepEqual(rec.plan, [
    { step: 'Read the config', status: 'completed' },
    { step: 'Make the port configurable', status: 'completed' },
    { step: 'Add a test', status: 'in_progress' },
  ]);
  assert.equal(rec.planTool, 'manage_todo_list');
  // Edit parts with an edit in them, the created file (its tool says created, though an edit part follows), a deletion, a
  // rename, a workspace edit; not the empty group, the failed tool's file, the turn gone back past; a file a command wrote last.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/config.js', 'edited'],
      ['test/config.test.js', 'created'],
      ['src/old.js', 'deleted'],
      ['src/a.js', 'deleted'],
      ['src/b.js', 'created'],
      ['src/gone.js', 'deleted'],
      ['notes.txt', 'command'],
    ],
  );
  assert.deepEqual(rec.commands, [
    // what ran was the person's edit of the command
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'node scripts/lint.js', failed: false },
    // no exit code recorded; stopped by the person (-1); still running when the chat was saved. The refused `rm -rf build` is left out.
    { command: 'git push --force origin main', failed: false, unrecorded: true },
    { command: 'sleep 600', failed: false, unrecorded: true },
    { command: 'npm run build', failed: false, unrecorded: true },
    { command: 'echo done > notes.txt', failed: false },
  ]);
  // The question in words, and the carousel nobody answered; the answered one is not open.
  assert.deepEqual(rec.questions, ['Which port should the tests use?', 'Should the README mention PORT too?']);
  assert.equal(rec.toolCalls, 12);
  assert.equal(rec.start, VSCODE_BASE);
}

test('a chat as VS Code 1.109+ writes it (the .jsonl log): the same record from the replayed log; reasoning, file bodies, outputs and gone-back-past turns never read', async () => {
  const { env, user, repo } = await home('story-log');
  const { file } = await writeVscodeChat(user, 'a1b2', folderMeta(repo), VSCODE_SESSION_ID, 'jsonl', chatLog(vscodeChat(repo)));
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['vscode', VSCODE_SESSION_ID, file, repo]]);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  assert.equal(brief.agent, 'vscode');
  assert.equal(brief.plan.length, 3);
  for (const format of ['codex', 'vscode', 'claude-code'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/vscode@m1' }));
  noLeaks(renderBriefSection(brief));
  // The brief states what its source did not record.
  const text = formatBrief(brief, 'codex', { from: 'ana/vscode@m1' });
  assert.match(text, /outcome not recorded by Copilot Chat in VS Code/);
  assert.match(text, /Commands whose last run failed[^]*`npm test` \(exit 1\)/);
});

test('a chat as an older VS Code writes it (the plain .json file): the same record; both files of one chat are listed once, by the newer', async () => {
  const { env, user, repo } = await home('story-json');
  const data = vscodeChat(repo);
  const old = await writeVscodeChat(user, 'a1b2', folderMeta(repo), VSCODE_SESSION_ID, 'json', JSON.stringify(data), VSCODE_BASE);
  let sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => s.file), [old.file]);
  assertStory(await readSession(sessions[0]!, env), repo);
  // The log of the same chat, newer: listed instead of the .json file.
  const log = await writeVscodeChat(user, 'a1b2', undefined, VSCODE_SESSION_ID, 'jsonl', chatLog(data), VSCODE_BASE + 60_000);
  sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => s.file), [log.file]);
  assertStory(await readSession(sessions[0]!, env), repo);
  // parseSession reads the text of either.
  assertStory(parseSession('vscode', JSON.stringify(data), repo), repo);
  assertStory(parseSession('vscode', chatLog(data), repo), repo);
});

test('finding chats: a folder inside the workspace, several editors, a multi-root .code-workspace (comments allowed), newest first; other folders, remote folders, empty chats and chats with no workspace.json are left out', async () => {
  const { env, user, repo } = await home('find');
  const sub = path.join(repo, 'packages', 'web');
  const elsewhere = path.join(dir, 'find', 'elsewhere');
  await mkdir(sub, { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  const text = (root: string, id: string) => chatLog({ ...vscodeChat(root), sessionId: id });
  // The editor opened packages/web, a folder inside the repository: found from the repository's top.
  const a = await writeVscodeChat(user, 'h1', folderMeta(sub), 'chat-sub', 'jsonl', text(sub, 'chat-sub'), VSCODE_BASE + 10_000);
  // A multi-root workspace file, with comments and a trailing comma, naming the repository by a relative path.
  const wsFile = path.join(dir, 'find', 'team.code-workspace');
  await writeFile(wsFile, `// a workspace\n{ "folders": [ { "path": "app" /* the repo */ }, { "path": "../elsewhere" }, ], }\n`);
  const b = await writeVscodeChat(user, 'h2', { workspace: pathToFileURL(wsFile).href }, 'chat-multi', 'jsonl', text(repo, 'chat-multi'), VSCODE_BASE + 30_000);
  // A different folder, a remote folder, an empty chat, a chat with no workspace.json.
  await writeVscodeChat(user, 'h3', folderMeta(elsewhere), 'chat-other', 'jsonl', text(elsewhere, 'chat-other'), VSCODE_BASE + 40_000);
  await writeVscodeChat(user, 'h4', { folder: 'vscode-remote://ssh-remote+box/home/dev/app' }, 'chat-remote', 'jsonl', text(repo, 'chat-remote'), VSCODE_BASE + 50_000);
  await writeVscodeChat(user, 'h5', folderMeta(repo), 'chat-empty', 'jsonl', chatLog({ ...vscodeChat(repo), sessionId: 'chat-empty', requests: [] }), VSCODE_BASE + 60_000);
  await writeVscodeChat(user, 'h6', undefined, 'chat-nometa', 'jsonl', text(repo, 'chat-nometa'), VSCODE_BASE + 70_000);
  // A second editor (a different user data folder, so a different env): not what BATON_VSCODE_DIR names.
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.id, s.file, s.cwd]), [
    ['chat-multi', b.file, repo],
    ['chat-sub', a.file, sub],
  ]);
  // The listing never opens the other folders' chats.
  const picked = await pickSession(sessions, 'vscode', repo);
  assert.equal(picked.id, 'chat-multi');
  assert.equal((await pickSession(sessions, 'chat-s', repo)).id, 'chat-sub');
});

test('the editors: Code, Code - Insiders, VSCodium, VSCodium - Insiders and Code - OSS under each system\'s app data folder; BATON_VSCODE_DIR replaces them', async () => {
  const h = path.join(dir, 'places');
  const names = ['Code', 'Code - Insiders', 'VSCodium', 'VSCodium - Insiders', 'Code - OSS'];
  assert.deepEqual(vscodeUserDirs({ HOME: h }, 'darwin'), names.map((n) => path.resolve(h, 'Library', 'Application Support', n)));
  assert.deepEqual(vscodeUserDirs({ HOME: h }, 'linux'), names.map((n) => path.resolve(h, '.config', n)));
  assert.deepEqual(vscodeUserDirs({ HOME: h, XDG_CONFIG_HOME: path.join(h, 'xdg') }, 'linux'), names.map((n) => path.resolve(h, 'xdg', n)));
  assert.deepEqual(vscodeUserDirs({ HOME: h, APPDATA: path.join(h, 'roaming') }, 'win32'), names.map((n) => path.resolve(h, 'roaming', n)));
  assert.deepEqual(vscodeUserDirs({ HOME: h, BATON_VSCODE_DIR: path.join(h, 'mine') }, 'linux'), [path.resolve(h, 'mine')]);
  // Insiders' chats are found where VS Code Insiders keeps them (the user data folder of that name).
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const base = process.platform === 'darwin' ? path.join(h, 'Library', 'Application Support') : process.platform === 'win32' ? path.join(h, 'roaming') : path.join(h, '.config');
  await writeVscodeChat(path.join(base, 'Code - Insiders'), 'x1', folderMeta(repo), VSCODE_SESSION_ID, 'jsonl', chatLog(vscodeChat(repo)));
  const sessions = await findSessions(repo, { HOME: h, USERPROFILE: h, APPDATA: path.join(h, 'roaming') });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.agent, 'vscode');
  assertStory(await readSession(sessions[0]!), repo);
});

test('the log: set, push, push with a cut (`i`) and delete replay as VS Code replays them; a line cut short by a crash ends the replay, the entries before it stay', () => {
  const lines = [
    { kind: 0, v: { requests: [], a: 1, nested: { b: 2 } } },
    { kind: 2, k: ['requests'], v: [{ id: 1, response: [] }] },
    { kind: 2, k: ['requests', 0, 'response'], v: ['x', 'stand-in'] },
    { kind: 2, k: ['requests', 0, 'response'], i: 1, v: ['y', 'z'] },
    { kind: 1, k: ['nested', 'b'], v: 3 },
    { kind: 3, k: ['a'] },
    { kind: 2, k: ['requests', 0, 'response'], i: 2 },
  ];
  const text = lines.map((l) => JSON.stringify(l)).join('\n');
  const replay = (t: string): unknown => JSON.parse(JSON.stringify(replayChatLog(t)));
  assert.deepEqual(replay(`${text}\n`), { requests: [{ id: 1, response: ['x', 'y'] }], nested: { b: 3 } });
  // cut in the middle of the last line
  assert.deepEqual(replay(`${text}\n{"kind":2,"k":["requests",0,"resp`), { requests: [{ id: 1, response: ['x', 'y'] }], nested: { b: 3 } });
  assert.throws(() => replayChatLog(''), /empty/);
  assert.throws(() => replayChatLog('{"kind":1,"k":["a"],"v":1}\n'), /no first entry/);
  assert.deepEqual(parseChatFile('{"version":3,"requests":[]}'), { version: 3, requests: [] });
  assert.throws(() => parseChatFile('not json'), /neither a chat log nor JSON/);
  // an unreadable chat is an empty record, not a crash
  assert.deepEqual(parseVscodeSession('garbage', '/x').prompts, []);
});

test('URIs: a file by its fsPath or its path, a notebook cell by its notebook; remote and virtual resources are not files', () => {
  const file = path.join(dir, 'uris', 'my proj', 'a.ts');
  assert.equal(uriFile(uri(file)), file);
  assert.equal(uriFile({ scheme: 'file', path: uri(file).path }), file);
  assert.equal(uriFile({ scheme: 'vscode-notebook-cell', path: uri(file).path, fragment: 'W1sZmlsZQ' }), file);
  assert.equal(uriFile(pathToFileURL(file).href), file);
  assert.equal(uriFile(`vscode-notebook-cell:${pathToFileURL(file).href.slice('file:'.length)}#W1sZmlsZQ%3D%3D`), file);
  assert.equal(uriFile({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/home/dev/a.ts' }), undefined);
  assert.equal(uriFile({ scheme: 'untitled', path: 'Untitled-1' }), undefined);
  assert.equal(uriFile('git:/x'), undefined);
  assert.equal(uriFile(undefined), undefined);
});

test('--from-session <file>: a chat file by path (in workspaceStorage the workspace is read; elsewhere the file is told by its content; an empty-window chat takes the current folder); other json files are not chats', async () => {
  const { user, repo } = await home('by-path');
  const data = vscodeChat(repo);
  const placed = await writeVscodeChat(user, 'p1', folderMeta(repo), VSCODE_SESSION_ID, 'jsonl', chatLog(data));
  const one = await pickSession([], placed.file, '/somewhere/else');
  assert.deepEqual([one.agent, one.id, one.file, one.cwd], ['vscode', VSCODE_SESSION_ID, placed.file, repo]);
  // Copied out of VS Code's folders: told by its content.
  const copy = path.join(dir, 'by-path', 'copy.json');
  await writeFile(copy, JSON.stringify(data));
  const two = await pickSession([], copy, repo);
  assert.deepEqual([two.agent, two.id, two.cwd], ['vscode', 'copy', repo]);
  const logCopy = path.join(dir, 'by-path', 'copy2.jsonl');
  await writeFile(logCopy, chatLog(data));
  assert.equal((await pickSession([], logCopy, repo)).agent, 'vscode');
  // A window with no folder.
  const empty = path.join(user, 'User', 'globalStorage', 'emptyWindowChatSessions', 'e1.jsonl');
  await mkdir(path.dirname(empty), { recursive: true });
  await writeFile(empty, chatLog(data));
  const three = await pickSession([], empty, repo);
  assert.deepEqual([three.agent, three.id, three.cwd], ['vscode', 'e1', repo]);
  assertStory(await readSession(three), repo);
  const other = path.join(dir, 'by-path', 'other.json');
  await writeFile(other, '{"hello":1}');
  await assert.rejects(pickSession([], other, repo), /is not a Gemini CLI session/);
});

test('a chat file that is not readable says why instead of an empty brief', async () => {
  const { user, repo } = await home('broken');
  const { file } = await writeVscodeChat(user, 'b1', folderMeta(repo), 'broken', 'jsonl', '{"kind":1,"k":["x"],"v":1}\n');
  await assert.rejects(readSession({ agent: 'vscode', id: 'broken', file, modified: 1, cwd: repo }), /could not be read as a VS Code chat session: a VS Code chat log has no first entry/);
  await assert.rejects(readSession({ agent: 'vscode', id: 'gone', file: path.join(dir, 'nope.jsonl'), modified: 1 }), /not found/);
});

test('receiving format: a brief for VS Code is Copilot Chat\'s instructions file (frontmatter applyTo "**"), to-dos for its todo tool; the agent names Visual Studio Code, VSCodium and vscode go there', () => {
  for (const name of ['vscode', 'Visual Studio Code', 'Visual Studio Code - Insiders', 'VSCodium', 'Code - OSS']) {
    assert.equal(formatFor(name), 'vscode', name);
    assert.ok(knownAgent(name), name);
  }
  assert.equal(formatFor('copilot'), 'copilot');
  assert.equal(formatFor('github-copilot-cli'), 'copilot');
  const rec = parseVscodeSession(chatLog(vscodeChat('/repo/app')), '/repo/app');
  const brief = buildBrief(rec, { root: '/repo/app', target: 'vscode', prompts: true });
  const text = formatBrief(brief, 'vscode', { from: 'ana/claude-code@m1', note: 'over to you' });
  assert.match(text, /^---\napplyTo: "\*\*"\n---\n\n/);
  assert.ok(text.split('\n').slice(0, 8).includes(HANDOFF_MARK));
  assert.match(text, /# Handoff from a Copilot Chat in VS Code session, for Copilot Chat in VS Code\n/);
  assert.match(text, /Recreate them with the todo tool \(manage_todo_list\) and keep working from the one in progress:/);
  assert.match(text, /- \[x\] Read the config\n- \[x\] Make the port configurable\n- \[ \] Add a test \(in progress\)/);
  assert.match(text, /custom instructions come first/);
  // The brief round-trips through the artifact.
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'vscode');
  assert.match(briefNextStep('vscode', {}) ?? '', /open this folder in VS Code and use Copilot Chat \(agent mode\): it reads the brief with its custom instructions \(\.github\/instructions\/baton-handoff\.instructions\.md, applyTo "\*\*"\)/);
});

test('the instructions file for VS Code is the one Copilot CLI reads: same path, kept out of git, beside the repository\'s own copilot-instructions.md and AGENTS.md', async () => {
  const { repo } = await home('write');
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  await mkdir(path.join(repo, '.github'), { recursive: true });
  await writeFile(path.join(repo, '.github', 'copilot-instructions.md'), '# ours\n');
  await writeFile(path.join(repo, 'AGENTS.md'), '# ours too\n');
  const rec = parseVscodeSession(chatLog(vscodeChat(repo)), repo);
  const text = formatBrief(buildBrief(rec, { root: repo, target: 'vscode', prompts: true }), 'vscode', { from: 'ana/vscode@m1' });
  const r = await writeCopilotInstructions(repo, text);
  assert.equal(r.file, path.join(repo, ...COPILOT_INSTRUCTIONS.split('/')));
  assert.equal(r.excluded, true);
  assert.deepEqual(r.beside, ['.github/copilot-instructions.md', 'AGENTS.md']);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).includes('baton-handoff'), false);
});

test('a hostile log cannot reach a prototype or stretch a list: __proto__, constructor and prototype keys are ignored, and `i` past the end is ignored', () => {
  const line = (o: unknown): string => JSON.stringify(o);
  const pollute = [
    line({ kind: 0, v: { requests: [] } }),
    line({ kind: 1, k: ['__proto__', 'polluted'], v: 'pwned' }),
    line({ kind: 1, k: ['constructor', 'prototype', 'polluted2'], v: 'pwned' }),
    line({ kind: 1, k: ['prototype', 'polluted3'], v: 'pwned' }),
    line({ kind: 1, k: ['requests', '__proto__', 'polluted4'], v: 1 }),
    line({ kind: 2, k: ['__proto__', 'polluted5'], v: 1 }),
    line({ kind: 2, k: ['requests'], i: 1_000_000_000, v: [] }),
    line({ kind: 1, k: ['requests', 'length'], v: 1_000_000_000 }),
    line({ kind: 1, k: ['a'], v: 1 }),
  ].join('\n');
  const state = replayChatLog(pollute) as { requests: unknown[]; a?: number };
  const proto = Object.prototype as unknown as Record<string, unknown>;
  for (const key of ['polluted', 'polluted2', 'polluted3', 'polluted4', 'polluted5']) assert.equal(proto[key], undefined, `Object.prototype.${key}`);
  assert.equal(Object.getPrototypeOf(state), Object.prototype, 'the chat object keeps its prototype');
  assert.deepEqual(Object.keys(state).sort(), ['a', 'requests']);
  assert.equal(state.a, 1, 'a later ordinary line still replays');
  assert.equal(Array.isArray(state.requests), true);
  assert.ok(state.requests.length <= 1, `requests was stretched to ${state.requests.length}`);
});
