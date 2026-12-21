import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { CLINE_RULES, CLINE_RULES_FALLBACK, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent } from '../src/brief.js';
import { briefNextStep, writeClineRules } from '../src/handoff.js';
import { clineStores, focusChain, parseClineSession } from '../src/cline-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { CLINE_BASE, CLINE_TASK_ID, clineApi, clineUi, writeClineTask } from './cline-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Cline tasks in a brief, and the brief written where Cline reads its rules: a task's
 * `api_conversation_history.json` and `ui_messages.json` (pre-4.x layout), the plan from Cline's focus
 * chain (`task_progress`), commands with the exit codes Cline writes at the head of a result, finding a
 * folder's tasks under BATON_CLINE_DIR, and the `.clinerules/` rules file written beside a repository's
 * own rules, never over them. Every Cline path here is under a temp folder.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-cline-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Cline folder is `<home>/cline` (BATON_CLINE_DIR), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; cline: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
    BATON_CLINE_DIR: path.join(h, 'cline'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
  };
  return { env, cline: path.join(h, 'cline'), repo };
}

function assertStory(rec: SessionRecord, repo: string, ui = true): void {
  assert.equal(rec.agent, 'cline');
  assert.equal(rec.id, CLINE_TASK_ID);
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ui ? ['Make the port configurable with PORT and keep the tests green.', 'Also read PORT from the environment.'] : ['Make the port configurable with PORT and keep the tests green.']);
  // The UI's last focus chain, which holds what changed after the model's last task_progress; else the last one a tool call that ran carried.
  assert.deepEqual(
    rec.plan,
    ui
      ? [
          { step: 'Read PORT in src/server.js', status: 'completed' },
          { step: 'Update the server tests', status: 'completed' },
          { step: 'Document PORT in the README', status: 'pending' },
        ]
      : [
          { step: 'Read PORT in src/server.js', status: 'completed' },
          { step: 'Update the server tests', status: 'pending' },
          { step: 'Document PORT in the README', status: 'pending' },
        ],
  );
  assert.equal(rec.planTool, 'the Cline focus chain');
  // Edits that succeeded: the denied README edit and the failed one are not changes; the UI calls config.js new.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/server.js', 'edited'],
      ['src/config.js', ui ? 'created' : 'edited'],
      ['docs/port.md', 'created'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false },
    { command: 'npm run e2e', failed: false, unrecorded: true }, // `Command executed.`: no exit code
    { command: 'node src/server.js', failed: false, unrecorded: true }, // still running in the terminal
    // `rm -rf dist` was refused: it never ran
    { command: 'sleep 30', failed: true }, // killed by a signal: no exit code
    { command: 'npm run build', failed: false, unrecorded: true }, // the task stopped while it ran: no result
  ]);
  // The question the interrupted run never answered was left behind by the agent going on; the answered one is closed.
  assert.deepEqual(rec.questions, ['Should the README mention PORT as well?']);
  assert.equal(rec.toolCalls, 16);
}

test('a Cline task: prompts, the focus chain, edits, every way a command ends, open questions; reasoning, file bodies and outputs never read', async () => {
  const { env, cline, repo } = await home('story');
  const file = await writeClineTask(cline, CLINE_TASK_ID, clineApi(repo), clineUi());
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['cline', CLINE_TASK_ID, file, repo]]);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo);
  assert.equal(rec.start, CLINE_BASE);
  assert.equal(rec.end, CLINE_BASE + 9 * 60_000);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  for (const format of ['codex', 'cline'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/cline@m1' }));
  // Without the UI file: no times, the task from the API file, the plan from the last tool call that ran, no "new file" mark.
  const bare = parseClineSession(JSON.stringify(clineApi(repo)), repo);
  bare.id = CLINE_TASK_ID;
  assertStory(bare, repo, false);
  assert.equal(bare.end, undefined);
  // In memory, through parseSession: the API file's text.
  assert.equal(parseSession('cline', JSON.stringify(clineApi(repo)), repo).commands.length, 6);
});

