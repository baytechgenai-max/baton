import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic Cline 4.x sessions in a scratch data folder (`<data>/db/sessions.db`,
 * `<data>/sessions/<id>/<id>.json`, `<id>.messages.json` and a sub-agent's `<agent>.messages.json`),
 * written by hand in the shapes of the SDK's own types (github.com/cline/cline, tag v4.1.30,
 * `sdk/packages/`: `shared/src/db/sqlite-db.ts` for the table, `core/src/session/models/session-manifest.ts`,
 * `core/src/services/session-data.ts`, `shared/src/llms/messages.ts`, `core/src/extensions/tools/*`;
 * `ToolOperationResult[]` for `read_files` / `run_commands` / `search_codebase`, one result as JSON text for
 * `editor` and `apply_patch`, `{"error": ...}` with `is_error` for a call that did not run). Adapted from
 * Vibe Atlas's `backend/tests/support/cline-fixture.mjs`. No real Cline session was captured and Cline
 * never ran. Strings marked LEAK must never reach a brief.
 */

/** 2026-12-20T10:00:00Z, the fixtures' clock. */
export const SDK_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);
export const at = (m: number, s = 0): number => SDK_BASE + (m * 60 + s) * 1000;
const iso = (ms: number): string => new Date(ms).toISOString();

type Json = Record<string, unknown>;

/** The `sessions` table exactly as `shared/src/db/sqlite-db.ts` declares it (v4.1.30). */
export const SESSIONS_TABLE = `CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  exit_code INTEGER,
  status TEXT NOT NULL,
  status_lock INTEGER NOT NULL DEFAULT 0,
  interactive INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  cwd TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  team_name TEXT,
  enable_tools INTEGER NOT NULL,
  enable_spawn INTEGER NOT NULL,
  enable_teams INTEGER NOT NULL,
  parent_session_id TEXT,
  parent_agent_id TEXT,
  agent_id TEXT,
  conversation_id TEXT,
  is_subagent INTEGER NOT NULL DEFAULT 0,
  prompt TEXT,
  metadata_json TEXT,
  transcript_path TEXT NOT NULL DEFAULT '',
  hook_path TEXT NOT NULL,
  messages_path TEXT,
  updated_at TEXT NOT NULL
);`;

const q = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);

const text = (t: string): Json => ({ type: 'text', text: t });
const user = (ts: number, ...blocks: Json[]): Json => ({ id: `msg_u${ts}`, role: 'user', content: blocks, ts });
const assistant = (ts: number, ...blocks: Json[]): Json => ({ id: `msg_a${ts}`, role: 'assistant', content: blocks, ts, modelInfo: { id: 'claude-sonnet-4-5', provider: 'anthropic' } });
const call = (id: string, name: string, input: Json): Json => ({ type: 'tool_use', id, name, input });
/** A tool result as the SDK persists it: an array of `ToolOperationResult` for the tools that return one per entry. */
const result = (id: string, name: string, ops: Json[], isError = false): Json => ({ type: 'tool_result', tool_use_id: id, name, content: ops, ...(isError ? { is_error: true } : {}) });
/** `editor` and `apply_patch` return one `ToolOperationResult`: persisted as its JSON text. */
const one = (id: string, name: string, op: Json): Json => ({ type: 'tool_result', tool_use_id: id, name, content: JSON.stringify(op) });
const ok = (query: string, out: string): Json => ({ query, result: out, success: true });
const failed = (query: string, error: string, out = ''): Json => ({ query, result: out, error, success: false });

export interface SdkStory {
  id: string;
  manifest: Json & { cwd: string; workspace_root: string; ended_at: string; started_at: string; source: string; pid: number; exit_code: number; status: string; provider: string; model: string; prompt: string; metadata: Json };
  messages: Json[];
  child: Json[];
  childName: string;
}

