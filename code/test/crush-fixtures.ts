import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic Crush sessions for the brief tests, written by hand in the shapes Crush's public source defines
 * (github.com/charmbracelet/crush, tag v1.1.0, commit fab3133: internal/db/migrations, internal/message, internal/agent/
 * tools; see src/crush-session.ts). No real Crush session was captured, and Crush did not run. Strings marked LEAK must
 * never reach a brief. A scratch `<project>/.crush/crush.db` is laid out with the tables Crush's migrations create (the
 * current ones, or the first migration's for an older database), with the `.gitignore` Crush puts beside it.
 */

export const CRUSH_ID = '5f0c2a9e-7b1d-4c3e-9a8f-2d6b1e0c4a77';
export const CRUSH_OLDER_ID = '0b6e3d21-4f5a-4e8b-8c9d-7a1f2e3b4c55';
export const CRUSH_EMPTY_ID = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c66';
/** The `agent` tool's sub-session: `CreateAgentToolSessionID(messageID, toolCallID)`. */
export const CRUSH_CHILD_ID = 'm14$$t20';
/** 2026-12-20T10:00:00Z in Unix seconds, the fixture's clock. */
export const CRUSH_BASE = Date.UTC(2026, 11, 20, 10, 0, 0) / 1000;

type Json = Record<string, unknown>;
type Part = { type: string; data: Json };

export interface CrushMsg {
  role: 'user' | 'assistant' | 'tool';
  parts: Part[];
  /** Seconds after the base. */
  at: number;
  summary?: boolean;
}

const text = (t: string, extra: Json = {}): Part => ({ type: 'text', data: { text: t, ...extra } });
const reasoning = (t: string): Part => ({ type: 'reasoning', data: { thinking: t, signature: '' } });
const call = (id: string, name: string, input: Json): Part => ({ type: 'tool_call', data: { id, name, input: JSON.stringify(input), provider_executed: false, finished: true } });
const result = (id: string, name: string, content: string, meta: Json = {}, isError = false, outcome?: string): Part => ({
  type: 'tool_result',
  data: { tool_call_id: id, name, content, data: '', mime_type: '', metadata: JSON.stringify(meta), is_error: isError, ...(outcome ? { outcome } : {}) },
});
const finish = (reason: string): Part => ({ type: 'finish', data: { reason, time: 0 } });
const user = (at: number, ...parts: Part[]): CrushMsg => ({ role: 'user', parts, at });
const agent = (at: number, ...parts: Part[]): CrushMsg => ({ role: 'assistant', parts, at });
const tool = (at: number, ...parts: Part[]): CrushMsg => ({ role: 'tool', parts, at });

/** How edit and multiedit return a result that is not an error (`NewEditTool`): wrapped, then any LSP diagnostics. */
const wrapped = (text: string, diagnostics = ''): string => `<result>\n${text}\n</result>\n${diagnostics}`;
const cwdTag = (root: string) => `\n\n<cwd>${root.split(path.sep).join('/')}</cwd>`;
const bashMeta = (extra: Json = {}): Json => ({ start_time: 1, end_time: 2, output: 'LEAK-TOOL-OUTPUT', description: 'LEAK-TOOL-OUTPUT', working_directory: '/w', ...extra });

/** The todo lists of the story: the first one, then the last (kept in `sessions.todos` too). */
export const CRUSH_FIRST_TODOS = [
  { content: 'fix sum', status: 'in_progress', active_form: 'Fixing sum' },
  { content: 'add test', status: 'pending', active_form: 'Adding a test' },
];
export const CRUSH_LAST_TODOS = [
  { content: 'fix sum', status: 'completed', active_form: 'Fixing sum' },
  { content: 'add test', status: 'completed', active_form: 'Adding a test' },
  { content: 'run the linter', status: 'in_progress', active_form: 'Running the linter' },
  { content: 'update the docs', status: 'pending', active_form: 'Updating the docs' },
];

