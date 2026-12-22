import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanToml, tomlString } from './connect.js';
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
 * - Home: `$REASONIX_HOME` (`~` expanded; a relative one from the working folder; `${VAR}` / `${VAR:-default}`
 *   expanded), else `~/.reasonix` on macOS and Linux, else `%APPDATA%\reasonix` on Windows
 *   (`%USERPROFILE%\AppData\Roaming\reasonix` when APPDATA is unset). `$BATON_REASONIX_DIR` (Baton's own setting, for
 *   tests and unusual installs) replaces the home. The state root is `$REASONIX_STATE_HOME` when set, else
 *   `[storage] state` in the home's `config.toml`, else the home (`Roots.Dir`); sessions, archives and per-project
 *   memory live there. `config.toml` itself always stays in the home.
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
 *   messages land at; omitted is 0) records and is replayed here; a schema 2 log (Reasonix 1.x's message DAG) is read
 *   by its own replayer in Reasonix, and the `.jsonl` checkpoint beside it is read here instead. The checkpoint is
 *   also read for a future schema, which Reasonix itself refuses to open.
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
 *   replaces the whole list (an empty list clears it); the plan is Reasonix's canonical list: the last successful
 *   `todo_write`, then each successful `complete_step` after it completes its in-progress item and promotes the next,
 *   as the host does (`rebuildTodoState`, `AdvanceSerialTodo`; level-0 phases are steps too).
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

const VAR_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** Reasonix's `ExpandVars`: `${VAR}` and `${VAR:-default}` from the environment; an unset variable with no default is ''. */
export function expandReasonixVars(value: string, env: Env): string {
  return value.replace(VAR_REF, (_all, name: string, def: string | undefined) => {
    const v = env[name];
    return v !== undefined && v !== '' ? v : (def ?? '');
  });
}

/** Reasonix's `expandDirValue`: `${VAR}` expanded, `~` and `~/` expanded, an absolute path kept, a relative one resolved from cwd. */
function expandDir(value: string, home: string, platform: NodeJS.Platform, cwd: string, env: Env = {}): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let dir = value.trim();
  if (dir === '') return '';
  dir = expandReasonixVars(dir, env);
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
  if (ours) return expandDir(ours, home, platform, cwd, env);
  const given = str(env.REASONIX_HOME);
  if (given) return expandDir(given, home, platform, cwd, env);
  if (platform === 'win32') {
    const appdata = str(env.APPDATA);
    if (appdata) return p.join(appdata, 'reasonix');
    return p.join(home, 'AppData', 'Roaming', 'reasonix');
  }
  return p.join(home, '.reasonix');
}

/** `[storage] state` in the home's `config.toml` (`Roots.configuredRootDir`), when the file is valid TOML. */
async function configuredStateDir(home: string, env: Env, platform: NodeJS.Platform, cwd: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await fs.readFile(path.join(home, 'config.toml'), 'utf8');
  } catch {
    return undefined;
  }
  let raw: string | undefined;
  try {
    for (const st of scanToml(text)) {
      if (st.kind !== 'kv' || st.value === undefined) continue;
      if (st.path.length === 2 && st.path[0] === 'storage' && st.path[1] === 'state') {
        raw = tomlString(st.value.trim()) ?? raw;
      } else if (st.path.length === 1 && st.path[0] === 'storage') {
        // An inline table: storage = { state = "/data" }
        const m = /\bstate\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(st.value);
        if (m) raw = tomlString(m[1]!) ?? raw;
      }
    }
  } catch {
    return undefined; // malformed config.toml: Reasonix ignores the [storage] table
  }
  if (raw === undefined) return undefined;
  const dir = expandDir(raw, homeOf(env, platform), platform, cwd, env);
  return dir === '' ? undefined : dir;
}

