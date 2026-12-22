import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { SessionFile, SessionRecord } from './session.js';

/**
 * FreeHand sessions (Microsoft's MIT coding agent, `freehand`) for a handoff brief, read from the session folder FreeHand
 * writes under its home.
 *
 * Written for Baton from FreeHand's public source, github.com/microsoft/FreeHand at commit `e8dfbed` (HEAD, 21 Dec 2026;
 * no release tag yet): `src/freehand/runtime/auth.py` (`home`), `session.py` (`sessions_dir`, `create`, `info`,
 * `_transcript_items`, `context_block`, `project_files`, `trust`), `runtime/agent.py` (`save_transcript`, `tool_bash`,
 * `status_line`, `interrupted`, `tool_specs`), `runtime/providers.py` (the three transcript shapes), `runtime/compaction.py`
 * and `control.py` / `ui.py` (`fresh`, `save_messages`). The facts were first gathered for Vibe Atlas's FreeHand reader
 * (`portfolio/docs/plan/research/2026-12-22-next-agents.md`). FreeHand was not installed or run and no session was
 * captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: `<home>/sessions/<session id>/`, `<home>` being `$FREEHAND_HOME` (no `~`; a relative path is from the folder
 *   FreeHand started in) or `~/.freehand`; `$BATON_FREEHAND_DIR` (Baton's own, for tests and unusual installs) replaces
 *   it. A session folder holds `session.json` (`id`, `cwd`, `project`, `created`, `interactive`, optional `title`,
 *   `worktree`), `config.json` (its own settings, `project_instructions` among them), `transcript.json` and the
 *   `log/` journal, harness log and full tool outputs, with `.state/meta.json`. `created` is Python's
 *   `time.strftime("%Y-%m-%dT%H:%M:%S%z")` (e.g. `2026-12-20T10:00:00+0000`). A "No project" session's `cwd` is its
 *   folder under `<home>/workspaces/<id>`, so it is in no checkout unless that is the checkout.
 * - `transcript.json`: `{ "items": [...] }` (or an edited bare list). The items are in the shape of the provider the
 *   session ran with (the provider's `digest` and `tool_result` in `providers.py`):
 *   - OpenAI Responses (the default): `{ type: "message", role: "user" | "assistant", content: [{ type: "input_text" |
 *     "output_text" | "text", text }] }`, `{ type: "reasoning", ... }`, `{ type: "function_call", call_id, name,
 *     arguments }` (`arguments` a JSON string), `{ type: "function_call_output", call_id, output }`. Harness notes
 *     (the status line, progress reminders, `[harness]` notes) are `{ type: "message", role: "developer", ... }`.
 *   - OpenAI Chat Completions (`--provider openai-chat`): `{ role: "user", content }` (a string, or text parts; the
 *     harness's notes are user strings that start with `[harness]`), `{ role: "assistant", content, tool_calls: [{ id,
 *     function: { name, arguments } }] }`, `{ role: "tool", tool_call_id, content }`.
 *   - Anthropic (`--provider anthropic`): `{ role: "user" | "assistant", content: [blocks] }`: `{ type: "text", text }`,
 *     `{ type: "thinking", ... }`, `{ type: "tool_use", id, name, input }`, tool results `{ type: "tool_result",
 *     tool_use_id, content }`.
 * - The first message of a new session begins with FreeHand's `<context>` block (environment, `~/.freehand/AGENTS.md`,
 *   the repository's AGENTS.md files, skills, MCP server names) up to `</context>`; the person's prompt is after it
 *   (`first_user_text` splits on the last `</context>`). A compaction summary (a user message starting with "The
 *   conversation history before this point was compacted into the following summary:") and `[harness]` notes are not
 *   prompts. A message the person steered in mid-turn is a user message like any other.
 * - The one tool is `bash` (`tool_specs`): `{ command, timeout_s? }`. `tool_bash` returns the combined output and ends
 *   it with `[exit N, X.Xs]`, or `[killed after Ns timeout]` when it was killed by its timeout (no exit code: a failure
 *   with no code). Before running, a call can come back with `bash: blocked by hook: ...`, `bash: timeout_s must be ...`
 *   or `bash: ...; the command was not run`, or the call's arguments may not parse: it never ran, left out. A failure
 *   of FreeHand itself (`bash: the tool call failed (...)`) has an unknown outcome; a call stopped by the person is
 *   closed with `[interrupted by the user before this finished]`; a call with no result (the session ended during it)
 *   or any other output is "outcome not recorded by Freehand". FreeHand has no file-edit tool: files are the ones its
 *   bash commands wrote (read from the command line, as for the other shell-only agents).
 * - No plan tool and no question tool: the plan is empty and questions are question sentences in the last answer.
 *
 * What the record does not have: outputs (only the closing `[exit ...]` line is read), reasoning, file contents.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** FreeHand's compaction summary opens a user message with this (`compaction.PREFIX`): not something the person typed. */
