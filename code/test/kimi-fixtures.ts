import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Kimi CLI sessions, in the shapes of Kimi CLI's own wire recorder (github.com/MoonshotAI/kimi-cli at tag
 * 1.52.0: `src/kimi_cli/wire/` and `tests/core/test_wire_message.py` for the records, the tools in `src/kimi_cli/tools/`
 * for their arguments and results, `background/` for a background task's report and notification). Kimi CLI was not run
 * to make them. Every `LEAK-*` text is something a brief must never carry (reasoning, tool output, file contents, the
 * model's other words, a sub-agent's task, Kimi CLI's own reminders).
 */

export const KIMI_ID = '6a1f3c2e-4b5d-4e6f-8a9b-0c1d2e3f4a01';
export const KIMI_FORK_ID = 'f0f0f0f0-0000-4000-8000-000000000003';
export const FG_AGENT = 'a1b2c3d4';
export const BG_AGENT = 'b9c8d7e6';

/** 2026-12-20 10:mm:ss UTC, in Unix seconds as Kimi CLI writes `timestamp` (`time.time()`). */
export const ts = (m: number, s = 0): number => Date.UTC(2026, 11, 20, 10, m, s) / 1000 + 0.25;

/** Kimi CLI's sessions folder name for a work folder: the hex MD5 of its path. */
export const kimiFolder = (dir: string): string => createHash('md5').update(dir, 'utf8').digest('hex');

type Rec = Record<string, unknown>;
const msg = (type: string, payload: Rec): Rec => ({ type, payload });
const rec = (at: number, type: string, payload: Rec): Rec => ({ timestamp: at, message: msg(type, payload) });
const callMsg = (id: string, name: string, args: unknown): Rec => msg('ToolCall', { type: 'function', id, function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }, extras: null });
const call = (at: number, id: string, name: string, args: unknown): Rec => ({ timestamp: at, message: callMsg(id, name, args) });
const ok = (message: string, output: unknown = '', display: unknown[] = []): Rec => ({ is_error: false, output, message, display, extras: null });
const err = (message: string, brief: string, output = ''): Rec => ({ is_error: true, output, message, display: [{ type: 'brief', text: brief }], extras: null });
const result = (at: number, id: string, value: Rec): Rec => rec(at, 'ToolResult', { tool_call_id: id, return_value: value });
/** A `diff` display block as `utils/diff.py` makes it (changed lines with context; the path absolute). */
const diff = (file: string, oldText: string, newText: string): Rec => ({ type: 'diff', path: file, old_text: oldText, new_text: newText, old_start: 1, new_start: 1, is_summary: false });
/** A sub-agent's message as its parent's log carries it. */
const sub = (at: number, agentId: string, parent: string, event: Rec): Rec => rec(at, 'SubagentEvent', { parent_tool_call_id: parent, agent_id: agentId, subagent_type: 'coder', event });
/** What `TaskOutput` and the background `Shell` result say about a task (`background/summary.py`, `_format_task_output`). */
const taskReport = (id: string, status: string, extra: string[] = []): string => [`retrieval_status: success`, `task_id: ${id}`, 'kind: bash', `status: ${status}`, 'description: e2e', ...extra, 'LEAK-TOOL-OUTPUT'].join('\n');

export const METADATA: Rec = { type: 'metadata', protocol_version: '1.10' };

/**
 * The main session, in `root`: a prompt, a message typed while it worked (`SteerInput`), a slash command and Kimi CLI's
 * own reminder (not prompts); the to-do list; edits (a new file, an edit, a failed one, a refused one); every way a
 * command ends; a step tried again; a call stopped with no result; a foreground sub-agent (its edit, command and to-do
 * list); an answered question and a dismissed one, and a question in the last message.
 */
