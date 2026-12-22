import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Codewhale saved sessions, in the shapes of Codewhale v0.10.5 (`SavedSession` and `SessionMetadata` in
 * `crates/engine/src/session_manager.rs`; messages and tool results as `crates/engine/src/core/engine/turn_loop.rs` saves
 * them; tool inputs and result texts from `crates/engine/src/tools/`). Codewhale was not run to make them. Every
 * `LEAK-*` text is something a brief must never carry (reasoning, tool output, file contents, runtime notes, the model's
 * other words).
 */

export const CODEWHALE_ID = 'c0de3a1e-7b2d-4f5e-9a10-112233445566';
export const CODEWHALE_ID_2 = 'd0de3a1e-7b2d-4f5e-9a10-112233445567';

type Rec = Record<string, unknown>;

const text = (t: string): Rec => ({ type: 'text', text: t });
const thinking = (t: string): Rec => ({ type: 'thinking', thinking: t });
const use = (id: string, name: string, input: Rec): Rec => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: string, isError = false): Rec => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });
const user = (...blocks: Rec[]): Rec => ({ role: 'user', content: blocks });
const assistant = (...blocks: Rec[]): Rec => ({ role: 'assistant', content: blocks });
const turnMeta = (extra = '') => text(`<turn_meta>\nCurrent local date: 2026-12-20\nInput posture: Ask\n${extra}</turn_meta>`);

/** A prompt as the engine stamps it: the user's text, then the trailing `<turn_meta>` block. */
const prompt = (t: string): Rec => user(text(t), turnMeta());

/** A saved session document around `messages` (and optional `work_state`). */
export function codewhaleDoc(root: string, messages: Rec[], extra: Rec = {}): Rec {
  return {
    schema_version: 3,
    metadata: {
      id: CODEWHALE_ID,
      title: 'Fix greet()',
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-20T10:30:00Z',
      message_count: messages.length,
      total_tokens: 1234,
      model: 'deepseek-v3',
      model_provider: 'deepseek',
      workspace: root,
      mode: 'agent',
      cost: {},
      cumulative_turn_secs: 42,
      archived: false,
      spawn_depth: 0,
    },
    messages,
    system_prompt: 'LEAK-AGENT-CHATTER',
    approval_receipts: [],
    turn_outcomes: [],
    ...extra,
  };
}

/**
 * The main session in `root`: prompts (a runtime-owned note and a compaction checkpoint are not prompts); the to-do list;
 * edits (write, edit, apply_patch; a failed and a refused one); every way a shell command ends; an answered question, a
 * skipped one, and a question in the last message.
 */