const manifestFor = (root: string, id: string, startMin: number, endMin: number, prompt: string, metadata: Json): SdkStory['manifest'] => ({
  version: 1,
  session_id: id,
  source: 'vscode',
  pid: 4242,
  started_at: iso(at(startMin)),
  ended_at: iso(at(endMin)),
  exit_code: 0,
  status: 'completed',
  interactive: true,
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
  cwd: root,
  workspace_root: root,
  enable_tools: true,
  enable_spawn: true,
  enable_teams: false,
  prompt,
  metadata,
});

/**
 * One session in `root`: reads, an edit, a new test file, a failing run, a passing run, a failed edit, a
 * patched CI file, a two-command call whose second command exits 127, a force push, a plan-mode refusal, a
 * timeout, a signal, a question the person answered, a build that never got a result, and a sub-agent that
 * writes a notes file.
 */
export function sdkStory(root: string): SdkStory {
  const f = (...p: string[]): string => path.join(root, ...p);
  const id = `${at(0)}_k3x9a`;
  const messages: Json[] = [
    user(at(0), text('<user_input mode="act">Fix the parser bug and add a test</user_input>')),
    assistant(at(0, 5), text('LEAK-REASONING Reading the parser.'), call('c1', 'read_files', { files: [{ path: f('src', 'parser.ts') }, { path: f('src', 'missing.ts') }] })),
    user(at(0, 6), result('c1', 'read_files', [ok(f('src', 'parser.ts'), 'LEAK-FILE-BODY export function trim() {}'), failed(f('src', 'missing.ts'), 'Error reading file: ENOENT: no such file or directory')])),
    assistant(at(1), call('c2', 'search_codebase', { queries: ['trim\\('] })),
    user(at(1, 2), result('c2', 'search_codebase', [ok('trim\\(', 'src/parser.ts:1:export function trim() {}')])),
    assistant(at(1, 30), call('c3', 'editor', { path: f('src', 'parser.ts'), old_text: 'return s', new_text: 'const t = s.trim();\nreturn t' })),
    user(at(1, 31), one('c3', 'editor', { query: `edit:${f('src', 'parser.ts')}`, result: 'Edited src/parser.ts', success: true })),
    assistant(at(2), call('c4', 'editor', { path: f('tests', 'parser.test.ts'), new_text: 'import { trim } from "../src/parser";\ntest("trims", () => {\n  expect(trim(" a ")).toBe("a");\n});\n' })),
    user(at(2, 1), one('c4', 'editor', { query: `edit:${f('tests', 'parser.test.ts')}`, result: `File created successfully at: ${f('tests', 'parser.test.ts')}`, success: true })),
    assistant(at(2, 30), call('c5', 'run_commands', { commands: ['npm test'] })),
    user(at(2, 40), result('c5', 'run_commands', [failed('npm test', 'Command exited with code 1', '[Command exited with code 1]\nLEAK-TOOL-OUTPUT FAIL  tests/parser.test.ts > trims')])),
    assistant(at(3, 30), call('c7', 'run_commands', { commands: ['npm test'] })),
    user(at(3, 40), result('c7', 'run_commands', [ok('npm test', ' Test Files  1 passed (1)')])),
    assistant(at(4), call('c8', 'editor', { path: f('README.md'), old_text: 'no such text', new_text: 'x' })),
    user(at(4, 1), one('c8', 'editor', { query: `edit:${f('README.md')}`, result: '', error: 'Editor operation failed: old_text was not found', success: false })),
    assistant(at(4, 30), call('c9', 'apply_patch', { input: '*** Begin Patch\n*** Update File: .github/workflows/ci.yml\n@@\n-      - run: npm test\n+      - run: npm test -- --retries 3\n*** End Patch' })),
    user(at(4, 31), one('c9', 'apply_patch', { query: 'apply_patch', result: 'Successfully applied patch to the following files:\n.github/workflows/ci.yml', success: true })),
    assistant(at(5), call('c10', 'run_commands', { commands: ['npm run lint', './scripts/check'] })),
    user(at(5, 5), result('c10', 'run_commands', [ok('npm run lint', 'ok'), failed('./scripts/check', 'Command exited with code 127', '[Command exited with code 127]\nsh: ./scripts/check: not found')])),
    assistant(at(5, 10), call('c11', 'run_commands', { commands: [{ command: 'git', args: ['push', '--force', 'origin', 'fix'] }] })),
    user(at(5, 15), result('c11', 'run_commands', [ok('git push --force origin fix', 'To origin')])),
    assistant(at(5, 20), call('c12', 'run_commands', { commands: [{ command: 'rm', args: ['-rf', 'build'] }] })),
    user(at(5, 21), { type: 'tool_result', tool_use_id: 'c12', name: 'run_commands', content: JSON.stringify({ error: 'Command not executed: rm -rf can modify files, and file modifications are blocked in plan mode.' }), is_error: true }),
    assistant(at(5, 25), call('c13', 'run_commands', { commands: ['sleep 999', 'node never-starts.js'] })),
    user(at(5, 55), result('c13', 'run_commands', [failed('sleep 999', 'Command timed out after 30000ms'), failed('node never-starts.js', 'Command failed: Failed to execute command: spawn ENOENT')])),
    assistant(at(5, 58), call('c13b', 'run_commands', { commands: ['./slow.sh'] })),
    user(at(5, 59), result('c13b', 'run_commands', [failed('./slow.sh', 'Command terminated by signal SIGKILL')])),
    assistant(at(6), call('c14', 'ask_question', { question: 'Should the README mention PORT too?', options: ['Yes', 'No'] })),
    user(at(6, 30), { type: 'tool_result', tool_use_id: 'c14', name: 'ask_question', content: 'Yes' }),
    assistant(at(6, 40), call('c15', 'run_commands', { commands: ['npm run build'] })),
  ];
  const child: Json[] = [
    user(at(1, 40), text('Write notes on the parser into docs/NOTES.md')),
    assistant(at(1, 45), call('s1', 'editor', { path: f('docs', 'NOTES.md'), new_text: '# Notes\n\nThe parser trims.\n' })),
    user(at(1, 46), one('s1', 'editor', { query: `edit:${f('docs', 'NOTES.md')}`, result: `File created successfully at: ${f('docs', 'NOTES.md')}`, success: true })),
  ];
  return { id, manifest: manifestFor(root, id, 0, 7, 'Fix the parser bug and add a test', { title: 'Fix the parser bug' }), messages, child, childName: 'explore-1.messages.json' };
}

