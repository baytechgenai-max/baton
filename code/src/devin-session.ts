import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { addCommandFiles, emptyRecord, folderAliases, patchFiles, promptText, questionsIn, span, stepStatus, within } from './session.js';
import type { CommandRun, FileChange, SessionFile, SessionRecord } from './session.js';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader, sqliteTables } from './sqlite-read.js';

/**
 * Devin CLI sessions (Cognition's terminal coding agent, the `devin` command, npm `devin` 3000.18.2; "Devin for
 * Terminal", the Devin Local agent that carries over Windsurf/Cascade's controls) for a handoff brief, read from the
 * session history it keeps on disk.
 *
 * Pinned read-only from the published package (`devin` 3000.18.2, platform binary `devin-darwin-arm64` 3000.18.2's
 * strings), its docs (docs.devin.ai/cli: Configuration, Rules & AGENTS.md, MCP Configuration, Commands & Flags) and a
 * session of its own made here in a scratch home through its ACP server (`devin acp`: initialize, session/new,
 * session/prompt — the login gate stops the turn, but the store is written first). No account was used and no real
 * session was read.
 *
 * - Data folder: `$BATON_DEVIN_DIR` (Baton's own, for tests and unusual installs) replaces the base data folder; else
 *   `$DEVIN_SESSIONS_DIR` when non-empty (the CLI's own override; resolved — the error message "set DEVIN_SESSIONS_DIR
 *   to a directory on local disk" names it); else `$XDG_DATA_HOME/devin` or `~/.local/share/devin` on macOS and Linux
 *   (seen: `~/.local/share/devin/cli/sessions.db`; summaries in `~/.local/share/devin/summaries`), and
 *   `%LOCALAPPDATA%\devin` on Windows (`~/AppData/Local/devin` when LOCALAPPDATA is unset). The CLI keeps its state in
 *   the `cli` folder below: `cli/sessions.db`, `cli/sessions/`, `cli/prompt_history.jsonl`, `cli/session_locks/`,
 *   `cli/logs/`.
 * - Two stores, both read:
 *   - the folder store (`session_store: "files"`, or `DEVIN_SESSION_STORE=files`): `<cli>/sessions/<id>/meta.json`
 *     and `<id>/log.jsonl`;
 *   - the SQLite store (`session_store: "sqlite"`, the default in 3000.18.2): `<cli>/sessions.db`, tables `sessions`
 *     (`id`, `working_directory`, `backend_type`, `model`, `agent_mode`, `created_at`, `last_activity_at` (Unix
 *     seconds), `title`, `hidden`, `main_chain_id`, `cogs_json`, `workspace_dirs`, `metadata`), `message_nodes`
 *     (`session_id`, `node_id`, `parent_node_id`, `chat_message` JSON, `created_at`, `metadata` JSON),
 *     `prompt_history`, `tool_call_state` (not read: the messages carry the calls).
 * - `meta.json` is `{ v: 1, id, working_directory, backend_type: "windsurf", model, agent_mode, created_at,
 *   last_activity_at, title, hidden, main_chain_id, cogs_json, ... }` (Unix seconds). A hidden session is not listed.
 * - `log.jsonl` lines are `{ "kind": "node", "at": <Unix seconds>, "node": { "id", "parent_id", "metadata", "message" } }`.
 *   A node's `metadata` carries `summarized_from`, `num_tokens_preceding`, `is_system_prefix` and `extensions`
 *   (compaction records `compact/prior_node_ids`). The SQLite store keeps the same node as a `message_nodes` row.
 * - `message` (`ChatMessageInner`): `{ message_id, role: "system" | "user" | "assistant" | "tool", content, images?,
 *   media?, tool_call_id?, tool_calls?, reasoning_details?, metadata? }`. `metadata` (`ChatMessageMetadataInner`):
 *   `num_tokens`, `is_user_input`, `request_id`, `metrics`, `finish_reason`, `extensions`, `created_at` (ISO time),
 *   `from_event_id`, `telemetry`, ... A compaction copies messages under a new node with the same `message_id`; they
 *   are read once (by `message_id`). A `system` message is context, never a prompt. A `user` message is the person's
 *   prompt only when `metadata.is_user_input === true` (seen: the person's prompt has it; injected context does not).
 * - Assistant messages: `content` (the text) and `tool_calls` (`DevinToolCall`: `{ id, function: { name, arguments } }`,
 *   the OpenAI shape; a `{ id, name, arguments }` call and an Anthropic-shaped `{ id, name, input }` one are taken too;
 *   `arguments` is a JSON string or an object). A tool result is a `tool` message with `tool_call_id` and `content`
 *   (a string, or text parts).
 * - Tools (the binary's tool list): `exec` (the shell; `{ command, workdir?, run_in_background?, ... }`; its result
 *   text has `Exit code: N`, and the result metadata may carry `chisel/terminal_output.exit_code` or
 *   `cognition.ai/exitCode`), `shell_command` (the older name; `{ command }`), `read`, `edit` (`{ file_path,
 *   old_string, new_string, replace_all }`), `write` (`{ file_path, content }`), `apply_patch` (`{ patch }`, the
 *   `*** Begin Patch` envelope), `multi_edit` (`{ file_path, edits }`), `notebook_edit` (`{ notebook_path, ... }`),
 *   `grep`, `glob`, `todo_write` (`{ todos: [{ content, status: pending | in_progress | completed }] }`), `update_plan`
 *   (`{ explanation, plan: [{ step, status }] }`), `ask_user_question` (`{ questions: [{ question, header, options:
 *   [{ label, description }], multi_select }], answers? }`), `exit_plan_mode`, `web_search`, `mcp_call_tool`, and the
 *   rest, counted as tool calls. `ask_user_question` is open when it has no `answers` and its call has no result.
 * - Brief: docs.devin.ai/cli, Rules & AGENTS.md: AGENTS.md at the project root (and AGENTS.local.md, AGENT.md,
 *   .windsurfrules, CLAUDE.md), and rules under `.devin/rules/*.md` (frontmatter `trigger: always_on`) and
 *   `.devin/global_rules.md`, read at session start. So the brief goes to `.devin/rules/baton-handoff.md` with
 *   `trigger: always_on`, or `.baton/handoff.md` when the person has their own.
 * - MCP: user `~/.config/devin/mcp_config.json` (`%APPDATA%\devin\mcp_config.json` on Windows); project
 *   `.devin/mcp_config.local.json` (gitignored; the default scope of `devin mcp add`) or `.devin/mcp_config.json`
 *   (shared). `{ "mcpServers": { name: { command, args, env?, disabled?, url?, transport?, headers?,
 *   oauthClientId?, oauthClientSecret?, oauthResource?, oauthScopes?, disabledTools? } } }`.
 * - Shell marker: none found (the binary's environment list names `DEVIN_PROJECT_DIR` for hook scripts, not a
 *   per-shell marker), so `callingAgent` does not name it; `baton resume --agent devin` does.
 *
 * What is not read: `cogs_json`, `tool_call_state`, `prompt_history`, the summaries, reasoning blocks, images, tool
 * output bodies (only the exit code and whether a run failed).
 */

