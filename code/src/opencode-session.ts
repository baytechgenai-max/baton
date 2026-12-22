import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader, sqliteTables } from './sqlite-read.js';
import type { Row } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, patchFiles, promptText, questionsIn, span, stepStatus, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * OpenCode sessions for a handoff brief, read from OpenCode's own store.
 *
 * Adapted from Vibe Atlas's reader (`backend/src/opencode-session.ts`, same authors, MIT), which
 * maps the same store for its recap; the shapes below are OpenCode's (github.com/anomalyco/opencode,
 * formerly sst/opencode), read at these tags:
 *
 * - v1.1.65: `packages/opencode/src/storage/storage.ts`, `session/message-v2.ts`, `session/prompt.ts`,
 *   `tool/{bash,edit,write,multiedit,apply_patch,todo,question}.ts`, `session/todo.ts`, `question/index.ts`;
 * - v1.2.0: `storage/db.ts`, `storage/json-migration.ts`, `session/session.sql.ts`; v1.19.6: `packages/core/src/session/sql.ts`;
 * - v2.6.6: `packages/core/src/session/{sql,history}.ts`, `packages/schema/src/session-message.ts`,
 *   `packages/core/src/tool/plugin/{shell,edit,write,patch,todo,question}.ts`.
 *
 * Where: `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode` (the XDG layout on every system,
 * macOS and Windows included). OpenCode has kept sessions three ways:
 *
 * 1. 1.0 to 1.1: JSON files under `storage/`: `session/<project id>/<session id>.json`
 *    (`{ id, directory, parentID?, title, time: { created, updated } }`), `message/<session id>/<id>.json`
 *    (`{ role, time: { created, completed? } }`), `part/<message id>/<id>.json` (`{ type, ... }`).
 * 2. 1.2 to 1.19: SQLite `opencode.db` (WAL), tables `session (id, parent_id, directory, title,
 *    time_created, time_updated)`, `message (id, session_id, data)`, `part (id, message_id,
 *    session_id, data)`; `data` is the JSON of (1) without its ids. 1.2 copied the files in.
 * 3. 2.x: the same file, tables `session_v2`, `session_message (session_id, type, seq, time_created,
 *    data)` and, from 2.4, `session_part (message_id, ordinal, data)`: an assistant message's content
 *    is its part rows in ordinal order, then any `content` still inline. 2.x copies each 1.x session
 *    into `session_v2` under the same id. `OPENCODE_DB` names another file (relative to the data folder);
 *    other channels' builds use `opencode-<channel>.db`. Every `opencode*.db` is read.
 *
 * A session found in more than one place is read once: from 2.x's tables, else 1.x's, else the files.
 * Sub-agents (the `task` / `subagent` tool) run as child sessions; like Claude Code's sidechains and
 * Codex's sub-agent rollouts they are not the session's own record (files they changed still show as
 * uncommitted ones). A command the person ran themselves (`!ls`) is not the agent's and is skipped:
 * 1.x writes it as a synthetic user message "The following tool was executed by the user" followed by
 * an assistant message holding the bash part; 2.x as a `shell` message.
 *
 * Tools read (1.x part `{ type: "tool", tool, state: { status, input, output?, metadata? } }`; 2.x
 * content item `{ type: "tool", name, state: { status, input, content?, metadata? }, time }`):
 * `todowrite { todos: [{ content, status }] }` for the plan (cancelled dropped); `question { questions:
 * [{ question, ... }] }` for questions, answered when its metadata holds a non-empty answer; `edit`,
 * `write`, `multiedit` (`filePath` in 1.x, `path` in 2.x), `apply_patch` / `patch` (the files in its
 * metadata, else its `*** Begin Patch` envelope) for files, counted once completed; `bash` / `shell`
 * `{ command }` with the exit code OpenCode keeps in the metadata (`exit`; 1.x null = a signal ended
 * it, a timeout or an abort noted in a `<bash_metadata>` block; 2.x `exit`, `signal`, `timeout`,
 * `killed`, `interrupted`, `status: "running"` for a command moved to the background). Unknown, never
 * guessed ("outcome not recorded by OpenCode"): a call the session ended during, a background run, a
 * process OpenCode lost. A refused or interrupted call is not a run. Outputs, file contents and
 * reasoning are never kept.
 *
 * Kilo Code 7 is a fork of OpenCode and keeps its sessions the same way, in its own data folder
 * (`$XDG_DATA_HOME/kilo/kilo.db`; github.com/Kilo-Org/kilocode, tag v7.10.0, commit e615748, as Vibe Atlas
 * read it: `packages/core/src/global.ts` `app = "kilo"`, `packages/opencode/src/storage/db.ts` `kilo.db`,
 * `kilo-<channel>.db` and `$KILO_DB`, `packages/core/src/session/sql.ts`). Its shell tool is still `bash`, and
 * closes its output with a `<shell_metadata>` block where OpenCode writes `<bash_metadata>`. So it is read by
 * the same code with a {@link KILO_FLAVOR}: data folder `kilo`, `kilo*.db`, `$KILO_DB`, and `$BATON_KILO_DIR`
 * (ours) for the folder; the sessions are labelled `kilo`.
 *
 * MiMo Code (XiaomiMiMo/MiMo-Code, Xiaomi's OpenCode fork) keeps its sessions in the same 1.x tables (`session`,
 * `message`, `part`) in `mimocode.db`: `$MIMOCODE_HOME/data` when `MIMOCODE_HOME` is an absolute path, else
 * `$XDG_DATA_HOME/mimocode` (xdg-basedir: on macOS `~/Library/Application Support/mimocode`, on Windows
 * `%LOCALAPPDATA%\mimocode`, elsewhere `~/.local/share/mimocode`); `$MIMOCODE_DB` names another file (relative to
 * the data folder) and `$BATON_MIMOCODE_DIR` (ours) replaces the folder. Its tools differ from OpenCode's in their
 * input keys (snake_case: `file_path`, `old_string`, `new_string`, `patch_text`) and it has no `todowrite`: the plan
 * is the session's work items in the `task` table (`summary`, `status`: open / in_progress / blocked / done /
 * abandoned) or, when there are none, its older `todo` table (`content`, `status`). Read in XiaomiMiMo/MiMo-Code
 * v0.1.18 (c76be68): `packages/cli/src/storage/db.ts`, `session/session.sql.ts`, `task/task.sql.ts`, `tool/*.ts`,
 * `packages/shared/src/global.ts`; the sessions are labelled `mimocode`.
 */