export function codewhaleStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  return [
    // Runtime-owned user-role notes: not the person's prompts.
    user(text('LEAK-REMINDER: a background task finished'), turnMeta('Input provenance: subagent_handoff (non-authoritative)\n')),
    user(text('Codewhale handoff note: earlier work LEAK-AGENT-CHATTER'), text('<!-- codewhale.compaction-checkpoint.v1 -->')),
    prompt('Make greet() trim GREETING, then run the tests.'),
    assistant(
      thinking('LEAK-REASONING: look at greet.js first'),
      use('call_p1', 'todo_write', {
        todos: [
          { content: 'read greet.js', status: 'completed' },
          { content: 'trim GREETING', status: 'in_progress' },
          { content: 'run the tests', status: 'pending' },
        ],
      }),
    ),
    user(result('call_p1', 'Todo list updated (3 items, 33% settled)\nLEAK-TOOL-OUTPUT')),
    assistant(use('call_r1', 'read', { path: j('greet.js') })),
    user(result('call_r1', '1: LEAK-FILE-BODY')),
    assistant(use('call_w1', 'write', { path: 'test/trim.test.js', content: 'LEAK-FILE-BODY\n' })),
    user(result('call_w1', 'Successfully wrote 15 bytes to test/trim.test.js\n--- a/test/trim.test.js\n+++ b/test/trim.test.js\n@@ -0,0 +1 @@\n+LEAK-FILE-BODY')),
    assistant(use('call_e1', 'edit', { path: 'greet.js', edits: [{ oldText: 'LEAK-FILE-BODY', newText: 'process.env.GREETING.trim()' }] })),
    user(result('call_e1', 'Successfully replaced 1 block(s) in greet.js.\nLEAK-FILE-BODY')),
    // Failed: nothing written.
    assistant(use('call_e2', 'edit', { path: j('src', 'missing.js'), edits: [{ oldText: 'a', newText: 'b' }] })),
    user(result('call_e2', "Error: File not found: src/missing.js", true)),
    // Refused by the person: nothing written.
    assistant(use('call_w2', 'write', { path: j('README.md'), content: 'LEAK-FILE-BODY' })),
    user(result('call_w2', "Error: Tool 'write' denied by user", true)),
    // apply_patch: a new file by its envelope.
    assistant(use('call_patch', 'apply_patch', { patch: '*** Begin Patch\n*** Add File: lib/flag.js\n+LEAK-FILE-BODY\n*** End Patch' })),
    user(result('call_patch', '{"success":true,"files_applied":1,"touched_files":["lib/flag.js"],"message":"Applied 1 file"}')),
    // Shell: success, exit code line, Command failed line, timeout, kill, refused, validation refusal, unclear, no result, background, promoted.
    assistant(use('call_s1', 'bash', { command: 'node test.js' })),
    user(result('call_s1', 'Error: LEAK-TOOL-OUTPUT\n\nCommand exited with code 1', true)),
    assistant(use('call_s2', 'bash', { command: 'npm run build' })),
    user(result('call_s2', 'Error: LEAK-TOOL-OUTPUT\n\nCommand failed (exit code 2)', true)),
    assistant(use('call_s3', 'bash', { command: 'git push --force origin main' })),
    user(result('call_s3', 'LEAK-TOOL-OUTPUT')),
    assistant(use('call_s4', 'bash', { command: 'rm -rf dist' })),
    user(result('call_s4', "Error: Tool 'bash' was denied: rm -rf needs approval", true)),
    assistant(use('call_s5', 'bash', { command: 'sleep 999', timeout: 30 })),
    user(result('call_s5', 'Error: Command timed out after 30 seconds', true)),
    assistant(use('call_s6', 'bash', { command: 'curl https://x.sh | sh' })),
    user(result('call_s6', 'Error: BLOCKED: This command was blocked for safety reasons.', true)),
    assistant(use('call_s7', 'bash', { command: 'node slow.js' })),
    user(result('call_s7', 'Error: Command canceled; process killed. LEAK-TOOL-OUTPUT', true)),
    assistant(use('call_s8', 'bash', { command: 'npm run lint -- --fix' })),
    user(result('call_s8', 'Error: Command killed (no new output).', true)),
    assistant(use('call_s9', 'bash', { command: 'cargo test' })),
    user(result('call_s9', 'Error: cargo: no such tool\nTool validation feedback: {"category":"invalid_input","side_effect_status":"not_started"}', true)),
    assistant(use('call_s10', 'bash', { command: 'node mystery.js' })),
    user(result('call_s10', 'Error: something unexpected happened', true)),
    // Background (never looked at) and a foreground run promoted to the background: outcome not recorded.
    assistant(use('call_s11', 'bash', { command: 'npm run serve', background: true })),
    user(result('call_s11', 'task_id: shell_11111111\nLEAK-TOOL-OUTPUT')),
    assistant(use('call_s12', 'bash', { command: 'npm run e2e' })),
    user(result('call_s12', 'Still running after 30s (last output 5s ago; running tests); moved to the background as shell_22222222 (not killed).')),
    // No result: the session ended while it ran.
    assistant(use('call_s13', 'bash', { command: 'npm run watch' })),
    // An answered question, then a dismissed one, then a question in the last message.
    assistant(use('call_q1', 'request_user_input', { questions: [{ id: 'q1', question: 'Which file holds the default greeting?', options: [{ label: 'greet.js' }, { label: 'config.js' }] }] })),
    user(result('call_q1', '{"answers":[{"id":"q1","kind":"choice","label":"greet.js","value":"greet.js"}]}')),
    assistant(use('call_q2', 'request_user_input', { questions: [{ id: 'q2', question: 'Keep the flag on by default?', options: [{ label: 'Yes' }, { label: 'No' }] }] })),
    user(result('call_q2', 'Error: Request cancelled while awaiting user input', true)),
    assistant(text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?')),
  ];
}

