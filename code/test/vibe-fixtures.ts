import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Mistral Vibe sessions, in the shapes of Mistral Vibe v3.2.7 (commit c3b1461): the Unified session store
 * (`logs/session/unified/<id>/CURRENT` -> `generations/<gen>/manifest.json` + `checkpoint.json` + `chunks/`, the
 * checkpoint's `context.messages` in the Core wire format) and the Vibe 2.0+ folder (`session_<date>_<short id>/meta.json`
 * + `messages.jsonl`, one `LLMMessage` per line). Vibe was not run to make them. Every `LEAK-*` text is something a
 * brief must never carry (reasoning, tool output, file contents, the model's other words).
 */

export const VIBE_ID = '7b2e4f10-3c5d-4a6e-9f81-2a3b4c5d6e7f';
export const VIBE_UNIFIED_ID = '3c9d8e7f-6a5b-4c3d-8e2f-1a0b9c8d7e6f';

type Rec = Record<string, unknown>;

/** A Vibe 2.0+ `messages.jsonl` line. */
const line = (role: string, extra: Rec = {}): Rec => ({ role, content: '', message_id: 'm-' + Math.random().toString(36).slice(2, 8), ...extra });
const userMsg = (text: string, extra: Rec = {}): Rec => ({ role: 'user', content: text, input_text: text, message_id: 'u-' + Math.random().toString(36).slice(2, 8), ...extra });
const assistantCall = (...calls: [string, string, unknown][]): Rec => ({
  role: 'assistant',
  content: '',
  message_id: 'a-' + Math.random().toString(36).slice(2, 8),
  tool_calls: calls.map(([id, name, args]) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })),
});
const assistantText = (text: string): Rec => ({ role: 'assistant', content: text, message_id: 'a-' + Math.random().toString(36).slice(2, 8) });
const toolMsg = (id: string, name: string, content: string, toolResult?: Rec): Rec => ({
  role: 'tool',
  content,
  tool_call_id: id,
  name,
  message_id: 't-' + Math.random().toString(36).slice(2, 8),
  ...(toolResult ? { tool_result: { output: {}, duration: 0.1, cancelled: false, ...toolResult } } : {}),
});