/** Whose store this is: OpenCode's, or Kilo Code 7's (a fork keeping its sessions in the same shapes). */
export interface OpenCodeFlavor {
  agent: 'opencode' | 'kilo' | 'mimocode';
  label: string;
  /** The folder under the XDG data folder. */
  dir: string;
  /** Baton's own variable that names the data folder (tests, unusual installs). */
  ourEnv: string;
  dbPattern: RegExp;
  /** The product's own variable naming a database file. */
  dbEnv: string;
}

export const OPENCODE_FLAVOR: OpenCodeFlavor = { agent: 'opencode', label: 'OpenCode', dir: 'opencode', ourEnv: 'BATON_OPENCODE_DIR', dbPattern: /^opencode.*\.db$/, dbEnv: 'OPENCODE_DB' };
export const KILO_FLAVOR: OpenCodeFlavor = { agent: 'kilo', label: 'Kilo Code', dir: 'kilo', ourEnv: 'BATON_KILO_DIR', dbPattern: /^kilo.*\.db$/, dbEnv: 'KILO_DB' };
export const MIMOCODE_FLAVOR: OpenCodeFlavor = { agent: 'mimocode', label: 'MiMo Code', dir: 'mimocode', ourEnv: 'BATON_MIMOCODE_DIR', dbPattern: /^mimocode.*\.db$/, dbEnv: 'MIMOCODE_DB' };

const EDIT = new Set(['edit', 'write', 'multiedit', 'apply_patch', 'patch']);
const RUN = new Set(['bash', 'shell']);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function parseJson(v: unknown): Record<string, unknown> {
  if (typeof v !== 'string') return obj(v);
  try {
    return obj(JSON.parse(v));
  } catch {
    return {};
  }
}