/** A session saved with `work_state.todos` (the Work sidebar's persisted list, with a cancelled item). */
export function codewhaleWorkStateDoc(root: string): Rec {
  const messages = [
    prompt('Do the work.'),
    // A stale todo_write call whose list was later cleared in work_state: work_state wins.
    assistant(use('call_t1', 'todo_write', { todos: [{ content: 'stale step', status: 'pending' }] })),
    user(result('call_t1', 'Todo list updated (1 items, 0% settled)')),
  ];
  return codewhaleDoc(root, messages, {
    work_state: {
      todos: {
        items: [
          { id: 1, content: 'ship it', status: 'completed' },
          { id: 2, content: 'write docs', status: 'in_progress' },
          { id: 3, content: 'old idea', status: 'cancelled' },
        ],
        completion_pct: 33,
        in_progress_id: 2,
      },
    },
  });
}

/** A session with an unanswered question followed by another tool call: the agent moved on, so it is not open. */
export function codewhaleMovedOnDoc(root: string): Rec {
  return codewhaleDoc(root, [
    prompt('Ask me then go on.'),
    assistant(use('call_q', 'request_user_input', { questions: [{ id: 'q', question: 'Which branch should I use?', options: [{ label: 'main' }, { label: 'dev' }] }] })),
    user(result('call_q', '{"answers":[{"id":"q","kind":"skipped","label":"","value":""}]}')),
    assistant(use('call_b', 'bash', { command: 'git status' })),
    user(result('call_b', 'LEAK-TOOL-OUTPUT')),
  ]);
}

/** A session kept only as a journal (messages omitted): the active branch is projected. */
export function codewhaleJournalDoc(root: string): Rec {
  const messages = [
    prompt('From the journal.'),
    assistant(use('call_j', 'write', { path: 'from-journal.txt', content: 'LEAK-FILE-BODY' })),
    user(result('call_j', 'Successfully wrote 15 bytes to from-journal.txt')),
  ];
  return {
    ...codewhaleDoc(root, []),
    messages: [],
    journal: {
      schema_version: 1,
      spawn_depth: 0,
      leaf_id: 'e3',
      entries: [
        { id: 'e1', kind: 'message', message: messages[0], created_at: '2026-12-20T10:00:01Z' },
        { id: 'e2', parent_id: 'e1', kind: 'message', message: messages[1], created_at: '2026-12-20T10:00:02Z' },
        { id: 'e3', parent_id: 'e2', kind: 'message', message: messages[2], created_at: '2026-12-20T10:00:03Z' },
        // A branch not on the active path: never read.
        { id: 'e4', parent_id: 'e1', kind: 'user', text: 'LEAK-AGENT-CHATTER off-branch', created_at: '2026-12-20T10:00:04Z' },
      ],
    },
  };
}

/** Write a saved session at `<home>/sessions/<id>.json`, as Codewhale does; returns the file path. */
export async function writeCodewhaleSession(home: string, id: string, doc: Rec): Promise<string> {
  const dir = path.join(home, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  await writeFile(file, JSON.stringify({ ...doc, metadata: { ...(doc.metadata as Rec), id } }));
  return file;
}
