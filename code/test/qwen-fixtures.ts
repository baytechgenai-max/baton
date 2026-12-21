import { deflateRawSync } from 'node:zlib';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Qwen Code sessions, in the shapes of Qwen Code's own writer (github.com/QwenLM/qwen-code at v0.30.9:
 * `ChatRecordingService` in packages/core/src/services/chatRecordingService.ts; the tools' arguments and results in
 * packages/core/src/tools/). Qwen Code was not run to make them. Every `LEAK-*` text is something a brief must never
 * carry (reasoning, tool output, file contents, notifications, a sub-agent's task).
 */

export const QWEN_ID = '7c1e9a42-3b5d-4f60-9a8e-2d4c6b8f0e13';
export const QWEN_OLD_ID = '5d2f8e10-6a4b-4c3d-8e9f-1a2b3c4d5e6f';
const T0 = Date.parse('2026-12-20T09:00:00.000Z');

/** A record's base, as `createBaseRecord` writes it. */
function base(n: number, type: string, cwd: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    parentUuid: n === 1 ? null : `00000000-0000-4000-8000-${String(n - 1).padStart(12, '0')}`,
    sessionId: QWEN_ID,
    timestamp: new Date(T0 + n * 1000).toISOString(),
    type,
    provenance: type === 'user' ? 'real_user' : type === 'assistant' ? 'assistant_output' : type === 'tool_result' ? 'tool_result' : 'system',
    cwd,
    version: '0.30.9',
    gitBranch: 'main',
    ...extra,
  };
}

/** A display stored the way Qwen Code stores a large one: raw DEFLATE of its JSON, base64. */
export function envelope(display: unknown): Record<string, unknown> {
  return { $qwenDisplayEnvelope: 1, enc: 'deflate', data: deflateRawSync(Buffer.from(JSON.stringify(display))).toString('base64') };
}

const shell = (exitCode: number | null, outcome: string, extra: Record<string, unknown> = {}) => ({ type: 'shell_result', version: 1, text: '', output: 'LEAK-TOOL-OUTPUT', directory: '/x', exitCode, signal: null, pid: 4242, error: null, outcome, notices: [], truncated: false, outputFiles: [], ...extra });

/**
 * The main session, in `cwd`: two prompts (one typed while tools ran), a to-do list, edits (one in a display
 * envelope, a new file, a failed one, one made inside `exec` with its result only), commands that fail, pass (grep
 * finding nothing is not a failure), run in the background, are declined, time out, are stopped, and one with no
 * result; a `/branch` copy and a notification that are not the session's; an answered question and one never answered.
 */
