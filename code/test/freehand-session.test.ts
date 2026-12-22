import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { FREEHAND_CONTEXT, FREEHAND_FALLBACK, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeFreehandContext } from '../src/handoff.js';
import { freehandHomeDir, freehandTranscriptFile, parseFreehandSession } from '../src/freehand-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { FREEHAND_ID, FREEHAND_OTHER_ID, freehandAnthropicStory, freehandChatStory, freehandStory, writeFreehandSession } from './freehand-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Freehand sessions in a brief, and the brief written where Freehand reads project context: prompts (a steered
 * message counts; `[harness]` notes and a compaction summary do not), the bash commands with their exit codes, killed by
 * timeout, blocked by a hook or bad arguments left out, a Freehand error, an interrupted run, an unknown output and a
 * call with no result as "outcome not recorded by Freehand", files written by commands, open questions; the three
 * transcript shapes; finding a folder's sessions under $FREEHAND_HOME; the brief in AGENTS.md when the repository has
 * none of its own (else .baton/handoff.md), kept out of git, never over a file of the person's own. Every path is under
 * a temp folder; no real Freehand folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-USER-AGENTS', 'LEAK-PROJECT-AGENTS', 'LEAK-STATUS', 'LEAK-SUMMARY', 'LEAK-THINKING', 'LEAK-ENCRYPTED', 'LEAK-ASSISTANT-CHATTER', 'LEAK-TOOL-ONLY']) {
    assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  }
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-freehand-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Freehand's home is `<home>/.freehand` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string }> {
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
  return { env, h, repo };
}

