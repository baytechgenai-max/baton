import { execFile } from 'node:child_process';
import { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AMAZONQ_RULES, carriesMark, headerJson, CODEBUFF_CONTEXT, CODEBUFF_FALLBACK, CODEWHALE_FALLBACK, CODEWHALE_RULES, CONTINUE_RULES, CRUSH_FALLBACK, CRUSH_LOCAL, DEEPCODE_CONTEXT, DEEPCODE_FALLBACK, FREEHAND_CONTEXT, FREEHAND_FALLBACK, OMP_CONTEXT, OMP_FALLBACK, FORGE_CONTEXT, FORGE_FALLBACK, KIMI_CONTEXT, KIMI_FALLBACK, OPENHANDS_FALLBACK, OPENHANDS_SKILL, VIBE_CONTEXT, VIBE_FALLBACK, PI_APPEND, PI_FALLBACK, JCODE_CONTEXT, JCODE_FALLBACK, JANUS_APPEND, JANUS_FALLBACK, REASONIX_CONTEXT, REASONIX_FALLBACK, QODER_RULES, QODER_FALLBACK, QODERCN_RULES, QODERCN_FALLBACK, DROID_CONTEXT, DROID_FALLBACK, DEVIN_RULES, DEVIN_FALLBACK, QWEN_FALLBACK, QWEN_LOCAL, AIDER_CONF_MARK, AIDER_HANDOFF, GOOSE_AGENTS, GOOSE_FALLBACK, GOOSE_HINTS, ROO_FALLBACK, ROO_RULES, ZED_FALLBACK, ZED_RULES, ZED_RULE_FILES, CLINE_RULES, CLINE_RULES_FALLBACK, COPILOT_INSTRUCTIONS, CURSOR_RULE, GEMINI_BRIEF, GEMINI_CONTEXT, GEMINI_MARK, HANDOFF_FILE, HANDOFF_MARK, OPENCODE_CONTEXT, renderBriefSection } from './brief.js';
import type { BriefFormat, SessionBrief } from './brief.js';
import { stripBom } from './config.js';
import { freehandHomeDir } from './freehand-session.js';

/**
 * Resumable handoffs: the code state that travels with a handoff note.
 *
 * `captureCodeState` reads a git checkout and returns what another machine needs to
 * rebuild the exact working tree: the commit it starts from (one that is on a remote),
 * the commits made since as `git format-patch` output, and every uncommitted change
 * (staged, unstaged and untracked) as one binary-safe patch. `renderHandoff` writes it
 * as a markdown artifact a person can read and any agent can follow by hand (the git
 * commands are in it); `parseHandoff` and `resumeHandoff` replay it with git.
 *
 * Both sides record a tree hash of the full working tree, computed with a throwaway
 * index, so the receiver can prove it rebuilt byte for byte what the sender had.
 */

export interface CodeState {
  v: 1;
  /** `origin` URL with any credentials removed, or "" when there is no remote. */
  remote: string;
  branch: string;
  /** Sender's HEAD commit. */
  head: string;
  /** Commit the receiver starts from: where HEAD meets the remote (upstream or origin's default branch). */
  base: string;
  /** The remote ref `base` was taken from, e.g. "origin/main"; "" if HEAD has no remote counterpart. */
  base_ref: string;
  /** Commits between base and HEAD, carried as patches. */
  commits: number;
  /** Tree hash of the sender's whole working tree (tracked + untracked, .gitignore respected, skipped files left out). */
  tree: string;
  /** Changed or new files carried in the work patch. */
  files: string[];
  /** Untracked files left out because their names suggest secrets. */
  skipped: string[];
}

export interface CapturedState {
  state: CodeState;
  commitsPatch: string;
  workPatch: string;
  /** The checkout's top folder, on the sender's machine only (never written into the handoff). */
  root?: string;
}

/** Largest total patch carried in one handoff (commits + working tree). Bigger: commit and push instead. */
export const MAX_PATCH_BYTES = 5 * 1024 * 1024;

/** Untracked files never carried: names that usually hold credentials (Aider's config can hold API keys; its chat, input and LLM histories hold whatever was typed and answered; Roo Code's and Kilo Code's project MCP settings hold the keys of the servers they start). */
const SECRET_NAME = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.netrc|credentials(\.json)?|\.aider\.(conf\.yml|chat\.history\.md|input\.history|llm\.history)|\.(roo|kilocode)\/mcp\.json)$/i;

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv; okCodes?: number[] } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
        if (code === -1) {
          reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'git is not installed or not on PATH.' : String(err?.message)));
          return;
        }
        if (code !== 0 && !(opts.okCodes ?? []).includes(code)) {
          reject(new Error(`git ${args[0]} failed: ${(stderr || stdout).trim().split('\n').slice(-3).join(' ')}`));
          return;
        }
        resolve({ code, stdout, stderr });
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

async function maybe(cwd: string, args: string[]): Promise<string> {
  try {
    return (await git(cwd, args)).stdout.trim();
  } catch {
    return '';
  }
}

/** Remove user:password@ from a remote URL; keep scp-style `git@host:path` as is. */
export function cleanRemote(url: string): string {
  try {
    const u = new URL(url);
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    return u.toString();
  } catch {
    return url;
  }
}

/** Compare two remotes by host and path, ignoring scheme, user, `.git` and trailing slashes. */
export function sameRemote(a: string, b: string): boolean {
  const norm = (s: string): string => {
    let t = s.trim().replace(/\.git\/?$/, '').replace(/\/+$/, '');
    const scp = /^[\w.-]+@([\w.-]+):(.*)$/.exec(t);
    if (scp) return `${scp[1]}/${scp[2]}`.toLowerCase();
    try {
      const u = new URL(t);
      t = u.protocol === 'file:' ? u.pathname : `${u.host}${u.pathname}`;
    } catch {
      // A plain path.
    }
    return t.replace(/\/+$/, '').toLowerCase();
  };
  return norm(a) === norm(b);
}

/**
 * Snapshot the whole working tree (tracked files as they are on disk plus untracked ones,
 * .gitignore respected, `exclude` left out) without touching the real index: a throwaway
 * index is filled from HEAD and `git add -A`, then written as a tree. With `patch`, the
 * same index also yields every change against HEAD as one binary patch and the changed
 * paths: one git process for any number of new files.
 */
