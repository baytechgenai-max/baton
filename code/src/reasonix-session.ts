import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addCommandFiles, emptyRecord, folderAliases, questionsIn, span, within } from './session.js';
import type { CommandRun, FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Reasonix sessions (github.com/esengine/DeepSeek-Reasonix, studio v2.61.0, commit cd20bb5, MIT; unmaintained since
 * 2026-11-12) for a handoff brief, read from the transcript files Reasonix keeps under its home folder.
 *
 * Written for Baton from Reasonix's public source at commit cd20bb5 (the archived `studio` branch): `internal/contract/
 * config/{paths,storage_roots}.go` (home, state root, `SessionDir`, `ProjectSessionDir`, `WorkspaceSlug`),
 * `internal/frontend/clisession/session.go` and `internal/assembly/boot/boot.go` (which folder a CLI run uses),
 * `internal/state/store/session.go` (sidecar names, which names are transcripts), `internal/state/sessionstore/
 * {session,preview,user_said_text,steertext,markers,session_events,composition_events}.go` (the transcript and event
 * log), `internal/contract/provider/{provider,local_metadata}.go` (messages, tool calls, tool execution), and
 * `internal/tools/builtin/*.go` (the tools). Reasonix was not installed or run and no session was captured; the
 * fixtures in the tests are written from the shapes below.
 *
 * - Home: `$REASONIX_HOME` (`~` expanded; a relative one from the working folder), else `~/.reasonix` on macOS and
 *   Linux, else `%APPDATA%\reasonix` on Windows (`%USERPROFILE%\AppData\Roaming\reasonix` when APPDATA is unset).
 *   `$BATON_REASONIX_DIR` (Baton's own setting, for tests and unusual installs) replaces the home. The state root is
 *   `$REASONIX_STATE_HOME` when set (else the home); sessions, archives and per-project memory live there.
 * - Where: a CLI run in a folder inside a git repository files its session under the repository's root,
 *   `<state root>/projects/<slug>/sessions/<UTC timestamp>-<model>.jsonl` (`clisession.DirFor`, `ProjectSessionDir`);
 *   the desktop's projects and the global workspace do the same. Sessions with no workspace (ACP, serve, an older
 *   build) are in `<state root>/sessions/`. `<slug>` is the absolute workspace path with `/`, `\` and `:` turned into
 *   `-` (lowercased on Windows), capped at 255 bytes with an FNV-1a hash suffix. Older layouts are also read: a
 *   workspace-slug sub-folder under `<state root>/sessions/`, and a flat global file whose sidecar or transcript names
 *   the checkout. Sidecars sit beside the transcript as `<stem>.<kind>` (`.events.jsonl`, `.context.json`,
 *   `.goal-state.json`, `.recovery.json`, `.execution.jsonl`, `.adjudication.jsonl`, `.wire.jsonl`, `.conflicts.jsonl`,
 *   `.guardian.jsonl`, `.turns.jsonl`), plus `<file>.meta` (the branch metadata: `id`, `workspace_root`, `scope`,
 *   `model`, `parent_id`, `superseded`, `archived`, ...). `subagent-*.jsonl` files are sub-agent transcripts, not the
 *   person's sessions, and a `superseded` branch is hidden from Reasonix's own lists.
 * - The transcript is JSONL of provider messages: `{ role: "system" | "user" | "assistant" | "tool", id, content,
 *   raw_content?, host_authored?, local_only?, createdAt?, origin? (older files), ... }`. Assistant messages carry
 *   `tool_calls: [{ id, name, arguments (JSON text), resolved_name?, ... }]`; tool messages carry `tool_call_id`,
 *   `name`, `content`, `tool_failure?` (the host's mark that the call did not succeed: a refusal, an error), and
 *   `tool_execution` for shell runs (`state`: completed | failed | timed_out | cancelled | background_started |
 *   not_run, `exitCode`). The append-only event log `<stem>.events.jsonl` is authoritative once it exists: the
 *   native schema (1, 3, 4, 5) holds `replace` (the whole transcript) and `append` (`message_index`, the index the
 *   messages land at) records and is replayed here; a schema 2 log (Reasonix 1.x's message DAG) is read by its own
 *   replayer in Reasonix, and the `.jsonl` checkpoint beside it is read here instead.
 * - Prompts: a user message the host wrote (`host_authored: true`, or `origin: "host"` in older files; the
 *   `<session-context>` snapshot, readiness nudges, compaction summaries) is not the person's. The person's words are
 *   `raw_content` when present, else `content` with the host's transient blocks stripped as Reasonix's own
 *   `UserMessageText` does (`<workspace>`, `<response-language>`, `<execution-policy>`, `<project-instructions>`, ...
 *   `sessionstore.TransientUserBlockTags`, a trailing execution-policy or memory-recall block, a `[Plan mode ...]`
 *   marker, an executor-handoff wrapper); a synthetic turn (a host-injected user-role message) and a mid-turn steer
 *   (the user's guidance queued mid-turn, or a host notice) are not prompts.
 * - Tools: `edit_file { path, old_string, new_string }`, `multi_edit { path, edits }`, `write_file { path, content }`,
 *   `move_file { source_path, destination_path }` (a move, unless the result says it was already there),
 *   `delete_range` and `delete_symbol` (a `path`), `notebook_edit` (a `path`): each changes its file when the call
 *   has no `tool_failure`. `write_file` answers "wrote N bytes to <path>" for both a new and an overwritten file
 *   ("already contains the exact content; no changes made" when nothing changed), so its files count as edited.
 *   `bash { command }`: `tool_execution.state` `failed` / `timed_out` / `cancelled` with its `exitCode`, a
 *   `background_started` job or one still `running` as "outcome not recorded by Reasonix", `not_run` or a
 *   `tool_failure` with no execution as not run. `todo_write { todos: [{ content, status, level?, step_id? }] }`
 *   replaces the whole list; the plan is the last successful call's list (level-0 phases are steps too).
 *   `ask { questions: [{ question, header, options }] }` is the agent asking the person: a call with no result is a
 *   question still open.
 *
 * What the record does not have: files changed by MCP tools or sub-agents; whether a write created or overwrote a
 * file; the model's reasoning and tool output bodies (never read).
 */

type Env = Record<string, string | undefined>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** Reasonix's `expandDirValue`: `~` and `~/` expanded, an absolute path kept, a relative one resolved from cwd. */
function expandDir(value: string, home: string, platform: NodeJS.Platform, cwd: string): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let dir = value.trim();
  if (dir === '~') dir = home;
  else if (dir.startsWith('~/') || (platform === 'win32' && dir.startsWith('~\\'))) dir = p.join(home, dir.slice(2));
  return p.isAbsolute(dir) ? p.normalize(dir) : p.resolve(cwd, dir);
}

