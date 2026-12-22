import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { CODEWHALE_FALLBACK, CODEWHALE_RULES, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeCodewhaleContext } from '../src/handoff.js';
import { codewhaleHomeDir, codewhaleSessionsDir, isCodewhaleSession, parseCodewhaleSession } from '../src/codewhale-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { CODEWHALE_ID, CODEWHALE_ID_2, codewhaleDoc, codewhaleJournalDoc, codewhaleMovedOnDoc, codewhaleStory, codewhaleWorkStateDoc, writeCodewhaleSession } from './codewhale-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Codewhale sessions in a brief, and the brief written where Codewhale reads project context: prompts (runtime-owned
 * notes and compaction checkpoints are not prompts), the todo_write list (or the persisted work_state list), applied
 * edits (a failed or refused one changed nothing; an apply_patch new file by its envelope), every way a command ends
 * (refusals left out, background and promoted runs unrecorded), open questions; finding a session's file by its
 * workspace and by path; the brief in `.codewhale/rules/baton-handoff.md`, kept out of git, never over a file of the
 * person's own. Every path is under a temp folder; no real Codewhale folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-codewhale-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Codewhale's home is `<home>/.codewhale` unless a test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; cw: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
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
  return { env, h, repo, cw: path.join(h, '.codewhale') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'codewhale');
  assert.equal(rec.cwd, repo);
  // The person's prompts; the runtime-owned note and the compaction checkpoint are not.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.']);
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo_write');
  // Applied edits only; the failed and refused ones changed nothing; apply_patch's new file by its envelope.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['test/trim.test.js', 'edited'],
      ['greet.js', 'edited'],
      ['lib/flag.js', 'created'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: true, exit: 1 },
    { command: 'npm run build', failed: true, exit: 2 },
    { command: 'git push --force origin main', failed: false },
    { command: 'sleep 999', failed: true },
    { command: 'node slow.js', failed: true },
    { command: 'npm run lint -- --fix', failed: true },
    { command: 'node mystery.js', failed: false, unrecorded: true },
    { command: 'npm run serve', failed: false, unrecorded: true },
    { command: 'npm run e2e', failed: false, unrecorded: true },
    { command: 'npm run watch', failed: false, unrecorded: true },
  ]);
  assert.deepEqual(rec.questions, ['Keep the flag on by default?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 22);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:00Z'));
  assert.equal(rec.end, Date.parse('2026-12-20T10:30:00Z'));
}

test('a Codewhale saved session: prompts, the todo_write list, applied edits, every way a command ends, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, cw } = await home('read');
  const doc = codewhaleDoc(repo, codewhaleStory(repo));
  // Parsed in memory.
  assertStory(parseSession('codewhale', JSON.stringify(doc), repo), repo);
  assertStory(parseCodewhaleSession(JSON.stringify(doc), repo), repo);
  // From disk: `<home>/sessions/<id>.json`.
  const file = await writeCodewhaleSession(cw, CODEWHALE_ID, doc);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['codewhale', CODEWHALE_ID, file, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, CODEWHALE_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'kim/codewhale@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Codewhale session/);
  assert.match(md, /- `node test\.js` \(exit 1\)/);
  assert.match(md, /- `npm run build` \(exit 2\)/);
  assert.match(md, /outcome not recorded by Codewhale[\s\S]*- `node mystery\.js`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'codewhale');
});

test('the persisted work_state to-do list wins over a todo_write call; a journal-only session is read along its active branch; a skipped question the agent moved past is not open', async () => {
  const { repo } = await home('workstate');
  const work = parseCodewhaleSession(JSON.stringify(codewhaleWorkStateDoc(repo)), repo);
  assert.deepEqual(work.plan, [
    { step: 'ship it', status: 'completed' },
    { step: 'write docs', status: 'in_progress' },
    { step: 'old idea', status: 'pending' },
  ]);
  assert.equal(work.planTool, 'todo_write');

  const journal = parseCodewhaleSession(JSON.stringify(codewhaleJournalDoc(repo)), repo);
  assert.deepEqual(journal.prompts, ['From the journal.']);
  assert.deepEqual([...journal.files].map(([f, c]) => [rel(repo, f), c]), [['from-journal.txt', 'edited']]);
  assert.equal(journal.toolCalls, 1);

  const moved = parseCodewhaleSession(JSON.stringify(codewhaleMovedOnDoc(repo)), repo);
  assert.deepEqual(moved.questions, []);
  assert.deepEqual(moved.commands, [{ command: 'git status', failed: false }]);
});

