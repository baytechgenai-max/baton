import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { todoChecklist } from './copilot-session.js';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { CommandRun, FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Continue sessions (continue.dev: the VS Code and JetBrains extensions and the `cn` CLI) for a handoff brief,
 * read from the session files Continue keeps.
 *
 * Written from Continue's public source, github.com/continuedev/continue, read at tag `v2.1.0-vscode`
 * (b238c1f, 2026-06-18) without running Continue. The files that matter:
 *
 * - `core/util/paths.ts` (`getContinueGlobalPath`: `$CONTINUE_GLOBAL_DIR`, a relative one resolved against the
 *   working directory, else `~/.continue`; `getSessionsFolderPath`, `getSessionFilePath`, `getSessionsListPath`);
 * - `core/util/history.ts` (`HistoryManager.save`, `list`, `load`: what is written and how it is listed);
 * - `extensions/cli/src/session.ts` (the `cn` CLI writes the same files through that `HistoryManager`; its own
 *   `loadSession` lists `*.json` but `sessions.json`) and `extensions/cli/src/services/ChatHistoryService.ts`;
 * - `core/index.d.ts` (`Session`, `BaseSessionMetadata`, `ChatHistoryItem`, `ChatMessage`, `ToolCallState`,
 *   `ToolStatus`), `gui/src/redux/thunks/streamResponseAfterToolCall.ts` (the extensions' `tool` messages);
 * - `extensions/vscode/src/ContinueGUIWebviewViewProvider.ts` (what the extension records as the workspace:
 *   `window.workspacePaths`, the folder URIs), `gui/src/redux/thunks/session.ts` (`workspaceDirectory:
 *   window.workspacePaths?.[0]`);
 * - the tools: `core/tools/builtIn.ts` and `core/tools/definitions/*` (agent mode in the extensions:
 *   `edit_existing_file`, `single_find_and_replace`, `multi_edit`, `create_new_file`, `run_terminal_command`,
 *   `read_file`, ...), `core/tools/implementations/runTerminalCommand.ts` (the output item's `status`: "Command
 *   completed", "Command failed with exit code N"), `extensions/cli/src/tools/*` (`cn`: `Bash`, `Edit`, `MultiEdit`,
 *   `Write`, `Read`, `Checklist`, `AskQuestion`, ...) and `extensions/cli/src/stream/*` (how `cn` records results).
 *
 * Where: `<home>/sessions/<id>.json`, `<home>` being `$CONTINUE_GLOBAL_DIR`, else `~/.continue`; and
 * `<home>/sessions/sessions.json`, the list Continue shows: `[{ sessionId, title, dateCreated (ms, a string),
 * workspaceDirectory, messageCount }]`, oldest first. A session file is `{ sessionId, title, workspaceDirectory,
 * history, mode?, chatModelTitle?, usage? }`. `workspaceDirectory` is a folder URI in the extensions
 * (`file:///home/me/app`, `file:///c%3A/Users/me/app`), the working directory (a path) for `cn`.
 *
 * `history` is a list of `{ message, contextItems, toolCallStates?, ... }`. Read: `user` messages (`content` a string
 * or `[{ type: "text", text }]` parts; the typed prompt), `assistant` messages (`content`, `toolCalls`) and, on
 * the same item, `toolCallStates: [{ toolCallId, toolCall: { function: { name, arguments } }, status, parsedArgs,
 * output: [{ content, status? }] }]` with the status `generating | generated | calling | errored | done |
 * canceled`. The extensions also add a `tool` message (`{ toolCallId, content }`) after each call; `cn` records
 * the result only in `toolCallStates` (`ChatHistoryService.addToolResult`). `thinking` and `system` messages
 * and the contextItems (file contents the user attached) are never read or kept.
 *
 * Files: `edit_existing_file`, `single_find_and_replace`, `multi_edit` and `create_new_file` (extensions), `Edit`,
 * `MultiEdit` and `Write` (`cn`), once the status is `done` (canceled, errored, waiting for approval or started and
 * never finished: not changed). The plan: `cn`'s `Checklist` tool (`- [ ]` / `- [x]`), the last one that ran; the
 * extensions have no plan or to-do tool, so none. Questions: `cn`'s `AskQuestion` calls with no answer, and
 * question sentences in the agent's last message. Commands: `run_terminal_command` and `Bash`.
 * - Extensions: the output item's `status`: "Command completed" is exit 0 (also what a command that was
 *   killed by a signal gets), "Command failed with exit code N" is N, "Command failed with: ..." failed with no
 *   code (it did not start), a command in the background ("Command is running in the background...") or timed
 *   out is not recorded.
 * - `cn`: a non-zero exit WITH output on stderr is an error result ("Error executing tool Bash: Error (exit
 *   code N): ..."), so N is known; a non-zero exit with nothing on stderr is returned as a normal result (the
 *   `code !== 0 && stderr` test in `extensions/cli/src/tools/runTerminalCommand.ts`), so a normal result does
 *   not say the command passed: "not recorded by Continue", never guessed. Other errors failed with no code.
 *   Not runs: a command the person refused (`canceled`), or one still waiting for approval when the session
 *   was saved. Started and with no end recorded (`calling`): not recorded.
 * Outputs, file contents and reasoning are never kept. Edits applied from a chat code block ("Apply") and
 * sub-agent runs (`Subagent`) leave no tool call in the session: not read.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const EDIT: Record<string, FileChange> = {
  edit_existing_file: 'edited',
  single_find_and_replace: 'edited',
  multi_edit: 'edited',
  create_new_file: 'created',
  edit: 'edited',
  multiedit: 'edited',
  write: 'edited',
};
const RUN = new Set(['run_terminal_command', 'bash']);
const PLAN = new Set(['checklist']);
const ASK = new Set(['askquestion']);

