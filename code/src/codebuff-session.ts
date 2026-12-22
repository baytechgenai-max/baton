import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, within } from './session.js';
import type { CommandRun, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Codebuff / Freebuff sessions (CodebuffAI/freebuff, the `freebuff` CLI) for a handoff brief, read from the chat store
 * the CLI writes for each local chat.
 *
 * Written for Baton from the public source, github.com/CodebuffAI/freebuff at commit 9d361ed (HEAD, 22 Dec 2026):
 * `cli/src/project-files.ts`, `cli/src/utils/config-dir.ts`, `cli/src/utils/chat-meta.ts`, `cli/src/utils/chat-title.ts`,
 * `cli/src/utils/chat-history.ts`, `cli/src/utils/run-state-storage.ts`, `cli/src/utils/safe-json.ts`,
 * `cli/src/utils/sdk-event-handlers.ts`, `cli/src/utils/message-block-helpers.ts`, `cli/src/utils/codebuff-client.ts`,
 * `cli/src/utils/implementor-helpers.ts`, `cli/src/utils/bash-messages.ts`, `cli/src/commands/router.ts`,
 * `cli/src/utils/local-agent-registry.ts`, `sdk/src/agents/load-mcp-config.ts`, `sdk/src/agents/load-agents.ts`,
 * `sdk/src/run-state.ts`, `sdk/src/tools/` (`change-file.ts`, `apply-patch.ts`, `run-terminal-command.ts`),
 * `packages/agent-runtime/src/tools/handlers/tool/` and `common/src/tools/`. The session facts were first gathered for
 * Vibe Atlas's Codebuff reader and checked again here. Codebuff was not installed or run and no session was captured;
 * the fixtures in the tests are written from the shapes below.
 *
 * - Where: `<config dir>/projects/<project basename>/chats/<chat id>/chat-messages.json`, beside `run-state.json`,
 *   `chat-meta.json` (a sidecar summary) and `chat-title.txt`. `<config dir>` is `$FREEBUFF_CONFIG_DIR` (absolute; a
 *   relative value is invalid to the CLI and ignored here), else `~/.config/manicode` (with the environment suffix of
 *   a development build: `manicode-<NEXT_PUBLIC_CB_ENVIRONMENT>` when that variable is set to something else than
 *   `prod`); `$BATON_CODEBUFF_DIR` (Baton's own setting, for tests and unusual installs) replaces it. The project
 *   folder is the basename of the folder the CLI started in (the paths are not normalized: the folder as given and its
 *   real path are both tried). `recent-projects.json` lists folders the person switched to in the CLI; the ones inside
 *   the checkout are read too.
 * - `chat-messages.json`: a JSON array of `ChatMessage`: `{ id, variant: "user" | "ai" | "agent" | "error", content,
 *   blocks?, timestamp }` (`timestamp` is a display-only local time of day). A user message's words are `content` (or
 *   the text of its `blocks`); in restored history an AI message's words are `text` blocks (`content` is empty), where
 *   `textType: "reasoning"` is reasoning and never read. Tool blocks are `{ type: "tool", toolCallId, toolName, input,
 *   output? }`; `output` is the formatted tool result (text; for `run_terminal_command` the command's stdout+stderr, or
 *   YAML when it had none; for the person's own terminal runs, JSON of the tool result array with `exitCode`). Older
 *   builds also stored `outputRaw` (the tool result array).
 * - Tools: `write_file { path, content }`, `str_replace { path, replacements }` and `apply_patch { operation }` are
 *   the edits (`propose_write_file` / `propose_str_replace` only propose a change and write nothing); their result
 *   says `String replace applied successfully.`, `Created file successfully.`, `Overwrote file successfully.` or an
 *   error (`errorMessage`, or text starting `Error:` / `Failed `). `run_terminal_command { command }` carries an
 *   `exitCode` in its result (absent when a signal ended it; a timeout or abort has a `message` and no exit code; a
 *   background run has `processId` and `backgroundProcessStatus` and its end is not in the chat). `write_todos
 *   { todos: [{ task, completed }] }` is the plan (the whole list each time; there is no in-progress state).
 *   `ask_user { questions }` becomes an `ask-user` block when answered: `{ type: "ask-user", questions, answers?,
 *   skipped? }`; without answers or skipped it is still open. `spawn_agents` becomes `agent` blocks whose nested
 *   `blocks` hold the sub-agent's tool calls (their edits and commands count; their plan and questions are their own).
 *
 * What the chat does not have: commands the person ran in the terminal outside Codebuff (only those run through
 * Codebuff's own `!` command are in chat history), the exit code of an agent command whose output was kept (only the
 * no-output form keeps it), how a background run ended, and the outcome of a call that never got a result. Outputs,
 * file contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const EDIT = new Set(['write_file', 'str_replace', 'apply_patch']);
const RUN = 'run_terminal_command';
const PLAN = 'write_todos';
const ASK = 'ask_user';

/** Messages the edit tools return on success (implementor-helpers.ts `SUCCESSFUL_EDIT_MESSAGES`, change-file.ts, apply-patch.ts). */
const EDIT_OK = ['String replace applied successfully', 'Created file successfully', 'Created new file', 'Overwrote file successfully', 'Wrote file successfully', 'Updated file', 'Applied 1 patch operation'];

/** Top-level `key: value` lines of the YAML `formatToolOutput` writes for a JSON tool result (codebuff-client.ts). */
function yamlValue(text: string): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const lines = text.split('\n');
  let seen = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    seen = true;
    let v = m[2]!.trim();
    if (v.startsWith('|')) {
      const acc: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j]!.trim() === '' || /^\s/.test(lines[j]!)) acc.push(lines[j]!.replace(/^ {2}/, ''));
        else break;
      }
      out[m[1]!] = acc.join('\n');
    } else {
      if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
      out[m[1]!] = v;
    }
  }
  return seen ? out : undefined;
}