/** The main session of the story, Crush v1.1.0's tools: every way an edit and a command end, a background job, questions. */
export function crushMessages(root: string): CrushMsg[] {
  const abs = (p: string) => path.join(root, p);
  return [
    // What Crush put before the prompt (`context`) is not the prompt.
    user(0, text('make sum handle empty arguments, then add a test', { context: 'LEAK-PERSON host context' })),
    agent(10, reasoning('LEAK-REASONING look first'), text('I will look at the file first.'), call('t1', 'bash', { command: 'cat src/sum.ts', description: 'Show sum' }), finish('tool_use')),
    tool(11, result('t1', 'bash', `LEAK-TOOL-OUTPUT${cwdTag(root)}`, bashMeta())),
    agent(20, call('t2', 'edit', { file_path: 'src/sum.ts', old_string: 'LEAK-FILE-BODY a + b', new_string: 'LEAK-FILE-BODY (a ?? 0) + (b ?? 0)' }), call('t3', 'edit', { file_path: abs('tests/sum.test.ts'), old_string: '', new_string: 'LEAK-FILE-BODY test' })),
    tool(
      21,
      result('t2', 'edit', wrapped(`Content replaced in file: ${abs('src/sum.ts')}`), { additions: 1, removals: 1, old_content: 'LEAK-FILE-BODY', new_content: 'LEAK-FILE-BODY' }),
      result('t3', 'edit', wrapped(`File created: ${abs('tests/sum.test.ts')}`, '\n<diagnostics>LEAK-TOOL-OUTPUT</diagnostics>'), { additions: 5, removals: 0, old_content: '', new_content: 'LEAK-FILE-BODY' }),
    ),
    // write: Crush does not say whether the file was new (an edit here); multiedit; a refused write and a failed edit changed nothing.
    agent(
      30,
      call('t4', 'write', { file_path: 'docs/usage.md', content: 'LEAK-FILE-BODY' }),
      call('t5', 'multiedit', { file_path: 'src/avg.ts', edits: [{ old_string: 'LEAK-FILE-BODY', new_string: 'x' }] }),
      call('t6', 'write', { file_path: 'src/denied.ts', content: 'LEAK-FILE-BODY' }),
      call('t7', 'edit', { file_path: 'src/missing.ts', old_string: 'a', new_string: 'b' }),
      call('t7b', 'multiedit', { file_path: 'src/avg.test.ts', edits: [{ old_string: '', new_string: 'LEAK-FILE-BODY' }] }),
    ),
    tool(
      31,
      result('t4', 'write', `<result>\nFile successfully written: ${abs('docs/usage.md')}\n</result>`, { diff: 'LEAK-FILE-BODY', additions: 3, removals: 0 }),
      result('t5', 'multiedit', wrapped(`Applied 1 edits to file: ${abs('src/avg.ts')}`), { additions: 1, removals: 1, edits_applied: 1 }),
      result('t6', 'write', 'User denied permission', { diff: 'LEAK-FILE-BODY', outcome: 'denied' }, true),
      result('t7', 'edit', `file not found: ${abs('src/missing.ts')}`, {}, true),
      result('t7b', 'multiedit', wrapped(`File created with 1 edits: ${abs('src/avg.test.ts')}`), { additions: 1, removals: 0, edits_applied: 1 }),
    ),
    agent(
      40,
      call('t8', 'bash', { command: 'npm test' }),
      call('t9', 'bash', { command: 'git push --force origin main' }),
      call('t10', 'bash', { command: 'npm run build' }),
      call('t11', 'bash', { command: 'ls dist' }),
      call('t12', 'bash', { command: 'npm run dev', run_in_background: true }),
      call('t13', 'bash', { command: 'sleep 600' }),
      call('t14', 'bash', { command: 'node scripts/check.js' }),
      call('t15', 'bash', { command: 'npm run long' }),
    ),
    tool(
      41,
      result('t8', 'bash', `LEAK-TOOL-OUTPUT\nExit code 1${cwdTag(root)}`, bashMeta()),
      result('t9', 'bash', 'User denied permission', { outcome: 'denied' }, true, 'denied'),
      // t10 never got a result: the session ended while it ran.
      result('t11', 'bash', 'no output', bashMeta({ output: '' })),
      result('t12', 'bash', 'Background shell started with ID: sh1\n\nUse job_output', bashMeta({ background: true, shell_id: 'sh1', output: '' })),
      result('t13', 'bash', 'tool call was interrupted and did not produce a result, you may retry this call if the result is still needed', {}, true, 'interrupted'),
      // The last line is stderr text or Crush's own `Error:` verdict: no telling.
      result('t14', 'bash', `LEAK-TOOL-OUTPUT\nError: LEAK-TOOL-OUTPUT${cwdTag(root)}`, bashMeta()),
      result('t15', 'bash', 'Command is taking longer than expected and has been moved to background.\n\nBackground shell ID: sh2', bashMeta({ background: true, shell_id: 'sh2', output: '' })),
    ),
    agent(50, call('t16', 'job_output', { shell_id: 'sh2', wait: true }), call('t17', 'todos', { todos: CRUSH_FIRST_TODOS })),
    tool(51, result('t16', 'job_output', 'LEAK-TOOL-OUTPUT\nExit code 2', { shell_id: 'sh2', command: 'npm run long', description: '', done: true, working_directory: '/w' }), result('t17', 'todos', 'Todo list updated', { is_new: true, todos: CRUSH_FIRST_TODOS, completed: 0, total: 2 })),
    // A finished background job's report, and a `!` command the person ran: neither is a prompt.
    user(55, { type: 'sub_agent_report', data: { label: 'npm run dev', output: 'Command: npm run dev\nCompleted after 5s\n\nLEAK-TOOL-OUTPUT', failed: false, job: 'sh1' } }),
    user(56, { type: 'shell_command', data: { command: 'git status', output: 'LEAK-TOOL-OUTPUT', exit_code: 0 } }),
    agent(
      60,
      call('t18', 'todos', { todos: CRUSH_LAST_TODOS }),
      call('t19', 'question', { questions: [{ type: 'single_choice', question: 'Which runner should the tests use?', description: 'LEAK-AGENT-CHATTER', choices: [{ label: 'vitest' }] }] }),
      call('t20', 'agent', { prompt: 'LEAK-PERSON run the deep lint' }),
      call('t21', 'bash', { command: "sed -i 's/a/b/' src/sed.ts" }),
    ),
    tool(
      61,
      result('t18', 'todos', 'Todo list updated', { is_new: false, todos: CRUSH_LAST_TODOS, completed: 2, total: 4 }),
      result('t19', 'question', 'LEAK-PERSON the answer: vitest', { questions: [], answers: [] }),
      result('t20', 'agent', 'LEAK-TOOL-OUTPUT sub-agent report'),
      result('t21', 'bash', 'no output', bashMeta({ output: '' })),
    ),
    agent(70, call('t22', 'question', { questions: [{ type: 'yes_no', question: 'Should the README mention PORT too?', description: 'LEAK-AGENT-CHATTER' }] })),
    tool(71, result('t22', 'question', 'Error: user cancelled assistant tool calling', {}, true, 'cancelled')),
    // A summary, the prompt Crush re-sends after it, and a hidden continuation: none of them a new prompt.
    { role: 'assistant', parts: [text('LEAK-PERSON summary: did it work?')], at: 80, summary: true },
    user(81, text('The previous session was interrupted because it got too long, the initial user request was: `LEAK-PERSON make sum`')),
    user(82, text('LEAK-PERSON continue', { hidden: true })),
    user(90, text('also run the linter', { context: '<system_reminder>The user sent the following message while you were working.</system_reminder>\n\n' })),
    agent(100, text('LEAK-AGENT-CHATTER Done. Do you want the tests split into two files?'), finish('end_turn')),
  ];
}

