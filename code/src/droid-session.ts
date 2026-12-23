import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { addCommandFiles, emptyRecord, folderAliases, patchFiles, promptText, questionsIn, span, stepStatus } from './session.js';
import type { CommandRun, FileChange, SessionFile, SessionRecord } from './session.js';

/**
 * Factory Droid CLI sessions (Factory's terminal coding agent, the `droid` command; npm `@factory/cli` 1.40.0) for a
 * handoff brief, read from the JSONL transcript it writes for each session.
 *
 * Written for Baton from the published package (`@factory/cli` 1.40.0; its platform binary `@factory/cli-darwin-arm64`
 * 1.40.0's strings), the TypeScript SDK (`@factory/droid-sdk` 0.12.0, `FactoryDroidMessageSchema` and the session
 * todo list), and the docs (docs.factory.com: `droid-cli/settings`, `harness/mcp`, `harness/agents-md`,
 * `enterprise/droid-session-data`, `droid-cli/cli-reference`). Factory Droid CLI was not installed or run and no
 * session was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Home: `$BATON_DROID_DIR` (Baton's own setting, for tests and unusual installs) replaces the Factory home; else
 *   `$FACTORY_HOME_OVERRIDE` when non-empty moves it (resolved; the binary's environment list names it and its sandbox
 *   message says "Move the Factory home (FACTORY_HOME_OVERRIDE)"); else `~/.factory` (`%USERPROFILE%\.factory` on
 *   Windows; docs, `droid-cli/settings`). Dev builds use `.factory-dev` (the binary's `factoryDirName`); this reads
 *   `.factory` only.
 * - Sessions folder: `$FACTORY_SESSIONS_HOME` when non-empty (resolved), else `<home>/sessions`.
 * - Where: `<sessions>/<project-dir>/<uuid>.jsonl`, and the older flat `<sessions>/<uuid>.jsonl` (the binary: "a
 *   session that moved between layouts is at a new path under the same id"; droidview 0.1.3 scans both).
 *   `<project-dir>` is a sanitised working-folder name (`sanitizePathToDirectoryName`, `sessionProjectKey` in the
 *   binary); the transformation is compiled bytecode, so this reader does not rebuild it: it matches the summary
 *   line's `cwd` (or `lastCwd`) against the checkout. `<uuid>.settings.json` sits beside the transcript (model,
 *   reasoning effort, token usage; not read).
 * - The transcript is JSONL. Line 1 is the summary `{ "type": "session_start", "sessionId"?, "cwd"?, "lastCwd"?,
 *   "title"?, "callingSessionId"?, "callingToolUseId"?, "isSessionTitleManuallySet"?, ... }`; a file whose first
 *   line (in its first 64 KB) is not `session_start` is not a Factory Droid transcript. Then
 *   `{ "type": "message", "message": Message }` records, whole messages (not streams): `Message` is
 *   `{ id, role: "user" | "assistant" | "tool" | "system", content: Block[], createdAt, updatedAt, parentId?, seq?,
 *   modelId?, visibility?: "both" | "llm_only" | "user_only", hookEventName?, systemNotice?, ... }` (the SDK's
 *   `FactoryDroidMessageSchema`; `createdAt` / `updatedAt` are Unix ms). Blocks are Anthropic-shaped: `text { text }`,
 *   `image`, `thinking`, `redacted_thinking`, `tool_use { id, name, input }`, `tool_result { toolUseId, content,
 *   isError? }` (also written `tool_use_id` / `is_error`), `document`.
 *   - A message with `hookEventName` is a hook run logged as a message, not the conversation.
 *   - A `user` message with `visibility` `llm_only` (context the CLI injected) or `user_only` (shown to the person,
 *     never typed by them), or `systemNotice: true`, is not the person's prompt.
 *   - Droid's `AskUser` is queued: its result says the answers will arrive later as a user message naming the call
 *     (`Answered queued questions (AskUser call <id>): ...`, or Dismissed / Superseded / Withdrawn), which is a UI
 *     message, not a prompt, and closes the question.
 *   - `agent_turn_outcome`, `compaction_state`, `message_reaction` and other metadata records, and torn lines, are
 *     skipped (the CLI's own reader skips lines it cannot decode).
 * - Tools (the binary's tool-name list): `Execute` (the shell: `{ command, description?, timeout?, background? }`; a
 *   failed run states its exit code in the result: "Exit code N" / "exit code: N"; a background run or a call with no
 *   result is not recorded), `Read`, `Create` (`{ file_path, content }`), `Edit` (`{ file_path, old_str, new_str,
 *   change_all? }`), `MultiEdit`, `ApplyPatch` (`{ patch }`, the `*** Begin Patch` envelope), `Grep`, `Glob`, `LS`,
 *   `TodoWrite` (`{ todos: [{ id, content, status: pending | in_progress | completed, priority }] }`, the whole list
 *   each call; the SDK's `SessionTodoItem`), `AskUser` (`{ questions: [{ question, topic, options, ... }] }`), and the
 *   rest (`Task`, `Skill`, `Script`, `WebSearch`, MCP tools, ...), which count as tool calls.
 *
 * What the transcript does not have: the files an MCP server or a sub-agent changed (sub-agent lineage,
 * `callingSessionId` / `callingToolUseId`, is not read), and the reasoning or tool output bodies (never read).
 */

