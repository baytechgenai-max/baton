import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addCommandFiles, emptyRecord, folderAliases, promptText, questionsIn, span, within } from './session.js';
import type { CommandRun, FileChange, PlanStep, SessionFile, SessionRecord, StepStatus } from './session.js';

/**
 * OpenHands sessions (All-Hands-AI's open-source coding agent: its CLI and its GUI, Agent Canvas) for a handoff brief,
 * read from the events it saves for each conversation.
 *
 * Written for Baton from OpenHands's public source, at the newest release tags on 22 Dec 2026: OpenHands (Agent
 * Canvas) tag `v1.58.0` (commit c83a461, 21 Dec 2026: `scripts/dev-safe.mjs`, `bin/agent-canvas.mjs`,
 * `docker/entrypoint.sh`, `src/api/agent-server-adapter.ts`, `src/utils/mcp-config.ts`), openhands-agent-server and
 * the OpenHands SDK from github.com/OpenHands/software-agent-sdk tag `v1.73.1` (commit 4193e04, 17 Dec 2026:
 * `openhands-agent-server/openhands/agent_server/` `persistence/store.py`, `conversation_service.py`, `config.py`;
 * `openhands-sdk/openhands/sdk/conversation/{state.py,event_store.py,persistence_const.py}`, `event/*`,
 * `event/llm_convertible/*`, `skills/{skill.py,utils.py}`, `context/{agent_context.py,memory.py}`,
 * `context/prompts/sections/dynamic.py`, `profiles/resolver.py`, `conversation/impl/local_conversation.py`;
 * `openhands-tools/openhands/tools/{file_editor,terminal,grep,glob,apply_patch,planning_file_editor,task_tracker,
 * ask_user,preset/default.py}`), and the OpenHands CLI tag `1.16.0` (commit 2963442, 8 May 2026:
 * `openhands_cli/locations.py`, `stores/agent_store.py`, `setup.py`, `mcp/mcp_utils.py`, `argparsers/mcp_parser.py`).
 * The facts were first gathered for Vibe Atlas's OpenHands reader and checked again here. OpenHands was not installed
 * or run and no conversation was captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: `<conversations>/<conversation id hex>/` (32 hex characters, a UUID's `hex`): `base_state.json` (the
 *   conversation state: `workspace.working_dir`), `meta.json` (Agent Canvas only: the title, tags), and
 *   `events/event-00000-<event id>.json` (one event per file, in index order; other files there are ignored).
 *   `<conversations>` is `$OPENHANDS_CONVERSATIONS_DIR`, else `<persistence>/conversations`, `<persistence>` being
 *   `$OPENHANDS_PERSISTENCE_DIR` (taken as given: no `~`; a relative path from the current folder) or `~/.openhands`
 *   (CLI `locations.py` `get_conversations_dir` / `get_persistence_dir`). Agent Canvas keeps its own: the folder
 *   `$OH_CONVERSATIONS_PATH` names when set, else `<state dir>/dev_conversations` (`$OH_CANVAS_SAFE_STATE_DIR` or
 *   `~/.openhands/agent-canvas`) for the npm and desktop launchers (`dev-safe.mjs`) and
 *   `~/.openhands/agent-canvas/conversations` for the Docker image (`docker/entrypoint.sh`); both defaults are looked
 *   in. `$BATON_OPENHANDS_DIR` (Baton's own setting, for tests and unusual installs) replaces all of them.
 * - A conversation belongs to a folder by `base_state.json` `workspace.working_dir` (a LocalWorkspace; a
 *   DockerExecutionWorkspace's `/workspace` is not a folder on this machine), else Agent Canvas's `tags.workspace`
 *   in `meta.json` (the selected folder).
 * - Events (`kind` is the class name, `event.model_dump_json(exclude_none=True)`):
 *   - `MessageEvent` `{ source: "user" | "agent", llm_message: { content: [{ type: "text", text }] }, sender? }`: the
 *     person's prompts are `source: "user"` with no `sender` (a message relayed from another conversation carries
 *     one: not the person typing, and it does not close an `ask_user` question); the agent's text messages are its
 *     words (the last one's question sentences are open questions). Reasoning, tool calls and outputs are not read;
 *   - `ActionEvent` `{ id, tool_name, tool_call_id, action: { kind, ... } }`: one tool call;
 *   - `ObservationEvent` `{ tool_call_id, action_id, observation: { kind, content, is_error, ... } }`: its result;
 *   - `UserRejectObservation` `{ tool_call_id, action_id }`: rejected by the person or blocked by a hook (never ran);
 *   - `AgentErrorEvent` `{ action_id, error }`: the call failed validation or the scaffold (never ran);
 *   - `SystemPromptEvent`, `ConversationStateUpdateEvent`, `Condensation`, ...: not read.
 * - Tools:
 *   - `file_editor` (and `planning_file_editor`) `{ command: view | create | str_replace | insert | undo_edit, path,
 *     file_text?, old_str?, new_str?, ... }`: `view` reads. `create` makes the file; `str_replace`, `insert` and
 *     `undo_edit` edit it. A failed observation, a refused call or one with no result changed nothing. The
 *     observation carries the file before and after (`old_content`, `new_content`) and `prev_exist` (`create` sets
 *     it false); the path comes from the observation when it names one;
 *   - `apply_patch` `{ patch }` (`*** Add File:` / `*** Update File:` / `*** Delete File:`): one change per file;
 *     the observation's `commit.changes` (`add` / `update` / `delete`) when present, else the patch's sections;
 *   - `terminal` `{ command, is_input, timeout, reset }`: a command (`is_input` is input to a running process, and
 *     an empty command only reads more logs: not a run). The observation (`TerminalObservation`) has `exit_code`
 *     (also `metadata.exit_code`): 0 and no error passes; a failure is `exit_code` N with `is_error` (or N > 0); an
 *     `is_error` with `exit_code` null never ran (validation, a rejected literal command); `-1` is still running or
 *     timed out (a hard timeout's suffix `[The command timed out after N seconds.` in its content marks it failed
 *     and timed out; otherwise the outcome is not recorded); an `is_error` with `-1` is the terminal failing while
 *     the command ran (not recorded); no observation at all is not recorded either;
 *   - `task_tracker` `{ command: view | plan, task_list: [{ title, notes, status }] }`: `plan` writes the whole list
 *     (`todo` → pending, `in_progress`, `done` → completed); `view` only reads it;
 *   - `grep` `{ pattern, path?, include? }`, `glob` `{ pattern, path? }`: searches (no file changed);
 *   - `ask_user` `{ question, options, recommended?, for_conversation? }`: a question shown as a card; its result
 *     says it was shown, and the person's own next message (an answer picked on the card starts
 *     "[Answer to your question", or their own words) closes it. Shown and never answered: still open;
 *   - `finish`, browser and sub-agent tools (`task`, `delegate`): no file or command of this session's own.
 *     Delegated sub-conversations are conversations of their own (under the same folders), read like any other.
 *
 * What the record does not have: the outcome of a call whose result never came (the conversation ended while it
 * ran), of a terminal that returned no exit code, or of a command that timed out softly; edits a command wrote are
 * read from the command line only (as for every agent). Outputs, file contents and reasoning are never kept.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const EDITOR = new Set(['file_editor', 'planning_file_editor']);
const EDIT_COMMANDS = new Set(['create', 'str_replace', 'insert', 'undo_edit']);
const RUN = 'terminal';
const PLAN = 'task_tracker';
const ASK = 'ask_user';

/** A timestamp (ISO 8601; a naive one is local time, as OpenHands's `to_utc_timestamp` reads it) in Unix ms. */
function timeOf(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The text of an event's content list (`TextContent` parts). */
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  return arr(value)
    .map((part) => {
      const p = obj(part);
      return p.type === 'text' && typeof p.text === 'string' ? p.text : '';
    })
    .join('');
}