test('where Codewhale keeps its state: CODEWHALE_HOME (absolute or ~) else ~/.codewhale; legacy ~/.deepseek/sessions when ~/.codewhale/sessions is missing; BATON_CODEWHALE_DIR replaces the home', async () => {
  assert.equal(codewhaleHomeDir({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.codewhale'));
  assert.equal(codewhaleHomeDir({ HOME: '/h', CODEWHALE_HOME: '/c' }, 'linux'), '/c');
  assert.equal(codewhaleHomeDir({ HOME: '/h', CODEWHALE_HOME: '~/cw' }, 'linux'), path.posix.join('/h', 'cw'));
  // A relative CODEWHALE_HOME is refused by Codewhale: ignored here too.
  assert.equal(codewhaleHomeDir({ HOME: '/h', CODEWHALE_HOME: 'rel/cw' }, 'linux'), path.posix.join('/h', '.codewhale'));
  assert.equal(codewhaleHomeDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), path.win32.join('C:\\Users\\a', '.codewhale'));
  assert.equal(codewhaleHomeDir({ USERPROFILE: 'C:\\Users\\a', CODEWHALE_HOME: 'D:\\cw' }, 'win32'), 'D:\\cw');
  assert.equal(codewhaleHomeDir({ USERPROFILE: 'C:\\Users\\a', CODEWHALE_HOME: '~\\cw' }, 'win32'), path.win32.join('C:\\Users\\a', 'cw'));
  assert.equal(codewhaleHomeDir({ HOME: '/h', CODEWHALE_HOME: '/c', BATON_CODEWHALE_DIR: '/b' }, 'linux'), '/b');
  // An environment that names no home folder of its own takes this process's BATON_CODEWHALE_DIR.
  if (process.env.BATON_CODEWHALE_DIR) assert.equal(codewhaleHomeDir({}, 'linux'), process.env.BATON_CODEWHALE_DIR);

  // Legacy fallback: read from a temp home (the native platform only).
  const h = path.join(dir, 'legacy');
  await mkdir(path.join(h, '.deepseek', 'sessions'), { recursive: true });
  const e: NodeJS.ProcessEnv = { HOME: h, USERPROFILE: h };
  assert.equal(codewhaleSessionsDir(e), path.join(h, '.deepseek', 'sessions'));
  await mkdir(path.join(h, '.codewhale', 'sessions'), { recursive: true });
  assert.equal(codewhaleSessionsDir(e), path.join(h, '.codewhale', 'sessions'));
  // An explicit CODEWHALE_HOME is an isolation boundary: no legacy fallback.
  const h2 = path.join(dir, 'legacy2');
  await mkdir(path.join(h2, '.deepseek', 'sessions'), { recursive: true });
  assert.equal(codewhaleSessionsDir({ HOME: h2, CODEWHALE_HOME: path.join(h2, 'cw') }), path.join(h2, 'cw', 'sessions'));
});

test('finding Codewhale sessions: sessions/<id>.json under the Codewhale home whose metadata.workspace is the checkout or a folder inside it; by name, id or file; other files left out', async () => {
  const { env, h, repo, cw } = await home('find');
  const now = Date.now() / 1000;
  const main = await writeCodewhaleSession(cw, CODEWHALE_ID, codewhaleDoc(repo, codewhaleStory(repo)));
  await utimes(main, now - 60, now - 60);
  // A session started in a folder inside the repository.
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerFile = await writeCodewhaleSession(cw, CODEWHALE_ID_2, codewhaleDoc(inner, codewhaleStory(inner)));
  await utimes(innerFile, now, now);
  // Another project's session, a document that is not a session, a boot-owners file, a directory.
  await writeCodewhaleSession(cw, '44444444-4444-4444-8444-444444444444', codewhaleDoc(path.join(h, 'elsewhere'), []));
  await writeFile(path.join(cw, 'sessions', 'not-a-session.json'), JSON.stringify({ hello: 1 }));
  await writeFile(path.join(cw, 'sessions', 'session_boot_owners.json'), JSON.stringify({ metadata: { id: 'x', workspace: repo }, messages: [] }));
  await mkdir(path.join(cw, 'sessions', 'subdir.json'), { recursive: true });
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.file, s.cwd]), [['codewhale', innerFile, inner], ['codewhale', main, repo]]);
  // The real ~/.codewhale of this home is not where these are.
  assert.deepEqual(await findSessions(repo, { ...env, HOME: path.join(h, 'nohome'), USERPROFILE: path.join(h, 'nohome') }), []);
  assert.equal((await pickSession(found, 'codewhale', repo)).file, innerFile);
  assert.equal((await pickSession(found, CODEWHALE_ID.slice(0, 8), repo)).file, main);
  // A session JSON by path: its id and workspace come from metadata.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['codewhale', CODEWHALE_ID, repo]);
  // A Claude Code transcript is not a Codewhale session.
  const claude = path.join(dir, 'claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  assert.equal(isCodewhaleSession({ sessionId: 'x', workspaceDirectory: repo, history: [] }), false);
  // None here: the message says where Codewhale's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'codewhale', none.repo), /No Codewhale session found for app\..*~\/\.codewhale\/sessions \(Codewhale\).*CODEWHALE_HOME \/ BATON_CODEWHALE_DIR/);
});

