import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { qodercnFolderName } from '../src/qodercn-session.js';

/**
 * A Qoder CLI CN session in the shape the published bundle (`@qodercn-ai/qoderclicn` 1.2.3, `bundle/qoderclicn.js`)
 * writes: Claude Code's JSONL transcript with Qoder CLI's tool results (the CN build is the same program with a
 * different brand configuration). Every string a brief must never show is marked LEAK-*.
 */

export const QODERCN_ID = '5e8a1c3d-2b4f-4a6e-9c7d-8e9f0a1b2c3d';
export const QODERCN_SECOND_ID = '6f9b2d4e-3c5a-4b7f-8d6e-7f8a9b0c1d2e';

export const jsonl = (entries: unknown[]): string => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;

export function qodercnStory(cwd: string, id = QODERCN_ID, outside = '/elsewhere/notes.txt'): Record<string, unknown>[] {
  let t = Date.parse('2026-12-21T10:00:00.000Z');
  let n = 0;
  const base = (type: string, extra: Record<string, unknown>) => ({
    type,
    sessionId: id,
    cwd,
    gitBranch: 'main',
    version: '1.2.3',
    userType: 'external',
    isSidechain: false,
    uuid: `n${++n}`,
    parentUuid: n > 1 ? `n${n - 1}` : null,
    timestamp: new Date((t += 1000)).toISOString(),
    ...extra,
  });
  const user = (content: unknown, extra: Record<string, unknown> = {}) => base('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content: unknown[]) => base('assistant', { message: { role: 'assistant', content } });
  const use = (toolId: string, name: string, input: unknown) => ({ type: 'tool_use', id: toolId, name, input });
  const result = (toolId: string, isError: boolean, toolUseResult: unknown, text = 'LEAK-TOOL-OUTPUT') =>
    user([{ type: 'tool_result', tool_use_id: toolId, content: text, is_error: isError }], { toolUseResult, sourceToolAssistantUUID: `n${n - 1}` });
  const file = (rel: string) => path.join(cwd, rel);
  return [
    { type: 'file-history-snapshot', messageId: 'm0', snapshot: {} },
    user('<local-command-caveat>Caveat: LEAK-REMINDER</local-command-caveat>', { isMeta: true }),
    user([{ type: 'text', text: 'Add a --port flag to the server, default 8080, and make the tests pass.\n<system-reminder>LEAK-REMINDER</system-reminder>' }]),
    assistant([
      { type: 'thinking', thinking: 'LEAK-REASONING', signature: 'x' },
      { type: 'text', text: 'LEAK-AGENT-CHATTER: I will start with the parser.' },
      use('t1', 'TodoWrite', {
        todos: [
          { content: 'Parse --port in the CLI', status: 'completed', activeForm: 'Parsing --port' },
          { content: 'Update the server tests', status: 'in_progress', activeForm: 'Updating tests' },
          { content: 'Document the flag in the README', status: 'pending', activeForm: 'Documenting' },
        ],
      }),
    ]),
    result('t1', false, { oldTodos: [], newTodos: [] }),
    assistant([use('t2', 'Edit', { file_path: file('src/server.js'), old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY 2' })]),
    result('t2', false, { filePath: file('src/server.js'), oldString: 'LEAK-FILE-BODY', newString: 'x', structuredPatch: [] }),
    assistant([use('t3', 'Write', { file_path: file('src/port.js'), content: 'LEAK-FILE-BODY' })]),
    result('t3', false, { type: 'create', filePath: file('src/port.js'), content: 'LEAK-FILE-BODY', structuredPatch: [] }),
    assistant([use('t4', 'Edit', { file_path: file('src/missing.js'), old_string: 'a', new_string: 'b' })]),
    result('t4', true, 'Error: File does not exist.'),
    assistant([use('t5', 'Write', { file_path: outside, content: 'LEAK-FILE-BODY' })]),
    result('t5', false, { type: 'create', filePath: outside }),
    assistant([use('t6', 'Bash', { command: 'npm test', description: 'run tests' })]),
    // Qoder CLI CN's Bash result: an object with exitCode; the content is stdout/stderr/"Exit code N".
    result('t6', true, { stdout: '', stderr: 'LEAK-TOOL-OUTPUT', interrupted: false, isError: true, isImage: false, exitCode: 1 }, 'stdout:\n(empty)\nstderr:\nLEAK-TOOL-OUTPUT\nExit code 1'),
    assistant([use('t7', 'Bash', { command: 'npm run lint' })]),
    result('t7', false, { stdout: 'LEAK-TOOL-OUTPUT', stderr: '', interrupted: false, isImage: false, exitCode: 0 }),
    // A sub-agent's turn written in the same file: isSidechain, not the session's own.
    base('user', { isSidechain: true, message: { role: 'user', content: 'LEAK-SIDECHAIN prompt' } }),
    base('assistant', { isSidechain: true, message: { role: 'assistant', content: [use('s1', 'Edit', { file_path: file('LEAK-SIDECHAIN.js') })] } }),
    user([{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }], { isSidechain: true }),
    // A question answered before the latest prompt is not open.
    assistant([use('t10', 'AskUserQuestion', { questions: [{ question: 'Use yargs or parseArgs?', header: 'Parser', multiSelect: false, options: [] }] })]),
    result('t10', false, 'User answered: parseArgs'),
    // Asked, never answered, then the user moved on with a new prompt: not open either.
    assistant([use('t12', 'AskUserQuestion', { questions: [{ question: 'Which port range is allowed here?', header: 'Range', multiSelect: false, options: [] }] })]),
    user('<task-notification>LEAK-REMINDER</task-notification>'),
    user([{ type: 'text', text: 'Also keep the old behaviour behind a flag.' }]),
    assistant([{ type: 'text', text: 'Should the port flag also work for --host?' }]),
    assistant([use('t13', 'Bash', { command: 'npm run build' })]),
  ];
}

/** Write a Qoder CLI CN session where the CLI files it: `<home>/projects/<folder>/<id>.jsonl`, with its state folder and a sub-agent file beside it. */
export async function writeQodercnSession(home: string, cwd: string, id: string, entries: Record<string, unknown>[]): Promise<string> {
  const dir = path.join(home, 'projects', qodercnFolderName(cwd));
  await mkdir(path.join(dir, id, 'subagents'), { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, jsonl(entries));
  // Qoder CLI CN's own session state beside the transcript (some segments encrypted); Baton never reads it.
  await writeFile(path.join(dir, id, 'state.json'), JSON.stringify({ sessionId: id, revision: 1, data: { secret: 'LEAK-STATE' }, items: {} }));
  await writeFile(path.join(dir, id, 'subagents', 'agent-1.jsonl'), jsonl([{ type: 'user', sessionId: id, cwd, isSidechain: true, message: { role: 'user', content: 'LEAK-SIDECHAIN subagent' } }]));
  return file;
}