async function snapshot(repo: string, exclude: string[], patch: boolean): Promise<{ tree: string; patch: string; files: string[] }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-index-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    await git(repo, ['read-tree', 'HEAD'], { env });
    await git(repo, ['add', '-A', '--', '.', ...exclude.map((f) => `:(exclude,literal)${f}`)], { env });
    const tree = (await git(repo, ['write-tree'], { env })).stdout.trim();
    if (!patch) return { tree, patch: '', files: [] };
    const diff = (await git(repo, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-color', '--no-renames', 'HEAD'], { env })).stdout;
    const files = (await git(repo, ['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD'], { env })).stdout.split('\0').filter(Boolean).sort();
    return { tree, patch: diff, files };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Why `dir` cannot be a repository folder (missing, or not a folder), or undefined when it is one. */
async function repoDirIssue(dir: string): Promise<string | undefined> {
  try {
    const info = await stat(dir);
    return info.isDirectory() ? undefined : `${dir} is not a folder.`;
  } catch {
    return `${dir} does not exist.`;
  }
}

export async function captureCodeState(repoDir: string): Promise<CapturedState> {
  const inside = await maybe(repoDir, ['rev-parse', '--show-toplevel']);
  if (!inside) throw new Error((await repoDirIssue(repoDir)) ?? `${repoDir} is not inside a git checkout.`);
  const repo = inside;
  const head = await maybe(repo, ['rev-parse', 'HEAD']);
  if (!head) throw new Error('The repository has no commits yet; commit once before handing off.');
  const branch = (await maybe(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])) || 'HEAD';
  const remote = cleanRemote(await maybe(repo, ['remote', 'get-url', 'origin']));

  // Where the receiver starts: the newest commit that is also on the remote.
  let baseRef = await maybe(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!baseRef) {
    const originHead = await maybe(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    baseRef = originHead || ((await maybe(repo, ['rev-parse', '--verify', '--quiet', 'origin/main'])) ? 'origin/main' : '');
    if (!baseRef && (await maybe(repo, ['rev-parse', '--verify', '--quiet', 'origin/master']))) baseRef = 'origin/master';
  }
  const base = baseRef ? (await maybe(repo, ['merge-base', 'HEAD', baseRef])) || head : head;
  if (!baseRef) baseRef = '';

  const commitsPatch = base === head ? '' : (await git(repo, ['format-patch', '--stdout', '--binary', '--no-signature', `${base}..HEAD`])).stdout;
  const commits = base === head ? 0 : Number(await maybe(repo, ['rev-list', '--count', `${base}..HEAD`])) || 0;

  // Uncommitted work (staged, unstaged and untracked), all from one throwaway index.
  const untracked = (await git(repo, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean);
  const skipped = untracked.filter((f) => SECRET_NAME.test(f));
  const { tree, patch: workPatch, files } = await snapshot(repo, skipped, true);

  const bytes = Buffer.byteLength(commitsPatch) + Buffer.byteLength(workPatch);
  if (bytes > MAX_PATCH_BYTES) {
    throw new Error(
      `The code state is ${(bytes / 1024 / 1024).toFixed(1)} MB of patches (limit ${MAX_PATCH_BYTES / 1024 / 1024} MB). Commit and push the work, then hand off again.`,
    );
  }
  return {
    state: { v: 1, remote, branch, head, base, base_ref: baseRef, commits, tree, files, skipped },
    commitsPatch,
    workPatch,
    root: repo,
  };
}

function fence(body: string): string {
  let longest = 2;
  for (const m of body.matchAll(/`{3,}/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(longest + 1);
}

const MARK = 'baton-handoff:v1';
const STATE_HEADING = '## Code state';
const shortSha = (sha: string): string => sha.slice(0, 12);

/** The generated `## Code state` heading and the table `renderHandoff` writes under it. */
function codeStateLines(state: CodeState): string[] {
  const lines = [STATE_HEADING, '', '| | |', '| --- | --- |'];
  lines.push(`| Repository | ${state.remote ? `\`${state.remote}\`` : '(no remote)'} |`);
  lines.push(`| Branch | \`${state.branch}\` |`);
  lines.push(`| Starts from | \`${shortSha(state.base)}\`${state.base_ref ? ` (on \`${state.base_ref}\`)` : ' (not known to be on a remote)'} |`);
  lines.push(`| Unpushed commits | ${state.commits} |`);
  lines.push(`| Uncommitted files | ${state.files.length}${state.files.length ? `: ${state.files.slice(0, 20).map((f) => `\`${f}\``).join(', ')}${state.files.length > 20 ? ', ...' : ''}` : ''} |`);
  if (state.skipped.length) lines.push(`| Left out (may hold secrets) | ${state.skipped.map((f) => `\`${f}\``).join(', ')} |`);
  lines.push(`| Working tree | \`${shortSha(state.tree)}\` |`);
  return lines;
}

/**
 * A note line that would read as the generated `## Code state` heading is written with a backslash
 * in front (`\## Code state`: markdown still shows `## Code state`, not a heading), so the note can
 * never be mistaken for the generated tail, and `handoffNote` takes the backslash back off.
 */
function escapeNote(note: string): string {
  return note
    .split('\n')
    .map((l) => (/^\\*## Code state[ \t]*$/.test(l) ? `\\${l}` : l))
    .join('\n');
}

function unescapeNote(note: string): string {
  return note
    .split('\n')
    .map((l) => (/^\\+## Code state[ \t]*$/.test(l) ? l.slice(1) : l))
    .join('\n');
}

/** The handoff's code state from its header comment, or null when there is none or it is not v1. */
function headerState(md: string): CodeState | null {
  const json = headerJson(md, MARK);
  if (json === undefined) return null;
  let state: CodeState;
  try {
    state = JSON.parse(json) as CodeState;
  } catch {
    return null;
  }
  return state && typeof state === 'object' && state.v === 1 && /^[0-9a-f]{40,64}$/.test(state.base) && wholeState(state) ? state : null;
}

function hasTable(state: CodeState): boolean {
  return (
    typeof state.remote === 'string' &&
    typeof state.branch === 'string' &&
    typeof state.base_ref === 'string' &&
    typeof state.commits === 'number' &&
    typeof state.tree === 'string' &&
    Array.isArray(state.files) &&
    Array.isArray(state.skipped)
  );
}

/**
 * A header is a whole code state, as `captureCodeState` writes it: `resumeHandoff` reads every field
 * (skipped paths, file names, the commit count), so a hand-edited or hostile header with a field
 * missing or of another type is not a code state at all — `parseHandoff` returns null and `baton
 * resume` says the handoff carries none, instead of throwing a raw TypeError part way.
 */
function wholeState(state: CodeState): boolean {
  return (
    hasTable(state) &&
    typeof state.head === 'string' &&
    Number.isInteger(state.commits) &&
    state.commits >= 0 &&
    state.files.every((f) => typeof f === 'string') &&
    state.skipped.every((f) => typeof f === 'string')
  );
}

/**
 * True when the generated `## Resume` steps follow the table ending just before `p`, and the
 * handoff ends there or goes on with its generated patch sections. That tells the generated table
 * apart from a copy of the same table pasted in the note (a handoff of the same code written
 * again, before notes escaped the heading line) or quoted in a commit message's body.
 */
function generatedTailAt(md: string, p: number): boolean {
  const line = (): string | null => {
    if (p >= md.length) return null;
    const nl = md.indexOf('\n', p);
    const s = md.slice(p, nl < 0 ? md.length : nl).replace(/\r$/, '');
    p = nl < 0 ? md.length : nl + 1;
    return s;
  };
  const sh = 'By hand: save the two patch blocks below as `commits.patch` and `work.patch`, then:';
  if (line() !== '' || line() !== '## Resume' || line() !== '') return false;
  if (!line()?.startsWith('With Baton, from a clean checkout of the same repository:')) return false;
  if (line() !== '' || line() !== sh || line() !== '' || line() !== '```sh') return false;
  for (let l = line(); l !== '```'; l = line()) if (l === null) return false;
  const after = line();
  if (after === null) return true;
  if (after !== '') return false;
  const section = line();
  return section === null || section === '## Commits' || section === '## Uncommitted changes';
}

/**
 * Offset of the `#` on the generated `## Code state` heading: a heading line whose next lines are
 * exactly the code-state table `renderHandoff` writes for `state` (each line may end CRLF). A note
 * that holds a `## Code state` line of its own — even a pasted table of another handoff — does not
 * match. A handoff written before notes escaped that heading line may still hold a copy of this
 * handoff's own table in its note (the same code handed off again): the generated table is the one
 * the generated `## Resume` steps follow (`generatedTailAt`), and when several do, the last (the
 * note comes first, the tail last). -1 when there is none.
 */
function generatedCodeStateAt(md: string, state: CodeState): number {
  const want = codeStateLines(state);
  let first = -1;
  let lastWithTail = -1;
  for (let at = md.indexOf(STATE_HEADING); at >= 0; at = md.indexOf(STATE_HEADING, at + 1)) {
    if (at > 0 && md[at - 1] !== '\n') continue;
    let p = at;
    let ok = true;
    for (const expected of want) {
      const nl = md.indexOf('\n', p);
      const end = nl < 0 ? md.length : nl;
      let line = md.slice(p, end);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line !== expected) {
        ok = false;
        break;
      }
      p = nl < 0 ? md.length : nl + 1;
    }
    if (!ok) continue;
    if (first < 0) first = at;
    if (generatedTailAt(md, p)) lastWithTail = at;
  }
  return lastWithTail >= 0 ? lastWithTail : first;
}

/** Offset of the `#` on the first plain `## Code state` heading line (hand-edited table), or -1. */
function codeStateHeadingAt(md: string): number {
  for (let at = md.indexOf(STATE_HEADING); at >= 0; at = md.indexOf(STATE_HEADING, at + 1)) {
    if (at > 0 && md[at - 1] !== '\n') continue;
    const nl = md.indexOf('\n', at);
    const line = md.slice(at, nl < 0 ? md.length : nl).replace(/\r$/, '').trimEnd();
    if (line === STATE_HEADING) return at;
  }
  return -1;
}

/**
 * Where the generated tail of a handoff begins (the `#` of its `## Code state` heading): the
 * heading with this handoff's own table when it is there, else the first plain heading (a
 * hand-edited handoff), else -1 (no heading: searched from the start). Everything before it is
 * the note (and brief), where a heading line or a marker line is never the generated one.
 */
function codeStateBoundary(md: string, state: CodeState | null): number {
  const generated = state && hasTable(state) ? generatedCodeStateAt(md, state) : -1;
  return generated >= 0 ? generated : codeStateHeadingAt(md);
}

/** The handoff as markdown: the note first, then the session brief (if any), then resume steps, then the patches. */
export function renderHandoff(input: { name: string; note: string; captured: CapturedState; brief?: SessionBrief }): string {
  const { state, commitsPatch, workPatch } = input.captured;
  const note = escapeNote(input.note.replace(/\r\n?/g, '\n').trim()); // a note file from Windows: the handoff stays LF
  const header = JSON.stringify(state).replace(/--/g, '-\\u002d');
  const placeholder = input.brief ? '_No note was written for this handoff; the session brief below has the context._' : '_No note was written for this handoff._';
  const lines: string[] = [`<!-- ${MARK} ${header} -->`, '', note || placeholder, ''];
  if (input.brief) lines.push(renderBriefSection(input.brief));
  lines.push(...codeStateLines(state));
  lines.push('', '## Resume', '');
  lines.push(`With Baton, from a clean checkout of the same repository: \`baton resume ${input.name}\`.`, '');
  lines.push('By hand: save the two patch blocks below as `commits.patch` and `work.patch`, then:', '');
  const cmds = [`git fetch origin`, `git switch -c resume/${state.branch.replace(/[^\w./-]/g, '-')} ${state.base}`];
  if (commitsPatch) cmds.push('git am --keep-cr commits.patch');
  if (workPatch) cmds.push('git apply --binary work.patch');
  lines.push('```sh', ...cmds, '```', '');
  if (commitsPatch) {
    const f = fence(commitsPatch);
    lines.push('## Commits', '', '<!-- baton:commits -->', `${f}diff`, commitsPatch.replace(/\n$/, ''), f, '');
  }
  if (workPatch) {
    const f = fence(workPatch);
    lines.push('## Uncommitted changes', '', '<!-- baton:work -->', `${f}diff`, workPatch.replace(/\n$/, ''), f, '');
  }
  return lines.join('\n');
}

/**
 * The patch in the fenced block after `<!-- marker -->`, with the block's own line endings undone.
 *
 * A handoff as `renderHandoff` wrote it has LF line breaks, and a patch line for a file with CRLF
 * line endings keeps its `\r` before the `\n` as part of the file's bytes. A handoff saved again
 * with CRLF line endings (a Windows editor, git's `core.autocrlf`) ends its lines, the opening
 * fence line included, with `\r\n`, and a patch line that was `+line one\r\n` is then
 * `+line one\r\r\n`: such a block gets one `\r` taken back from each line ending, so every `\r`
 * that is content stays. A block whose opening fence line ends with LF was not converted, so its
 * bytes are kept as they are. The block decides for itself rather than the header line, so a
 * handoff whose lines mix the two endings keeps its patches either way round: a CRLF-saved header
 * over an LF body no longer loses the `\r`s of the patch, and a CRLF body under an LF header no
 * longer loses its patch, and the note reads the same in every case.
 *
 * The note is free text and a commit message travels verbatim in the commits patch (format-patch
 * leaves its lines at column 0), so either may hold the marker line itself — alone, or followed by
 * an example fenced block. Every line-start marker followed by a fenced block is a candidate, and
 * the one renderHandoff wrote is chosen by where it sits: the work block is last (only whitespace
 * after its closing fence), and the commits block ends at the end of the file or right before the
 * `## Uncommitted changes` heading. A marker line with no fence after it is skipped. When nothing
 * is placed as renderHandoff places it (a hand-edited file), the last candidate wins; the work
 * block is then looked for only after the commits block, so a note's example is not taken for it.
 *
 * Both blocks lie in the generated tail after the `## Code state` heading; everything before it is
 * the note (and brief), where a marker line is never a patch block (`handoffNote` cuts the note at
 * the same heading). `parseHandoff` starts the search there, so a handoff that carries no block
 * of its own does not take an example from its note — even one followed by `## Commits` or
 * `## Uncommitted changes` headings, which the placement rules above would otherwise accept. The
 * generated heading is told apart from a `## Code state` line in the note by the table under it
 * (`codeStateBoundary`), and `renderHandoff` escapes a note's own heading line as well.
 */
function block(md: string, marker: string, from = 0): { patch: string; end: number } | null {
  const tag = `<!-- ${marker} -->`;
  const candidates: { end: number; patch: string }[] = [];
  for (let at = md.indexOf(tag, from); at >= 0; at = md.indexOf(tag, at + 1)) {
    if (at > 0 && md[at - 1] !== '\n') continue;
    let line = at + tag.length;
    if (md[line] === '\r') line++;
    if (md[line] !== '\n') continue;
    line++;
    const open = /^(`{3,})diff(\r?\n)/.exec(md.slice(line));
    if (!open) continue;
    const fence = open[1]!;
    const crlfBlock = open[2] === '\r\n';
    const bodyStart = line + open[0].length;
    // The closing fence is a line of its own holding the opening fence's backticks.
    let close = -1;
    let end = md.length;
    for (let p = bodyStart; p <= md.length; ) {
      const nl = md.indexOf('\n', p);
      const text = md.slice(p, nl < 0 ? md.length : nl);
      if (text === fence || text === `${fence}\r`) {
        close = p;
        end = nl < 0 ? md.length : nl + 1;
        break;
      }
      if (nl < 0) break;
      p = nl + 1;
    }
    if (close < 0) continue;
    const raw = md.slice(bodyStart, close);
    const patch = crlfBlock ? raw.replace(/\r\n/g, '\n') : raw;
    candidates.push({ end, patch: patch.endsWith('\n') ? patch : `${patch}\n` });
  }
  if (candidates.length === 0) return null;
  const rest = (i: number): string => md.slice(i).replace(/^\s+/, '');
  const placed = candidates.filter((c) => {
    const r = rest(c.end);
    return marker === 'baton:work' ? r === '' : r === '' || /^## Uncommitted changes(?:\r?\n|$)/.test(r);
  });
  return placed[placed.length - 1] ?? candidates[candidates.length - 1]!;
}

/**
 * The sender's note in a handoff written by `renderHandoff` (without the brief and the code state).
 * A handoff saved with CRLF line endings (a Windows editor) and a UTF-8 BOM reads the same as one
 * with LF, and so does one whose lines mix the two endings: a note is LF text as `renderHandoff`
 * writes it (it strips any CR from the note it is given). The note ends at the generated
 * `## Code state` section (the heading with this handoff's own table, not a heading line the note
 * itself holds), or at the session brief when there is one; a heading line the note holds is
 * written escaped (`\## Code state`) and read unescaped.
 */
export function handoffNote(md: string): string {
  md = stripBom(md).replace(/\r\n?/g, '\n');
  const body = md.replace(/^<!--.*?-->\n*/, '');
  const ends = ['\n<!-- baton-session:'].map((m) => body.indexOf(m)).filter((i) => i >= 0);
  const tail = codeStateBoundary(body, headerState(md));
  if (tail >= 0) ends.push(tail);
  const note = (ends.length ? body.slice(0, Math.min(...ends)) : body).trim();
  return note.startsWith('_No note was written for this handoff') ? '' : unescapeNote(note);
}

/**
 * Read a handoff written by `renderHandoff`; null if the text is not one. A UTF-8 BOM is ignored,
 * and a handoff saved with CRLF line endings (whole or mixed with LF) reads the same as one with
 * LF (see {@link block}).
 */
export function parseHandoff(md: string): CapturedState | null {
  md = stripBom(md);
  const state = headerState(md);
  if (!state) return null;
  // The patch blocks come after the `## Code state` heading; before it is the note (and brief),
  // where a marker line is an example, never a block. A hand-edited handoff without the heading
  // is searched from the start, as before.
  const from = Math.max(0, codeStateBoundary(md, state));
  const commits = block(md, 'baton:commits', from);
  const work = block(md, 'baton:work', commits?.end ?? from);
  return { state, commitsPatch: commits?.patch ?? '', workPatch: work?.patch ?? '' };
}

export interface ResumeResult {
  branch: string;
  /** Commits applied on top of the base. */
  commits: number;
  /** Set when this checkout had no git identity and the rebuilt commits used the fallback committer. */
  committer?: string;
  /** Files written from the work patch. */
  files: number;
  /** The rebuilt working tree hashes to the same tree as the sender's. */
  matches: boolean;
  tree: string;
  warnings: string[];
  /**
   * The checkout already held the sender's working tree (the same folder on one machine, or a copy
   * already up to date): nothing was rebuilt, no branch was made, `branch` is the current one.
   */
  in_place?: boolean;
}

export interface ResumeOptions {
  /**
   * Committer for the rebuilt commits when this checkout has no git identity (no user.name /
   * user.email and none git can guess). Without it, such a checkout is refused before anything
   * is touched, with the commands that set one.
   */
  fallbackCommitter?: { name: string; email: string };
}

/**
 * The committer `baton resume` uses on a machine with no git identity: the Baton identity that
 * resumes, at a reserved domain that can never receive mail, e.g.
 * `bob/codex@bob-linux via Baton <bob@baton.invalid>`. The authors stay the sender's.
 */
export function fallbackCommitter(who: { user: string; agent: string; machine: string }): { name: string; email: string } {
  const label = `${who.user}/${who.agent}@${who.machine}`.replace(/[<>\s]+/g, ' ').trim();
  const local = who.user.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 64);
  return { name: `${label} via Baton`, email: `${local || 'baton'}@baton.invalid` };
}

/**
 * The coding agent this command runs inside, from what it sets for the commands it runs: Claude
 * Code sets `CLAUDECODE=1`; Codex sets `CODEX_THREAD_ID` (and `CODEX_SANDBOX`,
 * `CODEX_SANDBOX_NETWORK_DISABLED` when it runs a command in its sandbox); Gemini CLI sets
 * `GEMINI_CLI=1` (its shell tool's documentation); OpenCode sets `OPENCODE=1` for the commands it
 * runs (1.x `packages/opencode/src/index.ts`, 2.x `packages/core/src/tool/plugin/shell.ts`);
 * Copilot CLI sets `COPILOT_CLI=1` in its shells' environment (`@github/copilot@1.0.62` `app.js`); Kilo Code 7
 * sets `KILO=1` (and `OPENCODE=1`, as the OpenCode it forks does); Roo Code sets `ROO_ACTIVE=true` in its terminals;
 * Qwen Code sets `QWEN_CODE=1` for the commands its shell tool runs (v0.30.9 `services/shellExecutionService.ts`); Crush
 * sets `CRUSH=1`, `AGENT=crush` and `AI_AGENT=crush` in every shell it starts (v1.1.0 `internal/shell/shell.go`).
 * Kimi CLI sets nothing of its own in its shells' environment (1.52.0 `utils/subprocess_env.py`): `baton resume
 * --agent kimi` names it. Codewhale sets `CODEWHALE_AGENT_PROJECT` (the workspace) in every shell its shell tool starts, and
 * `CODEWHALE_AGENT_POSTURE`, `CODEWHALE_AGENT_THREAD_ID`, `CODEWHALE_AGENT_TURN_ID`, `CODEWHALE_AGENT_TOOL_CALL_ID`
 * with it (v0.10.5 `tools/shell.rs` `insert_agent_mark_env`). Freehand sets `FREEHAND_SESSION` (the session folder) for the
 * commands its bash tool runs (commit e8dfbed `runtime/agent.py` `tool_bash`): that names it. Deep Code CLI sets nothing of
 * its own either (v0.7.2 `common/shell-utils.ts` `buildShellEnv`: only `SHELL` and `GIT_EDITOR`): `baton resume --agent
 * deepcode` names it. Forge sets nothing of its own in its shells either
 * (v2.14.0 `crates/forge_infra/src/executor.rs` adds only colour variables): `baton resume --agent forge` names it. OpenHands sets nothing of its own in its shells either (SDK
 * 1.73.1 `terminal/env.py`): `baton resume --agent openhands` names it.
 * Mistral Vibe sets nothing that tells it ran a shell either (v3.2.7 `_shell_tools.py`
 * `_shell_env`): `baton resume --agent vibe` names it.
 * Open Interpreter sets `CODEX_THREAD_ID` in its shells as Codex does (`codex-rs/protocol/src/
 * shell_environment.rs`, tag `rust-v0.0.71`), so there it reads as codex; `baton resume --agent open-interpreter` names it.
 * Amazon Q Developer CLI sets only AWS_EXECUTION_ENV for the commands its shell tool runs
 * (v1.19.7 `cli/chat/tools/mod.rs` `env_vars_with_user_agent`): `baton resume --agent amazon-q` names it.
 * MiMo Code sets `MIMOCODE=1` (and `AGENT=1`) in its own process (v0.1.18 `packages/cli/src/index.ts`), and its bash
 * tool's children inherit it.
 * pi sets `PI_CODING_AGENT=true` (and `AI_AGENT=pi`) for its whole process and every command it
 * runs (v1.11.0 `cli/setup.ts`, `rpc-entry.ts`, `docs/environment-variables.md`); `PI_CODING_AGENT` is pi's own.
 * jcode sets `JCODE_SESSION_ID` in every command its bash tool runs (v1.11.7 `crates/jcode-app-core/src/tool/bash.rs`,
 * foreground and background); it is the session id, set by jcode for its own tools, so any value names jcode.
 * Janus runs the pi engine 1.6.1, which sets `PI_CODING_AGENT=true` and `AI_AGENT=pi` itself (same literals as pi), and
 * its `lib/main.mjs` sets `JANUS_ROOT` and `JANUS_CODING_AGENT_DIR` in its own process and every command it runs; those
 * two name Janus, not pi.
 * Reasonix sets `REASONIX_AGENT_CHILD=1` in every shell and tool subprocess its host starts (studio v2.61.0
 * `internal/base/secrets/redact.go` `AgentChildEnv`), so it names Reasonix and nothing else.
 * Qoder CLI puts `QODER_CLI=1` in the environment of every shell it starts (`beforeSanitization` in
 * `@qoder-ai/qodercli` 1.2.3) and of every MCP server it launches, so it names Qoder CLI and nothing else.
 * Qoder CLI CN, the Chinese build of the same CLI (`@qodercn-ai/qoderclicn` 1.2.3), puts `QODERCN_CLI=1` there
 * (`beforeSanitization`, `BRAND_CLI_IDENTIFICATION_ENV_VAR: "QODERCN_CLI"`), so it names Qoder CLI CN and nothing else.
 * Factory Droid CLI (1.40.0) sets no variable of its own in the shells its Execute tool starts (its environment list
 * names no per-shell marker; `FACTORY_PROJECT_DIR` is for hook scripts), so it is not named here: `baton resume
 * --agent droid` names it.
 * Devin CLI (3000.18.2) sets `DEVIN_PROJECT_DIR` for its hook scripts only and no variable of its own in the shells
 * its `exec` tool starts (its environment list names no per-shell marker), so it is not named here: `baton resume
 * --agent devin` names it.
 * Undefined when none (a person's terminal) or more than one (one runs inside another: no telling
 * which asked).
 */
export function callingAgent(env: NodeJS.ProcessEnv = process.env): 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'copilot' | 'roo' | 'kilo' | 'qwen' | 'crush' | 'codewhale' | 'freehand' | 'mimocode' | 'pi' | 'jcode' | 'janus' | 'reasonix' | 'qoder' | 'qodercn' | undefined {
  const found: ('claude-code' | 'codex' | 'gemini' | 'opencode' | 'copilot' | 'roo' | 'kilo' | 'qwen' | 'crush' | 'codewhale' | 'freehand' | 'mimocode' | 'pi' | 'jcode' | 'janus' | 'reasonix' | 'qoder' | 'qodercn')[] = [];
  if (env.CLAUDECODE === '1') found.push('claude-code');
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED) found.push('codex');
  if (env.GEMINI_CLI === '1') found.push('gemini');
  // Kilo 7 is a fork of OpenCode and sets both OPENCODE=1 and KILO=1 (v7.10.0 `src/index.ts`, `kilocode/cli/setup.ts`): both mean Kilo.
  if (env.KILO === '1') found.push('kilo');
  else if (env.OPENCODE === '1') found.push('opencode');
  if (env.COPILOT_CLI === '1') found.push('copilot');
  // Roo Code puts ROO_ACTIVE=true in its terminals' environment (v3.54.0 `integrations/terminal/Terminal.ts`).
  if (env.ROO_ACTIVE === 'true') found.push('roo');
  if (env.QWEN_CODE === '1') found.push('qwen');
  if (env.CRUSH === '1' && env.AGENT === 'crush') found.push('crush');
  if (env.CODEWHALE_AGENT_PROJECT || env.CODEWHALE_AGENT_THREAD_ID) found.push('codewhale');
  if (env.FREEHAND_SESSION) found.push('freehand');
  if (env.MIMOCODE === '1') found.push('mimocode');
  // Janus's engine is pi and sets pi's markers too; Janus's own process markers tell them apart.
  if (env.JANUS_ROOT || env.JANUS_CODING_AGENT_DIR) found.push('janus');
  else if (env.PI_CODING_AGENT === 'true') found.push('pi');
  if (env.JCODE_SESSION_ID) found.push('jcode');
  if (env.REASONIX_AGENT_CHILD === '1') found.push('reasonix');
  if (env.QODER_CLI === '1') found.push('qoder');
  if (env.QODERCN_CLI === '1') found.push('qodercn');
  return found.length === 1 ? found[0] : undefined;
}

/**
 * For a person who ran `baton resume` in a terminal: how the brief reaches the agent. Nothing when
 * the agent itself ran the command ({@link callingAgent}): it has just read the brief.
 */
export function briefNextStep(format: BriefFormat, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (format === 'cursor') {
    return `Next: open this folder in Cursor (or run cursor-agent in it) and start a new Agent chat: Cursor applies ${CURSOR_RULE} to every chat. Delete that file once the work is picked up.`;
  }
  if (format === 'gemini') {
    if (callingAgent(env) === 'gemini') return 'The brief is in Gemini CLI\'s context files now: run /memory reload to load it into this session.';
    return 'Next: start Gemini CLI in this folder: it loads the brief with its context files (/memory show lists them). Delete the file once the work is picked up.';
  }
  if (format === 'qwen') {
    // Qwen Code reads its context files when a session starts (v0.30.9 `memoryDiscovery.ts`); it has no command to read them again.
    if (callingAgent(env) === 'qwen') return `The brief is in Qwen Code's context files now (${QWEN_LOCAL}, or the file named above): they are read when a session starts, so read the file now, or start a new session in this folder.`;
    return `Next: start Qwen Code (qwen) in this folder, in a folder you trust (Qwen Code reads no project context in an untrusted one): when the line above says ${QWEN_LOCAL}, a session started now has the brief with its context files. Otherwise tell Qwen Code "read ${QWEN_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'crush') {
    // Crush reads its context files when it starts (v1.1.0 `internal/agent/prompt/prompt.go`, built with the agent); a running Crush does not read them again.
    if (callingAgent(env) === 'crush') return `The brief is in Crush's context files now (${CRUSH_LOCAL}, or the file named above): Crush reads them when it starts, so read the file now, or start Crush again in this folder.`;
    return `Next: start Crush (crush) at the top of this repository (it reads context files only from the folder it starts in): when the line above says ${CRUSH_LOCAL}, Crush has the brief with its context files. Otherwise tell Crush "read ${CRUSH_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'kimi') {
    // Kimi CLI reads its AGENTS.md files into the system prompt when a session starts; one resumed (--continue,
    // --session) keeps the system prompt it began with (1.52.0 `app.py`), and Kimi CLI sets nothing that tells it ran this.
    return `Next: start a new Kimi CLI session (kimi) in this repository (a session resumed with --continue or --session keeps the system prompt it began with): when the line above says ${KIMI_CONTEXT}, the new session has the brief with its AGENTS.md files. Otherwise tell Kimi CLI "read ${KIMI_FALLBACK}" in your first message. Inside a Kimi CLI session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'jcode') {
    // jcode builds its system prompt with <working dir>/.jcode/prompt-overlay.md and AGENTS.md when a session starts
    // (v1.11.7 prompt.rs load_prompt_overlay_files_from_dir); a running session keeps the prompt it began with.
    if (callingAgent(env) === 'jcode') return `The brief is in jcode's project prompt overlay now (${JCODE_CONTEXT}, or the file named above): jcode reads it when a session starts, so read the file now or start a new session at the top of this repository.`;
    return `Next: start a new jcode session (jcode) at the top of this repository (jcode reads ${JCODE_CONTEXT} and AGENTS.md of its working folder into its system prompt when a session starts): when the line above says ${JCODE_CONTEXT}, the new session has the brief. Otherwise tell jcode "read ${JCODE_FALLBACK}" in your first message. Inside a jcode session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'pi') {
    // pi reads .pi/APPEND_SYSTEM.md into its system prompt when a session starts in a trusted project (v1.11.0 `resource-loader.ts`); /reload reads it again.
    if (callingAgent(env) === 'pi') return `The brief is in pi's system prompt file now (${PI_APPEND}, or the file named above): run /reload to load it into this session, or read the file now.`;
    return `Next: start pi at the top of this repository and trust the project when pi asks (pi reads ${PI_APPEND} only in a trusted project): when the line above says ${PI_APPEND}, the session has the brief appended to its system prompt. Otherwise tell pi "read ${PI_FALLBACK}" in your first message, or run pi --append-system-prompt ${PI_FALLBACK}. Delete the file once the work is picked up.`;
  }
  if (format === 'janus') {
    // Janus runs the pi engine with config folder .janus (v0.3.2 `lib/engine.mjs`; pi 1.6.1 `resource-loader.ts` `discoverAppendSystemPromptFile`): it reads .janus/APPEND_SYSTEM.md when a session starts in a trusted project; /reload reads it again.
    if (callingAgent(env) === 'janus') return `The brief is in Janus's system prompt file now (${JANUS_APPEND}, or the file named above): run /reload to load it into this session, or read the file now.`;
    return `Next: start janus at the top of this repository and trust the project when Janus asks (Janus reads ${JANUS_APPEND} only in a trusted project): when the line above says ${JANUS_APPEND}, the session has the brief appended to its system prompt. Otherwise tell Janus "read ${JANUS_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'reasonix') {
    // Reasonix loads the workspace's instruction documents (REASONIX.md, AGENTS.md, CLAUDE.md and their .local
    // variants) when a session starts (studio v2.61.0 `internal/state/instruction/resolver.go`); a running session
    // keeps the context it began with.
    if (callingAgent(env) === 'reasonix') return `The brief is in Reasonix's project instructions now (${REASONIX_CONTEXT}, or the file named above): Reasonix reads it when a session starts, so read the file now or start a new session in this folder.`;
    return `Next: start a new Reasonix session (reasonix) at the top of this repository (Reasonix loads ${REASONIX_CONTEXT} with AGENTS.md and CLAUDE.md when a session starts): when the line above says ${REASONIX_CONTEXT}, the session has the brief. Otherwise tell Reasonix "read ${REASONIX_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'qoder') {
    // Qoder CLI loads the project's rules (.qoder/rules/**/*.md) and AGENTS.md when a session starts, in a trusted
    // workspace (@qoder-ai/qodercli 1.2.3, docs.qoder.com/cli/memory); a running session keeps the context it began with.
    if (callingAgent(env) === 'qoder') return `The brief is in Qoder CLI's project rules now (${QODER_RULES}, or the file named above): Qoder CLI reads .qoder/rules when a session starts, so read the file now or start a new session in this folder.`;
    return `Next: start a new Qoder CLI session (qoder) at the top of this repository and trust the folder when it asks (Qoder CLI reads .qoder/rules and AGENTS.md only in a trusted workspace): when the line above says ${QODER_RULES}, the session has the brief. Otherwise tell Qoder CLI "read ${QODER_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'qodercn') {
    // Qoder CLI CN (the Chinese build, @qodercn-ai/qoderclicn 1.2.3) loads the same project rules (.qoder/rules/**/*.md)
    // and AGENTS.md when a session starts, in a trusted workspace; its home is ~/.qoder-cn. A running session keeps
    // the context it began with.
    if (callingAgent(env) === 'qodercn') return `The brief is in Qoder CLI CN's project rules now (${QODERCN_RULES}, or the file named above): Qoder CLI CN reads .qoder/rules when a session starts, so read the file now or start a new session in this folder.`;
    return `Next: start a new Qoder CLI CN session (qoderclicn) at the top of this repository and trust the folder when it asks (Qoder CLI CN reads .qoder/rules and AGENTS.md only in a trusted workspace): when the line above says ${QODERCN_RULES}, the session has the brief. Otherwise tell Qoder CLI CN "read ${QODERCN_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'droid') {
    // Factory Droid CLI reads AGENTS.md and the .factory/ context folder's AGENTS.md into its coding guidelines when a
    // session starts at the top of the repository, in a trusted folder (docs.factory.com, AGENTS.md guide); a running
    // session keeps the guidelines it began with. It sets no variable that tells it ran this.
    return `Next: start a new Factory Droid CLI session (droid) at the top of this repository and trust the folder when it asks (Factory Droid CLI reads .factory/AGENTS.md with AGENTS.md only in a trusted folder; add it to trustedFolders in ~/.factory/settings.json, or accept the trust prompt): when the line above says ${DROID_CONTEXT}, the session has the brief. Otherwise tell Factory Droid CLI "read ${DROID_FALLBACK}" in your first message. Inside a session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'devin') {
    // Devin CLI loads the project's AGENTS.md and the rules under .devin/rules/*.md (frontmatter trigger: always_on) when
    // a session starts (docs.devin.ai/cli, Rules & AGENTS.md); a running session keeps the context it began with.
    return `Next: start a new Devin CLI session (devin) at the top of this repository (Devin CLI loads ${DEVIN_RULES} with AGENTS.md and .devin/rules when a session starts): when the line above says ${DEVIN_RULES}, the session has the brief. Otherwise tell Devin CLI "read ${DEVIN_FALLBACK}" in your first message. Inside a Devin CLI session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'codebuff') {
    // Codebuff reads the root AGENTS.md (or CLAUDE.md) into the system prompt when a chat starts; a chat resumed from
    // its saved run state keeps the knowledge files it began with (sdk/run.ts), and Codebuff sets nothing that tells
    // it ran this in its shells.
    return `Next: start a new Codebuff chat (freebuff) in this repository (a chat resumed from its saved state keeps the system prompt it began with): when the line above says ${CODEBUFF_CONTEXT}, the new chat has the brief with its AGENTS.md (or CLAUDE.md) file. Otherwise tell Codebuff "read ${CODEBUFF_FALLBACK}" in your first message. Inside a Codebuff chat already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'codewhale') {
    // Codewhale loads project rules from `.codewhale/rules/*.md` of the workspace (the folder it starts in), with the
    // workspace's AGENTS.md / instructions; the prompt is built from that context when a session starts.
    if (callingAgent(env) === 'codewhale') return `The brief is in Codewhale's project rules now (${CODEWHALE_RULES}, or the file named above): Codewhale reads .codewhale/rules when it builds a session's context, so read the file now or start a new session in this folder.`;
    return `Next: start a new Codewhale session (codewhale) at the top of this repository (Codewhale reads .codewhale/rules/*.md of the folder it starts in, with its AGENTS.md and instructions): when the line above says ${CODEWHALE_RULES}, the session has the brief. Otherwise tell Codewhale "read ${CODEWHALE_FALLBACK}" in your first message. Inside a Codewhale session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'freehand') {
    // Freehand reads project AGENTS.md files into the first message of a new session, only in a folder the person trusted;
    // one resumed with -c or --resume keeps the first message it began with (e8dfbed `session.py` `context_block`, `control.py` `fresh`).
    if (callingAgent(env) === 'freehand') return `The brief is in Freehand's context files now (${FREEHAND_CONTEXT}, or the file named above): Freehand reads them into the first message of a new session, so read the file now, or start a new session in this folder.`;
    return `Next: start a new Freehand session (freehand) in this repository, in a folder you trust (Freehand loads project AGENTS.md files only there; a session resumed with -c or --resume keeps the first message it began with): when the line above says ${FREEHAND_CONTEXT}, the new session has the brief with its AGENTS.md files. Otherwise tell Freehand "read ${FREEHAND_FALLBACK}" in your first message. Inside a Freehand session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'omp') {
    return `Next: start an oh-my-pi session (omp) at the top of this repository: when the line above says ${OMP_CONTEXT}, the new session reads the brief with its project context files. Otherwise tell oh-my-pi "read ${OMP_FALLBACK}" in your first message. Inside an oh-my-pi session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'forge') {
    // Forge reads the AGENTS.md files once, when its custom-instructions service is first asked (v2.14.0 instructions.rs,
    // a OnceCell): a session already running keeps what it began with. Forge sets no variable that tells it ran this.
    return `Next: start a new Forge session (forge) in this repository (its AGENTS.md files are read once, when the session first asks for them, so start a new session): when the line above says ${FORGE_CONTEXT}, the new session has the brief with its AGENTS.md files. Otherwise tell Forge "read ${FORGE_FALLBACK}" in your first message. Inside a Forge session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'openhands') {
    // OpenHands loads project skills (and AGENTS.md) into the system prompt when a conversation starts: the CLI builds
    // its agent context at setup (1.16.0 `stores/agent_store.py` `_build_agent_context`), Agent Canvas's conversation
    // on its first message (SDK 1.73.1 `LocalConversation._ensure_plugins_loaded`); it sets nothing that tells it ran this.
    return `Next: start a new OpenHands conversation (openhands, or a new conversation in Agent Canvas) in this repository: when the line above says ${OPENHANDS_SKILL}, the conversation loads the brief with its project skills and AGENTS.md files. Otherwise tell OpenHands "read ${OPENHANDS_FALLBACK}" in your first message. Inside a conversation already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'vibe') {
    // Mistral Vibe reads AGENTS.md files into the system prompt when a session starts, in a folder the person trusts
    // (v3.2.7 `_harness_manager.py` `load_project_docs`); it sets nothing that tells it ran this.
    return `Next: start a new Mistral Vibe session (vibe) in this repository, in a folder you trust (Vibe reads its AGENTS.md files into the system prompt when a session starts): when the line above says ${VIBE_CONTEXT}, the new session has the brief with its AGENTS.md files. Otherwise tell Mistral Vibe "read ${VIBE_FALLBACK}" in your first message. Inside a Mistral Vibe session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'amazon-q') {
    // Amazon Q builds its context files (the rules under .amazonq/rules, AGENTS.md, AmazonQ.md) when a session starts
    // (ConversationState::new, ContextManager::from_agent); a running session does not read them again.
    return `Next: start a new Amazon Q Developer CLI session (q chat) at the top of this repository (it loads the rules in .amazonq/rules when a session starts; a running session does not read them again): when the line above says ${AMAZONQ_RULES}, the new session has the brief with its rules. Inside a session already running, tell Amazon Q "read ${AMAZONQ_RULES}". Delete the file once the work is picked up.`;
  }
  if (format === 'deepcode') {
    // Deep Code CLI reads `.deepcode/AGENTS.md` (else AGENTS.md) into the system prompt when a session is created
    // (v0.7.2 `initializeSession`), from the folder it starts in; a session resumed with --resume or --last keeps the
    // system prompt it began with, and Deep Code CLI sets nothing that tells it ran this.
    return `Next: start a new Deep Code CLI session (deepcode) at the top of this repository (a session resumed with --resume or --last keeps the system prompt it began with): when the line above says ${DEEPCODE_CONTEXT}, the new session has the brief as its project instructions (read instead of the repository's AGENTS.md). Otherwise tell Deep Code CLI "read ${DEEPCODE_FALLBACK}" in your first message. Inside a Deep Code CLI session already running, tell it to read the file named above. Delete the file once the work is picked up.`;
  }
  if (format === 'opencode') {
    if (callingAgent(env) === 'opencode') return 'The brief is in OpenCode\'s instructions now: AGENTS.md is read again with your next message; a file named in opencode.json is read once OpenCode starts again.';
    return 'Next: start OpenCode in this folder: it reads the brief with its instructions (AGENTS.md, and the files opencode.json names). Delete the file once the work is picked up.';
  }
  if (format === 'mimocode') {
    // MiMo Code freezes a session's system prompt at its first turn (session/prefix-snapshot.ts) and rebuilds it after
    // compaction: the brief is read when a new session starts; a session already running keeps what it began with.
    if (callingAgent(env) === 'mimocode') return `The brief is in MiMo Code's instructions now (AGENTS.md, or the file named above): a session keeps the system prompt it started with, so read the file now or start a new session in this folder.`;
    return `Next: start MiMo Code (mimo) in this folder: it reads the brief with its instructions (AGENTS.md and the files mimocode.json names) when a session starts. Otherwise tell MiMo Code "read ${HANDOFF_FILE}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'vscode') {
    // VS Code collects the instruction files for each request (chatServiceImpl.ts, 1.151.1): a chat already open reads the file with its next message.
    return `Next: open this folder in VS Code and use Copilot Chat (agent mode): it reads the brief with its custom instructions (${COPILOT_INSTRUCTIONS}, applyTo "**") with every request, also in a chat already open; Chat: Open Customizations lists the file. Delete ${COPILOT_INSTRUCTIONS} once the work is picked up.`;
  }
  if (format === 'copilot') {
    // GitHub's documentation: instruction files changed during a session are read when it is resumed or a new one starts.
    if (callingAgent(env) === 'copilot') return `The brief is in Copilot CLI's custom instructions now (${COPILOT_INSTRUCTIONS}): it is read when a session starts, so run /new (or exit and copilot --continue), or read the file now.`;
    return `Next: start Copilot CLI (copilot) in this folder: it reads the brief with its custom instructions (/instructions lists them). Delete ${COPILOT_INSTRUCTIONS} once the work is picked up.`;
  }
  if (format === 'roo') {
    // Roo Code builds its custom instructions again for every model request (v3.54.0 `Task.attemptApiRequest`).
    if (callingAgent(env) === 'roo') return `The brief is in Roo Code's rules now: they are read again with every request, so it applies from your next message. Delete the file once the work is picked up.`;
    return `Next: open this folder in Roo Code (VS Code): it reads the brief with its rules (the Rules tab of its Modes settings lists them), in a new task or from the next message of one already open. Delete the file once the work is picked up.`;
  }
  if (format === 'kilo') {
    // AGENTS.md is read again for every step (v7.10.0 `session/prompt.ts`); the `instructions` setting is read with the config, at start.
    if (callingAgent(env) === 'kilo') return `The brief is in Kilo Code's instructions now: AGENTS.md is read again with your next message; a file named in kilo.json is read once Kilo Code starts again.`;
    return `Next: open this folder in Kilo Code (the VS Code extension or its kilo CLI): it reads the brief with its instructions (AGENTS.md, and the files kilo.json names). Delete the file once the work is picked up.`;
  }
  if (format === 'goose') {
    // Goose puts its hints files in the system prompt when a session starts (v1.64.0 `agents/prompt_manager.rs` `with_hints`).
    return `Next: start Goose (goose session, or its desktop app) in this folder: when the line above says Goose reads the brief with its hints, a session started now has it (one already open may not re-read the files: start a new one). Otherwise tell Goose "read ${GOOSE_FALLBACK}" in your first message. Delete the file once the work is picked up.`;
  }
  if (format === 'continue') {
    // The extensions reload their config when a file is created under .continue/rules (core.ts `files/created`); cn reads the rules when it starts (src/systemMessage.ts).
    return `Next: open this folder in Continue (the VS Code or JetBrains extension, or run cn from here): it puts ${CONTINUE_RULES} in the system message of every chat, agent and edit request (the rules toolbar above the input lists it; an extension already open picks the file up by itself, a cn already running reads its rules when it starts). Delete the file once the work is picked up.`;
  }
  if (format === 'zed') {
    // Zed puts its project instructions file in every request's system prompt and reads it again when the file changes (v1.33.0 `agent.rs` `handle_project_event`).
    return `Next: open this folder in Zed and use its agent panel: when the line above says Zed reads ${ZED_RULES}, the brief is in every thread, also one already open (from its next message); otherwise open ${ZED_FALLBACK} in Zed, select all and run "agent: add selection to thread" (Zed's @ picker does not list git-ignored files), or paste the brief printed above. Delete the file once the work is picked up.`;
  }
  if (format === 'aider') {
    // Aider reads files only when told to; `baton resume` prints how (see `writeAiderHandoff`).
    return `Next: start Aider (aider) in this folder: it reads the brief when the line above says .aider.conf.yml loads it; otherwise, or in an Aider already running, type the /read command above. Delete ${AIDER_HANDOFF} (and the .aider.conf.yml Baton made) once the work is picked up.`;
  }
  if (format === 'cline') {
    // Cline builds its custom instructions again for every model request (v3.88.1 `attemptApiRequest`), and a new rule file is on by default.
    return `Next: open this folder in Cline (VS Code or its standalone build): it reads the brief with its rules (the Rules and Workflows panel lists them), in a new task or from the next message of one already open. Delete the file once the work is picked up.`;
  }
  if (callingAgent(env)) return undefined;
  const [agent, file] = format === 'claude-code' ? ['Claude Code', 'CLAUDE.md'] : format === 'open-interpreter' ? ['Open Interpreter (interpreter)', 'AGENTS.md'] : ['Codex', 'AGENTS.md'];
  return `Next: start ${agent} in this folder and give it the ${file} block below (paste it as your first message, or add it to ${file}); ${agent} running \`baton resume\` itself, or the baton_resume tool, gets it directly.`;
}

/**
 * Write `body` to `file`, a path inside the checkout `repo`, without ever writing through a symbolic
 * link: the target or any folder between the top of the checkout and it that is a link is refused,
 * so a repository prepared by someone else (`.cursor -> /tmp/x`, a dangling `AGENTS.md -> ~/.bashrc`,
 * `.baton -> ...`) cannot have `baton resume` write outside the repository. A folder that does not
 * exist yet is made once every folder above it is known not to be a link.
 */
async function writeInRepo(repo: string, file: string, body: string): Promise<void> {
  const rel = path.relative(repo, file);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`${file} is outside the repository; Baton does not write there. The brief is printed below instead.`);
  }
  const parts = rel.split(path.sep);
  let at = repo;
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]!);
    const info = await lstat(at).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (info === null) break; // nothing here yet: the rest is Baton's to make
    const shown = parts.slice(0, i + 1).join('/');
    if (info.isSymbolicLink()) throw new Error(`${shown} is a symbolic link; Baton does not write through a link out of the repository. The brief is printed below instead.`);
    if (i < parts.length - 1 && !info.isDirectory()) throw new Error(`${shown} is not a folder; Baton does not write there. The brief is printed below instead.`);
    if (i === parts.length - 1 && info.isDirectory()) throw new Error(`${shown} is a folder; Baton does not write there. The brief is printed below instead.`);
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
}

/**
 * Write the brief, in the Cursor format, where Cursor reads project rules ({@link CURSOR_RULE} at
 * the top of the checkout), and keep it out of git: the path goes into the repository's
 * `info/exclude` (shared by its worktrees), so the rule is never committed and never travels in a
 * later handoff's code state. A file of that name that git tracks is left alone (an error says so).
 */
export async function writeCursorRule(repoDir: string, text: string): Promise<{ file: string; excluded: boolean }> {
  const repo = await topOf(repoDir);
  if (await tracked(repo, CURSOR_RULE)) {
    throw new Error(`${CURSOR_RULE} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  }
  const file = path.join(repo, ...CURSOR_RULE.split('/'));
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, CURSOR_RULE, 'The handoff brief `baton resume` writes for Cursor (never committed)');
  return { file, excluded };
}

const topOf = async (dir: string): Promise<string> => (await maybe(dir, ['rev-parse', '--show-toplevel'])) || path.resolve(dir);
const tracked = async (repo: string, rel: string): Promise<boolean> => (await git(repo, ['ls-files', '--error-unmatch', '--', rel], { okCodes: [1, 128] })).code === 0;

/**
 * Keep a file Baton wrote out of git: its path (from the top of the checkout) goes into the
 * repository's `info/exclude`, shared by its worktrees, unless git already ignores it. True when
 * it is ignored now.
 */
async function excludeFromGit(repo: string, rel: string, why: string): Promise<boolean> {
  if ((await git(repo, ['check-ignore', '-q', '--no-index', '--', rel], { okCodes: [1, 128] })).code === 0) return true;
  const where = await maybe(repo, ['rev-parse', '--git-path', 'info/exclude']);
  if (!where) return false;
  const exclude = path.resolve(repo, where);
  const had = await readFile(exclude, 'utf8').catch(() => '');
  await mkdir(path.dirname(exclude), { recursive: true });
  await appendFile(exclude, `${had && !had.endsWith('\n') ? '\n' : ''}# ${why}\n/${rel}\n`);
  return true;
}

/** Gemini CLI's `context.fileName` from a settings file: the names, `null` when it sets none, `undefined` when the file cannot be read as JSON. */
async function contextNames(file: string): Promise<string[] | null | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const value = (JSON.parse(text) as { context?: { fileName?: unknown } })?.context?.fileName;
    if (typeof value === 'string' && value.trim()) return [value.trim()];
    if (Array.isArray(value)) {
      const names = value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
      return names.length ? names : null;
    }
    return null;
  } catch {
    return undefined; // comments or a typo: Baton does not touch it
  }
}

export interface GeminiContextResult {
  /** The file the brief is in. */
  file: string;
  /** How Gemini CLI finds it: as GEMINI.md, or through `context.fileName` in `.gemini/settings.json`. */
  via: 'GEMINI.md' | 'settings';
  /** Its path, and the settings file Baton made, are listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The workspace settings file Baton changed or made (`via: "settings"`). */
  settings?: string;
  /** When the setting could not be added: what the person does instead. */
  todo?: string;
}

/**
 * Write the brief, in the Gemini CLI format, where Gemini CLI reads project context, and keep it
 * out of git (`info/exclude`, as for Cursor). Gemini CLI's documentation: it loads its context
 * files (`GEMINI.md`, or the names the `context.fileName` setting gives) from the folder it starts
 * in up to the repository's top, with every prompt.
 *
 * - No GEMINI.md at the top (or one Baton wrote: its first line is {@link GEMINI_MARK}), and the
 *   settings name GEMINI.md (the default): the brief is GEMINI.md.
 * - Otherwise the repository's own GEMINI.md is left alone. The brief goes to
 *   {@link GEMINI_BRIEF}, and that name is added to `context.fileName` in the workspace settings
 *   (`.gemini/settings.json`, keeping the names already in effect there or in the user's
 *   settings), made if missing. Settings git tracks, or that are not plain JSON, are not changed:
 *   `todo` says what to add. Gemini CLI reads workspace settings only in a folder the person trusts.
 */
export async function writeGeminiContext(repoDir: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<GeminiContextResult> {
  const repo = await topOf(repoDir);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const settingsRel = '.gemini/settings.json';
  const settingsFile = path.join(repo, '.gemini', 'settings.json');
  const userSettings = path.join(env.GEMINI_CLI_HOME || env.HOME || os.homedir(), '.gemini', 'settings.json');
  const workspace = await contextNames(settingsFile);
  const user = await contextNames(userSettings);
  const inEffect = workspace || user || [GEMINI_CONTEXT];
  const own = path.join(repo, GEMINI_CONTEXT);
  const existing = await readFile(own, 'utf8').catch(() => undefined);
  const ours = existing === undefined || existing.startsWith(GEMINI_MARK);
  if (inEffect.includes(GEMINI_CONTEXT) && ours && !(await tracked(repo, GEMINI_CONTEXT))) {
    await writeInRepo(repo, own, body);
    const excluded = await excludeFromGit(repo, GEMINI_CONTEXT, 'The handoff brief `baton resume` writes for Gemini CLI (never committed)');
    return { file: own, via: 'GEMINI.md', excluded };
  }
  if (await tracked(repo, GEMINI_BRIEF)) {
    throw new Error(`This repository has its own ${GEMINI_CONTEXT} and tracks a ${GEMINI_BRIEF}; Baton overwrites neither. The brief is printed below instead.`);
  }
  const file = path.join(repo, GEMINI_BRIEF);
  await writeInRepo(repo, file, body);
  let excluded = await excludeFromGit(repo, GEMINI_BRIEF, 'The handoff brief `baton resume` writes for Gemini CLI (never committed)');
  if (inEffect.includes(GEMINI_BRIEF)) return { file, via: 'settings', excluded };
  const names = [...inEffect, GEMINI_BRIEF];
  const todo = `add "${GEMINI_BRIEF}" to "context.fileName" in ${settingsRel} (e.g. "context": { "fileName": ${JSON.stringify(names)} }), or paste the brief into your first message`;
  if (workspace === undefined || (await tracked(repo, settingsRel))) return { file, via: 'settings', excluded, todo };
  let settings: Record<string, unknown> = {};
  const made = workspace === null && !(await readFile(settingsFile, 'utf8').then(() => true, () => false));
  if (!made) settings = JSON.parse(await readFile(settingsFile, 'utf8')) as Record<string, unknown>;
  const context = settings.context && typeof settings.context === 'object' && !Array.isArray(settings.context) ? (settings.context as Record<string, unknown>) : {};
  settings.context = { ...context, fileName: names };
  await writeInRepo(repo, settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
  if (made) excluded = (await excludeFromGit(repo, settingsRel, 'Gemini CLI settings `baton resume` made to load its handoff brief (never committed)')) && excluded;
  return { file, via: 'settings', excluded, settings: settingsFile };
}

export interface OpenCodeInstructionsResult {
  /** The file the brief is in. */
  file: string;
  /** How OpenCode finds it: as AGENTS.md, or through the `instructions` setting in opencode.json. */
  via: 'AGENTS.md' | 'instructions';
  /** Its path, and a config file Baton made, are listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The repository's own instruction file the brief was written beside (AGENTS.md, CLAUDE.md or CONTEXT.md). */
  beside?: string;
  /** The OpenCode config file Baton changed or made (`via: "instructions"`). */
  config?: string;
  /** When the setting could not be added: what the person does instead. */
  todo?: string;
}

/** OpenCode's project config files, as Baton may change them: at the top, then in `.opencode/`. */
const OPENCODE_CONFIGS = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'];
/**
 * Kilo Code 7's (a fork of OpenCode; v7.10.0 `config/config.ts`, `kilocode/config/config.ts`): it merges every
 * `kilo.jsonc`, `kilo.json`, `opencode.jsonc` and `opencode.json` it finds from the folder it starts in up to the top
 * of the checkout, and those in `.kilo/` and `.opencode/`; the ones Baton makes or changes are `kilo.json` at the
 * top, then `.kilo/kilo.json`.
 */
const KILO_CONFIGS = ['kilo.json', 'kilo.jsonc', '.kilo/kilo.json', '.kilo/kilo.jsonc', 'opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'];
/**
 * MiMo Code's project config files (a fork of OpenCode; v0.1.18 `packages/cli/src/config/config.ts` `loadGlobal`,
 * `config/paths.ts` `files` / `directories`): it merges `mimocode.jsonc` and `mimocode.json` from the folder it starts
 * in up to the top of the checkout, and `mimocode.json` / `mimocode.jsonc` in each `.mimocode/` folder (those up from the
 * starting folder, the home one, `MIMOCODE_CONFIG_DIR`); `instructions` lists merge across all of them. The ones Baton
 * makes or changes are `mimocode.json` at the top, then `.mimocode/mimocode.json`.
 */
const MIMOCODE_CONFIGS = ['mimocode.json', 'mimocode.jsonc', '.mimocode/mimocode.json', '.mimocode/mimocode.jsonc'];

/**
 * Write the brief, in the OpenCode format, where OpenCode reads instructions, and keep it out of
 * git (`info/exclude`, as for Cursor and Gemini CLI). OpenCode's instruction loader (1.x
 * `packages/opencode/src/session/instruction.ts`; 2.x `packages/core/src/config/plugin/instruction.ts`
 * and `session/instructions.ts`, read at v1.1.65 and v2.6.6) reads, in each folder from the one it
 * starts in up to the top of the checkout, the first of AGENTS.md and CLAUDE.md (1.x also CONTEXT.md)
 * it finds, plus every file its `instructions` setting names.
 *
 * - The top of the checkout has no AGENTS.md (or one Baton wrote: its first line is
 *   {@link HANDOFF_MARK}) and no CLAUDE.md or CONTEXT.md: the brief is AGENTS.md.
 * - Otherwise the repository's own file is left alone, and is not displaced either (a new AGENTS.md
 *   would be read instead of its CLAUDE.md): the brief goes to {@link HANDOFF_FILE}, and that name is
 *   added to `instructions` in the top `opencode.json` (made if missing, with OpenCode's `$schema`
 *   so OpenCode does not write it back), else in `.opencode/opencode.json`. OpenCode merges these
 *   lists across its config files, so a new file beside the repository's `opencode.jsonc` adds to it.
 *   A config file git tracks, or that is not plain JSON (comments), is not changed: `todo` says
 *   what to add.
 *
 * Kilo Code 7 (`product: 'kilo'`, a fork of OpenCode; v7.10.0 `session/instruction.ts`, which reads AGENTS.md,
 * CLAUDE.md and CONTEXT.md the same way and re-reads them for every step) is written the same way, with
 * `kilo.json` (made with Kilo's `$schema`, else `.kilo/kilo.json`) where OpenCode has `opencode.json`.
 *
 * MiMo Code (`product: 'mimocode'`, Xiaomi's fork of OpenCode; v0.1.18 `session/instruction.ts`), likewise: AGENTS.md,
 * CLAUDE.md and CONTEXT.md stepped up from the starting folder, the first found winning, plus `instructions` in
 * `mimocode.json` / `.mimocode/mimocode.json` (schema `https://mimo.xiaomi.com/mimocode/config.json`). A `CLAUDE.md`
 * is read only when the top AGENTS.md is absent or sparse (under 500 characters), so it is treated as the others.
 */
export async function writeOpenCodeInstructions(repoDir: string, text: string, product: 'opencode' | 'kilo' | 'mimocode' = 'opencode'): Promise<OpenCodeInstructionsResult> {
  const kilo = product === 'kilo';
  const mimo = product === 'mimocode';
  const name = mimo ? 'MiMo Code' : kilo ? 'Kilo Code' : 'OpenCode';
  const known = mimo ? MIMOCODE_CONFIGS : kilo ? KILO_CONFIGS : OPENCODE_CONFIGS;
  const editable = mimo ? ['mimocode.json', '.mimocode/mimocode.json'] : kilo ? ['kilo.json', '.kilo/kilo.json'] : ['opencode.json', '.opencode/opencode.json'];
  const schema = mimo ? 'https://mimo.xiaomi.com/mimocode/config.json' : kilo ? 'https://app.kilo.ai/config.json' : 'https://opencode.ai/config.json';
  const repo = await topOf(repoDir);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = `The handoff brief \`baton resume\` writes for ${name} (never committed)`;
  const agents = path.join(repo, OPENCODE_CONTEXT);
  const existing = await readFile(agents, 'utf8').catch(() => undefined);
  const ours = existing === undefined || existing.startsWith(HANDOFF_MARK);
  const others: string[] = [];
  for (const name of ['CLAUDE.md', 'CONTEXT.md']) if (await readFile(path.join(repo, name)).then(() => true, () => false)) others.push(name);
  if (ours && others.length === 0 && !(await tracked(repo, OPENCODE_CONTEXT))) {
    await writeInRepo(repo, agents, body);
    return { file: agents, via: 'AGENTS.md', excluded: await excludeFromGit(repo, OPENCODE_CONTEXT, why) };
  }
  const beside = ours ? (others[0] ?? OPENCODE_CONTEXT) : OPENCODE_CONTEXT;
  if (await tracked(repo, HANDOFF_FILE)) {
    throw new Error(`This repository has its own ${beside} and tracks a ${HANDOFF_FILE}; Baton overwrites neither. The brief is printed below instead.`);
  }
  const file = path.join(repo, HANDOFF_FILE);
  await writeInRepo(repo, file, body);
  let excluded = await excludeFromGit(repo, HANDOFF_FILE, why);
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const read = async (rel: string): Promise<{ text?: string; json?: Record<string, unknown> }> => {
    const raw = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if (raw === undefined) return {};
    try {
      const v = JSON.parse(raw) as unknown;
      return { text: raw, ...(v && typeof v === 'object' && !Array.isArray(v) ? { json: v as Record<string, unknown> } : {}) };
    } catch {
      return { text: raw }; // comments or trailing commas: Baton does not touch it
    }
  };
  for (const rel of known) {
    if (names((await read(rel)).json?.instructions).includes(HANDOFF_FILE)) return { file, via: 'instructions', excluded, beside };
  }
  for (const rel of editable) {
    if (await tracked(repo, rel)) continue;
    const target = path.join(repo, ...rel.split('/'));
    const now = await read(rel);
    if (now.text !== undefined && !now.json) continue;
    const config = now.json ?? { $schema: schema };
    config.instructions = [...names(config.instructions), HANDOFF_FILE];
    await writeInRepo(repo, target, `${JSON.stringify(config, null, 2)}\n`);
    if (now.text === undefined) excluded = (await excludeFromGit(repo, rel, `${name} config \`baton resume\` made to load its handoff brief (never committed)`)) && excluded;
    return { file, via: 'instructions', excluded, beside, config: target };
  }
  const todo = `add "${HANDOFF_FILE}" to "instructions" in ${mimo ? 'mimocode.json' : kilo ? 'kilo.json' : 'opencode.json'} (e.g. "instructions": ["${HANDOFF_FILE}"]), or paste the brief into your first message`;
  return { file, via: 'instructions', excluded, beside, todo };
}

export interface CopilotInstructionsResult {
  /** The file the brief is in ({@link COPILOT_INSTRUCTIONS}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The repository's own instruction files the brief sits beside (Copilot CLI reads them all). */
  beside: string[];
}

/** The instruction files Copilot CLI (and Copilot Chat in VS Code, bar GEMINI.md) reads at the top of a checkout, as the documentation of each lists them. */
const COPILOT_OWN = ['.github/copilot-instructions.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md'];

/**
 * Write the brief, in the Copilot CLI format, where Copilot CLI reads custom instructions
 * ({@link COPILOT_INSTRUCTIONS}, frontmatter `applyTo: "**"`), and keep it out of git (`info/exclude`,
 * as for Cursor, Gemini CLI and OpenCode). Copilot CLI combines every instruction file it finds, and
 * every release reads each `.github/instructions/*.instructions.md` beside the others, so a
 * repository's own `.github/copilot-instructions.md`, AGENTS.md, CLAUDE.md, GEMINI.md and its other
 * `.instructions.md` files are neither changed nor displaced. A file of that name that git tracks,
 * or one Baton did not write (no {@link HANDOFF_MARK} in its first lines), is left alone (an error says so).
 */
export async function writeCopilotInstructions(repoDir: string, text: string): Promise<CopilotInstructionsResult> {
  const repo = await topOf(repoDir);
  const file = path.join(repo, ...COPILOT_INSTRUCTIONS.split('/'));
  if (await tracked(repo, COPILOT_INSTRUCTIONS)) {
    throw new Error(`${COPILOT_INSTRUCTIONS} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  }
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !carriesMark(existing, HANDOFF_MARK)) {
    throw new Error(`${COPILOT_INSTRUCTIONS} is already here and Baton did not write it; Baton does not overwrite it. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, COPILOT_INSTRUCTIONS, 'The handoff brief `baton resume` writes for Copilot CLI (never committed)');
  const beside: string[] = [];
  for (const rel of COPILOT_OWN) {
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode, GEMINI.md) is not the repository's own.
    const own = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if (own !== undefined && !own.startsWith(HANDOFF_MARK)) beside.push(rel);
  }
  return { file, excluded, beside };
}

export interface ClineRulesResult {
  /** The file the brief is in ({@link CLINE_RULES}, or {@link CLINE_RULES_FALLBACK} when `.clinerules` is a file). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The repository has a `.clinerules` file, which cannot also be a folder: the brief is in the fallback. */
  fallback: boolean;
  /** The repository's own rule files the brief sits beside (Cline reads them all). */
  beside: string[];
}

/** The rules Cline reads at the top of a checkout, besides `.clinerules/` (see {@link CLINE_RULES}). */
const CLINE_OWN = ['.clinerules', '.cursorrules', '.windsurfrules', 'AGENTS.md'];

/**
 * Write the brief, in the Cline format, where Cline reads its rules ({@link CLINE_RULES}), and keep it
 * out of git (`info/exclude`, as for the other agents). Cline combines `.clinerules`, `.cursorrules`,
 * `.cursor/rules/*.mdc`, `.windsurfrules` and AGENTS.md, so none of the repository's own rules is
 * changed or displaced. `.clinerules` is a file or a folder, never both: a repository whose is a file
 * (a rule Cline reads, owned by the repository) gets the brief in {@link CLINE_RULES_FALLBACK} instead,
 * which Cline reads from Cursor's rules folder. A file of the chosen name that git tracks, or one Baton
 * did not write (no {@link HANDOFF_MARK} in its first lines), is left alone (an error says so).
 */
export async function writeClineRules(repoDir: string, text: string): Promise<ClineRulesResult> {
  const repo = await topOf(repoDir);
  const own = await stat(path.join(repo, '.clinerules')).catch(() => null);
  const fallback = Boolean(own && !own.isDirectory());
  const rel = fallback ? CLINE_RULES_FALLBACK : CLINE_RULES;
  const file = path.join(repo, ...rel.split('/'));
  if (await tracked(repo, rel)) throw new Error(`${rel} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !carriesMark(existing, HANDOFF_MARK)) {
    throw new Error(`${rel} is already here and Baton did not write it; Baton does not overwrite it. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, rel, 'The handoff brief `baton resume` writes for Cline (never committed)');
  const beside: string[] = [];
  for (const name of CLINE_OWN) {
    const found = await stat(path.join(repo, name)).catch(() => null);
    if (!found) continue;
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode) is not the repository's own.
    if (found.isFile() && (await readFile(path.join(repo, name), 'utf8').catch(() => '')).startsWith(HANDOFF_MARK)) continue;
    if (found.isDirectory()) {
      // The brief's own folder: the repository's rules are the other files in it.
      const others = (await readdir(path.join(repo, name)).catch(() => [] as string[])).filter((n) => !(name === '.clinerules' && n === 'baton-handoff.md'));
      if (others.length > 0) beside.push(`${name}/`);
    } else beside.push(name);
  }
  return { file, excluded, fallback, beside };
}

export interface RooRulesResult {
  /** The file the brief is in ({@link ROO_RULES}, or {@link ROO_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The brief is in {@link ROO_FALLBACK}: a `.roo/rules/` file would have taken the place of the repository's `.roorules` / `.clinerules` file. */
  fallback: boolean;
  /** The repository's own rule files the brief is read beside. */
  beside: string[];
}

/** Whether a folder has a file in it (Roo reads every file of `.roo/rules/`, subfolders too), apart from the brief's own. */
async function hasRuleFiles(dir: string, ours?: string): Promise<boolean> {
  const entries = (await readdir(dir, { recursive: true }).catch(() => [])) as string[];
  for (const rel of entries) {
    const full = path.join(dir, rel);
    if (full !== ours && (await stat(full).catch(() => null))?.isFile()) return true;
  }
  return false;
}

/**
 * Write the brief, in the Roo Code format, where Roo Code reads its rules ({@link ROO_RULES}), and keep it out of
 * git (`info/exclude`, as for the other agents). Roo Code (v3.54.0 `custom-instructions.ts`) reads every file of
 * `~/.roo/rules/` and `.roo/rules/`; only when none of them has a file does it read a single `.roorules` or
 * `.clinerules` file instead; and AGENTS.md / AGENT.md and `AGENTS.local.md` beside them. So the brief is
 * `.roo/rules/baton-handoff.md`, with no rule of the repository changed, except when it has a `.roorules` or
 * `.clinerules` FILE and no file in `.roo/rules/`: the new file would take that rule's place. Then the brief goes to
 * {@link ROO_FALLBACK}, which Roo reads as well. A file of the chosen name that git tracks, or one Baton did not write
 * (no {@link HANDOFF_MARK} in its first lines), is left alone (an error says so, and the brief is printed).
 */
export async function writeRooRules(repoDir: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<RooRulesResult> {
  const repo = await topOf(repoDir);
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const ours = path.join(repo, ...ROO_RULES.split('/'));
  const projectRules = await hasRuleFiles(path.join(repo, '.roo', 'rules'), ours);
  const globalRules = await hasRuleFiles(path.join(home, '.roo', 'rules'));
  const legacy: string[] = [];
  for (const name of ['.roorules', '.clinerules']) {
    const found = await stat(path.join(repo, name)).catch(() => null);
    // Roo reads a legacy file only when it has text.
    if (found?.isFile() && (await readFile(path.join(repo, name), 'utf8').catch(() => '')).trim() !== '') legacy.push(name);
  }
  const fallback = legacy.length > 0 && !projectRules && !globalRules;
  const rel = fallback ? ROO_FALLBACK : ROO_RULES;
  const file = path.join(repo, ...rel.split('/'));
  if (await tracked(repo, rel)) throw new Error(`${rel} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !carriesMark(existing, HANDOFF_MARK)) {
    throw new Error(`${rel} is already here and Baton did not write it; Baton does not overwrite it${fallback ? `, and putting the brief in ${ROO_RULES} would make Roo Code stop reading this repository's ${legacy.join(' and ')}` : ''}. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, rel, 'The handoff brief `baton resume` writes for Roo Code (never committed)');
  const beside: string[] = [];
  if (projectRules) beside.push('.roo/rules/');
  if (fallback) beside.push(...legacy);
  for (const name of ['AGENTS.md', 'AGENT.md']) {
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode) is not the repository's own.
    const own = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if (own !== undefined && !own.startsWith(HANDOFF_MARK)) beside.push(name);
  }
  return { file, excluded, fallback, beside };
}

export interface ContinueRulesResult {
  /** The file the brief is in ({@link CONTINUE_RULES}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The repository's own rules Continue reads too, left as they are: other files of `.continue/rules/`, and the first of AGENTS.md, AGENT.md and CLAUDE.md. */
  beside: string[];
}

/**
 * Write the brief, in the Continue format, to {@link CONTINUE_RULES} (a rule with `alwaysApply: true`) and keep it out
 * of git (`info/exclude`). Continue reads every `.md` file of `.continue/rules/` and the repository's AGENTS.md /
 * AGENT.md / CLAUDE.md (the first that exists), so the file takes nobody's place and nothing of the repository's is
 * changed. A file of that name that git tracks, or one Baton did not write (no {@link HANDOFF_MARK} in its first lines),
 * is left alone (an error says so, and the brief is printed). The folder is the repository's top: Continue reads
 * `.continue/rules` of the workspace folder it has open (`cn`: of its working directory).
 */
export async function writeContinueRules(repoDir: string, text: string): Promise<ContinueRulesResult> {
  const repo = await topOf(repoDir);
  const file = path.join(repo, ...CONTINUE_RULES.split('/'));
  if (await tracked(repo, CONTINUE_RULES)) throw new Error(`${CONTINUE_RULES} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !carriesMark(existing, HANDOFF_MARK)) {
    throw new Error(`${CONTINUE_RULES} is already here and Baton did not write it; Baton does not overwrite it. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, CONTINUE_RULES, 'The handoff brief `baton resume` writes for Continue (never committed)');
  const beside: string[] = [];
  const others = (await readdir(path.dirname(file)).catch(() => [] as string[])).filter((n) => n.endsWith('.md') && n !== path.basename(file));
  if (others.length > 0) beside.push('.continue/rules/');
  for (const name of ['AGENTS.md', 'AGENT.md', 'CLAUDE.md']) {
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode, CLAUDE.md for Claude Code) is not the repository's own.
    const own = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if (own === undefined) continue;
    if (!own.split('\n').slice(0, 8).some((l) => l.startsWith(HANDOFF_MARK.slice(0, 16)))) beside.push(name);
    break;
  }
  return { file, excluded, beside };
}

export interface ZedRulesResult {
  /** The file the brief is in ({@link ZED_RULES}, or {@link ZED_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The brief is in {@link ZED_FALLBACK}: Zed reads one of the repository's own files instead of `.rules`, which a `.rules` file of ours would have hidden. */
  fallback: boolean;
  /** The repository's own instructions file Zed reads (the first of its nine that is a file), when there is one. */
  reads?: string;
}

/**
 * Write the brief, in the Zed format, where Zed's agent reads project instructions, and keep it out of git
 * (`info/exclude`, as for the other agents). Zed reads ONE file per worktree: the first FILE that exists of
 * {@link ZED_RULE_FILES} (v1.33.0 `RULES_FILE_NAMES`; `.clinerules` as a folder is not read). So:
 * - the repository has none of them (apart from a brief Baton wrote): the brief is `.rules`, first in Zed's list, read
 *   by every request;
 * - it has one: a `.rules` file of ours would take its place, so the repository's own rules would no longer reach Zed.
 *   Nothing of the repository's is changed: the brief goes to {@link ZED_FALLBACK}, `reads` names the file Zed
 *   still reads, and the caller says how to give the brief to Zed by hand.
 * A file of the chosen name that git tracks, or one Baton did not write (no {@link HANDOFF_MARK} in its first lines),
 * is left alone (an error says so, and the brief is printed). The folder is the repository's top; Zed reads the
 * file from the folder it has open as the project's root.
 */
export async function writeZedRules(repoDir: string, text: string): Promise<ZedRulesResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  let reads: string | undefined;
  for (const name of ZED_RULE_FILES) {
    const full = path.join(repo, ...name.split('/'));
    const found = await stat(full).catch(() => null);
    if (!found?.isFile()) continue;
    // A brief Baton wrote for another agent (GEMINI.md, AGENTS.md) is not the repository's own.
    if (ours(await readFile(full, 'utf8').catch(() => ''))) continue;
    reads = name;
    break;
  }
  const fallback = reads !== undefined;
  const rel = fallback ? ZED_FALLBACK : ZED_RULES;
  const file = path.join(repo, ...rel.split('/'));
  if (await tracked(repo, rel)) throw new Error(`${rel} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !ours(existing)) {
    throw new Error(`${rel} is already here and Baton did not write it; Baton does not overwrite it. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, rel, 'The handoff brief `baton resume` writes for Zed (never committed)');
  return { file, excluded, fallback, ...(reads ? { reads } : {}) };
}

export interface GooseHintsResult {
  /** The file the brief is in ({@link GOOSE_HINTS}, {@link GOOSE_AGENTS} or {@link GOOSE_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** Where it went: `.goosehints`, `AGENTS.md` (the repository has its own `.goosehints`) or the plain file Goose is told to read. */
  via: 'goosehints' | 'agents' | 'file';
}

/**
 * Write the brief, in the Goose format, where Goose reads project hints, and keep it out of git (`info/exclude`, as for
 * the other agents). Goose reads every file of its `CONTEXT_FILE_NAMES` (default `AGENTS.md` and `.goosehints`) from the
 * repository's top down, so a new file beside the repository's own does not hide it (v1.64.0 `hints/load_hints.rs`):
 * - no `.goosehints` (or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the brief is `.goosehints`;
 * - the repository has its own `.goosehints` and no AGENTS.md (or one Baton wrote): the brief is AGENTS.md, which Goose
 *   reads by default (not when the person's `CONTEXT_FILE_NAMES` leaves it out);
 * - it has both: {@link GOOSE_FALLBACK}, a plain file; the caller says how to have Goose read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed). Goose also expands `@path` references to files inside the repository: a brief that names one
 * gets that file's text in place, in Goose's prompt only.
 */
export async function writeGooseHints(repoDir: string, text: string): Promise<GooseHintsResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Goose (never committed)';
  // A candidate is free when it is not there, or is a brief of ours, and git does not track it.
  const free = async (rel: string): Promise<boolean> => {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    return (existing === undefined || ours(existing)) && !(await tracked(repo, rel));
  };
  const put = async (rel: string, via: GooseHintsResult['via']): Promise<GooseHintsResult> => {
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via, excluded: await excludeFromGit(repo, rel, why) };
  };
  if (await free(GOOSE_HINTS)) return put(GOOSE_HINTS, 'goosehints');
  if (await free(GOOSE_AGENTS)) return put(GOOSE_AGENTS, 'agents');
  if (await free(GOOSE_FALLBACK)) return put(GOOSE_FALLBACK, 'file');
  throw new Error(`This repository has its own ${GOOSE_HINTS} and ${GOOSE_AGENTS} and tracks a ${GOOSE_FALLBACK} (or one Baton did not write is there); Baton overwrites none of them. The brief is printed below instead.`);
}

