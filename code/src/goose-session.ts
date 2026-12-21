import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader, sqliteTables } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Goose sessions (Block's open-source agent, now at github.com/aaif-goose/goose) for a handoff brief, read from
 * Goose's own session store.
 *
 * Written for Baton from Goose's public source (github.com/block/goose, which redirects to aaif-goose/goose), read at tag
 * `v1.64.0` (360f14e, the newest release, 17 Dec 2026) and, for the older tool shapes, at `v1.20.0`. Goose was not
 * installed or run and no session was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: `crates/goose/src/session/session_manager.rs` (`SESSIONS_FOLDER = "sessions"`, `DB_NAME =
 *   "sessions.db"`, `SessionStorage::new(Paths::data_dir())`): one SQLite file, `<data dir>/sessions/sessions.db`.
 *   `crates/goose/src/config/paths.rs`: the data dir is `GOOSE_PATH_ROOT/data` when `$GOOSE_PATH_ROOT` is an absolute
 *   path, else etcetera's `choose_app_strategy` for ("Block", "goose"): `$XDG_DATA_HOME/goose` or `~/.local/share/goose`
 *   on macOS and Linux, `%APPDATA%\Block\goose\data` on Windows (`documentation/docs/guides/logs.md` says the same for
 *   `sessions/sessions.db`). `$BATON_GOOSE_DIR` names the data dir here (it replaces all of the above).
 * - Before 1.10.0 a session was `sessions/<yyyymmdd_hhmmss>.jsonl` (`session/legacy.rs`: a first line of metadata
 *   with `working_dir`, then one message per line; Goose imports them into the database on its first start and leaves the
 *   files). They are read too, when the database does not have the session.
 * - Tables (schema version 18): `sessions (id, name, description, session_type, working_dir, created_at, updated_at,
 *   extension_data, ..., parent_session_id)` and `messages (id, message_id, session_id, role, content_json,
 *   created_timestamp, timestamp, tokens, metadata_json)`. Ids are `yyyymmdd_n` or UUIDs. `updated_at` is SQLite's
 *   `datetime('now')` (UTC, `YYYY-MM-DD HH:MM:SS`). `created_timestamp` is Unix seconds (milliseconds in rows
 *   written by some releases: Goose itself tells them apart at 10^10). `session_type` is `user`, `terminal`,
 *   `scheduled`, `gateway`, `acp`, and for a sub-agent's `sub_agent` (with `parent_session_id`) or `hidden`: those
 *   are not listed; a sub-agent's edits and commands are read with its parent. A session with no messages is not listed.
 * - A message (`crates/oi-kit-provider-types/src/conversation/message.rs`): `role` is `user` or `assistant`,
 *   `content_json` the array of blocks, camelCase and tagged by `type`: `text { text }`, `toolRequest { id,
 *   toolCall: { status: "success", value: { name, arguments } } | { status: "error", error }, _meta? }`,
 *   `toolResponse { id, toolResult: { status: "success", value: { content: [...], isError, structuredContent } } |
 *   { status: "error", error } }` (older: `value` is the content array), `toolConfirmationRequest`, `actionRequired
 *   { data: { actionType: "elicitation" | "elicitationResponse" | "toolConfirmation" | ..., id, message } }`, `thinking`,
 *   `image`, `systemNotification`, `error`. A tool's name carries its extension: `developer__shell`. `metadata_json`:
 *   `{ userVisible, agentVisible }`; a message the person did not see (a compaction summary) is not a prompt.
 * - Tools of the developer extension (`crates/goose/src/agents/platform_extensions/developer/{mod,edit,shell}.rs`,
 *   since about v1.30): `write { path, content }` (result `Created <path> (N lines)` or `Wrote ...`), `edit { path,
 *   before, after }` (`Edited <path> (N lines -> M lines)`), `shell { command, timeout_secs? }`, `tree`, `read_image`.
 *   Before that (goose-mcp, v1.20.0 `developer/rmcp_developer.rs`): `text_editor { command: view | write |
 *   str_replace | insert | undo_edit, path, file_text, old_str, new_str, insert_line, diff }` and `shell { command }`.
 * - A shell result says how the command ended (`shell.rs`): `structuredContent { stdout, stderr, exit_code?,
 *   timed_out? }`, and the text ends `Command exited with code N` when N is not 0 and `Command timed out after N
 *   seconds`; `isError` is set for both. The v1.20.0 shell kept no exit code (the status is dropped), so a result
 *   with neither is "not recorded"; a command that was declined (`The user has declined to run this tool`, the
 *   tool_execution.rs text) never ran and is left out.
 * - The todo extension (`platform_extensions/todo.rs`): `todo__todo_write { content }`, ONE free-text note that is
 *   overwritten each time (`GOOSE_TODO_MAX_CHARS`), kept in `sessions.extension_data["todo.v0"]` too. Its list items
 *   (`- [ ] step`, `- [x] step`, `1. step`) are the plan here; a note with none keeps its lines.
 *
 * What the record does not have: whether the person undid an edit afterwards, and the files a recipe's sub-recipes
 * or an MCP server (other than the developer extension) changed. Outputs, file contents and reasoning are never kept.
 */

export const GOOSE_DB = 'sessions.db';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function parseJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}

