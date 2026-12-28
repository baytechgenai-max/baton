import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Chat sessions of GitHub Copilot Chat in VS Code (agent mode, ask and edit mode) for a handoff brief, read from
 * the editor's own per-workspace chat store. The same files hold the chats of VS Code's other chat agents; this
 * reads what the Copilot agent and VS Code's built-in tools record.
 *
 * Written for Baton from the public source alone (Vibe Atlas's recap has a reader of its own for the same files; none of
 * its code is used here). VS Code does not document the format; this follows its public source, github.com/microsoft/vscode at tag `1.151.1` (commit
 * 5333c1d, the newest release when this was written) and github.com/microsoft/vscode-copilot-chat at tag
 * `v0.43.0`. VS Code was not installed or run and no session was captured; the tests use files built from the
 * shapes below:
 *
 * - Where: `src/vs/platform/environment/node/userDataPath.ts` (`getDefaultUserDataPath`): the user data folder is
 *   `<app data>/<product name>`, app data being `~/Library/Application Support` (macOS), `$XDG_CONFIG_HOME` or
 *   `~/.config` (Linux), `%APPDATA%` (Windows). The product names are `Code` and `Code - Insiders` (Microsoft's
 *   builds, per the VS Code documentation), `VSCodium` and `VSCodium - Insiders` (`nameShort` in the VSCodium
 *   repository's `prepare_vscode.sh`) and `Code - OSS` (`product.json` of the source tree).
 *   `src/vs/platform/environment/common/environmentService.ts`: `workspaceStorageHome` is `<user data>/User/
 *   workspaceStorage`. `src/vs/platform/storage/electron-main/storageMain.ts` (`ensureWorkspaceStorageFolderMeta`):
 *   each workspace has a folder `<hash>/` holding `state.vscdb` and `workspace.json`, which is `{ "folder": "<uri>" }`
 *   (a folder opened) or `{ "workspace": "<uri of the .code-workspace file>" }` (a multi-root workspace).
 *   `src/vs/workbench/contrib/chat/common/model/chatSessionStore.ts` (`getStorageLocation`): the chats of a
 *   workspace are `<hash>/chatSessions/<session id>.jsonl` (an append-only log, VS Code 1.109 and later) or
 *   `<session id>.json` (the plain JSON before that; a chat may have both, the log is newer). A window with no
 *   folder keeps its chats in `globalStorage/emptyWindowChatSessions/` (not found from a folder; a path given to
 *   `--from-session` reads them). Sessions of VS Code releases from before the `chatSessions` folder live in the
 *   workspace's `state.vscdb` (`migrateDataIfNeeded`): not read.
 * - The log: `src/vs/workbench/contrib/chat/common/model/objectMutationLog.ts`. One JSON entry per line:
 *   `{"kind":0,"v":<whole object>}` first, then `{"kind":1,"k":[path],"v":x}` (set), `{"kind":2,"k":[path],"v":[...],
 *   "i":n}` (push to an array; with `i`, the array is cut to length `i` first) and `{"kind":3,"k":[path]}` (delete).
 *   Replaying them gives the same object the `.json` file holds. A line that does not parse ends the replay (a log
 *   cut short by a crash still gives what was written before).
 * - The object, `ISerializableChatData3` (`chatModel.ts`; schema in `chatSessionOperationLog.ts`): `{ version: 3,
 *   creationDate, customTitle?, sessionId, requests: [...] }`. A request (`ISerializableChatRequestData`):
 *   `{ requestId, timestamp, message: { text, parts }, response: [<parts>], responseTimestamp?, modelState?,
 *   isSystemInitiated?, shouldBeRemovedOnSend? }`. A response part is a markdown string object `{ value }` (what the
 *   agent said), or has a `kind`: `thinking`, `toolInvocationSerialized`, `textEditGroup { uri, edits: [[TextEdit]] }`,
 *   `notebookEditGroup`, `externalEdit { uri, editKind: create | delete | rename | edit }`, `workspaceEdit { edits:
 *   [{ oldResource, newResource }] }`, `questionCarousel { questions: [{ title }], isUsed }`... (`chatService.ts`).
 *   URIs are `UriComponents` (`{ scheme, path, fsPath?, external? }`).
 * - Tools (`toolInvocationSerialized`: `toolId`, `isConfirmed`, `resultError`, `summary`, `toolSpecificData`,
 *   `pastTenseMessage`). The model's input to a tool is NOT kept, only what the tool put in `toolSpecificData`:
 *   `{ kind: "todoList", todoList: [{ id, title, status: not-started | in-progress | completed }] }` for the
 *   to-do tool (`manage_todo_list`, `chat/common/tools/builtinTools/manageTodoListTool.ts`; each call carries the
 *   whole list, so the last one is the plan), and `{ kind: "terminal", commandLine: { original, toolEdited?,
 *   userEdited? }, terminalCommandState?: { exitCode?, duration? } }` for the terminal tool (`run_in_terminal`,
 *   `terminalContrib/chatAgentTools/browser/tools/runInTerminalTool.ts`: it runs `userEdited ?? toolEdited ??
 *   original`, records `exitCode` when the command ended with one, and records `-1` when the run was cancelled).
 *   `isConfirmed` is `{ type: 0 | 5 }` (denied, skipped) or `false` when the person refused: the tool never ran.
 *   Edits to files reach the record as `textEditGroup` parts (the Copilot extension's edit tools, `copilot_replaceString`,
 *   `copilot_applyPatch`, `copilot_insertEdit`..., stream their edits to the chat); a file the extension created
 *   (`copilot_createFile`, vscode-copilot-chat `src/extension/tools/node/createFileTool.tsx`) is named in the
 *   tool's `pastTenseMessage` (`Created [](file:///...)`).
 *
 * What the record does not have: the output of a command (only a command's exit code, and not always), the
 * arguments the model gave a tool, whether the person kept or undid an edit afterwards in the editor (only the
 * edits that were offered), and the chats of VS Code's older releases or of a remote window (the chat store of a
 * `vscode-remote://` workspace is not on this machine's disk under a folder name). Outputs, file contents and the
 * model's reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---------------------------------------------------------------------------------------------
// The log

/** A path element a log entry may step through or write: never a prototype's own name. */
function logKey(k: unknown): k is string | number {
  return typeof k === 'number' ? Number.isInteger(k) && k >= 0 : typeof k === 'string' && k !== '' && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
}

/** Whether `k` names an element of an array (a non-negative integer, as a number or as digits). */
function arrayIndex(k: string | number): boolean {
  return typeof k === 'number' ? Number.isInteger(k) && k >= 0 : /^(?:0|[1-9][0-9]*)$/.test(k);
}

/**
 * Replays a chat log (`.jsonl`) into the object it describes (see the top of this file). Throws when there is no
 * first entry; stops at a line that is not JSON or does not fit the state so far. A log comes from disk as it is:
 * an entry whose path names `__proto__`, `constructor` or `prototype`, or steps into a key the object does not
 * own, is skipped, so replaying can never reach `Object.prototype` or another object it did not create; a push's
 * cut (`i`) only shortens a list, never stretches it to a huge sparse length.
 */
export function replayChatLog(text: string): Record<string, unknown> {
  let state: unknown;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let entry: Record<string, unknown>;
    try {
      entry = obj(JSON.parse(line));
    } catch {
      break;
    }
    const kind = entry.kind;
    const key = Array.isArray(entry.k) ? (entry.k as unknown[]) : [];
    if (kind === 0) {
      state = entry.v;
      continue;
    }
    if (state === undefined) throw new Error('a VS Code chat log has no first entry');
    try {
      // The container the last path element is in: an own property at every step, never a prototype name.
      let at: unknown = state;
      let fits = true;
      for (let i = 0; i < key.length - 1; i++) {
        const step = key[i];
        if (!logKey(step) || at === null || typeof at !== 'object' || !Object.prototype.hasOwnProperty.call(at, step)) {
          fits = false;
          break;
        }
        at = (at as Record<string | number, unknown>)[step];
      }
      if (!fits) continue;
      if (at === null || typeof at !== 'object') continue;
      const last = key[key.length - 1];
      if (last === undefined) continue;
      if (!logKey(last)) continue;
      if (Array.isArray(at) && !arrayIndex(last)) continue;
      if (kind === 1 || kind === 3) {
        (at as Record<string | number, unknown>)[last] = kind === 1 ? entry.v : undefined;
      } else if (kind === 2) {
        const list = (Array.isArray((at as Record<string | number, unknown>)[last]) ? (at as Record<string | number, unknown>)[last] : []) as unknown[];
        if (typeof entry.i === 'number' && Number.isInteger(entry.i) && entry.i >= 0 && entry.i <= list.length) list.length = entry.i;
        if (Array.isArray(entry.v)) list.push(...entry.v);
        (at as Record<string | number, unknown>)[last] = list;
      }
    } catch {
      break;
    }
  }
  if (state === undefined) throw new Error('a VS Code chat log is empty');
  return obj(state);
}

/** A chat file's object: the replayed log of a `.jsonl` file (or any file whose first line is an `Initial` entry), else the JSON of an older `.json` one. */
export function parseChatFile(text: string): Record<string, unknown> {
  const nl = text.indexOf('\n');
  const first = (nl === -1 ? text : text.slice(0, nl)).trim();
  // A log entry has a numeric "kind"; a chat object has none (its parts do, one level down).
  let entry: Record<string, unknown> | undefined;
  try {
    entry = obj(JSON.parse(first));
  } catch {
    // the first line is not JSON on its own: the whole file is tried below
  }
  if (entry && typeof entry.kind === 'number') return replayChatLog(text);
  try {
    return obj(JSON.parse(text));
  } catch {
    throw new Error('a VS Code chat session file is neither a chat log nor JSON');
  }
}

// ---------------------------------------------------------------------------------------------
// Reading one chat

/** A path from `UriComponents` (a file, or a notebook cell of one); undefined for any other kind of resource (a remote folder, `untitled:`, `git:`). */
export function uriFile(u: unknown): string | undefined {
  if (typeof u === 'string') {
    if (!/^(file|vscode-notebook-cell):/i.test(u)) return undefined;
    try {
      // A notebook cell's URI is its notebook's with another scheme (and the cell in the fragment).
      const url = new URL(u.replace(/^vscode-notebook-cell:/i, 'file:'));
      url.hash = '';
      return path.resolve(fileURLToPath(url));
    } catch {
      return undefined;
    }
  }
  const o = obj(u);
  const scheme = str(o.scheme) ?? 'file';
  if (scheme !== 'file' && scheme !== 'vscode-notebook-cell') return undefined;
  const fsPath = str(o.fsPath);
  if (fsPath && path.isAbsolute(fsPath)) return path.resolve(fsPath);
  const p = str(o.path);
  if (!p) return undefined;
  try {
    const authority = str(o.authority) ?? '';
    return path.resolve(fileURLToPath(`file://${authority}${p.split('/').map(encodeURIComponent).join('/')}`));
  } catch {
    return undefined;
  }
}

/** The text of an `IMarkdownString` (`{ value }`) or a plain string. */
const markdown = (v: unknown): string => (typeof v === 'string' ? v : (str(obj(v).value) ?? ''));

/** The file URIs a message links to (`[](file:///...)`), from its `uris` table and its markdown. */
function linkedFiles(message: unknown): string[] {
  const out = new Set<string>();
  const o = obj(message);
  for (const u of Object.values(obj(o.uris))) {
    const f = uriFile(u);
    if (f) out.add(f);
  }
  for (const m of markdown(message).matchAll(/\]\((file:\/\/[^)\s]*)\)/g)) {
    const f = uriFile(m[1]);
    if (f) out.add(f);
  }
  return [...out];
}

