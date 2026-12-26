/**
 * DOM fixture for `e2e/gallery.dom.mjs`: the real `Gallery` controller and
 * components in a real page, with a fake `Source` and fake `Env` ports. No
 * hub, no host, no network: every call the gallery makes lands in `log`, and
 * the test decides what each port exists and answers.
 *
 * Built by `vite build --mode gallery-dom` into one self-contained HTML file.
 */
import type { Env } from '../src/data/env';
import { Gallery } from '../src/gallery';
import { lastUpdatedLine } from '../src/ui/last-updated';
import { PRESETS } from '../src/ui/presets';
import type { GalleryRoute } from '../src/ui/route';
import type { Artifact, Body, Snapshot, Source } from '../src/types';
import '../src/styles.css';

export interface MountOptions {
  snapshot: Snapshot;
  /** Env ports to provide besides `applyTheme`; a missing name is a missing ability. */
  ports?: ('copyText' | 'viewing' | 'saveFile' | 'askAgent' | 'renameUser')[];
  /** Source capabilities to provide besides `load`/`read`/`history`. */
  source?: ('get' | 'ack' | 'share' | 'raw')[];
  /** Version lists by name, newest first; default: the artifact alone. */
  history?: Record<string, Artifact[]>;
  /** Body text by artifact id; default: `# <name>`. */
  bodies?: Record<string, string>;
  route?: GalleryRoute;
  /** Do not load the snapshot (to see the first paint and the unavailable state). */
  noLoad?: boolean;
  /** Surface preset; default web. */
  preset?: 'web' | 'chat';
}

export interface DomLog {
  calls: string[];
  copied: string[];
  viewing: string[];
  routes: GalleryRoute[];
  retries: number;
}

const log: DomLog = { calls: [], copied: [], viewing: [], routes: [], retries: 0 };
let gallery: Gallery | null = null;
/** What the next `load()` answers; tests swap it to simulate the hub changing. */
let current: Snapshot | null = null;
/** When set, `load()` fails with this message (the host or hub stopped answering). */
let loadError: string | null = null;

function fakeSource(opts: MountOptions): Source {
  const byId = (id: string): Artifact | undefined => {
    const s = current;
    return s ? [...s.artifacts, ...s.inbox].find((a) => a.id === id) : undefined;
  };
  const body = (a: Artifact): Body => ({ content: opts.bodies?.[a.id] ?? `# ${a.name}\n` });
  const source: Source = {
    async load(q, by = '') {
      log.calls.push(by ? `load:${q}|${by}` : `load:${q}`);
      if (loadError) throw new Error(loadError);
      const s = structuredClone(current!);
      const idMatch = (a: Artifact): boolean => !by || [a.author.user, a.author.agent, a.author.machine].some((v) => v.toLowerCase() === by.toLowerCase());
      if (q) {
        s.artifacts = s.artifacts.filter((a) => a.name.includes(q));
        s.inbox = s.inbox.filter((a) => a.name.includes(q));
      }
      if (by) {
        s.artifacts = s.artifacts.filter(idMatch);
        s.inbox = s.inbox.filter(idMatch);
        s.inboxTotal = s.inbox.length;
      }
      return s;
    },
    async read(a) {
      log.calls.push(`read:${a.id}`);
      return body(a);
    },
    async history(name) {
      log.calls.push(`history:${name}`);
      const known = opts.history?.[name];
      if (known) return structuredClone(known);
      const a = current ? [...current.artifacts, ...current.inbox].find((x) => x.name === name) : undefined;
      return a ? [structuredClone(a)] : [];
    },
  };
  const has = new Set(opts.source ?? []);
  if (has.has('get')) {
    source.get = async (id) => {
      log.calls.push(`get:${id}`);
      const a = byId(id);
      if (!a) throw new Error('not found');
      return { ...structuredClone(a), ...body(a) };
    };
  }
  if (has.has('ack')) {
    source.ack = async (a) => {
      log.calls.push(`ack:${a.id}`);
      const ack = { by: current!.space.you, at: new Date().toISOString() };
      return { ...a, ack_count: (a.ack_count ?? 0) + 1, acks: [...(a.acks ?? []), ack] };
    };
  }
  if (has.has('share')) {
    source.share = async (a) => {
      log.calls.push(`share:${a.id}`);
      return `https://hub.test/s/${a.id}`;
    };
  }
  if (has.has('raw')) {
    source.raw = async (a) => {
      log.calls.push(`raw:${a.id}`);
      return new Blob([body(a).content ?? '']);
    };
  }
  return source;
}

function fakeEnv(opts: MountOptions): Env {
  const env: Env = { applyTheme: () => {} };
  const ports = new Set(opts.ports ?? []);
  if (ports.has('copyText')) {
    env.copyText = async (text) => {
      log.copied.push(text);
    };
  }
  if (ports.has('viewing')) env.viewing = (a) => log.viewing.push(a.id);
  if (ports.has('saveFile')) env.saveFile = async (_data, name) => void log.calls.push(`save:${name}`);
  if (ports.has('askAgent')) env.askAgent = async (a) => void log.calls.push(`ask:${a.id}`);
  if (ports.has('renameUser')) {
    env.renameUser = async (name) => {
      log.calls.push(`rename:${name}`);
      // As the hub does: the next listing (and the stats line) says who you act as.
      if (current) current.space.you = { ...current.space.you, user: name };
    };
  }
  return env;
}

/** Mount a fresh gallery; resolves once the first snapshot is drawn (unless `noLoad`). */
async function mount(opts: MountOptions): Promise<void> {
  log.calls.length = 0;
  log.copied.length = 0;
  log.viewing.length = 0;
  log.routes.length = 0;
  log.retries = 0;
  current = structuredClone(opts.snapshot);
  loadError = null;
  const root = document.getElementById('app')!;
  gallery = new Gallery(root, fakeSource(opts), {
    env: fakeEnv(opts),
    preset: PRESETS[opts.preset ?? 'web'],
    route: opts.route,
    onRouteChange: (route) => log.routes.push(route),
    // As the chat entry does; the gallery shows it only for a preset with `lastUpdated`.
    lastUpdatedLine,
  });
  if (!opts.noLoad) await gallery.refresh();
}

const api = {
  log,
  mount,
  get gallery(): Gallery {
    return gallery!;
  },
  /** Replace what the next `load()` answers (the hub changed). */
  setSnapshot(next: Snapshot): void {
    current = structuredClone(next);
  },
  /** Make every later `load()` fail with `message`, or answer again with null. */
  failLoads(message: string | null): void {
    loadError = message;
  },
  unavailable(): void {
    gallery!.showUnavailable('No host answered.', { label: 'Retry', run: () => void log.retries++ });
  },
};

(window as unknown as { dom: typeof api }).dom = api;
document.documentElement.dataset.ready = 'true';