/** Unix seconds or milliseconds (Goose's own cut-off is 10^10) as milliseconds. */
function millis(v: unknown): number | undefined {
  const n = num(typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
  if (n === undefined || n <= 0) return undefined;
  return n > 10_000_000_000 ? n : n * 1000;
}

/** A SQLite `datetime('now')` (UTC, no zone) or an RFC 3339 time as milliseconds. */
export function gooseTime(v: unknown): number | undefined {
  const m = millis(v);
  if (m !== undefined) return m;
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const text = v.trim();
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? `${text.replace(' ', 'T')}${/(Z|[+-]\d{2}:?\d{2})$/.test(text) ? '' : 'Z'}` : text;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
}

// ---------------------------------------------------------------------------------------------
// The tool shapes

/** The extension and the tool of a name: `developer__shell` is `developer` and `shell`. */
function splitName(name: string): { ext?: string; tool: string } {
  const i = name.indexOf('__');
  return i > 0 ? { ext: name.slice(0, i), tool: name.slice(i + 2) } : { tool: name };
}

interface Result {
  /** The tool call failed to run at all (`status: "error"`). */
  refused: boolean;
  isError: boolean;
  text: string;
  structured: Record<string, unknown>;
}

/** A tool result: `{ status, value: { content, isError, structuredContent } | [content] }` or `{ status: "error", error }`. */
function resultOf(raw: unknown): Result {
  const r = obj(raw);
  if (r.status === 'error') return { refused: true, isError: true, text: str(r.error) ?? '', structured: {} };
  const value = r.value;
  const content = Array.isArray(value) ? value : arr(obj(value).content);
  const text = content
    .map((c) => (typeof c === 'string' ? c : (str(obj(c).text) ?? '')))
    .filter(Boolean)
    .join('\n');
  return { refused: false, isError: obj(value).isError === true, text, structured: obj(obj(value).structuredContent) };
}

const DECLINED = /^The user has declined to run this tool/;

/** The checklist a todo note holds. */
export function todoSteps(content: string): PlanStep[] {
  const lines = content.split(/\r?\n/);
  const items: PlanStep[] = [];
  for (const line of lines) {
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX~-])\]\s*)?(.+?)\s*$/.exec(line);
    if (!m) continue;
    let text = m[2]!;
    let status: PlanStep['status'] = m[1] === 'x' || m[1] === 'X' ? 'completed' : m[1] === '~' || m[1] === '-' ? 'in_progress' : 'pending';
    const struck = /^~~(.+)~~$/.exec(text);
    if (struck) {
      text = struck[1]!.trim();
      status = 'completed';
    }
    items.push({ step: text, status });
  }
  if (items.length > 0) return items;
  // A note of plain lines: each line is a step, headings aside.
  return lines
    .map((l) => l.replace(/^\s*#+\s*/, '').trim())
    .filter((l) => l !== '')
    .slice(0, 12)
    .map((step) => ({ step, status: 'pending' as const }));
}

interface Call {
  /** Session the call was made in: '' for the session itself, else a sub-agent's id. */
  scope: string;
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** The call itself was invalid (`toolCall.status: "error"`): it ran nothing. */
  invalid: boolean;
  at?: number;
  result?: Result;
}

/**
 * One Goose session, message by message ({@link message}), then {@link finish}. A sub-agent's messages go through
 * {@link message} too, with its id as `scope`: only its tool calls count.
 */
export class GooseSession {
  readonly rec: SessionRecord;
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();
  private readonly asks = new Map<string, string>();
  private lastAssistantText = '';

  constructor(cwd?: string) {
    this.rec = emptyRecord('goose');
    if (cwd) this.rec.cwd = cwd;
  }

  /** The session's own row: id, folder, when it started and last changed. */
  info(i: { id?: unknown; cwd?: unknown; created?: unknown; updated?: unknown }): void {
    this.rec.id ||= str(i.id) ?? '';
    this.rec.cwd ??= str(i.cwd);
    span(this.rec, gooseTime(i.created));
    span(this.rec, gooseTime(i.updated));
  }

  /** One message: its role, its content blocks (an array, or the JSON text of one), when it was made, its metadata. */
  message(role: unknown, content: unknown, created?: unknown, metadata?: unknown, scope = ''): void {
    const blocks = arr(parseJson(content)).map(obj);
    const at = millis(created);
    const meta = obj(parseJson(metadata));
    const visible = meta.userVisible ?? meta.user_visible;
    span(this.rec, at);
    const said: string[] = [];
    let tools = 0;
    for (const b of blocks) {
      switch (b.type) {
        case 'text':
          if (typeof b.text === 'string') said.push(b.text);
          break;
        case 'toolRequest': {
          const id = str(b.id);
          const call = obj(b.toolCall);
          const value = obj(call.value);
          const c: Call = { scope, id: id ?? '', name: str(value.name) ?? '', args: obj(value.arguments), invalid: call.status === 'error' || str(value.name) === undefined, ...(at !== undefined ? { at } : {}) };
          this.calls.push(c);
          if (id) this.byId.set(`${scope}:${id}`, c);
          tools++;
          break;
        }
        case 'toolResponse': {
          const c = this.byId.get(`${scope}:${str(b.id) ?? ''}`);
          if (c) c.result = resultOf(b.toolResult);
          break;
        }
        case 'actionRequired': {
          const data = obj(b.data);
          const id = str(data.id);
          if (!id || scope !== '') break;
          if (data.actionType === 'elicitation') {
            const q = str(data.message);
            if (q) this.asks.set(id, q);
          } else if (data.actionType === 'elicitationResponse') this.asks.delete(id);
          break;
        }
        default:
          break;
      }
    }
    if (scope !== '') return;
    this.rec.toolCalls += tools;
    if (role === 'user') {
      // The person's words: a visible message of text (tool results come back as user messages too, without any).
      if (visible === false) return;
      const text = said.join('\n').trim();
      // A slash command is the person driving Goose, not a prompt.
      if (text === '' || text.startsWith('/')) return;
      const prompt = promptText(text);
      if (prompt === undefined) return;
      this.rec.prompts.push(prompt);
      this.lastAssistantText = '';
    } else if (role === 'assistant') {
      if (said.join('').trim() || tools) this.lastAssistantText = said.join('\n');
    }
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? change));
  }

  private tool(c: Call): void {
    const { ext, tool } = splitName(c.name);
    if (c.invalid || c.name === '') return;
    const r = c.result;
    if (r && DECLINED.test(r.text)) return; // never ran
    if (tool === 'todo_write' && (ext === 'todo' || ext === undefined)) {
      const content = typeof c.args.content === 'string' ? c.args.content : undefined;
      if (r && (r.refused || r.isError)) return;
      if (content === undefined) return;
      this.rec.plan = todoSteps(content);
      this.rec.planTool = 'todo_write';
      return;
    }
    if (ext !== 'developer' && ext !== undefined) return;
    if (tool === 'shell') return this.run(c);
    // The other tools changed a file only when their result says they ran.
    if (!r || r.refused || r.isError) return;
    const p = str(c.args.path);
    if (!p) return;
    if (tool === 'write') return this.file(p, /^Created\b/.test(r.text) ? 'created' : 'edited');
    if (tool === 'edit') return this.file(p, 'edited');
    // Before v1.30: text_editor { command, path, ... }.
    if (tool === 'text_editor' && ['write', 'str_replace', 'insert', 'undo_edit'].includes(String(c.args.command))) this.file(p, 'edited');
  }

  private run(c: Call): void {
    const command = str(c.args.command);
    if (!command) return;
    const r = c.result;
    // No result: the session ended with the command running, or Goose lost it.
    if (!r) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    // The call could not start (refused by a permission mode, a bad request): it never ran.
    if (r.refused) return;
    const ended = (exit: number | undefined, failed = exit !== undefined && exit !== 0): void => void this.rec.commands.push({ command, failed, ...(exit !== undefined && failed ? { exit } : {}) });
    const code = num(r.structured.exit_code);
    if (r.structured.timed_out === true || /\n\nCommand timed out after \d+ seconds?\b/.test(r.text)) return ended(undefined, true);
    if (code !== undefined) return ended(code);
    const m = /(?:^|\n)Command exited with code (-?\d+)\s*$/.exec(r.text);
    if (m) return ended(Number(m[1]));
    // An error without an exit code (killed, no output collected), or a result of a release that kept none.
    if (r.isError) return ended(undefined, true);
    return void this.rec.commands.push({ command, failed: false, unrecorded: true });
  }

  finish(): SessionRecord {
    const rec = this.rec;
    for (const c of this.calls) this.tool(c);
    addCommandFiles(rec);
    rec.questions = [...this.asks.values(), ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/**
 * Goose's data folder (the one that has `sessions/`): `$BATON_GOOSE_DIR` (Baton's own setting, for tests and unusual
 * installs), else `data` in `$GOOSE_PATH_ROOT` when that is an absolute path, else on Windows `%APPDATA%\Block\goose\data`,
 * else `goose` in `$XDG_DATA_HOME` (absolute), else `~/.local/share/goose`.
 */
export function gooseDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const ours = env.BATON_GOOSE_DIR;
  if (ours) return ours;
  const root = env.GOOSE_PATH_ROOT;
  if (root && path.isAbsolute(root)) return path.join(root, 'data');
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'data');
  const xdg = env.XDG_DATA_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share'), 'goose');
}