type Env = Record<string, string | undefined>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A time in Unix ms: Droid's `createdAt` / `updatedAt` are numbers; an ISO string is taken too. */
function msOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * Factory Droid's home folder: `$BATON_DROID_DIR` (Baton's own, for tests and unusual installs) replaces it; else
 * `$FACTORY_HOME_OVERRIDE` when non-empty (resolved; the binary's own override); else `~/.factory`
 * (`%USERPROFILE%\.factory` on Windows).
 */
export function droidHome(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ours = str(env.BATON_DROID_DIR);
  if (ours) return p.resolve(ours);
  const override = str(env.FACTORY_HOME_OVERRIDE);
  if (override) return p.resolve(override);
  return p.join(homeOf(env, platform), '.factory');
}

/** The folder Factory Droid keeps transcripts in: `$FACTORY_SESSIONS_HOME` when non-empty (resolved), else `<home>/sessions`. */
export function droidSessionsDir(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const given = str(env.FACTORY_SESSIONS_HOME);
  if (given) return p.resolve(given);
  return p.join(droidHome(env, platform), 'sessions');
}

/** The text of a tool result's `content`: a string, or `{ type: "text", text }` parts. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => str(obj(p).text) ?? '').join('\n');
  return '';
}

/** An exit code an `Execute` result states: "Exit code N", or "exit code: N" (Droid's failed-command line). */
function exitCodeOf(text: string): number | undefined {
  const m = /(?:^|\n)\s*(?:Error:\s*)?(?:Exit code:?|exit code:?)\s*(\d+)\b/i.exec(text.slice(0, 1000));
  return m ? Number(m[1]) : undefined;
}

/** A queued AskUser answer the UI writes as a user message: `Answered queued questions (AskUser call <id>): ...` (or Dismissed / Superseded / Withdrawn). */
const ASK_ANSWER = /^(Answered|Dismissed|Superseded|Withdrawn) queued questions \(AskUser call ([^)]+)\):/;

const DROID_EDIT_KIND: Record<string, FileChange> = { Create: 'created', Edit: 'edited', MultiEdit: 'edited' };

interface Call {
  id: string;
  name: string;
  input: Record<string, unknown>;
  at?: number;
  result?: { text: string; isError: boolean };
  resultAt?: number;
}

