import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Synthetic Cline tasks for the brief tests, written by hand in the shapes Cline's public source
 * defines (cline/cline tag v3.88.1; see src/cline-session.ts), after Vibe Atlas's fixture
 * `backend/tests/fixtures/cline-task/`. No real Cline task was captured, and no Cline ran. Strings
 * marked LEAK must never reach a brief.
 */

export const CLINE_TASK_ID = '1797760800000';
/** 2026-12-20T10:00:00Z, the fixture's clock. */
export const CLINE_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);

type Json = Record<string, unknown>;

const text = (t: string): Json => ({ type: 'text', text: t });
const use = (id: string, name: string, input: Json): Json => ({ type: 'tool_use', id, name, input });
const result = (id: string, t: string): Json => ({ type: 'tool_result', tool_use_id: id, content: t });
const assistant = (...content: Json[]): Json => ({ role: 'assistant', content });
const user = (...content: Json[]): Json => ({ role: 'user', content });
/** How Cline words a result: `[tool for 'x'] Result:` then the text. */
const done = (id: string, what: string, t: string): Json => result(id, `[${what}] Result:\n${t}`);
const SAVED = 'The content was successfully saved to the file.\n\n<final_file_content path="x">\nLEAK-FILE-BODY\n</final_file_content>';

const progress = (a: boolean, b: boolean): string => `- [${a ? 'x' : ' '}] Read PORT in src/server.js\n- [${b ? 'x' : ' '}] Update the server tests\n- [ ] Document PORT in the README`;

/** The API file of the story: edits, every way a command ends, two questions, a plan in `task_progress`. */
export function clineApi(cwd: string): Json[] {
  const env = `<environment_details>\n# Visual Studio Code Visible Files\nsrc/server.js\n\n# Current Working Directory (${cwd}) Files\npackage.json\nsrc/server.js\nLEAK-FILE-BODY\n</environment_details>`;
  return [
    /* 0 */ user(text('<task>\nMake the port configurable with PORT and keep the tests green.\n</task>'), text(env)),
    /* 1 */ assistant(text('LEAK-REASONING I will read the server first.'), use('t1', 'read_file', { path: 'src/server.js', task_progress: progress(false, false) })),
    /* 2 */ user(done('t1', "read_file for 'src/server.js'", 'LEAK-FILE-BODY')),
    /* 3 */ assistant(use('t2', 'replace_in_file', { path: 'src/server.js', diff: "------- SEARCH\nlisten(3000)\n=======\nlisten(process.env.PORT ?? 3000)\n+++++++ REPLACE", task_progress: progress(true, false) })),
    /* 4 */ user(done('t2', "replace_in_file for 'src/server.js'", SAVED)),
    /* 5 */ assistant(use('t3', 'write_to_file', { path: 'src/config.js', content: 'LEAK-FILE-BODY\nexport const port = 3000\n' })),
    /* 6 */ user(done('t3', "write_to_file for 'src/config.js'", SAVED)),
    /* 7 */ assistant(use('t4', 'execute_command', { command: 'npm test', requires_approval: 'false' })),
    /* 8 */ user(done('t4', "execute_command for 'npm test'", 'Command failed with exit code 1.\nOutput:\nLEAK-TOOL-OUTPUT\n Tests  1 failed | 2 passed (3)')),
    /* 9 */ assistant(use('t5', 'replace_in_file', { path: 'README.md', diff: '------- SEARCH\n# App\n=======\n# App (PORT)\n+++++++ REPLACE' })),
    /* 10 */ user(done('t5', "replace_in_file for 'README.md'", 'The user denied this operation.')),
    /* 11 */ assistant(use('t6', 'execute_command', { command: 'npm run lint' })),
    /* 12 */ user(done('t6', "execute_command for 'npm run lint'", 'Command executed successfully (exit code 0).\nOutput:\nLEAK-TOOL-OUTPUT')),
    /* 13 */ assistant(use('t7', 'execute_command', { command: 'npm run e2e' })),
    /* 14 */ user(done('t7', "execute_command for 'npm run e2e'", 'Command executed.\nOutput:\nLEAK-TOOL-OUTPUT')),
    /* 15 */ assistant(use('t8', 'execute_command', { command: 'node src/server.js' })),
    /* 16 */ user(done('t8', "execute_command for 'node src/server.js'", "Command is still running in the user's terminal.\nHere's the output so far:\nLEAK-TOOL-OUTPUT")),
    /* 17 */ assistant(use('t9', 'execute_command', { command: 'rm -rf dist' })),
    /* 18 */ user(done('t9', "execute_command for 'rm -rf dist'", 'The user denied this operation.')),
    /* 19 */ assistant(use('t10', 'execute_command', { command: 'sleep 30' })),
    /* 20 */ user(done('t10', "execute_command for 'sleep 30'", 'Command terminated by signal SIGTERM.\nOutput:\n')),
    /* 21 */ assistant(use('t11', 'ask_followup_question', { question: 'Which port range may the server use?', options: '["any","1024+"]' })),
    /* 22 */ user(done('t11', "ask_followup_question for 'Which port range may the server use?'", 'Tool was interrupted and not executed.')),
    /* 23 */ assistant(use('t12', 'apply_patch', { input: '*** Begin Patch\n*** Add File: docs/port.md\n+# PORT\n+Set PORT.\n*** End Patch' })),
    /* 24 */ user(done('t12', 'apply_patch', 'Patch applied.')),
    /* 25 */ assistant(use('t13', 'replace_in_file', { path: 'src/old.js', diff: '------- SEARCH\na\n=======\nb\n+++++++ REPLACE' })),
    /* 26 */ user(done('t13', "replace_in_file for 'src/old.js'", 'The tool execution failed with the following error:\n<error>\nNo match\n</error>')),
    /* 27 */ assistant(use('t14', 'execute_command', { command: 'npm run build' })),
    // The task was stopped while the build ran: no result for it, and a resumption message
    /* 28 */ user(text('[TASK RESUMPTION] This task was interrupted 2 hours ago. LEAK-REMINDER')),
    /* 29 */ assistant(use('t15', 'ask_followup_question', { question: 'Should PORT=0 pick a free port?' })),
    /* 30 */ user(done('t15', "ask_followup_question for 'Should PORT=0 pick a free port?'", '<answer>\nYes\n</answer>')),
    /* 31 */ assistant(use('t16', 'ask_followup_question', { question: 'Should the README mention PORT as well?' })),
  ];
}

