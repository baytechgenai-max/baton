import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, OPENHANDS_FALLBACK, OPENHANDS_SKILL, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeOpenHandsContext } from '../src/handoff.js';
import { openhandsConversationDirs, parseOpenHandsSession } from '../src/openhands-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { OPENHANDS_CANVAS_ID, OPENHANDS_ID, OPENHANDS_OLD_ID, openhandsCanvasStory, openhandsOldStory, openhandsStory, writeOpenHandsConversation } from './openhands-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * OpenHands conversations in a brief, and the brief written where OpenHands reads project context: prompts (a relayed
 * message and a slash command are not prompts), the task_tracker list as the plan, applied edits (a patch's files and
 * kinds), every way a terminal call ends, open ask_user questions and the last agent message's question; finding a
 * folder's conversations in the CLI's and Agent Canvas's folders (base_state.json's workspace, meta.json's workspace
 * tag); the brief in `.openhands/skills/baton-handoff.md`, kept out of git, never over a file of the person's own.
 * Every path is under a temp folder; no real OpenHands folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  for (const leak of ['LEAK-REASONING', 'LEAK-FILE-BODY', 'LEAK-TOOL-OUTPUT', 'LEAK-SIDECHAIN', 'LEAK-AGENT-CHATTER', 'LEAK-PLAN', 'LEAK-PATTERN', 'LEAK-REJECTED', 'LEAK-ERROR']) {
    assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  }
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-openhands-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; OpenHands's folders are under it unless the test moves one. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; conv: string }> {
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
    BATON_KIMI_DIR: path.join(h, 'kimi'),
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
  return { env, h, repo, conv: path.join(h, '.openhands', 'conversations') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'openhands');
  assert.equal(rec.cwd, repo);
  // The person's own messages only: a relayed message (sender), a slash command and the agent's words are not prompts.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Use opt-in, and also keep the old behaviour behind a flag.']);
  // The task_tracker `plan` list (todo is pending, done is completed); a `view` is not the plan.
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'task_tracker');
  // Applied edits only: the failed and the refused ones changed nothing; a patch's add, update and delete; a file a
  // passing command wrote is "changed by a command".
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'created'], ['NOTES.md', 'created'], ['old.js', 'deleted'], ['out.txt', 'command']],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: true, exit: 1 }, // is_error with exit code 1
    { command: 'node test.js', failed: false }, // passes the second time
    { command: 'echo hi > out.txt', failed: false },
    { command: 'npm run slow', failed: true }, // a hard timeout: failed, no exit code
    { command: 'node slow.js', failed: false, unrecorded: true }, // the terminal failed while it ran
    { command: 'npm run watch', failed: false, unrecorded: true }, // still running (-1, no timeout text)
    { command: 'npm run serve', failed: false, unrecorded: true }, // no result: the conversation ended while it ran
    { command: 'npm run build', failed: true, exit: 2 }, // exit code in metadata
  ]);
  // The answered question is closed by the person's next message; a refused one and one whose result errored were
  // never shown; the last one shown and the last message's question are open.
  assert.deepEqual(rec.questions, ['Keep the flag on by default?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 26);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:00.250Z'));
  assert.equal(rec.end, Date.parse('2026-12-20T10:06:06.250Z'));
}

test('an OpenHands conversation: prompts, the task_tracker plan, applied edits, every way a terminal call ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, conv } = await home('read');
  const folder = await writeOpenHandsConversation(conv, repo, OPENHANDS_ID, openhandsStory(repo));
  // Parsed in memory: the events alone (the session id is its folder's name).
  assertStory(parseOpenHandsSession(openhandsStory(repo), repo), repo);
  // From disk: base_state.json names the folder.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['openhands', OPENHANDS_ID, folder, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, OPENHANDS_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'ana/openhands@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from an OpenHands session/);
  assert.match(md, /- `npm run slow`\n- `npm run build` \(exit 2\)/);
  assert.doesNotMatch(md, /- `node test\.js` \(exit 1\)/, 'the command passed on its last run');
  assert.match(md, /outcome not recorded by OpenHands[\s\S]*- `node slow\.js`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'openhands');
});

test('an older conversation is read by id prefix; an edit whose observation carries no content is counted from its arguments; parseSession refuses text', async () => {
  const { env, repo, conv } = await home('old');
  const oldFolder = await writeOpenHandsConversation(conv, repo, OPENHANDS_OLD_ID, openhandsOldStory(repo));
  const found = await findSessions(repo, env);
  const rec = await readSession(await pickSession(found, OPENHANDS_OLD_ID.slice(0, 8), repo), env);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['CHANGELOG.md', 'edited']]);
  assert.deepEqual(rec.prompts, ['Add a changelog entry.']);
  assert.equal(rec.toolCalls, 1);
  assert.equal(rec.id, OPENHANDS_OLD_ID);
  assert.ok(oldFolder);
  assert.throws(() => parseSession('openhands', '{}'), /folder of events \(events\/event-\*\.json\), not one file of text/);
});