/** Parses a Factory Droid transcript one line at a time ({@link line}, then {@link finish}). */
export class DroidSession {
  readonly rec: SessionRecord;
  private readonly fallbackCwd?: string;
  private workingDir?: string;
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();
  /** Create / Edit / MultiEdit calls by id, applied when their result is not an error. */
  private readonly pendingEdits = new Map<string, { file: string; change: FileChange }>();
  /** ApplyPatch calls by id: their envelope's files. */
  private readonly pendingPatches = new Map<string, { path: string; change: FileChange }[]>();
  /** TodoWrite calls by id: the whole list, applied when the call succeeds. */
  private readonly pendingTodos = new Map<string, { step: string; status: ReturnType<typeof stepStatus> }[]>();
  /** AskUser calls waiting for an answer, by call id. */
  private readonly asks = new Map<string, string[]>();
  private lastAssistantText = '';

  constructor(cwd?: string) {
    this.rec = emptyRecord('droid');
    this.fallbackCwd = cwd;
    if (cwd) this.rec.cwd = cwd;
  }

  private resolve(file: string): string {
    return path.resolve(this.workingDir ?? this.fallbackCwd ?? process.cwd(), file);
  }

  line(text: string): void {
    const line = text.trim();
    if (line === '' || line[0] !== '{') return;
    let record: Record<string, unknown>;
    try {
      record = obj(JSON.parse(line));
    } catch {
      return;
    }
    const type = str(record.type);
    if (type === 'session_start') {
      const id = str(record.sessionId);
      if (id && !this.rec.id) this.rec.id = id;
      const dir = str(record.cwd) ?? str(record.lastCwd);
      if (dir) {
        this.workingDir = dir;
        this.rec.cwd = dir;
      }
      return;
    }
    if (type === 'message') this.message(obj(record.message));
    // agent_turn_outcome, compaction_state, message_reaction and other metadata records: no tools, no prompt.
  }

