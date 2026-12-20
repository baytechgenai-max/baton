import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { COPILOT_INSTRUCTIONS, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeCopilotInstructions } from '../src/handoff.js';
import { copilotHomes, todoChecklist } from '../src/copilot-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { sqliteReader } from '../src/sqlite-read.js';
import { COPILOT_ID, copilotOldStory, copilotStory, copilotTodosSql, writeCopilotSession } from './copilot-fixtures.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * GitHub Copilot CLI sessions in a brief, and the brief written where Copilot CLI reads custom
 * instructions: the event log of 1.0 (`session-state/<id>/events.jsonl` and `workspace.yaml`) and the
 * one-file log of 0.0.3xx, the plan from `update_todo` or plan mode's `todos` table, commands with
 * the exit codes Copilot CLI records, finding a folder's sessions under COPILOT_HOME, and the
 * `.github/instructions` file written beside a repository's own instructions, never over them.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);
const noWriter = sqliteWriter() ? false : 'neither node:sqlite (Node 22.13+) nor the sqlite3 command is here to write the fixture database';

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-copilot-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Copilot CLI folder is `<home>/copilot` (COPILOT_HOME), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; copilot: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = { HOME: h, COPILOT_HOME: path.join(h, 'copilot'), XDG_DATA_HOME: path.join(h, 'data'), CLAUDE_CONFIG_DIR: path.join(h, 'claude'), CODEX_HOME: path.join(h, 'codex'), BATON_CURSOR_DIR: path.join(h, 'cursor'), GEMINI_CLI_HOME: h };
  return { env, copilot: path.join(h, 'copilot'), repo };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'copilot');
  assert.equal(rec.id, COPILOT_ID);
  assert.equal(rec.cwd, repo);
  // A slash command and a skill's message are not prompts.
  assert.deepEqual(rec.prompts, ['Make the port configurable with PORT and keep the tests green.', 'Also read PORT from the environment.']);
  assert.deepEqual(rec.plan, [
    { step: 'Read PORT in src/server.js', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document PORT in the README', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'update_todo');
  // Edits that succeeded (a failed edit and the sub-agent's are not the session's), the patch's new file.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/server.js', 'edited'],
      ['src/config.js', 'created'],
      ['docs/port.md', 'created'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 }, // the line closing the output
    { command: 'npm run lint', failed: false }, // shellExecution.exitCode (1.0.1xx)
    { command: 'npm run e2e', failed: false, unrecorded: true }, // background, nothing later says how it ended
    { command: 'npx tsc --noEmit', failed: true, exit: 2 }, // still running after its wait; read_bash gave the exit
    { command: 'sleep 999', failed: false, unrecorded: true }, // stopped with stop_bash
    { command: 'npm run build', failed: false, unrecorded: true }, // interrupted when the session was resumed
  ]);
  // The answered ask_user is not open; the skipped one and the last message's question are.
  assert.deepEqual(rec.questions, ['Should PORT=0 pick a free port?', 'Should the README mention PORT as well?']);
}

test('a Copilot CLI 1.0 log: prompts, update_todo, edits, every way a command ends, open questions; sub-agents and the person\'s ! commands left out', async () => {
  const repo = path.join(dir, 'parse');
  const rec = parseSession('copilot', copilotStory(repo), repo);
  assertStory(rec, repo);
  assert.equal(rec.toolCalls, 19);
  const brief = buildBrief(rec, { root: repo, target: 'claude-code', prompts: true });
  assert.deepEqual(brief.failed, [
    { command: 'npm test', exit: 1 },
    { command: 'npx tsc --noEmit', exit: 2 },
  ]);
  assert.deepEqual(brief.unrecorded, ['npm run e2e', 'sleep 999', 'npm run build']);
  const md = renderBriefSection(brief);
  assert.match(md, /From a Copilot CLI session \(`4f7c2a91`, 2026-12-20 10:00 to 10:0\d UTC; 2 prompt\(s\), 19 tool call\(s\)\), for claude-code\./);
  assert.match(md, /\*\*Plan\*\* \(from update_todo\):\n\n- \[x\] Read PORT in src\/server\.js\n- \[~\] Update the server tests/);
  assert.match(md, /\*\*Commands run \(outcome not recorded by Copilot CLI\):\*\*\n\n- `npm run e2e`/);
  noLeaks(md);
  noLeaks(formatBrief(brief, 'codex', { from: 'ana/copilot@m1' }));
});

