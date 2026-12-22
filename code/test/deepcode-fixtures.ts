import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deepCodeProjectCode } from '../src/deepcode-session.js';

/**
 * Hand-written Deep Code CLI sessions, in the shapes of Deep Code CLI's own session writer
 * (github.com/lessweb/deepcode-cli at v0.7.2: `packages/core/src/session.ts` for the SessionMessage records,
 * `packages/core/src/tools/` for the tools' arguments and results). Deep Code CLI was not run to make them. Every
 * `LEAK-*` text is something a brief must never carry (reasoning, tool output, file contents, the model's other
 * words, compaction summaries, Deep Code CLI's own follow-up notes).
 */

export const DEEPCODE_ID = '9b3e7c1a-5d2f-4e8a-b1c3-6f0d2e4a8b11';
const T0 = Date.parse('2026-12-20T10:00:00.000Z');

type Rec = Record<string, unknown>;

let idSeq = 0;
function base(role: string, extra: Rec): Rec {
  idSeq += 1;
  const at = new Date(T0 + idSeq * 1000).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(idSeq).padStart(12, '0')}`,
    sessionId: DEEPCODE_ID,
    role,
    content: null,
    contentParams: null,
    messageParams: null,
    compacted: false,
    visible: false,
    createTime: at,
    updateTime: at,
    ...extra,
  };
}

const system = (content: string, visible = false, meta?: Rec): Rec => base('system', { content, visible, ...(meta ? { meta } : {}) });
const user = (content: string, extra: Rec = {}): Rec =>
  base('user', { content, visible: true, meta: { userPrompt: { text: content }, ...(extra.meta as Rec | undefined) }, ...(extra.visible !== undefined ? { visible: extra.visible } : {}) });
const call = (id: string, name: string, args: unknown): Rec => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const assistant = (calls: Rec[], extra: Rec = {}): Rec =>
  base('assistant', { visible: false, messageParams: { tool_calls: calls }, meta: { asThinking: true }, ...extra, ...(extra.messageParams ? { messageParams: extra.messageParams } : {}) });
const assistantText = (content: string, extra: Rec = {}): Rec => base('assistant', { content, visible: true, ...extra });
const ok = (name: string, output: string | undefined, metadata?: Rec, extra: Rec = {}): Rec => ({
  ok: true,
  name,
  ...(output !== undefined ? { output } : {}),
  ...(metadata ? { metadata } : {}),
  ...extra,
});
const err = (name: string, error: string, metadata?: Rec, output = 'LEAK-TOOL-OUTPUT'): Rec => ({
  ok: false,
  name,
  output,
  error,
  ...(metadata ? { metadata } : {}),
});
const tool = (callId: string, payload: Rec): Rec =>
  base('tool', { content: JSON.stringify(payload, null, 2), visible: true, messageParams: { tool_call_id: callId } });

/**
 * The main session, in `root`: two prompts (an answers message and a follow-up note are not prompts), a markdown plan
 * from UpdatePlan, edits (a new file, an edit, a failed one, a refused one), every way a command ends (an exit code, a
 * timeout, a signal, refused, not authorized, bad arguments, a background run completed / failed / never seen ending,
 * a call with no result), tool calls counted only (WebSearch, an MCP tool), a compaction summary and an answered and
 * an open AskUserQuestion, and a question in the last message.
 */
export function deepCodeStory(root: string): Rec[] {
  idSeq = 0;
  const j = (...p: string[]) => path.join(root, ...p);
  const out: Rec[] = [];
  const add = (r: Rec): void => {
    out.push(r);
  };
  const plan = '- [x] read greet.js\n- [>] trim GREETING\n- [ ] run the tests';
  add(system('You are a helpful software engineer assistant. LEAK-AGENT-CHATTER'));
  add(system('Runtime context LEAK-AGENT-CHATTER'));
  add(user('Make greet() trim GREETING, then run the tests.'));
  add(assistant([call('c1', 'UpdatePlan', { plan, explanation: 'LEAK-REASONING' })]));
  add(tool('c1', ok('UpdatePlan', 'Plan updated.', { plan, explanation: 'LEAK-REASONING' })));
  // A read registers the snippet the edit names.
  add(assistant([call('c2', 'read', { file_path: j('greet.js') })]));
  add(tool('c2', ok('read', 'LEAK-FILE-BODY', { snippet: { id: 'snip-1', filePath: j('greet.js'), startLine: 1, endLine: 3 } })));
  add(assistant([call('c3', 'edit', { snippet_id: 'snip-1', old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()' })]));
  add(tool('c3', ok('edit', 'Replaced 1 occurrence(s) in greet.js.', { file_path: j('greet.js'), replaced_count: 1, diff_details: { added: 1, removed: 1, lines: [] } })));
  // A new file (write, type create), then an edit of it by its snippet id: still created.
  add(assistant([call('c4', 'write', { file_path: j('test', 'trim.test.js'), content: 'LEAK-FILE-BODY\n' })]));
  add(tool('c4', ok('write', 'Created file.', { type: 'create', file_path: j('test', 'trim.test.js'), snippet: { id: 'snip-2', filePath: j('test', 'trim.test.js'), startLine: 1, endLine: 2 }, diff_details: { added: 2, removed: 0, lines: [] } })));
  add(assistant([call('c5', 'edit', { snippet_id: 'snip-2', old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY 2' })]));
  add(tool('c5', ok('edit', 'Replaced 1 occurrence(s) in trim.test.js.', { file_path: j('test', 'trim.test.js'), replaced_count: 1 })));
  // An update of a file edited before stays edited.
  add(assistant([call('c6', 'write', { file_path: j('greet.js'), content: 'LEAK-FILE-BODY' })]));
  add(tool('c6', ok('write', 'Updated file.', { type: 'update', file_path: j('greet.js') })));
  // Failed and refused edits changed nothing.
  add(assistant([call('c7', 'edit', { snippet_id: 'snip-1', old_string: 'a', new_string: 'b' })]));
  add(tool('c7', err('edit', 'old_string was not found in this snippet scope. The file has changed since this snippet was created. Read the file again before editing.')));
  add(assistant([call('c8', 'edit', { snippet_id: 'snip-1', old_string: 'a', new_string: 'b' })]));
  add(tool('c8', err('edit', 'User denied the required permission for this tool call. Do not try to bypass this decision.')));
  // `Bash` is an alias of `bash`; its reasoning is never read.
  add(assistant([call('c9', 'Bash', { command: 'node test.js', sideEffects: ['read-in-cwd'] })], { messageParams: { tool_calls: [call('c9', 'Bash', { command: 'node test.js', sideEffects: ['read-in-cwd'] })], reasoning_content: 'LEAK-REASONING' } }));
  add(tool('c9', ok('bash', 'LEAK-TOOL-OUTPUT', { exitCode: 0, signal: null, cwd: root, truncated: false })));
  add(assistant([call('c10', 'bash', { command: "GREETING=' hi ' node test.js", sideEffects: ['read-in-cwd'] })]));
  add(tool('c10', err('bash', 'Command failed with exit code 1.', { exitCode: 1, signal: null, cwd: root, truncated: false })));
  // No result: the session ended while it ran (the log goes on with a new prompt).
  add(assistant([call('c11', 'bash', { command: 'npm run lint -- --fix', sideEffects: ['write-in-cwd'] })]));
  add(user('Also keep the old behaviour behind a flag.'));
  add(assistant([call('c12', 'bash', { command: 'sleep 999', sideEffects: [] })]));
  add(tool('c12', err('bash', 'Command timed out.', { exitCode: null, signal: null, cwd: root, truncated: false, timedOut: true, timeoutMs: 30000 })));
  add(assistant([call('c13', 'bash', { command: 'node hang.js', sideEffects: [] })]));
  add(tool('c13', err('bash', 'Command terminated by signal SIGTERM.', { exitCode: null, signal: 'SIGTERM', cwd: root, truncated: false })));
  // Refused, not authorized, bad arguments: never ran.
  add(assistant([call('c14', 'bash', { command: 'rm -rf dist', sideEffects: ['delete-in-cwd'] })]));
  add(tool('c14', err('bash', 'User denied the required permission for this tool call. Do not try to bypass this decision.', undefined, '')));
  add(assistant([call('c15', 'bash', { command: 'git push --force', sideEffects: ['network'] })]));
  add(tool('c15', err('bash', 'The user has not authorized this tool call yet. Retry only if the permission is still necessary.', undefined, '')));
  add(assistant([call('c16', 'bash', { sideEffects: [] })]));
  add(tool('c16', err('bash', 'Missing required "command" string.', undefined, '')));
  // Background runs: one completed, one failed with an exit code, one nobody saw end.
  add(assistant([call('c17', 'bash', { command: 'npm run e2e', sideEffects: ['read-in-cwd'], run_in_background: true })]));
  add(tool('c17', ok('bash', 'Command running in background with ID: bg-11111111. Output is being written to: /tmp/e2e.log', { runInBackground: true, backgroundTaskId: 'bg-11111111', outputPath: '/tmp/e2e.log', cwd: root })));
  add(assistant([call('c18', 'bash', { command: 'npm run build', sideEffects: ['write-in-cwd'], run_in_background: true })]));
  add(tool('c18', ok('bash', 'Command running in background with ID: bg-22222222.', { runInBackground: true, backgroundTaskId: 'bg-22222222' })));
  add(assistant([call('c19', 'bash', { command: 'npm run serve', sideEffects: [], run_in_background: true })]));
  add(tool('c19', ok('bash', 'Command running in background with ID: bg-33333333.', { runInBackground: true, backgroundTaskId: 'bg-33333333' })));
  add(system('Background command "npm run e2e" completed with exit code 0 after 5s. Output: /tmp/e2e.log', true));
  add(system('Background command "npm run build" failed with exit code 2 after 3s. Output: /tmp/build.log\nLEAK-TOOL-OUTPUT', true));
  // Counted as tool calls, not touches.
  add(assistant([call('c20', 'WebSearch', { query: 'LEAK-AGENT-CHATTER' })]));
  add(tool('c20', ok('WebSearch', 'LEAK-TOOL-OUTPUT')));
  add(assistant([call('c21', 'mcp__github__search_code', { q: 'LEAK-AGENT-CHATTER' })]));
  add(tool('c21', ok('mcp__github__search_code', 'LEAK-TOOL-OUTPUT')));
  // Long-session compaction: the summary is an invisible system message; a tool follow-up is not the person's words.
  add(system('LEAK-AGENT-CHATTER', false, { isSummary: true }));
  add(base('user', { content: 'LEAK-REMINDER tool follow-up', visible: false, meta: { isToolFollowUp: true } }));
  // An answered question (the answers arrive as a user message with meta.isAnswers), then one left open.
  const q1 = [{ question: 'Which file holds the default greeting?', options: [{ label: 'greet.js' }, { label: 'config.js' }] }];
  add(assistant([call('c22', 'AskUserQuestion', { questions: q1 })]));
  add(tool('c22', ok('AskUserQuestion', 'Question asked.', { kind: 'ask_user_question', questions: q1 }, { awaitUserResponse: true })));
  add(user('Questions 1/1 answered\n - Which file holds the default greeting?\n   answer: greet.js', { meta: { isAnswers: true } }));
  const q2 = [{ question: 'Keep the flag on by default?', options: [{ label: 'Yes' }, { label: 'No' }] }];
  add(assistant([call('c23', 'AskUserQuestion', { questions: q2 })]));
  add(tool('c23', ok('AskUserQuestion', 'Question asked.', { kind: 'ask_user_question', questions: q2 }, { awaitUserResponse: true })));
  // The last message's question is open too.
  add(assistantText('The test still reads GREETING untrimmed. Should test.js trim GREETING too?'));
  return out;
}

export const deepCodeLines = (records: Rec[]): string => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

/**
 * Write a Deep Code CLI session under `<deepcodeDir>/projects/<project code>/<id>.jsonl` with its `sessions-index.json`
 * (originalPath = `root`), as Deep Code CLI does; returns the JSONL path.
 */
export async function writeDeepCodeSession(deepcodeDir: string, root: string, id: string, records: Rec[]): Promise<string> {
  const folder = path.join(deepcodeDir, 'projects', deepCodeProjectCode(root));
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  await writeFile(file, deepCodeLines(records));
  const indexPath = path.join(folder, 'sessions-index.json');
  const index = JSON.parse(await readFile(indexPath, 'utf8').catch(() => '{"version":1,"entries":[]}')) as { version: number; entries: Record<string, unknown>[]; originalPath?: string };
  if (!index.entries.some((e) => e.id === id)) index.entries.push({ id, summary: 'GREETING in greet.js', status: 'completed', createTime: new Date(T0 + 1000).toISOString(), updateTime: new Date().toISOString() });
  index.originalPath = root;
  await writeFile(indexPath, JSON.stringify(index, null, 2));
  return file;
}
