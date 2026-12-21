import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader } from './sqlite-read.js';
import type { Row } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, SessionFile, SessionRecord } from './session.js';

/**
 * Zed agent threads (the editor's agent panel) for a handoff brief, read from Zed's own thread database.
 *
 * Adapted from Vibe Atlas's reader (`backend/src/zed-session.ts`, same authors, MIT; its log
 * `logs/2026-12-21-r17-zed.md`), which maps the same database for its recap. Zed does not document the format;
 * this follows its public source (github.com/zed-industries/zed), read at tag `v1.33.0` (3b41dc2, the newest) and,
 * for the older tool shapes, `v0.230.0` (402b87b). Zed was not installed or run and no thread was captured:
 *
 * - `crates/agent/src/db.rs`: the `threads` table of `threads/threads.db` under Zed's data folder
 *   (`id TEXT PRIMARY KEY, summary TEXT, updated_at TEXT (RFC 3339), data_type TEXT, data BLOB`, then, added
 *   later, `parent_id`, `folder_paths`, `folder_paths_order`, `created_at`). `data_type` is `zstd` (what Zed writes
 *   today: the thread's JSON, zstd level 3) or `json` (older rows). `parent_id` is the thread a sub-agent was
 *   spawned from; `folder_paths` are the worktree roots of the project the thread was opened in, one per line,
 *   sorted (`crates/util/src/path_list.rs`). A thread is read in full on opening, so the row is rewritten as the
 *   thread changes: it holds the last state.
 * - `crates/paths/src/paths.rs` `data_dir()`: macOS `~/Library/Application Support/Zed`, Linux and FreeBSD
 *   `$XDG_DATA_HOME/zed` (`$FLATPAK_XDG_DATA_HOME` first under Flatpak), Windows `%LOCALAPPDATA%\Zed`.
 *   (`--user-data-dir` moves it; that flag is not known here: `BATON_ZED_DIR` names the folder.)
 * - `crates/agent/src/db.rs` (`DbThread`, version "0.3.0"): `{ title, messages, updated_at, model, ... }`. A message
 *   is serde's external tagging: `{ "User": { id, content: [{ "Text": s } | { "Mention": ... } | { "Image": ... }] } }`,
 *   `{ "Agent": { content: [{ "Text": s } | { "Thinking": ... } | { "ToolUse": { id, name, raw_input, input:
 *   { type: "json", value }, is_input_complete } }], tool_results: { <tool use id>: { tool_use_id, tool_name,
 *   is_error, content, output } } } }`, `"Resume"`, `{ "Compaction": ... }`. `crates/agent/src/legacy_thread.rs`:
 *   threads of the first agent panel have `messages` of `{ role, segments, tool_uses, tool_results }`.
 * - Tools, `crates/agent/src/tools/*.rs`: `edit_file { path, edits: [{ old_text, new_text }] }`, `write_file
 *   { path, content }` (their `output` is `{ input_path, new_text, old_text, diff }`; the v0.230 `edit_file` is
 *   `{ display_description, path, mode: edit | create | overwrite }` with the edit only in the output), `read_file`,
 *   `terminal` and `sandboxed_terminal { command, cd, timeout_ms? }`, `move_path { source_path, destination_path }`,
 *   `copy_path`, `delete_path { path }`, `ask_user { question, options, allow_free_text }` (answered: its result
 *   is `The user selected: ...`), and read-only or other tools (`grep`, `find_path`, `list_directory`, the
 *   language-server tools, `fetch`, `search_web`, `spawn_agent`, MCP tools) which touch no file.
 * - **No plan.** `crates/agent/src/tools.rs` (v1.33.0) lists every tool of Zed's own agent: none keeps a plan or
 *   to-do list. So a Zed brief has no plan section; the receiving agent is told the goal and the open items only.
 *   (An external agent run in Zed keeps its own thread, not in `threads.db`.)
 * - A command's result text (`terminal_tool.rs` `process_content`) says how it ended: `Command "<cmd>" failed with
 *   exit code N.`, `Command "<cmd>" timed out.`, `The user stopped this command.`, `Command terminated
 *   unexpectedly.` (no exit code: unknown), `Command cancelled: ...` (a sandbox permission refused: it never
 *   ran); an `is_error` result never ran. Output of a command that exited 0 is the fenced output.
 *
 * What the record does not have: whether the person rejected an edit afterwards in Zed's review, and the folder of a
 * thread saved before Zed kept `folder_paths` (not found from a folder; `--from-session <threads.db>` reads the
 * newest thread of a database).
 *
 * Reading the blob: SQLite through the reader OpenCode's database uses (`sqlite-read.ts`, immutable-first, so the
 * database is not touched); the blob is fetched as `hex(data)` (the two readers differ on blobs) and decompressed
 * with `zlib.zstdDecompressSync`, which Node has from 22.15 (and 23.8). On an older Node (Baton supports 20) Zed's
 * threads cannot be read, and the error says so; threads of the `json` kind are read anywhere. Outputs, file
 * contents and reasoning are never kept.
 *
 * Not read: external agents' threads, the review state, `Compaction` summaries, images.
 */

