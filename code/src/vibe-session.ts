import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { gunzipSync } from 'node:zlib';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span } from './session.js';
import type { CommandRun, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * Mistral Vibe sessions (Mistral AI's open-source coding agent, the `vibe` CLI) for a handoff brief, read from the session
 * folders Vibe keeps under its home.
 *
 * Written for Baton from Mistral Vibe's public source, github.com/mistralai/mistral-vibe at tag v3.2.7 (commit c3b1461,
 * 18 Dec 2026): `vibe/utils/vibe_home.py`, `vibe/core/paths/_vibe_home.py`, `vibe/core/config/models.py`
 * (`SessionLoggingConfig`, `MCPStdio`), `vibe/core/config/layers/user.py`, `vibe/core/session/session_loader.py`,
 * `session_index.py`, `vibe/core/types.py` (`LLMMessage`, `PersistedToolResult`), the built-in tools under
 * `vibe/core/tools/builtins/` (`todo.py`, `edit.py`, `write_file.py`, `bash.py`), `vibe/app_server/models.py` and
 * `_effect_models.py`, and the Unified session store `harness/runtimes/python/python/mistralai_vibe_local_harness/vibe/`
 * (`_storage.py`, `_session_log.py`, `_session_catalog.py`) and `harness/core/src/core/checkpoint/v1/schema/message.rs`,
 * `core/tools/result.rs`. Vibe was not installed or run here; the fixtures in the tests are hand-written from those
 * sources. Session facts were first gathered for Vibe Atlas's reader.
 *
 * Where: `<VIBE_HOME>` is `$VIBE_HOME` (a leading `~` expanded, a relative path from where Vibe runs), else `~/.vibe`;
 * `$BATON_VIBE_DIR` (Baton's own, for tests and unusual installs) replaces it. Sessions live in
 * `session_logging.save_dir` from `<VIBE_HOME>/config.toml` (a leading `~` expanded, a relative path resolved from where
 * Vibe runs) when set, else `<VIBE_HOME>/logs/session`; `session_logging.session_prefix` (default `session`) is the
 * prefix of the older folders. Two shapes sit there:
 *
 * - Vibe 3.x (the Unified Harness, the only runtime since 3.0): `unified/<session id>/` with `meta.json` (session id,
 *   title, times, `environment.working_directory`, `origin_directory`, `parent_session_id`), `CURRENT` (a JSON pointer
 *   to `generations/<16-digit generation>/manifest.json`), and the generation's `checkpoint.json` whose
 *   `context.messages` (in `chunks/<sha256>.json`, or `.json.gz`, when the manifest lists chunks) are the model's
 *   messages: `user` (content blocks; `context: true` is the harness's own note, not a prompt), `assistant` (`content`
 *   parts: `text`, `reasoning` and `tool_call` `{ id, name, arguments: { type: "json", value } }`) and `tool`
 *   (`tool_call_id`, `name`, `outcome: "success" | "failure"`, `content` blocks whose text is the structured result as
 *   JSON). A session whose `CURRENT` has `layout: "log"` (append-only log, a newer store layout) is not read.
 * - Vibe 2.0+ folders (read-only imports since 3.0): `<prefix>_<YYYYMMDD_HHMMSS>_<short id>/` with `meta.json` and
 *   `messages.jsonl`, one `LLMMessage` per line: `user` (`injected: true` is the CLI's own note), `assistant` with
 *   `tool_calls` `[{ id, function: { name, arguments } }]`, and `tool` answers with `content` (text, a failure wrapped in
 *   `<tool_error>`, a cancellation in `<user_cancellation>`) and `tool_result` `{ output, cancelled }`.
 *
 * Tools: `todo` / `vibe.todo` (`{ action, todos: [{ id, content, status, priority }] }`, statuses pending, in_progress,
 * completed, cancelled; cancelled items are dropped), `edit` / `file_system.edit` (`{ file_path, old_string,
 * new_string, replace_all }`), `write_file` / `file_system.write_file` (`{ file_path | path, content }`; a Unified result
 * carries `file_existed`, false when the file was made), `bash` / `file_system.bash` / `git_bash` / `powershell`
 * (`{ command }`; the result's `exit_code` in the older format, `returncode` in the Unified one, `status` running /
 * killed / timed_out / orphaned, `background`), `ask_user_question` / `ui.ask_user_question` (`{ questions: [{
 * question }] }`; answered when its result has `answers` and is not cancelled; unanswered, cancelled or with no result
 * it is still open). `read_file`, `grep`, `web_search`, `web_fetch`, `skill`, `task` (sub-agents) and MCP tools are
 * counted only.
 *
 * What the record does not have: per-message times (the span is `meta.json`'s `start_time` / `end_time`), outputs and
 * file contents (never kept), the outcome of a call with no result, of a background run nobody looked at, or of a run
 * Vibe stopped (`killed`, `timed_out`). Sub-agent sessions (a `parent_session_id` in `meta.json`) are not listed: they
 * are part of the session that started them. Commands the person ran in Vibe's shell (`manual_shell`) are not tool calls.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const EDIT = new Set(['edit', 'file_system.edit']);
const WRITE = new Set(['write_file', 'file_system.write_file']);
const RUN = new Set(['bash', 'file_system.bash', 'git_bash', 'powershell']);
const PLAN = new Set(['todo', 'vibe.todo']);
const ASK = new Set(['ask_user_question', 'ui.ask_user_question']);

/** Vibe's to-do status as Baton's; `cancelled` items are dropped (undefined). */
function todoStatus(v: unknown): StepStatus | undefined {
  if (v === 'cancelled') return undefined;
  return v === 'completed' ? 'completed' : v === 'in_progress' ? 'in_progress' : 'pending';
}

/** The known tags Vibe wraps a tool result's text in (`TaggedText.from_string`): the first tag and the text inside. */
export function vibeTagged(text: string): { tag: string; text: string } {
  let tag = '';
  const out = text.replace(/<(user_cancellation|tool_error|vibe_stop_event|vibe_warning)>([\s\S]*?)<\/\1>/g, (_m, name: string, inner: string) => {
    if (!tag) tag = name;
    return inner;
  });
  return { tag, text: out };
}

/** Text of a content value: a string, or content blocks' `text` fields joined. */
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  return arr(value)
    .map((p) => (obj(p).type === 'text' && typeof obj(p).text === 'string' ? (obj(p).text as string) : ''))
    .filter(Boolean)
    .join('\n');
}

interface Call {
  name: string;
  args: Record<string, unknown>;
  /** The result, once it came: `output` the structured result, `tag` the wrapper tag, `cancelled`, `errored`, `text`. */
  result?: { output?: Record<string, unknown>; tag?: string; cancelled?: boolean; errored?: boolean; text?: string; hasResult?: boolean };
}

/**
 * A Mistral Vibe session: feed {@link message} one model message (the legacy `LLMMessage` or the Unified checkpoint's
 * `{ role, content }`), then {@link finish}.
 */
export class VibeSession {
  readonly rec = emptyRecord('vibe');
  private readonly calls: Call[] = [];
  private readonly pending = new Map<string, Call>();
  private asks: { call: Call; questions: string[] }[] = [];
  private stepText = '';

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  private toolCall(raw: unknown): void {
    const tc = obj(raw);
    let name: string | undefined;
    let args: Record<string, unknown> = {};
    let id: string | undefined;
    if (tc.function && typeof tc.function === 'object') {
      // Legacy LLMMessage: { id, type: "function", function: { name, arguments } }.
      const fn = obj(tc.function);
      name = str(fn.name);
      id = str(tc.id);
      if (typeof fn.arguments === 'string' && fn.arguments.trim() !== '') {
        try {
          args = obj(JSON.parse(fn.arguments));
        } catch {
          args = {};
        }
      }
    } else if (typeof tc.name === 'string') {
      // Unified checkpoint assistant part: { type: "tool_call", id, name, arguments: { type: "json", value } }.
      name = str(tc.name);
      id = str(tc.id);
      const a = obj(tc.arguments);
      if (a.type === 'json') args = obj(a.value);
      else if (typeof a.raw === 'string' && a.raw.trim() !== '') {
        try {
          args = obj(JSON.parse(a.raw));
        } catch {
          args = {};
        }
      }
    }
    if (!name) return;
    const call: Call = { name, args };
    this.calls.push(call);
    if (id) this.pending.set(id, call);
    // Questions stay on the list until the person writes again; each is open unless its own result says answered.
    if (ASK.has(name)) {
      const qs = arr(args.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
      if (qs.length) this.asks.push({ call, questions: qs });
    }
  }

  /** One message object: a legacy `LLMMessage`, or a Unified checkpoint message (`user`, `assistant`, `tool`). */
  message(raw: unknown): void {
    const r = obj(raw);
    const role = r.role;
    if (role === 'system') return;
    if (role === 'user') {
      // Legacy: `injected` marks the CLI's own note. Unified: `context: true` is the harness's own context.
      if (r.injected === true || r.context === true) return;
      const words = contentText(r.content).trim();
      if (words === '') return;
      const text = promptText(words);
      if (text === undefined) return;
      this.rec.prompts.push(text);
      this.asks = [];
      this.stepText = '';
      return;
    }
    if (role === 'assistant') {
      // Legacy: content is a string and tool_calls at the top. Unified: content parts, text and tool_call.
      if (typeof r.content === 'string') this.stepText += r.content;
      for (const part of arr(r.content)) {
        const p = obj(part);
        if (p.type === 'tool_call') this.toolCall(p);
        else if (p.type === 'text' && typeof p.text === 'string') this.stepText += p.text;
      }
      for (const tc of arr(r.tool_calls)) this.toolCall(tc);
      return;
    }
    if (role === 'tool') {
      const id = str(r.tool_call_id);
      const call = id ? this.pending.get(id) : undefined;
      if (!call || !id) return;
      this.pending.delete(id);
      const text = typeof r.content === 'string' ? r.content : contentText(r.content);
      const tagged = vibeTagged(text);
      let output: Record<string, unknown> | undefined;
      const legacyResult = r.tool_result && typeof r.tool_result === 'object' ? obj(r.tool_result) : undefined;
      const outcome = r.outcome;
      if (legacyResult) {
        output = obj(legacyResult.output);
      } else if (text.trim() !== '') {
        // Unified: the text is the structured result as JSON; a failure wraps it as {"result": {"type": "error", ..., "output": ...}}.
        try {
          const parsed = obj(JSON.parse(tagged.text));
          if (parsed.result && typeof parsed.result === 'object') {
            const res = obj(parsed.result);
            output = obj(res.output);
            if (res.type === 'error') call.result = { ...(call.result ?? {}), errored: true, text: tagged.text, output };
            else call.result = { ...(call.result ?? {}), output, text: tagged.text, hasResult: true };
          } else {
            call.result = { ...(call.result ?? {}), output: parsed, text: tagged.text, hasResult: true };
          }
        } catch {
          call.result = { ...(call.result ?? {}), text: tagged.text, hasResult: true };
        }
      }
      const errored = tagged.tag === 'tool_error' || outcome === 'failure' || call.result?.errored === true;
      const cancelled = legacyResult?.cancelled === true || tagged.tag === 'user_cancellation';
      call.result = { ...(call.result ?? {}), tag: tagged.tag, cancelled, errored, hasResult: true, ...(output ? { output } : {}) };
      return;
    }
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const base = rec.cwd ?? '.';
    const resolve = (p: string): string => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(2)) : path.resolve(base, p));
    for (const call of this.calls) {
      rec.toolCalls++;
      const result = call.result;
      const errored = result?.errored === true;
      const cancelled = result?.cancelled === true;
      const out = result?.output ?? {};
      const nested = obj(out.output);
      if (EDIT.has(call.name) || WRITE.has(call.name)) {
        // Failed, cancelled, or no result (the session ended first): nothing is known to be written.
        if (!result || errored || cancelled) continue;
        const p = str(call.args.file_path) ?? str(call.args.path) ?? str(out.file) ?? str(out.file_path) ?? str(out.path);
        if (!p) continue;
        const file = resolve(p);
        const created = WRITE.has(call.name) && (out.file_existed === false || out.fileExisted === false);
        const had = rec.files.get(file);
        rec.files.set(file, had === 'created' || (had === undefined && created) ? 'created' : 'edited');
      } else if (RUN.has(call.name)) {
        const command = str(call.args.command);
        if (!command) continue;
        const run = this.runEnd(command, call, out, nested, errored, cancelled);
        if (!run) continue;
        rec.commands.push(run);
      } else if (PLAN.has(call.name) && result && !errored && !cancelled) {
        const todos = Array.isArray(out.todos) ? out.todos : call.args.action === 'write' && Array.isArray(call.args.todos) ? call.args.todos : undefined;
        if (todos) {
          rec.plan = todos.flatMap((t): PlanStep[] => {
            const o = obj(t);
            const step = str(o.content) ?? str(o.title) ?? str(o.step);
            const status = todoStatus(o.status);
            return step && status ? [{ step, status }] : [];
          });
          rec.planTool = 'todo';
        }
      }
    }
    addCommandFiles(rec);
    const answered = (c: Call): boolean => {
      if (!c.result || c.result.errored) return false;
      if (c.result.cancelled) return false;
      const out = c.result.output ?? {};
      if (out.cancelled === true) return false;
      return Array.isArray(out.answers) || out.cancelled === false;
    };
    rec.questions = [...this.asks.filter((a) => !answered(a.call)).flatMap((a) => a.questions), ...questionsIn(this.stepText)].slice(-5);
    return rec;
  }

  /** How a shell call ended (see the top of this file); undefined when it never ran. */
  private runEnd(command: string, call: Call, out: Record<string, unknown>, nested: Record<string, unknown>, errored: boolean, cancelled: boolean): CommandRun | undefined {
    const result = call.result;
    if (!result) return { command, failed: false, unrecorded: true };
    if (cancelled) return { command, failed: false, unrecorded: true };
    const background = call.args.background === true || call.args.run_in_background === true || out.background === true || nested.background === true;
    if (background) return { command, failed: false, unrecorded: true };
    const exit = [out.exit_code, out.returncode, out.exitCode, nested.exit_code, nested.returncode].find((v) => typeof v === 'number' && Number.isFinite(v)) as number | undefined;
    const status = str(out.status) ?? str(nested.status);
    if (status === 'running' || status === 'orphaned') return { command, failed: false, unrecorded: true };
    if (status === 'killed' || status === 'timed_out' || out.timed_out === true || nested.timed_out === true) return { command, failed: true };
    if (exit !== undefined) return exit === 0 && !errored ? { command, failed: false } : { command, failed: true, exit };
    if (errored) return { command, failed: true };
    return { command, failed: false };
  }
}

/** Parse a legacy Vibe `messages.jsonl` held in memory. */
export function parseVibeMessages(text: string, cwd?: string): SessionRecord {
  const parser = new VibeSession(cwd);
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      parser.message(JSON.parse(line));
    } catch {
      // not a message line
    }
  }
  return parser.finish();
}

