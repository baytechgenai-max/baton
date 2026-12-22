import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Freehand sessions, in the shapes Freehand writes (github.com/microsoft/FreeHand at commit e8dfbed:
 * `session.py` for the session folder and `session.json`, `runtime/agent.py` and `runtime/providers.py` for the three
 * `transcript.json` shapes and `tool_bash`'s results, `control.py` / `ui.py` for the `<context>` block and the
 * `[harness]` notes). Freehand was not run to make them. Every `LEAK-*` text is something a brief must never carry
 * (reasoning, tool output, file contents, the model's other words, the context block's AGENTS.md text, harness notes,
 * a compaction summary, another tool's output).
 */

export const FREEHAND_ID = '20261220-100000-a1b2c3';
export const FREEHAND_OTHER_ID = '20261220-110000-b4c5d6';

type Rec = Record<string, unknown>;

/** The `<context>` block Freehand puts before the first message (`session.context_block`). */
export const CONTEXT = (root: string): string =>
  '<context>\n' +
  `<environment>\ncwd: ${root}\n</environment>\n` +
  '<user_instructions path="/home/ana/.freehand/AGENTS.md">\nLEAK-USER-AGENTS\n</user_instructions>\n' +
  `<project_instructions path="${path.join(root, 'AGENTS.md')}">\nLEAK-PROJECT-AGENTS\n</project_instructions>\n` +
  '</context>\n\n';

export const userMsg = (text: string): Rec => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
export const assistantMsg = (text: string): Rec => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
export const devNote = (text: string): Rec => ({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] });
export const call = (id: string, command: string): Rec => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name: 'bash', arguments: JSON.stringify({ command }) });
export const rawCall = (id: string, name: string, args: unknown): Rec => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) });
export const output = (id: string, text: string): Rec => ({ type: 'function_call_output', call_id: id, output: text });

/**
 * The main session in `root`, Responses-API shape: the context block then the prompt; a steered message; a compaction
 * summary and `[harness]` notes (not prompts); a `sed -i` edit (a file written by bash); commands that pass, fail,
 * are killed by their timeout, are blocked by a hook, have bad arguments or bad JSON, hit a Freehand error, the
 * person interrupted, or gave no closing `[exit ...]` line at all; a call with no result; a reasoning item; another
 * tool's output; a last answer with a question.
 */
export function freehandStory(root: string): Rec[] {
  return [
    userMsg(`${CONTEXT(root)}Make greet() trim GREETING, then run the tests.`),
    devNote('[harness] turn 1 | context 1,200 tokens | LEAK-STATUS'),
    { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'LEAK-REASONING: look at greet.js first' }], encrypted_content: 'LEAK-ENCRYPTED' },
    call('c_sed', "sed -i 's/GREETING/process.env.GREETING.trim()/' greet.js"),
    output('c_sed', 'LEAK-TOOL-OUTPUT\n[exit 0, 0.4s]'),
    call('c_fail', "GREETING=' hi ' node test.js"),
    output('c_fail', 'LEAK-TOOL-OUTPUT\n1 failing\n[exit 1, 1.2s]'),
    call('c_ok', 'GREETING=hi node test.js'),
    output('c_ok', '[exit 0, 0.3s]'),
    // Never ran: blocked by a hook, arguments not valid JSON, the command missing, a timeout that is not a number.
    call('c_hook', 'rm -rf dist'),
    output('c_hook', 'bash: blocked by hook: no rm -rf\n'),
    rawCall('c_bad', 'bash', '{"command": "npm run never"'),
    output('c_bad', 'bash: arguments are not valid JSON (Expecting value: line 1 column 1 (char 0))'),
    rawCall('c_missing', 'bash', '{"timeout_s": 5}'),
    output('c_missing', 'bash: missing or invalid argument(s) command; nothing was run. Received: {"timeout_s": 5}'),
    rawCall('c_to', 'bash', '{"command": "npm run t", "timeout_s": "soon"}'),
    output('c_to', 'bash: timeout_s must be a number of seconds; nothing was run'),
    call('c_killed', 'sleep 999'),
    output('c_killed', 'LEAK-TOOL-OUTPUT\n[killed after 30s timeout]'),
    call('c_broken', 'node flaky.js'),
    output('c_broken', 'bash: the tool call failed (OSError: cannot start)\n'),
    // Steered in mid-turn: the person's words.
    userMsg('Also keep the old behaviour behind a flag.'),
    // A compaction summary and a progress reminder: not the person's prompts.
    userMsg('The conversation history before this point was compacted into the following summary:\n\n<summary>\nLEAK-SUMMARY\n</summary>'),
    userMsg("[harness] The user hasn't heard from you in a while. As you continue, keep them updated. LEAK-REMINDER"),
    call('c_int', 'npm run lint -- --fix'),
    output('c_int', '[interrupted by the user before this finished]'),
    call('c_none', 'echo hi'),
    output('c_none', 'hi\nLEAK-TOOL-ONLY'),
    userMsg('Go on, ask me what you need.'),
    assistantMsg('The test still reads GREETING untrimmed. Should test.js trim GREETING too?'),
    rawCall('c_read', 'read_file', { path: 'greet.js' }),
    output('c_read', 'LEAK-FILE-BODY'),
    // The session ended while this ran: no result.
    call('c_last', 'npm run serve'),
  ];
}

