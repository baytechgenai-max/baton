import { randomBytes } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { chmod, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

/** Everything a client needs to talk to a hub as a specific user/agent/machine. */
export interface HubConfig {
  hub: string;
  token: string;
  user: string;
  agent: string;
  machine: string;
  /**
   * SHA-256 fingerprint (64 hex digits) the hub's certificate must have: set for a hub
   * started with `baton up --tls`. The client then accepts that certificate only.
   */
  pin?: string;
}

interface ConfigFile {
  hub?: string;
  token?: string;
  user?: string;
  agent?: string;
  machine?: string;
  pin?: string;
}

export const DEFAULT_HUB = 'http://127.0.0.1:8787';

export function configPath(): string {
  return process.env.BATON_CONFIG || path.join(os.homedir(), '.baton', 'config.json');
}

/** Drop a leading UTF-8 byte order mark, which Windows editors add to a file they save as UTF-8. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export async function readConfigFile(): Promise<ConfigFile> {
  const file = configPath();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(stripBom(await readFile(file, 'utf8'))) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ConfigFile) : {};
  } catch {
    return {};
  }
}

/**
 * Merge into the config file. The file holds a space token, so keep it private (0600 on
 * POSIX; on Windows the mode is ignored and the user profile's ACL applies). Written to a
 * temporary file and renamed into place, so a crash or a concurrent `baton` never leaves
 * a half-written file that would read back as empty and silently drop the token.
 */
export async function writeConfigFile(patch: ConfigFile): Promise<string> {
  const file = configPath();
  const next = { ...(await readConfigFile()), ...patch };
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await sweepConfigTemporaries(file);
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => {});
    await replaceFile(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  return file;
}

/**
 * A leftover temporary must be this much older than the current process before it is
 * removed, so a second `baton` that is mid-write right now never loses its file.
 */
export const SWEEP_GRACE_MS = 60_000;

/**
 * Remove temporaries a crashed `baton` left next to the config file: exactly
 * `<config name>.<8 hex>.tmp`, regular files, last written before `cutoff`. Best effort;
 * returns how many were removed.
 */
export async function sweepConfigTemporaries(
  file: string = configPath(),
  cutoff: number = performance.timeOrigin - SWEEP_GRACE_MS,
): Promise<number> {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + '.';
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(prefix) || !/^[a-f0-9]{8}\.tmp$/.test(name.slice(prefix.length))) continue;
    const tmp = path.join(dir, name);
    try {
      const info = await lstat(tmp);
      if (!info.isFile() || info.mtimeMs >= cutoff) continue;
      await unlink(tmp);
      removed++;
    } catch {
      // Gone already or not ours to touch: leave it.
    }
  }
  return removed;
}

/**
 * Rename over an existing file. On Windows that fails with EPERM/EACCES/EBUSY while
 * another process (antivirus, an editor, a second `baton`) holds the target, so retry
 * briefly there; elsewhere those codes are real errors. Mirrors the hub's `replaceFile`.
 */
export async function replaceFile(
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void> = rename,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await move(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || attempt >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** Math.min(attempt, 6)));
    }
  }
}

/** A blocking wait, for the synchronous rename retry below (Node's main thread allows Atomics.wait). */
function waitSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * {@link replaceFile} for callers that cannot await (`baton mcp-config --write`): the same eight
 * retries with backoff on Windows for EPERM/EACCES/EBUSY, failing at once on other systems and
 * for real errors. `move`, `platform` and `sleep` are injectable for tests.
 */
export function replaceFileSync(
  from: string,
  to: string,
  move: (from: string, to: string) => void = renameSync,
  platform: NodeJS.Platform = process.platform,
  sleep: (ms: number) => void = waitSync,
): void {
  for (let attempt = 0; ; attempt++) {
    try {
      move(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || attempt >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
      sleep(10 * 2 ** Math.min(attempt, 6));
    }
  }
}

export function defaultUser(): string {
  try {
    return os.userInfo().username || 'anonymous';
  } catch {
    return 'anonymous';
  }
}

export function defaultMachine(): string {
  return (os.hostname() || 'unknown').replace(/\.local$/, '');
}

/** Parse an invite link (`https://hub.example/#t=bt_...`) into hub URL and token. */
export function parseInvite(invite: string): { hub: string; token: string } | null {
  try {
    const url = new URL(invite);
    const token = new URLSearchParams(url.hash.replace(/^#/, '')).get('t');
    if (!token) return null;
    return { hub: url.origin, token };
  } catch {
    return null;
  }
}

/**
 * Whether a hub is set up for this person: a hub or a space token given as a flag, in
 * BATON_HUB / BATON_TOKEN, or saved in the config file (`baton up`, `init` and `join` save
 * both). Without one, `baton handoff` and `baton resume` work in the repository itself.
 */
export async function hubConfigured(overrides: { hub?: string; token?: string } = {}): Promise<boolean> {
  if (overrides.hub || overrides.token || process.env.BATON_HUB || process.env.BATON_TOKEN) return true;
  const file = await readConfigFile();
  return Boolean(file.hub || file.token);
}

/**
 * Resolve configuration. Precedence: explicit overrides, then environment
 * (BATON_HUB, BATON_TOKEN, BATON_USER, BATON_AGENT, BATON_MACHINE, BATON_PIN), then
 * ~/.baton/config.json, then defaults derived from the OS. The saved pin applies only
 * to the saved hub: pointing at another hub with --hub or BATON_HUB does not carry it.
 */
export async function loadConfig(overrides: ConfigFile = {}): Promise<HubConfig> {
  const file = await readConfigFile();
  const env = process.env;
  const pick = (o: string | undefined, e: string | undefined, f: string | undefined, d: string): string => o || e || f || d;
  const trim = (url: string): string => url.replace(/[/]+$/, '');
  const hub = trim(pick(overrides.hub, env.BATON_HUB, file.hub, DEFAULT_HUB));
  const pin = overrides.pin || env.BATON_PIN || (file.hub && trim(file.hub) === hub ? file.pin : undefined);
  return {
    hub,
    token: pick(overrides.token, env.BATON_TOKEN, file.token, ''),
    user: pick(overrides.user, env.BATON_USER, file.user, defaultUser()),
    agent: pick(overrides.agent, env.BATON_AGENT, file.agent, 'unknown'),
    machine: pick(overrides.machine, env.BATON_MACHINE, file.machine, defaultMachine()),
    ...(pin ? { pin } : {}),
  };
}