type Env = Record<string, string | undefined>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A time in Unix ms from seconds (Devin's `at`, `created_at`, `last_activity_at`) or ms, or an ISO string. */
function msOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v > 1e12 ? v : v * 1000;
  if (typeof v === 'string' && v.trim() !== '') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * Devin CLI's base data folder (its `cli/` folder sits below): `$BATON_DEVIN_DIR` (Baton's own, for tests and
 * unusual installs) replaces it; else `$DEVIN_SESSIONS_DIR` when non-empty (the CLI's own override, resolved); else
 * `$XDG_DATA_HOME/devin` or `~/.local/share/devin` on macOS and Linux, and `%LOCALAPPDATA%\devin` on Windows.
 */
export function devinDataDir(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ours = str(env.BATON_DEVIN_DIR);
  if (ours) return p.resolve(ours);
  const given = str(env.DEVIN_SESSIONS_DIR);
  if (given) return p.resolve(given);
  const home = homeOf(env, platform);
  if (platform === 'win32') return p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'devin');
  return p.join(env.XDG_DATA_HOME || p.join(home, '.local', 'share'), 'devin');
}

/** Devin CLI's state folder: `<data>/cli` (sessions.db, sessions/, prompt_history.jsonl, logs/). */
export function devinCliDir(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(devinDataDir(env, platform), 'cli');
}

/** The folder store's sessions folder: `<cli>/sessions` (one folder per session: meta.json, log.jsonl). */
export function devinSessionsDir(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(devinCliDir(env, platform), 'sessions');
}

/** The SQLite store: `<cli>/sessions.db`. */
export function devinDatabaseFile(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(devinCliDir(env, platform), 'sessions.db');
}

