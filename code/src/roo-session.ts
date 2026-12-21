import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { KILO_FLAVOR, findOpenCodeSessions } from './opencode-session.js';
import { addCommandFiles, emptyRecord, folderAliases, patchFiles, promptText, questionsIn, span, within } from './session.js';
import type { FileChange, PlanStep, SessionFile, SessionRecord } from './session.js';

/**
 * Roo Code sessions (the VS Code extension `rooveterinaryinc.roo-cline`) and the tasks of Kilo Code's earlier
 * extension (`kilocode.kilo-code`, 4.x to 5.x, a Roo Code fork) for a handoff brief, read from the files each
 * keeps for a task. Kilo Code 7 keeps its sessions elsewhere (a fork of OpenCode: `kilo.db`) and is read by
 * `opencode-session.ts` with its `KILO_FLAVOR`.
 *
 * Adapted from Vibe Atlas's reader (`backend/src/roo-session.ts`, same authors, MIT; its log
 * `logs/2026-12-21-r16-roo-kilo.md`), which maps the same files for its recap. The layout and shapes are
 * Roo Code's own, read in its public source (github.com/RooCodeInc/Roo-Code) at tag `v3.54.0` (commit 27001b2,
 * 2026-05-15, the newest) and, for the XML tool era still found in old task folders, `v3.35.0` (commit bb39bdb);
 * nothing was installed or run and no task was captured:
 *
 * - `src/shared/globalFileNames.ts`, `src/utils/storage.ts` (`getTaskDirectoryPath` = `<globalStorage>/tasks/<id>`),
 *   `src/core/task-persistence/*`: `api_conversation_history.json` (an array of Anthropic messages, each with its
 *   own `ts`), `ui_messages.json` (`ClineMessage`: `ts`, `type`, `say` / `ask`, `text`), `history_item.json`
 *   (`id`, `parentTaskId`, `task`, `workspace`) and `tasks/_index.json` (`{ version: 1, entries }`);
 * - `core/prompts/tools/native-tools/*.ts`, `core/assistant-message/*`: 3.54 has native tool calls only,
 *   `tool_use { id, name, input }` with the model's own name kept: `write_to_file { path, content }`,
 *   `apply_diff { path, diff }`, `edit` / `search_replace` / `edit_file { file_path, old_string, new_string }`
 *   (an empty `old_string` creates), `apply_patch { patch }` (Codex's envelope), `execute_command { command }`,
 *   `ask_followup_question { question, follow_up }`, `update_todo_list { todos }` (Roo's own to-do list: a
 *   markdown checklist, `[ ]` pending, `[-]` in progress, `[x]` done; `core/tools/UpdateTodoListTool.ts`);
 *   results are `tool_result { tool_use_id, content, is_error? }` blocks in the next user message;
 * - `integrations/editor/DiffViewProvider.ts` (an edit's result is JSON `{ path, operation: "created" |
 *   "modified" }`), `core/prompts/responses.ts` (a refusal is JSON with `status` `denied` / `error`), the tools in
 *   `core/tools/*Tool.ts` (the failure texts; `ask_followup_question` answers `<user_message>...</user_message>`;
 *   `ExecuteCommandTool.ts`: a command's result is `Command executed in terminal within working directory
 *   '<dir>'. Exit code: N` and its output, `Process terminated by signal S`, `Exit code: <undefined, notify user>`
 *   when its terminal reported none, `Command is still running in terminal ...`, the user-timeout text);
 * - `core/environment/getEnvironmentDetails.ts`: the first user message holds `# Current Workspace Directory
 *   (<folder>) Files`;
 * - v3.35.0: calls are XML tags in the assistant's text (`<apply_diff><path>..</path><diff>..`, `<args><file>`,
 *   `<insert_content>`, `<search_and_replace>`) with each result two text blocks (`[tool for 'x'] Result:`, the
 *   text); read here on a best-effort basis.
 *
 * Kilo's earlier extension (Kilo-Org/kilocode v7.10.0, `packages/kilo-vscode/src/legacy-migration/*`, which reads
 * its old tasks) used Roo's `ApiMessage` files in `kilocode.kilo-code`'s folder; its own tool result texts are not
 * in that source and are assumed to be Roo's, so a Kilo-specific tool shows as a call that touched nothing.
 *
 * Where: VS Code's `<user data>/User/globalStorage/<extension id>` (user data: macOS
 * `~/Library/Application Support/Code`, Linux `$XDG_CONFIG_HOME` or `~/.config` + `/Code`, Windows `%APPDATA%\Code`;
 * also `Code - Insiders`, `VSCodium`, `Cursor`, `Windsurf`) for the ids Roo has used (and Kilo's `kilocode.kilo-code`),
 * and Roo's CLI keeps the same layout in `~/.vscode-mock/global-storage`. `BATON_ROO_DIR` / `BATON_KILO_DIR` (ours)
 * replace all of them with one storage folder (for Kilo it is also Kilo 7's data folder). The extension's
 * `customStoragePath` setting is VS Code's and is not read.
 *
 *     <storage>/tasks/<taskId>/api_conversation_history.json   Anthropic messages with `ts`: the calls and their results
 *     <storage>/tasks/<taskId>/ui_messages.json                what the extension showed (with times)
 *     <storage>/tasks/<taskId>/history_item.json               { id, ts, task, workspace, parentTaskId, ... }
 *     <storage>/tasks/_index.json                              { version: 1, entries: [history items] }
 *
 * A task Roo delegates with `new_task` is a task of its own with `parentTaskId`: it is read with its parent, not
 * listed. The folder is `workspace` of the history item, else the first user message's `# Current Workspace
 * Directory (...)`.
 *
 * Read: the plan = the last `update_todo_list` that ran (what the person edited in it wins: its result starts
 * `User edits todo:`). Files: the edit tools, once the result shows they were applied (a refused, failed or
 * result-less edit, and `No changes needed`, changed nothing); `operation: "created"` in the result, an empty
 * `old_string` in `edit_file`, or an `*** Add File` marks a new file. Commands: `execute_command`, with the exit
 * code its result states; no code stated (`Exit code: <undefined, notify user>`), still running, and a call with no
 * result are "outcome not recorded"; a refused command or one that never started is left out; a signal or the
 * user-set timeout is a failure with no exit code. Questions: `ask_followup_question` calls nobody answered
 * (no result, refused or interrupted), cleared when the agent went on with another tool. Prompts: the task and the
 * person's later messages (UI `text` / `user_feedback`; else the API file's `<task>` and `<user_message>` /
 * `<feedback>` text blocks). Outputs, file contents and reasoning are never kept.
 *
 * Not read: checkpoints, MCP calls, `generate_image`, `skill`, `run_slash_command`, `read_command_output`, the
 * `customStoragePath` setting, VS Code's state database (the task list of older versions), a multi-file
 * `apply_patch`'s per-file result (one result for all its files), Roo tags older than v3.35.0.
 */

