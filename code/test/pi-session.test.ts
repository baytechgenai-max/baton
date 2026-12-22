import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, PI_APPEND, PI_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writePiContext } from '../src/handoff.js';
import { piAgentDir, piFolderName, piSessionDir, piSessionFile, piHeader, parsePiSession } from '../src/pi-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { PI_FORK_ID, PI_ID, at, piForkStory, piLines, piParentStory, piStory, piV1Story, writePiSession } from './pi-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * pi sessions in a brief, and the brief written where pi reads project instructions: prompts (content blocks too; a
 * harness reminder, a `!` command and an extension's message are not), applied edits (`edit` and `write`; failed or
 * blocked ones changed nothing), every way a bash run ends (exit code, timeout, aborted, no exit code, never ran, no
 * result), open questions, /fork copies left out; finding a folder's sessions under the agent dir or a custom session
 * folder (PI_CODING_AGENT_SESSION_DIR, the sessionDir setting), by encoded path; the brief in `.pi/APPEND_SYSTEM.md`,
 * kept out of git, never over a file of the person's own. Every path is under a temp folder; no real pi folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-pi-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; pi's agent dir is `<home>/.pi/agent` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; agent: string }> {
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
  return { env, h, repo, agent: path.join(h, '.pi', 'agent') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'pi');
  assert.equal(rec.cwd, repo);
  // The person's prompts, the second as content blocks; the harness reminder, the `!` command and the extension's message are not.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.', 'Go on, ask me what you need.']);
  // pi has no to-do tool: no plan is made up.
  assert.deepEqual(rec.plan, []);
  assert.equal(rec.planTool, undefined);
  // Applied edits only: the failed and the blocked ones changed nothing; a `write` is an edit (pi does not record a new file).
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'edited']],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'npm run build', failed: true }, // timed out: no exit code
    { command: 'npm run lint -- --fix', failed: false, unrecorded: true }, // aborted: how far it got is not known
    { command: 'npm run serve', failed: true }, // ended with no exit code (a signal)
    // `npm run e2e` has no result (the session ended while it ran).
    { command: 'npm run e2e', failed: false, unrecorded: true },
  ]);
  // The first turn's question was superseded by the next prompt; the last message's question is open.
  assert.deepEqual(rec.questions, ['Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 12);
  assert.equal(rec.start, Date.parse(at(0)));
  assert.equal(rec.end, Date.parse(at(14)));
}

test('a pi session: prompts, applied edits, every way a command ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, agent } = await home('read');
  const file = await writePiSession(agent, repo, PI_ID, piStory(repo));
  // Parsed in memory.
  assertStory(parseSession('pi', piLines(piStory(repo)), repo), repo);
  // From disk.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['pi', PI_ID, file, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, PI_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'pat/pi@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a pi session/);
  assert.match(md, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(md, /- `npm run build`\n/);
  assert.match(md, /outcome not recorded by pi[\s\S]*- `npm run lint -- --fix`[\s\S]*- `npm run e2e`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'pi');
});

test('a session made by /fork: the entries copied from the session in parentSession (same ids) are left out; a v1 session is a linear list', async () => {
  const { env, repo, agent } = await home('fork');
  const parent = await writePiSession(agent, repo, '11111111-2222-4333-8444-555555555501', piParentStory(repo), { file: path.join(dir, 'fork-parent', 'parent.jsonl') });
  const child = await writePiSession(agent, repo, PI_FORK_ID, piForkStory(repo, parent));
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => s.file), [child], 'the parent was kept outside the agent dir: only the fork is in its folder');
  const fork = await readSession(found[0]!, env);
  assert.deepEqual(fork.prompts, ['Now update the docs.']);
  assert.deepEqual([...fork.files].map(([f, c]) => [rel(repo, f), c]), [['docs.md', 'edited']]);
  assert.equal(fork.toolCalls, 1);
  // The parent session, read by its path, is all its own.
  const base = await readSession({ agent: 'pi', id: '11111111-2222-4333-8444-555555555501', file: parent, modified: 0, cwd: repo }, env);
  assert.deepEqual([...base.files].map(([f, c]) => [rel(repo, f), c]), [['copied.js', 'edited']]);
  // Parsed from text alone, a fork's copies cannot be told apart from its own work: all of it counts.
  const plain = parsePiSession(piLines(piForkStory(repo, parent)), repo);
  assert.deepEqual([...plain.files].map(([f, c]) => [rel(repo, f), c]), [['copied.js', 'edited'], ['docs.md', 'edited']]);

  // Version 1: entries without ids or parentId, in file order.
  const v1 = parsePiSession(piLines(piV1Story(repo)), repo);
  assert.deepEqual(v1.prompts, ['Fix the greeting.']);
  assert.deepEqual([...v1.files].map(([f, c]) => [rel(repo, f), c]), [['greet.js', 'edited']]);
  assert.deepEqual(v1.commands, [{ command: 'npm test', failed: true, exit: 2 }]);
});