  private message(m: Record<string, unknown>): void {
    if (Object.keys(m).length === 0) return;
    // Hook runs are logged as messages; they are not the conversation.
    if (m.hookEventName !== undefined) return;
    const at = msOf(m.createdAt) ?? msOf(m.updatedAt);
    span(this.rec, at);
    const role = str(m.role);
    const blocks = arr(m.content).map(obj);
    if (role === 'user' || role === 'tool') {
      const visibility = str(m.visibility);
      const human = role === 'user' && visibility !== 'llm_only' && visibility !== 'user_only' && m.systemNotice !== true;
      const texts: string[] = [];
      for (const block of blocks) {
        if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
        else if (block.type === 'tool_result') {
          const id = str(block.toolUseId) ?? str(block.tool_use_id);
          if (id) this.result(id, block.isError === true || block.is_error === true, resultText(block.content ?? block.modelContent ?? block.displayContent), at);
        }
      }
      if (!human) return;
      const raw = texts.join('\n');
      const answer = ASK_ANSWER.exec(raw.trim());
      if (answer) {
        // The UI's message carrying the person's answer to a queued AskUser call: not something they typed.
        this.asks.delete(answer[2]!);
        return;
      }
      const text = promptText(raw);
      if (text === undefined) return;
      this.rec.prompts.push(text);
      this.lastAssistantText = '';
      return;
    }
    if (role !== 'assistant') return;
    const said: string[] = [];
    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string') said.push(block.text);
      if (block.type !== 'tool_use') continue;
      this.rec.toolCalls++;
      const name = str(block.name) ?? '';
      const input = obj(block.input);
      const id = str(block.id) ?? `call-${this.rec.toolCalls}`;
      const call: Call = { id, name, input, ...(at !== undefined ? { at } : {}) };
      this.calls.push(call);
      this.byId.set(id, call);
      const file = str(input.file_path) ?? str(input.path);
      if (DROID_EDIT_KIND[name] && file) this.pendingEdits.set(id, { file, change: DROID_EDIT_KIND[name]! });
      else if (name === 'ApplyPatch') {
        const patch = str(input.patch) ?? str(input.input) ?? '';
        this.pendingPatches.set(id, patchFiles(patch));
      } else if (name === 'TodoWrite' && Array.isArray(input.todos)) {
        this.pendingTodos.set(
          id,
          (input.todos as unknown[]).flatMap((t) => {
            const todo = obj(t);
            const step = str(todo.content) ?? str(todo.activeForm);
            return step ? [{ step, status: stepStatus(todo.status) }] : [];
          }),
        );
      } else if (name === 'AskUser' && Array.isArray(input.questions)) {
        const qs = (input.questions as unknown[]).flatMap((q) => {
          const question = str(obj(q).question) ?? str(obj(q).topic);
          return question ? [question] : [];
        });
        if (qs.length) this.asks.set(id, qs);
      }
    }
    const text = said.join('\n');
    if (text.trim() !== '') this.lastAssistantText = text;
  }

  private result(id: string, isError: boolean, text: string, at: number | undefined): void {
    const call = this.byId.get(id);
    if (call) {
      call.result = { text, isError };
      call.resultAt = at ?? call.at;
    }
    if (isError) {
      // A failed call changed nothing and asked nothing.
      this.pendingEdits.delete(id);
      this.pendingPatches.delete(id);
      this.pendingTodos.delete(id);
      this.asks.delete(id);
      return;
    }
    const edit = this.pendingEdits.get(id);
    if (edit) {
      this.pendingEdits.delete(id);
      const file = this.resolve(edit.file);
      if (!this.rec.files.has(file)) this.rec.files.set(file, edit.change);
      return;
    }
    const patch = this.pendingPatches.get(id);
    if (patch) {
      this.pendingPatches.delete(id);
      for (const f of patch) {
        const file = this.resolve(f.path);
        const had = this.rec.files.get(file);
        if (f.change === 'deleted') this.rec.files.set(file, 'deleted');
        else if (had === undefined) this.rec.files.set(file, f.change);
        else if (had !== 'deleted') this.rec.files.set(file, had === 'created' ? 'created' : f.change);
      }
      return;
    }
    const todos = this.pendingTodos.get(id);
    if (todos) {
      this.pendingTodos.delete(id);
      this.rec.plan = todos;
      this.rec.planTool = 'TodoWrite';
      return;
    }
    if (this.asks.has(id)) {
      // AskUser is queued: "Queued. ..." means the answer will arrive later as a user message naming the call.
      if (!/^Queued\b/i.test(text.trim())) this.asks.delete(id);
    }
  }

  finish(): SessionRecord {
    // Commands: the call's arguments are the command; how it ended comes from its result.
    for (const call of this.calls) {
      if (call.name !== 'Execute') continue;
      const command = str(call.input.command);
      if (!command) continue;
      const background = call.input.background === true;
      const run: CommandRun = background || !call.result ? { command, failed: false, unrecorded: true } : { command, failed: false };
      if (call.result && !background) {
        const exit = exitCodeOf(call.result.text);
        run.failed = call.result.isError || (exit !== undefined && exit !== 0);
        if (exit !== undefined && run.failed) run.exit = exit;
      }
      this.rec.commands.push(run);
    }
    addCommandFiles(this.rec);
    this.rec.questions = [...[...this.asks.values()].flat(), ...questionsIn(this.lastAssistantText)].slice(-5);
    return this.rec;
  }
}

/** Parse a Factory Droid transcript held in memory (tests, small files). */
export function parseDroidSession(text: string, cwd?: string): SessionRecord {
  const parser = new DroidSession(cwd);
  for (const line of text.split('\n')) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/** The largest first line read while looking for the session summary (droidview's FIRST_LINE_MAX). */
const FIRST_LINE_MAX = 64 * 1024;

/**
 * The transcript's first line, when it is Factory Droid's session summary (`type: "session_start"`). Reads at most the
 * first 64 KB, so it is cheap enough to run on every `.jsonl` in the sessions folder.
 */
async function readStart(file: string): Promise<Record<string, unknown> | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(FIRST_LINE_MAX);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead === 0) return undefined;
    const text = buffer.toString('utf8', 0, bytesRead);
    const nl = text.indexOf('\n');
    const first = (nl >= 0 ? text.slice(0, nl) : bytesRead < FIRST_LINE_MAX ? text : '').trim();
    if (first === '' || first[0] !== '{') return undefined;
    const record = obj(JSON.parse(first));
    return record.type === 'session_start' ? record : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Every `*.jsonl` directly under `sessions` and one folder below it, with its mtime. */