test('where OpenHands keeps its conversations: OPENHANDS_CONVERSATIONS_DIR, OPENHANDS_PERSISTENCE_DIR or ~/.openhands, Agent Canvas\'s folders; BATON_OPENHANDS_DIR replaces all', () => {
  const out = (env: Record<string, string | undefined>, platform: NodeJS.Platform = 'linux', cwd = '/p') => openhandsConversationDirs(env, platform, cwd);
  const posixHome = (...p: string[]) => path.posix.join('/h', ...p);
  // Linux: the CLI's ~/.openhands/conversations and Agent Canvas's two defaults (the launchers' and Docker's).
  assert.deepEqual(out({ HOME: '/h' }), [posixHome('.openhands', 'conversations'), posixHome('.openhands', 'agent-canvas', 'dev_conversations'), posixHome('.openhands', 'agent-canvas', 'conversations')]);
  // OPENHANDS_CONVERSATIONS_DIR as given (no ~; relative from the current folder); the persistence folder's is still looked in.
  assert.deepEqual(out({ HOME: '/h', OPENHANDS_CONVERSATIONS_DIR: '/c' }), ['/c', posixHome('.openhands', 'conversations'), posixHome('.openhands', 'agent-canvas', 'dev_conversations'), posixHome('.openhands', 'agent-canvas', 'conversations')]);
  assert.equal(out({ HOME: '/h', OPENHANDS_CONVERSATIONS_DIR: 'rel/c' })[0], path.posix.join('/p', 'rel', 'c'));
  // OPENHANDS_PERSISTENCE_DIR as given: its conversations folder.
  assert.equal(out({ HOME: '/h', OPENHANDS_PERSISTENCE_DIR: '/o' })[0], path.posix.join('/o', 'conversations'));
  assert.equal(out({ HOME: '/h', OPENHANDS_PERSISTENCE_DIR: 'rel/o' })[0], path.posix.join('/p', 'rel', 'o', 'conversations'));
  assert.equal(out({ HOME: '/h', OPENHANDS_PERSISTENCE_DIR: '~/o' })[0], path.posix.join('/p', '~', 'o', 'conversations'), 'no ~ expansion');
  // Agent Canvas: OH_CONVERSATIONS_PATH when set (no other Canvas default), else OH_CANVAS_SAFE_STATE_DIR's dev_conversations and Docker's.
  assert.deepEqual(out({ HOME: '/h', OH_CONVERSATIONS_PATH: '/cv' }), [posixHome('.openhands', 'conversations'), '/cv']);
  assert.deepEqual(out({ HOME: '/h', OH_CANVAS_SAFE_STATE_DIR: '/s' }), [posixHome('.openhands', 'conversations'), path.posix.join('/s', 'dev_conversations'), posixHome('.openhands', 'agent-canvas', 'conversations')]);
  assert.equal(out({ HOME: '/h', OH_CANVAS_SAFE_STATE_DIR: 'rel/s' })[1], path.posix.join('/p', 'rel', 's', 'dev_conversations'));
  // Windows: USERPROFILE.
  assert.deepEqual(out({ USERPROFILE: 'C:\\Users\\a' }, 'win32', 'C:\\p'), [path.win32.join('C:\\Users\\a', '.openhands', 'conversations'), path.win32.join('C:\\Users\\a', '.openhands', 'agent-canvas', 'dev_conversations'), path.win32.join('C:\\Users\\a', '.openhands', 'agent-canvas', 'conversations')]);
  assert.equal(out({ USERPROFILE: 'C:\\Users\\a', OPENHANDS_PERSISTENCE_DIR: 'D:\\o' }, 'win32', 'C:\\p')[0], path.win32.join('D:\\o', 'conversations'));
  assert.equal(out({ USERPROFILE: 'C:\\Users\\a', OPENHANDS_PERSISTENCE_DIR: 'o' }, 'win32', 'C:\\p')[0], path.win32.join('C:\\p', 'o', 'conversations'));
  assert.equal(out({ USERPROFILE: 'C:\\Users\\a', OH_CONVERSATIONS_PATH: 'D:\\cv' }, 'win32', 'C:\\p')[1], 'D:\\cv');
  // BATON_OPENHANDS_DIR replaces all of them.
  assert.deepEqual(out({ HOME: '/h', BATON_OPENHANDS_DIR: '/b', OPENHANDS_CONVERSATIONS_DIR: '/c', OH_CONVERSATIONS_PATH: '/cv' }), ['/b']);
  // An environment that names no home folder of its own takes this process's BATON_OPENHANDS_DIR.
  if (process.env.BATON_OPENHANDS_DIR) assert.deepEqual(out({}), [process.env.BATON_OPENHANDS_DIR]);
});

