import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Synthetic agent sessions for the brief tests. Every line follows a shape found in real
 * transcripts (checked read-only by counting entry and field kinds in local sessions; no content
 * was copied). Strings marked LEAK must never reach a brief: reasoning, tool output, file
 * contents, the agent's other messages, sub-agent turns, secrets.
 */

export const LEAKS = [
  'LEAK-REASONING',
  'LEAK-TOOL-OUTPUT',
  'LEAK-FILE-BODY',
  'LEAK-AGENT-CHATTER',
  'LEAK-SIDECHAIN',
  'LEAK-REMINDER',
  'abc123secretvalue',
  'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234',
];

const jsonl = (entries: unknown[]): string => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';

/** A Claude Code session in `cwd`: two prompts, a todo list, edits, failing commands, open questions. */
export function claudeSession(cwd: string, id = '5f0c2a9e-1111-4222-8333-944445555666', outside = '/elsewhere/notes.txt'): string {
  let t = Date.parse('2026-12-19T09:00:00.000Z');
  const base = (type: string, extra: Record<string, unknown>) => ({
    type,
    sessionId: id,
    cwd,
    gitBranch: 'main',
    isSidechain: false,
    uuid: `u${t}`,
    timestamp: new Date((t += 1000)).toISOString(),
    ...extra,
  });
  const user = (content: unknown, extra: Record<string, unknown> = {}) => base('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content: unknown[]) => base('assistant', { message: { role: 'assistant', content } });
  const use = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
  const result = (id: string, isError: boolean, toolUseResult: unknown, text = 'LEAK-TOOL-OUTPUT') =>
    user([{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }], { toolUseResult });
  const file = (rel: string) => path.join(cwd, rel);
  return jsonl([
    { type: 'file-history-snapshot', messageId: 'm0', snapshot: {} },
    user('<local-command-caveat>Caveat: LEAK-REMINDER</local-command-caveat>', { isMeta: true }),
    user('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>'),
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
    result('t6', true, 'Error: Exit code 1\nLEAK-TOOL-OUTPUT'),
    assistant([use('t7', 'Bash', { command: 'npm run lint' })]),
    result('t7', true, 'Error: Exit code 2\nLEAK-TOOL-OUTPUT'),
    assistant([use('t8', 'Bash', { command: 'export API_TOKEN=abc123secretvalue && git push https://ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234@example.com/r.git' })]),
    result('t8', true, 'Error: Exit code 128\nLEAK-TOOL-OUTPUT'),
    assistant([use('t9', 'Bash', { command: 'npm run lint' })]),
    result('t9', false, { stdout: 'LEAK-TOOL-OUTPUT', stderr: '', interrupted: false }),
    // A sub-agent's turn in the same file: not the session's own.
    base('user', { isSidechain: true, message: { role: 'user', content: 'LEAK-SIDECHAIN prompt' } }),
    base('assistant', { isSidechain: true, message: { role: 'assistant', content: [use('s1', 'Edit', { file_path: file('LEAK-SIDECHAIN.js') })] } }),
    user([{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }], { isSidechain: true }),
    // A question answered before the latest prompt is not open.
    assistant([use('t10', 'AskUserQuestion', { questions: [{ question: 'Use yargs or parseArgs?', header: 'Parser', multiSelect: false, options: [] }] })]),
    result('t10', false, 'User answered: parseArgs'),
    // Asked, never answered, then the user moved on with a new prompt: not open either.
    assistant([use('t12', 'AskUserQuestion', { questions: [{ question: 'Which port range is allowed here?', header: 'Range', multiSelect: false, options: [] }] })]),
    user('<task-notification>LEAK-REMINDER</task-notification>'),
    user('Also accept PORT from the environment.'),
    assistant([use('t11', 'AskUserQuestion', { questions: [{ question: 'Should --port accept 0 for a random port?', header: 'Port', multiSelect: false, options: [] }] })]),
    assistant([{ type: 'text', text: 'The tests still fail on CI. Do you want me to keep the old SERVER_PORT variable as a fallback? I can also update the docs.' }]),
  ]);
}

/** A Codex CLI rollout: `user_message` events, `update_plan`, `shell` calls with exit codes, `apply_patch`. */
export function codexCliSession(cwd: string, id = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001'): string {
  let t = Date.parse('2026-12-19T10:00:00.000Z');
  const at = () => new Date((t += 1000)).toISOString();
  const item = (payload: unknown) => ({ timestamp: at(), type: 'response_item', payload });
  const event = (payload: unknown) => ({ timestamp: at(), type: 'event_msg', payload });
  const call = (call_id: string, name: string, args: unknown) => item({ type: 'function_call', name, arguments: JSON.stringify(args), call_id });
  const out = (call_id: string, output: string) => item({ type: 'function_call_output', call_id, output });
  return jsonl([
    { timestamp: at(), type: 'session_meta', payload: { id, timestamp: at(), cwd, originator: 'codex_cli_rs', cli_version: '0.0.0', instructions: null } },
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }] }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the flaky retry test in test/retry.test.js.' }] }),
    event({ type: 'user_message', message: 'Fix the flaky retry test in test/retry.test.js.', images: [] }),
    { timestamp: at(), type: 'turn_context', payload: { cwd, approval_policy: 'on-request', model: 'x' } },
    item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'LEAK-REASONING' }], encrypted_content: 'LEAK-REASONING' }),
    call('c1', 'update_plan', {
      explanation: 'LEAK-AGENT-CHATTER',
      plan: [
        { step: 'Reproduce the flake', status: 'completed' },
        { step: 'Replace the sleep with a fake timer', status: 'in_progress' },
        { step: 'Run the suite 20 times', status: 'pending' },
      ],
    }),
    out('c1', 'Plan updated'),
    call('c2', 'shell', { command: ['bash', '-lc', 'npm test -- retry'], workdir: cwd }),
    out('c2', JSON.stringify({ output: 'LEAK-TOOL-OUTPUT', metadata: { exit_code: 1, duration_seconds: 1.2 } })),
    item({
      type: 'custom_tool_call',
      name: 'apply_patch',
      call_id: 'c3',
      input: '*** Begin Patch\n*** Update File: src/retry.js\n@@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY\n*** Add File: test/clock.js\n+LEAK-FILE-BODY\n*** End Patch\n',
    }),
    item({ type: 'custom_tool_call_output', call_id: 'c3', output: JSON.stringify({ output: 'Success. Updated the following files:\nM src/retry.js', metadata: { exit_code: 0 } }) }),
    item({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'c4', input: '*** Begin Patch\n*** Update File: src/never.js\n@@\n-a\n+b\n*** End Patch\n' }),
    item({ type: 'custom_tool_call_output', call_id: 'c4', output: 'apply_patch verification failed: LEAK-TOOL-OUTPUT' }),
    call('c5', 'shell', { command: ['bash', '-lc', 'git push origin HEAD'] }),
    out('c5', 'Process exited with code 128\nLEAK-TOOL-OUTPUT'),
    item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The fake timer fixes it locally. Should the retry count come from config instead of a constant?' }] }),
    event({ type: 'agent_message', message: 'The fake timer fixes it locally. Should the retry count come from config instead of a constant?' }),
  ]);
}

