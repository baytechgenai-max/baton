import { createReadStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, SessionFile, SessionRecord } from './session.js';

/**
 * oh-my-pi (can1357/oh-my-pi, the `omp` terminal agent, a fork of pi) sessions for a handoff brief, read from its
 * JSONL session files.
 *
 * Written for Baton from oh-my-pi's public source at tag `v19.8.8` (commit 70577af, 21 Dec 2026): `docs/session.md`,
 * `docs/mcp-config.md`, `packages/utils/src/dirs.ts`, `packages/coding-agent/src/session/{session-paths,
 * session-entries,session-loader,session-title-slot,session-manager,session-context,session-listing}.ts`,
 * `packages/ai/src/types.ts`, `edit/{index,schemas}.ts`, `tools/{bash,write,ask,todo,details/bash,details/ask,
 * details/edit}.ts` and `task/{executor,types}.ts`. oh-my-pi was not installed or run here; the fixtures in the tests
 * are written from the shapes below.
 *
 * - Where: `<agent dir>/sessions/<encoded-cwd>/<timestamp>_<session id>.jsonl` (top-level sessions; a `task`
 *   sub-agent's own transcript is nested at `<parent stem>/<agent id>.jsonl` and is not read). `<agent dir>` is
 *   `$BATON_OMP_DIR` (Baton's own setting, for tests and unusual installs), else `$PI_CODING_AGENT_DIR` resolved
 *   (unless a named profile is active), else `<config root>/profiles/<profile>/agent` for a named profile
 *   (`$OMP_PROFILE`, else `$PI_PROFILE`; empty or `default` is none), else `<config root>/agent`; `<config root>` is
 *   `~/<PI_CONFIG_DIR or ".omp">` (`PI_CONFIG_DIR` is a folder name under the home folder, `dirs.ts`
 *   `getConfigDirName`). On macOS and Linux, when the default profile is active and `$XDG_DATA_HOME/omp` exists
 *   (`omp config init-xdg`), sessions are under `$XDG_DATA_HOME/omp/sessions` instead. A session header names the
 *   folder it ran in (`cwd`), so sessions are found by reading headers, not by bucket name.
 * - File: since v3 the first physical line is a fixed-width 256-byte title slot (`{ type: "title", v: 1, title, ... }`),
 *   then the header `{ type: "session", version, id, timestamp, cwd, title?, parentSession?, forkTrigger?, forkedAt?,
 *   branchOf?, ... }`, then entries `{ type, id, parentId, timestamp, ... }` forming a tree. The live conversation is
 *   the path from the resolved leaf (a trailing entry's `activeLeafId` when it names an entry, else the last
 *   self-selecting entry) up through `parentId` to the root (`session-entries.ts` `resolveSessionLeafId`), entries
 *   after the latest `reset_boundary` (a `/clear`). A fork copies the parent's entries with their ids: an automatic
 *   fork (`rewind` / `edit` / `retry`) keeps only the path up to `forkedAt` (null: nothing), other forks the parent's
 *   whole conversation, read from the parent file beside it when it is there; copied turns are not this session's
 *   own work and are left out.
 * - Entries that matter: `message` with `message.role` `user` (a string or text blocks; `synthetic: true` is the
 *   harness's own continuation, not the person), `assistant` (`content` blocks: `text`, `toolCall` `{ id, name,
 *   arguments }`, `thinking`), `toolResult` `{ toolCallId, toolName, content, isError, details }`, and
 *   `bashExecution` (the person's own `!` command, with its `exitCode`). `custom` / `custom_message` / `developer` /
 *   `hookMessage` / `fileMention` are skipped.
 * - Tools: `edit` `{ path, old_string, new_string }` (other modes: patch `{ path, edits: [{ op, rename, diff }] }`,
 *   apply_patch / hashline / sloppy / magic `{ input }`; older calls `{ path, oldText, newText }`): its result
 *   `details.op` (`create` / `delete` / `update`) or `details.perFileResults` [{ path, op, rejected }] says what
 *   happened, a failed result changed nothing. `write` `{ path, content }` is an edit (oh-my-pi does not say whether
 *   the file was new). `ast_edit` changes its `path`. `bash` `{ command }`: a failed run is `isError: true` with
 *   `details.exitCode` and the notice `[exit code N]`; a timeout `details.timedOut` (fails, no code); a backgrounded
 *   run (`details.backgroundJobs` / `details.async`, the notice `[backgrounded as ...]`) ends later apart from the
 *   call, so it is left "outcome not recorded by oh-my-pi", as is a call with no result. `todo` `{ op, list?, items?,
 *   task? }` returns `details.phases` [{ name, tasks: [{ content, status }] }] (`pending`, `in_progress`,
 *   `completed`, `abandoned`; abandoned steps are left out) and `user_todo_edit` custom entries carry the same
 *   snapshot. `ask` `{ html }` (older: `questions` [{ question }]) asks a form: a result with answers (not timed
 *   out) answers it; none, an error, a cancelled ask or `details.timedOut` leaves its questions (<legend> texts)
 *   open.
 *
 * Not read: sub-agents' transcripts (`task`), reasoning, tool outputs, file contents.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const homeOf = (env: NodeJS.ProcessEnv): string => env.HOME || env.USERPROFILE || os.homedir();
const platformPath = (platform: NodeJS.Platform): typeof path.posix | typeof path.win32 => (platform === 'win32' ? path.win32 : path.posix);

/** A named profile from `OMP_PROFILE` (when defined) or `PI_PROFILE`: empty or `default` is none; an invalid name is ignored. */
export function ompProfile(env: Record<string, string | undefined>): string | undefined {
  const raw = env.OMP_PROFILE !== undefined ? env.OMP_PROFILE : env.PI_PROFILE;
  const name = raw?.trim();
  if (!name || name === 'default') return undefined;
  if (name === '.' || name === '..' || name.endsWith('.') || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) return undefined;
  if (/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i.test(name)) return undefined;
  return name;
}

