import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { CommandRun, FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * jcode sessions (github.com/1jehuang/jcode, the coding agent `jcode`) for a handoff brief, read from the session
 * snapshot JSON (and the journal beside it) jcode keeps under its home folder.
 *
 * Written for Baton from jcode's public source at tag `v1.11.7` (commit 632b29e, Dec 2026): `crates/jcode-storage/src/lib.rs`
 * (`jcode_dir`, `app_config_dir`), `crates/jcode-base/src/session/storage_paths.rs` (`session_path`,
 * `session_journal_path_from_snapshot`), `crates/jcode-base/src/session.rs` (`Session`, `StoredMessage`, `journal_meta`,
 * `apply_journal_meta`), `crates/jcode-base/src/session/{persistence,journal,model}.rs` (the snapshot and journal shapes,
 * `load_from_path`, `save_inner`, `JournalReplayDedupe`), `crates/jcode-session-types/src/{lib,title,transcript}.rs`
 * (`StoredMessage`, `StoredDisplayRole`, `prompt_title`), `crates/jcode-message-types/src/lib.rs` (`Role`, `ContentBlock`),
 * `crates/jcode-base/src/session/message_helpers.rs` (`display_role`, `is_visible_conversation_message`),
 * `crates/jcode-app-core/src/tool/{bash,edit,write,apply_patch,patch,todo,user_response,read}.rs` (the tools and their
 * results), `crates/jcode-base/src/todo.rs` and `crates/jcode-task-types/src/lib.rs` (the todo list), and
 * `crates/jcode-base/src/prompt.rs` (AGENTS.md and the prompt overlay). jcode was not installed or run and no session
 * was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: one JSON snapshot per session at `<jcode home>/sessions/<session id>.json` and, while a session is open or
 *   before its next checkpoint, a journal of appended entries at `<jcode home>/sessions/<session id>.journal.jsonl`
 *   (the snapshot's stem + `.journal.jsonl`). The home is `$JCODE_HOME` as given (a relative path from where jcode
 *   runs) else `~/.jcode` (`storage::jcode_dir`); `$BATON_JCODE_DIR` (Baton's own setting, for tests and unusual
 *   installs) replaces it. The `sessions/` folder is flat: every project's sessions are in it. Backups (`<id>.bak`)
 *   and in-flight temp files (`<id>.tmp.<pid>.<nonce>`) are not session files.
 * - The snapshot is the JSON of `Session`: `id`, `parent_id`, `title` (a fallback title from the first prompt, up to
 *   64 characters, `prompt_title`), `custom_title` (the person's rename), `created_at` and `updated_at` (RFC 3339,
 *   UTC), `messages` (array of `StoredMessage`), `working_dir` (the folder the session runs in), `original_working_dir`
 *   (the first folder, kept when the session moved), `short_name`, `status` (`"Active"`, `"Closed"`, `"Crashed"`, ...),
 *   `saved`, `save_label`, `last_active_at`, `compaction` (summary text only), `env_snapshots`, `memory_injections`,
 *   `replay_events` and more; the title jcode shows is `custom_title`, else `save_label` of a bookmarked session, else
 *   `title`; sessions are listed newest first by `last_active_at`, else `updated_at`. Forks copy
 *   the parent's transcript into their own snapshot (`parent_id` names the parent): a fork's snapshot is read as it is.
 * - `StoredMessage { id, role: "user" | "assistant", content: ContentBlock[], display_role?, timestamp? (RFC 3339),
 *   tool_duration_ms?, token_usage? }`. Content blocks are tagged by `type`: `text { text }`, `tool_use { id, name,
 *   input }`, `tool_result { tool_use_id, content: string, is_error? }`, `image { media_type, data }`, `video`, and
 *   reasoning blocks (`reasoning`, `reasoning_trace`, `anthropic_thinking`, `openai_reasoning`) that are never read.
 *   A person's prompt is a user message with `text` blocks; tool results come back in a later user message with
 *   `tool_result` blocks. `display_role` marks messages that are not the conversation: `system`, `background_task`,
 *   `file_activity` (and `jarvis_user`, a person's prompt); older files carry the same roles only in the text
 *   (notices such as "Agent ... completed their work."): not told apart here. A user message whose first text block
 *   starts with `<system-reminder>` is jcode's own context (session context, fork notice, reminders), not a prompt,
 *   and `[Scheduled task]` messages are the scheduler's.
 * - Journal: one JSON object per line, `{ meta, append_messages?, append_env_snapshots?, append_memory_injections?,
 *   append_replay_events? }`. `meta` carries the session's metadata as it stood (title, custom_title, updated_at,
 *   working_dir, original_working_dir, ...). Reading replays it over the snapshot as jcode does (`load_from_path`,
 *   `JournalReplayDedupe`): a line whose messages are all already in the snapshot (by message id) — or, with no
 *   messages, whose `meta.updated_at` is no later than the snapshot's `updated_at` — belongs to the snapshot and is
 *   skipped; after the first new line, later lines are taken and any message id already seen is dropped. A snapshot
 *   with a repeated message id keeps the first copy. A line that does not parse is skipped, and complete entries
 *   glued onto a torn line are salvaged as jcode's `salvage_glued_journal_entries` does.
 * - Tools: `edit { file_path, edits: [{ old_string, new_string, replace_all? }] | old_string, new_string }` changes the
 *   file when its result is not an error (older sessions name it `multiedit`); `write { file_path, content }` reports "Created <path> (N lines):" for a
 *   new file and "Updated <path> (N lines)" for one it overwrote; `apply_patch { patch_text }` (Codex `*** Begin
 *   Patch` or a unified diff) and `patch { patch_text }` (a unified diff) report one `✓ <path>: created` / `deleted` /
 *   `modified (N hunks)` line per file in the result text (`✓ <path>: modified (N hunks), moved to <dest>` also moves
 *   the file), and `✗ <path>: ...` for a file they refused or failed to change; an `Add File` hunk reports `created`
 *   even when it replaced an existing file. `bash { command, timeout?, run_in_background? }`: a result whose text ends
 *   `Exit code: N` (appended after the output, only when N is not 0) failed with that code; a command that outlived
 *   its foreground timeout is promoted to a background task ("Command exceeded the foreground timeout after Xs and
 *   is continuing in background" — the in-process child path adds "(not killed)", the Unix detached foreground path
 *   does not) and one started with `run_in_background` answers "Command started in background as requested." — both
 *   still running, how they end is not in the tool result; a tool error (`is_error: true`) is a refusal (the
 *   destructive-command gate), invalid arguments or a command that could not start, which never ran; a call with no
 *   result "outcome not recorded by jcode". `todo { todos?, add?, update?, cancel?, plan?, ... }`: the result text is
 *   the pretty-printed JSON array of the session's todos (each with `name` — the item's `content` — and `status`:
 *   `pending`, `in_progress`, `completed`, or `cancelled`), then optionally `Plan:`, `Goals:` and other sections;
 *   `cancelled` items are left out. `user_response { content, title? }` (Jcode Desktop) is the agent's reply shown to
 *   the person: its content is read as the agent's last words for open questions.
 *
 * What the record does not have: the outcome of a backgrounded command; the files an MCP server, a subagent or
 * `codemode` changed; the words of the model's reasoning, tool output and file bodies (never read). Outputs, file
 * contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const homeOf = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** Unix ms of an RFC 3339 timestamp (or an already numeric time). */