export interface QwenContextResult {
  /** The file the brief is in ({@link QWEN_LOCAL}, or {@link QWEN_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `local`: Qwen Code's own `.qwen/QWEN.local.md`, read when a session starts; `file`: a plain file Qwen Code is told to read. */
  via: 'local' | 'file';
  /** The repository's own context files Qwen Code reads too (QWEN.md, AGENTS.md at the top), left as they are. */
  beside: string[];
}

/**
 * Write the brief, in the Qwen Code format, where Qwen Code reads project context, and keep it out of git
 * (`info/exclude`, as for the other agents). Qwen Code (v0.30.9 `core/src/memory/memoryDiscovery.ts`) reads QWEN.md and
 * AGENTS.md (its `context.fileName` setting may name others) from the folder it starts in up to the repository's top,
 * then `<top>/.qwen/QWEN.local.md`, the per-developer file it only reads and that is meant to stay out of git:
 * - no `.qwen/QWEN.local.md` (or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the brief is that file, read
 *   beside the repository's QWEN.md and AGENTS.md, which stay as they are;
 * - the person's own: {@link QWEN_FALLBACK}, a plain file; the caller says how to have Qwen Code read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeQwenContext(repoDir: string, text: string): Promise<QwenContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Qwen Code (never committed)';
  const free = async (rel: string): Promise<boolean> => {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    return (existing === undefined || ours(existing)) && !(await tracked(repo, rel));
  };
  const beside: string[] = [];
  for (const name of ['QWEN.md', 'AGENTS.md']) {
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode) is not the repository's own.
    const own = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if (own !== undefined && !ours(own)) beside.push(name);
  }
  for (const [rel, via] of [[QWEN_LOCAL, 'local'], [QWEN_FALLBACK, 'file']] as const) {
    if (!(await free(rel))) continue;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via, excluded: await excludeFromGit(repo, rel, why), beside };
  }
  throw new Error(`This repository has a ${QWEN_LOCAL} that Baton did not write (or git tracks it) and a ${QWEN_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface CrushContextResult {
  /** The file the brief is in ({@link CRUSH_LOCAL}, or {@link CRUSH_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `local`: `CRUSH.local.md`, a context file Crush reads when it starts; `file`: a plain file Crush is told to read. */
  via: 'local' | 'file';
  /** The repository's own context files Crush reads too (AGENTS.md, CRUSH.md, ... at the top), left as they are. */
  beside: string[];
}