/** OpenHands's task status as Baton's (`todo` → pending, `done` → completed; the aliases it accepts too). */
function taskStatus(v: unknown): StepStatus {
  return v === 'done' || v === 'completed' ? 'completed' : v === 'in_progress' ? 'in_progress' : 'pending';
}

interface Call {
  name: string;
  action: Record<string, unknown> | null;
  at?: number;
  /** The `observation` of its `ObservationEvent`. */
  observation?: Record<string, unknown>;
  /** The person or a hook rejected it (never ran). */
  rejected?: boolean;
  /** The scaffold answered with an `AgentErrorEvent` (never ran). */
  agentError?: boolean;
  /** The `file_editor` command (`view`, `create`, ...). */
  command?: string;
}

/**
 * An OpenHands conversation, one event at a time: {@link event} for each of its `events/event-*.json` objects (in
 * index order), then {@link finish}.
 */
export class OpenHandsSession {
  readonly rec = emptyRecord('openhands');
  private readonly calls: Call[] = [];
  private readonly byActionId = new Map<string, Call>();
  private readonly byToolCallId = new Map<string, Call>();
  private asks: { call: Call; question: string }[] = [];
  private lastAssistantText = '';

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  private resolve(p: string): string {
    const base = this.rec.cwd ?? '.';
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
    return path.resolve(base, p);
  }