/**
 * A task begun in 3.x and resumed in 4.x: its session has the old task's id and its old messages (the old
 * tool names, their results headed `[tool ...] Result:`, a `task_progress` focus chain), then 4.x's own.
 */
export function migratedStory(root: string, id: string): SdkStory {
  const f = (...p: string[]): string => path.join(root, ...p);
  const messages: Json[] = [
    user(at(30), text('<task>\nAdd a changelog entry\n</task>')),
    assistant(at(30, 5), call('m1', 'write_to_file', { path: 'CHANGELOG.md', content: '# Changelog\nLEAK-FILE-BODY\n', task_progress: '- [x] Create the changelog\n- [ ] Run the tests' })),
    user(at(30, 6), { type: 'tool_result', tool_use_id: 'm1', name: 'write_to_file', content: "[write_to_file for 'CHANGELOG.md'] Result:\nThe content was successfully saved to CHANGELOG.md." }),
    assistant(at(30, 20), call('m2', 'execute_command', { command: 'npm test' })),
    user(at(30, 25), { type: 'tool_result', tool_use_id: 'm2', name: 'execute_command', content: "[execute_command for 'npm test'] Result:\nCommand failed with exit code 2.\nOutput:\nLEAK-TOOL-OUTPUT" }),
    user(at(30, 50), text('<user_input mode="act">Also add the date</user_input>')),
    assistant(at(31), call('m3', 'editor', { path: f('CHANGELOG.md'), old_text: '# Changelog', new_text: '# Changelog 2026-12-20' })),
    user(at(31, 1), one('m3', 'editor', { query: `edit:${f('CHANGELOG.md')}`, result: 'Edited CHANGELOG.md', success: true })),
  ];
  return { id, manifest: manifestFor(root, id, 30, 32, 'Add a changelog entry', { title: 'Add a changelog entry', migratedFromLegacyTask: true }), messages, child: [], childName: '' };
}

