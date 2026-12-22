import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, VIBE_CONTEXT, VIBE_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeVibeContext } from '../src/handoff.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import { vibeSaveDir } from '../src/vibe-session.js';
import type { SessionRecord } from '../src/session.js';
import { planVibeConfig, removeVibeConfig, VibeTomlError } from '../src/vibe-toml.js';
import { VIBE_ID, VIBE_UNIFIED_ID, vibeLegacyStory, vibeUnifiedStory, writeVibeLegacy, writeVibeUnified } from './vibe-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Mistral Vibe sessions in a brief (the Unified store of Vibe 3.x and the older meta.json + messages.jsonl folders),
 * and the brief written where Vibe reads project context: prompts, the todo list, applied edits, every way a command
 * ends, open questions; finding a folder's sessions; the brief in AGENTS.md, kept out of git, never over a file of the
 * person's own; the [[mcp_servers]] TOML edit keeping comments. Every path is under a temp folder; no real ~/.vibe is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-vibe-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; vibe: string }> {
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
  return { env, h, repo, vibe: path.join(h, '.vibe') };
}

function assertLegacy(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'vibe');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Go on, ask me what you need.']);
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo');
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['greet.js', 'edited'], ['test/trim.test.js', 'edited']]);
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'npm run serve', failed: false, unrecorded: true },
    { command: 'npm run lint', failed: false, unrecorded: true },
    { command: 'node slow.js', failed: true },
  ]);
  assert.deepEqual(rec.questions, ['Keep the flag on by default?', 'Should docs change too?', 'Should test.js trim GREETING too?']);
}

function assertUnified(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'vibe');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Go on, ask me what you need.']);
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['greet.js', 'edited'], ['test/trim.test.js', 'created'], ['README.md', 'edited']]);
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'npm run serve', failed: true },
    { command: 'npm run lint', failed: false },
  ]);
  assert.deepEqual(rec.questions, ['Keep the flag on by default?', 'Should docs change too?', 'Should test.js trim GREETING too?']);
}

test('a Vibe 2.0+ session (messages.jsonl): prompts, the todo list, applied edits, every way a command ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, vibe } = await home('legacy');
  const story = vibeLegacyStory(repo);
  const folder = await writeVibeLegacy(vibe, repo, VIBE_ID, story);
  // Parsed in memory.
  const memory = parseSession('vibe', story.map((r) => JSON.stringify(r)).join('\n') + '\n', repo);
  assertLegacy(memory, repo);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['vibe', VIBE_ID, path.join(folder, 'messages.jsonl'), repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, VIBE_ID);
  assertLegacy(rec, repo);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:00'));
  assert.equal(rec.end, Date.parse('2026-12-20T10:12:00'));
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'alice/vibe@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Mistral Vibe session/);
  assert.match(md, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(md, /outcome not recorded by Mistral Vibe[\s\S]*- `npm run serve`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'vibe');
});

test('a Vibe 3.x Unified session: the checkpoint messages, whole or in chunks (plain and gzipped); the log layout is left out', async () => {
  const { env, repo, vibe } = await home('unified');
  const story = vibeUnifiedStory(repo);
  const whole = await writeVibeUnified(vibe, repo, VIBE_UNIFIED_ID, story);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['vibe', VIBE_UNIFIED_ID, path.join(whole, 'CURRENT'), repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, VIBE_UNIFIED_ID);
  assertUnified(rec, repo);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:00Z'));
  assert.equal(rec.end, Date.parse('2026-12-20T10:12:00Z'));

  // Chunked, one chunk gzipped: the same record.
  const chunked = await home('unified-chunks');
  await writeVibeUnified(chunked.vibe, chunked.repo, VIBE_UNIFIED_ID, vibeUnifiedStory(chunked.repo), { chunks: 4, gzip: true });
  const [c] = await findSessions(chunked.repo, chunked.env);
  const fromChunks = await readSession(c!, chunked.env);
  assertUnified(fromChunks, chunked.repo);

  // A session in the append-only log layout (CURRENT layout "log"): not listed.
  const logHome = await home('unified-log');
  const logDir = await writeVibeUnified(logHome.vibe, logHome.repo, 'aaaaaaaa-1111-4222-8333-444444444444', story);
  await writeFile(path.join(logDir, 'CURRENT'), JSON.stringify({ store_format: 'mistral.vibe.unified-session-store/v1', store_format_minor: 12, session_id: 'aaaaaaaa-1111-4222-8333-444444444444', layout: 'log' }));
  assert.deepEqual(await findSessions(logHome.repo, logHome.env), []);

  // By path: the session folder, its CURRENT, its meta.json, or a legacy messages.jsonl.
  const byDir = await pickSession([], whole, path.join(dir, 'elsewhere'));
  assert.deepEqual([byDir.agent, byDir.id, byDir.file, byDir.cwd], ['vibe', VIBE_UNIFIED_ID, path.join(whole, 'CURRENT'), repo]);
  assert.equal((await pickSession([], path.join(whole, 'CURRENT'), path.join(dir, 'elsewhere'))).id, VIBE_UNIFIED_ID);
  assert.equal((await pickSession([], path.join(whole, 'meta.json'), path.join(dir, 'elsewhere'))).id, VIBE_UNIFIED_ID);
});