/** oh-my-pi's config root: `~/<PI_CONFIG_DIR or ".omp">`. */
export function ompConfigRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platformPath(platform);
  return p.join(homeOf(env), env.PI_CONFIG_DIR || '.omp');
}

/** oh-my-pi's agent folder: the active profile's, `$PI_CODING_AGENT_DIR`, or `<config root>/agent` (`BATON_OMP_DIR` replaces it). */
export function ompAgentDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platformPath(platform);
  if (env.BATON_OMP_DIR) return p.resolve(env.BATON_OMP_DIR);
  const root = ompConfigRoot(env, platform);
  const profile = ompProfile(env);
  if (profile) return p.join(root, 'profiles', profile, 'agent');
  if (env.PI_CODING_AGENT_DIR) return p.resolve(env.PI_CODING_AGENT_DIR);
  return p.join(root, 'agent');
}

/**
 * Where oh-my-pi keeps sessions: `<agent dir>/sessions`, or on macOS and Linux for the default profile with an XDG
 * data folder already holding `omp` (`omp config init-xdg`), `$XDG_DATA_HOME/omp/sessions`. A `BATON_OMP_DIR` or
 * `PI_CODING_AGENT_DIR` override is taken as given (no XDG redirect).
 */
export function ompSessionsDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platformPath(platform);
  if (!env.BATON_OMP_DIR && !env.PI_CODING_AGENT_DIR && !ompProfile(env) && (platform === 'linux' || platform === 'darwin') && env.XDG_DATA_HOME) {
    const appRoot = p.join(env.XDG_DATA_HOME, 'omp');
    if (existsSync(appRoot)) return p.join(appRoot, 'sessions');
  }
  return p.join(ompAgentDir(env, platform), 'sessions');
}

// ---------------------------------------------------------------------------------------------
// Reading one session

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: Result;
}