test('the one-file log of Copilot CLI 0.0.3xx (no folder in it): str_replace_editor, <exited with exit code N>, a numbered checklist', () => {
  const repo = path.join(dir, 'old');
  const rec = parseSession('copilot', copilotOldStory(), repo);
  assert.equal(rec.id, '9b1d0c3e-2222-4333-8444-955556666777');
  assert.deepEqual(rec.plan, [
    { step: 'Rename the function', status: 'completed' },
    { step: 'Fix the callers', status: 'pending' },
  ]);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(repo, f), c]), [['src/hello.js', 'created']]);
  assert.deepEqual(rec.commands, [{ command: 'node test.js', failed: true, exit: 1 }]);
  assert.deepEqual(todoChecklist('- [/] a\n* [-] b\n+ [X] c\nnot a step\n- [ ]   d  '), [
    { step: 'a', status: 'in_progress' },
    { step: 'b', status: 'in_progress' },
    { step: 'c', status: 'completed' },
    { step: 'd', status: 'pending' },
  ]);
});

test('finding Copilot CLI sessions under COPILOT_HOME by the folder workspace.yaml names: newest first, a folder inside the repository too, by name or by path', async () => {
  const { env, copilot, repo } = await home('find');
  const file = await writeCopilotSession(copilot, COPILOT_ID, copilotStory(repo), repo);
  // Another folder's session, and one in a folder inside the repository (named only in its log's first line).
  await writeCopilotSession(copilot, '11111111-0000-4000-8000-000000000001', copilotStory(path.join(dir, 'elsewhere')), path.join(dir, 'elsewhere'));
  const inner = path.join(copilot, 'session-state', '22222222-0000-4000-8000-000000000002');
  await mkdir(inner, { recursive: true });
  await writeFile(path.join(inner, 'events.jsonl'), copilotStory(path.join(repo, 'pkg')).replace(COPILOT_ID, '22222222-0000-4000-8000-000000000002'));
  // The same id as a one-file log too: the folder wins.
  await writeFile(path.join(copilot, 'session-state', `${COPILOT_ID}.jsonl`), copilotStory(repo));
  const old = new Date('2026-12-19T00:00:00Z');
  await utimes(path.join(inner, 'events.jsonl'), old, old);

  const sessions = await findSessions(repo, env);
  assert.deepEqual(
    sessions.map((s) => [s.agent, s.id, s.file]),
    [
      ['copilot', COPILOT_ID, file],
      ['copilot', '22222222-0000-4000-8000-000000000002', path.join(inner, 'events.jsonl')],
    ],
  );
  const picked = await pickSession(sessions, 'copilot', repo);
  assertStory(await readSession(picked, env), repo);
  // By path: events.jsonl is a Copilot CLI log, named by the id in it.
  const byPath = await pickSession(sessions, file, repo);
  assert.deepEqual([byPath.agent, byPath.id, byPath.cwd], ['copilot', COPILOT_ID, repo]);
  // COPILOT_HOME replaces ~/.copilot; without it, ~/.copilot (and $XDG_STATE_HOME/.copilot, before 1.0).
  assert.deepEqual(copilotHomes(env), [copilot]);
  assert.deepEqual(copilotHomes({ HOME: '/h', XDG_STATE_HOME: '/s' }), [path.resolve('/h/.copilot'), path.resolve('/s/.copilot')]);
  await assert.rejects(pickSession(await findSessions(path.join(dir, 'nobody'), env), 'copilot', 'nobody'), /No Copilot CLI session found for nobody\. .*~\/\.copilot\/session-state, .*COPILOT_HOME/);
});

test('plan mode: the todos table in session.db is the plan when the agent wrote it after its last checklist', { skip: noWriter }, async () => {
  const { env, copilot, repo } = await home('plan');
  const file = await writeCopilotSession(copilot, COPILOT_ID, copilotStory(repo, { sqlTodos: true }), repo);
  sqliteWriter()!(path.join(path.dirname(file), 'session.db'), copilotTodosSql());
  const [session] = await findSessions(repo, env);
  const rec = await readSession(session!, env);
  if (!(await sqliteReader(env))) return; // a writer but no reader: nothing more to see
  assert.equal(rec.planTool, 'the todos table in session.db');
  assert.deepEqual(rec.plan, [
    { step: 'Read PORT in src/server.js', status: 'completed' },
    { step: 'Update the server tests', status: 'in_progress' },
    { step: 'Document PORT in the README (blocked)', status: 'pending' },
  ]);
  noLeaks(renderBriefSection(buildBrief(rec, { root: repo })));
  // The checklist came after the table's last write: the checklist is the plan.
  await writeFile(file, copilotStory(repo));
  assert.equal((await readSession(session!, env)).planTool, 'update_todo');
});

