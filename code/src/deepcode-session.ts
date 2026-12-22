import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { CommandRun, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * Deep Code CLI sessions (lessweb's terminal coding agent, `deepcode`, tuned for DeepSeek models) for a handoff brief,
 * read from the JSONL message log Deep Code CLI writes for each session.
 *
 * Written for Baton from Deep Code CLI's public source, github.com/lessweb/deepcode-cli at tag `v0.7.2` (commit
 * 09e1e49, 2026-12-18): `docs/session-persistence_en.md`, `docs/mcp_en.md`, `docs/agents-md_en.md`,
 * `packages/core/src/session.ts` (`SessionMessage`, `SessionsIndex`, `getProjectCode`, `buildUserMessage`,
 * `buildAssistantMessage`, `buildToolMessage`, `initializeSession`, `loadAgentInstructions`),
 * `packages/core/src/settings.ts` (`getUserSettingsPath`, `McpServerConfig`, `mergeMcpServers`),
 * `packages/core/src/prompt.ts` (the tool schemas), `packages/core/src/tools/executor.ts` and the handlers `bash`,
 * `read`, `write`, `edit`, `update-plan`, `ask-user-question`, `packages/core/src/common/permissions.ts` (refused
 * calls), `packages/core/src/common/shell-utils.ts` (`buildShellEnv`), `packages/core/src/mcp/` (spawn, no cwd) and
 * `packages/cli/src/ui/` (`core/ask-user-question.ts`, `components/MessageView/utils.ts`, `views/App.tsx`). Deep Code
 * CLI was not installed or run and no session was captured; the fixtures in the tests are written from the shapes
 * below.
 *
 * - Where: `~/.deepcode/projects/<project-code>/<session id>.jsonl`, beside `sessions-index.json` (`{ version: 1,
 *   entries: [...], originalPath }`; `originalPath` is the folder `deepcode` started in, its project root) and the
 *   internal `file-history/.git` checkpoint repository. `<project-code>` is the project root with every `/` and `\`
 *   turned into `-` and `:` removed when that is at most 64 characters; a longer root gives the sanitized base name
 *   cut to 47 characters, `-`, and the first 16 hex digits of the SHA-256 of the resolved path (lower-cased on
 *   Windows). `$BATON_DEEPCODE_DIR` (Baton's own setting, for tests and unusual installs) replaces `~/.deepcode`.
 *   Deep Code CLI has no environment variable of its own for this folder.
 * - A message (one JSON object per line): `{ id, sessionId, role, content, contentParams, messageParams, compacted,
 *   visible, createTime, updateTime, meta? }`, `role` one of `system`, `user`, `assistant`, `tool`. Malformed lines
 *   are skipped. A person's prompt is a `role: "user"` message that is visible and not `meta.isSummary`,
 *   `meta.isToolFollowUp` or `meta.isAnswers` (the answers to an `AskUserQuestion`, sent as a user message with
 *   `meta.isAnswers: true`; the compaction summary is an invisible system message with `meta.isSummary`).
 * - The agent's tool calls are `role: "assistant"` messages with `messageParams.tool_calls` (OpenAI's shape:
 *   `[{ id, type: "function", function: { name, arguments (a JSON string) } }]`; `meta.asThinking` is set on those
 *   messages, and `messageParams.reasoning_content` is reasoning: never read). A call's result is the next
 *   `role: "tool"` message with `messageParams.tool_call_id`; its `content` is the JSON text
 *   `{ ok, name, output?, error?, metadata?, awaitUserResponse? }` (`ToolExecutor.formatToolResult`).
 * - Tools: `bash { command, description, sideEffects, run_in_background? }` (`Bash` is aliased to `bash`): the result
 *   is `ok: true` only when it exited 0 without a timeout or signal; otherwise `error` is "Command failed with exit
 *   code N.", "Command timed out." or "Command terminated by signal X.", and `metadata` holds `exitCode` (null on a
 *   timeout or signal), `signal`, `timedOut`. A call the person refused is `{ ok: false, error: "User denied the
 *   required permission for this tool call. ..." }` (or "... The user has not authorized this tool call yet. ..."),
 *   and bad arguments are `{ ok: false, error: "InputParseError: ..." }` or `Missing required "command" string.`:
 *   neither ran. A background run (`run_in_background: true`) answers at once with `metadata.runInBackground: true`
 *   and `metadata.backgroundTaskId`; when it ends Deep Code CLI appends a visible system message `Background command
 *   "<command>" completed with exit code N after <duration>. Output: <path>` or `... failed with exit code N ...` /
 *   `... failed with signal X ...` / `... failed with Command timed out. ...`; a run nobody saw end stays
 *   "outcome not recorded by Deep Code CLI", as does a call with no result.
 * - `read { file_path, offset?, limit? }` returns `metadata.snippet { id, filePath, ... }`; `write { file_path,
 *   content }` returns `metadata.type` "create" or "update", `metadata.file_path` and a snippet; `edit { snippet_id,
 *   file_path?, old_string, new_string, replace_all? }` names its file in the snippet a previous read or write
 *   registered (or the `file_path` guard) and returns `metadata.file_path`; a failed edit is `ok: false` and changed
 *   nothing. `UpdatePlan { plan, explanation? }` takes the complete markdown task list (`- [ ]`, `- [>]` in
 *   progress, `- [x]` done; `metadata.plan`); `AskUserQuestion { questions: [{ question, options }] }` returns
 *   `awaitUserResponse: true` with `metadata.kind: "ask_user_question"` and is answered by a later user message
 *   with `meta.isAnswers: true` (dismissing it interrupts the session and adds no message). `skill`, `WebSearch`,
 *   `ReadImage`, `UnderstandImage` and MCP tools (`mcp__<server>__<tool>`) are counted as tool calls, not touches.
 *
 * What the log does not have: the outcome of a call whose result never came, of a background run nobody saw end, or
 * of a refused or invalid call (never ran). Outputs, file contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function time(v: unknown): number | undefined {
  if (typeof v !== 'string' || v === '') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

const EDIT = new Set(['write', 'edit']);
const RUN = 'bash';
const PLAN = 'UpdatePlan';
const ASK = 'AskUserQuestion';
const ALIASES: Record<string, string> = { Bash: 'bash', Read: 'read', Write: 'write', Edit: 'edit' };
const ROLES = new Set(['system', 'user', 'assistant', 'tool']);

/** A Deep Code CLI markdown plan as Baton's steps: `- [x]` done, `- [>]` in progress, `- [ ]` to do. */
export function deepCodePlan(text: string): PlanStep[] {
  const out: PlanStep[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^[ \t]*- \[([xX> ])\](?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!m) continue;
    const step = (m[2] ?? '').trim();
    if (!step) continue;
    const mark = m[1]!;
    const status: StepStatus = mark === 'x' || mark === 'X' ? 'completed' : mark === '>' ? 'in_progress' : 'pending';
    out.push({ step, status });
  }
  return out;
}

interface Call {
  name: string;
  args: Record<string, unknown>;
  at?: number;
  seq: number;
  /** The parsed tool result `{ ok, name, output?, error?, metadata?, awaitUserResponse? }`. */
  result?: Record<string, unknown>;
}

interface BackgroundRun {
  run: CommandRun;
  /** The background completion message has settled it. */
  done: boolean;
}

/**
 * A Deep Code CLI session, one JSONL message at a time: {@link line} for each line of its `<session id>.jsonl`, then
 * {@link finish}.
 */
export class DeepCodeSession {
  readonly rec = emptyRecord('deepcode');
  private readonly calls: Call[] = [];
  private readonly pending = new Map<string, Call>();
  /** Snippet ids registered by read / write results: `metadata.snippet.id -> filePath`. */
  private readonly snippets = new Map<string, string>();
  /** Background runs by command, in order (the completion message names the command, not the task id). */
  private readonly background = new Map<string, BackgroundRun[]>();
  /** How background commands ended, from the visible system messages Deep Code CLI appends (in order). */
  private readonly ends: { command: string; failed: boolean; exit?: number }[] = [];
  private asks: { call: Call; questions: string[] }[] = [];
  private lastAssistantText = '';
  private seq = 0;

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  /** One JSONL line; false when it is not a Deep Code CLI message. */
  line(text: string): boolean {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return false;
    }
    const m = obj(raw);
    const role = str(m.role);
    if (!role || !ROLES.has(role) || typeof m.sessionId !== 'string') return false;
    const at = time(m.createTime) ?? time(m.updateTime);
    span(this.rec, at);
    const meta = obj(m.meta);
    const params = obj(m.messageParams);
    switch (role) {
      case 'system':
        // Deep Code CLI appends visible system messages for background commands that ended.
        if (m.visible === true && typeof m.content === 'string') this.backgroundEnded(m.content);
        return true;
      case 'user': {
        if (meta.isAnswers === true) {
          // The person answered (or dismissed) the agent's question.
          this.asks = [];
          return true;
        }
        if (m.visible === false || meta.isSummary === true || meta.isToolFollowUp === true) return true;
        const content = typeof m.content === 'string' ? m.content : '';
        const words = promptText(content);
        if (words === undefined) return true;
        this.rec.prompts.push(words);
        this.asks = [];
        return true;
      }
      case 'assistant': {
        const content = typeof m.content === 'string' ? m.content : '';
        if (m.visible !== false && content.trim() !== '') this.lastAssistantText = content;
        for (const rawCall of arr(params.tool_calls)) {
          const c = obj(rawCall);
          const fn = obj(c.function);
          const rawName = str(fn.name);
          if (!rawName) continue;
          const name = ALIASES[rawName] ?? rawName;
          let args: Record<string, unknown> = {};
          if (typeof fn.arguments === 'string' && fn.arguments.trim() !== '') {
            try {
              args = obj(JSON.parse(fn.arguments));
            } catch {
              // Arguments Deep Code CLI could not parse either: the call fails, as recorded in its result.
            }
          }
          const call: Call = { name, args, seq: this.seq++, ...(at !== undefined ? { at } : {}) };
          this.calls.push(call);
          const id = str(c.id);
          if (id) this.pending.set(id, call);
          // The agent went on: whatever it asked before was answered (or set aside).
          if (name !== ASK) this.asks = [];
          else {
            const qs = arr(args.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
            if (qs.length) this.asks.push({ call, questions: qs });
          }
        }
        return true;
      }
      case 'tool': {
        const id = str(params.tool_call_id);
        const call = id ? this.pending.get(id) : undefined;
        if (!call || !id) return true;
        this.pending.delete(id);
        if (typeof m.content === 'string' && m.content.trim() !== '') {
          try {
            call.result = obj(JSON.parse(m.content));
          } catch {
            // Not the JSON tool result Deep Code CLI writes: the call's outcome is not known.
          }
        }
        return true;
      }
      default:
        return true;
    }
  }

  private backgroundEnded(content: string): void {
    const m = /^Background command "([\s\S]*)" (completed|failed) with (?:exit code (-?\d+)|signal (\S+)|.+?) after /.exec(content);
    if (!m) return;
    const failed = m[2] === 'failed';
    const exit = m[3] !== undefined ? Number(m[3]) : undefined;
    this.ends.push({ command: m[1]!, failed, ...(failed && exit !== undefined ? { exit } : {}) });
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const base = rec.cwd ?? '.';
    const resolve = (p: string): string => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(2)) : path.resolve(base, p));
    for (const call of this.calls) {
      rec.toolCalls++;
      span(rec, call.at);
      const result = call.result;
      const ok = result?.ok === true;
      const meta = obj(result?.metadata);
      if ((call.name === 'read' || call.name === 'write') && ok) {
        const snippet = obj(meta.snippet);
        const id = str(snippet.id);
        const filePath = str(snippet.filePath);
        if (id && filePath) this.snippets.set(id, resolve(filePath));
      }
      if (EDIT.has(call.name)) {
        // Refused, failed, or no result (the session ended first): nothing is known to be written.
        if (!ok) continue;
        const snippetId = str(call.args.snippet_id);
        const rawPath =
          call.name === 'edit'
            ? str(meta.file_path) ?? str(call.args.file_path) ?? (snippetId ? this.snippets.get(snippetId) : undefined)
            : str(meta.file_path) ?? str(call.args.file_path);
        if (!rawPath) continue;
        const file = resolve(rawPath);
        const had = rec.files.get(file);
        const created = call.name === 'write' && meta.type === 'create';
        rec.files.set(file, had === 'created' || (had === undefined && created) ? 'created' : 'edited');
      } else if (call.name === RUN) {
        const command = str(call.args.command);
        if (!command) continue;
        if (call.args.run_in_background === true) {
          // Refused or invalid: never started.
          if (!ok) continue;
          const run: CommandRun = { command, failed: false, unrecorded: true };
          rec.commands.push(run);
          const entry: BackgroundRun = { run, done: false };
          const list = this.background.get(command);
          if (list) list.push(entry);
          else this.background.set(command, [entry]);
          continue;
        }
        const run = runEnd(command, call);
        if (run) rec.commands.push(run);
      } else if (call.name === PLAN && ok) {
        const planText = str(meta.plan) ?? str(call.args.plan);
        if (planText) {
          const steps = deepCodePlan(planText);
          if (steps.length > 0) {
            rec.plan = steps;
            rec.planTool = PLAN;
          }
        }
      }
    }
    // Background runs told how they ended by a later completion message (in the order they came).
    for (const end of this.ends) {
      const entry = this.background.get(end.command)?.find((e) => !e.done);
      if (!entry) continue;
      entry.done = true;
      delete entry.run.unrecorded;
      entry.run.failed = end.failed;
      if (end.failed && end.exit !== undefined && end.exit !== 0) entry.run.exit = end.exit;
    }
    addCommandFiles(rec);
    const open = this.asks.filter((a) => a.call.result?.ok === true && a.call.result.awaitUserResponse === true).flatMap((a) => a.questions);
    rec.questions = [...open, ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

/** How a `bash` call ended (see the top of this file); undefined when it never ran. */
function runEnd(command: string, call: Call): CommandRun | undefined {
  const result = call.result;
  // No result: the session ended while it ran.
  if (!result) return { command, failed: false, unrecorded: true };
  if (result.ok === true) return { command, failed: false };
  const error = typeof result.error === 'string' ? result.error : '';
  // Refused by the person, not authorized yet, or bad arguments: it never ran.
  if (/^User denied the required permission\b/.test(error)) return undefined;
  if (/^The user has not authorized this tool call yet\b/.test(error)) return undefined;
  if (/^InputParseError\b/.test(error) || /^Missing required "command"/.test(error) || /^Unknown tool:/.test(error)) return undefined;
  const meta = obj(result.metadata);
  const code = /^Command failed with exit code (-?\d+)\./.exec(error);
  if (code) return { command, failed: true, exit: Number(code[1]) };
  if (typeof meta.exitCode === 'number' && Number.isFinite(meta.exitCode) && meta.exitCode !== 0) return { command, failed: true, exit: meta.exitCode };
  // Timed out, terminated by a signal, or the shell could not be started: failed, no exit code.
  return { command, failed: true };
}

/** Parse a whole Deep Code CLI `<session id>.jsonl` held in memory. */
export function parseDeepCodeSession(text: string, cwd?: string): SessionRecord {
  const parser = new DeepCodeSession(cwd);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

/** The folder name Deep Code CLI gives a project root (`getProjectCode`). */
export function deepCodeProjectCode(root: string, platform: NodeJS.Platform = process.platform): string {
  const legacy = root.replace(/[\\/]/g, '-').replace(/:/g, '');
  if (legacy.length <= 64) return legacy;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const resolved = p.resolve(root);
  const input = platform === 'win32' ? resolved.toLowerCase() : resolved;
  const hash = createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 16);
  const basename = p.basename(resolved);
  const sanitized = basename
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  const prefix = sanitized.slice(0, 64 - 16 - 1).replace(/[-.]+$/g, '') || 'project';
  return `${prefix}-${hash}`;
}

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * Deep Code CLI's folder (`~/.deepcode`, where `settings.json` and `projects/` live). Deep Code CLI itself has no
 * override: `$BATON_DEEPCODE_DIR` (Baton's own, for tests and unusual installs) replaces it; an environment that names
 * no home folder of its own takes this process's, so a test never reaches the real `~/.deepcode`.
 */
export function deepCodeDir(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const ours = env.BATON_DEEPCODE_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_DEEPCODE_DIR);
  if (ours) return ours;
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(homeOf(env, platform), '.deepcode');
}

/** `sessions-index.json` of a project folder: `originalPath` names the folder `deepcode` started in. */
async function readIndex(folder: string): Promise<{ originalPath?: string } | undefined> {
  try {
    const data = obj(JSON.parse(await fs.readFile(path.join(folder, 'sessions-index.json'), 'utf8')));
    const originalPath = str(data.originalPath);
    return originalPath ? { originalPath } : {};
  } catch {
    return undefined;
  }
}

/** The first non-empty line of a file (in its first 64 KB). */
async function firstLine(file: string): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
    if (bytesRead === buffer.length) lines.pop();
    return lines.find((l) => l.trim() !== '');
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

function looksLikeMessage(line: string): boolean {
  try {
    const m = obj(JSON.parse(line));
    return typeof m.role === 'string' && ROLES.has(m.role) && typeof m.sessionId === 'string' && typeof m.id === 'string' && typeof m.createTime === 'string';
  } catch {
    return false;
  }
}

/** A `<session id>.jsonl` named on the command line, when it is a Deep Code CLI session: its id and project folder. */
export async function deepCodeSessionFile(file: string): Promise<{ id: string; cwd?: string } | undefined> {
  const line = await firstLine(file);
  if (!line || !looksLikeMessage(line)) return undefined;
  const id = path.basename(file).replace(/\.jsonl$/i, '');
  const index = await readIndex(path.dirname(file));
  return { id, ...(index?.originalPath ? { cwd: index.originalPath } : {}) };
}

/**
 * The Deep Code CLI sessions that ran in `root` or a folder inside it, newest first: the project folders named by the
 * checkout's project code (as given and its real path) and the folders whose `sessions-index.json` names a folder
 * inside the checkout. A `.jsonl` that is not a Deep Code CLI message log is left out.
 */
export async function findDeepCodeSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const dir = deepCodeDir(env);
  const projects = path.join(dir, 'projects');
  const candidates = new Map<string, string>();
  for (const r of roots) candidates.set(deepCodeProjectCode(r), r);
  for (const name of await fs.readdir(projects).catch(() => [] as string[])) {
    const folder = path.join(projects, name);
    const index = await readIndex(folder);
    if (index?.originalPath && roots.some((r) => within(path.resolve(index.originalPath!), r))) candidates.set(name, index.originalPath);
  }
  const found = new Map<string, SessionFile>();
  for (const [code, cwd] of candidates) {
    const folder = path.join(projects, code);
    const index = await readIndex(folder);
    // A code can collide between two roots (every `/` becomes `-`): the index's folder decides when it is there.
    if (index?.originalPath && !roots.some((r) => within(path.resolve(index.originalPath!), r))) continue;
    const projectCwd = index?.originalPath ?? cwd;
    for (const entry of await fs.readdir(folder).catch(() => [] as string[])) {
      if (!entry.endsWith('.jsonl')) continue;
      const file = path.join(folder, entry);
      if (found.has(file)) continue;
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      const own = await deepCodeSessionFile(file);
      if (!own) continue;
      found.set(file, { agent: 'deepcode', id: own.id, file, modified: stat.mtimeMs, cwd: own.cwd ?? projectCwd });
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified);
}

// ---------------------------------------------------------------------------------------------
// Reading one session

async function eachLine(file: string, each: (line: string) => void): Promise<void> {
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) each(line);
}

/** Read a Deep Code CLI session: its `<session id>.jsonl`, one message per line. */
export async function readDeepCodeSession(session: SessionFile): Promise<SessionRecord> {
  const parser = new DeepCodeSession(session.cwd);
  await eachLine(session.file, (line) => void parser.line(line));
  const rec = parser.finish();
  rec.id ||= session.id;
  return rec;
}