  /** One event object; false when it is not an OpenHands event this reads. */
  event(value: unknown): boolean {
    const e = obj(value);
    const kind = str(e.kind);
    if (!kind) return false;
    const at = timeOf(e.timestamp);
    switch (kind) {
      case 'MessageEvent': {
        const source = e.source;
        const text = contentText(obj(e.llm_message).content).trim();
        if (source === 'user') {
          span(this.rec, at);
          // A message relayed from another conversation is not the person typing, and does not answer a question.
          if (typeof e.sender === 'string' && e.sender !== '') return true;
          if (text === '') return false;
          // The person's own message closes any question the agent asked.
          this.asks = [];
          this.lastAssistantText = '';
          // A slash command is the person driving OpenHands, not a prompt.
          if (text.startsWith('/')) return true;
          const prompt = promptText(text);
          if (prompt !== undefined) this.rec.prompts.push(prompt);
          return true;
        }
        if (source === 'agent') {
          span(this.rec, at);
          if (text !== '') this.lastAssistantText = text;
          return true;
        }
        return false;
      }
      case 'ActionEvent': {
        const name = str(e.tool_name);
        if (!name) return false;
        span(this.rec, at);
        const actionValue = e.action;
        const action = actionValue && typeof actionValue === 'object' && !Array.isArray(actionValue) ? (actionValue as Record<string, unknown>) : null;
        const call: Call = { name, action, ...(at !== undefined ? { at } : {}) };
        if (EDITOR.has(name) && action) call.command = str(action.command);
        this.calls.push(call);
        const id = str(e.id);
        if (id) this.byActionId.set(id, call);
        const toolCallId = str(e.tool_call_id);
        if (toolCallId) this.byToolCallId.set(toolCallId, call);
        if (name === ASK && action) {
          const question = str(action.question);
          if (question) this.asks.push({ call, question });
        }
        return true;
      }
      case 'ObservationEvent': {
        const call = this.lookup(e);
        if (!call) return false;
        call.observation = obj(e.observation);
        span(this.rec, at);
        return true;
      }
      case 'UserRejectObservation': {
        const call = this.lookup(e);
        if (!call) return false;
        call.rejected = true;
        span(this.rec, at);
        return true;
      }
      case 'AgentErrorEvent': {
        const call = this.lookup(e);
        if (!call) return false;
        call.agentError = true;
        span(this.rec, at);
        return true;
      }
      default:
        return false;
    }
  }

  private lookup(e: Record<string, unknown>): Call | undefined {
    const toolCallId = str(e.tool_call_id);
    if (toolCallId) {
      const call = this.byToolCallId.get(toolCallId);
      if (call) return call;
    }
    const actionId = str(e.action_id);
    return actionId ? this.byActionId.get(actionId) : undefined;
  }

  private file(file: string, change: FileChange): void {
    const had = this.rec.files.get(file);
    const next: FileChange = change === 'deleted' ? 'deleted' : had === 'created' || change === 'created' ? 'created' : 'edited';
    this.rec.files.set(file, next);
  }