/** The sub-agent session of the story (the `agent` tool's): a command that failed and a file it wrote. */
export function crushChildMessages(root: string): CrushMsg[] {
  return [
    user(62, text('LEAK-PERSON run the deep lint')),
    agent(63, call('c1', 'bash', { command: 'npm run lint:deep' }), call('c2', 'write', { file_path: path.join(root, 'lint-report.txt'), content: 'LEAK-FILE-BODY' })),
    tool(64, result('c1', 'bash', `LEAK-TOOL-OUTPUT\nExit code 2${cwdTag(root)}`, bashMeta()), result('c2', 'write', '<result>\nFile successfully written\n</result>', { diff: 'LEAK-FILE-BODY' })),
    agent(65, text('LEAK-AGENT-CHATTER lint report written. Anything else?')),
  ];
}

/** A title session (`title-<id>`): its prompt is Crush's, not the person's. */
export const crushTitleMessages = (): CrushMsg[] => [user(1, text('LEAK-PERSON Generate a title')), agent(2, text('LEAK-AGENT-CHATTER Handle empty arguments'))];

/** An older, shorter session in the same database. */
export const crushOlderMessages = (): CrushMsg[] => [user(-3600, text('rename the helper')), agent(-3590, text('Done.'))];

const sql = (s: string): string => `'${s.replaceAll("'", "''")}'`;