export function qwenSession(cwd: string): string {
  let n = 0;
  const lines: Record<string, unknown>[] = [];
  const add = (type: string, extra: Record<string, unknown>) => lines.push(base(++n, type, cwd, extra));
  const call = (id: string, name: string, args: Record<string, unknown>, text = '') => add('assistant', { message: { role: 'model', parts: [...(text ? [{ text }] : []), { functionCall: { id, name, args } }] }, model: 'qwen3-coder-plus' });
  const result = (id: string, name: string, status: string, response: Record<string, unknown>, resultDisplay?: unknown) =>
    add('tool_result', { message: { role: 'user', parts: [{ functionResponse: { id, name, response } }] }, toolCallResult: { callId: id, status, ...(resultDisplay !== undefined ? { resultDisplay } : {}) } });

  add('system', { subtype: 'custom_title', systemPayload: { customTitle: 'Trim GREETING', titleSource: 'auto' } });
  add('user', { message: { role: 'user', parts: [{ text: 'Make greet() trim GREETING, then run the tests.' }] }, systemPayload: { displayText: 'Make greet() trim GREETING, then run the tests.' } });
  add('assistant', {
    message: {
      role: 'model',
      parts: [
        { text: 'LEAK-REASONING: first I will think about it.', thought: true },
        { functionCall: { id: 'call_todo1', name: 'todo_write', args: { todos: [{ id: '1', content: 'read greet.js', status: 'completed' }, { id: '2', content: 'trim GREETING', status: 'in_progress' }, { id: '3', content: 'run the tests', status: 'pending' }] } } },
      ],
    },
  });
  result('call_todo1', 'todo_write', 'success', { output: 'Todos have been modified successfully.' });
  call('call_edit1', 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: 'LEAK-FILE-BODY old', new_string: 'LEAK-FILE-BODY new' });
  result('call_edit1', 'edit', 'success', { output: `The file: ${path.join(cwd, 'greet.js')} has been updated.` }, envelope({ fileDiff: '--- a\n+++ b\n-LEAK-FILE-BODY old\n+LEAK-FILE-BODY new\n', fileName: 'greet.js', filePath: path.join(cwd, 'greet.js'), originalContent: 'LEAK-FILE-BODY', newContent: 'LEAK-FILE-BODY', diffStat: {} }));
  call('call_write1', 'write_file', { file_path: 'test/trim.test.js', content: 'LEAK-FILE-BODY' });
  result('call_write1', 'write_file', 'success', { output: `Successfully created and wrote to new file: ${path.join(cwd, 'test', 'trim.test.js')}.` });
  call('call_edit2', 'edit', { file_path: 'README.md', old_string: 'x', new_string: 'y' });
  result('call_edit2', 'edit', 'error', { error: 'Failed to edit, could not find the string to replace.' });
  call('call_sh1', 'run_shell_command', { command: 'node test.js', is_background: false });
  result('call_sh1', 'run_shell_command', 'success', { error: 'Directory: (root)\nOutput (stdout and stderr combined): LEAK-TOOL-OUTPUT\nExecution Error: (none)\nExit Code: 1\nSignal: (none)\nProcess Group PGID: 4242' }, shell(1, 'failed'));
  // Typed while the tools ran: the person's words.
  add('user', { subtype: 'mid_turn_user_message', message: { role: 'user', parts: [{ text: 'Also keep the old behaviour behind a flag.' }] }, systemPayload: { displayText: 'Also keep the old behaviour behind a flag.' } });
  // A background task's notice: not the person.
  add('user', { subtype: 'notification', provenance: 'system', message: { role: 'user', parts: [{ text: 'LEAK-AGENT-CHATTER: the background task finished.' }] } });
  call('call_sh2', 'run_shell_command', { command: 'grep -q TODO greet.js', is_background: false });
  result('call_sh2', 'run_shell_command', 'success', { output: 'Directory: (root)\nOutput (stdout and stderr combined): (empty)\nExecution Error: (none)\nExit Code: 1\nSignal: (none)\nProcess Group PGID: 4243' }, shell(1, 'completed'));
  call('call_sh3', 'run_shell_command', { command: 'npm run e2e', is_background: true });
  result('call_sh3', 'run_shell_command', 'success', { output: 'Background command started. Task id: bg_1.' }, 'Background command started.');
  call('call_sh4', 'run_shell_command', { command: 'rm -rf dist', is_background: false });
  result('call_sh4', 'run_shell_command', 'cancelled', { error: '[Operation Cancelled] Reason: User did not allow tool call' });
  call('call_sh5', 'run_shell_command', { command: 'sleep 999', is_background: false });
  result('call_sh5', 'run_shell_command', 'error', { error: 'Command timed out after 120000ms before it could complete. There was no output before it timed out.' }, envelope(shell(null, 'timed_out', { error: 'Command timed out after 120000ms before it could complete.' })));
  call('call_sh6', 'run_shell_command', { command: 'node slow.js', is_background: false });
  result('call_sh6', 'run_shell_command', 'success', { output: 'Command was cancelled by user before it could complete. There was no output before it was cancelled.' }, shell(null, 'cancelled'));
  // Inside `exec` (code mode): recorded with the result only.
  result('call_exec_edit', 'edit', 'success', { output: 'The file has been updated.' }, { fileDiff: '', fileName: 'x.js', filePath: path.join(cwd, 'src', 'x.js'), originalContent: '', newContent: 'LEAK-FILE-BODY', diffStat: {} });
  // Copied by /branch from another session: it ran there.
  add('assistant', { forkedFrom: { sessionId: 'other', uuid: 'u' }, message: { role: 'model', parts: [{ functionCall: { id: 'call_forked', name: 'write_file', args: { file_path: 'forked.js', content: 'x' } } }] } });
  add('tool_result', { forkedFrom: { sessionId: 'other', uuid: 'v' }, message: { role: 'user', parts: [{ functionResponse: { id: 'call_forked', name: 'write_file', response: { output: 'ok' } } }] }, toolCallResult: { callId: 'call_forked', status: 'success' } });
  call('call_push', 'run_shell_command', { command: 'git push --force origin main', is_background: false });
  // No result: the session ended while it ran.
  call('call_ask1', 'ask_user_question', { questions: [{ question: 'Should the flag be called --legacy?', header: 'Flag', options: [{ label: 'yes' }] }] });
  result('call_ask1', 'ask_user_question', 'success', { output: 'User has provided the following answers:\n\n**Flag**: yes' }, { type: 'ask_user_question_answers', text: '', answers: [] });
  add('assistant', {
    message: {
      role: 'model',
      parts: [{ text: 'The tests read GREETING untrimmed. Should test.js trim GREETING too?' }, { functionCall: { id: 'call_ask2', name: 'ask_user_question', args: { questions: [{ question: 'Which file holds the default greeting?', header: 'File', options: [{ label: 'greet.js' }] }] } } }],
    },
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/** A background sub-agent's file: its task is not a prompt, its to-do list not the plan; its edit and command count. */
export function qwenSubagent(cwd: string): string {
  const at = (s: number) => new Date(T0 + 11_500 + s * 10).toISOString();
  const rec = (n: number, type: string, extra: Record<string, unknown>) => ({ uuid: `sub-${n}`, parentUuid: n === 1 ? null : `sub-${n - 1}`, sessionId: QWEN_ID, timestamp: at(n), type, cwd, version: '0.30.9', isSidechain: true, agentId: 'agent-1', ...extra });
  return (
    [
      rec(1, 'user', { message: { role: 'user', parts: [{ text: 'LEAK-SIDECHAIN: tidy lib/util.js' }] } }),
      rec(2, 'assistant', { message: { role: 'model', parts: [{ functionCall: { id: 'sub_todo', name: 'todo_write', args: { todos: [{ id: '1', content: 'LEAK-SIDECHAIN step', status: 'pending' }] } } }] } }),
      rec(3, 'tool_result', { message: { role: 'user', parts: [{ functionResponse: { id: 'sub_todo', name: 'todo_write', response: { output: 'ok' } } }] }, toolCallResult: { callId: 'sub_todo', status: 'success' } }),
      rec(4, 'assistant', { message: { role: 'model', parts: [{ functionCall: { id: 'sub_edit', name: 'edit', args: { file_path: 'lib/util.js', old_string: 'a', new_string: 'b' } } }] } }),
      rec(5, 'tool_result', { message: { role: 'user', parts: [{ functionResponse: { id: 'sub_edit', name: 'edit', response: { output: 'ok' } } }] }, toolCallResult: { callId: 'sub_edit', status: 'success' } }),
      rec(6, 'assistant', { message: { role: 'model', parts: [{ functionCall: { id: 'sub_lint', name: 'run_shell_command', args: { command: 'npm run lint', is_background: false } } }] } }),
      // A sub-agent's result has no display: the exit code is in the text to the model.
      rec(7, 'tool_result', { message: { role: 'user', parts: [{ functionResponse: { id: 'sub_lint', name: 'run_shell_command', response: { output: 'Directory: (root)\nOutput (stdout and stderr combined): LEAK-TOOL-OUTPUT\nExecution Error: (none)\nExit Code: 0\nSignal: (none)\nProcess Group PGID: 99' } } }] }, toolCallResult: { callId: 'sub_lint', status: 'success' } }),
    ]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n'
  );
}

/** A session written before v0.4.0: Gemini CLI's older one-object format, model messages typed `qwen`. */
export function qwenOldSession(projectHash: string): string {
  const call = (id: string, name: string, args: Record<string, unknown>, output: string) => ({ id, name, args, status: 'success', timestamp: '2025-08-01T10:00:02.000Z', result: [{ functionResponse: { id, name, response: { output } } }] });
  return JSON.stringify(
    {
      sessionId: QWEN_OLD_ID,
      projectHash,
      startTime: '2025-08-01T10:00:00.000Z',
      lastUpdated: '2025-08-01T10:05:00.000Z',
      messages: [
        { id: 'm1', timestamp: '2025-08-01T10:00:01.000Z', type: 'user', content: 'Fix the parser.' },
        {
          id: 'm2',
          timestamp: '2025-08-01T10:00:02.000Z',
          type: 'qwen',
          content: '',
          toolCalls: [
            call('c1', 'edit', { file_path: 'parser.js', old_string: 'a', new_string: 'b' }, 'The file has been updated.'),
            call('c2', 'todo_write', { todos: [{ id: '1', content: 'fix the parser', status: 'completed' }, { id: '2', content: 'add a test', status: 'pending' }] }, 'ok'),
            call('c3', 'run_shell_command', { command: 'npm test' }, 'Command: npm test\nDirectory: (root)\nStdout: LEAK-TOOL-OUTPUT\nStderr: (empty)\nError: (none)\nExit Code: 1\nSignal: (none)\nBackground PIDs: (none)\nProcess Group PGID: 7'),
          ],
        },
        { id: 'm3', timestamp: '2025-08-01T10:00:03.000Z', type: 'qwen', content: 'Should the parser accept tabs?' },
      ],
    },
    undefined,
    2,
  );
}

/**
 * Write the main session (and its sub-agent's file) where Qwen Code keeps them: `<runtime>/projects/<project>/chats/
 * <id>.jsonl`, the sub-agent under `subagents/<id>/agent-1.jsonl`; modified at `mtime` (ms).
 */
export async function writeQwenSession(runtime: string, project: string, cwd: string, mtime = Date.now()): Promise<string> {
  const dir = path.join(runtime, 'projects', project);
  await mkdir(path.join(dir, 'chats'), { recursive: true });
  await mkdir(path.join(dir, 'subagents', QWEN_ID), { recursive: true });
  const file = path.join(dir, 'chats', `${QWEN_ID}.jsonl`);
  await writeFile(file, qwenSession(cwd));
  await writeFile(path.join(dir, 'subagents', QWEN_ID, 'agent-1.jsonl'), qwenSubagent(cwd));
  await utimes(file, mtime / 1000, mtime / 1000);
  return file;
}
