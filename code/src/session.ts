import { createReadStream, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

/**
 * Reading a coding agent's own session record, for a handoff brief.
 *
 * Claude Code keeps each session as JSONL under `~/.claude/projects/<folder>/<id>.jsonl`, where
 * `<folder>` is the working folder with every character that is not a letter or digit turned
 * into `-`. Codex keeps rollouts under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, filed by
 * date; the first line (`session_meta`) names the folder. Cursor's agent (the editor's Agent and
 * the `cursor-agent` CLI) keeps one transcript per chat under
 * `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`, where `<folder>` is the
 * workspace folder with each run of characters that are not letters or digits turned into one
 * `-` (none at the ends); the transcript itself does not name the folder.
 *
 * What is read, and nothing else:
 * - the user's prompts (typed text only; harness notes such as `<system-reminder>`, command
 *   output and Codex's environment context are skipped);
 * - the plan or todo list: Claude Code's `TodoWrite` (and `TaskCreate` / `TaskUpdate`), Codex's
 *   `update_plan`, Cursor's `CreatePlan` and `TodoWrite` (merged by todo id); the last state wins;
 * - which files the edit tools changed (paths only, never the text written), and the files its
 *   successful shell commands wrote, as far as the command line shows (`sed -i`, `> file`, ...);
 * - shell command lines and whether each run failed (the exit code only, never the output).
 *   Cursor's transcript holds no tool results at all: its commands are kept with their outcome
 *   marked as not recorded (never guessed), its edits are counted as made, and files its commands
 *   may have written are not read off the command line (git's list of uncommitted files has them);
 * - questions the agent asked: `AskUserQuestion` (Cursor: `AskQuestion`) calls left unanswered,
 *   and question sentences in the agent's last message after the user's last prompt.
 * Never read into the brief: reasoning / thinking blocks, tool outputs, file contents, the
 * agent's other messages, images.
 *
 * Shapes handled (checked read-only against local sessions, counting entry and field kinds only):
 * Claude Code `user` / `assistant` entries with `message.content` blocks (`text`, `tool_use`,
 * `tool_result` with `is_error`), `isMeta`, `isSidechain`, `toolUseResult.type`; Codex
 * `session_meta`, `turn_context`, `response_item` (`message`, `function_call`,
 * `custom_tool_call`, `local_shell_call` and their outputs) and `event_msg` (`user_message`,
 * `exec_command_end`, `item_completed` with `UserMessage`, `CommandExecution`, `FileChange`,
 * `AgentMessage`); Cursor `{ role, message: { content: [text | tool_use] } }` lines and
 * `turn_ended`, with the tools `StrReplace`, `Write`, `ApplyPatch`, `Delete`, `Shell`, `TodoWrite`,
 * `CreatePlan` and `AskQuestion` (inputs as listed at {@link CursorSession}).
 */

export type SessionAgent = 'claude-code' | 'codex' | 'cursor';

export const SESSION_AGENTS: readonly SessionAgent[] = ['claude-code', 'codex', 'cursor'];

export const AGENT_LABEL: Record<SessionAgent, string> = { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor' };

export type StepStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanStep {
  step: string;
  status: StepStatus;
}

/** How a file changed: by the agent's edit tools (`edited`, `created`, `deleted`), or `command`: written by a shell command it ran (read from the command line). */
export type FileChange = 'edited' | 'created' | 'deleted' | 'command';

export interface CommandRun {
  command: string;
  failed: boolean;
  exit?: number;
  /** The session's record does not hold how the run ended (Cursor keeps no tool results): `failed` says nothing. */
  unrecorded?: boolean;
}

/** Everything a brief is built from, before paths are made relative and text is masked and capped. */
export interface SessionRecord {
  agent: SessionAgent;
  id: string;
  cwd?: string;
  start?: number;
  end?: number;
  /** The user's typed prompts, oldest first. */
  prompts: string[];
  plan: PlanStep[];
  /** The tool the plan came from (`TodoWrite`, `update_plan`, ...). */
  planTool?: string;
  /** Absolute (or as-written) paths the session's edit tools (or, as `command`, its shell commands) changed, in first-touch order. */
  files: Map<string, FileChange>;
  /** Every shell command run, in order. */
  commands: CommandRun[];
  /** Questions still open when the session's record ends. */
  questions: string[];
  toolCalls: number;
}

function emptyRecord(agent: SessionAgent): SessionRecord {
  return { agent, id: '', prompts: [], plan: [], files: new Map(), commands: [], questions: [], toolCalls: 0 };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function time(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

function span(rec: SessionRecord, at: number | undefined): void {
  if (at === undefined) return;
  rec.start = rec.start === undefined ? at : Math.min(rec.start, at);
  rec.end = rec.end === undefined ? at : Math.max(rec.end, at);
}

/** Text the harness wraps in tags (reminders, hook output, command echoes), removed from prompts. */
const HARNESS_BLOCK = /<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|user-prompt-submit-hook|environment_context|user_instructions|turn_aborted)>[\s\S]*?<\/\1>/g;
/** A whole message that is a harness note, not something the user typed. */
const HARNESS_ONLY = /^\s*(<(task-notification|command-message|local-command-[a-z]+|bash-input|bash-stdout|environment_context|user_instructions|turn_aborted|user_shell_command|subagent_notification)>|Caveat: |\[Request interrupted|# AGENTS\.md instructions for )/;

/** The user's own words in a prompt, or undefined when the message is a harness note. */
export function promptText(raw: string): string | undefined {
  if (HARNESS_ONLY.test(raw)) return undefined;
  // A slash command: keep it as the user typed it, `/name args`.
  const cmd = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(raw);
  if (cmd) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1]?.trim() ?? '';
    const name = cmd[1]!.startsWith('/') ? cmd[1]! : `/${cmd[1]}`;
    return args ? `${name} ${args}` : undefined;
  }
  const text = raw.replace(HARNESS_BLOCK, '').trim();
  return text === '' ? undefined : text;
}

/** Question sentences in a message: lines or sentences that end with "?" (at most the last five). */
export function questionsIn(text: string): string[] {
  const out: string[] = [];
  const clean = text.replace(/```[\s\S]*?```/g, ' ');
  for (const line of clean.split('\n')) {
    const bare = line.replace(/^\s*([-*+]|\d+[.)]|#+|>)\s*/, '').replace(/\*\*/g, '').trim();
    for (const s of bare.split(/(?<=[.!?])\s+(?=[A-Z0-9"'`(])/)) {
      const q = s.trim();
      if (q.endsWith('?') && q.length >= 8) out.push(q);
    }
  }
  return out.slice(-5);
}

/** `["bash","-lc","x"]` → `x`; other argument lists joined with spaces. */
function argvCommand(argv: unknown): string | undefined {
  if (typeof argv === 'string') return str(argv);
  if (!Array.isArray(argv) || !argv.every((a) => typeof a === 'string')) return undefined;
  const list = argv as string[];
  if (list.length >= 3 && /(^|\/)(ba|z|da|fi)?sh$/.test(list[0]!) && /^-\w*c$/.test(list[1]!)) return str(list[2]);
  return str(list.join(' '));
}

function stepStatus(v: unknown): StepStatus {
  return v === 'completed' || v === 'in_progress' ? v : 'pending';
}

// ---------------------------------------------------------------------------------------------
// Files a shell command wrote

const SHELL_OPS = new Set(['&&', '||', ';', '|', '&', '\n']);

/** A shell line as words and operators; quotes and backslashes are undone, `$...` is left as written. */
function shellWords(line: string): string[] {
  const out: string[] = [];
  let word = '';
  let quoted = false;
  const push = (): void => {
    if (word !== '' || quoted) out.push(word);
    word = '';
    quoted = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'" || c === '"') {
      const end = line.indexOf(c, i + 1);
      if (end < 0) return out; // unbalanced: give up on the rest
      word += line.slice(i + 1, end);
      quoted = true;
      i = end;
    } else if (c === '\\' && i + 1 < line.length) {
      word += line[++i];
    } else if (c === ' ' || c === '\t') {
      push();
    } else if (c === '\n' || c === ';' || c === '|' || c === '&') {
      push();
      const two = line.slice(i, i + 2);
      if (two === '&&' || two === '||') {
        out.push(two);
        i++;
      } else if (c === '&' && line[i + 1] === '>') {
        out.push(line[i + 2] === '>' ? '&>>' : '&>');
        i += line[i + 2] === '>' ? 2 : 1;
      } else out.push(c);
    } else if (c === '>' || c === '<') {
      // `2>`, `>>`, `>&2`, `<<`: the fd number stays with the operator.
      const fd = /^\d$/.test(word) ? word : '';
      if (fd) word = '';
      else push();
      let op = fd + c;
      while (line[i + 1] === c || line[i + 1] === '&') op += line[++i];
      out.push(op);
    } else word += c;
  }
  push();
  return out;
}

const NOT_A_FILE = /[*?[\]$`(){}]|^-|^\/dev\//;

/**
 * The files a successful shell command most likely wrote, by reading the command line only:
 * redirections (`> f`, `>> f`, `&> f`), `sed -i` / `perl -i` in-place edits, `tee`, `touch`,
 * `cp` / `mv` targets and `rm` (deleted). A leading `cd dir &&` is followed. Globs, variables and
 * anything it cannot be sure of are skipped: the brief would rather leave a file out than name a
 * wrong one.
 */
export function commandFiles(command: string, cwd = '.'): { path: string; change: FileChange }[] {
  const words = shellWords(command);
  const found: { path: string; change: FileChange }[] = [];
  let dir = cwd;
  const add = (file: string | undefined, change: FileChange): void => {
    if (file && !NOT_A_FILE.test(file)) found.push({ path: path.resolve(dir, file), change });
  };
  let start = 0;
  for (let i = 0; i <= words.length; i++) {
    if (i < words.length && !SHELL_OPS.has(words[i]!)) continue;
    const seg = words.slice(start, i);
    start = i + 1;
    const argv: string[] = [];
    for (let k = 0; k < seg.length; k++) {
      const w = seg[k]!;
      if (/^(\d?>>?|&>>?)$/.test(w)) add(seg[++k], 'command');
      else if (/^\d?(<|<<|<<<|>&|<&)/.test(w)) k++; // input, here-docs, fd duplication: no file written
      else argv.push(w);
    }
    while (argv.length && /^[A-Za-z_]\w*=/.test(argv[0]!)) argv.shift();
    if (argv[0] === 'sudo' || argv[0] === 'command') argv.shift();
    const [prog = '', ...args] = argv;
    const name = path.basename(prog);
    const plain = args.filter((a) => !a.startsWith('-'));
    if (name === 'cd') {
      if (plain[0] && !NOT_A_FILE.test(plain[0])) dir = path.resolve(dir, plain[0]);
    } else if (name === 'sed' || name === 'gsed') {
      if (!args.some((a) => /^(-i|--in-place)/.test(a) || /^-[a-zA-Z]*i/.test(a))) continue;
      // The script is the first plain word unless -e / -f gave it.
      const given = args.some((a) => a === '-e' || a === '-f' || a === '--expression' || a === '--file');
      const rest: string[] = [];
      for (let k = 0; k < args.length; k++) {
        if (args[k] === '-e' || args[k] === '-f') k++;
        else if (args[k] !== '' && !args[k]!.startsWith('-')) rest.push(args[k]!); // '' is macOS's `-i ''`
      }
      for (const f of given ? rest : rest.slice(1)) add(f, 'command');
    } else if (name === 'perl') {
      if (!args.some((a) => /^-[a-zA-Z]*i/.test(a))) continue;
      const rest: string[] = [];
      for (let k = 0; k < args.length; k++) {
        if (/^-[a-zA-Z]*e$/.test(args[k]!)) k++;
        else if (!args[k]!.startsWith('-')) rest.push(args[k]!);
      }
      for (const f of rest) add(f, 'command');
    } else if (name === 'tee' || name === 'touch') {
      for (const f of plain) add(f, 'command');
    } else if (name === 'rm') {
      for (const f of plain) add(f, 'deleted');
    } else if ((name === 'cp' || name === 'mv') && plain.length >= 2 && !args.some((a) => a === '-t' || a.startsWith('--target-directory'))) {
      add(plain[plain.length - 1], 'command');
    }
  }
  return found;
}

/** Add the files successful commands wrote, after what the edit tools recorded (which wins). */
function addCommandFiles(rec: SessionRecord): void {
  for (const run of rec.commands) {
    // A run whose outcome is not recorded may have changed nothing: not guessed.
    if (run.failed || run.unrecorded) continue;
    for (const f of commandFiles(run.command, rec.cwd ?? '.')) {
      const had = rec.files.get(f.path);
      if (f.change === 'deleted') rec.files.set(f.path, 'deleted');
      else if (had === undefined || had === 'deleted') rec.files.set(f.path, 'command');
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Claude Code

const CLAUDE_EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** Claude Code transcript, one line at a time ({@link line}, then {@link finish}). */
export class ClaudeSession {
  readonly rec = emptyRecord('claude-code');
  private readonly pendingEdits = new Map<string, { file: string; tool: string }>();
  private readonly pendingRuns = new Map<string, string>();
  private readonly pendingTasks = new Map<string, string>();
  private readonly asks = new Map<string, string[]>();
  private readonly tasks = new Map<string, PlanStep>();
  private lastAssistantText = '';

  line(text: string): void {
    if (!text.includes('"user"') && !text.includes('"assistant"')) return;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(text);
    } catch {
      return;
    }
    if (e.type !== 'user' && e.type !== 'assistant') return;
    // Sub-agents' turns are theirs, not the session's.
    if (e.isSidechain === true) return;
    const rec = this.rec;
    if (!rec.id) rec.id = str(e.sessionId) ?? '';
    rec.cwd ??= str(e.cwd);
    const at = time(e.timestamp);
    span(rec, at);
    const content = obj(e.message).content;
    if (e.type === 'user') {
      if (e.isMeta === true || e.isCompactSummary === true) return;
      if (typeof content === 'string') return this.prompt(content);
      if (!Array.isArray(content)) return;
      const texts: string[] = [];
      for (const b of content as unknown[]) {
        const block = obj(b);
        if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
        else if (block.type === 'tool_result') this.result(str(block.tool_use_id), block.is_error === true, e.toolUseResult);
      }
      if (texts.length) this.prompt(texts.join('\n'));
      return;
    }
    if (!Array.isArray(content)) return;
    for (const b of content as unknown[]) {
      const block = obj(b);
      if (block.type === 'text' && typeof block.text === 'string') this.lastAssistantText = block.text;
      if (block.type !== 'tool_use') continue;
      rec.toolCalls++;
      const name = str(block.name) ?? '';
      const input = obj(block.input);
      const id = str(block.id) ?? `call-${rec.toolCalls}`;
      if (CLAUDE_EDIT_TOOLS.has(name)) {
        const file = str(input.file_path) ?? str(input.notebook_path);
        if (file) this.pendingEdits.set(id, { file, tool: name });
      } else if (name === 'Bash') {
        const cmd = str(input.command);
        if (cmd) this.pendingRuns.set(id, cmd);
      } else if (name === 'TodoWrite' && Array.isArray(input.todos)) {
        rec.plan = (input.todos as unknown[]).flatMap((t) => {
          const todo = obj(t);
          const step = str(todo.content) ?? str(todo.activeForm);
          return step ? [{ step, status: stepStatus(todo.status) }] : [];
        });
        rec.planTool = 'TodoWrite';
      } else if (name === 'TaskCreate') {
        const step = str(input.subject) ?? str(input.description);
        if (step) this.pendingTasks.set(id, step);
      } else if (name === 'TaskUpdate') {
        const task = this.tasks.get(String(input.taskId ?? ''));
        if (task) {
          if (input.status === 'deleted') this.tasks.delete(String(input.taskId));
          else {
            task.status = stepStatus(input.status ?? task.status);
            task.step = str(input.subject) ?? task.step;
          }
          this.syncTasks();
        }
      } else if (name === 'AskUserQuestion' && Array.isArray(input.questions)) {
        const qs = (input.questions as unknown[]).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
        if (qs.length) this.asks.set(id, qs);
      }
    }
  }

  private prompt(raw: string): void {
    const text = promptText(raw);
    if (text === undefined) return;
    this.rec.prompts.push(text);
    // A new prompt answers whatever was asked before it.
    this.asks.clear();
    this.lastAssistantText = '';
  }

  private result(id: string | undefined, isError: boolean, toolUseResult: unknown): void {
    if (!id) return;
    const edit = this.pendingEdits.get(id);
    if (edit) {
      this.pendingEdits.delete(id);
      if (!isError) {
        const created = obj(toolUseResult).type === 'create';
        if (!this.rec.files.has(edit.file)) this.rec.files.set(edit.file, created ? 'created' : 'edited');
      }
      return;
    }
    const run = this.pendingRuns.get(id);
    if (run !== undefined) {
      this.pendingRuns.delete(id);
      // A failed Bash call's result text starts "Error: Exit code N"; only the number is kept.
      const code = typeof toolUseResult === 'string' ? /Exit code (\d+)/.exec(toolUseResult)?.[1] : undefined;
      this.rec.commands.push({ command: run, failed: isError, ...(code !== undefined ? { exit: Number(code) } : {}) });
      return;
    }
    const task = this.pendingTasks.get(id);
    if (task !== undefined) {
      this.pendingTasks.delete(id);
      if (isError) return;
      // Task ids count up from 1 in creation order; the result names the id ("Task #3 ...").
      const named = typeof toolUseResult === 'object' ? str(obj(obj(toolUseResult).task).id) : undefined;
      const taskId = named ?? String(this.tasks.size + 1);
      this.tasks.set(taskId, { step: task, status: 'pending' });
      this.syncTasks();
      return;
    }
    if (this.asks.has(id) && !isError) this.asks.delete(id);
  }

  private syncTasks(): void {
    this.rec.plan = [...this.tasks.values()].map((t) => ({ ...t }));
    this.rec.planTool = 'TaskCreate / TaskUpdate';
  }

  finish(): SessionRecord {
    // Calls with no result yet: the session ended while they ran.
    for (const cmd of this.pendingRuns.values()) this.rec.commands.push({ command: cmd, failed: false });
    addCommandFiles(this.rec);
    this.rec.questions = [...[...this.asks.values()].flat(), ...questionsIn(this.lastAssistantText)].slice(-5);
    return this.rec;
  }
}

// ---------------------------------------------------------------------------------------------
// Codex

/** One file operation of an `apply_patch` envelope: `*** Add File:`, `*** Update File:` (+ `*** Move to:`), `*** Delete File:`. */
export function patchFiles(text: string): { path: string; change: FileChange }[] {
  if (!text.includes('*** Begin Patch')) return [];
  // The envelope may sit in a string literal with escaped newlines (Codex Desktop's exec scripts).
  let body = text;
  for (let i = 0; i < 3 && !/\*\*\* Begin Patch\r?\n/.test(body); i++) body = body.replace(/\\\\/g, '\\').replace(/\\n/g, '\n');
  const out: { path: string; change: FileChange }[] = [];
  for (const m of body.matchAll(/^\*\*\* (Add|Update|Delete) File: ([^\n\r]+)|^\*\*\* Move to: ([^\n\r]+)/gm)) {
    if (m[3]) {
      const last = out[out.length - 1];
      if (last) {
        out.push({ path: m[3].trim(), change: 'created' });
        last.change = 'deleted';
      }
      continue;
    }
    out.push({ path: m[2]!.trim(), change: m[1] === 'Add' ? 'created' : m[1] === 'Delete' ? 'deleted' : 'edited' });
  }
  return out;
}

/** Every string inside a value, at most `max`. */
function strings(value: unknown, out: string[] = [], max = 200): string[] {
  if (out.length >= max) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out, max);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) strings(v, out, max);
  return out;
}

/** The exit code a function-call output reports (JSON `metadata.exit_code`, or a text line); undefined if none. */
function exitCodeOf(output: unknown): number | undefined {
  const text = typeof output === 'string' ? output : Array.isArray(output) ? output.map((p) => str(obj(p).text) ?? '').join('\n') : '';
  try {
    const code = obj(obj(JSON.parse(text)).metadata).exit_code;
    if (typeof code === 'number') return code;
  } catch {
    // plain text
  }
  const m = /(?:Process exited with code|Exit code:?|exited with code)\s*(-?\d+)/i.exec(text);
  return m ? Number(m[1]) : undefined;
}

const ONLY_APPLY_PATCH = /^\s*(cd\s+[^;&|]+(&&|;)\s*)?apply_patch\b/;

/** Codex rollout, one line at a time ({@link line}, then {@link finish}). */
export class CodexSession {
  readonly rec = emptyRecord('codex');
  /** `session_meta.parent_thread_id`: this rollout is a sub-agent's. */
  parent?: string;
  // Codex writes the same prompt (and command) more than once: as a response item and as an
  // event. Events are used when the rollout has them, response items otherwise.
  private readonly eventPrompts: string[] = [];
  private readonly itemPrompts: string[] = [];
  private readonly eventRuns: CommandRun[] = [];
  private readonly callRuns: CommandRun[] = [];
  private readonly pendingCalls = new Map<string, { command?: string; files: { path: string; change: FileChange }[] }>();
  private readonly patchEdits: { path: string; change: FileChange }[] = [];
  private readonly fileChanges: { path: string; change: FileChange }[] = [];
  private cwd: string | undefined;
  private lastAssistantText = '';

  line(text: string): void {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(text);
    } catch {
      return;
    }
    const p = obj(e.payload);
    const rec = this.rec;
    const at = time(e.timestamp);
    if (e.type === 'session_meta') {
      rec.id ||= str(p.id) ?? '';
      this.cwd ??= str(p.cwd);
      rec.cwd ??= this.cwd;
      this.parent = str(p.parent_thread_id);
      span(rec, time(p.timestamp) ?? at);
      return;
    }
    if (e.type === 'turn_context') {
      this.cwd = str(p.cwd) ?? this.cwd;
      rec.cwd ??= this.cwd;
      return;
    }
    if (e.type === 'event_msg') {
      span(rec, at);
      if (p.type === 'user_message' && typeof p.message === 'string') this.prompt(p.message, this.eventPrompts);
      else if (p.type === 'agent_message' && typeof p.message === 'string') this.lastAssistantText = p.message;
      else if (p.type === 'exec_command_end') this.eventRun(p.command, p.exit_code);
      else if (p.type === 'plan_update' && Array.isArray(p.plan)) this.plan(p.plan);
      else if (p.type === 'item_completed') this.item(obj(p.item));
      return;
    }
    if (e.type !== 'response_item') return;
    span(rec, at);
    const kind = p.type;
    if (kind === 'message') {
      const parts = Array.isArray(p.content) ? (p.content as unknown[]).map((c) => str(obj(c).text) ?? '') : [];
      if (p.role === 'user') this.prompt(parts.join('\n'), this.itemPrompts);
      else if (p.role === 'assistant') this.lastAssistantText = parts.join('\n');
      return;
    }
    if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
      const id = str(p.call_id);
      const call = id ? this.pendingCalls.get(id) : undefined;
      if (!call) return;
      this.pendingCalls.delete(id!);
      const exit = exitCodeOf(p.output);
      // A patch run as a command (`apply_patch <<'EOF'` through exec_command) that exited non-zero
      // changed nothing; current Codex often says so only by "Process exited with code 1".
      const patchFailed =
        (exit !== undefined && exit !== 0) || /apply_patch verification failed|failed to apply patch|invalid patch|invalid hunk/i.test(JSON.stringify(p.output ?? ''));
      if (!patchFailed) this.patchEdits.push(...call.files);
      if (call.command !== undefined) this.callRuns.push({ command: call.command, failed: exit !== undefined && exit !== 0, ...(exit !== undefined ? { exit } : {}) });
      return;
    }
    if (kind !== 'function_call' && kind !== 'custom_tool_call' && kind !== 'local_shell_call') return;
    rec.toolCalls++;
    const name = str(p.name) ?? (kind === 'local_shell_call' ? 'shell' : '');
    let args: unknown = kind === 'local_shell_call' ? p.action : kind === 'custom_tool_call' ? p.input : p.arguments;
    if (typeof args === 'string' && kind === 'function_call') {
      try {
        args = JSON.parse(args);
      } catch {
        // raw text
      }
    }
    const given = obj(args);
    if (name === 'update_plan') {
      const parsed = typeof args === 'string' ? (() => { try { return obj(JSON.parse(args as string)); } catch { return {}; } })() : given;
      if (Array.isArray(parsed.plan)) this.plan(parsed.plan);
      return;
    }
    let command: string | undefined;
    if (name === 'exec_command') command = str(given.cmd);
    else if (kind === 'local_shell_call' || name === 'shell' || name === 'shell_command' || name === 'container.exec') command = argvCommand(given.command);
    const files = strings(args).flatMap(patchFiles);
    if (command !== undefined && files.length > 0 && ONLY_APPLY_PATCH.test(command)) command = undefined;
    const id = str(p.call_id) ?? `call-${rec.toolCalls}`;
    if (command !== undefined || files.length > 0) this.pendingCalls.set(id, { command, files });
  }

  private prompt(raw: string, into: string[]): void {
    const text = promptText(raw);
    if (text === undefined) return;
    into.push(text);
    this.lastAssistantText = '';
  }

  private plan(steps: unknown[]): void {
    this.rec.plan = steps.flatMap((s) => {
      const item = obj(s);
      const step = str(item.step) ?? str(item.text);
      return step ? [{ step, status: stepStatus(item.status) }] : [];
    });
    this.rec.planTool = 'update_plan';
  }

  private eventRun(command: unknown, exit: unknown): void {
    const cmd = argvCommand(command);
    if (cmd === undefined || ONLY_APPLY_PATCH.test(cmd)) return;
    const code = typeof exit === 'number' ? exit : undefined;
    this.eventRuns.push({ command: cmd, failed: code !== undefined && code !== 0, ...(code !== undefined ? { exit: code } : {}) });
  }

  /** Codex Desktop's `item_completed` events. */
  private item(it: Record<string, unknown>): void {
    if (it.type === 'UserMessage' && Array.isArray(it.content)) {
      this.prompt((it.content as unknown[]).map((c) => (obj(c).type === 'text' ? (str(obj(c).text) ?? '') : '')).join('\n'), this.eventPrompts);
    } else if (it.type === 'AgentMessage' && Array.isArray(it.content)) {
      this.lastAssistantText = (it.content as unknown[]).map((c) => str(obj(c).text) ?? '').join('\n');
    } else if (it.type === 'CommandExecution') {
      const code = typeof it.exit_code === 'number' ? it.exit_code : it.status === 'failed' ? 1 : undefined;
      this.eventRun(it.command, code);
    } else if (it.type === 'FileChange' && (it.status === undefined || it.status === 'completed')) {
      for (const [file, change] of Object.entries(obj(it.changes))) {
        const c = obj(change);
        const moved = str(c.move_path);
        if (moved) {
          this.fileChanges.push({ path: file, change: 'deleted' }, { path: moved, change: 'created' });
          continue;
        }
        this.fileChanges.push({ path: file, change: c.type === 'add' ? 'created' : c.type === 'delete' ? 'deleted' : 'edited' });
      }
    }
  }

  finish(): SessionRecord {
    const rec = this.rec;
    rec.prompts = this.eventPrompts.length > 0 ? this.eventPrompts : this.itemPrompts;
    rec.commands = this.eventRuns.length > 0 ? this.eventRuns : this.callRuns;
    // Calls with no output yet: the session ended while they ran.
    for (const call of this.pendingCalls.values()) {
      if (call.command !== undefined && this.eventRuns.length === 0) rec.commands.push({ command: call.command, failed: false });
      this.patchEdits.push(...call.files);
    }
    const base = rec.cwd ?? '.';
    for (const f of this.fileChanges.length > 0 ? this.fileChanges : this.patchEdits) {
      const file = path.resolve(base, f.path);
      const had = rec.files.get(file);
      // Created then edited stays created; anything then deleted is deleted.
      rec.files.set(file, f.change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : (had ?? f.change));
    }
    addCommandFiles(rec);
    rec.questions = questionsIn(this.lastAssistantText);
    return rec;
  }
}

// ---------------------------------------------------------------------------------------------
// Cursor

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Cursor's turn time: `<timestamp>Sunday, Dec 20, 2026, 7:05 PM (UTC+8)</timestamp>` at the start of
 * a person's message (the weekday is optional; the zone may be `UTC-5`, `UTC+5:30` or `UTC`).
 * Unix ms of that minute, or undefined when the text holds none.
 */
export function cursorTurnTime(text: string): number | undefined {
  const m = /<timestamp>\s*(?:[A-Za-z]+,\s*)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4}),?\s+(\d{1,2}):(\d{2})\s*([AaPp][Mm])\s*\(\s*(?:UTC|GMT)\s*(?:([+-])(\d{1,2})(?::?(\d{2}))?)?\s*\)\s*<\/timestamp>/.exec(text);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase());
  if (month < 0) return undefined;
  let hour = Number(m[4]) % 12;
  if (m[6]!.toLowerCase() === 'pm') hour += 12;
  const offset = m[7] ? (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9] ?? 0)) : 0;
  const ms = Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offset * 60_000;
  return Number.isFinite(ms) ? ms : undefined;
}

/** The person's own words in a Cursor message: `<user_query>` when Cursor wraps them, else the plain text. */
function cursorPrompt(text: string): string | undefined {
  const query = /<user_query>([\s\S]*?)(?:<\/user_query>|$)/.exec(text);
  const said = (query ? query[1]! : text.replace(/<timestamp>[\s\S]*?<\/timestamp>/g, '')).trim();
  // Context Cursor attaches on its own (open files, rules, attachments) comes as tagged blocks.
  if (!said || (!query && said.startsWith('<'))) return undefined;
  return promptText(said);
}

/** Why a Cursor command's outcome is not in the brief. */
export const CURSOR_NO_RESULT = "Cursor's transcript records the command, not its output or exit code";

/**
 * Cursor agent transcript, one line at a time ({@link line}, then {@link finish}). Its format is not
 * documented; only this shape is read (checked read-only against local transcripts, counting entry,
 * tool and field kinds only):
 *
 *     { "role": "user" | "assistant", "message": { "content": [ { "type": "text", "text" }
 *                                                             | { "type": "tool_use", "name", "input" } ] } }
 *     { "type": "turn_ended", "status": "success" | "error" | "aborted" }
 *
 * Tools read: `StrReplace` / `Write` / `Delete` `{ path, ... }` and `ApplyPatch` (the input is a
 * `*** Begin Patch` envelope) for files; `Shell` `{ command, working_directory?, is_background? }`;
 * `TodoWrite` `{ merge, todos: [{ id, content?, status }] }` (with `merge` the todos update the
 * list by id) and `CreatePlan` `{ name, overview, plan, todos: [{ id, content }] }` for the plan;
 * `AskQuestion` `{ title?, questions: [{ id, prompt, options }] }` for questions. There are no tool
 * results: an edit is counted as made, a command's outcome is not known, and a question counts as
 * answered once the agent went on to call another tool or the person wrote again.
 */
export class CursorSession {
  readonly rec = emptyRecord('cursor');
  private readonly todos = new Map<string, PlanStep>();
  private readonly tools = new Set<string>();
  private asks: string[] = [];
  private lastAssistantText = '';

  constructor(cwd?: string) {
    if (cwd) this.rec.cwd = cwd;
  }

  line(text: string): void {
    if (!text.includes('"user"') && !text.includes('"assistant"')) return;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(text);
    } catch {
      return;
    }
    if (e.type !== undefined || (e.role !== 'user' && e.role !== 'assistant')) return;
    const content = obj(e.message).content;
    if (!Array.isArray(content)) return;
    for (const b of content as unknown[]) {
      const part = obj(b);
      if (e.role === 'user') {
        if (part.type === 'text' && typeof part.text === 'string') this.userText(part.text);
      } else if (part.type === 'text' && typeof part.text === 'string') {
        this.lastAssistantText = part.text;
      } else if (part.type === 'tool_use') {
        this.toolUse(str(part.name) ?? '', part.input);
      }
    }
  }

  private userText(text: string): void {
    span(this.rec, cursorTurnTime(text.slice(0, 400)));
    const said = cursorPrompt(text);
    if (said === undefined) return;
    this.rec.prompts.push(said);
    this.asks = [];
    this.lastAssistantText = '';
  }

  private file(p: string, change: FileChange): void {
    const file = path.resolve(this.rec.cwd ?? '.', p);
    const had = this.rec.files.get(file);
    // Anything then deleted is deleted; created then edited stays created.
    this.rec.files.set(file, change === 'deleted' ? 'deleted' : had === 'created' ? 'created' : change);
  }

  private toolUse(name: string, input: unknown): void {
    this.rec.toolCalls++;
    // The agent went on: whatever it asked before was answered (or set aside).
    if (name !== 'AskQuestion') this.asks = [];
    const given = obj(input);
    if (name === 'StrReplace' || name === 'Write') {
      const p = str(given.path);
      if (p) this.file(p, 'edited');
    } else if (name === 'Delete') {
      const p = str(given.path);
      if (p) this.file(p, 'deleted');
    } else if (name === 'ApplyPatch') {
      const patch = typeof input === 'string' ? input : (str(given.patch) ?? str(given.raw) ?? str(given.input) ?? '');
      for (const f of patchFiles(patch)) this.file(f.path, f.change);
    } else if (name === 'Shell') {
      const command = str(given.command);
      if (command) this.rec.commands.push({ command, failed: false, unrecorded: true });
    } else if (name === 'TodoWrite' && Array.isArray(given.todos)) {
      if (given.merge !== true) this.todos.clear();
      this.mergeTodos(given.todos as unknown[]);
      this.tools.add('TodoWrite');
    } else if (name === 'CreatePlan') {
      this.todos.clear();
      this.mergeTodos(Array.isArray(given.todos) ? (given.todos as unknown[]) : []);
      this.tools.add('CreatePlan');
    } else if (name === 'AskQuestion' && Array.isArray(given.questions)) {
      this.asks = (given.questions as unknown[]).flatMap((q) => (str(obj(q).prompt) ? [str(obj(q).prompt)!] : []));
    }
  }

  private mergeTodos(list: unknown[]): void {
    list.forEach((t, i) => {
      const todo = obj(t);
      const id = str(todo.id) ?? `#${this.todos.size + i}`;
      const had = this.todos.get(id);
      // A cancelled todo is no longer work to do.
      if (todo.status === 'cancelled') {
        this.todos.delete(id);
        return;
      }
      const step = str(todo.content) ?? had?.step;
      if (!step) return;
      this.todos.set(id, { step, status: todo.status === undefined && had ? had.status : stepStatus(todo.status) });
    });
  }

  finish(): SessionRecord {
    const rec = this.rec;
    rec.plan = [...this.todos.values()].map((t) => ({ ...t }));
    if (rec.plan.length) rec.planTool = [...this.tools].join(' / ');
    rec.questions = [...this.asks, ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

/** Parse a whole session held in memory (tests, small files). `cwd`: the folder a Cursor session ran in (its transcript does not say). */
export function parseSession(agent: SessionAgent, text: string, cwd?: string): SessionRecord {
  const parser = agent === 'claude-code' ? new ClaudeSession() : agent === 'codex' ? new CodexSession() : new CursorSession(cwd);
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

// ---------------------------------------------------------------------------------------------
// Finding sessions on disk

export interface SessionFile {
  agent: SessionAgent;
  id: string;
  file: string;
  /** Unix ms of the last write. */
  modified: number;
  /** The folder the session ran in, when the file does not say (Cursor: the folder it is filed under). */
  cwd?: string;
}

/** Claude Code's config folder: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function claudeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude');
}

/** Codex's home: `$CODEX_HOME`, else `~/.codex`. */
export function codexDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
}

/**
 * Cursor's data folder: `$BATON_CURSOR_DIR` (Baton's own setting, for tests and unusual installs;
 * Cursor has none), else `~/.cursor`.
 */
export function cursorDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.BATON_CURSOR_DIR || path.join(env.HOME || os.homedir(), '.cursor');
}

/** The project folder name Cursor files a workspace folder's transcripts under. */
export function cursorFolderName(dir: string): string {
  return dir.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Whether a file's first line is a Cursor transcript line: `{ role, message }` with no `type` (Claude Code's all carry one), or `turn_ended`. */
async function isCursorFile(file: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const newline = text.indexOf('\n');
    const e = obj(JSON.parse(newline >= 0 ? text.slice(0, newline) : text));
    if (e.type === 'turn_ended') return true;
    return e.type === undefined && (e.role === 'user' || e.role === 'assistant') && Object.keys(obj(e.message)).length > 0;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/** The transcript folder name Claude Code uses for a working folder. */
export function claudeFolderName(dir: string): string {
  return dir.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * The names a folder may have been recorded under: as given, its real path, and on macOS with
 * and without `/private` (`/tmp` and `/var` are links into it, and git reports the real path).
 */
export function folderAliases(dirs: string | string[]): string[] {
  const out = new Set<string>();
  for (const d of Array.isArray(dirs) ? dirs : [dirs]) {
    const abs = path.resolve(d);
    out.add(abs);
    try {
      out.add(realpathSync(abs));
    } catch {
      // gone, or not reachable
    }
  }
  for (const d of [...out]) {
    if (d.startsWith('/private/')) out.add(d.slice('/private'.length));
    else if (/^\/(tmp|var)(\/|$)/.test(d)) out.add(`/private${d}`);
  }
  return [...out];
}

export function within(dir: string, root: string): boolean {
  const rel = path.relative(root, dir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The first `cwd` (Claude Code) or `session_meta` (Codex) in a file's first 256 KB. */
async function head(file: string): Promise<{ cwd?: string; id?: string; parent?: string; codex: boolean } | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    const complete = bytesRead < buf.length ? lines : lines.slice(0, -1);
    for (const line of complete) {
      if (!line.trim()) continue;
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e.type === 'session_meta') {
        const p = obj(e.payload);
        return { cwd: str(p.cwd), id: str(p.id), parent: str(p.parent_thread_id), codex: true };
      }
      if (str(e.cwd)) return { cwd: str(e.cwd), id: str(e.sessionId), codex: false };
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function jsonlFiles(dir: string, depth: number, out: string[] = []): Promise<string[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) await jsonlFiles(full, depth - 1, out);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

/** Most Codex rollouts whose first line is read when looking for a folder's sessions (newest first). */
const MAX_CODEX_HEADS = 2000;

/**
 * The Claude Code, Codex and Cursor sessions that ran in `root` or a folder inside it, newest first.
 * Codex sub-agents' rollouts and Claude Code's and Cursor's sub-agent transcripts are not listed.
 * Cursor's transcripts do not name their folder, so only those filed under `root` itself are
 * found (a Cursor workspace opened on a folder inside the repository is not).
 */
export async function findSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const found: SessionFile[] = [];
  const stamp = async (file: string): Promise<number | null> => (await fs.stat(file).catch(() => null))?.mtimeMs ?? null;

  // Claude Code: the folder named after the root, and folders named after folders inside it
  // (a name prefix, confirmed by the cwd the transcript records).
  const projects = path.join(claudeDir(env), 'projects');
  const names = roots.map(claudeFolderName);
  let folders: string[] = [];
  try {
    folders = (await fs.readdir(projects)).filter((f) => names.some((n) => f === n || f.startsWith(`${n}-`)));
  } catch {
    // no Claude Code here
  }
  for (const folder of folders) {
    for (const file of await jsonlFiles(path.join(projects, folder), 0)) {
      const h = await head(file);
      if (!h || h.codex || !h.cwd || !roots.some((r) => within(path.resolve(h.cwd!), r))) continue;
      const modified = await stamp(file);
      if (modified !== null) found.push({ agent: 'claude-code', id: path.basename(file, '.jsonl'), file, modified });
    }
  }

  // Codex: rollouts filed by date; the first line names the folder.
  const rollouts = await jsonlFiles(path.join(codexDir(env), 'sessions'), 4);
  const stamped = (await Promise.all(rollouts.map(async (file) => ({ file, modified: await stamp(file) })))).filter(
    (r): r is { file: string; modified: number } => r.modified !== null,
  );
  stamped.sort((a, b) => b.modified - a.modified);
  for (const { file, modified } of stamped.slice(0, MAX_CODEX_HEADS)) {
    const h = await head(file);
    if (!h || !h.codex || h.parent || !h.cwd || !roots.some((r) => within(path.resolve(h.cwd!), r))) continue;
    const id = h.id ?? /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i.exec(file)?.[1] ?? path.basename(file, '.jsonl');
    found.push({ agent: 'codex', id, file, modified });
  }

  // Cursor: agent-transcripts/<id>/<id>.jsonl in the project filed under the folder's name.
  const cursorProjects = path.join(cursorDir(env), 'projects');
  const seen = new Set<string>();
  let available: string[] | undefined;
  for (const root of roots) {
    const name = cursorFolderName(root);
    if (!name) continue;
    let folder = path.join(cursorProjects, name, 'agent-transcripts');
    let ids = await fs.readdir(folder).catch(() => null);
    if (ids === null) {
      // Letter case may differ (a Windows drive letter): look the name up once, ignoring case.
      available ??= await fs.readdir(cursorProjects).catch(() => [] as string[]);
      const match = available.find((n) => n.toLowerCase() === name.toLowerCase());
      if (!match) continue;
      folder = path.join(cursorProjects, match, 'agent-transcripts');
      ids = await fs.readdir(folder).catch(() => [] as string[]);
    }
    for (const id of ids) {
      const file = path.join(folder, id, `${id}.jsonl`);
      if (seen.has(file)) continue;
      seen.add(file);
      const modified = await stamp(file);
      if (modified !== null) found.push({ agent: 'cursor', id, file, modified, cwd: root });
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/**
 * Pick a session: `latest` (or nothing) = the newest; `claude-code` / `codex` / `cursor` = that
 * agent's newest; a path to a `.jsonl` file; or an id, or an id prefix of at least 4 characters.
 */
export async function pickSession(sessions: SessionFile[], wanted: string | undefined, root: string): Promise<SessionFile> {
  // `root` only names the folder in messages.
  const w = (wanted ?? 'latest').trim();
  if (w.endsWith('.jsonl')) {
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    const h = await head(file);
    if (!h && (await isCursorFile(file))) return { agent: 'cursor', id: path.basename(file, '.jsonl'), file, modified: info.mtimeMs, cwd: path.resolve(root) };
    return { agent: h?.codex ? 'codex' : 'claude-code', id: h?.id ?? path.basename(file, '.jsonl'), file, modified: info.mtimeMs };
  }
  const agent = (SESSION_AGENTS as readonly string[]).includes(w) ? (w as SessionAgent) : undefined;
  const pool = agent ? sessions.filter((s) => s.agent === agent) : sessions;
  if (pool.length === 0) {
    throw new Error(
      `No ${agent ? AGENT_LABEL[agent] : 'Claude Code, Codex or Cursor'} session found for ${path.basename(root)}. ` +
        'Sessions are read from ~/.claude/projects, ~/.codex/sessions and ~/.cursor/projects (or CLAUDE_CONFIG_DIR / CODEX_HOME / BATON_CURSOR_DIR); run this in the folder the agent ran in, or pass --from-session <path to a .jsonl file>.',
    );
  }
  if (w === 'latest' || agent) return pool[0]!;
  const matches = w.length >= 4 ? pool.filter((s) => s.id === w || s.id.startsWith(w)) : [];
  if (matches.length === 1) return matches[0]!;
  const list = pool.slice(0, 5).map((s) => `  ${s.id.slice(0, 8)}  ${AGENT_LABEL[s.agent]}  ${new Date(s.modified).toISOString().slice(0, 16).replace('T', ' ')}`).join('\n');
  throw new Error(`${matches.length > 1 ? 'More than one session starts with' : 'No session matches'} "${w}". Newest sessions here:\n${list}`);
}

/** Read a session file, one line at a time (transcripts reach hundreds of MB). */
export async function readSession(session: SessionFile): Promise<SessionRecord> {
  const parser = session.agent === 'claude-code' ? new ClaudeSession() : session.agent === 'codex' ? new CodexSession() : new CursorSession(session.cwd);
  const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line) parser.line(line);
  const rec = parser.finish();
  rec.id ||= session.id;
  // Cursor times each turn to the minute only: the session ran at least until its file was last written.
  if (session.agent === 'cursor' && rec.start !== undefined && rec.end !== undefined && session.modified > rec.end) rec.end = session.modified;
  return rec;
}
