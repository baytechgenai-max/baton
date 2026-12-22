import { statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader } from './sqlite-read.js';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, stepStatus } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * Forge sessions (Tailcall's open-source coding agent, `forge`; github.com/tailcallhq/forgecode, once antinomyhq/forge)
 * for a handoff brief, read from the SQLite database Forge keeps for every workspace it ran in.
 *
 * Written for Baton from Forge's public source at tag `v2.14.0` (commit 6ab58df, 1 Oct 2026, the newest release on
 * 22 Dec 2026): `crates/forge_repo/src/database/migrations/*` and `schema.rs` (the table), `conversation/
 * conversation_record.rs` and `conversation_repo.rs` (how a conversation is stored), `crates/forge_domain/src/
 * context.rs`, `tools/{catalog,result}.rs` and `tools/call/{tool_call,args}.rs` (messages, tool calls, results),
 * `crates/forge_app/src/operation.rs` and `crates/forge_template/src/element.rs` (each tool's result text),
 * `crates/forge_app/src/{tool_executor,tool_registry,orch,user_prompt,compact}.rs` (what is kept), `hooks/`
 * (`pending_todos.rs`, `doom_loop.rs`), `crates/forge_services/src/tool_services/*` (how the tools end),
 * `crates/forge_domain/src/{env,event,session_metrics}.rs` and `crates/forge_config/src/reader.rs` (where and the
 * workspace hash). Forge was not installed or run and no session was captured; the fixtures in the tests are written
 * from the shapes below.
 *
 * - Where: one SQLite file `<base>/.forge.db` for every workspace (`Environment::database_path`). `<base>` is
 *   `$FORGE_CONFIG` (a path, relative to where Forge starts), else `~/forge` when that folder exists (Forge's legacy
 *   location), else `~/.forge` (`ConfigReader::resolve_base_path`). `$BATON_FORGE_DIR` (Baton's own setting, for tests
 *   and unusual installs) replaces all of these. Sessions are rows of `conversations (conversation_id, title,
 *   workspace_id, context, created_at, updated_at, metrics)`; `workspace_id` is a hash of the folder the session ran
 *   in (`Environment::workspace_hash`: Rust's `DefaultHasher` — SipHash-1-3 with zero keys — over the `Path` as
 *   `Hash for Path` hashes it; {@link forgeWorkspaceId}). A conversation started by the `task` tool (a sub-agent) is a
 *   conversation of its own, `context.initiator` `"agent"`: not listed, and its work does not travel.
 * - `context` is JSON `{ initiator?, messages: [{ message: { text | tool } | { tool }, usage? }, ...], ... }` (older
 *   rows hold the message without the `message` wrapper). A `text` message is `{ role: "System" | "User" |
 *   "Assistant", content, raw_content?, tool_calls?, droppable?, ... }`. A `user` message is a prompt only when
 *   `raw_content` is there: `{ "Text": "what the person typed" }` or `{ "Command": { name, parameters } }` (a
 *   `:command`, kept as `:name args`). Forge's own user messages — the compaction summary (`Use the following summary
 *   frames...`), the to-do reminder on resume and piped input (`droppable`), the pending-todos and doom-loop nudges —
 *   have no `raw_content` and are not prompts. An `assistant` message's `tool_calls` are `{ name, call_id, arguments }`
 *   (`arguments` a JSON object, or a string holding JSON): `read`, `write`, `fs_search`, `sem_search`, `remove`,
 *   `patch`, `multi_patch`, `undo`, `shell`, `fetch`, `followup`, `plan`, `skill`, `todo_write`, `todo_read`, `task`.
 *   A `tool` message is one call's result: `{ name, call_id, output: { is_error, values: [{ text }] } }`; its text is
 *   Forge's own element for the tool (`<shell_output ... exit_code="N">`, `<file_created ...>`, `<file_diff ...>`,
 *   `<file_removed ...>`, `<file_undo ... status="...">`, `<plan_created ...>`, `<todos_updated>`, `<feedback>`,
 *   `<interrupted>`, `<permission_denied>`), or `<tool_call_error>` when the tool failed.
 * - Tools: `write { file_path, content, overwrite }` `created` when its result starts with `<file_created` (else
 *   edited), `patch` / `multi_patch { file_path }` edited, `remove { path }` deleted, `undo { path }` deleted when its
 *   result says `status="removed"` and edited when `restored`, `plan { plan_name, version, content }` created at the
 *   `path` its result names — each only when its result is not an error. `shell { command, cwd? }`: its result's
 *   `<shell_output ... exit_code="N">` is the exit code (0 not failed, other failed with that code); a result that is
 *   an error never ran the command (failed, no code); a `<shell_output>` without `exit_code` (killed by a signal), or
 *   no result at all, as "outcome not recorded by Forge". `todo_write { todos: [{ content, status }] }` changes the
 *   list by content (`cancelled` removes the item) — the list kept is the last one applied. `followup { question }`
 *   is open unless its result is `<feedback>…` (answered).
 * - A result wrapped as `<permission_denied>` (the person refused it, or a policy did) is left out, not a failure.
 *
 * What the record does not have: a command's exit code when the shell could not say (no result, killed by a signal),
 * the files a sub-agent's own conversation changed (a separate row, not listed), edits made through MCP servers or
 * `task` sub-agents. Outputs, file contents and reasoning are never kept.
 */

export const FORGE_DB = '.forge.db';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---------------------------------------------------------------------------------------------
// Rust's `Hash for Path` (std 1.94), which Forge's workspace id is (see the top of this file).

const MASK64 = (1n << 64n) - 1n;
const rotl64 = (x: bigint, b: bigint): bigint => ((x << b) | (x >> (64n - b))) & MASK64;
const rotr64 = (x: bigint, b: bigint): bigint => ((x >> b) | (x << (64n - b))) & MASK64;

function sipRound(v: bigint[]): void {
  v[0] = (v[0]! + v[1]!) & MASK64;
  v[1] = rotl64(v[1]!, 13n) ^ v[0]!;
  v[0] = rotl64(v[0]!, 32n);
  v[2] = (v[2]! + v[3]!) & MASK64;
  v[3] = rotl64(v[3]!, 16n) ^ v[2]!;
  v[0] = (v[0]! + v[3]!) & MASK64;
  v[3] = rotl64(v[3]!, 21n) ^ v[0]!;
  v[2] = (v[2]! + v[1]!) & MASK64;
  v[1] = rotl64(v[1]!, 17n) ^ v[2]!;
  v[2] = rotl64(v[2]!, 32n);
}

/** SipHash-1-3 with keys 0, 0: what Rust's `std::collections::hash_map::DefaultHasher` is. */
export function sipHash13(bytes: Uint8Array): bigint {
  const v = [0x736f6d6570736575n, 0x646f72616e646f6dn, 0x6c7967656e657261n, 0x7465646279746573n];
  let i = 0;
  for (; i + 8 <= bytes.length; i += 8) {
    let m = 0n;
    for (let j = 7; j >= 0; j--) m = (m << 8n) | BigInt(bytes[i + j]!);
    v[3] = v[3]! ^ m;
    sipRound(v);
    v[0] = v[0]! ^ m;
  }
  let b = BigInt(bytes.length & 0xff) << 56n;
  for (let j = 0; j < bytes.length - i; j++) b |= BigInt(bytes[i + j]!) << BigInt(8 * j);
  v[3] = v[3]! ^ b;
  sipRound(v);
  v[0] = v[0]! ^ b;
  v[2] = v[2]! ^ 0xffn;
  for (let r = 0; r < 3; r++) sipRound(v);
  return (v[0]! ^ v[1]! ^ v[2]! ^ v[3]!) & MASK64;
}

/** The bytes `h.write` / `h.write_u8` / `h.write_usize` feed a `Hasher`. */
class RustHasher {
  private readonly parts: number[] = [];
  write(bytes: Uint8Array): void {
    for (const b of bytes) this.parts.push(b);
  }
  writeU8(n: number): void {
    this.parts.push(n & 0xff);
  }
  writeUsize(n: bigint): void {
    let v = n & MASK64;
    for (let i = 0; i < 8; i++) {
      this.parts.push(Number(v & 0xffn));
      v >>= 8n;
    }
  }
  /** Rust's `Hash for OsStr`: the encoded bytes as a slice (length, then bytes). */
  writeOsStr(bytes: Uint8Array): void {
    this.writeUsize(BigInt(bytes.length));
    this.write(bytes);
  }
  finish(): bigint {
    return sipHash13(Uint8Array.from(this.parts));
  }
}

/** A Windows path prefix as `std::sys::path::windows_prefix::parse_prefix` finds it: its `Prefix` variant index, fields, length and whether it is verbatim. */
interface WinPrefix {
  variant: number;
  fields: Uint8Array[];
  drive?: number;
  length: number;
  verbatim: boolean;
}

function parseWinPrefix(b: Uint8Array): WinPrefix | undefined {
  const txt = (from: number, to: number) => b.subarray(from, to);
  const sep = (c: number | undefined) => c === 0x2f || c === 0x5c;
  // parse_next_component: up to the next separator (as given) and the rest after it.
  const nextComponent = (from: number, verbatim: boolean): [Uint8Array, number] => {
    for (let i = from; i < b.length; i++) {
      const isSep = verbatim ? b[i] === 0x5c : sep(b[i]);
      if (isSep) return [b.subarray(from, i), i + 1];
    }
    return [b.subarray(from), b.length];
  };
  const head = Array.from(b.subarray(0, Math.min(8, b.length))).map((c) => (c === 0x2f ? 0x5c : c));
  const starts = (s: string, at = 0): boolean => s.length <= head.length - at && s.split('').every((ch, i) => head[at + i] === ch.charCodeAt(0));
  const drive = (from: number): number | undefined => {
    const c = b[from];
    return c !== undefined && b[from + 1] === 0x3a && ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) ? c & ~0x20 : undefined;
  };
  if (starts('\\\\')) {
    if (starts('?\\', 2)) {
      if (starts('UNC\\', 4)) {
        const [server, r1] = nextComponent(8, true);
        const [share] = nextComponent(r1, true);
        return { variant: 1, fields: [server, share], length: 8 + server.length + (share.length > 0 ? 1 + share.length : 0), verbatim: true };
      }
      const rest = 4;
      const exact = drive(rest);
      if (exact !== undefined && (b.length <= rest + 2 || b[rest + 2] === 0x5c)) return { variant: 2, fields: [], drive: exact, length: 6, verbatim: true };
      const [prefix] = nextComponent(rest, true);
      return { variant: 0, fields: [prefix], length: 4 + prefix.length, verbatim: true };
    }
    if (starts('.\\', 2)) {
      const [prefix] = nextComponent(4, false);
      return { variant: 3, fields: [prefix], length: 4 + prefix.length, verbatim: false };
    }
    const [server, r1] = nextComponent(2, false);
    const [share] = nextComponent(r1, false);
    if (server.length > 0 && share.length > 0) return { variant: 4, fields: [server, share], length: 2 + server.length + 1 + share.length, verbatim: false };
    return undefined;
  }
  const d = drive(0);
  return d === undefined ? undefined : { variant: 5, fields: [], drive: d, length: 2, verbatim: false };
}

/**
 * Rust's `std::hash::Hash for Path` (std 1.94 `library/std/src/path.rs`): SipHash-1-3 (zero keys) over each
 * component's bytes, then a `usize` of packed component lengths (`chunk_bits`: add the length, rotate right 2).
 * Windows: a prefix first (its `Prefix` variant and fields, hashed as an enum with `derive(Hash)`); both `/` and `\`
 * separate, `.` components are dropped unless the prefix is verbatim (then only `\` separates).
 */
export function rustPathHash(p: string, platform: NodeJS.Platform = process.platform): bigint {
  const bytes = Buffer.from(p, 'utf8');
  const h = new RustHasher();
  const win = platform === 'win32';
  const isSep = (c: number | undefined) => c === 0x2f || (win && c === 0x5c);
  let prefixLen = 0;
  let verbatim = false;
  if (win) {
    const prefix = parseWinPrefix(bytes);
    if (prefix) {
      // derive(Hash) on the enum: the discriminant as a usize, then each field.
      h.writeUsize(BigInt(prefix.variant));
      if (prefix.drive !== undefined) h.writeU8(prefix.drive);
      for (const f of prefix.fields) h.writeOsStr(f);
      prefixLen = prefix.length;
      verbatim = prefix.verbatim;
    }
  }
  const sep = (c: number | undefined) => (verbatim ? c === 0x5c : isSep(c));
  // The bytes after the prefix; indices below are into `b`.
  const b = bytes.subarray(prefixLen);
  let chunk = 0n;
  let start = 0;
  const flush = (end: number) => {
    const piece = b.subarray(start, end);
    chunk = rotr64((chunk + BigInt(piece.length)) & MASK64, 2n);
    h.write(piece);
  };
  for (let i = 0; i < b.length; i++) {
    if (!sep(b[i])) continue;
    if (i > start) flush(i);
    start = i + 1;
    if (!verbatim) {
      // Skip a following `.` component: `[b'.']` or `[b'.', sep, ..]`.
      if (b[start] === 0x2e && (start + 1 === b.length || sep(b[start + 1]))) start += 1;
    }
  }
  if (start < b.length) flush(b.length);
  h.writeUsize(chunk);
  return h.finish();
}

/** The `workspace_id` Forge stores for a folder: its `Path` hashed by Rust's `DefaultHasher`, as Forge computes it in that folder. */
export function forgeWorkspaceId(folder: string, platform: NodeJS.Platform = process.platform): bigint {
  return rustPathHash(folder, platform);
}

/** A `workspace_id` (u64) as the signed 64-bit integer SQLite holds (`i64`), written into SQL as a literal. */
export function forgeWorkspaceSql(id: bigint): string {
  return BigInt.asIntN(64, id).toString();
}

// ---------------------------------------------------------------------------------------------
// Time

/** Forge's times: SQLite `TIMESTAMP` text (`YYYY-MM-DD HH:MM:SS[.fraction]`, UTC), or Unix seconds / ms. */
export function forgeTime(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v > 10_000_000_000 ? v : v * 1000;
  if (typeof v !== 'string') return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(v.trim());
  if (m) {
    const frac = m[3] ? `.${m[3].slice(0, 3).padEnd(3, '0')}` : '';
    const ms = Date.parse(`${m[1]}T${m[2]}${frac}${m[4] ?? 'Z'}`);
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (/^\d+$/.test(v.trim())) return forgeTime(Number(v));
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

// ---------------------------------------------------------------------------------------------
// Reading one session

interface Result {
  name: string;
  isError: boolean;
  text: string;
}

type WithCallId = Result & { callId: string };

interface Call {
  id: string;
  name: string;
  input: Record<string, unknown>;
  result?: Result;
}

/** A tool result's values as text (`{ text }`, `{ ai: { value } }` and Forge's legacy shapes). */
function valuesText(values: unknown): string {
  const out: string[] = [];
  for (const raw of arr(values)) {
    if (typeof raw === 'string') {
      out.push(raw);
      continue;
    }
    const v = obj(raw);
    if (typeof v.text === 'string') out.push(v.text);
    else if (typeof v.markdown === 'string') out.push(v.markdown);
    else if (typeof v.ai === 'string') out.push(v.ai);
    else if (v.ai && typeof obj(v.ai).value === 'string') out.push(obj(v.ai).value as string);
    else if (Array.isArray(v.pair)) out.push(valuesText(v.pair.slice(0, 1)));
  }
  return out.join('\n');
}

/**
 * Forge's element text for a tool result: `Element::render` (crates/forge_template) writes each attribute on its own
 * line, `<name\n  key="value"\n>`, then the children or text, then `</name>` (an element without attributes is one
 * line, `<name>text</name>`). Older rows may hold the one-line form. A value is the whole rest of its line, so a
 * command's own quotes stay in it.
 */
function element(text: string): { tag: string; attrs: Record<string, string>; body: string } | undefined {
  const m = /^\s*<([a-z_][a-z0-9_]*)/.exec(text);
  if (!m) return undefined;
  const tag = m[1]!;
  const attrs: Record<string, string> = {};
  let body = '';
  let rest = text.slice(m.index + m[0].length);
  if (rest.startsWith('\n')) {
    let i = 1;
    for (;;) {
      const end = rest.indexOf('\n', i);
      const line = end < 0 ? rest.slice(i) : rest.slice(i, end);
      if (line.trim() === '>') {
        i = end < 0 ? rest.length : end + 1;
        break;
      }
      const a = /^\s+([a-z_][a-z0-9_]*)="(.*)"[ \t]*\r?$/.exec(line);
      if (a) attrs[a[1]!] = a[2]!;
      if (end < 0) {
        i = rest.length;
        break;
      }
      i = end + 1;
    }
    body = rest.slice(i);
  } else if (rest.startsWith('>')) {
    body = rest.slice(1);
  } else {
    // One line: `<name key="value" ...>` (attributes are simple values here).
    const gt = rest.indexOf('>');
    for (const a of rest.slice(0, gt < 0 ? rest.length : gt).matchAll(/([a-z_][a-z0-9_]*)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    body = gt < 0 ? '' : rest.slice(gt + 1);
  }
  const close = body.lastIndexOf(`</${tag}>`);
  if (close >= 0) body = body.slice(0, close);
  return { tag, attrs, body };
}

/** `arguments` as an object: parsed when the model sent a JSON string (Forge stores both). */
function argsOf(v: unknown): Record<string, unknown> {
  if (typeof v === 'string') {
    try {
      return obj(JSON.parse(v));
    } catch {
      return {};
    }
  }
  return obj(v);
}

const COMPACT_SUMMARY = /^\s*Use the following summary frames\b/;
const TODO_REMINDER = /^\s*(?:\*\*Current task list:\*\*|You have pending todo items that must be completed)/;

/**
 * One Forge conversation, message by message ({@link context}, or {@link message} for one stored message), then
 * {@link finish}.
 */
export class ForgeSession {
  readonly rec: SessionRecord;
  private readonly calls: Call[] = [];
  private readonly byId = new Map<string, Call>();
  private readonly pending: Call[] = [];
  private lastAssistantText = '';
  private readonly todos: PlanStep[] = [];

  constructor(cwd?: string) {
    this.rec = emptyRecord('forge');
    if (cwd) this.rec.cwd = cwd;
  }

  /** One entry of `context.messages` (`{ message: { text | tool } }`, or an older row's bare `{ text | tool }`). */
  entry(raw: unknown): void {
    const entry = obj(raw);
    const msg = entry.message && typeof entry.message === 'object' ? obj(entry.message) : entry;
    if (msg.text && typeof msg.text === 'object') this.text(obj(msg.text));
    else if (msg.tool && typeof msg.tool === 'object') this.tool(obj(msg.tool));
  }

  /** One message's text: `{ role, content, raw_content?, tool_calls?, droppable? }`. */
  message(raw: unknown): void {
    this.entry(raw);
  }

  private text(m: Record<string, unknown>): void {
    const rec = this.rec;
    const role = typeof m.role === 'string' ? m.role.toLowerCase() : '';
    const content = typeof m.content === 'string' ? m.content : '';
    if (m.droppable === true) return;
    if (role === 'user') {
      const prompt = this.userPrompt(m, content);
      if (prompt === undefined) return;
      rec.prompts.push(prompt);
      this.lastAssistantText = '';
      return;
    }
    if (role !== 'assistant') return;
    const calls = arr(m.tool_calls).map(obj);
    for (const c of calls) {
      const name = str(c.name) ?? '';
      const id = str(c.call_id) ?? '';
      const call: Call = { id, name: name.trim().toLowerCase(), input: argsOf(c.arguments) };
      this.calls.push(call);
      this.pending.push(call);
      if (id) this.byId.set(id, call);
    }
    rec.toolCalls += calls.length;
    if (content.trim() !== '' || calls.length > 0) this.lastAssistantText = content;
  }

  /** The person's prompt in a user message, or nothing for Forge's own user-role messages. */
  private userPrompt(m: Record<string, unknown>, content: string): string | undefined {
    const raw = m.raw_content;
    if (raw && typeof raw === 'object') {
      const r = obj(raw);
      if (typeof r.Text === 'string') return promptText(r.Text);
      const cmd = obj(r.Command);
      const name = str(cmd.name);
      if (name) {
        const params = arr(cmd.parameters).filter((p): p is string => typeof p === 'string');
        return params.length > 0 ? `:${name} ${params.join(' ')}` : `:${name}`;
      }
    }
    // Older rows, or a plain prompt Forge did not render: the content is the person's words unless it is Forge's own.
    const text = content.trim();
    if (text === '' || COMPACT_SUMMARY.test(text) || TODO_REMINDER.test(text)) return undefined;
    return promptText(content);
  }

  private tool(m: Record<string, unknown>): void {
    const out = obj(m.output);
    const r: WithCallId = {
      callId: str(m.call_id) ?? '',
      name: (str(m.name) ?? '').trim().toLowerCase(),
      isError: out.is_error === true,
      text: valuesText(out.values),
    };
    if (r.callId === '') {
      const target = this.pending.find((c) => c.name === r.name) ?? this.pending[0];
      if (target && !target.result) {
        target.result = { name: r.name, isError: r.isError, text: r.text };
        this.pending.splice(this.pending.indexOf(target), 1);
      }
      return;
    }
    const call = this.byId.get(r.callId);
    if (call && !call.result) call.result = { name: r.name || call.name, isError: r.isError, text: r.text };
  }

  /** The session-row facts: id and times (context is read through {@link context}). */
  info(i: { id?: unknown; created?: unknown; updated?: unknown }): void {
    this.rec.id ||= str(i.id) ?? '';
    span(this.rec, forgeTime(i.created));
    span(this.rec, forgeTime(i.updated));
  }

  /** The `context` column (JSON text or its parsed object). */
  context(raw: unknown): void {
    let ctx: unknown = raw;
    if (typeof raw === 'string') {
      try {
        ctx = JSON.parse(raw);
      } catch {
        return;
      }
    }
    for (const m of arr(obj(ctx).messages)) this.entry(m);
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    this.rec.files.set(file, had === 'created' ? 'created' : (had ?? change));
  }

  private applyTodo(input: Record<string, unknown>): void {
    for (const raw of arr(input.todos)) {
      const item = obj(raw);
      const content = str(item.content);
      const status = typeof item.status === 'string' ? item.status : 'pending';
      if (!content) continue;
      const at = this.todos.findIndex((t) => t.step === content);
      if (status === 'cancelled') {
        if (at >= 0) this.todos.splice(at, 1);
      } else if (at >= 0) {
        this.todos[at]!.status = stepStatus(status);
      } else {
        this.todos.push({ step: content, status: stepStatus(status) });
      }
    }
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const asks: string[] = [];
    for (const c of this.calls) {
      const r = c.result;
      // The person refused it (or a policy did): it never ran.
      if (r && /^\s*<permission_denied\b/.test(r.text)) continue;
      switch (c.name) {
        case 'shell':
          this.run(c, r);
          break;
        case 'write':
        case 'patch':
        case 'multi_patch':
        case 'remove':
        case 'undo':
        case 'plan': {
          if (!r || r.isError) break;
          if (c.name === 'write') {
            const p = str(c.input.file_path) ?? str(c.input.path);
            if (p) this.file(p, /^\s*<file_created\b/.test(r.text) ? 'created' : 'edited');
          } else if (c.name === 'patch' || c.name === 'multi_patch') {
            const p = str(c.input.file_path) ?? str(c.input.path);
            if (p) this.file(p, 'edited');
          } else if (c.name === 'remove') {
            const p = str(c.input.path);
            if (p) this.file(p, 'deleted');
          } else if (c.name === 'undo') {
            const p = str(c.input.path);
            const status = element(r.text)?.attrs.status;
            if (p && status === 'removed') this.file(p, 'deleted');
            else if (p && status === 'restored') this.file(p, 'edited');
          } else {
            const p = element(r.text)?.attrs.path;
            if (p) this.file(p, 'created');
          }
          break;
        }
        case 'todo_write':
          if (r && !r.isError) {
            this.applyTodo(c.input);
            rec.plan = this.todos.map((t) => ({ ...t }));
            rec.planTool = 'todo_write';
          }
          break;
        case 'followup': {
          const question = str(c.input.question);
          if (!question) break;
          // Answered: a result that is `<feedback>…`. Open: no result, an error, or `<interrupted>`.
          if (r && !r.isError && /^\s*<feedback\b/.test(r.text)) break;
          asks.push(question.trim());
          break;
        }
        default:
          break;
      }
    }
    addCommandFiles(rec);
    rec.questions = [...asks, ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }

  private run(c: Call, r: Result | undefined): void {
    const command = str(c.input.command);
    if (!command) return;
    if (!r) return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    if (r.isError) return void this.rec.commands.push({ command, failed: true });
    const el = element(r.text);
    if (!el || el.tag !== 'shell_output' || el.attrs.exit_code === undefined || !/^-?\d+$/.test(el.attrs.exit_code)) {
      return void this.rec.commands.push({ command, failed: false, unrecorded: true });
    }
    const exit = Number(el.attrs.exit_code);
    this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
  }
}

/** Read one Forge conversation: its row of `.forge.db` (its `context` holds every message). */
export async function readForgeSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  const db = session.file;
  const parser = new ForgeSession(session.cwd);
  const rows = await sqliteQuery(db, 'SELECT conversation_id, context, created_at, updated_at FROM conversations WHERE conversation_id = ?', [session.id], env);
  const row = rows[0];
  if (row) {
    parser.info({ id: row.conversation_id, created: row.created_at, updated: row.updated_at });
    parser.context(row.context);
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  if (rec.end === undefined && session.modified > 0) rec.end = session.modified;
  return rec;
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

const homeOf = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** Whether a folder exists (the legacy `~/forge` check). */
function isDir(folder: string): boolean {
  try {
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Forge's base folder (`ConfigReader::resolve_base_path`): `$BATON_FORGE_DIR` (Baton's own; an environment that names
 * no home folder of its own, built for a test, takes this process's, so it never reaches the real ~/.forge), else
 * `$FORGE_CONFIG` (a path; relative to where Forge starts, here `cwd`), else `~/forge` when that folder exists
 * (Forge's legacy location), else `~/.forge`. `.forge.db`, `.mcp.json` and `AGENTS.md` (global) live there.
 */
export function forgeBaseDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd(), exists: (folder: string) => boolean = isDir): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ours = env.BATON_FORGE_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_FORGE_DIR);
  if (ours) return p.resolve(cwd, ours);
  const given = env.FORGE_CONFIG?.trim();
  if (given) return p.resolve(cwd, given);
  const legacy = p.join(homeOf(env, platform), 'forge');
  return exists(legacy) ? legacy : p.join(homeOf(env, platform), '.forge');
}

/** Column names of a table, empty when it is missing. */
async function columns(db: string, table: string, env: NodeJS.ProcessEnv): Promise<Set<string>> {
  return new Set((await sqliteQuery(db, `SELECT name FROM pragma_table_info('${table}')`, [], env)).map((r) => String(r.name)));
}

/** What {@link findForgeSessions} found, and why some of it could not be read. */
export interface ForgeFound {
  sessions: SessionFile[];
  /** Set when a Forge database is there but cannot be read here. */
  unreadable?: string;
}

/** The conversations of `db` that ran in one of `folders` (their Forge workspace ids), newest first. */
async function sessionsIn(db: string, folders: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<SessionFile[]> {
  const ids = [...new Set(folders.map((f) => forgeWorkspaceSql(forgeWorkspaceId(f, process.platform))))];
  if (ids.length === 0) return [];
  const cols = await columns(db, 'conversations', env);
  if (!cols.has('workspace_id') || !cols.has('context')) throw new Error('it has no Forge conversations table');
  // A conversation the `task` tool started has `initiator` "agent" (the compact JSON serde writes): not the person's session.
  const where = ['workspace_id IN (' + ids.join(', ') + ')', 'context IS NOT NULL', `context NOT LIKE '%"initiator":"agent"%'`];
  const created = cols.has('created_at') ? 'created_at' : 'NULL AS created_at';
  const updated = cols.has('updated_at') ? 'updated_at' : 'NULL AS updated_at';
  const rows = await sqliteQuery(db, `SELECT conversation_id, ${created}, ${updated} FROM conversations WHERE ${where.join(' AND ')}`, [], env);
  return rows.flatMap((r) => {
    const id = str(r.conversation_id);
    return id ? [{ agent: 'forge' as const, id, file: db, modified: forgeTime(r.updated_at) ?? forgeTime(r.created_at) ?? 0, cwd }] : [];
  });
}

/** The Forge sessions of `root` (its own folder and the ones its aliases name, by Forge's workspace hash), newest first. */
export async function findForgeSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<ForgeFound> {
  const roots = folderAliases(root);
  const here = roots[0]!;
  const db = path.join(forgeBaseDir(env, process.platform, here), FORGE_DB);
  if (!(await fs.stat(db).catch(() => null))?.isFile()) return { sessions: [] };
  if (!(await sqliteReader(env))) return { sessions: [], unreadable: `Forge keeps its sessions in ${FORGE_DB} (SQLite); ${NO_SQLITE_READER}, so they are not read.` };
  try {
    return { sessions: await sessionsIn(db, roots, here, env) };
  } catch (err) {
    return { sessions: [], unreadable: `Forge's ${FORGE_DB} could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).` };
  }
}