/** The text a 2.x tool result carries: its `content` items' `text`. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((c) => (typeof c === 'string' ? c : (str(obj(c).text) ?? '')))
    .filter(Boolean)
    .join('\n');
}

interface ToolCall {
  name: string;
  status?: string;
  input: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** The result text, only to tell how a call ended; never kept. */
  text: string;
  v2: boolean;
  at?: number;
}

/**
 * One OpenCode session, message by message: {@link v1} for a 1.x message (files or tables) and its
 * parts, {@link v2} for a 2.x `session_message` row; then {@link finish}.
 */
export class OpenCodeSession {
  readonly rec: SessionRecord;
  private readonly asks: { questions: string[]; answered: boolean }[] = [];
  private lastAssistantText = '';
  /** 1.x: the next assistant message holds a command the person ran (`!ls`), not the agent. */
  private personRan = false;
  /** MiMo Code's tools take snake_case inputs (`file_path`, `old_string`, `patch_text`) and mark new files in its diff. */
  private readonly mimo: boolean;

  constructor(cwd?: string, agent: OpenCodeFlavor['agent'] = 'opencode') {
    this.rec = emptyRecord(agent);
    if (cwd) this.rec.cwd = cwd;
    this.mimo = agent === 'mimocode';
  }

  /** The session's own row or file: id, folder, when it started. */
  info(i: { id?: unknown; directory?: unknown; created?: unknown }): void {
    this.rec.id ||= str(i.id) ?? '';
    this.rec.cwd ??= str(i.directory);
    span(this.rec, num(i.created));
  }

  private prompt(words: string, at: number | undefined): void {
    span(this.rec, at);
    const text = words.trim();
    // A slash command is the person driving OpenCode, not a prompt.
    if (text === '' || text.startsWith('/')) return;
    const said = promptText(text);
    if (said === undefined) return;
    this.rec.prompts.push(said);
    this.asks.length = 0;
    this.lastAssistantText = '';
  }

  /** A 1.x message (`{ role, time }`) and its parts. */
  v1(info: Record<string, unknown>, parts: readonly Record<string, unknown>[]): void {
    const at = num(obj(info.time).created);
    if (info.role === 'user') {
      this.personRan = parts.some((p) => p.type === 'text' && p.synthetic === true && typeof p.text === 'string' && p.text.startsWith('The following tool was executed by the user'));
      if (this.personRan) return span(this.rec, at);
      this.prompt(parts.filter((p) => p.type === 'text' && p.synthetic !== true && p.ignored !== true).map((p) => (typeof p.text === 'string' ? p.text : '')).join('\n'), at);
      return;
    }
    if (info.role !== 'assistant') return;
    span(this.rec, at);
    span(this.rec, num(obj(info.time).completed));
    if (this.personRan) {
      this.personRan = false;
      return;
    }
    const said: string[] = [];
    let tools = 0;
    for (const p of parts) {
      if (p.type === 'text' && p.synthetic !== true && typeof p.text === 'string') said.push(p.text);
      if (p.type !== 'tool') continue;
      tools++;
      const state = obj(p.state);
      const meta = obj(state.metadata);
      this.tool({
        name: str(p.tool) ?? '',
        status: str(state.status),
        input: obj(state.input),
        meta,
        text: typeof state.output === 'string' ? state.output : typeof meta.output === 'string' ? meta.output : '',
        v2: false,
        at: num(obj(state.time).end) ?? num(obj(state.time).start),
      });
    }
    if (said.join('').trim() || tools) this.lastAssistantText = said.join('\n');
  }