/** A Codex Desktop rollout: `item_completed` events (`UserMessage`, `CommandExecution`, `FileChange`, `AgentMessage`). */
export function codexDesktopSession(cwd: string, id = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0002'): string {
  let t = Date.parse('2026-12-19T11:00:00.000Z');
  const at = () => new Date((t += 1000)).toISOString();
  const done = (item: Record<string, unknown>) => ({ timestamp: at(), type: 'event_msg', payload: { type: 'item_completed', item } });
  const item = (payload: unknown) => ({ timestamp: at(), type: 'response_item', payload });
  return jsonl([
    { timestamp: at(), type: 'session_meta', payload: { id, timestamp: at(), cwd, originator: 'Codex Desktop', cli_version: '0.0.0', base_instructions: { text: 'LEAK-AGENT-CHATTER' } } },
    item({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'LEAK-AGENT-CHATTER' }] }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Rename the --out flag and update its callers.' }] }),
    done({ type: 'UserMessage', id: 'i1', content: [{ type: 'text', text: 'Rename the --out flag and update its callers.', text_elements: [] }] }),
    done({ type: 'Reasoning', id: 'i2', summary_text: ['LEAK-REASONING'], raw_content: [] }),
    item({ type: 'custom_tool_call', name: 'exec', call_id: 'x1', input: 'const r = await tools.exec_command({ cmd: "npm run build" }); text(r);' }),
    item({ type: 'custom_tool_call_output', call_id: 'x1', output: [{ type: 'input_text', text: 'LEAK-TOOL-OUTPUT' }] }),
    done({ type: 'CommandExecution', id: 'i3', command: ['/bin/zsh', '-lc', 'npm run build'], cwd, exit_code: 2, status: 'failed', aggregated_output: 'LEAK-TOOL-OUTPUT', source: 'unified_exec_startup' }),
    done({ type: 'CommandExecution', id: 'i4', command: ['/bin/zsh', '-lc', 'git status --short'], cwd, exit_code: 0, status: 'completed', aggregated_output: 'LEAK-TOOL-OUTPUT', source: 'unified_exec_startup' }),
    done({
      type: 'FileChange',
      id: 'i5',
      status: 'completed',
      changes: {
        [path.join(cwd, 'src/cli.js')]: { type: 'update', unified_diff: '@@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY\n', move_path: null },
        [path.join(cwd, 'src/flags.js')]: { type: 'add', content: 'LEAK-FILE-BODY' },
      },
    }),
    done({ type: 'AgentMessage', id: 'i6', phase: 'commentary', content: [{ type: 'Text', text: 'LEAK-AGENT-CHATTER?' }] }),
    done({ type: 'AgentMessage', id: 'i7', phase: 'final_answer', content: [{ type: 'Text', text: 'Renamed in two files. Which name do you prefer, --output or --dest?' }] }),
  ]);
}

