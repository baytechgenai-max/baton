import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Synthetic Roo Code tasks for the brief tests, written by hand in the shapes Roo Code's public source
 * defines (RooCodeInc/Roo-Code tag v3.54.0, and v3.35.0 for the XML era; see src/roo-session.ts), after Vibe
 * Atlas's fixtures `backend/tests/fixtures/roo-task/` and `roo-xml-task/`. No real Roo Code task was
 * captured, and no Roo Code ran. Strings marked LEAK must never reach a brief.
 */

export const ROO_TASK_ID = '0194a3c2-7e11-7c0d-9b4e-6d1f2a8c5e10';
export const ROO_CHILD_ID = '0194a3c3-1a22-7d11-8c3f-2b9e4d7a6f21';
/** 2026-12-20T10:00:00Z, the fixture's clock. */
export const ROO_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);
const at = (m: number, s = 0): number => ROO_BASE + (m * 60 + s) * 1000;

type Json = Record<string, unknown>;

const text = (t: string): Json => ({ type: 'text', text: t });
const use = (id: string, name: string, input: Json): Json => ({ type: 'tool_use', id, name, input });
const result = (id: string, t: string, isError = false): Json => ({ type: 'tool_result', tool_use_id: id, content: t, ...(isError ? { is_error: true } : {}) });
const assistant = (ts: number, ...content: Json[]): Json => ({ role: 'assistant', content, ts });
const user = (ts: number, ...content: Json[]): Json => ({ role: 'user', content, ts });
const written = (file: string, operation: 'created' | 'modified'): string => JSON.stringify({ path: file, operation, notice: 'You do not need to re-read the file, as you have seen all changes. LEAK-FILE-BODY' });
const ran = (cwd: string, tail: string): string => `Command executed in terminal within working directory '${cwd}'. ${tail}`;

const todos = (a: string, b: string): string => `[${a}] Read PORT in src/server.js\n[${b}] Update the server tests\n[ ] Document PORT in the README`;