/** What is said when Zed's threads cannot be decompressed here. */
export function noZstd(): string {
  return `Zed keeps its agent threads compressed with zstd, which Node ${process.versions.node} cannot read: reading them needs Node 22.15 or later`;
}

type Decompress = (b: Buffer, o?: object) => Buffer;
const zstdOf = (): Decompress | undefined => {
  const f = (zlib as unknown as { zstdDecompressSync?: Decompress }).zstdDecompressSync;
  return typeof f === 'function' ? f : undefined;
};

/** Whether this Node can decompress Zed's threads (22.15 and later). */
export const canReadZstd = (): boolean => zstdOf() !== undefined;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The text of a tool result's content: a string, `{ "Text": s }`, `{ text }`, `{ type: "text", text }`, or a list of them. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(contentText).filter((t) => t !== '').join('\n');
  const o = obj(content);
  for (const key of Object.keys(o)) if (key.toLowerCase() === 'text' && typeof o[key] === 'string') return o[key] as string;
  return '';
}

/** A tool use's input: `{ type: "json", value }` as Zed writes it now, or the bare JSON of a legacy thread. */
function inputOf(use: Record<string, unknown>): Record<string, unknown> {
  const o = obj(use.input);
  if (o.type === 'json' && 'value' in o && Object.keys(o).length === 2) return obj(o.value);
  if (o.type === 'text' && Object.keys(o).length === 2) return {};
  if (Object.keys(o).length > 0) return o;
  if (typeof use.raw_input === 'string') {
    try {
      return obj(JSON.parse(use.raw_input));
    } catch {
      // not JSON
    }
  }
  return {};
}

interface Call {
  name: string;
  input: Record<string, unknown>;
  /** The call was complete (`is_input_complete`; a legacy call always is). */
  complete: boolean;
  result?: string;
  isError?: boolean;
  /** The tool's raw `output`. */
  output: Record<string, unknown>;
}

interface Result {
  text: string;
  isError: boolean;
  output: Record<string, unknown>;
}

const EDIT = new Set(['edit_file', 'write_file', 'streaming_edit_file', 'create_file']);
const WRITES = new Set(['write_file', 'create_file']);
const RUN = new Set(['terminal', 'sandboxed_terminal']);

/** One Zed thread (and, for a sub-agent, its parent's record to add to): {@link thread}, then {@link finish}. */
export class ZedThread {
  readonly rec: SessionRecord;
  private readonly roots: string[];
  private readonly calls: Call[] = [];
  private lastText = '';

  /**
   * @param roots - the thread's worktree roots (`folder_paths`); the first is the folder tool paths fall back to
   * @param into - a parent's record: a sub-agent's files and commands join it, its prompts and questions do not
   */
  constructor(
    roots: readonly string[],
    private readonly into?: SessionRecord,
  ) {
    this.roots = roots.map((r) => path.resolve(r));
    this.rec = into ?? emptyRecord('zed');
    this.rec.cwd ??= this.roots[0];
  }