export type RooFamily = 'roo' | 'kilo';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const esc = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EDIT = new Set(['write_to_file', 'write_file', 'apply_diff', 'apply_patch', 'edit', 'edit_file', 'search_replace', 'search_and_replace', 'insert_content']);
/** Every tool name: the XML tags of the older prompt that open a call. */
const TOOLS = new Set([
  ...EDIT,
  'read_file',
  'search_files',
  'list_files',
  'list_code_definition_names',
  'codebase_search',
  'execute_command',
  'read_command_output',
  'ask_followup_question',
  'attempt_completion',
  'browser_action',
  'use_mcp_tool',
  'access_mcp_resource',
  'switch_mode',
  'new_task',
  'update_todo_list',
  'run_slash_command',
  'generate_image',
  'fetch_instructions',
  'skill',
]);

interface Call {
  /** `tool_use.id`; none for a call read from XML. */
  id?: string;
  name: string;
  input: Record<string, unknown>;
  /** The index of the assistant message in the API file. */
  turn: number;
  /** The result text (without the `[tool for 'x'] Result:` heading of the XML era). */
  result?: string;
  /** `is_error` on the result block: the call was skipped. */
  isError?: boolean;
  /** XML era: the files of a multi-file `<args>` (`apply_diff`). */
  files?: string[];
}

