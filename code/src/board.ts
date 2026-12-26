import { stat } from 'node:fs/promises';
import { listLocal, localDir } from './local.js';
import type { LocalHandoff, LocalWho } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import type { HandoffState } from './timeline.js';

/**
 * The folder's handoffs as a board by state: `baton board`.
 *
 * Read-only: the same local handoffs `baton resume --list`, `baton ls`, `baton pull`, `baton
 * timeline`, `baton digest` and `baton gc` read (`.git/baton/handoffs/`, `listLocal`), grouped
 * into the three states the store records: `waiting` (nobody has picked it up and it was not sent
 * to a hub), `picked_up` and `sent`. Each column lists its handoffs newest first, as `listLocal`
 * orders them; each card is the short id, the name, who sent it and who it is for, and its age in
 * whole days.
 *
 * Text lays the columns side by side when they fit the terminal width (80 when output is not a
 * terminal), otherwise stacks them as sections under each other — a narrow terminal gets the
 * stacked layout. Nothing new is stored and nothing is written; names, ids, identities and
 * addressees are masked (`maskSecrets`, home folders as `~`) and capped, as in the brief.
 */

/** The states the local store records, in board order. */
export const BOARD_STATES: readonly HandoffState[] = ['waiting', 'picked_up', 'sent'];

export const BOARD_DAY_MS = 24 * 60 * 60 * 1000;

/** Width the text layout assumes when it is not told one (not a terminal, or unknown). */
export const BOARD_DEFAULT_WIDTH = 80;

/** Caps on what a card carries, and the gaps between side-by-side columns. */
export const BOARD_LIMITS = {
  /** Longest handoff name kept. */
  name: 100,
  /** Longest identity (`user/agent@machine`) or addressee kept. */
  who: 100,
  /** Longest handoff id kept. */
  id: 80,
  /** Spaces between side-by-side columns. */
  gap: 2,
} as const;

/** One card on the board. */
export interface BoardCard {
  /** The full handoff id (`lh_…`), masked; the text layout shows the short id. */
  id: string;
  name: string;
  /** Who sent it: `user/agent@machine`, masked. */
  from: string;
  /** Who it is for, when it names someone, masked. */
  to?: string;
  /** Whole days since `createdAt`, floored; 0 for a handoff stamped now or later. */
  ageDays: number;
  /** When it was created (ISO, as the store records it). */
  createdAt: string;
}

/** One column of the board: a state, its count and its cards, newest first. */
export interface BoardColumn {
  state: HandoffState;
  count: number;
  items: BoardCard[];
}

/** The board as `--json` prints it. */
export interface BoardReport {
  columns: BoardColumn[];
  total: number;
}

export interface BoardOptions {
  /** Clock for the ages (ms or Date); default now. */
  now?: number | Date;
  /** The space to read; only the local store (`local`) exists here. */
  space?: string;
}

export interface RenderBoardOptions {
  /** Terminal width in columns. Default {@link BOARD_DEFAULT_WIDTH}. */
  width?: number;
}

const STATE_LABEL: Record<HandoffState, string> = { waiting: 'Waiting', picked_up: 'Picked up', sent: 'Sent' };
const D = BOARD_LIMITS;

/** Masked, collapsed and capped text, as in the brief, the timeline and the digest. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

function whoLabel(who: LocalWho | undefined): string {
  return clean(`${who?.user ?? 'unknown'}/${who?.agent ?? 'unknown'}@${who?.machine ?? 'unknown'}`, D.who);
}

/** The short id shown on a card: the handoff id without its `lh_` prefix, capped. */
export function shortBoardId(id: string): string {
  const bare = id.startsWith('lh_') ? id.slice(3) : id;
  return bare.length <= 14 ? bare : `${bare.slice(0, 13)}…`;
}

/** Waiting, picked up or sent, as `baton timeline` and `baton digest` read a local handoff's state. */
function stateOf(h: LocalHandoff): HandoffState {
  return h.picked_up ? 'picked_up' : h.sent ? 'sent' : 'waiting';
}

