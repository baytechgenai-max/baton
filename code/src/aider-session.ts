import fs from 'node:fs/promises';
import path from 'node:path';
import { emptyRecord, folderAliases, questionsIn, span } from './session.js';
import type { SessionFile, SessionRecord } from './session.js';

/**
 * Aider sessions (aider-chat, the terminal pair programmer) for a handoff brief, read from the
 * chat history file Aider keeps in the repository.
 *
 * The format is Aider's own, read in its public source, github.com/Aider-AI/aider, tag `v0.86.2`
 * (the last release; nothing was run and no Aider history was captured):
 *
 * - `aider/args.py`: `--chat-history-file` (`AIDER_CHAT_HISTORY_FILE`, `chat-history-file:` in
 *   `.aider.conf.yml`) defaults to `<git root>/.aider.chat.history.md` (`.aider.chat.history.md` in the
 *   current folder when there is no repository); `--input-history-file` is `.aider.input.history`, the
 *   prompt_toolkit history of what was typed (no times, no answers: not read here).
 * - `aider/io.py`: `InputOutput.__init__` appends `"\n# aider chat started at YYYY-MM-DD HH:MM:SS\n\n"`
 *   (local time, no zone) at every start. `user_input` writes the person's message, one `#### ` line per
 *   line of it (`#### <blank>` for an empty one), each ending in two spaces (a Markdown line break).
 *   `ai_output` writes the model's reply as it is, with no prefix. `tool_output`, `tool_warning`,
 *   `tool_error`, and the question and answer of `confirm_ask` / `prompt_ask` (`<question> <answer>`:
 *   one letter, `y`, `n`, `a`, `s` or `d`) are written as `> ` lines, again ending in two spaces
 *   (`append_chat_history`: `blockquote`, `linebreak`); a tool message of several lines has each of them
 *   quoted, but `tool_output(a_multi_line_text)` quotes only its first line. A blank
 *   `tool_output()` writes nothing. Quoted lines and `####` lines that do not end in two spaces are not
 *   Aider's (a Markdown heading or quote in a reply).
 * - `aider/coders/base_coder.py`: the lines that matter, all `tool_output`:
 *   `Applied edit to <path>` (`Did not apply edit to <path> (--dry-run)`; `Skipping edits to <path>`
 *   when refused), `Create new file?` with the path as its subject (the line before it) answered `y`
 *   makes the edit a new file, `Running <command>` for a shell command the model suggested and the
 *   person allowed (after `Run shell command?`; `Run shell commands?` for several), `Added N lines of
 *   output to the chat.`, `Attempt to fix lint errors?` and `Attempt to fix test errors?` (`--auto-lint`,
 *   `--auto-test`; the linter's errors are `tool_warning` lines just before the first). `aider/repo.py`:
 *   `Commit <short hash> <message>`. `aider/commands.py`: `/undo` writes `Removed: <hash> <message>`
 *   and `Now at:  <hash> <message>`; `/test` is `/run` that adds the output to the chat only on a
 *   non-zero exit, so a `/test` that is followed by `Added N lines of output to the chat.` failed and
 *   one that is not exited 0; `/lint` asks `Fix lint errors in <file>?` when the linter found errors;
 *   `/run <cmd>` (or `!<cmd>`) asks whether to add the output, which says nothing about how it ended.
 * - `aider/run_cmd.py`: a command's output goes to the terminal with `print`, never to the history file,
 *   and its exit status is not written anywhere: **Aider records no exit code**. A command is "outcome
 *   not recorded by Aider" except a `/test` or an auto-test, whose failure shows (above), and
 *   `--auto-lint` / `/lint`, whose failure the question to fix shows. Failed means non-zero; the number
 *   is not known.
 * - Docs (`aider/website/docs/config/aider_conf.md`, `usage/conventions.md`): `.aider.conf.yml` is read
 *   from the home folder, the git root and the current folder; `read:` there (or `--read`, `/read`) puts
 *   a file in the chat read-only.
 *
 * A history file holds every session of the repository, oldest first. The last session is the text after
 * the last `# aider chat started at` header; when that one has no input at all (Aider was started and
 * closed again), the newest one that has some. Read here, from the end of the file (a history reaches
 * many megabytes). Brief: goal and latest request (the person's messages; `/ask`, `/code`, `/architect`
 * and `/context` with text count, other `/commands` do not), files (`Applied edit to`, less those of a
 * commit that `/undo` took back), commits, commands as above, and an open question when the last reply
 * ends in one that no later message answered (a `/command` is no answer). Aider has no to-do list, so no
 * plan. Replies, tool output and file contents are never kept.
 *
 * Not read: `.aider.llm.history` (`--llm-history-file`), `.aider.input.history`, a history file named in
 * a `.env` or in the home folder's `.aider.conf.yml` (only `AIDER_CHAT_HISTORY_FILE` and the repository's
 * `.aider.conf.yml` `chat-history-file:` are followed).
 */