async function transcriptFiles(sessions: string): Promise<{ id: string; file: string; modified: number }[]> {
  const out: { id: string; file: string; modified: number }[] = [];
  const add = async (file: string) => {
    const base = path.basename(file);
    if (!base.endsWith('.jsonl') || base === '.jsonl') return;
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size === 0) return;
    out.push({ id: base.slice(0, -'.jsonl'.length), file, modified: stat.mtimeMs });
  };
  for (const entry of await fs.readdir(sessions, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(sessions, entry.name);
    if (entry.isFile()) await add(full);
    else if (entry.isDirectory()) {
      for (const inner of await fs.readdir(full, { withFileTypes: true }).catch(() => [])) {
        if (inner.isFile()) await add(path.join(full, inner.name));
      }
    }
  }
  return out;
}

/**
 * The Factory Droid sessions recorded for `root` (the folder as given and its real path): transcripts whose summary
 * line names one of its aliases as `cwd` (or `lastCwd`), newest first. Both layouts are read:
 * `<sessions>/<project-dir>/<uuid>.jsonl` and the older flat `<sessions>/<uuid>.jsonl`.
 */
export async function findDroidSessions(root: string | string[], env: Env = process.env): Promise<SessionFile[]> {
  const wanted = new Map<string, string>();
  for (const r of folderAliases(root)) wanted.set(path.resolve(r), path.resolve(Array.isArray(root) ? root[0]! : root));
  const found: SessionFile[] = [];
  for (const entry of await transcriptFiles(droidSessionsDir(env))) {
    const start = await readStart(entry.file);
    if (!start) continue;
    const folder = str(start.cwd) ?? str(start.lastCwd);
    if (!folder) continue;
    let resolved = path.resolve(folder);
    let match = wanted.get(resolved);
    if (!match) {
      const real = await fs.realpath(resolved).catch(() => resolved);
      match = wanted.get(real);
    }
    if (!match) continue;
    found.push({ agent: 'droid', id: entry.id, file: entry.file, modified: entry.modified, cwd: match });
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/**
 * The Factory Droid session a file path names, when it is one: a `.jsonl` directly in `<sessions>/` or one folder
 * below it whose first line is Droid's `session_start` summary. A session's `<uuid>.settings.json` is not a transcript.
 */
export async function droidSessionAt(file: string, env: Env = process.env): Promise<{ id: string; cwd?: string } | undefined> {
  if (!file.toLowerCase().endsWith('.jsonl')) return undefined;
  const sessions = path.resolve(droidSessionsDir(env));
  const resolved = path.resolve(file);
  const rel = path.relative(sessions, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  const parts = rel.split(path.sep);
  if (parts.length < 1 || parts.length > 2) return undefined;
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return undefined;
  const base = parts[parts.length - 1]!;
  if (!base.endsWith('.jsonl') || base === '.jsonl') return undefined;
  const start = await readStart(resolved);
  if (!start) return undefined;
  const cwd = str(start.cwd) ?? str(start.lastCwd);
  return { id: base.slice(0, -'.jsonl'.length), ...(cwd ? { cwd } : {}) };
}

/** Read a Factory Droid transcript from disk, one line at a time. */
export async function readDroidSession(session: SessionFile): Promise<SessionRecord> {
  const parser = new DroidSession(session.cwd);
  const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line) parser.line(line);
  const rec = parser.finish();
  rec.agent = 'droid';
  rec.id ||= session.id;
  rec.cwd ??= session.cwd;
  return rec;
}
