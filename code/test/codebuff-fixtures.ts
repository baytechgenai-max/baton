import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written Codebuff chat transcripts, in the shape of `chat-messages.json` from CodebuffAI/freebuff at commit
 * 9d361ed (`cli/src/types/chat.ts`, `cli/src/utils/sdk-event-handlers.ts`, `cli/src/utils/message-block-helpers.ts`,
 * `cli/src/utils/codebuff-client.ts` `formatToolOutput`, `sdk/src/tools/` `change-file.ts`, `apply-patch.ts`,
 * `run-terminal-command.ts`, `cli/src/utils/bash-messages.ts`). Codebuff was not run to make them. Every `LEAK-*`
 * text is something a brief must never carry (reasoning, tool output, file contents, a sub-agent's words).
 */

/** A chat id as Codebuff names the folder: the ISO time with colons turned into dashes. */
export const CODEBUFF_ID = '2026-12-20T10-00-00.000Z';

export const CODEBUFF_START = Date.UTC(2026, 11, 20, 10, 0, 0);

type Rec = Record<string, unknown>;

/** A tool block as `handleToolCall` / `updateToolBlockWithOutput` leaves it in history. */
export const toolBlock = (toolCallId: string, toolName: string, input: Rec, output?: string, extra: Rec = {}): Rec => ({
  type: 'tool',
  toolCallId,
  toolName,
  input,
  ...(output !== undefined ? { output } : {}),
  ...extra,
});

const user = (id: string, content: string): Rec => ({ id, variant: 'user', content, timestamp: '10:00 AM' });
const ai = (id: string, blocks: Rec[], content = '', extra: Rec = {}): Rec => ({ id, variant: 'ai', content, blocks, timestamp: '10:00 AM', isComplete: true, ...extra });
const text = (content: string, reasoning = false): Rec => ({ type: 'text', content, ...(reasoning ? { textType: 'reasoning' } : {}) });
const ask = (toolCallId: string, question: string, answered: boolean): Rec => ({
  type: 'ask-user',
  toolCallId,
  questions: [{ question, options: [{ label: 'Yes' }, { label: 'No' }] }],
  ...(answered ? { answers: [{ questionIndex: 0, selectedOption: 'Yes' }] } : {}),
});

/**
 * The main chat, in `root`: two prompts (and a slash command, which is not one); a root write_todos list and a later
 * update (a sub-agent's list is its own); edits through write_file, str_replace and apply_patch (created, edited,
 * deleted), a failed edit, a refused-by-output edit and a propose_* call that writes nothing; commands in every result
 * shape the chat keeps; a sub-agent whose edit and command count and whose words, list and question do not; an answered
 * question, an open one and a question in the last message.
 */
export function codebuffStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  return [
    user('user-1', 'Make greet() trim GREETING, then run the tests.'),
    ai('ai-1', [
      text('LEAK-REASONING: look at greet.js first', true),
      toolBlock('c-todos-1', 'write_todos', { todos: [{ task: 'read greet.js', completed: true }, { task: 'trim GREETING', completed: false }, { task: 'run the tests', completed: false }] }, 'message: Todos written'),
      toolBlock('c-read-1', 'read_files', { filepaths: ['greet.js'] }, 'LEAK-FILE-BODY LEAK-TOOL-OUTPUT'),
      toolBlock('c-edit-1', 'str_replace', { path: 'greet.js', replacements: [{ oldString: 'LEAK-FILE-BODY', newString: 'process.env.GREETING.trim()' }] }, 'file: greet.js\nmessage: String replace applied successfully.'),
      // A new file: the message says it was created.
      toolBlock('c-write-1', 'write_file', { path: 'test/trim.test.js', content: 'LEAK-FILE-BODY\n' }, 'file: test/trim.test.js\nmessage: Created file successfully.'),
      // Failed (errorMessage text): nothing written.
      toolBlock('c-write-2', 'write_file', { path: 'README.md', content: 'x' }, 'Failed to write to file: file path caused an error or file could not be written'),
      // Failed through outputRaw (older builds kept the tool result array).
      toolBlock('c-edit-2', 'str_replace', { path: 'src/missing.js', replacements: [{ oldString: 'a', newString: 'b' }] }, '', { outputRaw: [{ type: 'json', value: { file: 'src/missing.js', errorMessage: 'Failed to apply patch.' } }] }),
      // Only proposes a change: writes nothing.
      toolBlock('c-prop-1', 'propose_str_replace', { path: 'docs.md', replacements: [{ oldString: 'a', newString: 'b' }] }, 'file: docs.md\nmessage: Proposed changes to docs.md'),
      // apply_patch: a new file, then a delete (action read from the result's YAML).
      toolBlock('c-patch-1', 'apply_patch', { operation: { type: 'create_file', path: 'new/patch.js', diff: '+LEAK-FILE-BODY\n' } }, 'message: Applied 1 patch operation.\napplied:\n  - file: new/patch.js\n    action: add'),
      toolBlock('c-patch-2', 'apply_patch', { operation: { type: 'delete_file', path: 'old/old.js' } }, 'message: Applied 1 patch operation.\napplied:\n  - file: old/old.js\n    action: delete'),
      // Failed: nothing changed.
      toolBlock('c-patch-3', 'apply_patch', { operation: { type: 'update_file', path: 'src/x.js', diff: '@@\n-a\n+b\n' } }, 'Failed to apply patch to src/x.js. Tried strategies: default.'),
      // A sub-agent: its edit and command count; its list, question and words do not.
      {
        type: 'agent',
        agentId: 'c-spawn-1-0',
        agentName: 'Editor',
        agentType: 'editor-implementor',
        content: 'LEAK-SIDECHAIN',
        status: 'complete',
        blocks: [
          toolBlock('c-sub-todos', 'write_todos', { todos: [{ task: 'LEAK-SIDECHAIN todo', completed: false }] }, 'message: Todos written'),
          toolBlock('c-sub-ask', 'ask_user', { questions: [{ question: 'LEAK-SIDECHAIN question?' }] }, '{"answers":[],"skipped":true}'),
          toolBlock('c-sub-edit', 'str_replace', { path: j('lib', 'util.js'), replacements: [{ oldString: 'var', newString: 'const' }] }, 'file: lib/util.js\nmessage: String replace applied successfully.'),
          toolBlock('c-sub-run', 'run_terminal_command', { command: 'npm run lint' }, 'lint ok\nLEAK-TOOL-OUTPUT'),
        ],
      },
      toolBlock('c-run-1', 'run_terminal_command', { command: 'node test.js' }, 'LEAK-TOOL-OUTPUT ok\n'),
      toolBlock('c-ask-1', 'ask_user', { questions: [{ question: 'Which file holds the default greeting?' }] }),
    ].map((b) => (b.type === 'tool' && b.toolCallId === 'c-ask-1' ? ask('c-ask-1', 'Which file holds the default greeting?', true) : b))),
    // A slash command is the person driving the CLI, not a prompt.
    user('user-slash', '/compact'),
    user('user-2', 'Also keep the old behaviour behind a flag.'),
    ai('ai-2', [
      // A command whose result had an exit code and an output: the chat keeps only stdout+stderr, so the outcome is not recorded.
      toolBlock('c-run-2', 'run_terminal_command', { command: 'npm run build' }, 'built\nLEAK-TOOL-OUTPUT'),
      // No output: the YAML keeps the exit code (0: passed, not listed).
      toolBlock('c-run-3', 'run_terminal_command', { command: 'npm run noop' }, 'command: npm run noop\nstdout: ""\nexitCode: 0'),
      // No output, exit 1: failed.
      toolBlock('c-run-4', 'run_terminal_command', { command: 'GREETING=" hi " node test.js' }, 'command: GREETING=" hi " node test.js\nstdout: ""\nexitCode: 1'),
      // The person's own terminal run (`!` command): the output is the JSON tool result array, exit code kept.
      toolBlock(
        'c-run-5',
        'run_terminal_command',
        { command: 'git status' },
        JSON.stringify([{ type: 'json', value: { command: 'git status', startingCwd: root, stdout: ' M greet.js\n', stderr: null, exitCode: 1 } }]),
      ),
      // Killed by its timeout: failed, no exit code.
      toolBlock('c-run-6', 'run_terminal_command', { command: 'sleep 999' }, 'command: sleep 999\nstdout: ""\nmessage: "Command timed out after 30 seconds. For long-running work, run it with process_type BACKGROUND, redirecting its output to a log, then read the log."'),
      // A background run: its end is not in the chat.
      toolBlock('c-run-7', 'run_terminal_command', { command: 'npm run e2e' }, 'command: npm run e2e\nprocessId: 4242\nbackgroundProcessStatus: running\nstdoutPath: /tmp/e2e.out'),
      // Aborted by the person.
      toolBlock('c-run-8', 'run_terminal_command', { command: 'node slow.js' }, 'command: node slow.js\nstdout: ""\nmessage: "Command interrupted: the run was aborted by the user and the process was killed before it completed."'),
      // Older build: outputRaw kept the exit code.
      toolBlock('c-run-9', 'run_terminal_command', { command: 'npm run legacy' }, '', { outputRaw: [{ type: 'json', value: { command: 'npm run legacy', stdout: 'LEAK-TOOL-OUTPUT', exitCode: 2 } }] }),
      // The command could not be started (errorMessage).
      toolBlock('c-run-10', 'run_terminal_command', { command: 'npm run spawnerr' }, '', { outputRaw: [{ type: 'json', value: { command: 'npm run spawnerr', startingCwd: root, errorMessage: 'spawn bash ENOENT' } }] }),
      // Still running when the chat stopped: no result at all.
      toolBlock('c-run-11', 'run_terminal_command', { command: 'npm run never' }),
      // The list again, now with the edit done.
      toolBlock('c-todos-2', 'write_todos', { todos: [{ task: 'read greet.js', completed: true }, { task: 'trim GREETING', completed: true }, { task: 'run the tests', completed: false }] }, 'message: Todos written'),
      text('LEAK-AGENT-CHATTER: the build is done.'),
    ]),
    { id: 'err-1', variant: 'error', content: 'LEAK-REMINDER transient error', timestamp: '10:05 AM' },
    user('user-3', 'Go on, ask me what you need.'),
    ai('ai-3', [
      text('LEAK-REASONING: ask first', true),
      ask('c-ask-2', 'Do we keep the flag on by default?', false),
      text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?'),
    ]),
  ];
}

/** A chat whose reason for finding it is its run-state.json cwd (a folder inside the checkout with the same basename). */
export function codebuffShortStory(): Rec[] {
  return [user('u1', 'Add a --port flag.'), ai('a1', [text('Done?')])];
}

/** Write a chat at `<store>/projects/<basename of root>/chats/<id>/chat-messages.json`; returns that file's path. */
export async function writeCodebuffChat(store: string, root: string, id: string, messages: Rec[], opts: { cwd?: string } = {}): Promise<string> {
  const dir = path.join(store, 'projects', path.basename(root), 'chats', id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'chat-messages.json');
  await writeFile(file, JSON.stringify(messages));
  if (opts.cwd) {
    await writeFile(path.join(dir, 'run-state.json'), JSON.stringify({ sessionState: { fileContext: { projectRoot: opts.cwd, cwd: opts.cwd } }, output: { type: 'message' }, traceSessionId: 'trace' }));
  }
  return file;
}
