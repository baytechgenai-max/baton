import { createHash } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { aiderHistoryFile, findAiderSessions, parseAiderHistory, readAiderSession } from './aider-session.js';
import { clineTaskFile, findClineSessionsWith, parseClineSession, readClineSession } from './cline-session.js';
import { copilotSessionFile, findCopilotSessions, parseCopilotSession, readCopilotSession } from './copilot-session.js';
import { MIMOCODE_FLAVOR, findOpenCodeSessions, mimocodeDatabaseFile, newestMimocodeInDb, openCodeSessionFile, readOpenCodeSession } from './opencode-session.js';
import { findKiloSessions, findRooSessions, parseRooSession, readRooSession, rooTaskFile } from './roo-session.js';
import { findVscodeSessions, parseVscodeSession, readVscodeSession, vscodeChatFile } from './vscode-session.js';
import { findGooseSessions, gooseDatabaseFile, gooseLegacyHead, newestInDb, parseGooseSession, readGooseSession } from './goose-session.js';
import { continueSessionFile, findContinueSessions, parseContinueSession, readContinueSession } from './continue-session.js';
import { findZedSessions, parseZedSession, readZedSession, zedThreadsFile } from './zed-session.js';
import { findQwenSessions, parseQwenSession, qwenSessionFile, readQwenSession } from './qwen-session.js';
import { crushDatabaseFile, findCrushSessions, newestCrushInDb, readCrushSession } from './crush-session.js';
import { findKimiSessions, kimiSessionAt, kimiWireFile, parseKimiSession, readKimiSession } from './kimi-session.js';
import { findOmpSessions, ompSessionFile, parseOmpSession, readOmpSession } from './omp-session.js';
import { codewhaleSessionFile, findCodewhaleSessions, parseCodewhaleSession, readCodewhaleSession } from './codewhale-session.js';
import { findFreehandSessions, freehandTranscriptFile, parseFreehandSession, readFreehandSession } from './freehand-session.js';
import { findForgeSessions, forgeDatabaseFile, newestForgeInDb, readForgeSession } from './forge-session.js';
import { findOpenHandsSessions, openhandsConversationAt, readOpenHandsSession } from './openhands-session.js';
import { findVibeSessions, parseVibeMessages, readVibeSession, vibeSessionAt } from './vibe-session.js';
import { AMAZONQ_DB, amazonqDatabaseFile, findAmazonQSessions, newestAmazonQInDb, readAmazonQSession } from './amazonq-session.js';
import { codebuffChatFile, findCodebuffSessions, parseCodebuffSession, readCodebuffSession } from './codebuff-session.js';
import { deepCodeSessionFile, findDeepCodeSessions, parseDeepCodeSession, readDeepCodeSession } from './deepcode-session.js';
import { findPiSessions, parsePiSession, piSessionFile, readPiSession } from './pi-session.js';
import { findJcodeSessions, jcodeSnapshot, parseJcodeSession, readJcodeSession } from './jcode-session.js';
import { findJanusSessions, janusSessionFile, parseJanusSession, readJanusSession } from './janus-session.js';
import { findReasonixSessions, reasonixSessionFile, parseReasonixSession, readReasonixSession } from './reasonix-session.js';
import { findQoderSessions, qoderSessionAt, parseQoderSession, readQoderSession } from './qoder-session.js';
import { findQodercnSessions, qodercnSessionAt, parseQodercnSession, readQodercnSession } from './qodercn-session.js';
import { findDroidSessions, droidSessionAt, parseDroidSession, readDroidSession } from './droid-session.js';
import { devinDatabaseAt, devinSessionAt, findDevinSessions, newestDevinInDb, parseDevinSession, readDevinSession } from './devin-session.js';

/**
 * Reading a coding agent's own session record, for a handoff brief.
 *
 * Claude Code keeps each session as JSONL under `~/.claude/projects/<folder>/<id>.jsonl`, where
 * `<folder>` is the working folder with every character that is not a letter or digit turned
 * into `-`. Codex keeps rollouts under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, filed by
 * date; the first line (`session_meta`) names the folder. Open Interpreter is a distribution fork
 * of Codex (github.com/openinterpreter/openinterpreter, tag `rust-v0.0.71`, commit cc09c2e) and
 * keeps the same rollouts, tool names and events under its own home: `$INTERPRETER_HOME` (as
 * given, `CODEX_HOME` is deliberately ignored: `codex-rs/utils/home-dir/src/lib.rs`) or
 * `~/.openinterpreter` (`BATON_OI_DIR` replaces both, Baton's own setting for tests), in
 * `sessions/YYYY/MM/DD/rollout-*.jsonl` (`codex-rs/rollout/src/recorder.rs`). So {@link CodexSession}
 * reads it, told the agent's name. Cursor's agent (the editor's Agent and
 * the `cursor-agent` CLI) keeps one transcript per chat under
 * `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`, where `<folder>` is the
 * workspace folder with each run of characters that are not letters or digits turned into one
 * `-` (none at the ends); the transcript itself does not name the folder. Gemini CLI keeps one
 * file per session under `~/.gemini/tmp/<project>/chats/` (`GEMINI_CLI_HOME` moves `~`), where
 * `<project>` is the SHA-256 of the folder's path (older releases) or a short name kept in
 * `~/.gemini/projects.json` and in that folder's `.project_root`; see {@link GeminiSession}. OpenCode
 * keeps sessions in its data folder (`$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`): JSON
 * files in its 1.0 and 1.1 releases, a SQLite database (`opencode.db`) since; each session names
 * its folder. See `opencode-session.ts`. GitHub Copilot CLI keeps one event log per session under
 * `~/.copilot/session-state/<id>/events.jsonl` (`COPILOT_HOME` replaces `~/.copilot`), its folder named
 * in `workspace.yaml` beside it and in the log's first line. See `copilot-session.ts`. Aider keeps one Markdown
 * chat history for a repository, `.aider.chat.history.md` at its top; its newest session is read (`aider-session.ts`). Cline (the VS Code
 * extension `saoudrizwan.claude-dev`) keeps each task as `tasks/<id>/api_conversation_history.json` and
 * `ui_messages.json` under its global storage; see `cline-session.ts`.
 *
 * What is read, and nothing else:
 * - the user's prompts (typed text only; harness notes such as `<system-reminder>`, command
 *   output and Codex's environment context are skipped);
 * - the plan or todo list: Claude Code's `TodoWrite` (and `TaskCreate` / `TaskUpdate`), Codex's
 *   `update_plan`, Cursor's `CreatePlan` and `TodoWrite` (merged by todo id), Gemini CLI's
 *   `write_todos`, OpenCode's `todowrite`, Copilot CLI's `update_todo` (or its plan mode's `todos`
 *   table), Cline's focus chain (its `task_progress` checklist); the last state wins;
 * - which files the edit tools changed (paths only, never the text written), and the files its
 *   successful shell commands wrote, as far as the command line shows (`sed -i`, `> file`, ...);
 * - shell command lines and whether each run failed (the exit code only, never the output).
 *   Cursor's transcript holds no tool results at all: its commands are kept with their outcome
 *   marked as not recorded (never guessed), its edits are counted as made, and files its commands
 *   may have written are not read off the command line (git's list of uncommitted files has them).
 *   Gemini CLI keeps each command's output, and the exit code is read from its closing lines
 *   (only the code, never the output); a run whose output was kept without them is "not recorded".
 *   OpenCode keeps each command's exit code in the tool call's metadata; Copilot CLI in the result
 *   (`shellExecution.exitCode`, or the line that closes the output); Cline at the head of the result
 *   (`Command failed with exit code N.`);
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
 * `CreatePlan` and `AskQuestion` (inputs as listed at {@link CursorSession}); Gemini CLI's JSONL log
 * and its older one-object `.json` files (as listed at {@link GeminiSession}).
 */

export type SessionAgent = 'claude-code' | 'codex' | 'open-interpreter' | 'cursor' | 'gemini' | 'opencode' | 'copilot' | 'cline' | 'aider' | 'roo' | 'kilo' | 'zed' | 'vscode' | 'goose' | 'continue' | 'qwen' | 'crush' | 'kimi' | 'codebuff' | 'codewhale' | 'freehand' | 'forge' | 'openhands' | 'vibe' | 'amazon-q' | 'deepcode' | 'mimocode' | 'omp' | 'pi' | 'jcode' | 'janus' | 'reasonix' | 'qoder' | 'qodercn' | 'droid' | 'devin';

export const SESSION_AGENTS: readonly SessionAgent[] = ['claude-code', 'codex', 'open-interpreter', 'cursor', 'gemini', 'opencode', 'copilot', 'cline', 'aider', 'roo', 'kilo', 'zed', 'vscode', 'goose', 'continue', 'qwen', 'crush', 'kimi', 'codebuff', 'codewhale', 'freehand', 'forge', 'openhands', 'vibe', 'amazon-q', 'deepcode', 'mimocode', 'omp', 'pi', 'jcode', 'janus', 'reasonix', 'qoder', 'qodercn', 'droid', 'devin'];