/** The file tools that create a file (their result is a new file, whatever the edit parts say). */
const CREATES = new Set(['copilot_createFile', 'create_file']);

const DID_NOT_RUN = new Set(['denied', 'skipped', 'blockedByHook']);

/** One chat (and, for a second one in the same record, its files and commands only): {@link chat}, then {@link finish}. */
export class VscodeChat {
  readonly rec: SessionRecord;
  private lastText = '';
  private asks: string[] = [];

  /** @param roots - the folders of the workspace the chat was opened in; the first is the record's `cwd` */
  constructor(roots: readonly string[]) {
    this.rec = emptyRecord('vscode');
    this.rec.cwd = roots[0] ? path.resolve(roots[0]) : undefined;
  }

  /** Reads a chat's object (see the top of this file). */
  chat(data: Record<string, unknown>): void {
    this.rec.id = str(data.sessionId) ?? this.rec.id;
    span(this.rec, typeof data.creationDate === 'number' ? data.creationDate : undefined);
    const requests = arr(data.requests).map(obj);
    requests.forEach((req, index) => this.request(req, index === requests.length - 1));
  }

  private request(req: Record<string, unknown>, last: boolean): void {
    // A request the person went back past (it is hidden and will be removed when they send the next one).
    if (req.shouldBeRemovedOnSend) return;
    span(this.rec, typeof req.timestamp === 'number' ? req.timestamp : undefined);
    span(this.rec, typeof req.responseTimestamp === 'number' ? req.responseTimestamp : undefined);
    this.lastText = '';
    this.asks = [];
    if (req.isSystemInitiated !== true) {
      const message = obj(req.message);
      const said = promptText(typeof req.message === 'string' ? req.message : (str(message.text) ?? ''));
      if (said !== undefined) this.rec.prompts.push(said);
    }
    const texts: string[] = [];
    for (const raw of arr(req.response)) {
      const part = obj(raw);
      const kind = str(part.kind);
      if (kind === undefined || kind === 'markdownContent' || kind === 'markdownVuln') {
        const text = markdown(kind === 'markdownContent' ? part.content : kind === 'markdownVuln' ? part.content : part);
        if (text !== '') texts.push(text);
      } else if (kind === 'toolInvocationSerialized') this.tool(part);
      else if (kind === 'textEditGroup' || kind === 'notebookEditGroup') {
        // A group with no edit in it only marks that the file's edits are done.
        if (arr(part.edits).some((batch) => arr(batch).length > 0)) this.file(uriFile(part.uri), 'edited');
      } else if (kind === 'externalEdit') {
        const uri = uriFile(part.uri);
        const how = part.editKind;
        if (how === 'delete') this.file(uri, 'deleted');
        else if (how === 'rename') {
          this.file(uriFile(part.originalUri), 'deleted');
          this.file(uri, 'created');
        } else this.file(uri, how === 'create' ? 'created' : 'edited');
      } else if (kind === 'workspaceEdit') {
        for (const e of arr(part.edits).map(obj)) {
          const from = uriFile(e.oldResource);
          const to = uriFile(e.newResource);
          if (from && !to) this.file(from, 'deleted');
          else if (!from && to) this.file(to, 'created');
          else if (from && to && from !== to) {
            this.file(from, 'deleted');
            this.file(to, 'created');
          } else this.file(to, 'edited');
        }
      } else if (kind === 'questionCarousel' && last && part.isUsed !== true && part.data === undefined) {
        // Asked, and the person has neither answered nor skipped it.
        const questions = arr(part.questions).map((q) => str(obj(q).title) ?? str(obj(q).message)).filter((q): q is string => q !== undefined);
        this.asks.push(...(questions.length ? questions : ([str(markdown(part.message))].filter(Boolean) as string[])));
      }
    }
    this.lastText = texts.join('');
  }