test('the older XML prompt: calls in the assistant\'s text, results headed [tool ...] Result:, a last attempt_completion nobody replied to', () => {
  const cwd = path.join(dir, 'xml');
  const api = [
    { role: 'user', content: [{ type: 'text', text: `<task>\nFix the parser\n</task>` }, { type: 'text', text: `<environment_details>\n# Current Working Directory (${cwd}) Files\na.ts\n</environment_details>` }] },
    { role: 'assistant', content: 'LEAK-REASONING\n\n<write_to_file>\n<path>src/a.ts</path>\n<content>\nLEAK-FILE-BODY </content> stays\n</content>\n<task_progress>\n- [x] Write a.ts\n- [ ] Run the tests\n</task_progress>\n</write_to_file>' },
    { role: 'user', content: [{ type: 'text', text: "[write_to_file for 'src/a.ts'] Result:\nThe content was successfully saved to src/a.ts." }, { type: 'text', text: '<environment_details>\nLEAK-REMINDER\n</environment_details>' }] },
    { role: 'assistant', content: '<execute_command>\n<command>npm test</command>\n<requires_approval>false</requires_approval>\n</execute_command>' },
    { role: 'user', content: [{ type: 'text', text: "[execute_command for 'npm test'] Result:\nCommand failed with exit code 2.\nOutput:\nLEAK-TOOL-OUTPUT" }] },
    { role: 'assistant', content: '<attempt_completion>\n<result>\nThe parser is fixed. Do you want me to bump the version too?\n</result>\n</attempt_completion>' },
  ];
  const rec = parseClineSession(JSON.stringify(api));
  assert.equal(rec.cwd, cwd);
  assert.deepEqual(rec.prompts, ['Fix the parser']);
  assert.deepEqual([...rec.files], [[path.join(cwd, 'src', 'a.ts'), 'edited']]);
  assert.deepEqual(rec.plan, [
    { step: 'Write a.ts', status: 'completed' },
    { step: 'Run the tests', status: 'pending' },
  ]);
  assert.deepEqual(rec.commands, [{ command: 'npm test', failed: true, exit: 2 }]);
  assert.deepEqual(rec.questions, ['Do you want me to bump the version too?']);
  // The same completion with the person's reply is not open.
  api.push({ role: 'user', content: [{ type: 'text', text: '[attempt_completion] Result:\nThe user has provided feedback on the results.\n<feedback>\nYes please\n</feedback>' }] });
  const answered = parseClineSession(JSON.stringify(api));
  assert.deepEqual(answered.questions, []);
  assert.deepEqual(answered.prompts, ['Fix the parser', 'Yes please']);
  // A truncated or odd file is an empty record, not a failure.
  assert.deepEqual(parseClineSession('{not json').plan, []);
  assert.deepEqual(focusChain('- [X] a\n  -  [ ]  b\nnot an item\n* [x] c'), [
    { step: 'a', status: 'completed' },
    { step: 'b', status: 'pending' },
  ]);
});

