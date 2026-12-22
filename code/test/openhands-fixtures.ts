import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written OpenHands conversations, in the shapes of openhands-agent-server 1.73.1's persistence
 * (github.com/OpenHands/software-agent-sdk at tag v1.73.1: `persistence/store.py`, `event_store.py`,
 * `persistence_const.py`, `event/llm_convertible/*`, `event/ask_user.py`, and the tools `file_editor`,
 * `terminal`, `apply_patch`, `task_tracker`, `ask_user`). OpenHands was not run to make them. Every `LEAK-*`
 * text is something a brief must never carry (reasoning, tool output, file bodies, the agent's other words,
 * a relayed message's task).
 */

export const OPENHANDS_ID = '1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c';
export const OPENHANDS_OLD_ID = '2a2b2c2d2e2f30313233343536373839';
export const OPENHANDS_CANVAS_ID = '3b3c3d3e3f404142434445464748494a';

/** 2026-12-20 10:mm:ss.250 UTC as OpenHands writes `timestamp` (ISO 8601). */
export const ts = (m: number, s = 0): string => new Date(Date.UTC(2026, 11, 20, 10, m, s, 250)).toISOString();

type Rec = Record<string, unknown>;
let counter = 0;
const nextId = (): string => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

/** Restart the event ids (each story starts its own numbering). */
export function resetOpenHandsIds(): void {
  counter = 0;
}

const text = (t: string): Rec[] => [{ type: 'text', text: t }];

/** An `event` object with its id, time, source and `kind`. */
export function event(at: string, kind: string, source: string, rest: Rec): Rec {
  return { id: nextId(), timestamp: at, source, kind, ...rest };
}

/** A conversation builder: actions (ActionEvents) and the observations, rejections and errors that answer them. */
export class OpenHandsStory {
  readonly events: Rec[] = [];
  private calls = 0;

  message(at: string, source: 'user' | 'agent', words: string, extra: Rec = {}): Rec {
    const e = event(at, 'MessageEvent', source, { llm_message: { role: source === 'user' ? 'user' : 'assistant', content: text(words) }, ...extra });
    this.events.push(e);
    return e;
  }

  action(at: string, tool: string, action: Rec | null): { actionId: string; toolCallId: string } {
    const actionId = nextId();
    const toolCallId = `call_${++this.calls}`;
    this.events.push({ id: actionId, timestamp: at, source: 'agent', kind: 'ActionEvent', tool_name: tool, tool_call_id: toolCallId, action, thought: text('LEAK-REASONING: think about it') });
    return { actionId, toolCallId };
  }

  observation(at: string, tool: string, call: { actionId: string; toolCallId: string }, observation: Rec): void {
    this.events.push(event(at, 'ObservationEvent', 'environment', { tool_name: tool, tool_call_id: call.toolCallId, action_id: call.actionId, observation }));
  }

  rejected(at: string, tool: string, call: { actionId: string; toolCallId: string }): void {
    this.events.push(event(at, 'UserRejectObservation', 'user', { tool_name: tool, tool_call_id: call.toolCallId, action_id: call.actionId, rejection_reason: 'The user rejected this action.', rejection_source: 'user' }));
  }

  agentError(at: string, tool: string, call: { actionId: string; toolCallId: string }, error = 'Invalid action: validation failed'): void {
    this.events.push(event(at, 'AgentErrorEvent', 'agent', { tool_name: tool, tool_call_id: call.toolCallId, action_id: call.actionId, error }));
  }
}

const ok = (at: string, command: string, exit: number | null, content = 'LEAK-TOOL-OUTPUT\n'): Rec => ({
  command,
  exit_code: exit,
  is_error: false,
  content: text(content),
  metadata: exit !== null ? { exit_code: exit } : {},
});

/**
 * The main conversation, in `root`: two prompts (one closing a question), a relayed message and a slash command (not
 * prompts); the task_tracker list; edits (an edit, a new file, a failed one, a refused one), a patch with its commit
 * changes; every way a terminal call ends; observation errors; an answered question, a refused one, an open one, and a
 * question in the last agent message.
 */
export function openhandsStory(root: string): Rec[] {
  resetOpenHandsIds();
  const s = new OpenHandsStory();
  const j = (...p: string[]): string => path.join(root, ...p);
  s.message(ts(0), 'user', 'Make greet() trim GREETING, then run the tests.');
  s.message(ts(0, 1), 'user', 'LEAK-SIDECHAIN: relayed from another conversation', { sender: 'conversation-2' });
  s.message(ts(0, 2), 'user', '/compact');
  s.message(ts(0, 3), 'agent', 'LEAK-AGENT-CHATTER: reading greet.js first.');
  const plan = [
    { title: 'read greet.js', notes: '', status: 'done' },
    { title: 'trim GREETING', notes: '', status: 'in_progress' },
    { title: 'run the tests', notes: '', status: 'todo' },
  ];
  const p1 = s.action(ts(0, 4), 'task_tracker', { command: 'plan', task_list: plan });
  s.observation(ts(0, 5), 'task_tracker', p1, { command: 'plan', task_list: plan, is_error: false, content: text('Task list updated') });
  const v = s.action(ts(0, 6), 'file_editor', { command: 'view', path: j('greet.js') });
  s.observation(ts(0, 7), 'file_editor', v, { command: 'view', path: j('greet.js'), is_error: false, content: text('LEAK-FILE-BODY') });
  // Only reads the list: not a plan.
  const pv = s.action(ts(0, 8), 'task_tracker', { command: 'view' });
  s.observation(ts(0, 9), 'task_tracker', pv, { command: 'view', task_list: [{ title: 'LEAK-PLAN view', notes: '', status: 'todo' }], is_error: false, content: text('Current task list') });
  const e1 = s.action(ts(1), 'file_editor', { command: 'str_replace', path: j('greet.js'), old_str: 'LEAK-FILE-BODY', new_str: 'process.env.GREETING.trim()' });
  s.observation(ts(1, 1), 'file_editor', e1, { command: 'str_replace', path: j('greet.js'), prev_exist: true, old_content: 'const g = LEAK-FILE-BODY;\n', new_content: 'const g = process.env.GREETING.trim();\n', is_error: false, content: text('The file was edited.') });
  const c1 = s.action(ts(1, 2), 'file_editor', { command: 'create', path: 'test/trim.test.js', file_text: 'LEAK-FILE-BODY\n' });
  s.observation(ts(1, 3), 'file_editor', c1, { command: 'create', path: j('test', 'trim.test.js'), prev_exist: false, old_content: null, new_content: 'LEAK-FILE-BODY\n', is_error: false, content: text('File created.') });
  // Failed: nothing written.
  const f1 = s.action(ts(1, 4), 'file_editor', { command: 'str_replace', path: 'src/missing.js', old_str: 'a', new_str: 'b' });
  s.observation(ts(1, 5), 'file_editor', f1, { command: 'str_replace', path: j('src', 'missing.js'), is_error: true, content: text('File not found: src/missing.js') });
  // Refused by the person: nothing written, and no question shown.
  const r1 = s.action(ts(1, 6), 'file_editor', { command: 'create', path: 'README.md', file_text: 'LEAK-FILE-BODY' });
  s.rejected(ts(1, 7), 'file_editor', r1);
  // A patch: one change per file, the observation's commit.changes naming the kinds.
  const patch = '*** Begin Patch\n*** Add File: NOTES.md\n+LEAK-FILE-BODY\n*** Update File: greet.js\n@@\n-const g = LEAK-FILE-BODY;\n+const g = process.env.GREETING.trim();\n*** Delete File: old.js\n*** End Patch';
  const ap = s.action(ts(1, 8), 'apply_patch', { patch });
  s.observation(ts(1, 9), 'apply_patch', ap, { is_error: false, content: text('Applied'), commit: { changes: { [j('NOTES.md')]: { type: 'add', new_content: 'LEAK-FILE-BODY\n' }, [j('greet.js')]: { type: 'update', old_content: 'const g = LEAK-FILE-BODY;\n', new_content: 'const g = process.env.GREETING.trim();\n' }, [j('old.js')]: { type: 'delete', old_content: 'LEAK-FILE-BODY\n' } } } });
  // The tests fail with exit 1.
  const t1 = s.action(ts(2), 'terminal', { command: 'node test.js', is_input: false, timeout: 60 });
  s.observation(ts(2, 1), 'terminal', t1, { ...ok(ts(2, 1), 'node test.js', 1, 'AssertionError: LEAK-TOOL-OUTPUT\n'), is_error: true });
  // The question is answered by the person's own next message.
  const q1 = s.action(ts(2, 2), 'ask_user', { question: 'Should the flag be opt-in?', options: [{ label: 'Yes', consequence: 'Opt-in.' }, { label: 'No', consequence: 'On by default.' }], recommended: 0 });
  s.observation(ts(2, 3), 'ask_user', q1, { content: text('The question is shown to the user. Your turn ends here; their answer will arrive as their next message.'), is_error: false });
  s.message(ts(3), 'user', 'Use opt-in, and also keep the old behaviour behind a flag.');
  // Commands that pass and write a file on the way.
  const t2 = s.action(ts(4), 'terminal', { command: 'node test.js', is_input: false, timeout: 60 });
  s.observation(ts(4, 1), 'terminal', t2, ok(ts(4, 1), 'node test.js', 0));
  const t3 = s.action(ts(4, 2), 'terminal', { command: 'echo hi > out.txt', is_input: false, timeout: 60 });
  s.observation(ts(4, 3), 'terminal', t3, ok(ts(4, 3), 'echo hi > out.txt', 0));
  // Not runs: input to a running process, and an empty command that reads more logs.
  const t4 = s.action(ts(4, 4), 'terminal', { command: 'ls', is_input: true, timeout: 60 });
  s.observation(ts(4, 5), 'terminal', t4, ok(ts(4, 5), 'ls', 0));
  const t5 = s.action(ts(4, 6), 'terminal', { command: '', is_input: false, timeout: 60 });
  s.observation(ts(4, 7), 'terminal', t5, { ...ok(ts(4, 7), '', null), content: text('more logs') });
  // Refused: never ran.
  const t6 = s.action(ts(4, 8), 'terminal', { command: 'rm -rf dist', is_input: false, timeout: 60 });
  s.rejected(ts(4, 9), 'terminal', t6);
  // Validation error: never ran.
  const t7 = s.action(ts(4, 10), 'terminal', { command: 'echo $(' });
  s.agentError(ts(4, 11), 'terminal', t7);
  // An is_error with a null exit code: never ran (a rejected literal command).
  const t8 = s.action(ts(4, 12), 'terminal', { command: 'echo hi', is_input: false, timeout: 60 });
  s.observation(ts(4, 13), 'terminal', t8, { command: 'echo hi', exit_code: null, is_error: true, content: text('Command not executed: invalid literal'), metadata: {} });
  // A hard timeout: failed, no exit code.
  const t9 = s.action(ts(5), 'terminal', { command: 'npm run slow', is_input: false, timeout: 120 });
  s.observation(ts(5, 1), 'terminal', t9, { command: 'npm run slow', exit_code: -1, is_error: false, content: text('working\n[The command timed out after 120 seconds.]'), metadata: {} });
  // The terminal itself failing while the command ran: not recorded.
  const t10 = s.action(ts(5, 2), 'terminal', { command: 'node slow.js', is_input: false, timeout: 60 });
  s.observation(ts(5, 3), 'terminal', t10, { command: 'node slow.js', exit_code: -1, is_error: true, content: text('LEAK-TOOL-OUTPUT'), metadata: {} });
  // Still running (exit_code -1, no timeout text): not recorded.
  const t11 = s.action(ts(5, 4), 'terminal', { command: 'npm run watch', is_input: false, timeout: 60 });
  s.observation(ts(5, 5), 'terminal', t11, { command: 'npm run watch', exit_code: -1, is_error: false, content: text('LEAK-TOOL-OUTPUT'), metadata: {} });
  // No observation: the conversation ended while it ran.
  s.action(ts(5, 6), 'terminal', { command: 'npm run serve', is_input: false, timeout: 60 });
  // Failed with exit code in metadata only.
  const t12 = s.action(ts(5, 7), 'terminal', { command: 'npm run build', is_input: false, timeout: 60 });
  s.observation(ts(5, 8), 'terminal', t12, { command: 'npm run build', is_error: false, content: text('LEAK-TOOL-OUTPUT'), metadata: { exit_code: 2 } });
  // Grep: a search, no file changed.
  const g = s.action(ts(5, 9), 'grep', { pattern: 'LEAK-PATTERN', path: j('src') });
  s.observation(ts(5, 10), 'grep', g, { is_error: false, content: text('LEAK-TOOL-OUTPUT') });
  // A question shown and never answered: still open.
  const q2 = s.action(ts(6), 'ask_user', { question: 'Keep the flag on by default?', options: [{ label: 'Yes', consequence: 'On.' }, { label: 'No', consequence: 'Off.' }], recommended: null });
  s.observation(ts(6, 1), 'ask_user', q2, { content: text('The question is shown to the user. Your turn ends here; their answer will arrive as their next message.'), is_error: false });
  // A refused question: never shown, not open. A question whose observation errored: not open.
  const q3 = s.action(ts(6, 2), 'ask_user', { question: 'LEAK-REJECTED question?', options: [{ label: 'Yes', consequence: '' }, { label: 'No', consequence: '' }] });
  s.rejected(ts(6, 3), 'ask_user', q3);
  const q4 = s.action(ts(6, 4), 'ask_user', { question: 'LEAK-ERROR question?', options: [{ label: 'Yes', consequence: '' }, { label: 'No', consequence: '' }] });
  s.observation(ts(6, 5), 'ask_user', q4, { is_error: true, content: text('Each option needs a nonblank label.') });
  s.message(ts(6, 6), 'agent', 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?');
  return s.events;
}

/** An older conversation: an edit whose observation has no before/after content (read from its arguments), from the CLI. */
export function openhandsOldStory(root: string): Rec[] {
  resetOpenHandsIds();
  const s = new OpenHandsStory();
  s.message(ts(0), 'user', 'Add a changelog entry.');
  const e = s.action(ts(1), 'file_editor', { command: 'insert', path: path.join(root, 'CHANGELOG.md'), new_str: 'LEAK-FILE-BODY\nsecond LEAK-FILE-BODY\nLEAK-FILE-BODY', insert_line: 0 });
  s.observation(ts(1, 1), 'file_editor', e, { command: 'insert', path: path.join(root, 'CHANGELOG.md'), is_error: false, content: text('Inserted') });
  return s.events;
}

/** An Agent Canvas conversation: a DockerExecutionWorkspace there, the folder only in meta.json's workspace tag. */
export function openhandsCanvasStory(root: string): Rec[] {
  resetOpenHandsIds();
  const s = new OpenHandsStory();
  s.message(ts(0), 'user', 'Rename the helper.');
  const e = s.action(ts(1), 'apply_patch', { patch: '*** Begin Patch\n*** Update File: util.js\n@@\n-a\n+b\n*** End Patch' });
  s.observation(ts(1, 1), 'apply_patch', e, { is_error: false, content: text('ok'), commit: { changes: { [path.join(root, 'util.js')]: { type: 'update', old_content: 'a\n', new_content: 'b\n' } } } });
  return s.events;
}

export interface WriteConversationOptions {
  /** `base_state.json` (by default a LocalWorkspace in `root`). */
  state?: Rec;
  /** `meta.json` (Agent Canvas). */
  meta?: Rec;
  /** Times for the event files (newest last), in Unix ms; default: now, five seconds apart. */
  mtimes?: number[];
}

/** Write a conversation under `<convRoot>/<id>/`: base_state.json, meta.json (when given) and events/event-*.json. */
export async function writeOpenHandsConversation(convRoot: string, root: string, id: string, events: Rec[], opts: WriteConversationOptions = {}): Promise<string> {
  const dir = path.join(convRoot, id);
  await mkdir(path.join(dir, 'events'), { recursive: true });
  await writeFile(path.join(dir, 'base_state.json'), JSON.stringify(opts.state ?? { workspace: { kind: 'LocalWorkspace', working_dir: root } }, undefined, 2));
  if (opts.meta) await writeFile(path.join(dir, 'meta.json'), JSON.stringify(opts.meta, undefined, 2));
  for (let i = 0; i < events.length; i++) {
    const file = path.join(dir, 'events', `event-${String(i).padStart(5, '0')}-${String(events[i]!.id)}.json`);
    await writeFile(file, JSON.stringify(events[i]));
    const t = opts.mtimes?.[Math.min(i, (opts.mtimes?.length ?? 1) - 1)] ?? Date.now() - (events.length - i) * 5000;
    await utimes(file, new Date(t), new Date(t));
  }
  return dir;
}
