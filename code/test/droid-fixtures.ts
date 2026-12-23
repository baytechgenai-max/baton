import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * A Factory Droid CLI session in the shape its binary (`@factory/cli` 1.40.0, `@factory/cli-darwin-arm64`) and SDK
 * (`@factory/droid-sdk` 0.12.0, `FactoryDroidMessageSchema`, `SessionTodoItem`) write: a JSONL transcript whose first
 * line is the `session_start` summary and whose other lines are `message` records with Anthropic-shaped blocks. Every
 * string a brief must never show is marked LEAK-*.
 */

export const DROID_ID = 'a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
export const DROID_SECOND_ID = 'b2c3d4e5-6f7a-4b8c-9d0e-1f2a3b4c5d6e';

export const jsonl = (entries: unknown[]): string => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;

/** The folder name a test files a session under (Droid sanitises the working folder; the reader matches the summary's cwd). */
export const droidFolder = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

export function droidStory(cwd: string, id = DROID_ID, outside = '/elsewhere/notes.txt'): Record<string, unknown>[] {
  let t = Date.parse('2026-12-21T10:00:00.000Z');
  const base = { id: '', createdAt: 0, updatedAt: 0 };
  const msg = (role: string, content: unknown[], extra: Record<string, unknown> = {}) => {
    t += 1000;
    return { type: 'message', message: { ...base, id: `m${t}`, role, content, createdAt: t, updatedAt: t, ...extra } };
  };
  const use = (toolId: string, name: string, input: unknown) => ({ type: 'tool_use', id: toolId, name, input });
  const result = (toolId: string, isError: boolean, content: unknown) => ({ type: 'tool_result', toolUseId: toolId, content, isError });
  const file = (rel: string) => path.join(cwd, rel);
  return [
    { type: 'session_start', sessionId: id, cwd, title: 'Add a --port flag', isSessionTitleManuallySet: false, callingSessionId: 'LEAK-SIDECHAIN' },
    // Context the CLI injected (llm_only): not the person's prompt.
    msg('user', [{ type: 'text', text: 'LEAK-REMINDER context the CLI injected' }], { visibility: 'llm_only' }),
    msg('user', [{ type: 'text', text: 'Add a --port flag to the server, default 8080, and make the tests pass.\n<system-reminder>LEAK-REMINDER</system-reminder>' }]),
    msg('assistant', [
      { type: 'thinking', thinking: 'LEAK-REASONING', signature: 'x' },
      { type: 'text', text: 'LEAK-AGENT-CHATTER: I will start with the parser.' },
      use('t1', 'TodoWrite', {
        todos: [
          { id: '1', content: 'Parse --port in the CLI', status: 'completed', priority: 'high' },
          { id: '2', content: 'Update the server tests', status: 'in_progress', priority: 'medium' },
          { id: '3', content: 'Document the flag in the README', status: 'pending', priority: 'low' },
        ],
      }),
    ]),
    msg('user', [result('t1', false, 'Todo list updated')]),
    msg('assistant', [use('t2', 'Edit', { file_path: file('src/server.js'), old_str: 'LEAK-FILE-BODY', new_str: 'LEAK-FILE-BODY 2' })]),
    // A result whose content is text parts (the SDK's block list form), with the snake_case tool_use_id spelling.
    msg('user', [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'LEAK-TOOL-OUTPUT' }] }]),
    msg('assistant', [use('t3', 'Create', { file_path: file('src/port.js'), content: 'LEAK-FILE-BODY' })]),
    msg('user', [result('t3', false, 'Created src/port.js')]),
    msg('assistant', [use('t4', 'Edit', { file_path: file('src/missing.js'), old_str: 'a', new_str: 'b' })]),
    msg('user', [result('t4', true, 'Error: File does not exist.')]),
    msg('assistant', [use('t5', 'Create', { file_path: outside, content: 'LEAK-FILE-BODY' })]),
    msg('user', [result('t5', false, 'Created')]),
    msg('assistant', [use('t6', 'Execute', { command: 'npm test', description: 'run the tests', timeout: 60 })]),
    msg('user', [result('t6', true, 'fail\n\nError: Exit code 1')]),
    msg('assistant', [use('t7', 'Execute', { command: 'npm run lint', description: 'lint the code' })]),
    msg('user', [result('t7', false, 'LEAK-TOOL-OUTPUT')]),
    // A background run: how it ended is not in the transcript.
    msg('assistant', [use('t8', 'Execute', { command: 'npm run watch', description: 'watch the build', background: true })]),
    msg('user', [result('t8', false, 'Started in background (pid 4242)')]),
    // A foreground run whose result never came: the session went on.
    msg('assistant', [use('t9', 'Execute', { command: 'npm run build', description: 'build the project' })]),
    msg('assistant', [
      use('t10', 'ApplyPatch', {
        patch: '*** Begin Patch\n*** Add File: src/patch.js\n+export const x = 1;\n*** Update File: src/server.js\n@@\n-a\n+b\n*** Delete File: src/old.js\n*** End Patch',
      }),
    ]),
    msg('user', [result('t10', false, 'Done')]),
    msg('assistant', [use('t11', 'MultiEdit', { file_path: file('src/multi.js'), edits: [{ old_str: 'a', new_str: 'b' }] })]),
    msg('user', [result('t11', false, 'Edited')]),
    msg('assistant', [use('t12', 'Grep', { pattern: 'port', path: file('src') })]),
    msg('user', [result('t12', false, 'src/server.js:12')]),
    msg('assistant', [use('t13', 'AskUser', { questions: [{ question: 'Use yargs or parseArgs?', topic: 'Parser', options: ['yargs', 'parseArgs'] }] })]),
    msg('user', [result('t13', false, "Queued. The user's answers will arrive later as a user message naming this AskUser call; keep working.")]),
    msg('assistant', [use('t14', 'AskUser', { questions: [{ question: 'Which port range is allowed here?', topic: 'Range', options: [] }] })]),
    msg('user', [result('t14', false, "Queued. The user's answers will arrive later as a user message naming this AskUser call; keep working.")]),
    // The UI's message carrying the person's answer to t13: closes that question, and is not something they typed.
    msg('user', [{ type: 'text', text: 'Answered queued questions (AskUser call t13):\n1. parseArgs' }]),
    // A hook run logged as a message: not the conversation (its tool_use is not a call).
    msg('user', [use('h1', 'Edit', { file_path: file('src/LEAK-HOOK.js'), old_str: 'a', new_str: 'b' })], { hookEventName: 'PreToolUse' }),
    // Shown to the person, never typed by them; and a system notice.
    msg('user', [{ type: 'text', text: 'LEAK-REMINDER shown to the person' }], { visibility: 'user_only' }),
    msg('user', [{ type: 'text', text: 'LEAK-REMINDER system notice' }], { systemNotice: true }),
    // Metadata records: skipped.
    { type: 'message_reaction', messageId: 'm1', reaction: 'thumbs_up' },
    { type: 'agent_turn_outcome', reason: 'completed' },
    { type: 'compaction_state', summary: 'LEAK-REMINDER' },
    // The person's second prompt.
    msg('user', [{ type: 'text', text: 'Also keep the old behaviour behind a flag.' }]),
    msg('assistant', [use('t15', 'Execute', { command: 'npm run typecheck', description: 'type check' })]),
    msg('user', [result('t15', false, 'ok')]),
    msg('assistant', [use('t16', 'mcp__github__search_issues', { query: 'LEAK-REMINDER' })]),
    msg('user', [result('t16', false, 'LEAK-TOOL-OUTPUT')]),
    msg('assistant', [{ type: 'text', text: 'Should the port flag also work for --host?' }]),
  ];
}

/** Write a Factory Droid CLI session where the CLI files it: `<home>/sessions/<project-dir>/<id>.jsonl` (or flat with `flat`). */
export async function writeDroidSession(home: string, cwd: string, id: string, entries: Record<string, unknown>[], flat = false): Promise<string> {
  const dir = path.join(home, 'sessions', ...(flat ? [] : [droidFolder(cwd)]));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, jsonl(entries));
  // Droid's own session settings beside the transcript (model, token usage); Baton never reads it.
  await writeFile(path.join(dir, `${id}.settings.json`), JSON.stringify({ model: 'claude-sonnet-4-5', tokenUsage: { inputTokens: 1 }, secret: 'LEAK-STATE' }));
  return file;
}
