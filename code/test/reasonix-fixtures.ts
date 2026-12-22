import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Reasonix sessions, in the shapes of Reasonix's own session files (esengine/DeepSeek-Reasonix, studio
 * v2.61.0, commit cd20bb5: `internal/contract/provider/provider.go` `Message` / `ToolCall`, `internal/contract/provider/
 * local_metadata.go` `ToolExecution` / `ToolFailure`, `internal/state/store/session.go` sidecar names,
 * `internal/state/sessionstore/save.go` checkpoints and `session_events.go` native replace/append records, and the
 * tools in `internal/tools/builtin/`). Reasonix was not run to make them. Every `LEAK-*` text is something a brief
 * must never carry (reasoning, tool output, file contents, the model's chatter, Reasonix's own context).
 */

export const REASONIX_ID = 'rxn-story-0001';
export const REASONIX_SECOND_ID = 'rxn-second-0002';
export const REASONIX_MODEL = 'deepseek-flash';

/** 2026-12-20 10:mm:ss UTC as unix milliseconds (provider.Message.createdAt). */
export const at = (m: number, s = 0): number => Date.UTC(2026, 11, 20, 10, m, s);

/** The transcript file name Reasonix gives a session (`sessionstore.NewSessionPath`): <UTC timestamp>-<model>.jsonl. */
export const reasonixFileName = (m: number, model = REASONIX_MODEL): string => `20261220-10${String(m).padStart(2, '0')}00.000000000-${model}.jsonl`;

type Rec = Record<string, unknown>;

const user = (id: string, content: string, extra: Rec = {}): Rec => ({ role: 'user', id, content, createdAt: at(1), ...extra });
const tool = (id: string, callId: string, name: string, content: string, extra: Rec = {}): Rec => ({ role: 'tool', id, content, tool_call_id: callId, name, ...extra });
const call = (id: string, name: string, args: unknown): Rec => ({ id, name, arguments: JSON.stringify(args) });
const assistant = (id: string, extra: Rec = {}): Rec => ({ role: 'assistant', id, workDurationMs: 12, ...extra });

export const MID_TURN_STEER = '[Mid-turn steer queued by the user. Do not treat this as a new task; use it only as additional guidance for the current task after completing the current step.]';
export const HOST_NOTICE = '[Mid-turn notice from the host runtime; the user did not send this. Do not treat this as a new task or as a message to answer; use it only as additional guidance for the current task after completing the current step.]';

/**
 * The main story, in `root`: a host session-context snapshot and a synthetic compaction summary (not prompts); two
 * prompts whose content carries the host's <workspace> and <response-language> blocks and whose raw_content is the
 * person's words; a mid-turn steer and a host notice; an edit, a write that overwrote and one that changed nothing, a
 * multi_edit, a move, a delete_range, a delete_symbol, a failed edit and a read; bash runs (exit 0, exit 2, timed out,
 * started in the background, not run, refused); two todo_write calls; and an ask with no answer, then the model's
 * last words with a question.
 */
