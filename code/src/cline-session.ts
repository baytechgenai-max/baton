import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isSdkMessagesFile, isoMs, readSdkSession, sdkManifestCwd, sdkSessions } from './cline-sdk-store.js';
import { addCommandFiles, emptyRecord, folderAliases, patchFiles, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Cline sessions (the VS Code extension `saoudrizwan.claude-dev`, and the standalone/CLI build that
 * shares its storage) for a handoff brief, read from the files Cline keeps for each task.
 *
 * Adapted from Vibe Atlas's reader (`backend/src/cline-session.ts`, same authors, MIT), which maps the
 * same files for its recap. The layout and shapes are Cline's own, read in its public source,
 * github.com/cline/cline, tag `v3.88.1` (commit 4bb93ee, 2026-06-07, the last release before the SDK
 * rewrite that 4.x moved new tasks to); nothing was run and no Cline task was captured:
 *
 * - `apps/vscode/src/core/storage/disk.ts`: `tasks/<taskId>` under the global storage,
 *   `api_conversation_history.json`, `ui_messages.json` (`claude_messages.json` is its older name),
 *   `state/taskHistory.json`;
 * - `apps/vscode/src/shared/ExtensionMessage.ts` (`ClineMessage`: `ts`, `type`, `ask` / `say`, `text`,
 *   `conversationHistoryIndex`; `ClineSayTool`), `shared/HistoryItem.ts` (`cwdOnTaskInitialization`),
 *   `shared/tools.ts` (the tool names);
 * - `core/task/tools/utils/ToolResultUtils.ts` and `core/task/tools/handlers/*` (a result is a
 *   `tool_result` block, or a text block headed `[<tool> for '<path>'] Result:`; `ask_followup_question`
 *   `{ question, options }` answers with `<answer>...</answer>`, `plan_mode_respond { response }` with
 *   `<user_message>...</user_message>`, `attempt_completion { result }`);
 * - `core/task/focus-chain/*`: Cline's own to-do list, the "focus chain": the model passes it as the
 *   `task_progress` parameter of any tool call, a markdown checklist (`- [ ] item`, `- [x] item`), and
 *   the UI shows it as a `say: "task_progress"` message;
 * - `integrations/terminal/CommandOrchestrator.ts`: a command's result opens with `Command executed
 *   successfully (exit code 0).`, `Command failed with exit code N.`, `Command terminated by signal S.`,
 *   `Command executed.` (no exit code known), `Command is still running in the user's terminal.` or
 *   `Command cancelled.`;
 * - `core/task/message-state.ts`: every UI message gets `conversationHistoryIndex`, the index of the last
 *   API message when it was added, so the assistant message at `i` is the one the UI messages with
 *   index `i - 1` belong to; `core/task/index.ts`: the first user message holds
 *   `# Current Working Directory (<folder>) Files`; `standalone/vscode-context.ts`: the standalone build
 *   keeps the same files in `$CLINE_DIR/data` (`~/.cline/data`).
 *
 * Where: VS Code's `<user data>/User/globalStorage/saoudrizwan.claude-dev` (user data: macOS
 * `~/Library/Application Support/Code`, Linux `$XDG_CONFIG_HOME` or `~/.config` + `/Code`, Windows
 * `%APPDATA%\Code`; also `Code - Insiders`, `VSCodium`, `Cursor`, `Windsurf`), and `~/.cline/data`
 * (`$CLINE_DATA_DIR`, else `$CLINE_DIR/data`). `BATON_CLINE_DIR` (ours) replaces all of them with one
 * data folder:
 *
 *     <storage>/tasks/<taskId>/api_conversation_history.json   Anthropic messages: what the model asked for and got
 *     <storage>/tasks/<taskId>/ui_messages.json                what the extension showed (with times)
 *     <storage>/state/taskHistory.json                         [{ id, ts, task, cwdOnTaskInitialization, ... }]
 *
 * Read: the plan = the last focus chain (the UI's `task_progress` message, else the last
 * `task_progress` of a tool call that ran; `[x]` done, `[ ]` to do: Cline has no "in progress" mark, so
 * none is guessed). Cline's plan mode answers in prose (`plan_mode_respond`), which is not a list of
 * steps and is not turned into one. Files: `write_to_file`, `replace_in_file`, `apply_patch` (Codex's
 * envelope) and `new_rule`, once they succeeded (a file Cline's UI message calls `newFileCreated` is new).
 * Questions: `ask_followup_question` calls nobody answered (the task stopped while it waited, was
 * interrupted, or ran in YOLO mode, which answers for the person), and question sentences in a last
 * `plan_mode_respond` / `attempt_completion` that got no reply. Commands: `execute_command`, with the exit
 * code Cline writes at the head of the result; `Command executed.` (no exit code), a command still
 * running or cancelled, and a call with no result are "outcome not recorded by Cline"; a refused command
 * never ran; a command killed by a signal failed, with no exit code. Prompts: the task and the person's
 * later messages (UI `task` / `user_feedback`). Outputs, file contents and reasoning are never kept.
 *
 * Cline 4.x keeps its own new sessions elsewhere (`<data>/db/sessions.db`, `<data>/sessions/<id>/`, SDK-shaped
 * messages): where is in `cline-sdk-store.ts` (tag `v4.1.30`), and what the SDK's tools mean is read by
 * `ClineSession.sdk` below (`sdk/packages/core/src/extensions/tools/{constants,schemas,definitions}.ts`):
 * `editor` (a new file when it has no `old_text` and no `insert_line`), `apply_patch`, `run_commands` (one
 * result per command: `Command exited with code N` is its exit code, a signal or a timeout fails it with no
 * code, `is_error` or a command that did not start means it never ran, a missing result or a result that
 * is not per command is "not recorded"), `ask_question` `{ question, options }`. The 4.x SDK has no to-do or
 * focus-chain tool, so a 4.x session has no plan of its own; a task carried over from 3.x keeps the
 * `task_progress` of its old calls, and that is read as before. A 4.x session and the 3.x task it carries
 * over have one id: the 3.x task is not listed beside it.
 *
 * Not read: checkpoints, sub-agents of 3.x (`use_subagents`), MCP tool calls and browser actions; a 4.x
 * session kept under the CLI's `--config <dir>` (nothing in the environment names it).
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Every `ClineDefaultTool`: the XML tags the older prompt used for a call. */
const TOOLS = new Set([
  'ask_followup_question',
  'attempt_completion',
  'execute_command',
  'replace_in_file',
  'read_file',
  'write_to_file',
  'search_files',
  'list_files',
  'list_code_definition_names',
  'browser_action',
  'use_mcp_tool',
  'access_mcp_resource',
  'load_mcp_documentation',
  'new_task',
  'plan_mode_respond',
  'act_mode_respond',
  'focus_chain',
  'web_fetch',
  'web_search',
  'condense',
  'summarize_task',
  'report_bug',
  'new_rule',
  'apply_patch',
  'generate_explanation',
  'use_skill',
  'use_subagents',
]);
const EDIT = new Set(['write_to_file', 'replace_in_file', 'new_rule']);

interface Call {
  /** `tool_use.id`; none for a call read from XML. */
  id?: string;
  name: string;
  input: Record<string, unknown>;
  /** The index of the assistant message in the API file. */
  turn: number;
  /** The result text, without Cline's `[tool for 'x'] Result:` heading. */
  result?: string;
  /** 4.x: the input as the model gave it (a string or an array for some tools). */
  raw?: unknown;
  /** 4.x: the SDK's tools return one result per file, command or query. */
  ops?: Op[];
  /** 4.x: the tool did not run (skipped, unknown, or it threw): `is_error` on the result block. */
  isError?: boolean;
}

/** One entry of what an SDK tool returns: `ToolOperationResult` (`core/src/extensions/tools/types.ts`). */
interface Op {
  query: string;
  result: string;
  error?: string;
  success: boolean;
}

const asOps = (value: unknown): Op[] | undefined => {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : undefined;
  if (!list || list.length === 0 || !list.every((o) => typeof obj(o).success === 'boolean')) return undefined;
  return list.map((raw) => {
    const o = obj(raw);
    const result = typeof o.result === 'string' ? o.result : o.result === undefined || o.result === null ? '' : JSON.stringify(o.result);
    return { query: typeof o.query === 'string' ? o.query : '', result, ...(str(o.error) ? { error: String(o.error) } : {}), success: o.success === true };
  });
};

/**
 * A 4.x `tool_result` block's content (`agent-message-codec.ts`, `persisted-tool-result-content.ts`): what a
 * tool returned is kept as is when it is a string or an array (`read_files`, `run_commands` and
 * `search_codebase` return an array of `ToolOperationResult`), else as its JSON text (`editor` and
 * `apply_patch` return one); a task carried over from 3.x keeps its text.
 */
function sdkResult(content: unknown): { ops?: Op[]; text: string } {
  const ops = asOps(content);
  if (ops) return { ops, text: ops.map((o) => o.error ?? o.result).join('\n') };
  if (Array.isArray(content)) return sdkResult(blockText(content));
  if (typeof content !== 'string') return { text: '' };
  const head = content.trimStart()[0];
  if (head === '{' || head === '[') {
    try {
      const parsed: unknown = JSON.parse(content);
      const inner = asOps(parsed);
      if (inner) return { ops: inner, text: inner.map((o) => o.error ?? o.result).join('\n') };
      if (Array.isArray(parsed) && parsed.every((b) => obj(b).type === 'text')) return { text: blockText(parsed) };
    } catch {
      // plain text that starts with a bracket
    }
  }
  return { text: content };
}

/** The command lines a `run_commands` call names (strings, `{ command, args }`, or a list of them). */
function commandLines(raw: unknown): string[] {
  const out: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.trim()) out.push(value);
    } else if (Array.isArray(value)) value.forEach(add);
    else {
      const o = obj(value);
      if (typeof o.command === 'string' && o.command.trim()) {
        const args = arr(o.args).filter((a): a is string => typeof a === 'string');
        out.push(args.length > 0 ? [o.command, ...args.map((a) => (/[\s"]/u.test(a) ? JSON.stringify(a) : a))].join(' ') : o.command);
      } else if (typeof o.cmd === 'string') out.push(o.cmd);
      else if (o.commands !== undefined) add(o.commands);
    }
  };
  add(raw);
  return out;
}

/** A result's `query` is the command cut to 200 characters: the whole command is in the call. */
function fullCommand(query: string, given: readonly string[]): string {
  const cut = query.indexOf(' ... [command truncated:');
  if (cut < 0) return query;
  const head = query.slice(0, cut);
  return given.find((c) => c.startsWith(head)) ?? head;
}

/** What the person typed in a 4.x user message: its `<user_input>` / `<user_command>` wrapper and `<mode_notice>`s taken off (`shared/src/prompt/format.ts`), or a carried-over `<task>` / `<feedback>`. */
export function clinePrompt(text: string): string {
  const between = (source: string, open: RegExp, close: string): string | undefined => {
    const start = open.exec(source);
    if (!start) return undefined;
    const from = start.index + start[0].length;
    const end = source.indexOf(close, from);
    return source.slice(from, end < 0 ? undefined : end);
  };
  const task = between(text, /<task>\s*/, '</task>') ?? between(text, /<feedback>\s*/, '</feedback>');
  if (task !== undefined) return task.trim();
  let rest = text;
  for (let start = rest.indexOf('<mode_notice>'); start !== -1; start = rest.indexOf('<mode_notice>')) {
    const end = rest.indexOf('</mode_notice>', start);
    if (end === -1) break;
    rest = rest.slice(0, start) + rest.slice(end + '</mode_notice>'.length);
  }
  const input = between(rest, /<user_input\b[^>]*>/, '</user_input>');
  if (input !== undefined) return input.trim();
  const slash = /<user_command\s+slash="([^"]+)"[^>]*>/.exec(rest);
  if (slash) return `/${slash[1]} ${(between(rest, /<user_command\b[^>]*>/, '</user_command>') ?? '').trim()}`.trim();
  return rest.trim();
}

/** The text of a result block's content: a string or text blocks. */
function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((b) => (obj(b).type === 'text' ? (str(obj(b).text) ?? '') : ''))
    .join('\n');
}

