import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { ClaudeSession, folderAliases, within } from './session.js';
import type { SessionFile, SessionRecord } from './session.js';
import { qoderFolderName } from './qoder-session.js';

/**
 * Qoder CLI CN sessions (the Chinese build of Qoder CLI, `qoderclicn` / `qodercn`, npm package
 * `@qodercn-ai/qoderclicn` 1.2.3) for a handoff brief, read from the JSONL transcript it writes for each session.
 *
 * Written for Baton from the published bundle `@qodercn-ai/qoderclicn@1.2.3` (`bundle/qoderclicn.js`): the brand
 * configuration (`cn` in the bundle: `BRAND_USER_CONFIG_DIR_NAME: ".qoder-cn"`, `BRAND_PROJECT_CONFIG_DIR_NAME:
 * ".qoder"`, `BRAND_ENV_PREFIX: "QODERCN_"`, `BRAND_CLI_IDENTIFICATION_ENV_VAR: "QODERCN_CLI"`, `BRAND_CLI_BIN:
 * "qoderclicn"`, `BRAND_MCP_CLIENT_NAME: "qoderclicn"`), the path helpers `ZPe`/`lI`/`BE`/`OEn`/`s7A` (projects
 * folder, session file, state.json), `Dg` (the project folder name), `si` (the user configuration folder), the
 * transcript reader and writer (Claude Code's JSONL shape), the tool schemas (Write, Edit, Bash, TodoWrite,
 * AskUserQuestion, ...), `QODERCN_CLI` in the environment of every tool subprocess (`beforeSanitization`), and the
 * memory loader (`AGENTS.md`, `AGENTS.override.md`, `AGENTS.local.md`, `.qoder/rules/**\/*.md`). Qoder CLI CN was
 * not installed or run and no session was captured; the fixtures in the tests are written from the shapes below.
 *
 * The CN build is the same program as Qoder CLI (`@qoder-ai/qodercli` 1.2.3, read in {@link qoderHome}) with a
 * different brand configuration, so most of this file mirrors `qoder-session.ts`. What differs:
 * - Home: `$QODERCN_CONFIG_DIR` when set (resolved against the working folder), else `$QODERCN_CLI_HOME` (or the
 *   home folder) joined with `$QODERCN_CONFIG_DIR_NAME` when set, else `.qoder-cn` (`si` + the brand's user config
 *   folder name): `~/.qoder-cn` by default on every platform (also on Windows). `$BATON_QODERCN_DIR` (Baton's own
 *   setting, for tests and unusual installs) names the configuration folder itself.
 * - Process marker: `QODERCN_CLI=1` in every shell and MCP server the CLI starts (`beforeSanitization`), where Qoder
 *   CLI sets `QODER_CLI=1`; the MCP client name is `qoderclicn` (Qoder CLI's is `qodercli`).
 * - Everything in the project is shared with Qoder CLI: the project configuration folder is still `.qoder` (rules
 *   `.qoder/rules/**\/*.md`, project MCP servers `.qoder/settings.local.json`, `.qoder/settings.json` and
 *   `.mcp.json`), and the project memory files are the same `AGENTS.md`, `AGENTS.local.md`, `AGENTS.override.md`.
 *
 * - Where: `<config dir>/projects/<folder>/<session id>.jsonl` (`BE(projectRoot, sessionId)`). `<folder>` is the
 *   project root with every character outside `A-Za-z0-9` turned into `-` (`Dg`); a name over 200 characters keeps
 *   its first 200, a `-`, and the base-36 of its djb2 hash (`h = 33*h ^ charCode`). Unlike Claude Code's folder name
 *   it is not lower-cased. Beside the transcript: `<session id>/state.json` (Qoder's own session state, some segments
 *   encrypted; never read), `<session id>/compression-v2/state.json`, and sub-agent transcripts
 *   `<session id>/subagents/agent-<n>.jsonl` (not listed).
 * - The transcript is Claude Code's JSONL shape: one entry per line, `type` `user` / `assistant` / `system` /
 *   `attachment` / `summary` / `custom-title` / `ai-title` / `last-prompt` / `tag` / ... (`user` and `assistant`
 *   carry `uuid`, `parentUuid`, `isSidechain`, `cwd`, `sessionId`, `timestamp`, `message: { role, content }`,
 *   `toolUseResult`, `isMeta`, `isCompactSummary`, `isVisibleInTranscriptOnly`; `sourceToolAssistantUUID` on tool
 *   results). Sub-agent turns inside a file are `isSidechain: true` and are not the session's own. Qoder CLI CN's
 *   tools have Claude Code's names and inputs: `Write { file_path, content }`, `Edit { file_path, old_string,
 *   new_string, replace_all? }`, `NotebookEdit { notebook_path, ... }` (`toolUseResult.type` `create` for a new
 *   file), `Bash { command }` (`is_error`, the text "Exit code N"; the result object carries `exitCode`),
 *   `TodoWrite { todos: [{ content, activeForm, status }] }`, `AskUserQuestion { questions: [{ question, ... }] }`,
 *   `TaskCreate` / `TaskUpdate`; `Read`, `Glob`, `Grep`, `WebFetch`, `WebSearch`, `Agent`, `Skill`, MCP tools
 *   (`mcp__<server>__<tool>`) and the rest are counted as tool calls. {@link ClaudeSession} reads it.
 *
 * What the transcript does not have: the outcome of a call whose result never came (the session ended while it ran),
 * the files an MCP server changed, and the auto-memory Qoder keeps in its encrypted state.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

/** The home folder of the account running Baton (the `HOME`/`USERPROFILE` Qoder CLI CN would see). */
const homeOf = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string =>
  (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/**
 * Qoder CLI CN's user configuration folder: `$BATON_QODERCN_DIR` when set (Baton's own setting), else
 * `$QODERCN_CONFIG_DIR` (resolved against the working folder), else `($QODERCN_CLI_HOME or the home folder)/<name>`
 * where `<name>` is `$QODERCN_CONFIG_DIR_NAME` when set, else `.qoder-cn` (`si` in `@qodercn-ai/qoderclicn` 1.2.3).
 */
export function qodercnHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (str(env.BATON_QODERCN_DIR)) return p.resolve(env.BATON_QODERCN_DIR!);
  if (str(env.QODERCN_CONFIG_DIR)) return p.resolve(env.QODERCN_CONFIG_DIR!);
  const base = str(env.QODERCN_CLI_HOME) ?? homeOf(env, platform);
  const name = str(env.QODERCN_CONFIG_DIR_NAME) ?? '.qoder-cn';
  return p.join(base, name);
}