export function reasonixStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  const ws = `<workspace>\nCurrent workspace: ${JSON.stringify(root)}. Shell commands start there and every tool resolves relative paths from it.\nVersion control: git repository.\n</workspace>`;
  const rl = '<response-language>\nReply in English.\n</response-language>';
  const todo1 = [
    { content: 'Trim GREETING in greet.js', status: 'completed', level: 0, step_id: 'plan_step_01' },
    { content: 'Cover GREETING=" hi " in test.js', status: 'in_progress', level: 1, step_id: 'plan_step_02' },
    { content: 'Write the README', status: 'pending', level: 1, step_id: 'plan_step_03' },
  ];
  const todo2 = [
    { content: 'Trim GREETING in greet.js', status: 'completed', level: 0, step_id: 'plan_step_01' },
    { content: 'Cover GREETING=" hi " in test.js', status: 'completed', level: 1, step_id: 'plan_step_02' },
    { content: 'Run the suite', status: 'in_progress', level: 1, step_id: 'plan_step_04' },
  ];
  return [
    { role: 'system', id: 'sys', content: 'You are Reasonix, a coding agent. LEAK-SYSTEM' },
    user('ctx', `<session-context version="1">\n## Workspace\n\nCurrent workspace: ${JSON.stringify(root)}\nLEAK-CONTEXT\n</session-context>`, { host_authored: true, createdAt: at(0) }),
    user('u1', `${ws}\n\n${rl}\n\nMake greet() trim GREETING, then run the tests.`, { raw_content: 'Make greet() trim GREETING, then run the tests.', createdAt: at(1) }),
    assistant('a1', { content: 'Should the flag default to on?', createdAt: at(1, 2) }),
    user('u2', `Also keep the old behaviour behind a flag.`, { raw_content: 'Also keep the old behaviour behind a flag.', createdAt: at(2) }),
    user('u3', '<compaction-summary>\nLEAK-SUMMARY\n</compaction-summary>', { createdAt: at(2, 10) }),
    user('u4', `${MID_TURN_STEER}\nActually also check lint.`, { createdAt: at(2, 20) }),
    user('u5', `${HOST_NOTICE}\nThe last tool failed.`, { createdAt: at(2, 25) }),
    // Reasoning is never read; the text is the model's chatter; the edit changes greet.js.
    assistant('a2', {
      content: 'LEAK-AGENT-CHATTER: editing greet.js now.',
      reasoning_content: 'LEAK-REASONING',
      createdAt: at(3),
      tool_calls: [
        call('c1', 'edit_file', { path: j('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()' }),
        call('c2', 'write_file', { path: j('test.js'), content: 'LEAK-FILE-BODY' }),
        call('c3', 'write_file', { path: j('same.txt'), content: 'unchanged' }),
        call('c4', 'multi_edit', { path: j('lib.js'), edits: [{ old_string: 'a', new_string: 'b' }] }),
        call('c5', 'move_file', { source_path: j('old.js'), destination_path: j('new.js') }),
        call('c6', 'delete_range', { path: j('big.js'), start_anchor: 'a', end_anchor: 'b' }),
        call('c7', 'delete_symbol', { path: j('sym.go'), symbol: 'Old' }),
        call('c8', 'edit_file', { path: j('nope.js'), old_string: 'x', new_string: 'y' }),
        call('c9', 'read_file', { path: j('greet.js') }),
        call('c10', 'notebook_edit', { path: j('nb.ipynb'), edit_mode: 'replace' }),
      ],
    }),
    tool('t1', 'c1', 'edit_file', 'edited greet.js\nLEAK-TOOL-OUTPUT', { createdAt: at(3, 1) }),
    tool('t2', 'c2', 'write_file', `wrote 120 bytes to ${j('test.js')}`, { createdAt: at(3, 1) }),
    tool('t3', 'c3', 'write_file', `${j('same.txt')} already contains the exact content; no changes made`, { createdAt: at(3, 1) }),
    tool('t4', 'c4', 'multi_edit', `multi_edit ${j('lib.js')}: 1 edits applied (1 total replacements)`, { createdAt: at(3, 1) }),
    tool('t5', 'c5', 'move_file', `moved ${j('old.js')} to ${j('new.js')}`, { createdAt: at(3, 1) }),
    tool('t6', 'c6', 'delete_range', 'deleted 2 lines in big.js\nLEAK-DIFF', { createdAt: at(3, 1) }),
    tool('t7', 'c7', 'delete_symbol', 'deleted Old from sym.go', { createdAt: at(3, 1) }),
    tool('t8', 'c8', 'edit_file', 'old_string not found in nope.js', { tool_failure: { refusalCode: '', blocked: false }, createdAt: at(3, 1) }),
    tool('t9', 'c9', 'read_file', '1→LEAK-FILE-BODY\n', { createdAt: at(3, 1) }),
    tool('t10', 'c10', 'notebook_edit', 'edited nb.ipynb', { createdAt: at(3, 1) }),
    assistant('a3', {
      createdAt: at(4),
      tool_calls: [
        call('b1', 'bash', { command: 'npm test' }),
        call('b2', 'bash', { command: 'node test.js' }),
        call('b3', 'bash', { command: 'sleep 999' }),
        call('b4', 'bash', { command: 'npm run watch' }),
        call('b5', 'bash', { command: 'rm -rf /' }),
        call('b6', 'bash', { command: 'echo hi' }),
      ],
    }),
    tool('tb1', 'b1', 'bash', 'ok\nLEAK-TOOL-OUTPUT', { tool_execution: { kind: 'shell', shell: 'bash', state: 'completed', exitCode: 0 }, createdAt: at(4, 1) }),
    tool('tb2', 'b2', 'bash', 'AssertionError\nLEAK-TOOL-OUTPUT', { tool_execution: { kind: 'shell', shell: 'bash', state: 'failed', exitCode: 2 }, createdAt: at(4, 1) }),
    tool('tb3', 'b3', 'bash', 'timed out', { tool_execution: { kind: 'shell', shell: 'bash', state: 'timed_out', failurePhase: 'timeout' }, createdAt: at(4, 1) }),
    tool('tb4', 'b4', 'bash', 'Started background job "j1".', { tool_execution: { kind: 'shell', shell: 'bash', state: 'background_started', jobId: 'j1' }, createdAt: at(4, 1) }),
    tool('tb5', 'b5', 'bash', 'refused', { tool_failure: { refusalCode: 'permission.denied', blocked: true }, tool_execution: { kind: 'shell', shell: 'bash', state: 'not_run' }, createdAt: at(4, 1) }),
    tool('tb6', 'b6', 'bash', 'hi\nLEAK-TOOL-OUTPUT', { tool_execution: { kind: 'shell', shell: 'bash', state: 'completed', exitCode: 0 }, createdAt: at(4, 1) }),
    assistant('a4', { createdAt: at(5), tool_calls: [call('td1', 'todo_write', { todos: todo1 })] }),
    tool('ttd1', 'td1', 'todo_write', 'Todos updated: 3 total — 1 completed, 1 in progress, 1 pending.', { createdAt: at(5, 1) }),
    assistant('a5', { createdAt: at(6), tool_calls: [call('td2', 'todo_write', { todos: todo2 })] }),
    tool('ttd2', 'td2', 'todo_write', 'Todos updated: 3 total — 2 completed, 1 in progress, 0 pending.', { createdAt: at(6, 1) }),
    assistant('a6', { createdAt: at(7), tool_calls: [call('q1', 'ask', { questions: [{ header: 'Lint', question: 'Run lint on the changed files?', options: [{ label: 'Yes' }, { label: 'No' }] }] })] }),
    assistant('a7', { content: 'Should test.js trim GREETING too?', createdAt: at(8) }),
  ];
}