/** `[write_to_file for 'a.ts'] Result:` (the XML era's heading), and what follows it in the same block. */
const RESULT_HEAD = /^\[([a-z_]+)(?: for [\s\S]*?)?\] Result:[ \t]*\n?([\s\S]*)$/;

/** The text of a result block's content: a string or text blocks. */
function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((b) => (obj(b).type === 'text' ? (str(obj(b).text) ?? '') : ''))
    .join('\n');
}

/** Roo's `{"status":"approved","feedback":...}` line (and the blank line after it) put before a tool's own result. */
const unwrap = (text: string): string => text.replace(/^\{"status":"approved"[^\n]*\}\n+/, '');

/** A result that says the tool did not do its work: an error, a refusal, a call skipped after one. */
function refused(text: string): boolean {
  const t = text.trimStart();
  return (
    /^\{\s*"status"\s*:\s*"(?:denied|error)"/.test(t) ||
    /^(?:The user denied this operation\.|Changes were rejected by the user\.|Delete operation was rejected by the user\.|Changes to [\s\S]{1,300} (?:were|was) not approved by user|Skipping tool [\s\S]{0,300}due to user rejecting a previous tool|Tool [\s\S]{0,300}was interrupted and not executed|Unable to apply diffs? to file|File does not exist at path|Failed to read file|Invalid tool call|Roo tried to use|<error_details>)/.test(t)
  );
}

/** The folder `# Current Workspace Directory (<folder>) Files` of a first user message names. */
export function rooCwd(text: string): string | undefined {
  return /# Current (?:Workspace|Working) Directory \(((?:\/|[A-Za-z]:[\\/]|\\\\)[^)\n]*)\) Files/.exec(text)?.[1];
}

/** Roo's to-do list: `[ ]`, `[-]` or `[~]` (in progress) and `[x]`, one a line, with or without a leading `- `. */
export function rooTodos(text: string): PlanStep[] {
  const out: PlanStep[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(?:-\s*)?\[\s*([ xX\-~])\s*\]\s+(.+)$/.exec(line);
    if (m) out.push({ step: m[2]!.trim(), status: m[1] === 'x' || m[1] === 'X' ? 'completed' : m[1] === '-' || m[1] === '~' ? 'in_progress' : 'pending' });
  }
  return out;
}

/** `update_todo_list`'s `todos` as a markdown checklist, or (a tolerated form) a JSON array of `{ content, status }`. */
function todoSteps(value: unknown): PlanStep[] {
  if (Array.isArray(value)) {
    return value.flatMap((raw): PlanStep[] => {
      const t = obj(raw);
      const step = str(t.content);
      const status = t.status === 'completed' ? 'completed' : t.status === 'in_progress' ? 'in_progress' : 'pending';
      return step ? [{ step: step.trim(), status }] : [];
    });
  }
  return typeof value === 'string' ? rooTodos(value) : [];
}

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
    // `<args><file><path>x</path>...</file></args>`: several files in one call.
    const args = /<args>([\s\S]*)<\/args>/.exec(body)?.[1];
    const rest = args === undefined ? body : body.replace(/<args>[\s\S]*<\/args>/, '');
    for (const key of ['path', 'content', 'diff', 'command', 'patch', 'line', 'operations', 'question', 'todos']) {
      const start = rest.indexOf(`<${key}>`);
      if (start < 0) continue;
      const from = start + key.length + 2;
      // File text may hold the closing tag itself: the last one closes it.
      const end = key === 'content' || key === 'diff' || key === 'patch' || key === 'operations' ? rest.lastIndexOf(`</${key}>`) : rest.indexOf(`</${key}>`, from);
      input[key] = rest.slice(from, end < from ? rest.length : end).replace(/^\n/, '').replace(/\n$/, '');
    }
    const call: Call = { name, input, turn };
    if (args !== undefined && input.path === undefined) call.files = [...args.matchAll(/<file>([\s\S]*?)<\/file>/g)].flatMap((f) => (/<path>([\s\S]*?)<\/path>/.exec(f[1]!)?.[1]?.trim() ? [/<path>([\s\S]*?)<\/path>/.exec(f[1]!)![1]!.trim()] : []));
    out.push(call);
  }
  return out;
}