/** The UI file: times, the person's task and message, new files, and the focus chain as it ended. */
export function clineUi(): Json[] {
  const at = (m: number, s = 0): number => CLINE_BASE + (m * 60 + s) * 1000;
  return [
    { type: 'say', say: 'task', text: 'Make the port configurable with PORT and keep the tests green.', ts: at(0), conversationHistoryIndex: -1 },
    { type: 'say', say: 'task_progress', text: progress(false, false), ts: at(0, 30), conversationHistoryIndex: 0 },
    { type: 'say', say: 'tool', text: '{"tool":"readFile","path":"src/server.js"}', ts: at(1), conversationHistoryIndex: 0 },
    { type: 'ask', ask: 'tool', text: '{"tool":"editedExistingFile","path":"src/server.js"}', ts: at(2), conversationHistoryIndex: 2 },
    { type: 'ask', ask: 'tool', text: '{"tool":"newFileCreated","path":"src/config.js"}', ts: at(3), conversationHistoryIndex: 4 },
    { type: 'say', say: 'user_feedback', text: 'Also read PORT from the environment.', ts: at(4), conversationHistoryIndex: 6 },
    { type: 'say', say: 'task_progress', text: `${progress(true, true)}\n`, ts: at(5), conversationHistoryIndex: 8 },
    { type: 'say', say: 'tool', text: '{"tool":"editedExistingFile","path":"src/old.js"}', ts: at(9), conversationHistoryIndex: 24 },
  ];
}

/** Write a task under a storage folder: `tasks/<id>/api_conversation_history.json` and `ui_messages.json` (and the task history, when `history` is given). */
export async function writeClineTask(store: string, id: string, api: unknown, ui?: unknown, history?: { cwd: string }): Promise<string> {
  const dir = path.join(store, 'tasks', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'api_conversation_history.json');
  await writeFile(file, JSON.stringify(api, null, 1));
  if (ui !== undefined) await writeFile(path.join(dir, 'ui_messages.json'), JSON.stringify(ui, null, 1));
  if (history) {
    await mkdir(path.join(store, 'state'), { recursive: true });
    await writeFile(path.join(store, 'state', 'taskHistory.json'), JSON.stringify([{ id, ts: Number(id), task: 'x', cwdOnTaskInitialization: history.cwd }]));
  }
  return file;
}