const COMPACTION_PREFIX = 'The conversation history before this point was compacted into the following summary:';
/** The result `interrupted()` gives a call the person stopped (`agent.py`). */
const INTERRUPTED = '[interrupted by the user before this finished]';

/** A bash call seen in the transcript, waiting for its result. */
interface Call {
  name: string;
  command?: string;
  /** The call never ran (arguments it could not read, a hook's block, a bad timeout): left out. */
  skipped?: boolean;
  result?: string;
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((p) => {
      const b = obj(p);
      return (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string' ? b.text : '';
    })
    .join('');
};

export class FreehandSession {
  readonly rec = emptyRecord('freehand');
  private readonly pending = new Map<string, Call>();
  /** Every call in order, answered or not. */
  private readonly calls: Call[] = [];
  private lastAssistantText = '';

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  /** One transcript item. Anything that is not an object is ignored. */
  item(raw: unknown): void {
    const it = obj(raw);
    const type = it.type;
    if (type === 'reasoning') return; // thinking is never read
    if (type === 'function_call') {
      this.call(str(it.call_id), str(it.name), typeof it.arguments === 'string' ? it.arguments : undefined, undefined);
      return;
    }
    if (type === 'function_call_output') {
      const out = typeof it.output === 'string' ? it.output : textOf(it.output);
      this.result(str(it.call_id), out);
      return;
    }
    if (type === 'message') {
      // Responses API message item.
      if (it.role === 'user') this.prompt(textOf(it.content));
      else if (it.role === 'assistant') this.assistant(textOf(it.content));
      return;
    }
    // Chat Completions and Anthropic messages carry their role at the top level.
    const role = it.role;
    if (role === 'user') {
      if (typeof it.content === 'string') {
        this.prompt(it.content);
        return;
      }
      // Anthropic: text blocks are the person's words; tool_result blocks answer calls.
      const texts: string[] = [];
      for (const b of arr(it.content)) {
        const block = obj(b);
        if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
        else if (block.type === 'tool_result') {
          const out = typeof block.content === 'string' ? block.content : textOf(block.content);
          this.result(str(block.tool_use_id), out);
        }
      }
      if (texts.length) this.prompt(texts.join(''));
      return;
    }
    if (role === 'assistant') {
      if (typeof it.content === 'string') this.assistant(it.content);
      else if (Array.isArray(it.content)) {
        const texts: string[] = [];
        for (const b of arr(it.content)) {
          const block = obj(b);
          if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
          else if (block.type === 'tool_use') this.call(str(block.id), str(block.name), undefined, block.input);
        }
        if (texts.length) this.assistant(texts.join(''));
      }
      // Chat Completions tool calls.
      for (const tc of arr(it.tool_calls)) {
        const call = obj(tc);
        const fn = obj(call.function);
        this.call(str(call.id), str(fn.name), typeof fn.arguments === 'string' ? fn.arguments : undefined, undefined);
      }
      return;
    }
    if (role === 'tool') {
      this.result(str(it.tool_call_id), typeof it.content === 'string' ? it.content : textOf(it.content));
      return;
    }
    // developer / system messages are FreeHand's own notes, never the person's.
  }

