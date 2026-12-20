/**
 * The static demo's data adapter: a recorded replay behind the `Source` port.
 *
 * `infra/export-demo.mjs` records two stories with the real CLI: a Claude
 * Code session handed to Codex on one machine with no hub (kept in the
 * repository's .git/baton/), then through a real hub to a teammate's machine,
 * with the shared space under it (agents publish, hand off to a person, a new
 * version lands). It saves each CLI step's command and output, and what the
 * web UI would have read after each hub step, as `replay.json`.
 * This adapter answers the gallery from that file, for the step on screen.
 *
 * Read-only by construction: there is no `ack` and no `share`, so the gallery
 * hides those actions, and nothing here talks to a network. The entry
 * (`demo.ts`) fetches the file; this module does no I/O.
 */
import type { ArtifactFull } from 'baton-protocol';
import type { Artifact, Body, Snapshot, Source } from '../types';
import type { GalleryRoute } from '../ui/route';

/** A command run for the step and what it printed, word for word (recorded from the real CLI). */
export interface ReplayTerminal {
  /** The folder it ran in, by name only (e.g. "greeter"). */
  cwd: string;
  /** The machine label it ran under (e.g. "alice-mbp"), when recorded. */
  machine?: string;
  /** The command line, starting with `baton`. */
  command: string;
  output: string;
  /** Exit status when it was not 0. */
  exit?: number;
  /** "stdout" when only standard output is shown (the brief on stderr is the same as the step before). */
  stream?: 'stdout';
}

/** A step recorded with a hub: what the web UI showed the viewer. */
export interface HubView {
  /** What the gallery opens for this step (selection, compare, tab). */
  route: GalleryRoute;
  /** The viewer's listing, inbox and space overview after the step. */
  snapshot: Snapshot;
  /** Version lists by artifact name, newest first. */
  history: Record<string, Artifact[]>;
  /** Full records (with pickups) by artifact id, for single reads. */
  records: Record<string, ArtifactFull>;
}

/**
 * One recorded moment of the story, as the viewer saw it. A step with no hub
 * has no web UI to show: it carries `store`, what the repository keeps after
 * it (`baton resume --list`), instead of the gallery's data.
 */
export type ReplayStep = ReplayStepBase & ((HubView & { store?: undefined }) | ({ store: ReplayTerminal } & { [K in keyof HubView]?: undefined }));

interface ReplayStepBase {
  /** Short label for the step strip, e.g. "Handoff". */
  title: string;
  /** One sentence under the strip: what just happened. */
  caption: string;
  /** The command behind this step and its output, when it was a terminal step. */
  terminal?: ReplayTerminal;
}

export interface Replay {
  format: 1;
  /** The newest timestamp in the story (ISO); the page shifts the story so it ends just now. */
  story_end: string;
  steps: ReplayStep[];
  /** Text content by artifact id (bodies are immutable per version). */
  bodies: Record<string, string>;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/**
 * A copy of `value` with every ISO timestamp moved by `deltaMs`, so a replay
 * recorded days ago still reads "2m ago" rather than "3 days ago".
 */
export function shiftTimes<T>(value: T, deltaMs: number): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return ISO.test(v) ? new Date(Date.parse(v) + deltaMs).toISOString() : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** Throws unless `raw` has the shape this adapter reads. */
export function parseReplay(raw: unknown): Replay {
  const r = raw as Partial<Replay> | null;
  if (!r || r.format !== 1 || !Array.isArray(r.steps) || r.steps.length === 0 || !r.bodies || typeof r.story_end !== 'string') {
    throw new Error('This demo recording is missing or in an unknown format.');
  }
  const badTerminal = (t: ReplayTerminal | undefined): boolean => !t || typeof t.command !== 'string' || typeof t.output !== 'string' || typeof t.cwd !== 'string';
  for (const step of r.steps) {
    const hubView = Boolean(step && step.snapshot && Array.isArray(step.snapshot.artifacts) && step.history && step.records);
    // A no-hub step has the repository's list in place of the gallery's data, and nothing else.
    const noHub = Boolean(step && step.store !== undefined && !step.snapshot && !step.history && !step.records);
    if (!hubView && !noHub) throw new Error('This demo recording has a malformed step.');
    if ((step.terminal !== undefined && badTerminal(step.terminal)) || (noHub && badTerminal(step.store))) {
      throw new Error('This demo recording has a malformed terminal step.');
    }
  }
  if (!r.steps.some((s) => s.snapshot)) throw new Error('This demo recording has no step with a hub.');
  return r as Replay;
}

/** Search the way the hub does for the viewer: name, message, tags and the addressee. */
function matches(a: Artifact, q: string): boolean {
  const needle = q.toLowerCase();
  return [a.name, a.message ?? '', a.to ?? '', ...a.tags].some((field) => field.toLowerCase().includes(needle));
}

/**
 * A read-only `Source` over a replay. `step()` names the step on screen; it is
 * read on every call, so moving through the story needs no new source.
 */
export function staticSource(replay: Replay, step: () => number): Source {
  // A no-hub step has no gallery; a gallery still answering (a late refresh from the step before)
  // reads the nearest hub step instead.
  const hubSteps = replay.steps.flatMap((s, i) => (s.snapshot ? [i] : []));
  const at = (): HubView => {
    const i = Math.min(Math.max(step(), 0), replay.steps.length - 1);
    const j = [...hubSteps].reverse().find((k) => k <= i) ?? hubSteps[0]!;
    return replay.steps[j] as HubView;
  };
  const body = (a: Artifact): Body => {
    const content = replay.bodies[a.id];
    return content === undefined ? {} : { content };
  };
  return {
    async load(q) {
      const s = structuredClone(at().snapshot);
      const query = q.trim();
      if (query) {
        s.artifacts = s.artifacts.filter((a) => matches(a, query));
        s.inbox = s.inbox.filter((a) => matches(a, query));
        s.inboxTotal = s.inbox.length;
      }
      return s;
    },
    async read(a) {
      return body(a);
    },
    async get(id) {
      const record = at().records[id];
      if (!record) throw new Error('That artifact is not part of this step of the demo.');
      return { ...structuredClone(record), ...body(record) };
    },
    async history(name) {
      return structuredClone(at().history[name] ?? []);
    },
    async raw(a) {
      return new Blob([replay.bodies[a.id] ?? ''], { type: a.mime || 'text/plain' });
    },
  };
}
