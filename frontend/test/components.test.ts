import assert from 'node:assert/strict';
import test from 'node:test';
import { addressOf } from '../src/ui/identity';
import { ackCount, artifactRowModel } from '../src/ui/artifact-row';
import { availableActions, capabilities, compareSpec, type ActionContext } from '../src/ui/policy';
import { PRESETS } from '../src/ui/presets';
import { versionModel } from '../src/ui/detail-versions';
import { emptyListModel } from '../src/ui/empty-state';
import { capNote, filteredInboxTotal } from '../src/ui/space-stats';
import type { Artifact } from '../src/types';

function artifact(over: Partial<Artifact> = {}): Artifact {
  return {
    id: 'art_1',
    space: 'spc_1',
    seq: 1,
    name: 'plans/auth.md',
    version: 2,
    kind: 'markdown',
    mime: 'text/markdown',
    text: true,
    size: 2048,
    sha256: 'x',
    tags: [],
    author: { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
    created_at: new Date().toISOString(),
    ack_count: 0,
    ...over,
  };
}

const ALL_CAPS = { ack: true, download: true, share: true, askAgent: true, copy: true };

function ctx(over: Partial<ActionContext> = {}): ActionContext {
  return { canWrite: true, inInbox: false, text: true, previewable: false, bodyLoaded: false, caps: ALL_CAPS, ...over };
}

test('row model: kind label, first message line, badges', () => {
  const m = artifactRowModel(artifact({ message: 'take step 1\nand more', to: '*', ack_count: 1, kind: 'weird' as Artifact['kind'] }));
  assert.equal(m.kindLabel, 'FILE');
  assert.equal(m.version, ' v2');
  assert.equal(m.message, 'take step 1');
  assert.match(m.meta, /^alice · claude-code · alice-mbp · just now · 2\.0 KB$/);
  assert.deepEqual(m.badges, [
    { kind: 'to', text: '→ everyone', title: '*' },
    { kind: 'picked-up', text: '✓ picked up' },
  ]);
  assert.deepEqual(artifactRowModel(artifact()).badges, []);
  assert.equal(artifactRowModel(artifact()).kindLabel, 'MD');
});

test('ackCount prefers the records, then the count', () => {
  assert.equal(ackCount({}), 0);
  assert.equal(ackCount({ ack_count: 3 }), 3);
  assert.equal(ackCount({ acks: [], ack_count: 3 }), 0);
});

test('addressOf is the handoff address', () => {
  assert.equal(addressOf({ user: 'bob', agent: 'codex', machine: 'bob-linux' }), 'bob/codex@bob-linux');
});

test('policy: pickup only for an open handoff, a write token and an ack-capable source', () => {
  const ids = (c: ActionContext): string[] => availableActions(c).map((s) => s.id);
  assert.deepEqual(ids(ctx({ inInbox: true })), ['pickup', 'copy', 'download', 'share', 'ask-agent']);
  assert.ok(!ids(ctx({ inInbox: true, canWrite: false })).includes('pickup'));
  assert.ok(!ids(ctx({ inInbox: true, caps: { ...ALL_CAPS, ack: false } })).includes('pickup'));
  assert.ok(!ids(ctx({ inInbox: false })).includes('pickup'));
  assert.equal(availableActions(ctx({ inInbox: true }))[0]?.style, 'primary');
});

test('policy: read-only viewers cannot share; binaries cannot be copied or previewed', () => {
  const ids = (c: ActionContext): string[] => availableActions(c).map((s) => s.id);
  assert.ok(!ids(ctx({ canWrite: false })).includes('share'));
  assert.deepEqual(ids(ctx({ text: false, previewable: true })), ['download', 'share', 'ask-agent']);
  assert.deepEqual(ids(ctx({ previewable: true, caps: { ack: false, download: false, share: false, askAgent: false, copy: true } })), ['preview', 'copy']);
});

test('policy: Copy needs a clipboard port, never a particular surface', () => {
  const ids = (c: ActionContext): string[] => availableActions(c).map((s) => s.id);
  assert.ok(!ids(ctx({ caps: { ...ALL_CAPS, copy: false } })).includes('copy'));
});

test('capabilities come from the source and the environment together', () => {
  const none = {};
  const fn = async () => {};
  assert.deepEqual(capabilities({}, none), { ack: false, download: false, share: false, askAgent: false, copy: false });
  // Download needs both the bytes and a way to save them.
  assert.equal(capabilities({ raw: async () => new Blob() }, none).download, false);
  assert.equal(capabilities({}, { saveFile: fn }).download, false);
  assert.equal(capabilities({ raw: async () => new Blob() }, { saveFile: fn }).download, true);
  assert.deepEqual(capabilities({ ack: fn, share: async () => '' }, { askAgent: fn, copyText: fn }), {
    ack: true,
    download: false,
    share: true,
    askAgent: true,
    copy: true,
  });
});

test('policy: Copy starts disabled until the body is loaded', () => {
  const copy = (loaded: boolean) => availableActions(ctx({ bodyLoaded: loaded })).find((s) => s.id === 'copy');
  assert.equal(copy(false)?.enabled, false);
  assert.equal(copy(true)?.enabled, true);
});

test('compare is offered only for text with a different newest version', () => {
  assert.equal(compareSpec(true, 3, 3), null);
  assert.equal(compareSpec(false, 3, 1), null);
  assert.equal(compareSpec(true, 3, 1)?.label, 'Compare with v3');
});

test('presets carry every per-surface constant', () => {
  assert.equal(PRESETS.web.id, 'web');
  assert.equal(PRESETS.chat.id, 'chat');
  assert.equal(PRESETS.share.id, 'share');
  assert.equal(PRESETS.chat.systemTheme, 'host');
  assert.equal(PRESETS.web.systemTheme, 'page');
  assert.ok(PRESETS.chat.maxBytes <= PRESETS.web.maxBytes);
  assert.ok((PRESETS.chat.connectTimeoutMs ?? 0) > 0, 'the chat surface has a connect timeout');
  assert.equal(PRESETS.web.addressable, true);
  assert.equal(PRESETS.chat.addressable, false, 'a sandboxed frame has no address bar to write');
});

test('empty list model: the inbox and a search each offer one way out; otherwise the surface hint', () => {
  assert.deepEqual(emptyListModel('inbox', 'x', 'hint'), { text: 'No open handoffs for you.', action: { id: 'browse-all', label: 'Browse all artifacts' } });
  assert.deepEqual(emptyListModel('all', 'auth', 'hint'), { text: 'No artifacts match that search.', action: { id: 'clear-search', label: 'Clear search' } });
  assert.deepEqual(emptyListModel('all', '', PRESETS.web.emptyHint), { text: PRESETS.web.emptyHint });
});

test('version model: newest first as given, the open one marked, author and age in the title', () => {
  const v2 = artifact({ id: 'art_2', version: 2, author: { user: 'bob', agent: 'codex', machine: 'bob-linux' } });
  const v1 = artifact({ id: 'art_1', version: 1 });
  const items = versionModel([v2, v1], 'art_1');
  assert.deepEqual(
    items.map((i) => [i.label, i.current]),
    [
      ['v2', false],
      ['v1', true],
    ],
  );
  assert.equal(items[0]!.title, 'bob/codex@bob-linux, just now');
  assert.deepEqual(versionModel([], 'art_1'), []);
});

test('capNote: the inbox reports its real total; the full list only that a full page may be capped', () => {
  assert.equal(capNote('inbox', 100, 101), 'Showing the newest 100 of 101.');
  assert.equal(capNote('inbox', 3, 3), '');
  assert.equal(capNote('inbox', 3), '');
  assert.equal(capNote('all', 100, 101, 100), 'Showing the newest 100 artifacts.');
  assert.equal(capNote('all', 99, undefined, 100), '');
  assert.equal(capNote('all', 100), '', 'no page size: nothing to say');
});

test('empty list: a publisher filter names who is missing and offers to clear it', () => {
  assert.deepEqual(emptyListModel('all', '', 'hint', 'bob'), { text: 'No artifacts from bob.', action: { id: 'clear-filter', label: 'Clear filter' } });
  assert.deepEqual(emptyListModel('all', 'plan', 'hint', 'bob'), { text: 'No artifacts from bob match that search.', action: { id: 'clear-filter', label: 'Clear filter' } });
  assert.deepEqual(emptyListModel('inbox', '', 'hint', 'codex'), { text: 'No open handoffs for you from codex.', action: { id: 'clear-filter', label: 'Clear filter' } });
  assert.deepEqual(emptyListModel('all', '', 'hint'), { text: 'hint' }, 'no filter keeps the old behaviour');
});

test('inbox cap note: a publisher filter is not a cut; a capped inbox does not claim a filtered total', () => {
  // The whole inbox is in hand: a filter narrowing 2 to 1 is not "showing 1 of 2".
  assert.equal(capNote('inbox', 1, filteredInboxTotal('bob', 1, 2, 2)), '');
  assert.equal(capNote('inbox', 1, filteredInboxTotal('bob', 1, 1, 1)), '', 'static demo: total already the filtered count');
  // No filter: the real total is reported as before.
  assert.equal(capNote('inbox', 50, filteredInboxTotal('', 50, 50, 130)), 'Showing the newest 50 of 130.');
  // A capped inbox (50 of 130 in hand) narrowed by a filter: the filtered total is unknown, so nothing is claimed.
  assert.equal(capNote('inbox', 3, filteredInboxTotal('bob', 3, 50, 130)), '');
  assert.equal(capNote('inbox', 3, filteredInboxTotal('bob', 3, 50)), '');
  // A capped inbox with no filter still says so.
  assert.equal(capNote('inbox', 50, filteredInboxTotal('', 50, 50, 130)), 'Showing the newest 50 of 130.');
});

test('quick filters in the empty list: names the filters and offers to clear them', () => {
  assert.deepEqual(emptyListModel('all', '', 'hint', '', 'Waiting · #plan'), {
    text: 'No artifacts match Waiting · #plan.',
    action: { id: 'clear-quick-filters', label: 'Clear filters' },
  });
  assert.deepEqual(emptyListModel('all', '', 'hint', 'bob', '#plan'), {
    text: 'No artifacts from bob match #plan.',
    action: { id: 'clear-quick-filters', label: 'Clear filters' },
  });
  assert.deepEqual(emptyListModel('all', 'auth', 'hint', '', 'DIFF'), {
    text: 'No artifacts match DIFF and that search.',
    action: { id: 'clear-quick-filters', label: 'Clear filters' },
  });
  assert.deepEqual(emptyListModel('inbox', '', 'hint', '', 'Picked up'), {
    text: 'No open handoffs for you match Picked up.',
    action: { id: 'clear-quick-filters', label: 'Clear filters' },
  });
  assert.deepEqual(emptyListModel('inbox', '', 'hint', 'codex', 'Picked up'), {
    text: 'No open handoffs for you from codex match Picked up.',
    action: { id: 'clear-quick-filters', label: 'Clear filters' },
  });
});

test('capNote: a filtered capped list says the filters narrowed the newest page', () => {
  assert.equal(capNote('all', 2, undefined, 100, 100), 'Showing the newest 100 artifacts, narrowed by the filters.');
  assert.equal(capNote('all', 2, undefined, 100, 130), 'Showing the newest 130 artifacts, narrowed by the filters.');
  assert.equal(capNote('all', 2, undefined, 100, 40), '', 'a short list is not capped, so nothing is said');
  assert.equal(capNote('all', 100, undefined, 100), 'Showing the newest 100 artifacts.', 'no quick filter: unchanged');
});
