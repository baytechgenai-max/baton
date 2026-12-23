// Synthetic agent sessions for the handoff try-out and the web demo: a Claude Code transcript, a
// Codex rollout, a Cursor agent transcript, Gemini CLI sessions (both of its shapes), an OpenCode
// session, a GitHub Copilot CLI session, a Cline task, an Aider chat history, a Roo Code task, a Kilo Code 7 session (and Zed, VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Open Interpreter, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix and Qoder CLI ones further down), written where those agents keep them (under a
// sandbox's CLAUDE_CONFIG_DIR, CODEX_HOME, BATON_CURSOR_DIR, GEMINI_CLI_HOME, XDG_DATA_HOME, COPILOT_HOME
// BATON_CLINE_DIR, BATON_ROO_DIR and BATON_KILO_DIR; Aider's history is a file at the top of the project), in the shapes the real agents write (see code/test/session-fixtures.ts,
// opencode-fixtures.ts, copilot-fixtures.ts, cline-fixtures.ts, aider-fixtures.ts and roo-fixtures.ts). No real agent runs and no real account is used; `baton handoff --from-session` reads these files the way
// it reads a real session.
//
// Used by infra/try-handoff.mjs (`npm run try`) and infra/export-demo.mjs (`npm run demo:static`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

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
export async function writeCodexRollout(codexHome, cwd, id = '01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6a7b') {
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
 * An Open Interpreter rollout for `cwd` under `oiHome` (INTERPRETER_HOME in try-handoff, standing in for
 * ~/.openinterpreter): Open Interpreter is a fork of Codex and writes the same sessions/YYYY/MM/DD/rollout-*.jsonl
 * (codex-rs/rollout/src/recorder.rs, tag rust-v0.0.71), so this is writeCodexRollout with an id of its own.
 */
export async function writeOpenInterpreterRollout(oiHome, cwd) {
  await writeCodexRollout(oiHome, cwd, '01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6a7c');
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

/**
 * A short Gemini CLI session for `cwd` under `geminiHome` (what GEMINI_CLI_HOME points at; Gemini CLI's
 * own is the home folder), filed as Gemini CLI files them: .gemini/tmp/<project>/chats/session-*.
 * `shape`:
 * - 'json': as releases before 2026 wrote it, one JSON object per session (session-*.json) in a folder
 *   named by the SHA-256 of the folder's path; the shell tool's output always ends with "Exit Code: N";
 * - 'jsonl': as current releases write it (see geminiSession in code/test/session-fixtures.ts), a
 *   JSONL log (header, messages written again whole as their tool calls end, $set records) in a folder
 *   with a short name kept in .gemini/projects.json and in its .project_root; "Exit Code" only when not 0.
 * The 'json' one documents GREETING and finds the empty case fails; the 'jsonl' one fixes it.
 */
export async function writeGeminiSession(geminiHome, cwd, shape) {
  const { createHash } = await import('node:crypto');
  const id = shape === 'json' ? '4d6e8fa0-2b3c-4d5e-8f60-7a8b9c0d1e2f' : '5e7f9a1b-3c4d-4e5f-8a6b-7c8d9e0f1a2b';
  let t = Date.now() - (shape === 'json' ? 3 : 1) * 60_000;
  const at = () => new Date((t += 3000)).toISOString();
  const response = (cid, name, output) => [{ functionResponse: { id: cid, name, response: { output } } }];
  const call = (cid, name, args, output, extra = {}) => ({ id: cid, name, args, status: 'success', timestamp: at(), result: response(cid, name, output), ...extra });
  const gemini = path.join(geminiHome, '.gemini');
  let folder;
  if (shape === 'json') {
    const ran = (command, code) => `Command: ${command}\nDirectory: (root)\nOutput: \nError: (none)\nExit Code: ${code}\nSignal: (none)\nBackground PIDs: (none)\nProcess Group PGID: 4100`;
    folder = path.join(gemini, 'tmp', createHash('sha256').update(cwd).digest('hex'));
    const session = {
      sessionId: id,
      projectHash: createHash('sha256').update(cwd).digest('hex'),
      startTime: at(),
      lastUpdated: at(),
      messages: [
        { id: 'm1', timestamp: at(), type: 'user', content: 'Check what an empty GREETING does and write it down in NOTES.md.' },
        { id: 'm2', timestamp: at(), type: 'gemini', content: 'Writing it down first.', toolCalls: [call('c1', 'write_todos', { todos: [{ description: 'Note the empty GREETING case in NOTES.md', status: 'completed' }, { description: 'Make an empty GREETING fall back to hello', status: 'in_progress' }] }, 'ok')] },
        { id: 'm3', timestamp: at(), type: 'gemini', content: '', toolCalls: [call('c2', 'replace', { file_path: path.join(cwd, 'NOTES.md'), old_string: 'greeting.', new_string: 'greeting; an empty one prints nothing.' }, 'Successfully modified file')] },
        { id: 'm4', timestamp: at(), type: 'gemini', content: '', toolCalls: [call('c3', 'run_shell_command', { command: 'GREETING= node test.js' }, ran('GREETING= node test.js', 1))] },
        { id: 'm5', timestamp: at(), type: 'gemini', content: 'An empty GREETING still fails test.js. Should it fall back to hello, or print an empty line?' },
      ],
    };
    session.lastUpdated = at();
    await mkdir(path.join(folder, 'chats'), { recursive: true });
    const file = path.join(folder, 'chats', `session-${session.startTime.slice(0, 16).replace(/:/g, '-')}-${id.slice(0, 8)}.json`);
    await writeFile(file, JSON.stringify(session, null, 2) + '\n');
    return file;
  }
  const shell = (out, code) => `<untrusted_context>\nOutput: ${out}\n${code ? `Exit Code: ${code}\n` : ''}Process Group PGID: 4200\n</untrusted_context>`;
  const name = path.basename(cwd);
  folder = path.join(gemini, 'tmp', name);
  const lines = [{ sessionId: id, projectHash: createHash('sha256').update(cwd).digest('hex'), startTime: at(), lastUpdated: at(), kind: 'main' }];
  lines.push({ id: 'u1', timestamp: at(), type: 'user', content: [{ text: 'An empty GREETING should fall back to hello. Make test.js pass both ways.' }] });
  /** A gemini message, written with its call scheduled and again once it ended, as Gemini CLI writes it. */
  const turn = (mid, c, content = '') => {
    const { status, result, resultDisplay, ...scheduled } = c;
    lines.push({ id: mid, timestamp: c.timestamp, type: 'gemini', content, toolCalls: [{ ...scheduled, status: 'scheduled' }] });
    lines.push({ id: mid, timestamp: c.timestamp, type: 'gemini', content, toolCalls: [c] });
    lines.push({ $set: { lastUpdated: at() } });
  };
  turn('g1', call('t1', 'write_todos', { todos: [{ description: 'Make an empty GREETING fall back to hello', status: 'in_progress' }, { description: 'Run test.js with and without GREETING', status: 'pending' }] }, 'ok'), 'Updating greet.js.');
  turn('g2', call('t2', 'replace', { file_path: path.join(cwd, 'greet.js'), old_string: "process.env.GREETING ?? 'hello'", new_string: "process.env.GREETING || 'hello'" }, 'Successfully modified file', { resultDisplay: { fileDiff: "@@\n-x\n+y", isNewFile: false } }));
  turn('g3', call('t3', 'run_shell_command', { command: 'node test.js' }, shell('', 0)));
  turn('g4', call('t4', 'run_shell_command', { command: 'GREETING= node test.js' }, shell('', 1)));
  turn('g5', call('t5', 'run_shell_command', { command: 'npm run e2e' }, 'The e2e run printed a long log; summarized: some steps were skipped.'));
  lines.push({ id: 'g6', timestamp: at(), type: 'gemini', content: 'greet.js falls back to hello now, but test.js still expects the empty string. Should test.js change too?' });
  await mkdir(path.join(folder, 'chats'), { recursive: true });
  await writeFile(path.join(folder, '.project_root'), cwd);
  await writeFile(path.join(gemini, 'projects.json'), JSON.stringify({ projects: { [cwd]: name } }, null, 2) + '\n');
  const file = path.join(folder, 'chats', `session-${lines[0].startTime.slice(0, 16).replace(/:/g, '-')}-${id.slice(0, 8)}.jsonl`);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

/**
 * A short OpenCode session for `cwd` under `dataDir` (OpenCode's data folder: $XDG_DATA_HOME/opencode),
 * in the shape OpenCode 2.x keeps it (see code/test/opencode-fixtures.ts): `session_v2`,
 * `session_message` and `session_part` rows in `opencode.db`, written with Node's node:sqlite (22.13+)
 * or the sqlite3 command. With neither here (Node 20 with no sqlite3), the same session as OpenCode
 * 1.0-1.1 kept it, JSON files under storage/, which Baton reads without SQLite. A todowrite plan, an
 * edit of test.js, two shell runs with their exit codes (one fails) and an open question.
 * Returns { layout: 'opencode.db' | 'storage/', file }.
 */
export async function writeOpenCodeSession(dataDir, cwd) {
  const id = 'ses_5f1a2b3c4d5eTryHandoff0001';
  const project = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  let t = Date.now() - 40_000;
  const at = () => (t += 3000);
  const plan = [
    { content: 'Make test.js expect hello for an empty GREETING', status: 'completed' },
    { content: 'Cover GREETING=hi in test.js', status: 'in_progress' },
  ];
  const ask = 'GREETING=hi still fails: test.js compares against the variable. Should the test set GREETING itself?';
  const write = sqliteWriter();
  if (write) {
    const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
    let call = 0;
    const tool = (name, input, metadata, content = '') => {
      const created = at();
      return { type: 'tool', id: `call_${++call}`, name, state: { status: 'completed', input, content: [{ type: 'text', text: content || 'done' }], metadata }, time: { created, ran: created, completed: created + 400 } };
    };
    const messages = [
      ['user', { text: 'Make test.js pass with and without GREETING.' }, []],
      ['assistant', { agent: 'build', model: { id: 'm', providerID: 'p' } }, [tool('todowrite', { todos: plan }, { todos: plan }), tool('edit', { path: 'test.js', oldString: "(process.env.GREETING ?? 'hello')", newString: "(process.env.GREETING || 'hello')" }, { files: [{ file: 'test.js', patch: '@@', status: 'modified', additions: 1, deletions: 1 }] })]],
      ['assistant', { agent: 'build', model: { id: 'm', providerID: 'p' } }, [tool('shell', { command: 'GREETING= node test.js' }, { status: 'completed', exit: 0 }), tool('shell', { command: 'GREETING=hi node test.js' }, { status: 'completed', exit: 1 })]],
      ['assistant', { agent: 'build', model: { id: 'm', providerID: 'p' } }, [{ type: 'text', text: ask }]],
    ];
    const sql = [
      'CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);',
      'CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
      'CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, PRIMARY KEY (message_id, ordinal));',
    ];
    const start = t;
    messages.forEach(([type, data, content], i) => {
      const mid = `msg_5f1a2b3c4d5e${String(i + 1).padStart(4, '0')}`;
      const created = at();
      sql.push(`INSERT INTO session_message VALUES (${q(mid)}, ${q(id)}, ${q(type)}, ${i + 1}, ${created}, ${created}, ${q(JSON.stringify({ ...data, ...(type === 'assistant' ? { content: [] } : {}), time: { created } }))});`);
      content.forEach((item, ordinal) => sql.push(`INSERT INTO session_part VALUES (${q(mid)}, ${q(id)}, ${ordinal}, ${q(item.type)}, ${q(item.id ?? null)}, ${created}, ${created}, ${q(JSON.stringify(item))});`));
    });
    sql.push(`INSERT INTO session_v2 VALUES (${q(id)}, ${q(project)}, NULL, 'quiet-heron', ${q(cwd)}, 'GREETING in test.js', '2.6.6', ${start}, ${at()});`);
    await mkdir(dataDir, { recursive: true });
    const file = path.join(dataDir, 'opencode.db');
    write(file, sql.join('\n'));
    return { layout: 'opencode.db', file };
  }
  // OpenCode 1.0-1.1: storage/session/<project>/<id>.json, storage/message/<session>/<id>.json, storage/part/<message>/<id>.json.
  const storage = path.join(dataDir, 'storage');
  const put = async (file, value) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value, null, 2));
  };
  const start = t;
  let n = 0;
  const message = async (role, parts) => {
    const mid = `msg_5f1a2b3c4d5e${String(++n).padStart(4, '0')}`;
    await put(path.join(storage, 'message', id, `${mid}.json`), { id: mid, sessionID: id, role, time: { created: at() } });
    for (const [i, p] of parts.entries()) await put(path.join(storage, 'part', mid, `prt_${mid.slice(4)}${i}.json`), { id: `prt_${mid.slice(4)}${i}`, sessionID: id, messageID: mid, ...p });
  };
  const tool = (name, input, metadata) => ({ type: 'tool', callID: `c${++n}`, tool: name, state: { status: 'completed', input, output: 'done', metadata, time: { start: at(), end: t + 400 } } });
  await message('user', [{ type: 'text', text: 'Make test.js pass with and without GREETING.' }]);
  await message('assistant', [tool('todowrite', { todos: plan.map((p, i) => ({ ...p, priority: 'high', id: String(i + 1) })) }, {}), tool('edit', { filePath: path.join(cwd, 'test.js'), oldString: "(process.env.GREETING ?? 'hello')", newString: "(process.env.GREETING || 'hello')" }, {})]);
  await message('assistant', [tool('bash', { command: 'GREETING= node test.js' }, { exit: 0 }), tool('bash', { command: 'GREETING=hi node test.js' }, { exit: 1 })]);
  await message('assistant', [{ type: 'text', text: ask }]);
  const file = path.join(storage, 'session', project, `${id}.json`);
  await put(file, { id, slug: 'quiet-heron', version: '1.1.65', projectID: project, directory: cwd, title: 'GREETING in test.js', time: { created: start, updated: at() } });
  return { layout: 'storage/', file };
}