export const AGENT_LABEL: Record<SessionAgent, string> = { 'claude-code': 'Claude Code', codex: 'Codex', 'open-interpreter': 'Open Interpreter', cursor: 'Cursor', gemini: 'Gemini CLI', opencode: 'OpenCode', copilot: 'Copilot CLI', cline: 'Cline', aider: 'Aider', roo: 'Roo Code', kilo: 'Kilo Code', zed: 'Zed', vscode: 'Copilot Chat in VS Code', goose: 'Goose', continue: 'Continue', qwen: 'Qwen Code', crush: 'Crush', kimi: 'Kimi CLI', codebuff: 'Codebuff', codewhale: 'Codewhale', freehand: 'Freehand', forge: 'Forge', openhands: 'OpenHands', vibe: 'Mistral Vibe', 'amazon-q': 'Amazon Q Developer CLI', deepcode: 'Deep Code CLI', mimocode: 'MiMo Code', omp: 'oh-my-pi', pi: 'pi', jcode: 'jcode', janus: 'Janus', reasonix: 'Reasonix', qoder: 'Qoder CLI', qodercn: 'Qoder CLI CN', droid: 'Factory Droid CLI', devin: 'Devin CLI' };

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
  /** Commits the session made (Aider commits each edit itself): `<short hash> <message>`, oldest first. */
  commits?: string[];
  /**
   * The session's own title, when its agent keeps one: Claude Code's rename (`custom-title`), AI
   * title (`ai-title`) or summary, Codex's thread name (`session_index.jsonl`). Never a prompt.
   */
  title?: string;
}