export function kimiStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  return [
    METADATA,
    rec(ts(0), 'TurnBegin', { user_input: 'Make greet() trim GREETING, then run the tests.' }),
    rec(ts(0, 1), 'StepBegin', { n: 1 }),
    rec(ts(0, 2), 'ContentPart', { type: 'think', think: 'LEAK-REASONING: look at greet.js first', encrypted: null }),
    call(ts(0, 3), 'call_t1', 'SetTodoList', { todos: [{ title: 'read greet.js', status: 'done' }, { title: 'trim GREETING', status: 'in_progress' }, { title: 'run the tests', status: 'pending' }] }),
    result(ts(0, 4), 'call_t1', ok('Todo list updated', 'Todo list updated', [{ type: 'todo', items: [] }])),
    call(ts(0, 5), 'call_r1', 'ReadFile', { path: 'greet.js' }),
    result(ts(0, 6), 'call_r1', ok('1 lines read from file starting from line 1.', '     1\tLEAK-FILE-BODY\n')),
    // Only reads the list: not a plan.
    call(ts(0, 7), 'call_t2', 'SetTodoList', {}),
    result(ts(0, 8), 'call_t2', ok('', 'Current todo list:\n- [done] read greet.js')),
    rec(ts(1), 'StepBegin', { n: 2 }),
    call(ts(1, 1), 'call_e1', 'StrReplaceFile', { path: j('greet.js'), edit: { old: 'LEAK-FILE-BODY', new: 'process.env.GREETING.trim()', replace_all: false } }),
    result(ts(1, 2), 'call_e1', ok('File successfully edited. Applied 1 edit(s) with 1 total replacement(s).', '', [diff(j('greet.js'), 'const g = LEAK-FILE-BODY;', 'const g = process.env.GREETING.trim();')])),
    // A relative path: the diff block names the file in full.
    call(ts(1, 3), 'call_w1', 'WriteFile', { path: 'test/trim.test.js', content: 'LEAK-FILE-BODY\n', mode: 'overwrite' }),
    result(ts(1, 4), 'call_w1', ok('File successfully overwritten. Current size: 15 bytes.', '', [diff(j('test', 'trim.test.js'), '', 'LEAK-FILE-BODY')])),
    // Failed: nothing written.
    call(ts(1, 5), 'call_e2', 'StrReplaceFile', { path: j('src', 'missing.js'), edit: { old: 'a', new: 'b' } }),
    result(ts(1, 6), 'call_e2', err(`\`${j('src', 'missing.js')}\` does not exist.`, 'File not found')),
    // Refused by the person: nothing written.
    call(ts(1, 7), 'call_w2', 'WriteFile', { path: j('README.md'), content: 'x', mode: 'overwrite' }),
    result(ts(1, 8), 'call_w2', err('The tool call is rejected by the user. Stop what you are doing and wait for the user to tell you how to proceed.', 'Rejected by user')),
    call(ts(2), 'call_s1', 'Shell', { command: 'node test.js', timeout: 60 }),
    result(ts(2, 9), 'call_s1', err('Command failed with exit code: 1.', 'Failed with exit code: 1', 'LEAK-TOOL-OUTPUT\n')),
    rec(ts(2, 10), 'SteerInput', { user_input: [{ type: 'text', text: 'Also keep the old behaviour behind a flag.' }] }),
    // A foreground sub-agent's messages, forwarded into this log.
    call(ts(3), 'call_a1', 'Agent', { description: 'Lint', prompt: 'LEAK-SIDECHAIN: lint the helpers', subagent_type: 'coder' }),
    sub(ts(3, 1), FG_AGENT, 'call_a1', msg('TurnBegin', { user_input: 'LEAK-SIDECHAIN: lint the helpers' })),
    sub(ts(3, 2), FG_AGENT, 'call_a1', callMsg('call_t1', 'SetTodoList', { todos: [{ title: 'LEAK-SIDECHAIN todo', status: 'pending' }] })),
    sub(ts(3, 3), FG_AGENT, 'call_a1', msg('ToolResult', { tool_call_id: 'call_t1', return_value: ok('Todo list updated') })),
    sub(ts(3, 4), FG_AGENT, 'call_a1', callMsg('call_e1', 'StrReplaceFile', { path: j('lib', 'util.js'), edit: { old: 'var', new: 'const' } })),
    sub(ts(3, 5), FG_AGENT, 'call_a1', msg('ToolResult', { tool_call_id: 'call_e1', return_value: ok('File successfully edited.', '', [diff(j('lib', 'util.js'), 'var x = 1;', 'const x = 1;')]) })),
    sub(ts(3, 6), FG_AGENT, 'call_a1', callMsg('call_s1', 'Shell', { command: 'npm run lint', timeout: 60 })),
    sub(ts(3, 7), FG_AGENT, 'call_a1', msg('ToolResult', { tool_call_id: 'call_s1', return_value: ok('Command executed successfully.', 'LEAK-TOOL-OUTPUT') })),
    sub(ts(3, 8), FG_AGENT, 'call_a1', msg('ContentPart', { type: 'text', text: 'LEAK-SIDECHAIN: anything else?' })),
    result(ts(3, 9), 'call_a1', ok('', 'LEAK-TOOL-OUTPUT: lint is clean.')),
    call(ts(4), 'call_s2', 'Shell', { command: 'git push --force origin main', timeout: 60 }),
    result(ts(4, 1), 'call_s2', ok('Command executed successfully.', 'LEAK-TOOL-OUTPUT')),
    // Background runs: one told by its notification, one by TaskOutput, one nobody looked at.
    call(ts(5), 'call_b1', 'Shell', { command: 'npm run e2e', timeout: 600, run_in_background: true, description: 'e2e' }),
    result(ts(5, 1), 'call_b1', ok('Background task started.', taskReport('bash-11111111', 'starting', ['command: npm run e2e']).replace('retrieval_status: success\n', ''), [{ type: 'background_task', task_id: 'bash-11111111', kind: 'bash', status: 'starting', description: 'e2e' }])),
    call(ts(5, 2), 'call_b2', 'Shell', { command: 'npm run build', timeout: 600, run_in_background: true, description: 'build' }),
    result(ts(5, 3), 'call_b2', ok('Background task started.', taskReport('bash-22222222', 'starting').replace('retrieval_status: success\n', ''))),
    call(ts(5, 4), 'call_b3', 'Shell', { command: 'npm run serve', timeout: 600, run_in_background: true, description: 'serve' }),
    result(ts(5, 5), 'call_b3', ok('Background task started.', 'task_id: bash-33333333\nkind: bash\nstatus: starting')),
    call(ts(5, 6), 'call_o1', 'TaskOutput', { task_id: 'bash-22222222', block: false }),
    result(ts(5, 7), 'call_o1', ok('Task snapshot retrieved.', taskReport('bash-22222222', 'running').replace('retrieval_status: success', 'retrieval_status: not_ready'))),
    call(ts(6), 'call_o2', 'TaskOutput', { task_id: 'bash-22222222', block: true }),
    result(ts(6, 1), 'call_o2', ok('Task output retrieved.', taskReport('bash-22222222', 'failed', ['interrupted: false', 'timed_out: false', 'terminal_reason: failed', 'exit_code: 2', 'reason: Command failed with exit code 2']))),
    rec(ts(6, 2), 'Notification', { id: 'n1', category: 'task', type: 'task.completed', source_kind: 'background_task', source_id: 'bash-11111111', title: 'Background task completed', body: 'LEAK-TOOL-OUTPUT', severity: 'info', created_at: ts(6, 2), payload: { task_id: 'bash-11111111', task_kind: 'bash', status: 'completed', exit_code: 0, interrupted: false, timed_out: false, terminal_reason: 'completed' } }),
    // Refused: never ran.
    call(ts(7), 'call_s3', 'Shell', { command: 'rm -rf dist', timeout: 60 }),
    result(ts(7, 1), 'call_s3', err('The tool call is rejected by the user. Stop what you are doing and wait for the user to tell you how to proceed.', 'Rejected by user')),
    call(ts(7, 2), 'call_s4', 'Shell', { command: 'sleep 999', timeout: 30 }),
    result(ts(7, 32), 'call_s4', err('Command killed by timeout (30s)', 'Killed by timeout (30s)')),
    call(ts(8), 'call_s5', 'Shell', { command: 'node slow.js', timeout: 60 }),
    result(ts(8, 1), 'call_s5', err('Command execution failed: [Errno 7] Argument list too long', 'Execution failed')),
    // A step the model tried again: the call it streamed before the error never ran.
    rec(ts(9), 'StepBegin', { n: 9 }),
    call(ts(9, 1), 'call_x1', 'Shell', { command: 'npm run never', timeout: 60 }),
    rec(ts(9, 2), 'StepRetry', { n: 9, next_attempt: 2, max_attempts: 3, wait_s: 1, error_type: 'APIConnectionError', status_code: null }),
    rec(ts(9, 3), 'TurnEnd', {}),
    // Kimi CLI's own nudge after a background task, a slash command: not the person's prompts.
    rec(ts(10), 'TurnBegin', { user_input: '<system-reminder>Background tasks completed while you were idle. LEAK-REMINDER</system-reminder>' }),
    rec(ts(10, 1), 'TurnBegin', { user_input: '/compact' }),
    // Stopped by the person while this ran: no result.
    call(ts(10, 2), 'call_s6', 'Shell', { command: 'npm run lint -- --fix', timeout: 60 }),
    rec(ts(10, 3), 'StepInterrupted', {}),
    rec(ts(10, 4), 'TurnBegin', { user_input: 'Go on, ask me what you need.' }),
    // An answered question, then one left open, then a question in the last message.
    call(ts(11), 'call_q1', 'AskUserQuestion', { questions: [{ question: 'Which file holds the default greeting?', header: 'File', options: [{ label: 'greet.js' }, { label: 'config.js' }] }] }),
    result(ts(11, 5), 'call_q1', ok('User has answered.', '{"answers": {"Which file holds the default greeting?": "greet.js"}}')),
    rec(ts(12), 'StepBegin', { n: 12 }),
    call(ts(12, 1), 'call_q2', 'AskUserQuestion', { questions: [{ question: 'Keep the flag on by default?', header: 'Flag', options: [{ label: 'Yes' }, { label: 'No' }] }] }),
    result(ts(12, 2), 'call_q2', ok('User dismissed the question without answering.', '{"answers": {}, "note": "User dismissed the question without answering."}')),
    rec(ts(13), 'StepBegin', { n: 13 }),
    rec(ts(13, 1), 'ContentPart', { type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }),
  ];
}