  /** A path a tool was given: absolute, `~/`, or relative with the worktree root's name first (what Zed asks the model to write). */
  private resolve(given: string): string {
    if (given === '~' || given.startsWith('~/') || given.startsWith('~\\')) return path.join(os.homedir(), given.slice(1));
    if (path.isAbsolute(given)) return path.resolve(given);
    const first = given.split(/[\\/]/)[0]!;
    const same = process.platform === 'win32' ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase() : (a: string, b: string) => a === b;
    for (const root of this.roots) if (same(path.basename(root), first)) return path.resolve(path.dirname(root), given);
    return path.resolve(this.roots[0] ?? process.cwd(), given);
  }

  /** Reads a decoded thread: a current one (`messages` of `{ User } | { Agent }`) or a legacy one (`messages` with a `role`). */
  thread(data: unknown): void {
    const messages = arr(obj(data).messages);
    const results = new Map<string, Result>();
    const add = (r: unknown, fallbackId?: string): void => {
      const o = obj(r);
      const id = str(o.tool_use_id) ?? fallbackId;
      if (id) results.set(id, { text: contentText(o.content), isError: o.is_error === true, output: obj(o.output) });
    };
    // First the results, by the tool use they answer: a current message holds them as a map beside its tool uses, a legacy one as a list.
    for (const m of messages) {
      const msg = obj(m);
      for (const [id, r] of Object.entries(obj(obj(msg.Agent).tool_results))) add(r, id);
      for (const r of arr(msg.tool_results)) add(r);
    }
    const call = (name: string, use: Record<string, unknown>, complete: boolean): void => {
      const result = results.get(str(use.id) ?? '');
      this.calls.push({ name, input: inputOf(use), complete, ...(result ? { result: result.text, isError: result.isError } : {}), output: result?.output ?? {} });
    };
    for (const m of messages) {
      const msg = obj(m);
      if (msg.User || msg.role === 'user') {
        // The person spoke: whatever the agent asked before is answered or moot.
        this.lastText = '';
        const text = msg.User
          ? arr(obj(msg.User).content)
              .map((c) => (typeof obj(c).Text === 'string' ? (obj(c).Text as string) : ''))
              .join('\n')
          : msg.segments
            ? arr(msg.segments)
                .map((s) => (str(obj(s).text) && obj(s).type !== 'thinking' ? (obj(s).text as string) : ''))
                .join('\n')
            : (str(msg.text) ?? '');
        this.prompt(text);
      } else if (msg.Agent) {
        const texts: string[] = [];
        for (const item of arr(obj(msg.Agent).content)) {
          const o = obj(item);
          if (typeof o.Text === 'string') texts.push(o.Text);
          const use = obj(o.ToolUse);
          const name = str(use.name);
          if (name) call(name, use, use.is_input_complete !== false);
        }
        this.lastText = texts.join('\n');
      } else if (msg.role === 'assistant') {
        const texts = arr(msg.segments)
          .map((s) => (obj(s).type !== 'thinking' && typeof obj(s).text === 'string' ? (obj(s).text as string) : ''))
          .filter((t) => t !== '');
        this.lastText = texts.join('\n');
        for (const use of arr(msg.tool_uses)) {
          const name = str(obj(use).name);
          if (name) call(name, obj(use), true);
        }
      }
    }
  }

  private prompt(raw: string): void {
    if (this.into) return;
    const said = promptText(raw);
    if (said !== undefined) this.rec.prompts.push(said);
  }