/** Reasonix's state root: `$REASONIX_STATE_HOME` when set, else `[storage] state` in the home's config.toml, else the home. */
export function reasonixStateRoot(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const given = str(env.REASONIX_STATE_HOME);
  if (given) return expandDir(given, homeOf(env, platform), platform, cwd, env);
  return reasonixHome(env, platform, cwd);
}

/** {@link reasonixStateRoot} including the home's `config.toml` `[storage] state` (read from disk). */
export async function reasonixStateRootFor(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): Promise<string> {
  const given = str(env.REASONIX_STATE_HOME);
  if (given) return expandDir(given, homeOf(env, platform), platform, cwd, env);
  const home = reasonixHome(env, platform, cwd);
  return (await configuredStateDir(home, env, platform, cwd)) ?? home;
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
  let prefix = '';
  let bytes = 0;
  for (const ch of slug) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > 255 - 17) break;
    prefix += ch;
    bytes += n;
  }
  return `${prefix}-${fnv1a64(slug)}`;
}

const sessionDirAt = (state: string, platform: NodeJS.Platform): string => (platform === 'win32' ? path.win32 : path.posix).join(state, 'sessions');
const projectSessionDirAt = (state: string, root: string, platform: NodeJS.Platform): string =>
  (platform === 'win32' ? path.win32 : path.posix).join(state, 'projects', reasonixWorkspaceSlug(root, platform), 'sessions');

/** The global sessions folder: `<state root>/sessions`. */
export function reasonixSessionDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  return sessionDirAt(reasonixStateRoot(env, platform, cwd), platform);
}

/** A workspace's sessions folder: `<state root>/projects/<slug>/sessions`. */
export function reasonixProjectSessionDir(root: string, env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  return projectSessionDirAt(reasonixStateRoot(env, platform, cwd), root, platform);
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
  private todos: TodoItem[] | undefined;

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
        const items = todoItems(call.args.todos);
        if (items) {
          this.todos = items;
          rec.plan = planOf(items);
          rec.planTool = 'todo_write';
        }
      } else if (call.name === 'complete_step') {
        // Reasonix's canonical list: the latest successful todo_write, advanced by each successful complete_step
        // after it (`rebuildTodoState`; the host rejects a todo_write that marks such a step completed on its own).
        if (!ok || !this.todos) continue;
        const step = completeStepIdentity(call.args);
        const at = step === '' ? undefined : matchTodoStep(step, this.todos);
        if (at === undefined) continue;
        if (advanceSerialTodo(this.todos, at)) {
          rec.plan = planOf(this.todos);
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

/** One item of a `todo_write` list (`internal/tools/builtin/todo.go` `todoItem`). */
interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  level: number;
  activeForm: string;
  stepId: string;
}

function todoItems(raw: unknown): TodoItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TodoItem[] = [];
  for (const item of raw) {
    const t = obj(item);
    const content = str(t.content);
    if (!content) continue;
    const status = str(t.status);
    out.push({
      content,
      status: status === 'completed' || status === 'in_progress' ? status : 'pending',
      level: t.level === 1 ? 1 : 0,
      activeForm: typeof t.activeForm === 'string' ? t.activeForm : '',
      stepId: typeof t.step_id === 'string' ? t.step_id.trim() : '',
    });
  }
  return out;
}

const planOf = (items: TodoItem[]): PlanStep[] => items.map((t) => ({ step: t.content, status: t.status }));

/** A `todo_write` call's list: level-0 phases and their sub-steps, in order. */
export function reasonixTodoPlan(raw: unknown): PlanStep[] | undefined {
  const items = todoItems(raw);
  return items ? planOf(items) : undefined;
}

/** `evidence.normalizeStepText`: fullwidth ASCII folded, whitespace dropped, lowercased. */
function normalizeStepText(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    out += c >= 0xff01 && c <= 0xff5e ? String.fromCodePoint(c - 0xfee0) : ch;
  }
  return out.toLowerCase().replace(/\s+/g, '');
}

