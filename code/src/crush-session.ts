import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, stepStatus, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Crush sessions (Charm's open-source terminal coding agent, github.com/charmbracelet/crush) for a handoff brief, read
 * from the SQLite database Crush keeps in each project.
 *
 * Written for Baton from Crush's public source at tag `v1.1.0` (commit fab3133, 17 Dec 2026, the newest release):
 * `internal/config/load.go` and `config.go` (where), `internal/projects/projects.go` (the project list),
 * `internal/db/migrations/*.sql` and `models.go` (the tables), `internal/message/{content,message}.go` (a message's
 * parts), `internal/session/session.go` (sub-agent sessions), `internal/agent/tools/{edit,multiedit,write,bash,
 * job_output,job_result,todos,question,tools}.go` and `internal/shell/shell.go` (`Describe`). Crush was not installed or
 * run and no session was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: one file, `<data dir>/crush.db` (`internal/db/connect.go`), per project. The data dir is `--data-dir`, else
 *   `$CRUSH_DATA_DIR`, else the `data_directory` option, else the nearest `.crush` folder from where Crush starts up to
 *   the top of the git repository, else `.crush` where it starts; a relative one is taken from where Crush starts
 *   (`Config.setDefaults`). Every start is listed in `projects.json` (`{ projects: [{ path, data_dir, last_accessed }] }`)
 *   in Crush's global data folder: `$CRUSH_GLOBAL_DATA`, else `$XDG_DATA_HOME/crush`, else `%LOCALAPPDATA%\crush` on
 *   Windows, else `~/.local/share/crush`. Baton reads, for a checkout: the data dirs `projects.json` lists for it or a
 *   folder inside it, `$CRUSH_DATA_DIR`, `data_directory` in the checkout's `.crush.json` or `crush.json` (else in
 *   Crush's global JSON files), and `<checkout>/.crush`. A `data_directory` set in a `crushrc` (Crush's Bash config)
 *   is not read: Baton does not run a person's shell script. `$BATON_CRUSH_DIR` (Baton's own setting, for tests and
 *   unusual installs) names the one data dir to read instead.
 * - Tables: `sessions (id, parent_session_id, title, message_count, ..., updated_at, created_at, summary_message_id,
 *   todos, ...)` and `messages (id, session_id, role, parts, model, created_at, updated_at, finished_at, provider,
 *   is_summary_message, ...)`. Times are Unix seconds (`strftime('%s', 'now')`), so messages are ordered by
 *   `created_at` and then by insertion. A session has no folder of its own: the database is the project's. A
 *   sub-agent's session (the `agent` and `agentic_fetch` tools) and a title session (`title-<id>`) have a
 *   `parent_session_id`: not listed; a sub-agent's edits and commands are read with its parent.
 * - `parts` is a JSON array of `{ type, data }`: `text { text, hidden?, context? }` (a hidden one is Crush's own
 *   continuation; `context` is what Crush put before the prompt, not the prompt), `reasoning`, `image_url`, `binary`,
 *   `tool_call { id, name, input (JSON text), finished }`, `tool_result { tool_call_id, name, content, metadata (JSON
 *   text), is_error, outcome? }` (in `tool` messages), `finish { reason }`, `shell_command { command, output,
 *   exit_code }` (a `!` command the person ran), `sub_agent_report { label, output, failed, job? }`. `outcome` (or
 *   `metadata.outcome`) is `denied` (the person refused: it never ran), `cancelled` or `interrupted`. A `user` message
 *   of text is a prompt; a prompt Crush re-sends after summarizing ("The previous session was interrupted because
 *   it got too long, the initial user request was: ...") is not a new one.
 * - Tools: `edit { file_path, old_string, new_string }` ("File created: ..." when old_string was empty),
 *   `multiedit { file_path, edits }` ("File created with ..." likewise; both results wrapped as `<result>\n...\n</result>\n`
 *   and followed by any LSP diagnostics, `NewEditTool` / `NewMultiEditTool`), `write { file_path, content }` (Crush does
 *   not record whether the file was new: an edit here), `lsp_replace_symbol { file_path }`, `download { file_path }`:
 *   each changed a file only when its result is not an error. `bash { command, run_in_background }`: its result
 *   is not an error even when the command failed; the output ends with Crush's own verdict, `Exit code N` (none when
 *   it exited 0), `Command was aborted before completion`, or `Error: ...`, then `<cwd>...</cwd>`; `no output` is an
 *   empty run that exited 0. A command moved to the background (`metadata.shell_id`) ends later: in a `job_output`
 *   result for that shell (`metadata.done`) or a job's `sub_agent_report` (`job`), read the same way. `todos { todos:
 *   [{ content, status, active_form }] }` (the whole list each time, also kept in `sessions.todos`) is the plan;
 *   `question { questions: [{ question }] }` is open when no answer came back.
 *
 * What the record does not have: whether `write` made a new file; the outcome of a command whose output's last line
 * is stderr text that begins `Error:` (Crush's verdict and the command's own words look the same there), of a
 * background run nobody read back, and of a call whose result never came; the files a rename (`lsp_rename`) or an
 * MCP server changed. Outputs, file contents and reasoning are never kept.
 */

export const CRUSH_DB = 'crush.db';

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

/** Unix seconds (Crush's columns), or milliseconds, as milliseconds. */
export function crushTime(v: unknown): number | undefined {
  const n = num(typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
  if (n === undefined || n <= 0) return undefined;
  return n > 10_000_000_000 ? n : n * 1000;
}

// ---------------------------------------------------------------------------------------------
// How a command ended

/** What a run's output says about how it ended (`shell.Describe`, the last line before `<cwd>`). */
export interface CrushRunEnd {
  failed: boolean;
  exit?: number;
  /** Crush's text does not say how it ended (aborted, or `Error:` that may be the command's own stderr). */
  unrecorded?: boolean;
}

/** The end of a bash result (or a background job's output), from its text. */
export function crushRunEnd(content: string): CrushRunEnd {
  const text = content.replace(/\s*<cwd>[^<]*<\/cwd>\s*$/, '').replace(/\s+$/, '');
  if (text === '' || text === 'no output') return { failed: false, exit: 0 };
  const last = text.slice(text.lastIndexOf('\n') + 1).trim();
  const code = /^Exit code (-?\d+)$/.exec(last);
  if (code) return { failed: true, exit: Number(code[1]) };
  if (last === 'Command was aborted before completion') return { failed: false, unrecorded: true };
  if (last.startsWith('Error: ')) return { failed: false, unrecorded: true };
  return { failed: false, exit: 0 };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

interface Result {
  content: string;
  meta: Record<string, unknown>;
  isError: boolean;
  outcome?: string;
}

interface Call {
  /** '' for the session itself, else a sub-agent's session id. */
  scope: string;
  id: string;
  name: string;
  input: Record<string, unknown>;
  result?: Result;
}

/** The name a `shell_command` part (a `!` command the person ran) is kept under among the calls; no tool has it. */
const SHELL_COMMAND = '!shell_command';

const RESUMED = /^The previous session was interrupted because it got too long, the initial user request was: `/;