const VALUE_KEYS = ['exitCode', 'errorMessage', 'stdout', 'stderr', 'message', 'startingCwd', 'processId', 'backgroundProcessStatus'];

/**
 * The structured tool result behind a block, when the chat kept one: `outputRaw` (older builds), a JSON `output`
 * (the person's terminal runs and any result stored whole), or the YAML of a no-output result. Undefined for plain
 * text (stdout+stderr), where the outcome is not in the chat.
 */
export function codebuffToolValue(block: Record<string, unknown>): Record<string, unknown> | undefined {
  const raw = block.outputRaw;
  if (Array.isArray(raw)) {
    const first = raw[0];
    const v = first && typeof first === 'object' && 'value' in (first as Record<string, unknown>) ? (first as Record<string, unknown>).value : undefined;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } else if (raw && typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  const out = typeof block.output === 'string' ? block.output.trim() : '';
  if (out === '') return undefined;
  if (out.startsWith('[') || out.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(out);
      let v: unknown = parsed;
      if (Array.isArray(parsed)) {
        const first = parsed[0];
        v = first && typeof first === 'object' && 'value' in (first as Record<string, unknown>) ? (first as Record<string, unknown>).value : undefined;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if (VALUE_KEYS.some((k) => k in o)) return o;
      }
      return undefined;
    } catch {
      // plain output that happens to start with a bracket
    }
  }
  const y = yamlValue(out);
  if (y && (VALUE_KEYS.some((k) => k in y) || 'applied' in y)) return y;
  return undefined;
}

/** How an edit tool call ended, and what it did; undefined when it never got a result (nothing known written). */
function editOutcome(block: Record<string, unknown>): 'created' | 'edited' | 'deleted' | 'failed' | undefined {
  const has = block.output !== undefined || block.outputRaw !== undefined;
  if (!has) return undefined;
  const out = typeof block.output === 'string' ? block.output : '';
  const trimmed = out.trim();
  // What the raw result says, when it was kept.
  let raw: Record<string, unknown> | undefined;
  const rawSrc = block.outputRaw;
  if (Array.isArray(rawSrc) && rawSrc[0] && typeof rawSrc[0] === 'object') raw = obj(obj(rawSrc[0]).value);
  else if (rawSrc && typeof rawSrc === 'object') raw = rawSrc as Record<string, unknown>;
  if (raw && typeof raw.errorMessage === 'string' && raw.errorMessage !== '') return 'failed';
  if (raw && typeof raw.message === 'string') return editMessage(block, raw.message);
  if (trimmed === '') return undefined;
  if (/^\s*errorMessage:\s*\S/m.test(out) || /^Error:/.test(trimmed) || /^Failed /.test(trimmed)) return 'failed';
  const m = /^[ \t]*message:[ \t]*(.*)$/m.exec(out);
  let message = m ? m[1]!.trim() : trimmed;
  if (message.startsWith('"') && message.endsWith('"') && message.length >= 2) message = message.slice(1, -1);
  const ok = EDIT_OK.find((s) => message.startsWith(s));
  if (!ok && !/^[ \t]*action:[ \t]*(add|update|delete)\s*$/m.test(out) && !/^[ \t]*-[ \t]*file:/m.test(out)) return 'failed';
  return editMessage(block, ok ?? 'Applied 1 patch operation.');
}