const sameStepText = (a: string, b: string): boolean => {
  const na = normalizeStepText(a);
  return na !== '' && na === normalizeStepText(b);
};

/** `evidence.stepTextContains`: substring match either way, only when the shorter side has at least 6 characters. */
function stepTextContains(a: string, b: string): boolean {
  if (a === '' || b === '') return false;
  const short = [...b].length < [...a].length ? b : a;
  if ([...short].length < 6) return false;
  return a.includes(b) || b.includes(a);
}

/** `completestep.completeStepIdentity`: step_id, else the 1-based step_index, else the title. */
function completeStepIdentity(args: Record<string, unknown>): string {
  const id = typeof args.step_id === 'string' ? args.step_id.trim() : '';
  if (id) return id;
  const index = typeof args.step_index === 'number' && Number.isFinite(args.step_index) ? args.step_index : 0;
  if (index > 0) return String(index);
  return typeof args.step === 'string' ? args.step.trim() : '';
}

/** `evidence.matchTodoStep`: a stable step id, a 1-based number, the exact title, then a unique containment match. */
function matchTodoStep(step: string, todos: TodoItem[]): number | undefined {
  const id = step.trim();
  if (id !== '') {
    const byId = todos.findIndex((t) => t.stepId === id);
    if (byId >= 0) return byId;
  }
  const index = step.trim().replace(/\.$/, '').trim();
  if (/^[+-]?\d+$/.test(index)) {
    const n = Number.parseInt(index, 10);
    if (n >= 1 && n <= todos.length) return n - 1;
  }
  const exact = todos.findIndex((t) => sameStepText(step, t.content) || sameStepText(step, t.activeForm));
  if (exact >= 0) return exact;
  const norm = normalizeStepText(step);
  let found = -1;
  for (let i = 0; i < todos.length; i++) {
    const t = todos[i]!;
    if (stepTextContains(norm, normalizeStepText(t.content)) || stepTextContains(norm, normalizeStepText(t.activeForm))) {
      if (found >= 0 && found !== i) return undefined; // ambiguous: stays unmatched rather than guessing
      found = i;
    }
  }
  return found >= 0 ? found : undefined;
}

/** `evidence.firstUnfinishedSubStep`: a phase's first sub-step not yet completed. */
function firstUnfinishedSubStep(todos: TodoItem[], index: number): { index: number; ok: boolean } {
  const t = todos[index];
  if (!t || t.level !== 0 || todos[index + 1]?.level !== 1) return { index: -1, ok: false };
  for (let i = index + 1; i < todos.length && todos[i]!.level === 1; i++) {
    if (todos[i]!.status !== 'completed') return { index: i, ok: true };
  }
  return { index: -1, ok: true };
}

