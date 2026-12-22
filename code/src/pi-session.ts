import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span } from './session.js';
import type { CommandRun, SessionFile, SessionRecord } from './session.js';

/**
 * pi sessions (earendil-works/pi, the coding agent `pi`) for a handoff brief, read from the JSONL session files pi writes.
 *
 * Written for Baton from pi's public source, github.com/earendil-works/pi at tag `v1.11.0` (commit 968e938, 21 Dec 2026):
 * `packages/coding-agent/docs/{sessions,session-format,message-types,configuration,environment-variables}.md`, `src/config.ts`,
 * `src/main.ts`, `src/core/session-manager.ts`, `src/core/settings-manager.ts`, `src/core/resource-loader.ts`,
 * `src/core/agent-session.ts`, `src/core/tools/{bash,edit,write,powershell,path-utils}.ts` and `packages/agent/src/agent-loop.ts`.
 * pi was not installed or run and no session was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: `<agent dir>/sessions/--<encoded cwd>--/<timestamp>_<session id>.jsonl`. The agent dir is `$PI_CODING_AGENT_DIR`
 *   (a leading `~` is the home folder; a relative one is from where pi runs) else `~/.pi/agent`; `$BATON_PI_DIR` (Baton's own
 *   setting, for tests and unusual installs) replaces it. `<encoded cwd>` is the folder's resolved path without its leading
 *   separator and with `/`, `\` and `:` turned into `-` (`getDefaultSessionDirPath`). `--session-dir` on the command line
 *   (not visible here), `$PI_CODING_AGENT_SESSION_DIR` (tilde expanded; a relative path from where pi runs) and the
 *   `sessionDir` setting (the project's `.pi/settings.json` over the agent dir's `settings.json`, read before trust for
 *   this one setting) each name another folder: pi then keeps the session files directly in it, with no encoded sub-folder,
 *   and takes only those whose header `cwd` is the folder looked for (`SessionManager.list`, `sessionCwdMatches`). A
 *   session started with `--no-session` writes no file.
 * - A session file is JSONL. Its first line is the header `{ type: "session", version, id, timestamp (ISO), cwd,
 *   parentSession? }`; version 1 (no `version`) is a linear list, versions 2 and 3 a tree of entries with `id` and
 *   `parentId` (the active branch is the path from the last entry to the root; abandoned branches and compacted entries
 *   stay in the file). Entry times are ISO strings; the message's own `timestamp` is Unix milliseconds.
 * - `/fork` and `/clone` (and `--fork`) write a new session file whose header names the source in `parentSession` and copy
 *   its entries verbatim, ids and all (`SessionManager.forkFrom`, `createBranchedSession`); the new entries then have new
 *   ids. Entries whose ids are in the parent file ran in the parent session and are skipped here.
 * - `message` entries hold the conversation: `user` (content a string or text / image blocks), `assistant` (content blocks
 *   `text`, `thinking` and `toolCall { id, name, arguments }`), `toolResult { toolCallId, toolName, content, details,
 *   isError }`, `system` (prompt and tools), `bashExecution` (a `!` command the person ran: not the model's), `custom`
 *   (an extension's message, `hookMessage` in version 2), `branchSummary`, `compactionSummary`. Other entries (`compaction`,
 *   `branch_summary`, `custom_message`, `session_info`, `model_change`, `thinking_level_change`, `usage`, `custom`,
 *   `label`, `context_edit`) carry no tool work.
 * - Tools: `edit { path, edits: [{ oldText, newText }] }` (older models' `oldText` / `newText` at the top are folded into
 *   `edits` by `prepareEditArguments`; the file is changed only when the result is not an error) and `write { path, content }`
 *   (pi records no sign of a new file: an edit here). Both resolve `~` and `file://` paths and relative ones from the
 *   session's folder (`resolveToCwd`). `bash { command, timeout? }` (and `powershell` on Windows, the same code): a run
 *   that exited 0 is not an error; a non-zero exit is an error whose text ends `Command exited with code N`; a timeout
 *   ends `Command timed out after N seconds` (then, sometimes, `. The shell exited with code N after N seconds, but
 *   background processes it started kept writing output until the timeout.`); a run the person stopped ends `Command
 *   aborted` (how far it got is not known); a process that ended with no exit code ends `Command terminated without an
 *   exit code`; any other error is the tool refusing or failing to start the run, which never ran. pi has no background
 *   bash tool and no to-do or question tool of its own (extensions may add any of them; their calls count as tool calls).
 *
 * What the record does not have: whether `write` made a new file; the outcome of a run whose result never came (the
 * session ended while it ran) or that was aborted. Outputs, file contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const EDIT = new Set(['edit', 'write']);
const RUN = new Set(['bash', 'powershell']);

/** The text of a message's content (a string, or text blocks joined; images are never read). */
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  return arr(value)
    .map((b) => (obj(b).type === 'text' && typeof obj(b).text === 'string' ? (obj(b).text as string) : ''))
    .filter((t) => t !== '')
    .join('\n');
}