/** One Roo Code (or earlier Kilo Code) task: its UI file ({@link ui}), its API file ({@link api}), then {@link finish}. */
export class RooSession {
  readonly rec: SessionRecord;
  /** The folder the first message names. */
  startCwd?: string;
  private base?: string;
  private readonly calls: Call[] = [];
  private uiPrompts: string[] = [];
  private apiPrompts: string[] = [];
  private sawUser = false;

  constructor(
    family: RooFamily,
    cwd?: string,
    into?: SessionRecord,
  ) {
    this.rec = into ?? emptyRecord(family);
    if (cwd) this.rec.cwd ??= cwd;
    this.base = cwd ?? this.rec.cwd;
  }

  private resolve(p: string): string {
    return path.resolve(this.base ?? '.', p);
  }

  /** `ui_messages.json`: the times and the person's messages (the task is the first, `say("text", task)`). */
  ui(messages: unknown): void {
    arr(messages).forEach((raw, i) => {
      const m = obj(raw);
      span(this.rec, num(m.ts));
      if (m.type !== 'say' || typeof m.text !== 'string') return;
      if (m.say === 'task' || m.say === 'user_feedback' || (i === 0 && m.say === 'text')) this.uiPrompts.push(m.text);
    });
  }

  /** `api_conversation_history.json`: the calls and their results. */
  api(messages: unknown): void {
    const byId = new Map<string, Call>();
    arr(messages).forEach((raw, index) => {
      const message = obj(raw);
      span(this.rec, num(message.ts));
      // Reasoning items (`type: "reasoning"`) carry no role.
      if (message.role !== 'assistant' && message.role !== 'user') return;
      const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : arr(message.content).map(obj);
      if (message.role === 'assistant') {
        for (const block of content) {
          if (block.type === 'tool_use' && str(block.name)) {
            const call: Call = { id: str(block.id), name: String(block.name), input: obj(block.input), turn: index };
            this.calls.push(call);
            if (call.id) byId.set(call.id, call);
          } else if (block.type === 'text' && typeof block.text === 'string' && block.text.includes('<') && message.isSummary !== true) {
            this.calls.push(...xmlCalls(block.text, index));
          }
        }
        return;
      }
      // A user message: the results of the assistant message before it, or the person's own text.
      const results = content.filter((b) => b.type === 'tool_result');
      const texts = content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text));
      const headed = texts.some((t) => RESULT_HEAD.test(t));
      if (results.length === 0 && !headed && message.isSummary !== true) {
        const joined = texts.join('\n');
        for (const t of texts) {
          const task = /<task>\s*([\s\S]*?)\s*<\/task>/.exec(t)?.[1] ?? /<(?:user_message|feedback)>\s*([\s\S]*?)\s*<\/(?:user_message|feedback)>/.exec(t)?.[1];
          if (task) this.apiPrompts.push(task);
        }
        if (!this.sawUser) {
          this.sawUser = true;
          const cwd = rooCwd(joined);
          if (cwd) {
            this.startCwd = cwd;
            this.rec.cwd ??= cwd;
            this.base = cwd;
          }
        }
      }
      for (const block of results) {
        const call = byId.get(String(block.tool_use_id));
        if (!call) continue;
        call.result = unwrap(blockText(block.content));
        if (block.is_error === true) call.isError = true;
      }
      if (headed) {
        // XML era: a text block `[tool for 'x'] Result:` and, next to it, a block with the result.
        const mine = this.calls.filter((c) => c.turn === index - 1 && c.id === undefined && c.result === undefined);
        const found: { name: string; text: string }[] = [];
        for (let i = 0; i < texts.length; i++) {
          const head = RESULT_HEAD.exec(texts[i]!);
          if (!head) continue;
          let body = head[2]!;
          const next = texts[i + 1];
          if (body === '' && next !== undefined && !RESULT_HEAD.test(next) && !/^\s*<environment_details>/.test(next)) {
            body = next;
            i++;
          }
          found.push({ name: head[1]!, text: unwrap(body) });
        }
        for (const call of mine) {
          const k = found.findIndex((f) => f.name === call.name);
          if (k >= 0) call.result = found.splice(k, 1)[0]!.text;
        }
      }
    });
  }

  private file(p: string, change: FileChange): void {
    const file = this.resolve(p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? change));
  }

  /** Puts what the calls did on the record. */
  finish(): SessionRecord {
    const rec = this.rec;
    for (const text of this.uiPrompts.length > 0 ? this.uiPrompts : this.apiPrompts) {
      const said = promptText(text);
      if (said !== undefined) rec.prompts.push(said);
    }
    let plan: PlanStep[] | undefined;
    const asks: { question: string; open: boolean }[] = [];
    for (const call of this.calls) {
      rec.toolCalls++;
      const { name, input, result } = call;
      // A call with no result did not finish: nothing was written that the record shows.
      const failed = result === undefined || call.isError === true || refused(result);
      // The agent going on with another tool: whatever it asked before was answered (or set aside).
      if (name !== 'ask_followup_question') asks.length = 0;
      if (name === 'update_todo_list') {
        if (failed || /^User declined to update the todoList\./.test(result.trimStart())) continue;
        // What the person edited in the list is the list.
        const edited = /^User edits todo:\s*\n+([\s\S]*)$/.exec(result.trimStart())?.[1];
        const steps = edited !== undefined ? rooTodos(edited) : todoSteps(input.todos);
        if (steps.length > 0) plan = steps;
      } else if (name === 'ask_followup_question') {
        const question = str(input.question);
        if (question) asks.push({ question: question.trim(), open: failed });
      } else if (EDIT.has(name)) this.edit(call, failed);
      else if (name === 'execute_command') this.run(call);
    }
    if (plan) {
      rec.plan = plan;
      rec.planTool = 'the Roo Code to-do list (update_todo_list)';
    }
    // A last attempt_completion nobody replied to: its questions are open.
    const last = this.calls[this.calls.length - 1];
    const said = last && last.name === 'attempt_completion' && (last.result === undefined || refused(last.result)) ? (str(last.input.result) ?? '') : '';
    rec.questions = [...asks.filter((a) => a.open).map((a) => a.question), ...questionsIn(said)].slice(-5);
    this.calls.length = 0;
    addCommandFiles(rec);
    return rec;
  }

  /** The files an edit call changed, when its result shows it applied. */
  private edit(call: Call, failed: boolean): void {
    const { name, input } = call;
    const result = call.result ?? '';
    // A multi-file `apply_diff` (the XML era) has one result for all its files: each file's own message in it says whether it changed.
    if (call.files) {
      if (call.result === undefined || call.isError === true) return;
      for (const file of call.files) {
        const bad = new RegExp(`(?:Changes to ${esc(file)} (?:were|was) not approved|Unable to apply diffs? to file: [^\\n]*${esc(path.basename(file))}|Error processing ${esc(file)})`).test(result);
        if (!bad) this.file(file, 'edited');
      }
      return;
    }
    if (failed) return;
    if (name === 'apply_patch') {
      for (const f of patchFiles(str(input.patch) ?? str(input.input) ?? '')) this.file(f.path, f.change);
      return;
    }
    // `No changes needed for 'x'`: nothing was written.
    if (/^No changes needed for /.test(result.trimStart())) return;
    const file = str(input.file_path) ?? str(input.path);
    if (!file) return;
    const created = /"operation"\s*:\s*"created"/.test(result) || /<operation>created<\/operation>/.test(result) || (name === 'edit_file' && input.old_string === '');
    this.file(file, created ? 'created' : 'edited');
  }

  /** How a command ended: the exit code its result states, or that the record does not say. */
  private run(call: Call): void {
    const command = str(call.input.command);
    if (!command) return;
    const unknown = (): void => void this.rec.commands.push({ command, failed: false, unrecorded: true });
    if (call.result === undefined) return unknown();
    const text = call.result.trimStart();
    // Refused, skipped after a refusal, or never started (no such folder, no shell integration): it never ran.
    if (call.isError === true || refused(text) || /^Working directory '[\s\S]*' does not exist\./.test(text) || /^Command failed to execute in terminal due to a shell integration error/.test(text)) return;
    if (/^The command was terminated after exceeding a user-configured/.test(text)) {
      this.rec.commands.push({ command, failed: true });
      return;
    }
    if (/^Command executed in /.test(text)) {
      // The header, before the output (`Output:`), or before a long output's preview.
      const header = text.split(/\nOutput:|\n\nOutput \(/, 1)[0]!;
      const code = /Exit code: (-?\d+)/.exec(header)?.[1];
      if (code !== undefined) {
        const exit = Number(code);
        this.rec.commands.push({ command, failed: exit !== 0, ...(exit !== 0 ? { exit } : {}) });
        return;
      }
      // Killed by a signal: it ran and failed, with no exit code.
      if (/Process terminated by signal /.test(header)) {
        this.rec.commands.push({ command, failed: true });
        return;
      }
    }
    // `Exit code: <undefined, notify user>` (its terminal reported none), still running, or anything else.
    unknown();
  }
}

