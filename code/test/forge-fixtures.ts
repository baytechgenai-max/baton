import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { forgeWorkspaceId } from '../src/forge-session.js';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic Forge sessions for the brief tests, written by hand in the shapes Forge's public source defines
 * (github.com/tailcallhq/forgecode, tag v2.14.0, commit 6ab58df: crates/forge_repo/src/database/migrations and
 * conversation/conversation_record.rs, crates/forge_domain/src/context.rs and tools/*, crates/forge_app/src/operation.rs
 * and crates/forge_template/src/element.rs; see src/forge-session.ts). No real Forge session was captured, and Forge
 * did not run. Strings marked LEAK must never reach a brief.
 */

export const FORGE_ID = '2f4c5e6a-1b2d-4c3e-8f9a-0b1c2d3e4f5a';
/** A conversation of another folder. */
export const FORGE_OTHER_ID = '6a5b4c3d-2e1f-4a3b-9c8d-7e6f5a4b3c2d';
/** A conversation the `task` tool started (`initiator` "agent"): not listed. */
export const FORGE_TASK_ID = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6b';
export const FORGE_EMPTY_ID = '0f1e2d3c-4b5a-4968-8776-655443322110';
/** 2026-12-20T10:00:00Z, the fixture's clock. */
export const FORGE_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);

type Json = Record<string, unknown>;

/** Forge's `Element::render` (crates/forge_template/src/element.rs): each attribute on its own line, then `>`. */
export function el(name: string, attrs: Json = {}, body = ''): string {
  const keys = Object.keys(attrs);
  if (keys.length === 0) return `<${name}>${body}</${name}>`;
  const lines = keys.map((k) => `  ${k}="${String(attrs[k])}"`).join('\n');
  return `<${name}\n${lines}\n>${body ? `\n${body}` : ''}\n</${name}>`;
}

const cd = (text: string): string => `<![CDATA[${text}]]>`;

const shellOut = (command: string, exit: number | undefined, stdout = 'LEAK-TOOL-OUTPUT', stderr = ''): string =>
  el('shell_output', { command, shell: '/bin/zsh', ...(exit === undefined ? {} : { exit_code: exit }) }, [stdout ? el('stdout', { total_lines: 1 }, cd(stdout)) : '', stderr ? el('stderr', { total_lines: 1 }, cd(stderr)) : ''].filter(Boolean).join('\n'));

/** A stored conversation's `context`: messages, each in Forge's `{ message: { text | tool } }` wrapper. */
export interface ForgeMsg {
  text?: Json;
  tool?: Json;
}

export const userMsg = (content: string, raw?: Json, extra: Json = {}): ForgeMsg => ({ text: { role: 'User', content, ...(raw ? { raw_content: raw } : {}), model: 'claude-x', ...extra } });
export const assistantMsg = (content: string, tool_calls?: Json[]): ForgeMsg => ({ text: { role: 'Assistant', content, ...(tool_calls ? { tool_calls } : {}) } });
export const call = (name: string, call_id: string | null, args: Json): Json => ({ name, call_id, arguments: args });
export const result = (name: string, call_id: string | null, text: string, isError = false): ForgeMsg => ({ tool: { name, call_id, output: { is_error: isError, values: [{ text }] } } });

/** Forge's record of a failed tool call: `ToolResult::failure`, is_error true. */
export const failed = (name: string, call_id: string, cause = 'LEAK-TOOL-OUTPUT'): ForgeMsg => result(name, call_id, el('tool_call_error', {}, el('cause', {}, cd(cause)) + '\n' + el('reflection', {}, 'think')), true);