/** The folder a session's `workspaceDirectory` names: a path as written, or the path of a folder URI. */
export function continueWorkspaceDir(value: unknown): string | undefined {
  const text = str(value)?.trim();
  if (!text) return undefined;
  const uri = /^([a-z][a-z0-9+.-]+):\/\/([^/]*)(\/.*)?$/i.exec(text);
  if (!uri || uri[1]!.length === 1) return path.resolve(text);
  let p = uri[3] ?? '/';
  try {
    p = decodeURIComponent(p);
  } catch {
    // not percent-encoded as it should be: used as written
  }
  // `/c:/Users/me` (a Windows drive) is `c:/Users/me`.
  if (/^\/[A-Za-z]:(\/|$)/.test(p)) p = p.slice(1);
  return path.resolve(p);
}

/** Continue's folder: `$CONTINUE_GLOBAL_DIR` (a relative one against the working directory), else `~/.continue`. */
export function continueHome(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.CONTINUE_GLOBAL_DIR;
  if (set) return path.resolve(set);
  return path.join(env.HOME || env.USERPROFILE || os.homedir(), '.continue');
}

export function continueSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(continueHome(env), 'sessions');
}

function pathOf(v: unknown, cwd: string): string | undefined {
  const text = str(v)?.trim();
  if (!text) return undefined;
  // A folder URI (the extensions pass what the model gave them), else a path against the session's folder.
  return /^[a-z][a-z0-9+.-]+:\/\//i.test(text) ? continueWorkspaceDir(text) : path.resolve(cwd, text);
}

function argsOf(call: Record<string, unknown>, state: Record<string, unknown> | undefined): Record<string, unknown> {
  const parsed = obj(state?.parsedArgs);
  if (Object.keys(parsed).length > 0) return parsed;
  const fn = obj(call.function ?? obj(state?.toolCall).function);
  const raw = fn.arguments;
  if (typeof raw === 'string') {
    try {
      return obj(JSON.parse(raw));
    } catch {
      return {};
    }
  }
  return obj(raw);
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status?: string;
  /** The result items' text (and the extensions' `tool` message when the call state has no output). */
  text: string;
  /** The `status` of the first output item ("Command completed"). */
  note?: string;
  seenResult: boolean;
}

function contentText(v: unknown): string {
  if (typeof v === 'string') return v;
  return arr(v).map((p) => (typeof obj(p).text === 'string' ? (obj(p).text as string) : '')).join('\n');
}

