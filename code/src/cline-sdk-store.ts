import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_SQLITE_READER, sqliteQuery, sqliteReader, sqliteTables } from './sqlite-read.js';
import type { Row } from './sqlite-read.js';

/**
 * Where Cline 4.x keeps its own sessions, and how to list and open them: the storage half of the 4.x
 * reader (what a session's messages mean is `ClineSession.sdk` in `cline-session.ts`).
 *
 * Adapted from Vibe Atlas's reader (`backend/src/cline-sdk-store.ts`, same authors, MIT). The layout and
 * shapes come from Cline's public source, github.com/cline/cline, tag `v4.1.30` (commit 9989d14,
 * 2026-12-16, the newest release); Cline was not run and nothing here was captured from a real install.
 * Files, all under `sdk/packages/`:
 *
 * - `shared/src/storage/paths.ts`: `$CLINE_DIR` (else `~/.cline`); the data folder is `$CLINE_DATA_DIR`
 *   else `<clineDir>/data`; the database folder `$CLINE_DB_DATA_DIR` else `<data>/db`; the sessions folder
 *   `$CLINE_SESSION_DATA_DIR` else `<data>/sessions`. The CLI's `--config <dir>` sets the folder inside
 *   its own process (`apps/cli/src/main.ts`): nothing in the environment shows it, so a session kept under
 *   such a folder is not found;
 * - `core/src/services/storage/sqlite-session-store.ts` and `shared/src/db/sqlite-db.ts`: `<db>/sessions.db`
 *   (WAL), a `sessions` table with one row per session: `session_id`, `cwd`, `workspace_root`,
 *   `parent_session_id`, `is_subagent`, `messages_path`, and `started_at` / `ended_at` / `updated_at` as ISO
 *   strings;
 * - `core/src/session/models/session-manifest.ts`, `core/src/services/session-artifacts.ts`: a session's files
 *   are `<sessions>/<id>/<id>.json` (the manifest: `session_id`, `started_at`, `ended_at`, `cwd`,
 *   `workspace_root`, `prompt`, `metadata`), `<id>.messages.json` (the conversation) and one
 *   `<agentId>.messages.json` for each sub-agent beside them;
 * - `core/src/services/session-data.ts`: the messages file is `{ version: 1, updated_at, agent, sessionId,
 *   origin, messages: [...] }`, or a bare array; a message is `{ role, content, ts }`, the content a string
 *   or blocks (`text`, `tool_use { id, name, input }`, `tool_result { tool_use_id, name, content,
 *   is_error }`);
 * - `apps/vscode/src/sdk/sdk-task-history.ts`: a task begun in 3.x and resumed in 4.x becomes a session with
 *   the old task's id; Cline's own list hides the old task then, and so does {@link sdkSessions}'s caller.
 *
 * `$BATON_CLINE_DIR` (ours, for tests and odd installs) names a data folder (`db/sessions.db`, `sessions/`
 * and the 3.x `tasks/` under it); no `CLINE_*` variable is looked at then.
 *
 * The database is read through `sqlite-read.ts`: read-only, `immutable` when it is closed, nothing left
 * beside it. Nothing here writes.
 */

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export interface ClineSdkDirs {
  /** `$CLINE_DATA_DIR`, else `<$CLINE_DIR or ~/.cline>/data`. */
  data: string;
  /** Where `sessions.db` is. */
  db: string;
  /** Where each session's `<id>/` folder is. */
  sessions: string;
}

/** The folders Cline 4.x keeps its data in (see the top of this file). */
export function clineSdkDirs(env: NodeJS.ProcessEnv = process.env): ClineSdkDirs {
  if (env.BATON_CLINE_DIR) {
    const ours = path.resolve(env.BATON_CLINE_DIR);
    return { data: ours, db: path.join(ours, 'db'), sessions: path.join(ours, 'sessions') };
  }
  const given = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value ? path.resolve(value) : undefined;
  };
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const data = given('CLINE_DATA_DIR') ?? path.join(given('CLINE_DIR') ?? path.join(home, '.cline'), 'data');
  return { data, db: given('CLINE_DB_DATA_DIR') ?? path.join(data, 'db'), sessions: given('CLINE_SESSION_DATA_DIR') ?? path.join(data, 'sessions') };
}

