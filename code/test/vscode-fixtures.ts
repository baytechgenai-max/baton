import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Synthetic chat sessions of Copilot Chat in VS Code for the brief tests, written by hand in the shapes VS Code's
 * public source defines (github.com/microsoft/vscode tag 1.151.1: chatModel.ts, chatService.ts,
 * chatSessionOperationLog.ts, objectMutationLog.ts, chatSessionStore.ts; see src/vscode-session.ts). No real chat
 * was captured and VS Code did not run. Strings marked LEAK must never reach a brief.
 */

export const VSCODE_SESSION_ID = '7c1d4e2a-9b3f-4a60-8d15-2f6e0a9b4c71';
/** 2026-12-20T10:00:00Z, the fixture's clock. */
export const VSCODE_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);

type Json = Record<string, unknown>;

/** A URI as VS Code serializes it (`UriComponents` with the cached `fsPath` and `external`). */
export function uri(file: string): Json {
  const posix = file.replace(/\\/g, '/');
  return { $mid: 1, fsPath: file, external: pathToFileURL(file).href, path: posix.startsWith('/') ? posix : `/${posix}`, scheme: 'file' };
}

const md = (value: string): Json => ({ value });
const edit = (text: string): Json => ({ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text });

let call = 0;
/** A serialized tool invocation. */
function tool(toolId: string, extra: Json = {}): Json {
  call++;
  return {
    kind: 'toolInvocationSerialized',
    toolId,
    toolCallId: `call_${call}`,
    isConfirmed: { type: 1 },
    isComplete: true,
    source: { type: 'internal', label: 'Built-In' },
    invocationMessage: md('LEAK-TOOL-OUTPUT working'),
    pastTenseMessage: md('LEAK-TOOL-OUTPUT done'),
    originMessage: undefined,
    presentation: undefined,
    ...extra,
  };
}

/** The terminal tool: `exit` undefined = no exit code recorded. */
const term = (command: string, exit?: number, extra: Json = {}, data: Json = {}): Json =>
  tool('run_in_terminal', {
    toolSpecificData: { kind: 'terminal', commandLine: { original: command }, language: 'sh', terminalCommandOutput: { text: 'LEAK-TOOL-OUTPUT' }, ...(exit === undefined ? {} : { terminalCommandState: { exitCode: exit, timestamp: VSCODE_BASE, duration: 900 } }), ...data },
    summary: { kind: 'command' },
    ...extra,
  });

const todo = (items: [string, string][]): Json =>
  tool('manage_todo_list', { toolSpecificData: { kind: 'todoList', todoList: items.map(([title, status], i) => ({ id: String(i + 1), title, status })) }, summary: { kind: 'unknown' } });

function request(id: string, n: number, prompt: string, response: Json[], extra: Json = {}): Json {
  return {
    requestId: id,
    timestamp: VSCODE_BASE + n * 60_000,
    message: { text: prompt, parts: [{ range: { start: 0, endExclusive: prompt.length }, text: prompt, kind: 'text' }] },
    variableData: { variables: [] },
    response,
    responseId: `response_${id}`,
    responseTimestamp: VSCODE_BASE + n * 60_000 + 30_000,
    modelState: { value: 1, completedAt: VSCODE_BASE + n * 60_000 + 30_000 },
    modelId: 'copilot/gpt-5',
    modeInfo: { kind: 'agent', isBuiltin: true, modeId: 'agent' },
    ...extra,
  };
}

/**
 * The chat of the story, in the workspace folder `root`: an agent turn with the to-do tool (twice: the last list is
 * the plan), file edits as edit parts, a file the create tool made, edits that were not (an empty group, a failed
 * tool), every way a terminal command ends, deleted and renamed files; a turn the person went back past; one VS
 * Code started itself; and a last turn that asks a question in words and in a carousel nobody answered.
 */
