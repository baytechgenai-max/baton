import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, OMP_CONTEXT, OMP_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, writeOmpContext } from '../src/handoff.js';
import { ompAgentDir, ompConfigRoot, ompProfile, ompSessionsDir, parseOmpSession, askQuestions } from '../src/omp-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { OMP_FORK_ID, OMP_ID, assistant, at, eid, entry, header, ompFolder, ompForkStory, ompStory, titleSlot, toolCall, toolResult, user, writeOmpSession } from './omp-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * oh-my-pi (`omp`) sessions in a brief, and the brief written where oh-my-pi reads project context: prompts (a steer
 * typed while it worked counts; its synthetic continuations and developer messages do not), the `todo` list as the
 * plan, edits from `edit` / `write` (created or edited by the result's `op`; failed and rejected ones left out), every
 * way a `bash` call ends, asks left open, the active branch only (abandoned branches and copied fork turns left out);
 * finding a folder's sessions by the header's `cwd`; the brief in `.omp/AGENTS.md`, kept out of git, never over a file
 * of the person's own. Every path is under a temp folder; no real oh-my-pi folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-omp-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; oh-my-pi's agent folder is `<home>/.omp/agent` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    BATON_QWEN_DIR: path.join(h, 'qwen'),
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    KIMI_SHARE_DIR: path.join(h, 'kimi'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, h, repo };
}

function lines(entries: Record<string, unknown>[], cwd: string, extra: Record<string, unknown> = {}, id = OMP_ID): string {
  return [titleSlot('Trim the greeting'), JSON.stringify(header(cwd, id, extra)), ...entries.map((e) => JSON.stringify(e))].join('\n') + '\n';
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'omp');
  assert.equal(rec.cwd, repo);
  // The prompts, a steer typed while it worked; the synthetic continuation and the developer message are not the person's.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.']);
  // The todo list's phases, flattened; abandoned steps left out.
  assert.deepEqual(rec.plan, [
    { step: 'read greet.js', status: 'completed' },
    { step: 'trim GREETING', status: 'in_progress' },
    { step: 'run the tests', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'todo');
  // Applied edits only: created by the result's op; failed and rejected ones changed nothing.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'created'], ['lib/util.js', 'edited'], ['notes.md', 'edited']],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false },
    { command: 'npm run lint', failed: true, exit: 1 },
    { command: 'make test', failed: true, exit: 2 },
    { command: 'sleep 999', failed: true }, // timed out: fails, no code
    { command: 'npm run serve', failed: false, unrecorded: true }, // backgrounded
    { command: 'node slow.js', failed: false, unrecorded: true }, // no result
    { command: 'git status', failed: false }, // the person's own `!` command
    { command: 'false', failed: true, exit: 1 },
  ]);
  assert.deepEqual(rec.questions, ['Which node version (and & why)?', 'Which tests should I run?', 'Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 15);
  assert.equal(rec.start, Date.parse(at(0)));
}

test('an oh-my-pi session: prompts, the todo list, edits, every way a bash call ends, asks left open; reasoning, outputs and file bodies never read', async () => {
  const { env, repo } = await home('read');
  const agentDir = path.join(env.HOME!, '.omp', 'agent');
  const file2 = await writeOmpSession(agentDir, repo, OMP_ID, ompStory(repo));
  // Parsed in memory: the file's text alone.
  const text = lines(ompStory(repo), repo);
  assertStory(parseSession('omp', text, repo), repo);
  // From disk: found by the header's `cwd` under the bucket folder.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['omp', OMP_ID, file2, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, OMP_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'yuki/omp@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a oh-my-pi session/);
  assert.match(md, /- `npm run lint` \(exit 1\)/);
  assert.match(md, /- `make test` \(exit 2\)/);
  assert.match(md, /outcome not recorded by oh-my-pi[\s\S]*- `npm run serve`/);
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'omp');
});