test('finding Cline tasks under BATON_CLINE_DIR by the folder they record: the task history or the first message; newest first; by name, path or id', async () => {
  const { env, cline, repo } = await home('find');
  const elsewhere = path.join(dir, 'elsewhere');
  const inner = path.join(repo, 'pkg');
  // One task named in state/taskHistory.json (not even a first message holding the folder), one by its first message, one in another folder, one in a folder inside the repository.
  const named = await writeClineTask(cline, '1797760800000', [{ role: 'user', content: 'no environment details' }], clineUi(), { cwd: repo });
  const first = await writeClineTask(cline, '1797760900000', clineApi(repo), clineUi());
  await writeClineTask(cline, '1797761000000', clineApi(elsewhere), clineUi());
  const deep = await writeClineTask(cline, '1797761100000', clineApi(inner), undefined);
  const old = new Date('2026-12-19T00:00:00Z');
  await utimes(named, old, old);
  await utimes(path.join(path.dirname(named), 'ui_messages.json'), old, old);
  await utimes(deep, new Date('2026-12-19T12:00:00Z'), new Date('2026-12-19T12:00:00Z'));

  const sessions = await findSessions(repo, env);
  assert.deepEqual(
    sessions.map((s) => [s.agent, s.id]),
    [
      ['cline', '1797760900000'],
      ['cline', '1797761100000'],
      ['cline', '1797760800000'],
    ],
  );
  assert.equal(sessions[0]!.file, first);
  const picked = await pickSession(sessions, 'cline', repo);
  assert.equal(picked.id, '1797760900000');
  // By path: either file of a task, named by its folder; by an id prefix.
  const byApi = await pickSession(sessions, first, repo);
  assert.deepEqual([byApi.agent, byApi.id, byApi.cwd], ['cline', '1797760900000', repo]);
  const byUi = await pickSession(sessions, path.join(path.dirname(first), 'ui_messages.json'), repo);
  assert.deepEqual([byUi.agent, byUi.id], ['cline', '1797760900000']);
  assert.equal((await pickSession(sessions, '179776110', repo)).id, '1797761100000');
  // The task read by path is the whole task: its UI file too.
  assert.deepEqual((await readSession(byUi, env)).prompts.length, 2);

  // Where Cline keeps tasks: VS Code and its forks' globalStorage, and the standalone build's ~/.cline/data. BATON_CLINE_DIR replaces them all.
  const id = 'saoudrizwan.claude-dev';
  const at = (...p: string[]) => path.resolve(...p);
  assert.deepEqual(clineStores({ BATON_CLINE_DIR: cline }), [cline]);
  assert.deepEqual(clineStores({ HOME: '/h' }, 'darwin'), [
    ...['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'].map((p) => at('/h/Library/Application Support', p, 'User/globalStorage', id)),
    at('/h/.cline/data'),
  ]);
  assert.deepEqual(clineStores({ HOME: '/h', XDG_CONFIG_HOME: '/x', CLINE_DIR: '/c' }, 'linux').filter((s) => s !== at('/c/data')), ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'].map((p) => at('/x', p, 'User/globalStorage', id)));
  assert.ok(clineStores({ HOME: '/h', CLINE_DIR: '/c' }, 'linux').includes(at('/c/data')));
  assert.equal(clineStores({ HOME: '/h', APPDATA: '/a' }, 'win32')[0], at('/a/Code/User/globalStorage', id));

  const none = await findSessions(path.join(dir, 'nobody'), env);
  await assert.rejects(pickSession(none, 'cline', 'nobody'), /No Cline session found for nobody\. .*Cline task folders .*BATON_CLINE_DIR/);
  await assert.rejects(pickSession(none, path.join(dir, 'api_conversation_history.json'), 'nobody'), /Session file not found/);
  // A copy of the API file elsewhere is recognised by its shape.
  const copy = path.join(dir, 'copy-of-task', 'api_conversation_history.json');
  await mkdir(path.dirname(copy), { recursive: true });
  await writeFile(copy, JSON.stringify(clineApi(repo)));
  assert.equal((await pickSession(none, copy, repo)).agent, 'cline');
});

test('the brief for Cline: a rules file with the focus chain for task_progress; Cline\'s MCP client name is "Cline"', () => {
  const root = path.join(dir, 'fmt');
  const rec = parseClineSession(JSON.stringify(clineApi(root)), root, JSON.stringify(clineUi()));
  rec.id = CLINE_TASK_ID; // readSession names a task by its folder
  const brief = buildBrief(rec, { root, target: 'cline', prompts: true });
  assert.equal(brief.agent, 'cline');
  assert.equal(brief.plan_tool, 'the Cline focus chain');
  const md = formatBrief(brief, 'cline', { from: 'ana/cline@m1', note: 'Over to you.' });
  assert.match(md, new RegExp(`^${HANDOFF_MARK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n\n# Handoff from a Cline session, for Cline\n`));
  assert.match(md, /Picked up from ana\/cline@m1, Cline session `17977608`/);
  assert.match(md, /the user and this repository's own rules come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nCline's own to-do list \(its focus chain\)\. Put it in the `task_progress` parameter of your next tool call[^\n]*:\n\n- \[x\] Read PORT in src\/server\.js\n- \[x\] Update the server tests\n- \[ \] Document PORT in the README\n/);
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Cline/);
  assert.equal(md.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  noLeaks(md);
  // Another agent's session handed to Cline has the same shape.
  const other = formatBrief(buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'cline' }), 'cline', { from: 'ana/claude-code@m1' });
  assert.match(other, /# Handoff from a Claude Code session, for Cline\n/);
  for (const name of ['cline', 'Cline', 'cline-cli']) {
    assert.equal(formatFor(name), 'cline', name);
    assert.ok(knownAgent(name), name);
  }
  assert.equal(formatFor('claude-code'), 'claude-code');
  assert.match(briefNextStep('cline', {}) ?? '', /^Next: open this folder in Cline /);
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

test('the brief where Cline reads it: .clinerules/baton-handoff.md, or in Cursor\'s rules folder when .clinerules is a file; kept out of git; never over the repository\'s own rules', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string, name = CLINE_RULES) => path.join(repo, ...name.split('/'));
  // A repository with no rules of its own: a .clinerules folder is made for the brief.
  const a = gitRepo('cl-a');
  const first = await writeClineRules(a, text);
  assert.deepEqual([first.file, first.excluded, first.fallback, first.beside], [target(a), true, false, []]);
  await writeClineRules(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, CLINE_RULES), 1);
  assert.equal(status(a), '');

  // The repository's own .clinerules folder, .cursorrules and AGENTS.md: untouched, read together.
  const b = gitRepo('cl-b');
  await mkdir(path.join(b, '.clinerules'), { recursive: true });
  await writeFile(path.join(b, '.clinerules', '01-style.md'), '# Tabs\n');
  await writeFile(path.join(b, '.cursorrules'), 'Use tabs.\n');
  await writeFile(path.join(b, 'AGENTS.md'), '# Agents\n');
  commit(b, '.clinerules', '.cursorrules', 'AGENTS.md');
  const second = await writeClineRules(b, text);
  assert.deepEqual([second.file, second.fallback, second.beside], [target(b), false, ['.clinerules/', '.cursorrules', 'AGENTS.md']]);
  assert.equal(await readFile(path.join(b, '.clinerules', '01-style.md'), 'utf8'), '# Tabs\n');
  assert.equal(status(b), '', 'the brief is not a change git sees');

  // A brief Baton wrote into AGENTS.md for another agent is not the repository's own rule.
  const d = gitRepo('cl-d');
  await writeFile(path.join(d, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual((await writeClineRules(d, text)).beside, []);

  // .clinerules is a file the repository owns: it cannot also be a folder, so the brief goes where Cline reads it too, and the file is not touched.
  const c = gitRepo('cl-c');
  await writeFile(path.join(c, '.clinerules'), 'Always be terse.\n');
  commit(c, '.clinerules');
  const third = await writeClineRules(c, text);
  assert.deepEqual([third.file, third.fallback, third.excluded, third.beside], [target(c, CLINE_RULES_FALLBACK), true, true, ['.clinerules']]);
  assert.equal(await readFile(path.join(c, '.clinerules'), 'utf8'), 'Always be terse.\n');
  assert.equal(await excluded(c, CLINE_RULES_FALLBACK), 1);
  assert.equal(status(c), '');
  // The fallback file has no frontmatter: a Cursor chat does not apply it on its own.
  assert.ok(!(await readFile(target(c, CLINE_RULES_FALLBACK), 'utf8')).startsWith('---'));

  // A tracked file of the chosen name, or one Baton did not write: left alone.
  const e = gitRepo('cl-e');
  await mkdir(path.dirname(target(e)), { recursive: true });
  await writeFile(target(e), '# Theirs\n');
  await assert.rejects(writeClineRules(e, text), /Baton did not write it; Baton does not overwrite it/);
  commit(e, CLINE_RULES);
  await assert.rejects(writeClineRules(e, text), /is tracked by git in this repository; Baton does not overwrite it/);
  assert.equal(await readFile(target(e), 'utf8'), '# Theirs\n');
});