/** `[write_to_file for 'a.ts'] Result:\n...`: the heading Cline puts on a result, and what follows it. */
const RESULT_HEAD = /^\[([a-z_]+)(?: for [\s\S]*?)?\] Result:[ \t]*\n?/;

/** The calls an assistant message writes as XML (the older prompt): `<tool><param>value</param></tool>`. */
function xmlCalls(text: string, turn: number): Call[] {
  const out: Call[] = [];
  const open = /<([a-z_]+)>/g;
  let at = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const name = m[1]!;
    if (!TOOLS.has(name) || m.index < at) continue;
    const close = text.indexOf(`</${name}>`, open.lastIndex);
    const body = text.slice(open.lastIndex, close < 0 ? text.length : close);
    at = close < 0 ? text.length : close + name.length + 3;
    const input: Record<string, unknown> = {};
    for (const key of ['path', 'content', 'diff', 'command', 'input', 'question', 'response', 'result', 'task_progress']) {
      const start = body.indexOf(`<${key}>`);
      if (start < 0) continue;
      const from = start + key.length + 2;
      // File text may hold the closing tag itself: the last one closes it, as Cline's own parser reads it.
      const end = key === 'content' || key === 'diff' || key === 'input' ? body.lastIndexOf(`</${key}>`) : body.indexOf(`</${key}>`, from);
      input[key] = body.slice(from, end < from ? body.length : end).replace(/^\n/, '').replace(/\n$/, '');
    }
    out.push({ name, input, turn });
  }
  return out;
}