function millis(v: unknown): number | undefined {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v > 10_000_000_000 ? v : Math.round(v * 1000);
  return undefined;
}

/**
 * jcode's home (`storage::jcode_dir`): `$BATON_JCODE_DIR` when set (Baton's own setting, for tests and unusual
 * installs), else `$JCODE_HOME` as given, else `~/.jcode`. Sessions live in its `sessions/` folder and its MCP file is
 * `mcp.json` there.
 */
export function jcodeHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.BATON_JCODE_DIR) return p.resolve(env.BATON_JCODE_DIR);
  if (env.JCODE_HOME) return p.resolve(env.JCODE_HOME);
  return p.join(homeOf(env, platform), '.jcode');
}

/** A session's snapshot file: `<jcode home>/sessions/<id>.json` (`session_path`). */
export function jcodeSessionPath(home: string, id: string): string {
  return path.join(home, 'sessions', `${id}.json`);
}

/** The journal beside a snapshot (`session_journal_path_from_snapshot`): the snapshot's stem + `.journal.jsonl`. */
export function jcodeJournalPath(snapshot: string): string {
  const base = path.basename(snapshot);
  const stem = base.endsWith('.json') ? base.slice(0, -'.json'.length) : path.parse(base).name;
  return path.join(path.dirname(snapshot), `${stem}.journal.jsonl`);
}

// ---------------------------------------------------------------------------------------------
// Reading one session

interface Result {
  isError: boolean;
  text: string;
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: Result;
}