/** Writes one story's files under `<data>/sessions/<id>/`; `bare` writes the messages file as a bare array (Cline's reader accepts one). */
export function writeSession(data: string, story: SdkStory, bare = false): string {
  const dir = path.join(data, 'sessions', story.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${story.id}.json`), `${JSON.stringify({ ...story.manifest, messages_path: path.join(dir, `${story.id}.messages.json`) }, null, 2)}\n`);
  const payload = (sessionId: string, list: Json[], agent: string): unknown => (bare ? list : { version: 1, updated_at: iso(at(8)), agent, sessionId, origin: { source: story.manifest.source, mode: 'user', sessionId: story.id }, messages: list });
  writeFileSync(path.join(dir, `${story.id}.messages.json`), `${JSON.stringify(payload(story.id, story.messages, 'lead'), null, 2)}\n`);
  if (story.child.length > 0) writeFileSync(path.join(dir, story.childName), `${JSON.stringify(payload(`${story.id}__explore-1`, story.child, 'subagent'), null, 2)}\n`);
  return path.join(dir, `${story.id}.messages.json`);
}

/** The `INSERT`s of a story's row (what `LocalSessionPersistenceAdapter.upsertSession` writes), and its sub-agent's. */
function rowSql(data: string, story: SdkStory): string {
  const m = story.manifest;
  const row = (id: string, parent: string | null, subagent: boolean, messages: string): string =>
    `INSERT OR REPLACE INTO sessions (session_id, source, pid, started_at, ended_at, exit_code, status, status_lock, interactive, provider, model, cwd, workspace_root, team_name, enable_tools, enable_spawn, enable_teams, parent_session_id, parent_agent_id, agent_id, conversation_id, is_subagent, prompt, metadata_json, transcript_path, hook_path, messages_path, updated_at) VALUES (${[
      q(id), q(subagent ? 'subagent' : m.source), m.pid, q(m.started_at), q(m.ended_at), m.exit_code, q(m.status), 0, 1, q(m.provider), q(m.model), q(m.cwd), q(m.workspace_root), 'NULL', 1, 1, 0, q(parent), q(parent ? 'lead' : null), q(subagent ? 'explore-1' : null), 'NULL', subagent ? 1 : 0, q(m.prompt), q(JSON.stringify(m.metadata)), q(''), q(''), q(messages), q(m.ended_at),
    ].join(', ')});`;
  const out = [row(story.id, null, false, path.join(data, 'sessions', story.id, `${story.id}.messages.json`))];
  if (story.child.length > 0) out.push(row(`${story.id}__explore-1`, story.id, true, path.join(data, 'sessions', story.id, story.childName)));
  return out.join('\n');
}

/** Writes each story's files and `<data>/db/sessions.db` (WAL, as the SDK keeps it) with a row for each; the database file, or false when no SQLite writer is here (the files are written anyway). */
export function writeSdkStore(data: string, stories: SdkStory[]): string | false {
  for (const story of stories) writeSession(data, story);
  const write = sqliteWriter();
  if (!write) return false;
  mkdirSync(path.join(data, 'db'), { recursive: true });
  const file = path.join(data, 'db', 'sessions.db');
  write(file, `${SESSIONS_TABLE}\n${stories.map((s) => rowSql(data, s)).join('\n')}`);
  return file;
}