/**
 * A Codex rollout as current releases (`codex_exec`, the CLI) write it: `session_meta` with
 * `source`, prompts as `item_completed` `UserMessage`, commands through `exec_command` (`cmd`)
 * with "Process exited with code N" outputs and `CommandExecution` events, and patches as
 * `apply_patch <<'EOF'` commands with no `FileChange` event. The second patch exits 1: it did not
 * apply, and the output says nothing but the exit code.
 */
export function codexExecSession(cwd: string, id = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0003'): string {
  let t = Date.parse('2026-12-19T12:00:00.000Z');
  const at = () => new Date((t += 1000)).toISOString();
  const item = (payload: unknown) => ({ timestamp: at(), type: 'response_item', payload });
  const done = (it: Record<string, unknown>) => ({ timestamp: at(), type: 'event_msg', payload: { type: 'item_completed', item: it } });
  const exec = (call_id: string, cmd: string) => item({ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd, yield_time_ms: 10000 }), call_id });
  const exited = (call_id: string, code: number) =>
    item({ type: 'function_call_output', call_id, output: `Chunk ID: ${call_id}\nWall time: 0.2 seconds\nProcess exited with code ${code}\nOriginal token count: 9\nOutput:\nLEAK-TOOL-OUTPUT` });
  const ran = (cmd: string, code: number) =>
    done({ type: 'CommandExecution', id: `i${t}`, command: ['/bin/zsh', '-lc', cmd], cwd, exit_code: code, status: code === 0 ? 'completed' : 'failed', aggregated_output: 'LEAK-TOOL-OUTPUT', source: 'agent' });
  const patch = (file: string) => `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: ${file}\n@@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY\n*** End Patch\nEOF`;
  return jsonl([
    { timestamp: at(), type: 'session_meta', payload: { id, timestamp: at(), cwd, originator: 'codex_exec', cli_version: '0.0.0', source: 'exec', thread_source: 'user', base_instructions: { text: 'LEAK-AGENT-CHATTER' } } },
    { timestamp: at(), type: 'turn_context', payload: { cwd, approval_policy: 'never', model: 'x' } },
    item({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'LEAK-AGENT-CHATTER' }] }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Make the cache size configurable.' }] }),
    done({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Make the cache size configurable.', text_elements: [] }] }),
    item({ type: 'reasoning', summary: [], encrypted_content: 'LEAK-REASONING' }),
    exec('e1', patch('src/cache.js')),
    exited('e1', 0),
    exec('e2', patch('src/missing.js')),
    exited('e2', 1),
    exec('e3', 'npm test'),
    exited('e3', 1),
    ran('npm test', 1),
    done({ type: 'AgentMessage', id: 'a1', phase: 'commentary', content: [{ type: 'Text', text: 'LEAK-AGENT-CHATTER: is that right?' }] }),
    done({ type: 'AgentMessage', id: 'a2', phase: 'final_answer', content: [{ type: 'Text', text: 'The size is read from CACHE_SIZE now. Should 0 turn the cache off?' }] }),
  ]);
}

/** Codex sub-agent rollout: its own file, naming the parent. Never listed as a session. */
export function codexSubagentSession(cwd: string, parent: string): string {
  return jsonl([{ timestamp: '2026-12-19T12:00:00.000Z', type: 'session_meta', payload: { id: '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0099', cwd, parent_thread_id: parent } }]);
}