/** The sessions folder, and the database in it. */
export const gooseSessionsDir = (env: NodeJS.ProcessEnv = process.env): string => path.join(gooseDir(env), 'sessions');
export const gooseSessionsDb = (env: NodeJS.ProcessEnv = process.env): string => path.join(gooseSessionsDir(env), GOOSE_DB);

/** What {@link findGooseSessions} found, and why some of it could not be read. */
export interface GooseFound {
  sessions: SessionFile[];
  /** Set when Goose's database is there but cannot be read here. */
  unreadable?: string;
}

/** The first line of a pre-1.10 `.jsonl` session: its metadata object (with `working_dir`), or null when the file is not one. */
export async function gooseLegacyHead(file: string): Promise<{ id?: string; cwd?: string } | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const line = buf.subarray(0, bytesRead).toString('utf8').split('\n', 1)[0] ?? '';
    const meta = obj(parseJson(line));
    // Claude Code, Codex and Copilot lines carry a `type`; Goose's metadata line has `working_dir` and no `role`.
    if (typeof meta.working_dir !== 'string' || 'type' in meta || 'role' in meta) return null;
    return { ...(str(meta.id) ? { id: str(meta.id)! } : {}), cwd: meta.working_dir };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/**
 * The Goose sessions that ran in `root` or a folder inside it (by the folder each session records), newest first, one
 * copy of each. A session of the database wins over a legacy `.jsonl` file of the same id.
 */