  private file(p: string, change: FileChange): void {
    const file = this.resolve(p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? change));
  }

  /** Puts what the calls did on the record. */
  finish(): SessionRecord {
    const rec = this.rec;
    const asks: { question: string; open: boolean }[] = [];
    for (const call of this.calls) {
      rec.toolCalls++;
      const { name, input } = call;
      // A call with no result, or an error result (an error in the tool, a refusal, a failed edit), did not happen.
      const failed = !call.complete || call.result === undefined || call.isError === true;
      if (name === 'ask_user') {
        const question = str(input.question);
        if (question) asks.push({ question: question.trim(), open: failed || !/^The user selected: /.test(call.result ?? '') });
        continue;
      }
      if (EDIT.has(name)) {
        if (!failed) this.edit(call);
      } else if (RUN.has(name)) this.run(call);
      else if (name === 'delete_path') {
        const file = str(input.path);
        if (file && !failed) this.file(file, 'deleted');
      } else if (name === 'move_path' || name === 'copy_path') {
        const from = str(input.source_path);
        const to = str(input.destination_path);
        if (from && to && !failed) {
          if (name === 'move_path') this.file(from, 'deleted');
          this.file(to, 'created');
        }
      }
    }
    // Not a sub-agent: its questions are its own.
    if (!this.into) rec.questions = [...asks.filter((a) => a.open).map((a) => a.question), ...questionsIn(this.lastText)].slice(-5);
    this.calls.length = 0;
    addCommandFiles(rec);
    return rec;
  }

  /**
   * `edit_file` and `write_file`: Zed's own `output` (the file before and after) says whether the file changed and
   * whether it is new, also for v0.230's `edit_file`, whose input holds only a description; without it, the input.
   */
  private edit(call: Call): void {
    const { name, input, output } = call;
    const reported = str(output.input_path) ?? str(output.original_path);
    const given = str(input.path);
    const file = reported && path.isAbsolute(reported) ? reported : (given ?? reported);
    if (!file) return;
    const mode = input.mode;
    const writes = WRITES.has(name) || mode === 'create' || mode === 'overwrite' || mode === 'write';
    if (typeof output.new_text === 'string' && typeof output.old_text === 'string') {
      // "No edits were made.": the file came out as it went in.
      if (output.old_text === output.new_text && !str(output.diff)) return;
      this.file(file, writes && output.old_text === '' && output.new_text !== '' ? 'created' : 'edited');
      return;
    }
    this.file(file, mode === 'create' ? 'created' : 'edited');
  }

  /** How a command ended, from its result text (see the top of this file). */
  private run(call: Call): void {
    const command = str(call.input.command);
    if (!command) return;
    const unknown = (): void => void this.rec.commands.push({ command, failed: false, unrecorded: true });
    const { result } = call;
    if (!call.complete || result === undefined) return unknown();
    // An error result: Zed did not run it (refused by the person, a bad directory, a command it would not start).
    if (call.isError) return;
    const text = result.trimStart();
    if (/^Command cancelled:/.test(text)) return;
    // Stopped by the person, or ended with no exit code: how it went is not known.
    if (/^The user stopped this command\./.test(text) || /^Command terminated unexpectedly\./.test(text)) return unknown();
    const head = /^Command "[^\n]*" (timed out|failed with exit code (-?\d+))\./.exec(text);
    if (head?.[1] === 'timed out') {
      this.rec.commands.push({ command, failed: true });
      return;
    }
    if (head?.[2] !== undefined) {
      const exit = Number(head[2]);
      this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
      return;
    }
    // The fenced output (or "Command executed successfully.") of a command that exited 0.
    this.rec.commands.push({ command, failed: false });
  }
}

/** Parse one thread held in memory: its JSON as Zed stores it (uncompressed). `cwd` is the worktree root. */
export function parseZedSession(json: string, cwd?: string): SessionRecord {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    data = {};
  }
  const parser = new ZedThread([cwd ?? process.cwd()]);
  parser.thread(data);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Where the threads are

/**
 * Zed's data folder: `$BATON_ZED_DIR` (ours, for tests and unusual installs), else per system as Zed's
 * `paths::data_dir()` does: `~/Library/Application Support/Zed` on macOS, `%LOCALAPPDATA%\Zed` on Windows,
 * `$XDG_DATA_HOME/zed` (`$FLATPAK_XDG_DATA_HOME` first) elsewhere.
 */