test('only the active branch is read: entries left on an abandoned branch are not this session\'s work; a /clear boundary starts the live transcript', () => {
  const root = path.join(dir, 'branch', 'app');
  const a = eid();
  const b = eid();
  const c = eid();
  const cResult = eid();
  const entries = [
    entry(a, null, at(0), user('First prompt.')),
    // A branch taken at `a`: an edit there, then back to the main line.
    entry(b, a, at(0, 1), assistant(toolCall('x1', 'write', { path: path.join(root, 'abandoned.js'), content: 'LEAK-FILE-BODY' }))),
    entry(eid(), b, at(0, 2), toolResult('x1', 'write', 'ok', { details: { resolvedPath: path.join(root, 'abandoned.js') } })),
    entry(c, a, at(1), assistant(toolCall('x2', 'write', { path: path.join(root, 'kept.js'), content: 'LEAK-FILE-BODY' }))),
    entry(cResult, c, at(1, 1), toolResult('x2', 'write', 'ok', { details: { resolvedPath: path.join(root, 'kept.js') } })),
  ];
  const rec = parseOmpSession(lines(entries, root), root);
  assert.deepEqual([...rec.files].map(([f, c2]) => [rel(root, f), c2]), [['kept.js', 'edited']]);
  assert.equal(rec.toolCalls, 1);

  // The last entry names an earlier entry as the active leaf (a late usage marker, `activeLeafId`): that entry's branch is it.
  const late = { type: 'message', id: eid(), parentId: null, activeLeafId: cResult, timestamp: at(9), message: { role: 'model_usage' } };
  const lateRec = parseOmpSession(lines([...entries, late], root), root);
  assert.deepEqual([...lateRec.files].map(([f]) => rel(root, f)), ['kept.js']);

  // A `/clear` (reset_boundary) on the branch: what came before is not the live transcript.
  const d = eid();
  const cleared = [
    entry(a, null, at(0), user('Before the clear.')),
    entry(d, a, at(0, 1), assistant(toolCall('x3', 'write', { path: path.join(root, 'before.js'), content: 'LEAK-FILE-BODY' }))),
    entry(eid(), d, at(0, 2), toolResult('x3', 'write', 'ok', { details: { resolvedPath: path.join(root, 'before.js') } })),
    { type: 'reset_boundary', id: eid(), parentId: d, timestamp: at(2) },
  ];
  const e = eid();
  cleared.push(entry(e, (cleared[3] as Record<string, unknown>).id as string, at(3), user('After the clear.')));
  const r2 = parseOmpSession(lines(cleared, root), root);
  assert.deepEqual(r2.prompts, ['After the clear.']);
  assert.equal(r2.files.size, 0);
});

test('forks: an automatic fork (rewind) reads only the turns after forkedAt; a /fork copy leaves out the turns whose ids the parent file beside it holds', async () => {
  const root = path.join(dir, 'fork', 'app');
  const { entries, forkedAt } = ompForkStory(root);
  const rec = parseOmpSession(lines(entries, root, { parentSession: OMP_ID, forkTrigger: 'rewind', forkedAt }), root);
  assert.deepEqual(rec.prompts, ['Now update the docs.']);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(root, f), c]), [['docs.md', 'edited']]);
  assert.equal(rec.toolCalls, 1);

  // Without the fork fields: every turn on the branch counts.
  const plain = parseOmpSession(lines(entries, root), root);
  assert.deepEqual(plain.prompts, ['Old prompt that was rewound away.', 'Now update the docs.']);
  assert.deepEqual([...plain.files].map(([f]) => rel(root, f)), ['copied.js', 'docs.md']);

  // A `/fork` copy: the parent's entries keep their ids; the parent file is beside it.
  const { env, repo } = await home('fork-read');
  const agentDir = path.join(env.HOME!, '.omp', 'agent');
  const a = eid();
  const b = eid();
  const parentEntries = [
    entry(a, null, at(0), user('Old prompt in the parent.')),
    entry(b, a, at(0, 1), assistant(toolCall('p1', 'write', { path: path.join(repo, 'parent.js'), content: 'LEAK-FILE-BODY' }))),
    entry(eid(), b, at(0, 2), toolResult('p1', 'write', 'ok', { details: { resolvedPath: path.join(repo, 'parent.js') } })),
  ];
  await writeOmpSession(agentDir, repo, OMP_ID, parentEntries);
  const n1 = eid();
  const n2 = eid();
  const forkEntries = [
    ...parentEntries,
    entry(n1, b, at(5), user('New work in the fork.')),
    entry(n2, n1, at(5, 1), assistant(toolCall('f1', 'write', { path: path.join(repo, 'fork.js'), content: 'LEAK-FILE-BODY' }))),
    entry(eid(), n2, at(5, 2), toolResult('f1', 'write', 'ok', { details: { resolvedPath: path.join(repo, 'fork.js') } })),
  ];
  const forkFile = await writeOmpSession(agentDir, repo, OMP_FORK_ID, forkEntries, { headerExtra: { parentSession: OMP_ID, forkTrigger: 'fork' } });
  const f = await readSession({ agent: 'omp', id: OMP_FORK_ID, file: forkFile, modified: 1, cwd: repo }, env);
  assert.deepEqual(f.prompts, ['New work in the fork.']);
  assert.deepEqual([...f.files].map(([x, c]) => [rel(repo, x), c]), [['fork.js', 'edited']]);
  assert.equal(f.toolCalls, 1);
});