/** The text of a message's or result's `content`: a string, or `{ type: "text", text }` parts. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        const o = obj(part);
        return typeof o.text === 'string' ? o.text : '';
      })
      .join('\n');
  }
  return '';
}

/** A tool call's name and arguments, from the shapes a message's `tool_calls` may hold. */
function callOf(raw: unknown): { id?: string; name: string; input: Record<string, unknown> } {
  const c = obj(raw);
  const fn = obj(c.function);
  const name = str(fn.name) ?? str(c.name) ?? str(c.tool_name) ?? str(c.tool) ?? '';
  const args = fn.arguments ?? c.arguments ?? c.arguments_json ?? c.input ?? c.args ?? c.argumentsJson;
  let input: Record<string, unknown>;
  if (args && typeof args === 'object' && !Array.isArray(args)) input = args as Record<string, unknown>;
  else if (typeof args === 'string' && args.trim() !== '') {
    try {
      const parsed = JSON.parse(args);
      input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      input = {};
    }
  } else input = {};
  return { ...(str(c.id) ? { id: str(c.id) } : {}), name, input };
}

/** An exit code a result reports: the result's metadata extension, or the `Exit code: N` line the shell tool writes. */
function exitCodeOf(meta: Record<string, unknown>, text: string): number | undefined {
  const ext = obj(meta.extensions);
  for (const key of ['chisel/terminal_output', 'cognition.ai/terminalOutput', 'cognition.ai/tool_result_meta']) {
    const code = obj(ext[key]).exit_code ?? obj(ext[key]).exitCode;
    if (typeof code === 'number' && Number.isFinite(code)) return code;
  }
  const direct = meta.exit_code ?? meta.exitCode ?? ext['cognition.ai/exitCode'];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const m = /(?:^|\n)\s*Exit code:\s*(-?\d+)\b/.exec(text.slice(0, 2000));
  return m ? Number(m[1]) : undefined;
}

/** Whether a tool message's metadata marks an error. */
function isErrorMeta(meta: Record<string, unknown>): boolean {
  if (meta.is_error === true || meta.isError === true || meta.error === true) return true;
  const ext = obj(meta.extensions);
  return ext['chisel/tool_failure'] !== undefined || ext['cognition.ai/error'] !== undefined;
}

const DEVIN_EDIT_KIND: Record<string, FileChange> = { edit: 'edited', write: 'created', multi_edit: 'edited', notebook_edit: 'edited' };

interface Call {
  id: string;
  name: string;
  input: Record<string, unknown>;
  at?: number;
  result?: { text: string; isError: boolean; exit?: number };
  resultAt?: number;
}

/** Parses a Devin CLI session one message at a time ({@link node} for a folder-store line or SQLite row, then {@link finish}). */
export class DevinSession {
  readonly rec: SessionRecord;
  private readonly fallbackCwd?: string;
  private workingDir?: string;
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();
  /** edit / write / multi_edit / notebook_edit calls by id, applied when their result is not an error. */
  private readonly pendingEdits = new Map<string, { file: string; change: FileChange }>();
  /** apply_patch calls by id: their envelope's files. */
  private readonly pendingPatches = new Map<string, { path: string; change: FileChange }[]>();
  /** todo_write / update_plan calls by id: the whole list, applied when the call succeeds. */
  private readonly pendingPlan = new Map<string, { steps: { step: string; status: ReturnType<typeof stepStatus> }[]; tool: string }>();
  /** ask_user_question calls waiting for an answer, by call id. */
  private readonly asks = new Map<string, string[]>();
  private readonly seen = new Set<string>();
  private lastAssistantText = '';

  constructor(cwd?: string) {
    this.rec = emptyRecord('devin');
    this.fallbackCwd = cwd;
    if (cwd) this.rec.cwd = cwd;
  }

  private resolve(file: string): string {
    return path.resolve(this.workingDir ?? this.fallbackCwd ?? process.cwd(), file);
  }

  /** A folder-store log line: `{ kind: "node", at, node: { id, parent_id, metadata, message } }`; other kinds are skipped. */
  line(text: string): void {
    const line = text.trim();
    if (line === '' || line[0] !== '{') return;
    let record: Record<string, unknown>;
    try {
      record = obj(JSON.parse(line));
    } catch {
      return;
    }
    if (record.kind !== undefined && record.kind !== 'node') return;
    const node = obj(record.node);
    if (Object.keys(node).length === 0) return;
    this.node(node, msOf(record.at));
  }