/** A background sub-agent's own log (`subagents/<id>/wire.jsonl`): its parent's log does not carry it. */
export function kimiBackgroundStory(root: string): Rec[] {
  return [
    METADATA,
    rec(ts(5, 30), 'TurnBegin', { user_input: 'LEAK-SIDECHAIN: run the helper tests' }),
    call(ts(5, 31), 'call_s1', 'Shell', { command: 'npm test -- helpers', timeout: 60 }),
    result(ts(5, 40), 'call_s1', err('Command failed with exit code: 3.', 'Failed with exit code: 3', 'LEAK-TOOL-OUTPUT')),
    call(ts(5, 41), 'call_w1', 'WriteFile', { path: path.join(root, 'notes.md'), content: 'LEAK-FILE-BODY', mode: 'append' }),
    result(ts(5, 42), 'call_w1', ok('File successfully appended to. Current size: 30 bytes.', '', [diff(path.join(root, 'notes.md'), 'old notes', 'old notes\nLEAK-FILE-BODY')])),
  ];
}

/** The foreground sub-agent's own log: also in its parent's log, so not read again. */
export function kimiForegroundStory(root: string): Rec[] {
  return [METADATA, rec(ts(3, 1), 'TurnBegin', { user_input: 'LEAK-SIDECHAIN' }), call(ts(3, 6), 'call_s1', 'Shell', { command: 'npm run lint', timeout: 60 }), result(ts(3, 7), 'call_s1', ok('Command executed successfully.')), call(ts(3, 9), 'call_w9', 'WriteFile', { path: path.join(root, 'twice.js'), content: 'x' }), result(ts(3, 9), 'call_w9', ok('File successfully overwritten.'))];
}