/** A SQLite writer: Node's node:sqlite (22.13+), else the sqlite3 command; undefined with neither. */
function sqliteWriter() {
  const emit = process.emitWarning;
  process.emitWarning = () => undefined;
  let mod;
  try {
    mod = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : undefined;
  } catch {
    mod = undefined;
  } finally {
    process.emitWarning = emit;
  }
  if (mod?.DatabaseSync) {
    return (file, sql) => {
      const db = new mod.DatabaseSync(file);
      db.exec(`PRAGMA journal_mode = WAL;\n${sql}`);
      db.close();
    };
  }
  try {
    if (!execFileSync('sqlite3', ['-json', ':memory:', 'select 1 as one'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes('"one"')) return undefined;
  } catch {
    return undefined;
  }
  return (file, sql) => void execFileSync('sqlite3', [file], { input: `PRAGMA journal_mode = WAL;\n${sql}\n`, stdio: ['pipe', 'ignore', 'inherit'] });
}

/**
 * A short GitHub Copilot CLI session for `cwd` under `copilotHome` ($COPILOT_HOME, else ~/.copilot), as
 * Copilot CLI 1.0 keeps it (see code/test/copilot-fixtures.ts): `session-state/<id>/events.jsonl` and
 * `workspace.yaml`. An update_todo checklist, an edit of greet.js, two runs of test.js with the exit
 * code Copilot CLI records (one fails), a run moved to the background, and an ask_user the person skipped.
 */
export async function writeCopilotSession(copilotHome, cwd) {
  const id = '7d3e9b10-5c2a-4f81-9e6d-3a0b8c4f2e17';
  let t = Date.now() - 40_000;
  let n = 0;
  const lines = [];
  const push = (type, data) => lines.push({ type, data, id: `ev-${++n}`, timestamp: new Date((t += 2000)).toISOString(), parentId: n > 1 ? `ev-${n - 1}` : null });
  const call = (name, args, done) => {
    const toolCallId = `toolu_${name}_${n}`;
    push('assistant.message', { messageId: `m${n}`, content: '', toolRequests: [{ toolCallId, name, arguments: args, type: 'function' }] });
    push('tool.execution_start', { toolCallId, toolName: name, arguments: args });
    push('tool.execution_complete', { toolCallId, ...done });
  };
  const ok = (text, more = {}) => ({ success: true, result: { content: text, detailedContent: text }, ...more });
  push('session.start', { sessionId: id, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.62', startTime: new Date(t).toISOString(), context: { cwd, gitRoot: cwd, branch: 'main' } });
  push('user.message', { content: 'Make greet() ignore spaces around GREETING.' });
  call('update_todo', { todos: '- [x] Trim GREETING in greet.js\n- [~] Cover GREETING=" hi " in test.js' }, ok('TODO list updated'));
  call('edit', { path: path.join(cwd, 'greet.js'), old_str: 'process.env.GREETING ||', new_str: 'process.env.GREETING?.trim() ||' }, ok('File greet.js updated with changes.'));
  call('bash', { command: 'GREETING=hi node test.js', mode: 'sync' }, ok('', { shellExecution: { exitCode: 0 } }));
  call('bash', { command: "GREETING=' hi ' node test.js", mode: 'sync' }, ok('<shellId: 2 completed with exit code 1>'));
  call('bash', { command: 'npm run e2e', mode: 'async', detach: true }, ok('<command started in background with shellId: 3>'));
  call('ask_user', { question: 'Should test.js trim GREETING too?', choices: ['Yes', 'No'] }, ok('User skipped question'));
  const dir = path.join(copilotHome, 'session-state', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'events.jsonl');
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await writeFile(path.join(dir, 'workspace.yaml'), `id: ${id}\ncwd: ${JSON.stringify(cwd)}\nname: Trim GREETING\nuser_named: false\n`);
  return file;
}

/**
 * A short Cline task for `cwd` under `clineDir` (BATON_CLINE_DIR here; Cline keeps tasks in VS Code's
 * globalStorage/saoudrizwan.claude-dev or ~/.cline/data), as Cline 3.x keeps it (see
 * code/test/cline-fixtures.ts): `tasks/<id>/api_conversation_history.json` and `ui_messages.json`. A
 * focus chain, an edit of greet.js, two runs of test.js with the exit code Cline writes at the head of
 * each result (one fails), a run Cline recorded without an exit code, and a question nobody answered.
 */
export async function writeClineTask(clineDir, cwd) {
  const id = String(Date.now() - 40_000);
  const base = Number(id);
  const text = (t) => ({ type: 'text', text: t });
  const use = (tid, name, input) => ({ type: 'tool_use', id: tid, name, input });
  const done = (tid, what, t) => ({ type: 'tool_result', tool_use_id: tid, content: `[${what}] Result:\n${t}` });
  const chain = (a, b) => `- [${a ? 'x' : ' '}] Trim GREETING in greet.js\n- [${b ? 'x' : ' '}] Cover GREETING=" hi " in test.js`;
  const api = [
    { role: 'user', content: [text('<task>\nMake greet() ignore spaces around GREETING.\n</task>'), text(`<environment_details>\n# Current Working Directory (${cwd}) Files\ngreet.js\ntest.js\n</environment_details>`)] },
    { role: 'assistant', content: [use('c1', 'replace_in_file', { path: 'greet.js', diff: "------- SEARCH\nprocess.env.GREETING ||\n=======\nprocess.env.GREETING?.trim() ||\n+++++++ REPLACE", task_progress: chain(true, false) })] },
    { role: 'user', content: [done('c1', "replace_in_file for 'greet.js'", 'The content was successfully saved to greet.js.')] },
    { role: 'assistant', content: [use('c2', 'execute_command', { command: 'GREETING=hi node test.js' })] },
    { role: 'user', content: [done('c2', "execute_command for 'GREETING=hi node test.js'", 'Command executed successfully (exit code 0).\nOutput:\nok')] },
    { role: 'assistant', content: [use('c3', 'execute_command', { command: "GREETING=' hi ' node test.js" })] },
    { role: 'user', content: [done('c3', "execute_command for 'GREETING=\' hi \' node test.js'", 'Command failed with exit code 1.\nOutput:\nexpected hi')] },
    { role: 'assistant', content: [use('c4', 'execute_command', { command: 'npm run e2e' })] },
    { role: 'user', content: [done('c4', "execute_command for 'npm run e2e'", 'Command executed.\nOutput:\n')] },
    { role: 'assistant', content: [use('c5', 'ask_followup_question', { question: 'Should test.js trim GREETING too?', options: '["Yes","No"]' })] },
  ];
  const ui = [
    { type: 'say', say: 'task', text: 'Make greet() ignore spaces around GREETING.', ts: base, conversationHistoryIndex: -1 },
    { type: 'say', say: 'task_progress', text: chain(true, false), ts: base + 10_000, conversationHistoryIndex: 0 },
    { type: 'say', say: 'tool', text: '{"tool":"editedExistingFile","path":"greet.js"}', ts: base + 20_000, conversationHistoryIndex: 0 },
  ];
  const dir = path.join(clineDir, 'tasks', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'api_conversation_history.json');
  await writeFile(file, JSON.stringify(api, null, 1));
  await writeFile(path.join(dir, 'ui_messages.json'), JSON.stringify(ui, null, 1));
  return file;
}

/**
 * A short Aider chat history for `cwd`: `.aider.chat.history.md` at the top of the project, as Aider
 * writes it (see code/test/aider-fixtures.ts and code/src/aider-session.ts; Aider-AI/aider v0.86.2
 * `aider/io.py`). An older session, then the one handed off: an edit of greet.js and its commit, a
 * `/test` that fails (Aider adds the output to the chat only on a non-zero exit; it records no exit
 * code), a `/run` it records no outcome for, and a last reply that ends in a question.
 */
export async function writeAiderHistory(cwd) {
  const tool = (t) => `> ${t}  `;
  const you = (t) => `#### ${t}  `;
  const start = (at) => `\n# aider chat started at ${at}\n\n${tool('Aider v0.86.2')}\n${tool('Main model: claude-sonnet-4 with diff edit format')}\n${tool('Git repo: .git with 5 files')}\n${tool('Repo-map: using 4096 tokens, auto refresh')}\n`;
  const text = [
    start('2026-12-19 09:00:00'),
    you('Add a greet() helper.'),
    '\nDone.\n',
    tool('Applied edit to greet.js'),
    start('2026-12-20 10:00:00'),
    you('Make greet() ignore spaces around GREETING.'),
    '\nI will trim the variable.\n\ngreet.js\n```javascript\n<<<<<<< SEARCH\nprocess.env.GREETING ||\n=======\nprocess.env.GREETING?.trim() ||\n>>>>>>> REPLACE\n```\n',
    tool('Applied edit to greet.js'),
    tool('Commit 1a2b3c4 fix: trim GREETING in greet()'),
    '',
    you('/test GREETING=" hi " node test.js'),
    tool('Added 6 lines of output to the chat.'),
    '',
    you('/run npm run e2e'),
    tool('Add 0.4k tokens of command output to the chat? (Y)es/(N)o [Yes]: n'),
    '',
    you('Fix the failing case.'),
    '\nThe test still reads GREETING untrimmed.\n\nShould test.js trim GREETING too?\n',
    '',
  ].join('\n');
  const file = path.join(cwd, '.aider.chat.history.md');
  await writeFile(file, text);
  return file;
}

/**
 * A short Roo Code task for `cwd` under `rooDir` (BATON_ROO_DIR here; Roo Code keeps tasks in VS Code's
 * globalStorage/rooveterinaryinc.roo-cline), as Roo Code 3.54 keeps it (see code/test/roo-fixtures.ts):
 * `tasks/<id>/api_conversation_history.json` and `ui_messages.json`. An update_todo_list, an edit of greet.js
 * (the result says `modified`), two runs of test.js with the exit code Roo writes in each result (one fails), a run
 * whose terminal reported no exit code, and a question nobody answered.
 */
export async function writeRooTask(rooDir, cwd) {
  const id = '0194a3c2-7e11-7c0d-9b4e-6d1f2a8c5e10';
  const base = Date.now() - 40_000;
  const at = (s) => base + s * 1000;
  const text = (t) => ({ type: 'text', text: t });
  const use = (tid, name, input) => ({ type: 'tool_use', id: tid, name, input });
  const done = (tid, t) => ({ type: 'tool_result', tool_use_id: tid, content: t });
  const ran = (tail) => `Command executed in terminal within working directory '${cwd}'. ${tail}`;
  const list = (a, b) => `[${a}] Trim GREETING in greet.js\n[${b}] Cover GREETING=" hi " in test.js`;
  const api = [
    { role: 'user', ts: at(0), content: [text('<task>\nMake greet() ignore spaces around GREETING.\n</task>'), text(`<environment_details>\n# Current Workspace Directory (${cwd}) Files\ngreet.js\ntest.js\n</environment_details>`)] },
    { role: 'assistant', ts: at(5), content: [use('c1', 'update_todo_list', { todos: list(' ', ' ') })] },
    { role: 'user', ts: at(6), content: [done('c1', 'Todo list updated successfully.')] },
    { role: 'assistant', ts: at(10), content: [use('c2', 'apply_diff', { path: 'greet.js', diff: '<<<<<<< SEARCH\n:start_line:1\n-------\nprocess.env.GREETING ||\n=======\nprocess.env.GREETING?.trim() ||\n>>>>>>> REPLACE' })] },
    { role: 'user', ts: at(11), content: [done('c2', JSON.stringify({ path: 'greet.js', operation: 'modified', notice: 'done' }))] },
    { role: 'assistant', ts: at(15), content: [use('c3', 'update_todo_list', { todos: list('x', '-') })] },
    { role: 'user', ts: at(16), content: [done('c3', 'Todo list updated successfully.')] },
    { role: 'assistant', ts: at(20), content: [use('c4', 'execute_command', { command: 'GREETING=hi node test.js' })] },
    { role: 'user', ts: at(21), content: [done('c4', ran('Exit code: 0\nOutput:\nok'))] },
    { role: 'assistant', ts: at(25), content: [use('c5', 'execute_command', { command: "GREETING=' hi ' node test.js" })] },
    { role: 'user', ts: at(26), content: [done('c5', ran('Command execution was not successful, inspect the cause and adjust as needed.\nExit code: 1\nOutput:\nexpected hi'))] },
    { role: 'assistant', ts: at(30), content: [use('c6', 'execute_command', { command: 'npm run e2e' })] },
    { role: 'user', ts: at(31), content: [done('c6', ran('Exit code: <undefined, notify user>\nOutput:\n'))] },
    { role: 'assistant', ts: at(35), content: [use('c7', 'ask_followup_question', { question: 'Should test.js trim GREETING too?', follow_up: [{ text: 'Yes' }, { text: 'No' }] })] },
  ];
  const ui = [
    { type: 'say', say: 'text', text: 'Make greet() ignore spaces around GREETING.', ts: at(0), conversationHistoryIndex: -1 },
    { type: 'say', say: 'api_req_started', text: '{}', ts: at(1), conversationHistoryIndex: 0 },
  ];
  const dir = path.join(rooDir, 'tasks', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'api_conversation_history.json');
  await writeFile(file, JSON.stringify(api, null, 1));
  await writeFile(path.join(dir, 'ui_messages.json'), JSON.stringify(ui, null, 1));
  return file;
}

/**
 * A short Kilo Code 7 session for `cwd` under `kiloDir` (BATON_KILO_DIR here; Kilo keeps `kilo.db` in
 * $XDG_DATA_HOME/kilo), in the shapes it inherits from OpenCode 1.x (see code/test/opencode-fixtures.ts): a todowrite
 * plan, an edit of greet.js, two runs of test.js with the exit code Kilo keeps (one fails) and an open question.
 * Written as `kilo.db` when a SQLite writer is here, else as the 1.x JSON files Kilo's reader also takes.
 * Returns { layout: 'kilo.db' | 'storage/', file }.
 */
export async function writeKiloSession(kiloDir, cwd) {
  const id = 'ses_6a2b3c4d5e6fTryHandoff0002';
  const project = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  let t = Date.now() - 40_000;
  const at = () => (t += 3000);
  let n = 0;
  const plan = [
    { content: 'Trim GREETING in greet.js', status: 'completed', priority: 'high', id: '1' },
    { content: 'Cover GREETING=" hi " in test.js', status: 'in_progress', priority: 'high', id: '2' },
  ];
  const tool = (name, input, metadata) => ({ type: 'tool', callID: `c${++n}`, tool: name, state: { status: 'completed', input, output: 'done', metadata, time: { start: at(), end: t + 400 } } });
  const messages = [];
  const message = (role, parts) => {
    const mid = `msg_6a2b3c4d5e6f${String(messages.length + 1).padStart(4, '0')}`;
    messages.push({ info: { id: mid, sessionID: id, role, time: { created: at() } }, parts: parts.map((p, i) => ({ id: `prt_${mid.slice(4)}${i}`, sessionID: id, messageID: mid, ...p })) });
  };
  const start = t;
  message('user', [{ type: 'text', text: 'Make greet() ignore spaces around GREETING.' }]);
  message('assistant', [tool('todowrite', { todos: plan }, {}), tool('edit', { filePath: path.join(cwd, 'greet.js'), oldString: 'process.env.GREETING ||', newString: 'process.env.GREETING?.trim() ||' }, {})]);
  message('assistant', [tool('bash', { command: 'GREETING=hi node test.js' }, { exit: 0 }), tool('bash', { command: "GREETING=' hi ' node test.js" }, { exit: 1 })]);
  message('assistant', [{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }]);
  const info = { id, slug: 'quiet-otter', version: '7.10.0', projectID: project, directory: cwd, title: 'GREETING in greet.js', time: { created: start, updated: at() } };
  const write = sqliteWriter();
  await mkdir(kiloDir, { recursive: true });
  if (write) {
    const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
    const json = (v) => q(JSON.stringify(v));
    const omit = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
    const sql = [
      'CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);',
      'CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
      'CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
      `INSERT INTO session VALUES (${q(id)}, ${q(project)}, NULL, ${q(info.slug)}, ${q(cwd)}, ${q(info.title)}, ${q(info.version)}, ${info.time.created}, ${info.time.updated});`,
    ];
    for (const m of messages) {
      const created = m.info.time.created;
      sql.push(`INSERT INTO message VALUES (${q(m.info.id)}, ${q(id)}, ${created}, ${created}, ${json(omit(m.info, 'id', 'sessionID'))});`);
      for (const p of m.parts) sql.push(`INSERT INTO part VALUES (${q(p.id)}, ${q(m.info.id)}, ${q(id)}, ${created}, ${created}, ${json(omit(p, 'id', 'sessionID', 'messageID'))});`);
    }
    const file = path.join(kiloDir, 'kilo.db');
    write(file, sql.join('\n'));
    return { layout: 'kilo.db', file };
  }
  const storage = path.join(kiloDir, 'storage');
  const put = async (file, value) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value, null, 2));
  };
  for (const m of messages) {
    await put(path.join(storage, 'message', id, `${m.info.id}.json`), m.info);
    for (const p of m.parts) await put(path.join(storage, 'part', m.info.id, `${p.id}.json`), p);
  }
  const file = path.join(storage, 'session', project, `${id}.json`);
  await put(file, info);
  return { layout: 'storage/', file };
}

/** Whether this Node can write (and so Baton, run by it, read) Zed's zstd-compressed threads: 22.15 and later. */
export const canZstd = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function';

/**
 * A short Zed agent thread for `cwd` under `zedDir` (BATON_ZED_DIR here; Zed keeps `threads/threads.db` in its data
 * folder), as Zed 1.33 keeps it (see code/test/zed-fixtures.ts): one row of the `threads` table, its JSON compressed
 * with zstd (`data_type` zstd), `folder_paths` naming the project. An edit of greet.js (Zed's own diff is in the
 * tool's output), two runs of test.js with the exit code in each result (one fails), a run that ended with no exit
 * code, and a question nobody answered. Zed has no to-do tool, so no plan. Returns the database file, or undefined
 * when this Node cannot write zstd or no SQLite writer is here.
 */
export async function writeZedThread(zedDir, cwd) {
  const write = sqliteWriter();
  if (!canZstd || !write) return undefined;
  const text = (t) => ({ Text: t });
  const use = (id, name, value) => ({ ToolUse: { id, name, raw_input: JSON.stringify(value), input: { type: 'json', value }, is_input_complete: true, thought_signature: null } });
  const done = (id, name, body, extra = {}) => ({ tool_use_id: id, tool_name: name, is_error: false, content: [text(body)], output: null, ...extra });
  const agent = (content, results = []) => ({ Agent: { content, tool_results: Object.fromEntries(results.map((r) => [r.tool_use_id, r])), reasoning_details: null } });
  const file = path.join(cwd, 'greet.js');
  const before = "console.log('hello ' + (process.env.GREETING || 'world'));\n";
  const after = "console.log('hello ' + (process.env.GREETING?.trim() || 'world'));\n";
  const messages = [
    { User: { id: 'u1', content: [text('Make greet() ignore spaces around GREETING.')] } },
    agent(
      [use('t1', 'edit_file', { path: file, edits: [{ old_text: 'process.env.GREETING ||', new_text: 'process.env.GREETING?.trim() ||' }] })],
      [done('t1', 'edit_file', `Edited ${file} successfully`, { output: { input_path: file, old_text: before, new_text: after, diff: '@@ -1 +1 @@\n-old\n+new\n' } })],
    ),
    agent([use('t2', 'terminal', { command: 'GREETING=hi node test.js', cd: path.basename(cwd) })], [done('t2', 'terminal', '```\nok\n```')]),
    agent([use('t3', 'terminal', { command: "GREETING=' hi ' node test.js", cd: path.basename(cwd) })], [done('t3', 'terminal', 'Command "GREETING=\' hi \' node test.js" failed with exit code 1.\n\n```\nexpected hi\n```')]),
    agent([use('t4', 'terminal', { command: 'npm run e2e', cd: path.basename(cwd) })], [done('t4', 'terminal', 'Command terminated unexpectedly. Output captured:\n\n```\n```')]),
    agent([text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?')]),
  ];
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const thread = { title: 'GREETING in greet.js', messages, updated_at: iso(now), model: { provider: 'anthropic', model: 'claude-sonnet-4' }, profile: 'write', subagent_context: null, version: '0.3.0' };
  const blob = zlib.zstdCompressSync(Buffer.from(JSON.stringify(thread), 'utf8'));
  const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
  const db = path.join(zedDir, 'threads', 'threads.db');
  await mkdir(path.dirname(db), { recursive: true });
  write(
    db,
    [
      'CREATE TABLE threads (id TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at TEXT NOT NULL, data_type TEXT NOT NULL, data BLOB NOT NULL);',
      'ALTER TABLE threads ADD COLUMN parent_id TEXT;',
      'ALTER TABLE threads ADD COLUMN folder_paths TEXT;',
      'ALTER TABLE threads ADD COLUMN folder_paths_order TEXT;',
      'ALTER TABLE threads ADD COLUMN created_at TEXT;',
      `INSERT INTO threads (id, summary, updated_at, data_type, data, parent_id, folder_paths, folder_paths_order, created_at) VALUES ('f3a9c1d2-7e44-4b0a-9c1e-5d2b8a6f1e30', ${q(thread.title)}, ${q(thread.updated_at)}, 'zstd', X'${blob.toString('hex')}', NULL, ${q(cwd)}, '0', ${q(iso(now - 40_000))});`,
    ].join('\n'),
  );
  return db;
}

/**
 * A short chat of Copilot Chat in VS Code for `cwd` under `userDir` (BATON_VSCODE_DIR here: an editor's user data
 * folder), written as VS Code 1.109+ does: `User/workspaceStorage/<hash>/chatSessions/<id>.jsonl`, an append-only log
 * (Initial entry, then pushes and sets), with the `workspace.json` that names the folder (shapes from
 * github.com/microsoft/vscode tag 1.151.1; see code/src/vscode-session.ts and code/test/vscode-fixtures.ts). A to-do
 * list, an edit part, commands with and without an exit code, and a question nobody answered. Returns the chat file.
 */
export async function writeVscodeChat(userDir, cwd) {
  const { pathToFileURL } = await import('node:url');
  const uri = (file) => ({ $mid: 1, fsPath: file, external: pathToFileURL(file).href, path: file.replace(/\\/g, '/').replace(/^(?!\/)/, '/'), scheme: 'file' });
  const tool = (toolId, extra) => ({ kind: 'toolInvocationSerialized', toolId, toolCallId: `call_${Math.random().toString(36).slice(2)}`, isConfirmed: { type: 1 }, isComplete: true, invocationMessage: { value: 'working' }, pastTenseMessage: { value: 'done' }, ...extra });
  const term = (command, exit) => tool('run_in_terminal', { toolSpecificData: { kind: 'terminal', commandLine: { original: command }, language: 'sh', ...(exit === undefined ? {} : { terminalCommandState: { exitCode: exit } }) } });
  const todo = (items) => tool('manage_todo_list', { toolSpecificData: { kind: 'todoList', todoList: items.map(([title, status], i) => ({ id: String(i + 1), title, status })) } });
  const now = Date.now();
  const prompt = 'Make greet() ignore spaces around GREETING.';
  const response = [
    { value: 'I will change greet.js and run the test. ' },
    todo([['Trim GREETING in greet.js', 'completed'], ['Run test.js', 'in-progress']]),
    { kind: 'textEditGroup', uri: uri(path.join(cwd, 'greet.js')), edits: [[{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: 'x' }]], done: true },
    term('GREETING=hi node test.js', 0),
    term("GREETING=' hi ' node test.js", 1),
    term('npm run e2e'),
    { value: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' },
  ];
  const id = '7c1d4e2a-9b3f-4a60-8d15-2f6e0a9b4c71';
  const request = {
    requestId: 'request_1',
    timestamp: now - 40_000,
    message: { text: prompt, parts: [{ range: { start: 0, endExclusive: prompt.length }, text: prompt, kind: 'text' }] },
    variableData: { variables: [] },
    response,
    responseTimestamp: now - 5_000,
    modelState: { value: 1 },
  };
  const entries = [
    { kind: 0, v: { version: 3, creationDate: now - 60_000, customTitle: 'GREETING in greet.js', initialLocation: 'panel', responderUsername: 'GitHub Copilot', sessionId: id, requests: [] } },
    { kind: 2, k: ['requests'], v: [{ ...request, response: [], modelState: undefined }] },
    { kind: 2, k: ['requests', 0, 'response'], v: response },
    { kind: 1, k: ['requests', 0, 'modelState'], v: request.modelState },
  ];
  const space = path.join(userDir, 'User', 'workspaceStorage', 'b5f1c0de4a7e9d2c8f3a6b1e0d9c7a42');
  await mkdir(path.join(space, 'chatSessions'), { recursive: true });
  await writeFile(path.join(space, 'workspace.json'), JSON.stringify({ folder: pathToFileURL(cwd).href }, undefined, 2));
  const file = path.join(space, 'chatSessions', `${id}.jsonl`);
  await writeFile(file, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return file;
}

/**
 * A short Goose session for `cwd` under `gooseDir` (BATON_GOOSE_DIR here; Goose keeps `sessions/sessions.db` in its data
 * folder), as Goose 1.64 keeps it (see code/test/goose-fixtures.ts): one row of `sessions`, its `messages` with the
 * developer extension's `edit` and `shell` calls (the shell result carries `exit_code`), a `todo__todo_write` note
 * as the plan, and a question nobody answered. Returns the database file, or undefined when no SQLite writer is here.
 */
export async function writeGooseSession(gooseDir, cwd) {
  const write = sqliteWriter();
  if (!write) return undefined;
  const text = (t) => ({ type: 'text', text: t });
  const request = (id, name, args) => ({ type: 'toolRequest', id, toolCall: { status: 'success', value: { name, arguments: args } } });
  const done = (id, body, structured, isError = false) => ({ type: 'toolResponse', id, toolResult: { status: 'success', value: { content: [{ type: 'text', text: body }], isError, ...(structured ? { structuredContent: structured } : {}) } } });
  const meta = { userVisible: true, agentVisible: true };
  const now = Math.floor(Date.now() / 1000);
  const messages = [
    ['user', [text('Make greet() ignore spaces around GREETING.')]],
    ['assistant', [request('t1', 'todo__todo_write', { content: '- [ ] Trim GREETING in greet.js\n- [ ] Cover GREETING=" hi " in test.js' }), request('t2', 'developer__edit', { path: 'greet.js', before: 'process.env.GREETING ||', after: 'process.env.GREETING?.trim() ||' })]],
    ['user', [done('t1', 'Updated (66 chars)'), done('t2', 'Edited greet.js (1 lines -> 1 lines)')]],
    ['assistant', [request('t3', 'developer__shell', { command: 'GREETING=hi node test.js' }), request('t4', 'developer__shell', { command: "GREETING=' hi ' node test.js" }), request('t5', 'developer__shell', { command: 'npm run e2e' })]],
    ['user', [done('t3', 'ok', { stdout: 'ok', stderr: '', exit_code: 0 }), done('t4', 'expected hi\n\nCommand exited with code 1', { stdout: '', stderr: 'expected hi', exit_code: 1 }, true)]],
    ['assistant', [request('t6', 'todo__todo_write', { content: '- [x] Trim GREETING in greet.js\n- [-] Cover GREETING=" hi " in test.js' })]],
    ['user', [done('t6', 'Updated (70 chars)')]],
    ['assistant', [text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?')]],
  ];
  const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
  const stamp = (secs) => new Date(secs * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const sessionId = '20261220_1';
  const db = path.join(gooseDir, 'sessions', 'sessions.db');
  await mkdir(path.dirname(db), { recursive: true });
  write(
    db,
    [
      'CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT \'\', session_type TEXT NOT NULL DEFAULT \'user\', working_dir TEXT NOT NULL, created_at TIMESTAMP, updated_at TIMESTAMP, parent_session_id TEXT);',
      'CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT NOT NULL, role TEXT NOT NULL, content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL, metadata_json TEXT);',
      `INSERT INTO sessions (id, name, working_dir, created_at, updated_at) VALUES (${q(sessionId)}, 'GREETING in greet.js', ${q(cwd)}, ${q(stamp(now - 40))}, ${q(stamp(now))});`,
      ...messages.map(([role, content], i) => `INSERT INTO messages (message_id, session_id, role, content_json, created_timestamp, metadata_json) VALUES (${q(`msg_${i}`)}, ${q(sessionId)}, '${role}', ${q(JSON.stringify(content))}, ${now - 40 + i * 4}, ${q(JSON.stringify(meta))});`),
    ].join('\n'),
  );
  return db;
}

/**
 * A short Continue session for `cwd` under `continueDir` (CONTINUE_GLOBAL_DIR here; Continue keeps
 * `sessions/<id>.json` and the list `sessions/sessions.json` in its folder), as the VS Code extension writes it in agent
 * mode (see code/test/continue-fixtures.ts): `workspaceDirectory` a folder URI, each assistant turn with its
 * `toolCallStates`. An edit of greet.js, two runs of test.js with the exit code in the terminal tool's status (one
 * fails), a run still in the background, and a question nobody answered. The extensions have no plan tool, so no plan.
 */
export async function writeContinueSession(continueDir, cwd) {
  const id = '3f2b8c1e-5a7d-4e90-b1c4-9d6e0a2f7b11';
  const call = (n, name, args, status, out, note) => {
    const toolCall = { id: `call_${n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
    const state = { toolCallId: toolCall.id, toolCall, status, parsedArgs: args, output: [{ name: 'Tool Result', description: 'Tool execution result', content: out, ...(note ? { status: note } : {}) }] };
    return [
      { message: { role: 'assistant', content: '', toolCalls: [toolCall] }, contextItems: [], toolCallStates: [state] },
      { message: { role: 'tool', content: out, toolCallId: toolCall.id }, contextItems: [] },
    ];
  };
  const history = [
    { message: { role: 'user', content: 'Make greet() ignore spaces around GREETING.' }, contextItems: [] },
    ...call(1, 'edit_existing_file', { filepath: 'greet.js', changes: '...' }, 'done', 'Completed edit'),
    ...call(2, 'run_terminal_command', { command: 'GREETING=hi node test.js' }, 'done', 'ok', 'Command completed'),
    ...call(3, 'run_terminal_command', { command: "GREETING=' hi ' node test.js" }, 'done', 'expected hi', 'Command failed with exit code 1'),
    ...call(4, 'run_terminal_command', { command: 'npm run e2e', waitForCompletion: false }, 'done', '', 'Command is running in the background...'),
    { message: { role: 'assistant', content: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }, contextItems: [] },
  ];
  const session = { sessionId: id, title: 'GREETING in greet.js', workspaceDirectory: pathToFileURL(cwd).href, history, mode: 'agent' };
  const dir = path.join(continueDir, 'sessions');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${id}.json`), JSON.stringify(session, undefined, 2));
  await writeFile(path.join(dir, 'sessions.json'), JSON.stringify([{ sessionId: id, title: session.title, dateCreated: String(Date.now()), workspaceDirectory: session.workspaceDirectory, messageCount: 5 }], undefined, 2));
  return path.join(dir, `${id}.json`);
}

/**
 * A short Qwen Code session for `cwd` under `qwenDir` (BATON_QWEN_DIR here, standing in for ~/.qwen; Qwen Code keeps
 * `projects/<folder>/chats/<id>.jsonl`, the folder named after `cwd` with every character that is not a letter or digit
 * as `-`), as Qwen Code v0.30.9 writes it (see code/test/qwen-fixtures.ts): linked records with Gemini-style parts, each
 * tool result with its display. A to-do list, an edit of greet.js, two runs of test.js (one fails with exit 1), a run in
 * the background, and a question nobody answered.
 */
export async function writeQwenSession(qwenDir, cwd) {
  const id = '6a0d3f9b-2c4e-4b71-9e85-1f7a3c5d9b20';
  const start = Date.now() - 10 * 60_000;
  let n = 0;
  const lines = [];
  const add = (type, extra) => {
    n++;
    lines.push({ uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, parentUuid: n === 1 ? null : `00000000-0000-4000-8000-${String(n - 1).padStart(12, '0')}`, sessionId: id, timestamp: new Date(start + n * 5000).toISOString(), type, cwd, version: '0.30.9', ...extra });
  };
  const call = (callId, name, args, text = '') => add('assistant', { message: { role: 'model', parts: [...(text ? [{ text }] : []), { functionCall: { id: callId, name, args } }] } });
  const result = (callId, name, status, response, resultDisplay) => add('tool_result', { message: { role: 'user', parts: [{ functionResponse: { id: callId, name, response } }] }, toolCallResult: { callId, status, ...(resultDisplay ? { resultDisplay } : {}) } });
  const shell = (exitCode, outcome) => ({ type: 'shell_result', version: 1, output: '', exitCode, signal: null, error: null, outcome });
  add('user', { message: { role: 'user', parts: [{ text: 'Make greet() ignore spaces around GREETING.' }] }, systemPayload: { displayText: 'Make greet() ignore spaces around GREETING.' } });
  call('c1', 'todo_write', { todos: [{ id: '1', content: 'trim GREETING in greet.js', status: 'completed' }, { id: '2', content: 'make test.js pass with spaces', status: 'in_progress' }] });
  result('c1', 'todo_write', 'success', { output: 'Todos have been modified successfully.' });
  call('c2', 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: '...', new_string: '...' });
  result('c2', 'edit', 'success', { output: `The file: ${path.join(cwd, 'greet.js')} has been updated.` });
  call('c3', 'run_shell_command', { command: 'GREETING=hi node test.js', is_background: false });
  result('c3', 'run_shell_command', 'success', { output: 'Exit Code: 0' }, shell(0, 'completed'));
  call('c4', 'run_shell_command', { command: "GREETING=' hi ' node test.js", is_background: false });
  result('c4', 'run_shell_command', 'success', { error: 'Exit Code: 1' }, shell(1, 'failed'));
  call('c5', 'run_shell_command', { command: 'npm run e2e', is_background: true });
  result('c5', 'run_shell_command', 'success', { output: 'Background command started.' }, 'Background command started.');
  add('assistant', { message: { role: 'model', parts: [{ text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }] } });
  const name = (process.platform === 'win32' ? cwd.toLowerCase() : cwd).replace(/[^a-zA-Z0-9]/g, '-');
  const dir = path.join(qwenDir, 'projects', name, 'chats');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

/**
 * A short Crush session under `dataDir` (BATON_CRUSH_DIR here, standing in for the project's `.crush` folder; Crush keeps
 * one `crush.db` per project, with a `.gitignore` of `*` beside it), as Crush v1.1.0 writes it (see
 * code/test/crush-fixtures.ts): messages whose `parts` are `{ type, data }`, tool calls with their input as JSON text and
 * their results in `tool` messages. A to-do list, an edit of greet.js, two runs of test.js (one ends with Crush's
 * `Exit code 1`), a run moved to the background, and a question nobody answered.
 */
export async function writeCrushSession(dataDir, cwd) {
  const write = sqliteWriter();
  if (!write) return undefined;
  const call = (id, name, input) => ({ type: 'tool_call', data: { id, name, input: JSON.stringify(input), provider_executed: false, finished: true } });
  const result = (id, name, content, meta = {}) => ({ type: 'tool_result', data: { tool_call_id: id, name, content, data: '', mime_type: '', metadata: JSON.stringify(meta), is_error: false } });
  const text = (t) => ({ type: 'text', data: { text: t } });
  const todos = (second) => [
    { content: 'trim GREETING in greet.js', status: second ? 'completed' : 'in_progress', active_form: 'Trimming GREETING' },
    { content: 'make test.js pass with spaces', status: second ? 'in_progress' : 'pending', active_form: 'Fixing test.js' },
  ];
  const messages = [
    ['user', [text('Make greet() ignore spaces around GREETING.')]],
    ['assistant', [call('t1', 'todos', { todos: todos(false) }), call('t2', 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING ||', new_string: 'process.env.GREETING?.trim() ||' })]],
    ['tool', [result('t1', 'todos', 'Todo list updated'), result('t2', 'edit', `Content replaced in file: ${path.join(cwd, 'greet.js')}`, { additions: 1, removals: 1 })]],
    ['assistant', [call('t3', 'bash', { command: 'GREETING=hi node test.js' }), call('t4', 'bash', { command: "GREETING=' hi ' node test.js" }), call('t5', 'bash', { command: 'npm run e2e' })]],
    ['tool', [result('t3', 'bash', 'ok'), result('t4', 'bash', 'expected hi\nExit code 1'), result('t5', 'bash', 'Command is taking longer than expected and has been moved to background.\n\nBackground shell ID: 001', { background: true, shell_id: '001' })]],
    ['assistant', [call('t6', 'todos', { todos: todos(true) })]],
    ['tool', [result('t6', 'todos', 'Todo list updated')]],
    ['assistant', [text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?')]],
  ];
  const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
  const now = Math.floor(Date.now() / 1000);
  const id = '8e4f1a2b-3c5d-4e6f-9a0b-1c2d3e4f5a6b';
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, '.gitignore'), '*\n');
  const db = path.join(dataDir, 'crush.db');
  write(
    db,
    [
      'CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL, message_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL, todos TEXT);',
      "CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, parts TEXT NOT NULL DEFAULT '[]', model TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER, is_summary_message INTEGER DEFAULT 0 NOT NULL);",
      `INSERT INTO sessions (id, title, updated_at, created_at, todos) VALUES (${q(id)}, 'GREETING in greet.js', ${now}, ${now - 40}, ${q(JSON.stringify(todos(true)))});`,
      ...messages.map(([role, parts], i) => `INSERT INTO messages (id, session_id, role, parts, created_at, updated_at) VALUES (${q(`m${i}`)}, ${q(id)}, '${role}', ${q(JSON.stringify(parts))}, ${now - 40 + i * 4}, ${now - 40 + i * 4});`),
    ].join('\n'),
  );
  return db;
}

/**
 * A short Kimi CLI session for `cwd` under `kimiDir` (BATON_KIMI_DIR here, standing in for ~/.kimi; Kimi CLI keeps
 * `sessions/<MD5 of the folder>/<id>/wire.jsonl` and names the folder in `kimi.json`), as Kimi CLI 1.52.0's wire recorder
 * writes it (see code/test/kimi-fixtures.ts): a metadata line, then `{ timestamp, message: { type, payload } }` records.
 * A to-do list (SetTodoList), an edit of greet.js with its diff block, two runs of test.js (one fails with exit 1), a
 * run in the background nobody looked at, and a question in the last message.
 */
export async function writeKimiSession(kimiDir, cwd) {
  const id = '4b7e2a91-5c3d-4e8f-9a06-3d2c1b0e9f84';
  const start = Date.now() / 1000 - 600;
  let n = 0;
  const lines = [{ type: 'metadata', protocol_version: '1.10' }];
  const add = (type, payload) => lines.push({ timestamp: start + ++n * 5, message: { type, payload } });
  const call = (id, name, args) => add('ToolCall', { type: 'function', id, function: { name, arguments: JSON.stringify(args) }, extras: null });
  const result = (id, is_error, message, display = [], output = '') => add('ToolResult', { tool_call_id: id, return_value: { is_error, output, message, display, extras: null } });
  add('TurnBegin', { user_input: 'Make greet() ignore spaces around GREETING.' });
  add('StepBegin', { n: 1 });
  call('c1', 'SetTodoList', { todos: [{ title: 'trim GREETING in greet.js', status: 'done' }, { title: 'make test.js pass with spaces', status: 'in_progress' }] });
  result('c1', false, 'Todo list updated', [{ type: 'todo', items: [] }], 'Todo list updated');
  call('c2', 'StrReplaceFile', { path: path.join(cwd, 'greet.js'), edit: { old: 'process.env.GREETING', new: 'process.env.GREETING.trim()', replace_all: false } });
  result('c2', false, 'File successfully edited. Applied 1 edit(s) with 1 total replacement(s).', [{ type: 'diff', path: path.join(cwd, 'greet.js'), old_text: 'process.env.GREETING', new_text: 'process.env.GREETING.trim()', old_start: 1, new_start: 1, is_summary: false }]);
  call('c3', 'Shell', { command: 'GREETING=hi node test.js', timeout: 60 });
  result('c3', false, 'Command executed successfully.');
  call('c4', 'Shell', { command: "GREETING=' hi ' node test.js", timeout: 60 });
  result('c4', true, 'Command failed with exit code: 1.', [{ type: 'brief', text: 'Failed with exit code: 1' }]);
  call('c5', 'Shell', { command: 'npm run e2e', timeout: 600, run_in_background: true, description: 'e2e' });
  result('c5', false, 'Background task started.', [], 'task_id: bash-5e0c7a21\nkind: bash\nstatus: starting\ndescription: e2e\ncommand: npm run e2e');
  add('StepBegin', { n: 2 });
  add('ContentPart', { type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' });
  add('TurnEnd', {});
  const folder = createHash('md5').update(cwd, 'utf8').digest('hex');
  const dir = path.join(kimiDir, 'sessions', folder, id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'wire.jsonl');
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, custom_title: null, title_generated: false, wire_mtime: null, todos: [] }, undefined, 2));
  await writeFile(path.join(kimiDir, 'kimi.json'), JSON.stringify({ work_dirs: [{ path: cwd, kaos: 'local', last_session_id: id }] }, undefined, 2));
  return file;
}

/**
 * A short Codebuff chat for `cwd` under `codebuffDir` (BATON_CODEBUFF_DIR here, standing in for ~/.config/manicode):
 * `<config dir>/projects/<basename of cwd>/chats/<chat id>/chat-messages.json`, an array of ChatMessages (see
 * code/test/codebuff-fixtures.ts): a prompt, a write_todos plan, an edit of greet.js, a command that succeeded with no
 * output (its exit code is in the YAML result), one that failed with no output (exitCode 1), a background run (its end
 * is not in the chat), and a question in the last message.
 */
export async function writeCodebuffSession(codebuffDir, cwd) {
  const id = '2026-12-22T05-06-24.000Z';
  const dir = path.join(codebuffDir, 'projects', path.basename(cwd), 'chats', id);
  await mkdir(dir, { recursive: true });
  const messages = [
    { id: 'user-1', variant: 'user', content: 'Make greet() ignore spaces around GREETING.', timestamp: '01:06 PM' },
    {
      id: 'ai-1',
      variant: 'ai',
      content: '',
      timestamp: '01:06 PM',
      blocks: [
        { type: 'text', content: 'Trimming GREETING in greet.js.', textType: 'text' },
        { type: 'tool', toolCallId: 'c1', toolName: 'write_todos', input: { todos: [{ task: 'trim GREETING in greet.js', completed: true }, { task: 'make test.js pass with spaces', completed: false }] }, output: 'message: Todos written' },
        { type: 'tool', toolCallId: 'c2', toolName: 'str_replace', input: { path: path.join(cwd, 'greet.js'), replacements: [{ oldString: 'process.env.GREETING', newString: 'process.env.GREETING.trim()' }] }, output: 'file: greet.js\nmessage: String replace applied successfully.' },
        { type: 'tool', toolCallId: 'c3', toolName: 'run_terminal_command', input: { command: 'git status --short' }, output: 'command: git status --short\nstdout: ""\nexitCode: 0' },
        { type: 'tool', toolCallId: 'c4', toolName: 'run_terminal_command', input: { command: "GREETING=' hi ' node test.js" }, output: "command: GREETING=' hi ' node test.js\nstdout: \nexitCode: 1" },
        { type: 'tool', toolCallId: 'c5', toolName: 'run_terminal_command', input: { command: 'npm run e2e' }, output: 'command: npm run e2e\nprocessId: 4242\nbackgroundProcessStatus: running\nstdoutPath: /tmp/e2e.out\nstderrPath: /tmp/e2e.err' },
        { type: 'text', content: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?', textType: 'text' },
      ],
      isComplete: true,
    },
  ];
  const file = path.join(dir, 'chat-messages.json');
  await writeFile(file, JSON.stringify(messages));
  return file;
}

/**
 * A short Codewhale saved session for `cwd` under `cwDir` (BATON_CODEWHALE_DIR here, standing in for ~/.codewhale;
 * Codewhale keeps `sessions/<id>.json`), as Codewhale v0.10.5 saves a terminal session (see code/test/codewhale-fixtures.ts):
 * a prompt, a todo_write list, an edit of greet.js, two runs of test.js (one fails with exit code 1), a background run
 * nobody looked at, and a question in the last message.
 */

/**
 * A short Mistral Vibe session for `cwd` under `vibeDir` (BATON_VIBE_DIR here, standing in for ~/.vibe): Vibe 3.x's
 * Unified store, `logs/session/unified/<id>/` with `meta.json`, `CURRENT`, and a generation whose checkpoint holds the
 * Core context messages (see code/test/vibe-fixtures.ts): a todo list, an edit of greet.js, two runs of test.js (one
 * fails with exit 1), a question in the last message.
 */
export async function writeCodewhaleSession(cwDir, cwd) {
  const id = '9c1e5a73-2b4d-4f6a-8e0b-7a6d5c4b3a21';
  const now = new Date();
  const text = (t) => ({ type: 'text', text: t });
  const use = (call, name, input) => ({ type: 'tool_use', id: call, name, input });
  const result = (call, content, is_error = false) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content, ...(is_error ? { is_error: true } : {}) }] });
  const meta = text('<turn_meta>\nCurrent local date: 2026-12-20\nInput posture: Ask\n</turn_meta>');
  const messages = [
    { role: 'user', content: [text('Make greet() ignore spaces around GREETING.'), meta] },
    { role: 'assistant', content: [use('c1', 'todo_write', { todos: [{ content: 'trim GREETING in greet.js', status: 'completed' }, { content: 'make test.js pass with spaces', status: 'in_progress' }] })] },
    result('c1', 'Todo list updated (2 items, 50% settled)'),
    { role: 'assistant', content: [use('c2', 'edit', { path: 'greet.js', edits: [{ oldText: 'process.env.GREETING', newText: 'process.env.GREETING.trim()' }] })] },
    result('c2', 'Successfully replaced 1 block(s) in greet.js.'),
    { role: 'assistant', content: [use('c3', 'bash', { command: 'GREETING=hi node test.js' })] },
    result('c3', '(no output)'),
    { role: 'assistant', content: [use('c4', 'bash', { command: "GREETING=' hi ' node test.js" })] },
    result('c4', 'Error: Command exited with code 1', true),
    { role: 'assistant', content: [use('c5', 'bash', { command: 'npm run e2e', background: true })] },
    result('c5', 'task_id: shell_5e0c7a21\nkind: bash\nstatus: starting'),
    { role: 'assistant', content: [text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?')] },
  ];
  const doc = {
    schema_version: 3,
    metadata: { id, title: 'Fix greet()', created_at: new Date(now.getTime() - 600000).toISOString(), updated_at: now.toISOString(), message_count: messages.length, total_tokens: 0, model: 'deepseek-v3', model_provider: 'deepseek', workspace: cwd, mode: 'agent', cost: {}, cumulative_turn_secs: 12, archived: false, spawn_depth: 0 },
    messages,
    system_prompt: null,
    approval_receipts: [],
    turn_outcomes: [],
  };
  const dir = path.join(cwDir, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  await writeFile(file, JSON.stringify(doc));
}

/**
 * A short Freehand session for `cwd` under `freehandHome` (FREEHAND_HOME here, standing in for ~/.freehand; Freehand keeps
 * `sessions/<id>/session.json` and `transcript.json`), as Freehand's runtime writes them (see code/test/freehand-fixtures.ts):
 * the `<context>` block before the first prompt, a sed -i edit of greet.js, two runs of test.js (one fails with exit 1), a
 * run killed by its timeout (no exit code), one the person interrupted, a harness note and a question in the last answer.
 */
export async function writeFreehandSession(freehandHome, cwd) {
  const id = '20261220-100000-f4a5b6';
  const dir = path.join(freehandHome, 'sessions', id);
  await mkdir(path.join(dir, 'log'), { recursive: true });
  const user = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const call = (callId, command) => ({ type: 'function_call', id: `fc_${callId}`, call_id: callId, name: 'bash', arguments: JSON.stringify({ command }) });
  const out = (callId, output) => ({ type: 'function_call_output', call_id: callId, output });
  const items = [
    user(`<context>\n<environment>\ncwd: ${cwd}\n</environment>\n</context>\n\nMake greet() ignore spaces around GREETING.`),
    call('c1', "sed -i 's/process.env.GREETING/process.env.GREETING.trim()/' greet.js"),
    out('c1', '[exit 0, 0.3s]'),
    call('c2', 'GREETING=hi node test.js'),
    out('c2', '[exit 0, 0.2s]'),
    call('c3', "GREETING=' hi ' node test.js"),
    out('c3', '1 failing\n[exit 1, 0.4s]'),
    call('c4', 'sleep 999'),
    out('c4', '[killed after 30s timeout]'),
    call('c5', 'node slow.js'),
    out('c5', '[interrupted by the user before this finished]'),
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '[harness] turn 1 | context 900 tokens' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }] },
  ];
  await writeFile(path.join(dir, 'session.json'), JSON.stringify({ id, cwd, project: cwd, created: '2026-12-20T10:00:00+0000', interactive: true }, null, 1) + '\n');
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({ provider: 'openai-responses', model: 'gpt-6.1-sol', workdir: cwd, project_instructions: true }, null, 1) + '\n');
  const file = path.join(dir, 'transcript.json');
  await writeFile(file, JSON.stringify({ items }, null, 1) + '\n');
  await writeFile(path.join(dir, 'log', 'journal.jsonl'), JSON.stringify({ ts: Date.now() / 1000, turn: 1, kind: 'assistant' }) + '\n');
}

export async function writeVibeSession(vibeDir, cwd) {
  const id = '7b2e4f10-3c5d-4a6e-9f81-2a3b4c5d6e7f';
  const dir = path.join(vibeDir, 'logs', 'session', 'unified', id);
  const generation = '0000000000000001';
  const genDir = path.join(dir, 'generations', generation);
  await mkdir(genDir, { recursive: true });
  const stored = (message) => ({ message, source: 'history', turn_id: 'turn-1' });
  const call = (callId, name, args) => ({ type: 'tool_call', id: callId, name, arguments: { type: 'json', raw: JSON.stringify(args), value: args } });
  const tool = (callId, name, output) => stored({ role: 'tool', tool_call_id: callId, name, outcome: 'success', content: [{ type: 'text', text: JSON.stringify(output) }] });
  const messages = [
    stored({ role: 'user', content: [{ type: 'text', text: 'Make greet() ignore spaces around GREETING.' }] }),
    stored({ role: 'assistant', content: [call('c1', 'todo', { action: 'write', todos: [{ id: '1', content: 'trim GREETING in greet.js', status: 'completed' }, { id: '2', content: 'make test.js pass with spaces', status: 'in_progress' }] })] }),
    tool('c1', 'todo', { verb: 'Updated', todos: [{ id: '1', content: 'trim GREETING in greet.js', status: 'completed' }, { id: '2', content: 'make test.js pass with spaces', status: 'in_progress' }], total_count: 2 }),
    stored({ role: 'assistant', content: [call('c2', 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()', replace_all: false })] }),
    tool('c2', 'edit', { file: path.join(cwd, 'greet.js'), lines_changed: 1, warnings: [] }),
    stored({ role: 'assistant', content: [call('c3', 'bash', { command: 'GREETING=hi node test.js', timeout_seconds: 60 })] }),
    tool('c3', 'bash', { command: 'GREETING=hi node test.js', stdout: '', stderr: '', returncode: 0, was_truncated: false, timed_out: false }),
    stored({ role: 'assistant', content: [call('c4', 'bash', { command: "GREETING=' hi ' node test.js", timeout_seconds: 60 })] }),
    tool('c4', 'bash', { command: "GREETING=' hi ' node test.js", stdout: '', stderr: '', returncode: 1, was_truncated: false, timed_out: false }),
    stored({ role: 'assistant', content: [{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }] }),
  ];
  const checkpoint = JSON.stringify({ checkpoint_version: 1, context: { messages }, compaction_count: 0 });
  await writeFile(path.join(genDir, 'checkpoint.json'), checkpoint);
  const manifest = JSON.stringify({
    manifest_version: 1,
    session_id: id,
    generation,
    created_at: '2026-12-20T10:00:00Z',
    snapshot_sequence: 0,
    execution_state: 'quiescent',
    checkpoint: { path: 'checkpoint.json', sha256: createHash('sha256').update(checkpoint).digest('hex') },
    runtime_state: { path: 'runtime-state.json', sha256: '0'.repeat(64) },
    projection_state: { path: 'projection-state.json', sha256: '0'.repeat(64) },
    recovery_journal_segment: { path: 'journal/0000000000000001.jsonl', first_sequence: 1 },
  });
  await writeFile(path.join(genDir, 'manifest.json'), manifest);
  await writeFile(path.join(dir, 'CURRENT'), JSON.stringify({ store_format: 'mistral.vibe.unified-session-store/v1', store_format_minor: 10, session_id: id, generation, snapshot_sequence: 0, manifest_sha256: createHash('sha256').update(manifest).digest('hex') }));
  await writeFile(
    path.join(dir, 'meta.json'),
    JSON.stringify({ session_id: id, parent_session_id: null, start_time: '2026-12-20T10:00:00Z', end_time: '2026-12-20T10:10:00Z', environment: { working_directory: cwd }, origin_directory: null, title: 'Trim GREETING', title_source: 'auto', username: 'alice' }, undefined, 2),
  );
  return path.join(dir, 'CURRENT');
}

/**
 * A short Forge session for `cwd` under `baseDir` (BATON_FORGE_DIR here, standing in for ~/.forge; Forge keeps one
 * `.forge.db` for every workspace, each conversation a row with a hash of the folder it ran in), as Forge v2.14.0
 * writes it (see code/test/forge-fixtures.ts): `context` JSON whose messages are `{ text }` or `{ tool }`, tool
 * results Forge's element text. A to-do list (todo_write, sent as changes), a write of NOTES.md, a patch of greet.js,
 * two runs of test.js (one fails with exit 1), and a question in the last message.
 */
export async function writeForgeSession(baseDir, cwd, distDir) {
  const write = sqliteWriter();
  if (!write) return undefined;
  // The workspace hash comes from the built baton; try-handoff passes the folder of the build it runs (`--cli`),
  // since a checkout that was never built has no code/dist of its own (the git-install check).
  const moduleUrl = distDir ? pathToFileURL(path.join(distDir, 'forge-session.js')).href : new URL('../code/dist/forge-session.js', import.meta.url).href;
  const { forgeWorkspaceId } = await import(moduleUrl);
  const id = '2f4c5e6a-1b2d-4c3e-8f9a-0b1c2d3e4f5a';
  const el = (name, attrs, body = '') => {
    const keys = Object.keys(attrs);
    if (keys.length === 0) return `<${name}>${body}</${name}>`;
    return `<${name}\n${keys.map((k) => `  ${k}="${attrs[k]}"`).join('\n')}\n>${body ? `\n${body}` : ''}\n</${name}>`;
  };
  const cd = (t) => `<![CDATA[${t}]]>`;
  const shellOut = (command, exit, out = 'ok') => el('shell_output', { command, shell: '/bin/sh', exit_code: exit }, el('stdout', { total_lines: 1 }, cd(out)));
  const todo = (content, status) => ({ content, status });
  let n = 0;
  const call = (name, args) => { n += 1; return { name, call_id: `c${n}`, arguments: args }; };
  const text = (role, content, extra = {}) => ({ message: { text: { role, content, ...extra } } });
  const tool = (name, call_id, content, isError = false) => ({ message: { tool: { name, call_id, output: { is_error: isError, values: [{ text: content }] } } } });
  const t1 = call('todo_write', { todos: [todo('trim GREETING in greet.js', 'in_progress'), todo('make test.js pass with spaces', 'pending')] });
  const t2 = call('write', { file_path: path.join(cwd, 'NOTES.md'), content: 'notes\n', overwrite: false });
  const t3 = call('patch', { file_path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING?.trim()' });
  const t4 = call('shell', { command: 'GREETING=hi node test.js' });
  const t5 = call('shell', { command: "GREETING=' hi ' node test.js" });
  const t6 = call('todo_write', { todos: [todo('trim GREETING in greet.js', 'completed'), todo('make test.js pass with spaces', 'in_progress')] });
  const messages = [
    text('User', 'Make greet() ignore spaces around GREETING.', { raw_content: { Text: 'Make greet() ignore spaces around GREETING.' } }),
    text('Assistant', 'I will set the list and edit greet.js.', { tool_calls: [t1, t2, t3] }),
    tool('todo_write', t1.call_id, el('todos_updated', { changes: 2 })),
    tool('write', t2.call_id, el('file_created', { path: path.join(cwd, 'NOTES.md'), total_lines: 1 })),
    tool('patch', t3.call_id, el('file_diff', { path: path.join(cwd, 'greet.js'), total_lines: 2 }, cd('@@ -1 +1 @@\n-process.env.GREETING\n+process.env.GREETING?.trim()'))),
    text('Assistant', '', { tool_calls: [t4, t5] }),
    tool('shell', t4.call_id, shellOut('GREETING=hi node test.js', 0)),
    tool('shell', t5.call_id, shellOut("GREETING=' hi ' node test.js", 1, 'expected hi')),
    text('Assistant', '', { tool_calls: [t6] }),
    tool('todo_write', t6.call_id, el('todos_updated', { changes: 1 })),
    text('Assistant', 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?'),
  ];
  const ctx = JSON.stringify({ conversation_id: id, messages });
  const ws = BigInt.asIntN(64, forgeWorkspaceId(cwd, process.platform)).toString();
  const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
  const ts = new Date().toISOString().replace('T', ' ').replace('Z', '').slice(0, 23);
  await mkdir(baseDir, { recursive: true });
  const db = path.join(baseDir, '.forge.db');
  write(
    db,
    [
      'CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY NOT NULL, title TEXT, workspace_id BIGINT NOT NULL, context TEXT, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP, metrics TEXT);',
      `INSERT INTO conversations (conversation_id, title, workspace_id, context, created_at, updated_at) VALUES (${q(id)}, ${q('GREETING in greet.js')}, ${ws}, ${q(ctx)}, ${q(ts)}, ${q(ts)});`,
    ].join('\n'),
  );
  return db;
}

/**
 * A short OpenHands conversation for `cwd` under `openhandsDir` (BATON_OPENHANDS_DIR here, standing in for
 * ~/.openhands/conversations): `<id hex>/base_state.json`, `meta.json` and `events/event-00000-<id>.json` as
 * openhands-agent-server 1.73.1 writes them (see code/test/openhands-fixtures.ts). A prompt, a task_tracker plan, an
 * edit of greet.js and a new file (file_editor), two runs of test.js (one fails with exit 1), a refused `rm -rf dist`,
 * a run with no result, an unanswered ask_user question and a last agent message with a question.
 */
export async function writeOpenHandsSession(openhandsDir, cwd) {
  const id = '5e9b3c7a2f4d41e8a6b0c2d4e6f8a0b2';
  const start = Date.now() - 600_000;
  let n = 0;
  let seq = 0;
  const ts = () => new Date(start + ++n * 5000).toISOString();
  const eid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const events = [];
  const text = (t) => [{ type: 'text', text: t }];
  const message = (source, t) => events.push({ id: eid(), timestamp: ts(), source, kind: 'MessageEvent', llm_message: { role: source === 'user' ? 'user' : 'assistant', content: text(t) } });
  let calls = 0;
  const act = (tool, action) => {
    const a = { actionId: eid(), toolCallId: `call_${++calls}` };
    events.push({ id: a.actionId, timestamp: ts(), source: 'agent', kind: 'ActionEvent', tool_name: tool, tool_call_id: a.toolCallId, action });
    return a;
  };
  const obs = (tool, c, observation) => events.push({ id: eid(), timestamp: ts(), source: 'environment', kind: 'ObservationEvent', tool_name: tool, tool_call_id: c.toolCallId, action_id: c.actionId, observation });
  message('user', 'Make greet() ignore spaces around GREETING.');
  const plan = [
    { title: 'trim GREETING in greet.js', notes: '', status: 'done' },
    { title: 'make test.js pass with spaces', notes: '', status: 'in_progress' },
  ];
  obs('task_tracker', act('task_tracker', { command: 'plan', task_list: plan }), { command: 'plan', task_list: plan, is_error: false, content: text('Task list updated') });
  const editor = act('file_editor', { command: 'str_replace', path: path.join(cwd, 'greet.js'), old_str: 'process.env.GREETING', new_str: 'process.env.GREETING.trim()' });
  obs('file_editor', editor, { command: 'str_replace', path: path.join(cwd, 'greet.js'), prev_exist: true, old_content: "export const greeting = () => process.env.GREETING ?? 'hello';\n", new_content: "export const greeting = () => process.env.GREETING.trim() ?? 'hello';\n", is_error: false, content: text('The file was edited.') });
  const made = act('file_editor', { command: 'create', path: 'trim.test.js', file_text: "import { greeting } from './greet.js';\n" });
  obs('file_editor', made, { command: 'create', path: path.join(cwd, 'trim.test.js'), prev_exist: false, old_content: null, new_content: "import { greeting } from './greet.js';\n", is_error: false, content: text('File created.') });
  const ok = act('terminal', { command: 'GREETING=hi node test.js', is_input: false, timeout: 60 });
  obs('terminal', ok, { command: 'GREETING=hi node test.js', exit_code: 0, is_error: false, content: text('ok'), metadata: { exit_code: 0 } });
  const bad = act('terminal', { command: "GREETING=' hi ' node test.js", is_input: false, timeout: 60 });
  obs('terminal', bad, { command: "GREETING=' hi ' node test.js", exit_code: 1, is_error: true, content: text('AssertionError'), metadata: { exit_code: 1 } });
  const refused = act('terminal', { command: 'rm -rf dist', is_input: false, timeout: 60 });
  events.push({ id: eid(), timestamp: ts(), source: 'user', kind: 'UserRejectObservation', tool_name: 'terminal', tool_call_id: refused.toolCallId, action_id: refused.actionId, rejection_reason: 'The user rejected this action.', rejection_source: 'user' });
  act('terminal', { command: 'npm run serve', is_input: false, timeout: 60 });
  const ask = act('ask_user', { question: 'Should test.js trim GREETING too?', options: [{ label: 'Yes', consequence: 'The test trims it.' }, { label: 'No', consequence: 'The test reads it as it is.' }], recommended: 0 });
  obs('ask_user', ask, { content: text('The question is shown to the user. Your turn ends here; their answer will arrive as their next message.'), is_error: false });
  message('agent', 'The test still reads GREETING untrimmed. Ready for the next step?');
  const dir = path.join(openhandsDir, id);
  await mkdir(path.join(dir, 'events'), { recursive: true });
  await writeFile(path.join(dir, 'base_state.json'), JSON.stringify({ workspace: { kind: 'LocalWorkspace', working_dir: cwd } }, undefined, 2));
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ title: 'Trim GREETING', tags: { workspace: cwd } }, undefined, 2));
  for (let i = 0; i < events.length; i++) await writeFile(path.join(dir, 'events', `event-${String(i).padStart(5, '0')}-${events[i].id}.json`), JSON.stringify(events[i]));
  return dir;
}

/**
 * A short Amazon Q Developer CLI conversation for `cwd` under `amazonqDir` (BATON_AMAZONQ_DIR here, standing in for the
 * amazon-q folder under the data dir; Amazon Q keeps one data.sqlite3 whose `conversations` table is keyed by the folder
 * it ran in), as Amazon Q v1.19.7 saves it (see code/test/amazonq-fixtures.ts): `{ user, assistant, request_metadata }`
 * history entries. A todo_list list, an fs_write of greet.js, two execute_bash runs (one exits 1), and a question in
 * the last message.
 */
export async function writeAmazonQSession(amazonqDir, cwd) {
  const write = sqliteWriter();
  if (!write) return undefined;
  const start = Date.now() - 600_000;
  const iso = (s) => new Date(start + s * 1000).toISOString();
  const user = (s, content) => ({ additional_context: '', env_context: { env_state: { operating_system: process.platform, current_working_directory: cwd, environment_variables: [] } }, content, timestamp: iso(s), images: null });
  const prompt = (s, text) => user(s, { Prompt: { prompt: text } });
  const results = (s, list) => user(s, { ToolUseResults: { tool_use_results: list } });
  const ok = (id, block) => ({ tool_use_id: id, content: [block], status: 'Success' });
  const use = (id, name, args) => ({ id, name, orig_name: name, args, orig_args: args });
  const text = (t) => ({ Text: t });
  const json = (v) => ({ Json: v });
  const bash = (id, exit, stdout = '') => ok(id, json({ exit_status: String(exit), stdout, stderr: '' }));
  const useMsg = (s, content, toolUses) => ({ ToolUse: { message_id: `m-${s}`, content, tool_uses: toolUses } });
  const entry = (u, a, s, e) => ({ user: u, assistant: a, request_metadata: { request_id: 'req', message_id: 'msg', request_start_timestamp_ms: start + s * 1000, stream_end_timestamp_ms: start + e * 1000, time_to_first_chunk: null, time_between_chunks: [], user_prompt_length: 10, response_size: 10, chat_conversation_type: null, tool_use_ids_and_names: [], model_id: null, message_meta_tags: [] } });
  const todo = (done) => `TODO LIST STATE: ${JSON.stringify({ tasks: [{ task_description: 'trim GREETING in greet.js', completed: done >= 1 }, { task_description: 'make test.js pass with spaces', completed: done >= 2 }], description: 'Trim the greeting', context: [], modified_files: [], id: '1770000000000' })}\n\n ID: 1770000000000`;
  const id = '6c3e9a1f-2b4d-4e8f-9a0b-5c6d7e8f9a10';
  const history = [
    entry(
      prompt(0, 'Make greet() ignore spaces around GREETING.'),
      useMsg(1, 'I will update greet.js.', [
        use('t1', 'todo_list', { command: 'create', tasks: ['trim GREETING in greet.js', 'make test.js pass with spaces'], todoListDescription: 'Trim the greeting' }),
        use('t2', 'fs_write', { command: 'str_replace', path: path.join(cwd, 'greet.js'), old_str: 'process.env.GREETING ||', new_str: 'process.env.GREETING?.trim() ||' }),
      ]),
      1, 2,
    ),
    entry(
      results(3, [ok('t1', text(todo(0))), ok('t2', text(''))]),
      useMsg(4, '', [
        use('t3', 'execute_bash', { command: 'GREETING=hi node test.js' }),
        use('t4', 'execute_bash', { command: "GREETING=' hi ' node test.js" }),
      ]),
      4, 5,
    ),
    entry(
      results(6, [bash('t3', 0, 'greeting: hi\n'), bash('t4', 1, 'greeting:  hi \n')]),
      useMsg(7, '', [use('t5', 'todo_list', { command: 'complete', completedIndices: [0, 1], contextUpdate: 'done', modifiedFiles: null, currentId: '1770000000000' })]),
      7, 8,
    ),
    entry(
      results(9, [ok('t5', text(todo(2)))]),
      useMsg(10, 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?', [use('t6', 'fs_read', { operations: [{ mode: 'Line', target_file: path.join(cwd, 'test.js') }] })]),
      10, 11,
    ),
  ];
  const state = { conversation_id: id, next_message: null, history, valid_history_range: [0, history.length], transcript: [], tools: {}, context_manager: null, context_message_length: null, latest_summary: null, mcp_enabled: true };
  const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
  await mkdir(amazonqDir, { recursive: true });
  const db = path.join(amazonqDir, 'data.sqlite3');
  write(db, ['CREATE TABLE conversations (key TEXT PRIMARY KEY, value TEXT);', `INSERT INTO conversations (key, value) VALUES (${q(cwd)}, ${q(JSON.stringify(state))});`].join('\n'));
  return db;
}

/** Deep Code CLI's project folder name for a root (`getProjectCode`, v0.7.2): `/` and `\` to `-`, `:` removed; a long root is the base name cut to 47, `-`, and a SHA-256 prefix. */
function deepCodeProjectCode(root) {
  const legacy = root.replace(/[\\/]/g, '-').replace(/:/g, '');
  if (legacy.length <= 64) return legacy;
  const resolved = path.resolve(root);
  const input = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const hash = createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 16);
  const base = path.basename(resolved).replace(/[^A-Za-z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return `${base.slice(0, 47).replace(/[-.]+$/g, '') || 'project'}-${hash}`;
}

/**
 * A short Deep Code CLI session for `cwd` under `deepcodeDir` (BATON_DEEPCODE_DIR here, standing in for ~/.deepcode;
 * Deep Code CLI keeps `projects/<project code>/<id>.jsonl` and `sessions-index.json`), as Deep Code CLI 0.7.2's
 * session writer stores it (see code/test/deepcode-fixtures.ts): one SessionMessage per line, tool results as the
 * JSON text `{ ok, name, output?, error?, metadata? }`. A markdown plan (UpdatePlan), an edit of greet.js, two runs
 * of test.js (one fails with exit 1), a background run nobody saw end, and a question in the last message.
 */
export async function writeDeepCodeSession(deepcodeDir, cwd) {
  const id = '7d4c2b90-1e3f-4a5b-8c6d-9f0e1a2b3c4d';
  let t = Date.now() - 6 * 60_000;
  let n = 0;
  const msg = (role, extra) => {
    n += 1;
    const at = new Date((t += 5000)).toISOString();
    return { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, sessionId: id, role, content: null, contentParams: null, messageParams: null, compacted: false, visible: false, createTime: at, updateTime: at, ...extra };
  };
  const call = (cid, name, args) => ({ id: cid, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const tool = (cid, payload) => msg('tool', { content: JSON.stringify(payload, null, 2), visible: true, messageParams: { tool_call_id: cid } });
  const plan = '- [x] trim GREETING in greet.js\n- [>] make test.js pass with spaces';
  const lines = [
    msg('system', { content: 'You are a helpful software engineer assistant.' }),
    msg('user', { content: 'Make greet() ignore spaces around GREETING.', visible: true, meta: { userPrompt: { text: 'Make greet() ignore spaces around GREETING.' } } }),
    msg('assistant', { messageParams: { tool_calls: [call('c1', 'UpdatePlan', { plan })] }, meta: { asThinking: true } }),
    tool('c1', { ok: true, name: 'UpdatePlan', output: 'Plan updated.', metadata: { plan } }),
    msg('assistant', { messageParams: { tool_calls: [call('c2', 'read', { file_path: path.join(cwd, 'greet.js') })] }, meta: { asThinking: true } }),
    tool('c2', { ok: true, name: 'read', output: 'module.exports = () => process.env.GREETING;', metadata: { snippet: { id: 's1', filePath: path.join(cwd, 'greet.js'), startLine: 1, endLine: 1 } } }),
    msg('assistant', { messageParams: { tool_calls: [call('c3', 'edit', { snippet_id: 's1', old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' })] }, meta: { asThinking: true } }),
    tool('c3', { ok: true, name: 'edit', output: 'Replaced 1 occurrence(s) in greet.js.', metadata: { file_path: path.join(cwd, 'greet.js'), replaced_count: 1 } }),
    msg('assistant', { messageParams: { tool_calls: [call('c4', 'bash', { command: 'GREETING=hi node test.js', sideEffects: ['read-in-cwd'] })] }, meta: { asThinking: true } }),
    tool('c4', { ok: true, name: 'bash', output: 'ok', metadata: { exitCode: 0, signal: null, cwd, truncated: false } }),
    msg('assistant', { messageParams: { tool_calls: [call('c5', 'bash', { command: "GREETING=' hi ' node test.js", sideEffects: ['read-in-cwd'] })] }, meta: { asThinking: true } }),
    tool('c5', { ok: false, name: 'bash', output: 'not ok', error: 'Command failed with exit code 1.', metadata: { exitCode: 1, signal: null, cwd, truncated: false } }),
    msg('assistant', { messageParams: { tool_calls: [call('c6', 'bash', { command: 'npm run e2e', sideEffects: ['read-in-cwd'], run_in_background: true })] }, meta: { asThinking: true } }),
    tool('c6', { ok: true, name: 'bash', output: 'Command running in background with ID: bg-5e0c7a21.', metadata: { runInBackground: true, backgroundTaskId: 'bg-5e0c7a21', cwd } }),
    msg('assistant', { content: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?', visible: true }),
  ];
  const folder = path.join(deepcodeDir, 'projects', deepCodeProjectCode(cwd));
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await writeFile(path.join(folder, 'sessions-index.json'), JSON.stringify({ version: 1, entries: [{ id, summary: 'GREETING in greet.js', status: 'completed', createTime: new Date(t).toISOString(), updateTime: new Date(t).toISOString() }], originalPath: cwd }, undefined, 2));
}

/**
 * A short MiMo Code session (XiaomiMiMo/MiMo-Code, an OpenCode fork) under `dataDir` (BATON_MIMOCODE_DIR here, standing
 * in for ~/.local/share/mimocode, macOS ~/Library/Application Support/mimocode; MiMo Code keeps `mimocode.db` there, with
 * OpenCode 1.x's session / message / part tables and its own task table), as MiMo Code v0.1.18 writes it (see
 * code/test/mimocode-fixtures.ts): a task list (its `task` tool's work items), an edit of greet.js in its snake_case
 * input, two runs of test.js (one fails with exit 1), a run still going at the end (not recorded), and a question in
 * the last message. Undefined when no SQLite writer is here.
 */
export async function writeMimoCodeSession(dataDir, cwd) {
  const write = sqliteWriter();
  if (!write) return undefined;
  const id = '3c6e9a21-7b4d-4f08-a5e2-9d1c0b8f7e63';
  const start = Date.now() - 15 * 60_000;
  let n = 0;
  const parts = [];
  let t = start;
  const at = () => (t += 1000);
  const part = (mid, p) => parts.push({ id: `prt_${String(++n).padStart(4, '0')}`, message_id: mid, session_id: id, ...p });
  const tool = (mid, tool, input, { output = '', metadata = {}, status = 'completed', title = tool } = {}) => {
    const s0 = at();
    part(mid, { type: 'tool', callID: `call_${n}`, tool, state: { status, input, output, title, metadata, time: { start: s0, end: s0 + 50 } } });
  };
  const userMid = 'msg_mimo_0001';
  const a1 = 'msg_mimo_0002';
  const a2 = 'msg_mimo_0003';
  const a3 = 'msg_mimo_0004';
  part(userMid, { type: 'text', text: 'Make greet() ignore spaces around GREETING.' });
  part(a1, { type: 'text', text: 'Starting on greet.js.' });
  tool(a1, 'task', { operation: { action: 'create', summary: 'trim GREETING in greet.js' } }, { output: 'Created T1 (open): trim GREETING in greet.js', metadata: { id: 'T1', status: 'open' } });
  tool(a1, 'task', { operation: { action: 'done', id: 'T1' } }, { output: 'done → done', metadata: { id: 'T1', status: 'done' } });
  tool(a1, 'task', { operation: { action: 'start', id: 'T2' } }, { output: 'start → in_progress', metadata: { id: 'T2', status: 'in_progress' } });
  tool(a1, 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING?.trim()' }, { output: 'Edit applied successfully.', metadata: { diff: '@@ -1 +1 @@\n-process.env.GREETING\n+process.env.GREETING?.trim()', filediff: { file: path.join(cwd, 'greet.js'), patch: '@@ -1 +1 @@\n-process.env.GREETING\n+process.env.GREETING?.trim()', additions: 1, deletions: 1 }, diagnostics: {} } });
  tool(a2, 'bash', { command: 'GREETING=hi node test.js', description: 'run test.js' }, { output: 'ok', metadata: { exit: 0, output: 'ok', description: 'run test.js', truncated: false } });
  tool(a2, 'bash', { command: "GREETING=' hi ' node test.js", description: 'run test.js with spaces' }, { output: 'expected hi', metadata: { exit: 1, output: 'expected hi', description: 'run test.js with spaces', truncated: false } });
  tool(a3, 'bash', { command: 'npm run e2e', description: 'e2e' }, { status: 'running', output: undefined, title: 'e2e', metadata: {} });
  part(a3, { type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' });
  const messages = [
    { id: userMid, role: 'user', time: { created: start }, agent: 'build' },
    { id: a1, role: 'assistant', time: { created: start + 1000, completed: start + 3000 }, agent: 'build', modelID: 'mimo-v2', providerID: 'mimo' },
    { id: a2, role: 'assistant', time: { created: start + 4000, completed: start + 5000 }, agent: 'build', modelID: 'mimo-v2', providerID: 'mimo' },
    { id: a3, role: 'assistant', time: { created: start + 6000, completed: start + 7000 }, agent: 'build', modelID: 'mimo-v2', providerID: 'mimo' },
  ];
  const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
  const json = (v) => q(JSON.stringify(v));
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, 'mimocode.db');
  write(
    file,
    [
      'CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);',
      'CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT \'main\', time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
      'CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
      'CREATE TABLE task (id text NOT NULL, session_id text NOT NULL, parent_task_id text, status text NOT NULL, summary text NOT NULL, owner text, created_at integer NOT NULL, last_event_at integer NOT NULL, ended_at integer, cleanup_after integer, PRIMARY KEY (session_id, id));',
      `INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (${q(id)}, 'p1', 'brave-otter', ${q(cwd)}, 'GREETING in greet.js', '0.1.18', ${start}, ${t});`,
      ...messages.map((m) => `INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (${q(m.id)}, ${q(id)}, ${m.time.created}, ${m.time.updated ?? m.time.created}, ${json({ role: m.role, agent: m.agent, time: m.time, ...(m.modelID ? { modelID: m.modelID, providerID: m.providerID } : {}) })});`),
      ...parts.map((p, i) => `INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (${q(p.id)}, ${q(p.message_id)}, ${q(id)}, ${start + i}, ${start + i}, ${json(Object.fromEntries(Object.entries(p).filter(([k]) => !['id', 'message_id', 'session_id'].includes(k))))});`),
      `INSERT INTO task (id, session_id, status, summary, created_at, last_event_at, ended_at) VALUES ('T1', ${q(id)}, 'done', 'trim GREETING in greet.js', ${start + 1000}, ${start + 2000}, ${start + 2000});`,
      `INSERT INTO task (id, session_id, status, summary, created_at, last_event_at) VALUES ('T2', ${q(id)}, 'in_progress', 'make test.js pass with spaces', ${start + 3000}, ${start + 4000});`,
    ].join('\n'),
  );
  return file;
}


/**
 * A short oh-my-pi (`omp`) session for `cwd` under `ompDir` (BATON_OMP_DIR here, standing in for ~/.omp/agent; oh-my-pi keeps
 * `<agent dir>/sessions/<encoded folder>/<timestamp>_<id>.jsonl`), as oh-my-pi v19.8.8 writes it (see
 * code/test/omp-fixtures.ts): a title slot line, the session header naming the folder, then `message` entries (the user's
 * prompt, assistant tool calls with `toolCall` blocks, `toolResult` entries). A todo list, an edit of greet.js, two runs of
 * test.js (one fails with exit 1), a run in the background nobody looked at, and a question in the last message.
 */
export async function writeOmpSession(ompDir, cwd) {
  const id = '019c625b-b900-7000-8000-00000000e2e0';
  const start = Date.UTC(2026, 11, 20, 10, 0, 0);
  let n = 0;
  const iso = () => new Date(start + ++n * 1000).toISOString();
  let seq = 0;
  const id8 = () => (++seq).toString(16).padStart(8, '0');
  let parent = null;
  const lines = [];
  const push = (message) => {
    const entry = { type: 'message', id: id8(), parentId: parent, timestamp: iso(), message: { ...message, timestamp: start + n * 1000 } };
    parent = entry.id;
    lines.push(entry);
  };
  const call = (cid, name, args, text, extra = {}) => {
    push({ role: 'assistant', content: [{ type: 'toolCall', id: cid, name, arguments: args }], stopReason: 'toolUse' });
    push({ role: 'toolResult', toolCallId: cid, toolName: name, content: [{ type: 'text', text }], timestamp: start, ...extra });
  };
  push({ role: 'user', content: 'Make greet() ignore spaces around GREETING.' });
  call('c1', 'todo', { op: 'init', list: [{ phase: 'Work', items: ['trim GREETING in greet.js', 'make test.js pass with spaces'] }] }, 'Todo list updated', {
    details: {
      op: 'init',
      phases: [
        {
          name: 'Work',
          tasks: [
            { content: 'trim GREETING in greet.js', status: 'completed' },
            { content: 'make test.js pass with spaces', status: 'in_progress' },
          ],
        },
      ],
    },
  });
  call('c2', 'edit', { path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' }, 'Successfully replaced text in greet.js', {
    details: { path: path.join(cwd, 'greet.js'), op: 'update', diff: '-process.env.GREETING\n+process.env.GREETING.trim()' },
  });
  call('c3', 'bash', { command: 'GREETING=hi node test.js' }, 'ok');
  call('c4', 'bash', { command: "GREETING=' hi ' node test.js" }, "\n\n[exit code 1]", { isError: true, details: { exitCode: 1 } });
  call('c5', 'bash', { command: 'npm run e2e' }, '\n\n[backgrounded as job-1, deadline 600s total; result arrives as follow-up; never poll]', { details: { backgroundJobs: [{ id: 'job-1' }] } });
  push({ role: 'assistant', content: [{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }], stopReason: 'stop' });
  const base = { type: 'title', v: 1, title: 'Trim GREETING', source: 'auto', updatedAt: new Date(start).toISOString() };
  const unpadded = `${JSON.stringify({ ...base, pad: '' })}\n`;
  const slot = JSON.stringify({ ...base, pad: ' '.repeat(256 - Buffer.byteLength(unpadded)) });
  const bucket = `--${path.resolve(cwd).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
  const dir = path.join(ompDir, 'sessions', bucket);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `2026-12-20T10-00-00-000Z_${id}.jsonl`);
  const header = { type: 'session', version: 3, id, timestamp: new Date(start).toISOString(), cwd };
  await writeFile(file, [slot, JSON.stringify(header), ...lines.map((l) => JSON.stringify(l))].join('\n') + '\n');
  return file;
}

/**
 * A short pi session for `cwd` under `piDir` (BATON_PI_DIR here, standing in for ~/.pi/agent; pi keeps
 * `sessions/--<encoded cwd>--/<timestamp>_<id>.jsonl`), as pi v1.11.0 writes it (see code/test/pi-fixtures.ts): a header
 * line, then `message` entries linked by id / parentId. An edit of greet.js, three bash runs (one fails with exit 1,
 * one times out), and a question in the last message.
 */
export async function writePiSession(piDir, cwd) {
  const id = '7c5e2a91-5c3d-4e8f-9a06-3d2c1b0e9f85';
  const start = Date.UTC(2026, 11, 20, 10, 0, 0);
  const iso = (n) => new Date(start + n * 1000).toISOString();
  const lines = [{ type: 'session', version: 3, id, timestamp: iso(0), cwd }];
  let n = 0;
  let prev = null;
  const add = (type, extra) => {
    const e = { type, id: (0x20000000 + ++n).toString(16), parentId: prev, timestamp: iso(n * 5), ...extra };
    prev = e.id;
    lines.push(e);
    return e;
  };
  const user = (text) => add('message', { message: { role: 'user', content: text, timestamp: start + n * 5000 } });
  const assistant = (content) => add('message', { message: { role: 'assistant', content, api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'toolUse', timestamp: start + n * 5000 } });
  const result = (toolCallId, toolName, text, isError = false) => add('message', { message: { role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text }], isError, timestamp: start + n * 5000 } });
  user('Make greet() ignore spaces around GREETING.');
  assistant([{ type: 'toolCall', id: 'c1', name: 'edit', arguments: { path: path.join(cwd, 'greet.js'), edits: [{ oldText: 'process.env.GREETING', newText: 'process.env.GREETING.trim()' }] } }]);
  result('c1', 'edit', 'Successfully replaced 1 block(s) in greet.js.');
  assistant([{ type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'GREETING=hi node test.js', timeout: 60 } }]);
  result('c2', 'bash', 'ok');
  assistant([{ type: 'toolCall', id: 'c3', name: 'bash', arguments: { command: "GREETING=' hi ' node test.js", timeout: 60 } }]);
  result('c3', 'bash', 'fail\n\nCommand exited with code 1', true);
  assistant([{ type: 'toolCall', id: 'c4', name: 'bash', arguments: { command: 'npm run build', timeout: 30 } }]);
  result('c4', 'bash', 'slow\n\nCommand timed out after 30 seconds', true);
  assistant([{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }]);
  const folder = `--${path.resolve(cwd).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
  const dir = path.join(piDir, 'sessions', folder);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${iso(0).replace(/[:.]/g, '-')}_${id}.jsonl`);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

/**
 * A short Janus session for `cwd` under `janusDir` (BATON_JANUS_DIR here, standing in for ~/.janus/agent; Janus v0.3.2
 * runs the pi engine 1.6.1, which keeps pi's `sessions/--<encoded cwd>--/<timestamp>_<id>.jsonl` under its agent dir).
 * Same shape as the pi session above.
 */
export async function writeJanusSession(janusDir, cwd) {
  return writePiSession(janusDir, cwd);
}

/**
 * A short Reasonix session for `cwd` under `reasonixDir` (BATON_REASONIX_DIR here, standing in for ~/.reasonix; Reasonix
 * studio v2.61.0 files a CLI session under the repository root as projects/<workspace slug>/sessions/<timestamp>-<model>.jsonl,
 * a JSONL of provider messages, with a .meta sidecar), as Reasonix writes it (see code/test/reasonix-fixtures.ts): a
 * prompt, an edit_file of greet.js, three bash runs (exit 0, exit 1, exit 0) and the model's last words with a question.
 */
export async function writeReasonixSession(reasonixDir, cwd) {
  const root = path.resolve(cwd);
  const slug = (process.platform === 'win32' ? root.toLowerCase() : root).replace(/[/\\:]/g, '-');
  const dir = path.join(reasonixDir, 'projects', slug, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, '20261220-100000.000000000-deepseek-flash.jsonl');
  const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
  const bash = (id, callId, text, state, exitCode) => ({ role: 'tool', id, content: text, tool_call_id: callId, name: 'bash', tool_execution: { kind: 'shell', shell: 'bash', state, ...(exitCode !== undefined ? { exitCode } : {}) } });
  const messages = [
    { role: 'user', id: 'ru1', content: `<workspace>\nCurrent workspace: ${JSON.stringify(root)}.\n</workspace>\n\nMake greet() ignore spaces around GREETING.`, raw_content: 'Make greet() ignore spaces around GREETING.', createdAt: Date.UTC(2026, 11, 20, 10, 0, 1) },
    { role: 'assistant', id: 'ra1', tool_calls: [call('c1', 'edit_file', { path: path.join(root, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' })] },
    { role: 'tool', id: 'rt1', content: 'edited greet.js', tool_call_id: 'c1', name: 'edit_file' },
    { role: 'assistant', id: 'ra2', tool_calls: [call('c2', 'bash', { command: 'GREETING=hi node test.js' })] },
    bash('rt2', 'c2', 'ok', 'completed', 0),
    { role: 'assistant', id: 'ra3', tool_calls: [call('c3', 'bash', { command: "GREETING=' hi ' node test.js" })] },
    bash('rt3', 'c3', 'fail', 'failed', 1),
    { role: 'assistant', id: 'ra4', tool_calls: [call('c4', 'bash', { command: 'npm run build' })] },
    bash('rt4', 'c4', 'ok', 'completed', 0),
    { role: 'assistant', id: 'ra5', content: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' },
  ];
  await writeFile(file, messages.map((m) => JSON.stringify(m)).join('\n') + '\n');
  await writeFile(`${file}.meta`, JSON.stringify({ id: 'rxn-try-1', created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:10Z', scope: 'project', workspace_root: root, model: 'deepseek-flash', turns: 1 }));
  return file;
}

/**
 * A short Qoder CLI session for `cwd` under `qoderDir` (BATON_QODER_DIR here, standing in for ~/.qoder; Qoder CLI
 * files a session as projects/<folder>/<session id>.jsonl, Claude Code's JSONL shape with Qoder CLI's tool results),
 * as Qoder CLI 1.2.3 writes it (see code/test/qoder-fixtures.ts): a prompt, a TodoWrite list, an Edit of greet.js,
 * three Bash runs (exit 0, exit 1 with toolUseResult.exitCode, exit 0) and the model's last words with a question.
 */
export async function writeQoderSession(qoderDir, cwd) {
  const root = path.resolve(cwd);
  const folder = root.replace(/[^a-zA-Z0-9]/g, '-');
  const dir = path.join(qoderDir, 'projects', folder);
  const id = '6c0a4d1e-2b3c-4d5e-8f6a-7b8c9d0e1f2a';
  await mkdir(path.join(dir, id, 'subagents'), { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  let t = Date.UTC(2026, 11, 20, 10, 0, 0);
  let n = 0;
  const base = (type, extra) => ({ type, sessionId: id, cwd: root, gitBranch: 'main', version: '1.2.3', userType: 'external', isSidechain: false, uuid: `q${++n}`, parentUuid: n > 1 ? `q${n - 1}` : null, timestamp: new Date((t += 1000)).toISOString(), ...extra });
  const user = (content, extra = {}) => base('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content) => base('assistant', { message: { role: 'assistant', content } });
  const use = (toolId, name, input) => ({ type: 'tool_use', id: toolId, name, input });
  const result = (toolId, isError, toolUseResult, text = 'ok') => user([{ type: 'tool_result', tool_use_id: toolId, content: text, is_error: isError }], { toolUseResult, sourceToolAssistantUUID: `q${n - 1}` });
  const entries = [
    user([{ type: 'text', text: 'Make greet() ignore spaces around GREETING.' }]),
    assistant([use('c0', 'TodoWrite', { todos: [{ content: 'trim GREETING in greet.js', status: 'in_progress', activeForm: 'Trimming GREETING' }] })]),
    result('c0', false, { oldTodos: [], newTodos: [] }),
    assistant([use('c1', 'Edit', { file_path: path.join(root, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' })]),
    result('c1', false, { filePath: path.join(root, 'greet.js'), oldString: 'process.env.GREETING', newString: 'process.env.GREETING.trim()', structuredPatch: [] }),
    assistant([use('c2', 'Bash', { command: 'GREETING=hi node test.js' })]),
    result('c2', false, { stdout: 'ok', stderr: '', interrupted: false, isImage: false, exitCode: 0 }),
    assistant([use('c3', 'Bash', { command: "GREETING=' hi ' node test.js" })]),
    result('c3', true, { stdout: '', stderr: 'fail', interrupted: false, isError: true, isImage: false, exitCode: 1 }, 'stdout:\n(empty)\nstderr:\nfail\nExit code 1'),
    assistant([use('c4', 'Bash', { command: 'npm run build' })]),
    result('c4', false, { stdout: 'ok', stderr: '', interrupted: false, isImage: false, exitCode: 0 }),
    assistant([{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }]),
  ];
  await writeFile(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  await writeFile(path.join(dir, id, 'state.json'), JSON.stringify({ sessionId: id, revision: 1, data: {}, items: {} }));
  return file;
}

/**
 * A short Qoder CLI CN session for `cwd` under `qodercnDir` (BATON_QODERCN_DIR here, standing in for ~/.qoder-cn;
 * Qoder CLI CN, the Chinese build of Qoder CLI, files a session as projects/<folder>/<session id>.jsonl, Claude
 * Code's JSONL shape with its tool results), as @qodercn-ai/qoderclicn 1.2.3 writes it (see
 * code/test/qodercn-fixtures.ts): a prompt, a TodoWrite list, an Edit of greet.js, three Bash runs (exit 0, exit 1
 * with toolUseResult.exitCode, exit 0) and the model's last words with a question.
 */
export async function writeQodercnSession(qodercnDir, cwd) {
  const root = path.resolve(cwd);
  const folder = root.replace(/[^a-zA-Z0-9]/g, '-');
  const dir = path.join(qodercnDir, 'projects', folder);
  const id = '8e2c5f1a-3c4d-4e5f-9a0b-1c2d3e4f5a6b';
  await mkdir(path.join(dir, id, 'subagents'), { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  let t = Date.UTC(2026, 11, 20, 10, 5, 0);
  let n = 0;
  const base = (type, extra) => ({ type, sessionId: id, cwd: root, gitBranch: 'main', version: '1.2.3', userType: 'external', isSidechain: false, uuid: `n${++n}`, parentUuid: n > 1 ? `n${n - 1}` : null, timestamp: new Date((t += 1000)).toISOString(), ...extra });
  const user = (content, extra = {}) => base('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content) => base('assistant', { message: { role: 'assistant', content } });
  const use = (toolId, name, input) => ({ type: 'tool_use', id: toolId, name, input });
  const result = (toolId, isError, toolUseResult, text = 'ok') => user([{ type: 'tool_result', tool_use_id: toolId, content: text, is_error: isError }], { toolUseResult, sourceToolAssistantUUID: `n${n - 1}` });
  const entries = [
    user([{ type: 'text', text: 'Make greet() ignore spaces around GREETING.' }]),
    assistant([use('c0', 'TodoWrite', { todos: [{ content: 'trim GREETING in greet.js', status: 'in_progress', activeForm: 'Trimming GREETING' }] })]),
    result('c0', false, { oldTodos: [], newTodos: [] }),
    assistant([use('c1', 'Edit', { file_path: path.join(root, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' })]),
    result('c1', false, { filePath: path.join(root, 'greet.js'), oldString: 'process.env.GREETING', newString: 'process.env.GREETING.trim()', structuredPatch: [] }),
    assistant([use('c2', 'Bash', { command: 'GREETING=hi node test.js' })]),
    result('c2', false, { stdout: 'ok', stderr: '', interrupted: false, isImage: false, exitCode: 0 }),
    assistant([use('c3', 'Bash', { command: "GREETING=' hi ' node test.js" })]),
    result('c3', true, { stdout: '', stderr: 'fail', interrupted: false, isError: true, isImage: false, exitCode: 1 }, 'stdout:\n(empty)\nstderr:\nfail\nExit code 1'),
    assistant([use('c4', 'Bash', { command: 'npm run build' })]),
    result('c4', false, { stdout: 'ok', stderr: '', interrupted: false, isImage: false, exitCode: 0 }),
    assistant([{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }]),
  ];
  await writeFile(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  await writeFile(path.join(dir, id, 'state.json'), JSON.stringify({ sessionId: id, revision: 1, data: {}, items: {} }));
  return file;
}

/**
 * A short jcode session for `cwd` under `jcodeDir` (BATON_JCODE_DIR here, standing in for ~/.jcode; jcode keeps
 * `sessions/<id>.json`, the JSON snapshot of its Session), as jcode v1.11.7 writes it (see code/test/jcode-fixtures.ts):
 * stored messages with text / tool_use / tool_result blocks. An edit of greet.js, three bash runs (one fails with
 * exit 1, one is promoted to a background task after its timeout), and a user_response ending with a question.
 */
export async function writeJcodeSession(jcodeDir, cwd) {
  const id = 'session_fox_1797926460000';
  const start = Date.UTC(2026, 11, 20, 10, 0, 0);
  const iso = (n) => new Date(start + n * 1000).toISOString();
  let n = 0;
  const text = (t) => ({ type: 'text', text: t });
  const message = (role, content) => ({ id: `jm-${++n}`, role, content, timestamp: iso(n * 5) });
  const use = (cid, name, input) => ({ type: 'tool_use', id: cid, name, input });
  const result = (cid, content, isError = false) => ({ type: 'tool_result', tool_use_id: cid, content, ...(isError ? { is_error: true } : {}) });
  const messages = [
    message('user', [text('Make greet() ignore spaces around GREETING.')]),
    message('assistant', [use('c1', 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' })]),
    message('user', [result('c1', 'Edited greet.js: replaced 1 occurrence(s)')]),
    message('assistant', [use('c2', 'bash', { command: 'GREETING=hi node test.js', timeout: 60000 })]),
    message('user', [result('c2', 'ok')]),
    message('assistant', [use('c3', 'bash', { command: "GREETING=' hi ' node test.js", timeout: 60000 })]),
    message('user', [result('c3', 'fail\n\nExit code: 1')]),
    message('assistant', [use('c4', 'bash', { command: 'npm run build', timeout: 30000 })]),
    // jcode builds the timeout message itself (bash.rs `execute_reload_persistable_foreground` on Unix, without
    // "(not killed)"; the in-process child path adds that phrase). No command output precedes it.
    message('user', [result('c4', 'Command exceeded the foreground timeout after 30.0s and is continuing in background.\n\nTask ID: bg-1\nName: npm run build')]),
    message('assistant', [use('c5', 'user_response', { content: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' })]),
    message('user', [result('c5', 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?')]),
  ];
  const snapshot = { id, parent_id: null, title: 'Make greet() ignore spaces around GREETING', custom_title: null, created_at: iso(0), updated_at: iso(n * 5), messages, working_dir: cwd, original_working_dir: cwd, short_name: 'fox', status: 'Closed', saved: false };
  const dir = path.join(jcodeDir, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  await writeFile(file, JSON.stringify(snapshot, null, 2));
  return file;
}

/**
 * A short Factory Droid CLI session for `cwd` under `droidDir` (BATON_DROID_DIR here, standing in for ~/.factory;
 * Factory Droid CLI, @factory/cli 1.40.0, files a session as sessions/<project-dir>/<uuid>.jsonl: a session_start
 * summary line, then message records with Anthropic-shaped blocks), as the binary and SDK shapes say (see
 * code/test/droid-fixtures.ts): a prompt, a TodoWrite list, an Edit of greet.js, three Execute runs (exit 0, exit 1
 * with "Exit code 1" in the result, exit 0) and the model's last words with a question.
 */
export async function writeDroidSession(droidDir, cwd) {
  const root = path.resolve(cwd);
  const folder = root.replace(/[^a-zA-Z0-9]/g, '-');
  const dir = path.join(droidDir, 'sessions', folder);
  const id = '9f3d6a2b-4e5f-4a6b-8c7d-2d3e4f5a6b7c';
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  let t = Date.UTC(2026, 11, 20, 10, 10, 0);
  const msg = (role, content) => {
    t += 1000;
    return { type: 'message', message: { id: `m${t}`, role, content, createdAt: t, updatedAt: t } };
  };
  const use = (toolId, name, input) => ({ type: 'tool_use', id: toolId, name, input });
  const result = (toolId, isError, text) => ({ type: 'tool_result', toolUseId: toolId, content: text, isError });
  const entries = [
    { type: 'session_start', sessionId: id, cwd: root, title: 'Make greet() ignore spaces around GREETING', isSessionTitleManuallySet: false },
    msg('user', [{ type: 'text', text: 'Make greet() ignore spaces around GREETING.' }]),
    msg('assistant', [use('c0', 'TodoWrite', { todos: [{ id: '1', content: 'trim GREETING in greet.js', status: 'in_progress', priority: 'high' }] })]),
    msg('user', [result('c0', false, 'Todo list updated')]),
    msg('assistant', [use('c1', 'Edit', { file_path: path.join(root, 'greet.js'), old_str: 'process.env.GREETING', new_str: 'process.env.GREETING.trim()' })]),
    msg('user', [result('c1', false, 'Edited greet.js')]),
    msg('assistant', [use('c2', 'Execute', { command: 'GREETING=hi node test.js', description: 'run the tests' })]),
    msg('user', [result('c2', false, 'ok')]),
    msg('assistant', [use('c3', 'Execute', { command: "GREETING=' hi ' node test.js", description: 'run the failing test' })]),
    msg('user', [result('c3', true, 'fail\n\nError: Exit code 1')]),
    msg('assistant', [use('c4', 'Execute', { command: 'npm run build', description: 'build the project' })]),
    msg('user', [result('c4', false, 'ok')]),
    msg('assistant', [{ type: 'text', text: 'The test still reads GREETING untrimmed. Should test.js trim GREETING too?' }]),
  ];
  await writeFile(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  await writeFile(path.join(dir, `${id}.settings.json`), JSON.stringify({ model: 'claude-sonnet-4-5', tokenUsage: {} }));
  return file;
}

/**
 * A short Devin CLI session for `cwd` under `devinDir` (BATON_DEVIN_DIR here, standing in for the data dir,
 * ~/.local/share/devin; Devin keeps `<data>/cli/sessions/<id>/meta.json` + `log.jsonl`), as devin 3000.18.2 writes
 * it (see code/test/devin-fixtures.ts): nodes of `ChatMessageInner` messages with tool_calls. An edit of greet.js,
 * three exec runs (one fails with exit 1), a todo list, and a final question.
 */
export async function writeDevinSession(devinDir, cwd) {
  const id = 'cheerful-diadem';
  const start = Math.floor(Date.UTC(2026, 11, 20, 10, 0, 0) / 1000);
  let node = 0;
  let t = start;
  const nodes = [];
  const meta = (isUser) => ({ num_tokens: null, is_user_input: isUser, request_id: null, metrics: null, finish_reason: null, created_at: new Date(t * 1000).toISOString(), from_event_id: `ev-${node}`, telemetry: null });
  const add = (message) => {
    const n = node++;
    t += 2;
    nodes.push({ kind: 'node', at: t, node: { id: n, parent_id: n === 0 ? null : n - 1, metadata: null, message } });
    return n;
  };
  const user = (content, isUser) => add({ message_id: `m-u-${node}`, role: 'user', content, metadata: meta(isUser) });
  const call = (cid, name, args) => ({ id: cid, function: { name, arguments: JSON.stringify(args) } });
  const assistant = (content, toolCalls = []) => add({ message_id: `m-a-${node}`, role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}), metadata: { num_tokens: null, is_user_input: null, request_id: null, metrics: null, finish_reason: 'tool_calls', created_at: new Date(t * 1000).toISOString(), extensions: null } });
  const tool = (cid, content, extensions = null) => add({ message_id: `m-t-${node}`, role: 'tool', tool_call_id: cid, content, metadata: { num_tokens: null, is_user_input: null, request_id: null, metrics: null, finish_reason: null, created_at: new Date(t * 1000).toISOString(), extensions } });
  user('Make greet() ignore spaces around GREETING.', true);
  assistant('', [call('c1', 'edit', { file_path: path.join(cwd, 'greet.js'), old_string: 'process.env.GREETING', new_string: 'process.env.GREETING.trim()' })]);
  tool('c1', 'Edited greet.js: replaced 1 occurrence(s)');
  assistant('', [call('c2', 'todo_write', { todos: [{ content: 'Trim GREETING in greet.js', status: 'completed' }, { content: 'Check the test', status: 'in_progress' }] })]);
  tool('c2', 'Todos updated');
  assistant('', [call('c3', 'exec', { command: 'GREETING=hi node test.js' })]);
  tool('c3', 'ok\nExit code: 0', { 'chisel/terminal_output': { exit_code: 0 } });
  assistant('', [call('c4', 'exec', { command: "GREETING=' hi ' node test.js" })]);
  tool('c4', 'fail\nExit code: 1', { 'chisel/terminal_output': { exit_code: 1 } });
  assistant('', [call('c5', 'exec', { command: 'npm run build' })]);
  tool('c5', 'built\nExit code: 0', { 'chisel/terminal_output': { exit_code: 0 } });
  assistant('The test still reads GREETING untrimmed. Should test.js trim GREETING too?');
  const dir = path.join(devinDir, 'cli', 'sessions', id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ v: 1, id, working_directory: cwd, backend_type: 'windsurf', model: '', agent_mode: 'accept-edits', created_at: start, last_activity_at: t, title: 'Make greet() ignore spaces around GREETING', hidden: false, main_chain_id: 0, cogs_json: '[]' }, null, 2));
  const file = path.join(dir, 'log.jsonl');
  await writeFile(file, `${nodes.map((n) => JSON.stringify(n)).join('\n')}\n`);
  return file;
}