test('where Vibe keeps its sessions: VIBE_HOME (expanded), session_logging.save_dir and session_prefix from config.toml; BATON_VIBE_DIR replaces it', async () => {
  const { env, h, repo } = await home('find');
  const custom = path.join(h, 'custom-logs');
  await mkdir(custom, { recursive: true });
  const e = { ...env, VIBE_HOME: custom };
  // save_dir is read from $VIBE_HOME/config.toml (a leading ~ expanded, a relative path from the folder Vibe runs in).
  const saveDir = path.join(custom, 'my-sessions');
  await writeFile(path.join(custom, 'config.toml'), `# my config\n[session_logging]\nsave_dir = "${saveDir}"\nsession_prefix = "chat"\n\n[mcp_servers]\n`);
  // A relative save_dir is resolved from the folder Vibe runs in (as Python's Path.resolve() does).
  await writeFile(path.join(custom, 'config.toml'), '# my config\n[session_logging]\nsave_dir = "my-sessions"\n');
  assert.equal(await vibeSaveDir(e, process.platform, h), path.join(h, 'my-sessions'));
  await writeFile(path.join(custom, 'config.toml'), `# my config\n[session_logging]\nsave_dir = "${saveDir}"\nsession_prefix = "chat"\n\n[mcp_servers]\n`);
  const main = await writeVibeLegacy(custom, repo, VIBE_ID, vibeLegacyStory(repo), { saveDir, prefix: 'chat' });
  const found = await findSessions(repo, e);
  assert.deepEqual(found.map((s) => [s.agent, s.file, s.cwd]), [['vibe', path.join(main, 'messages.jsonl'), repo]]);
  // The real ~/.vibe of this home is not where these are.
  assert.deepEqual(await findSessions(repo, env), []);

  // A moved session is found from its origin too; a sub-agent's (parent_session_id) is not listed; another project's is not.
  const other = path.join(h, 'other');
  await mkdir(other, { recursive: true });
  const moved = path.join(dir, 'moved');
  await mkdir(moved, { recursive: true });
  await writeVibeLegacy(custom, other, '11111111-2222-4333-8444-555555555555', vibeLegacyStory(other), { saveDir, prefix: 'chat', meta: { origin_directory: repo, environment: { working_directory: moved } } });
  await writeVibeLegacy(custom, repo, '22222222-2222-4333-8444-555555555555', vibeLegacyStory(repo), { saveDir, prefix: 'chat', meta: { parent_session_id: VIBE_ID } });
  await writeVibeLegacy(custom, path.join(h, 'elsewhere'), '33333333-2222-4333-8444-555555555555', vibeLegacyStory(path.join(h, 'elsewhere')), { saveDir, prefix: 'chat' });
  const again = await findSessions(repo, e);
  assert.deepEqual(again.map((s) => s.id).sort(), ['11111111-2222-4333-8444-555555555555', VIBE_ID].sort());

  // Unified sessions are matched by meta.json's working folder, not a sub-agent's.
  const u = await writeVibeUnified(custom, repo, VIBE_UNIFIED_ID, vibeUnifiedStory(repo), { saveDir, meta: { origin_directory: repo, environment: { working_directory: moved } } });
  await writeVibeUnified(custom, repo, '44444444-2222-4333-8444-555555555555', vibeUnifiedStory(repo), { saveDir, meta: { parent_session_id: VIBE_ID } });
  const withUnified = await findSessions(repo, e);
  assert.ok(withUnified.some((s) => s.file === path.join(u, 'CURRENT')), 'the unified session is found from its origin');

  // By id prefix and by agent name.
  assert.equal((await pickSession(withUnified, VIBE_ID.slice(0, 8), repo)).id, VIBE_ID);
  assert.equal((await pickSession(withUnified, 'vibe', repo)).agent, 'vibe');

  // A Claude Code transcript is not a Vibe session.
  const claude = path.join(dir, 'claude-vibe.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // BATON_VIBE_DIR replaces VIBE_HOME.
  const b = await home('baton-dir');
  const ours = path.join(b.h, 'ours');
  await writeVibeLegacy(ours, b.repo, VIBE_ID, vibeLegacyStory(b.repo));
  assert.equal((await findSessions(b.repo, { ...b.env, BATON_VIBE_DIR: ours })).length, 1);
  // None here: the message says where Vibe's sessions are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'vibe', none.repo), /No Mistral Vibe session found for app\..*~\/\.vibe\/logs\/session \(Mistral Vibe\).*VIBE_HOME \/ BATON_VIBE_DIR/);
});

test('the briefs for Mistral Vibe: name, format, mark, the plan for todo; what to do next (Vibe sets nothing that tells it ran baton)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseSession('vibe', vibeLegacyStory(root).map((r) => JSON.stringify(r)).join('\n'), root);
  const brief = buildBrief(rec, { root, target: 'vibe', prompts: true });
  const md = formatBrief(brief, 'vibe', { from: 'alice/vibe@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Mistral Vibe session, for Mistral Vibe\n/);
  assert.match(md, /Picked up from alice\/vibe@m1, Mistral Vibe session `unknown`/);
  assert.match(md, /the user and this repository's own AGENTS\.md files and config come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with todo \(action "write" with the full list; statuses pending, in_progress, completed\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[ \] trim GREETING \(in progress\)/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'vibe' });
  assert.match(formatBrief(other, 'vibe', { from: 'alice/claude-code@m1' }), /# Handoff from a Claude Code session, for Mistral Vibe\n/);
  for (const [name, format] of [['vibe', 'vibe'], ['Vibe', 'vibe'], ['vibe-cli', 'vibe'], ['kimi', 'kimi'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('vibe', {}) ?? '', /^Next: start a new Mistral Vibe session \(vibe\) in this repository, in a folder you trust \(Vibe reads its AGENTS\.md files into the system prompt when a session starts\): when the line above says AGENTS\.md.*"read \.baton\/handoff\.md"/);
  assert.equal(callingAgent({ VIBE_HOME: '/v' }), undefined);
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

test('the brief where Vibe reads it: AGENTS.md at the top of the repository, kept out of git; .baton/handoff.md beside the person\'s own AGENTS.md; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const agents = (repo: string) => path.join(repo, ...VIBE_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...VIBE_FALLBACK.split('/'));
  assert.deepEqual([VIBE_CONTEXT, VIBE_FALLBACK], ['AGENTS.md', '.baton/handoff.md']);

  // Nothing of Vibe's: made at the top, rewritten by a second resume, never committed.
  const a = gitRepo('v-a');
  const first = await writeVibeContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [agents(a), 'agents', true, []]);
  await writeVibeContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(agents(a), 'utf8'), /# Handoff 2/);
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // A brief Baton wrote for another agent is rewritten as ours.
  await writeFile(agents(a), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.equal((await writeVibeContext(a, text)).via, 'agents');

  // The repository's own AGENTS.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('v-b');
  await writeFile(agents(b), '# Our own agent rules\n');
  commit(b, 'AGENTS.md');
  const r = await writeVibeContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', ['AGENTS.md']]);
  assert.equal(await readFile(agents(b), 'utf8'), '# Our own agent rules\n');
  assert.equal(status(b), '', 'the fallback is kept out of git too');

  // Their own in another letter case (a case-insensitive disk reads it as AGENTS.md): left alone too.
  const c = gitRepo('v-c');
  await writeFile(path.join(c, 'agents.md'), '# ours, lower case\n');
  assert.equal((await writeVibeContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, 'agents.md'), 'utf8'), '# ours, lower case\n');

  // A tracked AGENTS.md that is not ours: never changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('v-t');
  await writeFile(agents(t), '# Tracked\n');
  commit(t, 'AGENTS.md');
  assert.equal((await writeVibeContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeVibeContext(t, text), /has a AGENTS\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where Vibe's AGENTS.md walk starts.
  const f = gitRepo('v-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeVibeContext(path.join(f, 'src'), text)).file, agents(f));
});

test('the [[mcp_servers]] TOML edit: added, kept in place, updated, removed; comments and other servers keep their bytes; other forms refused', () => {
  const entry = { command: 'node', args: ['/opt/baton/mcp.js', '--agent', 'vibe'] };
  const fresh = planVibeConfig(null, entry);
  assert.equal(fresh.status, 'add');
  assert.equal(fresh.text, '[[mcp_servers]]\nname = "baton"\ntransport = "stdio"\ncommand = "node"\nargs = ["/opt/baton/mcp.js", "--agent", "vibe"]\n');
  assert.equal(planVibeConfig(fresh.text, entry).status, 'same');
  // Another entry and comments stay as they were; the new block goes at the end.
  const existing = '# my settings\nmodel = "x"\n\n[[mcp_servers]]\nname = "charts" # keep me\ntransport = "stdio"\ncommand = "srv"\nargs = ["--flag"]\n';
  const added = planVibeConfig(existing, entry);
  assert.equal(added.status, 'add');
  assert.ok(added.text.startsWith(existing));
  assert.equal(added.text.slice(existing.length), '\n[[mcp_servers]]\nname = "baton"\ntransport = "stdio"\ncommand = "node"\nargs = ["/opt/baton/mcp.js", "--agent", "vibe"]\n');
  // Updated in place (args change), with the old block's sub-tables replaced.
  const withOld = `${existing}\n# baton below\n[[mcp_servers]]\nname = "baton"\ntransport = "stdio"\ncommand = "old"\nargs = ["x"]\n[mcp_servers.env]\nA = "1"\n\n[other]\nk = 1\n`;
  const updated = planVibeConfig(withOld, entry);
  assert.equal(updated.status, 'update');
  assert.ok(updated.text.includes('# baton below\n[[mcp_servers]]\nname = "baton"\ntransport = "stdio"\ncommand = "node"\nargs = ["/opt/baton/mcp.js", "--agent", "vibe"]\n[other]\nk = 1\n'));
  assert.ok(!updated.text.includes('command = "old"'));
  // A literal-string name is read too.
  assert.equal(planVibeConfig("[[mcp_servers]]\nname = 'baton'\ntransport = 'stdio'\ncommand = 'node'\nargs = ['/opt/baton/mcp.js', '--agent', 'vibe']\n", entry).status, 'update');
  // Removed: back to the other entries.
  const removed = removeVibeConfig(added.text);
  assert.equal(removed.status, 'remove');
  assert.equal(removed.text, existing);
  assert.equal(removeVibeConfig(existing).status, 'absent');
  assert.equal(removeVibeConfig(null).status, 'absent');
  // CRLF files keep CRLF.
  const crlf = planVibeConfig('a = 1\r\n', entry);
  assert.ok(crlf.text.includes('\r\n[[mcp_servers]]\r\n'));
  // Other forms are refused, not guessed.
  assert.throws(() => planVibeConfig('[mcp_servers]\nbaton = { command = "node" }\n', entry), VibeTomlError);
  assert.throws(() => planVibeConfig('mcp_servers = []\n', entry), VibeTomlError);
  assert.throws(() => planVibeConfig(`${fresh.text}\n${fresh.text}`, entry), /more than one/);
  // A Windows path keeps its backslashes escaped.
  const win = planVibeConfig(null, { command: 'node', args: ['C:\\Users\\a\\mcp.js', '--agent', 'vibe'] });
  assert.ok(win.text.includes('args = ["C:\\\\Users\\\\a\\\\mcp.js", "--agent", "vibe"]'));
});
