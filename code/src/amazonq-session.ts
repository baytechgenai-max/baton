import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Amazon Q Developer CLI sessions (AWS's open-source Rust agent, `q`, github.com/aws/amazon-q-developer-cli) for a
 * handoff brief, read from the SQLite database Amazon Q keeps under its data folder.
 *
 * Written for Baton from Amazon Q Developer CLI's public source at tag `v1.19.7` (commit cf39ab6, 17 Nov 2025, the
 * newest release tag; the repository's last push was Dec 2026): `crates/chat-cli/src/util/paths.rs` (where),
 * `src/database/mod.rs` and `src/database/sqlite_migrations/` (the tables), `src/cli/chat/conversation.rs` and
 * `message.rs` (the saved conversation), `src/cli/chat/tools/{fs_write,fs_read,execute/mod,todo,custom_tool,mod}.rs`
 * (the tools), `src/cli/chat/mod.rs` (results and rejections) and `src/cli/mcp.rs` (the MCP file). The facts were first
 * gathered for Vibe Atlas; Amazon Q was not installed or run and no session was captured; the fixtures in the tests are
 * written from the shapes below.
 *
 * - Where: one SQLite file, `<data folder>/amazon-q/data.sqlite3` (`GlobalPaths::database_path_static`), where
 *   `<data folder>` is `dirs::data_local_dir()`: `~/Library/Application Support` on macOS, `$XDG_DATA_HOME` (an
 *   absolute path) or `~/.local/share` on Linux, `%LOCALAPPDATA%` on Windows. `$BATON_AMAZONQ_DIR` (Baton's own
 *   setting, for tests and unusual installs) names the `amazon-q` folder itself. The database holds settings, auth and
 *   conversations; Baton only reads the `conversations` table.
 * - `conversations (key TEXT PRIMARY KEY, value TEXT)`: `key` is the folder Amazon Q ran in (`std::env::current_dir()`
 *   as a string, `set_conversation_by_path`), so there is one saved conversation per folder (resumed with `q chat
 *   --resume`), and `value` is the JSON of `ConversationState`: `conversation_id`, `history` (array of
 *   `{ user, assistant, request_metadata }`), `next_message` (a message not yet answered), `transcript` (what the UI
 *   showed), `tangent_state` (in `/tangent` mode: the main conversation kept in `main_history` while `history` holds the
 *   tangent). A conversation whose `history` is empty is not listed (`q chat --resume` ignores it too).
 * - Each `history` entry pairs one user message with the assistant's reply (`push_assistant_message`): a person's
 *   prompt (`UserMessageContent::Prompt { prompt }`), or the tool results of the previous entry's tool calls
 *   (`ToolUseResults { tool_use_results }`), or a person's refusal of those calls (`CancelledToolUses { prompt?,
 *   tool_use_results }`, each result "Tool use was cancelled by the user"). The assistant reply is
 *   `AssistantMessage::Response { content }` or `ToolUse { content, tool_uses: [{ id, name, orig_name, args,
 *   orig_args }] }`. `ToolUseResult { tool_use_id, content: [{ Text } | { Json }], status: "Success" | "Error" }`.
 *   `request_metadata.request_start_timestamp_ms` / `stream_end_timestamp_ms` are Unix milliseconds; `user.timestamp`
 *   is RFC 3339. The transcript is UI text and is not read.
 * - Tools: `fs_write { command: create | str_replace | insert | append, path, ... }` writes the file; its result is
 *   empty, so a call with `status: "Success"` changed it (whether `create` made a new file or replaced one is not
 *   recorded: counted as created). `execute_bash { command }` (`execute_cmd` on Windows): a result with `Status:
 *   "Success"` holds `{ exit_status, stdout, stderr }` as JSON (`exit_status` a string; Amazon Q stores 0 when the
 *   process had no exit status), `failed` when it is not 0. A result with `Status: "Error"` is an execution that
 *   failed (`failed`, no exit code), or a call that never ran: refused by the person, blocked by a PreToolUse hook
 *   ("PreToolHook blocked the tool execution: ..."), invalid arguments ("Failed to validate tool parameters: ...",
 *   "Tool validation failed: ...", "The generated tool was too large..."), or cancelled ("Tool use was cancelled by
 *   the user"). Those that never ran are left out. `todo_list { command: create | complete | load | add | remove |
 *   lookup, ... }`: its text result starts `TODO LIST STATE: <TodoListState JSON>` (`{ tasks: [{ task_description,
 *   completed }], description, ... }`), the plan. MCP tools are named `@<server>___<tool>` and are not read.
 *
 * What the record does not have: whether `create` made a new file; the outcome of a command whose call has no result
 * (the session ended while it ran, or the saved state has not been written since); the files an MCP server or
 * `use_aws` changed; slash commands the person ran in the UI. Outputs, file contents and reasoning are never kept.
 */

export const AMAZONQ_DB = 'data.sqlite3';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const homeOf = (env: NodeJS.ProcessEnv): string => env.HOME || env.USERPROFILE || os.homedir();

/**
 * Amazon Q's data folder (the one holding `data.sqlite3`): `$BATON_AMAZONQ_DIR` when set, else `amazon-q` in
 * `dirs::data_local_dir()`: `~/Library/Application Support` on macOS, `$XDG_DATA_HOME` (when absolute) or
 * `~/.local/share` on Linux, `%LOCALAPPDATA%` on Windows.
 */
export function amazonqDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.BATON_AMAZONQ_DIR) return path.resolve(env.BATON_AMAZONQ_DIR);
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env);
  if (platform === 'darwin') return p.join(home, 'Library', 'Application Support', 'amazon-q');
  if (platform === 'win32') return p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'amazon-q');
  return p.join(env.XDG_DATA_HOME && p.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : p.join(home, '.local', 'share'), 'amazon-q');
}

/** Unix milliseconds of a request time (seconds, or already milliseconds) or an RFC 3339 string. */
function millis(v: unknown): number | undefined {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  const n = num(v);
  if (n === undefined || n <= 0) return undefined;
  return n > 10_000_000_000 ? n : Math.round(n * 1000);
}

/** The latest time a saved ConversationState holds (its requests and user message timestamps). */
export function amazonqStateTime(state: unknown): number | undefined {
  let latest: number | undefined;
  const take = (t: number | undefined): void => {
    if (t !== undefined && (latest === undefined || t > latest)) latest = t;
  };
  const each = (e: unknown): void => {
    const entry = obj(e);
    const meta = obj(entry.request_metadata);
    take(millis(meta.request_start_timestamp_ms));
    take(millis(meta.stream_end_timestamp_ms));
    take(millis(obj(entry.user).timestamp));
  };
  const s = obj(state);
  const tangent = obj(s.tangent_state);
  for (const e of arr(tangent.main_history)) each(e);
  for (const e of arr(s.history)) each(e);
  take(millis(obj(s.next_message).timestamp));
  return latest;
}

// ---------------------------------------------------------------------------------------------
// Reading one session

interface Result {
  cancelled: boolean;
  error: boolean;
  blocks: { text?: string; json?: unknown }[];
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: Result;
}

/** A tool result that never ran the tool: refused, blocked, invalid, or too large (`status: "Error"`). */
const NOT_RUN = /^(?:Tool use was cancelled by the user|Failed to validate tool parameters:|Tool validation failed:|PreToolHook blocked the tool execution:|The generated tool was too large)/;

const textOf = (r: Result): string => r.blocks.map((b) => b.text ?? '').join('\n');

function resultOf(raw: unknown, cancelled: boolean): Result {
  const r = obj(raw);
  const blocks = arr(r.content).map((b) => {
    const block = obj(b);
    if (typeof block.Text === 'string') return { text: block.Text };
    if ('Json' in block) return { json: block.Json };
    return {};
  });
  const status = r.status === 'Error' ? 'Error' : r.status === 'Success' ? 'Success' : '';
  const text = blocks.map((b) => b.text ?? '').join('\n');
  return { cancelled: cancelled || /^Tool use was cancelled by the user/.test(text.trim()), error: status === 'Error', blocks };
}

/** The plan in a todo_list result (`TODO LIST STATE: <JSON>`), or undefined when the result is not one. */
export function amazonqTodoState(text: string): PlanStep[] | undefined {
  const marker = 'TODO LIST STATE: ';
  const at = text.indexOf(marker);
  if (at < 0) return undefined;
  const rest = text.slice(at + marker.length);
  const end = rest.indexOf('\n\n ID:');
  try {
    const state = obj(JSON.parse(end >= 0 ? rest.slice(0, end) : rest));
    if (!Array.isArray(state.tasks)) return undefined;
    return arr(state.tasks).flatMap((t) => {
      const step = str(obj(t).task_description);
      return step ? [{ step, status: obj(t).completed === true ? ('completed' as const) : ('pending' as const) }] : [];
    });
  } catch {
    return undefined;
  }
}

/**
 * One Amazon Q Developer CLI conversation: its saved ConversationState ({@link state}), then {@link finish}.
 */
export class AmazonQSession {
  readonly rec: SessionRecord;
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();
  private lastAssistantText = '';

  constructor(cwd?: string) {
    this.rec = emptyRecord('amazon-q');
    if (cwd) this.rec.cwd = cwd;
  }

  /** The saved ConversationState JSON object (`conversations.value`). */
  state(v: unknown): void {
    const s = obj(v);
    this.rec.id ||= str(s.conversation_id) ?? '';
    // In /tangent mode the main conversation is kept in tangent_state.main_history, the tangent one in history.
    const tangent = obj(s.tangent_state);
    for (const e of arr(tangent.main_history)) this.entry(e);
    for (const e of arr(s.history)) this.entry(e);
    const pending = obj(s.next_message);
    const c = obj(pending.content);
    if (typeof obj(c.Prompt).prompt === 'string') {
      span(this.rec, millis(pending.timestamp));
      const text = promptText(obj(c.Prompt).prompt as string);
      if (text !== undefined) this.rec.prompts.push(text);
    }
  }

  /** One HistoryEntry: the user message (prompt, tool results, or a refusal) and the assistant reply. */
  entry(raw: unknown): void {
    const e = obj(raw);
    const meta = obj(e.request_metadata);
    const user = obj(e.user);
    span(this.rec, millis(meta.request_start_timestamp_ms));
    span(this.rec, millis(meta.stream_end_timestamp_ms));
    span(this.rec, millis(user.timestamp));
    const content = obj(user.content);
    if (typeof content.Prompt === 'object' && content.Prompt !== null) {
      const prompt = str(obj(content.Prompt).prompt);
      if (prompt) {
        const text = promptText(prompt);
        if (text !== undefined) this.rec.prompts.push(text);
        this.lastAssistantText = '';
      }
    } else if (content.ToolUseResults !== undefined && content.ToolUseResults !== null) {
      for (const raw of arr(obj(content.ToolUseResults).tool_use_results)) this.attach(raw, false);
    } else if (content.CancelledToolUses !== undefined && content.CancelledToolUses !== null) {
      for (const raw of arr(obj(content.CancelledToolUses).tool_use_results)) this.attach(raw, true);
    }
    const a = obj(e.assistant);
    if (a.Response !== undefined && a.Response !== null) {
      const said = obj(a.Response).content;
      if (typeof said === 'string' && said.trim() !== '') this.lastAssistantText = said;
    } else if (a.ToolUse !== undefined && a.ToolUse !== null) {
      const use = obj(a.ToolUse);
      if (typeof use.content === 'string' && use.content.trim() !== '') this.lastAssistantText = use.content;
      else if (arr(use.tool_uses).length > 0) this.lastAssistantText = '';
      for (const raw of arr(use.tool_uses)) {
        const t = obj(raw);
        const id = str(t.id) ?? '';
        const name = str(t.name) ?? '';
        if (!name) continue;
        const call: Call = { id, name, args: obj(t.args) };
        this.calls.push(call);
        this.rec.toolCalls++;
        if (id) this.byId.set(id, call);
      }
    }
  }

  private attach(raw: unknown, cancelled: boolean): void {
    const r = obj(raw);
    const call = this.byId.get(str(r.tool_use_id) ?? '');
    if (call) call.result = resultOf(raw, cancelled);
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    this.rec.files.set(file, had === 'created' ? 'created' : (had ?? change));
  }

  private run(c: Call, r: Result): void {
    const command = str(c.args.command);
    if (!command || r.cancelled) return;
    if (r.error) {
      const text = textOf(r).trim();
      if (NOT_RUN.test(text)) return; // never ran: refused, blocked, invalid arguments
      return void this.rec.commands.push({ command, failed: true });
    }
    const json = r.blocks.find((b) => 'json' in b && b.json !== null && typeof b.json === 'object');
    if (!json) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    const raw = obj(json.json).exit_status;
    const exit = typeof raw === 'number' && Number.isFinite(raw) ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : undefined;
    if (exit === undefined) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
  }

  finish(): SessionRecord {
    const rec = this.rec;
    for (const c of this.calls) {
      const r = c.result;
      if (c.name === 'fs_write') {
        // Success only (not cancelled, failed, not-run, or without a result): the write happened.
        if (!r || r.cancelled || r.error) continue;
        const p = str(c.args.path);
        if (!p) continue;
        const abs = p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(2)) : p;
        this.file(abs, c.args.command === 'create' ? 'created' : 'edited');
      } else if (c.name === 'execute_bash' || c.name === 'execute_cmd') {
        if (!r) {
          const command = str(c.args.command);
          if (command) rec.commands.push({ command, failed: false, unrecorded: true });
          continue;
        }
        this.run(c, r);
      } else if (c.name === 'todo_list') {
        if (!r || r.cancelled || r.error) continue;
        const plan = amazonqTodoState(textOf(r));
        if (plan) {
          rec.plan = plan;
          rec.planTool = 'todo_list';
        }
      }
    }
    addCommandFiles(rec);
    rec.questions = questionsIn(this.lastAssistantText).slice(-5);
    return rec;
  }
}

// ---------------------------------------------------------------------------------------------
// Finding sessions in the database

/** Column names of a table, empty when it is missing. */
async function columns(db: string, table: string, env: NodeJS.ProcessEnv): Promise<Set<string>> {
  return new Set((await sqliteQuery(db, `SELECT name FROM pragma_table_info('${table}')`, [], env)).map((r) => String(r.name)));
}

interface ConversationRow {
  key: string;
  state: Record<string, unknown>;
  id: string;
  modified: number;
}

/** The saved conversations that hold at least one history entry, with their folder (the row's key). */
async function conversations(db: string, env: NodeJS.ProcessEnv, fallbackTime: number): Promise<ConversationRow[]> {
  if (!(await columns(db, 'conversations', env)).has('value')) return [];
  const rows = await sqliteQuery(db, 'SELECT key, value FROM conversations', [], env);
  const out: ConversationRow[] = [];
  for (const row of rows) {
    const key = str(row.key);
    if (!key) continue;
    let state: Record<string, unknown>;
    try {
      state = obj(JSON.parse(String(row.value ?? '')));
    } catch {
      continue;
    }
    const history = arr(state.history);
    if (history.length === 0) continue;
    out.push({ key, state, id: str(state.conversation_id) ?? key, modified: amazonqStateTime(state) ?? fallbackTime });
  }
  return out;
}

/** What {@link findAmazonQSessions} found, and why it could not be read. */
export interface AmazonQFound {
  sessions: SessionFile[];
  /** Set when Amazon Q's database is there but cannot be read here. */
  unreadable?: string;
}

/** The Amazon Q conversations that ran in `root` or a folder inside it, newest first. */
export async function findAmazonQSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<AmazonQFound> {
  const db = path.join(amazonqDataDir(env), AMAZONQ_DB);
  const stat = await fs.stat(db).catch(() => null);
  if (!stat?.isFile()) return { sessions: [] };
  if (!(await sqliteReader(env))) {
    return { sessions: [], unreadable: `Amazon Q keeps its sessions in ${AMAZONQ_DB} (SQLite); ${NO_SQLITE_READER}, so they are not read.` };
  }
  const roots = folderAliases(root);
  try {
    const rows = await conversations(db, env, stat.mtimeMs);
    const sessions: SessionFile[] = rows
      .filter((r) => roots.some((root) => within(path.resolve(r.key), root)))
      .map((r) => ({ agent: 'amazon-q' as const, id: r.id, file: db, modified: r.modified, cwd: r.key }));
    return { sessions: sessions.sort((a, b) => b.modified - a.modified) };
  } catch (err) {
    return { sessions: [], unreadable: `Amazon Q's ${AMAZONQ_DB} could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).` };
  }
}