export async function findGooseSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<GooseFound> {
  const roots = folderAliases(root);
  const inside = (dir: string): boolean => roots.some((r) => within(path.resolve(dir), r));
  const found = new Map<string, SessionFile>();
  let unreadable: string | undefined;
  const dir = gooseSessionsDir(env);
  const db = path.join(dir, GOOSE_DB);
  if ((await fs.stat(db).catch(() => null))?.isFile()) {
    if (!(await sqliteReader(env))) {
      unreadable = `Goose keeps its sessions in ${GOOSE_DB} (SQLite); ${NO_SQLITE_READER}, so they are not read.`;
    } else {
      try {
        const columns = new Set((await sqliteQuery(db, "SELECT name FROM pragma_table_info('sessions')", [], env)).map((r) => String(r.name)));
        const where = ['EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id)'];
        if (columns.has('parent_session_id')) where.push("(s.parent_session_id IS NULL OR s.parent_session_id = '')");
        if (columns.has('session_type')) where.push("s.session_type NOT IN ('sub_agent', 'hidden')");
        const rows = await sqliteQuery(db, `SELECT s.id, s.working_dir, s.created_at, s.updated_at FROM sessions s WHERE ${where.join(' AND ')}`, [], env);
        for (const r of rows) {
          const id = str(r.id);
          const cwd = str(r.working_dir);
          if (!id || !cwd || !inside(cwd)) continue;
          found.set(id, { agent: 'goose', id, file: db, modified: gooseTime(r.updated_at) ?? gooseTime(r.created_at) ?? 0, cwd });
        }
      } catch (err) {
        unreadable = `Goose's ${GOOSE_DB} could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`;
      }
    }
  }
  // Before 1.10.0: sessions/<id>.jsonl, the folder named in the first line.
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.jsonl')) continue;
    const file = path.join(dir, name);
    const id = name.slice(0, -'.jsonl'.length);
    if (found.has(id)) continue;
    const head = await gooseLegacyHead(file);
    if (!head?.cwd || !inside(head.cwd)) continue;
    const info = await fs.stat(file).catch(() => null);
    if (info?.isFile()) found.set(id, { agent: 'goose', id, file, modified: info.mtimeMs, cwd: head.cwd });
  }
  const sessions = [...found.values()].sort((a, b) => b.modified - a.modified);
  return { sessions, ...(unreadable ? { unreadable } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

/** The record of a pre-1.10 session's text: a metadata line, then one message per line. */
export function parseGooseSession(text: string, cwd?: string): SessionRecord {
  const parser = new GooseSession(cwd);
  let first = true;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const o = obj(parseJson(line));
    if (first && 'working_dir' in o && !('role' in o)) {
      first = false;
      parser.info({ id: o.id, cwd: o.working_dir, created: o.created_at, updated: o.updated_at });
      continue;
    }
    first = false;
    if (o.role !== 'user' && o.role !== 'assistant') continue;
    parser.message(o.role, o.content, o.created, o.metadata);
  }
  return parser.finish();
}

async function readDb(session: SessionFile, env: NodeJS.ProcessEnv): Promise<SessionRecord> {
  const db = session.file;
  const parser = new GooseSession(session.cwd);
  const row = (await sqliteQuery(db, 'SELECT id, working_dir, created_at, updated_at FROM sessions WHERE id = ?', [session.id], env))[0];
  if (row) parser.info({ id: row.id, cwd: row.working_dir, created: row.created_at, updated: row.updated_at });
  const messages = async (id: string, scope: string): Promise<void> => {
    const rows = await sqliteQuery(db, 'SELECT role, content_json, created_timestamp, metadata_json FROM messages WHERE session_id = ? ORDER BY created_timestamp, id', [id], env);
    for (const m of rows) parser.message(m.role, m.content_json, m.created_timestamp, m.metadata_json, scope);
  };
  await messages(session.id, '');
  // A sub-agent's edits and commands belong to the session that started it.
  const tables = await sqliteTables(db, env);
  const columns = tables.has('sessions') ? new Set((await sqliteQuery(db, "SELECT name FROM pragma_table_info('sessions')", [], env)).map((r) => String(r.name))) : new Set<string>();
  if (columns.has('parent_session_id')) {
    const children = await sqliteQuery(db, 'SELECT id FROM sessions WHERE parent_session_id = ? ORDER BY created_at, id', [session.id], env);
    for (const c of children) {
      const id = str(c.id);
      if (id) await messages(id, id);
    }
  }
  return parser.finish();
}

/** Read one Goose session (a row of `sessions.db`, or a pre-1.10 `.jsonl` file). */
export async function readGooseSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const rec = session.file.endsWith('.jsonl') ? parseGooseSession(await fs.readFile(session.file, 'utf8'), session.cwd) : await readDb(session, env);
  rec.id ||= session.id;
  // With no message times at all, the session ran at least until it was last written.
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}