test('where pi keeps its sessions: <agent dir>/sessions/--<encoded folder>--/<timestamp>_<id>.jsonl; PI_CODING_AGENT_DIR, PI_CODING_AGENT_SESSION_DIR, the sessionDir setting; BATON_PI_DIR replaces the agent dir', async () => {
  // The folder name: resolved, leading separator dropped, / \ : turned into -.
  assert.equal(piFolderName('/home/ana/app', 'linux'), '--home-ana-app--');
  assert.equal(piFolderName('C:\\Work\\App', 'win32'), '--C--Work-App--');
  assert.equal(piFolderName('/a/b/', 'linux'), '--a-b--', 'resolved: no trailing separator');
  // The agent dir.
  assert.equal(piAgentDir({ HOME: '/h' }, 'linux', '/p'), path.posix.join('/h', '.pi', 'agent'));
  assert.equal(piAgentDir({ HOME: '/h', PI_CODING_AGENT_DIR: '/d' }, 'darwin', '/p'), '/d');
  assert.equal(piAgentDir({ HOME: '/h', PI_CODING_AGENT_DIR: '~/pd' }, 'linux', '/p'), path.posix.join('/h', 'pd'));
  assert.equal(piAgentDir({ HOME: '/h', PI_CODING_AGENT_DIR: 'rel/pd' }, 'linux', '/p'), path.posix.join('/p', 'rel', 'pd'));
  assert.equal(piAgentDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32', 'C:\\p'), path.win32.join('C:\\Users\\a', '.pi', 'agent'));
  assert.equal(piAgentDir({ USERPROFILE: 'C:\\Users\\a', PI_CODING_AGENT_DIR: '~\\pd' }, 'win32', 'C:\\p'), path.win32.join('C:\\Users\\a', 'pd'));
  assert.equal(piAgentDir({ HOME: '/h', PI_CODING_AGENT_DIR: '/d', BATON_PI_DIR: '/b' }, 'linux', '/p'), '/b');
  // An environment that names no home folder of its own takes this process's BATON_PI_DIR (a path of this host's
  // shape, so ask for the host platform).
  if (process.env.BATON_PI_DIR) assert.equal(piAgentDir({}, process.platform, process.platform === 'win32' ? 'C:\\p' : '/p'), process.env.BATON_PI_DIR);

  // The session folder: the agent dir's sessions/, or the one PI_CODING_AGENT_SESSION_DIR / the sessionDir setting names.
  const { env, h, repo, agent } = await home('where');
  assert.deepEqual(await piSessionDir(repo, env), { dir: path.join(agent, 'sessions'), custom: false });
  assert.deepEqual(await piSessionDir(repo, { ...env, PI_CODING_AGENT_SESSION_DIR: '~/sd' }), { dir: path.join(h, 'sd'), custom: true });
  assert.deepEqual(await piSessionDir(repo, { ...env, PI_CODING_AGENT_SESSION_DIR: 'rel/sd' }), { dir: path.join(repo, 'rel', 'sd'), custom: true });
  assert.deepEqual(await piSessionDir(repo, { ...env, PI_CODING_AGENT_DIR: path.join(h, 'agent2') }), { dir: path.join(h, 'agent2', 'sessions'), custom: false });
  // The setting: the project's .pi/settings.json over the agent dir's settings.json.
  await mkdir(path.join(agent), { recursive: true });
  await writeFile(path.join(agent, 'settings.json'), JSON.stringify({ sessionDir: path.join(h, 'from-agent') }));
  assert.deepEqual(await piSessionDir(repo, env), { dir: path.join(h, 'from-agent'), custom: true });
  await mkdir(path.join(repo, '.pi'), { recursive: true });
  await writeFile(path.join(repo, '.pi', 'settings.json'), JSON.stringify({ sessionDir: path.join(h, 'from-project') }));
  assert.deepEqual(await piSessionDir(repo, env), { dir: path.join(h, 'from-project'), custom: true });
  // PI_CODING_AGENT_SESSION_DIR wins over the setting.
  assert.deepEqual(await piSessionDir(repo, { ...env, PI_CODING_AGENT_SESSION_DIR: path.join(h, 'env-dir') }), { dir: path.join(h, 'env-dir'), custom: true });
});

test('finding pi sessions: the encoded folder of the checkout and of its real path; a custom session folder by its headers; by name, id or file; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo, agent } = await home('find');
  const now = Date.now();
  const main = await writePiSession(agent, repo, PI_ID, piStory(repo));
  await utimes(main, new Date(now - 60_000), new Date(now - 60_000));
  // A session in the same folder, newer; a session of another project in the same agent dir is not in this folder.
  const secondId = '22222222-2222-4333-8444-555555555502'; // piV1Story's header id
  const second = await writePiSession(agent, repo, secondId, piV1Story(repo));
  await utimes(second, new Date(now), new Date(now));
  await writePiSession(agent, path.join(h, 'elsewhere'), '44444444-2222-4333-8444-555555555504', piStory(path.join(h, 'elsewhere')));
  // Not a pi session: a Claude Code transcript beside it.
  await writeFile(path.join(agent, 'sessions', piFolderName(repo), 'not-pi.jsonl'), claudeSession(repo));
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['pi', secondId, second, repo], ['pi', PI_ID, main, repo]]);
  assert.equal((await pickSession(found, 'pi', repo)).file, second);
  assert.equal((await pickSession(found, PI_ID.slice(0, 8), repo)).file, main);
  // By path: the id and folder come from the header.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['pi', PI_ID, repo]);
  assert.deepEqual(await piSessionFile(main), { id: PI_ID, cwd: repo });
  const claude = path.join(dir, 'claude-pi.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal(await piSessionFile(claude), undefined);
  assert.equal(await piHeader(claude), undefined);
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');

  // The real ~/.pi of this home is not where these are; through a symlinked path the same folder is found.
  const real = await realpath(repo);
  const link = path.join(dir, 'link-to-repo');
  try {
    await symlink(real, link, 'dir');
    const viaLink = await findSessions(link, env);
    assert.deepEqual(viaLink.map((s) => s.file).sort(), [second, main].sort());
  } catch {
    // Windows without symlink rights: the real path itself was found above.
  }

  // A custom session folder (PI_CODING_AGENT_SESSION_DIR): files directly in it, each taken only when its header names the checkout.
  const custom = path.join(h, 'custom-sessions');
  const e2 = { ...env, PI_CODING_AGENT_SESSION_DIR: custom };
  assert.deepEqual(await findSessions(repo, e2), []);
  const c1 = await writePiSession(custom, repo, PI_ID, piStory(repo), { file: path.join(custom, 'a.jsonl') });
  await writePiSession(custom, path.join(h, 'elsewhere'), '44444444-2222-4333-8444-555555555504', piStory(path.join(h, 'elsewhere')), { file: path.join(custom, 'b.jsonl') });
  const inCustom = await findSessions(repo, e2);
  assert.deepEqual(inCustom.map((s) => [s.agent, s.id, s.file]), [['pi', PI_ID, c1]]);

  // None here: the message says where pi's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'pi', none.repo), /No pi session found for app\..*~\/\.pi\/agent\/sessions \(pi\).*PI_CODING_AGENT_DIR \/ PI_CODING_AGENT_SESSION_DIR \/ BATON_PI_DIR/);
});