/** A tool result that says the tool did not do its work: an error, a refusal, a call skipped after one. */
function refused(text: string): boolean {
  return /^(?:The tool execution failed with the following error:|The user denied this operation\.|Skipping tool due to user rejecting|Tool was interrupted and not executed|Access to [\s\S]{1,500} is blocked by the \.clineignore)/.test(text.trimStart());
}

/** A result no person wrote: Cline's own reply in YOLO mode, which does not wait for anyone. */
function autoAnswered(text: string): boolean {
  return /^(?:\[YOLO MODE: User input is not available|\[Go ahead and execute\.\])/.test(text.trimStart());
}

/** The focus chain's items (`- [ ]`, `- [x]`, with Cline's own spacing tolerance) as plan steps. */
export function focusChain(text: string): PlanStep[] {
  const out: PlanStep[] = [];
  for (const line of text.split('\n')) {
    const m = /^-\s*\[([ xX])\]\s*(.+)$/.exec(line.trim());
    if (m) out.push({ step: m[2]!.trim(), status: m[1] === ' ' ? 'pending' : 'completed' });
  }
  return out;
}

/** The folder `# Current Working Directory (<folder>) Files` of a first user message names. */
export function clineCwd(text: string): string | undefined {
  return /# Current Working Directory \(((?:\/|[A-Za-z]:[\\/]|\\\\)[^)\n]*)\) Files/.exec(text)?.[1];
}

/** One Cline task: its UI file ({@link ui}), its API file ({@link api}), then {@link finish}. */
export class ClineSession {
  readonly rec = emptyRecord('cline');
  /** The folder the first message names. */
  startCwd?: string;
  private base?: string;
  private readonly calls: Call[] = [];
  /** Per assistant message: the paths the UI called new files. */
  private readonly created = new Map<number, Set<string>>();
  private uiPrompts: string[] = [];
  private progress?: string;
  private apiPrompts: string[] = [];
  /** 4.x: what the model last said, when nothing followed it (the conversation's last message is its own text). */
  private tail?: string;

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = this.base = cwd;
  }

  private resolve(p: string): string {
    return path.resolve(this.base ?? '.', p);
  }

  /** `ui_messages.json`: the times, the person's messages, the focus chain, and the files reported as newly created. */
  ui(messages: unknown): void {
    for (const raw of arr(messages)) {
      const m = obj(raw);
      span(this.rec, num(m.ts));
      if (m.type === 'say' && (m.say === 'task' || m.say === 'user_feedback') && typeof m.text === 'string') this.uiPrompts.push(m.text);
      if (m.type === 'say' && m.say === 'task_progress' && typeof m.text === 'string' && focusChain(m.text).length > 0) this.progress = m.text;
      const index = num(m.conversationHistoryIndex);
      if (index !== undefined && (m.say === 'tool' || m.ask === 'tool') && typeof m.text === 'string' && m.text.startsWith('{')) {
        try {
          const tool = obj(JSON.parse(m.text));
          const file = str(tool.path);
          if (file && tool.tool === 'newFileCreated') {
            // The assistant message answering the user message at `index` is the next one.
            let set = this.created.get(index + 1);
            if (!set) this.created.set(index + 1, (set = new Set()));
            set.add(file);
          }
        } catch {
          // a partial message's text may be cut off
        }
      }
    }
  }

  /** `api_conversation_history.json`: the calls and their results. */
  api(messages: unknown): void {
    const list = arr(messages).map(obj);
    list.forEach((message, index) => {
      const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : arr(message.content).map(obj);
      if (message.role === 'assistant') {
        for (const block of content) {
          if (block.type === 'tool_use' && str(block.name)) this.calls.push({ id: str(block.id), name: String(block.name), input: obj(block.input), turn: index });
          else if (block.type === 'text' && typeof block.text === 'string' && block.text.includes('<')) this.calls.push(...xmlCalls(block.text, index));
        }
        return;
      }
      if (message.role !== 'user') return;
      for (const block of content) {
        const text = block.type === 'text' && typeof block.text === 'string' ? block.text : '';
        const task = /^<task>\s*([\s\S]*?)\s*<\/task>/.exec(text)?.[1];
        const feedback = /<feedback>\s*([\s\S]*?)\s*<\/feedback>/.exec(text)?.[1];
        if (task) this.apiPrompts.push(task);
        else if (feedback) this.apiPrompts.push(feedback);
      }
      // The results of the assistant message before this one.
      const mine = this.calls.filter((c) => c.turn === index - 1 && c.result === undefined);
      if (mine.length === 0) return;
      const headed: { name: string; text: string }[] = [];
      for (const block of content) {
        if (block.type === 'tool_result') {
          const text = blockText(block.content).replace(RESULT_HEAD, '');
          const call = mine.find((c) => c.id !== undefined && c.id === block.tool_use_id);
          if (call) call.result = text;
        } else if (block.type === 'text' && typeof block.text === 'string') {
          const head = RESULT_HEAD.exec(block.text);
          if (head) headed.push({ name: head[1]!, text: block.text.slice(head[0].length) });
        }
      }
      // A call with no `tool_use_id` result (an XML call, or the id lost): its result is the text
      // block headed `[tool ...] Result:`, in order.
      for (const call of mine) {
        if (call.result !== undefined) continue;
        const at = headed.findIndex((h) => h.name === call.name);
        if (at >= 0) call.result = headed.splice(at, 1)[0]!.text;
      }
    });
    const first = obj(list[0]);
    const text = typeof first.content === 'string' ? first.content : arr(first.content).map((b) => str(obj(b).text) ?? '').join('\n');
    const cwd = clineCwd(text);
    if (cwd) {
      this.startCwd = cwd;
      this.rec.cwd ??= cwd;
      this.base = cwd;
    }
  }

  /**
   * A 4.x session's messages (`<id>.messages.json`): `tool_use` blocks in assistant messages and their
   * `tool_result` blocks, matched by id, with the message `ts` (ms) as the time. `person` is false for a
   * sub-agent's, whose first message is its task, not the person's prompt.
   */
  sdk(messages: unknown, person = true): void {
    const byId = new Map<string, Call>();
    const list = arr(messages).map(obj);
    list.forEach((message, index) => {
      span(this.rec, num(message.ts));
      const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : arr(message.content).map(obj);
      for (const block of content) {
        if (block.type === 'tool_use' && str(block.name)) {
          const call: Call = { id: str(block.id), name: String(block.name), input: typeof block.input === 'string' ? { input: block.input } : obj(block.input), raw: block.input, turn: index };
          this.calls.push(call);
          if (call.id) byId.set(call.id, call);
        } else if (block.type === 'tool_result') {
          const call = byId.get(String(block.tool_use_id));
          if (!call) continue;
          const { ops, text } = sdkResult(block.content);
          call.result = text.replace(RESULT_HEAD, '');
          if (ops) call.ops = ops;
          if (block.is_error === true) call.isError = true;
        } else if (person && message.role === 'user' && block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '' && !RESULT_HEAD.test(block.text)) {
          const said = clinePrompt(block.text);
          if (said !== '') this.apiPrompts.push(said);
        }
      }
    });
    const last = list[list.length - 1];
    if (person && last?.role === 'assistant') {
      const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : arr(last.content).map(obj);
      if (!blocks.some((b) => b.type === 'tool_use')) this.tail = blocks.map((b) => (b.type === 'text' ? (str(b.text) ?? '') : '')).join('\n');
    }
  }

  private file(p: string, change: FileChange): void {
    const file = this.resolve(p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? change));
  }

  finish(): SessionRecord {
    const rec = this.rec;
    // The person's words: the UI file has them in order, else the API file's `<task>` and `<feedback>` blocks.
    for (const text of this.uiPrompts.length > 0 ? this.uiPrompts : this.apiPrompts) {
      const said = promptText(text);
      if (said !== undefined) rec.prompts.push(said);
    }
    let plan = this.progress;
    const asks: { question: string; open: boolean }[] = [];
    for (const call of this.calls) {
      rec.toolCalls++;
      const { name, input, result } = call;
      // A call with no result did not finish: nothing was written that the record shows.
      // 4.x: a result per command or file says so itself; `is_error` means the call did not run.
      const failed = result === undefined || call.isError === true || (call.ops ? call.ops.some((o) => !o.success) : refused(result));
      const progress = str(input.task_progress);
      // The focus chain of a call that ran is Cline's to-do list then; the UI's own message (which also
      // holds what the person edited) is read first.
      if (progress && !failed && this.progress === undefined && focusChain(progress).length > 0) plan = progress;
      // The agent going on with another tool: whatever it asked before was answered (or set aside).
      if (name !== 'ask_followup_question' && name !== 'ask_question') asks.length = 0;
      if (name === 'ask_followup_question' || name === 'ask_question') {
        const question = str(input.question);
        if (question) asks.push({ question: question.trim(), open: result === undefined || call.isError === true || refused(result) || autoAnswered(result) });
      } else if (name === 'editor') {
        // 4.x `editor { path, old_text?, new_text, insert_line? }`: no `old_text` and no `insert_line` writes a new file.
        const p = str(input.path) ?? str(input.file_path);
        const insert = input.insert_line !== undefined && input.insert_line !== null && input.insert_line !== '';
        if (p && !failed) this.file(p, !insert && typeof input.old_text !== 'string' ? 'created' : 'edited');
      } else if (name === 'run_commands') this.runCommands(call);
      else if (name === 'apply_patch') {
        const text = str(input.input) ?? str(input.patch) ?? '';
        if (!failed) for (const f of patchFiles(text)) this.file(f.path, f.change);
      } else if (EDIT.has(name)) {
        const p = str(input.path);
        if (p && !failed) this.file(p, name === 'write_to_file' && this.created.get(call.turn)?.has(p) ? 'created' : 'edited');
      } else if (name === 'execute_command') this.run(call);
    }
    if (plan) {
      rec.plan = focusChain(plan);
      rec.planTool = 'the Cline focus chain';
    }
    // A last plan_mode_respond or attempt_completion nobody replied to: its questions are open.
    const last = this.calls[this.calls.length - 1];
    let said = this.tail ?? '';
    if (said === '' && last && (last.name === 'plan_mode_respond' || last.name === 'attempt_completion') && (last.result === undefined || refused(last.result) || autoAnswered(last.result))) {
      said = str(last.input.response) ?? str(last.input.result) ?? '';
    }
    rec.questions = [...asks.filter((a) => a.open).map((a) => a.question), ...questionsIn(said)].slice(-5);
    addCommandFiles(rec);
    return rec;
  }

  /** 4.x `run_commands`: one result per command; the exit code is in the `error` of a failed one (`Command exited with code N`). */
  private runCommands(call: Call): void {
    const given = commandLines(call.raw);
    const entries = call.ops ? call.ops.map((op) => ({ command: fullCommand(op.query, given), op })) : given.map((command) => ({ command, op: undefined }));
    for (const { command, op } of entries) {
      if (command.trim() === '') continue;
      // No result, or one that is not per command: Cline's record does not say how it ended.
      if (call.result === undefined || (!call.isError && !op)) {
        this.rec.commands.push({ command, failed: false, unrecorded: true });
        continue;
      }
      // `is_error`: the call was skipped (plan mode refuses a command that writes), unknown, or threw.
      if (call.isError || !op) continue;
      if (op.success) {
        this.rec.commands.push({ command, failed: false });
        continue;
      }
      const error = op.error ?? '';
      const code = /^Command exited with code (-?\d+)/.exec(error)?.[1];
      if (code !== undefined) this.rec.commands.push({ command, failed: true, exit: Number(code) });
      // Killed by a signal, or timed out: it ran and failed, with no exit code.
      else if (/^Command (?:terminated|timed out)/.test(error)) this.rec.commands.push({ command, failed: true });
      // `Command failed: Failed to execute command: ...` and the rest: it did not start.
    }
  }

  /** How a command ended: the exit code its result states, or that the record does not say. */
  private run(call: Call): void {
    const command = str(call.input.command);
    if (!command) return;
    const unknown = (): void => void this.rec.commands.push({ command, failed: false, unrecorded: true });
    if (call.result === undefined) return unknown();
    const text = call.result.trimStart();
    // A refused command, or one the command permissions blocked, never ran.
    if (refused(text) || /^Command execution blocked by CLINE_COMMAND_PERMISSIONS/.test(text)) return;
    const exit = /^Command executed successfully \(exit code 0\)\./.test(text) ? 0 : num(Number(/^Command failed with exit code (-?\d+)\./.exec(text)?.[1] ?? Number.NaN));
    if (exit !== undefined) {
      this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
      return;
    }
    // It ran and was killed: a failure with no exit code.
    if (/^Command terminated by signal /.test(text)) {
      this.rec.commands.push({ command, failed: true });
      return;
    }
    // Cancelled, still running, or `Command executed.` (Cline's terminal integration reported no exit code).
    unknown();
  }
}