function editMessage(block: Record<string, unknown>, message: string): 'created' | 'edited' | 'deleted' | 'failed' {
  if (!EDIT_OK.some((s) => message.startsWith(s))) return 'failed';
  const input = obj(block.input);
  const tool = str(block.toolName);
  if (tool === 'apply_patch') {
    const out = typeof block.output === 'string' ? block.output : '';
    const action = /^[ \t]*action:[ \t]*(add|update|delete)\s*$/m.exec(out)?.[1];
    const opType = str(obj(input.operation).type);
    const kind = action ?? (opType === 'create_file' ? 'add' : opType === 'delete_file' ? 'delete' : opType === 'update_file' ? 'update' : undefined);
    return kind === 'add' ? 'created' : kind === 'delete' ? 'deleted' : 'edited';
  }
  if (tool === 'write_file' && /^(Created file successfully|Created new file)/.test(message)) return 'created';
  return 'edited';
}

/** How a `run_terminal_command` call ended (see the top of this file); undefined when it never got a result. */
function runOutcome(command: string, block: Record<string, unknown>): CommandRun | undefined {
  const has = block.output !== undefined || block.outputRaw !== undefined;
  if (!has) return undefined;
  const v = codebuffToolValue(block);
  // The output is the command's own text (stdout+stderr): the chat keeps no exit code for it.
  if (!v) return { command, failed: false, unrecorded: true };
  if (typeof v.errorMessage === 'string' && v.errorMessage !== '') return { command, failed: false, unrecorded: true };
  const code = typeof v.exitCode === 'number' ? v.exitCode : typeof v.exitCode === 'string' && /^-?\d+$/.test(v.exitCode) ? Number(v.exitCode) : undefined;
  if (code !== undefined) return code === 0 ? { command, failed: false } : { command, failed: true, exit: code };
  const message = typeof v.message === 'string' ? v.message : '';
  // Killed by its timeout: failed, with no exit code of its own.
  if (/^Command timed out after \d+ seconds/.test(message)) return { command, failed: true };
  // Aborted by the person, a background run (no outcome in the chat), or anything else with no exit code.
  return { command, failed: false, unrecorded: true };
}

/** The chat id Codebuff makes for a new chat: the ISO time with colons turned into dashes (`2026-12-22T05-06-24.000Z`). */
export function codebuffChatTime(id: string): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}(?:\.\d+)?Z)$/.exec(id);
  if (!m) return undefined;
  const ms = Date.parse(`${m[1]}:${m[2]}:${m[3]}`);
  return Number.isFinite(ms) ? ms : undefined;
}

interface Ask {
  questions: string[];
}

/**
 * Walk one chat's messages, in order: the person's prompts, the plan, applied edits, the agent's commands, open
 * questions. Reasoning, outputs, file contents and sub-agents' words are never read.
 */
