import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { inflateRawSync } from 'node:zlib';
import { blankJsonComments } from './connect.js';
import { addCommandFiles, emptyRecord, folderAliases, geminiProjectHash, GeminiSession, geminiShellEnd, promptText, questionsIn, span, stepStatus, within } from './session.js';
import type { CommandRun, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Qwen Code sessions (QwenLM's open-source coding agent, a fork of Gemini CLI) for a handoff brief, read from the
 * session files Qwen Code writes.
 *
 * Written for Baton from Qwen Code's public source, github.com/QwenLM/qwen-code at tag `v0.30.9` (commit 07cb75e,
 * 20 Dec 2026): `packages/core/src/services/chatRecordingService.ts` (the records), `config/storage.ts` and
 * `utils/paths.ts` (where), `tools/` (`tool-names.ts`, `edit.ts`, `write-file.ts`, `shell.ts`, `todoWrite.ts`,
 * `askUserQuestion.ts`), `utils/tool-result-display-envelope.ts` and `agents/agent-transcript.ts`. Qwen Code was not
 * installed or run and no session was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where (since v0.4.0): `<runtime>/projects/<project>/chats/<session id>.jsonl`, and a background sub-agent's
 *   `<runtime>/projects/<project>/subagents/<session id>/agent-<id>.jsonl` (the same records, `isSidechain: true`),
 *   read with its parent. `<runtime>` is `$QWEN_RUNTIME_DIR`, else the `advanced.runtimeOutputDir` setting (the
 *   project's `.qwen/settings.json` over the user's), else Qwen Code's global folder: `$QWEN_HOME` (a leading `~` is
 *   the home folder, a relative path is taken from the current folder), else `~/.qwen`. `<project>` is the project
 *   folder with every character that is not a letter or digit turned into `-` (lower-cased first on Windows), as
 *   Claude Code names its folders; the name is lossy, so a file whose records name another folder (`cwd`) is not
 *   taken. `$BATON_QWEN_DIR` (Baton's own setting, for tests and unusual installs) replaces all of these.
 * - Before v0.4.0 Qwen Code wrote Gemini CLI's older format: one JSON object per session,
 *   `<global>/tmp/<SHA-256 of the folder>/chats/session-<time>-<id>.json`, model messages typed `qwen`. Those are
 *   read by Gemini CLI's reader ({@link GeminiSession} with the agent `qwen`).
 * - A record (`ChatRecord`): `{ uuid, parentUuid, sessionId, timestamp, type, cwd, version, subtype?, provenance?,
 *   message?, toolCallResult?, systemPayload?, isSidechain?, forkedFrom? }`, `message` Gemini-style `{ role, parts }`.
 *   `user` is a prompt (the words as typed in `systemPayload.displayText`); with a `subtype` (notification, cron, an
 *   agent's message, the goal runtime) or `provenance: "mod_prompt"` it is not the person, except
 *   `mid_turn_user_message` (typed while tools ran). `assistant` holds `functionCall { id, name, args }` parts and
 *   the model's words. `tool_result` holds the `functionResponse` sent to the model (`response.output`, or
 *   `response.error` when the tool failed) and `toolCallResult { callId, status: success | error | cancelled,
 *   resultDisplay }`; a display over 8 KB may be stored as `{ $qwenDisplayEnvelope: 1, enc: "deflate", data }` (raw
 *   DEFLATE of its JSON, base64). Records copied by `/branch` carry `forkedFrom` and ran in the other session: not
 *   read. `/rewind` and compression change what the model sees next, not what already ran: every call is read.
 * - Tools: `edit { file_path, old_string, new_string }` (`replace` in older releases) and `write_file { file_path,
 *   content }`; a new file says so in its result ("Successfully created and wrote to new file:", "Created new
 *   file:"). `run_shell_command { command, is_background, directory? }`, whose display is `{ type: "shell_result",
 *   exitCode, signal, error, outcome: completed | failed | cancelled | timed_out }` (Qwen Code's own verdict:
 *   `grep` finding nothing is `completed`); a sub-agent's result has no display, and its text ends with `Exit Code:
 *   N` (read as Gemini CLI's). `todo_write { todos: [{ id, content, status }] }` (the whole list each time) is the
 *   plan; `ask_user_question { questions: [{ question, header, options }] }` is answered when its result says "User
 *   has provided the following answers".
 *
 * What the record does not have: the exit code of a run whose display and text state none, the outcome of a
 * background run or of a call whose result never came, and calls made inside the `exec` tool (code mode), which
 * are recorded with their result only: only their edits (the display names the file) are kept. Outputs, file
 * contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function time(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

const EDIT = new Set(['edit', 'write_file', 'replace']);
const RUN = 'run_shell_command';
const PLAN = 'todo_write';
const ASK = 'ask_user_question';

/** Only the end of a result's text is needed (a command's closing lines). */
const tail = (text: string): string => (text.length <= 4_000 ? text : text.slice(-4_000));

/**
 * A `resultDisplay` as Qwen Code reads it back: an envelope (`$qwenDisplayEnvelope`, raw DEFLATE of the display's
 * JSON, base64) is opened; anything else is returned as it is. A broken envelope is no display (as for Qwen Code).
 */
export function qwenDisplay(value: unknown): unknown {
  const v = obj(value);
  if (v.$qwenDisplayEnvelope === undefined) return value;
  if (v.enc !== 'deflate' || typeof v.data !== 'string' || v.data.length > 6 * 1024 * 1024) return undefined;
  try {
    return JSON.parse(inflateRawSync(Buffer.from(v.data, 'base64'), { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** The text a tool result sent to the model: each part's `functionResponse.response.output` / `.error`, or `text`. */
function resultText(parts: unknown[]): string {
  const out: string[] = [];
  for (const part of parts) {
    const p = obj(part);
    if (typeof p.text === 'string') out.push(p.text);
    const response = obj(obj(p.functionResponse).response);
    if (typeof response.output === 'string') out.push(response.output);
    if (typeof response.error === 'string') out.push(response.error);
  }
  return out.join('\n');
}

interface Call {
  name: string;
  args: Record<string, unknown>;
  /** A sub-agent's call: its edits and commands count, its plan and questions are its own. */
  sub: boolean;
  /** When the call was made (or, with no call record, its result came). */
  at?: number;
  /** Order of appearance, to keep calls with no time in place. */
  seq: number;
  hasResult?: boolean;
  status?: string;
  text?: string;
  display?: unknown;
}

/**
 * A Qwen Code session, one record at a time: {@link line} for each line of the session file (then, with
 * {@link subagent}, each line of its sub-agents' files), then {@link finish}.
 */
export class QwenSession {
  readonly rec = emptyRecord('qwen');
  private readonly calls = new Map<string, Call>();
  private sub = false;
  private file = 0;
  private seq = 0;
  private asks: { id: string; questions: string[] }[] = [];
  private lastAssistantText = '';

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  /** The lines that follow are a sub-agent's file. */
  subagent(): void {
    this.sub = true;
    this.file++;
  }

  /** One JSONL line; false when it is not a JSON object. */
  line(text: string): boolean {
    let r: unknown;
    try {
      r = JSON.parse(text);
    } catch {
      return false;
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
    this.record(r as Record<string, unknown>);
    return true;
  }

  record(r: Record<string, unknown>): void {
    // Copied by /branch from the session it came from: it ran there.
    if (r.forkedFrom && typeof r.forkedFrom === 'object') return;
    if (!this.sub) {
      if (!this.rec.id && typeof r.sessionId === 'string') this.rec.id = r.sessionId;
      if (this.rec.cwd === undefined && str(r.cwd)) this.rec.cwd = str(r.cwd);
    }
    const at = time(r.timestamp);
    const parts = arr(obj(r.message).parts);
    if (r.type === 'user') return this.prompt(r, parts, at);
    if (r.type === 'assistant') {
      span(this.rec, at);
      const said = parts.map((p) => (typeof obj(p).text === 'string' && obj(p).thought !== true ? (obj(p).text as string) : '')).join('');
      let called = false;
      for (const part of parts) {
        const fc = obj(obj(part).functionCall);
        const name = str(fc.name);
        if (!name) continue;
        called = true;
        const id = `${this.file}:${str(fc.id) ?? `#${this.seq}`}`;
        if (this.calls.has(id)) continue;
        const call: Call = { name, args: obj(fc.args), sub: this.sub, seq: this.seq++, ...(at !== undefined ? { at } : {}) };
        this.calls.set(id, call);
        if (this.sub) continue;
        // The agent went on: whatever it asked before was answered (or set aside).
        if (name !== ASK) this.asks = [];
        else {
          const qs = arr(call.args.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
          if (qs.length) this.asks.push({ id, questions: qs });
        }
      }
      if (!this.sub && (said.trim() || called)) this.lastAssistantText = said;
      return;
    }
    if (r.type === 'tool_result') {
      span(this.rec, at);
      const tcr = obj(r.toolCallResult);
      const responses = parts.map((p) => obj(obj(p).functionResponse)).filter((fr) => Object.keys(fr).length > 0);
      const raw = str(tcr.callId) ?? str(responses[0]?.id);
      if (!raw) return;
      const id = `${this.file}:${raw}`;
      let call = this.calls.get(id);
      if (!call) {
        // A call made inside `exec` (code mode) is recorded with its result only.
        call = { name: str(responses[0]?.name) ?? '', args: {}, sub: this.sub, seq: this.seq++, ...(at !== undefined ? { at } : {}) };
        this.calls.set(id, call);
      }
      if (call.hasResult) return;
      call.hasResult = true;
      const errored = responses.some((fr) => obj(fr.response).error !== undefined);
      call.status = str(tcr.status) ?? (errored ? 'error' : 'success');
      const text = resultText(parts);
      if (text) call.text = tail(text);
      call.display = qwenDisplay(tcr.resultDisplay);
    }
  }

  private prompt(r: Record<string, unknown>, parts: unknown[], at: number | undefined): void {
    // A sub-agent's task, a notification, a cron prompt, an agent's message, a Mod's prompt: not the person typing.
    if (this.sub || r.isSidechain === true) return;
    if (r.subtype !== undefined && r.subtype !== 'mid_turn_user_message') return;
    if (r.provenance !== undefined && r.provenance !== 'real_user') return;
    const shown = str(obj(r.systemPayload).displayText);
    const words = (shown ?? parts.map((p) => (typeof obj(p).text === 'string' ? (obj(p).text as string) : '')).join('')).trim();
    if (words === '') return;
    span(this.rec, at);
    // A slash command or `?` help is the person driving Qwen Code, not a prompt.
    if (/^[/?]/.test(words)) return;
    const text = promptText(words);
    if (text === undefined) return;
    this.rec.prompts.push(text);
    this.asks = [];
    this.lastAssistantText = '';
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const base = rec.cwd ?? '.';
    // Sub-agents ran while their parent waited: in time order with the parent's calls.
    const calls = [...this.calls.values()].sort((a, b) => (a.at !== undefined && b.at !== undefined && a.at !== b.at ? a.at - b.at : a.seq - b.seq));
    for (const call of calls) {
      rec.toolCalls++;
      span(rec, call.at);
      if (EDIT.has(call.name)) {
        // Refused, failed or cancelled: nothing was written. No result: the session ended first.
        if (call.status !== 'success') continue;
        const p = str(call.args.file_path) ?? str(call.args.path) ?? str(obj(call.display).filePath);
        if (!p) continue;
        const created = /\b(?:Successfully created and wrote to new file|Created new file):/.test(call.text ?? '');
        const file = path.resolve(base, p);
        const had = rec.files.get(file);
        rec.files.set(file, had === 'created' || (had === undefined && created) ? 'created' : 'edited');
      } else if (call.name === RUN) {
        const command = str(call.args.command);
        if (!command) continue;
        const run = runEnd(command, call);
        if (run) rec.commands.push(run);
      } else if (call.name === PLAN && !call.sub && call.status !== 'error' && call.status !== 'cancelled') {
        let todos = arr(call.args.todos);
        // Edited by the person in an editor before it ran: their list is the one.
        if (call.args.modified_by_user === true && typeof call.args.modified_content === 'string') {
          try {
            todos = arr(obj(JSON.parse(call.args.modified_content)).todos);
          } catch {
            // not JSON: the model's list stands
          }
        }
        rec.plan = todos.flatMap((t): PlanStep[] => {
          const step = str(obj(t).content);
          return step ? [{ step, status: stepStatus(obj(t).status) }] : [];
        });
        rec.planTool = PLAN;
      }
    }
    addCommandFiles(rec);
    const answered = (id: string): boolean => /^User has provided the following answers/.test((this.calls.get(id)?.text ?? '').trim());
    rec.questions = [...this.asks.filter((a) => !answered(a.id)).flatMap((a) => a.questions), ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

/** How a `run_shell_command` ended (see the top of this file); undefined when it never ran. */
function runEnd(command: string, call: Call): CommandRun | undefined {
  const unrecorded: CommandRun = { command, failed: false, unrecorded: true };
  if (call.args.is_background === true || call.args.is_background === 'true') return unrecorded;
  if (!call.hasResult) return unrecorded;
  const d = obj(call.display);
  if (d.type === 'shell_result') {
    const code = typeof d.exitCode === 'number' ? d.exitCode : undefined;
    if (d.outcome === 'timed_out') return { command, failed: true };
    // Stopped by the person while it ran: how far it got is not known.
    if (d.outcome === 'cancelled') return unrecorded;
    if (d.outcome === 'completed') return { command, failed: false };
    if (d.outcome === 'failed') return { command, failed: true, ...(code !== undefined && code !== 0 ? { exit: code } : {}) };
    if (code !== undefined) return { command, failed: code !== 0, ...(code !== 0 ? { exit: code } : {}) };
    if (typeof d.signal === 'number' || (typeof d.signal === 'string' && d.signal !== '')) return { command, failed: true };
    // It could not start (a spawn error): it never ran.
    if (str(d.error)) return undefined;
    return unrecorded;
  }
  const text = (call.text ?? '').trim();
  if (/^Command timed out after\b/.test(text)) return { command, failed: true };
  if (/^Command was cancelled by user before it could start\b/.test(text)) return undefined;
  if (/^Command was cancelled by user\b/.test(text)) return unrecorded;
  // Declined by the person (or the session's policy) before it ran.
  if (call.status === 'cancelled') return undefined;
  const end = text ? geminiShellEnd(text) : undefined;
  if (end && end.exit !== undefined) return { command, failed: end.exit !== 0, ...(end.exit !== 0 ? { exit: end.exit } : {}) };
  if (end?.failed) return { command, failed: true };
  // A tool error with no shell output: refused, invalid, could not start.
  if (call.status === 'error') return undefined;
  return unrecorded;
}

/** Parse a whole Qwen Code session held in memory: a `.jsonl` log, or (before v0.4.0) one Gemini-format JSON object. */
export function parseQwenSession(text: string, cwd?: string): SessionRecord {
  if (/^\s*\{\s*"sessionId"/.test(text) && /"projectHash"\s*:/.test(text.slice(0, 64 * 1024))) {
    const old = new GeminiSession(cwd, 'qwen');
    try {
      old.record(obj(JSON.parse(text)));
    } catch {
      // not a session file
    }
    return old.finish();
  }
  const parser = new QwenSession(cwd);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

/** Qwen Code's project folder name (`sanitizeCwd`): each character that is not a letter or digit as `-`, lower-cased first on Windows. */
export function qwenProjectName(dir: string, platform: NodeJS.Platform = process.platform): string {
  return (platform === 'win32' ? dir.toLowerCase() : dir).replace(/[^a-zA-Z0-9]/g, '-');
}

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** A path as Qwen Code's `Storage` takes it: `~` is the home folder, a relative path is taken from `cwd`. */
function qwenPath(value: string, home: string, cwd: string, p: path.PlatformPath): string {
  let out = value;
  if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = p.join(home, ...out.slice(2).split(/[/\\]+/).filter(Boolean));
  return p.isAbsolute(out) ? out : p.resolve(cwd, out);
}

/** Qwen Code's global folder (settings; sessions unless moved): `$QWEN_HOME`, else `~/.qwen`. */
export function qwenHome(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  return env.QWEN_HOME ? qwenPath(env.QWEN_HOME, home, cwd, p) : p.join(home, '.qwen');
}

/** `advanced.runtimeOutputDir` from a settings.json (comments allowed: Qwen Code strips them). */
async function runtimeSetting(file: string): Promise<string | undefined> {
  try {
    const settings = JSON.parse(blankJsonComments((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))) as unknown;
    return str(obj(obj(settings).advanced).runtimeOutputDir);
  } catch {
    return undefined;
  }
}

/**
 * The folders that may hold the Qwen Code sessions of `project`, most likely first: `$BATON_QWEN_DIR` alone when set;
 * else `$QWEN_RUNTIME_DIR`, the `advanced.runtimeOutputDir` setting (the project's `.qwen/settings.json` over the
 * user's) and the global folder ({@link qwenHome}), which also holds what was written before a runtime folder was set.
 */
export async function qwenRuntimeDirs(project: string, env: Env = process.env, platform: NodeJS.Platform = process.platform): Promise<string[]> {
  // An environment that names no home folder of its own (built for a test) takes this process's BATON_QWEN_DIR, so it never reaches the real ~/.qwen.
  const ours = env.BATON_QWEN_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_QWEN_DIR);
  if (ours) return [ours];
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const global = qwenHome(env, platform, project);
  const out: string[] = [];
  if (env.QWEN_RUNTIME_DIR) out.push(qwenPath(env.QWEN_RUNTIME_DIR, home, project, p));
  const setting = (await runtimeSetting(p.join(project, '.qwen', 'settings.json'))) ?? (await runtimeSetting(p.join(global, 'settings.json')));
  if (setting) out.push(qwenPath(setting, home, project, p));
  out.push(global);
  return [...new Set(out)];
}

const SESSION_FILE = /^[0-9a-fA-F-]{32,36}\.jsonl$/;

/** The first `cwd` and `sessionId` a session file names (in its first 64 KB). */
async function headOf(file: string): Promise<{ cwd?: string; id?: string }> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytesRead);
    const field = (name: string): string | undefined => {
      const m = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
      return m ? (JSON.parse(`"${m[1]}"`) as string) : undefined;
    };
    return { cwd: field('cwd'), id: field('sessionId') };
  } catch {
    return {};
  } finally {
    await handle?.close();
  }
}

/**
 * Whether a file is a Qwen Code session: a `.jsonl` log whose first records have Qwen Code's shape (`uuid`,
 * `parentUuid`, `sessionId`, and a `message` with Gemini-style `parts`, a `tool_result` record or a `systemPayload`;
 * Claude Code's transcripts share the keys but hold `message.content`), or an older Gemini-format file with `qwen`
 * messages. With the session id and folder its records name.
 */
export async function qwenSessionFile(file: string): Promise<{ id?: string; cwd?: string; old?: boolean } | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytesRead);
    if (/^\s*\{/.test(text) && /"sessionId"\s*:/.test(text) && /"projectHash"\s*:/.test(text)) {
      if (!/"type"\s*:\s*"qwen"/.test(text)) return null;
      const id = /"sessionId"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
      return { ...(id !== undefined ? { id: JSON.parse(`"${id}"`) as string } : {}), old: true };
    }
    const lines = text.split('\n');
    if (bytesRead === buffer.length) lines.pop();
    let looked = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      if (++looked > 20) break;
      const r = obj(JSON.parse(line));
      if (typeof r.uuid !== 'string' || typeof r.sessionId !== 'string' || !('parentUuid' in r)) return null;
      if (r.type === 'tool_result' || r.systemPayload !== undefined || Array.isArray(obj(r.message).parts)) return { id: r.sessionId, ...(str(r.cwd) ? { cwd: str(r.cwd) } : {}) };
      if (obj(r.message).content !== undefined) return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** The sub-agents' files of a session: `<project>/subagents/<session id>/agent-*.jsonl`. */
async function subagentFiles(projectDir: string, id: string): Promise<string[]> {
  const folder = path.join(projectDir, 'subagents', id);
  const names = await fs.readdir(folder).catch(() => [] as string[]);
  return names.filter((n) => /^agent-.+\.jsonl$/.test(n)).sort().map((n) => path.join(folder, n));
}

/**
 * The Qwen Code sessions that ran in `root` or a folder inside it, newest first: the `.jsonl` sessions (folders named
 * after the root, or after a folder inside it, confirmed by the `cwd` their records name), with their sub-agents'
 * files in `children`, and the older Gemini-format files of the root itself (filed by the hash of its path).
 */
export async function findQwenSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const here = path.resolve(Array.isArray(root) ? root[0]! : root);
  const found = new Map<string, SessionFile>();
  const dirs = new Set<string>();
  for (const r of roots) for (const d of await qwenRuntimeDirs(r, env)) dirs.add(d);
  const names = roots.map((r) => qwenProjectName(r));
  for (const dir of dirs) {
    const projects = path.join(dir, 'projects');
    const folders = (await fs.readdir(projects).catch(() => [] as string[])).filter((f) => names.some((n) => f === n || f.startsWith(`${n}-`)));
    for (const folder of folders) {
      const chats = path.join(projects, folder, 'chats');
      for (const entry of await fs.readdir(chats).catch(() => [] as string[])) {
        if (!SESSION_FILE.test(entry)) continue;
        const file = path.join(chats, entry);
        if (found.has(file)) continue;
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile()) continue;
        // The folder name is lossy (`a/b-c` and `a-b/c`): the folder the records name decides.
        const h = await headOf(file);
        if (!h.cwd || !roots.some((r) => within(path.resolve(h.cwd!), r))) continue;
        const id = entry.slice(0, -'.jsonl'.length);
        const children = await subagentFiles(path.join(projects, folder), id);
        found.set(file, { agent: 'qwen', id, file, modified: stat.mtimeMs, cwd: h.cwd, ...(children.length > 0 ? { children } : {}) });
      }
    }
    // Before v0.4.0: Gemini CLI's older format under tmp/<SHA-256 of the folder>/chats.
    for (const hash of new Set(roots.map(geminiProjectHash))) {
      const chats = path.join(dir, 'tmp', hash, 'chats');
      for (const entry of await fs.readdir(chats).catch(() => [] as string[])) {
        if (!/^session-.+\.json$/.test(entry)) continue;
        const file = path.join(chats, entry);
        if (found.has(file)) continue;
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile()) continue;
        const own = await qwenSessionFile(file);
        if (!own) continue;
        found.set(file, { agent: 'qwen', id: own.id ?? entry.replace(/^session-/, '').replace(/\.json$/, ''), file, modified: stat.mtimeMs, cwd: here });
      }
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

/** Read a Qwen Code session and its sub-agents' files, or an older Gemini-format one. */
export async function readQwenSession(session: SessionFile): Promise<SessionRecord> {
  if (session.file.toLowerCase().endsWith('.json')) {
    const old = new GeminiSession(session.cwd, 'qwen');
    try {
      old.record(obj(JSON.parse(await fs.readFile(session.file, 'utf8'))));
    } catch {
      // not a session file: an empty record
    }
    const rec = old.finish();
    rec.id ||= session.id;
    return rec;
  }
  const parser = new QwenSession(session.cwd);
  await eachLine(session.file, (line) => void parser.line(line));
  const children = session.children ?? (path.basename(path.dirname(session.file)) === 'chats' ? await subagentFiles(path.dirname(path.dirname(session.file)), path.basename(session.file, '.jsonl')) : []);
  for (const child of children) {
    parser.subagent();
    await eachLine(child, (line) => void parser.line(line));
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  return rec;
}