/** Whether a file is Amazon Q's database, for `--from-session <data.sqlite3>`: a SQLite file named `data.sqlite3`. */
export async function amazonqDatabaseFile(file: string): Promise<boolean> {
  if (path.basename(file) !== AMAZONQ_DB) return false;
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(16);
    await handle.read(buf, 0, 16, 0);
    return buf.toString('latin1').startsWith('SQLite format 3');
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/** The newest conversation of a `data.sqlite3` given by path (its folder is the row's key). */
export async function newestAmazonQInDb(file: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile | undefined> {
  const stat = await fs.stat(file).catch(() => null);
  const rows = await conversations(file, env, stat?.mtimeMs ?? 0);
  return rows
    .map((r) => ({ agent: 'amazon-q' as const, id: r.id, file, modified: r.modified, cwd: r.key }))
    .sort((a, b) => b.modified - a.modified)[0];
}

/** Read one Amazon Q conversation from its `data.sqlite3` row (keyed by the folder it ran in). */
export async function readAmazonQSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const db = session.file;
  const key = session.cwd ?? '';
  const rows = await sqliteQuery(db, 'SELECT key, value FROM conversations WHERE key = ?', [key], env);
  let state: unknown;
  if (rows[0]) state = JSON.parse(String(rows[0].value ?? ''));
  else {
    // The folder spelling may differ from the row's key (a /private alias, say): match the conversation id.
    for (const row of await sqliteQuery(db, 'SELECT key, value FROM conversations', [], env)) {
      try {
        const s = obj(JSON.parse(String(row.value ?? '')));
        if ((str(s.conversation_id) ?? str(row.key)) === session.id) {
          state = s;
          break;
        }
      } catch {
        // not a conversation
      }
    }
  }
  const parser = new AmazonQSession(session.cwd);
  if (state !== undefined) parser.state(state);
  const rec = parser.finish();
  rec.id ||= session.id;
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}
