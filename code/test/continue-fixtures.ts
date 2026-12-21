import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Synthetic Continue sessions for the brief tests, written by hand in the shapes Continue's public source defines
 * (continuedev/continue tag v2.1.0-vscode: core/util/history.ts, core/index.d.ts `Session` / `ChatHistoryItem` /
 * `ToolCallState`, the tools under core/tools and extensions/cli/src/tools; see src/continue-session.ts). No real
 * Continue session was captured, and Continue did not run. Strings marked LEAK must never reach a brief.
 */

export const CONTINUE_IDE_ID = '3f2b8c1e-5a7d-4e90-b1c4-9d6e0a2f7b11';
export const CONTINUE_CLI_ID = 'c8d4e2a6-1b39-4f70-a5e8-7c3d9b0f2a64';
/** 2026-12-20T10:00:00Z, the fixture's clock. */
export const CONTINUE_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);

type Json = Record<string, unknown>;

interface CallSpec {
  name: string;
  args: Json;
  status?: string;
  /** The result's text; the extensions also keep it in a `tool` message. */
  out?: string;
  /** The `status` of the result item (the terminal tool's "Command completed"). */
  note?: string;
}

let n = 0;
const item = (message: Json, rest: Json = {}): Json => ({ message, contextItems: [], ...rest });
const user = (text: string, contextItems: Json[] = []): Json => item({ role: 'user', content: text }, { contextItems });

