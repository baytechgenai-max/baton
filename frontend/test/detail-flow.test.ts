import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../src/data/env';
import { DetailFlow, binaryNote, type DetailPorts, type DetailView, type TextModel } from '../src/flows/detail';
import type { Artifact, Body, Source } from '../src/types';
import type { ActionId } from '../src/ui/policy';

/**
 * Loop 4 (2026-12-11): the detail pane's orchestration, without a DOM. Every
 * port is a fake that logs what it was asked, and the view records what it was
 * told to show. Promises are settled by hand where order matters.
 */

const ALICE = { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' };

function artifact(n: number, over: Partial<Artifact> = {}): Artifact {
  return {
    id: `art_${n}`,
    space: 'spc_1',
    seq: n,
    name: 'notes/todo.md',
    version: n,
    kind: 'markdown',
    mime: 'text/markdown',
    text: true,
    size: 10,
    sha256: `sha${n}`,
    tags: [],
    author: ALICE,
    created_at: new Date().toISOString(),
    ack_count: 0,
    ...over,
  };
}

/** A promise settled by the test. */
function later<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

interface Harness {
  flow: DetailFlow;
  view: DetailView;
  shown: string[];
  calls: string[];
  routes: (number | undefined)[];
  state: { current: boolean; compare: number | undefined; bodies: Map<string, Body>; history?: { name: string; list: Artifact[] } };
  texts: TextModel[];
}

function harness(
  a: Artifact,
  opts: {
    source?: Partial<Source>;
    env?: Partial<Env>;
    history?: Artifact[] | Promise<Artifact[]>;
    bodies?: Record<string, Body>;
    compare?: number;
    reuseHistory?: boolean;
    knownHistory?: Artifact[];
    inInbox?: boolean;
  } = {},
): Harness {
  const calls: string[] = [];
  const shown: string[] = [];
  const texts: TextModel[] = [];
  const routes: (number | undefined)[] = [];
  const state: Harness['state'] = {
    current: true,
    compare: opts.compare,
    bodies: new Map(Object.entries(opts.bodies ?? {})),
    history: opts.knownHistory ? { name: a.name, list: opts.knownHistory } : undefined,
  };
  const source: Source = {
    load: async () => {
      throw new Error('not used');
    },
    read: async (x) => {
      calls.push(`read:${x.id}`);
      return { content: `# ${x.id}\n` };
    },
    history: (name) => {
      calls.push(`history:${name}`);
      return Promise.resolve(opts.history ?? [a]);
    },
    ...opts.source,
  };
  const env: Env = { applyTheme: () => {}, ...opts.env };
  const ports: DetailPorts = {
    source,
    env,
    canWrite: true,
    inInbox: opts.inInbox ?? false,
    isCurrent: () => state.current,
    cachedBody: (id) => state.bodies.get(id),
    rememberBody: (id, body) => void state.bodies.set(id, body),
    knownHistory: (name) => (state.history?.name === name ? state.history.list : undefined),
    rememberHistory: (name, list) => void (state.history = { name, list }),
    compareVersion: () => state.compare,
    setCompareVersion: (v) => void (state.compare = v),
    emitRoute: () => void routes.push(state.compare),
    applyArtifact: (next) => void calls.push(`apply:${next.id}:${next.ack_count}`),
    refresh: async () => void calls.push('refresh'),
    reloadDetail: async () => void calls.push('reload'),
  };
  const view: DetailView = {
    showText: (m) => {
      texts.push(m);
      shown.push(m.mode === 'compare' ? `compare v${m.from}→v${m.to}` : m.mode === 'preview' ? 'preview' : `source${m.truncated ? ' (truncated)' : ''}: ${m.text.trim()}`);
    },
    showImage: (url) => void shown.push(`image ${url}`),
    showMessage: (text, isError) => void shown.push(`${isError ? 'error' : 'message'}: ${text}`),
    setCopyEnabled: (enabled, title) => void shown.push(`copy ${enabled ? 'on' : 'off'}${title ? ` (${title})` : ''}`),
    setVersions: (list, openId) => void shown.push(`versions ${list.map((x) => x.version).join(',')} open ${openId}`),
    addAction: (spec) => void shown.push(`+action ${spec.label}`),
    pending: async <T,>(id: ActionId, work: () => Promise<T>) => {
      shown.push(`busy ${id}`);
      return work();
    },
    clearFeedback: () => void shown.push('clear'),
    success: (text) => void shown.push(`ok: ${text}`),
    failure: (err, retry) => {
      shown.push(`failed: ${(err as Error).message}`);
      lastRetry = retry;
    },
    copyFailed: (err) => void shown.push(`copy failed: ${(err as Error).message}`),
    shareLink: (url) => {
      shown.push(`link ${url}`);
      return { copied: (ok) => void shown.push(ok ? 'link copied' : 'link: select to copy') };
    },
  };
  const flow = new DetailFlow(a, ports, opts.reuseHistory);
  return { flow, view, shown, calls, routes, state, texts };
}

let lastRetry: (() => void) | undefined;

test('a cached body shows at once with Copy on; no read, history fetched once', async () => {
  const a = artifact(1);
  const h = harness(a, { bodies: { art_1: { content: '# cached\n' } }, env: { copyText: async () => {} } });
  assert.equal(h.flow.actions.find((x) => x.id === 'copy')?.enabled, true, 'Copy starts enabled when the body is known');
  h.flow.start(h.view);
  assert.deepEqual(h.shown, ['source: # cached', 'copy on'], 'synchronous, before any await');
  await flush();
  assert.deepEqual(h.calls, ['history:notes/todo.md']);
});

test('a body read: Copy waits for it, the body is remembered, a truncated one says so', async () => {
  const a = artifact(1);
  const read = later<Body>();
  const h = harness(a, { source: { read: () => read.promise }, env: { copyText: async () => {} } });
  assert.equal(h.flow.actions.find((x) => x.id === 'copy')?.enabled, false);
  h.flow.start(h.view);
  assert.deepEqual(h.shown, []);
  read.resolve({ content: '# big\n', truncated: true });
  await flush();
  assert.deepEqual(h.shown, ['source (truncated): # big', 'copy on (Copies the truncated preview)']);
  assert.deepEqual(h.state.bodies.get('art_1'), { content: '# big\n', truncated: true });
});

test('the viewer moved on: a late body, history or error draws nothing', async () => {
  const read = later<Body>();
  const hist = later<Artifact[]>();
  const h = harness(artifact(2), { source: { read: () => read.promise }, history: hist.promise });
  h.flow.start(h.view);
  h.state.current = false;
  read.resolve({ content: 'late' });
  hist.resolve([artifact(2), artifact(1)]);
  await flush();
  assert.deepEqual(h.shown, []);
  assert.equal(h.state.history, undefined, 'a stale history is not remembered');

  const failing = harness(artifact(3), { source: { read: () => Promise.reject(new Error('gone')) } });
  failing.flow.start(failing.view);
  await flush();
  assert.deepEqual(failing.shown, ['error: gone']);
});

test('images and binaries: an object URL, or a note that names the way to get the bytes', async () => {
  const img = harness(artifact(1, { kind: 'image', mime: 'image/png', text: false }), { source: { imageUrl: async () => 'blob:x' } });
  img.flow.start(img.view);
  await flush();
  assert.deepEqual(img.shown, ['image blob:x']);

  const bin = harness(artifact(1, { kind: 'binary', mime: 'application/zip', text: false, size: 2048 }));
  bin.flow.start(bin.view);
  assert.deepEqual(bin.shown, ['message: Binary artifact (application/zip, 2.0 KB). Ask your agent to fetch it with baton_fetch and save_to.']);
  assert.match(binaryNote({ mime: 'application/zip', size: 10 }, true), /Use Download to save it\.$/);
});

test('history: versions and Compare appear; a reused list costs no call; one version drops a linked compare', async () => {
  const v2 = artifact(2);
  const v1 = artifact(1);
  const h = harness(v1, { history: [v2, v1], bodies: { art_1: { content: 'one' } } });
  h.flow.start(h.view);
  await flush();
  assert.deepEqual(h.shown.slice(2), ['+action Compare with v2', 'versions 2,1 open art_1']);

  const reuse = harness(v1, { reuseHistory: true, knownHistory: [v2, v1], bodies: { art_1: { content: 'one' } } });
  reuse.flow.start(reuse.view);
  await flush();
  assert.deepEqual(reuse.calls, [], 'a live ack re-render does not fetch the history again');

  const single = harness(v1, { history: [v1], compare: 3 });
  single.flow.start(single.view);
  await flush();
  assert.equal(single.state.compare, undefined);
  assert.deepEqual(single.routes, [undefined], 'the route drops the compare');
  assert.ok(!single.shown.some((x) => x.startsWith('versions')), 'a single version leaves the strip empty');
});

test('a linked compare resumes from the cache, and a missing version leaves the route', async () => {
  const v3 = artifact(3);
  const v2 = artifact(2);
  const h = harness(v2, { history: [v3, v2], compare: 3, bodies: { art_2: { content: 'two' }, art_3: { content: 'three' } } });
  h.flow.start(h.view);
  await flush();
  assert.deepEqual(h.calls, ['history:notes/todo.md'], 'both bodies came from the cache');
  const last = h.texts.at(-1);
  assert.deepEqual(last, { mode: 'compare', from: 2, to: 3, text: 'two', other: 'three' });
  assert.deepEqual(h.routes, [3]);

  h.flow.exitCompare();
  assert.deepEqual(h.texts.at(-1), { mode: 'source', text: 'two', truncated: false });
  assert.equal(h.state.compare, undefined);
  assert.deepEqual(h.routes, [3, undefined]);

  const gone = harness(v2, { history: [v3, v2], compare: 9, bodies: { art_2: { content: 'two' } } });
  gone.flow.start(gone.view);
  await flush();
  assert.equal(gone.state.compare, undefined);
  assert.deepEqual(gone.routes, [undefined]);
});

test('Compare reads the other body once, and a failed read offers a Retry that works', async () => {
  const v2 = artifact(2);
  const v1 = artifact(1);
  let fail = true;
  const h = harness(v1, {
    history: [v2, v1],
    bodies: { art_1: { content: 'one' } },
    source: {
      read: async (x) => {
        if (fail) throw new Error('host busy');
        return { content: `body of ${x.id}` };
      },
    },
  });
  h.flow.start(h.view);
  await flush();
  h.flow.act('compare');
  await flush();
  assert.deepEqual(h.shown.slice(-3), ['clear', 'busy compare', 'failed: host busy']);
  fail = false;
  lastRetry!();
  await flush();
  assert.deepEqual(h.texts.at(-1), { mode: 'compare', from: 1, to: 2, text: 'one', other: 'body of art_2' });
  assert.deepEqual(h.state.bodies.get('art_2'), { content: 'body of art_2' });
});

test('pickup: a returned record patches in place, then refreshes; no record means a re-read', async () => {
  const a = artifact(1, { to: 'web' });
  const h = harness(a, { inInbox: true, source: { ack: async (x) => ({ ...x, ack_count: 1 }) } });
  assert.equal(h.flow.actions[0]?.id, 'pickup');
  h.flow.start(h.view);
  h.flow.act('pickup');
  await flush();
  assert.deepEqual(h.calls.filter((c) => c !== 'history:notes/todo.md' && !c.startsWith('read')), ['apply:art_1:1', 'refresh']);
  assert.ok(h.shown.includes('ok: Picked up.'));

  const old = harness(a, { inInbox: true, source: { ack: async () => undefined } });
  old.flow.start(old.view);
  old.flow.act('pickup');
  await flush();
  assert.deepEqual(old.calls.filter((c) => c === 'refresh' || c === 'reload' || c.startsWith('apply')), ['refresh', 'reload']);
});

test('copy, share and ask: each reports through its own feedback, with the platform port or without it', async () => {
  const copied: string[] = [];
  const a = artifact(1);
  const h = harness(a, {
    bodies: { art_1: { content: 'hello', truncated: true } },
    env: { copyText: async (t) => void copied.push(t), askAgent: async () => {} },
    source: { share: async () => 'https://hub.test/s/x' },
  });
  h.flow.start(h.view);
  h.flow.act('copy');
  await flush();
  assert.deepEqual(copied, ['hello']);
  assert.ok(h.shown.includes('ok: Copied the visible text (truncated).'));
  h.flow.act('share');
  await flush();
  assert.deepEqual(h.shown.slice(-2), ['link https://hub.test/s/x', 'link copied']);
  assert.deepEqual(copied, ['hello', 'https://hub.test/s/x']);
  h.flow.act('ask-agent');
  await flush();
  assert.equal(h.shown.at(-1), 'ok: Sent to the chat.');

  const broken = harness(a, { bodies: { art_1: { content: 'hi' } }, env: { copyText: async () => Promise.reject(new Error('denied')) }, source: { share: async () => 'https://hub.test/s/y' } });
  broken.flow.start(broken.view);
  broken.flow.act('copy');
  await flush();
  assert.equal(broken.shown.at(-1), 'copy failed: denied');

  const noClipboard = harness(a, { bodies: { art_1: { content: 'hi' } }, source: { share: async () => 'https://hub.test/s/z' } });
  assert.equal(noClipboard.flow.actions.some((x) => x.id === 'copy'), false, 'no clipboard port, no Copy');
  noClipboard.flow.start(noClipboard.view);
  noClipboard.flow.act('share');
  await flush();
  assert.equal(noClipboard.shown.at(-1), 'link: select to copy');
});
