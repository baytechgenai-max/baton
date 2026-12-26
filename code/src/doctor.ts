import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { HubError, hubFetch, isLoopbackUrl } from './client.js';
import { DEFAULT_HUB, configPath, defaultMachine, defaultUser, stripBom } from './config.js';
import { parseHandoff } from './handoff.js';
import { LOCAL_HANDOFF_ID, localDir } from './local.js';
import type { LocalHandoff } from './local.js';
import { whoLabel } from './server.js';
import { formatFingerprint, isUntrustedCertError, parsePin, pinLabel, pinMismatch } from './tls.js';

/**
 * `baton doctor`: is this Baton setup healthy? Read-only: it reads the config file and the
 * repository's `.git/baton/handoffs`, asks the hub `GET /v1/hub` (no token sent) and, when a
 * token is saved, `GET /v1/space` (the same question `baton whoami` asks). It never writes,
 * imports, or changes anything.
 *
 * Each check has a stable name, a state (`ok`, `warn` or `fail`), a one-line detail and, where
 * there is something to do about it, a fix hint. `ok` is true when no check failed; a warning
 * (no hub configured, a hub that is not running) does not make the setup unhealthy.
 */

export type DoctorState = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  /** `config`, `hub`, `pin`, `handoffs` or `identity`. */
  name: string;
  state: DoctorState;
  /** What was found, on one line. */
  detail: string;
  /** How to fix it, when there is something to do. */
  fix?: string;
}

export interface DoctorReport {
  /** True when no check failed (warnings are allowed). */
  ok: boolean;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  /** Repository whose `.git/baton/handoffs` to check. Default: the current folder. */
  repo?: string;
  /** Config file to read. Default: `configPath()` (`BATON_CONFIG` or `~/.baton/config.json`). */
  configFile?: string;
  /** Global overrides, as the CLI flags give them. */
  hub?: string;
  token?: string;
  pin?: string;
  user?: string;
  agent?: string;
  machine?: string;
  /** Environment to read `BATON_*` from. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** How long to wait for the hub, in ms. Default: 2000. */
  timeoutMs?: number;
  /** The fetch used to reach the hub. Default: the client's own (`hubFetch`: pinned when a pin is set). */
  fetchImpl?: typeof fetch;
}

const CONFIG_FIELDS = ['hub', 'token', 'user', 'agent', 'machine', 'pin'] as const;

interface ConfigRead {
  file: string;
  /** The parsed object when the file is valid JSON object, else `{}`. */
  raw: Record<string, unknown>;
  check: DoctorCheck;
}

interface Setup {
  hub: string;
  hubConfigured: boolean;
  token: string;
  user: string;
  agent: string;
  machine: string;
  /** The pin the client would use (override, env, or the saved pin when the saved hub matches). */
  pinValue: unknown;
  /** Whether a pin saved in the config file applies to the hub in use. */
  pinApplies: boolean;
  savedHub?: string;
  savedPin?: unknown;
}