/** Chat Completions shape (`--provider openai-chat`): `<context>` in a string, `[harness]` notes as user strings, tool_calls and tool messages. */
export function freehandChatStory(root: string): Rec[] {
  return [
    { role: 'user', content: `${CONTEXT(root)}Make greet() trim GREETING.` },
    { role: 'user', content: '[harness] turn 1 | context 1,100 tokens | LEAK-STATUS' },
    { role: 'assistant', content: '', reasoning_content: 'LEAK-REASONING', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'node test.js' }) } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'LEAK-TOOL-OUTPUT\n1 failing\n[exit 1, 0.5s]' },
    { role: 'assistant', content: 'Done with the first try.' },
    { role: 'user', content: 'Go on.' },
    { role: 'assistant', content: 'Should test.js trim GREETING too?' },
  ];
}

/** Anthropic shape (`--provider anthropic`): text, thinking and tool_use blocks, tool_result blocks in a user message. */
export function freehandAnthropicStory(root: string): Rec[] {
  return [
    { role: 'user', content: [{ type: 'text', text: `${CONTEXT(root)}Trim GREETING.` }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'LEAK-THINKING', signature: 'sig' }, { type: 'tool_use', id: 'tu_1', name: 'bash', input: { command: 'node test.js' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'LEAK-TOOL-OUTPUT\nok\n[exit 0, 0.2s]' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done. Anything else?' }] },
  ];
}

export interface WriteFreehandOpts {
  info?: Rec;
  /** `log/journal.jsonl`: the last record's `ts` (Unix seconds) is the session's end. */
  journal?: { ts: number; kind: string }[];
  /** A raw transcript.json text instead of the items. */
  raw?: string;
  /** Do not write transcript.json (a session opened, nothing asked). */
  empty?: boolean;
}

/**
 * Write a session under `<home>/sessions/<id>/` (session.json, config.json, transcript.json, log/journal.jsonl),
 * as Freehand does; returns the transcript.json path.
 */
export async function writeFreehandSession(home: string, root: string, id: string, items: Rec[], opts: WriteFreehandOpts = {}): Promise<string> {
  const folder = path.join(home, 'sessions', id);
  await mkdir(path.join(folder, 'log'), { recursive: true });
  const created = '2026-12-20T10:00:00+0000';
  await writeFile(path.join(folder, 'session.json'), JSON.stringify({ id, cwd: root, project: root, created, interactive: true, ...opts.info }, null, 1) + '\n');
  await writeFile(path.join(folder, 'config.json'), JSON.stringify({ provider: 'openai-responses', model: 'gpt-6.1-sol', workdir: root, project_instructions: true }, null, 1) + '\n');
  const file = path.join(folder, 'transcript.json');
  if (!opts.empty) await writeFile(file, opts.raw ?? JSON.stringify({ items }, null, 1) + '\n');
  if (opts.journal) await writeFile(path.join(folder, 'log', 'journal.jsonl'), opts.journal.map((r) => JSON.stringify({ turn: 1, ...r })).join('\n') + '\n');
  return file;
}
