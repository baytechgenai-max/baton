import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PiSession, piHeader, piFolderName, readPiSession } from './pi-session.js';
import { folderAliases } from './session.js';
import type { SessionFile, SessionRecord } from './session.js';

/**
 * Janus sessions (github.com/janus-sh/Janus, the coding agent `janus`) for a handoff brief. Janus is a fork of the pi
 * engine: it ships pi (`@earendil-works/pi-coding-agent` 1.6.1 in Janus v0.3.2) as its engine and keeps its session
 * files in pi's own format, under Janus's own home and config folder.
 *
 * Written for Baton from Janus's public source at tag `v0.3.2` (commit acf2763, Dec 2026): `lib/main.mjs`,
 * `lib/engine.mjs`, `lib/home.mjs`, `lib/setup.mjs`, `extension/janus.mjs`, and the engine it depends on,
 * `@earendil-works/pi-coding-agent` 1.6.1 (`dist/config.js` `getAgentDir`/`ENV_AGENT_DIR`, `dist/main.js` session-dir
 * precedence, `dist/core/session-manager.js`, `dist/core/resource-loader.js`, `dist/extensions/mcp/config.js`,
 * `docs/{sessions,session-format,environment-variables,mcp}.md`). Janus was not installed or run and no session was
 * captured; the fixtures in the tests are written from the shapes below.
 *
 * - Where: `<agent dir>/sessions/--<encoded cwd>--/<timestamp>_<session id>.jsonl`, the pi engine's layout. Janus's
 *   home is `$JANUS_HOME` else `~/.janus` (a `JANUS_HOME=~/x` is expanded by the engine; the old name `ANUS_HOME` is
 *   adopted when `JANUS_HOME` is unset, `lib/home.mjs` `adoptOldEnv`), and the agent dir is
 *   `$JANUS_CODING_AGENT_DIR` (set by `lib/main.mjs` to the home's `agent` folder when unset; `~` expanded, a
 *   relative one from where janus runs), else `<home>/agent` (`~/.janus/agent`). `$BATON_JANUS_DIR` (Baton's own
 *   setting, for tests and unusual installs) replaces the agent dir. `$JANUS_CODING_AGENT_SESSION_DIR` (the engine's
 *   `JANUS_CODING_AGENT_SESSION_DIR`, named from the front package's `piConfig.name`), the `sessionDir` setting (the
 *   project's `.janus/settings.json` over the agent dir's `settings.json`) and `--session-dir` each name another
 *   folder, whose session files are taken when their header `cwd` is the checkout. On first start after the rename
 *   Janus copies `~/.anus` to `~/.janus` (never moved), so the new home holds the old sessions too.
 * - The files are pi's JSONL (see pi-session.ts): header `{ type: "session", version, id, timestamp, cwd,
 *   parentSession? }`, tree entries in versions 2 and 3, `message` entries with `user`, `assistant` (text, thinking,
 *   toolCall) and `toolResult` messages, and `/fork` or `/clone` copies naming their source in `parentSession`.
 * - Tools: the engine's own — `edit` and `write` (files, when the result is not an error), `bash` and `powershell`
 *   (runs, with the same end-of-run texts), `read`, `grep`, `find` and `ls` (not file changes). Janus adds no tool of
 *   its own; its extension adds `/help` and `/free` commands and a provider (`janus/free`), and rewrites a `bash`
 *   command that calls `git commit` to add the trailer `Co-Authored-By: Janus <janus-sh@users.noreply.github.com>`
 *   (`lib/coauthor.mjs`; the session records the command it ran). pi's own extensions may add to-do or question tools:
 *   their calls count as tool calls, as in pi.
 */

type Env = Record<string, string | undefined>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const homeOf = (env: Env, platform: NodeJS.Platform): string => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();

/** pi's `normalizePath`: `~` and `~/` (and `~\` on Windows) to the home folder, `file://` URLs to paths; anything else as written. */
function expandTilde(value: string, home: string, platform: NodeJS.Platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (value === '~') return home;
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) return p.join(home, value.slice(2));
  if (/^file:\/\//.test(value)) {
    try {
      return fileURLToPath(value);
    } catch {
      return value;
    }
  }
  return value;
}