export interface CrushSessionRow {
  id: string;
  parent?: string;
  title?: string;
  messages: CrushMsg[];
  /** `updated_at`, seconds after the base. */
  updated?: number;
  todos?: Json[];
}

/** The tables after every migration of v1.1.0 (the columns the reader uses and most of the others). */
const SCHEMA = `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL, message_count INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0.0, updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  summary_message_id TEXT, todos TEXT, channel TEXT, summary_cut_message_id TEXT
);
CREATE TABLE files (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, parts TEXT NOT NULL default '[]', model TEXT, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, finished_at INTEGER, provider TEXT, is_summary_message INTEGER DEFAULT 0 NOT NULL, model_name TEXT
);
`;

/** The first migration's tables (20250424200609_initial.sql): no todos, no is_summary_message. */
const OLD_SCHEMA = `
CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL, message_count INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0.0, updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, parts TEXT NOT NULL default '[]', model TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER);
`;

/** The SQL that fills the tables with `rows` (`old`: the first migration's tables). Ids are random, as Crush's UUIDs: insertion order is what orders a second's messages. */
export function crushSql(rows: CrushSessionRow[], old = false): string {
  const out = [old ? OLD_SCHEMA : SCHEMA];
  let n = 0;
  for (const r of rows) {
    const updated = CRUSH_BASE + (r.updated ?? Math.max(0, ...r.messages.map((m) => m.at)));
    const parent = r.parent ? sql(r.parent) : 'NULL';
    out.push(
      old
        ? `INSERT INTO sessions (id, parent_session_id, title, updated_at, created_at) VALUES (${sql(r.id)}, ${parent}, ${sql(r.title ?? 'Handle empty arguments')}, ${updated}, ${CRUSH_BASE});`
        : `INSERT INTO sessions (id, parent_session_id, title, updated_at, created_at, todos) VALUES (${sql(r.id)}, ${parent}, ${sql(r.title ?? 'Handle empty arguments')}, ${updated}, ${CRUSH_BASE}, ${r.todos ? sql(JSON.stringify(r.todos)) : 'NULL'});`,
    );
    for (const m of r.messages) {
      // Not in time order by id: z..., a..., m... (the reader must order by time, then insertion).
      const id = `${'zam'[n % 3]}-${(n++).toString(36)}-${r.id.slice(0, 4)}`;
      const at = CRUSH_BASE + m.at;
      out.push(
        old
          ? `INSERT INTO messages (id, session_id, role, parts, created_at, updated_at) VALUES (${sql(id)}, ${sql(r.id)}, ${sql(m.role)}, ${sql(JSON.stringify(m.parts))}, ${at}, ${at});`
          : `INSERT INTO messages (id, session_id, role, parts, created_at, updated_at, is_summary_message) VALUES (${sql(id)}, ${sql(r.id)}, ${sql(m.role)}, ${sql(JSON.stringify(m.parts))}, ${at}, ${at}, ${m.summary ? 1 : 0});`,
      );
    }
  }
  return out.join('\n');
}

/** The story's rows: the session, its sub-agent, its title session, an older session and an empty one. */
export function crushRows(root: string, old = false): CrushSessionRow[] {
  return [
    { id: CRUSH_ID, messages: crushMessages(root), updated: 20 * 60, ...(old ? {} : { todos: CRUSH_LAST_TODOS }) },
    { id: CRUSH_CHILD_ID, parent: CRUSH_ID, title: 'Subagent', messages: crushChildMessages(root), updated: 19 * 60 },
    { id: `title-${CRUSH_ID}`, parent: CRUSH_ID, title: 'Generate a title', messages: crushTitleMessages(), updated: 30 * 60 },
    { id: CRUSH_OLDER_ID, title: 'Rename', messages: crushOlderMessages(), updated: -3590 },
    { id: CRUSH_EMPTY_ID, title: 'New session', messages: [], updated: 40 * 60 },
  ];
}

/** Write `<dataDir>/crush.db` (and the `.gitignore` Crush writes there); false when no SQLite writer is here. */
export async function writeCrushDb(dataDir: string, rows: CrushSessionRow[], old = false): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, '.gitignore'), '*\n');
  const file = path.join(dataDir, 'crush.db');
  write(file, crushSql(rows, old));
  return file;
}