test('where oh-my-pi keeps its sessions: ~/<PI_CONFIG_DIR or .omp>/agent, PI_CODING_AGENT_DIR, named profiles (OMP_PROFILE / PI_PROFILE), XDG data folder; BATON_OMP_DIR replaces the agent folder', async () => {
  // Worked out apart from the code: path.posix / path.win32 expectations.
  assert.equal(ompConfigRoot({ HOME: '/h' }, 'linux'), '/h/.omp');
  assert.equal(ompConfigRoot({ HOME: '/h', PI_CONFIG_DIR: '.omp-alt' }, 'darwin'), '/h/.omp-alt');
  assert.equal(ompConfigRoot({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), 'C:\\Users\\a\\.omp');
  assert.equal(ompProfile({ OMP_PROFILE: 'work', PI_PROFILE: 'old' }), 'work');
  assert.equal(ompProfile({ OMP_PROFILE: '', PI_PROFILE: 'old' }), undefined, 'an explicitly empty OMP_PROFILE selects the default profile');
  assert.equal(ompProfile({ PI_PROFILE: 'old' }), 'old');
  assert.equal(ompProfile({ OMP_PROFILE: 'default' }), undefined);
  assert.equal(ompProfile({ OMP_PROFILE: 'Bad Name' }), undefined);

  assert.equal(ompAgentDir({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.omp', 'agent'));
  assert.equal(ompAgentDir({ HOME: '/h', PI_CODING_AGENT_DIR: '/custom/agent' }, 'linux'), path.posix.join('/custom', 'agent'));
  assert.equal(ompAgentDir({ HOME: '/h', PI_CONFIG_DIR: '.pi', PI_CODING_AGENT_DIR: '/custom' }, 'linux'), path.posix.join('/custom'));
  assert.equal(ompAgentDir({ HOME: '/h', OMP_PROFILE: 'work', PI_CODING_AGENT_DIR: '/custom' }, 'linux'), path.posix.join('/h', '.omp', 'profiles', 'work', 'agent'), 'a profile wins over PI_CODING_AGENT_DIR');
  assert.equal(ompAgentDir({ HOME: '/h', PI_PROFILE: 'work' }, 'linux'), path.posix.join('/h', '.omp', 'profiles', 'work', 'agent'));
  assert.equal(ompAgentDir({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), path.win32.join('C:\\Users\\a', '.omp', 'agent'));
  assert.equal(ompAgentDir({ HOME: '/h', PI_CONFIG_DIR: '.omp-alt', OMP_PROFILE: 'p' }, 'darwin'), path.posix.join('/h', '.omp-alt', 'profiles', 'p', 'agent'));
  assert.equal(ompAgentDir({ HOME: '/h', BATON_OMP_DIR: '/b' }, 'linux'), '/b');

  // Sessions: <agent dir>/sessions; on Linux and macOS the default profile with $XDG_DATA_HOME/omp present uses XDG.
  // `h` and `env.XDG_DATA_HOME` are this host's temp folders, so the expectations for linux / darwin are joined the
  // way those platforms do (a Windows temp path gets forward slashes there).
  const { env, h, repo } = await home('where');
  assert.equal(ompSessionsDir(env, 'linux'), path.posix.join(h, '.omp', 'agent', 'sessions'));
  assert.equal(ompSessionsDir({ HOME: '/h', PI_CONFIG_DIR: '.omp-alt' }, 'darwin'), path.posix.join('/h', '.omp-alt', 'agent', 'sessions'));
  assert.equal(ompSessionsDir({ HOME: '/h', OMP_PROFILE: 'work' }, 'linux'), path.posix.join('/h', '.omp', 'profiles', 'work', 'agent', 'sessions'));
  assert.equal(ompSessionsDir({ HOME: '/h', PI_CODING_AGENT_DIR: '/c' }, 'linux'), path.posix.join('/c', 'sessions'));
  assert.equal(ompSessionsDir({ HOME: '/h', BATON_OMP_DIR: '/b' }, 'linux'), path.posix.join('/b', 'sessions'));
  assert.equal(ompSessionsDir({ USERPROFILE: 'C:\\u', PI_CONFIG_DIR: '.omp' }, 'win32'), path.win32.join('C:\\u', '.omp', 'agent', 'sessions'));
  // $XDG_DATA_HOME/omp exists (after `omp config init-xdg`): sessions there, but not for a profile or an override.
  await mkdir(path.join(env.XDG_DATA_HOME!, 'omp'), { recursive: true });
  assert.equal(ompSessionsDir(env, 'linux'), path.posix.join(env.XDG_DATA_HOME!, 'omp', 'sessions'));
  assert.equal(ompSessionsDir(env, 'darwin'), path.posix.join(env.XDG_DATA_HOME!, 'omp', 'sessions'));
  assert.equal(ompSessionsDir(env, 'win32'), path.win32.join(h, '.omp', 'agent', 'sessions'));
  assert.equal(ompSessionsDir({ ...env, OMP_PROFILE: 'work' }, 'linux'), path.posix.join(h, '.omp', 'profiles', 'work', 'agent', 'sessions'));
  assert.equal(ompSessionsDir({ ...env, PI_CODING_AGENT_DIR: '/c' }, 'linux'), path.posix.join('/c', 'sessions'));
  assert.equal(ompSessionsDir({ ...env, BATON_OMP_DIR: '/b' }, 'linux'), path.posix.join('/b', 'sessions'));
  void repo;
});

test('finding oh-my-pi sessions: by the header\'s cwd inside the checkout; other folders, empty buckets and sub-agent transcripts left out; by name, id, prefix or file; Claude Code files stay Claude Code\'s', async () => {
  const { env, h, repo } = await home('find');
  const agentDir = path.join(h, '.omp', 'agent');
  const main = await writeOmpSession(agentDir, repo, OMP_ID, ompStory(repo));
  const inner = path.join(repo, 'pkg');
  await mkdir(inner, { recursive: true });
  const innerId = '019c625c-1111-4000-8000-0000000000aa';
  const innerFile = await writeOmpSession(agentDir, inner, innerId, ompForkStory(inner).entries);
  // Another folder's session under the same bucket name, a nested sub-agent transcript, and a bucket that is a file.
  await writeOmpSession(agentDir, path.join(h, 'elsewhere'), '019c625b-b900-7000-8000-0000000000bb', ompStory(path.join(h, 'elsewhere')));
  const nestedDir = path.join(agentDir, 'sessions', ompFolder(repo), '2026-12-20T10-00-00-000Z_019c625b-b900-7000-8000-000000000001');
  await mkdir(nestedDir, { recursive: true });
  await writeFile(path.join(nestedDir, 'sub.jsonl'), lines([entry(eid(), null, at(0), user('sub-agent prompt'))], repo));
  await writeFile(path.join(agentDir, 'sessions', 'stray.jsonl'), '');
  const found = await findSessions(repo, env);
  assert.deepEqual(
    found.filter((s) => s.agent === 'omp').map((s) => [s.id, s.file, s.cwd]).sort(),
    [[OMP_ID, main, repo], [innerId, innerFile, inner]].sort(),
  );
  assert.equal((await pickSession(found, innerId.slice(0, 8), repo)).file, innerFile);
  assert.ok(['omp', 'omp'].includes((await pickSession(found, 'omp', repo)).agent));
  // A file named on the command line: its header names id and folder.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['omp', OMP_ID, repo]);
  // A Claude Code transcript is not oh-my-pi's.
  const claude = path.join(dir, 'omp-claude.jsonl');
  await writeFile(claude, claudeSession(repo));
  assert.equal((await pickSession([], claude, repo)).agent, 'claude-code');
  // None here: the message says where oh-my-pi's are read from.
  const none = await home('find-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'omp', none.repo), /No oh-my-pi session found for app\..*~\/\.omp\/agent\/sessions \(oh-my-pi\).*PI_CONFIG_DIR \/ PI_CODING_AGENT_DIR \/ OMP_PROFILE \/ PI_PROFILE \/ BATON_OMP_DIR/);
});

test('the briefs for oh-my-pi: name, format, mark, the plan for its todo tool; how the questions are read from a form', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseOmpSession(lines(ompStory(root), root), root);
  const brief = buildBrief(rec, { root, target: 'omp', prompts: true });
  const md = formatBrief(brief, 'omp', { from: 'yuki/omp@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a oh-my-pi session, for oh-my-pi\n/);
  assert.match(md, /Picked up from yuki\/omp@m1, oh-my-pi session `019c625b`/);
  assert.match(md, /the user and this repository's own AGENTS\.md files \(and \.omp\/AGENTS\.md\) and config come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with the todo tool \(op "init" with the list, then "start" and "done"\) and keep working from the one in progress:\n\n- \[x\] read greet\.js\n- \[ \] trim GREETING \(in progress\)/);
  noLeaks(md);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'omp' });
  assert.match(formatBrief(other, 'omp', { from: 'kim/claude-code@m1' }), /# Handoff from a Claude Code session, for oh-my-pi\n/);
  for (const [name, format] of [['omp', 'omp'], ['oh-my-pi', 'omp'], ['oh_my_pi', 'omp'], ['omp-cli', 'omp'], ['kimi', 'kimi'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('omp', {}) ?? '', /^Next: start an oh-my-pi session \(omp\) at the top of this repository: when the line above says \.omp\/AGENTS\.md.*"read \.baton\/handoff\.md"/);
  assert.deepEqual(askQuestions({ html: '<form><fieldset><legend>A &amp; B</legend><input name="a"></fieldset><fieldset><legend>  </legend></fieldset></form>' }), ['A & B']);
  assert.deepEqual(askQuestions({ questions: [{ question: 'Legacy?' }] }), ['Legacy?']);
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

test('the brief where oh-my-pi reads it: .omp/AGENTS.md beside the repository\'s AGENTS.md, kept out of git; .baton/handoff.md beside the person\'s own; never over a file of theirs', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const local = (repo: string) => path.join(repo, ...OMP_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...OMP_FALLBACK.split('/'));
  assert.deepEqual([OMP_CONTEXT, OMP_FALLBACK], ['.omp/AGENTS.md', '.baton/handoff.md']);

  // Nothing of oh-my-pi's: made with its folder, rewritten by a second resume, never committed; AGENTS.md read too.
  const a = gitRepo('oc-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  commit(a, 'AGENTS.md');
  const first = await writeOmpContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded, first.beside], [local(a), 'agents', true, ['AGENTS.md']]);
  await writeOmpContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(local(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .omp/AGENTS.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('oc-b');
  await mkdir(path.join(b, '.omp'), { recursive: true });
  await writeFile(local(b), '# Mine\n');
  const r = await writeOmpContext(b, text);
  assert.deepEqual([r.file, r.via, r.beside], [fallback(b), 'file', []]);
  assert.equal(await readFile(local(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as .omp/AGENTS.md): left alone too.
  const c = gitRepo('oc-c');
  await mkdir(path.join(c, '.omp'), { recursive: true });
  await writeFile(path.join(c, '.omp', 'agents.md'), '# Mine, lower case\n');
  assert.equal((await writeOmpContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.omp', 'agents.md'), 'utf8'), '# Mine, lower case\n');

  // A brief Baton wrote for another agent is not the repository's own AGENTS.md; agents.md counts when AGENTS.md is not there.
  const d = gitRepo('oc-d');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenAI\n`);
  assert.deepEqual((await writeOmpContext(d, text)).beside, []);
  const d2 = gitRepo('oc-d2');
  await writeFile(path.join(d2, 'agents.md'), '# ours, lower case\n');
  const lower = await writeOmpContext(d2, text);
  assert.deepEqual([lower.via, lower.beside], ['agents', ['agents.md']]);

  // A tracked .omp/AGENTS.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('oc-t');
  await mkdir(path.join(t, '.omp'), { recursive: true });
  await writeFile(local(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, OMP_CONTEXT);
  assert.equal((await writeOmpContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeOmpContext(t, text), /has a \.omp\/AGENTS\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top.
  const f = gitRepo('oc-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeOmpContext(path.join(f, 'src'), text)).file, local(f));
});