/** The person's own `!` command (a `bashExecution` message), kept in order with the agent's calls; no tool has this name. */
const BASH_EXECUTION = '!bashExecution';

interface Result {
  text: string;
  isError: boolean;
  details: Record<string, unknown>;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  const out: string[] = [];
  for (const b of arr(content)) {
    const block = obj(b);
    if (block.type === 'text' && typeof block.text === 'string') out.push(block.text);
  }
  return out.join('\n');
}

/** The texts of an `ask` form's legends (its questions), entities and tags stripped. */
export function askQuestions(args: Record<string, unknown>): string[] {
  const legacy = arr(args.questions).map(obj);
  if (legacy.length > 0) return legacy.flatMap((q) => (str(q.question) ? [str(q.question)!.trim()] : []));
  const html = typeof args.html === 'string' ? args.html : '';
  const out: string[] = [];
  for (const m of html.matchAll(/<legend[^>]*>([\s\S]*?)<\/legend>/gi)) {
    const text = m[1]!.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
    if (text) out.push(text);
  }
  return out;
}

/** oh-my-pi's todo phases as Baton's plan (abandoned steps left out). */
function planFromPhases(phases: unknown): { step: string; status: 'pending' | 'in_progress' | 'completed' }[] | undefined {
  if (!Array.isArray(phases)) return undefined;
  const out: { step: string; status: 'pending' | 'in_progress' | 'completed' }[] = [];
  for (const phase of phases) {
    for (const task of arr(obj(phase).tasks)) {
      const t = obj(task);
      const content = str(t.content);
      if (!content || t.status === 'abandoned') continue;
      out.push({ step: content, status: t.status === 'completed' ? 'completed' : t.status === 'in_progress' ? 'in_progress' : 'pending' });
    }
  }
  return out;
}

/** One oh-my-pi session: feed its lines ({@link line}), then {@link finish}. */
export class OmpSession {
  readonly rec: SessionRecord;
  private readonly fallbackCwd?: string;
  private header: Record<string, unknown> = {};
  private sawHeader = false;
  private readonly entries: { id: string; parentId: string | null; activeLeafId?: string | null; type: string; raw: Record<string, unknown> }[] = [];

  constructor(cwd?: string) {
    this.rec = emptyRecord('omp');
    this.fallbackCwd = cwd;
    if (cwd) this.rec.cwd = cwd;
  }

  line(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    let raw: Record<string, unknown>;
    try {
      raw = obj(JSON.parse(trimmed));
    } catch {
      return;
    }
    const type = raw.type;
    if (type === 'title') return; // the fixed-width title slot (or a title change)
    if (type === 'session') {
      this.sawHeader = true;
      this.header = raw;
      const id = str(raw.id);
      if (id) this.rec.id = id;
      const cwd = str(raw.cwd);
      this.rec.cwd = cwd ?? this.fallbackCwd;
      const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : undefined;
      if (at !== undefined && Number.isFinite(at)) span(this.rec, at);
      return;
    }
    if (typeof type !== 'string') return;
    const id = typeof raw.id === 'string' ? raw.id : undefined;
    if (!id) return;
    const leaf = raw.activeLeafId;
    this.entries.push({
      id,
      parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
      ...(leaf !== undefined ? { activeLeafId: leaf === null ? null : typeof leaf === 'string' ? leaf : undefined } : {}),
      type,
      raw,
    });
  }

  /** Whether a header line was seen. */
  hasHeader(): boolean {
    return this.sawHeader;
  }

  /** The header's `forkTrigger` (what made this session from its parent), if any. */
  forkTrigger(): string | undefined {
    return typeof this.header.forkTrigger === 'string' ? this.header.forkTrigger : undefined;
  }

  /** The header's `parentSession` (an id or a path), if any. */
  parentSession(): string | undefined {
    return str(this.header.parentSession);
  }