/**
 * Write the brief, in the Crush format, where Crush reads project context, and keep it out of git (`info/exclude`, as
 * for the other agents). Crush (v1.1.0 `defaultContextPaths`) reads AGENTS.md, CRUSH.md, CLAUDE.md, GEMINI.md and
 * others, and the personal `CRUSH.local.md` (any of its letter cases), from the folder it starts in:
 * - no `CRUSH.local.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the brief is
 *   that file, read beside the repository's own context files, which stay as they are;
 * - the person's own: {@link CRUSH_FALLBACK}, a plain file; the caller says how to have Crush read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeCrushContext(repoDir: string, text: string): Promise<CrushContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Crush (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  const beside: string[] = [];
  for (const name of ['AGENTS.md', 'CRUSH.md', 'crush.md', 'Crush.md', 'CLAUDE.md', 'GEMINI.md']) {
    if (!names.includes(name)) continue;
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode, GEMINI.md for Gemini CLI) is not the repository's own.
    const own = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if (own !== undefined && !ours(own)) beside.push(name);
  }
  // Crush reads every letter case of the personal file: any of them that is the person's keeps the brief out.
  const locals = names.filter((n) => n.toLowerCase() === CRUSH_LOCAL.toLowerCase());
  let localFree = !(await tracked(repo, CRUSH_LOCAL));
  for (const name of locals) {
    const existing = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, name))) localFree = false;
  }
  if (localFree) {
    // Where a file of another letter case is ours already, it is the one rewritten (a case-insensitive disk has one file).
    const rel = locals[0] ?? CRUSH_LOCAL;
    const file = path.join(repo, rel);
    await writeInRepo(repo, file, body);
    return { file, via: 'local', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...CRUSH_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, CRUSH_FALLBACK))) {
    const file = path.join(repo, ...CRUSH_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, CRUSH_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${CRUSH_LOCAL} that Baton did not write (or git tracks it) and a ${CRUSH_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface KimiContextResult {
  /** The file the brief is in ({@link KIMI_CONTEXT}, or {@link KIMI_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `.kimi/AGENTS.md`, read into the system prompt when a session starts; `file`: a plain file Kimi CLI is told to read. */
  via: 'agents' | 'file';
  /** The repository's own AGENTS.md at the top (Kimi CLI reads it too), left as it is. */
  beside: string[];
  /** Kimi CLI reads at most 32 KiB of AGENTS.md files in all: with the repository's at the top, the end of the brief may be cut. */
  cut: boolean;
}