/** Parse a Unified checkpoint's stored messages (`context.messages`). */
export function parseVibeCheckpoint(items: unknown[], cwd?: string): SessionRecord {
  const parser = new VibeSession(cwd);
  for (const item of items) {
    const message = obj(obj(item).message);
    if (Object.keys(message).length > 0) parser.message(message);
  }
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;
const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** Expands a leading `~` against `home` and resolves a relative path from `cwd` (Python's `Path.expanduser().resolve()`). */
function expandPath(p: path.PlatformPath, value: string, home: string, cwd: string): string {
  const expanded = value === '~' ? home : value.startsWith('~/') || value.startsWith('~\\') ? p.join(home, ...value.slice(2).split(/[/\\]+/).filter(Boolean)) : value;
  return p.isAbsolute(expanded) ? expanded : p.resolve(cwd, expanded);
}

/**
 * Vibe's home folder (`get_vibe_home`): `$BATON_VIBE_DIR` (Baton's own, for tests and unusual installs), else `$VIBE_HOME`
 * (a leading `~` expanded, a relative path from `cwd`), else `~/.vibe`.
 */
export function vibeHomeDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const ours = env.BATON_VIBE_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_VIBE_DIR);
  if (ours) return expandPath(p, ours, home, cwd);
  return env.VIBE_HOME ? expandPath(p, env.VIBE_HOME, home, cwd) : p.join(home, '.vibe');
}