const SED = "sed -i 's/GREETING/process.env.GREETING.trim()/' greet.js";

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'freehand');
  assert.equal(rec.cwd, repo);
  // The context block's preceding text is dropped; the steered message counts; the compaction summary, [harness] notes and
  // the context block's AGENTS.md text are not prompts.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.', 'Go on, ask me what you need.']);
  // Freehand has no plan tool.
  assert.deepEqual(rec.plan, []);
  // The sed -i command wrote greet.js; the other commands wrote nothing the brief can tell.
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['greet.js', 'command']]);
  assert.deepEqual(rec.commands, [
    { command: SED, failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'GREETING=hi node test.js', failed: false },
    { command: 'sleep 999', failed: true }, // killed by its timeout: a failure with no code
    { command: 'node flaky.js', failed: false, unrecorded: true }, // Freehand hit an error running it
    { command: 'npm run lint -- --fix', failed: false, unrecorded: true }, // the person interrupted it
    { command: 'echo hi', failed: false, unrecorded: true }, // no closing [exit ...] line: never guessed
    { command: 'npm run serve', failed: false, unrecorded: true }, // no result: the session ended during it
    // rm -rf dist (hook), npm run never (bad JSON), npm run t (bad timeout), read_file (not bash): left out.
  ]);
  assert.deepEqual(rec.questions, ['Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 13);
}

test('a Freehand session (Responses shape): prompts, commands with their exit codes, files from commands, open questions; context block, reasoning, notes, outputs and file bodies never read', async () => {
  const { env, repo } = await home('read');
  // Parsed in memory.
  assertStory(parseSession('freehand', JSON.stringify({ items: freehandStory(repo) }), repo), repo);
  // Edited as a bare list, as Freehand allows.
  assertStory(parseFreehandSession(JSON.stringify(freehandStory(repo)), repo), repo);
  // From disk: the id, the times from session.json's created and the journal's last ts.
  const create = await writeFreehandSession(path.join(env.HOME!, '.freehand'), repo, FREEHAND_ID, freehandStory(repo), { journal: [{ ts: Date.UTC(2026, 11, 20, 10, 5) / 1000, kind: 'assistant' }] });
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['freehand', FREEHAND_ID, create, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, FREEHAND_ID);
  assert.equal(rec.start, Date.parse('2026-12-20T10:00:00+00:00'));
  assert.equal(rec.end, Date.UTC(2026, 11, 20, 10, 5));
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'ana/freehand@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a Freehand session/);
  assert.match(md, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(md, /outcome not recorded by Freehand[\s\S]*- `npm run serve`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'freehand');
});

test('Freehand\'s other transcript shapes: Chat Completions (tool_calls, tool messages, [harness] notes as user strings) and Anthropic (tool_use, tool_result, thinking)', () => {
  const root = path.join(dir, 'shapes', 'app');
  const chat = parseFreehandSession(JSON.stringify(freehandChatStory(root)), root);
  assert.deepEqual(chat.prompts, ['Make greet() trim GREETING.', 'Go on.']);
  assert.deepEqual(chat.commands, [{ command: 'node test.js', failed: true, exit: 1 }]);
  assert.deepEqual(chat.questions, ['Should test.js trim GREETING too?']);
  assert.equal(chat.toolCalls, 1);
  noLeaks(JSON.stringify(chat));
  const anthropic = parseFreehandSession(JSON.stringify(freehandAnthropicStory(root)), root);
  assert.deepEqual(anthropic.prompts, ['Trim GREETING.']);
  assert.deepEqual(anthropic.commands, [{ command: 'node test.js', failed: false }]);
  assert.deepEqual(anthropic.questions, ['Anything else?']);
  assert.equal(anthropic.toolCalls, 1);
  noLeaks(JSON.stringify(anthropic));
  // One session folder can also be written as a bare list; a file that is not JSON reads as nothing.
  assert.deepEqual(parseFreehandSession(JSON.stringify(freehandChatStory(root)), root).prompts.length, 2);
  assert.deepEqual(parseFreehandSession('{not json', root).prompts, []);
});

test('where Freehand keeps its sessions: FREEHAND_HOME as given (relative from the folder), else ~/.freehand; BATON_FREEHAND_DIR replaces both', () => {
  assert.equal(freehandHomeDir({ HOME: '/h' }, 'linux', '/p'), path.posix.join('/h', '.freehand'));
  assert.equal(freehandHomeDir({ HOME: '/h', FREEHAND_HOME: '/f' }, 'darwin', '/p'), '/f');
  assert.equal(freehandHomeDir({ HOME: '/h', FREEHAND_HOME: 'f' }, 'linux', '/p'), path.posix.join('/p', 'f'));
  // No `~` expansion: Freehand takes the value as a path.
  assert.equal(freehandHomeDir({ HOME: '/h', FREEHAND_HOME: '~/f' }, 'linux', '/p'), path.posix.join('/p', '~', 'f'));
  assert.equal(freehandHomeDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32', 'C:\\p'), path.win32.join('C:\\Users\\a', '.freehand'));
  assert.equal(freehandHomeDir({ USERPROFILE: 'C:\\Users\\a', FREEHAND_HOME: 'C:\\f' }, 'win32', 'C:\\p'), 'C:\\f');
  assert.equal(freehandHomeDir({ USERPROFILE: 'C:\\Users\\a', FREEHAND_HOME: 'f' }, 'win32', 'C:\\p'), path.win32.join('C:\\p', 'f'));
  assert.equal(freehandHomeDir({ HOME: '/h', FREEHAND_HOME: '/f', BATON_FREEHAND_DIR: '/b' }, 'linux', '/p'), '/b');
  // An environment that names no home folder of its own takes this process's BATON_FREEHAND_DIR.
  if (process.env.BATON_FREEHAND_DIR) assert.equal(freehandHomeDir({}, 'linux', '/p'), process.env.BATON_FREEHAND_DIR);
});

test('finding Freehand sessions: by the folder session.json names (the checkout or a folder inside it), under FREEHAND_HOME; empty transcripts and other folders left out; by name, id or a transcript.json path; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo } = await home('find');
  const fh = path.join(h, 'freehand-home');
  const e = { ...env, FREEHAND_HOME: fh };
  const now = Date.now() / 1000;
  const main = await writeFreehandSession(fh, repo, FREEHAND_ID, freehandChatStory(repo));
  await utimes(main, now - 60, now - 60);
  // A session started in a folder inside the repository.
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerFile = await writeFreehandSession(fh, inner, FREEHAND_OTHER_ID, freehandChatStory(inner));
  await utimes(innerFile, now, now);
  // Opened, nothing asked (no transcript.json); another project's.
  await writeFreehandSession(fh, repo, '20261220-120000-aaaaaa', [], { empty: true });
  await writeFreehandSession(fh, path.join(h, 'elsewhere'), '20261220-130000-bbbbbb', freehandChatStory(path.join(h, 'elsewhere')));
  const found = await findSessions(repo, e);
  assert.deepEqual(found.map((s) => [s.agent, s.file, s.cwd]), [['freehand', innerFile, inner], ['freehand', main, repo]]);
  // The real ~/.freehand of this home is not where these are.
  assert.deepEqual(await findSessions(repo, env), []);
  assert.equal((await pickSession(found, 'freehand', repo)).file, innerFile);
  assert.equal((await pickSession(found, FREEHAND_ID.slice(0, 15), repo)).file, main);
  // A transcript.json by path: its id and folder from session.json beside it.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['freehand', FREEHAND_ID, repo]);
  assert.deepEqual(await freehandTranscriptFile(main), { id: FREEHAND_ID, cwd: repo });
  // A Claude Code transcript is not a Freehand transcript.
  const claude = path.join(dir, 'claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  assert.equal(await freehandTranscriptFile(claude), undefined);
  // None here: the message says where Freehand's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'freehand', none.repo), /No Freehand session found for app\..*~\/\.freehand\/sessions \(Freehand\).*FREEHAND_HOME \/ BATON_FREEHAND_DIR/);
});

test('the briefs for Freehand: name, format, mark, no to-do tool; what to do next (Freehand sets FREEHAND_SESSION in its bash shells)', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseFreehandSession(JSON.stringify(freehandStory(root)), root);
  // A Freehand brief has no plan (it keeps none); a plan from the sender is a plain list.
  const own = buildBrief(rec, { root, target: 'codex' });
  assert.equal(buildBrief(rec, { root, target: 'freehand' }).plan.length, 0);
  const fromClaude = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'freehand' });
  const md = formatBrief(fromClaude, 'freehand', { from: 'ana/claude-code@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a Claude Code session, for Freehand\n/);
  assert.match(md, /the user and this repository's own AGENTS\.md files come first\. Delete this file once the work is picked up/);
  assert.match(md, /## Plan\n\nFreehand keeps no to-do list; the steps the previous agent had in mind:/);
  noLeaks(md);
  for (const [name, format] of [['freehand', 'freehand'], ['FreeHand', 'freehand'], ['freehand-cli', 'freehand'], ['kimi', 'kimi'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('freehand', {}) ?? '', /^Next: start a new Freehand session \(freehand\) in this repository, in a folder you trust \(Freehand loads project AGENTS\.md files only there; a session resumed with -c or --resume keeps the first message it began with\): when the line above says AGENTS\.md, the new session has the brief with its AGENTS\.md files\. Otherwise tell Freehand "read \.baton\/handoff\.md" in your first message\./);
  assert.match(briefNextStep('freehand', { FREEHAND_SESSION: '/home/ana/.freehand/sessions/x' }) ?? '', /^The brief is in Freehand's context files now \(AGENTS\.md, or the file named above\)/);
  assert.equal(callingAgent({ FREEHAND_SESSION: '/home/ana/.freehand/sessions/x' }), 'freehand');
  assert.equal(callingAgent({ FREEHAND_HOME: '/f' }), undefined);
  assert.equal(buildBrief(rec, { root, target: 'freehand' }).agent, 'freehand');
  assert.equal(own.agent, 'freehand');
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

test('the brief where Freehand reads it: AGENTS.md when the repository has no instruction file of its own, kept out of git; .baton/handoff.md beside the repository\'s own AGENTS.md or CLAUDE.md; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const agents = (repo: string) => path.join(repo, ...FREEHAND_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...FREEHAND_FALLBACK.split('/'));
  assert.deepEqual([FREEHAND_CONTEXT, FREEHAND_FALLBACK], ['AGENTS.md', '.baton/handoff.md']);
  // A temp Freehand home with no config.json of its own (Freehand's default instruction_fallbacks: CLAUDE.md).
  const env: NodeJS.ProcessEnv = { HOME: path.join(dir, 'ctx-home'), USERPROFILE: path.join(dir, 'ctx-home') };

  // Nothing of Freehand's: AGENTS.md is made, rewritten by a second resume, never committed by git.
  const a = gitRepo('fh-a');
  const first = await writeFreehandContext(a, text, env);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [agents(a), 'agents', true, []]);
  await writeFreehandContext(a, text.replace('# Handoff', '# Handoff 2'), env);
  assert.match(await readFile(agents(a), 'utf8'), /# Handoff 2/);
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The repository's own AGENTS.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('fh-b');
  await writeFile(agents(b), '# Ours\n');
  commit(b, 'AGENTS.md');
  const r = await writeFreehandContext(b, text, env);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', ['AGENTS.md']]);
  assert.equal(await readFile(agents(b), 'utf8'), '# Ours\n');
  assert.equal(status(b), '', 'the brief is not a change git sees');

  // The repository's own CLAUDE.md (Freehand's default fallback): writing AGENTS.md would hide it, so .baton/handoff.md.
  const c = gitRepo('fh-c');
  await writeFile(path.join(c, 'CLAUDE.md'), '# Our Claude rules\n');
  const rc = await writeFreehandContext(c, text, env);
  assert.deepEqual([rc.file, rc.via, rc.beside], [fallback(c), 'file', ['CLAUDE.md']]);
  assert.equal(await readFile(path.join(c, 'CLAUDE.md'), 'utf8'), '# Our Claude rules\n');

  // A brief Baton wrote before (HANDOFF_MARK) is Baton's: AGENTS.md is rewritten.
  const d = gitRepo('fh-d');
  await writeFile(agents(d), `${HANDOFF_MARK}\n# An older brief\n`);
  const rd = await writeFreehandContext(d, text, env);
  assert.deepEqual([rd.file, rd.via, rd.beside], [agents(d), 'agents', []]);
  assert.match(await readFile(agents(d), 'utf8'), /# Handoff/);

  // Freehand's instruction_fallbacks setting names other files: GUIDE.md there keeps AGENTS.md from being written;
  // CLAUDE.md is then not one Freehand reads, so AGENTS.md is fine beside it.
  const fh = path.join(dir, 'ctx-home-2');
  await mkdir(fh, { recursive: true });
  await writeFile(path.join(fh, 'config.json'), JSON.stringify({ instruction_fallbacks: ['GUIDE.md'] }));
  const env2: NodeJS.ProcessEnv = { HOME: path.dirname(fh), USERPROFILE: path.dirname(fh), FREEHAND_HOME: fh };
  const f = gitRepo('fh-f');
  await writeFile(path.join(f, 'GUIDE.md'), '# Our guide\n');
  const rf = await writeFreehandContext(f, text, env2);
  assert.deepEqual([rf.file, rf.via, rf.beside], [fallback(f), 'file', ['GUIDE.md']]);
  const f2 = gitRepo('fh-f2');
  await writeFile(path.join(f2, 'CLAUDE.md'), '# Not a Freehand fallback here\n');
  assert.equal((await writeFreehandContext(f2, text, env2)).via, 'agents');

  // A tracked AGENTS.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('fh-t');
  await writeFile(agents(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, 'AGENTS.md');
  assert.equal((await writeFreehandContext(t, text, env)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeFreehandContext(t, text, env), /has a AGENTS\.md \(or a fallback instruction file\) that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where Freehand starts its walk.
  const g = gitRepo('fh-g');
  await mkdir(path.join(g, 'src'), { recursive: true });
  assert.equal((await writeFreehandContext(path.join(g, 'src'), text, env)).file, agents(g));
});