/** The main session of the story: every way an edit and a command end, a refused call, the to-do list, a question. */
export function forgeStory(root: string): ForgeMsg[] {
  const abs = (p: string) => path.join(root, p);
  const todo = (content: string, status: string) => ({ content, status });
  return [
    userMsg('LEAK-RENDERED make greet() ignore spaces around GREETING.', { Text: 'make greet() ignore spaces around GREETING.' }),
    assistantMsg('I will look at the file first.', [
      call('read', 'c1', { file_path: abs('greet.js') }),
      call('todo_write', 'c2', { todos: [todo('trim GREETING in greet.js', 'in_progress'), todo('make test.js pass with spaces', 'pending')] }),
    ]),
    result('read', 'c1', el('file', { path: abs('greet.js'), display_lines: '1-2', total_lines: 2 }, cd('LEAK-FILE-BODY'))),
    result('todo_write', 'c2', el('todos_updated', { changes: 2 }, el('todo', { status: 'in_progress', change: 'added' }, 'trim GREETING in greet.js') + '\n' + el('todo', { status: 'pending', change: 'added' }, 'make test.js pass with spaces'))),
    assistantMsg('', [
      call('write', 'c3', { file_path: abs('NOTES.md'), content: 'LEAK-FILE-BODY', overwrite: false }),
      call('write', 'c4', { file_path: abs('greet.js'), content: 'LEAK-FILE-BODY', overwrite: true }),
      call('patch', 'c5', { file_path: abs('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY' }),
      call('multi_patch', 'c6', { file_path: abs('src/avg.ts'), edits: [{ old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY' }] }),
    ]),
    result('write', 'c3', el('file_created', { path: abs('NOTES.md'), total_lines: 1 })),
    result('write', 'c4', el('file_overwritten', { path: abs('greet.js'), total_lines: 3 }, el('file_diff', { path: abs('greet.js'), total_lines: 3 }, cd('LEAK-FILE-BODY')))),
    result('patch', 'c5', el('file_diff', { path: abs('greet.js'), total_lines: 3 }, cd('LEAK-FILE-BODY'))),
    result('multi_patch', 'c6', el('file_diff', { path: abs('src/avg.ts'), total_lines: 2 }, cd('LEAK-FILE-BODY'))),
    // A write that failed (overwrite not set on a file that exists), a patch that failed, and a call the person refused.
    assistantMsg('', [
      call('write', 'c7', { file_path: abs('greet.js'), content: 'LEAK-FILE-BODY' }),
      call('patch', 'c8', { file_path: abs('missing.ts'), old_string: 'a', new_string: 'b' }),
      call('shell', 'c9', { command: 'rm -rf build' }),
      call('remove', 'c10', { path: abs('old.txt') }),
      call('undo', 'c11', { path: abs('scratch.ts') }),
      call('undo', 'c12', { path: abs('made.ts') }),
      call('undo', 'c13', { path: abs('keep.ts') }),
    ]),
    failed('write', 'c7'),
    failed('patch', 'c8'),
    result('shell', 'c9', el('permission_denied', {}, cd('User has denied the permission to execute this tool'))),
    result('remove', 'c10', el('file_removed', { path: 'old.txt', status: 'completed' })),
    result('undo', 'c11', el('file_undo', { path: abs('scratch.ts'), status: 'restored' }, cd('LEAK-FILE-BODY'))),
    result('undo', 'c12', el('file_undo', { path: abs('made.ts'), status: 'removed' }, cd('LEAK-FILE-BODY'))),
    result('undo', 'c13', el('file_undo', { path: abs('keep.ts'), status: 'no_changes' })),
    assistantMsg('', [
      call('shell', 'c14', { command: 'node test.js' }),
      call('shell', 'c15', { command: 'GREETING=hi node test.js' }),
      call('shell', 'c16', { command: "GREETING=' hi ' node test.js" }),
      call('shell', 'c17', { command: 'node slow.js' }),
      call('shell', 'c18', { command: 'npm run dev' }),
      call('shell', 'c19', { command: '   ' }),
    ]),
    result('shell', 'c14', shellOut('node test.js', 0)),
    result('shell', 'c15', shellOut('GREETING=hi node test.js', 0)),
    result('shell', 'c16', shellOut("GREETING=' hi ' node test.js", 1, 'expected hi', 'LEAK-TOOL-OUTPUT')),
    // c17: the process was killed by a signal (`status.code()` None): no exit_code attribute.
    result('shell', 'c17', shellOut('node slow.js', undefined)),
    // c18: no result at all (the session ended with it running).
    // c19: the shell tool refused the empty command: an error, no exit code.
    failed('shell', 'c19'),
    // A command whose output itself wrote a file (read off the command line).
    assistantMsg('', [call('shell', 'c20', { command: "sed -i 's/a/b/' src/sed.ts" })]),
    result('shell', 'c20', shellOut("sed -i 's/a/b/' src/sed.ts", 0)),
    // A plan the plan tool wrote, and the to-do list's second update (one completed, one new, one cancelled).
    assistantMsg('', [
      call('plan', 'c21', { plan_name: 'greet', version: 'v1', content: 'LEAK-PLAN' }),
      call('todo_write', 'c22', { todos: [todo('trim GREETING in greet.js', 'completed'), todo('run the linter', 'in_progress'), todo('make test.js pass with spaces', 'cancelled')] }),
      call('followup', 'c23', { question: 'Should GREETING be trimmed with trim()?' }),
      call('followup', 'c24', { question: 'LEAK-ANSWERED do you want the tests split in two files?' }),
      call('followup', 'c25', { question: 'should the README mention GREETING too?' }),
    ]),
    result('plan', 'c21', el('plan_created', { path: abs('plans/2026-12-20-greet-v1.md'), plan_name: 'greet', version: 'v1' })),
    result('todo_write', 'c22', el('todos_updated', { changes: 3 })),
    result('followup', 'c23', el('feedback', {}, 'User selected: yes')),
    result('followup', 'c24', el('feedback', {}, 'LEAK-ANSWERED feedback')),
    result('followup', 'c25', el('interrupted', {}, 'No feedback provided')),
    // Another prompt typed later in the same conversation, then the model's last words.
    userMsg('LEAK-RENDERED with checks', { Text: 'also add a test for empty input' }),
    assistantMsg('The test still reads GREETING untrimmed. Should test.js trim GREETING too?'),
  ];
}

/** The complete conversation row content of the story, adding prompts of Forge's own (summary, reminders, piped input). */
export function forgeStoryMessages(root: string): ForgeMsg[] {
  return [
    // Forge's own user-role messages before the prompt: no raw_content.
    userMsg('Use the following summary frames as the authoritative reference for all coding suggestions and decisions.\n\n## Summary\nLEAK-TOOL-OUTPUT'),
    userMsg('You have pending todo items that must be completed before finishing the task:\n\n- [PENDING] LEAK-TOOL-OUTPUT'),
    ...forgeStory(root),
    userMsg('LEAK-PIPED piped input', undefined, { droppable: true }),
  ];
}

/** One row of `conversations` for a message list, as Forge stores it. */
export function forgeContext(id: string, messages: ForgeMsg[], initiator?: string): string {
  return JSON.stringify({
    conversation_id: id,
    ...(initiator ? { initiator } : {}),
    messages: messages.map((m) => ({ message: m.text ? { text: m.text } : m.tool ? { tool: m.tool } : {} })),
  });
}

const q = (v: string): string => `'${v.replaceAll("'", "''")}'`;
const stamp = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '').slice(0, 23);

export interface ForgeRow {
  id: string;
  title?: string;
  workspace?: string;
  context?: string | null;
  created: number;
  updated?: number;
  metrics?: string;
}

/** The current `conversations` table (migrations through 2026-02-16) and its rows. */
export function forgeSql(rows: ForgeRow[]): string {
  return [
    'CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY NOT NULL, title TEXT, workspace_id BIGINT NOT NULL, context TEXT, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP, metrics TEXT);',
    ...rows.map((r) => {
      const ctx = r.context === undefined ? null : r.context === null ? null : q(r.context);
      const ws = forgeWorkspaceId(r.workspace ?? '/nowhere', process.platform);
      const signed = BigInt.asIntN(64, ws).toString();
      return `INSERT INTO conversations (conversation_id, title, workspace_id, context, created_at, updated_at, metrics) VALUES (${q(r.id)}, ${r.title === undefined ? 'NULL' : q(r.title)}, ${signed}, ${ctx ?? 'NULL'}, ${q(stamp(r.created))}, ${r.updated === undefined ? 'NULL' : q(stamp(r.updated))}, ${r.metrics ? q(r.metrics) : 'NULL'});`;
    }),
  ].join('\n');
}

/** Writes a `.forge.db` under `dir` with the rows. */
export async function writeForgeDb(dir: string, rows: ForgeRow[]): Promise<string | undefined> {
  const write = sqliteWriter();
  if (!write) return undefined;
  await mkdir(dir, { recursive: true });
  const db = path.join(dir, '.forge.db');
  write(db, forgeSql(rows));
  return db;
}

/** The rows of the story: the main session for `root`, another folder's, a task sub-agent's, and an empty one. */
export function forgeRows(root: string): ForgeRow[] {
  const t = FORGE_BASE;
  return [
    { id: FORGE_ID, title: 'GREETING in greet.js', workspace: root, context: forgeContext(FORGE_ID, forgeStoryMessages(root)), created: t, updated: t + 60_000 },
    { id: FORGE_TASK_ID, title: 'LEAK-TASK subtask', workspace: root, context: forgeContext(FORGE_TASK_ID, [userMsg('LEAK-TASK do the thing', { Text: 'LEAK-TASK do the thing' })], 'agent'), created: t + 30_000, updated: t + 90_000 },
    { id: FORGE_OTHER_ID, title: 'other folder', workspace: path.join(root, 'not-this-one'), context: forgeContext(FORGE_OTHER_ID, [userMsg('LEAK-OTHER', { Text: 'LEAK-OTHER' })]), created: t - 5000, updated: t + 100_000 },
    { id: FORGE_EMPTY_ID, title: 'empty', workspace: root, context: null, created: t - 10_000 },
  ];
}