interface LoggingConfig {
  saveDir?: string;
  prefix: string;
}

/** `session_logging.save_dir` and `session_prefix` from `<home>/config.toml` (a light scan; comments and other tables are skipped). */
async function loggingConfig(file: string, p: path.PlatformPath, home: string, cwd: string): Promise<LoggingConfig> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return { prefix: 'session' };
  }
  const out: LoggingConfig = { prefix: 'session' };
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      const m = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
      section = m ? m[1]!.replace(/^["']|["']$/g, '') : '';
      continue;
    }
    if (section !== 'session_logging') continue;
    const m = /^(save_dir|session_prefix)\s*=\s*(.+)$/.exec(line);
    if (!m) continue;
    const v = m[2]!.trim();
    const literal = /^'([^']*)'/.exec(v);
    const basic = /^"((?:[^"\\]|\\.)*)"/.exec(v);
    let value: string | undefined;
    if (literal) value = literal[1];
    else if (basic) {
      try {
        value = JSON.parse(`"${basic[1]}"`) as string;
      } catch {
        value = basic[1];
      }
    }
    if (value === undefined || value === '') continue;
    if (m[1] === 'save_dir') out.saveDir = expandPath(p, value, home, cwd);
    else out.prefix = value;
  }
  return out;
}

/** Where Vibe writes sessions: `session_logging.save_dir` from `<VIBE_HOME>/config.toml` when set, else `<VIBE_HOME>/logs/session`. */
export async function vibeSaveDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): Promise<string> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const vibeHome = vibeHomeDir(env, platform, cwd);
  const logging = await loggingConfig(p.join(vibeHome, 'config.toml'), p, home, cwd);
  return logging.saveDir ?? p.join(vibeHome, 'logs', 'session');
}