/** How a command ended, from its result; `undefined` exit with `failed` false means "not recorded". */
function ending(call: Call): CommandRun | undefined {
  const base = { command: str(call.args.command) ?? '' };
  if (base.command === '') return undefined;
  const status = call.status;
  // Refused, or never started (waiting for approval, arguments still streaming): not a run.
  if (status === 'canceled' || status === 'generating' || status === 'generated') return undefined;
  const unknown: CommandRun = { ...base, failed: false, unrecorded: true };
  if (status === 'calling' || (status === undefined && !call.seenResult)) return unknown;
  const note = call.note ?? '';
  // The extensions' terminal tool.
  if (/^Command completed\b/.test(note)) return { ...base, failed: false, exit: 0 };
  const code = /^Command failed with exit code (-?\d+)/.exec(note);
  if (code) return { ...base, failed: true, exit: Number(code[1]) };
  if (/^Command failed with:/.test(note)) return { ...base, failed: true };
  // `cn`: an error result with the exit code in it.
  const cn = /^Error executing tool \w+: Error \(exit code (-?\d+)\)/.exec(call.text);
  if (status === 'errored') return cn ? { ...base, failed: true, exit: Number(cn[1]) } : { ...base, failed: true };
  return unknown;
}

export class ContinueSession {
  private rec = emptyRecord('continue');
  private calls: Call[] = [];
  private lastText = '';
  private startCwd: string | undefined;