/** Parse a task held in memory: the API file's JSON and, when there is one, the UI file's. */
export function parseRooSession(apiJson: string, cwd?: string, uiJson?: string, family: RooFamily = 'roo'): SessionRecord {
  const parser = new RooSession(family, cwd);
  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return [];
    }
  };
  if (uiJson !== undefined) parser.ui(parse(uiJson));
  parser.api(parse(apiJson));
  const rec = parser.finish();
  if (parser.startCwd) rec.cwd = parser.startCwd;
  return rec;
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

/** The extensions' ids: their folders under VS Code's `globalStorage`. */
const ROO_IDS = ['rooveterinaryinc.roo-cline', 'rooveterinaryinc.roo-code', 'rooveterinaryinc.roo-code-nightly', 'roovscode.roo-cline', 'roovscode.roo-code'];
const KILO_IDS = ['kilocode.kilo-code'];
const EDITORS = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'];

function userData(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : platform === 'win32' ? (env.APPDATA ?? path.join(home, 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
}

/**
 * Roo Code's storage folders (each holds `tasks/`): `$BATON_ROO_DIR` (ours, for tests and unusual installs)
 * replaces all of them; else VS Code's, VS Code Insiders', VSCodium's, Cursor's and Windsurf's
 * `User/globalStorage/<extension id>` and the Roo CLI's `~/.vscode-mock/global-storage`.
 */
export function rooStores(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (env.BATON_ROO_DIR) return [path.resolve(env.BATON_ROO_DIR)];
  const data = userData(env, platform);
  const stores = EDITORS.flatMap((editor) => ROO_IDS.map((id) => path.join(data, editor, 'User', 'globalStorage', id)));
  stores.push(path.join(env.HOME || env.USERPROFILE || os.homedir(), '.vscode-mock', 'global-storage'));
  return [...new Set(stores.map((s) => path.resolve(s)))];
}

/** The storage folders of the earlier Kilo Code extension: `$BATON_KILO_DIR`, else `kilocode.kilo-code` in each editor's `globalStorage`. */
export function kiloStores(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (env.BATON_KILO_DIR) return [path.resolve(env.BATON_KILO_DIR)];
  const data = userData(env, platform);
  return [...new Set(EDITORS.flatMap((editor) => KILO_IDS.map((id) => path.join(data, editor, 'User', 'globalStorage', id))).map((s) => path.resolve(s)))];
}

const API_FILE = 'api_conversation_history.json';
const UI_FILE = 'ui_messages.json';
const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

async function readHead(file: string, bytes: number): Promise<string> {
  try {
    const handle = await fs.open(file, 'r');
    try {
      const buffer = Buffer.alloc(bytes);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return '';
  }
}

/**
 * Whose task file this is, when it was given by path: `tasks/<id>/api_conversation_history.json` (or the UI file)
 * under a Roo Code or Kilo Code storage folder, told by the folder, else (a copy elsewhere) an API file whose first
 * message has a `ts` or the Roo family's `# Current Workspace Directory`, which Cline's 3.x files lack. Undefined for
 * anything else, a Cline task included. Its folder is the one the task records (`cwd`), when it does.
 */
export async function rooTaskFile(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ family: RooFamily; id: string; cwd?: string } | null> {
  const name = path.basename(file);
  if (name !== API_FILE && name !== UI_FILE) return null;
  const task = path.dirname(file);
  const id = path.basename(task);
  const found = async (family: RooFamily): Promise<{ family: RooFamily; id: string; cwd?: string }> => {
    const tasksDir = path.dirname(task);
    const items = path.basename(tasksDir) === 'tasks' ? await history(tasksDir, [id]) : new Map<string, Item>();
    return { family, id, cwd: await taskCwd(path.join(task, API_FILE), items.get(id)?.workspace) };
  };
  if (path.basename(path.dirname(task)) === 'tasks') {
    const storage = path.dirname(path.dirname(task));
    if (rooStores(env).some((s) => samePath(s, path.resolve(storage)))) return found('roo');
    if (kiloStores(env).some((s) => samePath(s, path.resolve(storage)))) return found('kilo');
    const lower = file.toLowerCase().split(path.sep).join('/');
    if (lower.includes('/kilocode.kilo-code/')) return found('kilo');
    if (/\/(?:rooveterinaryinc|roovscode)\.roo-[a-z-]+\//.test(lower) || lower.includes('/.vscode-mock/')) return found('roo');
    if (await fs.stat(path.join(task, 'history_item.json')).then((s) => s.isFile(), () => false)) return found('roo');
  }
  // A copy elsewhere: the API file's first message says whose it is (the UI file is told by the API file beside it).
  const head = await readHead(path.join(task, API_FILE), 64 * 1024);
  if (!/^\s*\[\s*\{[\s\S]{0,200}?"role"\s*:/.test(head)) return null;
  return /# Current Workspace Directory \(/.test(head.replaceAll('\\\\', '\\')) || /"ts"\s*:\s*\d{12,}/.test(head) ? found('roo') : null;
}

interface Item {
  workspace?: string;
  parent?: string;
}

async function readJson(file: string): Promise<unknown> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > 512 * 1024 * 1024) return undefined;
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** A history item (`history_item.json`, or an entry of `_index.json`): the folder and the parent task. */
function item(value: unknown): Item {
  const given = obj(value);
  return { ...(str(given.workspace) ? { workspace: String(given.workspace) } : {}), ...(str(given.parentTaskId) ? { parent: String(given.parentTaskId) } : {}) };
}

/** `tasks/_index.json` (`{ version: 1, entries }`) and, for a task it lacks, its `history_item.json`. */
async function history(tasksDir: string, ids: readonly string[]): Promise<Map<string, Item>> {
  const out = new Map<string, Item>();
  for (const entry of arr(obj(await readJson(path.join(tasksDir, '_index.json'))).entries)) {
    const id = str(obj(entry).id);
    if (id) out.set(id, item(entry));
  }
  for (const id of ids) {
    if (out.has(id)) continue;
    const one = await readJson(path.join(tasksDir, id, 'history_item.json'));
    if (one !== undefined) out.set(id, item(one));
  }
  return out;
}

async function taskIds(tasksDir: string): Promise<string[]> {
  const entries = await fs.readdir(tasksDir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.')).map((e) => e.name);
}

/** The API files of the tasks a task delegated with `new_task` (their `parentTaskId` leads back to it), nearest first. */
function descendants(items: ReadonlyMap<string, Item>, id: string, tasksDir: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  const queue = [id];
  for (let i = 0; i < queue.length && out.length < 200; i++) {
    for (const [child, it] of [...items.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (it.parent !== queue[i] || seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
      out.push(path.join(tasksDir, child, API_FILE));
    }
  }
  return out;
}

/** The history item's folder, else the first user message's. */
async function taskCwd(apiFile: string, workspace: string | undefined): Promise<string | undefined> {
  if (workspace) return workspace;
  // The text is JSON: a Windows path's backslashes are doubled in it.
  return rooCwd((await readHead(apiFile, 128 * 1024)).replaceAll('\\\\', '\\'));
}

/** Every task of a family's storage folders that is not a delegated child and ran in `inside`, newest first. */
async function tasksIn(stores: readonly string[], agent: RooFamily, inside: (dir: string) => boolean): Promise<SessionFile[]> {
  const found = new Map<string, SessionFile>();
  for (const store of stores) {
    const tasksDir = path.join(store, 'tasks');
    const ids = await taskIds(tasksDir);
    if (ids.length === 0) continue;
    const items = await history(tasksDir, ids);
    const known = new Set(ids);
    for (const id of ids) {
      const it = items.get(id);
      // A delegated child is read with its parent.
      if (it?.parent && known.has(it.parent)) continue;
      const apiFile = path.join(tasksDir, id, API_FILE);
      const uiFile = path.join(tasksDir, id, UI_FILE);
      const stats = await Promise.all([apiFile, uiFile].map((f) => fs.stat(f).catch(() => null)));
      if (!stats[0]?.isFile()) continue;
      const cwd = await taskCwd(apiFile, it?.workspace);
      if (!cwd || !inside(cwd)) continue;
      const modified = Math.max(stats[0].mtimeMs, stats[1]?.isFile() ? stats[1].mtimeMs : 0);
      const seen = found.get(id);
      if (seen && seen.modified >= modified) continue;
      const kids = descendants(items, id, tasksDir);
      found.set(id, { agent, id, file: apiFile, modified, cwd, ...(kids.length > 0 ? { children: kids } : {}) });
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified);
}

/** The Roo Code tasks that ran in `root` or a folder inside it, newest first. */
export async function findRooSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  return tasksIn(rooStores(env), 'roo', (dir) => roots.some((r) => within(path.resolve(dir), r)));
}

/**
 * The Kilo Code sessions that ran in `root` or a folder inside it, newest first: Kilo 7's (`kilo.db`, read like
 * OpenCode's) and the earlier extension's tasks. `unreadable` says Kilo 7's database is there and cannot be read here.
 */
export async function findKiloSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<{ sessions: SessionFile[]; unreadable?: string }> {
  const roots = folderAliases(root);
  const legacy = await tasksIn(kiloStores(env), 'kilo', (dir) => roots.some((r) => within(path.resolve(dir), r)));
  const current = await findOpenCodeSessions(root, env, KILO_FLAVOR);
  return { sessions: [...current.sessions, ...legacy].sort((a, b) => b.modified - a.modified), ...(current.unreadable ? { unreadable: current.unreadable } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one task

/** Read a Roo Code (or earlier Kilo Code) task: its API file, its UI file, and the tasks it delegated, as part of it. */
export async function readRooSession(session: SessionFile): Promise<SessionRecord> {
  const family: RooFamily = session.agent === 'kilo' ? 'kilo' : 'roo';
  const dir = path.dirname(session.file);
  const parser = new RooSession(family, session.cwd);
  const ui = await readJson(path.join(dir, UI_FILE));
  let uiTime: number | undefined;
  if (ui !== undefined) {
    parser.ui(ui);
    uiTime = (await fs.stat(path.join(dir, UI_FILE)).catch(() => null))?.mtimeMs;
  }
  parser.api(await readJson(path.join(dir, API_FILE)));
  const rec = parser.finish();
  rec.id ||= session.id;
  // The folder the first message names is where its tools ran.
  if (parser.startCwd) rec.cwd = parser.startCwd;
  // The tasks it delegated: from the listing, else (a task given by path) from the storage's history.
  let children = session.children;
  if (!children) {
    const tasksDir = path.dirname(dir);
    if (path.basename(tasksDir) === 'tasks') children = descendants(await history(tasksDir, await taskIds(tasksDir)), path.basename(dir), tasksDir);
  }
  for (const file of children ?? []) {
    const sub = new RooSession(family, rec.cwd, rec);
    const kidUi = await readJson(path.join(path.dirname(file), UI_FILE));
    if (kidUi !== undefined) sub.ui(kidUi);
    sub.api(await readJson(file));
    // A delegated task's first message is the parent's delegation, and its plan and questions are its own:
    // only its files and commands join the task's.
    const keep = { prompts: rec.prompts.length, plan: rec.plan, planTool: rec.planTool, questions: rec.questions };
    sub.finish();
    rec.prompts.length = keep.prompts;
    rec.plan = keep.plan;
    rec.planTool = keep.planTool;
    rec.questions = keep.questions;
  }
  if (rec.end === undefined) span(rec, uiTime ?? (session.modified > 0 ? session.modified : undefined));
  return rec;
}