export function zedDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.BATON_ZED_DIR) return env.BATON_ZED_DIR;
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Zed');
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Zed');
  return path.join(env.FLATPAK_XDG_DATA_HOME || env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'zed');
}

/** The thread database (`threads/threads.db` in the data folder). */
export function zedThreadsDb(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return path.join(zedDataDir(env, platform), 'threads', 'threads.db');
}

/** The `threads` table's columns (older databases lack `parent_id`, `folder_paths` and `created_at`). */
async function columns(db: string, env: NodeJS.ProcessEnv): Promise<Set<string>> {
  const rows = await sqliteQuery(db, "SELECT name FROM pragma_table_info('threads')", [], env).catch(() => [] as Row[]);
  return new Set(rows.map((r) => String(r.name)));
}

const time = (v: unknown): number | undefined => {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
};

/** What {@link findZedSessions} found, and why some of it cannot be read here. */
export interface ZedFound {
  sessions: SessionFile[];
  /** Set when Zed's threads for the folder are there and cannot be read here (no SQLite reader, no zstd). */
  unreadable?: string;
}

/**
 * The Zed threads recorded for `root` (the folder as given and its real path): threads whose project had it, or a
 * folder inside it, as a worktree root, newest first. Sub-agent threads are read with their parent. Where Node
 * cannot decompress zstd, the compressed threads are left out and `unreadable` says why.
 */
export async function findZedSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<ZedFound> {
  const db = zedThreadsDb(env);
  if (!(await fs.stat(db).catch(() => null))?.isFile()) return { sessions: [] };
  if (!(await sqliteReader(env))) return { sessions: [], unreadable: `Zed keeps its agent threads in ${path.basename(db)} (SQLite); ${NO_SQLITE_READER}.` };
  const cols = await columns(db, env);
  if (!cols.has('id') || !cols.has('updated_at') || !cols.has('folder_paths')) return { sessions: [] };
  const roots = folderAliases(root);
  const sql = `SELECT id, updated_at, data_type, folder_paths FROM threads WHERE ${cols.has('parent_id') ? 'parent_id IS NULL AND ' : ''}folder_paths IS NOT NULL AND folder_paths != '' ORDER BY updated_at DESC`;
  const rows = await sqliteQuery(db, sql, [], env).catch(() => [] as Row[]);
  const sessions: SessionFile[] = [];
  let compressed = 0;
  for (const r of rows) {
    const id = str(r.id);
    const modified = time(r.updated_at);
    if (!id || modified === undefined) continue;
    const cwd = String(r.folder_paths)
      .split('\n')
      .filter((p) => p !== '')
      .map((p) => path.resolve(p))
      .find((p) => roots.some((x) => within(p, x)));
    if (!cwd) continue;
    if (r.data_type === 'zstd' && !canReadZstd()) {
      compressed++;
      continue;
    }
    sessions.push({ id, file: db, modified, agent: 'zed', cwd });
  }
  return { sessions, ...(compressed > 0 ? { unreadable: `${noZstd()}.` } : {}) };
}