/** A session made by /fork: its first turn copied from another (times kept), then its own. */
export function kimiForkStory(root: string): Rec[] {
  return [
    METADATA,
    rec(ts(0), 'TurnBegin', { user_input: 'Make greet() trim GREETING, then run the tests.' }),
    call(ts(0, 5), 'call_f1', 'WriteFile', { path: path.join(root, 'copied.js'), content: 'x\n' }),
    result(ts(0, 6), 'call_f1', ok('File successfully overwritten.', '', [diff(path.join(root, 'copied.js'), '', 'x')])),
    rec(ts(0, 7), 'TurnEnd', {}),
    rec(ts(20), 'TurnBegin', { user_input: 'Now update the docs.' }),
    call(ts(20, 5), 'call_f2', 'StrReplaceFile', { path: path.join(root, 'docs.md'), edit: { old: 'a', new: 'b' } }),
    result(ts(20, 6), 'call_f2', ok('File successfully edited.', '', [diff(path.join(root, 'docs.md'), 'a', 'b')])),
  ];
}

export const kimiLines = (records: Rec[]): string => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

/**
 * Write a session under `<share>/sessions/<MD5 of root>/<id>/` (wire.jsonl, context.jsonl, state.json, sub-agents' logs)
 * and name `root` in `<share>/kimi.json`, as Kimi CLI does; returns the wire.jsonl path.
 */
export async function writeKimiSession(share: string, root: string, id: string, records: Rec[], opts: { state?: Rec; subagents?: Record<string, Rec[]> } = {}): Promise<string> {
  const dir = path.join(share, 'sessions', kimiFolder(root), id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'wire.jsonl');
  await writeFile(file, kimiLines(records));
  await writeFile(path.join(dir, 'context.jsonl'), JSON.stringify({ role: '_system_prompt', content: 'LEAK-AGENT-CHATTER' }) + '\n');
  await writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, approval: { yolo: false, afk: false, auto_approve_actions: [] }, additional_dirs: [], custom_title: null, title_generated: false, title_generate_attempts: 0, plan_mode: false, wire_mtime: null, archived: false, todos: [], ...opts.state }, null, 2));
  for (const [agentId, recs] of Object.entries(opts.subagents ?? {})) {
    const folder = path.join(dir, 'subagents', agentId);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'wire.jsonl'), kimiLines(recs));
    await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ agent_id: agentId, subagent_type: 'coder', status: 'completed' }));
  }
  const meta = path.join(share, 'kimi.json');
  const data = JSON.parse(await readFile(meta, 'utf8').catch(() => '{"work_dirs":[]}')) as { work_dirs: { path: string; kaos: string; last_session_id: string | null }[] };
  if (!data.work_dirs.some((w) => w.path === root)) data.work_dirs.push({ path: root, kaos: 'local', last_session_id: id });
  await writeFile(meta, JSON.stringify(data, null, 2));
  return file;
}
