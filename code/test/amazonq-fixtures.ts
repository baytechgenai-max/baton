import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic Amazon Q Developer CLI conversations for the brief tests, written by hand in the shapes Amazon Q's
 * public source defines (github.com/aws/amazon-q-developer-cli, tag v1.19.7, commit cf39ab6: src/database/mod.rs,
 * src/cli/chat/conversation.rs and message.rs, src/cli/chat/tools; see src/amazonq-session.ts). No real Amazon Q
 * session was captured, and Amazon Q was not installed or run. Strings marked LEAK must never reach a brief.
 *
 * The database is `<data dir>/amazon-q/data.sqlite3` (BATON_AMAZONQ_DIR names the amazon-q folder in tests): the
 * `conversations (key, value)` table keyed by the folder Amazon Q ran in, holding the JSON of ConversationState.
 */

export const AMAZONQ_ID = '8c4f1a2b-3d5e-4f6a-9b7c-1e0d2c3b4a59';
export const AMAZONQ_FOLDER_ID = '2a7e9c10-4b3d-4e5f-8a6b-0c1d2e3f4a55';
export const AMAZONQ_EMPTY_ID = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c66';
export const AMAZONQ_OTHER_ID = '7f6e5d4c-3b2a-4f1e-9d8c-7b6a5f4e3d22';
/** 2026-12-20T10:00:00Z in Unix milliseconds, the fixture's clock. */
export const AMAZONQ_BASE_MS = Date.UTC(2026, 11, 20, 10, 0, 0);

type Json = Record<string, unknown>;

const iso = (ms: number): string => new Date(ms).toISOString();

/** A UserMessage whose content is one of Amazon Q's three shapes. */
function user(at: number, content: Json, cwd: string, extra: Json = {}): Json {
  return {
    additional_context: '',
    env_context: { env_state: { operating_system: 'macos', current_working_directory: cwd, environment_variables: [] } },
    content,
    timestamp: iso(at),
    images: null,
    ...extra,
  };
}

const prompt = (at: number, cwd: string, text: string): Json => user(at, { Prompt: { prompt: text } }, cwd);

const results = (at: number, cwd: string, list: Json[]): Json => user(at, { ToolUseResults: { tool_use_results: list } }, cwd);

const cancelled = (at: number, cwd: string, promptText: string, list: Json[]): Json =>
  user(at, { CancelledToolUses: { prompt: promptText, tool_use_results: list } }, cwd);

const ok = (id: string, ...content: Json[]): Json => ({ tool_use_id: id, content, status: 'Success' });
const failed = (id: string, text: string): Json => ({ tool_use_id: id, content: [{ Text: text }], status: 'Error' });
const textBlock = (text: string): Json => ({ Text: text });
const jsonBlock = (value: unknown): Json => ({ Json: value });

const bashOk = (id: string, exit: number, stdout = 'LEAK-TOOL-OUTPUT', stderr = ''): Json =>
  ok(id, jsonBlock({ exit_status: String(exit), stdout, stderr }));

const use = (id: string, name: string, args: Json): Json => ({ id, name, orig_name: name, args, orig_args: args });

const toolUse = (at: number, text: string, toolUses: Json[]): Json => ({ ToolUse: { message_id: `m-${at}`, content: text, tool_uses: toolUses } });
const response = (text: string): Json => ({ Response: { message_id: `m-r-${text.length}`, content: text } });

const entry = (u: Json, a: Json, start: number, end: number): Json => ({
  user: u,
  assistant: a,
  request_metadata: {
    request_id: 'req-LEAK-REQUEST',
    message_id: 'msg-1',
    request_start_timestamp_ms: start,
    stream_end_timestamp_ms: end,
    time_to_first_chunk: null,
    time_between_chunks: [],
    user_prompt_length: 10,
    response_size: 10,
    chat_conversation_type: null,
    tool_use_ids_and_names: [],
    model_id: 'LEAK-MODEL',
    message_meta_tags: [],
  },
});

const todoState = (tasks: { task_description: string; completed: boolean }[]): string =>
  `TODO LIST STATE: ${JSON.stringify({ tasks, description: 'Trim the greeting', context: ['LEAK-CONTEXT'], modified_files: [], id: '1770000000000' })}\n\n ID: 1770000000000`;