/** Whether a file is Goose's session database, for `--from-session <sessions.db>`: a SQLite file named `sessions.db`. */
export async function gooseDatabaseFile(file: string): Promise<boolean> {
  if (path.basename(file) !== GOOSE_DB) return false;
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

/** The newest listable session of a database file given by path (`--from-session <sessions.db>`). */
export async function newestInDb(file: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile | undefined> {
  const columns = new Set((await sqliteQuery(file, "SELECT name FROM pragma_table_info('sessions')", [], env)).map((r) => String(r.name)));
  const where = ['EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id)'];
  if (columns.has('parent_session_id')) where.push("(s.parent_session_id IS NULL OR s.parent_session_id = '')");
  if (columns.has('session_type')) where.push("s.session_type NOT IN ('sub_agent', 'hidden')");
  const rows = await sqliteQuery(file, `SELECT s.id, s.working_dir, s.created_at, s.updated_at FROM sessions s WHERE ${where.join(' AND ')}`, [], env);
  const list = rows.flatMap((r) => {
    const id = str(r.id);
    return id ? [{ agent: 'goose' as const, id, file, modified: gooseTime(r.updated_at) ?? gooseTime(r.created_at) ?? 0, ...(str(r.working_dir) ? { cwd: str(r.working_dir)! } : {}) }] : [];
  });
  return list.sort((a, b) => b.modified - a.modified)[0];
}