test('finding OpenHands conversations: the CLI\'s and Agent Canvas\'s folders, base_state.json\'s folder or meta.json\'s tag, a folder inside the checkout; empty and other folders left out; by name, id or path', async () => {
  const { env, h, repo, conv } = await home('find');
  const now = Date.now();
  const main = await writeOpenHandsConversation(conv, repo, OPENHANDS_ID, openhandsStory(repo), { mtimes: [now - 60_000] });
  // A conversation started in a folder inside the repository.
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerId = '11111111111141118111111111111111';
  const innerDir = await writeOpenHandsConversation(conv, inner, innerId, openhandsOldStory(inner), { mtimes: [now - 30_000] });
  // Agent Canvas: its dev_conversations folder under ~/.openhands/agent-canvas; a DockerExecutionWorkspace's /workspace tagged with the host folder in meta.json.
  const canvasRoot = path.join(h, '.openhands', 'agent-canvas', 'dev_conversations');
  const canvasDir = await writeOpenHandsConversation(canvasRoot, repo, OPENHANDS_CANVAS_ID, openhandsCanvasStory(repo), {
    state: { workspace: { kind: 'DockerExecutionWorkspace', working_dir: '/workspace' } },
    meta: { title: 'Canvas work', tags: { workspace: repo } },
    mtimes: [now - 10_000],
  });
  // An Agent Canvas conversation without a local folder tag, one with no events, and another project's.
  await writeOpenHandsConversation(canvasRoot, repo, '22222222222242228222222222222222', openhandsCanvasStory(repo), { state: { workspace: { kind: 'DockerExecutionWorkspace', working_dir: '/workspace' } }, meta: { title: 'No tag', tags: {} } });
  await mkdir(path.join(conv, '33333333333343338333333333333333', 'events'), { recursive: true });
  await writeFile(path.join(conv, '33333333333343338333333333333333', 'base_state.json'), JSON.stringify({ workspace: { working_dir: repo } }));
  await writeOpenHandsConversation(conv, path.join(h, 'elsewhere'), '44444444444444448444444444444444', openhandsCanvasStory(h));
  // A folder that is not a conversation id is ignored.
  await mkdir(path.join(conv, 'not-an-id'), { recursive: true });

  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [
    ['openhands', OPENHANDS_CANVAS_ID, canvasDir, repo],
    ['openhands', innerId, innerDir, inner],
    ['openhands', OPENHANDS_ID, main, repo],
  ]);
  // With the folders moved by the environment variables instead: OH_CONVERSATIONS_PATH (the CLI's folder).
  const e2 = { ...env, OH_CONVERSATIONS_PATH: conv };
  const only = await findSessions(repo, e2);
  assert.deepEqual(only.map((s) => s.id), [innerId, OPENHANDS_ID]);
  assert.equal((await pickSession(found, 'openhands', repo)).id, OPENHANDS_CANVAS_ID);
  assert.equal((await pickSession(found, OPENHANDS_ID.slice(0, 8), repo)).id, OPENHANDS_ID);
  // A conversation folder by path.
  const byDir = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byDir.agent, byDir.id, byDir.file, byDir.cwd], ['openhands', OPENHANDS_ID, main, repo]);
  // An event file by path: its conversation's events are read, its folder from base_state.json.
  const eventFile = path.join(main, 'events', 'event-00000-00000000-0000-4000-8000-000000000001.json');
  const byEvent = await pickSession([], eventFile, path.join(h, 'other'));
  assert.deepEqual([byEvent.agent, byEvent.id, byEvent.file, byEvent.cwd], ['openhands', OPENHANDS_ID, main, repo]);
  // A JSON file that is not an OpenHands event stays what it was (a Claude Code transcript is JSONL; a plain JSON is refused).
  const other = path.join(dir, 'not-openhands.json');
  await writeFile(other, JSON.stringify({ hello: 'world' }));
  await assert.rejects(pickSession([], other, repo), /is not a Gemini CLI session/);
  const claude = path.join(dir, 'claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // None here: the message says where OpenHands's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'openhands', none.repo), /No OpenHands session found for app\..*~\/\.openhands\/conversations.*OPENHANDS_CONVERSATIONS_DIR \/ OPENHANDS_PERSISTENCE_DIR.*BATON_OPENHANDS_DIR/);
  // The Agent Canvas title in meta.json is not read as a prompt or a file.
  const rec = await readSession(found[0]!, env);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['util.js', 'edited']]);
});