/** The saved ConversationState of the story: prompts, a to-do list, applied and failed writes, refusals, every way a command ends. */
export function amazonqStoryState(root: string, id = AMAZONQ_ID): Json {
  const abs = (p: string) => path.join(root, p);
  const t = (s: number) => AMAZONQ_BASE_MS + s * 1000;
  const history: Json[] = [
    // Prompt 1: reads greet.js and makes a to-do list and greet.js.
    entry(
      prompt(t(0), root, 'Make greet() trim GREETING, then run the tests.'),
      toolUse(t(1), 'I will look at greet.js first.', [
        use('r1', 'fs_read', { operations: [{ mode: 'Line', target_file: abs('greet.js') }] }),
        use('u1', 'todo_list', { command: 'create', tasks: ['read greet.js', 'trim GREETING', 'run the tests'], todoListDescription: 'Trim the greeting' }),
        use('u2', 'fs_write', { command: 'create', path: abs('greet.js'), file_text: 'LEAK-FILE-BODY module.exports = () => (process.env.GREETING ?? "hi").trim();', summary: 'write greet.js' }),
      ]),
      t(1),
      t(2),
    ),
    // The tool results of that round: fs_read's output is never read; the todo list state is the first plan.
    entry(
      results(t(3), root, [
        ok('r1', textBlock('LEAK-TOOL-OUTPUT'), jsonBlock({ file: 'LEAK-FILE-BODY' })),
        ok(
          'u1',
          textBlock(
            todoState([
              { task_description: 'read greet.js', completed: false },
              { task_description: 'trim GREETING', completed: false },
              { task_description: 'run the tests', completed: false },
            ]),
          ),
        ),
        ok('u2', textBlock('')),
      ]),
      // An edit, a failed edit, commands that ran, were blocked, invalid or failed, a second write, a todo complete.
      toolUse(t(4), '', [
        use('u3', 'fs_write', { command: 'str_replace', path: abs('greet.js'), old_str: 'LEAK-FILE-BODY', new_str: 'LEAK-FILE-BODY', summary: 'trim' }),
        use('u4', 'fs_write', { command: 'str_replace', path: abs('missing.js'), old_str: 'a', new_str: 'b' }),
        use('c1', 'execute_bash', { command: 'node test.js', summary: 'run tests' }),
        use('c2', 'execute_bash', { command: 'echo hi > out.txt' }),
        use('c4', 'execute_bash', { command: 'npm run build' }),
        use('c5', 'execute_bash', { command: 'npm run hooks' }),
        use('c6', 'execute_bash', { command: 'sleep 900' }),
        use('u6', 'todo_list', { command: 'complete', completedIndices: [0, 1], contextUpdate: 'LEAK-CONTEXT', modifiedFiles: null, currentId: '1770000000000' }),
        use('u7', 'fs_write', { command: 'create', path: abs('docs/usage.md'), file_text: 'LEAK-FILE-BODY' }),
        use('c7', 'execute_bash', { command: 'ls dist' }),
        use('u8', 'fs_write', { command: 'append', path: abs('lib/util.js'), new_str: 'LEAK-FILE-BODY' }),
        use('u9', 'fs_write', { command: 'insert', path: 'notes.md', insert_line: 0, new_str: 'LEAK-FILE-BODY' }),
      ]),
      t(4),
      t(5),
    ),
    entry(
      results(t(6), root, [
        ok('u3', textBlock('')),
        failed('u4', 'An error occurred processing the tool: \nno occurrences of "LEAK-FILE-BODY" were found'),
        bashOk('c1', 1, 'LEAK-TOOL-OUTPUT', 'not ok'),
        bashOk('c2', 0),
        failed('c4', 'Failed to validate tool parameters: bad arguments'),
        failed('c5', 'PreToolHook blocked the tool execution: LEAK-TOOL-OUTPUT'),
        failed('c6', 'An error occurred processing the tool: \ncommand timed out'),
        ok(
          'u6',
          textBlock(
            todoState([
              { task_description: 'read greet.js', completed: true },
              { task_description: 'trim GREETING', completed: true },
              { task_description: 'run the tests', completed: false },
            ]),
          ),
        ),
        ok('u7', textBlock('')),
        bashOk('c7', 0),
        ok('u8', textBlock('')),
        ok('u9', textBlock('')),
      ]),
      // Two calls the person then refuses.
      toolUse(t(7), '', [
        use('u5', 'fs_write', { command: 'create', path: abs('denied.js'), file_text: 'LEAK-FILE-BODY' }),
        use('c3', 'execute_bash', { command: 'git push --force origin main' }),
      ]),
      t(7),
      t(8),
    ),
    // The refusal: CancelledToolUses carries the person's denial text, which is not a prompt, and cancelled results.
    entry(
      cancelled(t(9), root, 'I deny this tool request. Ask a follow up question clarifying the expected action', [
        failed('u5', 'Tool use was cancelled by the user'),
        failed('c3', 'Tool use was cancelled by the user'),
      ]),
      response('I have not run those. What next?'),
      t(9),
      t(10),
    ),
    // Prompt 2, and a last command with no result: the saved state was written while it ran.
    entry(
      prompt(t(11), root, 'Also keep the old behaviour behind a flag.'),
      toolUse(t(12), 'I updated greet.js and the tests pass. Should test.js trim GREETING too?', [
        use('c8', 'execute_bash', { command: 'npm run serve', summary: 'serve' }),
        use('u10', 'fs_read', { operations: [{ mode: 'Line', target_file: abs('test.js') }] }),
      ]),
      t(12),
      t(13),
    ),
  ];
  return {
    conversation_id: id,
    next_message: null,
    history,
    valid_history_range: [0, history.length],
    transcript: ['> LEAK-TRANSCRIPT'],
    tools: {},
    context_manager: null,
    context_message_length: null,
    latest_summary: null,
    mcp_enabled: true,
  };
}

/** The SQL for a database holding these conversations (key = folder), plus other tables Amazon Q always has. */
export function amazonqSql(rows: { key: string; state: Json }[]): string {
  const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
  return [
    'CREATE TABLE migrations (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, migration_time INTEGER NOT NULL);',
    'CREATE TABLE state (key TEXT PRIMARY KEY, value BLOB);',
    "CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT);",
    'CREATE TABLE conversations (key TEXT PRIMARY KEY, value TEXT);',
    "INSERT INTO state (key, value) VALUES ('telemetryClientId', 'LEAK-SECRET');",
    ...rows.map((r) => `INSERT INTO conversations (key, value) VALUES (${q(r.key)}, ${q(JSON.stringify(r.state))});`),
    '',
  ].join('\n');
}

/** Write `<dataDir>/data.sqlite3` (dataDir is the amazon-q folder itself, as BATON_AMAZONQ_DIR names it). */
export async function writeAmazonQDb(dataDir: string, rows: { key: string; state: Json }[]): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, 'data.sqlite3');
  write(file, amazonqSql(rows));
  return file;
}