/** Whether a file given by path is Zed's thread database (named `threads.db`, with SQLite's header). */
export async function zedThreadsFile(file: string): Promise<boolean> {
  if (path.basename(file) !== 'threads.db') return false;
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const head = Buffer.alloc(16);
    const { bytesRead } = await handle.read(head, 0, 16, 0);
    return bytesRead === 16 && head.toString('latin1') === 'SQLite format 3\0';
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Reading one thread

/** Compressed threads larger than this are not read (the blob is fetched as hex). */
const MAX_BLOB = 50_000_000;
const MAX_JSON = 512 * 1024 * 1024;

/** A thread's JSON from its row (`data_type` and the blob as hex); throws, saying why, when it cannot be read. */
export function decodeThread(dataType: string, hex: string | undefined): unknown {
  if (hex === undefined || hex === '') throw new Error('a Zed thread is too large to read, or empty');
  const raw = Buffer.from(hex, 'hex');
  let text: Buffer = raw;
  if (dataType === 'zstd') {
    const unzip = zstdOf();
    if (!unzip) throw new Error(`${noZstd()}.`);
    try {
      text = unzip(raw, { maxOutputLength: MAX_JSON });
    } catch (error) {
      throw new Error(`a Zed thread could not be decompressed (${(error as Error).message.split('\n')[0]}).`);
    }
  } else if (dataType !== 'json') throw new Error(`a Zed thread has an unknown data type (${dataType}).`);
  try {
    return JSON.parse(text.toString('utf8'));
  } catch {
    throw new Error('a Zed thread is not JSON.');
  }
}

const SELECT = `SELECT id, updated_at, data_type, CASE WHEN length(data) <= ${MAX_BLOB} THEN hex(data) END AS data`;

async function readOne(db: string, id: string, env: NodeJS.ProcessEnv, cols: Set<string>): Promise<Row | undefined> {
  const extra = `${cols.has('created_at') ? ', created_at' : ''}${cols.has('folder_paths') ? ', folder_paths' : ''}`;
  return (await sqliteQuery(db, `${SELECT}${extra} FROM threads WHERE id = ?`, [id], env))[0];
}

/**
 * Reads one thread and, at any depth, its sub-agents' threads. `session.file` is the database; a thread that is not
 * in it stands for the newest one (a `threads.db` given by path). Throws when the thread cannot be read here.
 */
export async function readZedSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const db = session.file;
  if (!(await sqliteReader(env))) throw new Error(`${path.basename(db)} is Zed's thread database (SQLite): ${NO_SQLITE_READER}.`);
  const cols = await columns(db, env);
  let id = session.id;
  let row = await readOne(db, id, env, cols).catch(() => undefined);
  if (!row) {
    const newest = (await sqliteQuery(db, `SELECT id FROM threads ${cols.has('parent_id') ? 'WHERE parent_id IS NULL ' : ''}ORDER BY updated_at DESC LIMIT 1`, [], env).catch(() => []))[0];
    if (newest) {
      id = String(newest.id);
      row = await readOne(db, id, env, cols).catch(() => undefined);
    }
  }
  if (!row) throw new Error(`${path.basename(db)} holds no Zed thread.`);
  const folders = String(row.folder_paths ?? '')
    .split('\n')
    .filter((p) => p !== '')
    .map((f) => path.resolve(f));
  const roots = [...new Set([...(session.cwd ? [session.cwd] : []), ...folders])];
  if (roots.length === 0) roots.push(process.cwd());
  const parser = new ZedThread(roots);
  parser.rec.id = id;
  span(parser.rec, time(row.created_at));
  span(parser.rec, time(row.updated_at) ?? (session.modified > 0 ? session.modified : undefined));
  parser.thread(decodeThread(String(row.data_type), str(row.data)));
  const rec = parser.finish();
  if (cols.has('parent_id')) {
    const kids = await sqliteQuery(db, 'WITH RECURSIVE kids(id) AS (SELECT id FROM threads WHERE parent_id = ? UNION SELECT t.id FROM threads t JOIN kids k ON t.parent_id = k.id) SELECT id FROM kids ORDER BY id LIMIT 500', [id], env).catch(() => [] as Row[]);
    for (const kid of kids) {
      const child = await readOne(db, String(kid.id), env, cols).catch(() => undefined);
      if (!child) continue;
      let data: unknown;
      try {
        data = decodeThread(String(child.data_type), str(child.data));
      } catch {
        continue;
      }
      // A sub-agent's prompt and questions are not the thread's: only its files and commands join it.
      const sub = new ZedThread(roots, rec);
      sub.thread(data);
      sub.finish();
    }
  }
  return rec;
}