/** An empty record for one agent's session (shared with the OpenCode, Copilot CLI and Cline readers). */
export function emptyRecord(agent: SessionAgent): SessionRecord {
  return { agent, id: '', prompts: [], plan: [], files: new Map(), commands: [], questions: [], toolCalls: 0 };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function time(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Widen a record's start and end to take in `at` (ms). */
export function span(rec: SessionRecord, at: number | undefined): void {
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

export function stepStatus(v: unknown): StepStatus {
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
export function addCommandFiles(rec: SessionRecord): void {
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
/** How much a session title is worth when Claude Code writes more than one: the person's rename beats the AI title, which beats a summary. */
const TITLE_RANK = { custom: 3, ai: 2, summary: 1 } as const;

/** Claude Code transcript, one line at a time ({@link line}, then {@link finish}). */
export class ClaudeSession {
  readonly rec = emptyRecord('claude-code');
  private readonly pendingEdits = new Map<string, { file: string; tool: string }>();
  private readonly pendingRuns = new Map<string, string>();
  private readonly pendingTasks = new Map<string, string>();
  private readonly asks = new Map<string, string[]>();
  private readonly tasks = new Map<string, PlanStep>();
  private lastAssistantText = '';
  private title?: { kind: keyof typeof TITLE_RANK; text: string };

  line(text: string): void {
    // Claude Code (and Qoder CLI, same transcript shape) keeps the session's own title on lines of
    // their own: a rename (`custom-title`), the AI title (`ai-title`), or an old compaction `summary`.
    if (text.length < 4000 && (text.includes('"custom-title"') || text.includes('"ai-title"') || text.includes('"summary"'))) {
      if (this.titleLine(text)) return;
    }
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

  /** Read a title line (`custom-title`, `ai-title` or `summary`); false when the line is not one. */
  private titleLine(text: string): boolean {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(text);
    } catch {
      return false;
    }
    if (e.isSidechain === true) return false;
    const found: [keyof typeof TITLE_RANK, string | undefined] | undefined =
      e.type === 'custom-title'
        ? ['custom', str(e.customTitle) ?? str(e.custom_title)]
        : e.type === 'ai-title'
          ? ['ai', str(e.aiTitle)]
          : e.type === 'summary'
            ? ['summary', str(e.summary)]
            : undefined;
    if (!found) return false;
    if (found[1]) {
      // The newest title of the best kind wins.
      if (!this.title || TITLE_RANK[found[0]] >= TITLE_RANK[this.title.kind]) this.title = { kind: found[0], text: found[1].trim().slice(0, 500) };
    }
    return true;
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
        // Resolved against the session's folder, the same key addCommandFiles gives a file a shell
        // command wrote or removed (on Windows the transcript's path has no drive letter).
        const file = path.resolve(this.rec.cwd ?? '.', edit.file);
        if (!this.rec.files.has(file)) this.rec.files.set(file, created ? 'created' : 'edited');
      }
      return;
    }
    const run = this.pendingRuns.get(id);
    if (run !== undefined) {
      this.pendingRuns.delete(id);
      // A failed Bash call's result text starts "Error: Exit code N"; only the number is kept. Qoder CLI and its CN build
      // (same transcript shape) keep the exit code as `toolUseResult.exitCode` on the failed call's object instead.
      const code = typeof toolUseResult === 'string' ? /Exit code (\d+)/.exec(toolUseResult)?.[1] : isError && typeof obj(toolUseResult).exitCode === 'number' ? String(obj(toolUseResult).exitCode) : undefined;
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
    if (this.title && !this.rec.title) this.rec.title = this.title.text;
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
  readonly rec: SessionRecord;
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

  /** @param agent - Codex, or Open Interpreter, which writes the same rollouts under its own home. */
  constructor(agent: 'codex' | 'open-interpreter' = 'codex') {
    this.rec = emptyRecord(agent);
  }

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

// ---------------------------------------------------------------------------------------------
// Gemini CLI

/** Why a Gemini CLI command's outcome is not in the brief: its output was kept without the closing lines (summarized or condensed), or no result came. */
export const GEMINI_NO_EXIT = "Gemini CLI kept the command's output without its exit code, or the session ended while it ran";

const GEMINI_EDIT = new Set(['write_file', 'replace']);
const GEMINI_RUN = 'run_shell_command';
const GEMINI_ENDED = new Set(['success', 'error', 'cancelled']);

/** The text a Gemini CLI tool result carries: each part's `functionResponse.response.output` / `.error`, or `text`. */
function geminiResultText(result: unknown): string {
  const out: string[] = [];
  const visit = (part: unknown): void => {
    if (typeof part === 'string') return void out.push(part);
    const p = obj(part);
    if (typeof p.text === 'string') out.push(p.text);
    const fr = obj(p.functionResponse);
    if (typeof fr.response === 'string') out.push(fr.response);
    const response = obj(fr.response);
    if (typeof response.output === 'string') out.push(response.output);
    if (typeof response.error === 'string') out.push(response.error);
  };
  if (Array.isArray(result)) result.forEach(visit);
  else visit(result);
  return out.join('\n');
}

/** Only the end of a command's output is needed (its closing lines); the rest is dropped as it is read. */
const tail = (text: string): string => (text.length <= 2_000 ? text : text.slice(-2_000));

/**
 * How a Gemini CLI `run_shell_command` ended, from its output to the model: `Output: ...`, then
 * the closing `Error:`, `Exit Code: N` (only when not 0; older releases always, `(none)` when
 * there was none), `Signal:`, `Background PIDs:`, `Process Group PGID:` lines, wrapped in
 * `<untrusted_context>` since 2026. `exit` from those closing lines only (a program printing
 * "Exit Code: 3" mid-output does not count); output of Gemini CLI's shape with no `Exit Code`
 * exited 0. `undefined` when the output is in no shape Gemini CLI writes (summarized before kept).
 */
export function geminiShellEnd(output: string): { exit?: number; failed: boolean; background?: boolean } | undefined {
  let text = output.trim();
  const wrapped = /^<untrusted_context[^>]*>\n?([\s\S]*?)\n?<\/untrusted_context>$/.exec(text);
  if (wrapped) text = wrapped[1]!.trim();
  const head = text.slice(0, 300);
  if (/^Command (?:moved to background|is running in background)\b/.test(head)) return { failed: false, background: true };
  if (/^Command was automatically cancelled because it exceeded the timeout\b/.test(head)) return { failed: true };
  if (/^Command was cancelled by user\b/.test(head)) return undefined;
  const shaped = /^(?:Output:|Command:|Output too large\. Showing first)/.test(head);
  const fields = new Map<string, string>();
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^(Error|Exit Code|Signal|Background PIDs|Process Group PGID): ?(.*)$/.exec(lines[i]!.trimEnd());
    if (!m) break;
    if (!fields.has(m[1]!)) fields.set(m[1]!, m[2]!.trim());
  }
  const code = fields.get('Exit Code');
  if (code !== undefined && /^-?\d+$/.test(code)) return { exit: Number(code), failed: Number(code) !== 0 };
  const signal = fields.get('Signal');
  if (signal && signal !== '(none)') return { failed: true };
  if (!shaped) return undefined;
  const error = fields.get('Error');
  if ((error && error !== '(none)') || code === '(none)') return { failed: true };
  return { exit: 0, failed: false };
}

interface GeminiCall {
  name: string;
  args: Record<string, unknown>;
  status?: string;
  /** A command's output (its end), from the first copy of the call that had a result. */
  output?: string;
  /** `resultDisplay` as text ("Command exited with code: N" when the output was not kept). */
  display?: string;
  created?: boolean;
}

/**
 * Gemini CLI session, one record at a time ({@link line} for the JSONL log, or {@link record} for
 * each object of an older one-JSON-object file; then {@link finish}). Its format is not
 * documented; this follows Gemini CLI's own writer (`ChatRecordingService` in
 * `@google/gemini-cli-core`, read from the published package):
 *
 *     { sessionId, projectHash, startTime, lastUpdated, kind? }                    the header
 *     { id, timestamp, type: "user" | "gemini" | "info" | "error" | "warning", content, toolCalls? }
 *     { $set: { lastUpdated | summary | ... } }   { $patch: { ... } }   { $rewindTo: <message id> }
 *
 * Older releases wrote the whole session as one object, `{ sessionId, projectHash, startTime,
 * lastUpdated, messages: [...] }` (`session-*.json`). A message is written again, whole, each
 * time it changes (a `gemini` message first with its tool calls scheduled, then with each call's
 * `status`, `result` and `resultDisplay`): the last copy of a call wins, its first result is kept.
 * Tool results also come back as a `user` message made only of `functionResponse` parts: that is
 * not the person speaking. A rewind changes what the model sees next, not what already ran.
 *
 * Tools read: `write_file` `{ file_path, content }` and `replace` `{ file_path, ... }` (status
 * `error` or `cancelled`: not applied; `resultDisplay.isNewFile` or "created" in the result: new);
 * `run_shell_command` `{ command, is_background? }` with the outcome read from its output
 * ({@link geminiShellEnd}): kept as passed or failed with the exit code, as "outcome not recorded"
 * when Gemini CLI kept the output without it, left out when the call never ran (refused,
 * cancelled); `write_todos` `{ todos: [{ description, status }] }` for the plan (cancelled dropped);
 * `ask_user` `{ questions: [{ question, ... }] }` for questions, answered when its result holds
 * answers. Reasoning (`thoughts`), outputs and file contents are never kept.
 */
export class GeminiSession {
  readonly rec: SessionRecord;
  /** The model's message type: `gemini`, or `qwen` in Qwen Code's files written before v0.4.0 (Gemini CLI's older format). */
  private readonly model: string;
  /** Edit tools: Gemini CLI's, and Qwen Code's `edit` too. */
  private readonly edits: Set<string>;
  private readonly calls = new Map<string, GeminiCall>();
  /** Results sent back as `user` messages, by call id: used when the call itself kept none. */
  private readonly responses = new Map<string, string>();
  private asks: { id: string; questions: string[] }[] = [];
  private anonymous = 0;
  private lastAssistantText = '';
  private readonly promptIds = new Set<string>();

  constructor(cwd?: string, agent: 'gemini' | 'qwen' = 'gemini') {
    this.rec = emptyRecord(agent);
    this.model = agent;
    this.edits = agent === 'qwen' ? new Set([...GEMINI_EDIT, 'edit']) : GEMINI_EDIT;
    if (cwd) this.rec.cwd = cwd;
  }

  /** One JSONL line; false when it is not a JSON object. */
  line(text: string): boolean {
    let r: unknown;
    try {
      r = JSON.parse(text);
    } catch {
      return false;
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
    this.record(r as Record<string, unknown>);
    return true;
  }

  record(r: Record<string, unknown>): void {
    if (typeof r.$rewindTo === 'string') return;
    if (r.$patch && typeof r.$patch === 'object') {
      const patch = obj(r.$patch);
      for (const update of [patch, ...(Array.isArray(patch.updates) ? (patch.updates as unknown[]) : [])]) {
        for (const tc of Array.isArray(obj(update).toolCalls) ? (obj(update).toolCalls as unknown[]) : []) {
          const id = str(obj(tc).id);
          const call = id ? this.calls.get(id) : undefined;
          // A later patch may mask a result; the first one the call had is kept.
          if (call && call.output === undefined && call.name === GEMINI_RUN && 'result' in obj(tc)) {
            const text = geminiResultText(obj(tc).result);
            if (text) call.output = tail(text);
          }
        }
      }
      return;
    }
    if (r.$set && typeof r.$set === 'object') {
      const set = obj(r.$set);
      span(this.rec, time(set.lastUpdated));
      if (Array.isArray(set.messages)) for (const m of set.messages as unknown[]) this.message(obj(m));
      return;
    }
    if (typeof r.sessionId === 'string' && typeof r.projectHash === 'string') {
      if (!this.rec.id) this.rec.id = r.sessionId;
      span(this.rec, time(r.startTime));
      span(this.rec, time(r.lastUpdated));
      if (Array.isArray(r.messages)) for (const m of r.messages as unknown[]) this.message(obj(m));
      return;
    }
    if (typeof r.id === 'string' && typeof r.type === 'string') this.message(r);
  }

  private message(m: Record<string, unknown>): void {
    const at = time(m.timestamp);
    if (m.type === 'user') {
      const content = m.content;
      if (Array.isArray(content) && content.length > 0 && content.every((p) => !!obj(p).functionResponse)) {
        for (const part of content as unknown[]) {
          const fr = obj(obj(part).functionResponse);
          const id = str(fr.id);
          if (id && !this.responses.has(id)) this.responses.set(id, tail(geminiResultText([part])));
        }
        return;
      }
      span(this.rec, at);
      const raw = m.displayContent ?? content;
      const words = (typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw as unknown[]).map((p) => (typeof p === 'string' ? p : (str(obj(p).text) ?? ''))).join('') : (str(obj(raw).text) ?? '')).trim();
      // Context Gemini CLI adds on its own (IDE state, hook output) is not the person.
      if (words === '' || words.startsWith('<session_context>') || words.startsWith('<hook_context>')) return;
      // The same message written again (it changed) is one prompt.
      const id = str(m.id);
      if (id && this.promptIds.has(id)) return;
      if (id) this.promptIds.add(id);
      // A slash command or `?` help is the person driving Gemini CLI, not a prompt.
      if (/^[/?]/.test(words)) return;
      const text = promptText(words);
      if (text === undefined) return;
      this.rec.prompts.push(text);
      this.asks = [];
      this.lastAssistantText = '';
      return;
    }
    if (m.type !== this.model) return;
    span(this.rec, at);
    const said = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? (m.content as unknown[]).map((p) => str(obj(p).text) ?? '').join('') : '';
    // Its words, or, when it went on to call tools, what it said with them (often nothing).
    if (said.trim() || (Array.isArray(m.toolCalls) && m.toolCalls.length > 0)) this.lastAssistantText = said;
    if (!Array.isArray(m.toolCalls)) return;
    for (const raw of m.toolCalls as unknown[]) {
      const tc = obj(raw);
      const id = str(tc.id) ?? `#${this.anonymous++}`;
      let call = this.calls.get(id);
      if (!call) {
        call = { name: str(tc.name) ?? '', args: obj(tc.args) };
        this.calls.set(id, call);
        // The agent went on: whatever it asked before was answered (or set aside).
        if (call.name !== 'ask_user') this.asks = [];
        if (call.name === 'ask_user') {
          const qs = (Array.isArray(call.args.questions) ? (call.args.questions as unknown[]) : []).flatMap((q) => (str(obj(q).question) ? [str(obj(q).question)!] : []));
          if (qs.length) this.asks.push({ id, questions: qs });
        }
      }
      if (typeof tc.status === 'string') call.status = tc.status;
      span(this.rec, time(tc.timestamp));
      if (call.output === undefined && tc.result != null) {
        const text = geminiResultText(tc.result);
        if (text) call.output = tail(text);
      }
      if (typeof tc.resultDisplay === 'string' && tc.resultDisplay !== '' && call.display === undefined) call.display = tail(tc.resultDisplay);
      if (obj(tc.resultDisplay).isNewFile === true) call.created = true;
    }
  }

  finish(): SessionRecord {
    const rec = this.rec;
    const base = rec.cwd ?? '.';
    for (const [id, call] of this.calls) {
      rec.toolCalls++;
      const args = call.args;
      if (this.edits.has(call.name)) {
        const p = str(args.file_path) ?? str(args.absolute_path) ?? str(args.path);
        // Refused, failed or cancelled: nothing was written. No status at all: the session ended first.
        if (!p || call.status === 'error' || call.status === 'cancelled' || call.status === undefined || !GEMINI_ENDED.has(call.status)) continue;
        const created = call.created || /\b(?:Successfully created and wrote to new file|Created new file):/.test(call.output ?? this.responses.get(id) ?? '');
        const file = path.resolve(base, p);
        const had = rec.files.get(file);
        rec.files.set(file, had === 'created' || (had === undefined && created) ? 'created' : 'edited');
      } else if (call.name === GEMINI_RUN) {
        const command = str(args.command);
        if (!command) continue;
        if (call.status === 'cancelled') continue; // cancelled before or while it ran: not an outcome
        const output = call.output ?? this.responses.get(id);
        let end = output !== undefined ? geminiShellEnd(output) : undefined;
        if (end === undefined && call.display) {
          const m = /^Command exited with code: (-?\d+)\s*$/.exec(call.display.trim());
          if (m) end = { exit: Number(m[1]), failed: Number(m[1]) !== 0 };
        }
        if (end === undefined) {
          // A tool error with no shell output never ran (refused by policy, invalid, could not start).
          if (call.status === 'error') continue;
          rec.commands.push({ command, failed: false, unrecorded: true });
        } else if (end.background || args.is_background === true) {
          rec.commands.push({ command, failed: false, unrecorded: true });
        } else {
          rec.commands.push({ command, failed: end.failed, ...(end.exit !== undefined && end.failed ? { exit: end.exit } : {}) });
        }
      } else if (call.name === 'write_todos' && Array.isArray(args.todos)) {
        rec.plan = (args.todos as unknown[]).flatMap((t) => {
          const todo = obj(t);
          const step = str(todo.description);
          return step && todo.status !== 'cancelled' ? [{ step, status: stepStatus(todo.status) }] : [];
        });
        rec.planTool = 'write_todos';
      } else if (call.name === 'todo_write' && Array.isArray(args.todos) && call.status !== 'error' && call.status !== 'cancelled') {
        // Qwen Code's to-do tool: { todos: [{ id, content, status }] }, the whole list each time.
        rec.plan = (args.todos as unknown[]).flatMap((t) => {
          const step = str(obj(t).content);
          return step ? [{ step, status: stepStatus(obj(t).status) }] : [];
        });
        rec.planTool = 'todo_write';
      }
    }
    addCommandFiles(rec);
    // An `ask_user` whose result holds answers was answered ("User dismissed ..." was not).
    const answered = (id: string): boolean => /"answers"\s*:\s*\{\s*"/.test(this.calls.get(id)?.output ?? this.responses.get(id) ?? '');
    rec.questions = [...this.asks.filter((a) => !answered(a.id)).flatMap((a) => a.questions), ...questionsIn(this.lastAssistantText)].slice(-5);
    return rec;
  }
}

/** Parse a whole Gemini CLI session held in memory: a JSONL log, or one JSON object (older releases). */
function parseGemini(text: string, cwd?: string): SessionRecord {
  const parser = new GeminiSession(cwd);
  let parsed = 0;
  for (const line of text.split('\n')) if (line.trim() && parser.line(line)) parsed++;
  if (parsed === 0) {
    try {
      const whole = JSON.parse(text) as unknown;
      if (whole && typeof whole === 'object' && !Array.isArray(whole)) parser.record(whole as Record<string, unknown>);
    } catch {
      // not a session file
    }
  }
  return parser.finish();
}

/**
 * Parse a whole session held in memory (tests, small files). `cwd`: the folder a Cursor or Gemini
 * CLI session ran in (its record does not say). OpenCode keeps a session as many files or database
 * rows, not one text: read it with {@link readSession}.
 */
export function parseSession(agent: SessionAgent, text: string, cwd?: string): SessionRecord {
  if (agent === 'gemini') return parseGemini(text, cwd);
  // Qwen Code: the text is one session's .jsonl log (or, before v0.4.0, one Gemini-format JSON object).
  if (agent === 'qwen') return parseQwenSession(text, cwd);
  if (agent === 'opencode') throw new Error('An OpenCode session is not one file of text: read it with readSession.');
  if (agent === 'crush') throw new Error('A Crush session is rows of its crush.db, not one file of text: read it with readSession.');
  if (agent === 'mimocode') throw new Error('A MiMo Code session is rows of its mimocode.db, not one file of text: read it with readSession.');
  // Kimi CLI: the text is one session's wire.jsonl (its background sub-agents' logs are read by readSession).
  if (agent === 'kimi') return parseKimiSession(text, cwd);
  // Codebuff: the text is one chat's chat-messages.json (a JSON array of messages).
  if (agent === 'codebuff') return parseCodebuffSession(text, cwd);
  // oh-my-pi: one session's JSONL file (a title slot line, its header, then entries).
  if (agent === 'omp') return parseOmpSession(text, cwd);
  // Codewhale: the text is one saved session JSON (`<codewhale home>/sessions/<id>.json`).
  if (agent === 'codewhale') return parseCodewhaleSession(text, cwd);
  // Freehand: the text is one session's transcript.json.
  if (agent === 'freehand') return parseFreehandSession(text, cwd);
  if (agent === 'forge') throw new Error('A Forge session is rows of its .forge.db, not one file of text: read it with readSession.');
  if (agent === 'openhands') throw new Error('An OpenHands conversation is a folder of events (events/event-*.json), not one file of text: read it with readSession.');
  // Mistral Vibe: the text is a Vibe 2.0+ messages.jsonl (a Unified session folder is read by readSession).
  if (agent === 'vibe') return parseVibeMessages(text, cwd);
  if (agent === 'amazon-q') throw new Error('An Amazon Q Developer CLI session is a row of its data.sqlite3, not one file of text: read it with readSession.');
  // Deep Code CLI: the text is one session's <session id>.jsonl (one JSON message per line).
  if (agent === 'deepcode') return parseDeepCodeSession(text, cwd);
  // pi: one session's JSONL file (entries copied by /fork or /clone are told apart by readSession).
  if (agent === 'pi') return parsePiSession(text, cwd);
  // jcode: the JSON snapshot of its Session (sessions/<id>.json; its journal is replayed by readSession).
  if (agent === 'jcode') return parseJcodeSession(text, cwd);
  // Janus: the pi engine's JSONL session file, under Janus's own home (entries copied by /fork or /clone are told apart by readSession).
  if (agent === 'janus') return parseJanusSession(text, cwd);
  // Reasonix: the JSONL transcript of provider messages (its native event log is replayed by readSession).
  if (agent === 'reasonix') return parseReasonixSession(text, cwd);
  // Qoder CLI: Claude Code's JSONL transcript shape (its own tool names), filed under ~/.qoder/projects/<folder>/.
  if (agent === 'qoder') return parseQoderSession(text, cwd);
  // Qoder CLI CN: the same transcript shape, filed under ~/.qoder-cn/projects/<folder>/.
  if (agent === 'qodercn') return parseQodercnSession(text, cwd);
  // Factory Droid CLI: its JSONL transcript (a session_start summary line, then message records).
  if (agent === 'droid') return parseDroidSession(text, cwd);
  // Devin CLI: its folder-store log.jsonl (a {kind:"node"} line per message node).
  if (agent === 'devin') return parseDevinSession(text, cwd);
  if (agent === 'copilot') return parseCopilotSession(text, cwd);
  // Cline: the text is the task's api_conversation_history.json (its ui_messages.json, with times, is read by readSession).
  if (agent === 'cline') return parseClineSession(text, cwd);
  // Roo Code (and Kilo Code's earlier extension): the text is the task's api_conversation_history.json. Kilo 7's sessions are rows of kilo.db, not text.
  if (agent === 'roo' || agent === 'kilo') return parseRooSession(text, cwd, undefined, agent);
  // Goose: the text is a pre-1.10 sessions/<id>.jsonl (its newer sessions are rows of sessions.db, read by readSession).
  if (agent === 'goose') return parseGooseSession(text, cwd);
  // Continue: the text is one session's JSON (`~/.continue/sessions/<id>.json`).
  if (agent === 'continue') return parseContinueSession(text, cwd);
  // Zed: the text is one thread's JSON (as stored in threads.db, uncompressed).
  if (agent === 'zed') return parseZedSession(text, cwd);
  // Copilot Chat in VS Code: the text is one chat's .jsonl log or .json file.
  if (agent === 'vscode') return parseVscodeSession(text, cwd);
  // Aider: the text is the repository's .aider.chat.history.md (the newest session in it is read).
  if (agent === 'aider') return parseAiderHistory(text, cwd);
  const parser = agent === 'claude-code' ? new ClaudeSession() : agent === 'codex' || agent === 'open-interpreter' ? new CodexSession(agent) : new CursorSession(cwd);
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
  /** Roo Code: the API files of the tasks this one delegated (`new_task`), read with it. */
  children?: string[];
}

/** Sessions found for a folder; `unreadable` says what could not be read (OpenCode's database with no SQLite reader here). */
export type SessionList = SessionFile[] & { unreadable?: string; unreadableBy?: Partial<Record<SessionAgent, string>> };

/** Claude Code's config folder: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function claudeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude');
}

/** Codex's home: `$CODEX_HOME`, else `~/.codex`. */
export function codexDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
}

/**
 * Open Interpreter's home: `$BATON_OI_DIR` (Baton's own setting, for tests and unusual installs),
 * else `$INTERPRETER_HOME` as given (Open Interpreter deliberately ignores `CODEX_HOME`:
 * `codex-rs/utils/home-dir/src/lib.rs`, tag `rust-v0.0.71`), else `~/.openinterpreter`.
 */
export function openInterpreterDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.BATON_OI_DIR || env.INTERPRETER_HOME || path.join(env.HOME || os.homedir(), '.openinterpreter');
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

/**
 * Gemini CLI's data folders: `.gemini` in `$GEMINI_CLI_HOME` (Gemini CLI's own setting, which
 * replaces the home folder) or the home folder, and `.cache/.gemini` there (where Gemini CLI keeps
 * them under macOS's Seatbelt sandbox).
 */
export function geminiHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.GEMINI_CLI_HOME || env.HOME || os.homedir();
  return [path.join(home, '.gemini'), path.join(home, '.cache', '.gemini')];
}

/** The SHA-256 of a folder's path: Gemini CLI's `projectHash`, and the name older releases filed the folder's sessions under. */
export function geminiProjectHash(dir: string): string {
  return createHash('sha256').update(dir).digest('hex');
}

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * The folders under `<home>/tmp` holding the sessions of `roots` (one folder, by its aliases): named
 * by the path's hash (older releases), by `projects.json` (`{ projects: { <path>: <name> } }`), or
 * holding a `.project_root` file with the path.
 */
async function geminiProjectFolders(home: string, roots: string[]): Promise<string[]> {
  const tmp = path.join(home, 'tmp');
  const entries = await fs.readdir(tmp).catch(() => [] as string[]);
  if (entries.length === 0) return [];
  const names = new Set(roots.map(geminiProjectHash));
  try {
    const registry = obj(obj(JSON.parse(await fs.readFile(path.join(home, 'projects.json'), 'utf8'))).projects);
    for (const [dir, name] of Object.entries(registry)) {
      if (typeof name === 'string' && roots.some((r) => samePath(path.resolve(dir), r))) names.add(name);
    }
  } catch {
    // no registry (older releases)
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (names.has(entry)) {
      found.push(path.join(tmp, entry));
      continue;
    }
    const owner = (await fs.readFile(path.join(tmp, entry, '.project_root'), 'utf8').catch(() => '')).trim();
    if (owner && roots.some((r) => samePath(path.resolve(owner), r))) found.push(path.join(tmp, entry));
  }
  return found;
}

/**
 * Whether a file is a Gemini CLI session: its first line is the `{ sessionId, projectHash }`
 * header, or (an older release's file) it is one JSON object with those keys.
 */
async function isGeminiFile(file: string): Promise<{ id?: string } | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const newline = text.indexOf('\n');
    try {
      const first = obj(JSON.parse(newline >= 0 ? text.slice(0, newline) : text));
      if (typeof first.sessionId === 'string' && typeof first.projectHash === 'string') return { id: first.sessionId };
    } catch {
      // an older file, pretty-printed over many lines
    }
    if (!/^\s*\{/.test(text) || !/"projectHash"\s*:/.test(text)) return null;
    const id = /"sessionId"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
    return id !== undefined ? { id: JSON.parse(`"${id}"`) as string } : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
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
 * The Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline and Aider sessions that ran in
 * `root` or a folder inside it, newest first. Sub-agents' records are not listed. Cursor's and Gemini CLI's records do
 * not name their folder (Gemini CLI's only its hash), so only those filed under `root` itself are
 * found (a Cursor workspace or a Gemini CLI session started in a folder inside the repository is
 * not). When OpenCode's database is there but cannot be read, the list's `unreadable` says so.
 */
export async function findSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionList> {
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

  // Codex (and Open Interpreter, a fork of it): rollouts filed by date; the first line names the folder.
  for (const [agent, home] of [['codex', codexDir(env)], ['open-interpreter', openInterpreterDir(env)]] as const) {
    const rollouts = await jsonlFiles(path.join(home, 'sessions'), 4);
    const stamped = (await Promise.all(rollouts.map(async (file) => ({ file, modified: await stamp(file) })))).filter(
      (r): r is { file: string; modified: number } => r.modified !== null,
    );
    stamped.sort((a, b) => b.modified - a.modified);
    for (const { file, modified } of stamped.slice(0, MAX_CODEX_HEADS)) {
      const h = await head(file);
      if (!h || !h.codex || h.parent || !h.cwd || !roots.some((r) => within(path.resolve(h.cwd!), r))) continue;
      const id = h.id ?? /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i.exec(file)?.[1] ?? path.basename(file, '.jsonl');
      found.push({ agent, id, file, modified });
    }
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

  // Gemini CLI: <home>/tmp/<project>/chats/session-*.json(l), <project> found by hash, projects.json
  // or .project_root. Sub-agents' sessions (chats/<session id>/) are not the session's own.
  const here = path.resolve(Array.isArray(root) ? root[0]! : root);
  for (const home of geminiHomes(env)) {
    for (const project of await geminiProjectFolders(home, roots)) {
      const chats = path.join(project, 'chats');
      const files = new Set((await fs.readdir(chats).catch(() => [] as string[])).filter((f) => /^session-.+\.jsonl?$/.test(f)));
      for (const name of files) {
        // Resuming an older session copies it to `<name>.jsonl`, which goes on: that copy is the one.
        if (name.endsWith('.json') && files.has(`${name}l`)) continue;
        const file = path.join(chats, name);
        if (seen.has(file)) continue;
        seen.add(file);
        const modified = await stamp(file);
        if (modified === null) continue;
        const id = (await isGeminiFile(file))?.id ?? name.replace(/^session-/, '').replace(/\.jsonl?$/, '');
        found.push({ agent: 'gemini', id, file, modified, cwd: here });
      }
    }
  }

  // OpenCode: every session names its folder (JSON files in 1.0 and 1.1, opencode.db since).
  const opencode = await findOpenCodeSessions(roots, env);
  found.push(...opencode.sessions);
  // Copilot CLI: session-state/<id>/events.jsonl, its folder named in workspace.yaml and the log's first line.
  found.push(...(await findCopilotSessions(roots, env)));
  // Cline: tasks/<id>/ under VS Code's global storage (or ~/.cline/data), the folder named in the task, and 4.x's own sessions beside them.
  const cline = await findClineSessionsWith(roots, env);
  found.push(...cline.sessions);
  // Aider: .aider.chat.history.md at the top of the repository (or where AIDER_CHAT_HISTORY_FILE / .aider.conf.yml put it).
  found.push(...(await findAiderSessions(roots, env)));
  // Roo Code: tasks/<id>/ under its VS Code globalStorage folder (Cline's layout, its own shapes).
  found.push(...(await findRooSessions(roots, env)));
  // Kilo Code: Kilo 7's kilo.db (a fork of OpenCode) and the earlier extension's tasks.
  const kilo = await findKiloSessions(roots, env);
  found.push(...kilo.sessions);
  // Zed: its agent panel's threads in threads/threads.db (zstd-compressed JSON; Node 22.15 or later).
  const zed = await findZedSessions(roots, env);
  found.push(...zed.sessions);
  // Copilot Chat in VS Code: the chat logs of the editor's workspaceStorage (Code, Insiders, VSCodium).
  found.push(...(await findVscodeSessions(roots, env)));
  // Goose: sessions/sessions.db (and, before 1.10, sessions/<id>.jsonl), each session naming its folder.
  const goose = await findGooseSessions(roots, env);
  found.push(...goose.sessions);
  // Continue: ~/.continue/sessions/<id>.json (the extensions and the cn CLI), listed in sessions.json by folder.
  found.push(...(await findContinueSessions(roots, env)));
  // Qwen Code: <runtime>/projects/<folder>/chats/<id>.jsonl (~/.qwen, QWEN_HOME, QWEN_RUNTIME_DIR), each record naming its folder.
  found.push(...(await findQwenSessions(roots, env)));
  // Crush: <project>/.crush/crush.db (or the data dir projects.json, CRUSH_DATA_DIR or data_directory names), one database per project.
  const crush = await findCrushSessions(roots, env);
  found.push(...crush.sessions);
  // Kimi CLI: <share>/sessions/<MD5 of the folder>/<id>/wire.jsonl (~/.kimi, KIMI_SHARE_DIR), folders inside the checkout named in kimi.json.
  found.push(...(await findKimiSessions(roots, env)));
  // Codebuff: <config dir>/projects/<basename of the folder>/chats/<id>/chat-messages.json (~/.config/manicode, FREEBUFF_CONFIG_DIR).
  found.push(...(await findCodebuffSessions(roots, env)));
  // oh-my-pi: <agent dir>/sessions/<bucket>/<time>_<id>.jsonl (~/.omp/agent, PI_CONFIG_DIR / PI_CODING_AGENT_DIR / profiles / XDG), each header naming its folder.
  found.push(...(await findOmpSessions(roots, env)));
  // Codewhale: <home>/sessions/<id>.json (~/.codewhale, CODEWHALE_HOME, ~/.deepseek legacy), each naming its workspace.
  found.push(...(await findCodewhaleSessions(roots, env)));
  // Freehand: <home>/sessions/<id>/transcript.json (~/.freehand, FREEHAND_HOME), each session.json naming its folder.
  found.push(...(await findFreehandSessions(roots, env)));
  // Forge: <base>/.forge.db (~/.forge, FORGE_CONFIG or legacy ~/forge), conversations of the folders whose Forge workspace hash is this checkout's.
  const forge = await findForgeSessions(roots, env);
  found.push(...forge.sessions);
  // OpenHands: <conversations>/<id hex>/events/event-*.json (~/.openhands/conversations, Agent Canvas's folders), base_state.json naming the folder.
  found.push(...(await findOpenHandsSessions(roots, env)));
  // Mistral Vibe: <save>/unified/<id>/ (Vibe 3.x) and <save>/<prefix>_* folders (Vibe 2.0+) under VIBE_HOME/logs/session.
  found.push(...(await findVibeSessions(roots, env)));
  // Amazon Q Developer CLI: the conversations table of <data dir>/amazon-q/data.sqlite3, keyed by the folder it ran in.
  const amazonq = await findAmazonQSessions(roots, env);
  found.push(...amazonq.sessions);
  // Deep Code CLI: <home>/.deepcode/projects/<project code>/<session id>.jsonl, sessions-index.json naming the folder.
  found.push(...(await findDeepCodeSessions(roots, env)));
  // MiMo Code (an OpenCode fork): mimocode.db in its data folder (~/.local/share/mimocode, macOS ~/Library/Application Support/mimocode, %LOCALAPPDATA%\mimocode, MIMOCODE_HOME), OpenCode's session/message/part tables.
  const mimocode = await findOpenCodeSessions(roots, env, MIMOCODE_FLAVOR);
  found.push(...mimocode.sessions);
  // pi: <agent dir>/sessions/--<encoded cwd>--/<ts>_<id>.jsonl (~/.pi/agent, PI_CODING_AGENT_DIR, or the sessionDir setting / PI_CODING_AGENT_SESSION_DIR).
  found.push(...(await findPiSessions(roots, env)));
  // jcode: <jcode home>/sessions/<id>.json (~/.jcode, JCODE_HOME, BATON_JCODE_DIR), each snapshot naming its working_dir.
  found.push(...(await findJcodeSessions(roots, env)));
  // Janus: pi's engine files under Janus's agent dir (<home>/agent/sessions/--<encoded cwd>--/<ts>_<id>.jsonl; ~/.janus, JANUS_HOME / ANUS_HOME, JANUS_CODING_AGENT_DIR, BATON_JANUS_DIR, sessionDir setting / JANUS_CODING_AGENT_SESSION_DIR).
  found.push(...(await findJanusSessions(roots, env)));
  // Reasonix: <state root>/projects/<slug>/sessions and <state root>/sessions transcripts (~/.reasonix, REASONIX_HOME / REASONIX_STATE_HOME, BATON_REASONIX_DIR).
  found.push(...(await findReasonixSessions(roots, env)));
  // Qoder CLI: <home>/projects/<folder>/<session id>.jsonl (~/.qoder, QODER_CONFIG_DIR / QODER_CLI_HOME / QODER_CONFIG_DIR_NAME, BATON_QODER_DIR).
  found.push(...(await findQoderSessions(roots, env)));
  // Qoder CLI CN: <home>/projects/<folder>/<session id>.jsonl (~/.qoder-cn, QODERCN_CONFIG_DIR / QODERCN_CLI_HOME / QODERCN_CONFIG_DIR_NAME, BATON_QODERCN_DIR).
  found.push(...(await findQodercnSessions(roots, env)));
  // Factory Droid CLI: <sessions>/<project-dir>/<uuid>.jsonl and flat <sessions>/<uuid>.jsonl (~/.factory/sessions, FACTORY_HOME_OVERRIDE / FACTORY_SESSIONS_HOME, BATON_DROID_DIR).
  found.push(...(await findDroidSessions(roots, env)));
  // Devin CLI: <cli>/sessions/<id>/log.jsonl (folder store, meta.json naming the folder) and <cli>/sessions.db (SQLite; ~/.local/share/devin/cli, DEVIN_SESSIONS_DIR, BATON_DEVIN_DIR).
  const devin = await findDevinSessions(roots, env);
  found.push(...devin.sessions);
  const list: SessionList = found.sort((a, b) => b.modified - a.modified);
  const why = { opencode: opencode.unreadable, cline: cline.unreadable, kilo: kilo.unreadable, zed: zed.unreadable, goose: goose.unreadable, crush: crush.unreadable, forge: forge.unreadable, 'amazon-q': amazonq.unreadable, mimocode: mimocode.unreadable, devin: devin.unreadable };
  const by = Object.entries(why).filter((e): e is [SessionAgent, string] => !!e[1]);
  if (by.length > 0) {
    list.unreadable = by.map(([, text]) => text).join(' ');
    list.unreadableBy = Object.fromEntries(by);
  }
  return list;
}

/**
 * Pick a session: `latest` (or nothing) = the newest; `claude-code` / `codex` / `open-interpreter` / `cursor` / `gemini` /
 * `opencode` / `copilot` / `cline` / `aider` = that agent's newest; a path to a `.jsonl` file (a Copilot CLI
 * `events.jsonl` among them; or a Gemini CLI `.json` one, a Cline task's `api_conversation_history.json` or `ui_messages.json`, or an OpenCode 1.x `storage/session/.../<id>.json`); or an id, or an id prefix of at least 4 characters.
 */
export async function pickSession(sessions: SessionList, wanted: string | undefined, root: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionFile> {
  // `root` only names the folder in messages.
  const w = (wanted ?? 'latest').trim();
  if (path.basename(w) === 'sessions.db') {
    // Goose's session database: its newest session is read.
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    // Devin CLI's store is a sessions.db too (its sessions and message_nodes tables): its newest session for this folder is read.
    if (await devinDatabaseAt(file, env)) {
      const newest = await newestDevinInDb(file, root, env).catch(() => undefined);
      if (!newest) throw new Error(`${file} has no Devin CLI session for this folder.`);
      return newest;
    }
    if (!(await gooseDatabaseFile(file))) throw new Error(`${file} is not Goose's session database (a SQLite file named sessions.db).`);
    const newest = await newestInDb(file).catch(() => undefined);
    if (!newest) throw new Error(`${file} has no Goose session with messages.`);
    return { ...newest, cwd: newest.cwd ?? path.resolve(root) };
  }
  if (path.basename(w) === 'crush.db') {
    // Crush's database (one per project): its newest session is read.
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    if (!(await crushDatabaseFile(file))) throw new Error(`${file} is not Crush's database (a SQLite file named crush.db).`);
    const newest = await newestCrushInDb(file, root).catch(() => undefined);
    if (!newest) throw new Error(`${file} has no Crush session with messages.`);
    return newest;
  }
  if (/^mimocode.*\.db$/.test(path.basename(w))) {
    // MiMo Code's database: its newest session is read.
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    if (!(await mimocodeDatabaseFile(file))) throw new Error(`${file} is not MiMo Code's database (a SQLite file named mimocode.db).`);
    const newest = await newestMimocodeInDb(file).catch(() => undefined);
    if (!newest) throw new Error(`${file} has no MiMo Code session with messages.`);
    return newest;
  }
  if (path.basename(w) === AMAZONQ_DB) {
    // Amazon Q's database: its newest conversation is read.
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    if (!(await amazonqDatabaseFile(file))) throw new Error(`${file} is not Amazon Q's database (a SQLite file named data.sqlite3).`);
    const newest = await newestAmazonQInDb(file).catch(() => undefined);
    if (!newest) throw new Error(`${file} has no Amazon Q conversation with messages.`);
    return newest;
  }
  if (path.basename(w) === '.forge.db') {
    // Forge's database (one for every workspace): its newest session for this folder is read.
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    if (!(await forgeDatabaseFile(file))) throw new Error(`${file} is not Forge's database (a SQLite file named .forge.db).`);
    const newest = await newestForgeInDb(file, root).catch(() => undefined);
    if (!newest) throw new Error(`${file} has no Forge session with messages.`);
    return newest;
  }
  if (path.basename(w) === 'threads.db') {
    // Zed's thread database: its newest thread is read.
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    if (!(await zedThreadsFile(file))) throw new Error(`${file} is not Zed's thread database (a SQLite file named threads.db).`);
    return { agent: 'zed', id: 'newest', file, modified: info.mtimeMs, cwd: path.resolve(root) };
  }
  if (!/\.(jsonl?|md)$/i.test(w) && (await fs.stat(path.resolve(w)).catch(() => null))?.isDirectory()) {
    // An OpenHands conversation folder (holds events/event-*.json).
    const openhands = await openhandsConversationAt(w, root);
    if (openhands) return openhands;
  }
  // A Mistral Vibe session named by its folder, its CURRENT or meta.json, or a Vibe 2.0+ messages.jsonl.
  const vibe = await vibeSessionAt(path.resolve(w));
  if (vibe) return vibe;
  if (w.toLowerCase().endsWith('.md')) {
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    if (!(await aiderHistoryFile(file))) throw new Error(`${file} is not an Aider chat history (.aider.chat.history.md: it has no "# aider chat started at" line).`);
    const rec = parseAiderHistory(await fs.readFile(file, 'utf8'));
    return { agent: 'aider', id: rec.id || path.basename(file), file, modified: info.mtimeMs, cwd: path.dirname(file) };
  }
  if (w.endsWith('.jsonl') || w.endsWith('.json')) {
    const file = path.resolve(w);
    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Session file not found: ${file}`);
    // An OpenHands event file (events/event-*.json): its conversation's events are read.
    if (w.endsWith('.json')) {
      const openhands = await openhandsConversationAt(file, root);
      if (openhands) return openhands;
    }
    // A chat of Copilot Chat in VS Code (workspaceStorage/<hash>/chatSessions/<id>.jsonl or .json).
    const vscode = await vscodeChatFile(file);
    if (vscode) return { agent: 'vscode', id: vscode.id, file, modified: info.mtimeMs, cwd: vscode.cwd ?? path.resolve(root) };
    // A Kimi CLI session: <share>/sessions/<MD5>/<id>/wire.jsonl, its first line the wire's metadata (or a wire record).
    if (w.endsWith('.jsonl') && (await kimiWireFile(file))) {
      const kimi = await kimiSessionAt(file);
      return { agent: 'kimi', id: kimi.id, file, modified: info.mtimeMs, cwd: kimi.cwd ?? path.resolve(root) };
    }
    // A Freehand session: transcript.json in <home>/sessions/<id>/ beside its session.json.
    if (w.endsWith('.json')) {
      const freehand = await freehandTranscriptFile(file);
      if (freehand) return { agent: 'freehand', id: freehand.id, file, modified: info.mtimeMs, cwd: freehand.cwd ?? path.resolve(root) };
    }
    // A Janus session: the pi engine's header { type: "session", id, cwd, ... } in a Janus sessions folder.
    if (w.endsWith('.jsonl')) {
      const janus = await janusSessionFile(file, env);
      if (janus) return { agent: 'janus', id: janus.id ?? path.basename(file, '.jsonl').replace(/^[^_]*_/, ''), file, modified: info.mtimeMs, cwd: janus.cwd ?? path.resolve(root) };
    }
    // A Qoder CLI session: <home>/projects/<folder>/<session id>.jsonl (Claude Code's shape; told apart by its folder).
    if (w.endsWith('.jsonl')) {
      const qoder = await qoderSessionAt(file, env);
      if (qoder) return { agent: 'qoder', id: qoder.id, file, modified: info.mtimeMs, cwd: qoder.cwd ?? path.resolve(root) };
    }
    // A Devin CLI folder-store session: <cli>/sessions/<id>/log.jsonl (or its meta.json) under the Devin data folder.
    if (w.endsWith('.jsonl')) {
      const devin = await devinSessionAt(file, env);
      if (devin) return { agent: 'devin', id: devin.id, file, modified: info.mtimeMs, cwd: devin.cwd ?? path.resolve(root) };
    }
    // A Qoder CLI CN session: <home>/projects/<folder>/<session id>.jsonl under ~/.qoder-cn (the same shape; told apart by its folder).
    if (w.endsWith('.jsonl')) {
      const qodercn = await qodercnSessionAt(file, env);
      if (qodercn) return { agent: 'qodercn', id: qodercn.id, file, modified: info.mtimeMs, cwd: qodercn.cwd ?? path.resolve(root) };
    }
    // A Factory Droid CLI session: <sessions>/<project-dir>/<uuid>.jsonl or <sessions>/<uuid>.jsonl, its first line Droid's session_start summary.
    if (w.endsWith('.jsonl')) {
      const droid = await droidSessionAt(file, env);
      if (droid) return { agent: 'droid', id: droid.id, file, modified: info.mtimeMs, cwd: droid.cwd ?? path.resolve(root) };
    }
    // A Reasonix session: a transcript (or its native event log) in a Reasonix sessions folder.
    if (w.endsWith('.jsonl')) {
      const reasonix = await reasonixSessionFile(file, env);
      if (reasonix) return { agent: 'reasonix', id: reasonix.id ?? path.basename(file, '.jsonl'), file, modified: info.mtimeMs, cwd: reasonix.cwd ?? path.resolve(root) };
    }
    // A pi session: its first line the header { type: "session", id, cwd, ... }.
    if (w.endsWith('.jsonl')) {
      const pi = await piSessionFile(file);
      if (pi) return { agent: 'pi', id: pi.id ?? path.basename(file, '.jsonl').replace(/^[^_]*_/, ''), file, modified: info.mtimeMs, cwd: pi.cwd ?? path.resolve(root) };
    }
    // An oh-my-pi session: its header is { type: "session", id, cwd, ... } under a title slot line (or first).
    const omp = await ompSessionFile(file);
    if (omp) return { agent: 'omp', id: omp.id, file, modified: info.mtimeMs, cwd: omp.cwd ?? path.resolve(root) };
    // A Qwen Code session: its .jsonl log (Claude Code's keys, Gemini's content), or an older Gemini-format file with `qwen` messages.
    const qwen = await qwenSessionFile(file);
    if (qwen) return { agent: 'qwen', id: qwen.id ?? path.basename(file).replace(/\.jsonl?$/, ''), file, modified: info.mtimeMs, cwd: qwen.cwd ?? path.resolve(root) };
    // A Deep Code CLI session: its <session id>.jsonl log, the project folder from sessions-index.json beside it.
    const dc = w.endsWith('.jsonl') ? await deepCodeSessionFile(file) : undefined;
    if (dc) return { agent: 'deepcode', id: dc.id, file, modified: info.mtimeMs, cwd: dc.cwd ?? path.resolve(root) };
    const gemini = await isGeminiFile(file);
    if (gemini) return { agent: 'gemini', id: gemini.id ?? path.basename(file).replace(/\.jsonl?$/, ''), file, modified: info.mtimeMs, cwd: path.resolve(root) };
    if (w.endsWith('.json')) {
      // A jcode session: its Session snapshot { id, created_at, updated_at, messages, working_dir, ... }.
      const jcode = await jcodeSnapshot(file);
      if (jcode) return { agent: 'jcode', id: jcode.id ?? path.basename(file, '.json'), file, modified: info.mtimeMs, cwd: jcode.cwd ?? path.resolve(root) };
      // A Codewhale saved session: { metadata: { id, workspace, ... }, messages, ... }.
      const codewhale = await codewhaleSessionFile(file);
      if (codewhale) return { agent: 'codewhale', id: codewhale.id, file, modified: info.mtimeMs, cwd: codewhale.cwd ?? path.resolve(root) };
      // Continue's session file: { sessionId, workspaceDirectory, history }.
      const cont = await continueSessionFile(file);
      if (cont) return { agent: 'continue', id: cont.id, file, modified: info.mtimeMs, cwd: cont.cwd ?? path.resolve(root) };
      // Roo Code's and Kilo Code's task files are named as Cline's: told apart by their folder and their first message.
      const roo = await rooTaskFile(file);
      if (roo) return { agent: roo.family, id: roo.id, file, modified: info.mtimeMs, cwd: roo.cwd ?? path.resolve(root) };
      const cline = await clineTaskFile(file);
      if (cline) return { agent: 'cline', id: cline.id, file, modified: info.mtimeMs, cwd: cline.cwd ?? path.resolve(root) };
      const opencode = await openCodeSessionFile(file);
      if (opencode) return { agent: 'opencode', id: opencode.id, file, modified: info.mtimeMs, cwd: opencode.cwd };
      // A Codebuff chat: chats/<id>/chat-messages.json (a JSON array of messages with `variant`).
      const codebuff = await codebuffChatFile(file);
      if (codebuff) return { agent: 'codebuff', id: codebuff.id, file, modified: info.mtimeMs, cwd: codebuff.cwd ?? path.resolve(root) };
      throw new Error(`${file} is not a Gemini CLI session, nor a Continue session (~/.continue/sessions/<id>.json), nor a Cline, Roo Code or Kilo Code task's api_conversation_history.json / ui_messages.json, nor an OpenCode 1.x one, nor a Qwen Code one from before 0.4.0 (the agents that keep sessions as .json files), nor a Codebuff chat (chats/<id>/chat-messages.json).`);
    }
    const copilot = await copilotSessionFile(file);
    if (copilot) {
      // `events.jsonl` is named by its folder (the session id); the log's first line names the id and the folder.
      const id = copilot.id ?? (path.basename(file) === 'events.jsonl' ? path.basename(path.dirname(file)) : path.basename(file, '.jsonl'));
      return { agent: 'copilot', id, file, modified: info.mtimeMs, cwd: copilot.cwd ?? path.resolve(root) };
    }
    const goose = await gooseLegacyHead(file);
    if (goose) return { agent: 'goose', id: goose.id ?? path.basename(file, '.jsonl'), file, modified: info.mtimeMs, cwd: goose.cwd ?? path.resolve(root) };
    const h = await head(file);
    if (!h && (await isCursorFile(file))) return { agent: 'cursor', id: path.basename(file, '.jsonl'), file, modified: info.mtimeMs, cwd: path.resolve(root) };
    // The rollout format is Codex's; a file under Open Interpreter's sessions folder is Open Interpreter's.
    const codexAgent = within(file, path.join(openInterpreterDir(env), 'sessions')) ? 'open-interpreter' : 'codex';
    return { agent: h?.codex ? codexAgent : 'claude-code', id: h?.id ?? path.basename(file, '.jsonl'), file, modified: info.mtimeMs };
  }
  const agent = (SESSION_AGENTS as readonly string[]).includes(w) ? (w as SessionAgent) : undefined;
  const pool = agent ? sessions.filter((s) => s.agent === agent) : sessions;
  if (pool.length === 0) {
    const why = agent ? sessions.unreadableBy?.[agent] : sessions.unreadable;
    const unreadable = why ? ` ${why}` : '';
    throw new Error(
        `No ${agent ? AGENT_LABEL[agent] : 'Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI'} session found for ${path.basename(root)}.${unreadable} ` +
        'Sessions are read from ~/.claude/projects, ~/.codex/sessions, ~/.openinterpreter/sessions (Open Interpreter), ~/.cursor/projects, ~/.copilot/session-state, ~/.gemini/tmp and ~/.local/share/opencode, the Cline task folders (VS Code globalStorage/saoudrizwan.claude-dev, ~/.cline/data), the Roo Code and Kilo Code ones (globalStorage/rooveterinaryinc.roo-cline, kilocode.kilo-code), Kilo 7 in ~/.local/share/kilo, the threads/threads.db of Zed, the chatSessions folders in the workspaceStorage of VS Code (Code, Insiders, VSCodium), the sessions/sessions.db of Goose (~/.local/share/goose), ~/.continue/sessions, ~/.qwen/projects (Qwen Code), the .crush/crush.db of Crush (or the data dir its projects.json lists), ~/.kimi/sessions (Kimi CLI), the mimocode.db of MiMo Code (~/.local/share/mimocode, macOS ~/Library/Application Support/mimocode), ~/.omp/agent/sessions (oh-my-pi), ~/.pi/agent/sessions (pi), ~/.jcode/sessions (jcode), ~/.janus/agent/sessions (Janus), ~/.reasonix/sessions and ~/.reasonix/projects/<folder>/sessions (Reasonix), ~/.qoder/projects/<folder>/<session id>.jsonl (Qoder CLI), ~/.qoder-cn/projects/<folder>/<session id>.jsonl (Qoder CLI CN), ~/.factory/sessions (Factory Droid CLI; FACTORY_HOME_OVERRIDE, FACTORY_SESSIONS_HOME, BATON_DROID_DIR), ~/.local/share/devin/cli/sessions/<id>/log.jsonl and ~/.local/share/devin/cli/sessions.db (Devin CLI; %LOCALAPPDATA%\devin\cli on Windows; DEVIN_SESSIONS_DIR moves the data folder), the conversations table of ~/.local/share/amazon-q/data.sqlite3 (Amazon Q Developer CLI; ~/Library/Application Support/amazon-q on macOS), ~/.codewhale/sessions (Codewhale), ~/.config/manicode/projects/<folder>/chats (Codebuff, FREEBUFF_CONFIG_DIR), ~/.freehand/sessions (Freehand), ~/.forge/.forge.db (Forge; FORGE_CONFIG or the legacy ~/forge moves it), ~/.openhands/conversations and Agent Canvas folders (OpenHands), ~/.vibe/logs/session (Mistral Vibe), ~/.deepcode/projects (Deep Code CLI) and the repository .aider.chat.history.md (or CLAUDE_CONFIG_DIR / CODEX_HOME / INTERPRETER_HOME / BATON_OI_DIR / BATON_CURSOR_DIR / GEMINI_CLI_HOME / XDG_DATA_HOME / COPILOT_HOME / BATON_CLINE_DIR / BATON_ROO_DIR / BATON_KILO_DIR / BATON_ZED_DIR / BATON_VSCODE_DIR / BATON_GOOSE_DIR / GOOSE_PATH_ROOT / CONTINUE_GLOBAL_DIR / QWEN_HOME / QWEN_RUNTIME_DIR / BATON_QWEN_DIR / CRUSH_DATA_DIR / CRUSH_GLOBAL_DATA / BATON_CRUSH_DIR / KIMI_SHARE_DIR / BATON_KIMI_DIR / BATON_AMAZONQ_DIR / CODEWHALE_HOME / BATON_CODEWHALE_DIR / FREEHAND_HOME / BATON_FREEHAND_DIR / FREEBUFF_CONFIG_DIR / BATON_CODEBUFF_DIR / FORGE_CONFIG / BATON_FORGE_DIR / OPENHANDS_CONVERSATIONS_DIR / OPENHANDS_PERSISTENCE_DIR / OH_CONVERSATIONS_PATH / OH_CANVAS_SAFE_STATE_DIR / BATON_OPENHANDS_DIR / VIBE_HOME / BATON_VIBE_DIR / BATON_DEEPCODE_DIR / MIMOCODE_HOME / MIMOCODE_DB / BATON_MIMOCODE_DIR; oh-my-pi: PI_CONFIG_DIR / PI_CODING_AGENT_DIR / OMP_PROFILE / PI_PROFILE / BATON_OMP_DIR; pi: PI_CODING_AGENT_DIR / PI_CODING_AGENT_SESSION_DIR / BATON_PI_DIR; jcode: JCODE_HOME / BATON_JCODE_DIR; Janus: JANUS_HOME / ANUS_HOME / JANUS_CODING_AGENT_DIR / JANUS_CODING_AGENT_SESSION_DIR / BATON_JANUS_DIR; Reasonix: REASONIX_HOME / REASONIX_STATE_HOME / BATON_REASONIX_DIR; Qoder CLI: QODER_CONFIG_DIR / QODER_CLI_HOME / QODER_CONFIG_DIR_NAME / BATON_QODER_DIR; Qoder CLI CN: QODERCN_CONFIG_DIR / QODERCN_CLI_HOME / QODERCN_CONFIG_DIR_NAME / BATON_QODERCN_DIR; Factory Droid CLI: FACTORY_HOME_OVERRIDE / FACTORY_SESSIONS_HOME / BATON_DROID_DIR; Devin CLI: DEVIN_SESSIONS_DIR / BATON_DEVIN_DIR; AIDER_CHAT_HISTORY_FILE); run this in the folder the agent ran in, or pass --from-session <path to a .jsonl file, a Gemini CLI .json one, a Cline, Roo Code or Kilo Code task api_conversation_history.json, an Aider .aider.chat.history.md, the threads.db of Zed, a VS Code chatSessions .jsonl or .json file, the sessions.db of Goose, a Continue ~/.continue/sessions/<id>.json, a Qwen Code ~/.qwen/projects/<folder>/chats/<id>.jsonl, the crush.db of Crush, a Kimi CLI ~/.kimi/sessions/<folder>/<id>/wire.jsonl, a Codewhale ~/.codewhale/sessions/<id>.json, a Freehand ~/.freehand/sessions/<id>/transcript.json, the chat-messages.json of a Codebuff chat, the .forge.db of Forge, an OpenHands conversation folder or one of its events/event-*.json files, an Open Interpreter rollout (same as Codex\'s), Amazon Q Developer CLI\'s data.sqlite3, or a Mistral Vibe session folder (its CURRENT or meta.json) or messages.jsonl, or a Deep Code CLI ~/.deepcode/projects/<folder>/<id>.jsonl, or the mimocode.db of MiMo Code, or an oh-my-pi ~/.omp/agent/sessions/<folder>/<timestamp>_<id>.jsonl, a pi ~/.pi/agent/sessions/--<folder>--/<timestamp>_<id>.jsonl, a jcode ~/.jcode/sessions/<id>.json, a Janus ~/.janus/agent/sessions/--<folder>--/<timestamp>_<id>.jsonl, a Reasonix ~/.reasonix/projects/<folder>/sessions/<timestamp>-<model>.jsonl (or ~/.reasonix/sessions/<file>.jsonl), a Qoder CLI ~/.qoder/projects/<folder>/<session id>.jsonl, a Qoder CLI CN ~/.qoder-cn/projects/<folder>/<session id>.jsonl, or a Factory Droid CLI ~/.factory/sessions/<project-dir>/<uuid>.jsonl (or ~/.factory/sessions/<uuid>.jsonl), a Devin CLI ~/.local/share/devin/cli/sessions/<id>/log.jsonl or its sessions.db.',
    );
  }
  if (w === 'latest' || agent) return pool[0]!;
  const matches = w.length >= 4 ? pool.filter((s) => s.id === w || s.id.startsWith(w)) : [];
  if (matches.length === 1) return matches[0]!;
  const list = pool.slice(0, 5).map((s) => `  ${s.id.slice(0, 8)}  ${AGENT_LABEL[s.agent]}  ${new Date(s.modified).toISOString().slice(0, 16).replace('T', ' ')}`).join('\n');
  throw new Error(`${matches.length > 1 ? 'More than one session starts with' : 'No session matches'} "${w}". Newest sessions here:\n${list}`);
}

/** Codex's (or Open Interpreter's) own name for a thread: `<home>/session_index.jsonl`, the last line for its id. */
async function codexThreadTitle(home: string, id: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await fs.readFile(path.join(home, 'session_index.jsonl'), 'utf8');
  } catch {
    return undefined;
  }
  let title: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes(id)) continue;
    try {
      const o = obj(JSON.parse(line));
      if (str(o.id) === id) title = str(o.thread_name) ?? str(o.title) ?? title;
    } catch {
      // Not a JSON line: skip it.
    }
  }
  return title?.trim().slice(0, 500);
}

/** Read a session file, one line at a time (transcripts reach hundreds of MB); an OpenCode session from its files or database rows. */
export async function readSession(session: SessionFile, env: NodeJS.ProcessEnv = process.env): Promise<SessionRecord> {
  if (session.agent === 'opencode') return readOpenCodeSession(session, env);
  // Kilo 7's session is a row of kilo.db (OpenCode's shapes); a task of Kilo's earlier extension is a Roo-style task folder.
  if (session.agent === 'kilo') return path.basename(session.file) === 'api_conversation_history.json' ? readRooSession(session) : readOpenCodeSession(session, env);
  if (session.agent === 'roo') return readRooSession(session);
  if (session.agent === 'zed') return readZedSession(session, env);
  if (session.agent === 'vscode') return readVscodeSession(session);
  if (session.agent === 'goose') return readGooseSession(session, env);
  if (session.agent === 'continue') return readContinueSession(session);
  if (session.agent === 'qwen') return readQwenSession(session);
  if (session.agent === 'crush') return readCrushSession(session, env);
  if (session.agent === 'kimi') return readKimiSession(session);
  if (session.agent === 'codebuff') return readCodebuffSession(session);
  if (session.agent === 'omp') return readOmpSession(session);
  if (session.agent === 'codewhale') return readCodewhaleSession(session);
  if (session.agent === 'freehand') return readFreehandSession(session);
  if (session.agent === 'forge') return readForgeSession(session, env);
  if (session.agent === 'openhands') return readOpenHandsSession(session);
  if (session.agent === 'vibe') return readVibeSession(session);
  if (session.agent === 'amazon-q') return readAmazonQSession(session, env);
  if (session.agent === 'deepcode') return readDeepCodeSession(session);
  if (session.agent === 'mimocode') return readOpenCodeSession(session, env);
  if (session.agent === 'pi') return readPiSession(session);
  if (session.agent === 'jcode') return readJcodeSession(session);
  if (session.agent === 'janus') return readJanusSession(session);
  if (session.agent === 'reasonix') return readReasonixSession(session);
  if (session.agent === 'qoder') return readQoderSession(session);
  if (session.agent === 'qodercn') return readQodercnSession(session);
  if (session.agent === 'droid') return readDroidSession(session);
  if (session.agent === 'devin') return readDevinSession(session, env);
  if (session.agent === 'copilot') return readCopilotSession(session, env);
  if (session.agent === 'cline') return readClineSession(session);
  if (session.agent === 'aider') return readAiderSession(session);
  if (session.agent === 'gemini') {
    const parser = new GeminiSession(session.cwd);
    let parsed = 0;
    // An older release's session is one JSON object, often over many lines: read whole.
    if (!session.file.endsWith('.json')) {
      const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
      for await (const line of lines) if (line.trim() && parser.line(line)) parsed++;
    }
    if (parsed === 0) {
      try {
        const whole = obj(JSON.parse(await fs.readFile(session.file, 'utf8')));
        parser.record(whole);
      } catch {
        // not a session file: an empty record
      }
    }
    const rec = parser.finish();
    rec.id ||= session.id;
    return rec;
  }
  const parser = session.agent === 'claude-code' ? new ClaudeSession() : session.agent === 'codex' || session.agent === 'open-interpreter' ? new CodexSession(session.agent) : new CursorSession(session.cwd);
  const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line) parser.line(line);
  const rec = parser.finish();
  rec.id ||= session.id;
  // Codex keeps a thread's name in its own index, beside the rollouts, not inside them.
  if (!rec.title && (session.agent === 'codex' || session.agent === 'open-interpreter')) {
    const title = await codexThreadTitle(session.agent === 'codex' ? codexDir(env) : openInterpreterDir(env), rec.id);
    if (title) rec.title = title;
  }
  // Cursor times each turn to the minute only: the session ran at least until its file was last written.
  if (session.agent === 'cursor' && rec.start !== undefined && rec.end !== undefined && session.modified > rec.end) rec.end = session.modified;
  return rec;
}