test('the briefs for Codewhale: name, format, mark, the plan for todo_write; what to do next and who is calling', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseCodewhaleSession(JSON.stringify(codewhaleDoc(root, codewhaleStory(root))), root);
  const brief = buildBrief(rec, { root, target: 'codewhale', prompts: true });
  const md = formatBrief(brief, 'codewhale', { from: 'kim/codewhale@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Codewhale session, for Codewhale\n/);
  assert.match(md, /Picked up from kim\/codewhale@m1, Codewhale session `c0de3a1e`/);
  assert.match(md, /the user and this repository's own instructions \(AGENTS\.md, \.codewhale\/instructions\.md\) and \.codewhale\/rules come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with todo_write \(items with content and status: pending, in_progress, completed\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[ \] trim GREETING \(in progress\)/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'codewhale' });
  assert.match(formatBrief(other, 'codewhale', { from: 'kim/claude-code@m1' }), /# Handoff from a Claude Code session, for Codewhale\n/);
  for (const [name, format] of [['codewhale', 'codewhale'], ['Codewhale', 'codewhale'], ['codewhale-cli', 'codewhale'], ['kimi', 'kimi'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('codewhale', {}) ?? '', /^Next: start a new Codewhale session \(codewhale\) at the top of this repository .*when the line above says \.codewhale\/rules\/baton-handoff\.md.*"read \.baton\/handoff\.md"/);
  assert.match(briefNextStep('codewhale', { CODEWHALE_AGENT_PROJECT: '/p' }) ?? '', /^The brief is in Codewhale's project rules now/);
  assert.equal(callingAgent({ CODEWHALE_AGENT_PROJECT: '/p' }), 'codewhale');
  assert.equal(callingAgent({ CODEWHALE_AGENT_THREAD_ID: 't' }), 'codewhale');
  // Two agents' marks at once: no telling which asked.
  assert.equal(callingAgent({ CODEWHALE_AGENT_PROJECT: '/p', CLAUDECODE: '1' }), undefined);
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

test('the brief where Codewhale reads it: .codewhale/rules/baton-handoff.md beside the repository\'s AGENTS.md, kept out of git; .baton/handoff.md beside the person\'s own or past the 50-file rules cap; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const rule = (repo: string) => path.join(repo, ...CODEWHALE_RULES.split('/'));
  const fallback = (repo: string) => path.join(repo, ...CODEWHALE_FALLBACK.split('/'));
  assert.deepEqual([CODEWHALE_RULES, CODEWHALE_FALLBACK], ['.codewhale/rules/baton-handoff.md', '.baton/handoff.md']);

  // Nothing of Codewhale's: made under .codewhale/rules, rewritten by a second resume, never committed; AGENTS.md read too.
  const a = gitRepo('cw-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  commit(a, 'AGENTS.md');
  const first = await writeCodewhaleContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [rule(a), 'rules', true, ['AGENTS.md']]);
  await writeCodewhaleContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(rule(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .codewhale/rules/baton-handoff.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('cw-b');
  await mkdir(path.join(b, '.codewhale', 'rules'), { recursive: true });
  await writeFile(rule(b), '# Mine\n');
  const r = await writeCodewhaleContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', []]);
  assert.equal(await readFile(rule(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as baton-handoff.md): left alone too.
  const c = gitRepo('cw-c');
  await mkdir(path.join(c, '.codewhale', 'rules'), { recursive: true });
  await writeFile(path.join(c, '.codewhale', 'rules', 'Baton-Handoff.md'), '# Mine, mixed case\n');
  assert.equal((await writeCodewhaleContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.codewhale', 'rules', 'Baton-Handoff.md'), 'utf8'), '# Mine, mixed case\n');

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md; AGENTS.md in another case counts too.
  const d = gitRepo('cw-d');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For someone else\n`);
  assert.deepEqual((await writeCodewhaleContext(d, text)).beside, []);
  const d2 = gitRepo('cw-d2');
  await writeFile(path.join(d2, 'agents.md'), '# ours, lower case\n');
  assert.deepEqual((await writeCodewhaleContext(d2, text)).beside, ['agents.md']);

  // A tracked rule file (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('cw-t');
  await mkdir(path.join(t, '.codewhale', 'rules'), { recursive: true });
  await writeFile(rule(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, CODEWHALE_RULES);
  assert.equal((await writeCodewhaleContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeCodewhaleContext(t, text), /has a \.codewhale\/rules\/baton-handoff\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top.
  const f = gitRepo('cw-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeCodewhaleContext(path.join(f, 'src'), text)).file, rule(f));

  // Codewhale loads at most the first 50 .md files in .codewhale/rules by filename: past that, the brief goes to the fallback.
  const g = gitRepo('cw-g');
  await mkdir(path.join(g, '.codewhale', 'rules'), { recursive: true });
  for (let i = 0; i < 50; i++) await writeFile(path.join(g, '.codewhale', 'rules', `a-${String(i).padStart(2, '0')}.md`), `rule ${i}\n`);
  const capped = await writeCodewhaleContext(g, text);
  assert.deepEqual([capped.file, capped.via], [fallback(g), 'file']);
  assert.equal((await readFile(rule(g), 'utf8').catch(() => undefined)), undefined);
});