/** A session in Cline 4.x's store that has a conversation to read. */
export interface SdkSession {
  id: string;
  /** The conversation: `<sessions>/<id>/<id>.messages.json`. */
  file: string;
  /** Unix ms of its last update. */
  modified: number;
  /** The folder it ran in (its `cwd`, or its `workspace_root` when that is the one asked for). */
  cwd: string;
}

interface SdkRow {
  id: string;
  cwd?: string;
  workspaceRoot?: string;
  modified: number;
  messagesPath?: string;
}

const ms = (v: unknown): number | undefined => {
  const parsed = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** The root sessions in `sessions.db` (no sub-agents: they are read with their parent); `unreadable` says why not, when the file is there. */
async function dbRows(file: string, env: NodeJS.ProcessEnv): Promise<{ rows?: SdkRow[]; unreadable?: string }> {
  if (!(await fs.stat(file).catch(() => null))?.isFile()) return {};
  if (!(await sqliteReader(env))) return { unreadable: `Cline 4.x keeps its sessions in ${path.basename(file)} (SQLite); ${NO_SQLITE_READER}, so only the sessions whose manifest files are on disk are listed.` };
  let fail: string | undefined;
  try {
    if (!(await sqliteTables(file, env)).has('sessions')) return {};
  } catch (err) {
    return { unreadable: `Cline's ${path.basename(file)} could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)}), so only the sessions whose manifest files are on disk are listed.` };
  }
  const queries = [
    "SELECT session_id, cwd, workspace_root, started_at, ended_at, updated_at, messages_path FROM sessions WHERE COALESCE(is_subagent, 0) = 0 AND (parent_session_id IS NULL OR parent_session_id = '')",
    'SELECT session_id, cwd, started_at, ended_at, updated_at, messages_path FROM sessions',
  ];
  for (const sql of queries) {
    let rows: Row[];
    try {
      rows = await sqliteQuery(file, sql, [], env);
    } catch (err) {
      fail ??= err instanceof Error ? err.message.split('\n')[0] : String(err);
      continue;
    }
    return {
      rows: rows.flatMap((r): SdkRow[] => {
        const id = text(r.session_id);
        if (!id) return [];
        const modified = Math.max(ms(r.updated_at) ?? 0, ms(r.ended_at) ?? 0, ms(r.started_at) ?? 0);
        return [{ id, cwd: text(r.cwd), workspaceRoot: text(r.workspace_root), modified, messagesPath: text(r.messages_path) }];
      }),
    };
  }
  return { unreadable: `Cline's ${path.basename(file)} could not be read (${fail ?? 'unknown error'}), so only the sessions whose manifest files are on disk are listed.` };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The sessions whose folder has a manifest but no row (the database is missing, unreadable or behind). */
async function manifestRows(dir: string, known: ReadonlySet<string>): Promise<SdkRow[]> {
  const names = (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !known.has(e.name)).map((e) => e.name);
  const out: SdkRow[] = [];
  for (let i = 0; i < names.length; i += 32) {
    const batch = await Promise.all(
      names.slice(i, i + 32).map(async (name): Promise<SdkRow | undefined> => {
        const file = path.join(dir, name, `${name}.json`);
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile() || stat.size > 4 * 1024 * 1024) return undefined;
        const manifest = obj(parseJson(await fs.readFile(file, 'utf8').catch(() => '')));
        if (text(manifest.session_id) !== name) return undefined;
        return { id: name, cwd: text(manifest.cwd), workspaceRoot: text(manifest.workspace_root), modified: Math.max(ms(manifest.ended_at) ?? 0, ms(manifest.started_at) ?? 0, stat.mtimeMs), messagesPath: text(manifest.messages_path) };
      }),
    );
    for (const row of batch) if (row) out.push(row);
  }
  return out;
}

/**
 * Cline 4.x's sessions whose folder (`cwd` or `workspace_root`) `inside` accepts (every one without
 * it), each with a conversation file that exists; and the ids of all the sessions in the store (the 3.x
 * task of the same id is the same task, resumed). `unreadable` says the database is there and could not
 * be read.
 */
export async function sdkSessions(env: NodeJS.ProcessEnv = process.env, inside?: (dir: string) => boolean): Promise<{ sessions: SdkSession[]; ids: Set<string>; unreadable?: string }> {
  const where = clineSdkDirs(env);
  const db = await dbRows(path.join(where.db, 'sessions.db'), env);
  const rows = [...(db.rows ?? [])];
  rows.push(...(await manifestRows(where.sessions, new Set(rows.map((r) => r.id)))));
  const ids = new Set(rows.map((r) => r.id));
  const sessions: SdkSession[] = [];
  for (const row of rows) {
    const folders = [row.cwd, row.workspaceRoot].filter((f): f is string => !!f).map((f) => path.resolve(f));
    const cwd = inside ? folders.find(inside) : folders[0];
    if (!cwd) continue;
    let file = path.join(where.sessions, row.id, `${row.id}.messages.json`);
    if (!(await fs.stat(file).catch(() => null))?.isFile()) {
      // Written under another sessions folder (`$CLINE_SESSION_DATA_DIR` changed since): the row says where.
      const given = row.messagesPath?.endsWith('.messages.json') ? row.messagesPath : undefined;
      if (!given || !(await fs.stat(given).catch(() => null))?.isFile()) continue;
      file = given;
    }
    sessions.push({ id: row.id, file, modified: row.modified, cwd });
  }
  return { sessions, ids, ...(db.unreadable ? { unreadable: db.unreadable } : {}) };
}

/** What one session's folder holds: the conversation, the manifest and the sub-agents' conversations. */
export interface SdkParts {
  messages: unknown[];
  /** The messages file's own `updated_at`, ms. */
  updated?: number;
  manifest?: Record<string, unknown>;
  /** Sub-agents' and teammates' conversations, by file name. */
  children: { name: string; messages: unknown[] }[];
}

/** The most sub-agent files read with one session. */
const MAX_CHILDREN = 50;

async function readMessagesFile(file: string): Promise<{ messages: unknown[]; updated?: number } | undefined> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > 512 * 1024 * 1024) return undefined;
  const parsed = parseJson(await fs.readFile(file, 'utf8').catch(() => ''));
  if (Array.isArray(parsed)) return { messages: parsed };
  const given = obj(parsed);
  return Array.isArray(given.messages) ? { messages: given.messages, updated: ms(given.updated_at) } : undefined;
}