async function sessionPrefix(env: Env, platform: NodeJS.Platform, cwd: string): Promise<string> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return (await loggingConfig(p.join(vibeHomeDir(env, platform, cwd), 'config.toml'), p, homeOf(env, platform), cwd)).prefix;
}

async function readMeta(sessionDir: string): Promise<Record<string, unknown> | undefined> {
  try {
    const data: unknown = JSON.parse(await fs.readFile(path.join(sessionDir, 'meta.json'), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The working folder(s) a session's `meta.json` names: where it is now, and where it started when it moved. */
function metaFolders(meta: Record<string, unknown>): string[] {
  const env = obj(meta.environment);
  return [str(env.working_directory), str(meta.origin_directory)].filter((v): v is string => v !== undefined);
}

async function sameFolder(a: string, b: string): Promise<boolean> {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  if (ra === rb) return true;
  const [fa, fb] = await Promise.all([fs.realpath(ra).catch(() => ra), fs.realpath(rb).catch(() => rb)]);
  return fa === fb;
}

/** Whether a Unified session folder's `CURRENT` points at a generation Baton can read (not the append-only log layout). */
async function unifiedReadable(dir: string): Promise<{ file: string; modified: number } | null> {
  const current = path.join(dir, 'CURRENT');
  const stat = await fs.stat(current).catch(() => null);
  if (!stat?.isFile()) return null;
  try {
    const pointer = obj(JSON.parse(await fs.readFile(current, 'utf8')));
    if (pointer.layout === 'log') return null;
    if (typeof pointer.generation !== 'string') return null;
  } catch {
    return null;
  }
  return { file: current, modified: stat.mtimeMs };
}

/** Whether a legacy session folder holds messages (an empty log is valid only when meta says total_messages is 0). */
async function hasMessages(file: string, meta: Record<string, unknown>): Promise<boolean> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) return false;
  if (stat.size > 0) return true;
  return meta.total_messages === 0;
}

/**
 * The Mistral Vibe sessions that ran in `root` or a folder inside it, newest first: Unified sessions under
 * `<save>/unified/<id>/` and older `<prefix>_*` folders under `<save>`, each found by the folder its `meta.json` names
 * (current and origin). Sub-agent sessions (`parent_session_id`) are not listed; nor is a Unified session in the log
 * layout.
 */
export async function findVibeSessions(root: string | string[], env: Env = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const saveDir = await vibeSaveDir(env);
  const prefix = await sessionPrefix(env, process.platform, process.cwd());
  const found: SessionFile[] = [];
  const match = async (meta: Record<string, unknown>): Promise<string | undefined> => {
    if (str(meta.parent_session_id)) return undefined;
    for (const folder of metaFolders(meta)) {
      for (const want of roots) if (await sameFolder(folder, want)) return want;
    }
    return undefined;
  };
  // Unified (Vibe 3.x): <save>/unified/<session id>/ with CURRENT and meta.json.
  for (const entry of await fs.readdir(path.join(saveDir, 'unified')).catch(() => [] as string[])) {
    const dir = path.join(saveDir, 'unified', entry);
    if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) continue;
    const meta = await readMeta(dir);
    if (!meta) continue;
    const id = str(meta.session_id) ?? entry;
    const cwd = await match(meta);
    if (!cwd) continue;
    const readable = await unifiedReadable(dir);
    if (!readable) continue;
    found.push({ agent: 'vibe', id, file: readable.file, modified: readable.modified, cwd });
  }
  // Older Vibe 2.0+ folders: <save>/<prefix>_<date>_<short id>/{meta.json,messages.jsonl}.
  for (const entry of await fs.readdir(saveDir).catch(() => [] as string[])) {
    if (!entry.startsWith(`${prefix}_`)) continue;
    const dir = path.join(saveDir, entry);
    if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) continue;
    const meta = await readMeta(dir);
    if (!meta) continue;
    const cwd = await match(meta);
    if (!cwd) continue;
    const file = path.join(dir, 'messages.jsonl');
    if (!(await hasMessages(file, meta))) continue;
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) continue;
    found.push({ agent: 'vibe', id: str(meta.session_id) ?? entry, file, modified: stat.mtimeMs, cwd });
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/**
 * Whether a file is a Vibe 2.0+ `messages.jsonl`: its first line is an `LLMMessage` (a top-level `role` of user,
 * assistant, tool or system, no Claude Code `type`, and one of Vibe's own keys).
 */
export async function vibeMessagesFile(file: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const first = buffer.toString('utf8', 0, bytesRead).split('\n').find((l) => l.trim() !== '');
    if (!first) return false;
    let r: Record<string, unknown>;
    try {
      r = obj(JSON.parse(first));
    } catch {
      return false;
    }
    if (typeof r.role !== 'string' || !['system', 'user', 'assistant', 'tool'].includes(r.role)) return false;
    if (typeof r.type === 'string') return false;
    return ['message_id', 'tool_calls', 'tool_result', 'reasoning_content', 'reasoning_payloads', 'user_display_content', 'input_text', 'resources', 'injected', 'context_boundary', 'manual_shell', 'tool_call_id'].some((k) => k in r);
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/**
 * A Vibe session named by a path: a Unified session folder (`CURRENT` inside), its `CURRENT` or `meta.json`, or a Vibe
 * 2.0+ folder (`meta.json` and `messages.jsonl`) or its `messages.jsonl`. Null when the path is none of these.
 */
export async function vibeSessionAt(file: string): Promise<SessionFile | null> {
  const resolved = path.resolve(file);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat) return null;
  const dirOf = async (dir: string): Promise<SessionFile | null> => {
    const meta = await readMeta(dir);
    if (!meta) return null;
    const id = str(meta.session_id) ?? path.basename(dir);
    const cwd = metaFolders(meta)[0];
    const readable = await unifiedReadable(dir);
    if (readable) return { agent: 'vibe', id, file: readable.file, modified: readable.modified, ...(cwd ? { cwd } : {}) };
    const legacy = path.join(dir, 'messages.jsonl');
    const lstat = await fs.stat(legacy).catch(() => null);
    if (lstat?.isFile() && (await hasMessages(legacy, meta))) return { agent: 'vibe', id, file: legacy, modified: lstat.mtimeMs, ...(cwd ? { cwd } : {}) };
    return null;
  };
  if (stat.isDirectory()) return dirOf(resolved);
  if (!stat.isFile()) return null;
  const base = path.basename(resolved);
  if (base === 'CURRENT') return dirOf(path.dirname(resolved));
  if (base === 'meta.json') {
    const dir = path.dirname(resolved);
    const sibling = await Promise.all([fs.stat(path.join(dir, 'CURRENT')).then(() => true, () => false), fs.stat(path.join(dir, 'messages.jsonl')).then(() => true, () => false)]);
    if (sibling.some(Boolean)) return dirOf(dir);
  }
  if (base === 'messages.jsonl' && (await vibeMessagesFile(resolved))) {
    const dir = path.dirname(resolved);
    const meta = (await readMeta(dir)) ?? {};
    const id = str(meta.session_id) ?? path.basename(dir);
    const cwd = metaFolders(meta)[0];
    return { agent: 'vibe', id, file: resolved, modified: stat.mtimeMs, ...(cwd ? { cwd } : {}) };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Reading one session

async function eachLine(file: string, each: (line: string) => void): Promise<void> {
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) each(line);
}

function isoTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Reads a chunk from the Unified store's `chunks/` folder: plain JSON, or gzip when only `.json.gz` exists. */
async function readChunk(chunkRoot: string, digest: string): Promise<unknown[]> {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('bad chunk digest');
  const plain = path.join(chunkRoot, `${digest}.json`);
  const raw = await fs.readFile(plain).catch(async () => {
    const gz = await fs.readFile(path.join(chunkRoot, `${digest}.json.gz`));
    return gunzipSync(gz);
  });
  const parsed: unknown = JSON.parse(raw.toString('utf8'));
  return Array.isArray(parsed) ? parsed : [];
}

/** The stored messages of a Unified session's current generation: `context.messages` from the checkpoint, chunked or whole. */
async function unifiedMessages(sessionDir: string): Promise<unknown[]> {
  const pointer = obj(JSON.parse(await fs.readFile(path.join(sessionDir, 'CURRENT'), 'utf8')));
  if (pointer.layout === 'log') throw new Error('This Vibe session is kept as an append-only log (CURRENT layout "log"), which Baton does not read.');
  const generation = str(pointer.generation);
  if (!generation) throw new Error('CURRENT names no generation');
  const genDir = path.join(sessionDir, 'generations', generation);
  const manifest = obj(JSON.parse(await fs.readFile(path.join(genDir, 'manifest.json'), 'utf8')));
  const descriptor = obj(manifest.checkpoint);
  const rel = str(descriptor.path);
  if (!rel) throw new Error('The generation manifest names no checkpoint');
  const checkpoint = obj(JSON.parse(await fs.readFile(path.join(genDir, ...rel.split('/')), 'utf8')));
  const messages = arr(obj(checkpoint.context).messages);
  if (messages.length > 0) return messages;
  const chunks = arr(descriptor.chunks).filter((c): c is string => typeof c === 'string');
  if (chunks.length === 0) return [];
  const chunkRoot = path.join(sessionDir, 'chunks');
  const out: unknown[] = [];
  for (const digest of chunks) out.push(...(await readChunk(chunkRoot, digest)));
  return out;
}

/** Read a Mistral Vibe session: a Unified session folder (Vibe 3.x) or a Vibe 2.0+ folder's `messages.jsonl`. */
export async function readVibeSession(session: SessionFile): Promise<SessionRecord> {
  const sessionDir = path.dirname(session.file);
  const meta = (await readMeta(sessionDir)) ?? {};
  const cwd = session.cwd ?? metaFolders(meta)[0];
  const unified = path.basename(session.file) === 'CURRENT' || (await fs.stat(path.join(sessionDir, 'CURRENT')).then((s) => s.isFile(), () => false));
  let rec: SessionRecord;
  if (unified) {
    rec = parseVibeCheckpoint(await unifiedMessages(sessionDir), cwd);
  } else {
    const parser = new VibeSession(cwd);
    await eachLine(session.file, (line) => {
      try {
        parser.message(JSON.parse(line));
      } catch {
        // not a message line
      }
    });
    rec = parser.finish();
  }
  rec.id = str(meta.session_id) ?? session.id;
  if (cwd) rec.cwd = cwd;
  const start = isoTime(meta.start_time);
  const end = isoTime(meta.end_time);
  if (start !== undefined) rec.start = start;
  if (end !== undefined) rec.end = end;
  else if (session.modified > 0 && (rec.end === undefined || session.modified > rec.end)) rec.end = session.modified;
  if (rec.start === undefined && rec.end !== undefined) rec.start = rec.end;
  return rec;
}
