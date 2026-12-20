// Synthetic agent sessions for the handoff try-out and the web demo: a Claude Code transcript, a
// Codex rollout and a Cursor agent transcript, written where those agents keep them (under a
// sandbox's CLAUDE_CONFIG_DIR, CODEX_HOME and BATON_CURSOR_DIR), in the shapes the real agents write
// (see code/test/session-fixtures.ts). No real agent runs and no real account is used; `baton handoff --from-session` reads these files the way
// it reads a real session.
//
// Used by infra/try-handoff.mjs (`npm run try`) and infra/export-demo.mjs (`npm run demo:static`).
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * A short Claude Code transcript for `cwd` under `claudeDir` (what CLAUDE_CONFIG_DIR points at), in
 * the shape Claude Code writes (see code/test/session-fixtures.ts): a prompt, a TodoWrite plan, an
 * edit, a new file, a failing test run and an open question.
 */
export async function writeClaudeSession(claudeDir, cwd) {
  const id = '0b7a7e2c-5d1f-4c3e-9a64-2f1e8d9c0a11';
  let t = Date.now() - 5 * 60_000;
  const entry = (type, extra) => ({ type, sessionId: id, cwd, gitBranch: 'main', isSidechain: false, uuid: `u${t}`, timestamp: new Date((t += 7000)).toISOString(), ...extra });
  const user = (content, extra = {}) => entry('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content) => entry('assistant', { message: { role: 'assistant', content } });
  const use = (tid, name, input) => ({ type: 'tool_use', id: tid, name, input });
  const result = (tid, isError, toolUseResult, text) => user([{ type: 'tool_result', tool_use_id: tid, content: text, is_error: isError }], { toolUseResult });
  const lines = [
    user([{ type: 'text', text: 'Make the greeting configurable with GREETING, and keep the tests green.' }]),
    assistant([
      { type: 'text', text: 'I will read the env var in greet.js first.' },
      use('t1', 'TodoWrite', {
        todos: [
          { content: 'Read GREETING in greet.js', status: 'completed', activeForm: 'Reading GREETING' },
          { content: 'Update test.js for the new default', status: 'in_progress', activeForm: 'Updating the test' },
          { content: 'Mention GREETING in README.md', status: 'pending', activeForm: 'Documenting GREETING' },
        ],
      }),
    ]),
    result('t1', false, { oldTodos: [], newTodos: [] }, 'ok'),
    assistant([use('t2', 'Edit', { file_path: path.join(cwd, 'greet.js'), old_string: "'hello'", new_string: "process.env.GREETING ?? 'hello'" })]),
    result('t2', false, { filePath: path.join(cwd, 'greet.js') }, 'ok'),
    assistant([use('t3', 'Write', { file_path: path.join(cwd, 'NOTES.md'), content: '...' })]),
    result('t3', false, { type: 'create', filePath: path.join(cwd, 'NOTES.md') }, 'ok'),
    assistant([use('t4', 'Bash', { command: 'node test.js', description: 'run the test' })]),
    result('t4', true, 'Error: Exit code 1', 'Error: Exit code 1'),
    assistant([{ type: 'text', text: 'The test still expects the old default. Should GREETING be empty-string aware?' }]),
  ];
  const dir = path.join(claudeDir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const then = new Date(t);
  await utimes(file, then, then);
}

/**
 * A short Codex rollout for `cwd` under `codexHome` (CODEX_HOME), in the shape current Codex releases write under
 * $CODEX_HOME/sessions/YYYY/MM/DD (see codexSession in code/test/session-fixtures.ts): session_meta,
 * turn_context, the prompt, `update_plan`, `exec_command` calls (one of them `apply_patch`), and the
 * `item_completed` events for the prompt, commands, file change and final answer.
 */
export async function writeCodexRollout(codexHome, cwd) {
  const id = '01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6a7b';
  let t = Date.now() - 60_000;
  const at = () => new Date((t += 4000)).toISOString();
  const item = (payload) => ({ timestamp: at(), type: 'response_item', payload });
  const done = (it) => ({ timestamp: at(), type: 'event_msg', payload: { type: 'item_completed', item: it } });
  const call = (call_id, name, args) => item({ type: 'function_call', name, arguments: JSON.stringify(args), call_id });
  const out = (call_id, code) => item({ type: 'function_call_output', call_id, output: `Chunk ID: ${call_id}\nWall time: 0.1 seconds\nProcess exited with code ${code}\nOutput:\n` });
  const ran = (cmd, code) => done({ type: 'CommandExecution', id: `cmd-${t}`, command: ['/bin/zsh', '-lc', cmd], cwd, exit_code: code, status: code === 0 ? 'completed' : 'failed', aggregated_output: '', source: 'agent' });
  const prompt = 'Finish what Claude Code started: test.js should pass with and without GREETING.';
  const patch = "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: test.js\n@@\n-if (greeting() !== 'hello') process.exit(1);\n+if (greeting() !== (process.env.GREETING ?? 'hello')) process.exit(1);\n*** End Patch\nEOF";
  const lines = [
    { timestamp: at(), type: 'session_meta', payload: { id, timestamp: at(), cwd, originator: 'codex_cli_rs', cli_version: '0.177.0', source: 'cli', thread_source: 'user' } },
    { timestamp: at(), type: 'turn_context', payload: { cwd, approval_policy: 'on-request', model: 'gpt' } },
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }] }),
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }),
    done({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: prompt, text_elements: [] }] }),
    call('c1', 'update_plan', {
      plan: [
        { step: 'Update test.js for the new default', status: 'completed' },
        { step: 'Decide what an empty GREETING means', status: 'in_progress' },
        { step: 'Mention GREETING in README.md', status: 'pending' },
      ],
    }),
    item({ type: 'function_call_output', call_id: 'c1', output: 'Plan updated' }),
    call('c2', 'exec_command', { cmd: 'node test.js' }),
    out('c2', 1),
    ran('node test.js', 1),
    call('c3', 'exec_command', { cmd: patch }),
    out('c3', 0),
    done({ type: 'FileChange', id: 'f1', status: 'completed', changes: { [path.join(cwd, 'test.js')]: { type: 'update', unified_diff: '@@', move_path: null } } }),
    call('c4', 'exec_command', { cmd: 'node test.js' }),
    out('c4', 0),
    ran('node test.js', 0),
    call('c5', 'exec_command', { cmd: 'GREETING= node test.js' }),
    out('c5', 1),
    ran('GREETING= node test.js', 1),
    done({ type: 'AgentMessage', id: 'a1', phase: 'final_answer', content: [{ type: 'Text', text: 'test.js passes now. An empty GREETING prints an empty line. Should an empty GREETING fall back to hello?' }] }),
  ];
  const day = new Date();
  const dir = path.join(codexHome, 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `rollout-${day.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/**
 * A short Cursor agent transcript for `cwd` under `cursorDir` (what BATON_CURSOR_DIR points at; Cursor's
 * own is ~/.cursor), filed as Cursor files them: projects/<folder>/agent-transcripts/<id>/<id>.jsonl,
 * <folder> being the workspace path with each run of other characters than letters and digits turned
 * into one "-". The shape Cursor writes (see cursorSession in code/test/session-fixtures.ts): role and
 * message.content lines with text and tool_use parts, `turn_ended`, and no tool results: a prompt with
 * Cursor's <timestamp> and <user_query>, a TodoWrite to-do list, a Write, two Shell runs and an open question.
 */
export async function writeCursorSession(cursorDir, cwd) {
  const id = '3c5d7e9f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
  const now = new Date(Date.now() - 60_000);
  // Cursor's own wording, e.g. "Sunday, Dec 20, 2026, 4:29 PM (UTC)" (written out, not left to the locale).
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][now.getUTCDay()];
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][now.getUTCMonth()];
  const day = `${weekday}, ${month} ${now.getUTCDate()}, ${now.getUTCFullYear()}`;
  const clock = `${now.getUTCHours() % 12 || 12}:${String(now.getUTCMinutes()).padStart(2, '0')} ${now.getUTCHours() < 12 ? 'AM' : 'PM'}`;
  const user = (text) => ({ role: 'user', message: { content: [{ type: 'text', text }] } });
  const assistant = (...content) => ({ role: 'assistant', message: { content } });
  const use = (name, input) => ({ type: 'tool_use', name, input });
  const lines = [
    user(`<timestamp>${day}, ${clock} (UTC)</timestamp>\n<user_query>\nDocument GREETING in README.md and check the tests still pass.\n</user_query>`),
    assistant(
      { type: 'text', text: 'I will add a README section first.' },
      use('TodoWrite', {
        merge: false,
        todos: [
          { id: 'readme', content: 'Mention GREETING in README.md', status: 'in_progress' },
          { id: 'empty', content: 'Decide what an empty GREETING means', status: 'pending' },
        ],
      }),
    ),
    assistant(use('Write', { path: path.join(cwd, 'README.md'), contents: '# greeter\n\nSet GREETING to change the greeting.\n' })),
    assistant(use('TodoWrite', { merge: true, todos: [{ id: 'readme', status: 'completed' }, { id: 'empty', status: 'in_progress' }] })),
    assistant(use('Shell', { command: 'node test.js', description: 'Run the test', working_directory: cwd })),
    assistant(use('Shell', { command: 'GREETING= node test.js', description: 'Run it with an empty GREETING', working_directory: cwd })),
    assistant({ type: 'text', text: 'README.md documents GREETING now. Should an empty GREETING fall back to hello?' }),
    { type: 'turn_ended', status: 'success' },
  ];
  const project = cwd.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const dir = path.join(cursorDir, 'projects', project, 'agent-transcripts', id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