/** Whether a file is Forge's database, for `--from-session <path>`: a SQLite file named `.forge.db`. */
export async function forgeDatabaseFile(file: string): Promise<boolean> {
  if (path.basename(file) !== FORGE_DB) return false;
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(16);
    await handle.read(buf, 0, 16, 0);
    return buf.toString('latin1').startsWith('SQLite format 3');
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/**
 * The newest session of a `.forge.db` given by path, for `root`: one that ran in `root` (or a folder inside it) when
 * the database has one, else the newest conversation in it.
 */
export async function newestForgeInDb(file: string, root: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile | undefined> {
  const here = path.resolve(root);
  const mine = (await sessionsIn(file, folderAliases(root), here, env)).sort((a, b) => b.modified - a.modified);
  if (mine[0]) return mine[0];
  const cols = await columns(file, 'conversations', env);
  if (cols.size === 0) return undefined;
  const rows = await sqliteQuery(file, `SELECT conversation_id, created_at, updated_at FROM conversations WHERE context IS NOT NULL AND context NOT LIKE '%"initiator":"agent"%'`, [], env);
  const all = rows.flatMap((r) => {
    const id = str(r.conversation_id);
    return id ? [{ agent: 'forge' as const, id, file, modified: forgeTime(r.updated_at) ?? forgeTime(r.created_at) ?? 0, cwd: here }] : [];
  });
  return all.sort((a, b) => b.modified - a.modified)[0];
}
