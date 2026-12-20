import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sqliteQuery, sqliteReader } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, patchFiles, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * GitHub Copilot CLI sessions (`copilot`, npm `@github/copilot`) for a handoff brief, read from the
 * event log Copilot CLI keeps for each session.
 *
 * Adapted from Vibe Atlas's reader (`backend/src/copilot-session.ts`, same authors, MIT), which maps
 * the same log for its recap. The log is not documented as a file format; the shapes below are
 * Copilot CLI's own, read in its published packages:
 *
 * - `@github/copilot@1.0.62` (the last release that ships its JavaScript): `app.js` (where the log
 *   and `workspace.yaml` are written; `plan.md` and `session.db` in the same folder; each event),
 *   `schemas/session-events.schema.json`, and the strings of `prebuilds/linux-x64/runtime.node`
 *   (the tools' input schemas: `update_todo { todos }` "a markdown checklist", `ask_user { question,
 *   choices?, allow_freeform? }` with results "User selected" / "User responded" / "User skipped
 *   question", `ask_user` 2 `{ message, requestedSchema }`; the `todos` table of `session.db`);
 * - `@github/copilot@0.0.345` and `0.0.370`, `index.js`: the older one-file log, `update_todo`;
 * - `@github/copilot-sdk@1.0.34`, `dist/generated/session-events.d.ts`: `shellExecution.exitCode`
 *   and `fileEdits`, added after 1.0.62.
 *
 * Where: `$COPILOT_HOME`, else `~/.copilot` (releases before 1.0 used `$XDG_STATE_HOME/.copilot`
 * when that was set):
 *
 *     <home>/session-state/<id>/events.jsonl   the log (late 2025 on)
 *     <home>/session-state/<id>/workspace.yaml { id, cwd, git_root, name, created_at, updated_at, ... }
 *     <home>/session-state/<id>/session.db     SQLite: the `todos` table plan mode keeps (1.0)
 *     <home>/session-state/<id>.jsonl          the same log, one file (0.0.34x to 0.0.37x): names no folder
 *
 * Each line is `{ type, data, id, timestamp, parentId, agentId? }`. Read: `session.start
 * { sessionId, context?: { cwd } }`, `session.resume` and `session.context_changed` (the folder),
 * `user.message { content, source? }` (a prompt when there is no `source` or it is `user`),
 * `assistant.message { content, toolRequests }`, `tool.execution_start` / `tool.execution_complete
 * { success, result: { content, detailedContent }, error: { code }, shellExecution, fileEdits,
 * toolTelemetry, isUserRequested }`, `tool.user_requested` (a command the person ran with `!`: not
 * the agent's), `system.notification { kind: { type: "shell_completed", shellId, exitCode } }`.
 * Sub-agents (`task`) write into the same log, marked with `agentId` or `data.parentToolCallId`; like
 * Claude Code's sidechains they are not the session's own record and are left out.
 *
 * The plan: the last `update_todo` checklist (`- [x] done`, `- [ ] to do`; `[-]`, `[~]` and `[/]`, which
 * its line pattern also takes, are read as in progress), or, when the agent kept its to-dos in the
 * `todos` table of `session.db` (plan mode: status `pending`, `in_progress`, `done`, `blocked`) and
 * wrote it after its last checklist, that table. Files: `create`, `edit`, `str_replace_editor`
 * (0.0.3xx) and `apply_patch` (Codex's envelope), once they succeeded. Questions: `ask_user` calls
 * that got no answer, and question sentences in the agent's last message. Commands: `bash` and
 * `powershell`, with the exit code, in order, from `shellExecution.exitCode` (1.0.1xx), the line
 * Copilot CLI closes the output with (`<shellId: N completed with exit code N>`; 0.0.3xx `<exited with
 * exit code N>`), or `toolTelemetry.metrics.exit_code`; a command still running after its wait or
 * started in the background takes the exit code a later `read_bash` or `shell_completed` gives.
 * Unknown, never guessed ("outcome not recorded by Copilot CLI"): a call the log has no result for, a
 * call cut off when the session was resumed, a command still running when the log ends or stopped
 * with `stop_bash`, output kept without its exit code. Not runs: a call the person refused or
 * cancelled. A non-zero exit is still `success: true` in the log. Outputs, file contents and
 * reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function time(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

const EDIT = new Set(['create', 'edit', 'str_replace', 'insert', 'str_replace_editor', 'apply_patch']);
const RUN = new Set(['bash', 'powershell']);
const READ_SHELL = new Set(['read_bash', 'read_powershell']);
const STOP_SHELL = new Set(['stop_bash', 'stop_powershell']);
const ASK = new Set(['ask_user', 'ask_user_2']);
/** A marker among the calls: the person typed a prompt here. */
const PROMPT = '\0prompt';

/** The events read; other lines (hooks, usage, deltas, binary assets) are skipped before they are parsed. */
const WANTED = new Set([
  'session.start',
  'session.resume',
  'session.context_changed',
  'user.message',
  'assistant.message',
  'tool.user_requested',
  'tool.execution_start',
  'tool.execution_complete',
  'system.notification',
]);

/** The exit code in the line Copilot CLI closes a command's output with (the last one). */
export function copilotExitMarker(text: string): number | undefined {
  const re = /<(?:shellId: [^<>\n]*? completed|exited|command with (?:id|shellId): [^<>\n]*? exited) with exit code (-?\d+)>/g;
  let found: number | undefined;
  for (let m = re.exec(text); m; m = re.exec(text)) found = Number(m[1]);
  return found;
}

/** The shell a still-running or background command lives in, from the line Copilot CLI wrote. */
function shellIdIn(text: string): { id: string; how: 'running' | 'background' } | undefined {
  const running = /<command with (?:shellId|id): ([^\s<>]+) is still running after\b/.exec(text);
  if (running) return { id: running[1]!, how: 'running' };
  const background = /<command (?:started in background with shellId: ([^\s<>]+)>|with shellId: ([^\s<>]+) moved to background\b)/.exec(text);
  if (background) return { id: (background[1] ?? background[2])!, how: 'background' };
  return undefined;
}

/** An `update_todo` checklist as plan steps: `[x]` done, `[ ]` to do, `[-]` `[~]` `[/]` in progress. */
export function todoChecklist(text: string): PlanStep[] {
  const out: PlanStep[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(?:[-*+]|\d+[.)])[ \t]*\[([ xX\-~/])\][ \t]*(.*?)\s*$/.exec(line);
    if (!m || !m[2]) continue;
    const mark = m[1]!;
    out.push({ step: m[2], status: mark === 'x' || mark === 'X' ? 'completed' : mark === ' ' ? 'pending' : 'in_progress' });
  }
  return out;
}

/** The text of a tool result: the full one kept for display, else the one the model saw, else the error. */
function resultText(done: Record<string, unknown>): string {
  const result = obj(done.result);
  return str(result.detailedContent) ?? str(result.content) ?? str(obj(done.error).message) ?? '';
}

interface Call {
  id: string;
  name: string;
  args: unknown;
  at?: number;
  done?: Record<string, unknown>;
}

/** What the log says later about a command in a shell: its exit code, or that it was stopped. */
interface ShellEnd {
  exit?: number;
  stopped?: boolean;
}

/**
 * One Copilot CLI session log, line by line ({@link line}), then {@link finish} (a command's end can
 * come lines after its call).
 */
export class CopilotSession {
  readonly rec = emptyRecord('copilot');
  /** The folder `session.start` names. */
  startCwd?: string;
  /** When the last `update_todo` and the last `sql` call on the `todos` table were made (to choose the plan). */
  lastChecklist?: number;
  lastTodoTable?: number;
  private base?: string;
  private readonly calls = new Map<string, Call>();
  private readonly personCalls = new Set<string>();
  private readonly shells = new Map<string, ShellEnd>();
  private lastAssistantText = '';
  private seq = 0;

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = this.base = cwd;
  }

  /** One line of the log. True when it was an event. */
  line(text: string): boolean {
    const head = /^\s*\{"type":"([^"]+)"/.exec(text.slice(0, 120));
    if (head && !WANTED.has(head[1]!)) return true;
    const trimmed = text.trim();
    if (!trimmed.startsWith('{')) return false;
    try {
      const entry = obj(JSON.parse(trimmed));
      if (typeof entry.type !== 'string') return false;
      this.event(entry);
      return true;
    } catch {
      return false;
    }
  }

  private resolve(p: string): string {
    return path.resolve(this.base ?? '.', p);
  }

  event(entry: Record<string, unknown>): void {
    const type = String(entry.type);
    const data = obj(entry.data);
    const at = time(entry.timestamp);
    // A sub-agent's events: not the session's own record.
    if (str(entry.agentId) || str(data.parentToolCallId)) return;
    switch (type) {
      case 'session.start': {
        this.rec.id ||= str(data.sessionId) ?? '';
        span(this.rec, time(data.startTime) ?? at);
        const cwd = str(obj(data.context).cwd);
        if (cwd) {
          this.startCwd ??= cwd;
          this.rec.cwd ??= cwd;
          this.base = cwd;
        }
        return;
      }
      case 'session.resume':
      case 'session.context_changed': {
        const cwd = str(obj(data.context).cwd) ?? str(data.cwd);
        if (cwd) this.base = cwd;
        span(this.rec, at);
        return;
      }
      case 'user.message': {
        const source = str(data.source);
        if ((source && source !== 'user') || data.isAutopilotContinuation === true) return;
        const words = typeof data.content === 'string' ? data.content.trim() : '';
        span(this.rec, at);
        // A slash command is the person driving Copilot CLI, not a prompt.
        if (words === '' || words.startsWith('/')) return;
        const said = promptText(words);
        if (said === undefined) return;
        this.rec.prompts.push(said);
        this.lastAssistantText = '';
        // Questions asked before this prompt were answered by it (or set aside).
        this.calls.set(`prompt:${this.rec.prompts.length}`, { id: '', name: PROMPT, args: undefined, at });
        return;
      }
      case 'assistant.message': {
        span(this.rec, at);
        const requests = arr(data.toolRequests).map(obj);
        const text = typeof data.content === 'string' ? data.content : '';
        if (text.trim() || requests.length) this.lastAssistantText = text;
        for (const r of requests) {
          const id = str(r.toolCallId);
          if (!id || this.calls.has(id) || this.personCalls.has(id)) continue;
          this.calls.set(id, { id, name: str(r.name) ?? '', args: r.arguments, at: at ?? undefined });
        }
        return;
      }
      case 'tool.user_requested': {
        const id = str(data.toolCallId);
        if (id) this.personCalls.add(id);
        return;
      }
      case 'tool.execution_start': {
        const id = str(data.toolCallId);
        if (!id || this.personCalls.has(id)) return;
        const seen = this.calls.get(id);
        if (seen) {
          seen.name = str(data.toolName) ?? seen.name;
          seen.args = data.arguments ?? seen.args;
          seen.at = at ?? seen.at;
        } else this.calls.set(id, { id, name: str(data.toolName) ?? '', args: data.arguments, at });
        span(this.rec, at);
        return;
      }
      case 'tool.execution_complete': {
        const id = str(data.toolCallId);
        if (!id) return;
        if (data.isUserRequested === true || this.personCalls.has(id)) {
          this.personCalls.add(id);
          this.calls.delete(id);
          return;
        }
        const call = this.calls.get(id);
        if (!call) return;
        call.done = data;
        call.at = at ?? call.at;
        span(this.rec, at);
        return;
      }
      case 'system.notification': {
        const kind = obj(data.kind);
        if (kind.type === 'shell_completed' && str(kind.shellId)) {
          const end = this.shell(String(kind.shellId));
          end.exit ??= num(kind.exitCode);
        }
        return;
      }
    }
  }

  private shell(id: string): ShellEnd {
    let end = this.shells.get(id);
    if (!end) this.shells.set(id, (end = {}));
    return end;
  }

  private file(p: string, change: FileChange): void {
    const file = this.resolve(p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? change));
  }

  finish(): SessionRecord {
    const rec = this.rec;
    // First what read_bash / stop_bash say about commands started earlier.
    for (const call of this.calls.values()) {
      const shellId = str(obj(call.args).shellId) ?? str(obj(call.args).sessionId);
      if (!shellId || !call.done) continue;
      if (READ_SHELL.has(call.name)) {
        const exit = copilotExitMarker(resultText(call.done));
        if (exit !== undefined) this.shell(shellId).exit = exit;
      } else if (STOP_SHELL.has(call.name) && call.done.success !== false) {
        const end = this.shell(shellId);
        if (end.exit === undefined) end.stopped = true;
      }
    }
    const asks: { questions: string[]; open: boolean }[] = [];
    for (const call of this.calls.values()) {
      // A prompt, or the agent going on with another tool: whatever it asked before was answered (or set aside).
      if (call.name === PROMPT || !ASK.has(call.name)) asks.length = 0;
      if (call.name === PROMPT) continue;
      this.seq++;
      rec.toolCalls++;
      const args = obj(call.args);
      const done = call.done;
      const ok = done !== undefined && done.success !== false;
      if (call.name === 'update_todo') {
        const todos = typeof call.args === 'string' ? call.args : str(args.todos);
        if (todos && ok) {
          rec.plan = todoChecklist(todos);
          rec.planTool = 'update_todo';
          this.lastChecklist = call.at ?? this.seq;
        }
        continue;
      }
      if (call.name === 'sql' && /\btodos\b/i.test(str(args.query) ?? '') && ok) {
        this.lastTodoTable = call.at ?? this.seq;
        continue;
      }
      if (ASK.has(call.name)) {
        const q = str(args.question) ?? str(args.message);
        if (!q) continue;
        // Unanswered: the log ends while it waits, the person skipped or declined it.
        const answer = done ? resultText(done) : '';
        const open = !done || done.success === false || /^User skipped\b/.test(answer);
        asks.push({ questions: [q.trim()], open });
        continue;
      }
      if (call.name === 'apply_patch') {
        const text = typeof call.args === 'string' ? call.args : (str(args.input) ?? str(args.patch) ?? '');
        const written = new Set(arr(done?.fileEdits).map((e) => str(obj(e).path)).filter((p): p is string => !!p).map((p) => this.resolve(p)));
        for (const f of patchFiles(text)) if (ok || written.has(this.resolve(f.path))) this.file(f.path, f.change);
        continue;
      }
      if (EDIT.has(call.name)) {
        // Refused, failed, or the session ended first: nothing was written.
        if (!ok) continue;
        const p = str(args.path);
        const command = call.name === 'str_replace_editor' ? str(args.command) : call.name;
        if (!p || command === 'view' || command === 'undo_edit') continue;
        // `create` refuses a file that exists: one it made is new.
        this.file(p, command === 'create' ? 'created' : 'edited');
        continue;
      }
      if (RUN.has(call.name)) this.run(call);
    }
    rec.questions = [...asks.filter((a) => a.open).flatMap((a) => a.questions), ...questionsIn(this.lastAssistantText)].slice(-5);
    addCommandFiles(rec);
    return rec;
  }

  private run(call: Call): void {
    const args = obj(call.args);
    const command = str(args.command);
    if (!command) return;
    const unknown = (): void => void this.rec.commands.push({ command, failed: false, unrecorded: true });
    const ended = (exit: number | undefined, failed = exit !== undefined && exit !== 0): void =>
      void this.rec.commands.push({ command, failed, ...(exit !== undefined && failed ? { exit } : {}) });
    const later = (id: string | undefined): ShellEnd | undefined => (id ? this.shells.get(id) : undefined);
    const after = (end: ShellEnd | undefined): void => (end?.exit !== undefined ? ended(end.exit) : unknown());
    const asked = str(args.shellId) ?? str(args.sessionId);
    const done = call.done;
    if (!done) return after(later(asked)); // no result: only a later notification can say how it ended
    const text = resultText(done);
    if (done.success === false) {
      const code = str(obj(done.error).code);
      if (code === 'denied' || code === 'rejected' || code === 'cancelled') return; // never ran
      if (code === 'interrupted') return unknown();
      if (code === 'timeout') return ended(undefined, true);
      const exit = num(obj(done.shellExecution).exitCode) ?? copilotExitMarker(text);
      return ended(exit, true);
    }
    const exit = num(obj(done.shellExecution).exitCode) ?? copilotExitMarker(text) ?? num(obj(obj(done.toolTelemetry).metrics).exit_code);
    if (exit !== undefined) return ended(exit);
    const shell = shellIdIn(text);
    const background = args.mode === 'async' || args.async === true || args.detach === true;
    if (shell || background) return after(later(shell?.id ?? asked ?? str(obj(obj(done.result).structuredContent).shellId)));
    return unknown(); // output kept without its exit code
  }
}

/** Parse a whole Copilot CLI log held in memory (tests, small files). */
export function parseCopilotSession(text: string, cwd?: string): SessionRecord {
  const parser = new CopilotSession(cwd);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/**
 * Copilot CLI's state folders: `$COPILOT_HOME` (Copilot CLI's own setting) when set, else
 * `~/.copilot` and, for releases before 1.0, `$XDG_STATE_HOME/.copilot`.
 */
export function copilotHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.COPILOT_HOME) return [path.resolve(env.COPILOT_HOME)];
  const homes = [path.join(env.HOME || os.homedir(), '.copilot')];
  if (env.XDG_STATE_HOME) homes.push(path.join(env.XDG_STATE_HOME, '.copilot'));
  return [...new Set(homes.map((h) => path.resolve(h)))];
}

/** The top-level `key: value` scalars of a `workspace.yaml` (Copilot CLI writes flat YAML). */
export function workspaceFields(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const m = /^([A-Za-z_][\w-]*):[ \t]*(.*?)[ \t]*\r?$/.exec(raw);
    if (!m) continue;
    let value = m[2]!;
    if (value === '' || value === '~' || value === 'null' || /^[|>][+-]?\d*$/.test(value)) continue;
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        value = value.slice(1, -1);
      }
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) value = value.slice(1, -1).replaceAll("''", "'");
    else value = value.replace(/\s+#.*$/, '');
    out[m[1]!] = value;
  }
  return out;
}

/** The first event of a log (`session.start`), from its first 64 KB. */
async function firstEvent(file: string): Promise<Record<string, unknown> | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const newline = text.indexOf('\n');
    return obj(JSON.parse(newline >= 0 ? text.slice(0, newline) : text));
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Whether a file is a Copilot CLI log (its first line is `session.start` from `copilot-agent`): its id and folder. */
export async function copilotSessionFile(file: string): Promise<{ id?: string; cwd?: string } | null> {
  const first = await firstEvent(file);
  if (!first || first.type !== 'session.start') return null;
  const data = obj(first.data);
  if (data.producer !== 'copilot-agent' && !(typeof data.copilotVersion === 'string' && typeof data.sessionId === 'string')) return null;
  return { id: str(data.sessionId), cwd: str(obj(data.context).cwd) };
}

/**
 * The Copilot CLI sessions that ran in `root` or a folder inside it (by the folder `workspace.yaml`
 * or the log's `session.start` names), newest first; a session folder beats a one-file log of the
 * same id. The one-file logs of 0.0.343 to 0.0.37x name no folder and are not found here
 * (`--from-session <file>` reads them).
 */
export async function findCopilotSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const inside = (dir: string): boolean => roots.some((r) => within(path.resolve(dir), r));
  const found = new Map<string, SessionFile & { dir: boolean }>();
  for (const home of copilotHomes(env)) {
    const state = path.join(home, 'session-state');
    for (const entry of await fs.readdir(state, { withFileTypes: true }).catch(() => [])) {
      let file: string;
      let id: string;
      let cwd: string | undefined;
      const dir = entry.isDirectory();
      if (dir) {
        file = path.join(state, entry.name, 'events.jsonl');
        const yaml = workspaceFields(await fs.readFile(path.join(state, entry.name, 'workspace.yaml'), 'utf8').catch(() => ''));
        id = yaml.id || entry.name;
        cwd = str(yaml.cwd);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        file = path.join(state, entry.name);
        id = entry.name.slice(0, -'.jsonl'.length);
      } else continue;
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      if (!cwd) {
        const first = await copilotSessionFile(file);
        if (!first) continue;
        cwd = first.cwd;
        id = first.id ?? id;
      }
      if (!cwd || !inside(cwd)) continue;
      const seen = found.get(id);
      if (seen && (seen.dir || !dir)) continue;
      found.set(id, { agent: 'copilot', id, file, modified: stat.mtimeMs, cwd, dir });
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified).map(({ dir: _dir, ...s }) => s);
}

// ---------------------------------------------------------------------------------------------
// Reading one session

const TABLE_STATUS: Record<string, StepStatus> = { done: 'completed', in_progress: 'in_progress', pending: 'pending', blocked: 'pending' };

/**
 * The to-dos plan mode keeps in `session.db` (`todos (id, title, description, status)`, in the order
 * they were made, as Copilot CLI lists them); a blocked one is pending, marked "(blocked)". Empty
 * when there is no table, no rows, or no SQLite reader here.
 */
async function todoTable(file: string, env: NodeJS.ProcessEnv): Promise<PlanStep[]> {
  if (!(await fs.stat(file).catch(() => null))?.isFile() || !(await sqliteReader(env))) return [];
  try {
    const rows = await sqliteQuery(file, 'SELECT title, status FROM todos ORDER BY created_at, rowid', [], env);
    return rows.flatMap((r) => {
      const title = str(r.title);
      const status = String(r.status ?? 'pending');
      return title ? [{ step: status === 'blocked' ? `${title.trim()} (blocked)` : title.trim(), status: TABLE_STATUS[status] ?? 'pending' }] : [];
    });
  } catch {
    return [];
  }
}

/** Read one Copilot CLI session: its log, line by line, and the to-dos in `session.db` beside it. */
export async function readCopilotSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const parser = new CopilotSession(session.cwd);
  const handle = await fs.open(session.file, 'r');
  try {
    let rest = '';
    for await (const chunk of handle.createReadStream({ encoding: 'utf8' })) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) parser.line(line);
    }
    if (rest.trim()) parser.line(rest);
  } finally {
    await handle.close().catch(() => undefined);
  }
  const rec = parser.finish();
  if (path.basename(session.file) === 'events.jsonl') {
    // Plan mode keeps its to-dos in session.db: they are the plan when written after the last checklist.
    const table = await todoTable(path.join(path.dirname(session.file), 'session.db'), env);
    const newer = parser.lastChecklist === undefined || (parser.lastTodoTable !== undefined && parser.lastTodoTable >= parser.lastChecklist);
    if (table.length > 0 && newer) {
      rec.plan = table;
      rec.planTool = 'the todos table in session.db';
    }
  }
  rec.id ||= session.id;
  if (!rec.cwd && parser.startCwd) rec.cwd = parser.startCwd;
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}
