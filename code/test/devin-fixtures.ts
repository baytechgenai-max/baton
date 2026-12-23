import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Devin CLI sessions in the shapes its own store writes (npm `devin` 3000.18.2; pinned read-only from its binary's
 * strings, its docs and a session made in a scratch home through `devin acp`): the folder store's
 * `sessions/<id>/meta.json` + `log.jsonl` (`{ kind: "node", at, node: { id, parent_id, metadata, message } }`) and
 * the SQLite store's `sessions` and `message_nodes` rows. Every string a brief must never show is marked LEAK-*.
 */

export const DEVIN_ID = 'cheerful-diadem';
export const DEVIN_SECOND_ID = 'brisk-otter';

export const jsonl = (entries: unknown[]): string => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;

export interface DevinMeta {
  v: number;
  id: string;
  working_directory: string;
  backend_type: string;
  model: string;
  agent_mode: string;
  created_at: number;
  last_activity_at: number;
  title: string;
  hidden: boolean;
  main_chain_id: number;
  cogs_json: string;
}

export function devinMeta(cwd: string, id = DEVIN_ID, over: Partial<DevinMeta> = {}): DevinMeta {
  return {
    v: 1,
    id,
    working_directory: cwd,
    backend_type: 'windsurf',
    model: '',
    agent_mode: 'accept-edits',
    created_at: 1798000000,
    last_activity_at: 1798000300,
    title: 'Add a --port flag',
    hidden: false,
    main_chain_id: 0,
    cogs_json: '[]',
    ...over,
  };
}

/** One message node as the folder store writes it (`node.message` is `ChatMessageInner`). */
export interface DevinNode {
  id: number;
  parent_id: number | null;
  metadata?: Record<string, unknown> | null;
  message: Record<string, unknown>;
}

