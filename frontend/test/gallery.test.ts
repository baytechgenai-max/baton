import assert from 'node:assert/strict';
import test from 'node:test';
import { addressLabel, patchSnapshot, shownNote } from '../src/gallery';

test('addressLabel humanizes broadcast addressees only', () => {
  assert.equal(addressLabel('*'), 'everyone');
  assert.equal(addressLabel('all'), 'everyone');
  assert.equal(addressLabel('everyone, bob'), 'everyone, bob');
  assert.equal(addressLabel('  bob/codex  '), 'bob/codex');
  assert.equal(addressLabel('bob@bob-linux,Anyone'), 'bob@bob-linux, everyone');
});

test('shownNote reports a cap only when the page is truncated', () => {
  assert.equal(shownNote(5, 5), '');
  assert.equal(shownNote(5, 4), '');
  assert.equal(shownNote(5), '');
  assert.equal(shownNote(200, 431), 'Showing the newest 200 of 431.');
});

test('patchSnapshot applies pickups and links in place, never list membership', () => {
  const base = {
    id: 'art_1',
    space: 'spc_1',
    seq: 1,
    name: 'plans/auth.md',
    version: 1,
    kind: 'markdown' as const,
    mime: 'text/markdown',
    text: true,
    size: 1,
    sha256: 'x',
    tags: [],
    author: { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
    created_at: '',
    ack_count: 0,
    share: 'old',
  };
  const other = { ...base, id: 'art_2', name: 'notes.md' };
  const data = {
    space: {} as never,
    artifacts: [base, other],
    inbox: [base],
    seq: 4,
  };
  const ack = { by: { user: 'bob', agent: 'codex', machine: 'bob-linux' }, at: '' };
  const next = patchSnapshot(data, [{ ...base, ack_count: 1, acks: [ack], share: undefined, version: 99, name: 'ignored' }]);
  assert.equal(next.artifacts[0]!.ack_count, 1);
  assert.deepEqual(next.artifacts[0]!.acks, [ack]);
  assert.equal(next.artifacts[0]!.share, undefined, 'an unshare clears the link');
  assert.equal(next.artifacts[0]!.version, 1, 'only pickups and the link are patched');
  assert.equal(next.inbox.length, 1, 'inbox membership is the hub listing’s job');
  assert.equal(next.inbox[0]!.ack_count, 1);
  assert.equal(next.artifacts[1], other, 'other rows are untouched');
  assert.equal(patchSnapshot(data, []), data);
});