/** One `todo` result's list: the JSON array before the `Plan:` / `Goals:` sections. */
export function jcodeTodoPlan(text: string): PlanStep[] | undefined {
  const cut = text.indexOf('\n\n');
  const body = (cut >= 0 ? text.slice(0, cut) : text).trim();
  if (!body.startsWith('[')) return undefined;
  let items: unknown;
  try {
    items = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!Array.isArray(items)) return undefined;
  const out: PlanStep[] = [];
  for (const raw of items) {
    const item = obj(raw);
    const step = str(item.name) ?? str(item.content);
    if (!step) continue;
    const status = (str(item.status) ?? '').toLowerCase();
    if (status === 'cancelled' || status === 'canceled') continue;
    const mapped = ['completed', 'complete', 'done', 'finished'].includes(status)
      ? ('completed' as const)
      : ['in_progress', 'in progress', 'in-progress'].includes(status)
        ? ('in_progress' as const)
        : ('pending' as const);
    out.push({ step, status: mapped });
  }
  return out;
}

/**
 * One jcode session: its snapshot ({@link snapshot}), then the journal lines over it ({@link journalLine}), then
 * {@link finish}.
 */
export class JcodeSession {
  readonly rec: SessionRecord;
  private readonly calls = new Map<string, Call>();
  private readonly order: Call[] = [];
  private readonly seen = new Set<string>();
  private snapshotUpdatedAt = 0;
  private inStalePrefix = true;
  private lastAssistantText = '';

  constructor(cwd?: string) {
    this.rec = emptyRecord('jcode');
    if (cwd) this.rec.cwd = cwd;
  }

  /** The snapshot JSON object (the `Session` jcode wrote). */
  snapshot(v: unknown): void {
    const s = obj(v);
    const id = str(s.id);
    if (id) this.rec.id = id;
    this.meta(s);
    this.snapshotUpdatedAt = millis(s.updated_at) ?? 0;
    // A snapshot that repeated a message id keeps the first copy (dedupe_messages_by_id).
    const messages: Record<string, unknown>[] = [];
    for (const raw of arr(s.messages)) {
      const m = obj(raw);
      const mid = str(m.id);
      if (mid) {
        if (this.seen.has(mid)) continue;
        this.seen.add(mid);
      }
      messages.push(m);
    }
    for (const m of messages) this.message(m);
  }

