import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { CommandRun, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * Codewhale sessions (codewhale-hq/Codewhale, `codewhale`) for a handoff brief, read from the saved session JSON Codewhale
 * writes for each terminal session.
 *
 * Written for Baton from Codewhale's public source, github.com/codewhale-hq/Codewhale at tag `v0.10.5` (commit fbfb047,
 * 9 Dec 2026): `crates/engine/src/session_manager.rs` (`SavedSession`, `SessionMetadata`, `SessionWorkState`,
 * `list_sessions`), `crates/engine/src/receipts.rs` (how a terminal session's record is read: tool steps, shell closing
 * lines, refusals, file changes from the call's input), `crates/engine/src/core/engine/turn_loop.rs` (how tool results
 * are saved: text, `is_error`, `Error: ` prefix), `crates/engine/src/tools/` (`shell.rs`, `file.rs`, `file_tool.rs`,
 * `apply_patch.rs`, `todo.rs`, `user_input.rs`), `crates/engine/src/project_context.rs` (context files and
 * `.codewhale/rules`), `crates/runtime/src/config/paths.rs` and `crates/mcp/src/config.rs` (state and MCP paths).
 * Codewhale was not installed or run and no session was captured; the fixtures in the tests are written from the shapes
 * below.
 *
 * - Where: `<codewhale home>/sessions/<id>.json`, one SavedSession JSON document per terminal session (`<id>` only
 *   letters, digits, `-` and `_`). The home is `$CODEWHALE_HOME` when it is an absolute path (`~` expanded), else
 *   `~/.codewhale`; when `$CODEWHALE_HOME` is unset and `~/.codewhale/sessions` is missing but `~/.deepseek/sessions`
 *   exists, the legacy folder is read. `$BATON_CODEWHALE_DIR` (Baton's own setting, for tests and unusual installs)
 *   replaces the home. `sessions/<id>/approval_receipts.jsonl` and `session_index.jsonl` beside the sessions are not
 *   needed: the session JSON carries the whole conversation and `work_state`. Runtime threads (`tasks/runtime`) are
 *   not read.
 * - The document: `metadata` (`id`, `title`, `workspace`, `created_at`, `updated_at`, `archived`, ...), `messages`
 *   (always written to disk; when a `journal` is present its active branch is projected into `messages`), optional
 *   `work_state` (`todos.items` = `[{ id, content, status }]`, the Work sidebar's list). A message is `{ role,
 *   content: [...] }`; blocks: `text`, `thinking` (reasoning: never read), `tool_use { id, name, input }`,
 *   `tool_result { tool_use_id, content, is_error }`. A real user prompt is a `user` message with text blocks and no
 *   tool result, not runtime-owned (`<turn_meta>` with `Input provenance: ... (non-authoritative)` or
 *   `Input authority: non_authoritative`, restored sub-agent checkpoints, compaction checkpoints, `<codewhale:...>`
 *   runtime events). The engine stamps a real prompt with a `<turn_meta>` text block (last, or first in older
 *   sessions), which is not prompt text.
 * - Tools (v0.10.5 model-facing names; older saved sessions may say `write_file`, `edit_file`, `exec_shell`):
 *   `write { path, content }` / `write_file`, `edit { path, edits: [{ oldText, newText }] }` / `edit_file { path,
 *   search, replace }`, `apply_patch { patch }` (unified diff or `*** Add/Update/Delete File:` envelopes);
 *   `bash { command, ... }` / `exec_shell` / `Bash`; `todo_write { todos: [{ content, status: pending | in_progress |
 *   completed | cancelled }] }`; `request_user_input { questions: [{ id, question, options }] }`.
 * - What the saved session records about outcomes: a result is its text and `is_error` (the structured metadata is
 *   not persisted). A successful file call changed the file; a failed or refused one did not, and a whole-file
 *   `write` does not say whether the file existed before (so it counts as edited). A failed shell call's exit code is
 *   the closing line the shell tool writes (`Command exited with code N`; `Command failed (exit code N)`); a timeout
 *   or kill (`Command timed out`, `Command aborted`, `Command canceled`, `Command killed`) failed with no code. A
 *   call Codewhale refused before running (`BLOCKED:`, `Tool '...' was denied`, `... denied by user`, invalid input,
 *   missing field, path escape, tool validation `side_effect_status: not_started`) never ran and is left out. A
 *   background run (`background: true`, or a foreground run moved to the background) is "outcome not recorded by
 *   Codewhale": its later `task_shell_wait` report is not read. A call with no result (the session ended while it
 *   ran), or a failed shell call with no exit code or status line, is also "outcome not recorded by Codewhale".
 *   `request_user_input` is answered when its result is JSON `{ answers: [{ id, kind, label, value }] }` with an
 *   answer that is not `kind: "skipped"`; an error result, no result, or only skipped answers leaves it open.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const time = (v: unknown): number | undefined => {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
};

const EDIT = new Set(['write', 'write_file', 'edit', 'edit_file', 'apply_patch']);
const RUN = new Set(['bash', 'Bash', 'exec_shell', 'task_shell_start']);
const PLAN = 'todo_write';
const ASK = 'request_user_input';

const RESTORED_TURN_META = '<turn_meta>\nInput provenance: subagent_handoff (non-authoritative)\nRestore projection: subagent_checkpoint_v1\n</turn_meta>';
const COMPACTION_PROVENANCE = '<!-- codewhale.compaction-checkpoint.v1 -->';

interface Call {
  name: string;
  args: Record<string, unknown>;
  seq: number;
  result?: { content: string; isError: boolean };
}

interface MessageLike {
  role?: string;
  content: Record<string, unknown>[];
}

/** Codewhale's to-do status as Baton's (`cancelled` is not completed). */
function todoStatus(v: unknown): StepStatus {
  return v === 'completed' || v === 'in_progress' ? v : 'pending';
}

/** The blocks of a stored message (content is an array of `{ type, ... }` objects). */
function blocksOf(m: Record<string, unknown>): Record<string, unknown>[] {
  return arr(m.content).map(obj);
}

/**
 * The conversation messages of a SavedSession: `messages` when present (it is always written to disk); otherwise the
 * active branch of `journal` (entries linked by `parent_id`, ending at `leaf_id`), projected as the journal's own
 * `to_messages` does (`message`, `user`, `assistant`, `compaction`, `branch_summary`, `system`).
 */
function messagesOf(doc: Record<string, unknown>): MessageLike[] {
  const messages = arr(doc.messages).map(obj);
  if (messages.length > 0) return messages.map((m) => ({ ...(str(m.role) ? { role: str(m.role) } : {}), content: blocksOf(m) }));
  const journal = obj(doc.journal);
  const entries = arr(journal.entries).map(obj);
  if (entries.length === 0) return [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const e of entries) {
    const id = str(e.id);
    if (id) byId.set(id, e);
  }
  let leaf = str(journal.leaf_id) ?? str(doc.leaf_id);
  if (!leaf) {
    const child = new Set(entries.map((e) => str(e.parent_id)).filter((v): v is string => Boolean(v)));
    leaf = entries.map((e) => str(e.id)).filter((v): v is string => typeof v === 'string' && !child.has(v)).pop();
  }
  const chain: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  while (leaf && !seen.has(leaf)) {
    seen.add(leaf);
    const entry = byId.get(leaf);
    if (!entry) break;
    chain.push(entry);
    leaf = str(entry.parent_id);
  }
  chain.reverse();
  const out: MessageLike[] = [];
  for (const e of chain) {
    const kind = str(e.kind);
    if (kind === 'message') {
      const message = obj(e.message);
      out.push({ ...(str(message.role) ? { role: str(message.role) } : {}), content: blocksOf(message) });
    } else if (kind === 'user') {
      out.push({ role: 'user', content: [{ type: 'text', text: typeof e.text === 'string' ? e.text : '' }] });
    } else if (kind === 'assistant') {
      out.push({ role: 'assistant', content: [{ type: 'text', text: typeof e.text === 'string' ? e.text : '' }] });
    } else if (kind === 'compaction' || kind === 'branch_summary' || kind === 'system') {
      out.push({ role: 'system', content: [{ type: 'text', text: typeof e.summary === 'string' ? e.summary : typeof e.content === 'string' ? e.content : '' }] });
    }
  }
  return out;
}

const isCompleteTurnMeta = (text: string): boolean => {
  const t = text.trim();
  if (!t.startsWith('<turn_meta>') || !t.endsWith('</turn_meta>')) return false;
  return t.indexOf('</turn_meta>') === t.length - '</turn_meta>'.length;
};

/** The user's own words in a `user` message, or undefined when it is a tool result, a runtime-owned note or empty. */
function userPrompt(blocks: Record<string, unknown>[]): string | undefined {
  if (blocks.some((b) => b.type === 'tool_result')) return undefined;
  const texts = blocks.map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : undefined));
  // `<turn_meta>` is the last text block (current shape) or the first (sessions written before the tail migration).
  let metaIndex = -1;
  if (blocks.length >= 2) {
    const last = texts[texts.length - 1];
    if (last !== undefined && isCompleteTurnMeta(last)) metaIndex = texts.length - 1;
    else {
      const first = texts[0];
      const trailing = texts[texts.length - 1];
      if (first !== undefined && isCompleteTurnMeta(first) && trailing !== undefined && !isCompleteTurnMeta(trailing)) metaIndex = 0;
    }
  }
  const meta = metaIndex >= 0 ? texts[metaIndex]!.trim() : undefined;
  if (meta !== undefined) {
    // Runtime-owned turns: non-authoritative provenance, restored sub-agent checkpoints.
    for (const line of meta.split('\n').map((l) => l.trim())) {
      if (/^Input provenance: .*\(non-authoritative\)$/.test(line) || line === 'Input authority: non_authoritative') return undefined;
    }
    if (meta === RESTORED_TURN_META) return undefined;
  }
  if (blocks.length === 2 && texts[0] !== undefined && texts[1] === COMPACTION_PROVENANCE) {
    if (texts[0].startsWith('Codewhale handoff note') || texts[0].startsWith('Another language model started to solve this problem')) return undefined;
  }
  const parts = texts.filter((t, i): t is string => i !== metaIndex && t !== undefined);
  const text = parts.join('\n').trim();
  if (text === '' || text.startsWith('<codewhale:')) return undefined;
  return promptText(text);
}

/** `*** Add/Update/Delete File:` envelopes or unified diff headers in an `apply_patch` patch. */
function patchFiles(patch: string): { path: string; change: 'edited' | 'created' | 'deleted' }[] {
  const header = (rest: string): string | undefined => {
    const p = rest.split('\t')[0]!.trim();
    if (p === '/dev/null' || p === '') return undefined;
    return p.startsWith('a/') || p.startsWith('b/') ? p.slice(2) : p;
  };
  const lines = patch.split(/\r?\n/);
  const out: { path: string; change: 'edited' | 'created' | 'deleted' }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const envelope: [string, 'edited' | 'created' | 'deleted'][] = [
      ['*** Add File: ', 'created'],
      ['*** Update File: ', 'edited'],
      ['*** Delete File: ', 'deleted'],
    ];
    const env = envelope.find(([prefix]) => line.startsWith(prefix));
    if (env) {
      const p = line.slice(env[0].length).trim();
      if (p) out.push({ path: p, change: env[1] });
      continue;
    }
    if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const oldPath = header(line.slice(4));
      const newPath = header(lines[i + 1]!.slice(4));
      i++;
      if (!oldPath && newPath) out.push({ path: newPath, change: 'created' });
      else if (oldPath && !newPath) out.push({ path: oldPath, change: 'deleted' });
      else if (newPath) out.push({ path: newPath, change: 'edited' });
    }
  }
  return out;
}

/** A tool result without the approval note older Codewhale builds put in front of it (`[approval] ...`, blank line, output). */
function withoutApprovalNote(content: string): string {
  if (!content.startsWith('[approval] ')) return content;
  const at = content.indexOf('\n\n');
  return at >= 0 ? content.slice(at + 2) : content;
}

/** How a failed shell call's result reads (see the top of this file); `skip` when Codewhale refused it before running. */
function shellFailure(content: string): { failed: true; exit?: number } | 'skip' | undefined {
  const bare = withoutApprovalNote(content);
  const body = bare.startsWith('Error: ') ? bare.slice('Error: '.length) : bare;
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^Command exited with code (-?\d+)$/.exec(lines[i]!);
    if (m) return { failed: true, exit: Number(m[1]) };
  }
  for (const line of lines) {
    const m = /^Command failed \(exit code (-?\d+)\)/.exec(line);
    if (m) return { failed: true, exit: Number(m[1]) };
  }
  if (lines.some((l) => /^Command timed out\b/.test(l))) return { failed: true };
  if (lines.some((l) => /^Command (?:aborted|canceled|cancelled|killed)\b/.test(l))) return { failed: true };
  const first = lines[0] ?? '';
  if (
    first.startsWith('BLOCKED:') ||
    /^Tool '[^']+' (?:was denied|denied by user)/.test(first) ||
    first.startsWith('Invalid input for tool ') ||
    first.startsWith('Path escapes workspace:') ||
    /^Tool '[^']+' is missing required field/.test(first) ||
    /^Tool '[^']+' is not available/.test(first)
  ) {
    return 'skip';
  }
  const last = lines[lines.length - 1] ?? '';
  if (last.startsWith('Tool validation feedback: ')) {
    try {
      const feedback = obj(JSON.parse(last.slice('Tool validation feedback: '.length)));
      if (feedback.side_effect_status === 'not_started') return 'skip';
    } catch {
      // not JSON: no verdict from the feedback line
    }
  }
  return undefined;
}

/** How a `bash` call ended; undefined when it never ran (refused before running). */
function runEnd(command: string, call: Call): CommandRun | undefined {
  const unrecorded: CommandRun = { command, failed: false, unrecorded: true };
  const result = call.result;
  if (!result) return unrecorded;
  if (call.args.background === true) {
    if (!result.isError) return unrecorded;
    const failure = shellFailure(result.content);
    if (failure === 'skip') return undefined;
    return failure ? { command, ...failure } : unrecorded;
  }
  if (!result.isError) {
    // A foreground command still running when its wait ended is moved to the background: its outcome is not here.
    return /moved to the background as \S+/.test(result.content) ? unrecorded : { command, failed: false };
  }
  const failure = shellFailure(result.content);
  if (failure === 'skip') return undefined;
  return failure ? { command, ...failure } : unrecorded;
}

/** Whether a `request_user_input` call got an answer (any answer not `kind: "skipped"`). */
function answered(call: Call): boolean {
  const result = call.result;
  if (!result || result.isError) return false;
  try {
    const value = obj(JSON.parse(withoutApprovalNote(result.content)));
    return arr(value.answers).some((a) => {
      const answer = obj(a);
      return typeof answer.kind === 'string' && answer.kind !== 'skipped';
    });
  } catch {
    return false;
  }
}

/** Parse a whole Codewhale saved session JSON held in memory. */
export function parseCodewhaleSession(text: string, cwd?: string): SessionRecord {
  let doc: Record<string, unknown>;
  try {
    doc = obj(JSON.parse(text));
  } catch {
    return emptyRecord('codewhale');
  }
  const rec = emptyRecord('codewhale');
  const meta = obj(doc.metadata);
  rec.id = str(meta.id) ?? '';
  const workspace = str(meta.workspace);
  if (cwd ?? workspace) rec.cwd = cwd ?? workspace;
  span(rec, time(meta.created_at));
  span(rec, time(meta.updated_at));

  const base = rec.cwd ?? '.';
  const resolve = (p: string): string => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(2)) : path.resolve(base, p));

  // The persisted Work sidebar list is authoritative when work_state is present (even when empty: a cleared list).
  const work = obj(doc.work_state);
  const workStatePresent = Object.keys(work).length > 0;
  if (workStatePresent) {
    const items = arr(obj(work.todos).items).map(obj);
    rec.plan = items.flatMap((t): PlanStep[] => {
      const step = str(t.content);
      return step ? [{ step, status: todoStatus(t.status) }] : [];
    });
    rec.planTool = PLAN;
  }

  const calls: Call[] = [];
  const pending = new Map<string, Call>();
  let asks: { call: Call; questions: string[] }[] = [];
  let stepText = '';
  let seq = 0;

  for (const message of messagesOf(doc)) {
    const role = message.role;
    const blocks = message.content;
    for (const b of blocks) {
      if (b.type !== 'tool_result') continue;
      const id = str(b.tool_use_id);
      const call = id ? pending.get(id) : undefined;
      if (!call || !id) continue;
      pending.delete(id);
      call.result = { content: typeof b.content === 'string' ? b.content : '', isError: b.is_error === true };
    }
    if (role === 'user') {
      const text = userPrompt(blocks);
      if (text !== undefined) {
        rec.prompts.push(text);
        asks = [];
      }
      continue;
    }
    if (role === 'assistant' || role === 'assistant_interrupted') {
      let text = '';
      for (const b of blocks) {
        if (b.type === 'text' && typeof b.text === 'string') text += b.text;
        else if (b.type === 'tool_use') {
          const name = str(b.name);
          if (!name) continue;
          const args = obj(b.input);
          const call: Call = { name, args, seq: seq++ };
          calls.push(call);
          const id = str(b.id);
          if (id) pending.set(id, call);
          if (name !== ASK) asks = [];
          else {
            const qs = arr(args.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
            if (qs.length) asks.push({ call, questions: qs });
          }
        }
      }
      if (role === 'assistant') stepText = text;
    }
  }

  for (const call of calls) {
    rec.toolCalls++;
    const result = call.result;
    const ok = result !== undefined && !result.isError;
    if (EDIT.has(call.name)) {
      // Refused, failed, or no result (the session ended first): nothing is known to be written.
      if (!ok) continue;
      if (call.name === 'apply_patch') {
        const patch = typeof call.args.patch === 'string' ? call.args.patch : typeof call.args.input === 'string' ? call.args.input : undefined;
        let files = patch ? patchFiles(patch) : [];
        const fallback = str(call.args.path) ?? str(call.args.file_path);
        if (files.length === 0 && fallback) files = [{ path: fallback, change: 'edited' }];
        for (const f of files) {
          const file = resolve(f.path);
          const had = rec.files.get(file);
          rec.files.set(file, had === 'created' ? 'created' : f.change);
        }
      } else {
        const p = str(call.args.path) ?? str(call.args.file_path);
        if (!p) continue;
        const file = resolve(p);
        const had = rec.files.get(file);
        // A whole-file write does not record whether the file existed before: it counts as edited.
        rec.files.set(file, had === 'created' ? 'created' : 'edited');
      }
    } else if (RUN.has(call.name)) {
      const raw = call.args.command;
      const command =
        typeof raw === 'string' ? str(raw) : Array.isArray(raw) && raw.every((p) => typeof p === 'string') ? str(raw.join(' ')) : undefined;
      if (!command) continue;
      const run = runEnd(command, call);
      if (run) rec.commands.push(run);
    } else if (call.name === PLAN && !workStatePresent && ok && Array.isArray(call.args.todos)) {
      rec.plan = (call.args.todos as unknown[]).flatMap((t): PlanStep[] => {
        const step = str(obj(t).content) ?? str(obj(t).title);
        return step ? [{ step, status: todoStatus(obj(t).status) }] : [];
      });
      rec.planTool = PLAN;
    }
  }

  addCommandFiles(rec);
  rec.questions = [...asks.filter((a) => !answered(a.call)).flatMap((a) => a.questions), ...questionsIn(stepText)].slice(-5);
  return rec;
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

const expandTilde = (p: path.PlatformPath, home: string, value: string): string =>
  value === '~' || value.startsWith('~/') || value.startsWith('~\\') ? p.join(home, ...value.slice(2).split(/[/\\]+/).filter(Boolean)) : value;

/**
 * Codewhale's home: `$BATON_CODEWHALE_DIR` (Baton's own; an environment that names no home folder of its own, built for a
 * test, takes this process's, so it never reaches the real ~/.codewhale), else `$CODEWHALE_HOME` when absolute after `~`
 * expansion (Codewhale rejects a relative one), else `~/.codewhale`.
 */
export function codewhaleHomeDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const ours = env.BATON_CODEWHALE_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_CODEWHALE_DIR);
  if (ours) return ours;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const explicit = env.CODEWHALE_HOME?.trim();
  if (explicit) {
    const value = expandTilde(p, home, explicit);
    if (p.isAbsolute(value)) return value;
  }
  void cwd;
  return p.join(home, '.codewhale');
}

/**
 * Codewhale's sessions folder: `<home>/sessions`. With no explicit `$CODEWHALE_HOME`, Codewhale reads the legacy
 * `~/.deepseek/sessions` when `~/.codewhale/sessions` does not exist yet (`resolve_state_dir`); this follows that.
 */
export function codewhaleSessionsDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = codewhaleHomeDir(env, platform, cwd);
  const ours = env.BATON_CODEWHALE_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_CODEWHALE_DIR);
  if (!ours && !env.CODEWHALE_HOME?.trim() && platform === process.platform) {
    const primary = p.join(home, 'sessions');
    if (!existsSync(primary)) {
      const legacy = p.join(homeOf(env, platform), '.deepseek', 'sessions');
      if (existsSync(legacy)) return legacy;
    }
    return primary;
  }
  return p.join(home, 'sessions');
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/;

/**
 * The `metadata` object near the start of a saved session JSON (the file is one line; metadata follows `schema_version`),
 * read from the first 64 KB without parsing the whole session.
 */
async function sessionHead(file: string): Promise<Record<string, unknown> | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytesRead);
    const at = text.indexOf('"metadata":{');
    if (at < 0) return undefined;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = at + '"metadata":'.length; i < text.length; i++) {
      const ch = text[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return obj(JSON.parse(text.slice(at + '"metadata":'.length, i + 1)));
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Whether a parsed JSON document is a Codewhale saved session (terminal session JSON). */
export function isCodewhaleSession(doc: unknown): boolean {
  const d = obj(doc);
  const meta = obj(d.metadata);
  return typeof meta.id === 'string' && typeof meta.workspace === 'string' && (Array.isArray(d.messages) || Boolean(d.journal && typeof d.journal === 'object'));
}

/** A `<id>.json` path named on the command line: its id and workspace, or undefined when it is not a Codewhale session. */
export async function codewhaleSessionFile(file: string): Promise<{ id: string; cwd?: string } | undefined> {
  try {
    const doc = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    if (!isCodewhaleSession(doc)) return undefined;
    const meta = obj(obj(doc).metadata);
    return { id: String(meta.id), ...(str(meta.workspace) ? { cwd: str(meta.workspace) } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * The Codewhale sessions that ran in `root` or a folder inside it, newest first: the `<id>.json` documents in Codewhale's
 * sessions folder whose `metadata.workspace` is under a root (archived sessions included: Codewhale still loads them).
 */
export async function findCodewhaleSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const dir = codewhaleSessionsDir(env);
  const found: SessionFile[] = [];
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    if (!SESSION_ID.test(id) || id === 'session_boot_owners') continue;
    const file = path.join(dir, name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) continue;
    const head = await sessionHead(file);
    const workspace = str(head?.workspace);
    if (!workspace) continue;
    if (!roots.some((r) => within(path.resolve(workspace), r))) continue;
    found.push({ agent: 'codewhale', id, file, modified: stat.mtimeMs, cwd: workspace });
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/** Read a Codewhale saved session (`sessions/<id>.json`). */
export async function readCodewhaleSession(session: SessionFile): Promise<SessionRecord> {
  let text = '';
  try {
    text = await fs.readFile(session.file, 'utf8');
  } catch {
    return { ...emptyRecord('codewhale'), id: session.id, ...(session.cwd ? { cwd: session.cwd } : {}) };
  }
  let workspace: string | undefined;
  try {
    workspace = str(obj(obj(JSON.parse(text)).metadata).workspace);
  } catch {
    // not JSON: parseCodewhaleSession returns an empty record
  }
  const rec = parseCodewhaleSession(text, workspace ?? session.cwd);
  rec.id ||= session.id;
  if (!rec.cwd && session.cwd) rec.cwd = session.cwd;
  return rec;
}