  /** A 2.x `session_message` row: its `type`, its `data` (parts as `content`), when it was made. */
  v2(type: string, data: Record<string, unknown>, created?: number): void {
    const at = num(obj(data.time).created) ?? created;
    if (type === 'user') return this.prompt(typeof data.text === 'string' ? data.text : '', at);
    if (type !== 'assistant') return void span(this.rec, at);
    span(this.rec, at);
    span(this.rec, num(obj(data.time).completed));
    const said: string[] = [];
    let tools = 0;
    for (const raw of arr(data.content)) {
      const item = obj(raw);
      if (item.type === 'text' && typeof item.text === 'string') said.push(item.text);
      if (item.type !== 'tool') continue;
      tools++;
      const state = obj(item.state);
      const times = obj(item.time);
      this.tool({
        name: str(item.name) ?? '',
        status: str(state.status),
        input: obj(state.input),
        meta: obj(state.metadata),
        text: contentText(state.content),
        v2: true,
        at: num(times.completed) ?? num(times.ran) ?? num(times.created),
      });
    }
    if (said.join('').trim() || tools) this.lastAssistantText = said.join('\n');
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? change));
  }

  private tool(t: ToolCall): void {
    this.rec.toolCalls++;
    span(this.rec, t.at);
    // The agent went on: whatever it asked before was answered (or set aside).
    if (t.name !== 'question') this.asks.length = 0;
    if (t.name === 'todowrite') {
      if (t.status === 'error' || !Array.isArray(t.input.todos)) return;
      this.rec.plan = (t.input.todos as unknown[]).flatMap((x): PlanStep[] => {
        const todo = obj(x);
        const step = str(todo.content);
        return step && todo.status !== 'cancelled' ? [{ step, status: stepStatus(todo.status) }] : [];
      });
      this.rec.planTool = 'todowrite';
      return;
    }
    if (t.name === 'question') {
      const questions = arr(t.input.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
      const answered = t.status === 'completed' && arr(t.meta.answers).some((a) => arr(a).length > 0);
      if (questions.length) this.asks.push({ questions, answered });
      return;
    }
    if (EDIT.has(t.name)) {
      // Refused, failed, or the session ended first: nothing was written.
      if (t.status === 'completed') this.edit(t);
      return;
    }
    if (RUN.has(t.name)) this.run(t);
  }

  private edit(t: ToolCall): void {
    if (t.name === 'apply_patch' || t.name === 'patch') {
      const files = arr(t.meta.files).map(obj);
      if (files.length === 0) {
        const text = typeof t.input.patchText === 'string' ? t.input.patchText : typeof t.input.patch_text === 'string' ? t.input.patch_text : '';
        for (const f of patchFiles(text)) this.file(f.path, f.change);
        return;
      }
      for (const f of files) {
        const p = str(f.filePath) ?? str(f.file) ?? str(f.relativePath);
        if (!p) continue;
        const kind = str(f.type) ?? str(f.status);
        if (kind === 'move' && str(f.movePath)) {
          this.file(p, 'deleted');
          this.file(str(f.movePath)!, 'created');
        } else this.file(p, kind === 'add' || kind === 'added' ? 'created' : kind === 'delete' || kind === 'deleted' ? 'deleted' : 'edited');
      }
      return;
    }
    const p = str(t.input.filePath) ?? str(t.input.path) ?? str(t.input.file_path);
    if (!p) return;
    const diff = arr(t.meta.files).map(obj)[0];
    let created = diff?.status === 'added';
    if (t.name === 'write') created ||= t.meta.exists === false || /^Created file\b/.test(t.text);
    // 1.x: an edit with an empty oldString on a file that was empty or missing writes a new one.
    // MiMo Code: old_string, and its filediff keeps no `before`; a patch from an empty file starts at -0,0.
    const old = t.input.oldString ?? t.input.old_string;
    if (t.name === 'edit' && old === '') {
      const filediff = obj(t.meta.filediff);
      const patch = typeof filediff.patch === 'string' ? filediff.patch : typeof t.meta.diff === 'string' ? t.meta.diff : '';
      if (filediff.before === '' || (this.mimo && /^@@ -0,0 \+/.test(patch.split('\n').find((l) => l.startsWith('@@ ')) ?? ''))) created = true;
    }
    this.file(p, created ? 'created' : 'edited');
  }

  private run(t: ToolCall): void {
    const command = str(t.input.command);
    if (!command) return;
    const unknown = (): void => void this.rec.commands.push({ command, failed: false, unrecorded: true });
    const ended = (exit: number | undefined, failed = exit !== undefined && exit !== 0): void =>
      void this.rec.commands.push({ command, failed, ...(exit !== undefined && failed ? { exit } : {}) });
    const m = t.meta;
    if (!t.v2) {
      if (t.status === 'pending' || t.status === 'running' || t.status === undefined) return unknown();
      if (t.status === 'error') return; // refused or could not start: never ran
      if (/<(?:bash|shell)_metadata>[\s\S]*User aborted the command/.test(t.text)) return;
      if (/<(?:bash|shell)_metadata>[\s\S]*terminated command after exceeding timeout/.test(t.text)) return ended(undefined, true);
      if (!('exit' in m)) return unknown(); // a release that did not keep the exit code
      return num(m.exit) !== undefined ? ended(num(m.exit)) : ended(undefined, true); // null: a signal ended it
    }
    if (t.input.background === true || m.status === 'running' || str(m.shellID)) return unknown();
    if (t.status === 'streaming' || t.status === 'running' || t.status === undefined) return unknown();
    if (m.interrupted === true || /^Command interrupted by the user\b/m.test(t.text)) return;
    if (t.status === 'error' && num(m.exit) === undefined) return;
    if (m.timeout === true) return ended(undefined, true);
    if (num(m.exit) !== undefined) return ended(num(m.exit));
    if (str(m.signal)) return ended(undefined, true);
    return unknown(); // `killed`: OpenCode lost the process; or no outcome kept at all
  }

  finish(): SessionRecord {
    const rec = this.rec;
    addCommandFiles(rec);
    rec.questions = [...this.asks.filter((a) => !a.answered).flatMap((a) => a.questions), ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/**
 * OpenCode's data folder: `$BATON_OPENCODE_DIR` (Baton's own setting, for tests and unusual
 * installs), else `opencode` in `$XDG_DATA_HOME`, else `~/.local/share/opencode`. Kilo Code 7's:
 * `$BATON_KILO_DIR`, else `kilo` there.
 */
export function opencodeDir(env: NodeJS.ProcessEnv = process.env, flavor: OpenCodeFlavor = OPENCODE_FLAVOR): string {
  const ours = env[flavor.ourEnv];
  if (ours) return ours;
  if (flavor.agent === 'mimocode') return mimocodeDataDir(env);
  return path.join(env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), '.local', 'share'), flavor.dir);
}

/**
 * MiMo Code's data folder (XiaomiMiMo/MiMo-Code v0.1.18 `packages/shared/src/global.ts` `resolveMimocodeHome`, on
 * xdg-basedir 5.1.0): `$BATON_MIMOCODE_DIR` (ours), else `$MIMOCODE_HOME/data` when `MIMOCODE_HOME` is an absolute
 * path (MiMo Code refuses a relative one), else `mimocode` in `$XDG_DATA_HOME`, else the platform's XDG data folder
 * (`~/Library/Application Support` on macOS, `%LOCALAPPDATA%` on Windows, `~/.local/share` elsewhere).
 */
export function mimocodeDataDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  if (env.BATON_MIMOCODE_DIR) return env.BATON_MIMOCODE_DIR;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = env.HOME || (platform === 'win32' ? env.USERPROFILE : undefined) || os.homedir();
  const root = env.MIMOCODE_HOME;
  if (root && p.isAbsolute(root)) return p.join(root, 'data');
  if (env.XDG_DATA_HOME) return p.join(env.XDG_DATA_HOME, 'mimocode');
  if (platform === 'darwin') return p.join(home, 'Library', 'Application Support', 'mimocode');
  if (platform === 'win32') return p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'mimocode');
  return p.join(home, '.local', 'share', 'mimocode');
}