/**
 * Reasonix's home: `$BATON_REASONIX_DIR` (Baton's own, for tests), else `$REASONIX_HOME`, else `~/.reasonix` on
 * macOS and Linux, `%APPDATA%\reasonix` on Windows (`%USERPROFILE%\AppData\Roaming\reasonix` without APPDATA).
 */
export function reasonixHome(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const ours = str(env.BATON_REASONIX_DIR);
  if (ours) return expandDir(ours, home, platform, cwd);
  const given = str(env.REASONIX_HOME);
  if (given) return expandDir(given, home, platform, cwd);
  if (platform === 'win32') {
    const appdata = str(env.APPDATA);
    if (appdata) return p.join(appdata, 'reasonix');
    return p.join(home, 'AppData', 'Roaming', 'reasonix');
  }
  return p.join(home, '.reasonix');
}

/** Reasonix's state root: `$REASONIX_STATE_HOME` when set, else the home. Sessions live under it. */
export function reasonixStateRoot(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const given = str(env.REASONIX_STATE_HOME);
  if (given) return expandDir(given, homeOf(env, platform), platform, cwd);
  return reasonixHome(env, platform, cwd);
}

/** FNV-1a 64-bit of the UTF-8 bytes, 16 lowercase hex digits (Go's `hash/fnv` New64a). */
function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of Buffer.from(text, 'utf8')) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * The workspace folder name Reasonix uses under `<state root>/projects` (`config.WorkspaceSlug`): the absolute path
 * with `/`, `\` and `:` turned into `-` (lowercased on Windows), capped at 255 bytes with an FNV-1a hash suffix.
 */
export function reasonixWorkspaceSlug(dir: string, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let abs = p.resolve(dir);
  if (platform === 'win32') abs = abs.toLowerCase();
  const slug = abs.replace(/[/\\:]/g, '-');
  if (Buffer.byteLength(slug, 'utf8') <= 255) return slug;
  // boundFilenameComponent: 255 bytes minus "-" and 16 hex digits; back off to a rune boundary.
  let prefix = slug.slice(0, 255 - 17);
  while (prefix.length > 0 && Buffer.byteLength(prefix, 'utf8') > 255 - 17) prefix = prefix.slice(0, -1);
  return `${prefix}-${fnv1a64(slug)}`;
}

/** The global sessions folder: `<state root>/sessions`. */
export function reasonixSessionDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(reasonixStateRoot(env, platform, cwd), 'sessions');
}

/** A workspace's sessions folder: `<state root>/projects/<slug>/sessions`. */
export function reasonixProjectSessionDir(root: string, env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(reasonixStateRoot(env, platform, cwd), 'projects', reasonixWorkspaceSlug(root, platform), 'sessions');
}

// Sidecars that end in .jsonl but are not transcripts (`store.jsonlSidecarSuffixes`).
const SIDECAR_SUFFIXES = ['.events.jsonl', '.conflicts.jsonl', '.guardian.jsonl', '.wire.jsonl', '.adjudication.jsonl', '.execution.jsonl', '.turns.jsonl'];

/** Whether a file name is a Reasonix session transcript (`store.IsSessionTranscriptName`). */
export function isReasonixTranscriptName(name: string): boolean {
  const n = name.trim();
  if (!n.endsWith('.jsonl')) return false;
  if (SIDECAR_SUFFIXES.some((s) => n.endsWith(s))) return false;
  return true;
}

/** The event log beside a transcript (`store.SessionEventLog`): the transcript's stem + `.events.jsonl`. */
export function reasonixEventLogPath(file: string): string {
  return file.endsWith('.jsonl') ? `${file.slice(0, -'.jsonl'.length)}.events.jsonl` : `${file}.events.jsonl`;
}

/** The branch metadata sidecar (`store.SessionMeta`): the full transcript path + `.meta`. */
export function reasonixMetaPath(file: string): string {
  return `${file}.meta`;
}

// ---------------------------------------------------------------------------------------------
// Sidecar metadata and workspace

interface ReasonixMeta {
  id?: string;
  workspaceRoot?: string;
  scope?: string;
  model?: string;
  updatedAt?: number;
  superseded?: boolean;
  archived?: boolean;
}

function millis(v: unknown): number | undefined {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  return undefined;
}

async function readMeta(file: string): Promise<ReasonixMeta | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(reasonixMetaPath(file), 'utf8'));
  } catch {
    return undefined;
  }
  const m = obj(raw);
  if (!str(m.id) && !str(m.workspace_root) && !str(m.scope)) return undefined;
  return {
    ...(str(m.id) ? { id: str(m.id) } : {}),
    ...(str(m.workspace_root) ? { workspaceRoot: str(m.workspace_root) } : {}),
    ...(str(m.scope) ? { scope: str(m.scope) } : {}),
    ...(str(m.model) ? { model: str(m.model) } : {}),
    ...(millis(m.updated_at) !== undefined ? { updatedAt: millis(m.updated_at) } : {}),
    superseded: m.superseded === true,
    archived: m.archived === true,
  };
}

/** The workspace a transcript names in its own text: a `<workspace>` block or the session-context snapshot. */
export function reasonixWorkspaceInText(text: string): string | undefined {
  // In a transcript's raw JSONL the quotes are escaped (\"); in a parsed message they are not.
  const m = /Current workspace:\s*(?:\\"((?:[^"\\]|\\.)*)\\"|"((?:[^"\\]|\\.)*)")/.exec(text);
  if (!m) return undefined;
  const raw = m[1] ?? m[2] ?? '';
  try {
    const value = JSON.parse(`"${raw}"`) as unknown;
    if (typeof value !== 'string') return undefined;
    // The workspace line is Reasonix's JSON.stringify(path) inside the transcript, so in the raw JSONL a Windows
    // backslash is escaped twice; decode the second layer when the first pass still holds an escape.
    if (/\\\\/.test(value)) {
      try {
        const again = JSON.parse(`"${value}"`) as unknown;
        if (typeof again === 'string' && again.trim() !== '') return again;
      } catch { /* keep the first pass */ }
    }
    return value.trim() !== '' ? value : undefined;
  } catch {
    return raw;
  }
}

/** The first 256 KB of a file, or '' when unreadable. */
async function headText(file: string): Promise<string> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const samePath = (a: string, b: string, platform: NodeJS.Platform): boolean => {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const x = p.resolve(a);
  const y = p.resolve(b);
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

// ---------------------------------------------------------------------------------------------
// Reading one session

interface ToolResult {
  failed: boolean;
  text: string;
  execution?: Record<string, unknown>;
  runState?: string;
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: ToolResult;
}

const TRANSIENT_TAGS = [
  'response-language', 'reasoning-language', 'turn-narration', 'memory-update', 'background-jobs', 'active-goal',
  'autoresearch-runtime', 'hook-context', 'available-skills', 'current-date', 'session-scratch',
  'project-instructions', 'project-rules', 'scoped-rules', 'capability-route', 'interrupted-turn-recovery',
  'execution-policy', 'workspace', 'scheduled-run', 'mcp-prompt-failure', 'refused-calls',
];
const LEADING_BLOCK = new RegExp(`^\\s*<(?:${TRANSIENT_TAGS.join('|')})(?:\\s+[^>]*)?>[\\s\\S]*?</(?:${TRANSIENT_TAGS.join('|')})>\\s*\\n?`);

const DELIVERY_MARKER = `<delivery-runtime>\nThis session is in delivery-first mode. Before any state-changing tool call,
establish concrete, verifiable acceptance criteria with todo_write. After the
change, inspect the result, run relevant verification, and sign off each step
with complete_step citing the successful verification command. The host enforces
these gates and will reject mutation or finalization when evidence is missing.
</delivery-runtime>`;

/** Host-injected user-role turns that are not the person's words (`sessionstore.SyntheticUserPrefixes`). */
const SYNTHETIC_PREFIXES = [
  '<reasoning-language>',
  'Plan approved — plan mode is off',
  'Host final-answer readiness check failed',
  'Host: this turn ended with work still outstanding',
  'This turn ended with work still outstanding',
  'You are already in the executor phase',
  'The previous assistant response was interrupted while a tool call',
  'The previous assistant response was interrupted during streaming',
  'The previous assistant response was interrupted before visible',
  'The previous assistant response finished without any visible answer',
  '<compaction-summary>',
  'Summary of the later conversation (compacted from here on):',
  'Summary of earlier conversation (compacted up to here):',
  'Continue pursuing the active goal',
  'The agent signaled goal completion and all tasks are marked done.',
  'Goal signaled complete but issues remain:',
  'No tool calls in recent turns.',
];

const MID_TURN_STEER = '[Mid-turn steer queued by the user. Do not treat this as a new task; use it only as additional guidance for the current task after completing the current step.]';
const HOST_NOTICE = '[Mid-turn notice from the host runtime; the user did not send this. Do not treat this as a new task or as a message to answer; use it only as additional guidance for the current task after completing the current step.]';

/** `sessionstore.DropLeadingTransientBlocks`: remove the host-injected blocks that open the text. */
function dropLeadingBlocks(s: string): string {
  for (;;) {
    const m = LEADING_BLOCK.exec(s);
    if (!m || m.index !== 0) return s;
    s = s.slice(m[0].length);
  }
}

/** `sessionstore.StripTransientUserBlocks`: the host's prepended and appended blocks are not the person's words. */
export function stripTransientBlocks(content: string): string {
  let s = content;
  // Legacy Memory v5 contracts replaced the whole turn; drop from the first one (its JSON is never user prose).
  const mc = s.indexOf('<memory-compiler-execution>');
  if (mc >= 0) s = s.slice(0, mc).trimEnd();
  s = dropLeadingBlocks(s);
  const trimmed = s.replace(/[ \t\r\n]+$/, '');
  for (const close of ['</execution-policy>', '</memory-recall>']) {
    if (!trimmed.endsWith(close)) continue;
    const open = close === '</execution-policy>' ? '<execution-policy' : '<memory-recall>';
    const at = trimmed.lastIndexOf(open);
    if (at >= 0) s = trimmed.slice(0, at).replace(/[ \t\r\n]+$/, '');
    break;
  }
  s = s.replace(/[ \t\r\n]+$/, '');
  if (s.endsWith(DELIVERY_MARKER)) s = s.slice(0, -DELIVERY_MARKER.length).replace(/[ \t\r\n]+$/, '');
  return s.replace(/^[ \t\r\n]+/, '');
}

/** `sessionstore.UserSaidText`: the person's words in a persisted user turn. */
export function reasonixUserSaidText(content: string): string {
  let s = stripTransientBlocks(content);
  // An executor handoff wrapper: the original task follows "Original task:\n" and ends at "\n\nPlanner output:".
  const h = s.trim();
  if (h.startsWith('# Reasonix executor handoff')) {
    const at = h.indexOf('Original task:\n');
    if (at >= 0) {
      let rest = h.slice(at + 'Original task:\n'.length);
      const end = rest.indexOf('\n\nPlanner output:');
      if (end >= 0) rest = rest.slice(0, end);
      if (rest.trim() !== '') s = rest;
    }
  }
  s = stripTransientBlocks(s);
  const trimmed = s.trim();
  if (trimmed.startsWith('[Plan mode')) {
    const close = trimmed.indexOf(']');
    if (close >= 0) return trimmed.slice(close + 1).trim();
  }
  return trimmed;
}

/** Whether a user-role message is the person's prompt (not host-written, synthetic or a steer). */
function userPromptOf(m: Record<string, unknown>): string | undefined {
  if (m.host_authored === true || m.local_only === true || m.origin === 'host') return undefined;
  const raw = typeof m.raw_content === 'string' && m.raw_content !== '' ? m.raw_content : typeof m.content === 'string' ? m.content : '';
  if (raw === '') return undefined;
  const text = reasonixUserSaidText(raw);
  if (text === '') return undefined;
  // A mid-turn steer or host notice (with or without leading transient blocks) is not a new turn.
  let rest = text;
  for (;;) {
    if (rest.startsWith(MID_TURN_STEER) || rest.startsWith(HOST_NOTICE)) return undefined;
    const stripped = stripTransientBlocks(rest);
    if (stripped === rest) break;
    rest = stripped;
  }
  if (SYNTHETIC_PREFIXES.some((p) => text.startsWith(p))) return undefined;
  return text;
}

/**
 * One Reasonix session: each transcript message through {@link message}, then {@link finish}.
 */
export class ReasonixSession {
  readonly rec: SessionRecord;
  private readonly calls = new Map<string, Call>();
  private readonly order: Call[] = [];
  private lastAssistantText = '';
  private pendingAsk: string[] = [];

  constructor(cwd?: string) {
    this.rec = emptyRecord('reasonix');
    if (cwd) this.rec.cwd = cwd;
  }

  /** One message (a transcript line, or one message replayed from the event log). */
  message(raw: unknown): void {
    const m = obj(raw);
    const role = str(m.role);
    const at = typeof m.createdAt === 'number' ? m.createdAt : undefined;
    span(this.rec, at);
    if (role === 'user') {
      if (!this.rec.cwd) {
        const ws = reasonixWorkspaceInText(typeof m.content === 'string' ? m.content : '');
        if (ws) this.rec.cwd = ws;
      }
      const prompt = userPromptOf(m);
      if (prompt !== undefined) {
        this.rec.prompts.push(prompt);
        this.lastAssistantText = '';
      }
    } else if (role === 'assistant') {
      this.assistant(m);
    } else if (role === 'tool') {
      this.tool(m);
    }
  }

  private assistant(m: Record<string, unknown>): void {
    let said = typeof m.content === 'string' ? m.content : '';
    let called = false;
    for (const raw of arr(m.tool_calls)) {
      const tc = obj(raw);
      const name = str(tc.name) ?? str(obj(tc.tool_recovery).identity ? obj(obj(tc.tool_recovery).identity).canonical_tool : undefined);
      if (!name) continue;
      let args: Record<string, unknown> = {};
      if (typeof tc.arguments === 'string') {
        try {
          args = obj(JSON.parse(tc.arguments));
        } catch {
          args = {};
        }
      } else if (tc.arguments && typeof tc.arguments === 'object') {
        args = obj(tc.arguments);
      }
      if (Object.keys(args).length === 0 && tc.tool_recovery) args = obj(obj(tc.tool_recovery).arguments);
      const id = str(tc.id) ?? '';
      const call: Call = { id, name, args };
      if (id) this.calls.set(id, call);
      this.order.push(call);
      called = true;
    }
    if (said.trim() !== '' || called) this.lastAssistantText = said;
  }

  private tool(m: Record<string, unknown>): void {
    const call = this.calls.get(str(m.tool_call_id) ?? '');
    if (!call) return;
    const runState = str(m.tool_run_state);
    const failed = m.tool_failure !== undefined && m.tool_failure !== null ? true : runState === 'failed' || runState === 'error' || runState === 'cancelled';
    call.result = {
      failed,
      text: typeof m.content === 'string' ? m.content : '',
      ...(m.tool_execution && typeof m.tool_execution === 'object' ? { execution: obj(m.tool_execution) } : {}),
      ...(runState ? { runState } : {}),
    };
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
      const ok = r !== undefined && !r.failed;
      if (call.name === 'edit_file' || call.name === 'multi_edit' || call.name === 'delete_range' || call.name === 'delete_symbol' || call.name === 'notebook_edit') {
        if (!ok) continue;
        const p = str(call.args.path);
        if (p) this.file(p, 'edited');
      } else if (call.name === 'write_file') {
        if (!ok) continue;
        const p = str(call.args.path);
        if (!p || /already contains the exact content; no changes made/.test(r!.text)) continue;
        this.file(p, 'edited');
      } else if (call.name === 'move_file') {
        if (!ok) continue;
        const src = str(call.args.source_path);
        const dst = str(call.args.destination_path);
        if (!src || !dst || /is already at .*; no changes made/.test(r!.text)) continue;
        this.file(src, 'deleted');
        this.file(dst, 'created');
      } else if (call.name === 'bash') {
        const command = str(call.args.command);
        if (!command) continue;
        const run = reasonixRunEnd(command, r);
        if (run) rec.commands.push(run);
      } else if (call.name === 'todo_write') {
        if (!ok) continue;
        const plan = reasonixTodoPlan(call.args.todos);
        if (plan) {
          rec.plan = plan;
          rec.planTool = 'todo_write';
        }
      } else if (call.name === 'ask') {
        if (r === undefined) {
          // The agent asked and the session ended before an answer landed: the questions are still open.
          for (const q of arr(call.args.questions)) {
            const text = str(obj(q).question);
            if (text) this.pendingAsk.push(text);
          }
        }
      }
    }
    addCommandFiles(rec);
    rec.questions = [...questionsIn(this.lastAssistantText), ...this.pendingAsk].slice(-5);
    return rec;
  }
}

/** A `todo_write` call's list: level-0 phases and their sub-steps, in order. */
export function reasonixTodoPlan(raw: unknown): PlanStep[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PlanStep[] = [];
  for (const item of raw) {
    const t = obj(item);
    const step = str(t.content);
    if (!step) continue;
    const status = str(t.status) ?? 'pending';
    out.push({ step, status: status === 'completed' || status === 'in_progress' ? status : 'pending' });
  }
  return out;
}

/** How a `bash` call ended, from `tool_execution` (see the top of this file); undefined when it never ran. */
function reasonixRunEnd(command: string, r: ToolResult | undefined): CommandRun | undefined {
  if (!r) return { command, failed: false, unrecorded: true };
  const ex = r.execution;
  const state = str(ex?.state);
  if (state === 'not_run') return undefined;
  if (state === 'background_started' || state === 'running') return { command, failed: false, unrecorded: true };
  const exit = typeof ex?.exitCode === 'number' && Number.isFinite(ex.exitCode) ? (ex.exitCode as number) : undefined;
  if (state === 'failed' || state === 'timed_out' || state === 'cancelled') {
    return { command, failed: true, ...(exit !== undefined ? { exit } : {}) };
  }
  if (state === 'completed') {
    if (exit !== undefined && exit !== 0) return { command, failed: true, exit };
    return { command, failed: false, ...(exit !== undefined ? { exit } : {}) };
  }
  // No execution record (a refusal, or an older transcript): a tool_failure never ran.
  if (r.failed) return undefined;
  if (exit !== undefined && exit !== 0) return { command, failed: true, exit };
  return { command, failed: false, ...(exit !== undefined ? { exit } : {}) };
}

/** Parse a Reasonix transcript (JSONL of provider messages) held in memory. */
export function parseReasonixSession(text: string, cwd?: string): SessionRecord {
  const parser = new ReasonixSession(cwd);
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      parser.message(JSON.parse(line));
    } catch {
      // a torn or non-JSON line is skipped
    }
  }
  return parser.finish();
}

const NATIVE_EVENT_SCHEMAS = new Set([1, 3, 4, 5]);

/**
 * The messages of the native event log `<stem>.events.jsonl` (schema 1, 3, 4 or 5: `replace` and `append` records),
 * replayed as Reasonix's `replaySessionEventRecords` does: a `replace` sets the whole transcript, an `append` lands
 * its messages at `message_index` (only at the current end). A record that does not parse or breaks the chain ends the
 * replay; undefined when the log is not native (a schema 2 DAG log, or anything else).
 */
export function replayReasonixEvents(text: string): unknown[] | undefined {
  let msgs: unknown[] | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec: Record<string, unknown>;
    try {
      rec = obj(JSON.parse(line));
    } catch {
      break; // torn tail: the prefix replayed so far stands
    }
    const schema = rec.schema_version;
    if (typeof schema !== 'number' || !NATIVE_EVENT_SCHEMAS.has(schema)) {
      return msgs && msgs.length > 0 ? msgs : undefined;
    }
    const type = rec.type;
    const messages = arr(rec.messages);
    if (type === 'replace') {
      msgs = [...messages];
    } else if (type === 'append') {
      if (msgs === undefined) return undefined;
      if (typeof rec.message_index === 'number' && rec.message_index !== msgs.length) break;
      msgs.push(...messages);
    } else {
      break;
    }
  }
  return msgs && msgs.length > 0 ? msgs : undefined;
}

/** Read a Reasonix session: the event log when it is the native schema, else the `.jsonl` transcript. */
export async function readReasonixSession(session: SessionFile): Promise<SessionRecord> {
  const parser = new ReasonixSession(session.cwd);
  let events = '';
  try {
    events = await fs.readFile(reasonixEventLogPath(session.file), 'utf8');
  } catch {
    // no event log: the transcript is the whole session
  }
  const replayed = events !== '' ? replayReasonixEvents(events) : undefined;
  if (replayed) {
    for (const m of replayed) parser.message(m);
  } else {
    let text = '';
    try {
      text = await fs.readFile(session.file, 'utf8');
    } catch {
      // unreadable: an empty record
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        parser.message(JSON.parse(line));
      } catch {
        // skip a torn line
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

export interface ReasonixSessionInfo {
  id?: string;
  cwd?: string;
  modified: number;
  superseded: boolean;
}

/** What a Reasonix transcript says about itself, for listing and `--from-session <file>`. */
export async function reasonixSessionInfo(file: string, platform: NodeJS.Platform = process.platform): Promise<ReasonixSessionInfo | undefined> {
  if (!isReasonixTranscriptName(path.basename(file))) return undefined;
  if (path.basename(file).startsWith('subagent-')) return undefined;
  const meta = await readMeta(file);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) return undefined;
  const cwd = meta?.workspaceRoot ?? reasonixWorkspaceInText(await headText(file));
  const modified = Math.max(meta?.updatedAt ?? 0, stat.mtimeMs);
  return { ...(meta?.id ? { id: meta.id } : {}), ...(cwd ? { cwd } : {}), modified, superseded: meta?.superseded === true };
}

async function listDir(dir: string, fallbackCwd: string | undefined, roots: string[], requireMatch: boolean): Promise<SessionFile[]> {
  const out: SessionFile[] = [];
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!isReasonixTranscriptName(name) || name.startsWith('subagent-')) continue;
    const file = path.join(dir, name);
    const info = await reasonixSessionInfo(file);
    if (!info || info.superseded) continue;
    const cwd = info.cwd ?? fallbackCwd;
    if (!cwd) continue;
    if (requireMatch && !roots.some((r) => samePath(cwd, r, process.platform))) continue;
    out.push({ agent: 'reasonix', id: info.id ?? name.slice(0, -'.jsonl'.length), file, modified: info.modified, cwd });
  }
  return out;
}

/**
 * The Reasonix sessions that ran in `root` or a folder inside it, newest first: the transcripts in the checkout's
 * `<state root>/projects/<slug>/sessions` folder, and those in the global `<state root>/sessions` folder (or an
 * older workspace-slug sub-folder of it) whose metadata or transcript names the checkout.
 */
export async function findReasonixSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const found: SessionFile[] = [];
  const seen = new Set<string>();
  const add = (files: SessionFile[]): void => {
    for (const f of files) {
      if (seen.has(f.file)) continue;
      seen.add(f.file);
      found.push(f);
    }
  };
  // Each alias's project folder (the real path and the /private spelling can differ on macOS).
  for (const r of roots) add(await listDir(reasonixProjectSessionDir(r, env), r, roots, false));
  // The global folder, and older workspace-slug sub-folders: only sessions naming this checkout.
  const global = reasonixSessionDir(env);
  add(await listDir(global, undefined, roots, true));
  for (const r of roots) {
    const legacy = path.join(global, reasonixWorkspaceSlug(r));
    if (legacy !== global) add(await listDir(legacy, r, roots, false));
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/**
 * A Reasonix transcript named on the command line (or dragged in): its id and work folder from its `.meta` sidecar
 * or transcript, when the file sits in a Reasonix sessions folder (`<state root>/sessions`, `<state root>/projects/
 * <slug>/sessions`, or an older sub-folder of the sessions folder).
 */
export async function reasonixSessionFile(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id?: string; cwd?: string } | undefined> {
  const abs = path.resolve(file);
  if (!isReasonixTranscriptName(path.basename(abs)) || path.basename(abs).startsWith('subagent-')) return undefined;
  const state = path.resolve(reasonixStateRoot(env));
  const global = path.join(state, 'sessions');
  const projects = path.join(state, 'projects');
  const dir = path.dirname(abs);
  const inGlobal = dir === global || dir.startsWith(global + path.sep);
  const inProject = dir.startsWith(projects + path.sep) && path.basename(dir) === 'sessions' && dir.split(path.sep).length === projects.split(path.sep).length + 2;
  if (!inGlobal && !inProject) return undefined;
  const meta = await readMeta(abs);
  let cwd = meta?.workspaceRoot;
  if (!cwd) {
    // The slug folder's own name is the workspace: `<slug>` was the absolute path with separators as `-`.
    if (inProject) {
      const slug = path.basename(path.dirname(dir));
      cwd = slug.replace(/-/g, path.sep);
    } else cwd = reasonixWorkspaceInText(await headText(abs));
  }
  return { ...(meta?.id ? { id: meta.id } : {}), ...(cwd ? { cwd } : {}) };
}
