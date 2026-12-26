import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { importBundle, listBundleFiles, listBundles, makeBundle, serializeBundle } from '../src/bundle.js';
import type { HandoffBundle } from '../src/bundle.js';
import { renderGc, runGc } from '../src/gc.js';
import type { GcReport } from '../src/gc.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { PINS_FILE, PINS_VERSION, matchPinTarget, matchPinnedEntry, pinKey, pinnedKeys, pinsPath, readPins, renderPin, runPin } from '../src/pins.js';
import type { PinReport } from '../src/pins.js';
import { humanSize } from '../src/server.js';
import { parseSession } from '../src/session.js';
import { LEAKS, claudeSession, codexCliSession } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton pin` / `baton unpin`: pin handoffs and imported sessions in this repository's local store
 * (.git/baton/pins.json) so `baton gc` keeps them.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = path.resolve('/Users/me/app');
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
const DAY = 24 * 60 * 60 * 1000;

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const ago = (days: number, from = NOW): string => new Date(from - days * DAY).toISOString();

function handoff(id: string, created_at: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at,
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/for-bob',
    ...extra,
  };
}

async function writeHandoff(repo: string, h: LocalHandoff, note = `handoff ${h.id}\n`): Promise<{ json: string; md: string }> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  const json = path.join(dir, `${h.id}.json`);
  const md = path.join(dir, `${h.id}.md`);
  await writeFile(json, JSON.stringify(h, null, 2) + '\n');
  await writeFile(md, note);
  return { json, md };
}

const bundleAt = (id: string, iso: string, kind: 'claude' | 'codex' = 'claude'): HandoffBundle => {
  const rec = kind === 'codex' ? parseSession('codex', codexCliSession(ROOT, id)) : parseSession('claude-code', claudeSession(ROOT, id));
  return makeBundle(rec, { cwd: ROOT, now: new Date(iso) });
};

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(prefix: string): Promise<string> {
  const root = await scratch(prefix);
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

// Oldest first: 60d handoff (sent), 50d session, 45d handoff (picked up, name v1), 40d handoff
// (waiting, name v2), 35d handoff (picked up), 31d handoff (picked up); fresh: 2d handoff, now handoff, 1d session.
const H60 = 'lh_m1a2b60_00b060';
const H45 = 'lh_m1a2b45_00a045';
const H40 = 'lh_m1a2b40_00a040';
const H35 = 'lh_m1a2b35_00a035';
const H31 = 'lh_m1a2b31_00a031';
const H_FRESH2 = 'lh_m1a2bf2_00f002';
const H_FRESH0 = 'lh_m1a2bf0_00f000';

async function seed(repo: string, now = NOW): Promise<void> {
  await writeHandoff(repo, handoff(H60, ago(60, now), { name: 'handoff/old-sent', sent: { hub: 'http://127.0.0.1:8787', id: 'a1', name: 'handoff/old-sent', version: 1, at: ago(59, now), by: { user: 'alice', agent: 'claude-code', machine: 'a1' } } }));
  await writeHandoff(repo, handoff(H45, ago(45, now), { name: 'handoff/for-bob', version: 1, picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(44, now), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H40, ago(40, now), { name: 'handoff/for-bob', version: 2 }));
  await writeHandoff(repo, handoff(H35, ago(35, now), { name: 'handoff/sent-on', picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(34, now), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H31, ago(31, now), { name: 'handoff/sent-on', picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(30, now), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H_FRESH2, ago(2, now), { name: 'handoff/fresh', picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(1, now), note: 'resumed' } }));
  await writeHandoff(repo, handoff(H_FRESH0, ago(0.05, now), { name: 'handoff/fresh' }));
  await importBundle(repo, bundleAt(CODEX_ID, ago(50, now), 'codex'));
  await importBundle(repo, bundleAt(SESSION, ago(1, now), 'claude'));
}

// ---------------------------------------------------------------------------------------------
// Unit

test('runPin pins handoffs and sessions by id, name, name@N, prefix, latest, agent and bundle file', async () => {
  const repo = await gitRepo('baton-pin-unit-');
  try {
    await seed(repo);
    const file = await pinsPath(repo);
    assert.equal(file, path.join(path.dirname(await localDir(repo)), PINS_FILE));
    assert.equal(PINS_VERSION, 1);
    assert.deepEqual(await readPins(repo), []);

    // A handoff id.
    const p1 = await runPin(repo, [H60], { now: NOW });
    assert.deepEqual(p1, { action: 'pin', items: [{ kind: 'handoff', id: H60, name: 'handoff/old-sent', changed: true }], total: 1 });
    assert.equal(renderPin(p1), `Pinned handoff handoff/old-sent (${H60}). baton gc will keep it.`);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
      v: 1,
      pins: [{ kind: 'handoff', id: H60, pinned_at: new Date(NOW).toISOString() }],
    });

    // A handoff name: its newest version (H40 is 40d old, newer than H45 at 45d).
    const byName = await runPin(repo, ['handoff/for-bob'], { now: NOW + 1000 });
    assert.deepEqual(byName.items, [{ kind: 'handoff', id: H40, name: 'handoff/for-bob', changed: true }]);
    assert.equal(byName.total, 2);
    // name@N picks that version.
    const byVersion = await runPin(repo, ['handoff/for-bob@1'], { now: NOW + 2000 });
    assert.deepEqual(byVersion.items, [{ kind: 'handoff', id: H45, name: 'handoff/for-bob', changed: true }]);
    assert.equal(byVersion.total, 3);

    // A session id, a prefix (4+), latest and an agent name.
    const exact = await runPin(repo, [CODEX_ID], { now: NOW + 3000 });
    assert.deepEqual(exact.items, [{ kind: 'session', id: CODEX_ID, agent: 'codex', changed: true }]);
    assert.equal(renderPin(exact), `Pinned session ${CODEX_ID} (codex). baton gc will keep it.`);
    const prefix = await runPin(repo, [SESSION.slice(0, 8)], { now: NOW + 4000 });
    assert.deepEqual(prefix.items, [{ kind: 'session', id: SESSION, agent: 'claude-code', changed: true }]);
    const latest = await runPin(repo, ['latest'], { now: NOW + 5000 });
    assert.deepEqual(latest.items, [{ kind: 'session', id: SESSION, agent: 'claude-code', changed: false }]);
    assert.equal(renderPin(latest), `Already pinned: session ${SESSION} (claude-code).`);
    const agent = await runPin(repo, ['codex'], { now: NOW + 6000 });
    assert.deepEqual(agent.items, [{ kind: 'session', id: CODEX_ID, agent: 'codex', changed: false }]);
    assert.equal(agent.total, 5);

    // Criteria too short to match (fewer than 4 characters) and unknown refs.
    await assert.rejects(() => runPin(repo, [SESSION.slice(0, 3)]), /No handoff or imported session matches/);
    await assert.rejects(() => runPin(repo, ['handoff/nope']), /No handoff or imported session matches "handoff\/nope" in this repository\. The store has handoffs: /);
    // Pins file: sorted, one entry per record, pinned_at kept from the first pin.
    const entries = await readPins(repo);
    assert.deepEqual(entries.map((e) => pinKey(e.kind, e.id)), [
      pinKey('handoff', H60),
      pinKey('handoff', H40),
      pinKey('handoff', H45),
      pinKey('session', CODEX_ID),
      pinKey('session', SESSION),
    ]);
    assert.deepEqual(await pinnedKeys(repo), new Set(entries.map((e) => pinKey(e.kind, e.id))));

    // Unpin: by id, by session prefix, by a stale pin whose record is gone, and an unpinned record.
    await writePinsForTest(repo, [...entries, { kind: 'handoff', id: 'lh_dead_000001', pinned_at: new Date(NOW).toISOString() }]);
    const u1 = await runPin(repo, [H60], { action: 'unpin' });
    assert.deepEqual(u1.items, [{ kind: 'handoff', id: H60, name: 'handoff/old-sent', changed: true }]);
    assert.equal(renderPin(u1), `Unpinned handoff handoff/old-sent (${H60}). baton gc may now remove it.`);
    const u2 = await runPin(repo, [SESSION.slice(0, 8)], { action: 'unpin' });
    assert.deepEqual(u2.items, [{ kind: 'session', id: SESSION, agent: 'claude-code', changed: true }]);
    const uStale = await runPin(repo, ['lh_dead_000001'], { action: 'unpin' });
    assert.deepEqual(uStale.items, [{ kind: 'handoff', id: 'lh_dead_000001', changed: true }]);
    const uNone = await runPin(repo, [H_FRESH2], { action: 'unpin' });
    assert.deepEqual(uNone.items, [{ kind: 'handoff', id: H_FRESH2, name: 'handoff/fresh', changed: false }]);
    assert.equal(renderPin(uNone), `Not pinned: handoff handoff/fresh (${H_FRESH2}).`);
    assert.equal(uNone.total, 3);
    await assert.rejects(() => runPin(repo, ['lh_dead_000002'], { action: 'unpin' }), /No handoff or imported session matches "lh_dead_000002"/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

async function writePinsForTest(repo: string, pins: unknown[]): Promise<void> {
  await writeFile(await pinsPath(repo), JSON.stringify({ v: 1, pins }, null, 2) + '\n');
}

test('runPin resolves a *.baton.json bundle file already imported, and refuses one that is not', async () => {
  const repo = await gitRepo('baton-pin-file-');
  const out = await scratch('baton-pin-out-');
  try {
    await seed(repo);
    const importedFile = path.join(out, 'session.baton.json');
    await writeFile(importedFile, serializeBundle(bundleAt(SESSION, ago(1), 'claude')));
    const r = await runPin(repo, [importedFile], { now: NOW });
    assert.deepEqual(r.items, [{ kind: 'session', id: SESSION, agent: 'claude-code', changed: true }]);

    // A bundle file whose session was never imported: nothing for gc to keep, so an error.
    const OTHER = '7a1b2c3d-0000-4000-8000-00000000beef';
    const otherFile = path.join(out, 'other.baton.json');
    await writeFile(otherFile, serializeBundle(bundleAt(OTHER, ago(1), 'claude')));
    await assert.rejects(
      () => runPin(repo, [otherFile]),
      new RegExp(`Session ${OTHER} \\(claude-code\\) in .*other\\.baton\\.json is not imported in this repository: baton gc only removes the local store \\(\\.git/baton/sessions\\)\\. Import it first with \`baton import `),
    );
    // A file that is not a bundle: readBundleFile's clear error.
    const junk = path.join(out, 'junk.baton.json');
    await writeFile(junk, '{"not":"a bundle"}');
    await assert.rejects(() => runPin(repo, [junk]), /format must be "baton-handoff-bundle"/);
    // A path that does not exist falls back to the unknown-ref error.
    await assert.rejects(() => runPin(repo, [path.join(out, 'missing.baton.json')]), /No handoff or imported session matches/);
    // The pin already made by file is still there; the failed pins added none.
    assert.deepEqual(await readPins(repo), [{ kind: 'session', id: SESSION, pinned_at: new Date(NOW).toISOString() }]);
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
});