export function vscodeChat(root: string): Json {
  const f = (rel: string): string => path.join(root, ...rel.split('/'));
  const created = f('test/config.test.js');
  const requests = [
    request('request_a', 1, 'make the port configurable from PORT, then add a test', [
      { kind: 'thinking', value: 'LEAK-REASONING' },
      md('I will start with the config. '),
      todo([['Read the config', 'in-progress'], ['Make the port configurable', 'not-started'], ['Add a test', 'not-started']]),
      tool('copilot_readFile', { summary: { kind: 'read', resources: [{ uri: uri(f('src/config.js')) }] } }),
      { kind: 'textEditGroup', uri: uri(f('src/config.js')), edits: [[edit('LEAK-FILE-BODY')]], done: true },
      { kind: 'textEditGroup', uri: uri(f('src/noop.js')), edits: [[]], done: true },
      tool('copilot_createFile', { pastTenseMessage: { value: `Created [](${pathToFileURL(created).href})`, uris: { [pathToFileURL(created).href]: uri(created) } } }),
      { kind: 'textEditGroup', uri: uri(created), edits: [[edit('LEAK-FILE-BODY')]], done: true },
      // The model wrote `npm tset`; the person fixed it before it ran.
      term('npm tset', 1, {}, { commandLine: { original: 'npm tset', userEdited: 'npm test' } }),
      term('node scripts/lint.js', 0),
      term('git push --force origin main'),
      term('sleep 600', -1),
      term('rm -rf build', undefined, { isConfirmed: { type: 0 } }),
      term('npm run build', undefined, { summary: { kind: 'incomplete' } }),
      term('echo done > notes.txt', 0),
      todo([['Read the config', 'completed'], ['Make the port configurable', 'completed'], ['Add a test', 'in-progress']]),
      { kind: 'externalEdit', uri: uri(f('src/old.js')), editKind: 'delete' },
      { kind: 'externalEdit', uri: uri(f('src/b.js')), editKind: 'rename', originalUri: uri(f('src/a.js')) },
      { kind: 'workspaceEdit', edits: [{ oldResource: uri(f('src/gone.js')) }] },
      // A tool that failed: its edit did not happen.
      tool('copilot_replaceString', { resultError: 'The string was not found', summary: { kind: 'edit', resources: [{ uri: uri(f('README.md')) }] } }),
      { kind: 'questionCarousel', questions: [{ id: 'q1', type: 'text', title: 'LEAK-ANSWERED question?' }], allowSkip: true, isUsed: true, data: { q1: { value: 'yes' } } },
      md('Tests pass except one.'),
    ]),
    request('request_b', 2, 'LEAK-PERSON undone request', [{ kind: 'textEditGroup', uri: uri(f('src/undone.js')), edits: [[edit('x')]], done: true }], { shouldBeRemovedOnSend: { requestId: 'request_b' } }),
    request('request_c', 3, 'LEAK-PERSON system request', [md('LEAK-AGENT-CHATTER ok.')], { isSystemInitiated: true }),
    request('request_d', 4, 'also document PORT in the README', [
      { kind: 'thinking', value: 'LEAK-REASONING' },
      md('Should the README mention PORT too? '),
      { kind: 'questionCarousel', questions: [{ id: 'q2', type: 'text', title: 'Which port should the tests use?' }], allowSkip: true, isUsed: false },
    ]),
  ];
  return { version: 3, creationDate: VSCODE_BASE, customTitle: 'Configurable port', initialLocation: 'panel', responderUsername: 'GitHub Copilot', sessionId: VSCODE_SESSION_ID, requests };
}

/**
 * The chat as VS Code's append-only log writes it (objectMutationLog.ts): the object without its requests, then each
 * request pushed with an empty response that fills in later (a part pushed, replaced by the next push through `i`,
 * `modelState` set, a field deleted), and the title set last.
 */
export function chatLog(data: Json): string {
  const lines: Json[] = [];
  const requests = (data.requests as Json[]).slice();
  lines.push({ kind: 0, v: { ...data, requests: [] } });
  requests.forEach((req, i) => {
    const response = (req.response as Json[]).slice();
    const { modelState, ...rest } = req;
    lines.push({ kind: 2, k: ['requests'], v: [{ ...rest, response: [], isCanceled: false }] });
    const split = Math.ceil(response.length / 2);
    // The first chunk ends in a stand-in the second push cuts away (`i`) and replaces, as a part that changes while it streams.
    lines.push({ kind: 2, k: ['requests', i, 'response'], v: [...response.slice(0, split), md('LEAK-STREAMING-STAND-IN')] });
    lines.push({ kind: 2, k: ['requests', i, 'response'], i: split, v: response.slice(split) });
    if (modelState !== undefined) lines.push({ kind: 1, k: ['requests', i, 'modelState'], v: modelState });
    lines.push({ kind: 3, k: ['requests', i, 'isCanceled'] });
  });
  lines.push({ kind: 1, k: ['customTitle'], v: data.customTitle });
  return `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
}

export interface WrittenChat {
  /** The chat file. */
  file: string;
  /** The workspace's folder in the editor's workspaceStorage. */
  space: string;
}

/**
 * Writes a chat where VS Code keeps it: `<userDir>/User/workspaceStorage/<hash>/chatSessions/<id>.<ext>`, with the
 * `workspace.json` that names the folder (`folder`, or any other JSON for a multi-root or remote workspace).
 */
export async function writeVscodeChat(userDir: string, hash: string, meta: Json | undefined, id: string, ext: 'json' | 'jsonl', text: string, mtime?: number): Promise<WrittenChat> {
  const space = path.join(userDir, 'User', 'workspaceStorage', hash);
  await mkdir(path.join(space, 'chatSessions'), { recursive: true });
  if (meta) await writeFile(path.join(space, 'workspace.json'), JSON.stringify(meta, undefined, 2));
  const file = path.join(space, 'chatSessions', `${id}.${ext}`);
  await writeFile(file, text);
  if (mtime !== undefined) await utimes(file, mtime / 1000, mtime / 1000);
  return { file, space };
}

/** The `workspace.json` of a folder opened in the editor. */
export const folderMeta = (root: string): Json => ({ folder: pathToFileURL(root).href });