export function devinStory(cwd: string, outside = '/elsewhere/notes.txt'): DevinNode[] {
  const file = (rel: string) => path.join(cwd, rel);
  const nodes: DevinNode[] = [];
  let node = 0;
  let t = 1798000000;
  const add = (message: Record<string, unknown>, metadata: Record<string, unknown> | null = null): number => {
    const id = node++;
    t += 2;
    nodes.push({ id, parent_id: id === 0 ? null : id - 1, metadata, message });
    return id;
  };
  const user = (text: string, isUser: boolean, mid = `m-u-${node}`) =>
    add({
      message_id: mid,
      role: 'user',
      content: text,
      metadata: { num_tokens: null, is_user_input: isUser, request_id: null, metrics: null, finish_reason: null, created_at: new Date(t * 1000).toISOString(), from_event_id: `ev-${node}`, telemetry: { source: isUser ? 'user' : 'system', operation: 'unknown' } },
    });
  const tool = (id: string, content: string, meta: Record<string, unknown> = {}) =>
    add({
      message_id: `m-t-${node}`,
      role: 'tool',
      tool_call_id: id,
      content,
      metadata: { num_tokens: null, is_user_input: null, request_id: null, metrics: null, finish_reason: null, created_at: new Date(t * 1000).toISOString(), ...meta },
    });
  const call = (id: string, name: string, args: unknown) => ({ id, function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
  const assistant = (content: string, toolCalls: unknown[] = [], extra: Record<string, unknown> = {}) =>
    add({
      message_id: `m-a-${node}`,
      role: 'assistant',
      content,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      ...extra,
      metadata: { num_tokens: 10, is_user_input: null, request_id: 'req', metrics: null, finish_reason: 'tool_calls', created_at: new Date(t * 1000).toISOString() },
    });

  // System context (never read) and the person's first prompt.
  add({ message_id: 'm-sys-0', role: 'system', content: '<system_info>\nLEAK-SYSTEM\n</system_info>', metadata: { num_tokens: null, is_user_input: null, created_at: new Date(t * 1000).toISOString(), telemetry: { source: 'system', operation: 'unknown' } } });
  const firstPrompt = user('Add a --port flag to the server, default 8080, and make the tests pass.\n<system-reminder>LEAK-REMINDER</system-reminder>', true, 'm-u-first');

  // todo_write: the whole list each call.
  assistant('', [call('t1', 'todo_write', { todos: [
    { content: 'Parse --port in the CLI', status: 'completed' },
    { content: 'Update the server tests', status: 'in_progress' },
    { content: 'Document the flag in the README', status: 'pending' },
  ] })]);
  tool('t1', 'Updated plan');

  // edit (old_string / new_string / replace_all), with reasoning that must not be read.
  assistant('', [call('t2', 'edit', { file_path: file('src/server.js'), old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY 2', replace_all: false })], {
    reasoning_details: [{ thinking: 'LEAK-REASONING', signature: 'x', signature_type: 'sig', is_stale: false }],
  });
  tool('t2', 'Edited src/server.js');

  // write (a new file).
  assistant('', [call('t3', 'write', { file_path: file('src/port.js'), content: 'LEAK-FILE-BODY' })]);
  tool('t3', 'Wrote 12 bytes');

  // A failed edit: nothing changed.
  assistant('', [call('t4', 'edit', { file_path: file('src/missing.js'), old_string: 'a', new_string: 'b' })]);
  tool('t4', 'File does not exist.', { is_error: true, extensions: { 'chisel/tool_failure': { reason: 'ToolError' } } });

  // An edit outside the repository.
  assistant('', [call('t5', 'write', { file_path: outside, content: 'LEAK-FILE-BODY' })]);
  tool('t5', 'Wrote 12 bytes');

  // exec: a failed run states its exit code in the result text.
  assistant('', [call('t6', 'exec', { command: 'npm test', workdir: cwd })]);
  tool('t6', 'Command: npm test\nCWD: ' + cwd + '\nExit code: 1\nOutput:\nLEAK-TOOL-OUTPUT');

  // exec: a clean run.
  assistant('', [call('t7', 'exec', { command: 'npm run lint' })]);
  tool('t7', 'Command: npm run lint\nExit code: 0\nOutput:\nLEAK-TOOL-OUTPUT');

  // A background run and a foreground run with no result: how they ended is not recorded.
  assistant('', [call('t8', 'exec', { command: 'npm run watch', run_in_background: true })]);
  tool('t8', 'Started background shell');
  assistant('', [call('t9', 'exec', { command: 'npm run build' })]);

  // apply_patch (Codex's envelope) and its result.
  assistant('', [call('t10', 'apply_patch', { patch: '*** Begin Patch\n*** Add File: src/patch.js\n+export const x = 1;\n*** Update File: src/server.js\n@@\n-a\n+b\n*** Delete File: src/old.js\n*** End Patch' })]);
  tool('t10', 'Done');

  // ask_user_question: one answered (answers recorded in the call's input), one still open.
  assistant('', [call('t11', 'ask_user_question', { questions: [{ question: 'Use yargs or parseArgs?', header: 'Parser', options: [{ label: 'yargs', description: 'dep' }, { label: 'parseArgs', description: 'built in' }], multi_select: false }], answers: [{ question_index: 0, selected: ['parseArgs'], custom_text: '' }] })]);
  tool('t11', '{"answers":[{"selected":["parseArgs"]}]}');
  assistant('', [call('t12', 'ask_user_question', { questions: [{ question: 'Which port range is allowed here?', header: 'Range', options: [], multi_select: false }] })]);

  // The model's last words, with a question.
  assistant('Should the port flag also work for --host?');

  // Context the CLI injected (a user message without is_user_input): not the person's prompt.
  user('LEAK-REMINDER context the CLI injected', false, 'm-u-injected');

  // The person's second prompt.
  user('Also keep the old behaviour behind a flag.', true, 'm-u-second');

  // exec whose exit code is in the result metadata (no "Exit code" line in the text).
  assistant('', [call('t13', 'exec', { command: 'npm run typecheck' })]);
  tool('t13', 'LEAK-TOOL-OUTPUT', { extensions: { 'chisel/terminal_output': { exit_code: 2, native_result: 'LEAK-TOOL-OUTPUT' } } });

  // update_plan: replaces the to-do list (last plan wins).
  assistant('', [call('t14', 'update_plan', { explanation: 'Old flag first', plan: [
    { step: 'Keep the old behaviour behind a flag', status: 'in_progress' },
    { step: 'Run the full test suite', status: 'pending' },
  ] })]);
  tool('t14', 'Updated plan');

  // A tool call in the older { id, name, arguments } shape and an MCP tool; both count, neither changes files.
  assistant('', [{ id: 't15', name: 'read', arguments: JSON.stringify({ file_path: file('src/LEAK-READ.js') }) }]);
  tool('t15', 'LEAK-TOOL-OUTPUT');
  assistant('', [call('t16', 'mcp__github__search_issues', { query: 'LEAK-REMINDER' })]);
  tool('t16', 'LEAK-TOOL-OUTPUT');

  // A compaction copy of the first prompt under a new node (same message_id): read once.
  const copy = node++;
  t += 2;
  nodes.push({
    id: copy,
    parent_id: copy - 1,
    metadata: { summarized_from: null, num_tokens_preceding: null, is_system_prefix: null, extensions: { 'compact/prior_node_ids': [firstPrompt] } },
    message: nodes[firstPrompt]!.message,
  });

  // The model's last words (the open question above is the one in this text).
  assistant('Which flag name do you prefer?');
  return nodes;
}

/** Write a Devin CLI folder-store session: `<data>/cli/sessions/<id>/meta.json` and `log.jsonl` (data = BATON_DEVIN_DIR). */
export async function writeDevinSession(dataDir: string, cwd: string, id: string, nodes: DevinNode[], meta: Partial<DevinMeta> = {}): Promise<string> {
  const dir = path.join(dataDir, 'cli', 'sessions', id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(devinMeta(cwd, id, meta), null, 2));
  let at = 1798000000;
  const lines = nodes.map((n) => {
    at += 2;
    return JSON.stringify({ kind: 'node', at, node: n });
  });
  const file = path.join(dir, 'log.jsonl');
  await writeFile(file, `${lines.join('\n')}\n`);
  return file;
}

/** The SQL statements that create Devin CLI's SQLite store (its own schema: `sessions`, `message_nodes`). */
export function devinDbSql(cwd: string, id: string, nodes: DevinNode[], meta: Partial<DevinMeta> = {}): string {
  const m = devinMeta(cwd, id, meta);
  const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;
  const out: string[] = [
    `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);`,
    `CREATE TABLE IF NOT EXISTS message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT, UNIQUE(session_id, node_id));`,
    `INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, main_chain_id, hidden) VALUES (${q(m.id)}, ${q(m.working_directory)}, ${q(m.backend_type)}, ${q(m.model)}, ${q(m.agent_mode)}, ${m.created_at}, ${m.last_activity_at}, ${q(m.title)}, ${m.main_chain_id}, ${m.hidden ? 1 : 0});`,
  ];
  for (const n of nodes) {
    out.push(`INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES (${q(m.id)}, ${n.id}, ${n.parent_id === null ? 'NULL' : n.parent_id}, ${q(JSON.stringify(n.message))}, ${m.created_at + n.id * 2}, ${n.metadata ? q(JSON.stringify(n.metadata)) : 'NULL'});`);
  }
  return out.join('\n');
}

/** Write a Devin CLI SQLite store at `<data>/cli/sessions.db`; false when no SQLite writer is here. */
export async function writeDevinDb(dataDir: string, cwd: string, id: string, nodes: DevinNode[], meta: Partial<DevinMeta> = {}): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  const cli = path.join(dataDir, 'cli');
  await mkdir(cli, { recursive: true });
  const file = path.join(cli, 'sessions.db');
  write(file, devinDbSql(cwd, id, nodes, meta));
  return file;
}