/** Kimi CLI's cap on the AGENTS.md files it reads, in bytes (1.52.0 `soul/agent.py` `_AGENTS_MD_MAX_BYTES`). */
const KIMI_AGENTS_MAX = 32 * 1024;

/**
 * Write the brief, in the Kimi CLI format, where Kimi CLI reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). Kimi CLI (1.52.0 `soul/agent.py` `load_agents_md`) reads `.kimi/AGENTS.md` and `AGENTS.md`
 * (or `agents.md`) in each folder from the repository's top down to the one it starts in:
 * - no `.kimi/AGENTS.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the brief
 *   is that file, read beside the repository's AGENTS.md, which stays as it is;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link KIMI_FALLBACK}, a plain file; the caller says how to have Kimi CLI read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeKimiContext(repoDir: string, text: string): Promise<KimiContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Kimi CLI (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // AGENTS.md and agents.md are one or the other for Kimi CLI (the upper case wins).
  const top = ['AGENTS.md', 'agents.md'].find((n) => names.includes(n));
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  // `.kimi/AGENTS.md` in any letter case: on a case-insensitive disk Kimi CLI reads any of them.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.kimi')) {
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) if (f.toLowerCase() === 'agents.md') locals.push(`${d}/${f}`);
  }
  let free = !(await tracked(repo, KIMI_CONTEXT));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    // Where a file of another letter case is ours already, it is the one rewritten (a case-insensitive disk has one file).
    const rel = locals[0] ?? KIMI_CONTEXT;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    // Kimi CLI's budget, as it counts it: each file's trimmed text, a `<!-- From: <path> -->` line, a blank line between.
    const size = (p: string, t: string): number => Buffer.byteLength(`<!-- From: ${p} -->\n`) + Buffer.byteLength(t.trim());
    const cut = topText !== undefined && size(file, body) + size(path.join(repo, top!), topText) + 2 > KIMI_AGENTS_MAX;
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside, cut };
  }
  const existing = await readFile(path.join(repo, ...KIMI_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, KIMI_FALLBACK))) {
    const file = path.join(repo, ...KIMI_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, KIMI_FALLBACK, why), beside, cut: false };
  }
  throw new Error(`This repository has a ${KIMI_CONTEXT} that Baton did not write (or git tracks it) and a ${KIMI_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface CodebuffContextResult {
  /** The file the brief is in ({@link CODEBUFF_CONTEXT}, or {@link CODEBUFF_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: AGENTS.md, read into the system prompt when a chat starts; `file`: a plain file Codebuff is told to read. */
  via: 'agents' | 'file';
  /** The repository's own root knowledge files (AGENTS.md, CLAUDE.md), left as they are. */
  beside: string[];
}