interface Result {
  isError: boolean;
  text: string;
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  at?: number;
  result?: Result;
}

export interface PiOptions {
  /** Entry ids that are already in the session this one was forked or cloned from (`parentSession`): skipped, they ran there. */
  copied?: ReadonlySet<string>;
  /** The agent whose engine format this is: pi itself, or a fork of the pi engine that keeps the same session files (Janus). */
  agent?: 'pi' | 'janus';
}

/**
 * A pi session, one JSONL entry at a time: {@link line} for each line of its session file, then {@link finish}.
 */
export class PiSession {
  readonly rec: SessionRecord;
  private readonly copied: ReadonlySet<string>;
  private readonly calls = new Map<string, Call>();
  private readonly order: Call[] = [];
  private lastAssistantText = '';

  constructor(cwd?: string, options: PiOptions = {}) {
    this.rec = emptyRecord(options.agent ?? 'pi');
    if (cwd) this.rec.cwd = cwd;
    this.copied = options.copied ?? new Set();
  }

  /** One JSONL line; false when it is not a session entry. */
  line(text: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return false;
    }
    const entry = obj(parsed);
    const type = str(entry.type);
    if (!type) return false;
    if (type === 'session') {
      // The header: metadata only, not part of the tree.
      const cwd = str(entry.cwd);
      if (cwd && !this.rec.cwd) this.rec.cwd = cwd;
      return true;
    }
    const id = str(entry.id);
    if (id && this.copied.has(id)) return true;
    if (type !== 'message') return true;
    const message = obj(entry.message);
    const at = typeof message.timestamp === 'number' && Number.isFinite(message.timestamp) ? message.timestamp : Date.parse(String(entry.timestamp ?? ''));
    const when = Number.isFinite(at) ? at : undefined;
    switch (str(message.role)) {
      case 'user':
        this.prompt(message.content, when);
        break;
      case 'assistant':
        this.assistant(message.content, when);
        break;
      case 'toolResult':
        this.result(message, when);
        break;
      default:
        // system prompt, a person's `!` command (bashExecution), an extension's message (custom / hookMessage), summaries.
        break;
    }
    return true;
  }

  private prompt(content: unknown, at: number | undefined): void {
    const words = contentText(content).trim();
    if (words === '') return;
    const text = promptText(words);
    if (text === undefined) return;
    span(this.rec, at);
    this.rec.prompts.push(text);
    this.lastAssistantText = '';
  }

  private assistant(content: unknown, at: number | undefined): void {
    let said = '';
    let called = false;
    for (const b of arr(content)) {
      const block = obj(b);
      if (block.type === 'text' && typeof block.text === 'string') said += block.text;
      else if (block.type === 'toolCall') {
        const name = str(block.name);
        const id = str(block.id);
        if (!name || !id) continue;
        let args: Record<string, unknown> = {};
        if (typeof block.arguments === 'string') {
          try {
            args = obj(JSON.parse(block.arguments));
          } catch {
            // Arguments pi could not read: the call fails, as its result records.
          }
        } else args = obj(block.arguments);
        const call: Call = { id, name, args, ...(at !== undefined ? { at } : {}) };
        this.calls.set(id, call);
        this.order.push(call);
        called = true;
      }
      // thinking blocks are reasoning: never read.
    }
    if (said.trim() !== '' || called) this.lastAssistantText = said;
    span(this.rec, at);
  }

  private result(message: Record<string, unknown>, at: number | undefined): void {
    const id = str(message.toolCallId);
    const call = id ? this.calls.get(id) : undefined;
    if (!call) return;
    call.result = { isError: message.isError === true, text: contentText(message.content) };
    span(this.rec, at);
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const base = rec.cwd ?? '.';
    const resolve = (p: string): string => {
      let s = p;
      if (/^file:\/\//.test(s)) {
        try {
          s = fileURLToPath(s);
        } catch {
          // not a file URL pi could read either: resolved as written
        }
      }
      if (s === '~') return os.homedir();
      if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
      return path.resolve(base, s);
    };
    for (const call of this.order) {
      rec.toolCalls++;
      if (EDIT.has(call.name)) {
        // Refused, failed, or no result (the session ended first): nothing is known to be written.
        if (!call.result || call.result.isError) continue;
        const p = str(call.args.path);
        if (!p) continue;
        rec.files.set(resolve(p), 'edited');
      } else if (RUN.has(call.name)) {
        const command = str(call.args.command);
        if (!command) continue;
        const run = runEnd(command, call);
        if (run) rec.commands.push(run);
      }
    }
    addCommandFiles(rec);
    rec.questions = questionsIn(this.lastAssistantText).slice(-5);
    return rec;
  }
}