  /** One journal line (`{ meta, append_messages, ... }`); false when it is not a journal entry. */
  journalLine(text: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return false;
    }
    const entry = obj(parsed);
    if (!entry.meta || typeof entry.meta !== 'object') return false;
    const meta = obj(entry.meta);
    const appended = arr(entry.append_messages).map(obj);
    // JournalReplayDedupe: an entry already folded into the snapshot (all its message ids seen, or, with no
    // messages, written no later than the snapshot) is stale, and so is every later one until the first new entry.
    const stale =
      this.inStalePrefix &&
      (appended.length === 0
        ? (millis(meta.updated_at) ?? 0) <= this.snapshotUpdatedAt
        : appended.every((m) => this.seen.has(str(m.id) ?? '')));
    if (stale) return true;
    this.inStalePrefix = false;
    this.meta(meta);
    for (const m of appended) {
      const mid = str(m.id);
      if (mid) {
        if (this.seen.has(mid)) continue;
        this.seen.add(mid);
      }
      this.message(m);
    }
    return true;
  }

  /** Session metadata, from the snapshot or a journal entry's `meta` (apply_journal_meta). */
  private meta(s: Record<string, unknown>): void {
    const cwd = str(s.working_dir) ?? str(s.original_working_dir);
    if (cwd) this.rec.cwd = cwd;
    span(this.rec, millis(s.updated_at));
    span(this.rec, millis(s.last_active_at));
  }

  private message(m: Record<string, unknown>): void {
    const role = str(m.role);
    const at = millis(m.timestamp);
    span(this.rec, at);
    const blocks = arr(m.content).map(obj);
    if (role === 'user') {
      this.user(m, blocks);
    } else if (role === 'assistant') {
      this.assistant(blocks);
    }
  }

  private user(m: Record<string, unknown>, blocks: Record<string, unknown>[]): void {
    // display_role: jarvis_user is a person's prompt; system, background_task and file_activity are notices.
    const display = str(m.display_role);
    const visible = display === undefined || display === 'jarvis_user';
    const texts: string[] = [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const call = this.calls.get(str(b.tool_use_id) ?? '');
        if (!call) continue;
        const result: Result = { isError: b.is_error === true, text: typeof b.content === 'string' ? b.content : '' };
        call.result = result;
        // Jcode Desktop's user_response: the reply shown to the person, the agent's last words for open questions.
        if (call.name === 'user_response' && !result.isError && result.text.trim() !== '') this.lastAssistantText = result.text;
      } else if (b.type === 'text' && typeof b.text === 'string') {
        texts.push(b.text);
      }
    }
    if (!visible || texts.length === 0) return;
    const raw = texts.join('\n');
    const first = raw.trimStart();
    // jcode's own context (session context, fork notice, reminders) and the scheduler's prompts are not prompts.
    if (first.startsWith('<system-reminder>') || first.startsWith('[Scheduled task]\n')) return;
    const text = promptText(raw);
    if (text === undefined) return;
    this.rec.prompts.push(text);
    this.lastAssistantText = '';
  }

  private assistant(blocks: Record<string, unknown>[]): void {
    let said = '';
    let called = false;
    for (const b of blocks) {
      if (b.type === 'text' && typeof b.text === 'string') said += b.text;
      else if (b.type === 'tool_use') {
        const name = str(b.name);
        const id = str(b.id) ?? '';
        if (!name) continue;
        const call: Call = { id, name, args: obj(b.input) };
        if (id) this.calls.set(id, call);
        this.order.push(call);
        called = true;
      }
      // reasoning, reasoning_trace, anthropic_thinking, openai_reasoning: never read.
    }
    if (said.trim() !== '' || called) this.lastAssistantText = said;
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    this.rec.files.set(file, had === 'created' ? 'created' : (had ?? change));
  }

  finish(): SessionRecord {
    const rec = this.rec;
    for (const call of this.order) {
      rec.toolCalls++;
      const r = call.result;
      if (call.name === 'edit' || call.name === 'multiedit') {
        // edit (older transcripts: multiedit, merged into edit) returns an error when nothing was changed.
        if (!r || r.isError) continue;
        const p = str(call.args.file_path);
        if (p) this.file(p, 'edited');
      } else if (call.name === 'write') {
        if (!r || r.isError) continue;
        const p = str(call.args.file_path);
        if (!p) continue;
        // "Created <path> (N lines):" for a new file, "Updated <path> (N lines)" for one it overwrote.
        this.file(p, /^Created /.test(r.text) ? 'created' : 'edited');
      } else if (call.name === 'apply_patch' || call.name === 'patch') {
        if (!r || r.isError) continue;
        for (const line of r.text.split('\n')) {
          // ✓ <path>: created | deleted | modified (N hunks) [, moved to <dest>]; ✗ lines changed nothing.
          const m = /^✓ (.*): (created|deleted|modified)\b/.exec(line);
          if (!m) continue;
          const p = m[1]!.trim();
          if (p === '') continue;
          this.file(p, m[2] === 'created' ? 'created' : m[2] === 'deleted' ? 'deleted' : 'edited');
          const moved = /^✓ .*: modified \([^)]*\), moved to (.+)$/.exec(line);
          if (moved && moved[1]!.trim() !== '') this.file(moved[1]!.trim(), 'edited');
        }
      } else if (call.name === 'bash') {
        const command = str(call.args.command);
        if (!command) continue;
        const run = jcodeRunEnd(command, r);
        if (run) rec.commands.push(run);
      } else if (call.name === 'todo') {
        if (!r || r.isError) continue;
        const plan = jcodeTodoPlan(r.text);
        if (plan) {
          rec.plan = plan;
          rec.planTool = 'todo';
        }
      }
    }
    addCommandFiles(rec);
    rec.questions = questionsIn(this.lastAssistantText).slice(-5);
    return rec;
  }
}

/** How a `bash` call ended (see the top of this file); undefined when it never ran. */
function jcodeRunEnd(command: string, result: Result | undefined): CommandRun | undefined {
  const unrecorded: CommandRun = { command, failed: false, unrecorded: true };
  if (!result) return unrecorded;
  // A tool error: refused by the destructive-command gate, invalid arguments, or a command that could not start.
  if (result.isError) return undefined;
  const text = result.text;
  // Promoted to a background task after its foreground timeout (the in-process child path says "(not killed)",
  // the detached reload-persistable foreground path, bash.rs `execute_reload_persistable_foreground`, does not),
  // or started in the background: still running, how it ends is not in the tool result.
  if (text.startsWith('Command exceeded the foreground timeout after ') || text.startsWith('Command started in background as requested.')) return unrecorded;
  // format_command_output appends "\n\nExit code: N" only when the exit code is not 0.
  const code = /\n\nExit code: (-?\d+)\s*$/.exec(text);
  if (code) return { command, failed: true, exit: Number(code[1]) };
  return { command, failed: false };
}