export interface CodewhaleContextResult {
  /** The file the brief is in ({@link CODEWHALE_RULES}, or {@link CODEWHALE_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `rules`: `.codewhale/rules/baton-handoff.md`, read as a project rule; `file`: a plain file Codewhale is told to read. */
  via: 'rules' | 'file';
  /** The repository's own AGENTS.md at the top (Codewhale reads it too), left as it is. */
  beside: string[];
}

/**
 * Write the brief, in the Codebuff format, where Codebuff reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). Codebuff (commit 9d361ed `sdk/src/run-state.ts` `selectKnowledgeFilePaths`,
 * `common/src/constants/knowledge.ts`, `packages/agent-runtime/src/templates/strings.ts`) puts the root-level knowledge
 * file of the project into the system prompt when a chat starts: AGENTS.md, or CLAUDE.md when there is no AGENTS.md
 * (one per folder). So:
 * - no root AGENTS.md or CLAUDE.md of the person's (none, or an AGENTS.md Baton wrote: {@link HANDOFF_MARK} in its
 *   first lines): the brief is AGENTS.md, read as the project's instructions;
 * - the person's own (either file, in any letter case): {@link CODEBUFF_FALLBACK}, a plain file; the caller says how
 *   to have Codebuff read it. A new AGENTS.md would hide a CLAUDE.md of theirs.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeCodebuffContext(repoDir: string, text: string): Promise<CodebuffContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Codebuff (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  const atRoot = (base: string): string | undefined => names.find((n) => n.toLowerCase() === base);
  const agentsName = atRoot('agents.md');
  const claudeName = atRoot('claude.md');
  const agentsText = agentsName ? await readFile(path.join(repo, agentsName), 'utf8').catch(() => undefined) : undefined;
  const oursNow = agentsName !== undefined && agentsText !== undefined && ours(agentsText);
  const beside: string[] = [];
  if (agentsName && !oursNow) beside.push(agentsName);
  if (claudeName) beside.push(claudeName);
  if (beside.length === 0 && !(await tracked(repo, agentsName ?? CODEBUFF_CONTEXT))) {
    const rel = agentsName ?? CODEBUFF_CONTEXT;
    const file = path.join(repo, rel);
    await writeInRepo(repo, file, body);
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...CODEBUFF_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, CODEBUFF_FALLBACK))) {
    const file = path.join(repo, ...CODEBUFF_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, CODEBUFF_FALLBACK, why), beside };
  }
  throw new Error(`This repository has its own ${beside.join(' / ') || CODEBUFF_CONTEXT} (or git tracks a brief file) and a ${CODEBUFF_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface AmazonQRulesResult {
  /** The file the brief is in ({@link AMAZONQ_RULES}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The repository's own rules and context files Amazon Q reads beside the brief, left as they are. */
  beside: string[];
}

/**
 * Write the brief, in the Codewhale format, where Codewhale reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). Codewhale (v0.10.5 `crates/engine/src/project_context.rs`) reads every `.md` file in
 * `.codewhale/rules/` of the folder it starts in, sorted by filename (at most 50), as project rules beside that folder's
 * instructions (`AGENTS.md`; `.codewhale/instructions.md` is read only in a folder that has no `AGENTS.md`):
 * - no `.codewhale/rules/baton-handoff.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first
 *   lines), and it is within the first 50 `.md` files of the folder's rules: the brief is that file, read beside the
 *   repository's own AGENTS.md and rules, which stay as they are;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it), a symlinked
 *   `.codewhale/rules`, or a filename that would fall past Codewhale's 50-file cap: {@link CODEWHALE_FALLBACK}, a plain
 *   file; the caller says how to have Codewhale read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeCodewhaleContext(repoDir: string, text: string): Promise<CodewhaleContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Codewhale (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // AGENTS.md in any letter case: on a case-insensitive disk Codewhale reads any of them.
  const top = names.find((n) => n.toLowerCase() === 'agents.md');
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  // `.codewhale/rules/baton-handoff.md` in any letter case of the folder or the file.
  const ruleDir = names.find((n) => n.toLowerCase() === '.codewhale');
  const ruleDirPath = path.join(repo, ruleDir ?? '.codewhale');
  const ruleDirLink = await lstat(ruleDirPath).then((st) => st.isSymbolicLink()).catch(() => false);
  const rulesPath = path.join(ruleDirPath, 'rules');
  const rulesLink = await lstat(rulesPath).then((st) => st.isSymbolicLink()).catch(() => false);
  const entries = ruleDirLink || rulesLink ? [] : await readdir(rulesPath).catch(() => [] as string[]);
  const existing = entries.find((n) => n.toLowerCase() === 'baton-handoff.md');
  const md = entries.filter((n) => n.endsWith('.md')).sort();
  let free = !ruleDirLink && !rulesLink && !(await tracked(repo, CODEWHALE_RULES));
  if (existing) {
    const existingText = await readFile(path.join(rulesPath, existing), 'utf8').catch(() => undefined);
    if ((existingText !== undefined && !ours(existingText)) || (await tracked(repo, `${ruleDir ?? '.codewhale'}/rules/${existing}`))) free = false;
  }
  if (free) {
    // Codewhale loads at most the first 50 `.md` files by filename: a brief past that would not be read.
    const fileName = existing ?? 'baton-handoff.md';
    if (md.filter((n) => n < fileName).length >= 50) free = false;
  }
  if (free) {
    const fileName = existing ?? 'baton-handoff.md';
    const rel = `${ruleDir ?? '.codewhale'}/rules/${fileName}`;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'rules', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const fallback = await readFile(path.join(repo, ...CODEWHALE_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((fallback === undefined || ours(fallback)) && !(await tracked(repo, CODEWHALE_FALLBACK))) {
    const file = path.join(repo, ...CODEWHALE_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, CODEWHALE_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${CODEWHALE_RULES} that Baton did not write (or git tracks it) and a ${CODEWHALE_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

/**
 * Write the brief, in the Amazon Q Developer CLI format, as a rule file under `.amazonq/rules/` ({@link AMAZONQ_RULES})
 * and keep it out of git (`info/exclude`, as for the other agents). Amazon Q's default agent reads every markdown file
 * matching the markdown files under `.amazonq/rules/`, plus AGENTS.md, AmazonQ.md and README.md in the folder it starts in (v1.19.7
 * `util/paths.rs` `workspace::RULES_PATTERN`, `cli/agent/mod.rs`), so the new file takes nobody's place and nothing of
 * the repository's is changed. A file of that name that git tracks, or one Baton did not write (no {@link HANDOFF_MARK}
 * in its first lines), is left alone (an error says so, and the brief is printed).
 */
export async function writeAmazonQRules(repoDir: string, text: string): Promise<AmazonQRulesResult> {
  const repo = await topOf(repoDir);
  const file = path.join(repo, ...AMAZONQ_RULES.split('/'));
  if (await tracked(repo, AMAZONQ_RULES)) throw new Error(`${AMAZONQ_RULES} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !carriesMark(existing, HANDOFF_MARK)) {
    throw new Error(`${AMAZONQ_RULES} is already here and Baton did not write it; Baton does not overwrite it. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, AMAZONQ_RULES, 'The handoff brief `baton resume` writes for Amazon Q Developer CLI (never committed)');
  const beside: string[] = [];
  const rules = path.join(repo, '.amazonq', 'rules');
  const entries = ((await readdir(rules, { recursive: true }).catch(() => [] as string[])) as string[]).sort();
  for (const rel of entries) {
    const full = path.join(rules, rel);
    if (full !== file && full.toLowerCase().endsWith('.md') && (await stat(full).catch(() => null))?.isFile()) beside.push(`.amazonq/rules/${rel.split(path.sep).join('/')}`);
  }
  for (const name of ['AmazonQ.md', 'AGENTS.md']) {
    // A brief Baton wrote for another agent (AGENTS.md for OpenCode) is not the repository's own.
    const own = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if (own !== undefined && !own.startsWith(HANDOFF_MARK)) beside.push(name);
  }
  return { file, excluded, beside };
}

export interface FreehandContextResult {
  /** The file the brief is in ({@link FREEHAND_CONTEXT}, or {@link FREEHAND_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `AGENTS.md` at the top of the checkout, read into the first message of a new session in a folder you trust; `file`: a plain file Freehand is told to read. */
  via: 'agents' | 'file';
  /** The repository's own instruction files at the top (AGENTS.md, or the fallback names Freehand reads instead), left as they are. */
  beside: string[];
}

/** The instruction file names Freehand reads in a folder without AGENTS.md, from `instruction_fallbacks` in its config.json; default `CLAUDE.md` (`session.py`). */
async function freehandFallbacks(env: NodeJS.ProcessEnv): Promise<string[]> {
  const fallback = ['CLAUDE.md'];
  try {
    const data: unknown = JSON.parse(await readFile(path.join(freehandHomeDir(env), 'config.json'), 'utf8'));
    const raw = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>).instruction_fallbacks : undefined;
    if (!Array.isArray(raw)) return fallback;
    const names: string[] = [];
    for (const n of raw) {
      // Freehand's own filter: plain, visible file names only.
      if (typeof n === 'string' && n && path.basename(n) === n && !n.startsWith('.') && !n.includes('\\') && !names.includes(n)) names.push(n);
    }
    return names;
  } catch {
    return fallback;
  }
}

/**
 * Write the brief, in the Freehand format, where Freehand reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). Freehand (commit e8dfbed `session.py` `project_files`, `context_block`) reads, in each folder
 * from the repository's top (the git root) down to the folder a session starts in, the first of `AGENTS.md` and the names
 * in its `instruction_fallbacks` setting (default `CLAUDE.md`), into the first message of a new session as a
 * `<context>` block, and only in a folder the person trusted (`project_instructions` in the session's `config.json`):
 * - the repository has no instruction file of its own at the top (none, or an `AGENTS.md` Baton wrote: {@link HANDOFF_MARK}
 *   in its first lines): the brief is `AGENTS.md` there, read beside any AGENTS.md in deeper folders, which stay as they
 *   are. It is not written over a repository's own CLAUDE.md (or other fallback file): writing AGENTS.md would hide it;
 * - the repository has one of its own: {@link FREEHAND_FALLBACK}, a plain file; the caller says how to have Freehand read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the brief
 * is printed).
 */
export async function writeFreehandContext(repoDir: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<FreehandContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Freehand (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  const fallbacks = await freehandFallbacks(env);
  const agentsFiles = names.filter((n) => n.toLowerCase() === FREEHAND_CONTEXT.toLowerCase());
  const beside: string[] = [];
  for (const n of names) {
    if (agentsFiles.includes(n)) continue;
    if (!fallbacks.some((f) => f.toLowerCase() === n.toLowerCase())) continue;
    const own = await readFile(path.join(repo, n), 'utf8').catch(() => undefined);
    if (own !== undefined && !ours(own)) beside.push(n);
  }
  for (const n of agentsFiles) {
    const own = await readFile(path.join(repo, n), 'utf8').catch(() => undefined);
    if (own !== undefined && !ours(own)) beside.push(n);
  }
  let agentsFree = beside.length === 0;
  if (await tracked(repo, FREEHAND_CONTEXT)) agentsFree = false;
  for (const n of agentsFiles) if (await tracked(repo, n)) agentsFree = false;
  if (agentsFree) {
    // Where a file of another letter case is ours already, it is the one rewritten (a case-insensitive disk has one file).
    const rel = agentsFiles.includes(FREEHAND_CONTEXT) ? FREEHAND_CONTEXT : (agentsFiles[0] ?? FREEHAND_CONTEXT);
    const file = path.join(repo, rel);
    await writeInRepo(repo, file, body);
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...FREEHAND_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, FREEHAND_FALLBACK))) {
    const file = path.join(repo, ...FREEHAND_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, FREEHAND_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${FREEHAND_CONTEXT} (or a fallback instruction file) that Baton did not write (or git tracks it) and a ${FREEHAND_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface ForgeContextResult {
  /** The file the brief is in ({@link FORGE_CONTEXT}, or {@link FORGE_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `AGENTS.md` at the top of the repository, read into the system prompt when a session starts; `file`: a plain file Forge is told to read. */
  via: 'agents' | 'file';
}

/**
 * Write the brief, in the Forge format, where Forge reads project instructions, and keep it out of git (`info/exclude`,
 * as for the other agents). Forge (v2.14.0 `crates/forge_services/src/instructions.rs`, `ForgeCustomInstructionsService`)
 * puts the contents of the AGENTS.md it finds — its global one in its base folder (`~/.forge/AGENTS.md`), the git
 * root's `AGENTS.md` and `AGENTS.md` in the folder it starts in — in the system prompt, read once when first asked:
 * - no `AGENTS.md` at the top of the checkout (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the
 *   brief is that file, read by every Forge session started in the repository or a folder inside it;
 * - the repository's own: {@link FORGE_FALLBACK}, a plain file; the caller says how to have Forge read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeForgeContext(repoDir: string, text: string): Promise<ForgeContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Forge (never committed)';
  for (const [rel, via] of [[FORGE_CONTEXT, 'agents'], [FORGE_FALLBACK, 'file']] as const) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if (existing !== undefined && !ours(existing)) continue;
    if (await tracked(repo, rel)) continue;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via, excluded: await excludeFromGit(repo, rel, why) };
  }
  throw new Error(`This repository has an ${FORGE_CONTEXT} that Baton did not write (or git tracks it) and a ${FORGE_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface OpenHandsContextResult {
  /** The file the brief is in ({@link OPENHANDS_SKILL}, or {@link OPENHANDS_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `skill`: `.openhands/skills/baton-handoff.md`, loaded as a project skill into the repository context; `file`: a plain file OpenHands is told to read. */
  via: 'skill' | 'file';
  /** The repository's own instruction files at the top (AGENTS.md and the other third-party files OpenHands reads too), left as they are. */
  beside: string[];
}

/**
 * Write the brief, in the OpenHands format, where OpenHands reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). OpenHands (SDK 1.73.1 `openhands/sdk/skills/skill.py` `load_project_skills`; the CLI 1.16.0
 * `openhands_cli/stores/agent_store.py` calls it too; Agent Canvas sets `load_project_skills=True`) loads every `.md`
 * file of `.openhands/skills/` (and `.agents/skills/`, `.openhands/microagents/`) from the checkout's top and the
 * folder it starts in, beside AGENTS.md and the other third-party files. A plain `.md` file with no frontmatter
 * trigger is a repo skill: its whole text goes into the repository context of the system prompt.
 * - no `.openhands/skills/baton-handoff.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its
 *   first lines): the brief is that file, read beside the repository's own instruction files, which stay as they are;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link OPENHANDS_FALLBACK}, a plain file; the caller says how to have OpenHands read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeOpenHandsContext(repoDir: string, text: string): Promise<OpenHandsContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for OpenHands (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // Third-party instruction files OpenHands reads from the top beside its project skills (skill.py PATH_TO_THIRD_PARTY_SKILL_NAME).
  const beside: string[] = [];
  for (const n of names) {
    if (!['agents.md', 'agent.md', 'claude.md', 'gemini.md', '.cursorrules'].includes(n.toLowerCase())) continue;
    const t = await readFile(path.join(repo, n), 'utf8').catch(() => undefined);
    if (t !== undefined && !ours(t)) beside.push(n);
  }
  beside.sort();
  // `.openhands/skills/baton-handoff.md` in any letter case: on a case-insensitive disk OpenHands reads any of them.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.openhands')) {
    for (const sub of await readdir(path.join(repo, d)).catch(() => [] as string[])) {
      if (sub.toLowerCase() !== 'skills') continue;
      for (const f of await readdir(path.join(repo, d, sub)).catch(() => [] as string[])) {
        if (f.toLowerCase() === 'baton-handoff.md') locals.push(`${d}/${sub}/${f}`);
      }
    }
  }
  let free = !(await tracked(repo, OPENHANDS_SKILL));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    // Where a file of another letter case is ours already, it is the one rewritten (a case-insensitive disk has one file).
    const rel = locals[0] ?? OPENHANDS_SKILL;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'skill', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...OPENHANDS_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, OPENHANDS_FALLBACK))) {
    const file = path.join(repo, ...OPENHANDS_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, OPENHANDS_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${OPENHANDS_SKILL} that Baton did not write (or git tracks it) and a ${OPENHANDS_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface VibeContextResult {
  /** The file the brief is in ({@link VIBE_CONTEXT}, or {@link VIBE_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `AGENTS.md` at the top of the repository, read into the system prompt when a session starts; `file`: a plain file Vibe is told to read. */
  via: 'agents' | 'file';
  /** The repository's own AGENTS.md that was left as it is (any letter case), if any. */
  beside: string[];
}

/**
 * Write the brief, in the Mistral Vibe format, where Vibe reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). Mistral Vibe (v3.2.7 `vibe/core/config/harness_files/_harness_manager.py`
 * `load_project_docs`, `vibe/core/paths/conventions.py`) reads `AGENTS.md` in each folder from an open project root up
 * to its trust root, plus the user's `$VIBE_HOME/AGENTS.md`; it reads no other project context file name.
 * - No `AGENTS.md` at the top (or one Baton wrote: {@link HANDOFF_MARK} in its first lines), and none tracked by git:
 *   the brief is `AGENTS.md`;
 * - the repository's own `AGENTS.md` (any letter case) is left alone: the brief goes to {@link VIBE_FALLBACK}, a plain
 *   file the caller says how to have Vibe read. A file of the chosen name that git tracks is left alone (an error says so).
 */
export async function writeVibeContext(repoDir: string, text: string): Promise<VibeContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Mistral Vibe (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // AGENTS.md in any letter case: on a case-insensitive disk Vibe's open of AGENTS.md reaches any of them.
  const top = names.find((n) => n.toLowerCase() === 'agents.md');
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  if (!beside.length && !(await tracked(repo, VIBE_CONTEXT)) && !(top !== undefined && top !== VIBE_CONTEXT && (await tracked(repo, top)))) {
    const rel = top ?? VIBE_CONTEXT;
    const file = path.join(repo, rel);
    await writeInRepo(repo, file, body);
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...VIBE_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, VIBE_FALLBACK))) {
    const file = path.join(repo, ...VIBE_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, VIBE_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${VIBE_CONTEXT} that Baton did not write (or git tracks it) and a ${VIBE_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface DeepCodeContextResult {
  /** The file the brief is in ({@link DEEPCODE_CONTEXT}, or {@link DEEPCODE_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `.deepcode/AGENTS.md`, read into the system prompt when a session starts; `file`: a plain file Deep Code CLI is told to read. */
  via: 'agents' | 'file';
  /** The repository's own AGENTS.md at the top, left as it is. */
  beside: string[];
}

/**
 * Write the brief, in the Deep Code CLI format, where Deep Code CLI reads project context, and keep it out of git
 * (`info/exclude`, as for the other agents). Deep Code CLI (v0.7.2 `packages/core/src/session.ts`
 * `loadProjectAgentInstructions`) reads the first non-empty of `<project root>/.deepcode/AGENTS.md`,
 * `<project root>/AGENTS.md` and `~/.deepcode/AGENTS.md` into the system prompt when a session is created:
 * - no `.deepcode/AGENTS.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the
 *   brief is that file, read instead of the repository's AGENTS.md, which stays as it is;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link DEEPCODE_FALLBACK}, a plain file; the caller says how to have Deep Code CLI read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeDeepCodeContext(repoDir: string, text: string): Promise<DeepCodeContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Deep Code CLI (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  const top = ['AGENTS.md', 'agents.md'].find((n) => names.includes(n));
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  // `.deepcode/AGENTS.md` in any letter case: on a case-insensitive disk Deep Code CLI reads any of them.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.deepcode')) {
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) if (f.toLowerCase() === 'agents.md') locals.push(`${d}/${f}`);
  }
  let free = !(await tracked(repo, DEEPCODE_CONTEXT));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    // Where a file of another letter case is ours already, it is the one rewritten (a case-insensitive disk has one file).
    const rel = locals[0] ?? DEEPCODE_CONTEXT;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...DEEPCODE_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, DEEPCODE_FALLBACK))) {
    const file = path.join(repo, ...DEEPCODE_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, DEEPCODE_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${DEEPCODE_CONTEXT} that Baton did not write (or git tracks it) and a ${DEEPCODE_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface OmpContextResult {
  /** The file the brief is in ({@link OMP_CONTEXT}, or {@link OMP_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `.omp/AGENTS.md`, read into oh-my-pi's project context when a session starts; `file`: a plain file oh-my-pi is told to read. */
  via: 'agents' | 'file';
  /** The repository's own AGENTS.md at the top (oh-my-pi reads it too), left as it is. */
  beside: string[];
}

/**
 * Write the brief, in the oh-my-pi format, where oh-my-pi reads project context, and keep it out of git (`info/exclude`,
 * as for the other agents). oh-my-pi (v19.8.8 `docs/context-files.md`, `discovery/builtin.ts`) reads the `AGENTS.md`
 * of the nearest non-empty `.omp/` folder walking up from where a session starts toward the repository root, into its
 * project context when the session starts:
 * - no `.omp/AGENTS.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the brief
 *   is that file, read beside the repository's AGENTS.md, which stays as it is;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link OMP_FALLBACK}, a plain file; the caller says how to have oh-my-pi read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeOmpContext(repoDir: string, text: string): Promise<OmpContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for oh-my-pi (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  const top = ['AGENTS.md', 'agents.md'].find((n) => names.includes(n));
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  // `.omp/AGENTS.md` in any letter case: on a case-insensitive disk oh-my-pi reads any of them.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.omp')) {
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) if (f.toLowerCase() === 'agents.md') locals.push(`${d}/${f}`);
  }
  let free = !(await tracked(repo, OMP_CONTEXT));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    const rel = locals[0] ?? OMP_CONTEXT;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...OMP_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, OMP_FALLBACK))) {
    const file = path.join(repo, ...OMP_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, OMP_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${OMP_CONTEXT} that Baton did not write (or git tracks it) and a ${OMP_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface DroidContextResult {
  /** The file the brief is in ({@link DROID_CONTEXT}, or {@link DROID_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `agents`: `.factory/AGENTS.md`, read as project instructions when a session starts; `file`: a plain file Factory Droid CLI is told to read. */
  via: 'agents' | 'file';
  /** The repository's own instruction files at the top (AGENTS.md, CLAUDE.md and their compatible names), left as they are. */
  beside: string[];
}

/**
 * Write the brief, in the Factory Droid CLI format, where Factory Droid CLI reads project instructions, and keep it out
 * of git (`info/exclude`, as for the other agents). Factory Droid CLI (npm `@factory/cli` 1.40.0; docs.factory.com,
 * AGENTS.md guide: "Discovery and precedence") reads AGENTS.md (and its compatible names agents.md, Agents.md, CLAUDE.md,
 * Claude.md) in each folder from where it starts up to the git root and in that folder's context directories `.factory/`,
 * `.agents/` and `.agent/`, into its coding guidelines when a session starts in a trusted folder:
 * - no `.factory/AGENTS.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the
 *   brief is that file, read beside the repository's own AGENTS.md, which stays as it is;
 * - the person's own (any compatible name in `.factory/`, in any letter case of the folder or the file, or a `.factory`
 *   that is not a folder): {@link DROID_FALLBACK}, a plain file; the caller says how to have Factory Droid CLI read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeDroidContext(repoDir: string, text: string): Promise<DroidContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Factory Droid CLI (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // Factory Droid CLI's compatible instruction names at the top of the repository (read beside `.factory/AGENTS.md`).
  const compatible = ['AGENTS.md', 'agents.md', 'Agents.md', 'CLAUDE.md', 'Claude.md'];
  const atRoot = (base: string): string | undefined => names.find((n) => n.toLowerCase() === base.toLowerCase());
  const beside: string[] = [];
  const seen = new Set<string>();
  for (const base of compatible) {
    const name = atRoot(base);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const t = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if (t !== undefined && !ours(t)) beside.push(name);
  }
  // `.factory` in any letter case: a folder (with any of the compatible instruction names in any letter case) or
  // something else that is not a folder.
  let free = !(await tracked(repo, DROID_CONTEXT));
  let folder: string | undefined;
  for (const d of names.filter((n) => n.toLowerCase() === '.factory')) {
    const st = await stat(path.join(repo, d)).catch(() => null);
    if (!st?.isDirectory()) {
      free = false;
      continue;
    }
    folder ??= d;
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) {
      if (!compatible.some((c) => c.toLowerCase() === f.toLowerCase())) continue;
      const rel = `${d}/${f}`;
      const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
      if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
    }
  }
  if (free) {
    const rel = folder ? `${folder}/AGENTS.md` : DROID_CONTEXT;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'agents', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const existing = await readFile(path.join(repo, ...DROID_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, DROID_FALLBACK))) {
    const file = path.join(repo, ...DROID_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, DROID_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${DROID_CONTEXT} that Baton did not write (or git tracks it) and a ${DROID_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface JcodeContextResult {
  /** The file the brief is in ({@link JCODE_CONTEXT}, or {@link JCODE_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `overlay`: `.jcode/prompt-overlay.md`, read into jcode's system prompt when a session starts in this folder; `file`: a plain file jcode is told to read. */
  via: 'overlay' | 'file';
}