  /** The active branch, after a `/clear` boundary and without turns copied from a parent fork. */
  private branch(): Record<string, unknown>[] {
    const byId = new Map(this.entries.map((e) => [e.id, e]));
    const last = this.entries.at(-1);
    if (!last) return [];
    let leafId: string | null = last.activeLeafId !== undefined ? last.activeLeafId : last.id;
    if (leafId !== null && leafId !== last.id && !byId.has(leafId)) {
      leafId = null;
      for (let i = this.entries.length - 1; i >= 0; i--) {
        const e = this.entries[i]!;
        if ((e.activeLeafId !== undefined ? e.activeLeafId : e.id) === e.id) {
          leafId = e.id;
          break;
        }
      }
    }
    if (leafId === null) return [];
    const pathOut: { id: string; type: string; raw: Record<string, unknown> }[] = [];
    const seen = new Set<string>();
    for (let id: string | null = leafId; id !== null && !seen.has(id); ) {
      const e = byId.get(id);
      if (!e) break;
      seen.add(id);
      pathOut.push(e);
      id = e.parentId;
    }
    pathOut.reverse();
    // `/clear` (reset_boundary): the live transcript starts after the latest one.
    let start = 0;
    for (let i = 0; i < pathOut.length; i++) if (pathOut[i]!.type === 'reset_boundary') start = i + 1;
    let branch = pathOut.slice(start).map((e) => e.raw);
    // Fork copies: the parent's entries are not this session's own work.
    const trigger = typeof this.header.forkTrigger === 'string' ? this.header.forkTrigger : undefined;
    const parent = str(this.header.parentSession);
    const forkedAt = typeof this.header.forkedAt === 'string' ? this.header.forkedAt : this.header.forkedAt === null ? null : undefined;
    if ((trigger === 'rewind' || trigger === 'edit' || trigger === 'retry') && forkedAt !== undefined) {
      if (forkedAt !== null) {
        const at = branch.findIndex((e) => e.id === forkedAt);
        branch = at >= 0 ? branch.slice(at + 1) : branch;
      }
    } else if (trigger && trigger !== 'linked' && trigger !== 'transfer' && parent && this.parentIds.size > 0) {
      branch = branch.filter((e) => !this.parentIds.has(typeof e.id === 'string' ? e.id : ''));
    }
    return branch;
  }

  /** Entry ids of the parent session file (set by {@link readOmpSession} when a fork's parent is beside it). */
  parentIds = new Set<string>();

  finish(): SessionRecord {
    const rec = this.rec;
    const branch = this.branch();
    const calls: Call[] = [];
    const byCallId = new Map<string, Call>();
    let lastAssistantText = '';
    for (const entry of branch) {
      if (typeof entry.timestamp === 'string') {
        const at = Date.parse(entry.timestamp);
        if (Number.isFinite(at)) span(rec, at);
      }
      const type = entry.type;
      if (type === 'custom') {
        if (entry.customType === 'user_todo_edit') {
          const plan = planFromPhases(obj(entry.data).phases);
          if (plan) {
            rec.plan = plan;
            rec.planTool = 'todo';
          }
        }
        continue;
      }
      if (type !== 'message') continue;
      const m = obj(entry.message);
      const role = m.role;
      if (role === 'user') {
        if (m.synthetic === true) continue;
        const text = contentText(m.content).trim();
        if (!text) continue;
        const prompt = promptText(text);
        if (prompt === undefined) continue;
        rec.prompts.push(prompt);
        lastAssistantText = '';
      } else if (role === 'assistant') {
        const said: string[] = [];
        let tools = 0;
        for (const b of arr(m.content)) {
          const block = obj(b);
          if (block.type === 'text' && typeof block.text === 'string') said.push(block.text);
          else if (block.type === 'toolCall') {
            const id = str(block.id) ?? '';
            const name = str(block.name) ?? '';
            if (!name) continue;
            const call: Call = { id, name, args: obj(block.arguments) };
            calls.push(call);
            if (id) byCallId.set(id, call);
            tools++;
          }
        }
        rec.toolCalls += tools;
        if (said.join('').trim() || tools > 0) lastAssistantText = said.join('\n');
      } else if (role === 'toolResult') {
        const call = byCallId.get(str(m.toolCallId) ?? '');
        if (!call) continue;
        call.result = { text: contentText(m.content), isError: m.isError === true, details: obj(m.details) };
      } else if (role === 'bashExecution') {
        // The person's own `!` command: it ran, with its exit code.
        const command = str(m.command);
        if (!command) continue;
        calls.push({ id: '', name: BASH_EXECUTION, args: { command, exitCode: num(m.exitCode), cancelled: m.cancelled === true } });
      }
    }
    const asks: string[] = [];
    for (const c of calls) this.tool(c, asks);
    addCommandFiles(rec);
    rec.questions = [...new Set([...asks, ...questionsIn(lastAssistantText)])].slice(-5);
    return rec;
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    this.rec.files.set(file, had === 'created' ? 'created' : (had ?? change));
  }