  finish(): SessionRecord {
    const rec = this.rec;
    for (const call of this.calls) {
      rec.toolCalls++;
      span(rec, call.at);
      const action = call.action;
      const obs = call.observation;
      const failed = call.rejected === true || call.agentError === true || obs === undefined || obs.is_error === true;
      if (EDITOR.has(call.name)) {
        const command = call.command;
        const written = action ? str(action.path) : undefined;
        if (!command || !written || command === 'view' || !EDIT_COMMANDS.has(command)) continue;
        // Refused, failed, or no result (the conversation ended first): nothing is known to be written.
        if (failed || !obs) continue;
        const named = str(obs.path) ?? written;
        const file = this.resolve(named);
        const created = command === 'create' || obs.prev_exist === false;
        this.file(file, created ? 'created' : 'edited');
      } else if (call.name === 'apply_patch') {
        if (!action || failed || !obs) continue;
        for (const change of patchChanges(action, obs, (p) => this.resolve(p))) this.file(change.path, change.change);
      } else if (call.name === RUN) {
        const command = action ? str(action.command) : undefined;
        if (!command || action?.is_input === true) continue;
        // Refused or never validated: it never ran.
        if (call.rejected === true || call.agentError === true) continue;
        const run = runEnd(command, obs);
        if (run) rec.commands.push(run);
      } else if (call.name === PLAN) {
        if (!action || action.command !== 'plan' || failed || !obs) continue;
        const list = arr(obs.task_list).length > 0 ? arr(obs.task_list) : arr(action.task_list);
        rec.plan = list.flatMap((t): PlanStep[] => {
          const step = str(obj(t).title);
          return step ? [{ step, status: taskStatus(obj(t).status) }] : [];
        });
        rec.planTool = PLAN;
      }
    }
    addCommandFiles(rec);
    const open = this.asks.filter((a) => {
      const call = a.call;
      const obs = call.observation;
      return call.rejected !== true && call.agentError !== true && obs !== undefined && obs.is_error !== true;
    });
    // Pending is the latest question shown (an earlier one was answered or set aside; a card that never showed is not open).
    const pending = open[open.length - 1];
    rec.questions = [...(pending ? [pending.question] : []), ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

/** How a `terminal` call ended (see the top of this file); undefined when it never ran. */
function runEnd(command: string, obs: Record<string, unknown> | undefined): CommandRun | undefined {
  const unrecorded: CommandRun = { command, failed: false, unrecorded: true };
  if (!obs) return unrecorded;
  const output = contentText(obs.content);
  const metadata = obj(obs.metadata);
  if (obs.is_error === true) {
    if (typeof obs.exit_code === 'number' && obs.exit_code >= 0) return { command, failed: true, exit: obs.exit_code };
    // -1: the terminal ran it and failed without an exit code (unresponsive terminal, tmux error).
    if (obs.exit_code === -1) return unrecorded;
    // Validation, a rejected literal command, or no terminal: it never ran.
    return undefined;
  }
  const code = typeof obs.exit_code === 'number' ? obs.exit_code : typeof metadata.exit_code === 'number' ? metadata.exit_code : undefined;
  if (code === 0) return { command, failed: false };
  if (code !== undefined && code > 0) return { command, failed: true, exit: code };
  if (/\[The command timed out after .* seconds\./.test(output)) return { command, failed: true };
  return unrecorded;
}

/** `apply_patch`'s changes: one per file, from the observation's `commit.changes` when present, else the patch text. */
function patchChanges(action: Record<string, unknown>, obs: Record<string, unknown>, resolve: (p: string) => string): { path: string; change: FileChange }[] {
  const changes = obj(obj(obs.commit).changes);
  const entries = Object.entries(changes);
  if (entries.length > 0) {
    const out: { path: string; change: FileChange }[] = [];
    for (const [key, value] of entries) {
      const type = str(obj(value).type);
      if (!type) continue;
      out.push({ path: resolve(key), change: type === 'add' ? 'created' : type === 'delete' ? 'deleted' : 'edited' });
    }
    return out;
  }
  const patch = typeof action.patch === 'string' ? action.patch : '';
  const out: { path: string; change: FileChange }[] = [];
  for (const row of patch.split(/\r?\n/)) {
    const marker = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(row);
    if (!marker) continue;
    const file = marker[2]!.trim();
    if (!file) continue;
    out.push({ path: resolve(file), change: marker[1] === 'Add' ? 'created' : marker[1] === 'Delete' ? 'deleted' : 'edited' });
  }
  return out;
}

/** Parse an OpenHands conversation's events held in memory (tests, small conversations). */
export function parseOpenHandsSession(events: readonly unknown[], cwd?: string): SessionRecord {
  const parser = new OpenHandsSession(cwd);
  for (const event of events) parser.event(event);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding conversations on disk

type Env = Record<string, string | undefined>;

const CONVERSATION_ID = /^[0-9a-f]{32}$/i;
const EVENT_FILE = /^event-(\d+)-.+\.json$/;

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** An env path as OpenHands reads it: taken as given (no `~`), a relative path from `cwd`. */
function envDir(p: path.PlatformPath, value: string, cwd: string): string {
  return p.isAbsolute(value) ? value : p.resolve(cwd, value);
}

/**
 * The folders OpenHands keeps its conversations in, for this machine (see the top of this file):
 * - `$BATON_OPENHANDS_DIR` (Baton's own; an environment that names no home folder of its own, built for a test, takes
 *   this process's, so it never reaches the real ~/.openhands): that folder only;
 * - the CLI's: `$OPENHANDS_CONVERSATIONS_DIR`, else `<persistence>/conversations` (`$OPENHANDS_PERSISTENCE_DIR` or
 *   `~/.openhands`);
 * - Agent Canvas's: `$OH_CONVERSATIONS_PATH` when set, else `<state>/dev_conversations` (`$OH_CANVAS_SAFE_STATE_DIR`
 *   or `~/.openhands/agent-canvas`) and `~/.openhands/agent-canvas/conversations` (Docker).
 */
export function openhandsConversationDirs(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string[] {
  const ours = env.BATON_OPENHANDS_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_OPENHANDS_DIR);
  if (ours) return [ours];
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const out: string[] = [];
  const add = (dir: string): void => {
    if (!out.includes(dir)) out.push(dir);
  };
  if (env.OPENHANDS_CONVERSATIONS_DIR) add(envDir(p, env.OPENHANDS_CONVERSATIONS_DIR, cwd));
  const persistence = env.OPENHANDS_PERSISTENCE_DIR ? envDir(p, env.OPENHANDS_PERSISTENCE_DIR, cwd) : p.join(home, '.openhands');
  add(p.join(persistence, 'conversations'));
  if (env.OH_CONVERSATIONS_PATH) {
    add(envDir(p, env.OH_CONVERSATIONS_PATH, cwd));
  } else {
    const state = env.OH_CANVAS_SAFE_STATE_DIR ? envDir(p, env.OH_CANVAS_SAFE_STATE_DIR, cwd) : p.join(home, '.openhands', 'agent-canvas');
    add(p.join(state, 'dev_conversations'));
    add(p.join(home, '.openhands', 'agent-canvas', 'conversations'));
  }
  return out;
}

/** Reads and parses a JSON file, or undefined. */
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The event files of a conversation folder, in index order (their numeric name). */
async function eventFiles(conversationDir: string): Promise<{ file: string; index: number }[]> {
  const dir = path.join(conversationDir, 'events');
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const out: { file: string; index: number }[] = [];
  for (const name of names) {
    const m = EVENT_FILE.exec(name);
    if (m) out.push({ file: path.join(dir, name), index: Number(m[1]) });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** The newest event file's mtime, in Unix ms (0 when none). */
async function modifiedAt(conversationDir: string): Promise<number> {
  let newest = 0;
  for (const { file } of await eventFiles(conversationDir)) {
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile() && stat.mtimeMs > newest) newest = stat.mtimeMs;
  }
  return newest;
}

/** The folder a conversation ran in: `workspace.working_dir` of a LocalWorkspace, else Agent Canvas's `workspace` tag. */
async function conversationFolder(conversationDir: string): Promise<string | undefined> {
  const state = obj(await readJson(path.join(conversationDir, 'base_state.json')));
  const workspace = obj(state.workspace);
  const workingDir = str(workspace.working_dir);
  if (workingDir && (workspace.kind === undefined || workspace.kind === 'LocalWorkspace')) return workingDir;
  const meta = obj(await readJson(path.join(conversationDir, 'meta.json')));
  const tagged = str(obj(meta.tags).workspace);
  if (tagged && path.isAbsolute(tagged)) return tagged;
  return undefined;
}

/** The conversation folder of an event file (`<conversation>/events/event-*.json`), or undefined when it is not one. */
async function conversationOfEventFile(file: string): Promise<string | undefined> {
  const dir = path.dirname(file);
  if (path.basename(dir) !== 'events') return undefined;
  const folder = path.dirname(dir);
  if (!(await eventFiles(folder)).some((e) => e.file === file)) return undefined;
  const value = obj(await readJson(file));
  return typeof value.kind === 'string' && typeof value.timestamp === 'string' && typeof value.source === 'string' && typeof value.id === 'string' ? folder : undefined;
}

/** One conversation folder as a {@link SessionFile}, when it holds events and ran in one of `roots`. */
async function sessionIn(conversationDir: string, roots: readonly string[], id: string): Promise<SessionFile | undefined> {
  if ((await eventFiles(conversationDir)).length === 0) return undefined;
  const folder = await conversationFolder(conversationDir);
  if (!folder) return undefined;
  const resolved = path.resolve(folder);
  const real = await fs.realpath(resolved).catch(() => resolved);
  // The deepest matching root: a conversation that ran in a folder inside the checkout names that folder.
  const root = roots
    .filter((r) => within(resolved, r) || within(real, r))
    .sort((a, b) => b.length - a.length)[0];
  if (!root) return undefined;
  const modified = await modifiedAt(conversationDir);
  return { agent: 'openhands', id, file: conversationDir, modified, cwd: resolved };
}

/**
 * The OpenHands conversations that ran in `root` or a folder inside it, newest first: the CLI's and Agent Canvas's
 * conversation folders, each conversation naming its folder in `base_state.json` (or `meta.json`'s workspace tag).
 */
export async function findOpenHandsSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const found = new Map<string, SessionFile>();
  for (const dir of openhandsConversationDirs(env)) {
    for (const entry of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!CONVERSATION_ID.test(entry)) continue;
      const conversationDir = path.join(dir, entry);
      const stat = await fs.stat(conversationDir).catch(() => null);
      if (!stat?.isDirectory()) continue;
      const session = await sessionIn(conversationDir, roots, entry);
      if (session && !found.has(session.file)) found.set(session.file, session);
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified);
}

/**
 * A path named on the command line, when it is an OpenHands conversation: its folder (holds `events/event-*.json`),
 * or one of its event files (a JSON object with `kind`, `timestamp`, `source` and `id`). The session's `file` is the
 * conversation folder.
 */
export async function openhandsConversationAt(file: string, root: string): Promise<SessionFile | undefined> {
  const resolved = path.resolve(file);
  const info = await fs.stat(resolved).catch(() => null);
  if (!info) return undefined;
  let conversationDir: string | undefined;
  if (info.isDirectory()) {
    if ((await eventFiles(resolved)).length > 0) conversationDir = resolved;
  } else if (info.isFile() && resolved.endsWith('.json')) {
    conversationDir = await conversationOfEventFile(resolved);
  }
  if (!conversationDir) return undefined;
  const modified = await modifiedAt(conversationDir);
  const cwd = (await conversationFolder(conversationDir)) ?? path.resolve(root);
  return { agent: 'openhands', id: path.basename(conversationDir), file: conversationDir, modified, cwd };
}

/** Read an OpenHands conversation: its `events/event-*.json` in index order. */
export async function readOpenHandsSession(session: SessionFile): Promise<SessionRecord> {
  const folder = await conversationFolder(session.file);
  const cwd = session.cwd ?? folder ?? '.';
  const parser = new OpenHandsSession(cwd);
  for (const { file } of await eventFiles(session.file)) {
    const value = await readJson(file);
    if (value !== undefined) parser.event(value);
  }
  const rec = parser.finish();
  rec.id ||= session.id;
  return rec;
}