  /** One node of the message forest: its message (folder store and SQLite both keep `ChatMessageInner`). */
  node(node: Record<string, unknown>, at?: number): void {
    const meta = obj(node.metadata);
    if (meta.is_system_prefix === true) return;
    this.message(obj(node.message), at);
  }

  private message(m: Record<string, unknown>, at?: number): void {
    if (Object.keys(m).length === 0) return;
    const meta = obj(m.metadata);
    const mid = str(m.message_id);
    if (mid) {
      // A compaction copies the messages it keeps under new nodes with the same message_id: read once.
      if (this.seen.has(mid)) return;
      this.seen.add(mid);
    }
    const when = msOf(meta.created_at) ?? at;
    span(this.rec, when);
    const role = str(m.role);
    if (role === 'system') return;
    if (role === 'user') {
      // Only the person's typed prompt: context the CLI injects is a user message without is_user_input.
      if (meta.is_user_input !== true) return;
      const text = promptText(textOf(m.content));
      if (text === undefined) return;
      this.rec.prompts.push(text);
      this.lastAssistantText = '';
      return;
    }
    if (role === 'tool') {
      const id = str(m.tool_call_id);
      if (!id) return;
      const text = textOf(m.content);
      this.result(id, isErrorMeta(meta), text, exitCodeOf(meta, text), when);
      return;
    }
    if (role !== 'assistant') return;
    const said = textOf(m.content);
    for (const raw of arr(m.tool_calls)) {
      const { id: givenId, name, input } = callOf(raw);
      if (!name) continue;
      this.rec.toolCalls++;
      const id = givenId ?? `call-${this.rec.toolCalls}`;
      const call: Call = { id, name, input, ...(when !== undefined ? { at: when } : {}) };
      this.calls.push(call);
      this.byId.set(id, call);
      const lower = name.toLowerCase();
      const file = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path);
      if (DEVIN_EDIT_KIND[lower] && file) this.pendingEdits.set(id, { file, change: DEVIN_EDIT_KIND[lower]! });
      else if (lower === 'apply_patch') {
        const patch = typeof input.patch === 'string' ? input.patch : typeof input.input === 'string' ? input.input : '';
        this.pendingPatches.set(id, patchFiles(patch));
      } else if (lower === 'todo_write' && Array.isArray(input.todos)) {
        const steps = (input.todos as unknown[]).flatMap((t) => {
          const todo = obj(t);
          const step = str(todo.content) ?? str(todo.active_form) ?? str(todo.activeForm) ?? str(todo.title);
          return step ? [{ step, status: stepStatus(todo.status) }] : [];
        });
        this.pendingPlan.set(id, { steps, tool: 'todo_write' });
      } else if (lower === 'update_plan') {
        const list = Array.isArray(input.plan) ? input.plan : Array.isArray(input.items) ? input.items : Array.isArray(input.todos) ? input.todos : [];
        const steps = (list as unknown[]).flatMap((t) => {
          const item = obj(t);
          const step = str(item.step) ?? str(item.content) ?? str(item.title);
          return step ? [{ step, status: stepStatus(item.status) }] : [];
        });
        if (steps.length || list.length === 0) this.pendingPlan.set(id, { steps, tool: 'update_plan' });
      } else if (lower === 'ask_user_question' && Array.isArray(input.questions)) {
        const answered = Array.isArray(input.answers) && input.answers.length > 0;
        if (!answered) {
          const qs = (input.questions as unknown[]).flatMap((q) => {
            const question = str(obj(q).question) ?? str(obj(q).header);
            return question ? [question] : [];
          });
          if (qs.length) this.asks.set(id, qs);
        }
      }
    }
    if (said.trim() !== '') this.lastAssistantText = said;
  }

  private result(id: string, isError: boolean, text: string, exit: number | undefined, at: number | undefined): void {
    const call = this.byId.get(id);
    if (call) {
      call.result = { text, isError, ...(exit !== undefined ? { exit } : {}) };
      call.resultAt = at ?? call.at;
    }
    // An answered question is done, whatever the answer was; a failed call asked nothing and changed nothing.
    this.asks.delete(id);
    if (isError) {
      this.pendingEdits.delete(id);
      this.pendingPatches.delete(id);
      this.pendingPlan.delete(id);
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
    const plan = this.pendingPlan.get(id);
    if (plan) {
      this.pendingPlan.delete(id);
      this.rec.plan = plan.steps;
      this.rec.planTool = plan.tool;
    }
  }

  finish(): SessionRecord {
    for (const call of this.calls) {
      const lower = call.name.toLowerCase();
      if (lower !== 'exec' && lower !== 'shell_command' && lower !== 'run_command') continue;
      const command = str(call.input.command) ?? str(call.input.cmd) ?? str(call.input.command_line);
      if (!command) continue;
      const background = call.input.run_in_background === true || call.input.background === true;
      const run: CommandRun = background || !call.result ? { command, failed: false, unrecorded: true } : { command, failed: false };
      if (call.result && !background) {
        const exit = call.result.exit;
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

/** Parse a Devin CLI folder-store log (JSONL) held in memory (tests, small files). */
export function parseDevinSession(text: string, cwd?: string): SessionRecord {
  const parser = new DevinSession(cwd);
  for (const line of text.split('\n')) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

interface Meta {
  id?: string;
  cwd?: string;
  hidden?: boolean;
  modified?: number;
}

async function readMeta(file: string): Promise<Meta | undefined> {
  try {
    const o = obj(JSON.parse(await fs.readFile(file, 'utf8')));
    return {
      ...(str(o.id) ? { id: str(o.id) } : {}),
      ...(str(o.working_directory) ? { cwd: str(o.working_directory) } : {}),
      hidden: o.hidden === true || o.hidden === 1,
      ...(msOf(o.last_activity_at) ?? msOf(o.created_at) ? { modified: msOf(o.last_activity_at) ?? msOf(o.created_at) } : {}),
    };
  } catch {
    return undefined;
  }
}

const matchesRoot = (cwd: string, roots: readonly string[]): boolean => {
  const aliases = folderAliases([cwd]);
  return aliases.some((a) => roots.some((r) => a === r || within(a, r)));
};

/** Whether `file` is Devin's SQLite store: a SQLite file with its `sessions` and `message_nodes` tables. */
export async function devinDatabaseAt(file: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (path.basename(file) !== 'sessions.db') return false;
  if (!(await sqliteReader(env))) return false;
  try {
    const tables = await sqliteTables(file, env);
    if (!tables.has('sessions') || !tables.has('message_nodes')) return false;
    const columns = new Set((await sqliteQuery(file, "SELECT name FROM pragma_table_info('sessions')", [], env)).map((r) => String(r.name)));
    return columns.has('working_directory') && columns.has('main_chain_id');
  } catch {
    return false;
  }
}

/** The newest session of Devin's SQLite store that ran in `root` (or inside it), for a path given as the store. */
export async function newestDevinInDb(file: string, root: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile | undefined> {
  const roots = folderAliases(root);
  const rows = await sqliteQuery(file, 'SELECT id, working_directory, created_at, last_activity_at, hidden FROM sessions ORDER BY last_activity_at DESC', [], env).catch(() => []);
  for (const r of rows) {
    if (r.hidden === 1 || r.hidden === true) continue;
    const id = str(r.id);
    const cwd = str(r.working_directory);
    if (!id || !cwd || !matchesRoot(cwd, roots)) continue;
    const modified = msOf(r.last_activity_at) ?? msOf(r.created_at) ?? 0;
    return { agent: 'devin', id, file, modified, cwd };
  }
  return undefined;
}

export interface DevinFound {
  sessions: SessionFile[];
  unreadable?: string;
}

/**
 * The Devin CLI sessions recorded for `root` (the folder as given and its real path, or folders inside it), newest
 * first: the folder store's `sessions/<id>/log.jsonl` (by its `meta.json`'s working_directory) and the SQLite store's
 * `sessions` rows. A folder-store session wins over a SQLite row of the same id.
 */
export async function findDevinSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<DevinFound> {
  const roots = folderAliases(root);
  const found = new Map<string, SessionFile>();
  let unreadable: string | undefined;
  // The folder store: sessions/<id>/log.jsonl with meta.json beside it.
  const sessionsDir = devinSessionsDir(env);
  for (const entry of await fs.readdir(sessionsDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(sessionsDir, entry.name);
    const meta = await readMeta(path.join(dir, 'meta.json'));
    if (!meta || meta.hidden) continue;
    const id = meta.id ?? entry.name;
    const log = path.join(dir, 'log.jsonl');
    const stat = await fs.stat(log).catch(() => null);
    if (!stat?.isFile()) continue;
    if (!meta.cwd || !matchesRoot(meta.cwd, roots)) continue;
    found.set(id, { agent: 'devin', id, file: log, modified: meta.modified ?? stat.mtimeMs, cwd: meta.cwd });
  }
  // The SQLite store: <cli>/sessions.db.
  const db = devinDatabaseFile(env);
  if ((await fs.stat(db).catch(() => null))?.isFile()) {
    if (!(await sqliteReader(env))) {
      unreadable = `Devin CLI keeps its session history in ${db} (SQLite); ${NO_SQLITE_READER}, so they are not read.`;
    } else {
      try {
        const columns = new Set((await sqliteQuery(db, "SELECT name FROM pragma_table_info('sessions')", [], env)).map((r) => String(r.name)));
        if (columns.has('working_directory') && columns.has('main_chain_id')) {
          const rows = await sqliteQuery(db, 'SELECT id, working_directory, created_at, last_activity_at, hidden FROM sessions ORDER BY last_activity_at DESC', [], env);
          for (const r of rows) {
            if (r.hidden === 1 || r.hidden === true) continue;
            const id = str(r.id);
            const cwd = str(r.working_directory);
            if (!id || !cwd || found.has(id) || !matchesRoot(cwd, roots)) continue;
            const modified = msOf(r.last_activity_at) ?? msOf(r.created_at) ?? 0;
            found.set(id, { agent: 'devin', id, file: db, modified, cwd });
          }
        }
      } catch (err) {
        unreadable = `Devin CLI's sessions.db could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`;
      }
    }
  }
  const sessions = [...found.values()].sort((a, b) => b.modified - a.modified);
  return { sessions, ...(unreadable ? { unreadable } : {}) };
}

/**
 * The Devin CLI session a file path names, when it is one: `<cli>/sessions/<id>/log.jsonl` (or its `meta.json`), or
 * `<cli>/sessions.db` (the SQLite store; the caller picks the newest session in it).
 */
export async function devinSessionAt(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id: string; cwd?: string; db?: boolean } | undefined> {
  const resolved = path.resolve(file);
  const base = path.basename(resolved);
  if (base === 'sessions.db') {
    return (await devinDatabaseAt(resolved, env)) ? { id: 'newest', db: true } : undefined;
  }
  if (base !== 'log.jsonl' && base !== 'meta.json') return undefined;
  const sessions = path.resolve(devinSessionsDir(env));
  const rel = path.relative(sessions, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  const parts = rel.split(path.sep);
  if (parts.length !== 2) return undefined;
  const id = parts[0]!;
  if (!id || id === '.' || id === '..') return undefined;
  const meta = await readMeta(path.join(sessions, id, 'meta.json'));
  const cwd = meta?.cwd;
  return { id: meta?.id ?? id, ...(cwd ? { cwd } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

/** Parse the SQLite store's rows for one session through the same parser (a `chat_message` is `ChatMessageInner`). */
async function readDb(session: SessionFile, env: NodeJS.ProcessEnv): Promise<SessionRecord> {
  const db = session.file;
  const parser = new DevinSession(session.cwd);
  const rows = await sqliteQuery(db, 'SELECT node_id, parent_node_id, chat_message, created_at, metadata FROM message_nodes WHERE session_id = ? ORDER BY node_id', [session.id], env);
  for (const r of rows) {
    let message: Record<string, unknown>;
    try {
      message = obj(JSON.parse(String(r.chat_message)));
    } catch {
      continue;
    }
    let meta: Record<string, unknown> = {};
    try {
      meta = obj(JSON.parse(String(r.metadata ?? '{}')));
    } catch {
      // no node metadata
    }
    parser.node({ message, metadata: meta }, msOf(r.created_at));
  }
  const rec = parser.finish();
  rec.agent = 'devin';
  rec.id ||= session.id;
  rec.cwd ??= session.cwd;
  return rec;
}

/** Read a Devin CLI session from disk: the folder store's log.jsonl, or the SQLite store's rows. */
export async function readDevinSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  if (path.basename(session.file) === 'sessions.db') return readDb(session, env);
  const parser = new DevinSession(session.cwd);
  const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line) parser.line(line);
  const rec = parser.finish();
  rec.agent = 'devin';
  rec.id ||= session.id;
  rec.cwd ??= session.cwd;
  return rec;
}