export function parseCodebuffMessages(messages: unknown[], cwd?: string, id?: string): SessionRecord {
  const rec = emptyRecord('codebuff');
  if (cwd) rec.cwd = cwd;
  if (id) rec.id = id;
  if (id) {
    const start = codebuffChatTime(id);
    // Only the start is known (the chat id); the messages carry no dates.
    if (start !== undefined) rec.start = start;
  }
  const base = rec.cwd ?? '.';
  const resolve = (p: string): string => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(2)) : path.resolve(base, p));
  let asks: Ask[] = [];
  let stepText = '';

  const prompt = (raw: string): void => {
    const words = raw.trim();
    if (words === '') return;
    // A slash command is the person driving the CLI, not a prompt.
    if (words.startsWith('/')) return;
    const text = promptText(words);
    if (text === undefined) return;
    rec.prompts.push(text);
    asks = [];
    stepText = '';
  };

  const userText = (msg: Record<string, unknown>): string => {
    const content = str(msg.content);
    if (content !== undefined) return content;
    return arr(msg.blocks)
      .map((b) => (obj(b).type === 'text' ? (str(obj(b).content) ?? '') : ''))
      .filter(Boolean)
      .join(' ');
  };

  const tool = (block: Record<string, unknown>, sub: boolean): void => {
    rec.toolCalls++;
    const name = str(block.toolName);
    const input = obj(block.input);
    if (name === ASK) {
      if (sub) return;
      const answered = block.output !== undefined || block.outputRaw !== undefined;
      if (/skipped|User dismissed|User has answered/i.test(typeof block.output === 'string' ? block.output : '')) return;
      if (!answered) {
        const qs = arr(input.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
        if (qs.length) asks.push({ questions: qs });
      }
      return;
    }
    if (!sub) asks = [];
    if (!name) return;
    if (EDIT.has(name)) {
      const outcome = editOutcome(block);
      if (outcome === undefined || outcome === 'failed') return;
      const p =
        str(input.path) ??
        str(obj(input.operation).path) ??
        (() => {
          const out = typeof block.output === 'string' ? block.output : '';
          const m = /^[ \t]*file:[ \t]*(.+)$/m.exec(out);
          return m ? m[1]!.trim().replace(/^"|"$/g, '') : undefined;
        })();
      if (!p) return;
      const file = resolve(p);
      const had = rec.files.get(file);
      if (outcome === 'deleted') rec.files.set(file, 'deleted');
      else if (outcome === 'created' || had === 'created') rec.files.set(file, 'created');
      else rec.files.set(file, 'edited');
    } else if (name === RUN) {
      const command = str(input.command) ?? str(input.cmd);
      if (!command) return;
      const run = runOutcome(command, block);
      if (run) rec.commands.push(run);
    } else if (name === PLAN && !sub && Array.isArray(input.todos)) {
      const plan = (input.todos as unknown[]).flatMap((t): PlanStep[] => {
        const o = obj(t);
        const step = str(o.task);
        if (!step) return [];
        return [{ step, status: o.completed === true ? 'completed' : 'pending' }];
      });
      rec.plan = plan;
      rec.planTool = PLAN;
    }
  };

  const askBlock = (block: Record<string, unknown>, sub: boolean): void => {
    rec.toolCalls++;
    if (sub) return;
    const answered = arr(block.answers).length > 0 || block.skipped === true;
    if (answered) return;
    const qs = arr(block.questions).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
    if (qs.length) asks.push({ questions: qs });
  };

  const walk = (blocks: unknown[], sub: boolean): void => {
    for (const b of blocks) {
      const block = obj(b);
      const type = str(block.type);
      if (type === 'text') {
        if (!sub && block.textType !== 'reasoning' && typeof block.content === 'string') stepText += block.content;
      } else if (type === 'tool') tool(block, sub);
      else if (type === 'ask-user') askBlock(block, sub);
      else if (type === 'agent') walk(arr(block.blocks), true);
      // tool-input, image, plan, html, agent-list, mode-divider, sponsored-proposal: not read.
    }
  };

  for (const raw of messages) {
    const msg = obj(raw);
    const variant = str(msg.variant);
    if (variant === 'user') {
      prompt(userText(msg));
    } else if (variant === 'ai') {
      const blocks = arr(msg.blocks);
      if (blocks.length > 0) walk(blocks, false);
      else if (typeof msg.content === 'string' && msg.content.trim() !== '') stepText += msg.content;
    }
  }
  addCommandFiles(rec);
  rec.questions = [...asks.flatMap((a) => a.questions), ...questionsIn(stepText)].slice(-5);
  return rec;
}

/** Parse a whole Codebuff `chat-messages.json` held in memory. */
export function parseCodebuffSession(text: string, cwd?: string, id?: string): SessionRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return parseCodebuffMessages([], cwd, id);
  }
  return parseCodebuffMessages(Array.isArray(parsed) ? parsed : [], cwd, id);
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

type Env = Record<string, string | undefined>;

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * Codebuff's config folder (`getConfigDir`): `$BATON_CODEBUFF_DIR` (Baton's own; an environment that names no home
 * folder of its own, built for a test, takes this process's, so it never reaches the real store), else
 * `$FREEBUFF_CONFIG_DIR` when it is absolute (the CLI refuses a relative one), else `~/.config/manicode` on every
 * platform, with `-<NEXT_PUBLIC_CB_ENVIRONMENT>` on a development build (when set and not `prod`).
 */
export function codebuffConfigDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, _cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ours = env.BATON_CODEBUFF_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_CODEBUFF_DIR);
  if (ours) return ours;
  const configured = env.FREEBUFF_CONFIG_DIR;
  if (configured && p.isAbsolute(configured)) return configured;
  const build = env.NEXT_PUBLIC_CB_ENVIRONMENT;
  return p.join(homeOf(env, platform), '.config', `manicode${build && build !== 'prod' ? `-${build}` : ''}`);
}

