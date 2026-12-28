import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { formatBrief, formatFor, knownAgent, parseBrief } from './brief.js';
import type { BriefFormat, SessionBrief } from './brief.js';
import type { ArtifactDetail, ArtifactMeta, ArtifactSummary, ListQuery } from './client.js';
import { replaceFile } from './config.js';
import { fallbackCommitter, handoffNote, parseHandoff, receivingAgent, resumeAckNote, resumeHandoff } from './handoff.js';
import type { CapturedState, ResumeResult } from './handoff.js';

/**
 * Handoffs between agents on one machine, kept in the repository itself: no hub, no daemon.
 *
 * `baton handoff` with no hub configured (or with `--local`) writes the handoff (the same
 * markdown a hub would get: note, session brief, code state with its tree id, patches) into
 * the repository's git directory, `.git/baton/handoffs/`, next to a small JSON record of who
 * sent it, to whom, and who picked it up. Git never commits its own directory, so nothing
 * here can land in a commit or a push; and every worktree of the repository shares that
 * directory (`git rev-parse --git-common-dir`), so `baton resume` finds the handoff in the
 * same folder or in any worktree of it. A short history stays: the newest {@link KEEP}
 * picked-up handoffs; handoffs nobody has picked up yet are never removed.
 */

export interface LocalWho {
  user: string;
  agent: string;
  machine: string;
}

export interface LocalHandoff {
  v: 1;
  id: string;
  name: string;
  version: number;
  from: LocalWho;
  /** Who it is for: the receiving agent (codex, claude-code), or `user/agent`. */
  to?: string;
  message?: string;
  created_at: string;
  /** Tree id of the sender's working tree: what the receiver must rebuild byte for byte. */
  tree: string;
  branch: string;
  picked_up?: { by: LocalWho; at: string; note: string };
  /** Sent to a hub with `baton send`: where, as which artifact, when and by whom. No longer waiting here. */
  sent?: { hub: string; id: string; name: string; version: number; at: string; by: LocalWho };
}

/** Picked-up handoffs kept as history; older picked-up ones are removed. Open ones always stay. */
export const KEEP = 10;

/** Where local handoffs live, relative to the git directory. */
export const LOCAL_DIR = path.join('baton', 'handoffs');

function gitOut(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // `execFile` reports a missing cwd as ENOENT too; say which folder is missing instead
    // of calling git absent. A file where a folder was meant is ENOTDIR: same reason.
    stat(cwd).then(
      (info) => {
        if (!info.isDirectory()) {
          reject(new Error(`${cwd} is not a folder.`));
          return;
        }
        execFile('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
          if (err) reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'git is not installed or not on PATH.' : `${cwd} is not inside a git checkout. ${String(stderr).trim()}`));
          else resolve(stdout.trim());
        });
      },
      () => reject(new Error(`${cwd} does not exist.`)),
    );
  });
}

/**
 * The folder this repository's local handoffs live in (shared by all its worktrees). The `.git/baton`
 * folder and its `handoffs` folder may not be symbolic links: a repository prepared that way would
 * have handoffs, exports and imported sessions written outside the checkout.
 */
export async function localDir(repoDir: string): Promise<string> {
  const common = await gitOut(repoDir, ['rev-parse', '--git-common-dir']);
  const base = path.resolve(repoDir, common);
  let at = base;
  for (const part of ['baton', 'handoffs']) {
    at = path.join(at, part);
    const info = await lstat(at).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (info?.isSymbolicLink()) {
      throw new Error(`${at} is a symbolic link; Baton keeps handoffs inside the repository's .git folder and does not write through a link.`);
    }
  }
  return path.join(base, LOCAL_DIR);
}

/** File-name shape of a local handoff id (the part before `.json` / `.md`). */
export const LOCAL_HANDOFF_ID = /^lh_[0-9a-z]+_[0-9a-f]{6}$/;