/** The legacy (Vibe 2.0+) story in `root`: prompts, todos, edits, commands with every outcome, questions. */
export function vibeLegacyStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  return [
    line('system', { content: 'LEAK-SYSTEM-PROMPT' }),
    userMsg('Make greet() trim GREETING, then run the tests.'),
    userMsg('LEAK-INJECTED-NOTE', { injected: true }),
    assistantCall(['c1', 'todo', { action: 'write', todos: [{ id: '1', content: 'read greet.js', status: 'completed', priority: 'medium' }, { id: '2', content: 'trim GREETING', status: 'in_progress', priority: 'medium' }, { id: '3', content: 'run the tests', status: 'pending', priority: 'medium' }, { id: '4', content: 'dropped idea', status: 'cancelled', priority: 'low' }] }]),
    toolMsg('c1', 'todo', 'Updated 4 todos', { output: { verb: 'Updated', todos: [{ id: '1', content: 'read greet.js', status: 'completed' }, { id: '2', content: 'trim GREETING', status: 'in_progress' }, { id: '3', content: 'run the tests', status: 'pending' }, { id: '4', content: 'dropped idea', status: 'cancelled' }], total_count: 4 } }),
    assistantCall(['c2', 'read_file', { file_path: j('greet.js') }]),
    toolMsg('c2', 'read_file', 'LEAK-FILE-BODY', { output: { file_path: j('greet.js'), content: 'LEAK-FILE-BODY' } }),
    assistantCall(['c3', 'edit', { file_path: j('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()', replace_all: false }]),
    toolMsg('c3', 'edit', 'File edited', { output: { file: j('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()' } }),
    // Failed edit: not a change.
    assistantCall(['c4', 'edit', { file_path: j('src', 'missing.js'), old_string: 'a', new_string: 'b' }]),
    toolMsg('c4', 'edit', '<tool_error>File not found: LEAK-ERROR</tool_error>', { output: {} }),
    assistantCall(['c5', 'write_file', { file_path: j('test', 'trim.test.js'), content: 'LEAK-FILE-BODY\n' }]),
    toolMsg('c5', 'write_file', 'Wrote file', { output: { file_path: j('test', 'trim.test.js'), bytes_written: 15, content: 'LEAK-FILE-BODY' } }),
    assistantCall(['c6', 'bash', { command: 'node test.js', timeout: 60 }]),
    toolMsg('c6', 'bash', 'LEAK-TOOL-OUTPUT', { output: { command: 'node test.js', shell: '/bin/bash', exit_code: 0, stdout: 'LEAK-TOOL-OUTPUT', stderr: '' } }),
    assistantCall(['c7', 'bash', { command: "GREETING=' hi ' node test.js", timeout: 60 }]),
    toolMsg('c7', 'bash', '<tool_error>Command failed with exit code: 1. LEAK-TOOL-OUTPUT</tool_error>', { output: { command: "GREETING=' hi ' node test.js", shell: '/bin/bash', exit_code: 1, stdout: 'LEAK-TOOL-OUTPUT', stderr: '' } }),
    // A background start (no verdict at the call) and a cancelled run.
    assistantCall(['c8', 'bash', { command: 'npm run serve', timeout: 60, background: true }]),
    toolMsg('c8', 'bash', 'started', { output: { command: 'npm run serve', session_id: 's1', status: 'running', exit_code: null, background: true, output: 'LEAK-TOOL-OUTPUT' } }),
    assistantCall(['c9', 'bash', { command: 'npm run lint', timeout: 60 }]),
    toolMsg('c9', 'bash', '<user_cancellation>LEAK-TOOL-OUTPUT</user_cancellation>', { output: {}, cancelled: true }),
    assistantCall(['c10', 'bash', { command: 'node slow.js', timeout: 30 }]),
    toolMsg('c10', 'bash', '<tool_error>Command timed out</tool_error>', { output: { command: 'node slow.js', session_id: 's2', status: 'timed_out', exit_code: null, background: false, output: '' } }),
    userMsg('Go on, ask me what you need.'),
    // Asked, answered; asked, cancelled; asked, no result.
    assistantCall(['q1', 'ask_user_question', { questions: [{ question: 'Which file holds the default greeting?', options: [{ label: 'greet.js' }] }] }]),
    toolMsg('q1', 'ask_user_question', 'Answered', { output: { answers: [{ question: 'Which file holds the default greeting?', answer: 'greet.js' }], cancelled: false } }),
    assistantCall(['q2', 'ask_user_question', { questions: [{ question: 'Keep the flag on by default?', options: [{ label: 'Yes' }, { label: 'No' }] }] }]),
    toolMsg('q2', 'ask_user_question', 'Cancelled', { cancelled: true, output: { answers: [], cancelled: true } }),
    assistantCall(['q3', 'ask_user_question', { questions: [{ question: 'Should docs change too?', options: [] }] }]),
    assistantCall(['c11', 'todo', { action: 'write', todos: [{ id: '1', content: 'read greet.js', status: 'completed' }, { id: '2', content: 'trim GREETING', status: 'in_progress' }, { id: '3', content: 'run the tests', status: 'pending' }] }]),
    toolMsg('c11', 'todo', 'Updated 3 todos', { output: { verb: 'Updated', todos: [{ id: '1', content: 'read greet.js', status: 'completed' }, { id: '2', content: 'trim GREETING', status: 'in_progress' }, { id: '3', content: 'run the tests', status: 'pending' }], total_count: 3 } }),
    assistantText('LEAK-ASSISTANT-WORDS The test still reads GREETING untrimmed. Should test.js trim GREETING too?'),
  ];
}

export const vibeLegacyMeta = (root: string, id = VIBE_ID, extra: Rec = {}): Rec => ({
  session_id: id,
  parent_session_id: null,
  title: 'Trim GREETING',
  title_source: 'auto',
  start_time: '2026-12-20T10:00:00',
  end_time: '2026-12-20T10:12:00',
  git_commit: null,
  git_branch: 'main',
  username: 'alice',
  environment: { working_directory: root },
  origin_directory: null,
  total_messages: 30,
  ...extra,
});

/** Writes a Vibe 2.0+ folder under `<vibeHome>/logs/session/` (or `saveDir` when given); returns its folder. */
export async function writeVibeLegacy(vibeHome: string, root: string, id: string, records: Rec[], opts: { saveDir?: string; prefix?: string; meta?: Rec } = {}): Promise<string> {
  const saveDir = opts.saveDir ?? path.join(vibeHome, 'logs', 'session');
  const dir = path.join(saveDir, `${opts.prefix ?? 'session'}_20261220_100000_${id.slice(0, 8)}`);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(vibeLegacyMeta(root, id, opts.meta), null, 2));
  await writeFile(path.join(dir, 'messages.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return dir;
}

// ---------------------------------------------------------------------------------------------
// Unified store (Vibe 3.x)

type Stored = { message: Rec; source: 'history' | 'injection'; turn_id?: string };
const stored = (message: Rec, source: 'history' | 'injection' = 'history'): Stored => ({ message, source, turn_id: 'turn-1' });
const uUser = (text: string, extra: Rec = {}): Stored => stored({ role: 'user', content: [{ type: 'text', text }], ...extra });
const uAssistant = (parts: Rec[]): Stored => stored({ role: 'assistant', content: parts });
const uText = (text: string): Rec => ({ type: 'text', text });
const uCall = (id: string, name: string, args: unknown): Rec => ({ type: 'tool_call', id, name, arguments: { type: 'json', raw: JSON.stringify(args), value: args } });
const uReasoning = (text: string): Rec => ({ type: 'reasoning', content: [{ type: 'text', text }] });
/** A Unified tool message: its content is the structured result as JSON text; a failure wraps it as {"result":{"type":"error",...}}. */
const uTool = (id: string, name: string, output: unknown, outcome: 'success' | 'failure' = 'success'): Stored =>
  stored({ role: 'tool', tool_call_id: id, name, outcome, content: [{ type: 'text', text: JSON.stringify(output) }] });
const uFail = (id: string, name: string, message: string, output?: unknown): Stored =>
  stored({ role: 'tool', tool_call_id: id, name, outcome: 'failure', content: [{ type: 'text', text: JSON.stringify({ result: { type: 'error', error: { name: 'tool_failed', message, details: null }, ...(output !== undefined ? { output } : {}) } }) }] });

/** The Unified (Vibe 3.x) story in `root`: the same work in the Core checkpoint's message shape. */
export function vibeUnifiedStory(root: string): Stored[] {
  const j = (...p: string[]) => path.join(root, ...p);
  return [
    uUser('Make greet() trim GREETING, then run the tests.'),
    uUser('LEAK-INJECTED-NOTE', { context: true }),
    uAssistant([uReasoning('LEAK-REASONING: look at greet.js first'), uCall('c1', 'todo', { action: 'write', todos: [{ id: '1', content: 'read greet.js', status: 'completed' }, { id: '2', content: 'trim GREETING', status: 'in_progress' }, { id: '3', content: 'run the tests', status: 'pending' }] })]),
    uTool('c1', 'todo', { verb: 'Updated', todos: [{ id: '1', content: 'read greet.js', status: 'completed' }, { id: '2', content: 'trim GREETING', status: 'in_progress' }, { id: '3', content: 'run the tests', status: 'pending' }], total_count: 3 }),
    uAssistant([uCall('c2', 'read_file', { path: j('greet.js') })]),
    uTool('c2', 'read_file', { path: j('greet.js'), content: 'LEAK-FILE-BODY', lines_read: 1 }),
    uAssistant([uCall('c3', 'edit', { file_path: j('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()', replace_all: false })]),
    uTool('c3', 'edit', { file: j('greet.js'), lines_changed: 1, warnings: [] }),
    uAssistant([uCall('c4', 'write_file', { path: j('test', 'trim.test.js'), content: 'LEAK-FILE-BODY\n' })]),
    uTool('c4', 'write_file', { path: j('test', 'trim.test.js'), bytes_written: 15, file_existed: false }),
    // Overwrote an existing file: edited, not created.
    uAssistant([uCall('c5', 'write_file', { path: j('README.md'), content: 'LEAK-FILE-BODY' })]),
    uTool('c5', 'write_file', { path: j('README.md'), bytes_written: 5, file_existed: true }),
    uAssistant([uCall('c6', 'bash', { command: 'node test.js', timeout_seconds: 60 })]),
    uTool('c6', 'bash', { command: 'node test.js', stdout: 'LEAK-TOOL-OUTPUT', stderr: '', returncode: 0, was_truncated: false, timed_out: false }),
    uAssistant([uCall('c7', 'bash', { command: "GREETING=' hi ' node test.js", timeout_seconds: 60 })]),
    uTool('c7', 'bash', { command: "GREETING=' hi ' node test.js", stdout: 'LEAK-TOOL-OUTPUT', stderr: '', returncode: 1, was_truncated: false, timed_out: false }),
    uAssistant([uCall('c8', 'bash', { command: 'npm run serve', timeout_seconds: 60 })]),
    uFail('c8', 'bash', 'Command timed out after 60 seconds', { command: 'npm run serve', stdout: 'LEAK-TOOL-OUTPUT', stderr: '', returncode: -1, was_truncated: false, timed_out: true }),
    uAssistant([uCall('c9', 'file_system.bash', { command: 'npm run lint', timeout_seconds: 60 })]),
    uTool('c9', 'file_system.bash', { command: 'npm run lint', stdout: 'LEAK-TOOL-OUTPUT', stderr: '', returncode: 0, was_truncated: false, timed_out: false }),
    uUser('Go on, ask me what you need.'),
    uAssistant([uCall('q1', 'ui.ask_user_question', { questions: [{ question: 'Which file holds the default greeting?', options: [{ label: 'greet.js' }] }] })]),
    uTool('q1', 'ui.ask_user_question', { answers: [{ question: 'Which file holds the default greeting?', answer: 'greet.js', is_other: false }], cancelled: false }),
    uAssistant([uCall('q2', 'ui.ask_user_question', { questions: [{ question: 'Keep the flag on by default?', options: [{ label: 'Yes' }, { label: 'No' }] }] })]),
    uTool('q2', 'ui.ask_user_question', { answers: [], cancelled: true }),
    uAssistant([uCall('q3', 'ui.ask_user_question', { questions: [{ question: 'Should docs change too?', options: [] }] })]),
    uAssistant([uText('LEAK-ASSISTANT-WORDS The test still reads GREETING untrimmed. Should test.js trim GREETING too?')]),
  ];
}

export const vibeUnifiedMeta = (root: string, id = VIBE_UNIFIED_ID, extra: Rec = {}): Rec => ({
  session_id: id,
  parent_session_id: null,
  start_time: '2026-12-20T10:00:00Z',
  end_time: '2026-12-20T10:12:00Z',
  git_commit: null,
  git_branch: 'main',
  environment: { working_directory: root },
  origin_directory: null,
  title: 'Trim GREETING',
  title_source: 'auto',
  username: 'alice',
  ...extra,
});

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Writes a Unified session folder `<saveDir>/unified/<id>/` with `CURRENT`, `meta.json` and one generation whose
 * checkpoint is chunked (when `opts.chunks` is set, each chunk is a JSON array file under `chunks/`; the last may be
 * gzipped with `opts.gzip`). Returns the session folder.
 */
export async function writeVibeUnified(vibeHome: string, root: string, id: string, messages: Stored[], opts: { saveDir?: string; meta?: Rec; chunks?: number; gzip?: boolean; generation?: string } = {}): Promise<string> {
  const saveDir = opts.saveDir ?? path.join(vibeHome, 'logs', 'session');
  const dir = path.join(saveDir, 'unified', id);
  const generation = opts.generation ?? '0000000000000001';
  const genDir = path.join(dir, 'generations', generation);
  await mkdir(path.join(dir, 'chunks'), { recursive: true });
  await mkdir(genDir, { recursive: true });
  let envelope: Rec;
  let chunkDigests: string[] | undefined;
  if (opts.chunks && opts.chunks > 0) {
    const size = Math.max(1, Math.ceil(messages.length / opts.chunks));
    chunkDigests = [];
    for (let i = 0; i < messages.length; i += size) {
      const body = JSON.stringify(messages.slice(i, i + size));
      const digest = sha(body);
      chunkDigests.push(digest);
      if (opts.gzip) {
        const { gzipSync } = await import('node:zlib');
        await writeFile(path.join(dir, 'chunks', `${digest}.json.gz`), gzipSync(Buffer.from(body, 'utf8')));
      } else {
        await writeFile(path.join(dir, 'chunks', `${digest}.json`), body + '\n');
      }
    }
    envelope = { checkpoint_version: 1, context: { messages: [] }, compaction_count: 0 };
  } else {
    envelope = { checkpoint_version: 1, context: { messages }, compaction_count: 0 };
  }
  const checkpointText = JSON.stringify(envelope);
  await writeFile(path.join(genDir, 'checkpoint.json'), checkpointText);
  const manifest = {
    manifest_version: 1,
    session_id: id,
    generation,
    created_at: '2026-12-20T10:00:00Z',
    snapshot_sequence: 0,
    execution_state: 'quiescent',
    checkpoint: { path: 'checkpoint.json', sha256: sha(checkpointText), ...(chunkDigests ? { chunks: chunkDigests } : {}) },
    runtime_state: { path: 'runtime-state.json', sha256: '0'.repeat(64) },
    projection_state: { path: 'projection-state.json', sha256: '0'.repeat(64) },
    recovery_journal_segment: { path: 'journal/0000000000000001.jsonl', first_sequence: 1 },
  };
  const manifestText = JSON.stringify(manifest);
  await writeFile(path.join(genDir, 'manifest.json'), manifestText);
  await writeFile(
    path.join(dir, 'CURRENT'),
    JSON.stringify({ store_format: 'mistral.vibe.unified-session-store/v1', store_format_minor: 10, session_id: id, generation, snapshot_sequence: 0, manifest_sha256: sha(manifestText) }),
  );
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(vibeUnifiedMeta(root, id, opts.meta), null, 2));
  return dir;
}