  private tool(c: Call, asks: string[]): void {
    const r = c.result;
    switch (c.name) {
      case BASH_EXECUTION: {
        const exit = num(c.args.exitCode);
        if (c.args.cancelled === true || exit === undefined) return void this.rec.commands.push({ command: String(c.args.command), failed: false, unrecorded: true });
        return void this.rec.commands.push({ command: String(c.args.command), failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
      }
      case 'bash':
        return this.run(c);
      case 'todo': {
        if (!r || r.isError) return;
        const plan = planFromPhases(r.details.phases);
        if (!plan) return;
        this.rec.plan = plan;
        this.rec.planTool = 'todo';
        return;
      }
      case 'ask': {
        // Answered: a result that came back, not an error and not a timeout with required fields empty.
        const timedOutUnanswered = r !== undefined && r.details.timedOut === true && arr(r.details.answers).length === 0;
        if (r && !r.isError && !timedOutUnanswered) return;
        for (const q of askQuestions(c.args)) asks.push(q);
        return;
      }
      case 'write': {
        if (!r || r.isError) return;
        const p = str(c.args.path) ?? str(r.details.path) ?? str(r.details.resolvedPath);
        if (p) this.file(p, 'edited');
        return;
      }
      case 'edit':
      case 'ast_edit': {
        if (!r || r.isError) return;
        const per = arr(r.details.perFileResults).map(obj);
        if (per.length > 0) {
          for (const f of per) {
            if (f.rejected) continue;
            const p = str(f.path);
            if (p) this.file(p, f.op === 'create' ? 'created' : f.op === 'delete' ? 'deleted' : 'edited');
          }
          return;
        }
        if (r.details.rejected) return;
        const p = str(r.details.path) ?? str(r.details.resolvedPath) ?? str(c.args.path);
        if (!p) return;
        const op = r.details.op;
        this.file(p, op === 'create' ? 'created' : op === 'delete' ? 'deleted' : 'edited');
        return;
      }
      default:
        return;
    }
  }

  private run(c: Call): void {
    const command = str(c.args.command);
    if (!command) return;
    const r = c.result;
    if (!r) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    // Backgrounded: the result arrives later as a follow-up apart from the call (never read here).
    if (arr(r.details.backgroundJobs).length > 0 || r.details.async !== undefined || /\[backgrounded as [^\]\n]*\]/.test(r.text)) {
      return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    }
    const exit = num(r.details.exitCode);
    if (r.isError) {
      if (r.details.timedOut === true) return void this.rec.commands.push({ command, failed: true });
      if (exit !== undefined) return void this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
      const m = /\[exit code (-?\d+)\]\s*$/.exec(r.text.trim());
      if (m) {
        const code = Number(m[1]);
        return void this.rec.commands.push({ command, failed: code !== 0, ...(code !== 0 ? { exit: code } : {}) });
      }
      return void this.rec.commands.push({ command, failed: true });
    }
    this.rec.commands.push({ command, failed: false });
  }
}

/** Parse one oh-my-pi session file's text (no parent fork file to look at). */
export function parseOmpSession(text: string, cwd?: string): SessionRecord {
  const parser = new OmpSession(cwd);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

const HEAD_BYTES = 64 * 1024;

/** The header of an oh-my-pi session file: `id` and `cwd`. */
export async function ompHeaderAt(file: string): Promise<{ id?: string; cwd?: string; header: Record<string, unknown> } | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let raw: Record<string, unknown>;
      try {
        raw = obj(JSON.parse(t));
      } catch {
        return undefined; // a truncated first line
      }
      if (raw.type === 'title') continue;
      if (raw.type !== 'session' || typeof raw.id !== 'string') return undefined;
      return { id: raw.id, ...(str(raw.cwd) ? { cwd: str(raw.cwd) } : {}), header: raw };
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Whether a `.jsonl` file is an oh-my-pi session (its header names a session id), for `--from-session <file>`. */
export async function ompSessionFile(file: string): Promise<{ id: string; cwd?: string } | undefined> {
  const h = await ompHeaderAt(file);
  return h?.id ? { id: h.id, ...(h.cwd ? { cwd: h.cwd } : {}) } : undefined;
}

/** The session id a file name carries: `<timestamp>_<id>.jsonl`, else the name. */
function fileId(headerId: string | undefined, file: string): string {
  if (headerId) return headerId;
  const base = path.basename(file, '.jsonl');
  const at = base.indexOf('_');
  return at >= 0 && at + 1 < base.length ? base.slice(at + 1) : base;
}

/**
 * The oh-my-pi sessions that ran in `root` or a folder inside it, newest first: top-level session files under
 * `<sessions dir>/<bucket>/` whose header's `cwd` is inside the checkout. Sub-agent transcripts (nested below a
 * session's stem) are not listed.
 */
export async function findOmpSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const dir = ompSessionsDir(env);
  const found: SessionFile[] = [];
  const buckets = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue; // buckets that are links are skipped; files are not sessions
    const folder = path.join(dir, bucket.name);
    const names = (await fs.readdir(folder, { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name);
    for (const name of names) {
      const file = path.join(folder, name);
      const h = await ompHeaderAt(file);
      if (!h?.cwd || !roots.some((r) => within(path.resolve(h.cwd!), r))) continue;
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      found.push({ agent: 'omp', id: fileId(h.id, file), file, modified: stat.mtimeMs, cwd: h.cwd });
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/** Entry ids of a session file's entries (for leaving a fork's copied turns out). */
async function entryIds(file: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"id"')) continue;
    try {
      const raw = obj(JSON.parse(line));
      if (typeof raw.id === 'string' && raw.type !== 'session' && raw.type !== 'title') ids.add(raw.id);
    } catch {
      // malformed line
    }
  }
  return ids;
}

/** The parent session's file: `parentSession` as a path, or the file for that id beside this one. */
async function parentFile(file: string, parent: string): Promise<string | undefined> {
  if (parent.endsWith('.jsonl')) {
    const info = await fs.stat(parent).catch(() => null);
    if (info?.isFile()) return parent;
  }
  const folder = path.dirname(file);
  const names = await fs.readdir(folder).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const candidate = path.join(folder, name);
    if (candidate === file) continue;
    const h = await ompHeaderAt(candidate);
    if (h?.id === parent) return candidate;
  }
  return undefined;
}

/** Read one oh-my-pi session: its own file, and for a fork the parent's entry ids (so copied turns are left out). */
export async function readOmpSession(session: SessionFile): Promise<SessionRecord> {
  const parser = new OmpSession(session.cwd);
  const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) parser.line(line);
  // The header is seen before finish(): a fork's parent is looked up then.
  const trigger = parser.forkTrigger();
  const parent = parser.parentSession();
  if (trigger && (trigger === 'fork' || trigger === 'btw' || trigger === 'tan' || trigger === 'task') && parent) {
    const file = await parentFile(session.file, parent);
    if (file) parser.parentIds = await entryIds(file);
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}