/**
 * Write the brief, in the jcode format, where jcode reads its project prompt overlay, and keep it out of git
 * (`info/exclude`, as for the other agents). jcode (v1.11.7 `crates/jcode-base/src/prompt.rs`
 * `load_prompt_overlay_files_from_dir`, called by `build_system_prompt_full_with_capabilities`) reads
 * `<working dir>/.jcode/prompt-overlay.md` into its system prompt when a session starts, beside the working folder's
 * AGENTS.md and the global `~/.jcode/prompt-overlay.md`:
 * - no `.jcode/prompt-overlay.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines):
 *   the brief is that file, read beside the repository's AGENTS.md, which stays as it is;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link JCODE_FALLBACK}, a plain file; the caller says how to have jcode read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeJcodeContext(repoDir: string, text: string): Promise<JcodeContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for jcode (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // `.jcode/prompt-overlay.md` in any letter case: on a case-insensitive disk jcode reads any of them as the same file.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.jcode')) {
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) if (f.toLowerCase() === 'prompt-overlay.md') locals.push(`${d}/${f}`);
  }
  let free = !(await tracked(repo, JCODE_CONTEXT));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    const rel = locals[0] ?? JCODE_CONTEXT;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'overlay', excluded: await excludeFromGit(repo, rel, why) };
  }
  const existing = await readFile(path.join(repo, ...JCODE_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, JCODE_FALLBACK))) {
    const file = path.join(repo, ...JCODE_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, JCODE_FALLBACK, why) };
  }
  throw new Error(`This repository has a ${JCODE_CONTEXT} that Baton did not write (or git tracks it) and a ${JCODE_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface PiContextResult {
  /** The file the brief is in ({@link PI_APPEND}, or {@link PI_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `append`: `.pi/APPEND_SYSTEM.md`, appended to the system prompt when a session starts in a trusted project; `file`: a plain file pi is told to read. */
  via: 'append' | 'file';
}

/**
 * Write the brief, in the pi format, where pi reads project instructions, and keep it out of git (`info/exclude`, as for
 * the other agents). pi (v1.11.0 `core/resource-loader.ts` `discoverAppendSystemPromptFile`) appends the project's
 * `.pi/APPEND_SYSTEM.md` to its system prompt when a session starts, in a trusted project:
 * - no `.pi/APPEND_SYSTEM.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the
 *   brief is that file, read beside the repository's AGENTS.md and CLAUDE.md, which stay as they are;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link PI_FALLBACK}, a plain file; the caller says how to have pi read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writePiContext(repoDir: string, text: string): Promise<PiContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for pi (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // `.pi/APPEND_SYSTEM.md` in any letter case: on a case-insensitive disk pi reads any of them as the same file.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.pi')) {
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) if (f.toLowerCase() === 'append_system.md') locals.push(`${d}/${f}`);
  }
  let free = !(await tracked(repo, PI_APPEND));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    const file = path.join(repo, ...PI_APPEND.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'append', excluded: await excludeFromGit(repo, PI_APPEND, why) };
  }
  const existing = await readFile(path.join(repo, ...PI_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, PI_FALLBACK))) {
    const file = path.join(repo, ...PI_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, PI_FALLBACK, why) };
  }
  throw new Error(`This repository has a ${PI_APPEND} that Baton did not write (or git tracks it) and a ${PI_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface JanusContextResult {
  /** The file the brief is in ({@link JANUS_APPEND}, or {@link JANUS_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `append`: `.janus/APPEND_SYSTEM.md`, appended to the system prompt when a session starts in a trusted project; `file`: a plain file Janus is told to read. */
  via: 'append' | 'file';
}

/**
 * Write the brief, in the Janus format (the pi format), where Janus reads project instructions, and keep it out of git
 * (`info/exclude`, as for the other agents). Janus (v0.3.2 `lib/engine.mjs`; pi engine 1.6.1 `core/resource-loader.js`
 * `discoverAppendSystemPromptFile`, `CONFIG_DIR_NAME` `.janus`) appends the project's `.janus/APPEND_SYSTEM.md` to its
 * system prompt when a session starts, in a trusted project:
 * - no `.janus/APPEND_SYSTEM.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the
 *   brief is that file, read beside the repository's AGENTS.md and CLAUDE.md, which stay as they are;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it):
 *   {@link JANUS_FALLBACK}, a plain file; the caller says how to have Janus read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeJanusContext(repoDir: string, text: string): Promise<JanusContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Janus (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // `.janus/APPEND_SYSTEM.md` in any letter case: on a case-insensitive disk Janus reads any of them as the same file.
  const locals: string[] = [];
  for (const d of names.filter((n) => n.toLowerCase() === '.janus')) {
    for (const f of await readdir(path.join(repo, d)).catch(() => [] as string[])) if (f.toLowerCase() === 'append_system.md') locals.push(`${d}/${f}`);
  }
  let free = !(await tracked(repo, JANUS_APPEND));
  for (const rel of locals) {
    const existing = await readFile(path.join(repo, ...rel.split('/')), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, rel))) free = false;
  }
  if (free) {
    const file = path.join(repo, ...JANUS_APPEND.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'append', excluded: await excludeFromGit(repo, JANUS_APPEND, why) };
  }
  const existing = await readFile(path.join(repo, ...JANUS_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, JANUS_FALLBACK))) {
    const file = path.join(repo, ...JANUS_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, JANUS_FALLBACK, why) };
  }
  throw new Error(`This repository has a ${JANUS_APPEND} that Baton did not write (or git tracks it) and a ${JANUS_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface ReasonixContextResult {
  /** The file the brief is in ({@link REASONIX_CONTEXT}, or {@link REASONIX_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `instructions`: `REASONIX.md` at the top of the repository, loaded with AGENTS.md and CLAUDE.md when a session starts; `file`: a plain file Reasonix is told to read. */
  via: 'instructions' | 'file';
}

/**
 * Write the brief, in the Reasonix format, where Reasonix reads project instructions, and keep it out of git
 * (`info/exclude`, as for the other agents). Reasonix (studio v2.61.0 `internal/state/instruction/resolver.go`)
 * loads the instruction documents of the workspace root — REASONIX.md, AGENTS.md, CLAUDE.md, then REASONIX.local.md,
 * AGENTS.local.md, CLAUDE.local.md — and keeps every distinct one, so REASONIX.md sits beside the repository's
 * AGENTS.md and CLAUDE.md:
 * - no REASONIX.md of the person's at the top (none, or one Baton wrote: {@link HANDOFF_MARK} in its first lines): the
 *   brief is `REASONIX.md`;
 * - the person's own (any letter case of the name, as a case-insensitive disk would read it): {@link REASONIX_FALLBACK},
 *   a plain file; the caller says how to have Reasonix read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeReasonixContext(repoDir: string, text: string): Promise<ReasonixContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Reasonix (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // REASONIX.md in any letter case: on a case-insensitive disk Reasonix reads any of them as the same file.
  let free = !(await tracked(repo, REASONIX_CONTEXT));
  for (const name of names.filter((n) => n.toLowerCase() === REASONIX_CONTEXT.toLowerCase())) {
    const existing = await readFile(path.join(repo, name), 'utf8').catch(() => undefined);
    if ((existing !== undefined && !ours(existing)) || (await tracked(repo, name))) free = false;
  }
  if (free) {
    const file = path.join(repo, REASONIX_CONTEXT);
    await writeInRepo(repo, file, body);
    return { file, via: 'instructions', excluded: await excludeFromGit(repo, REASONIX_CONTEXT, why) };
  }
  const existing = await readFile(path.join(repo, ...REASONIX_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((existing === undefined || ours(existing)) && !(await tracked(repo, REASONIX_FALLBACK))) {
    const file = path.join(repo, ...REASONIX_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, REASONIX_FALLBACK, why) };
  }
  throw new Error(`This repository has a ${REASONIX_CONTEXT} that Baton did not write (or git tracks it) and a ${REASONIX_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface QoderContextResult {
  /** The file the brief is in ({@link QODER_RULES}, or {@link QODER_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `rules`: `.qoder/rules/baton-handoff.md`, read as a project rule; `file`: a plain file Qoder CLI is told to read. */
  via: 'rules' | 'file';
  /** The repository's own AGENTS.md at the top (Qoder CLI reads it too), left as it is. */
  beside: string[];
}

/**
 * Write the brief, in the Qoder CLI format, where Qoder CLI reads project rules, and keep it out of git
 * (`info/exclude`, as for the other agents). Qoder CLI (`@qoder-ai/qodercli` 1.2.3; docs.qoder.com/cli/memory) loads
 * every `.md` under `<project>/.qoder/rules/` (searched recursively; a rule with no loading frontmatter is always
 * active) and the project's `AGENTS.md` (the `context.fileName` setting, default AGENTS.md), `AGENTS.local.md` and
 * `AGENTS.override.md`, searched upward to the project root, into the context of a session started in a trusted
 * workspace:
 * - no `.qoder/rules/baton-handoff.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first
 *   lines): the brief is that file, read beside the repository's own rules and AGENTS.md, which stay as they are;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it), or a
 *   symlinked `.qoder` or `.qoder/rules`: {@link QODER_FALLBACK}, a plain file; the caller says how to have Qoder CLI
 *   read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeQoderContext(repoDir: string, text: string): Promise<QoderContextResult> {
  return writeQoderRules(repoDir, text, 'Qoder CLI', QODER_RULES, QODER_FALLBACK);
}

/**
 * Write the brief, in the Qoder CLI CN format, where Qoder CLI CN reads project rules, and keep it out of git.
 * Qoder CLI CN (`@qodercn-ai/qoderclicn` 1.2.3) is the Chinese build of Qoder CLI: it loads the same
 * `<project>/.qoder/rules/**\/*.md` (its `BRAND_PROJECT_CONFIG_DIR_NAME` is `.qoder`) and `AGENTS.md`,
 * `AGENTS.local.md` and `AGENTS.override.md` when a session starts in a trusted workspace, and keeps its user
 * configuration in `~/.qoder-cn`. The same rules as {@link writeQoderContext} apply: no rule of the person's, no
 * symlinked `.qoder` or `.qoder/rules`, nothing git tracks; otherwise {@link QODERCN_FALLBACK}.
 */
export async function writeQoderCNContext(repoDir: string, text: string): Promise<QoderContextResult> {
  return writeQoderRules(repoDir, text, 'Qoder CLI CN', QODERCN_RULES, QODERCN_FALLBACK);
}