interface HubResult {
  check: DoctorCheck;
  /** True when the hub answered `/v1/hub` as a Baton hub. */
  reachable: boolean;
  /** The fetch the client would use (pinned when a valid pin is set), once it is usable. */
  fetchImpl?: typeof fetch;
  shown: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isWho(v: unknown): boolean {
  return isRecord(v) && typeof v.user === 'string' && typeof v.agent === 'string' && typeof v.machine === 'string';
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function pick(...values: Array<string | undefined>): string | undefined {
  for (const v of values) if (v) return v;
  return undefined;
}

function trimHub(url: string): string {
  return url.replace(/[/]+$/, '');
}

/** Any `scheme://user:password@` in text loses the credentials before it is shown. */
function redact(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@');
}

/** One line of text: URL credentials removed, control characters collapsed, capped with `…`. */
function oneLine(text: string, max: number): string {
  const s = redact(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + '…';
}

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  if (typeof v === 'object') return 'an object';
  return `a ${typeof v}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function reason(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

function errorCode(err: unknown): string | undefined {
  const seen = new Set<unknown>();
  const walk = (e: unknown, depth: number): string | undefined => {
    if (!e || typeof e !== 'object' || depth > 6 || seen.has(e)) return undefined;
    seen.add(e);
    const rec = e as { code?: unknown; errors?: unknown; cause?: unknown };
    if (typeof rec.code === 'string' && rec.code) return rec.code;
    if (Array.isArray(rec.errors)) {
      for (const child of rec.errors) {
        const found = walk(child, depth + 1);
        if (found) return found;
      }
    }
    return walk(rec.cause, depth + 1);
  };
  return walk(err, 0);
}

function isTimeout(err: unknown): boolean {
  const seen = new Set<unknown>();
  const walk = (e: unknown, depth: number): boolean => {
    if (!e || typeof e !== 'object' || depth > 6 || seen.has(e)) return false;
    seen.add(e);
    const rec = e as { name?: unknown; code?: unknown; errors?: unknown; cause?: unknown };
    if (rec.name === 'TimeoutError') return true;
    if (rec.code === 'ETIMEDOUT' || rec.code === 'UND_ERR_CONNECT_TIMEOUT' || rec.code === 'UND_ERR_HEADERS_TIMEOUT') return true;
    if (rec.code === 'ABORT_ERR' && (rec.name === 'AbortError' || rec.name === 'TimeoutError')) return true;
    if (Array.isArray(rec.errors) && rec.errors.some((child) => walk(child, depth + 1))) return true;
    return walk(rec.cause, depth + 1);
  };
  return walk(err, 0);
}

function formatTimeout(ms: number): string {
  return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;
}

function describeNetError(err: unknown): string {
  const code = errorCode(err);
  if (code === 'ECONNREFUSED') return 'connection refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'host not found';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'host unreachable';
  if (code === 'ECONNRESET') return 'connection reset';
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'certificate name mismatch';
  const msg = oneLine(reason(err), 100).replace(/[.]$/, '');
  return msg || 'no response';
}

/** The hub address as shown in output: no credentials, no trailing slash. */
function shownHub(hub: string): string {
  try {
    const u = new URL(hub);
    const p = u.pathname && u.pathname !== '/' ? u.pathname.replace(/[/]+$/, '') : '';
    return `${u.origin}${p}`;
  } catch {
    return oneLine(hub.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1***@'), 100);
  }
}

function hubProtocol(hub: string): string {
  try {
    return new URL(hub).protocol;
  } catch {
    return '';
  }
}

function fixConfig(file: string): string {
  return `Fix the JSON in ${file}, or delete it and run \`baton up\` or \`baton join <invite-url>\` to write a new one.`;
}

async function readConfigForDoctor(file: string): Promise<ConfigRead> {
  const name = 'config';
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (errorCode(err) === 'ENOENT') {
      return {
        file,
        raw: {},
        check: {
          name,
          state: 'warn',
          detail: `No config file at ${file}.`,
          fix: 'Run `baton up` (a hub on this machine) or `baton join <invite-url>` (a team hub) to save one; local handoffs work without it.',
        },
      };
    }
    return {
      file,
      raw: {},
      check: {
        name,
        state: 'fail',
        detail: `Cannot read the config file ${file}: ${oneLine(reason(err), 120)}.`,
        fix: `Check the file's permissions, or delete it and run \`baton up\` or \`baton join <invite-url>\`.`,
      },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch (err) {
    return { file, raw: {}, check: { name, state: 'fail', detail: `Config file ${file} does not parse: ${oneLine(reason(err), 120)}.`, fix: fixConfig(file) } };
  }
  if (!isRecord(parsed)) {
    return { file, raw: {}, check: { name, state: 'fail', detail: `Config file ${file} is not a JSON object.`, fix: fixConfig(file) } };
  }
  for (const key of CONFIG_FIELDS) {
    const v = parsed[key];
    if (v !== undefined && typeof v !== 'string') {
      return {
        file,
        raw: parsed,
        check: { name, state: 'fail', detail: `Config field "${key}" must be a string, not ${typeName(v)}.`, fix: fixConfig(file) },
      };
    }
  }
  return { file, raw: parsed, check: { name, state: 'ok', detail: `Config file ${file} parses.` } };
}

function resolveSetup(config: ConfigRead, opts: DoctorOptions): Setup {
  const env = opts.env ?? process.env;
  const raw = config.raw;
  const overrideHub = str(opts.hub);
  const envHub = str(env.BATON_HUB);
  const fileHub = str(raw.hub);
  const overrideToken = str(opts.token);
  const envToken = str(env.BATON_TOKEN);
  const fileToken = str(raw.token);
  const hubConfigured = Boolean(overrideHub || envHub || fileHub || overrideToken || envToken || fileToken);
  const hub = trimHub(pick(overrideHub, envHub, fileHub) ?? DEFAULT_HUB);
  const token = pick(overrideToken, envToken, fileToken) ?? '';
  const pinApplies = Boolean(fileHub && trimHub(fileHub) === hub);
  const pinValue = str(opts.pin) ?? str(env.BATON_PIN) ?? (pinApplies ? raw.pin : undefined);
  const user = pick(str(opts.user), str(env.BATON_USER), str(raw.user)) ?? defaultUser();
  const agentRaw = pick(str(opts.agent), str(env.BATON_AGENT), str(raw.agent)) ?? 'unknown';
  const agent = agentRaw === 'unknown' ? 'cli' : agentRaw;
  const machine = pick(str(opts.machine), str(env.BATON_MACHINE), str(raw.machine)) ?? defaultMachine();
  return { hub, hubConfigured, token, user, agent, machine, pinValue, pinApplies, savedHub: fileHub, savedPin: raw.pin };
}

async function checkHub(setup: Setup, opts: DoctorOptions, timeoutMs: number): Promise<HubResult> {
  const name = 'hub';
  const shown = shownHub(setup.hub);
  if (!setup.hubConfigured) {
    return {
      reachable: false,
      shown,
      check: {
        name,
        state: 'warn',
        detail: 'No hub configured; handoffs stay in this repository (.git/baton).',
        fix: 'To share with another machine: run `baton up` (or `baton join <invite-url>`).',
      },
    };
  }
  let url: URL;
  try {
    url = new URL(setup.hub);
  } catch {
    return {
      reachable: false,
      shown,
      check: {
        name,
        state: 'fail',
        detail: `The hub address "${shown}" is not an http:// or https:// URL.`,
        fix: `Check the hub address in ${opts.configFile ?? configPath()} or BATON_HUB (\`baton up\` prints it; \`baton join\` saves it).`,
      },
    };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      reachable: false,
      shown,
      check: {
        name,
        state: 'fail',
        detail: `The hub address "${shown}" is not an http:// or https:// URL.`,
        fix: `Use the address \`baton up\` or \`baton join\` saved (an http:// or https:// URL).`,
      },
    };
  }
  if (url.username || url.password) {
    return {
      reachable: false,
      shown,
      check: {
        name,
        state: 'fail',
        detail: 'The hub address contains credentials (user:password@); Baton sends its space token in the Authorization header instead.',
        fix: 'Remove the username and password from the hub address (in the config file or BATON_HUB).',
      },
    };
  }
  const pinPresent = setup.pinValue !== undefined && setup.pinValue !== null && setup.pinValue !== '';
  const pin = pinPresent && typeof setup.pinValue === 'string' ? parsePin(setup.pinValue) : null;
  if (pinPresent && !pin) {
    return {
      reachable: false,
      shown,
      check: { name, state: 'fail', detail: 'Not checked: the configured certificate pin is not a SHA-256 fingerprint.', fix: 'Fix or remove the pin (see the pin check).' },
    };
  }
  if (pin && url.protocol !== 'https:') {
    return {
      reachable: false,
      shown,
      check: {
        name,
        state: 'fail',
        detail: `Not connecting: a certificate is pinned but ${shown} is plain http://.`,
        fix: 'Use the https:// address `baton up --tls` printed, or remove the pin.',
      },
    };
  }
  let fetchImpl: typeof fetch;
  try {
    fetchImpl = opts.fetchImpl ?? hubFetch(pin ? { pin } : {});
  } catch (err) {
    return {
      reachable: false,
      shown,
      check: { name, state: 'fail', detail: `Cannot connect: ${oneLine(reason(err), 140)}.`, fix: 'Check the certificate pin and the hub address.' },
    };
  }
  const loopback = isLoopbackUrl(setup.hub);
  const startFix = loopback
    ? 'Is the hub running? Start one for this machine with `baton up --local`, or remove the hub from the config to work locally.'
    : 'Check that the hub machine is running and reachable, and that the address is right.';
  try {
    const res = await fetchImpl(new URL(`${setup.hub}/v1/hub`), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        reachable: false,
        shown,
        fetchImpl,
        check: {
          name,
          state: 'fail',
          detail: `The service at ${shown} answered HTTP ${res.status}, not as a Baton hub.`,
          fix: 'Check the hub address: it should be the one `baton up` printed or `baton join` saved.',
        },
      };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return {
        reachable: false,
        shown,
        fetchImpl,
        check: {
          name,
          state: 'fail',
          detail: `The service at ${shown} answered, but not as a Baton hub (not JSON).`,
          fix: 'Check the hub address: it should be the one `baton up` printed or `baton join` saved.',
        },
      };
    }
    if (!isRecord(body) || body.name !== 'baton-hub') {
      return {
        reachable: false,
        shown,
        fetchImpl,
        check: { name, state: 'fail', detail: `Something answered at ${shown}, but it is not a Baton hub.`, fix: 'Check the hub address: it should be the one `baton up` printed or `baton join` saved.' },
      };
    }
    const version = typeof body.version === 'string' ? oneLine(body.version, 40) : 'unknown version';
    return { reachable: true, shown, fetchImpl, check: { name, state: 'ok', detail: `Reachable at ${shown} (baton-hub ${version}).` } };
  } catch (err) {
    const mismatch = pinMismatch(err);
    if (mismatch) {
      return {
        reachable: false,
        shown,
        fetchImpl,
        check: {
          name,
          state: 'fail',
          detail: `The hub presented a certificate with SHA-256 fingerprint ${mismatch.actual ? formatFingerprint(mismatch.actual) : '(none)'}, not the pinned ${formatFingerprint(mismatch.expected)}.`,
          fix: 'If the hub made a new certificate, join again with the line `baton up --tls` prints now; otherwise something may be intercepting the connection.',
        },
      };
    }
    if (isUntrustedCertError(err)) {
      return {
        reachable: false,
        shown,
        fetchImpl,
        check: {
          name,
          state: 'fail',
          detail: `The hub at ${shown} uses a certificate this machine does not trust.`,
          fix: 'Join with the whole line `baton up --tls` printed, including --pin sha256:..., or use a certificate this machine trusts.',
        },
      };
    }
    if (err instanceof HubError && err.code === 'bad_pin') {
      return { reachable: false, shown, fetchImpl, check: { name, state: 'fail', detail: oneLine(err.message, 160), fix: 'Fix or remove the pin (see the pin check).' } };
    }
    const why = isTimeout(err) ? `timed out after ${formatTimeout(timeoutMs)}` : describeNetError(err);
    return {
      reachable: false,
      shown,
      fetchImpl,
      check: { name, state: 'warn', detail: `Cannot reach the hub at ${shown} (${why}).`, fix: startFix },
    };
  }
}

function checkPin(setup: Setup, config: ConfigRead): DoctorCheck {
  const name = 'pin';
  const file = config.file;
  const fixPin = `Set pin to the sha256:... value \`baton up --tls\` prints, or remove it from ${file}.`;
  const pinValue = setup.pinValue;
  const pinPresent = pinValue !== undefined && pinValue !== null && pinValue !== '';
  if (!pinPresent) {
    const saved = setup.savedPin;
    const savedPresent = saved !== undefined && saved !== null && saved !== '';
    if (savedPresent && !setup.pinApplies) {
      if (typeof saved !== 'string' || !parsePin(saved)) {
        const shown = typeof saved === 'string' ? `"${oneLine(saved, 80)}"` : typeName(saved);
        return { name, state: 'fail', detail: `The certificate pin saved in ${file} is not a SHA-256 fingerprint: ${shown}.`, fix: fixPin };
      }
      const where = setup.savedHub ? `for ${shownHub(trimHub(setup.savedHub))}` : 'with no hub saved beside it';
      return {
        name,
        state: 'warn',
        detail: `A certificate pin is saved ${where}, but the hub in use is ${shownHub(setup.hub)}; the saved pin does not apply.`,
        fix: `Use the saved hub, or join ${shownHub(setup.hub)} again with its --pin sha256:... .`,
      };
    }
    return {
      name,
      state: 'ok',
      detail: hubProtocol(setup.hub) === 'https:' ? 'No certificate pin; the https:// hub is checked against this machine\'s trusted certificates.' : 'No certificate pin configured.',
    };
  }
  if (typeof pinValue !== 'string') {
    return { name, state: 'fail', detail: `The configured certificate pin must be a string, not ${typeName(pinValue)}.`, fix: fixPin };
  }
  const parsed = parsePin(pinValue);
  if (!parsed) {
    return { name, state: 'fail', detail: `The configured certificate pin is not a SHA-256 fingerprint: "${oneLine(pinValue, 80)}".`, fix: fixPin };
  }
  if (hubProtocol(setup.hub) !== 'https:') {
    return {
      name,
      state: 'fail',
      detail: `A certificate is pinned (${pinLabel(parsed)}), but the hub address ${shownHub(setup.hub)} is plain http://; the client refuses to connect.`,
      fix: 'Use the https:// address `baton up --tls` printed, or remove the pin.',
    };
  }
  return { name, state: 'ok', detail: `Certificate pinned to ${pinLabel(parsed)}; the client accepts only that certificate.` };
}

/** What is wrong with a local handoff record, or null when it has every required field (shared with `baton lint`). */
export function recordProblem(rec: unknown, id: string): string | null {
  if (!isRecord(rec)) return 'not a JSON object';
  if (rec.v !== 1) return typeof rec.v === 'number' ? `unsupported version ${rec.v}` : 'missing or invalid field "v"';
  if (rec.id !== id) return 'id does not match the file name';
  if (typeof rec.name !== 'string' || rec.name === '') return 'missing or invalid field "name"';
  if (!Number.isInteger(rec.version) || (rec.version as number) < 1) return 'missing or invalid field "version"';
  if (!isWho(rec.from)) return 'missing or invalid field "from"';
  if (typeof rec.created_at !== 'string' || Number.isNaN(Date.parse(rec.created_at))) return 'missing or invalid field "created_at"';
  if (typeof rec.tree !== 'string' || rec.tree === '') return 'missing or invalid field "tree"';
  if (typeof rec.branch !== 'string') return 'missing or invalid field "branch"';
  if (rec.to !== undefined && typeof rec.to !== 'string') return 'missing or invalid field "to"';
  if (rec.message !== undefined && typeof rec.message !== 'string') return 'missing or invalid field "message"';
  if (rec.picked_up !== undefined) {
    const p = rec.picked_up;
    if (!isRecord(p) || !isWho(p.by) || typeof p.at !== 'string' || typeof p.note !== 'string') return 'missing or invalid field "picked_up"';
  }
  if (rec.sent !== undefined) {
    const s = rec.sent;
    if (!isRecord(s) || typeof s.hub !== 'string' || typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.version !== 'number' || typeof s.at !== 'string' || !isWho(s.by)) {
      return 'missing or invalid field "sent"';
    }
  }
  return null;
}

async function checkHandoffs(repo: string): Promise<DoctorCheck> {
  const name = 'handoffs';
  const repoFix = 'Check the --repo DIR path, or run `baton doctor` from inside your repository.';
  try {
    const info = await stat(repo);
    if (!info.isDirectory()) return { name, state: 'warn', detail: `Repository path ${repo} is not a folder; no .git/baton handoffs to check.`, fix: repoFix };
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { name, state: 'warn', detail: `Repository folder ${repo} does not exist; no .git/baton handoffs to check.`, fix: repoFix };
    return { name, state: 'fail', detail: `Cannot read the repository folder ${repo}: ${oneLine(reason(err), 100)}.`, fix: repoFix };
  }
  let dir: string;
  try {
    dir = await localDir(repo);
  } catch (err) {
    if (/git is not installed/i.test(reason(err))) {
      return { name, state: 'fail', detail: 'git is not installed or not on PATH; repository handoffs cannot be checked.', fix: 'Install git and make sure it is on PATH.' };
    }
    return { name, state: 'warn', detail: `Not inside a git repository (${repo}); no .git/baton handoffs to check.`, fix: 'Run `baton doctor` from inside your repository, or pass --repo DIR.' };
  }
  // Shown with forward slashes on every platform (Windows path.relative gives backslashes).
  const rel = (path.relative(repo, dir) || '.').split(path.sep).join('/');
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { name, state: 'ok', detail: `No handoffs in ${rel}; nothing to check.` };
    return { name, state: 'fail', detail: `Cannot read ${rel}: ${oneLine(reason(err), 100)}.`, fix: `Check the permissions of ${rel}.` };
  }
  names.sort();
  const present = new Set(names);
  const bad: Array<{ file: string; why: string }> = [];
  const ids = new Set<string>();
  for (const n of names) {
    const m = /^(.+)\.(json|md)$/.exec(n);
    if (m && LOCAL_HANDOFF_ID.test(m[1]!)) {
      ids.add(m[1]!);
      continue;
    }
    if (/\.(json|md)\.[0-9a-f]{8}\.tmp$/.test(n)) {
      bad.push({ file: n, why: 'leftover temporary file' });
      continue;
    }
    if (/\.(json|md)$/.test(n)) bad.push({ file: n, why: 'not a handoff file name' });
    // Other files (an editor's .DS_Store and the like) are not handoffs: left alone.
  }
  let valid = 0;
  const counts = { waiting: 0, picked_up: 0, sent: 0 };
  for (const id of [...ids].sort()) {
    const jsonName = `${id}.json`;
    const mdName = `${id}.md`;
    if (!present.has(jsonName)) {
      bad.push({ file: mdName, why: `no ${jsonName} record beside it` });
      continue;
    }
    let rec: unknown;
    try {
      rec = JSON.parse(await readFile(path.join(dir, jsonName), 'utf8'));
    } catch (err) {
      if (errorCode(err) === 'ENOENT') bad.push({ file: jsonName, why: 'missing' });
      else if (err instanceof SyntaxError) bad.push({ file: jsonName, why: 'invalid JSON' });
      else bad.push({ file: jsonName, why: `cannot be read (${oneLine(reason(err), 60)})` });
      continue;
    }
    const problem = recordProblem(rec, id);
    if (problem) {
      bad.push({ file: jsonName, why: problem });
      continue;
    }
    const h = rec as LocalHandoff;
    if (!present.has(mdName)) {
      bad.push({ file: mdName, why: `missing (the record ${jsonName} has no handoff content)` });
      continue;
    }
    let md: string;
    try {
      md = await readFile(path.join(dir, mdName), 'utf8');
    } catch (err) {
      if (errorCode(err) === 'ENOENT') bad.push({ file: mdName, why: `missing (the record ${jsonName} has no handoff content)` });
      else bad.push({ file: mdName, why: `cannot be read (${oneLine(reason(err), 60)})` });
      continue;
    }
    if (!parseHandoff(md)) {
      bad.push({ file: mdName, why: 'no readable code state' });
      continue;
    }
    valid++;
    if (h.picked_up) counts.picked_up++;
    else if (h.sent) counts.sent++;
    else counts.waiting++;
  }
  bad.sort((a, b) => a.file.localeCompare(b.file));
  if (bad.length === 0) {
    if (valid === 0) return { name, state: 'ok', detail: `No handoffs in ${rel}; nothing to check.` };
    return {
      name,
      state: 'ok',
      detail: `${plural(valid, 'handoff')} in ${rel}: ${counts.waiting} waiting, ${counts.picked_up} picked up, ${counts.sent} sent; all readable.`,
    };
  }
  const shownBad = bad.slice(0, 3).map((b) => `${oneLine(b.file, 80)} (${b.why})`).join(', ');
  const more = bad.length > 3 ? `, and ${bad.length - 3} more` : '';
  const detail = valid === 0
    ? `No readable handoffs in ${rel}; ${plural(bad.length, 'unreadable file')}: ${shownBad}${more}.`
    : `${plural(valid, 'readable handoff')} in ${rel}; ${plural(bad.length, 'unreadable file')}: ${shownBad}${more}.`;
  const fixFiles = bad.slice(0, 3).map((b) => oneLine(path.join(rel, b.file), 120)).join(', ');
  return {
    name,
    state: 'fail',
    detail,
    fix: `Remove or repair ${fixFiles}${more}, then run \`baton resume --list\` to confirm.`,
  };
}

