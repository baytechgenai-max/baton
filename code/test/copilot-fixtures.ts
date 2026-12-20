import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Synthetic GitHub Copilot CLI sessions for the brief tests, written by hand in the shapes Copilot
 * CLI's published package writes (`@github/copilot@1.0.62` `app.js` and
 * `schemas/session-events.schema.json`; `shellExecution` from `@github/copilot-sdk@1.0.34`; the one-file
 * log of 0.0.345 to 0.0.370), after Vibe Atlas's fixture `backend/tests/fixtures/copilot-cli-session.jsonl`.
 * No real Copilot CLI session was captured. Strings marked LEAK must never reach a brief.
 */

export const COPILOT_ID = '4f7c2a91-8b3e-4d6a-9c15-2e7f0b9d3a68';

type Event = Record<string, unknown>;

/** A log writer: each event gets an id, a parent and a timestamp one second after the last. */
function log(startIso: string): { push: (type: string, data: Event, extra?: Event) => void; events: Event[]; at: () => string } {
  let t = Date.parse(startIso);
  let n = 0;
  const events: Event[] = [];
  return {
    events,
    at: () => new Date(t).toISOString(),
    push(type, data, extra = {}) {
      n++;
      events.push({ type, data, id: `0c0f11e7-0000-4000-8000-${String(n).padStart(12, '0')}`, timestamp: new Date((t += 1000)).toISOString(), parentId: n > 1 ? `0c0f11e7-0000-4000-8000-${String(n - 1).padStart(12, '0')}` : null, ...extra });
    },
  };
}

/** One tool call: the request, its start, and (unless `done` is null) its completion. */
function call(l: ReturnType<typeof log>, id: string, name: string, args: unknown, done: Event | null, extra: Event = {}, sub?: string): void {
  const agent = sub ? { agentId: sub } : {};
  const parent = sub ? { parentToolCallId: sub } : {};
  l.push('assistant.message', { messageId: `m-${id}`, content: '', toolRequests: [{ toolCallId: id, name, arguments: args, type: typeof args === 'string' ? 'custom' : 'function' }], interactionId: 'int-1', ...parent }, agent);
  l.push('tool.execution_start', { toolCallId: id, toolName: name, arguments: args, model: 'claude-sonnet-4.5', ...parent }, agent);
  if (done) l.push('tool.execution_complete', { toolCallId: id, model: 'claude-sonnet-4.5', interactionId: 'int-1', ...done, ...parent, ...extra }, agent);
}

const ok = (text: string, more: Event = {}): Event => ({ success: true, result: { content: text, detailedContent: text }, ...more });

/**
 * A Copilot CLI 1.0 session in `cwd`: two prompts (and a slash command, a skill's message), an
 * `update_todo` checklist, edits (one failed), an `apply_patch`, commands with every way Copilot CLI
 * records how they ended, a sub-agent, a person's `!` command, an answered and a skipped `ask_user`,
 * and a question in the agent's last message.
 */