/**
 * One Crush session, message by message ({@link message}), then {@link finish}. A sub-agent's messages go through
 * {@link message} too, with its session id as `scope`: only its tool calls count.
 */
export class CrushSession {
  readonly rec: SessionRecord;
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();
  /** Background jobs that ended, by shell id: what their output said. */
  private readonly jobs = new Map<string, CrushRunEnd>();
  private lastAssistantText = '';
  private todos?: PlanStep[];

  constructor(cwd?: string) {
    this.rec = emptyRecord('crush');
    if (cwd) this.rec.cwd = cwd;
  }

  /** The session's own row: id, times, and the to-do list Crush keeps beside it. */
  info(i: { id?: unknown; created?: unknown; updated?: unknown; todos?: unknown }): void {
    this.rec.id ||= str(i.id) ?? '';
    span(this.rec, crushTime(i.created));
    span(this.rec, crushTime(i.updated));
    const todos = arr(parseJson(i.todos));
    if (todos.length > 0) {
      this.todos = todos.flatMap((t) => {
        const step = str(obj(t).content);
        return step ? [{ step, status: stepStatus(obj(t).status) }] : [];
      });
    }
  }

  /** One message row: its role, its parts (the JSON text of the array), when it was made, whether it is a summary. */
  message(role: unknown, parts: unknown, created?: unknown, summary?: unknown, scope = ''): void {
    const list = arr(parseJson(parts)).map(obj);
    span(this.rec, crushTime(created));
    const said: string[] = [];
    let tools = 0;
    for (const p of list) {
      const d = obj(p.data);
      switch (p.type) {
        case 'text':
          if (d.hidden !== true && typeof d.text === 'string') said.push(d.text);
          break;
        case 'tool_call': {
          const id = str(d.id) ?? '';
          const name = str(d.name) ?? '';
          const prior = this.byId.get(`${scope}:${id}`);
          const input = obj(parseJson(d.input));
          // A call is stored while it streams, then again: the last copy is the one.
          if (prior) {
            prior.name = name || prior.name;
            prior.input = input;
            break;
          }
          const c: Call = { scope, id, name, input };
          this.calls.push(c);
          if (id) this.byId.set(`${scope}:${id}`, c);
          tools++;
          break;
        }
        case 'tool_result': {
          const c = this.byId.get(`${scope}:${str(d.tool_call_id) ?? ''}`);
          if (!c) break;
          const meta = obj(parseJson(d.metadata));
          const outcome = str(d.outcome) ?? str(meta.outcome);
          c.result = { content: typeof d.content === 'string' ? d.content : '', meta, isError: d.is_error === true, ...(outcome ? { outcome } : {}) };
          break;
        }
        case 'shell_command': {
          // A `!` command the person ran in the session: it ran, with its exit code.
          const command = str(d.command);
          if (!command || scope !== '') break;
          // Kept in order with the agent's calls (it is not one: not counted as a tool call).
          this.calls.push({ scope, id: '', name: SHELL_COMMAND, input: { command, exit_code: num(d.exit_code) ?? 0 } });
          break;
        }
        case 'sub_agent_report': {
          // A background job's report: how that job ended (`failed` is set exactly when Crush added a verdict line).
          const job = str(d.job);
          if (!job || this.jobs.has(job)) break;
          if (d.failed !== true) {
            this.jobs.set(job, { failed: false, exit: 0 });
            break;
          }
          const end = crushRunEnd(typeof d.output === 'string' ? d.output : '');
          const aborted = /(?:^|\n)Command was aborted before completion\s*$/.test(typeof d.output === 'string' ? d.output : '');
          this.jobs.set(job, end.failed ? end : aborted ? { failed: false, unrecorded: true } : { failed: true });
          break;
        }
        default:
          break;
      }
    }
    if (scope !== '') return;
    this.rec.toolCalls += tools;
    if (role === 'user') {
      const text = said.join('\n').trim();
      if (text === '' || RESUMED.test(text)) return;
      const prompt = promptText(text);
      if (prompt === undefined) return;
      this.rec.prompts.push(prompt);
      this.lastAssistantText = '';
    } else if (role === 'assistant' && summary !== 1 && summary !== true && summary !== '1') {
      if (said.join('').trim() || tools) this.lastAssistantText = said.join('\n');
    }
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    this.rec.files.set(file, had === 'created' ? 'created' : (had ?? change));
  }