/** The SQLite files that may hold sessions: `opencode*.db` (Kilo: `kilo*.db`) in the data folder, and `$OPENCODE_DB` (`$KILO_DB`). */
async function databases(env: NodeJS.ProcessEnv, flavor: OpenCodeFlavor): Promise<string[]> {
  const data = opencodeDir(env, flavor);
  const files = (await fs.readdir(data).catch(() => [] as string[])).filter((f) => flavor.dbPattern.test(f)).map((f) => path.join(data, f));
  const named = env[flavor.dbEnv];
  if (named && named !== ':memory:') files.push(path.resolve(data, named));
  const out: string[] = [];
  for (const file of new Set(files)) if ((await fs.stat(file).catch(() => null))?.isFile()) out.push(file);
  return out;
}

const RANK = { v2: 3, v1: 2, json: 1 } as const;
type Layout = keyof typeof RANK;

/** What {@link findOpenCodeSessions} found, and why some of it could not be read. */
export interface OpenCodeFound {
  sessions: SessionFile[];
  /** Set when OpenCode's database is there but cannot be read here. */
  unreadable?: string;
}

/**
 * The OpenCode sessions that ran in `root` or a folder inside it (by the folder each session
 * records), newest first, one copy of each. Sub-agents' child sessions are left out.
 */