/** The first bytes of a file, as text. */
async function headText(file: string, bytes: number): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.toString('utf8', 0, bytesRead);
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Whether a chat-messages.json holds anything: a non-empty JSON array of messages (`chat-messages.json` is always an array). */
async function hasMessages(file: string): Promise<boolean> {
  const head = await headText(file, 16 * 1024);
  if (head === undefined) return false;
  const t = head.replace(/^\uFEFF/, '').trimStart();
  if (!t.startsWith('[')) return false;
  if (t.includes('"variant"')) return true;
  // Larger than the head we read: a chat with messages beyond the first block.
  const stat = await fs.stat(file).catch(() => null);
  return (stat?.size ?? 0) > 16 * 1024;
}

/** The cwd a chat directory's run-state.json names (`sessionState.fileContext.cwd`), when readable. */
async function runStateCwd(chatDir: string): Promise<string | undefined> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(chatDir, 'run-state.json'), 'utf8')) as unknown;
    const fc = obj(obj(obj(raw).sessionState).fileContext);
    return str(fc.cwd) ?? str(fc.projectRoot);
  } catch {
    return undefined;
  }
}

/** The time used to rank a chat: the newer of `chat-messages.json` and `run-state.json` (project-files.ts `getMostRecentChatDir`). */
async function chatModified(chatDir: string, messagesFile: string): Promise<number> {
  const a = await fs.stat(messagesFile).catch(() => null);
  const b = await fs.stat(path.join(chatDir, 'run-state.json')).catch(() => null);
  return Math.max(a?.mtimeMs ?? 0, b?.mtimeMs ?? 0);
}

/**
 * Whether a file is a Codebuff chat transcript (`chat-messages.json`: a JSON array of messages with `variant`); its
 * id is the chat folder's name, its folder from the sibling `run-state.json` when readable.
 */
export async function codebuffChatFile(file: string): Promise<{ id: string; cwd?: string } | undefined> {
  if (path.basename(file) !== 'chat-messages.json') return undefined;
  const text = await fs.readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return undefined;
    if (!parsed.some((m) => typeof obj(m).variant === 'string')) return undefined;
  } catch {
    return undefined;
  }
  const dir = path.dirname(file);
  const cwd = await runStateCwd(dir);
  return { id: path.basename(dir), ...(cwd ? { cwd } : {}) };
}

/** The folders `recent-projects.json` names (the ones the person switched to in the CLI). */
async function recentProjects(configDir: string): Promise<string[]> {
  try {
    const data: unknown = JSON.parse(await fs.readFile(path.join(configDir, 'recent-projects.json'), 'utf8'));
    return arr(data).flatMap((item) => {
      const p = str(obj(item).path);
      return p ? [p] : [];
    });
  } catch {
    return [];
  }
}

/**
 * The Codebuff chats that ran in `root` or a folder inside it, newest first: `<config dir>/projects/<basename of the
 * folder>/chats/<chat id>/chat-messages.json` for the checkout as given and its real path, and for each folder
 * inside it that `recent-projects.json` lists. A chat with no message is not listed.
 */
export async function findCodebuffSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const configDir = codebuffConfigDir(env);
  const folders = new Map<string, string>();
  for (const r of roots) if (!folders.has(path.basename(r))) folders.set(path.basename(r), r);
  for (const dir of await recentProjects(configDir)) {
    const abs = path.resolve(dir);
    const name = path.basename(abs);
    if (!folders.has(name) && roots.some((r) => within(abs, r))) folders.set(name, abs);
  }
  const found: SessionFile[] = [];
  for (const [name, cwd] of folders) {
    const chats = path.join(configDir, 'projects', name, 'chats');
    for (const entry of await fs.readdir(chats, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(chats, entry.name);
      const file = path.join(dir, 'chat-messages.json');
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile() || !(await hasMessages(file))) continue;
      found.push({ agent: 'codebuff', id: entry.name, file, modified: await chatModified(dir, file), cwd });
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

// ---------------------------------------------------------------------------------------------
// Reading one session

/** Read a Codebuff chat: its `chat-messages.json`; the folder from `run-state.json` when the session did not name one. */
export async function readCodebuffSession(session: SessionFile): Promise<SessionRecord> {
  const text = await fs.readFile(session.file, 'utf8');
  const rec = parseCodebuffSession(text, session.cwd, session.id);
  if (!rec.cwd) {
    const cwd = await runStateCwd(path.dirname(session.file));
    if (cwd) rec.cwd = cwd;
  }
  rec.id ||= session.id;
  return rec;
}