  private tool(c: Call, asks: string[]): void {
    const r = c.result;
    // The person refused it: it never ran.
    if (r?.outcome === 'denied') return;
    switch (c.name) {
      case SHELL_COMMAND: {
        const exit = num(c.input.exit_code) ?? 0;
        return void this.rec.commands.push({ command: String(c.input.command), failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
      }
      case 'bash':
        return this.run(c);
      case 'todos': {
        if (r && r.isError) return;
        const todos = arr(c.input.todos);
        if (todos.length === 0 && !Array.isArray(c.input.todos)) return;
        this.rec.plan = todos.flatMap((t) => {
          const step = str(obj(t).content);
          return step ? [{ step, status: stepStatus(obj(t).status) }] : [];
        });
        this.rec.planTool = 'todos';
        return;
      }
      case 'question': {
        if (c.scope !== '') return;
        // Answered: a result that is not an error. Open: none came back, or it was cancelled.
        if (r && !r.isError && !r.outcome) return;
        for (const q of arr(c.input.questions)) {
          const text = str(obj(q).question);
          if (text) asks.push(text.trim());
        }
        return;
      }
      default:
        break;
    }
    if (!r || r.isError || r.outcome) return;
    const p = str(c.input.file_path) ?? str(r.meta.file_path);
    if (!p) return;
    // Both wrap their text as `<result>\n...\n</result>\n` (then any LSP diagnostics): the first line inside says what was done.
    if (c.name === 'edit' || c.name === 'multiedit') return this.file(p, /^\s*(?:<result>\s*)?File created\b/.test(r.content) ? 'created' : 'edited');
    if (c.name === 'write' || c.name === 'lsp_replace_symbol' || c.name === 'download') this.file(p, 'edited');
  }

  private run(c: Call): void {
    const command = str(c.input.command);
    if (!command) return;
    const r = c.result;
    // No result: the session ended with the command running. Cancelled or interrupted: Crush does not know.
    if (!r || r.outcome) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    // Refused before it ran (a blocked command, no shell): it failed, with no exit code.
    if (r.isError) return void this.rec.commands.push({ command, failed: true });
    const shell = str(r.meta.shell_id);
    const end = shell ? this.jobs.get(shell) : crushRunEnd(r.content);
    if (!end || end.unrecorded) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    this.rec.commands.push({ command, failed: end.failed, ...(end.failed && end.exit !== undefined ? { exit: end.exit } : {}) });
  }

  finish(): SessionRecord {
    const rec = this.rec;
    // Background jobs read back with job_output: how they ended, by shell id.
    for (const c of this.calls) {
      if (c.name !== 'job_output' || !c.result || c.result.isError) continue;
      const shell = str(c.result.meta.shell_id) ?? str(c.input.shell_id);
      if (shell && c.result.meta.done === true && !this.jobs.has(shell)) this.jobs.set(shell, crushRunEnd(c.result.content));
    }
    const asks: string[] = [];
    for (const c of this.calls) this.tool(c, asks);
    // The list Crush keeps beside the session is the last one the todos tool wrote.
    if (this.todos) {
      rec.plan = this.todos;
      rec.planTool = 'todos';
    }
    addCommandFiles(rec);
    rec.questions = [...asks, ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

/** Column names of a table, empty when it is missing. */
async function columns(db: string, table: string, env: NodeJS.ProcessEnv): Promise<Set<string>> {
  return new Set((await sqliteQuery(db, `SELECT name FROM pragma_table_info('${table}')`, [], env)).map((r) => String(r.name)));
}

/** Read one Crush session: its row of `crush.db`, its messages, and those of its sub-agents' sessions. */
export async function readCrushSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const db = session.file;
  const parser = new CrushSession(session.cwd);
  const sessionCols = await columns(db, 'sessions', env);
  const messageCols = await columns(db, 'messages', env);
  const todos = sessionCols.has('todos') ? ', todos' : '';
  const row = (await sqliteQuery(db, `SELECT id, created_at, updated_at${todos} FROM sessions WHERE id = ?`, [session.id], env))[0];
  if (row) parser.info({ id: row.id, created: row.created_at, updated: row.updated_at, todos: row.todos });
  const summary = messageCols.has('is_summary_message') ? 'is_summary_message' : '0 AS is_summary_message';
  const messages = async (id: string, scope: string): Promise<void> => {
    const rows = await sqliteQuery(db, `SELECT role, parts, created_at, ${summary} FROM messages WHERE session_id = ? ORDER BY created_at, rowid`, [id], env);
    for (const m of rows) parser.message(m.role, m.parts, m.created_at, m.is_summary_message, scope);
  };
  await messages(session.id, '');
  // Sub-agents (and theirs): their edits and commands belong to the session that started them.
  if (sessionCols.has('parent_session_id')) {
    const seen = new Set([session.id]);
    const queue = [session.id];
    while (queue.length > 0 && seen.size < 500) {
      const parent = queue.shift()!;
      const children = await sqliteQuery(db, 'SELECT id FROM sessions WHERE parent_session_id = ? ORDER BY created_at, rowid', [parent], env);
      for (const c of children) {
        const id = str(c.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        queue.push(id);
        await messages(id, id);
      }
    }
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

const homeOf = (env: NodeJS.ProcessEnv): string => env.HOME || env.USERPROFILE || os.homedir();

/** Crush's global data folder (`projects.json` is in it): `$CRUSH_GLOBAL_DATA`, `$XDG_DATA_HOME/crush`, `%LOCALAPPDATA%\crush`, `~/.local/share/crush`. */
export function crushGlobalDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.CRUSH_GLOBAL_DATA) return env.CRUSH_GLOBAL_DATA;
  if (env.XDG_DATA_HOME) return p.join(env.XDG_DATA_HOME, 'crush');
  const home = homeOf(env);
  if (platform === 'win32') return p.join(env.LOCALAPPDATA || p.join(env.USERPROFILE || home, 'AppData', 'Local'), 'crush');
  return p.join(home, '.local', 'share', 'crush');
}

/** Crush's global config folder (`crush.json`, `crushrc`): `$CRUSH_GLOBAL_CONFIG`, else `crush` in `$XDG_CONFIG_HOME` or `~/.config` (Windows too). */
export function crushGlobalConfigDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.CRUSH_GLOBAL_CONFIG) return env.CRUSH_GLOBAL_CONFIG;
  return p.join(env.XDG_CONFIG_HOME || p.join(homeOf(env), '.config'), 'crush');
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return obj(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch {
    return undefined;
  }
}

/** The `data_directory` option from the JSON configs Crush reads for `root`, highest priority first (a crushrc is not run). */
async function dataDirectoryOption(root: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const files = [path.join(root, '.crush.json'), path.join(root, 'crush.json'), path.join(crushGlobalDataDir(env), 'crush.json'), path.join(crushGlobalConfigDir(env), 'crush.json')];
  for (const file of files) {
    const v = str(obj((await readJson(file))?.options).data_directory);
    if (v) return v;
  }
  return undefined;
}

/** A path as Crush takes it from `root`: `~` is the home folder, a relative one is from `root`. */
function fromRoot(value: string, root: string, env: NodeJS.ProcessEnv): string {
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) return path.join(homeOf(env), value.slice(2));
  return path.resolve(root, value);
}

/** The data folders to look in for `root` (see the top of this file), each with the folder its sessions ran in. */
export async function crushDataDirs(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<{ dir: string; cwd: string }[]> {
  const roots = folderAliases(root);
  const here = roots[0]!;
  if (env.BATON_CRUSH_DIR) return [{ dir: path.resolve(env.BATON_CRUSH_DIR), cwd: here }];
  const out: { dir: string; cwd: string }[] = [];
  const add = (dir: string, cwd: string): void => {
    const d = path.resolve(dir);
    if (!out.some((o) => o.dir === d)) out.push({ dir: d, cwd });
  };
  const list = await readJson(path.join(crushGlobalDataDir(env), 'projects.json'));
  for (const p of arr(list?.projects).map(obj)) {
    const cwd = str(p.path);
    const dir = str(p.data_dir);
    if (cwd && dir && roots.some((r) => within(path.resolve(cwd), r))) add(path.resolve(cwd, dir), cwd);
  }
  if (env.CRUSH_DATA_DIR) add(fromRoot(env.CRUSH_DATA_DIR, here, env), here);
  const option = await dataDirectoryOption(here, env);
  if (option) add(fromRoot(option, here, env), here);
  add(path.join(here, '.crush'), here);
  return out;
}

/** What {@link findCrushSessions} found, and why some of it could not be read. */
export interface CrushFound {
  sessions: SessionFile[];
  /** Set when a Crush database is there but cannot be read here. */
  unreadable?: string;
}

/** The top-level sessions with messages in one database (`crush.db`), each with `cwd`. */
async function sessionsIn(db: string, cwd: string, env: NodeJS.ProcessEnv): Promise<SessionFile[]> {
  const cols = await columns(db, 'sessions', env);
  const where = ['EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id)'];
  if (cols.has('parent_session_id')) where.push("(s.parent_session_id IS NULL OR s.parent_session_id = '')");
  const rows = await sqliteQuery(db, `SELECT s.id, s.created_at, s.updated_at FROM sessions s WHERE ${where.join(' AND ')}`, [], env);
  return rows.flatMap((r) => {
    const id = str(r.id);
    return id ? [{ agent: 'crush' as const, id, file: db, modified: crushTime(r.updated_at) ?? crushTime(r.created_at) ?? 0, cwd }] : [];
  });
}

/** The Crush sessions of `root` (its data folders, see the top of this file), newest first. */
export async function findCrushSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<CrushFound> {
  const found = new Map<string, SessionFile>();
  let unreadable: string | undefined;
  for (const { dir, cwd } of await crushDataDirs(root, env)) {
    const db = path.join(dir, CRUSH_DB);
    if (!(await fs.stat(db).catch(() => null))?.isFile()) continue;
    if (!(await sqliteReader(env))) {
      unreadable = `Crush keeps its sessions in ${CRUSH_DB} (SQLite); ${NO_SQLITE_READER}, so they are not read.`;
      break;
    }
    try {
      for (const s of await sessionsIn(db, cwd, env)) if (!found.has(`${db}\n${s.id}`)) found.set(`${db}\n${s.id}`, s);
    } catch (err) {
      unreadable = `Crush's ${CRUSH_DB} could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`;
    }
  }
  return { sessions: [...found.values()].sort((a, b) => b.modified - a.modified), ...(unreadable ? { unreadable } : {}) };
}

/** Whether a file is Crush's database, for `--from-session <crush.db>`: a SQLite file named `crush.db`. */
export async function crushDatabaseFile(file: string): Promise<boolean> {
  if (path.basename(file) !== CRUSH_DB) return false;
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

/**
 * The newest session of a `crush.db` given by path. Its sessions ran in the folder that holds the data folder
 * (`<project>/.crush/crush.db`), or `root` when the database is elsewhere.
 */
export async function newestCrushInDb(file: string, root: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile | undefined> {
  const dir = path.dirname(file);
  const cwd = path.basename(dir) === '.crush' ? path.dirname(dir) : path.resolve(root);
  return (await sessionsIn(file, cwd, env)).sort((a, b) => b.modified - a.modified)[0];
}
