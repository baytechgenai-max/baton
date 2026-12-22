import assert from 'node:assert/strict';
import test from 'node:test';
import { artifactMatches, authorMatches, filterValue, identityOptions } from '../src/filter';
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
    tags: ['plan'],
    author: { user: 'alice', agent: 'claude-code', machine: 'Alice-MBP' },
    created_at: '2026-01-01T11:00:00.000Z',
    ack_count: 0,
    ...over,
  };
}

test('authorMatches matches any of user, agent or machine, whole and case-insensitive', () => {
  const who = { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' };
  assert.ok(authorMatches(who, 'alice'));
  assert.ok(authorMatches(who, 'Claude-Code'));
  assert.ok(authorMatches(who, ' ALICE-MBP '));
  assert.ok(authorMatches(who, ''), 'no filter matches everyone');
  assert.ok(!authorMatches(who, 'ali'), 'a partial name is not a match');
  assert.ok(!authorMatches(who, 'bob'));
});

test('artifactMatches combines the publisher filter with every search word', () => {
  const a = artifact();
  assert.ok(artifactMatches(a, '', ''));
  assert.ok(artifactMatches(a, '', 'alice-mbp'));
  assert.ok(!artifactMatches(a, '', 'bob'));
  assert.ok(artifactMatches(a, '', 'ALICE'), 'the filter is case-insensitive');
  assert.ok(artifactMatches(a, 'auth plan'));
  assert.ok(artifactMatches(a, 'alice claude'), 'the author labels are searchable');
  assert.ok(!artifactMatches(a, 'auth review'), 'every word must match');
  assert.ok(!artifactMatches(a, 'auth', 'bob'), 'the filter still applies to a search');
  assert.ok(artifactMatches(a, 'second pass', 'claude-code') === false);
  assert.ok(artifactMatches(artifact({ message: 'second pass' }), 'SECOND pass', 'claude-code'));
});

test('identityOptions lists people, agents and machines once each, in the order met', () => {
  const map = identityOptions([
    { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
    { user: 'bob', agent: 'codex', machine: 'bob-linux' },
    { user: 'Alice', agent: 'codex', machine: 'alice-mbp' },
  ]);
  assert.deepEqual([...map.values()], [
    { group: 'user', value: 'alice' },
    { group: 'agent', value: 'claude-code' },
    { group: 'machine', value: 'alice-mbp' },
    { group: 'user', value: 'bob' },
    { group: 'agent', value: 'codex' },
    { group: 'machine', value: 'bob-linux' },
  ]);
  assert.deepEqual([...identityOptions([{ user: '', agent: '', machine: '' }]).values()], [], 'empty labels are skipped');
});

test('filterValue picks the option that matches a linked filter in any letter case', () => {
  const values = ['alice', 'codex', 'alice-mbp'];
  assert.equal(filterValue(values, 'codex'), 'codex');
  assert.equal(filterValue(values, 'CODEX'), 'codex', 'a hand-typed ?by=CODEX still shows the codex option');
  assert.equal(filterValue(values, ' Alice-MBP '), 'alice-mbp');
  assert.equal(filterValue(values, 'nobody'), 'nobody', 'a name with no option yet stays as typed');
  assert.equal(filterValue(values, ''), '');
  assert.equal(filterValue(values, '  '), '');
});