/** Every local handoff of this repository, newest first. */
export async function listLocal(repoDir: string): Promise<LocalHandoff[]> {
  const dir = await localDir(repoDir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: LocalHandoff[] = [];
  for (const n of names) {
    if (!n.endsWith('.json') || !LOCAL_HANDOFF_ID.test(n.slice(0, -5))) continue;
    try {
      const h = JSON.parse(await readFile(path.join(dir, n), 'utf8')) as LocalHandoff;
      if (h.v === 1 && h.id === n.slice(0, -5)) out.push(h);
    } catch {
      // Half-written or not ours: skip it.
    }
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, text);
    await replaceFile(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/** Save a handoff in the repository: the markdown in `<id>.md`, the record in `<id>.json`. */
export async function saveLocal(
  repoDir: string,
  input: { name: string; content: string; from: LocalWho; to?: string; message?: string; tree: string; branch: string },
): Promise<{ handoff: LocalHandoff; dir: string }> {
  const dir = await localDir(repoDir);
  await mkdir(dir, { recursive: true });
  const all = await listLocal(repoDir);
  const version = 1 + Math.max(0, ...all.filter((h) => h.name === input.name).map((h) => h.version));
  // Strictly after the newest one, so "newest" never depends on the clock's resolution.
  const newest = all[0] ? Date.parse(all[0].created_at) : 0;
  const now = Math.max(Date.now(), newest + 1);
  const id = `lh_${now.toString(36)}_${randomBytes(3).toString('hex')}`;
  const handoff: LocalHandoff = {
    v: 1,
    id,
    name: input.name,
    version,
    from: input.from,
    ...(input.to ? { to: input.to } : {}),
    ...(input.message ? { message: input.message } : {}),
    created_at: new Date(now).toISOString(),
    tree: input.tree,
    branch: input.branch,
  };
  await writeAtomic(path.join(dir, `${id}.md`), input.content);
  await writeAtomic(path.join(dir, `${id}.json`), JSON.stringify(handoff, null, 2) + '\n');
  return { handoff, dir };
}

/**
 * The handoff `ref` names: an id, or a name (its newest version; `name@N` or `--version`
 * for another). Without a ref: the newest one nobody has picked up yet.
 */
export async function findLocal(repoDir: string, ref?: string, version?: number): Promise<{ handoff: LocalHandoff; content: string }> {
  const all = await listLocal(repoDir);
  let hit: LocalHandoff | undefined;
  if (!ref) {
    hit = all.find(waiting);
    if (!hit) {
      throw new Error(
        all.length
          ? `No handoff is waiting in this repository: the newest, ${all[0]!.name} v${all[0]!.version}, was ${all[0]!.sent ? `sent to ${all[0]!.sent.hub}` : `picked up by ${label(all[0]!.picked_up!.by)}`}. \`baton resume --list\` lists them; \`baton resume <name>\` takes one again.`
          : 'No handoff in this repository yet. In the folder the other agent worked in: baton handoff --from-session',
      );
    }
  } else {
    const at = /^(.*)@(\d+)$/.exec(ref);
    const name = at ? at[1]! : ref;
    const v = at ? Number(at[2]) : version;
    hit = all.find((h) => h.id === ref) ?? all.find((h) => h.name === name && (v === undefined || h.version === v));
    if (!hit) {
      const names = [...new Set(all.map((h) => h.name))];
      throw new Error(`No handoff "${ref}" in this repository${names.length ? ` (it has: ${names.join(', ')}; \`baton resume --list\` lists them)` : ''}.`);
    }
  }
  const dir = await localDir(repoDir);
  const file = path.join(dir, `${hit.id}.md`);
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    // A record whose content file is gone (a crash between the two writes, or deleted by hand):
    // name the handoff and the missing file, as `baton export-handoff` does.
    throw new Error(`Handoff ${hit.name} v${hit.version} (${hit.id}) has no content file in this repository's store: ${file}`);
  }
  return { handoff: hit, content };
}

/** Record who picked the handoff up, then trim the history to the newest {@link KEEP} picked-up ones. */
export async function markPickedUp(repoDir: string, id: string, by: LocalWho, note: string): Promise<LocalHandoff> {
  const dir = await localDir(repoDir);
  const file = path.join(dir, `${id}.json`);
  const h = JSON.parse(await readFile(file, 'utf8')) as LocalHandoff;
  h.picked_up = { by, at: new Date().toISOString(), note };
  await writeAtomic(file, JSON.stringify(h, null, 2) + '\n');
  await prune(repoDir);
  return h;
}

/** Remove picked-up handoffs beyond the newest {@link KEEP}; returns how many were removed. */
export async function prune(repoDir: string, keep: number = KEEP): Promise<number> {
  const dir = await localDir(repoDir);
  const old = (await listLocal(repoDir)).filter((h) => h.picked_up).slice(keep);
  for (const h of old) {
    await unlink(path.join(dir, `${h.id}.json`)).catch(() => {});
    await unlink(path.join(dir, `${h.id}.md`)).catch(() => {});
  }
  return old.length;
}

/** Record that a handoff was sent to a hub (`baton send`): it stops waiting here. */
export async function markSent(repoDir: string, id: string, sent: NonNullable<LocalHandoff['sent']>): Promise<LocalHandoff> {
  const file = path.join(await localDir(repoDir), `${id}.json`);
  const h = JSON.parse(await readFile(file, 'utf8')) as LocalHandoff;
  h.sent = sent;
  await writeAtomic(file, JSON.stringify(h, null, 2) + '\n');
  return h;
}

function label(w: LocalWho): string {
  return `${w.user}/${w.agent}@${w.machine}`;
}

/** Waiting: nobody has picked it up here, and it was not sent on to a hub. */
export function waiting(h: LocalHandoff): boolean {
  return !h.picked_up && !h.sent;
}

/** One line per local handoff, for `baton resume --list`. */
export function localLine(h: LocalHandoff): string {
  const parts = [
    ...(h.picked_up ? [`picked up by ${label(h.picked_up.by)} at ${h.picked_up.at}`] : []),
    ...(h.sent ? [`sent to ${h.sent.hub} as ${h.sent.name} v${h.sent.version} (${h.sent.id}) at ${h.sent.at}`] : []),
  ];
  const state = parts.length ? parts.join('; ') : 'waiting';
  return `${h.name} v${h.version} id=${h.id} by ${label(h.from)} at ${h.created_at}${h.to ? ` | to: ${h.to}` : ''} | ${state}`;
}

export interface LocalResume {
  /** The handoff, with its pickup recorded. */
  handoff: LocalHandoff;
  content: string;
  captured: CapturedState;
  result: ResumeResult;
  brief: SessionBrief | null;
  /** Who picked it up: the given identity, its agent filled in when none was named. */
  me: LocalWho;
  /** The sender, as `user/agent@machine`. */
  from: string;
  /** How the brief is written for the receiving agent. */
  format: BriefFormat;
  /** The brief written for the receiving agent, or the sender's note when there is no brief. */
  text: string;
}

/**
 * Resume a handoff kept in this repository: the one `baton resume` and the `baton_resume` MCP tool
 * both run when no hub is set up. Finds it ({@link findLocal}), checks or rebuilds the code state
 * byte for byte, records the pickup and writes the brief for the receiving agent. `me.agent` of
 * `cli` or `unknown` becomes the receiving agent ({@link receivingAgent}),
 * unless `agentNamed` (the person named it with --agent).
 */
export async function resumeLocal(
  repoDir: string,
  o: { ref?: string; version?: number; branch?: string; format?: BriefFormat; me: LocalWho; agentNamed?: boolean },
): Promise<LocalResume> {
  const { handoff: h, content } = await findLocal(repoDir, o.ref, o.version);
  const captured = parseHandoff(content);
  if (!captured) throw new Error(`${h.name} v${h.version} in this repository carries no code state.`);
  const brief = parseBrief(content);
  const me = { ...o.me };
  if (!o.agentNamed && (me.agent === 'unknown' || me.agent === 'cli')) me.agent = receivingAgent({ user: me.user, to: h.to, target: brief?.target });
  const branch = o.branch ?? `baton/${h.name.replace(/^handoff\//, '').replace(/[^\w./-]+/g, '-')}`;
  const result = await resumeHandoff(repoDir, captured, branch, { fallbackCommitter: fallbackCommitter(me) });
  const handoff = await markPickedUp(repoDir, h.id, me, resumeAckNote(result));
  const from = label(h.from);
  const format = o.format ?? formatFor(knownAgent(me.agent) ? me.agent : brief?.target);
  const note = handoffNote(content);
  const text = brief
    ? formatBrief(brief, format, { from, note, branch: result.branch, matches: result.matches, in_place: result.in_place }).trimEnd()
    : ['The note:', '', note].join('\n');
  return { handoff, content, captured, result, brief, me, from, format, text };
}

/** The space id local handoffs report, in the hub's artifact shape. */
export const LOCAL_SPACE = 'local';

/** Tags a hub gives the same handoff (`baton handoff` publishes with `handoff`, and `session` when it has a brief). */
function localTags(content: string): string[] {
  return ['handoff', ...(parseBrief(content) ? ['session'] : [])];
}

/**
 * A local handoff in the hub's artifact shape (what `baton_fetch` returns), so an agent reads it
 * the same way with or without a hub: a pickup is an acknowledgement, `seq` counts handoffs in
 * this repository from the oldest. Kind and MIME type are what a hub gives a handoff's name.
 */
export function localArtifact(h: LocalHandoff, content: string, seq: number): ArtifactMeta & { acks: NonNullable<ArtifactMeta['acks']> } {
  const data = Buffer.from(content, 'utf8');
  const acks = h.picked_up ? [{ by: h.picked_up.by, note: h.picked_up.note, at: h.picked_up.at }] : [];
  return {
    id: h.id,
    space: LOCAL_SPACE,
    seq,
    name: h.name,
    version: h.version,
    kind: 'text',
    mime: 'text/plain',
    text: true,
    size: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
    tags: localTags(content),
    ...(h.message ? { message: h.message } : {}),
    ...(h.to ? { to: h.to } : {}),
    author: h.from,
    created_at: h.created_at,
    acks,
    ack_count: acks.length,
    preview: data.subarray(0, 1200).toString('utf8').slice(0, 400),
  };
}

/** Every local handoff as an artifact, newest first, with its content (seq 1 is the oldest). */
async function localArtifacts(repoDir: string): Promise<{ a: ReturnType<typeof localArtifact>; content: string }[]> {
  const all = await listLocal(repoDir);
  const dir = await localDir(repoDir);
  const out = [];
  for (const [i, h] of all.entries()) {
    const content = await readFile(path.join(dir, `${h.id}.md`), 'utf8').catch(() => undefined);
    if (content !== undefined) out.push({ a: localArtifact(h, content, all.length - i), content });
  }
  return out;
}

function summary(a: ArtifactMeta): ArtifactSummary {
  const { acks: _acks, preview: _preview, ...rest } = a;
  return rest;
}

/**
 * `baton_list` / `baton ls` with no hub: the handoffs kept in this repository, filtered as a hub
 * filters (search words, prefix, tag, author, addressee, kind; the latest version of each name
 * unless all_versions), newest first, in the hub's listing shape.
 */
export async function listLocalArtifacts(repoDir: string, f: ListQuery = {}): Promise<{ artifacts: ArtifactSummary[]; seq: number }> {
  const all = await localArtifacts(repoDir);
  const terms = (f.q ?? '').toLowerCase().split(' ').filter(Boolean);
  const lower = (s: string | undefined): string | undefined => s?.toLowerCase();
  const author = lower(f.author);
  const to = lower(f.to);
  const tag = lower(f.tag);
  const latest = new Map<string, number>();
  for (const { a } of all) latest.set(a.name, Math.max(latest.get(a.name) ?? 0, a.version));
  const out = all
    .map(({ a }) => a)
    .filter((a) => {
      if (!f.all_versions && latest.get(a.name) !== a.version) return false;
      if (f.name && a.name !== f.name) return false;
      if (f.prefix && !a.name.startsWith(f.prefix)) return false;
      if (f.kind && a.kind !== f.kind) return false;
      if (tag && !a.tags.includes(tag)) return false;
      if (author && ![a.author.user, a.author.agent, a.author.machine].some((x) => x.toLowerCase() === author)) return false;
      if (to && !(a.to ?? '').split(',').map((t) => t.trim().toLowerCase()).includes(to)) return false;
      if (terms.length) {
        const hay = [a.name, a.message ?? '', a.tags.join(' '), a.preview ?? '', a.author.user, a.author.agent, a.author.machine].join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  const limit = Math.min(500, Math.max(1, Math.floor(f.limit ?? 50)));
  return { artifacts: out.slice(0, limit).map(summary), seq: all.length };
}

/**
 * `baton_fetch` / `baton pull` with no hub: one handoff kept in this repository, by id, by name
 * (newest version; `name@N` or `version` for another), in the hub's detail shape, its content cut
 * at `max_bytes` on a character boundary as a hub cuts it.
 */
export async function fetchLocal(repoDir: string, ref: string, version?: number, maxBytes?: number): Promise<ArtifactDetail> {
  const { handoff } = await findLocal(repoDir, ref, version);
  const hit = (await localArtifacts(repoDir)).find(({ a }) => a.id === handoff.id);
  if (!hit) throw new Error(`No handoff "${ref}" in this repository.`);
  const buf = Buffer.from(hit.content, 'utf8');
  let end = Math.min(maxBytes ?? buf.length, buf.length);
  while (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) end--;
  return { ...hit.a, content: buf.subarray(0, end).toString('utf8'), truncated: end < buf.length };
}
