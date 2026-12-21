import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { CommandRun, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * Kimi CLI sessions (Moonshot AI's open-source coding agent, `kimi`) for a handoff brief, read from the wire log Kimi CLI
 * writes for each session.
 *
 * Written for Baton from Kimi CLI's public source, github.com/MoonshotAI/kimi-cli at tag `1.52.0` (commit 9ab1286,
 * 22 Sep 2026, the newest release tag on 22 Dec 2026): `src/kimi_cli/share.py`, `metadata.py`, `session.py`,
 * `session_state.py`, `session_fork.py`, `wire/` (`file.py`, `types.py`, the recorder in `__init__.py`),
 * `subagents/`, the tools in `tools/` (`shell/`, `file/write.py`, `file/replace.py`, `todo/`, `ask_user/`,
 * `background/`), `background/manager.py` and `worker.py`, `soul/kimisoul.py`, and kosong's message types
 * (`packages/kosong`); `tests/core/test_wire_message.py` pins the serialized shapes. The facts were first gathered for
 * Vibe Atlas's Kimi CLI reader and checked again here. Kimi CLI was not installed or run and no session was captured;
 * the fixtures in the tests are written from the shapes below.
 *
 * - Where (since 0.59): `<share>/sessions/<MD5 of the work folder>/<session id>/wire.jsonl`, beside `context.jsonl`
 *   (what the model sees next) and `state.json` (title, to-dos, fork marks); a sub-agent's own log is
 *   `<session>/subagents/<agent id>/wire.jsonl`. `<share>` is `$KIMI_SHARE_DIR` (taken as given: no `~`, a relative
 *   path from the current folder), else `~/.kimi`; `$BATON_KIMI_DIR` (Baton's own setting, for tests and unusual
 *   installs) replaces it. The folder name is the hex MD5 of the work folder's path as Kimi CLI holds it (absolute,
 *   `.` and `..` resolved, symlinks not), so the folder as given and its real path are both tried; `<share>/kimi.json`
 *   lists `work_dirs: [{ path, kaos }]`, which names the folders inside the checkout too. A folder on another KAOS
 *   (`<kaos>_<MD5>`) is not read. Before 0.59 a session was the model context only (no times, no results): not read.
 * - `wire.jsonl`: a first line `{ type: "metadata", protocol_version }` (missing in the first versions), then one
 *   `{ timestamp: <Unix seconds>, message: { type, payload } }` per message, merged as Kimi CLI's UI sees them (a
 *   streamed answer is one `ContentPart`, a streamed tool call one `ToolCall` with its whole `arguments` string):
 *   `TurnBegin { user_input }` (a string or content parts) is the person's message, `SteerInput` one typed while the
 *   agent worked; Kimi CLI's own nudges (`<system-reminder>` prompts after a background task, an `/import`) are not.
 *   `ContentPart { type: "text", text }` is the model's words (`think` parts are reasoning: never read).
 *   `ToolCall { id, function: { name, arguments } }`, `ToolResult { tool_call_id, return_value: { is_error, output,
 *   message, display } }`. `StepBegin`, `StepRetry` (the model's step is tried again: its calls with no result never
 *   ran). `SubagentEvent { agent_id, event: { type, payload } }` carries a foreground sub-agent's messages; a
 *   background sub-agent's are only in its own log, read with the session. `Notification` with `source_kind:
 *   "background_task"` says how a background command ended (`payload: { task_id, status, exit_code, timed_out }`).
 * - Tools: `WriteFile { path, content, mode }` and `StrReplaceFile { path, edit }` (their result's `display` holds
 *   `diff` blocks `{ path, old_text, new_text }`, `path` absolute; a `WriteFile` whose blocks all start empty made the
 *   file, or filled an empty one). `Shell { command, timeout, run_in_background }`: "Command executed successfully."
 *   (not an error) only for exit 0; "Command failed with exit code: N." (N negative for a signal); "Command killed by
 *   timeout (Ns)"; "Command execution failed: ..." (Kimi CLI hit an error running it: outcome unknown); any other error
 *   never ran it (refused by the person, blocked by a hook, bad arguments). A background run's result names its
 *   `task_id:`; `TaskOutput` (`status:`, `exit_code:`, `timed_out:` lines) and the notification tell how it ended.
 *   `SetTodoList { todos: [{ title, status: pending | in_progress | done }] }` is the plan (no `todos`: it only reads
 *   the list). `AskUserQuestion { questions: [{ question, options }] }` is answered when its result says "User has
 *   answered."; dismissed, unsupported or with no result it is still open.
 * - `/fork` and `/undo` (and the web UI's fork) copy the first turns of a session into a new one, times kept, title it
 *   "Fork: ..." / "Undo: ..." and set `wire_mtime` in `state.json`: records up to that time ran in the session they
 *   came from and are skipped.
 *
 * What the log does not have: commands the person ran in Kimi CLI's shell mode (they never reach the wire), the
 * outcome of a call whose result never came (the session ended while it ran), of a run Kimi CLI could not finish, or
 * of a background run nobody looked at. Outputs, file contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const EDIT = new Set(['WriteFile', 'StrReplaceFile']);
const RUN = 'Shell';
const PLAN = 'SetTodoList';
const ASK = 'AskUserQuestion';
const TASK_OUTPUT = 'TaskOutput';

/** Only the end of a result's text is needed (a background run's task report). */
const tail = (text: string): string => (text.length <= 4_000 ? text : text.slice(-4_000));

/** The text of a `user_input` or a result's `output` (a string, or content parts). */
function partsText(value: unknown): string {
  if (typeof value === 'string') return value;
  return arr(value)
    .map((p) => (obj(p).type === 'text' && typeof obj(p).text === 'string' ? (obj(p).text as string) : ''))
    .filter(Boolean)
    .join(' ');
}

/** Kimi CLI's to-do status as Baton's (`done` is completed). */
function todoStatus(v: unknown): StepStatus {
  return v === 'done' || v === 'completed' ? 'completed' : v === 'in_progress' ? 'in_progress' : 'pending';
}

interface Call {
  name: string;
  args: Record<string, unknown>;
  /** A sub-agent's call: its edits and commands count, its plan and questions are its own. */
  sub: boolean;
  at?: number;
  /** Order of appearance, to keep calls with no time in place. */
  seq: number;
  /** The `return_value`, once the result came. */
  result?: Record<string, unknown>;
  /** The model's step was tried again before this call had a result: it never ran. */
  dropped?: boolean;
}

/** The calls of one stream (the session itself, or one sub-agent): in order, and the ones waiting for a result. */
interface Stream {
  calls: Call[];
  pending: Map<string, Call>;
  /** Where the current step's calls start in `calls`. */
  stepStart: number;
}

/** How a background task ended, from a notification or a `TaskOutput` report. */
interface TaskEnd {
  status: string;
  exit?: number;
  timedOut: boolean;
}

export interface KimiOptions {
  /** Unix ms: records up to this time were copied from another session (`/fork`, `/undo`) and are skipped. */
  copiedUntil?: number;
}

/**
 * A Kimi CLI session, one wire record at a time: {@link line} for each line of its `wire.jsonl` (then, with
 * {@link subagent}, each line of a background sub-agent's own log), then {@link finish}.
 */
export class KimiSession {
  readonly rec = emptyRecord('kimi');
  /** The sub-agents whose messages the session's log carried (`SubagentEvent.agent_id`): their own logs are not read again. */
  readonly subagentIds = new Set<string>();
  private readonly streams = new Map<string, Stream>();
  private readonly tasks = new Map<string, TaskEnd>();
  private stream = '';
  private seq = 0;
  private asks: { call: Call; questions: string[] }[] = [];
  private stepText = '';

  constructor(
    cwd?: string,
    private readonly options: KimiOptions = {},
  ) {
    if (cwd) this.rec.cwd = cwd;
  }

  /** The lines that follow are a background sub-agent's own log. */
  subagent(id: string): void {
    this.stream = `log:${id}`;
  }

  private streamOf(key: string): Stream {
    let s = this.streams.get(key);
    if (!s) {
      s = { calls: [], pending: new Map(), stepStart: 0 };
      this.streams.set(key, s);
    }
    return s;
  }

  /** One JSONL line; false when it is not a wire record. */
  line(text: string): boolean {
    let r: unknown;
    try {
      r = JSON.parse(text);
    } catch {
      return false;
    }
    const rec = obj(r);
    if (rec.type === 'metadata') return false;
    const message = obj(rec.message);
    if (typeof message.type !== 'string') return false;
    const at = typeof rec.timestamp === 'number' && Number.isFinite(rec.timestamp) ? Math.round(rec.timestamp * 1000) : undefined;
    // Copied by /fork or /undo from the session it came from: it ran there.
    if (this.options.copiedUntil !== undefined && at !== undefined && at <= this.options.copiedUntil) return true;
    this.message(message.type, obj(message.payload), at, this.stream);
    return true;
  }

  private message(type: string, payload: Record<string, unknown>, at: number | undefined, key: string): void {
    const root = key === '';
    switch (type) {
      case 'SubagentEvent': {
        // One level: a sub-agent's own sub-agents are forwarded into its log, not the session's.
        if (!root) return;
        const id = str(payload.agent_id) ?? str(payload.parent_tool_call_id) ?? str(payload.task_tool_call_id) ?? 'subagent';
        this.subagentIds.add(id);
        const event = obj(payload.event);
        if (typeof event.type === 'string') this.message(event.type, obj(event.payload), at, `sub:${id}`);
        return;
      }
      case 'TurnBegin':
      case 'SteerInput':
        if (root) this.prompt(payload.user_input, at);
        return;
      case 'StepBegin': {
        const s = this.streamOf(key);
        s.stepStart = s.calls.length;
        if (root) this.stepText = '';
        return;
      }
      case 'StepRetry': {
        // The step is tried again: its calls that got no result never ran.
        const s = this.streamOf(key);
        for (const call of s.calls.slice(s.stepStart)) {
          if (call.result) continue;
          call.dropped = true;
          for (const [id, c] of s.pending) if (c === call) s.pending.delete(id);
        }
        this.asks = this.asks.filter((a) => !a.call.dropped);
        s.stepStart = s.calls.length;
        if (root) this.stepText = '';
        return;
      }
      case 'ContentPart':
        if (root && payload.type === 'text' && typeof payload.text === 'string') this.stepText += payload.text;
        return;
      case 'ToolCall': {
        const fn = obj(payload.function);
        const name = str(fn.name);
        if (!name) return;
        let args: Record<string, unknown> = {};
        if (typeof fn.arguments === 'string' && fn.arguments.trim() !== '') {
          try {
            args = obj(JSON.parse(fn.arguments));
          } catch {
            // Arguments Kimi CLI could not parse either: the call fails, as recorded in its result.
          }
        }
        span(this.rec, at);
        const s = this.streamOf(key);
        const call: Call = { name, args, sub: !root, seq: this.seq++, ...(at !== undefined ? { at } : {}) };
        s.calls.push(call);
        const id = str(payload.id);
        if (id) s.pending.set(id, call);
        if (!root) return;
        // The agent went on: whatever it asked before was answered (or set aside).
        if (name !== ASK) this.asks = [];
        else {
          const qs = arr(args.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
          if (qs.length) this.asks.push({ call, questions: qs });
        }
        return;
      }
      case 'ToolResult': {
        const s = this.streamOf(key);
        const id = str(payload.tool_call_id);
        const call = id ? s.pending.get(id) : undefined;
        if (!call || !id) return;
        s.pending.delete(id);
        span(this.rec, at);
        call.result = obj(payload.return_value);
        return;
      }
      case 'Notification': {
        // A background task finished: Kimi CLI tells the agent (and its log) how.
        if (payload.source_kind !== 'background_task') return;
        const p = obj(payload.payload);
        const task = str(p.task_id) ?? str(payload.source_id);
        const status = str(p.status);
        if (task && status) this.tasks.set(task, { status, ...(typeof p.exit_code === 'number' ? { exit: p.exit_code } : {}), timedOut: p.timed_out === true });
        return;
      }
      default:
        return;
    }
  }

  private prompt(value: unknown, at: number | undefined): void {
    const words = partsText(value).trim();
    if (words === '') return;
    span(this.rec, at);
    // A slash command is the person driving Kimi CLI; an /import is recorded as a turn of its own.
    if (words.startsWith('/') || /^\[Imported context from /.test(words)) return;
    // Kimi CLI's own nudges (after a background task) are wrapped in <system-reminder>: promptText drops them.
    const text = promptText(words);
    if (text === undefined) return;
    this.rec.prompts.push(text);
    this.asks = [];
    this.stepText = '';
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const base = rec.cwd ?? '.';
    const calls = [...this.streams.values()]
      .flatMap((s) => s.calls)
      .filter((c) => !c.dropped)
      // Sub-agents ran while their parent waited: in time order with the parent's calls.
      .sort((a, b) => (a.at !== undefined && b.at !== undefined && a.at !== b.at ? a.at - b.at : a.seq - b.seq));
    // Background runs by task id, told how they ended by a later TaskOutput or notification.
    const background = new Map<string, CommandRun>();
    const resolve = (p: string): string => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(2)) : path.resolve(base, p));
    for (const call of calls) {
      rec.toolCalls++;
      span(rec, call.at);
      const result = call.result;
      if (EDIT.has(call.name)) {
        // Refused, failed, or no result (the session ended first): nothing is known to be written.
        if (!result || result.is_error === true) continue;
        const blocks = arr(result.display).map(obj).filter((b) => b.type === 'diff');
        const p = str(blocks[0]?.path) ?? str(call.args.path);
        if (!p) continue;
        const file = resolve(p);
        // WriteFile diffs the file as it was against what it wrote: all blocks start empty when it held nothing.
        const created = call.name === 'WriteFile' && blocks.length > 0 && blocks.every((b) => b.old_text === '' && b.is_summary !== true);
        const had = rec.files.get(file);
        rec.files.set(file, had === 'created' || (had === undefined && created) ? 'created' : 'edited');
      } else if (call.name === RUN) {
        const command = str(call.args.command);
        if (!command) continue;
        const run = runEnd(command, call);
        if (!run) continue;
        rec.commands.push(run);
        const task = call.args.run_in_background === true && result && result.is_error !== true ? /^task_id:\s*(\S+)/m.exec(partsText(result.output))?.[1] : undefined;
        if (task) background.set(task, run);
      } else if (call.name === TASK_OUTPUT && result && result.is_error !== true) {
        const text = tail(partsText(result.output));
        const task = /^task_id:\s*(\S+)/m.exec(text)?.[1];
        const status = /^status:\s*(\S+)/m.exec(text)?.[1];
        const code = /^exit_code:\s*(-?\d+)/m.exec(text)?.[1];
        // Only a finished task's report says how it ended ("running" is a snapshot).
        if (task && (status === 'completed' || status === 'failed')) this.tasks.set(task, { status, ...(code !== undefined ? { exit: Number(code) } : {}), timedOut: /^timed_out:\s*true/m.test(text) });
      } else if (call.name === PLAN && !call.sub && result && result.is_error !== true && Array.isArray(call.args.todos)) {
        rec.plan = (call.args.todos as unknown[]).flatMap((t): PlanStep[] => {
          const step = str(obj(t).title);
          return step ? [{ step, status: todoStatus(obj(t).status) }] : [];
        });
        rec.planTool = PLAN;
      }
    }
    for (const [task, run] of background) {
      const end = this.tasks.get(task);
      // Stopped (TaskStop) or lost: how far it got is not known.
      if (!end || (end.status !== 'completed' && end.status !== 'failed')) continue;
      delete run.unrecorded;
      run.failed = end.status === 'failed';
      // A timed-out run is killed: its exit code is the kill's, not the command's.
      if (run.failed && !end.timedOut && end.exit !== undefined && end.exit !== 0) run.exit = end.exit;
    }
    addCommandFiles(rec);
    const answered = (c: Call): boolean => c.result?.is_error !== true && /^User has answered\b/.test(typeof c.result?.message === 'string' ? c.result.message : '');
    rec.questions = [...this.asks.filter((a) => !answered(a.call)).flatMap((a) => a.questions), ...questionsIn(this.stepText)].slice(-5);
    return rec;
  }
}

/** How a `Shell` call ended (see the top of this file); undefined when it never ran. */
function runEnd(command: string, call: Call): CommandRun | undefined {
  const unrecorded: CommandRun = { command, failed: false, unrecorded: true };
  const result = call.result;
  // No result: the session ended while it ran.
  if (!result) return unrecorded;
  const message = typeof result.message === 'string' ? result.message : '';
  if (call.args.run_in_background === true) return result.is_error === true ? undefined : unrecorded;
  if (result.is_error !== true) return { command, failed: false };
  const code = /^Command failed with exit code: (-?\d+)/.exec(message);
  if (code) return { command, failed: true, exit: Number(code[1]) };
  if (/^Command killed by timeout\b/.test(message)) return { command, failed: true };
  // Kimi CLI hit an error while running it: how far it got is not known.
  if (/^Command execution failed\b/.test(message)) return unrecorded;
  // Refused by the person, blocked by a hook, arguments it could not read: it never ran.
  return undefined;
}

/** Parse a whole Kimi CLI `wire.jsonl` held in memory. */
export function parseKimiSession(text: string, cwd?: string, options?: KimiOptions): SessionRecord {
  const parser = new KimiSession(cwd, options);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

/** The name Kimi CLI gives a work folder's sessions folder: the hex MD5 of its path (UTF-8). */
export function kimiFolderName(dir: string): string {
  return createHash('md5').update(dir, 'utf8').digest('hex');
}

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * Kimi CLI's share folder (`get_share_dir`): `$BATON_KIMI_DIR` (Baton's own; an environment that names no home folder
 * of its own, built for a test, takes this process's, so it never reaches the real ~/.kimi), else `$KIMI_SHARE_DIR`
 * (as given: no `~`; a relative path is from `cwd`), else `~/.kimi`. Sessions, `kimi.json` and `mcp.json` live there.
 */
export function kimiShareDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const ours = env.BATON_KIMI_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_KIMI_DIR);
  if (ours) return ours;
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.KIMI_SHARE_DIR) return p.resolve(cwd, env.KIMI_SHARE_DIR);
  return p.join(homeOf(env, platform), '.kimi');
}

const SESSION_ID = /^[0-9a-zA-Z][0-9a-zA-Z_-]{3,}$/;

/** `state.json` of a session folder (title, fork marks), or nothing. */
async function readState(sessionDir: string): Promise<Record<string, unknown>> {
  try {
    return obj(JSON.parse(await fs.readFile(path.join(sessionDir, 'state.json'), 'utf8')));
  } catch {
    return {};
  }
}

/** The first non-empty lines of a file (in its first 64 KB). */
async function firstLines(file: string, max: number): Promise<string[]> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
    if (bytesRead === buffer.length) lines.pop();
    return lines.filter((l) => l.trim() !== '').slice(0, max);
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
}

const wireRecord = (line: string): boolean => {
  try {
    const r = obj(JSON.parse(line));
    const m = obj(r.message);
    return typeof r.timestamp === 'number' && typeof m.type === 'string' && m.payload !== null && typeof m.payload === 'object';
  } catch {
    return false;
  }
};

/**
 * Whether a file is a Kimi CLI wire log: its first line is the `{ "type": "metadata", "protocol_version" }` header, or
 * (the first versions, with no header) a `{ timestamp, message: { type, payload } }` record.
 */
export async function kimiWireFile(file: string): Promise<boolean> {
  const [first] = await firstLines(file, 1);
  if (!first) return false;
  try {
    const r = obj(JSON.parse(first));
    if (r.type === 'metadata' && typeof r.protocol_version === 'string') return true;
  } catch {
    return false;
  }
  return wireRecord(first);
}

/** Whether a wire log holds a message (more than its metadata line). */
async function hasMessages(file: string): Promise<boolean> {
  return (await firstLines(file, 2)).some(wireRecord);
}

/** `kimi.json`'s local work folders, by the name of their sessions folder. */
async function workDirs(share: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const data = obj(JSON.parse(await fs.readFile(path.join(share, 'kimi.json'), 'utf8')));
    for (const wd of arr(data.work_dirs).map(obj)) {
      const dir = str(wd.path);
      if (dir && (wd.kaos === undefined || wd.kaos === null || wd.kaos === 'local')) out.set(kimiFolderName(dir), dir);
    }
  } catch {
    // No kimi.json: only the checkout's own folder can be named.
  }
  return out;
}

/**
 * The Kimi CLI sessions that ran in `root` or a folder inside it, newest first: the session folders under the MD5 of
 * the root (as given and its real path), and of each folder inside it that `kimi.json` lists. A session folder whose
 * log holds no message (opened, nothing asked) is not listed.
 */
export async function findKimiSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const share = kimiShareDir(env);
  const folders = new Map<string, string>();
  for (const r of roots) folders.set(kimiFolderName(r), r);
  for (const [name, dir] of await workDirs(share)) if (!folders.has(name) && roots.some((r) => within(path.resolve(dir), r))) folders.set(name, dir);
  const found: SessionFile[] = [];
  for (const [name, cwd] of folders) {
    const folder = path.join(share, 'sessions', name);
    for (const id of await fs.readdir(folder).catch(() => [] as string[])) {
      if (!SESSION_ID.test(id)) continue;
      const file = path.join(folder, id, 'wire.jsonl');
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile() || !(await hasMessages(file))) continue;
      found.push({ agent: 'kimi', id, file, modified: stat.mtimeMs, cwd });
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/** A `wire.jsonl` named on the command line: its session id (the folder) and work folder (from `kimi.json`, when listed). */
export async function kimiSessionAt(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id: string; cwd?: string }> {
  const sessionDir = path.dirname(file);
  const id = path.basename(sessionDir);
  const folder = path.basename(path.dirname(sessionDir));
  const share = path.dirname(path.dirname(path.dirname(sessionDir)));
  const cwd = (await workDirs(share)).get(folder) ?? (await workDirs(kimiShareDir(env))).get(folder);
  return { id, ...(cwd ? { cwd } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

async function eachLine(file: string, each: (line: string) => void): Promise<void> {
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) each(line);
}

/** Read a Kimi CLI session: its `wire.jsonl`, and the background sub-agents whose messages it does not carry. */
export async function readKimiSession(session: SessionFile): Promise<SessionRecord> {
  const sessionDir = path.dirname(session.file);
  const state = await readState(sessionDir);
  const title = str(state.custom_title);
  const forked = title !== undefined && /^(?:Fork|Undo): /.test(title) && typeof state.wire_mtime === 'number';
  const parser = new KimiSession(session.cwd, forked ? { copiedUntil: Math.round((state.wire_mtime as number) * 1000) } : {});
  await eachLine(session.file, (line) => void parser.line(line));
  // Only a session's own log has sub-agents beside it (not a sub-agent's log named on the command line).
  if (path.basename(path.dirname(sessionDir)) !== 'subagents') {
    const subagents = path.join(sessionDir, 'subagents');
    for (const id of (await fs.readdir(subagents).catch(() => [] as string[])).sort()) {
      if (parser.subagentIds.has(id)) continue;
      const file = path.join(subagents, id, 'wire.jsonl');
      if (!(await fs.stat(file).catch(() => null))?.isFile()) continue;
      parser.subagent(id);
      await eachLine(file, (line) => void parser.line(line));
    }
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  return rec;
}