test('the brief for Copilot CLI: an instructions file for every file (applyTo "**"), to-dos for update_todo; COPILOT_CLI=1 names the agent', () => {
  const root = path.join(dir, 'fmt');
  const brief = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'copilot', prompts: true });
  const md = formatBrief(brief, 'copilot', { from: 'ana/claude-code@m1', note: 'Over to Copilot CLI.' });
  assert.match(md, /^---\napplyTo: "\*\*"\n---\n\n<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Copilot CLI\n/);
  assert.match(md, /the user and this repository's own custom instructions come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with update_todo \(a markdown checklist\)/);
  assert.equal(md.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  noLeaks(md);
  for (const name of ['copilot', 'Copilot CLI', 'copilot-cli', 'github-copilot-cli', 'GitHub Copilot']) {
    assert.equal(formatFor(name), 'copilot', name);
    assert.ok(knownAgent(name), name);
  }
  assert.equal(callingAgent({ COPILOT_CLI: '1' }), 'copilot');
  assert.equal(callingAgent({ COPILOT_CLI: '1', CLAUDECODE: '1' }), undefined);
  assert.match(briefNextStep('copilot', { COPILOT_CLI: '1' }) ?? '', /run \/new/);
  assert.match(briefNextStep('copilot', {}) ?? '', /^Next: start Copilot CLI \(copilot\) in this folder/);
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

const status = (repo: string) => execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });

test('the brief where Copilot CLI reads it: .github/instructions/baton-handoff.instructions.md, kept out of git, beside the repository\'s own instructions', async () => {
  const text = `---\napplyTo: "**"\n---\n\n${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string) => path.join(repo, ...COPILOT_INSTRUCTIONS.split('/'));
  // A repository with nothing of its own.
  const a = gitRepo('cp-a');
  const first = await writeCopilotInstructions(a, text);
  assert.deepEqual([first.file, first.excluded, first.beside], [target(a), true, []]);
  await writeCopilotInstructions(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a), 'utf8'), /# Handoff 2/);
  assert.equal((await readFile(path.join(a, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === `/${COPILOT_INSTRUCTIONS}`).length, 1);
  assert.equal(status(a), '');

  // The repository's own .github/copilot-instructions.md, AGENTS.md and another .instructions.md: untouched, read together.
  const b = gitRepo('cp-b');
  await mkdir(path.join(b, '.github', 'instructions'), { recursive: true });
  await writeFile(path.join(b, '.github', 'copilot-instructions.md'), '# Ours\n');
  await writeFile(path.join(b, '.github', 'instructions', 'ts.instructions.md'), '---\napplyTo: "**/*.ts"\n---\nTabs.\n');
  await writeFile(path.join(b, 'AGENTS.md'), '# Agents\n');
  commit(b, '.github', 'AGENTS.md');
  const second = await writeCopilotInstructions(b, text);
  assert.deepEqual(second.beside, ['.github/copilot-instructions.md', 'AGENTS.md']);
  assert.equal(await readFile(path.join(b, '.github', 'copilot-instructions.md'), 'utf8'), '# Ours\n');
  assert.equal(await readFile(path.join(b, 'AGENTS.md'), 'utf8'), '# Agents\n');
  assert.equal(status(b), '', 'the brief is not a change git sees');

  // A tracked file of that name, or one Baton did not write: left alone.
  const c = gitRepo('cp-c');
  await mkdir(path.dirname(target(c)), { recursive: true });
  await writeFile(target(c), '# Theirs\n');
  await assert.rejects(writeCopilotInstructions(c, text), /Baton did not write it; Baton does not overwrite it/);
  commit(c, COPILOT_INSTRUCTIONS);
  await assert.rejects(writeCopilotInstructions(c, text), /is tracked by git in this repository; Baton does not overwrite it/);
  assert.equal(await readFile(target(c), 'utf8'), '# Theirs\n');
});