/** An assistant turn with tool calls, as the extensions write it (`toolCalls` on the message, `toolCallStates` beside it), then each call's `tool` message. */
function turn(text: string, calls: CallSpec[], opts: { tool: boolean }): Json[] {
  const ids = calls.map(() => `call_${++n}`);
  const states = calls.map((c, i) => ({
    toolCallId: ids[i],
    toolCall: { id: ids[i], type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } },
    ...(c.status ? { status: c.status } : {}),
    parsedArgs: c.args,
    ...(c.out !== undefined ? { output: [{ name: 'Tool Result', description: 'Tool execution result', content: c.out, ...(c.note ? { status: c.note } : {}) }] } : {}),
  }));
  const head = item(
    { role: 'assistant', content: text, toolCalls: calls.map((c, i) => ({ id: ids[i], type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) },
    { toolCallStates: states },
  );
  const tools = opts.tool ? calls.flatMap((c, i) => (c.out !== undefined ? [item({ role: 'tool', content: c.out, toolCallId: ids[i] })] : [])) : [];
  return [head, ...tools];
}

const assistant = (text: string): Json => item({ role: 'assistant', content: text });

/**
 * A session of the VS Code extension in agent mode, in the worktree `root` (its `workspaceDirectory` a folder URI,
 * as the extension writes it): files edited, created, canceled and failed; every way a terminal command ends;
 * and a last message with an open question. The extensions have no plan tool, so there is no plan.
 */
export function continueIdeSession(root: string): Json {
  n = 0;
  const history: Json[] = [
    user('Make sum handle undefined arguments, then run the tests. API_KEY=abc123secretvalue', [{ name: 'math.ts', description: 'src/math.ts', content: 'LEAK-FILE-BODY', id: { providerTitle: 'file', itemId: 'x' } }]),
    ...turn('I will read the file first.', [{ name: 'read_file', args: { filepath: 'src/math.ts' }, status: 'done', out: 'LEAK-TOOL-OUTPUT export function sum' }], { tool: true }),
    ...turn('Editing it. LEAK-AGENT-CHATTER', [{ name: 'edit_existing_file', args: { filepath: 'src/math.ts', changes: '...' }, status: 'done', out: 'Completed edit' }], { tool: true }),
    ...turn('', [{ name: 'single_find_and_replace', args: { filepath: 'src/util.ts', old_string: 'a', new_string: 'b' }, status: 'canceled', out: 'Tool call canceled' }], { tool: true }),
    ...turn('', [{ name: 'create_new_file', args: { filepath: 'test/sum.test.ts', contents: 'LEAK-FILE-BODY' }, status: 'done', out: 'Created' }], { tool: true }),
    ...turn('', [{ name: 'multi_edit', args: { filepath: 'src/index.ts', edits: [{ old_string: 'x', new_string: 'y' }] }, status: 'errored', out: 'old_string not found' }], { tool: true }),
    ...turn('', [{ name: 'edit_existing_file', args: { filepath: 'src/waiting.ts', changes: '...' }, status: 'generated' }], { tool: false }),
    ...turn('Running the tests.', [{ name: 'run_terminal_command', args: { command: 'npm test' }, status: 'done', out: 'LEAK-TOOL-OUTPUT 1 failing', note: 'Command failed with exit code 1' }], { tool: true }),
    ...turn('', [{ name: 'run_terminal_command', args: { command: 'npm run lint' }, status: 'done', out: 'ok', note: 'Command completed' }], { tool: true }),
    ...turn('', [{ name: 'run_terminal_command', args: { command: 'sleep 600', waitForCompletion: false }, status: 'done', out: '', note: 'Command is running in the background...' }], { tool: true }),
    ...turn('', [{ name: 'run_terminal_command', args: { command: 'node ./missing.js' }, status: 'done', out: '', note: 'Command failed with: spawn ENOENT' }], { tool: true }),
    ...turn('', [{ name: 'run_terminal_command', args: { command: 'git push --force origin main' }, status: 'calling' }], { tool: false }),
    ...turn('', [{ name: 'run_terminal_command', args: { command: 'rm -rf dist' }, status: 'generated' }], { tool: false }),
    ...turn('', [{ name: 'run_terminal_command', args: { command: 'rm -rf build' }, status: 'canceled', out: 'Tool call canceled' }], { tool: true }),
    item({ role: 'thinking', content: 'LEAK-REASONING' }),
    assistant('The test still fails on the empty case. Should the README mention PORT too?'),
  ];
  return { sessionId: CONTINUE_IDE_ID, title: 'Handle undefined in sum', workspaceDirectory: pathToFileURL(root).href, history, mode: 'agent' };
}

/**
 * A session of the `cn` CLI in `root` (its `workspaceDirectory` the working directory; results only in
 * `toolCallStates`, no `tool` messages): an error with its exit code, normal results that do not say how the command
 * ended, edits by `Edit` and `Write`, a `Checklist` plan, an answered and an unanswered `AskQuestion`.
 */
export function continueCliSession(root: string): Json {
  n = 100;
  const f = (rel: string): string => path.join(root, ...rel.split('/'));
  const history: Json[] = [
    user('Port the config loader to the new schema.'),
    ...turn('', [{ name: 'Checklist', args: { checklist: '- [x] read the loader\n- [ ] port it\n- [ ] run the tests' }, status: 'done', out: 'Task list status:\n- [x] read the loader' }], { tool: false }),
    ...turn('', [{ name: 'Checklist', args: { checklist: '- [x] read the loader\n- [x] port it\n- [ ] run the tests' }, status: 'done', out: 'Task list status:' }], { tool: false }),
    ...turn('', [{ name: 'Edit', args: { file_path: f('src/config.ts'), old_string: 'a', new_string: 'b' }, status: 'done', out: `Successfully edited ${f('src/config.ts')}\nDiff:\nLEAK-FILE-BODY` }], { tool: false }),
    ...turn('', [{ name: 'Write', args: { filepath: 'src/schema.ts', content: 'LEAK-FILE-BODY' }, status: 'done', out: 'Wrote file' }], { tool: false }),
    ...turn('', [{ name: 'Edit', args: { file_path: 'src/broken.ts', old_string: 'q', new_string: 'r' }, status: 'errored', out: 'Error executing tool Edit: old_string not found' }], { tool: false }),
    ...turn('', [{ name: 'Bash', args: { command: 'npm test' }, status: 'errored', out: 'Error executing tool Bash: Error (exit code 2): LEAK-TOOL-OUTPUT stderr text' }], { tool: false }),
    ...turn('', [{ name: 'Bash', args: { command: 'git status --short' }, status: 'done', out: ' M src/config.ts' }], { tool: false }),
    ...turn('', [{ name: 'Bash', args: { command: 'rm -rf dist' }, status: 'canceled', out: 'Permission denied by user' }], { tool: false }),
    ...turn('', [{ name: 'AskQuestion', args: { question: 'Keep the old key names?', options: ['yes', 'no'] }, status: 'done', out: 'User selected option 1: "yes"' }], { tool: false }),
    ...turn('', [{ name: 'AskQuestion', args: { question: 'Which environment variable should hold the port?', options: [] }, status: 'calling' }], { tool: false }),
  ];
  return { sessionId: CONTINUE_CLI_ID, title: 'Port the config loader', workspaceDirectory: root, history };
}

export interface ContinueEntry {
  id: string;
  title?: string;
  /** Folder as Continue records it: a URI (the extensions) or a path (`cn`). */
  dir: string;
  created: number;
  /** The session file's body. */
  json: Json;
  /** Left out of sessions.json (the `cn` CLI resumes such files too). */
  unlisted?: boolean;
  /** The file's mtime. */
  updated?: number;
}

/** Lay out `<home>/sessions/<id>.json` and `sessions.json` the way `HistoryManager.save` does. */
export async function writeContinueSessions(home: string, entries: ContinueEntry[]): Promise<void> {
  const dir = path.join(home, 'sessions');
  await mkdir(dir, { recursive: true });
  const list: Json[] = [];
  for (const e of entries) {
    const file = path.join(dir, `${e.id}.json`);
    await writeFile(file, JSON.stringify(e.json, undefined, 2));
    if (e.updated !== undefined) await utimes(file, new Date(e.updated), new Date(e.updated));
    if (!e.unlisted) list.push({ sessionId: e.id, title: e.title ?? 'session', dateCreated: String(e.created), workspaceDirectory: e.dir, messageCount: 3 });
  }
  await writeFile(path.join(dir, 'sessions.json'), JSON.stringify(list, undefined, 2));
}