/** The API file of the story (native tool calls): a to-do list, edits, every way a command ends, a refusal, three questions. */
export function rooApi(cwd: string): Json[] {
  const env = `<environment_details>\n# VSCode Visible Files\nsrc/server.js\n\n# Current Workspace Directory (${cwd}) Files\npackage.json\nsrc/server.js\nLEAK-FILE-BODY\n</environment_details>`;
  const diff = '<<<<<<< SEARCH\n:start_line:1\n-------\nlisten(3000)\n=======\nlisten(process.env.PORT ?? 3000)\n>>>>>>> REPLACE';
  const fail = 'Command execution was not successful, inspect the cause and adjust as needed.\nExit code: 1\nOutput:\nLEAK-TOOL-OUTPUT\n Tests  1 failed | 2 passed (3)';
  return [
    /* 0 */ user(at(0), text('<task>\nMake the port configurable with PORT and keep the tests green.\n</task>'), text(env)),
    /* 1 */ assistant(at(0, 30), text('LEAK-REASONING I will plan first.'), use('t1', 'update_todo_list', { todos: todos(' ', ' ') })),
    /* 2 */ user(at(0, 40), result('t1', 'Todo list updated successfully.')),
    /* 3 */ assistant(at(1), use('t2', 'read_file', { path: 'src/server.js' })),
    /* 4 */ user(at(1, 5), result('t2', 'File: src/server.js\nLEAK-FILE-BODY')),
    /* 5 */ assistant(at(2), use('t3', 'apply_diff', { path: 'src/server.js', diff })),
    /* 6 */ user(at(2, 5), result('t3', written('src/server.js', 'modified'))),
    /* 7 */ assistant(at(3), use('t4', 'write_to_file', { path: 'src/config.js', content: 'LEAK-FILE-BODY\nexport const port = 3000\n' })),
    /* 8 */ user(at(3, 5), result('t4', written('src/config.js', 'created'))),
    /* 9 */ assistant(at(4), use('t5', 'update_todo_list', { todos: todos('x', '-') })),
    /* 10 */ user(at(4, 5), result('t5', 'Todo list updated successfully.')),
    /* 11 */ assistant(at(5), use('t6', 'execute_command', { command: 'npm test' })),
    /* 12 */ user(at(5, 30), result('t6', ran(cwd, fail))),
    /* 13 */ assistant(at(6), use('t7', 'edit_file', { file_path: 'docs/port.md', old_string: '', new_string: '# PORT\nSet PORT.\n' })),
    /* 14 */ user(at(6, 5), result('t7', written('docs/port.md', 'created'))),
    /* 15 */ assistant(at(7), use('t8', 'apply_diff', { path: 'README.md', diff: diff.replace('listen(3000)', '# App') })),
    /* 16 */ user(at(7, 5), result('t8', 'Changes were rejected by the user.')),
    /* 17 */ assistant(at(8), use('t9', 'execute_command', { command: 'npm run lint' })),
    /* 18 */ user(at(8, 20), result('t9', ran(cwd, 'Exit code: 0\nOutput:\nLEAK-TOOL-OUTPUT'))),
    /* 19 */ assistant(at(9), use('t10', 'execute_command', { command: 'npm run e2e' })),
    /* 20 */ user(at(9, 20), result('t10', ran(cwd, 'Exit code: <undefined, notify user>\nOutput:\nLEAK-TOOL-OUTPUT'))),
    /* 21 */ assistant(at(10), use('t11', 'execute_command', { command: 'node src/server.js' })),
    /* 22 */ user(at(10, 20), result('t11', `Command is still running in terminal from '${cwd}'.\n\nHere's the output so far:\nLEAK-TOOL-OUTPUT`)),
    /* 23 */ assistant(at(11), use('t12', 'execute_command', { command: 'sleep 30' })),
    /* 24 */ user(at(11, 20), result('t12', ran(cwd, 'Process terminated by signal SIGTERM\nOutput:\n'))),
    /* 25 */ assistant(at(12), use('t13', 'execute_command', { command: 'rm -rf dist' })),
    /* 26 */ user(at(12, 5), result('t13', JSON.stringify({ status: 'denied', message: 'The user denied this operation.' }))),
    /* 27 */ assistant(at(13), use('t14', 'execute_command', { command: 'npm run build', cwd: 'missing' })),
    /* 28 */ user(at(13, 5), result('t14', "Working directory '/missing' does not exist.")),
    /* 29 */ assistant(at(14), use('t15', 'apply_patch', { patch: '*** Begin Patch\n*** Add File: docs/notes.md\n+# Notes\n*** End Patch' })),
    /* 30 */ user(at(14, 5), result('t15', 'Patch applied.')),
    /* 31 */ assistant(at(15), use('t16', 'search_replace', { file_path: 'src/old.js', old_string: 'a', new_string: 'b' })),
    /* 32 */ user(at(15, 5), result('t16', 'Unable to apply diff to file: src/old.js', true)),
    /* 33 */ assistant(at(16), use('t17', 'ask_followup_question', { question: 'Which port range may the server use?', follow_up: [{ text: 'any' }, { text: '1024+' }] })),
    // The agent went on with another tool: the question was answered or set aside.
    /* 34 */ user(at(16, 30), result('t17', '<user_message>\n1024+\n</user_message>')),
    /* 35 */ assistant(at(17), use('t18', 'ask_followup_question', { question: 'Should PORT=0 pick a free port?', follow_up: [{ text: 'yes' }] })),
    /* 36 */ user(at(17, 10), result('t18', 'Tool was interrupted and not executed.', true)),
    /* 37 */ assistant(at(18), use('t19', 'execute_command', { command: 'npm run package' })),
    // The task was stopped while the packaging ran: no result for it.
    /* 38 */ user(at(40), text('[TASK RESUMPTION] This task was interrupted 22 minutes ago. LEAK-REMINDER')),
    /* 39 */ assistant(at(41), use('t20', 'ask_followup_question', { question: 'Should the README mention PORT as well?', follow_up: [{ text: 'yes' }] })),
  ];
}

/** The UI file: times, the task and what the person said. */
export function rooUi(): Json[] {
  return [
    { type: 'say', say: 'text', text: 'Make the port configurable with PORT and keep the tests green.', ts: at(0), conversationHistoryIndex: -1 },
    { type: 'say', say: 'api_req_started', text: '{"request":"LEAK-REMINDER"}', ts: at(0, 20), conversationHistoryIndex: 0 },
    { type: 'say', say: 'user_feedback', text: 'Also read PORT from the environment.', ts: at(16, 20), conversationHistoryIndex: 33 },
    { type: 'say', say: 'text', text: 'LEAK-AGENT-CHATTER', ts: at(41), conversationHistoryIndex: 38 },
  ];
}