/** Parse a task held in memory: the API file's JSON and, when there is one, the UI file's. */
export function parseClineSession(apiJson: string, cwd?: string, uiJson?: string): SessionRecord {
  const parser = new ClineSession(cwd);
  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return [];
    }
  };
  if (uiJson !== undefined) parser.ui(parse(uiJson));
  parser.api(parse(apiJson));
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/** The extension's id: its folder under VS Code's `globalStorage`. */
const EXTENSION_ID = 'saoudrizwan.claude-dev';

/**
 * Cline's storage folders (each holds `tasks/` and `state/`): `$BATON_CLINE_DIR` (ours, for tests and
 * unusual installs) replaces all of them; else VS Code's, VS Code Insiders', VSCodium's, Cursor's and
 * Windsurf's `User/globalStorage/saoudrizwan.claude-dev`, and the data folder Cline's standalone build and
 * 4.x use: `$CLINE_DATA_DIR`, else `$CLINE_DIR/data` (`~/.cline/data`).
 */
export function clineStores(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (env.BATON_CLINE_DIR) return [path.resolve(env.BATON_CLINE_DIR)];
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const userData =
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : platform === 'win32' ? (env.APPDATA ?? path.join(home, 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
  const stores = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'].map((product) => path.join(userData, product, 'User', 'globalStorage', EXTENSION_ID));
  stores.push(env.CLINE_DATA_DIR?.trim() || path.join(env.CLINE_DIR || path.join(home, '.cline'), 'data'));
  return [...new Set(stores.map((s) => path.resolve(s)))];
}

const API_FILE = 'api_conversation_history.json';
const UI_FILES = ['ui_messages.json', 'claude_messages.json'];

/** Whether a file is one of a Cline task's records, by name and by its folder (`tasks/<id>/`): its task id. A 4.x session's own `<id>/<id>.messages.json` is one too. */
export async function clineTaskFile(file: string): Promise<{ id: string; cwd?: string } | null> {
  if (isSdkMessagesFile(file)) return { id: path.basename(path.dirname(file)), cwd: await sdkManifestCwd(file) };
  const name = path.basename(file);
  if (name !== API_FILE && !UI_FILES.includes(name)) return null;
  const dir = path.dirname(file);
  const id = path.basename(dir);
  const found = async (): Promise<{ id: string; cwd?: string }> => ({ id, cwd: await taskCwd(path.join(dir, API_FILE), await historyCwds(path.dirname(path.dirname(dir))), id) });
  if (path.basename(path.dirname(dir)) === 'tasks') return found();
  // A copy elsewhere: the API file is an array of `{ role, content }`.
  if (name !== API_FILE) return null;
  try {
    const handle = await fs.open(file, 'r');
    try {
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (!/^\s*\[\s*\{\s*"role"\s*:/.test(buffer.toString('utf8', 0, bytesRead))) return null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  return found();
}

/** The folder a task ran in: the first user message's environment details, else `state/taskHistory.json`. */
async function taskCwd(apiFile: string, history: Map<string, string>, id: string): Promise<string | undefined> {
  const known = history.get(id);
  if (known) return known;
  try {
    const handle = await fs.open(apiFile, 'r');
    try {
      const buffer = Buffer.alloc(128 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      // The text is JSON: a Windows path's backslashes are doubled in it.
      return clineCwd(buffer.toString('utf8', 0, bytesRead).replaceAll('\\\\', '\\'));
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function historyCwds(store: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    for (const item of arr(JSON.parse(await fs.readFile(path.join(store, 'state', 'taskHistory.json'), 'utf8')))) {
      const given = obj(item);
      const id = str(given.id);
      const cwd = str(given.cwdOnTaskInitialization);
      if (id && cwd) out.set(id, cwd);
    }
  } catch {
    // none, or not readable
  }
  return out;
}

/**
 * The Cline tasks and 4.x sessions that ran in `root` or a folder inside it (by the folder each records),
 * newest first. A 3.x task is left out when a 4.x session has its id (the task, resumed in 4.x).
 * `unreadable` says 4.x's `sessions.db` is there and could not be read here.
 */
export async function findClineSessionsWith(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<{ sessions: SessionFile[]; unreadable?: string }> {
  const roots = folderAliases(root);
  const legacy = await findClineSessions(root, env);
  const sdk = await sdkSessions(env, (dir) => roots.some((r) => within(path.resolve(dir), r)));
  const sessions = [...legacy.filter((s) => !sdk.ids.has(s.id)), ...sdk.sessions.map((s): SessionFile => ({ agent: 'cline', id: s.id, file: s.file, modified: s.modified, cwd: s.cwd }))];
  return { sessions: sessions.sort((a, b) => b.modified - a.modified), ...(sdk.unreadable ? { unreadable: sdk.unreadable } : {}) };
}

/** The 3.x Cline tasks (`tasks/<id>/`) that ran in `root` or a folder inside it, newest first. */
export async function findClineSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const inside = (dir: string): boolean => roots.some((r) => within(path.resolve(dir), r));
  const found = new Map<string, SessionFile>();
  for (const store of clineStores(env)) {
    const history = await historyCwds(store);
    for (const entry of await fs.readdir(path.join(store, 'tasks'), { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(store, 'tasks', entry.name);
      const files = [API_FILE, ...UI_FILES].map((n) => path.join(dir, n));
      const stats = await Promise.all(files.map((f) => fs.stat(f).catch(() => null)));
      const present = files.map((file, i) => ({ file, stat: stats[i] })).filter((f): f is { file: string; stat: NonNullable<(typeof stats)[number]> } => !!f.stat?.isFile());
      if (present.length === 0) continue;
      const apiFile = present.find((f) => path.basename(f.file) === API_FILE)?.file ?? present[0]!.file;
      const cwd = await taskCwd(apiFile, history, entry.name);
      if (!cwd || !inside(cwd)) continue;
      const modified = Math.max(...present.map((f) => f.stat.mtimeMs));
      const seen = found.get(entry.name);
      if (seen && seen.modified >= modified) continue;
      found.set(entry.name, { agent: 'cline', id: entry.name, file: apiFile, modified, cwd });
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified);
}

// ---------------------------------------------------------------------------------------------
// Reading one task

async function readJson(file: string): Promise<unknown> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > 512 * 1024 * 1024) return undefined;
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Read a 4.x session from its `<id>.messages.json`: that, its sub-agents' files and its manifest. */
async function readSdk(session: SessionFile): Promise<SessionRecord> {
  const parts = await readSdkSession(session.file);
  const parser = new ClineSession(session.cwd);
  parser.sdk(parts.messages);
  for (const child of parts.children) parser.sdk(child.messages, false);
  const rec = parser.finish();
  rec.id ||= session.id;
  const manifest = parts.manifest;
  if (manifest) {
    rec.cwd ??= str(manifest.cwd) ?? str(manifest.workspace_root);
    span(rec, isoMs(manifest.started_at));
    span(rec, isoMs(manifest.ended_at));
    // Nothing the person typed in the messages: the manifest keeps the first prompt.
    const first = rec.prompts.length === 0 ? str(manifest.prompt) : undefined;
    const said = first === undefined ? undefined : promptText(clinePrompt(first));
    if (said !== undefined) rec.prompts.push(said);
  }
  span(rec, parts.updated);
  if (rec.end === undefined) span(rec, session.modified > 0 ? session.modified : undefined);
  return rec;
}

/** Read one Cline task: its API file and its UI file (a task given by either file reads both); a 4.x session from its messages file. */
export async function readClineSession(session: SessionFile): Promise<SessionRecord> {
  if (isSdkMessagesFile(session.file)) return readSdk(session);
  const dir = path.dirname(session.file);
  const parser = new ClineSession(session.cwd);
  let uiTime: number | undefined;
  for (const name of UI_FILES) {
    const ui = await readJson(path.join(dir, name));
    if (ui === undefined) continue;
    parser.ui(ui);
    uiTime = (await fs.stat(path.join(dir, name)).catch(() => null))?.mtimeMs;
    break;
  }
  parser.api(await readJson(path.join(dir, API_FILE)));
  const rec = parser.finish();
  rec.id ||= session.id;
  // The folder the first message names is where its tools ran.
  if (parser.startCwd) rec.cwd = parser.startCwd;
  // The task folder's name is the ms the task began.
  const began = Number(path.basename(dir));
  if (rec.start === undefined && Number.isFinite(began) && began > 1_000_000_000_000) span(rec, began);
  if (rec.end === undefined) span(rec, uiTime ?? (session.modified > 0 ? session.modified : undefined));
  return rec;
}