  constructor(private readonly cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  /** One parsed session file. */
  session(whole: Record<string, unknown>): void {
    const id = str(whole.sessionId);
    if (id) this.rec.id = id;
    this.startCwd = continueWorkspaceDir(whole.workspaceDirectory);
    if (!this.rec.cwd && this.startCwd) this.rec.cwd = this.startCwd;
    const results = new Map<string, string>();
    const items = arr(whole.history).map(obj);
    // The `tool` messages of the extensions: the result's text, by call.
    for (const item of items) {
      const m = obj(item.message);
      if (m.role === 'tool' && typeof m.toolCallId === 'string') results.set(m.toolCallId, contentText(m.content));
    }
    for (const item of items) {
      const m = obj(item.message);
      if (m.role === 'user') {
        const text = promptText(contentText(m.content));
        if (text) this.rec.prompts.push(text);
        this.lastText = '';
      } else if (m.role === 'assistant') {
        const text = contentText(m.content).trim();
        if (text) this.lastText = text;
        const states = arr(item.toolCallStates).map(obj);
        const seen = new Set<string>();
        for (const state of states) {
          const id = str(state.toolCallId) ?? str(obj(state.toolCall).id);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const call = obj(state.toolCall);
          const out = arr(state.output).map(obj);
          const text2 = out.map((o) => (typeof o.content === 'string' ? o.content : '')).join('\n');
          const via = results.get(id);
          const c: Call = {
            id,
            name: String(obj(call.function).name ?? '').trim(),
            args: argsOf(call, state),
            ...(typeof state.status === 'string' ? { status: state.status } : {}),
            text: text2 !== '' ? text2 : via ?? '',
            ...(typeof out[0]?.status === 'string' ? { note: out[0].status as string } : {}),
            seenResult: out.length > 0 || via !== undefined,
          };
          this.calls.push(c);
        }
        // A message whose tool calls have no state (an older save): the call and, when the extension wrote one, its `tool` message.
        for (const raw of arr(m.toolCalls).map(obj)) {
          const id = str(raw.id);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const via = results.get(id);
          const c: Call = { id, name: String(obj(raw.function).name ?? '').trim(), args: argsOf(raw, undefined), text: via ?? '', seenResult: via !== undefined, ...(via !== undefined ? { status: 'done' } : {}) };
          this.calls.push(c);
        }
      }
    }
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const here = rec.cwd ?? '.';
    const asks: { question: string; open: boolean }[] = [];
    let plan: PlanStep[] | undefined;
    for (const c of this.calls) {
      rec.toolCalls++;
      const name = c.name.toLowerCase();
      if (name in EDIT) {
        const abs = c.status === 'done' ? pathOf(c.args.filepath ?? c.args.file_path, here) : undefined;
        if (abs) {
          const had = rec.files.get(abs);
          // A file created and then edited is still new in the session.
          if (had === undefined || had === 'deleted' || had === 'command') rec.files.set(abs, EDIT[name]!);
        }
      } else if (RUN.has(name)) {
        const run = ending(c);
        if (run) rec.commands.push(run);
      } else if (PLAN.has(name)) {
        const list = str(c.args.checklist);
        if (list && c.status === 'done') {
          const steps = todoChecklist(list);
          if (steps.length > 0) {
            plan = steps;
            rec.planTool = 'Checklist';
          }
        }
      } else if (ASK.has(name)) {
        const q = str(c.args.question);
        if (q) asks.push({ question: q, open: c.status !== 'done' });
      }
    }
    if (plan) rec.plan = plan;
    rec.questions = [...asks.filter((a) => a.open).map((a) => a.question), ...questionsIn(this.lastText)].slice(-5);
    addCommandFiles(rec);
    return rec;
  }
}

/** Parse one session file's text. `cwd`: the folder it ran in, when the caller knows it. */
export function parseContinueSession(text: string, cwd?: string): SessionRecord {
  const whole = obj(JSON.parse(text));
  const parser = new ContinueSession(cwd);
  parser.session(whole);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/** Whether a file is a Continue session (`{ sessionId, workspaceDirectory, history }`), with its id and folder. */
export async function continueSessionFile(file: string): Promise<{ id: string; cwd?: string } | null> {
  try {
    const whole = obj(JSON.parse(await fs.readFile(file, 'utf8')));
    if (!Array.isArray(whole.history) || typeof whole.sessionId !== 'string') return null;
    if (!('workspaceDirectory' in whole) && !whole.history.some((i) => obj(obj(i).message).role !== undefined)) return null;
    const cwd = continueWorkspaceDir(whole.workspaceDirectory);
    return { id: whole.sessionId, ...(cwd ? { cwd } : {}) };
  } catch {
    return null;
  }
}

/** `sessions.json`: the list Continue shows, by session id (entries in the pre-1.0 format, `session_id`, are not listed by Continue either). */
async function sessionList(dir: string): Promise<Map<string, { dir?: string; created?: number }>> {
  const out = new Map<string, { dir?: string; created?: number }>();
  try {
    for (const e of arr(JSON.parse(await fs.readFile(path.join(dir, 'sessions.json'), 'utf8'))).map(obj)) {
      const id = str(e.sessionId);
      if (!id) continue;
      const created = Number(e.dateCreated);
      out.set(id, { ...(typeof e.workspaceDirectory === 'string' ? { dir: e.workspaceDirectory } : {}), ...(Number.isFinite(created) && created > 0 ? { created } : {}) });
    }
  } catch {
    // no list, or not JSON: the files themselves are read
  }
  return out;
}

/** The sessions of Continue's folder that ran in `root` (or below it), newest first. */
export async function findContinueSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const inside = (dir: string): boolean => roots.some((r) => within(dir, r));
  const dir = continueSessionsDir(env);
  const list = await sessionList(dir);
  const found: SessionFile[] = [];
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.json') || name === 'sessions.json') continue;
    const file = path.join(dir, name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) continue;
    let id = name.slice(0, -'.json'.length);
    const listed = list.get(id);
    let cwd = listed?.dir !== undefined ? continueWorkspaceDir(listed.dir) : undefined;
    // A file the list does not name (the `cn` CLI resumes these too): its own workspaceDirectory.
    if (listed === undefined) {
      const own = await continueSessionFile(file);
      if (!own) continue;
      id = own.id;
      cwd = own.cwd;
    }
    if (!cwd || !inside(cwd)) continue;
    found.push({ agent: 'continue', id, file, modified: stat.mtimeMs, cwd });
  }
  return found.sort((a, b) => b.modified - a.modified);
}

// ---------------------------------------------------------------------------------------------
// Reading one session

export async function readContinueSession(session: SessionFile): Promise<SessionRecord> {
  const text = await fs.readFile(session.file, 'utf8');
  const parser = new ContinueSession(session.cwd);
  parser.session(obj(JSON.parse(text)));
  const rec = parser.finish();
  rec.id ||= session.id;
  const created = (await sessionList(path.dirname(session.file))).get(rec.id)?.created;
  span(rec, created);
  span(rec, session.modified > 0 ? session.modified : undefined);
  return rec;
}