function checkSpace(space: string | undefined): void {
  if (space === undefined) return;
  if (space.trim() !== 'local') {
    throw new Error(
      `Unknown space "${space}": baton board only reads this repository's local store (space "local"); it never reads a hub or another space.`,
    );
  }
}

const newestFirst = (a: LocalHandoff, b: LocalHandoff): number =>
  b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);

/**
 * Group local handoffs into the board. Pure: no I/O. Every state has a column, in the order
 * waiting, picked up, sent; each column is newest first (ties by id), and `total` is every card.
 */
export function buildBoard(handoffs: LocalHandoff[], opts: BoardOptions = {}): BoardReport {
  const now = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const sorted = [...handoffs].sort(newestFirst);
  const byState: Record<HandoffState, BoardCard[]> = { waiting: [], picked_up: [], sent: [] };
  for (const h of sorted) {
    const created = Date.parse(h.created_at);
    const ageDays = Number.isFinite(created) ? Math.max(0, Math.floor((now - created) / BOARD_DAY_MS)) : 0;
    const to = h.to ? clean(h.to, D.who) : undefined;
    byState[stateOf(h)].push({
      id: clean(h.id, D.id),
      name: clean(h.name, D.name),
      from: whoLabel(h.from),
      ...(to ? { to } : {}),
      ageDays,
      createdAt: h.created_at,
    });
  }
  const columns: BoardColumn[] = BOARD_STATES.map((state) => ({ state, count: byState[state].length, items: byState[state] }));
  return { columns, total: columns.reduce((n, c) => n + c.count, 0) };
}

/** The local handoffs of this repository; a folder outside a git checkout has none (as `baton digest` reads it). */
async function localHandoffs(repoDir: string): Promise<LocalHandoff[]> {
  try {
    const info = await stat(repoDir);
    if (!info.isDirectory()) return [];
  } catch {
    return [];
  }
  try {
    await localDir(repoDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not inside a git checkout|No such file or directory|ENOENT/.test(msg)) return [];
    throw err;
  }
  return listLocal(repoDir);
}

/** Read this folder's local handoffs and build the board. Read-only: never writes or picks anything up. */
export async function runBoard(repoDir: string, opts: BoardOptions = {}): Promise<BoardReport> {
  checkSpace(opts.space);
  const handoffs = await localHandoffs(repoDir);
  return buildBoard(handoffs, opts);
}

/** One column as text lines: its header and count, then a three-line card per handoff. */
function columnLines(col: BoardColumn): string[] {
  const lines = [`${STATE_LABEL[col.state]} (${col.count})`];
  if (col.items.length === 0) {
    lines.push('  (none)');
    return lines;
  }
  for (const [i, item] of col.items.entries()) {
    if (i > 0) lines.push('');
    lines.push(`  ${shortBoardId(item.id)}  ${item.ageDays}d`);
    lines.push(`  ${item.name}`);
    lines.push(`  ${item.from} -> ${item.to ?? 'anyone'}`);
  }
  return lines;
}

/**
 * The board as text. Columns sit side by side when every column's widest line fits, with
 * {@link BOARD_LIMITS.gap} spaces between them; otherwise they are stacked as sections under
 * each other. An empty board prints `No handoffs.`
 */
export function renderBoard(report: BoardReport, opts: RenderBoardOptions = {}): string {
  if (report.total === 0) return 'No handoffs.';
  const width = opts.width !== undefined && opts.width > 0 ? Math.floor(opts.width) : BOARD_DEFAULT_WIDTH;
  const blocks = report.columns.map(columnLines);
  const widths = blocks.map((b) => Math.max(...b.map((l) => l.length)));
  const gap = ' '.repeat(D.gap);
  const sideBySideWidth = widths.reduce((n, w) => n + w, 0) + D.gap * (blocks.length - 1);
  if (sideBySideWidth > width) return blocks.map((b) => b.join('\n')).join('\n\n');
  const height = Math.max(...blocks.map((b) => b.length));
  const rows: string[] = [];
  for (let r = 0; r < height; r++) {
    const cells = blocks.map((b, i) => (b[r] ?? '').padEnd(widths[i]!));
    rows.push(cells.join(gap).trimEnd());
  }
  return rows.join('\n');
}