/** The brief file of Qoder CLI and Qoder CLI CN (both read `.qoder/rules/`), for the agent named by `label`. */
async function writeQoderRules(repoDir: string, text: string, label: string, rules: string, fallbackPath: string): Promise<QoderContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = `The handoff brief \`baton resume\` writes for ${label} (never committed)`;
  const names = await readdir(repo).catch(() => [] as string[]);
  // AGENTS.md in any letter case: on a case-insensitive disk Qoder CLI reads any of them.
  const top = names.find((n) => n.toLowerCase() === 'agents.md');
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  // `.qoder/rules/baton-handoff.md` in any letter case of the folder or the file.
  const ruleDir = names.find((n) => n.toLowerCase() === '.qoder');
  const ruleDirPath = path.join(repo, ruleDir ?? '.qoder');
  const ruleDirLink = await lstat(ruleDirPath).then((st) => st.isSymbolicLink()).catch(() => false);
  const rulesPath = path.join(ruleDirPath, 'rules');
  const rulesLink = await lstat(rulesPath).then((st) => st.isSymbolicLink()).catch(() => false);
  const entries = ruleDirLink || rulesLink ? [] : await readdir(rulesPath).catch(() => [] as string[]);
  const existing = entries.find((n) => n.toLowerCase() === 'baton-handoff.md');
  let free = !ruleDirLink && !rulesLink && !(await tracked(repo, rules));
  if (existing) {
    const existingText = await readFile(path.join(rulesPath, existing), 'utf8').catch(() => undefined);
    if ((existingText !== undefined && !ours(existingText)) || (await tracked(repo, `${ruleDir ?? '.qoder'}/rules/${existing}`))) free = false;
  }
  if (free) {
    const fileName = existing ?? 'baton-handoff.md';
    const rel = `${ruleDir ?? '.qoder'}/rules/${fileName}`;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'rules', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const fallback = await readFile(path.join(repo, ...fallbackPath.split('/')), 'utf8').catch(() => undefined);
  if ((fallback === undefined || ours(fallback)) && !(await tracked(repo, fallbackPath))) {
    const file = path.join(repo, ...fallbackPath.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, fallbackPath, why), beside };
  }
  throw new Error(`This repository has a ${rules} that Baton did not write (or git tracks it) and a ${fallbackPath} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface DevinContextResult {
  /** The file the brief is in ({@link DEVIN_RULES}, or {@link DEVIN_FALLBACK}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** `rules`: `.devin/rules/baton-handoff.md` (frontmatter trigger: always_on), read as a project rule; `file`: a plain file Devin CLI is told to read. */
  via: 'rules' | 'file';
  /** The repository's own AGENTS.md at the top (Devin CLI reads it too), left as it is. */
  beside: string[];
}

/**
 * Write the brief, in the Devin CLI format, where Devin CLI reads project rules, and keep it out of git
 * (`info/exclude`, as for the other agents). Devin CLI (npm `devin` 3000.18.2; docs.devin.ai/cli, Rules & AGENTS.md)
 * reads the project's AGENTS.md (and AGENTS.local.md, AGENT.md, .windsurfrules, CLAUDE.md) and rules under
 * `.devin/rules/*.md` (frontmatter `trigger: always_on` puts a rule in every session's context) and
 * `.devin/global_rules.md`, at the workspace root when a session starts; `.devin/` is preferred over `.windsurf/`:
 * - no `.devin/rules/baton-handoff.md` of the person's (none, or one Baton wrote: {@link HANDOFF_MARK} in its first
 *   lines): the brief is that file, read beside the repository's own AGENTS.md, which stays as it is;
 * - the person's own (any letter case of the folder or the file, as a case-insensitive disk would read it), or a
 *   symlinked `.devin` or `.devin/rules`: {@link DEVIN_FALLBACK}, a plain file; the caller says how to have Devin CLI
 *   read it.
 * A file of the chosen name that git tracks, or one Baton did not write, is left alone (an error says so, and the
 * brief is printed).
 */
export async function writeDevinContext(repoDir: string, text: string): Promise<DevinContextResult> {
  const repo = await topOf(repoDir);
  const ours = (t: string): boolean => carriesMark(t, HANDOFF_MARK);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  const why = 'The handoff brief `baton resume` writes for Devin CLI (never committed)';
  const names = await readdir(repo).catch(() => [] as string[]);
  // AGENTS.md in any letter case: on a case-insensitive disk Devin CLI reads any of them.
  const top = names.find((n) => n.toLowerCase() === 'agents.md');
  const topText = top ? await readFile(path.join(repo, top), 'utf8').catch(() => undefined) : undefined;
  const beside = top && topText !== undefined && !ours(topText) ? [top] : [];
  // `.devin/rules/baton-handoff.md` in any letter case of the folder or the file.
  const ruleDir = names.find((n) => n.toLowerCase() === '.devin');
  const ruleDirPath = path.join(repo, ruleDir ?? '.devin');
  const ruleDirLink = await lstat(ruleDirPath).then((st) => st.isSymbolicLink()).catch(() => false);
  const rulesPath = path.join(ruleDirPath, 'rules');
  const rulesLink = await lstat(rulesPath).then((st) => st.isSymbolicLink()).catch(() => false);
  const entries = ruleDirLink || rulesLink ? [] : await readdir(rulesPath).catch(() => [] as string[]);
  const existing = entries.find((n) => n.toLowerCase() === 'baton-handoff.md');
  let free = !ruleDirLink && !rulesLink && !(await tracked(repo, DEVIN_RULES));
  if (existing) {
    const existingText = await readFile(path.join(rulesPath, existing), 'utf8').catch(() => undefined);
    if ((existingText !== undefined && !ours(existingText)) || (await tracked(repo, `${ruleDir ?? '.devin'}/rules/${existing}`))) free = false;
  }
  if (free) {
    const fileName = existing ?? 'baton-handoff.md';
    const rel = `${ruleDir ?? '.devin'}/rules/${fileName}`;
    const file = path.join(repo, ...rel.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'rules', excluded: await excludeFromGit(repo, rel, why), beside };
  }
  const fallback = await readFile(path.join(repo, ...DEVIN_FALLBACK.split('/')), 'utf8').catch(() => undefined);
  if ((fallback === undefined || ours(fallback)) && !(await tracked(repo, DEVIN_FALLBACK))) {
    const file = path.join(repo, ...DEVIN_FALLBACK.split('/'));
    await writeInRepo(repo, file, body);
    return { file, via: 'file', excluded: await excludeFromGit(repo, DEVIN_FALLBACK, why), beside };
  }
  throw new Error(`This repository has a ${DEVIN_RULES} that Baton did not write (or git tracks it) and a ${DEVIN_FALLBACK} the same; Baton overwrites neither. The brief is printed below instead.`);
}

export interface AiderHandoffResult {
  /** The file the brief is in ({@link AIDER_HANDOFF}). */
  file: string;
  /** Its path is listed in `.git/info/exclude`. */
  excluded: boolean;
  /** The `.aider.conf.yml` Baton made (or made again) so a new Aider reads the brief: absolute path. */
  conf?: string;
  /** Why Baton did not make one: the repository's own `.aider.conf.yml`, or a `read:` in the home folder's, or one that git tracks. */
  confSkipped?: string;
  /** What a person types in a running Aider to load the brief. */
  command: string;
}

/** `/read` takes quoted names (`parse_quoted_filenames` in Aider's `commands.py`): a name with a space is double-quoted. */
const readCommand = (rel: string): string => `/read ${/\s/.test(rel) ? `"${rel}"` : rel}`;

/** The home folder Aider looks in for `.aider.conf.yml` (`Path.home()`); `BATON_AIDER_HOME` replaces it (tests). */
const aiderHome = (env: NodeJS.ProcessEnv): string => env.BATON_AIDER_HOME || env.HOME || env.USERPROFILE || os.homedir();

/**
 * Write the brief where Aider can be told to read it, and keep it out of git (`info/exclude`, as for
 * the other agents). Aider reads no instruction file on its own: a file is in its chat, read-only, when
 * named by `--read`, `/read`, or `read:` in a `.aider.conf.yml` (the home folder's, the repository's
 * top, the current folder's, loaded in that order, later ones taking priority; Aider v0.86.2 docs
 * `config/aider_conf.md`, `usage/conventions.md`). So the brief is {@link AIDER_HANDOFF}, never one of
 * the repository's own files, and:
 *
 * - no `.aider.conf.yml` at the top of the checkout (git tracks none, the home folder's has no `read:`
 *   that a new one would replace): Baton makes one (first line {@link AIDER_CONF_MARK}, kept out of git)
 *   with `read:` naming the brief by its absolute path, so the next `aider` started in the repository
 *   loads it;
 * - one Baton made earlier: made again (the same);
 * - the repository's own (or a home `read:`): left exactly as it is; `confSkipped` says why, and the
 *   person types the `/read` command, or starts `aider --read .baton/handoff.md`.
 *
 * A file of the brief's name that git tracks, or one Baton did not write, is left alone (an error says so).
 */
export async function writeAiderHandoff(repoDir: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<AiderHandoffResult> {
  const repo = await topOf(repoDir);
  const file = path.join(repo, ...AIDER_HANDOFF.split('/'));
  if (await tracked(repo, AIDER_HANDOFF)) throw new Error(`${AIDER_HANDOFF} is tracked by git in this repository; Baton does not overwrite it. The brief is printed below instead.`);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined && !carriesMark(existing, HANDOFF_MARK)) {
    throw new Error(`${AIDER_HANDOFF} is already here and Baton did not write it; Baton does not overwrite it. The brief is printed below instead.`);
  }
  await writeInRepo(repo, file, text.endsWith('\n') ? text : `${text}\n`);
  const excluded = await excludeFromGit(repo, AIDER_HANDOFF, 'The handoff brief `baton resume` writes for Aider (never committed)');
  const result: AiderHandoffResult = { file, excluded, command: readCommand(AIDER_HANDOFF) };
  const confRel = '.aider.conf.yml';
  const conf = path.join(repo, confRel);
  const own = await readFile(conf, 'utf8').catch(() => undefined);
  if (own !== undefined && !own.startsWith(AIDER_CONF_MARK)) {
    result.confSkipped = `this repository has its own ${confRel}, which Baton does not edit`;
    return result;
  }
  if (own === undefined) {
    if (await tracked(repo, confRel)) {
      result.confSkipped = `${confRel} is tracked by git here, and Baton does not edit it`;
      return result;
    }
    const home = await readFile(path.join(aiderHome(env), confRel), 'utf8').catch(() => '');
    if (/^read:/m.test(home)) {
      result.confSkipped = `your ${confRel} in the home folder sets "read:", which a new one in the repository would replace`;
      return result;
    }
  }
  const quoted = `'${file.replace(/'/g, "''")}'`;
  await writeInRepo(repo, conf, `${AIDER_CONF_MARK}\nread: [${quoted}]\n`);
  if (own === undefined) result.excluded = (await excludeFromGit(repo, confRel, 'Aider config `baton resume` made to load its handoff brief (never committed)')) && excluded;
  result.conf = conf;
  return result;
}

const AGENT_NAME = /^[A-Za-z0-9][\w.-]{0,39}$/;

/**
 * The agent a pickup is recorded as when the person named none (no `--agent`, BATON_AGENT or
 * agent in the config): the agent running the command ({@link callingAgent}); else the agent the
 * handoff was addressed to for this user (`me/codex` in its address), or, when the address names
 * no person, the agent its brief was meant for (`--to codex`); else `cli`. A handoff addressed to
 * someone else's agent says nothing about who picked it up.
 */
export function receivingAgent(o: { user: string; to?: string; target?: string; env?: NodeJS.ProcessEnv }): string {
  const calling = callingAgent(o.env);
  if (calling) return calling;
  const entries = (o.to ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  const me = o.user.toLowerCase();
  for (const e of entries) {
    const m = /^([^/@]+)\/([^/@]+)/.exec(e);
    if (m && m[1]!.toLowerCase() === me && AGENT_NAME.test(m[2]!)) return m[2]!;
  }
  if (o.target && AGENT_NAME.test(o.target) && !entries.some((e) => e.includes('/'))) return o.target;
  return 'cli';
}

/** The note a resume acknowledges the handoff with, so the sender sees how it went. */
export function resumeAckNote(result: ResumeResult): string {
  if (result.in_place) return `picked up in place on ${result.branch}: the checkout already had the sender's files (working tree matches the sender)`;
  return `resumed on branch ${result.branch}: ${result.commits} commit(s), ${result.files} file(s); ${result.matches ? 'working tree matches the sender' : 'working tree differs from the sender'}`;
}

/** What happened, for a person or an agent: a headline, then one line per fact. */
export function resumeSummary(what: string, from: string, result: ResumeResult, senderTree: string): string[] {
  if (result.in_place) {
    return [
      `Picked up ${what} from ${from} in place, on ${result.branch}.`,
      `This checkout already has the sender's files, byte for byte (tree ${result.tree.slice(0, 12)}); nothing was rebuilt.`,
    ];
  }
  return [
    `Resumed ${what} from ${from} on branch ${result.branch}.`,
    `${result.commits} commit(s) applied, ${result.files} uncommitted file(s) restored.`,
    result.matches
      ? `The working tree matches the sender's byte for byte (tree ${result.tree.slice(0, 12)}).`
      : `The working tree does NOT match the sender's (tree ${result.tree.slice(0, 12)} vs ${senderTree.slice(0, 12)}); check before building on it.`,
  ];
}

/** How to give this machine a git identity (printed when a resume is refused for want of one). */
export const SET_GIT_IDENTITY = 'git config --global user.name "Your Name" && git config --global user.email "you@example.com"';

/**
 * Rebuild the sender's working tree in `repoDir` on a new branch. A checkout whose files are
 * already the sender's (the same folder, on one machine) is picked up in place, untouched.
 * Otherwise refuses a checkout with uncommitted changes, and never fetches from anywhere but `origin`.
 */
export async function resumeHandoff(repoDir: string, captured: CapturedState, branch: string, opts: ResumeOptions = {}): Promise<ResumeResult> {
  const { state, commitsPatch, workPatch } = captured;
  const repo = await maybe(repoDir, ['rev-parse', '--show-toplevel']);
  if (!repo) throw new Error((await repoDirIssue(repoDir)) ?? `${repoDir} is not inside a git checkout. Clone ${state.remote || 'the repository'} first.`);
  const warnings: string[] = [];
  const here = cleanRemote(await maybe(repo, ['remote', 'get-url', 'origin']));
  if (state.remote && here && !sameRemote(state.remote, here)) {
    warnings.push(`This checkout's origin (${here}) is not the sender's (${state.remote}).`);
  }
  // One machine, one folder: Claude Code worked here and Codex picks up here. The files are
  // already the sender's (the secret-looking ones it left out are left out of the comparison
  // too), so there is nothing to rebuild: say so instead of refusing the uncommitted changes.
  const current = await snapshot(repo, state.skipped, false);
  if (current.tree === state.tree) {
    const onBranch = (await maybe(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])) || 'HEAD';
    return { branch: onBranch, commits: 0, files: 0, matches: true, tree: current.tree, warnings, in_place: true };
  }
  if ((await git(repo, ['status', '--porcelain'])).stdout.trim()) {
    throw new Error(
      `This checkout has uncommitted changes that are not the handoff's (its files hash to ${current.tree.slice(0, 12)}, the sender's to ${state.tree.slice(0, 12)}). ` +
        'Commit or stash them, or resume in a separate folder of the same repository: ' +
        `git worktree add ../${path.basename(repo)}-resume && cd ../${path.basename(repo)}-resume, then run resume there.`,
    );
  }
  if (await maybe(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) {
    throw new Error(`Branch ${branch} already exists. Pass --branch <new-name>.`);
  }
  let found = (await git(repo, ['cat-file', '-e', `${state.base}^{commit}`], { okCodes: [1, 128] })).code === 0;
  if (!found && here) {
    await git(repo, ['fetch', '--quiet', 'origin'], { okCodes: [1, 128] });
    found = (await git(repo, ['cat-file', '-e', `${state.base}^{commit}`], { okCodes: [1, 128] })).code === 0;
  }
  if (!found) {
    throw new Error(`Commit ${state.base.slice(0, 12)} is not in this checkout or its origin. The sender needs to push ${state.base_ref || 'it'} first.`);
  }
  // Replaying commits needs a committer. Check before touching anything: on a machine with no
  // git identity `git am` used to fail half-way ("Committer identity unknown") and roll back.
  let committerEnv: NodeJS.ProcessEnv | undefined;
  let committer: string | undefined;
  if (commitsPatch && (await git(repo, ['var', 'GIT_COMMITTER_IDENT'], { okCodes: [1, 128] })).code !== 0) {
    const fallback = opts.fallbackCommitter;
    if (!fallback) {
      throw new Error(`This machine has no git identity, so git cannot commit the ${state.commits} rebuilt commit(s). Set one, then run resume again: ${SET_GIT_IDENTITY}`);
    }
    committerEnv = { GIT_COMMITTER_NAME: fallback.name, GIT_COMMITTER_EMAIL: fallback.email };
    committer = `${fallback.name} <${fallback.email}>`;
    warnings.push(
      `This machine has no git identity, so the rebuilt commit(s) name ${committer} as committer (the authors are the sender's). To commit as yourself from now on: ${SET_GIT_IDENTITY}`,
    );
  }
  const before = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  await git(repo, ['switch', '--quiet', '-c', branch, state.base]);
  try {
    if (commitsPatch) {
      const am = await git(repo, ['am', '--quiet', '--keep-cr', '--committer-date-is-author-date'], { input: commitsPatch, env: committerEnv, okCodes: [1, 128] });
      if (am.code !== 0) {
        await git(repo, ['am', '--abort'], { okCodes: [1, 128] });
        throw new Error(`The commits did not apply: ${(am.stderr || am.stdout).trim().split('\n').slice(0, 3).join(' ')}`);
      }
    }
    if (workPatch) {
      const applied = await git(repo, ['apply', '--binary', '--whitespace=nowarn', '-'], { input: workPatch, okCodes: [1, 128] });
      if (applied.code !== 0) throw new Error(`The uncommitted changes did not apply: ${applied.stderr.trim().split('\n').slice(0, 3).join(' ')}`);
    }
  } catch (err) {
    // Leave the checkout as it was: back to the old branch, new branch removed.
    await git(repo, ['reset', '--quiet', '--hard'], { okCodes: [1, 128] });
    await git(repo, ['clean', '-fdq'], { okCodes: [1, 128] });
    await git(repo, ['switch', '--quiet', before === 'HEAD' ? state.base : before], { okCodes: [1, 128] });
    await git(repo, ['branch', '-D', '--quiet', branch], { okCodes: [1, 128] });
    throw err;
  }
  const { tree } = await snapshot(repo, [], false);
  if (tree !== state.tree) warnings.push(`The rebuilt working tree (${tree.slice(0, 12)}) differs from the sender's (${state.tree.slice(0, 12)}).`);
  return { branch, commits: state.commits, ...(committer ? { committer } : {}), files: state.files.length, matches: tree === state.tree, tree, warnings };
}