/** Reads a session from its conversation file `<dir>/<id>.messages.json`: that, its manifest and its sub-agents. */
export async function readSdkSession(file: string): Promise<SdkParts> {
  const dir = path.dirname(file);
  const own = await readMessagesFile(file);
  const stem = path.basename(file).replace(/\.messages\.json$/, '');
  const manifest = obj(parseJson(await fs.readFile(path.join(dir, `${stem}.json`), 'utf8').catch(() => '')));
  const children: SdkParts['children'] = [];
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.messages.json') && n !== path.basename(file)).sort();
  for (const name of names.slice(0, MAX_CHILDREN)) {
    const child = await readMessagesFile(path.join(dir, name));
    if (child) children.push({ name, messages: child.messages });
  }
  return { messages: own?.messages ?? [], ...(own?.updated !== undefined ? { updated: own.updated } : {}), ...(Object.keys(manifest).length > 0 ? { manifest } : {}), children };
}

/** Whether `file` is a session's own conversation (`<id>/<id>.messages.json`), not a sub-agent's. */
export function isSdkMessagesFile(file: string): boolean {
  const name = path.basename(file);
  return name.endsWith('.messages.json') && name.slice(0, -'.messages.json'.length) === path.basename(path.dirname(file));
}

/** The folder a session's manifest names (`cwd`, else `workspace_root`), for a file given by path. */
export async function sdkManifestCwd(file: string): Promise<string | undefined> {
  const stem = path.basename(file).replace(/\.messages\.json$/, '');
  const manifest = obj(parseJson(await fs.readFile(path.join(path.dirname(file), `${stem}.json`), 'utf8').catch(() => '')));
  return text(manifest.cwd) ?? text(manifest.workspace_root);
}

/** A manifest's ISO time as ms. */
export const isoMs = ms;