/** Janus's home folder: `$JANUS_HOME` (as `lib/main.mjs` takes it; `$ANUS_HOME` when that is unset), else `~/.janus`. */
export function janusHome(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = homeOf(env, platform);
  const given = str(env.JANUS_HOME) ?? str(env.ANUS_HOME);
  if (given) {
    const dir = expandTilde(given, home, platform);
    return p.isAbsolute(dir) ? dir : p.resolve(cwd, dir);
  }
  return p.join(home, '.janus');
}

/**
 * Janus's agent folder: `$BATON_JANUS_DIR` (Baton's own; built for a test, it takes this process's when the
 * environment names no home folder of its own, so it never reaches the real ~/.janus), else `$JANUS_CODING_AGENT_DIR`
 * (`~` expanded; a relative one from where janus runs), else `<JANUS_HOME>/agent` (`~/.janus/agent`). Sessions live in
 * its `sessions/` folder and its MCP file is `mcp.json` there.
 */
export function janusAgentDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ours = env.BATON_JANUS_DIR || (env.HOME || env.USERPROFILE ? undefined : process.env.BATON_JANUS_DIR);
  if (ours) return p.isAbsolute(ours) ? ours : p.resolve(cwd, ours);
  const home = homeOf(env, platform);
  const given = str(env.JANUS_CODING_AGENT_DIR);
  if (given) {
    const dir = expandTilde(given, home, platform);
    return p.isAbsolute(dir) ? dir : p.resolve(cwd, dir);
  }
  return p.join(janusHome(env, platform, cwd), 'agent');
}