/** Where Claude Code files a session for `cwd` under the config folder `claudeDir`. */
export async function writeClaude(claudeDir: string, cwd: string, id: string, text: string): Promise<string> {
  const folder = path.join(claudeDir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  await writeFile(file, text);
  return file;
}

/** Where Codex files a rollout under `codexHome`. */
export async function writeCodex(codexHome: string, id: string, text: string): Promise<string> {
  const folder = path.join(codexHome, 'sessions', '2026', '12', '19');
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `rollout-2026-12-19T10-00-00-${id}.jsonl`);
  await writeFile(file, text);
  return file;
}

/**
 * A Cursor agent transcript for `cwd` (the editor's Agent and `cursor-agent` write the same shape):
 * `{ role, message: { content: [text | tool_use] } }` lines and `turn_ended`, with the tools as real
 * transcripts call them (StrReplace, Write, ApplyPatch, Delete, Read, Grep, Shell, CreatePlan,
 * TodoWrite with merge, AskQuestion). No tool results, as in Cursor's own files.
 */
export function cursorSession(cwd: string, outside = '/elsewhere/notes.txt'): string {
  const user = (text: string, ...more: string[]) => ({ role: 'user', message: { content: [{ type: 'text', text }, ...more.map((t) => ({ type: 'text', text: t }))] } });
  const assistant = (...content: unknown[]) => ({ role: 'assistant', message: { content } });
  const text = (t: string) => ({ type: 'text', text: t });
  const use = (name: string, input: unknown) => ({ type: 'tool_use', name, input });
  const file = (p: string) => path.join(cwd, p);
  return jsonl([
    user(
      '<timestamp>Saturday, Dec 19, 2026, 5:00 PM (UTC+8)</timestamp>\n<user_query>\nAdd a --port flag to the server, default 8080, and make the tests pass.\n</user_query>',
      '<attached_files>\nLEAK-REMINDER: the open editor tabs Cursor attaches\n</attached_files>',
    ),
    assistant(text('LEAK-AGENT-CHATTER: I will plan this first.'), use('CreatePlan', {
      name: 'Port flag',
      overview: 'LEAK-AGENT-CHATTER overview',
      plan: 'LEAK-AGENT-CHATTER plan body',
      todos: [
        { id: 'cli', content: 'Parse --port in the CLI' },
        { id: 'tests', content: 'Update the server tests' },
        { id: 'docs', content: 'Document --port in README.md' },
      ],
    })),
    assistant(use('TodoWrite', { merge: true, todos: [{ id: 'cli', status: 'completed' }, { id: 'tests', status: 'in_progress' }] })),
    assistant(use('Read', { path: file('src/server.js') }), use('Grep', { pattern: 'listen', path: cwd })),
    assistant(use('StrReplace', { path: file('src/server.js'), old_string: 'listen(80);', new_string: 'LEAK-FILE-BODY listen(port());' })),
    assistant(use('Write', { path: file('src/port.js'), contents: 'LEAK-FILE-BODY\nexport const port = () => 8080;\n' })),
    assistant(use('ApplyPatch', '*** Begin Patch\n*** Add File: test/port.test.js\n+LEAK-FILE-BODY\n*** End Patch')),
    assistant(use('Delete', { path: file('old.js') })),
    assistant(use('Shell', { command: 'npm test', description: 'Run the tests', working_directory: cwd, block_until_ms: 30000 })),
    assistant(use('Shell', { command: 'export API_TOKEN=abc123secretvalue && npm run e2e', description: 'e2e' })),
    assistant(use('Shell', { command: 'npm test', description: 'Run the tests again' })),
    assistant(use('Write', { path: outside, contents: 'LEAK-FILE-BODY' })),
    assistant(use('TodoWrite', { merge: true, todos: [{ id: 'flaky', content: 'Fix the flaky retry test', status: 'cancelled' }] })),
    assistant(text('LEAK-AGENT-CHATTER: the tests ran.')),
    { type: 'turn_ended', status: 'success' },
    user('<timestamp>Saturday, Dec 19, 2026, 5:20 PM (UTC+8)</timestamp>\n<user_query>\nNow make it work on Windows too.\n</user_query>'),
    assistant(use('AskQuestion', { title: 'Port', questions: [{ id: 'q1', prompt: 'Should --port accept 0 for a random port?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] })),
    assistant(text('Port 8080 stays the default. Which README section should document --port?')),
    { type: 'turn_ended', status: 'aborted' },
  ]);
}

/** Where Cursor files a transcript for the workspace folder `cwd` under its data folder `cursorDir` (~/.cursor). */
export async function writeCursor(cursorDir: string, cwd: string, id: string, text: string): Promise<string> {
  const project = cwd.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const folder = path.join(cursorDir, 'projects', project, 'agent-transcripts', id);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  await writeFile(file, text);
  return file;
}
