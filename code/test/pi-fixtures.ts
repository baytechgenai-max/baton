import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written pi sessions, in the shapes of pi's own session files (github.com/earendil-works/pi at tag v1.11.0,
 * commit 968e938: `docs/session-format.md`, `docs/message-types.md`, `src/core/session-manager.ts`, and the tools in
 * `src/core/tools/` for their arguments and results). pi was not run to make them. Every `LEAK-*` text is something a
 * brief must never carry (reasoning, tool output, file contents, the model's other words, pi's own notes).
 */

export const PI_ID = '6a1f3c2e-4b5d-4e6f-8a9b-0c1d2e3f4a02';
export const PI_FORK_ID = 'f0f0f0f0-0000-4000-8000-000000000004';

/** 2026-12-20 10:mm:ss UTC as pi writes entry timestamps (ISO 8601). */
export const at = (m: number, s = 0): string => new Date(Date.UTC(2026, 11, 20, 10, m, s)).toISOString();

/** pi's folder name for a work folder's sessions: the resolved path without its leading separator, / \ : turned into -. */
export const piFolder = (dir: string): string => `--${path.resolve(dir).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;

type Rec = Record<string, unknown>;

const USAGE: Rec = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** Builds entries chained by id / parentId, as pi's tree does. */
function chain(cwd: string, id: string, version = 3, parentSession?: string): { lines: Rec[]; msg: (type: string, time: string, extra: Rec) => Rec } {
  const lines: Rec[] = [{ type: 'session', version, id, timestamp: at(0), cwd, ...(parentSession ? { parentSession } : {}) }];
  let n = 0;
  let prev: string | null = null;
  const msg = (type: string, time: string, extra: Rec): Rec => {
    const eid = (0x10000000 + ++n).toString(16);
    const e: Rec = { type, id: eid, parentId: prev, timestamp: time, ...extra };
    prev = eid;
    lines.push(e);
    return e;
  };
  return { lines, msg };
}

const call = (id: string, name: string, args: unknown): Rec => ({ type: 'toolCall', id, name, arguments: args });
const assistant = (time: string, content: Rec[], extra: Rec = {}): Rec => ({ role: 'assistant', content, api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5', usage: USAGE, stopReason: 'toolUse', timestamp: Date.parse(time), ...extra });
const toolResult = (time: string, toolCallId: string, toolName: string, text: string, isError = false, details?: unknown): Rec => ({ role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text }], ...(details !== undefined ? { details } : {}), isError, timestamp: Date.parse(time) });

/**
 * The main session, in `root`: two prompts (the second as content blocks) and a harness reminder (not a prompt); edits (an
 * edit, a write, a failed one, a blocked one); every way a bash run ends; a person's `!` command and an extension's
 * message (not prompts, not the model's); a compaction and a model change between turns; a question in the last message.
 */
export function piStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  const { lines, msg } = chain(root, PI_ID);
  const said = (time: string, text: string, calls: Rec[] = [], extra: Rec = {}) => msg('message', time, { message: assistant(time, [...(text ? [{ type: 'text', text }] : []), ...calls], extra) });
  // 10:00 a first message whose question is superseded by the next prompt.
  msg('message', at(0), { message: { role: 'user', content: 'Make greet() trim GREETING, then run the tests.', timestamp: Date.parse(at(0)) } });
  said(at(0, 2), 'Should the flag default to on?', [], { stopReason: 'stop' });
  msg('message', at(1), { message: { role: 'user', content: [{ type: 'text', text: 'Also keep the old behaviour behind a flag.' }], timestamp: Date.parse(at(1)) } });
  // 10:02 reasoning and text, then an edit with its diff in details (file bodies are never read).
  said(at(2), 'LEAK-AGENT-CHATTER: editing greet.js now.', [call('c_e1', 'edit', { path: j('greet.js'), edits: [{ oldText: 'LEAK-FILE-BODY', newText: 'process.env.GREETING.trim()' }] })]);
  msg('message', at(2, 5), { message: toolResult(at(2, 5), 'c_e1', 'edit', 'Successfully replaced 1 block(s) in greet.js.', false, { diff: 'LEAK-FILE-BODY\n- const g = LEAK-FILE-BODY;\n+ const g = process.env.GREETING.trim();', patch: 'LEAK-FILE-BODY', firstChangedLine: 3 }) });
  // A relative path: resolved from the session's folder.
  said(at(3), '', [call('c_w1', 'write', { path: 'test/trim.test.js', content: 'LEAK-FILE-BODY\n' })]);
  msg('message', at(3, 5), { message: toolResult(at(3, 5), 'c_w1', 'write', 'Successfully wrote to test/trim.test.js') });
  // Failed: nothing written.
  said(at(4), '', [call('c_e2', 'edit', { path: j('src', 'missing.js'), edits: [{ oldText: 'a', newText: 'b' }] })]);
  msg('message', at(4, 5), { message: toolResult(at(4, 5), 'c_e2', 'edit', `Could not edit file: ${j('src', 'missing.js')}. ENOENT: no such file or directory.`, true) });
  // Blocked by a hook: it never ran.
  said(at(4, 6), '', [call('c_w2', 'write', { path: j('README.md'), content: 'LEAK-FILE-BODY' })]);
  msg('message', at(4, 7), { message: toolResult(at(4, 7), 'c_w2', 'write', 'Tool execution was blocked', true) });
  // A read: counts as a tool call, changes nothing.
  said(at(5), '', [call('c_r1', 'read', { path: 'greet.js' })]);
  msg('message', at(5, 5), { message: toolResult(at(5, 5), 'c_r1', 'read', '     1\tLEAK-FILE-BODY\n') });
  // bash: exit 0, then exit 1 with its output kept.
  said(at(6), '', [call('c_b1', 'bash', { command: 'node test.js', timeout: 60 })]);
  msg('message', at(6, 5), { message: toolResult(at(6, 5), 'c_b1', 'bash', 'ok\nLEAK-TOOL-OUTPUT') });
  said(at(7), '', [call('c_b2', 'bash', { command: "GREETING=' hi ' node test.js", timeout: 60 })]);
  msg('message', at(7, 5), { message: toolResult(at(7, 5), 'c_b2', 'bash', 'LEAK-TOOL-OUTPUT\n\nCommand exited with code 1', true) });
  // Timeout, with the shell's own exit noted after it (the kill's, not the command's).
  said(at(8), '', [call('c_b3', 'bash', { command: 'npm run build', timeout: 30 })]);
  msg('message', at(8, 30), { message: toolResult(at(8, 30), 'c_b3', 'bash', 'LEAK-TOOL-OUTPUT\n\nCommand timed out after 30 seconds. The shell exited with code 143 after 30 seconds, but background processes it started kept writing output until the timeout.', true) });
  // Stopped by the person: how far it got is not known.
  said(at(9), '', [call('c_b4', 'bash', { command: 'npm run lint -- --fix', timeout: 60 })]);
  msg('message', at(9, 5), { message: toolResult(at(9, 5), 'c_b4', 'bash', 'LEAK-TOOL-OUTPUT\n\nCommand aborted', true) });
  // A signal: failed, no code.
  said(at(10), '', [call('c_b5', 'bash', { command: 'npm run serve', timeout: 60 })]);
  msg('message', at(10, 5), { message: toolResult(at(10, 5), 'c_b5', 'bash', 'LEAK-TOOL-OUTPUT\n\nCommand terminated without an exit code', true) });
  // Refused before it started (arguments pi could not read): never ran.
  said(at(11), '', [call('c_b6', 'bash', { command: 42 })]);
  msg('message', at(11, 1), { message: toolResult(at(11, 1), 'c_b6', 'bash', 'Validation failed for tool "bash": command must be a string', true) });
  // A command the person ran with `!` and an extension's message: neither is a prompt nor the model's words.
  msg('message', at(11, 2), { message: { role: 'bashExecution', command: 'git status', output: 'LEAK-TOOL-OUTPUT', exitCode: 0, cancelled: false, truncated: false, timestamp: Date.parse(at(11, 2)) } });
  msg('message', at(11, 3), { message: { role: 'custom', customType: 'ext', content: 'LEAK-REMINDER', display: false, timestamp: Date.parse(at(11, 3)) } });
  // pi's own reminder wrapped as a user message: not the person's.
  msg('message', at(11, 4), { message: { role: 'user', content: '<system-reminder>LEAK-REMINDER</system-reminder>', timestamp: Date.parse(at(11, 4)) } });
  // Between turns: a model change, a compaction, a label and a session name (no tool work).
  msg('model_change', at(11, 5), { provider: 'openai', modelId: 'gpt-4o' });
  msg('compaction', at(11, 6), { summary: 'LEAK-AGENT-CHATTER: earlier turns', firstKeptEntryId: 'x', tokensBefore: 50000, details: { readFiles: ['LEAK-FILE-BODY'], modifiedFiles: ['LEAK-FILE-BODY'] } });
  msg('label', at(11, 7), { targetId: 'x', label: 'checkpoint' });
  msg('session_info', at(11, 8), { name: 'Trim the greeting' });
  // Last turn: a tool call with no result (the session ended while it ran) and the model's last words.
  msg('message', at(12), { message: { role: 'user', content: 'Go on, ask me what you need.', timestamp: Date.parse(at(12)) } });
  said(at(13), '', [call('c_b7', 'bash', { command: 'npm run e2e', timeout: 600 })]);
  said(at(14), 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?', [], { stopReason: 'stop', content: [{ type: 'thinking', thinking: 'LEAK-REASONING: ask about test.js' }, { type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }] });
  return lines;
}

/** The session a /fork was made from: an earlier prompt and an edit, whose ids the fork copies. */
export function piParentStory(root: string): Rec[] {
  const { lines, msg } = chain(root, '11111111-2222-4333-8444-555555555501');
  msg('message', at(0), { message: { role: 'user', content: 'Make greet() trim GREETING, then run the tests.', timestamp: Date.parse(at(0)) } });
  msg('message', at(0, 2), { message: assistant(at(0, 2), [{ type: 'text', text: 'LEAK-AGENT-CHATTER' }, call('c_p1', 'write', { path: path.join(root, 'copied.js'), content: 'x\n' })]) });
  msg('message', at(0, 3), { message: toolResult(at(0, 3), 'c_p1', 'write', 'Successfully wrote to copied.js') });
  return lines;
}

/** A session made by /fork: the parent's entries copied verbatim (same ids), then its own turn. */
export function piForkStory(root: string, parentFile: string): Rec[] {
  const { lines, msg } = chain(root, PI_FORK_ID, 3, parentFile);
  const parent = piParentStory(root);
  // The parent's header stays behind; its entries are copied as they are.
  for (const e of parent.slice(1)) {
    lines.push(e);
  }
  const p = piParentStory(root);
  const lastParent = p[p.length - 1]!;
  const forkMsg = (type: string, time: string, extra: Rec): Rec => {
    const e: Rec = { type, id: `f000000${lines.length}`, parentId: lastParent.id, timestamp: time, ...extra };
    lines.push(e);
    return e;
  };
  forkMsg('message', at(20), { message: { role: 'user', content: 'Now update the docs.', timestamp: Date.parse(at(20)) } });
  forkMsg('message', at(20, 2), { message: assistant(at(20, 2), [call('c_f1', 'edit', { path: path.join(root, 'docs.md'), edits: [{ oldText: 'a', newText: 'b' }] })]) });
  forkMsg('message', at(20, 3), { message: toolResult(at(20, 3), 'c_f1', 'edit', 'Successfully replaced 1 block(s) in docs.md.') });
  void msg;
  return lines;
}

/** A version 1 session: a linear list, entries with no id or parentId. */
export function piV1Story(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  return [
    { type: 'session', id: '22222222-2222-4333-8444-555555555502', timestamp: at(0), cwd: root },
    { type: 'message', timestamp: at(0), message: { role: 'user', content: 'Fix the greeting.', timestamp: Date.parse(at(0)) } },
    { type: 'message', timestamp: at(1), message: { role: 'assistant', content: [call('v1_c1', 'edit', { path: j('greet.js'), oldText: 'a', newText: 'b' })] } },
    { type: 'message', timestamp: at(2), message: { role: 'toolResult', toolCallId: 'v1_c1', toolName: 'edit', content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in greet.js.' }], isError: false } },
    { type: 'message', timestamp: at(3), message: { role: 'assistant', content: [call('v1_c2', 'bash', { command: 'npm test' })] } },
    { type: 'message', timestamp: at(4), message: { role: 'toolResult', toolCallId: 'v1_c2', toolName: 'bash', content: [{ type: 'text', text: 'fail\n\nCommand exited with code 2' }], isError: true } },
  ];
}

export const piLines = (records: Rec[]): string => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

/**
 * Write a session where pi keeps them: `<agentDir>/sessions/--<encoded root>--/<timestamp with : and . as ->_<id>.jsonl`,
 * as SessionManager names the file from the header's timestamp. Returns the file path.
 */
export async function writePiSession(agentDir: string, root: string, id: string, records: Rec[], opts: { file?: string } = {}): Promise<string> {
  const dir = path.join(agentDir, 'sessions', piFolder(root));
  await mkdir(dir, { recursive: true });
  const stamp = String(records[0]?.timestamp ?? at(0)).replace(/[:.]/g, '-');
  const file = opts.file ?? path.join(dir, `${stamp}_${id}.jsonl`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, piLines(records));
  return file;
}