/** The default name of the chat history file (`--chat-history-file`). */
export const AIDER_HISTORY = '.aider.chat.history.md';

const HEADER = /^# aider chat started at (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\s*$/;

/** How much of the end of a history file is read first, and the most that is read to find a session's start. */
const WINDOW = 4 * 1024 * 1024;
const WINDOW_MAX = 64 * 1024 * 1024;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

interface Part {
  /** From the `# aider chat started at` line; absent for text cut off at the start of what was read. */
  start?: { ms: number; id: string };
  lines: string[];
}

/** The sessions in a history file's text, oldest first. */
function splitSessions(text: string): Part[] {
  const parts: Part[] = [{ lines: [] }];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const m = HEADER.exec(line);
    if (m) {
      const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
      // Aider writes its own clock, local time with no zone: read as the same machine's local time.
      parts.push({ start: { ms: new Date(y, mo - 1, d, h, mi, s).getTime(), id: `${m[1]}${m[2]}${m[3]}-${m[4]}${m[5]}${m[6]}` }, lines: [] });
    } else parts[parts.length - 1]!.lines.push(line);
  }
  return parts.filter((p) => p.start || p.lines.some((l) => l.trim() !== ''));
}

/** A `####` line Aider wrote for the person's message: its text, or undefined. */
function userLine(line: string): string | undefined {
  if (!line.endsWith('  ')) return undefined;
  const body = line.slice(0, -2);
  if (body === '####') return '';
  return body.startsWith('#### ') ? body.slice(5).trimEnd() : undefined;
}

/** A `> ` line Aider wrote for a tool message or an answer: its text, or undefined. */
function toolLine(line: string): string | undefined {
  if (!line.startsWith('>') || !line.endsWith('  ')) return undefined;
  const body = line.slice(1, -2);
  return (body.startsWith(' ') ? body.slice(1) : body).trimEnd();
}