test('the briefs for pi: name, format, mark, no to-do list made up; what to do next; pi marks its shells with PI_CODING_AGENT', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parsePiSession(piLines(piStory(root)), root);
  const brief = buildBrief(rec, { root, target: 'pi', prompts: true });
  const md = formatBrief(brief, 'pi', { from: 'pat/pi@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a pi session, for pi\n/);
  assert.match(md, /Picked up from pat\/pi@m1, pi session `unknown`/);
  assert.match(md, /the user and this repository's own AGENTS\.md and settings come first\. Delete this file once the work is picked up/);
  // pi keeps no to-do list: a plan from another agent's handoff is given as the steps it had in mind.
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'pi', prompts: true });
  const fromClaude = formatBrief(other, 'pi', { from: 'pat/claude-code@m1' });
  assert.match(fromClaude, /# Handoff from a Claude Code session, for pi\n/);
  assert.match(fromClaude, /## Plan\n\npi keeps no to-do list; the steps the previous agent had in mind:\n\n- \[x\] Parse --port in the CLI/);
  noLeaks(md + fromClaude);
  for (const [name, format] of [['pi', 'pi'], ['PI', 'pi'], ['pi-coding-agent', 'pi'], ['pilot', 'codex'], ['kimi', 'kimi'], ['qwen', 'qwen']] as const) {
    assert.equal(formatFor(name), format, name);
  }
  for (const name of ['pi', 'PI', 'pi-cli']) assert.ok(knownAgent(name), name);
  assert.equal(knownAgent('pilot'), false);
  assert.match(briefNextStep('pi', {}) ?? '', /^Next: start pi at the top of this repository and trust the project when pi asks \(pi reads \.pi\/APPEND_SYSTEM\.md only in a trusted project\): when the line above says \.pi\/APPEND_SYSTEM\.md.*"read \.baton\/handoff\.md".*pi --append-system-prompt \.baton\/handoff\.md/);
  assert.match(briefNextStep('pi', { PI_CODING_AGENT: 'true' }) ?? '', /^The brief is in pi's system prompt file now \(\.pi\/APPEND_SYSTEM\.md, or the file named above\): run \/reload/);
  assert.equal(callingAgent({ PI_CODING_AGENT: 'true' }), 'pi');
  assert.equal(callingAgent({ PI_CODING_AGENT: 'true', CLAUDECODE: '1' }), undefined, 'one agent inside another: no telling which asked');
  assert.equal(callingAgent({ AI_AGENT: 'pi' }), undefined, 'AI_AGENT alone is shared with Crush');
  assert.equal(callingAgent({ PI_CODING_AGENT_DIR: '/d' }), undefined);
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

test('the brief where pi reads it: .pi/APPEND_SYSTEM.md, kept out of git; .baton/handoff.md beside the person\'s own; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const append = (repo: string) => path.join(repo, ...PI_APPEND.split('/'));
  const fallback = (repo: string) => path.join(repo, ...PI_FALLBACK.split('/'));
  assert.deepEqual([PI_APPEND, PI_FALLBACK], ['.pi/APPEND_SYSTEM.md', '.baton/handoff.md']);

  // Nothing of pi's: made with its folder, rewritten by a second resume, never committed; AGENTS.md and CLAUDE.md stay.
  const a = gitRepo('pc-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  await writeFile(path.join(a, 'CLAUDE.md'), '# Ours too\n');
  commit(a, 'AGENTS.md', 'CLAUDE.md');
  const first = await writePiContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded], [append(a), 'append', true]);
  await writePiContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(append(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(await readFile(path.join(a, 'CLAUDE.md'), 'utf8'), '# Ours too\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .pi/APPEND_SYSTEM.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('pc-b');
  await mkdir(path.join(b, '.pi'), { recursive: true });
  await writeFile(append(b), '# Mine\n');
  const r = await writePiContext(b, text);
  assert.deepEqual([r.file, r.via], [fallback(b), 'file']);
  assert.equal(await readFile(append(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as .pi/APPEND_SYSTEM.md): left alone too.
  const c = gitRepo('pc-c');
  await mkdir(path.join(c, '.pi'), { recursive: true });
  await writeFile(path.join(c, '.pi', 'append_system.md'), '# Mine, lower case\n');
  assert.equal((await writePiContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.pi', 'append_system.md'), 'utf8'), '# Mine, lower case\n');

  // A tracked .pi/APPEND_SYSTEM.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('pc-t');
  await mkdir(path.join(t, '.pi'), { recursive: true });
  await writeFile(append(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, PI_APPEND);
  assert.equal((await writePiContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writePiContext(t, text), /has a \.pi\/APPEND_SYSTEM\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where pi starts.
  const f = gitRepo('pc-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writePiContext(path.join(f, 'src'), text)).file, append(f));
});