/** The same story's to-do list as the person left it: Roo writes `User edits todo:` and the list in the result. */
export function rooEditedTodos(): string {
  return 'User edits todo:\n\n[x] Read PORT in src/server.js\n[x] Update the server tests\n[-] Document PORT in the README (edited)';
}

/** A task Roo delegated with `new_task`: its own folder, its parent in `history_item.json`; it edits one file and runs one command. */
export function rooChildApi(cwd: string): Json[] {
  return [
    user(at(20), text('<task>\nLEAK-SIDECHAIN-FREE delegated: add the PORT docs\n</task>'), text(`<environment_details>\n# Current Workspace Directory (${cwd}) Files\n</environment_details>`)),
    assistant(at(21), use('c1', 'write_to_file', { path: 'docs/child.md', content: 'x' })),
    user(at(21, 5), result('c1', written('docs/child.md', 'created'))),
    assistant(at(22), use('c2', 'execute_command', { command: 'npm run docs' })),
    user(at(22, 10), result('c2', ran(cwd, 'Exit code: 0\nOutput:\n'))),
    assistant(at(23), use('c3', 'update_todo_list', { todos: '[x] the child list, never the task\'s' })),
    user(at(23, 5), result('c3', 'Todo list updated successfully.')),
  ];
}

/** The XML era (v3.35.0): calls as tags in the assistant's text, results as `[tool for 'x'] Result:` blocks, a multi-file `<args>`. */
export function rooXmlApi(cwd: string): Json[] {
  const head = (what: string, body: string): Json[] => [text(`[${what}] Result:`), text(body)];
  return [
    { role: 'user', ts: at(0), content: [text('<task>\nFix the parser\n</task>'), text(`<environment_details>\n# Current Workspace Directory (${cwd}) Files\na.ts\n</environment_details>`)] },
    { role: 'assistant', ts: at(1), content: [text('LEAK-REASONING\n<apply_diff>\n<args>\n<file>\n<path>src/a.ts</path>\n<diff>\n<content>\n<<<<<<< SEARCH\n:start_line:1\n-------\nx\n=======\ny\n>>>>>>> REPLACE\n</content>\n</diff>\n</file>\n<file>\n<path>src/b.ts</path>\n<diff>\n<content>\n<<<<<<< SEARCH\n:start_line:1\n-------\nx\n=======\nz\n>>>>>>> REPLACE\n</content>\n</diff>\n</file>\n</args>\n</apply_diff>')] },
    { role: 'user', ts: at(1, 5), content: [...head('apply_diff', "Changes to src/b.ts were not approved by user\n<file_write_result>\n<path>src/a.ts</path>\n<operation>modified</operation>\n</file_write_result>"), text('<environment_details>\nLEAK-REMINDER\n</environment_details>')] },
    { role: 'assistant', ts: at(2), content: [text('<insert_content>\n<path>src/new.ts</path>\n<line>0</line>\n<content>\nLEAK-FILE-BODY\n</content>\n</insert_content>')] },
    { role: 'user', ts: at(2, 5), content: head('insert_content', '<file_write_result>\n<path>src/new.ts</path>\n<operation>created</operation>\n</file_write_result>') },
    { role: 'assistant', ts: at(3), content: [text('<execute_command>\n<command>npm test</command>\n</execute_command>')] },
    { role: 'user', ts: at(3, 5), content: head('execute_command', "Command executed in terminal within working directory '/x'. Command execution was not successful, inspect the cause and adjust as needed.\nExit code: 2\nOutput:\nLEAK-TOOL-OUTPUT") },
  ];
}

/** Write a task: `tasks/<id>/api_conversation_history.json`, `ui_messages.json` and `history_item.json`; `index` also makes `tasks/_index.json`. */
export async function writeRooTask(
  store: string,
  id: string,
  api: unknown,
  ui?: unknown,
  item?: { workspace?: string; parentTaskId?: string },
): Promise<string> {
  const dir = path.join(store, 'tasks', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'api_conversation_history.json');
  await writeFile(file, JSON.stringify(api, null, 1));
  if (ui !== undefined) await writeFile(path.join(dir, 'ui_messages.json'), JSON.stringify(ui, null, 1));
  if (item) await writeFile(path.join(dir, 'history_item.json'), JSON.stringify({ id, number: 1, ts: ROO_BASE, task: 'x', tokensIn: 0, tokensOut: 0, totalCost: 0, ...item }));
  return file;
}