export async function findOpenCodeSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env, flavor: OpenCodeFlavor = OPENCODE_FLAVOR): Promise<OpenCodeFound> {
  const roots = folderAliases(root);
  const inside = (dir: string): boolean => roots.some((r) => within(path.resolve(dir), r));
  const found: (SessionFile & { layout: Layout })[] = [];
  let unreadable: string | undefined;
  const dbs = await databases(env, flavor);
  if (dbs.length > 0 && !(await sqliteReader(env))) {
    unreadable = `${flavor.label} keeps its sessions in ${dbs.map((d) => path.basename(d)).join(', ')} (SQLite); ${NO_SQLITE_READER}, so they are not read.`;
  } else {
    for (const db of dbs) {
      try {
        const tables = await sqliteTables(db, env);
        for (const [table, layout] of [['session_v2', 'v2'], ['session', 'v1']] as const) {
          if (!tables.has(table)) continue;
          const rows = await sqliteQuery(db, `SELECT id, directory, time_created, time_updated FROM ${table} WHERE parent_id IS NULL`, [], env);
          for (const r of rows) {
            const id = str(r.id);
            const dir = str(r.directory);
            if (!id || !dir || !inside(dir)) continue;
            found.push({ agent: flavor.agent, id, file: db, modified: num(r.time_updated) ?? num(r.time_created) ?? 0, cwd: dir, layout });
          }
        }
      } catch (err) {
        unreadable ??= `${flavor.label}'s ${path.basename(db)} could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`;
      }
    }
  }
  // 1.0 to 1.1: storage/session/<project>/<id>.json, each naming its folder.
  const sessionsDir = path.join(opencodeDir(env, flavor), 'storage', 'session');
  for (const project of await fs.readdir(sessionsDir).catch(() => [] as string[])) {
    for (const name of await fs.readdir(path.join(sessionsDir, project)).catch(() => [] as string[])) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(sessionsDir, project, name);
      const info = parseJson(await fs.readFile(file, 'utf8').catch(() => ''));
      const dir = str(info.directory);
      if (!dir || str(info.parentID) || !inside(dir)) continue;
      const modified = num(obj(info.time).updated) ?? (await fs.stat(file).catch(() => null))?.mtimeMs ?? 0;
      found.push({ agent: flavor.agent, id: str(info.id) ?? name.slice(0, -5), file, modified, cwd: dir, layout: 'json' });
    }
  }
  const best = new Map<string, (typeof found)[number]>();
  for (const f of found) {
    const seen = best.get(f.id);
    if (!seen || RANK[f.layout] > RANK[seen.layout] || (RANK[f.layout] === RANK[seen.layout] && f.modified > seen.modified)) best.set(f.id, f);
  }
  const sessions = [...best.values()].sort((a, b) => b.modified - a.modified).map(({ layout: _layout, ...s }) => s);
  return { sessions, ...(unreadable ? { unreadable } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

async function readJsonSession(parser: OpenCodeSession, file: string, id: string): Promise<void> {
  const storage = path.dirname(path.dirname(path.dirname(file)));
  const info = parseJson(await fs.readFile(file, 'utf8').catch(() => ''));
  parser.info({ id: info.id ?? id, directory: info.directory, created: obj(info.time).created });
  const messageDir = path.join(storage, 'message', id);
  const messages: Record<string, unknown>[] = [];
  for (const name of (await fs.readdir(messageDir).catch(() => [] as string[])).filter((n) => n.endsWith('.json'))) {
    const m = parseJson(await fs.readFile(path.join(messageDir, name), 'utf8').catch(() => ''));
    m.id ??= name.slice(0, -5);
    messages.push(m);
  }
  // Ids sort in the order they were made; the creation time first, in case.
  messages.sort((a, b) => (num(obj(a.time).created) ?? 0) - (num(obj(b.time).created) ?? 0) || String(a.id).localeCompare(String(b.id)));
  for (const m of messages) {
    const partDir = path.join(storage, 'part', String(m.id));
    const parts: Record<string, unknown>[] = [];
    for (const name of (await fs.readdir(partDir).catch(() => [] as string[])).filter((n) => n.endsWith('.json')).sort()) parts.push(parseJson(await fs.readFile(path.join(partDir, name), 'utf8').catch(() => '')));
    parser.v1(m, parts);
  }
}

async function readDbSession(parser: OpenCodeSession, db: string, id: string, env: NodeJS.ProcessEnv): Promise<void> {
  const tables = await sqliteTables(db, env);
  const v2 = tables.has('session_v2') && (await sqliteQuery(db, 'SELECT id FROM session_v2 WHERE id = ?', [id], env)).length > 0;
  const table = v2 ? 'session_v2' : 'session';
  const row = (await sqliteQuery(db, `SELECT id, directory, time_created FROM ${table} WHERE id = ?`, [id], env))[0];
  if (row) parser.info({ id: row.id, directory: row.directory, created: row.time_created });
  if (!v2) {
    const messages = await sqliteQuery(db, 'SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id', [id], env);
    const parts = new Map<string, Record<string, unknown>[]>();
    for (const p of await sqliteQuery(db, 'SELECT message_id, data FROM part WHERE session_id = ? ORDER BY message_id, id', [id], env)) {
      const list = parts.get(String(p.message_id)) ?? [];
      list.push(parseJson(p.data));
      parts.set(String(p.message_id), list);
    }
    for (const m of messages) {
      const info = parseJson(m.data);
      if (num(obj(info.time).created) === undefined && num(m.time_created) !== undefined) info.time = { ...obj(info.time), created: num(m.time_created) };
      parser.v1(info, parts.get(String(m.id)) ?? []);
    }
    return;
  }
  const messages = await sqliteQuery(db, 'SELECT id, type, time_created, data FROM session_message WHERE session_id = ? ORDER BY seq', [id], env);
  const parts = new Map<string, unknown[]>();
  if (tables.has('session_part')) {
    for (const p of await sqliteQuery(db, 'SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY message_id, ordinal', [id], env)) {
      const list = parts.get(String(p.message_id)) ?? [];
      list.push(parseJson(p.data));
      parts.set(String(p.message_id), list);
    }
  }
  for (const m of messages as Row[]) {
    const data = parseJson(m.data);
    // As OpenCode reads it (session/history.ts): the message's part rows, then any inline content.
    const own = parts.get(String(m.id));
    if (own) data.content = [...own, ...arr(data.content)];
    parser.v2(String(m.type), data, num(m.time_created));
  }
}

/**
 * MiMo Code's plan for one session, from its database: the `task` table's work items (ordered as MiMo Code's own
 * session todo route lists them: by creation, unarchived; `abandoned` dropped like a cancelled to-do), else its older
 * `todo` table (`position` order; `cancelled` dropped). Undefined when neither table is there or both are empty.
 */
async function mimocodePlan(db: string, id: string, tables: Set<string>, env: NodeJS.ProcessEnv): Promise<{ plan: PlanStep[]; tool: string } | undefined> {
  if (tables.has('task')) {
    // A database from before cleanup_after is still read (as MiMo Code migrates it on opening; here the column may be gone).
    const rows = await sqliteQuery(db, 'SELECT summary, status FROM task WHERE session_id = ? AND (cleanup_after IS NULL OR cleanup_after > ?) ORDER BY created_at, id', [id, Date.now()], env).catch(() =>
      sqliteQuery(db, 'SELECT summary, status FROM task WHERE session_id = ? ORDER BY created_at, id', [id], env),
    );
    const plan = rows.flatMap((r): PlanStep[] => {
      const step = str(r.summary);
      const status = r.status === 'in_progress' ? 'in_progress' : r.status === 'done' ? 'completed' : r.status === 'abandoned' ? undefined : 'pending';
      return step && status ? [{ step, status }] : [];
    });
    if (plan.length) return { plan, tool: 'task' };
  }
  if (tables.has('todo')) {
    const rows = await sqliteQuery(db, 'SELECT content, status FROM todo WHERE session_id = ? ORDER BY position', [id], env).catch(() => [] as Row[]);
    const plan = rows.flatMap((r): PlanStep[] => {
      const step = str(r.content);
      const status = r.status === 'cancelled' ? undefined : stepStatus(r.status);
      return step && status ? [{ step, status }] : [];
    });
    if (plan.length) return { plan, tool: 'todo' };
  }
  return undefined;
}

/** Read one OpenCode session (a `.json` file of 1.x, a row in `opencode*.db`, Kilo Code's `kilo*.db` or MiMo Code's `mimocode*.db`). */
export async function readOpenCodeSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const flavor = session.agent === 'kilo' ? KILO_FLAVOR : session.agent === 'mimocode' ? MIMOCODE_FLAVOR : OPENCODE_FLAVOR;
  const parser = new OpenCodeSession(session.cwd, flavor.agent);
  if (session.file.endsWith('.json')) await readJsonSession(parser, session.file, session.id);
  else await readDbSession(parser, session.file, session.id, env);
  const rec = parser.finish();
  rec.id ||= session.id;
  if (flavor.agent === 'mimocode' && rec.plan.length === 0 && !session.file.endsWith('.json')) {
    const tables = await sqliteTables(session.file, env).catch(() => new Set<string>());
    const fromDb = await mimocodePlan(session.file, session.id, tables, env).catch(() => undefined);
    if (fromDb) {
      rec.plan = fromDb.plan;
      rec.planTool = fromDb.tool;
    }
  }
  // With no message times at all, the session ran at least until it was last written.
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}

/**
 * Whether a file is MiMo Code's database (`mimocode.db` or `mimocode-<channel>.db`: a SQLite file with a `session` table),
 * for `--from-session <path to mimocode.db>`.
 */
export async function mimocodeDatabaseFile(file: string): Promise<boolean> {
  if (!/^mimocode.*\.db$/.test(path.basename(file))) return false;
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(16);
    await handle.read(buf, 0, 16, 0);
    if (!buf.toString('latin1').startsWith('SQLite format 3')) return false;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
  try {
    return (await sqliteTables(file, process.env)).has('session');
  } catch {
    return false;
  }
}

/** The newest top-level session of a `mimocode*.db` given by path. */
export async function newestMimocodeInDb(file: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile | undefined> {
  const tables = await sqliteTables(file, env);
  if (!tables.has('session')) return undefined;
  const rows = await sqliteQuery(file, 'SELECT id, directory, time_created, time_updated FROM session WHERE parent_id IS NULL ORDER BY time_updated DESC, time_created DESC LIMIT 1', [], env);
  const r = rows[0];
  const id = str(r?.id);
  const cwd = str(r?.directory);
  if (!r || !id || !cwd) return undefined;
  return { agent: 'mimocode', id, file, modified: num(r.time_updated) ?? num(r.time_created) ?? 0, cwd };
}

/**
 * Whether a file is a 1.x OpenCode session (`storage/session/<project>/<id>.json`: an object with
 * `id`, `projectID` and `directory`), for `--from-session <file>`.
 */
export async function openCodeSessionFile(file: string): Promise<{ id: string; cwd: string } | null> {
  const info = parseJson(await fs.readFile(file, 'utf8').catch(() => ''));
  const id = str(info.id);
  const cwd = str(info.directory);
  return id && cwd && typeof info.projectID === 'string' ? { id, cwd } : null;
}