/** The folder name pi's engine gives a work folder's sessions: `--<path without its leading separator, / \ : as ->--`. */
export function janusFolderName(dir: string, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return `--${p.resolve(dir).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
}

/** The `sessionDir` a settings.json names, or undefined. */
async function settingSessionDir(file: string): Promise<string | undefined> {
  try {
    const data = obj(JSON.parse(await fs.readFile(file, 'utf8')));
    return str(data.sessionDir);
  } catch {
    return undefined;
  }
}

/**
 * Where Janus keeps sessions for the checkout: the folder `$JANUS_CODING_AGENT_SESSION_DIR` or the `sessionDir`
 * setting names (the project's `.janus/settings.json` over the agent dir's `settings.json`), else
 * `<agent dir>/sessions`. A named folder holds the session files directly (`custom` true); the default one has a
 * `--<encoded cwd>--` sub-folder per folder.
 */
export async function janusSessionDir(root: string | string[], env: Env = process.env, platform: NodeJS.Platform = process.platform): Promise<{ dir: string; custom: boolean }> {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const first = path.resolve(Array.isArray(root) ? root[0]! : root);
  const home = homeOf(env, platform);
  const given = str(env.JANUS_CODING_AGENT_SESSION_DIR);
  if (given) {
    const dir = expandTilde(given, home, platform);
    return { dir: p.isAbsolute(dir) ? dir : p.resolve(first, dir), custom: true };
  }
  const agent = janusAgentDir(env, platform, first);
  for (const r of Array.isArray(root) ? root : [root]) {
    const project = await settingSessionDir(path.join(path.resolve(r), '.janus', 'settings.json'));
    if (project) {
      const dir = expandTilde(project, home, platform);
      return { dir: p.isAbsolute(dir) ? dir : p.resolve(first, dir), custom: true };
    }
  }
  const fromAgent = await settingSessionDir(path.join(agent, 'settings.json'));
  if (fromAgent) {
    const dir = expandTilde(fromAgent, home, platform);
    return { dir: p.isAbsolute(dir) ? dir : p.resolve(first, dir), custom: true };
  }
  return { dir: path.join(agent, 'sessions'), custom: false };
}

export interface JanusHeader {
  version: number;
  id?: string;
  cwd?: string;
  parentSession?: string;
}

/** A Janus session file's header (its first line), or undefined when the file is not a pi-format session. */
export async function janusHeader(file: string): Promise<JanusHeader | undefined> {
  return piHeader(file);
}

/** The session id in a session file's name (`<timestamp>_<id>.jsonl`, the timestamp's `:` and `.` turned into `-`). */
const idFromName = (file: string): string => {
  const base = path.basename(file).replace(/\.jsonl$/, '');
  const i = base.indexOf('_');
  return i === -1 ? base : base.slice(i + 1);
};

const samePath = (a: string, b: string, platform: NodeJS.Platform): boolean => {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const x = p.resolve(a);
  const y = p.resolve(b);
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/**
 * The Janus sessions that ran in `root` or a folder inside it, newest first: the files in the `--<encoded folder>--`
 * folders of the checkout as given and its real path (under `<agent dir>/sessions`), or the files directly in the
 * folder `$JANUS_CODING_AGENT_SESSION_DIR` / the `sessionDir` setting names, each taken when its header names the
 * checkout.
 */
export async function findJanusSessions(root: string | string[], env: NodeJS.ProcessEnv = process.env): Promise<SessionFile[]> {
  const roots = folderAliases(root);
  const { dir, custom } = await janusSessionDir(root, env);
  const found: SessionFile[] = [];
  const seen = new Set<string>();
  const add = async (file: string, fallbackCwd: string, requireCwd: boolean): Promise<void> => {
    if (seen.has(file)) return;
    seen.add(file);
    const header = await janusHeader(file);
    if (!header) return;
    if (requireCwd) {
      // A named session folder holds every project's sessions: only those whose header names the checkout are its own.
      if (!header.cwd || !roots.some((r) => samePath(header.cwd!, r, process.platform))) return;
    }
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return;
    found.push({ agent: 'janus', id: header.id ?? idFromName(file), file, modified: stat.mtimeMs, cwd: header.cwd ?? fallbackCwd });
  };
  if (custom) {
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (name.endsWith('.jsonl')) await add(path.join(dir, name), roots[0]!, true);
    }
  } else {
    const dirs = new Map<string, string>();
    for (const r of roots) dirs.set(piFolderName(r), r);
    for (const [folder, r] of dirs) {
      const at = path.join(dir, folder);
      for (const name of await fs.readdir(at).catch(() => [] as string[])) {
        if (name.endsWith('.jsonl')) await add(path.join(at, name), r, false);
      }
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

/**
 * A Janus session file named on the command line (or dragged in): its id and work folder from its header, when the
 * file sits in a Janus sessions folder — `<agent dir>/sessions`, `$JANUS_CODING_AGENT_SESSION_DIR` or a
 * `sessionDir`. A pi session file is the same format; the folder tells them apart, and a file elsewhere is left to
 * pi's reader.
 */
export async function janusSessionFile(file: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id?: string; cwd?: string } | undefined> {
  const header = await janusHeader(file);
  if (!header) return undefined;
  const abs = path.resolve(file);
  const places: string[] = [path.join(janusAgentDir(env), 'sessions')];
  const p = path;
  let inJanus = places.some((d) => abs.startsWith(p.resolve(d) + p.sep));
  if (!inJanus) {
    // A named folder: `$JANUS_CODING_AGENT_SESSION_DIR`, or the `sessionDir` of the checkout as given by the file's own cwd.
    const named: string[] = [];
    const home = homeOf(env, process.platform);
    const given = str(env.JANUS_CODING_AGENT_SESSION_DIR);
    if (given) {
      const dir = expandTilde(given, home, process.platform);
      named.push(p.isAbsolute(dir) ? dir : p.resolve(header.cwd ?? process.cwd(), dir));
    }
    if (header.cwd) {
      const project = await settingSessionDir(path.join(path.resolve(header.cwd), '.janus', 'settings.json'));
      if (project) {
        const dir = expandTilde(project, home, process.platform);
        named.push(p.isAbsolute(dir) ? dir : p.resolve(path.resolve(header.cwd), dir));
      }
    }
    const fromAgent = await settingSessionDir(path.join(janusAgentDir(env), 'settings.json'));
    if (fromAgent) {
      const dir = expandTilde(fromAgent, home, process.platform);
      named.push(p.isAbsolute(dir) ? dir : p.resolve(header.cwd ?? process.cwd(), dir));
    }
    inJanus = named.some((d) => path.dirname(abs) === p.resolve(d));
  }
  if (!inJanus) return undefined;
  return { ...(header.id ? { id: header.id } : {}), ...(header.cwd ? { cwd: header.cwd } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading one session

/** Parse a whole Janus session file held in memory (a forked session's copies are not told apart here: use readJanusSession). */
export function parseJanusSession(text: string, cwd?: string): SessionRecord {
  const parser = new PiSession(cwd, { agent: 'janus' });
  for (const line of text.split('\n')) if (line.trim()) parser.line(line);
  return parser.finish();
}

/** Read a Janus session: its JSONL file, read as pi's; entries copied from the session in its header's `parentSession` are left out. */
export async function readJanusSession(session: SessionFile): Promise<SessionRecord> {
  return readPiSession({ ...session, agent: 'janus' });
}