/** `evidence.advanceSerialTodo`: complete the in-progress item at `index` and promote the next, as complete_step does. */
function advanceSerialTodo(todos: TodoItem[], index: number): boolean {
  const item = todos[index];
  if (!item || item.status !== 'in_progress') return false;
  const unfinished = firstUnfinishedSubStep(todos, index);
  if (unfinished.ok && unfinished.index >= 0) return false;
  item.status = 'completed';
  if (item.level === 1) {
    for (let i = index + 1; i < todos.length && todos[i]!.level === 1; i++) {
      if (todos[i]!.status === 'pending') {
        todos[i]!.status = 'in_progress';
        return true;
      }
    }
    let head = index - 1;
    while (head >= 0 && todos[head]!.level === 1) head--;
    if (head >= 0) {
      if (todos[head]!.status !== 'completed') todos[head]!.status = 'in_progress';
      return true;
    }
    // No phase above: an orphan sub-step promotes the next pending unit like a plain step.
  }
  if (todos.some((t) => t.status === 'in_progress')) return true;
  for (let i = 0; i < todos.length; i++) {
    if (todos[i]!.status !== 'pending') continue;
    const sub = firstUnfinishedSubStep(todos, i);
    if (sub.ok && sub.index >= 0) {
      if (todos[sub.index]!.status === 'pending') todos[sub.index]!.status = 'in_progress';
      return true;
    }
    todos[i]!.status = 'in_progress';
    return true;
  }
  return true;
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
 * its messages at `message_index` (omitted means 0; only at the current end, which may be the empty start). A record
 * that does not parse, has no message array, or breaks the chain ends the replay; undefined when the log is not
 * native (a schema 2 DAG log, or anything else) or holds no record. An empty array is a real, empty transcript.
 */
export function replayReasonixEvents(text: string): unknown[] | undefined {
  let msgs: unknown[] | undefined;
  let records = 0;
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
      return records > 0 ? msgs : undefined;
    }
    if (rec.messages !== undefined && rec.messages !== null && !Array.isArray(rec.messages)) break;
    const messages = rec.messages === undefined || rec.messages === null ? [] : (rec.messages as unknown[]);
    const type = rec.type;
    if (type === 'replace') {
      msgs = [...messages];
    } else if (type === 'append') {
      const cur = msgs ?? [];
      const index = typeof rec.message_index === 'number' ? rec.message_index : 0;
      if (index !== cur.length) break;
      msgs = [...cur, ...messages];
    } else {
      break;
    }
    records++;
  }
  return records > 0 ? msgs : undefined;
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
  if (replayed !== undefined) {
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
    // A session that ran in the checkout or a folder inside it (as for the other agents): a sub-folder is still ours.
    if (requireMatch && !roots.some((r) => samePath(cwd, r, process.platform) || within(cwd, r))) continue;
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
  // The state root: REASONIX_STATE_HOME, else [storage] state in the home's config.toml, else the home.
  const state = await reasonixStateRootFor(env);
  // Each alias's project folder (the real path and the /private spelling can differ on macOS).
  for (const r of roots) add(await listDir(projectSessionDirAt(state, r, process.platform), r, roots, false));
  // The global folder, and older workspace-slug sub-folders: only sessions naming this checkout.
  const global = sessionDirAt(state, process.platform);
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
 * <slug>/sessions`, or an older sub-folder of the sessions folder). Without a `.meta`, the transcript's own
 * `<workspace>` text names the folder; a project transcript with neither falls back to its slug folder's name.
 */
export async function reasonixSessionFile(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id?: string; cwd?: string } | undefined> {
  const abs = path.resolve(file);
  if (!isReasonixTranscriptName(path.basename(abs)) || path.basename(abs).startsWith('subagent-')) return undefined;
  const state = path.resolve(await reasonixStateRootFor(env));
  const global = path.join(state, 'sessions');
  const projects = path.join(state, 'projects');
  const dir = path.dirname(abs);
  const inGlobal = dir === global || dir.startsWith(global + path.sep);
  const inProject = dir.startsWith(projects + path.sep) && path.basename(dir) === 'sessions' && dir.split(path.sep).length === projects.split(path.sep).length + 2;
  if (!inGlobal && !inProject) return undefined;
  const meta = await readMeta(abs);
  let cwd = meta?.workspaceRoot ?? reasonixWorkspaceInText(await headText(abs));
  if (!cwd && inProject) cwd = workspaceFromSlug(path.basename(path.dirname(dir)), process.platform);
  return { ...(meta?.id ? { id: meta.id } : {}), ...(cwd ? { cwd } : {}) };
}

/** The best reading of a workspace slug (`WorkspaceSlug` is lossy: a hyphen in a folder name reads as a separator). */
function workspaceFromSlug(slug: string, platform: NodeJS.Platform): string | undefined {
  if (platform === 'win32') {
    const m = /^([a-z])--(.*)$/.exec(slug);
    return m ? `${m[1]!.toUpperCase()}:\\${m[2]!.split('-').join('\\')}` : undefined;
  }
  return slug.startsWith('-') ? slug.split('-').join('/') : undefined;
}