/** A line the person typed that does something: a request, or a command that works on the code (not `/exit`, `/add`, `/ls`, ...). */
const works = (t: string): boolean => t !== '' && t !== '<blank>' && (!/^\//.test(t) || /^\/(ask|code|architect|context|run|test|lint|git|commit|undo)\b/.test(t));

const hasInput = (p: Part): boolean => p.lines.some((l) => {
  const u = userLine(l);
  return u !== undefined && works(u);
});

/** The newest session with input, else the newest. */
function newest(parts: Part[]): Part | undefined {
  for (let i = parts.length - 1; i >= 0; i--) if (hasInput(parts[i]!)) return parts[i];
  return parts[parts.length - 1];
}

/** The `/command` words whose rest is the person's request to the model. */
const ASKING = new Set(['ask', 'code', 'architect', 'context']);

/** What a failing auto-lint or auto-test is called in the brief: Aider records the command no further. */
const AUTO_LINT = "aider's auto-lint";
const AUTO_TEST = "aider's auto-test (--test-cmd)";

function answered(c: string): string {
  return /: ?(\S+)$/.exec(c)?.[1]?.toLowerCase() ?? '';
}

/** Read one session's lines into a record. */
function readPart(part: Part, cwd?: string): SessionRecord {
  const rec = emptyRecord('aider');
  rec.id = part.start?.id ?? '';
  if (cwd) rec.cwd = cwd;
  span(rec, part.start?.ms);
  const commits: { hash: string; text: string; files: string[] }[] = [];
  const created = new Set<string>();
  let sinceCommit: string[] = [];
  let seg: string[] = [];
  let lastSegment: string | undefined;
  let user: string[] = [];
  let previous = '';
  let testRun: number | undefined;
  let lintRun: number | undefined;
  let fixing: { test?: boolean; lint?: boolean } = {};
  const flushSegment = (): void => {
    const text = seg.join('\n').trim();
    seg = [];
    if (text) lastSegment = text;
  };
  const run = (command: string, extra: { failed?: boolean; unrecorded?: boolean } = {}): number => {
    rec.commands.push({ command, failed: extra.failed === true, ...(extra.unrecorded ? { unrecorded: true } : {}) });
    rec.toolCalls++;
    return rec.commands.length - 1;
  };
  const prompt = (text: string): void => {
    rec.prompts.push(text);
    lastSegment = undefined;
  };
  const handleUser = (raw: string): void => {
    const text = raw.trim();
    // `Run shell commands? ... all` typed through a group preference is logged as the person's line too.
    if (text === '' || text === '<blank>' || /\(Y\)es\/\(N\)o/.test(text)) return;
    testRun = undefined;
    lintRun = undefined;
    const m = /^([/!])\s*(\S*)\s*([\s\S]*)$/.exec(text);
    if (!m) return prompt(text);
    const [, lead, word, rest] = m as unknown as [string, string, string, string];
    const name = lead === '!' ? 'run' : word.toLowerCase();
    const args = (lead === '!' ? `${word} ${rest}` : rest).trim();
    if (name === 'run' || name === 'shell') {
      if (args) run(args, { unrecorded: true });
    } else if (name === 'test') testRun = run(args || '/test');
    else if (name === 'lint') lintRun = run('/lint');
    else if (name === 'git') {
      if (args) run(`git ${args}`, { unrecorded: true });
    } else if (ASKING.has(name) && lead === '/' && args) prompt(args);
  };
  const handleTool = (c: string): void => {
    let m: RegExpExecArray | null;
    if ((m = /^Applied edit to (.+)$/.exec(c))) {
      const file = m[1]!.trim();
      rec.files.set(file, created.has(file) ? 'created' : rec.files.get(file) === 'created' ? 'created' : 'edited');
      rec.toolCalls++;
      sinceCommit.push(file);
      // A fix the person allowed was applied: if the linter or the tests fail again, Aider asks again.
      if (fixing.lint) rec.commands.push({ command: AUTO_LINT, failed: false });
      if (fixing.test) rec.commands.push({ command: AUTO_TEST, failed: false });
      fixing = {};
    } else if (/^Create new file\?/.test(c)) {
      if (['y', 'a'].includes(answered(c)) && previous) created.add(previous);
    } else if ((m = /^Commit ([0-9a-f]{7,40})(?: (.*))?$/.exec(c))) {
      commits.push({ hash: m[1]!, text: `${m[1]!.slice(0, 7)} ${(m[2] ?? '').trim()}`.trim(), files: sinceCommit });
      sinceCommit = [];
    } else if ((m = /^Removed: ([0-9a-f]{7,40})\b/.exec(c))) {
      // `/undo` took the last Aider commit back and restored its files.
      let at = commits.length - 1;
      while (at >= 0 && !(commits[at]!.hash.startsWith(m![1]!) || m![1]!.startsWith(commits[at]!.hash))) at--;
      if (at >= 0) for (const f of commits.splice(at, 1)[0]!.files) rec.files.delete(f);
    } else if ((m = /^Running (.+)$/.exec(c))) {
      run(m[1]!.trim(), { unrecorded: true });
    } else if (/^Added \d+ lines? of output to the chat\.$/.test(c)) {
      if (testRun !== undefined) rec.commands[testRun]!.failed = true;
      testRun = undefined;
    } else if (/^Attempt to fix test errors\?/.test(c)) {
      rec.commands.push({ command: AUTO_TEST, failed: true });
      fixing.test = answered(c) === 'y';
    } else if (/^Attempt to fix lint errors\?/.test(c)) {
      rec.commands.push({ command: AUTO_LINT, failed: true });
      fixing.lint = answered(c) === 'y';
    } else if (/^Fix lint errors in .+\?/.test(c)) {
      if (lintRun !== undefined) rec.commands[lintRun]!.failed = true;
      lintRun = undefined;
    }
    previous = c;
  };
  const flushUser = (): void => {
    if (user.length === 0) return;
    const block = user;
    user = [];
    flushSegment();
    handleUser(block.join('\n'));
  };
  for (const line of part.lines) {
    const u = userLine(line);
    if (u !== undefined) {
      user.push(u);
      continue;
    }
    flushUser();
    const t = toolLine(line);
    if (t !== undefined) {
      flushSegment();
      handleTool(t);
    } else seg.push(line);
  }
  flushUser();
  flushSegment();
  rec.commits = commits.map((k) => k.text);
  // An open question: the last reply ends in one, and no message (a /command is no answer) came after it.
  if (lastSegment) {
    const tail = lastSegment.replace(/```[\s\S]*?```/g, ' ').trim().split(/\n\s*\n/).pop() ?? '';
    const last = tail.trim().split('\n').pop()?.trim() ?? '';
    if (last.endsWith('?')) rec.questions = questionsIn(tail).slice(-1);
  }
  return rec;
}

/** The newest session with input in a history file's text (else the newest), as a record. */
export function parseAiderHistory(text: string, cwd?: string): SessionRecord {
  const parts = splitSessions(text);
  const part = newest(parts);
  return part ? readPart(part, cwd) : emptyRecord('aider');
}

/**
 * The end of a history file, enough of it to hold the newest session with input from its header on
 * (up to {@link WINDOW_MAX}).
 */
async function tail(file: string): Promise<{ text: string; whole: boolean } | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const size = (await handle.stat()).size;
    for (let window = WINDOW; ; window *= 4) {
      const length = Math.min(size, window);
      const buf = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buf, 0, length, size - length);
      let text = buf.subarray(0, bytesRead).toString('utf8');
      const whole = length >= size;
      // Cut mid-line: the first line is not whole.
      if (!whole) text = text.slice(text.indexOf('\n') + 1);
      const parts = splitSessions(text);
      const picked = newest(parts);
      if (whole || window >= WINDOW_MAX || picked?.start) return { text, whole };
    }
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** `chat-history-file:` from `.aider.conf.yml` text (a plain `key: value` line; quotes and a comment removed). */
export function confHistoryFile(text: string): string | undefined {
  const m = /^chat-history-file:[ \t]*(.*)$/m.exec(text.replace(/\r\n?/g, '\n'));
  if (!m) return undefined;
  let v = m[1]!.trim();
  const quoted = /^(["'])(.*?)\1/.exec(v);
  v = quoted ? quoted[2]! : v.replace(/\s+#.*$/, '').trim();
  return str(v);
}

/** The history files Aider may have written for a repository folder: the one named in the environment or `.aider.conf.yml`, then the default. */
async function historyFiles(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const names: string[] = [];
  if (str(env.AIDER_CHAT_HISTORY_FILE)) names.push(env.AIDER_CHAT_HISTORY_FILE!);
  const conf = await fs.readFile(path.join(root, '.aider.conf.yml'), 'utf8').catch(() => '');
  const named = confHistoryFile(conf);
  if (named) names.push(named);
  names.push(AIDER_HISTORY);
  return [...new Set(names.map((n) => path.resolve(root, n)))];
}

/** Whether a file is an Aider chat history (the header Aider writes at each start is near its beginning), and where its newest session started. */
export async function aiderHistoryFile(file: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString('utf8').split(/\r?\n/).some((l) => HEADER.test(l));
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/** The Aider session (the newest one in its history file) of each repository folder in `root`. */
export async function findAiderSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const found = new Map<string, SessionFile>();
  const seen = new Set<string>();
  for (const dir of folderAliases(root)) {
    for (const file of await historyFiles(dir, env)) {
      const info = await fs.stat(file).catch(() => null);
      if (!info?.isFile()) continue;
      // /var and /private/var (macOS) are one folder: one file, once.
      const real = await fs.realpath(file).catch(() => file);
      if (seen.has(real)) continue;
      seen.add(real);
      const t = await tail(file);
      if (!t) continue;
      const rec = parseAiderHistory(t.text);
      if (!rec.id) continue;
      found.set(file, { agent: 'aider', id: rec.id, file, modified: info.mtimeMs, cwd: dir });
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified);
}

/** The newest session in a history file, as a record. */
export async function readAiderSession(session: SessionFile): Promise<SessionRecord> {
  const t = await tail(session.file);
  const rec = t ? parseAiderHistory(t.text, session.cwd) : emptyRecord('aider');
  rec.id ||= session.id;
  // Aider times only the start of a session: it ran at least until its file was last written.
  if (rec.start !== undefined && session.modified > rec.start) rec.end = session.modified;
  return rec;
}