  private file(file: string | undefined, change: FileChange): void {
    if (!file) return;
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : change === 'created' || had === 'created' ? 'created' : (had ?? change));
  }

  private tool(part: Record<string, unknown>): void {
    this.rec.toolCalls++;
    const data = obj(part.toolSpecificData);
    const confirmed = part.isConfirmed;
    const reason = typeof confirmed === 'object' ? obj(confirmed).type : undefined;
    const summary = str(obj(part.summary).kind);
    // Denied or skipped by the person, a setting or a hook: it never ran.
    if (confirmed === false || reason === 0 || reason === 5 || (summary !== undefined && DID_NOT_RUN.has(summary))) return;
    const failed = Boolean(part.resultError) || summary === 'failed';
    const toolId = str(part.toolId) ?? '';
    if (data.kind === 'todoList') {
      if (failed) return;
      const plan: PlanStep[] = [];
      for (const item of arr(data.todoList).map(obj)) {
        const step = str(item.title);
        if (step) plan.push({ step: step.trim(), status: item.status === 'completed' ? 'completed' : item.status === 'in-progress' ? 'in_progress' : 'pending' });
      }
      this.rec.plan = plan;
      this.rec.planTool = 'manage_todo_list';
    } else if (data.kind === 'terminal') this.run(data, part);
    else if (CREATES.has(toolId)) {
      if (!failed && summary !== 'incomplete') for (const f of linkedFiles(part.pastTenseMessage)) this.file(f, 'created');
    } else if (summary === 'edit' && !failed) {
      for (const r of arr(obj(part.summary).resources).map(obj)) this.file(uriFile(r.uri), 'edited');
    }
  }

  /** A terminal command: its exit code when the record has one (`terminalCommandState`), else "outcome not recorded". */
  private run(data: Record<string, unknown>, part: Record<string, unknown>): void {
    const line = obj(data.commandLine);
    // What ran: the person's edit of the command, else the tool's own rewrite, else what the model gave.
    const command = (str(line.userEdited) ?? str(line.toolEdited) ?? str(line.original) ?? str(data.command))?.trim();
    if (!command) return;
    const exit = obj(data.terminalCommandState).exitCode;
    const incomplete = obj(part.summary).kind === 'incomplete';
    // -1 is what VS Code writes when the person stopped a run that had no exit code yet.
    if (typeof exit !== 'number' || exit === -1 || incomplete) {
      this.rec.commands.push({ command, failed: false, unrecorded: true });
      return;
    }
    this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
  }

  /** Puts what the chat did on the record. */
  finish(): SessionRecord {
    // The questions are those of the last turn: whatever was asked before, the person has spoken since.
    this.rec.questions = [...this.asks.map((q) => q.trim()), ...questionsIn(this.lastText)].slice(-5);
    addCommandFiles(this.rec);
    return this.rec;
  }
}