/** A transcript's JSONL text: one provider message per line. */
export const jsonl = (messages: Rec[]): string => messages.map((m) => JSON.stringify(m)).join('\n') + '\n';

/** The `.meta` sidecar Reasonix writes beside a transcript (`sessionstore.BranchMeta`). */
export function branchMeta(id: string, root: string, extra: Rec = {}): string {
  return JSON.stringify({ id, created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:08:00Z', scope: 'project', workspace_root: root, model: REASONIX_MODEL, turns: 2, preview: 'Make greet() trim GREETING', ...extra });
}

/**
 * The native event log (`<stem>.events.jsonl`, schema 3) of a session whose transcript is `messages`: one `replace`
 * with the first `prefix` messages, then `append` records for the rest, at their message indexes.
 */
export function nativeEvents(messages: Rec[], prefix = 3): string {
  const rec = (type: string, messages: Rec[], index?: number): string =>
    JSON.stringify({ schema_version: 3, type, ...(index !== undefined ? { message_index: index } : {}), messages, created_at: '2026-12-20T10:00:00Z' });
  const lines = [rec('replace', messages.slice(0, prefix))];
  for (let i = prefix; i < messages.length; i++) lines.push(rec('append', [messages[i]!], i));
  return lines.join('\n') + '\n';
}

/** Write a Reasonix transcript (and sidecars) in `dir`; returns the transcript path. */
export async function writeReasonixSession(
  dir: string,
  root: string,
  opts: { id?: string; name?: string; messages: Rec[]; meta?: boolean; events?: string; superseded?: boolean } = { messages: [] },
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const name = opts.name ?? reasonixFileName(1);
  const file = path.join(dir, name);
  await writeFile(file, jsonl(opts.messages));
  if (opts.meta !== false) await writeFile(`${file}.meta`, branchMeta(opts.id ?? REASONIX_ID, root, opts.superseded ? { superseded: true } : {}));
  if (opts.events !== undefined) await writeFile(`${file.slice(0, -'.jsonl'.length)}.events.jsonl`, opts.events);
  return file;
}