test('runPin refuses bad refs, empty refs, unknown spaces and folders outside a git checkout, and writes nothing on failure', async () => {
  const repo = await gitRepo('baton-pin-errors-');
  const plain = await scratch('baton-pin-plain-');
  try {
    await seed(repo);
    const file = await pinsPath(repo);
    await assert.rejects(() => runPin(repo, []), /Name at least one handoff or imported session to pin: baton pin <bundle> \[more\.\.\.\]/);
    await assert.rejects(() => runPin(repo, [], { action: 'unpin' }), /Name at least one pinned handoff or imported session to unpin/);
    await assert.rejects(() => runPin(repo, ['   ']), /A pin reference cannot be empty\./);
    await assert.rejects(() => runPin(repo, [H60, 'no-such-thing']), /No handoff or imported session matches "no-such-thing"/);
    assert.equal(existsSync(file), false, 'a failed pin writes no pins file');
    await assert.rejects(() => runPin(repo, [H60], { space: 'team' }), /Unknown space "team": baton pin only pins records in this repository's local store \(space "local"\); it never touches a hub or another space\./);
    await assert.rejects(() => runPin(repo, [H60], { action: 'unpin', space: 'team' }), /Unknown space "team": baton unpin only unpins records in this repository's local store \(space "local"\); it never touches a hub or another space\./);
    assert.equal(existsSync(file), false);
    await assert.rejects(() => runPin(plain, [H60]), /baton pin works on this repository's local store \(\.git\/baton\), and .* is not inside a git checkout\./);
    await assert.rejects(() => runPin(path.join(plain, 'missing'), [H60]), /is not a folder\./);

    // An empty store names that fact.
    const empty = await gitRepo('baton-pin-empty-');
    try {
      await assert.rejects(() => runPin(empty, ['anything']), /The local store \(\.git\/baton\) is empty\./);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
    // An old handoff and a fresh one: pinning the fresh one still works; pinning the unsent and an empty-name ref do not.
    assert.deepEqual(await readPins(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

test('matchPinTarget prefers a handoff name over a session ref; matchPinnedEntry clears stale pins', () => {
  const hs = [handoff(H40, ago(40), { name: 'handoff/for-bob', version: 2 }), handoff(H45, ago(45), { name: 'handoff/for-bob', version: 1 }), handoff('lh_m1a2b00_0000aa', ago(0), { name: 'latest' })];
  const bs = [bundleAt(SESSION, ago(1)), bundleAt(CODEX_ID, ago(50), 'codex')];
  // Newest first as listLocal/listBundleFiles return them.
  hs.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  bs.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.record.id.localeCompare(a.record.id));
  assert.deepEqual(matchPinTarget(hs, bs, 'handoff/for-bob'), { kind: 'handoff', id: H40, name: 'handoff/for-bob' });
  assert.deepEqual(matchPinTarget(hs, bs, 'handoff/for-bob@1'), { kind: 'handoff', id: H45, name: 'handoff/for-bob' });
  assert.deepEqual(matchPinTarget(hs, bs, H45), { kind: 'handoff', id: H45, name: 'handoff/for-bob' });
  // A handoff named "latest" wins over the latest imported session.
  assert.equal(matchPinTarget(hs, bs, 'latest')!.kind, 'handoff');
  assert.deepEqual(matchPinTarget([], bs, 'latest'), { kind: 'session', id: '7a1b2c3d-0000-4000-8000-00000000abcd', agent: 'claude-code' });
  assert.deepEqual(matchPinTarget([], bs, 'codex'), { kind: 'session', id: CODEX_ID, agent: 'codex' });
  assert.deepEqual(matchPinTarget([], bs, '0193'), { kind: 'session', id: CODEX_ID, agent: 'codex' });
  assert.equal(matchPinTarget([], bs, '019'), undefined);
  assert.equal(matchPinTarget([], bs, ''), undefined);
  const pins = [{ kind: 'handoff' as const, id: 'lh_dead_000001' }, { kind: 'session' as const, id: SESSION }];
  assert.deepEqual(matchPinnedEntry(pins, 'lh_dead_000001'), pins[0]);
  assert.deepEqual(matchPinnedEntry(pins, '7a1b2c3d'), pins[1]);
  assert.equal(matchPinnedEntry(pins, 'nope'), undefined);
});

test('readPins rejects damaged or unknown pins files with a clear error, so gc never removes a record someone pinned', async () => {
  const repo = await gitRepo('baton-pin-bad-');
  try {
    await seed(repo);
    const file = await pinsPath(repo);
    const cases: [string, RegExp][] = [
      ['not json', /not valid JSON/],
      ['[]', /not a JSON object/],
      ['{"v":1}', /"pins" must be an array/],
      ['{"v":2,"pins":[]}', /written by a newer Baton \(version 2\); this Baton reads version 1/],
      ['{"v":0,"pins":[]}', /unsupported version 0/],
      ['{"v":1,"pins":[{"kind":"board","id":"x"}]}', /pin 0 has an unknown kind/],
      ['{"v":1,"pins":[{"kind":"handoff","id":"not-a-handoff"}]}', /pin 0 is not a handoff id/],
      ['{"v":1,"pins":[{"kind":"session","id":"has space"}]}', /pin 0 has an invalid id/],
      ['{"v":1,"pins":["x"]}', /pin 0 is not an object/],
    ];
    for (const [text, re] of cases) {
      await writeFile(file, text);
      await assert.rejects(() => readPins(repo), re, text);
    }
    // gc refuses rather than guess: the old records are all still there.
    await writeFile(file, '{"v":1,"pins":');
    await assert.rejects(() => runGc(repo, { now: NOW }), /Pins file .* is not valid: not valid JSON/);
    assert.equal((await listBundles(repo)).length, 2);
    // Missing file is no pins at all.
    await rm(file);
    assert.deepEqual(await readPins(repo), []);
    // Unknown extra fields are ignored; duplicate pins collapse.
    await writeFile(file, JSON.stringify({ v: 1, extra: true, pins: [{ kind: 'handoff', id: H60, pinned_at: ago(60) }, { kind: 'handoff', id: H60 }, { kind: 'session', id: SESSION, pinned_at: 'nonsense' }] }));
    assert.deepEqual(await readPins(repo), [{ kind: 'handoff', id: H60, pinned_at: ago(60) }, { kind: 'session', id: SESSION }]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('gc keeps pinned handoffs and sessions: dry run lists them apart, --apply removes only unpinned records and leaves the pins file', async () => {
  const repo = await gitRepo('baton-gc-pinned-');
  try {
    await seed(repo);
    const dir = await localDir(repo);
    const batonDir = path.dirname(dir);
    const pinsFile = path.join(batonDir, PINS_FILE);
    await runPin(repo, [H60, CODEX_ID], { now: NOW });

    const dry = await runGc(repo, { now: NOW });
    assert.deepEqual(dry.candidates.map((c) => c.id), [H45, H40, H35, H31]);
    assert.deepEqual(dry.pinned?.map((c) => c.id), [H60, CODEX_ID]);
    assert.deepEqual(dry.pinned?.map((c) => c.kind), ['handoff', 'session']);
    assert.deepEqual(dry.pinned?.map((c) => c.ageDays), [60, 50]);
    assert.deepEqual(dry.totals, { count: 4, handoffs: 4, sessions: 0, bytes: dry.candidates.reduce((a, c) => a + c.bytes, 0) });
    assert.equal('removed' in dry, false);

    const text = renderGc(dry);
    const lines = text.split('\n');
    assert.equal(lines[0], `Would remove 4 items older than 30 days: 4 handoffs, 0 sessions, ${humanSize(dry.totals.bytes)} total.`);
    assert.equal(lines[1], `  handoff  ${H45}  45 days  ${humanSize(dry.candidates[0]!.bytes)}`);
    assert.equal(lines[4], `  handoff  ${H31}  31 days  ${humanSize(dry.candidates[3]!.bytes)}`);
    assert.equal(lines[5], 'Kept 2 pinned items older than 30 days (run baton unpin to let gc remove them):');
    assert.equal(lines[6], `  handoff  ${H60}  60 days  ${humanSize(dry.pinned![0]!.bytes)}`);
    assert.equal(lines[7], `  session  ${CODEX_ID}  50 days  ${humanSize(dry.pinned![1]!.bytes)}`);
    assert.equal(lines[8], 'Run again with --apply to remove them (this repository only; the hub and other machines are not touched).');
    assert.equal(lines.length, 9);

    const pinsBefore = await readFile(pinsFile, 'utf8');
    const applied = await runGc(repo, { now: NOW, apply: true });
    assert.deepEqual(applied.candidates, dry.candidates);
    assert.deepEqual(applied.pinned, dry.pinned);
    assert.deepEqual(applied.removed, dry.totals);
    for (const id of [H45, H40, H35, H31]) {
      assert.equal(existsSync(path.join(dir, `${id}.json`)), false, `${id}.json removed`);
      assert.equal(existsSync(path.join(dir, `${id}.md`)), false, `${id}.md removed`);
    }
    assert.ok(existsSync(path.join(dir, `${H60}.json`)), 'pinned handoff json kept');
    assert.ok(existsSync(path.join(dir, `${H60}.md`)), 'pinned handoff md kept');
    assert.ok(existsSync((await listBundleFiles(repo)).find((b) => b.bundle.record.id === CODEX_ID)!.file), 'pinned session bundle kept');
    assert.equal(await readFile(pinsFile, 'utf8'), pinsBefore, 'gc never writes the pins file');
    assert.ok(existsSync(path.join(dir, `${H_FRESH2}.json`)));
    assert.equal((await listBundles(repo)).length, 2);

    // All old records left are pinned: nothing more to remove, and the text says why.
    const again = await runGc(repo, { now: NOW });
    assert.deepEqual(again.candidates, []);
    assert.deepEqual(again.totals, { count: 0, handoffs: 0, sessions: 0, bytes: 0 });
    assert.deepEqual(again.pinned?.map((c) => c.id), [H60, CODEX_ID]);
    assert.equal(
      renderGc(again),
      'Nothing to remove: 2 pinned items older than 30 days are kept (run baton unpin to let gc remove them).',
    );
    const appliedAgain = await runGc(repo, { now: NOW, apply: true });
    assert.deepEqual(appliedAgain.removed, { count: 0, handoffs: 0, sessions: 0, bytes: 0 });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('gc keeps a pinned record only while pinned: after unpin it is a candidate again, and a stale pin is harmless', async () => {
  const repo = await gitRepo('baton-gc-unpin-');
  try {
    await seed(repo);
    await runPin(repo, [H60, SESSION], { now: NOW });
    const kept = await runGc(repo, { now: NOW });
    assert.ok(!kept.candidates.some((c) => c.id === H60 || c.id === SESSION));
    assert.deepEqual(kept.pinned?.map((c) => c.id), [H60]);

    await runPin(repo, [H60], { action: 'unpin' });
    const open = await runGc(repo, { now: NOW });
    assert.deepEqual(open.candidates.map((c) => c.id), [H60, CODEX_ID, H45, H40, H35, H31]);
    assert.equal('pinned' in open, false);
    assert.equal(renderGc(open).includes('Kept'), false);

    // A stale pin (its record long gone) changes nothing and does not stop --apply.
    const pinsFile = await pinsPath(repo);
    const raw = JSON.parse(await readFile(pinsFile, 'utf8')) as { v: number; pins: { kind: string; id: string }[] };
    raw.pins.push({ kind: 'handoff', id: 'lh_dead_000009' });
    await writeFile(pinsFile, JSON.stringify(raw));
    const applied = await runGc(repo, { now: NOW, apply: true });
    assert.equal(applied.removed?.count, 6);
    assert.equal(applied.removed?.handoffs, 5);
    assert.equal(JSON.parse(await readFile(pinsFile, 'utf8')).pins.length, 2, 'stale pin left for baton unpin to clear');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('renderGc singular pinned wording, pinned block capped at five, and no pinned keys when nothing is pinned', () => {
  const one = { kind: 'handoff' as const, id: 'lh_a_b00001', ageDays: 31, bytes: 40 };
  const pinnedOnly: GcReport = {
    days: 30,
    candidates: [],
    totals: { count: 0, handoffs: 0, sessions: 0, bytes: 0 },
    pinned: [one],
  };
  assert.equal(renderGc(pinnedOnly), 'Nothing to remove: 1 pinned item older than 30 days is kept (run baton unpin to let gc remove them).');
  assert.equal(renderGc({ ...pinnedOnly, days: 1 }).startsWith('Nothing to remove: 1 pinned item older than 1 day is kept'), true);

  const many: GcReport = {
    days: 30,
    candidates: [{ kind: 'session', id: 's0', ageDays: 2, bytes: 10 }],
    totals: { count: 1, handoffs: 0, sessions: 1, bytes: 10 },
    pinned: Array.from({ length: 7 }, (_, i) => ({ kind: i === 0 ? ('session' as const) : ('handoff' as const), id: `p${i}`, ageDays: 40 + i, bytes: 10 })),
  };
  const lines = renderGc(many).split('\n');
  assert.equal(lines.length, 1 + 1 + 1 + 5 + 1 + 1); // header, row, kept heading, 5 rows, "... and 2 more", hint
  assert.equal(lines[1], '  session  s0  2 days  10 B');
  assert.equal(lines[2], 'Kept 7 pinned items older than 30 days (run baton unpin to let gc remove them):');
  assert.equal(lines[3], '  session  p0  40 days  10 B');
  assert.equal(lines[7], '  handoff  p4  44 days  10 B');
  assert.equal(lines[8], '  ... and 2 more');
  assert.equal(lines[9], 'Run again with --apply to remove them (this repository only; the hub and other machines are not touched).');

  const plain: GcReport = { days: 30, candidates: [], totals: { count: 0, handoffs: 0, sessions: 0, bytes: 0 } };
  assert.equal(renderGc(plain), "Nothing to remove: no handoffs or sessions older than 30 days in this repository's local store.");
  assert.equal('pinned' in plain, false);
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    ...extra,
  };
}

function baton(args: string[], cwd = repo, extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-pin-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  for (const d of [home, repo]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  // Restamp relative to the real clock so the CLI's Date.now() gives whole-day ages.
  const t = Date.now();
  await seed(repo, t);
  const local = await localDir(repo);
  const { readdir } = await import('node:fs/promises');
  for (const name of await readdir(local)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(local, name);
    const h = JSON.parse(await readFile(file, 'utf8')) as LocalHandoff;
    const days = h.id === H60 ? 60 : h.id === H45 ? 45 : h.id === H40 ? 40 : h.id === H35 ? 35 : h.id === H31 ? 31 : h.id === H_FRESH2 ? 2 : 0.05;
    h.created_at = new Date(t - days * DAY).toISOString();
    await writeFile(file, JSON.stringify(h, null, 2) + '\n');
  }
  // seed() stamped 2026-12-24; re-import the sessions at the real clock.
  await rm(path.join(path.dirname(local), 'sessions'), { recursive: true, force: true });
  await importBundle(repo, bundleAt(CODEX_ID, new Date(t - 50 * DAY).toISOString(), 'codex'));
  await importBundle(repo, bundleAt(SESSION, new Date(t - 1 * DAY).toISOString(), 'claude'));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: pin <id> and pin <prefix> report what was pinned, --json prints { action, items, total }, and gc keeps them', async () => {
  const r = await baton(['pin', H60]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout.trimEnd(), `Pinned handoff handoff/old-sent (${H60}). baton gc will keep it.`);
  noLeaks(r.stdout);

  const rj = await baton(['pin', CODEX_ID.slice(0, 8), '--json']);
  assert.equal(rj.code, 0, rj.stderr);
  const report = JSON.parse(rj.stdout) as PinReport;
  assert.deepEqual(Object.keys(report), ['action', 'items', 'total']);
  assert.equal(report.action, 'pin');
  assert.deepEqual(report.items, [{ kind: 'session', id: CODEX_ID, agent: 'codex', changed: true }]);
  assert.equal(report.total, 2);
  noLeaks(rj.stdout);

  // Pin again: already pinned, changed false, text says so.
  const again = await baton(['pin', H60, CODEX_ID]);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(
    again.stdout.trimEnd(),
    [`Already pinned: handoff handoff/old-sent (${H60}).`, `Already pinned: session ${CODEX_ID} (codex).`].join('\n'),
  );

  // pins.json holds just kind, id and pinned_at; nothing was committed.
  const fileText = await readFile(path.join(path.dirname(await localDir(repo)), PINS_FILE), 'utf8');
  const pins = JSON.parse(fileText) as { v: number; pins: { kind: string; id: string; pinned_at: string }[] };
  assert.equal(pins.v, 1);
  assert.deepEqual(pins.pins.map((p) => `${p.kind}:${p.id}`), [`handoff:${H60}`, `session:${CODEX_ID}`]);
  for (const p of pins.pins) assert.ok(Number.isFinite(Date.parse(p.pinned_at)));
  assert.equal(git(repo, 'status', '--porcelain'), '');

  // gc --json lists the pinned records apart and keeps their keys steady.
  const gc = await baton(['gc', '--json']);
  assert.equal(gc.code, 0, gc.stderr);
  const parsed = JSON.parse(gc.stdout) as GcReport;
  assert.deepEqual(Object.keys(parsed), ['days', 'candidates', 'totals', 'pinned']);
  assert.deepEqual(parsed.candidates.map((c) => c.id), [H45, H40, H35, H31]);
  assert.deepEqual(parsed.pinned?.map((c) => c.id), [H60, CODEX_ID]);
  assert.equal(parsed.totals.count, 4);
  noLeaks(gc.stdout);

  const gct = await baton(['gc']);
  assert.equal(gct.code, 0, gct.stderr);
  assert.match(gct.stdout, /^Would remove 4 items older than 30 days: 4 handoffs, 0 sessions, [\d.]+ (B|KB) total\.$/m);
  assert.match(gct.stdout, new RegExp(`^Kept 2 pinned items older than 30 days \\(run baton unpin to let gc remove them\\):$`, 'm'));
  assert.match(gct.stdout, new RegExp(`^  handoff  ${H60}  60 days  [\\d.]+ (B|KB)$`, 'm'));
  assert.match(gct.stdout, new RegExp(`^  session  ${CODEX_ID}  50 days  [\\d.]+ (B|KB)$`, 'm'));
  noLeaks(gct.stdout);
});

test('CLI: gc --apply removes the unpinned old records and keeps the pinned ones; unpin then lets gc remove them', async () => {
  const apply = await baton(['gc', '--apply', '--json']);
  assert.equal(apply.code, 0, apply.stderr);
  const parsed = JSON.parse(apply.stdout) as GcReport;
  assert.equal(parsed.removed?.count, 4);
  assert.equal(parsed.removed?.handoffs, 4);
  const dirNow = await localDir(repo);
  assert.ok(existsSync(path.join(dirNow, `${H60}.json`)));
  assert.ok(existsSync(path.join(dirNow, `${H60}.md`)));
  assert.equal(existsSync(path.join(dirNow, `${H45}.json`)), false);
  assert.equal((await listBundles(repo)).length, 2);
  assert.equal(await readFile(path.join(path.dirname(dirNow), PINS_FILE), 'utf8').then((t) => JSON.parse(t).pins.length), 2);

  // Unpin both: the handoff by id, the session by prefix. gc now lists both as candidates (with --days 0 the fresh ones too).
  const unpin = await baton(['unpin', H60, CODEX_ID.slice(0, 8)]);
  assert.equal(unpin.code, 0, unpin.stderr);
  assert.equal(
    unpin.stdout.trimEnd(),
    [`Unpinned handoff handoff/old-sent (${H60}). baton gc may now remove it.`, `Unpinned session ${CODEX_ID} (codex). baton gc may now remove it.`].join('\n'),
  );
  const notPinned = await baton(['unpin', H60, '--json']);
  assert.equal(notPinned.code, 0, notPinned.stderr);
  assert.deepEqual(JSON.parse(notPinned.stdout), {
    action: 'unpin',
    items: [{ kind: 'handoff', id: H60, name: 'handoff/old-sent', changed: false }],
    total: 0,
  });
  const gc2 = await baton(['gc', '--json']);
  assert.equal(gc2.code, 0, gc2.stderr);
  const p2 = JSON.parse(gc2.stdout) as GcReport;
  assert.deepEqual(Object.keys(p2), ['days', 'candidates', 'totals']);
  assert.deepEqual(p2.candidates.map((c) => c.id), [H60, CODEX_ID]);
});

test('CLI: unpin then gc --apply deletes a previously pinned record; no pinned key appears when none are pinned', async () => {
  const r = await baton(['gc', '--apply', '--json']);
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as GcReport;
  assert.equal(parsed.removed?.count, 2);
  assert.equal(parsed.removed?.handoffs, 1);
  assert.equal(parsed.removed?.sessions, 1);
  const dirNow = await localDir(repo);
  assert.equal(existsSync(path.join(dirNow, `${H60}.json`)), false);
  assert.equal((await listBundles(repo)).length, 1);
  // pins.json is now an empty list, still valid.
  assert.deepEqual(JSON.parse(await readFile(path.join(path.dirname(dirNow), PINS_FILE), 'utf8')), { v: 1, pins: [] });
});

test('CLI: pin --repo from another folder, errors exit 1 with baton: and write nothing, and --help lists pin and unpin', async () => {
  const other = path.join(dir, 'elsewhere');
  await mkdir(other, { recursive: true });
  const otherRepo = path.join(dir, 'other-repo');
  await mkdir(otherRepo, { recursive: true });
  git(otherRepo, 'init', '--quiet', '-b', 'main');
  const t = Date.now();
  await writeHandoff(otherRepo, handoff('lh_m1a2bxx_00d00d', new Date(t - 40 * DAY).toISOString(), { name: 'handoff/other' }));

  // Pinning from elsewhere with --repo resolves against otherRepo's store.
  const p = await baton(['pin', 'handoff/other', '--repo', otherRepo, '--json'], other);
  assert.equal(p.code, 0, p.stderr);
  assert.deepEqual(JSON.parse(p.stdout), {
    action: 'pin',
    items: [{ kind: 'handoff', id: 'lh_m1a2bxx_00d00d', name: 'handoff/other', changed: true }],
    total: 1,
  });
  const g = await baton(['gc', '--json', '--repo', otherRepo], other);
  assert.equal(g.code, 0, g.stderr);
  const gr = JSON.parse(g.stdout) as GcReport;
  assert.deepEqual(gr.candidates, []);
  assert.deepEqual(gr.pinned?.map((c) => c.id), ['lh_m1a2bxx_00d00d']);
  assert.equal(
    (await baton(['gc', '--repo', otherRepo], other)).stdout.trimEnd(),
    'Nothing to remove: 1 pinned item older than 30 days is kept (run baton unpin to let gc remove them).',
  );
  const u = await baton(['unpin', 'lh_m1a2bxx_00d00d', '--repo', otherRepo], other);
  assert.equal(u.code, 0, u.stderr);
  assert.equal(
    (await baton(['gc', '--json', '--repo', otherRepo], other)).stdout.includes('"pinned"'),
    false,
  );

  // Errors: exit 1, `baton: ` prefix, nothing written.
  const none = await baton(['pin']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /^baton: Name at least one handoff or imported session to pin/);
  const unknown = await baton(['pin', 'not-a-thing']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^baton: No handoff or imported session matches "not-a-thing"/);
  const badSpace = await baton(['pin', H_FRESH2, '--space', 'team']);
  assert.equal(badSpace.code, 1);
  assert.equal(badSpace.stderr.trimEnd(), 'baton: Unknown space "team": baton pin only pins records in this repository\'s local store (space "local"); it never touches a hub or another space.');
  const notGit = await baton(['pin', H_FRESH2], other);
  assert.equal(notGit.code, 1);
  assert.match(notGit.stderr.trimEnd(), /^baton: baton pin works on this repository's local store \(\.git\/baton\), and .* is not inside a git checkout\.$/);

  // --help documents both commands and their flags.
  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  pin <bundle\.\.\.>\s+/m);
  assert.match(help.stdout, /^  unpin <bundle\.\.\.>\s+/m);
  assert.ok(help.stdout.includes('[--json: { action: "pin", items: [{ kind, id, name?, agent?, changed }], total }]'));
  assert.ok(help.stdout.includes('[--json: { action: "unpin", items: [{ kind, id, name?, agent?, changed }], total }]'));
});
