import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeQuick,
  quickFacets,
  quickFilterActive,
  quickFilterGroups,
  quickFilterKey,
  quickFilterMatches,
} from '../src/filter';
import { quickSummary } from '../src/ui/quick-filters';
import type { Artifact } from '../src/types';

function artifact(over: Partial<Artifact> = {}): Artifact {
  return {
    id: 'art_1',
    space: 'spc_1',
    seq: 1,
    name: 'plans/auth.md',
    version: 1,
    kind: 'markdown',
    mime: 'text/markdown',
    text: true,
    size: 10,
    sha256: 'x',
    tags: [],
    author: { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
    created_at: '2026-01-01T11:00:00.000Z',
    ack_count: 0,
    ...over,
  };
}

const waiting = artifact({ id: 'art_w', name: 'plans/auth.md', to: 'bob', tags: ['plan', 'auth'] });
const picked = artifact({
  id: 'art_p',
  name: 'review/x.diff',
  kind: 'diff',
  mime: 'text/x-diff',
  to: 'bob',
  tags: ['review'],
  ack_count: 1,
});
const plain = artifact({ id: 'art_n', name: 'notes/n.md', kind: 'markdown', tags: ['plan'] });
const pickedNoTo = artifact({ id: 'art_q', name: 'results/bench.csv', kind: 'csv', mime: 'text/csv', ack_count: 2 });
const all = [plain, picked, pickedNoTo, waiting];

test('normalizeQuick keeps only valid values and lowercases the tag', () => {
  assert.deepEqual(normalizeQuick({}), {});
  assert.deepEqual(normalizeQuick({ state: 'waiting', kind: 'diff', tag: '  PR:142 ' }), { state: 'waiting', kind: 'diff', tag: 'pr:142' });
  assert.deepEqual(
    normalizeQuick({ state: 'open' as never, kind: 'zip' as never, tag: 'not a tag' }),
    {},
    'unknown status or kind and a tag the hub would refuse are dropped',
  );
  assert.deepEqual(normalizeQuick({ tag: 'x'.repeat(41) }), {}, 'a tag longer than 40 chars is dropped');
  assert.deepEqual(normalizeQuick({ state: 'picked-up', kind: 'svg', tag: 'v1.2-rc_3:a' }), { state: 'picked-up', kind: 'svg', tag: 'v1.2-rc_3:a' });
});

test('quickFilterActive and quickFilterKey describe the filter for routes and list signatures', () => {
  assert.equal(quickFilterActive({}), false);
  assert.equal(quickFilterActive({ tag: 'plan' }), true);
  assert.equal(quickFilterKey({}), '||');
  assert.equal(quickFilterKey({ state: 'waiting', kind: 'diff', tag: 'plan' }), 'waiting|diff|plan');
  assert.notEqual(quickFilterKey({ tag: 'plan' }), quickFilterKey({ tag: 'auth' }));
});

test('quickFilterMatches: status is a handoff nobody picked up vs one that was picked up', () => {
  assert.ok(quickFilterMatches(waiting, {}), 'no filter matches everything');
  assert.ok(quickFilterMatches(waiting, { state: 'waiting' }));
  assert.ok(!quickFilterMatches(waiting, { state: 'picked-up' }));
  assert.ok(quickFilterMatches(picked, { state: 'picked-up' }));
  assert.ok(!quickFilterMatches(picked, { state: 'waiting' }), 'an acknowledged handoff is not waiting');
  assert.ok(!quickFilterMatches(plain, { state: 'waiting' }), 'a plain artifact is not a handoff');
  assert.ok(!quickFilterMatches(plain, { state: 'picked-up' }));
  assert.ok(quickFilterMatches(pickedNoTo, { state: 'picked-up' }), 'a picked-up artifact without an addressee still counts as picked up');
  assert.ok(quickFilterMatches(picked, { state: 'picked-up', kind: 'diff', tag: 'review' }), 'filters combine with AND');
  assert.ok(!quickFilterMatches(picked, { state: 'picked-up', kind: 'markdown' }));
  assert.ok(!quickFilterMatches(waiting, { state: 'waiting', tag: 'review' }));
  assert.ok(quickFilterMatches(waiting, { tag: 'PLAN' }), 'tag matching is case-insensitive');
  assert.ok(!quickFilterMatches(plain, { kind: 'diff' }));
});

test('quickFacets counts statuses, kinds and tags once per artifact', () => {
  const dup = artifact({ id: 'art_d', kind: 'csv', tags: ['Plan', 'plan', 'bench'] });
  const f = quickFacets([...all, dup]);
  assert.deepEqual(f.states, [
    { value: 'waiting', count: 1 },
    { value: 'picked-up', count: 2 },
  ]);
  assert.deepEqual(f.kinds, [
    { value: 'markdown', count: 2 },
    { value: 'diff', count: 1 },
    { value: 'csv', count: 2 },
  ]);
  assert.deepEqual(f.tags, [
    { value: 'plan', count: 3 },
    { value: 'auth', count: 1 },
    { value: 'bench', count: 1 },
    { value: 'review', count: 1 },
  ]);
  assert.deepEqual(quickFacets([]), { states: [], kinds: [], tags: [] });
});

test('quickFilterGroups hides the kind chips when there is only one kind, and keeps an active value even when missing', () => {
  const mdOnly = [artifact({ id: 'a', kind: 'markdown' }), artifact({ id: 'b', kind: 'markdown' })];
  assert.deepEqual(quickFilterGroups(mdOnly, {}), { states: [], kinds: [], tags: [] }, 'one kind and nothing else: no quick filter bar');
  assert.deepEqual(quickFilterGroups(mdOnly, { kind: 'markdown' }).kinds, [{ value: 'markdown', count: 2 }], 'an active kind shows even when it is the only kind');
  assert.deepEqual(
    quickFilterGroups(mdOnly, { kind: 'diff' }).kinds,
    [{ value: 'markdown', count: 2 }, { value: 'diff', count: 0 }],
    'an active kind makes the group visible, and a linked kind missing here gets a chip to turn it off',
  );
  assert.deepEqual(quickFilterGroups(mdOnly, { tag: 'plan' }).tags, [{ value: 'plan', count: 0 }]);
  assert.deepEqual(quickFilterGroups(mdOnly, { state: 'picked-up' }).states, [{ value: 'picked-up', count: 0 }]);

  const g = quickFilterGroups(all, { tag: 'missing' });
  assert.deepEqual(g.states, [
    { value: 'waiting', count: 1 },
    { value: 'picked-up', count: 2 },
  ]);
  assert.equal(g.kinds.length, 3, 'two or more kinds get chips');
  assert.deepEqual(g.tags.at(-1), { value: 'missing', count: 0 });
});

test('quickSummary names the active filters in status, kind, tag order', () => {
  assert.equal(quickSummary({}), '');
  assert.equal(quickSummary({ state: 'waiting' }), 'Waiting');
  assert.equal(quickSummary({ state: 'picked-up', kind: 'diff', tag: 'plan' }), 'Picked up · DIFF · #plan');
  assert.equal(quickSummary({ kind: 'csv' }), 'CSV');
  assert.equal(quickSummary({ tag: 'pr:142' }), '#pr:142');
});