/**
 * The folder name Qoder CLI CN files a project's sessions under: the same `Dg` as Qoder CLI (the project root with
 * every character outside `A-Za-z0-9` turned into `-`; over 200 characters, the first 200, `-`, and the base-36 of
 * the djb2 hash of the whole path). Case is kept.
 */
export const qodercnFolderName = qoderFolderName;

/** The folder holding every project's sessions: `<home>/projects`. */
export function qodercnProjectsDir(home: string): string {
  return path.join(home, 'projects');
}

/** The folder Qoder CLI CN files `projectRoot`'s sessions under: `<home>/projects/<folder>`. */
export function qodercnProjectDir(home: string, projectRoot: string): string {
  return path.join(qodercnProjectsDir(home), qoderFolderName(projectRoot));
}

/** One session's transcript: `<home>/projects/<folder>/<session id>.jsonl` (`BE`). */
export function qodercnSessionFile(home: string, projectRoot: string, sessionId: string): string {
  return path.join(qodercnProjectDir(home, projectRoot), `${sessionId}.jsonl`);
}

/** One session's state file beside the transcript: `<home>/projects/<folder>/<session id>/state.json` (`s7A`). */
export function qodercnStateFile(home: string, projectRoot: string, sessionId: string): string {
  return path.join(qodercnProjectDir(home, projectRoot), sessionId, 'state.json');
}