  private prompt(raw: string): void {
    // The context block precedes the first message: the person's words are after its closing tag.
    const cut = raw.lastIndexOf('</context>');
    let text = (cut === -1 ? raw : raw.slice(cut + '</context>'.length)).trim();
    if (text === '') return;
    // Harness notes ([harness] status line, progress reminders, repairs) and a compaction summary are not prompts.
    if (text.startsWith('[harness]') || text.startsWith(COMPACTION_PREFIX)) return;
    const words = promptText(text);
    if (words === undefined || words.startsWith(COMPACTION_PREFIX) || words.startsWith('[harness]')) return;
    this.rec.prompts.push(words);
  }

  private assistant(text: string): void {
    if (text.trim() !== '') this.lastAssistantText = text;
  }

  /** `arguments` is the Responses / Chat JSON string; `input` is Anthropic's already-parsed object. */
  private call(callId: string | undefined, name: string | undefined, argumentsText: string | undefined, input: unknown): void {
    const rec = this.rec;
    rec.toolCalls++;
    if (!name) return;
    let args: Record<string, unknown> | undefined;
    let readable = true;
    if (input !== undefined) args = obj(input);
    else if (typeof argumentsText === 'string' && argumentsText.trim() !== '') {
      try {
        const parsed: unknown = JSON.parse(argumentsText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
        else readable = false;
      } catch {
        readable = false;
      }
    } else if (typeof argumentsText === 'string') args = {};
    else readable = false;
    const call: Call = { name };
    if (name === 'bash') {
      if (!readable) call.skipped = true; // arguments it could not read: never ran
      else {
        const command = str(args?.command);
        if (command) call.command = command;
        else call.skipped = true;
      }
    }
    this.calls.push(call);
    if (callId) this.pending.set(callId, call);
  }

  private result(callId: string | undefined, output: string): void {
    const call = callId ? this.pending.get(callId) : undefined;
    if (!call || !callId) return;
    this.pending.delete(callId);
    call.result = output;
  }

  finish(): SessionRecord {
    const rec = this.rec;
    // Calls with no result yet are still in `pending`: the session ended while they ran.
    for (const call of this.calls) this.run(call);
    addCommandFiles(rec);
    rec.questions = questionsIn(this.lastAssistantText).slice(-5);
    return rec;
  }

  /** How one bash call ended, read only from the closing line `tool_bash` writes. */
  private run(call: Call): void {
    if (call.name !== 'bash' || call.skipped || !call.command) return;
    const command = call.command;
    const out = call.result;
    if (out === undefined) {
      this.rec.commands.push({ command, failed: false, unrecorded: true });
      return;
    }
    if (out === INTERRUPTED) {
      this.rec.commands.push({ command, failed: false, unrecorded: true });
      return;
    }
    // Never ran: blocked by a hook, a bad timeout, no bash, bad arguments (`invalid_arguments`, `tool_bash`).
    if (/^bash: (?:blocked by hook:|timeout_s must be|[^\n]*was not run)/.test(out)) return;
    if (/^bash: arguments must be a JSON object; nothing was run/.test(out)) return;
    if (/^bash: missing or invalid argument\(s\) [^\n]*; nothing was run/.test(out)) return;
    // FreeHand hit an error running it: how far it got is not known.
    if (/^bash: the tool call failed \(/.test(out) || /^bash: arguments are not valid JSON \(/.test(out)) {
      this.rec.commands.push({ command, failed: false, unrecorded: true });
      return;
    }
    const exit = /\[exit (-?\d+), [0-9.]+s\]\s*$/.exec(out);
    if (exit) {
      const code = Number(exit[1]);
      this.rec.commands.push(code === 0 ? { command, failed: false } : { command, failed: true, exit: code });
      return;
    }
    if (/\[killed after \d+s timeout\]\s*$/.test(out)) {
      this.rec.commands.push({ command, failed: true });
      return;
    }
    this.rec.commands.push({ command, failed: false, unrecorded: true });
  }
}

/** Parse a whole FreeHand `transcript.json` held in memory. */
export function parseFreehandSession(text: string, cwd?: string): SessionRecord {
  const parser = new FreehandSession(cwd);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return parser.finish();
  }
  const items = Array.isArray(data) ? data : obj(data).items;
  for (const it of arr(items)) parser.item(it);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * FreeHand's home (`auth.home`): `$BATON_FREEHAND_DIR` (Baton's own; an environment that names no home folder of its own,
 * built for a test, takes this process's, so it never reaches the real ~/.freehand), else `$FREEHAND_HOME` as given (no
 * `~`; a relative path is from `cwd`), else `~/.freehand`. Sessions and `config.json` live there.
 */
export function freehandHomeDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const ours = env.BATON_FREEHAND_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_FREEHAND_DIR);
  if (ours) return ours;
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (env.FREEHAND_HOME) return p.resolve(cwd, env.FREEHAND_HOME);
  return p.join(homeOf(env, platform), '.freehand');
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const data: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a transcript file holds any item (reads at most its first 64 KB). */
async function hasItems(file: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytesRead);
    return /"(?:type|role)"\s*:/.test(text);
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

const inRoots = (cwd: string, roots: string[]): boolean => {
  const seen = new Set<string>([path.resolve(cwd)]);
  try {
    seen.add(realpathSync(cwd));
  } catch {
    // gone
  }
  return [...seen].some((c) => roots.some((r) => within(c, r)));
};

/**
 * The FreeHand sessions that ran in `root` or a folder inside it, newest first: session folders under
 * `<home>/sessions` whose `session.json` names such a working folder and whose `transcript.json` holds items.
 */
export async function findFreehandSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const dir = path.join(freehandHomeDir(env), 'sessions');
  const found: SessionFile[] = [];
  for (const id of await fs.readdir(dir).catch(() => [] as string[])) {
    const folder = path.join(dir, id);
    const info = await readJson(path.join(folder, 'session.json'));
    if (!info) continue;
    const cwd = str(info.cwd) ?? str(info.project);
    if (!cwd || !inRoots(cwd, roots)) continue;
    const file = path.join(folder, 'transcript.json');
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile() || !(await hasItems(file))) continue;
    found.push({ agent: 'freehand', id: str(info.id) ?? id, file, modified: stat.mtimeMs, cwd });
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/** A `transcript.json` named on the command line: its session id and working folder (from `session.json` beside it). */
export async function freehandTranscriptFile(file: string): Promise<{ id: string; cwd?: string } | undefined> {
  if (path.basename(file) !== 'transcript.json') return undefined;
  const folder = path.dirname(file);
  const info = await readJson(path.join(folder, 'session.json'));
  if (!info) return undefined;
  if (!(await hasItems(file))) return undefined;
  const cwd = str(info.cwd) ?? str(info.project);
  return { id: str(info.id) ?? path.basename(folder), ...(cwd ? { cwd } : {}) };
}

/** FreeHand's `created` (`%Y-%m-%dT%H:%M:%S%z`, e.g. `+0000`) as Unix ms. */
function createdMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const iso = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The last `ts` in a session's `log/journal.jsonl` (Unix seconds), read from the end of the file. */
async function journalEnd(file: string): Promise<number | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const { size } = await handle.stat();
    const length = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n').reverse();
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const ts = obj(JSON.parse(line)).ts;
        if (typeof ts === 'number' && Number.isFinite(ts)) return Math.round(ts * 1000);
      } catch {
        // a partial first line of the tail read
      }
    }
  } catch {
    // no journal
  } finally {
    await handle?.close();
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Reading one session

/** Read a FreeHand session: its `transcript.json`, with the times from `session.json` and the journal. */
export async function readFreehandSession(session: SessionFile): Promise<SessionRecord> {
  const folder = path.dirname(session.file);
  const info = (await readJson(path.join(folder, 'session.json'))) ?? {};
  const text = await fs.readFile(session.file, 'utf8').catch(() => '');
  const rec = parseFreehandSession(text, session.cwd ?? str(info.cwd) ?? undefined);
  rec.id = session.id || str(info.id) || path.basename(folder);
  const start = createdMs(info.created);
  const end = (await journalEnd(path.join(folder, 'log', 'journal.jsonl'))) ?? (await fs.stat(session.file).catch(() => null))?.mtimeMs;
  if (start !== undefined) span(rec, start);
  if (end !== undefined) span(rec, end);
  return rec;
}