async function checkIdentity(setup: Setup, hub: HubResult, timeoutMs: number): Promise<DoctorCheck> {
  const name = 'identity';
  const local = { user: setup.user, agent: setup.agent, machine: setup.machine };
  const localLabel = oneLine(whoLabel(local), 120);
  if (!setup.hubConfigured) {
    return { name, state: 'ok', detail: `${localLabel} (local identity; no hub configured).` };
  }
  if (!hub.reachable || !hub.fetchImpl) {
    return { name, state: 'ok', detail: `${localLabel} (local identity; hub not reachable to confirm).` };
  }
  if (!setup.token) {
    return {
      name,
      state: 'warn',
      detail: `${localLabel} (local identity); no space token saved, so the hub cannot confirm it.`,
      fix: 'Run `baton join <invite-url>` (or set BATON_TOKEN) to save a space token.',
    };
  }
  try {
    const res = await hub.fetchImpl(new URL(`${setup.hub}/v1/space`), {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${setup.token}`,
        'x-baton-user': encodeURIComponent(setup.user),
        'x-baton-agent': encodeURIComponent(setup.agent),
        'x-baton-machine': encodeURIComponent(setup.machine),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (res.ok && isRecord(body) && isRecord(body.space) && typeof body.space.name === 'string' && typeof body.role === 'string' && isWho(body.you)) {
      const you = body.you as { user: string; agent: string; machine: string };
      return {
        name,
        state: 'ok',
        detail: `${oneLine(whoLabel(you), 120)} in space "${oneLine(body.space.name, 60)}" on ${hub.shown} (${oneLine(body.role, 20)} access).`,
      };
    }
    if (res.ok) {
      return {
        name,
        state: 'warn',
        detail: `The hub answered, but not with a space overview; local identity is ${localLabel}.`,
        fix: 'Check the hub address and try `baton whoami`.',
      };
    }
    const errBody = isRecord(body) && isRecord(body.error) ? body.error : undefined;
    const code = typeof errBody?.code === 'string' ? errBody.code : `HTTP ${res.status}`;
    const msg = typeof errBody?.message === 'string' ? oneLine(errBody.message, 140) : `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) {
      return {
        name,
        state: 'fail',
        detail: `The hub rejected the space token (${msg}${code && code !== msg ? `; ${code}` : ''}).`,
        fix: 'Join again with a fresh invite link: `baton join <invite-url>` (or set BATON_TOKEN).',
      };
    }
    return {
      name,
      state: 'warn',
      detail: `Could not confirm your identity with the hub (${oneLine(code, 40)}: ${msg}); local identity is ${localLabel}.`,
      fix: 'Check the hub address and try `baton whoami`.',
    };
  } catch (err) {
    const why = isTimeout(err) ? `timed out after ${formatTimeout(timeoutMs)}` : describeNetError(err);
    return { name, state: 'warn', detail: `Could not confirm your identity with the hub (${why}); local identity is ${localLabel}.`, fix: 'Check the hub and try `baton whoami`.' };
  }
}

/** The config file to read: `configFile`, else `BATON_CONFIG` from the given environment, else the default. */
function configFileFor(opts: DoctorOptions): string {
  if (opts.configFile !== undefined) return opts.configFile;
  const env = opts.env;
  if (env && env !== process.env) {
    const explicit = str(env.BATON_CONFIG);
    if (explicit) return explicit;
    const home = str(env.HOME) ?? str(env.USERPROFILE);
    if (home) return path.join(home, '.baton', 'config.json');
  }
  return configPath();
}

/** Check this Baton setup. Read-only: reads the config, the repository's handoffs and the hub; writes nothing. */
export async function runDoctor(opts: DoctorOptions = {}): Promise<DoctorReport> {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const repo = path.resolve(opts.repo ?? process.cwd());
  const configFile = configFileFor(opts);
  const config = await readConfigForDoctor(configFile);
  const setup = resolveSetup(config, opts);
  const hub = await checkHub(setup, { ...opts, configFile }, timeoutMs);
  const pin = checkPin(setup, config);
  const handoffs = await checkHandoffs(repo);
  const identity = await checkIdentity(setup, hub, timeoutMs);
  const checks = [config.check, hub.check, pin, handoffs, identity];
  return { ok: checks.every((c) => c.state !== 'fail'), checks };
}

/** The report as a small table, each fix hint under its row, and a summary line. */
export function renderDoctor(report: DoctorReport): string {
  const header = ['Check', 'State', 'Detail'];
  const rows = report.checks.map((c) => [c.name, c.state, c.detail]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]): string => r.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd();
  const rule = widths.map((w) => '-'.repeat(w)).join('  ');
  const indent = ' '.repeat(widths[0]! + 2 + widths[1]! + 2);
  const out: string[] = [line(header), rule];
  for (const c of report.checks) {
    out.push(line([c.name, c.state, c.detail]));
    if (c.fix) out.push(`${indent}fix: ${c.fix}`);
  }
  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const c of report.checks) counts[c.state]++;
  out.push('');
  out.push(`Summary: ${counts.ok} ok, ${counts.warn} warn, ${counts.fail} fail — ${report.ok ? 'healthy' : 'needs attention'}.`);
  return out.join('\n');
}