/** The first `cwd` in a transcript's first 256 KB, when it has one. */
async function firstCwd(file: string): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    const complete = bytesRead < buf.length ? lines : lines.slice(0, -1);
    for (const line of complete) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as Record<string, unknown>;
        if (e.type === 'user' || e.type === 'assistant' || e.type === 'system') return str(e.cwd);
      } catch {
        continue;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Parse a Qoder CLI CN transcript held in memory (tests, small files): Claude Code's JSONL shape, with the agent set to `qodercn`. */
export function parseQodercnSession(text: string, cwd?: string): SessionRecord {
  const parser = new ClaudeSession();
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  const rec = parser.finish();
  rec.agent = 'qodercn';
  rec.cwd ??= cwd;
  return rec;
}

/** Read a Qoder CLI CN transcript from disk, one line at a time, with {@link ClaudeSession}. */
export async function readQodercnSession(session: SessionFile): Promise<SessionRecord> {
  const parser = new ClaudeSession();
  const lines = createInterface({ input: createReadStream(session.file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) if (line) parser.line(line);
  const rec = parser.finish();
  rec.agent = 'qodercn';
  rec.id ||= session.id;
  rec.cwd ??= session.cwd;
  return rec;
}

/**
 * The Qoder CLI CN session a file path names, when it is one: a `.jsonl` filed under `<qodercn home>/projects/<folder>/`
 * (not in a `<session id>/` sub-folder: sub-agent transcripts and state folders are not sessions).
 */
export async function qodercnSessionAt(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id: string; cwd?: string } | undefined> {
  if (!file.toLowerCase().endsWith('.jsonl')) return undefined;
  const projects = path.resolve(qodercnProjectsDir(qodercnHome(env)));
  const folder = path.dirname(path.resolve(file));
  if (path.dirname(folder) !== projects) return undefined;
  const id = path.basename(file).slice(0, -'.jsonl'.length);
  if (!id) return undefined;
  const cwd = await firstCwd(file);
  return { id, ...(cwd ? { cwd } : {}) };
}

/**
 * The Qoder CLI CN sessions that ran in `root` or a folder inside it, newest first: `<home>/projects/<folder>/*.jsonl`,
 * `<folder>` the name {@link qodercnFolderName} gives each of the folder's aliases (its path, real path, and on macOS
 * with and without `/private`). The folder name keeps case; a folder differing only in case is tried when the exact
 * name is missing (Windows drive letters), and the transcript's own `cwd` must then be inside `root`. Sub-agent
 * transcripts live in a `<session id>/` sub-folder and are not listed.
 */
export async function findQodercnSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const home = qodercnHome(env);
  const projects = qodercnProjectsDir(home);
  const names = new Map<string, string>();
  for (const r of roots) names.set(qodercnFolderName(r), r);
  let available: string[] | undefined;
  const found = new Map<string, SessionFile>();
  for (const [name, cwd] of names) {
    let folder = path.join(projects, name);
    let entries = await fs.readdir(folder).catch(() => null);
    let exact = true;
    if (entries === null) {
      available ??= await fs.readdir(projects).catch(() => [] as string[]);
      const match = available.find((n) => n.toLowerCase() === name.toLowerCase());
      if (!match) continue;
      folder = path.join(projects, match);
      entries = await fs.readdir(folder).catch(() => [] as string[]);
      exact = false;
    }
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.jsonl')) continue;
      const file = path.join(folder, entry);
      if (found.has(file)) continue;
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      if (!exact) {
        const own = await firstCwd(file);
        if (own && !roots.some((r) => within(path.resolve(own), r))) continue;
      }
      found.set(file, { agent: 'qodercn', id: entry.slice(0, -'.jsonl'.length), file, modified: stat.mtimeMs, cwd });
    }
  }
  return [...found.values()].sort((a, b) => b.modified - a.modified);
}