/** Parse a jcode snapshot file held in memory (its journal, if any, is not told apart here: use readJcodeSession). */
export function parseJcodeSession(text: string, cwd?: string): SessionRecord {
  const parser = new JcodeSession(cwd);
  try {
    parser.snapshot(JSON.parse(text));
  } catch {
    // not JSON: an empty record
  }
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/** What a jcode snapshot says about itself, for listing and `--from-session <file>`. */
export interface JcodeSnapshotInfo {
  id?: string;
  cwd?: string;
  modified: number;
}

/** A session snapshot's id, folder and last update; undefined when the file is not a jcode session snapshot. */
export async function jcodeSnapshot(file: string): Promise<JcodeSnapshotInfo | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
  const s = obj(raw);
  if (!Array.isArray(s.messages) || typeof s.created_at !== 'string' || typeof s.updated_at !== 'string') return undefined;
  const cwd = str(s.working_dir) ?? str(s.original_working_dir);
  // The picker orders by COALESCE(last_active_at, updated_at): the later of the two here.
  const modified = Math.max(millis(s.updated_at) ?? 0, millis(s.last_active_at) ?? 0);
  return { ...(str(s.id) ? { id: str(s.id) } : {}), ...(cwd ? { cwd } : {}), modified };
}

/**
 * The jcode sessions that ran in `root` or a folder inside it, newest first: every `sessions/<id>.json` snapshot under
 * the jcode home whose `working_dir` (or `original_working_dir`) is that folder or below it.
 */
export async function findJcodeSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const dir = path.join(jcodeHome(env), 'sessions');
  const found: SessionFile[] = [];
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) continue;
    const info = await jcodeSnapshot(file);
    if (!info?.cwd) continue;
    if (!roots.some((r) => within(path.resolve(info.cwd!), r))) continue;
    found.push({ agent: 'jcode', id: info.id ?? name.slice(0, -'.json'.length), file, modified: info.modified || stat.mtimeMs, cwd: info.cwd });
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/** Read a jcode session: its snapshot, then the journal beside it replayed over it. */
export async function readJcodeSession(session: SessionFile): Promise<SessionRecord> {
  const parser = new JcodeSession(session.cwd);
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(await fs.readFile(session.file, 'utf8'));
  } catch {
    snapshot = undefined;
  }
  if (snapshot !== undefined) parser.snapshot(snapshot);
  let journal = '';
  try {
    journal = await fs.readFile(jcodeJournalPath(session.file), 'utf8');
  } catch {
    // no journal: the snapshot is the whole session
  }
  for (const line of journal.split('\n')) {
    if (!line.trim()) continue;
    if (parser.journalLine(line)) continue;
    for (const entry of salvageGluedEntries(line)) parser.journalLine(entry);
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}

/**
 * The complete entries glued onto a torn journal line: jcode's `salvage_glued_journal_entries`
 * (`session/persistence.rs`). A crash can leave a torn line without its newline, and the next append then starts on
 * the same line (`<torn json><complete entry>` or `<entry><entry>`); serialized entries always begin `{"meta":`.
 * Returns the consecutive complete entries from the first `{"meta":` that yields any, as JSON text.
 */
export function salvageGluedEntries(line: string): string[] {
  const START = '{"meta":';
  for (let from = 0; ; ) {
    const at = line.indexOf(START, from);
    if (at < 0) return [];
    const out: string[] = [];
    for (let pos = at; pos < line.length; ) {
      while (pos < line.length && /\s/.test(line[pos]!)) pos++;
      if (pos >= line.length) break;
      const end = jsonObjectEnd(line, pos);
      if (end < 0) break;
      const text = line.slice(pos, end);
      let ok = false;
      try {
        const value: unknown = JSON.parse(text);
        ok = value !== null && typeof value === 'object';
      } catch {
        ok = false;
      }
      if (!ok) break;
      out.push(text);
      pos = end;
    }
    if (out.length > 0) return out;
    from = at + START.length;
  }
}

/** The end (exclusive) of the JSON object starting at `start`, or -1 when it is not closed on the line. */
function jsonObjectEnd(s: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth <= 0) return depth === 0 ? i + 1 : -1;
    }
  }
  return -1;
}