test('the briefs for OpenHands: name, format, mark, the plan for task_tracker; what to do next (OpenHands sets nothing that tells it ran baton)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseOpenHandsSession(openhandsStory(root), root);
  const brief = buildBrief(rec, { root, target: 'openhands', prompts: true });
  const md = formatBrief(brief, 'openhands', { from: 'ana/openhands@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from an OpenHands session, for OpenHands\n/);
  assert.match(md, /Picked up from ana\/openhands@m1, OpenHands session `unknown`/);
  assert.match(md, /the user and this repository's own project skills, AGENTS\.md files and settings come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with task_tracker \(command "plan", statuses todo, in_progress, done\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[ \] trim GREETING \(in progress\)/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'openhands' });
  assert.match(formatBrief(other, 'openhands', { from: 'ana/claude-code@m1' }), /# Handoff from a Claude Code session, for OpenHands\n/);
  for (const [name, format] of [['openhands', 'openhands'], ['OpenHands', 'openhands'], ['openhands-cli', 'openhands'], ['kimi', 'kimi'], ['qwen', 'qwen'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('openhands', {}) ?? '', /^Next: start a new OpenHands conversation \(openhands, or a new conversation in Agent Canvas\) in this repository: when the line above says \.openhands\/skills\/baton-handoff\.md.*"read \.baton\/handoff\.md"/);
  assert.equal(callingAgent({ OPENHANDS_CONVERSATIONS_DIR: '/o' }), undefined);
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

test('the brief where OpenHands reads it: .openhands/skills/baton-handoff.md beside the repository\'s AGENTS.md, kept out of git; .baton/handoff.md beside the person\'s own; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const skill = (repo: string) => path.join(repo, ...OPENHANDS_SKILL.split('/'));
  const fallback = (repo: string) => path.join(repo, ...OPENHANDS_FALLBACK.split('/'));
  assert.deepEqual([OPENHANDS_SKILL, OPENHANDS_FALLBACK], ['.openhands/skills/baton-handoff.md', '.baton/handoff.md']);

  // Nothing of OpenHands's: the skills folder is made, the project skill rewritten by a second resume, never committed;
  // the repository's AGENTS.md and .cursorrules are read too (left as they are).
  const a = gitRepo('oh-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  await writeFile(path.join(a, '.cursorrules'), '# cursor rules\n');
  commit(a, 'AGENTS.md', '.cursorrules');
  const first = await writeOpenHandsContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [skill(a), 'skill', true, ['.cursorrules', 'AGENTS.md']]);
  await writeOpenHandsContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(skill(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(await readFile(path.join(a, '.cursorrules'), 'utf8'), '# cursor rules\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .openhands/skills/baton-handoff.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('oh-b');
  await mkdir(path.dirname(skill(b)), { recursive: true });
  await writeFile(skill(b), '# Mine\n');
  const r = await writeOpenHandsContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', []]);
  assert.equal(await readFile(skill(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as .openhands/skills/baton-handoff.md): left alone too.
  const c = gitRepo('oh-c');
  await mkdir(path.join(c, '.OpenHands', 'Skills'), { recursive: true });
  await writeFile(path.join(c, '.OpenHands', 'Skills', 'Baton-Handoff.md'), '# Mine, another case\n');
  assert.equal((await writeOpenHandsContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.OpenHands', 'Skills', 'Baton-Handoff.md'), 'utf8'), '# Mine, another case\n');

  // A brief Baton wrote under another letter case is ours: rewritten in place (a case-insensitive disk has one file).
  const c2 = gitRepo('oh-c2');
  await mkdir(path.join(c2, '.OpenHands', 'Skills'), { recursive: true });
  await writeFile(path.join(c2, '.OpenHands', 'Skills', 'Baton-Handoff.md'), `${HANDOFF_MARK}\n# Old\n`);
  const rewritten = await writeOpenHandsContext(c2, text);
  assert.deepEqual([rewritten.file, rewritten.via], [path.join(c2, '.OpenHands', 'Skills', 'Baton-Handoff.md'), 'skill']);
  assert.match(await readFile(rewritten.file, 'utf8'), /# Handoff\n/);

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md.
  const d = gitRepo('oh-d');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeOpenHandsContext(d, text)).beside, []);

  // A tracked .openhands/skills/baton-handoff.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('oh-t');
  await mkdir(path.dirname(skill(t)), { recursive: true });
  await writeFile(skill(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, OPENHANDS_SKILL);
  assert.equal((await writeOpenHandsContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeOpenHandsContext(t, text), /has a \.openhands\/skills\/baton-handoff\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where OpenHands starts.
  const f = gitRepo('oh-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeOpenHandsContext(path.join(f, 'src'), text)).file, skill(f));
});
