import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { formatBrief, formatFor, parseBrief } from './brief.js';
import type { BriefFormat, SessionBrief } from './brief.js';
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
}

/** Picked-up handoffs kept as history; older picked-up ones are removed. Open ones always stay. */
export const KEEP = 10;

/** Where local handoffs live, relative to the git directory. */
export const LOCAL_DIR = path.join('baton', 'handoffs');

function gitOut(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      if (err) reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'git is not installed or not on PATH.' : `${cwd} is not inside a git checkout. ${String(stderr).trim()}`));
      else resolve(stdout.trim());
    });
  });
}

/** The folder this repository's local handoffs live in (shared by all its worktrees). */
export async function localDir(repoDir: string): Promise<string> {
  const common = await gitOut(repoDir, ['rev-parse', '--git-common-dir']);
  return path.join(path.resolve(repoDir, common), LOCAL_DIR);
}

const ID = /^lh_[0-9a-z]+_[0-9a-f]{6}$/;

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
    if (!n.endsWith('.json') || !ID.test(n.slice(0, -5))) continue;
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
    hit = all.find((h) => !h.picked_up);
    if (!hit) {
      throw new Error(
        all.length
          ? `No handoff is waiting in this repository: the newest, ${all[0]!.name} v${all[0]!.version}, was picked up by ${label(all[0]!.picked_up!.by)}. \`baton resume --list\` lists them; \`baton resume <name>\` takes one again.`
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
  return { handoff: hit, content: await readFile(path.join(dir, `${hit.id}.md`), 'utf8') };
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

function label(w: LocalWho): string {
  return `${w.user}/${w.agent}@${w.machine}`;
}

/** One line per local handoff, for `baton resume --list`. */
export function localLine(h: LocalHandoff): string {
  const state = h.picked_up ? `picked up by ${label(h.picked_up.by)} at ${h.picked_up.at}` : 'waiting';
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
  const format = o.format ?? formatFor(/^(claude|codex)/i.test(me.agent) ? me.agent : brief?.target);
  const note = handoffNote(content);
  const text = brief
    ? formatBrief(brief, format, { from, note, branch: result.branch, matches: result.matches, in_place: result.in_place }).trimEnd()
    : ['The note:', '', note].join('\n');
  return { handoff, content, captured, result, brief, me, from, format, text };
}
