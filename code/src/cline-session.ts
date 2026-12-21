import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
 * `%APPDATA%\Code`; also `Code - Insiders`, `VSCodium`, `Cursor`, `Windsurf`), and `~/.cline/data`.
 * `BATON_CLINE_DIR` (ours) replaces all of them, and Cline's `CLINE_DIR` moves the standalone one:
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
 * Not read: Cline 4.x's own sessions (`~/.cline/data/sessions`, `db/sessions.db`: a SQLite store of SDK
 * messages in another shape; 4.x lists the folders above as "legacy" tasks), checkpoints, sub-agents
 * (`use_subagents`), MCP tool calls and browser actions.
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
      const failed = result === undefined || refused(result);
      const progress = str(input.task_progress);
      // The focus chain of a call that ran is Cline's to-do list then; the UI's own message (which also
      // holds what the person edited) is read first.
      if (progress && !failed && this.progress === undefined && focusChain(progress).length > 0) plan = progress;
      // The agent going on with another tool: whatever it asked before was answered (or set aside).
      if (name !== 'ask_followup_question') asks.length = 0;
      if (name === 'ask_followup_question') {
        const question = str(input.question);
        if (question) asks.push({ question: question.trim(), open: result === undefined || refused(result) || autoAnswered(result) });
      } else if (name === 'apply_patch') {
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
    let said = '';
    if (last && (last.name === 'plan_mode_respond' || last.name === 'attempt_completion') && (last.result === undefined || refused(last.result) || autoAnswered(last.result))) {
      said = str(last.input.response) ?? str(last.input.result) ?? '';
    }
    rec.questions = [...asks.filter((a) => a.open).map((a) => a.question), ...questionsIn(said)].slice(-5);
    addCommandFiles(rec);
    return rec;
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
 * Windsurf's `User/globalStorage/saoudrizwan.claude-dev`, and the standalone build's `$CLINE_DIR/data`
 * (`~/.cline/data`).
 */
export function clineStores(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (env.BATON_CLINE_DIR) return [path.resolve(env.BATON_CLINE_DIR)];
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const userData =
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : platform === 'win32' ? (env.APPDATA ?? path.join(home, 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
  const stores = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'].map((product) => path.join(userData, product, 'User', 'globalStorage', EXTENSION_ID));
  stores.push(path.join(env.CLINE_DIR || path.join(home, '.cline'), 'data'));
  return [...new Set(stores.map((s) => path.resolve(s)))];
}

const API_FILE = 'api_conversation_history.json';
const UI_FILES = ['ui_messages.json', 'claude_messages.json'];

/** Whether a file is one of a Cline task's records, by name and by its folder (`tasks/<id>/`): its task id. */
export async function clineTaskFile(file: string): Promise<{ id: string; cwd?: string } | null> {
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

/** The Cline tasks that ran in `root` or a folder inside it (by the folder the task records), newest first. */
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

/** Read one Cline task: its API file and its UI file (a task given by either file reads both). */
export async function readClineSession(session: SessionFile): Promise<SessionRecord> {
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