export function copilotStory(cwd: string, opts: { sqlTodos?: boolean } = {}): string {
  const l = log('2026-12-20T10:00:00.000Z');
  const file = (rel: string) => path.join(cwd, rel);
  l.push('session.start', { sessionId: COPILOT_ID, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.62', startTime: '2026-12-20T10:00:00.000Z', selectedModel: 'claude-sonnet-4.5', context: { cwd, gitRoot: cwd, branch: 'main' }, alreadyInUse: false });
  l.push('system.message', { role: 'system', content: 'LEAK-REMINDER You are the GitHub Copilot CLI' });
  l.push('user.message', { content: '/model claude-sonnet-4.5', attachments: [] });
  l.push('user.message', { content: 'Make the port configurable with PORT and keep the tests green.', transformedContent: '<current_datetime>LEAK-REMINDER</current_datetime>', attachments: [], agentMode: 'interactive', interactionId: 'int-1' });
  l.push('user.message', { content: 'LEAK-REMINDER from a skill', source: 'skill' });
  l.push('assistant.message', { messageId: 'm0', content: 'LEAK-AGENT-CHATTER: I will plan first.', reasoningText: 'LEAK-REASONING', toolRequests: [] });
  call(l, 'toolu_todo_1', 'update_todo', { todos: '- [x] Read PORT in src/server.js\n- [ ] Update the server tests\n- [ ] Document PORT in the README' }, ok('TODO list updated'));
  call(l, 'toolu_view_1', 'view', { path: file('src/server.js') }, ok('1. LEAK-FILE-BODY'));
  call(l, 'toolu_edit_1', 'edit', { path: file('src/server.js'), old_str: 'LEAK-FILE-BODY', new_str: 'LEAK-FILE-BODY 2' }, ok('diff --git a/src/server.js b/src/server.js\n@@ -1 +1 @@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY 2\n'));
  call(l, 'toolu_create_1', 'create', { path: 'src/config.js', file_text: 'LEAK-FILE-BODY' }, ok('Created file src/config.js with 14 characters'));
  call(l, 'toolu_edit_2', 'edit', { path: file('src/missing.js'), old_str: 'x', new_str: 'y' }, { success: false, error: { message: 'No match found: old_str not found in src/missing.js; no changes made', code: 'failure' } });
  call(l, 'toolu_bash_1', 'bash', { command: 'npm test', description: 'Run the tests', mode: 'sync', initial_wait: 120 }, ok(' FAIL  LEAK-TOOL-OUTPUT\n Tests  1 failed | 3 passed (4)\n<shellId: 1 completed with exit code 1>', { toolTelemetry: { properties: { shell_error_category: 'command_nonzero_exit' }, metrics: { exit_code: 1 } } }));
  l.push('user.message', { content: 'Also read PORT from the environment.', attachments: [] });
  call(l, 'toolu_todo_2', 'update_todo', { todos: '- [x] Read PORT in src/server.js\n- [~] Update the server tests\n- [ ] Document PORT in the README' }, ok('TODO list updated'));
  call(l, 'toolu_bash_2', 'bash', { command: 'npm run lint', mode: 'sync' }, ok('> eslint . LEAK-TOOL-OUTPUT', { shellExecution: { exitCode: 0 } }));
  call(l, 'toolu_bash_3', 'bash', { command: 'npm run e2e', description: 'End to end', mode: 'async', detach: true }, ok('<command started in background with shellId: 5>'));
  call(l, 'toolu_bash_4', 'bash', { command: 'npx tsc --noEmit', mode: 'sync', initial_wait: 30 }, ok('<command with shellId: 7 is still running after 30 seconds. Use read_bash to continue waiting, or stop_bash to stop it.>'));
  call(l, 'toolu_read_1', 'read_bash', { shellId: '7', delay: 60 }, ok('src/config.js(1,14): error TS2304: LEAK-TOOL-OUTPUT\n<shellId: 7 completed with exit code 2>'));
  call(l, 'toolu_bash_5', 'bash', { command: 'sleep 999', mode: 'sync', initial_wait: 10 }, ok('<command with shellId: 8 is still running after 10 seconds.>'));
  call(l, 'toolu_stop_1', 'stop_bash', { shellId: '8' }, ok('<command with id: 8 stopped>'));
  call(l, 'toolu_bash_6', 'bash', { command: 'rm -rf build', mode: 'sync' }, { success: false, error: { message: 'The user rejected this tool call.', code: 'rejected' } });
  call(l, 'toolu_patch_1', 'apply_patch', '*** Begin Patch\n*** Add File: docs/port.md\n+LEAK-FILE-BODY\n*** End Patch\n', ok(''));
  // A sub-agent: its calls are in the same log, marked with agentId.
  call(l, 'toolu_task_1', 'task', { agent_type: 'task', description: 'Lint', prompt: 'LEAK-SIDECHAIN' }, null);
  l.push('subagent.started', { toolCallId: 'toolu_task_1', agentName: 'task' }, { agentId: 'toolu_task_1' });
  call(l, 'toolu_sub_1', 'bash', { command: 'echo LEAK-SIDECHAIN > side.txt', mode: 'sync' }, ok('<shellId: 9 completed with exit code 3>'), {}, 'toolu_task_1');
  call(l, 'toolu_sub_2', 'edit', { path: file('src/sub.js'), old_str: 'a', new_str: 'LEAK-SIDECHAIN' }, ok('ok'), {}, 'toolu_task_1');
  l.push('tool.execution_complete', { toolCallId: 'toolu_task_1', success: true, result: { content: 'LEAK-SIDECHAIN done', detailedContent: 'LEAK-SIDECHAIN done' } });
  // The person's own command (`!git status`).
  l.push('tool.user_requested', { toolCallId: 'user-1', toolName: 'bash', arguments: { command: 'git push --force LEAK-PERSON' } });
  l.push('tool.execution_complete', { toolCallId: 'user-1', isUserRequested: true, success: true, result: { content: 'LEAK-TOOL-OUTPUT' } });
  if (opts.sqlTodos) call(l, 'toolu_sql_1', 'sql', { description: 'Track todos', query: "UPDATE todos SET status = 'done' WHERE id = 'tests'" }, ok('1 row affected'));
  call(l, 'toolu_ask_1', 'ask_user', { question: 'Which port should be the default?', choices: ['8080', '3000'] }, ok('User selected: 8080'));
  call(l, 'toolu_bash_7', 'bash', { command: 'npm run build', mode: 'sync' }, { success: false, error: { message: 'The tool call was interrupted', code: 'interrupted' } });
  l.push('session.resume', { resumeTime: l.at(), eventCount: 80, context: { cwd } });
  call(l, 'toolu_ask_2', 'ask_user', { question: 'Should PORT=0 pick a free port?', choices: ['Yes', 'No'] }, ok('User skipped question'));
  l.push('assistant.message', { messageId: 'm-last', content: 'LEAK-AGENT-CHATTER: the server reads PORT now.\nShould the README mention PORT as well?', toolRequests: [] });
  return l.events.map((e) => JSON.stringify(e)).join('\n') + '\n';
}

/** The one-file log of 0.0.343 to 0.0.37x: no folder in session.start, `str_replace_editor`, `<exited with exit code N>`. */
export function copilotOldStory(): string {
  const l = log('2025-11-02T08:00:00.000Z');
  l.push('session.start', { sessionId: '9b1d0c3e-2222-4333-8444-955556666777', version: 1, producer: 'copilot-agent', copilotVersion: '0.0.345', startTime: '2025-11-02T08:00:00.000Z' });
  l.push('user.message', { content: 'Rename greet to hello.', attachments: [] });
  call(l, 'call_1', 'update_todo', { todos: '1. [x] Rename the function\n2. [ ] Fix the callers' }, ok('TODO list updated'));
  call(l, 'call_2', 'str_replace_editor', { command: 'create', path: 'src/hello.js', file_text: 'LEAK-FILE-BODY' }, ok('Created file'));
  call(l, 'call_3', 'str_replace_editor', { command: 'view', path: 'src/greet.js' }, ok('LEAK-FILE-BODY'));
  call(l, 'call_4', 'bash', { command: 'node test.js', sessionId: 'main', async: false }, ok('LEAK-TOOL-OUTPUT\n<exited with exit code 1>'));
  return l.events.map((e) => JSON.stringify(e)).join('\n') + '\n';
}

/** Put a session where Copilot CLI 1.0 keeps it: `<home>/session-state/<id>/events.jsonl` and `workspace.yaml`. */
export async function writeCopilotSession(home: string, id: string, text: string, cwd: string): Promise<string> {
  const dir = path.join(home, 'session-state', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'events.jsonl');
  await writeFile(file, text);
  await writeFile(
    path.join(dir, 'workspace.yaml'),
    [`id: ${id}`, `cwd: ${JSON.stringify(cwd)}`, `git_root: ${JSON.stringify(cwd)}`, 'branch: main', 'name: Make the port configurable', 'user_named: false', 'summary_count: 0', 'created_at: 2026-12-20T10:00:00.000Z', 'updated_at: 2026-12-20T10:12:00.000Z', ''].join('\n'),
  );
  return file;
}

/** Plan mode's to-dos, as Copilot CLI 1.0.62 creates the table in `session.db`. */
export function copilotTodosSql(): string {
  return [
    "CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'done', 'blocked')), created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));",
    'CREATE TABLE IF NOT EXISTS todo_deps (todo_id TEXT NOT NULL, depends_on TEXT NOT NULL, PRIMARY KEY (todo_id, depends_on));',
    "INSERT INTO todos (id, title, description, status, created_at) VALUES ('read', 'Read PORT in src/server.js', 'LEAK-AGENT-CHATTER', 'done', '2026-12-20 10:00:01');",
    "INSERT INTO todos (id, title, description, status, created_at) VALUES ('tests', 'Update the server tests', NULL, 'in_progress', '2026-12-20 10:00:02');",
    "INSERT INTO todos (id, title, description, status, created_at) VALUES ('docs', 'Document PORT in the README', NULL, 'blocked', '2026-12-20 10:00:03');",
  ].join('\n');
}