/** How a `bash` (or `powershell`) call ended (see the top of this file); undefined when it never ran. */
function runEnd(command: string, call: Call): CommandRun | undefined {
  const unrecorded: CommandRun = { command, failed: false, unrecorded: true };
  const result = call.result;
  // No result: the session ended while it ran.
  if (!result) return unrecorded;
  if (!result.isError) return { command, failed: false };
  const text = result.text.replace(/\s+$/, '');
  const code = /(?:^|\n)Command exited with code (-?\d+)$/.exec(text);
  if (code) return { command, failed: true, exit: Number(code[1]) };
  // Killed by its timeout: the exit code, when the shell gave one, is the kill's, not the command's.
  if (/(?:^|\n)Command timed out after [^\n]*$/.test(text)) return { command, failed: true };
  // Stopped by the person while it ran: how far it got is not known.
  if (/(?:^|\n)Command aborted$/.test(text)) return unrecorded;
  // A process that ended with no exit code (a signal): it failed, the code unknown.
  if (/(?:^|\n)Command terminated without an exit code$/.test(text)) return { command, failed: true };
  // Any other error: the tool refused it, the arguments were invalid, or the run could not start. It never ran.
  return undefined;
}

/** Parse a whole pi session file held in memory (a forked session's copies are not told apart here: use readPiSession). */
export function parsePiSession(text: string, cwd?: string): SessionRecord {
  const parser = new PiSession(cwd);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** pi's `normalizePath`: `~` and `~/` (and `~\` on Windows) to the home folder, `file://` URLs to paths; anything else as written. */
function expandTilde(value: string, home: string, platform: NodeJS.Platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (value === '~') return home;
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) return p.join(home, value.slice(2));
  if (/^file:\/\//.test(value)) {
    try {
      return fileURLToPath(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * pi's agent dir: `$BATON_PI_DIR` (Baton's own; an environment that names no home folder of its own, built for a test,
 * takes this process's, so it never reaches the real ~/.pi), else `$PI_CODING_AGENT_DIR` (`~` expanded; a relative one
 * from where pi runs), else `~/.pi/agent`. Sessions live in its `sessions/` folder and its MCP file is `mcp.json` there.
 */
export function piAgentDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ours = env.BATON_PI_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_PI_DIR);
  if (ours) return p.isAbsolute(ours) ? ours : p.resolve(cwd, ours);
  const home = homeOf(env, platform);
  const given = env.PI_CODING_AGENT_DIR;
  if (given) {
    const dir = expandTilde(given, home, platform);
    return p.isAbsolute(dir) ? dir : p.resolve(cwd, dir);
  }
  return p.join(home, '.pi', 'agent');
}

/** The folder name pi gives a work folder's sessions: `--<path without its leading separator, / \ : as ->--`. */
export function piFolderName(dir: string, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return `--${p.resolve(dir).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
}

/** The `sessionDir` a settings.json names, or undefined. */
async function settingSessionDir(file: string): Promise<string | undefined> {
  try {
    const data = obj(JSON.parse(await fs.readFile(file, 'utf8')));
    return str(data.sessionDir);
  } catch {
    return undefined;
  }
}

/**
 * Where pi keeps sessions for the checkout: the folder `$PI_CODING_AGENT_SESSION_DIR` or the `sessionDir` setting names
 * (the project's `.pi/settings.json` over the agent dir's `settings.json`), else `<agent dir>/sessions`. A named folder
 * holds the session files directly (`custom` true); the default one has a `--<encoded cwd>--` sub-folder per folder.
 */
export async function piSessionDir(root: string | string[], env: Env = process.env, platform: NodeJS.Platform = process.platform): Promise<{ dir: string; custom: boolean }> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const first = path.resolve(Array.isArray(root) ? root[0]! : root);
  const home = homeOf(env, platform);
  const given = env.PI_CODING_AGENT_SESSION_DIR;
  if (given) {
    const dir = expandTilde(given, home, platform);
    return { dir: p.isAbsolute(dir) ? dir : p.resolve(first, dir), custom: true };
  }
  const agent = piAgentDir(env, platform, first);
  for (const r of Array.isArray(root) ? root : [root]) {
    const project = await settingSessionDir(path.join(path.resolve(r), '.pi', 'settings.json'));
    if (project) {
      const dir = expandTilde(project, home, platform);
      return { dir: p.isAbsolute(dir) ? dir : p.resolve(first, dir), custom: true };
    }
  }
  const fromAgent = await settingSessionDir(path.join(agent, 'settings.json'));
  if (fromAgent) {
    const dir = expandTilde(fromAgent, home, platform);
    return { dir: p.isAbsolute(dir) ? dir : p.resolve(first, dir), custom: true };
  }
  return { dir: path.join(agent, 'sessions'), custom: false };
}

/** The first non-empty lines of a file (in its first 64 KB). */
async function firstLines(file: string, max: number): Promise<string[]> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
    if (bytesRead === buffer.length) lines.pop();
    return lines.filter((l) => l.trim() !== '').slice(0, max);
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
}

interface PiHeader {
  version: number;
  id?: string;
  cwd?: string;
  parentSession?: string;
}

/** A pi session file's header (its first line), or undefined when the file is not a pi session. */
export async function piHeader(file: string): Promise<PiHeader | undefined> {
  const [first] = await firstLines(file, 1);
  if (!first) return undefined;
  let r: unknown;
  try {
    r = JSON.parse(first);
  } catch {
    return undefined;
  }
  const h = obj(r);
  if (h.type !== 'session') return undefined;
  return {
    version: typeof h.version === 'number' ? h.version : 1,
    ...(str(h.id) ? { id: str(h.id) } : {}),
    ...(str(h.cwd) ? { cwd: str(h.cwd) } : {}),
    ...(str(h.parentSession) ? { parentSession: str(h.parentSession) } : {}),
  };
}

/** The session id in a session file's name (`<timestamp>_<id>.jsonl`, the timestamp's `:` and `.` turned into `-`). */
const idFromName = (file: string): string => {
  const base = path.basename(file).replace(/\.jsonl$/, '');
  const i = base.indexOf('_');
  return i === -1 ? base : base.slice(i + 1);
};

const samePath = (a: string, b: string, platform: NodeJS.Platform): boolean => {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const x = p.resolve(a);
  const y = p.resolve(b);
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/**
 * The pi sessions that ran in `root` or a folder inside it, newest first: the files in the `--<encoded folder>--` folders
 * of the checkout as given and its real path (under `<agent dir>/sessions`), or the files directly in the folder
 * `$PI_CODING_AGENT_SESSION_DIR` / the `sessionDir` setting names, each taken when its header names the checkout.
 */
export async function findPiSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const { dir, custom } = await piSessionDir(root, env);
  const found: SessionFile[] = [];
  const seen = new Set<string>();
  const add = async (file: string, fallbackCwd: string, requireCwd: boolean): Promise<void> => {
    if (seen.has(file)) return;
    seen.add(file);
    const header = await piHeader(file);
    if (!header) return;
    if (requireCwd) {
      // A named session folder holds every project's sessions: only those whose header names the checkout are its own.
      if (!header.cwd || !roots.some((r) => samePath(header.cwd!, r, process.platform))) return;
    }
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return;
    found.push({ agent: 'pi', id: header.id ?? idFromName(file), file, modified: stat.mtimeMs, cwd: header.cwd ?? fallbackCwd });
  };
  if (custom) {
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (name.endsWith('.jsonl')) await add(path.join(dir, name), roots[0]!, true);
    }
  } else {
    const dirs = new Map<string, string>();
    for (const r of roots) dirs.set(piFolderName(r), r);
    for (const [folder, r] of dirs) {
      const at = path.join(dir, folder);
      for (const name of await fs.readdir(at).catch(() => [] as string[])) {
        if (name.endsWith('.jsonl')) await add(path.join(at, name), r, false);
      }
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/** A pi session file named on the command line: its id and work folder, from its header. */
export async function piSessionFile(file: string): Promise<{ id?: string; cwd?: string } | undefined> {
  const header = await piHeader(file);
  if (!header) return undefined;
  return { ...(header.id ? { id: header.id } : {}), ...(header.cwd ? { cwd: header.cwd } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

async function eachLine(file: string, each: (line: string) => void): Promise<void> {
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) each(line);
}

/** The entry ids in a session file (the session this one was forked or cloned from). */
async function entryIds(file: string): Promise<Set<string>> {
  const ids = new Set<string>();
  await eachLine(file, (line) => {
    if (!line.includes('"id"')) return;
    try {
      const r = obj(JSON.parse(line));
      if (r.type !== 'session' && typeof r.id === 'string' && r.id !== '') ids.add(r.id);
    } catch {
      // a line pi could not read either
    }
  });
  return ids;
}

/** Read a pi session: its JSONL file; entries copied from the session in its header's `parentSession` are left out. */
export async function readPiSession(session: SessionFile): Promise<SessionRecord> {
  const header = await piHeader(session.file);
  const copied = header?.parentSession ? await entryIds(header.parentSession).catch(() => new Set<string>()) : new Set<string>();
  // Janus runs the pi engine (with its own name): its session files are pi's, read the same way.
  const parser = new PiSession(session.cwd, { copied, agent: session.agent === 'janus' ? 'janus' : 'pi' });
  await eachLine(session.file, (line) => void parser.line(line));
  const rec = parser.finish();
  rec.id ||= session.id;
  return rec;
}