/** Parse one chat held in memory: a `.jsonl` log or a `.json` file's text. `cwd` is the workspace folder. */
export function parseVscodeSession(text: string, cwd?: string): SessionRecord {
  let data: Record<string, unknown> = {};
  try {
    data = parseChatFile(text);
  } catch {
    // an unreadable chat is an empty one
  }
  const chat = new VscodeChat([cwd ?? process.cwd()]);
  chat.chat(data);
  return chat.finish();
}

// ---------------------------------------------------------------------------------------------
// Where the chats are

/** The product names of VS Code's builds: their user data folders. */
const PRODUCTS = ['Code', 'Code - Insiders', 'VSCodium', 'VSCodium - Insiders', 'Code - OSS'];

/**
 * The user data folders (each holds `User/workspaceStorage`): `$BATON_VSCODE_DIR` (ours, for tests and for a
 * `--user-data-dir` or portable install) replaces all of them; else, per system as VS Code's `getDefaultUserDataPath`
 * does, `~/Library/Application Support`, `$XDG_CONFIG_HOME` (else `~/.config`) or `%APPDATA%`, then the product's name.
 */
export function vscodeUserDirs(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (env.BATON_VSCODE_DIR) return [path.resolve(env.BATON_VSCODE_DIR)];
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const data =
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : platform === 'win32' ? (env.APPDATA ?? path.join(home, 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
  return [...new Set(PRODUCTS.map((p) => path.resolve(data, p)))];
}

/** A JSON file with comments and trailing commas (a `.code-workspace` file). */
function jsonc(text: string): unknown {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The folders of a workspace: its `workspace.json` names a folder, or a `.code-workspace` file whose folders are read. Remote folders are not on this disk and are left out. */
async function workspaceFolders(dir: string): Promise<string[]> {
  let meta: Record<string, unknown>;
  try {
    meta = obj(JSON.parse(await fs.readFile(path.join(dir, 'workspace.json'), 'utf8')));
  } catch {
    return [];
  }
  const folder = uriFile(meta.folder);
  if (folder) return [folder];
  const file = uriFile(meta.workspace);
  if (!file) return [];
  try {
    const base = path.dirname(file);
    return arr(obj(jsonc(await fs.readFile(file, 'utf8'))).folders)
      .map((f) => {
        const o = obj(f);
        return str(o.uri) ? uriFile(o.uri) : str(o.path) ? path.resolve(base, o.path as string) : undefined;
      })
      .filter((f): f is string => f !== undefined);
  } catch {
    return [];
  }
}

/** Chat files bigger than this are not opened to see whether the chat is empty (a chat that large is not). */
const EMPTY_CHECK_MAX = 8 * 1024 * 1024;

/** Whether a chat file holds at least one request (VS Code leaves the file of a chat opened and not used). */
async function hasRequests(file: string): Promise<boolean> {
  try {
    const info = await fs.stat(file);
    if (info.size > EMPTY_CHECK_MAX) return true;
    return arr(parseChatFile(await fs.readFile(file, 'utf8')).requests).length > 0;
  } catch {
    return false;
  }
}

/**
 * The chats recorded for `root` (the folder as given and its real path): chats of workspaces that have it, or a
 * folder inside it, as a folder, in any of the editors' user data folders, newest first. A chat that has both a
 * `.jsonl` and a `.json` file is listed once, by the newer file; a chat with no request in it is left out.
 */
export async function findVscodeSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const byId = new Map<string, SessionFile>();
  for (const user of vscodeUserDirs(env)) {
    const store = path.join(user, 'User', 'workspaceStorage');
    const spaces = await fs.readdir(store, { withFileTypes: true }).catch(() => []);
    for (const space of spaces) {
      if (!space.isDirectory()) continue;
      const dir = path.join(store, space.name);
      const files = await fs.readdir(path.join(dir, 'chatSessions')).catch(() => [] as string[]);
      if (!files.some((f) => /\.jsonl?$/.test(f))) continue;
      const cwd = (await workspaceFolders(dir)).find((f) => roots.some((r) => within(f, r)));
      if (!cwd) continue;
      for (const name of files) {
        const m = /^(.+)\.jsonl?$/.exec(name);
        if (!m) continue;
        const file = path.join(dir, 'chatSessions', name);
        const info = await fs.stat(file).catch(() => null);
        if (!info?.isFile()) continue;
        const id = m[1]!;
        const had = byId.get(id);
        if (had && had.modified >= info.mtimeMs) continue;
        if (!(await hasRequests(file))) continue;
        byId.set(id, { id, file, modified: info.mtimeMs, agent: 'vscode', cwd });
      }
    }
  }
  return [...byId.values()].sort((a, b) => b.modified - a.modified);
}

/**
 * Whether a file given by path is a VS Code chat session, and the workspace folder it belongs to when its place
 * says (`workspaceStorage/<hash>/chatSessions/`, with the `workspace.json` beside it). A file elsewhere is one
 * when its first line is a log's first entry, or when it is a JSON object with a `sessionId` and a `requests` list.
 */
export async function vscodeChatFile(file: string): Promise<{ id: string; cwd?: string } | null> {
  const base = path.basename(file);
  const m = /^(.+)\.jsonl?$/.exec(base);
  if (!m) return null;
  const home = path.basename(path.dirname(file));
  const placed = ['chatSessions', 'emptyWindowChatSessions', 'transferredChatSessions'].includes(home);
  let looks = placed;
  if (!looks) {
    try {
      if (m[0].endsWith('.jsonl')) {
        // Other agents' logs are big: only the first bytes are read.
        const handle = await fs.open(file, 'r');
        try {
          const head = Buffer.alloc(4096);
          const { bytesRead } = await handle.read(head, 0, head.length, 0);
          looks = /^\s*\{\s*"kind"\s*:\s*0\s*,\s*"v"\s*:\s*\{/.test(head.toString('utf8', 0, bytesRead));
        } finally {
          await handle.close();
        }
      } else if ((await fs.stat(file)).size <= 64 * 1024 * 1024) {
        const data = parseChatFile(await fs.readFile(file, 'utf8'));
        looks = typeof data.sessionId === 'string' && Array.isArray(data.requests);
      }
    } catch {
      return null;
    }
  }
  if (!looks) return null;
  const cwd = home === 'chatSessions' ? (await workspaceFolders(path.dirname(path.dirname(file))))[0] : undefined;
  return { id: m[1]!, ...(cwd ? { cwd } : {}) };
}

/** Reads one chat: the file `session.file`. Throws, saying why, when it cannot be read. */
export async function readVscodeSession(session: SessionFile): Promise<SessionRecord> {
  const info = await fs.stat(session.file).catch(() => null);
  if (!info?.isFile()) throw new Error(`VS Code chat session file not found: ${session.file}`);
  if (info.size > 512 * 1024 * 1024) throw new Error(`${path.basename(session.file)} is too large to read (over 512 MB).`);
  let data: Record<string, unknown>;
  try {
    data = parseChatFile(await fs.readFile(session.file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(session.file)} could not be read as a VS Code chat session: ${error instanceof Error ? error.message : String(error)}.`);
  }
  const roots = session.cwd ? [session.cwd] : [process.cwd()];
  const chat = new VscodeChat(roots);
  chat.rec.id = session.id;
  chat.chat(data);
  // The chat's own times; the file's last write only when it has none.
  if (chat.rec.start === undefined) span(chat.rec, session.modified > 0 ? session.modified : undefined);
  if (!chat.rec.id) chat.rec.id = session.id;
  return chat.finish();
}
