import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BUNDLE_TAG_MAX, bundleTagsInput, makeBundle, parseBundle, parseBundleTag, serializeBundle, validateBundleTags } from '../src/bundle.js';
import type { HandoffBundle } from '../src/bundle.js';
import { BUNDLE_TAGS_LIMITS, collectBundleTags, readBundleTags, renderBundleTag, renderBundleTags, renderBundleTagsOne, renderBundleUntag, tagBundle, untagBundle } from '../src/bundle-tags.js';
import { inspectBundles, renderBundles } from '../src/bundles.js';
import { parseSession } from '../src/session.js';
import { renderVerify, verifyBundleText } from '../src/verify.js';
import { LEAKS, claudeSession, codexCliSession } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * Bundle tags: `baton tag <bundle> <tag>...`, `baton untag <bundle> <tag>...`, `baton tags
 * [<bundle>]` and `baton bundles --tag`. A tag is stored in the bundle's own JSON (a top-level
 * `tags` array next to `truncated`), outside the checksum, following the hub's artifact tag rule
 * (lowercase, 1-40 chars of a-z, 0-9 and ._:- , at most 20). Tagging never touches the record or
 * the checksum, so a tagged bundle still verifies and imports; an untagged bundle has no `tags`
 * key at all. Read-only commands (`bundles --tag`, `tags`) never write.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = path.resolve('/Users/me/app');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const at = (iso: string): Date => new Date(iso);
const claudeBundle = (now: Date): HandoffBundle => makeBundle(parseSession('claude-code', claudeSession(ROOT, SESSION)), { cwd: ROOT, now });
const codexBundle = (now: Date): HandoffBundle => makeBundle(parseSession('codex', codexCliSession(ROOT, CODEX_ID)), { cwd: ROOT, now });

/** A copy of a bundle with one prompt changed, so its checksum no longer matches. */
function tampered(bundle: HandoffBundle): HandoffBundle {
  const copy = JSON.parse(JSON.stringify(bundle)) as HandoffBundle;
  copy.record.prompts[0] = 'changed after export';
  return copy;
}

const withTags = (bundle: HandoffBundle, tags: string[]): HandoffBundle => ({ ...bundle, tags });
const CHECKSUM_ERROR = /Handoff bundle checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\./;

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

// ---------------------------------------------------------------------------------------------
// Unit: the bundle format

test('bundle tags: serialize, parse and verify; tags sit outside the checksum and follow the hub tag rule', () => {
  const bundle = claudeBundle(at('2026-12-23T01:02:03.000Z'));
  const tagged = withTags(bundle, ['plan', 'pr:142']);
  const text = serializeBundle(tagged);
  const parsed = parseBundle(text);
  assert.deepEqual(parsed, tagged);
  assert.deepEqual(Object.keys(parsed), ['format', 'version', 'created_at', 'masked', 'truncated', 'tags', 'record', 'checksum']);
  assert.equal(parsed.checksum, bundle.checksum, 'tagging does not change the checksum');
  assert.deepEqual(parsed.record, bundle.record, 'the session record is untouched');
  assert.deepEqual(parsed, { ...bundle, tags: ['plan', 'pr:142'] });

  const v = verifyBundleText(text);
  assert.equal(v.ok, true);
  assert.deepEqual(v.summary!.tags, ['plan', 'pr:142']);
  assert.match(renderVerify(v.summary!, { file: 'a.baton.json' }), /^  tags: plan, pr:142$/m);

  // tags are trimmed, lowercased and deduplicated when read
  const raw = JSON.parse(text) as Record<string, unknown>;
  raw.tags = [' Plan ', 'PLAN', 'pr:142'];
  assert.deepEqual(parseBundle(JSON.stringify(raw)).tags, ['plan', 'pr:142']);

  // no tags: no tags field, no tags key in the parsed bundle, same bytes as before, verify shows none
  const plainText = serializeBundle(bundle);
  assert.equal('tags' in (JSON.parse(plainText) as Record<string, unknown>), false);
  const plain = parseBundle(plainText);
  assert.equal('tags' in plain, false);
  assert.deepEqual(Object.keys(plain), ['format', 'version', 'created_at', 'masked', 'truncated', 'record', 'checksum']);
  const plainVerify = verifyBundleText(plainText);
  assert.equal('tags' in plainVerify.summary!, false);
  assert.ok(!renderVerify(plainVerify.summary!).includes('  tags:'));

  // an empty array in the file is no tags either
  raw.tags = [];
  assert.equal('tags' in parseBundle(JSON.stringify(raw)), false);

  // invalid values in a bundle file
  const tagError = /Error: Invalid handoff bundle: tags\[0\] is not a valid tag: Tags are 1-40 chars of a-z, 0-9 and \._:- \(e\.g\. "plan", "pr:142"\)\.$/;
  for (const bad of [['Plan!'], [''], ['-x'], ['.a'], ['a'.repeat(41)], [42], ['a b'], ['ä']]) {
    raw.tags = bad;
    assert.throws(() => parseBundle(JSON.stringify(raw)), tagError);
  }
  raw.tags = 'plan';
  assert.throws(() => parseBundle(JSON.stringify(raw)), /Error: Invalid handoff bundle: tags must be an array of strings\.$/);
  raw.tags = Array.from({ length: BUNDLE_TAG_MAX + 1 }, (_, i) => `t${i}`);
  assert.throws(() => parseBundle(JSON.stringify(raw)), /Error: Invalid handoff bundle: tags has too many entries \(21; the limit is 20\)\.$/);

  // verify catches bad tags too (the checksum is fine), and its summary carries no tags then
  raw.tags = ['Plan!'];
  const bad = verifyBundleText(JSON.stringify(raw));
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0]!, /Invalid handoff bundle: tags\[0\] is not a valid tag/);
  assert.equal(bad.summary!.checksum_ok, true);
  assert.equal('tags' in bad.summary!, false);

  // the helpers
  assert.equal(parseBundleTag(' PR:142 '), 'pr:142');
  assert.equal(parseBundleTag('nc'), 'nc');
  assert.equal(parseBundleTag('a.b_c:d-e'), 'a.b_c:d-e');
  for (const no of ['', '-a', '_a', '.a', 'a b', 'ä', 'x'.repeat(41), 42, null, undefined]) assert.equal(parseBundleTag(no), undefined);
  assert.deepEqual(validateBundleTags(['A', 'a', 'b']), ['a', 'b']);
  assert.deepEqual(bundleTagsInput([' Plan ', 'plan', 'PR:142']), ['plan', 'pr:142']);
  assert.throws(() => bundleTagsInput(['ok', 'bad!']), /Error: "bad!" is not a valid tag\. Tags are 1-40 chars of a-z, 0-9 and \._:- \(e\.g\. "plan", "pr:142"\)\.$/);
  assert.throws(() => bundleTagsInput(Array.from({ length: BUNDLE_TAG_MAX + 5 }, (_, i) => `t${i}`)), /Error: At most 20 tags per bundle\.$/);
  // a bad value is shown masked in the error
  assert.throws(
    () => bundleTagsInput(['ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234!']),
    (err: Error) => !err.message.includes('LEAKLEAK') && err.message.includes('gh_***!'),
  );
});

// ---------------------------------------------------------------------------------------------
// Unit: tag / untag one bundle

test('tagBundle adds tags to a bundle file without touching its checksum or record, and leaves it alone when they are already there', async () => {
  const root = await scratch('baton-tag-unit-');
  try {
    const a = claudeBundle(at('2026-12-23T01:02:03.000Z'));
    await writeFile(path.join(root, 'a.baton.json'), serializeBundle(a));
    await mkdir(path.join(root, 'nested'), { recursive: true });
    const b = codexBundle(at('2026-12-23T05:00:00.000Z'));
    await writeFile(path.join(root, 'nested', 'b.baton.json'), serializeBundle(b));

    const first = await tagBundle(root, 'a.baton.json', ['Plan', 'PR:142', 'plan']);
    assert.deepEqual(first, { file: 'a.baton.json', tags: ['plan', 'pr:142'], added: ['plan', 'pr:142'] });
    assert.deepEqual(Object.keys(first), ['file', 'tags', 'added']);
    const text = await readFile(path.join(root, 'a.baton.json'), 'utf8');
    const parsed = parseBundle(text);
    assert.deepEqual(parsed.tags, ['plan', 'pr:142']);
    assert.equal(parsed.checksum, a.checksum);
    assert.deepEqual(parsed.record, a.record);
    assert.deepEqual(Object.keys(parsed), ['format', 'version', 'created_at', 'masked', 'truncated', 'tags', 'record', 'checksum']);
    assert.equal(verifyBundleText(text).ok, true);
    assert.deepEqual(verifyBundleText(text).summary!.tags, ['plan', 'pr:142']);
    assert.equal(text.endsWith('\n'), true);

    // same tags again: nothing added, the file is not rewritten
    const again = await tagBundle(root, 'a.baton.json', ['PLAN']);
    assert.deepEqual(again, { file: 'a.baton.json', tags: ['plan', 'pr:142'], added: [] });
    assert.equal(await readFile(path.join(root, 'a.baton.json'), 'utf8'), text);

    // a new tag keeps the existing tags first and adds the new one
    const more = await tagBundle(root, 'a.baton.json', ['wip', 'plan']);
    assert.deepEqual(more, { file: 'a.baton.json', tags: ['plan', 'pr:142', 'wip'], added: ['wip'] });

    // a nested bundle, by its path as `baton bundles` lists it; its sibling is untouched
    const nested = await tagBundle(root, 'nested/b.baton.json', ['plan']);
    assert.deepEqual(nested, { file: 'nested/b.baton.json', tags: ['plan'], added: ['plan'] });
    assert.deepEqual(parseBundle(await readFile(path.join(root, 'nested', 'b.baton.json'), 'utf8')).tags, ['plan']);

    // errors leave the file as it was
    await assert.rejects(tagBundle(root, 'a.baton.json', ['bad tag']), /Error: "bad tag" is not a valid tag\. Tags are 1-40 chars/);
    assert.deepEqual(parseBundle(await readFile(path.join(root, 'a.baton.json'), 'utf8')).tags, ['plan', 'pr:142', 'wip']);
    await assert.rejects(tagBundle(root, 'nope.baton.json', ['plan']), /Error: Handoff bundle not found: /);
    await writeFile(path.join(root, 'notes.json'), JSON.stringify({ hello: 'world' }));
    await assert.rejects(tagBundle(root, 'notes.json', ['plan']), /Error: .*notes\.json: Invalid handoff bundle: format must be "baton-handoff-bundle"/);
    await writeFile(path.join(root, 'broken.baton.json'), serializeBundle(tampered(claudeBundle(at('2026-12-24T01:02:03.000Z')))));
    await assert.rejects(tagBundle(root, 'broken.baton.json', ['plan']), /Error: .*broken\.baton\.json: Handoff bundle checksum does not match/);

    // at most 20 tags per bundle
    await tagBundle(root, 'nested/b.baton.json', Array.from({ length: BUNDLE_TAG_MAX - 3 }, (_, i) => `t${String(i).padStart(2, '0')}`));
    await tagBundle(root, 'nested/b.baton.json', ['x1', 'x2']);
    assert.equal(parseBundle(await readFile(path.join(root, 'nested', 'b.baton.json'), 'utf8')).tags!.length, BUNDLE_TAG_MAX);
    await assert.rejects(
      tagBundle(root, 'nested/b.baton.json', ['x3']),
      /Error: At most 20 tags per bundle: nested\/b\.baton\.json already has 20, so adding 1 would make 21\.$/,
    );
    await assert.rejects(
      tagBundle(root, 'nested/b.baton.json', ['x1', 'x3']),
      /Error: At most 20 tags per bundle: nested\/b\.baton\.json already has 20, so adding 1 would make 21\.$/,
    );
    assert.equal(parseBundle(await readFile(path.join(root, 'nested', 'b.baton.json'), 'utf8')).tags!.length, BUNDLE_TAG_MAX);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('untagBundle removes tags, drops the tags field with the last one, and refuses unknown tags without changing anything', async () => {
  const root = await scratch('baton-untag-unit-');
  try {
    const a = claudeBundle(at('2026-12-23T01:02:03.000Z'));
    await writeFile(path.join(root, 'a.baton.json'), serializeBundle(withTags(a, ['plan', 'pr:142', 'wip'])));
    const before = await readFile(path.join(root, 'a.baton.json'), 'utf8');

    // a tag the bundle does not have: an error listing its tags, and nothing is changed (even the tags named)
    await assert.rejects(untagBundle(root, 'a.baton.json', ['plan', 'nope']), /Error: a\.baton\.json has no tag "nope" \(its tags: plan, pr:142, wip\)\.$/);
    assert.equal(await readFile(path.join(root, 'a.baton.json'), 'utf8'), before);
    assert.deepEqual(parseBundle(await readFile(path.join(root, 'a.baton.json'), 'utf8')).tags, ['plan', 'pr:142', 'wip']);

    const one = await untagBundle(root, 'a.baton.json', ['PLAN', 'wip']);
    assert.deepEqual(one, { file: 'a.baton.json', tags: ['pr:142'], removed: ['plan', 'wip'] });
    assert.deepEqual(Object.keys(one), ['file', 'tags', 'removed']);
    assert.deepEqual(parseBundle(await readFile(path.join(root, 'a.baton.json'), 'utf8')).tags, ['pr:142']);
    assert.match(await readFile(path.join(root, 'a.baton.json'), 'utf8'), /\n  "tags": \[\n    "pr:142"\n  \],\n  "record": \{/);
    assert.equal(renderBundleUntag(one), 'Untagged a.baton.json: pr:142');

    // the last tag removed: the tags field is gone, the bundle is what it was before tagging
    const last = await untagBundle(root, 'a.baton.json', ['pr:142']);
    assert.deepEqual(last, { file: 'a.baton.json', tags: [], removed: ['pr:142'] });
    assert.equal(renderBundleUntag(last), 'Untagged a.baton.json: no tags');
    const text = await readFile(path.join(root, 'a.baton.json'), 'utf8');
    const parsed = parseBundle(text);
    assert.equal('tags' in parsed, false);
    assert.deepEqual(Object.keys(parsed), ['format', 'version', 'created_at', 'masked', 'truncated', 'record', 'checksum']);
    assert.equal(parsed.checksum, a.checksum);
    assert.equal(text, serializeBundle(a));
    assert.equal(verifyBundleText(text).ok, true);

    await assert.rejects(untagBundle(root, 'a.baton.json', ['pr:142']), /Error: a\.baton\.json has no tags\.$/);
    await assert.rejects(untagBundle(root, 'missing.baton.json', ['pr:142']), /Error: Handoff bundle not found: /);
    await assert.rejects(untagBundle(root, 'a.baton.json', ['bad tag']), /Error: "bad tag" is not a valid tag/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Unit: all tags in a folder, one bundle's tags, filtering, rendering

test('collectBundleTags scans the same files as baton bundles, counts tags count-first, and readBundleTags reads a bundle even when its record no longer verifies', async () => {
  const root = await scratch('baton-tags-unit-');
  const clean = await scratch('baton-tags-clean-');
  try {
    await mkdir(path.join(root, 'nested', 'deep'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(path.join(root, '.git'), { recursive: true });
    const a = claudeBundle(at('2026-12-23T01:02:03.000Z'));
    await writeFile(path.join(root, 'a.baton.json'), serializeBundle(withTags(a, ['plan', 'pr:142'])));
    await writeFile(path.join(root, 'b.baton.json'), serializeBundle(withTags(codexBundle(at('2026-12-23T05:00:00.000Z')), ['plan'])));
    await writeFile(path.join(root, 'c.baton.json'), serializeBundle(claudeBundle(at('2026-12-24T01:00:00.000Z'))));
    await writeFile(path.join(root, 'broken.baton.json'), serializeBundle(withTags(tampered(claudeBundle(at('2026-12-22T01:00:00.000Z'))), ['wip'])));
    await writeFile(path.join(root, 'nested', 'd.baton.json'), serializeBundle(withTags(codexBundle(at('2026-12-23T09:00:00.000Z')), ['plan', 'wip'])));
    await writeFile(path.join(root, 'nested', 'deep', 'e.baton.json'), serializeBundle(withTags(a, ['plan'])));
    await writeFile(path.join(root, 'node_modules', 'pkg', 'f.baton.json'), serializeBundle(withTags(a, ['plan'])));
    await writeFile(path.join(root, '.git', 'g.baton.json'), serializeBundle(withTags(a, ['plan'])));
    await writeFile(path.join(root, 'notes.json'), JSON.stringify({ hello: 'world' }));

    const report = await collectBundleTags(root);
    assert.deepEqual(report, {
      tags: [
        { tag: 'plan', count: 3, bundles: ['nested/d.baton.json', 'b.baton.json', 'a.baton.json'] },
        { tag: 'wip', count: 2, bundles: ['nested/d.baton.json', 'broken.baton.json'] },
        { tag: 'pr:142', count: 1, bundles: ['a.baton.json'] },
      ],
      total: 3,
      bundles: 5,
      tagged: 4,
    });
    assert.deepEqual(Object.keys(report), ['tags', 'total', 'bundles', 'tagged']);
    assert.deepEqual(Object.keys(report.tags[0]!), ['tag', 'count', 'bundles']);
    assert.equal(
      renderBundleTags(report),
      [
        'plan (3): nested/d.baton.json, b.baton.json, a.baton.json',
        'wip (2): nested/d.baton.json, broken.baton.json',
        'pr:142 (1): a.baton.json',
        '',
        'Summary: 3 tags across 4 of 5 bundles.',
      ].join('\n'),
    );

    // one bundle
    assert.deepEqual(await readBundleTags(root, 'b.baton.json'), { file: 'b.baton.json', tags: ['plan'] });
    assert.deepEqual(await readBundleTags(root, 'c.baton.json'), { file: 'c.baton.json', tags: [] });
    // a broken bundle's tags are still read from its file (tags sit outside the checksum)
    assert.deepEqual(await readBundleTags(root, 'broken.baton.json'), { file: 'broken.baton.json', tags: ['wip'] });
    assert.equal(renderBundleTagsOne({ file: 'b.baton.json', tags: ['plan'] }), 'b.baton.json: plan');
    assert.equal(renderBundleTagsOne({ file: 'c.baton.json', tags: [] }), 'No tags on c.baton.json.');

    // empty folder, and bundles with no tags
    assert.deepEqual(await collectBundleTags(clean), { tags: [], total: 0, bundles: 0, tagged: 0 });
    assert.equal(renderBundleTags(await collectBundleTags(clean)), 'No bundle tags in this folder.');
    await writeFile(path.join(clean, 'x.baton.json'), serializeBundle(a));
    assert.deepEqual(await collectBundleTags(clean), { tags: [], total: 0, bundles: 1, tagged: 0 });
    assert.equal(renderBundleTags(await collectBundleTags(clean)), 'No bundle tags in this folder.');

    // readBundleTags errors name the file
    await assert.rejects(readBundleTags(root, 'missing.baton.json'), /Error: Handoff bundle not found: /);
    await assert.rejects(readBundleTags(root, 'notes.json'), /Error: .*notes\.json: Invalid handoff bundle: format must be "baton-handoff-bundle"/);
    await writeFile(path.join(root, 'badjson.baton.json'), '{"format":');
    await assert.rejects(readBundleTags(root, 'badjson.baton.json'), /Error: .*badjson\.baton\.json: Not a handoff bundle: the file is not valid JSON\.$/);
    await writeFile(path.join(root, 'badtag.baton.json'), JSON.stringify({ ...a, tags: ['Plan!'] }));
    await assert.rejects(readBundleTags(root, 'badtag.baton.json'), /Error: .*badtag\.baton\.json: Invalid handoff bundle: tags\[0\] is not a valid tag/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(clean, { recursive: true, force: true });
  }
});

test('bundle paths are masked and capped in output, and the tag list shows at most 8 bundles per tag', async () => {
  const parent = await scratch('baton-tags-mask-');
  const big = await scratch('baton-tags-many-');
  try {
    const secretDir = path.join(parent, 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234');
    const longFile = path.join(parent, 'l'.repeat(60), 'm'.repeat(60), 'n'.repeat(60), 'o'.repeat(60), 'p.baton.json');
    await mkdir(secretDir, { recursive: true });
    await mkdir(path.dirname(longFile), { recursive: true });
    const a = claudeBundle(at('2026-12-23T01:02:03.000Z'));
    await writeFile(path.join(secretDir, 's.baton.json'), serializeBundle(a));
    await writeFile(longFile, serializeBundle(a));

    const secret = await tagBundle(parent, 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234/s.baton.json', ['plan']);
    assert.equal(secret.file, 'gh_***/s.baton.json');
    noLeaks(JSON.stringify(secret));
    assert.deepEqual(parseBundle(await readFile(path.join(secretDir, 's.baton.json'), 'utf8')).tags, ['plan'], 'the real file is tagged');

    const relLong = path.relative(parent, longFile).split(path.sep).join('/');
    assert.ok(relLong.length > BUNDLE_TAGS_LIMITS.file + 2);
    const longPath = await tagBundle(parent, relLong, ['plan']);
    assert.equal(longPath.file.length, BUNDLE_TAGS_LIMITS.file);
    assert.equal(longPath.file.endsWith('…'), true);
    assert.ok(longPath.file.startsWith('l'.repeat(60)));
    assert.ok(!longPath.file.includes('p.baton.json'), 'the tail is cut');
    assert.deepEqual(parseBundle(await readFile(longFile, 'utf8')).tags, ['plan']);

    for (let i = 0; i < 9; i++) {
      const when = `2026-12-2${i}T0${i}:00:00.000Z`;
      await writeFile(path.join(big, `b${i}.baton.json`), serializeBundle(withTags(codexBundle(at(when)), ['sprint'])));
    }
    const report = await collectBundleTags(big);
    assert.equal(report.tags[0]!.count, 9);
    assert.equal(report.tags[0]!.bundles.length, 9, 'the JSON keeps every bundle');
    const text = renderBundleTags(report);
    assert.match(text, /^sprint \(9\): b\d\.baton\.json(, b\d\.baton\.json){7}, \+1 more$/m);
    assert.match(text, /^Summary: 1 tag across 9 bundles\.$/m);
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(big, { recursive: true, force: true });
  }
});

test('inspectBundles carries tags and filters by every named tag; renderBundles adds a Tags column only when a listed bundle has tags', async () => {
  const root = await scratch('baton-bundles-tags-');
  const plain = await scratch('baton-bundles-plain-');
  const empty = await scratch('baton-bundles-empty-tags-');
  try {
    await mkdir(path.join(root, 'nested'), { recursive: true });
    const a = claudeBundle(at('2026-12-23T01:02:03.000Z'));
    await writeFile(path.join(root, 'a.baton.json'), serializeBundle(withTags(a, ['plan', 'pr:142'])));
    await writeFile(path.join(root, 'b.baton.json'), serializeBundle(withTags(codexBundle(at('2026-12-23T05:00:00.000Z')), ['plan'])));
    await writeFile(path.join(root, 'c.baton.json'), serializeBundle(claudeBundle(at('2026-12-24T01:00:00.000Z'))));
    await writeFile(path.join(root, 'broken.baton.json'), serializeBundle(tampered(claudeBundle(at('2026-12-23T03:00:00.000Z')))));
    await writeFile(path.join(root, 'nested', 'd.baton.json'), serializeBundle(withTags(codexBundle(at('2026-12-23T09:00:00.000Z')), ['plan', 'wip'])));
    await writeFile(path.join(plain, 'p.baton.json'), serializeBundle(a));

    const all = await inspectBundles(root);
    assert.equal(all.total, 5);
    assert.equal('tags' in all, false);
    assert.equal('found' in all, false);
    assert.deepEqual(all.bundles.map((e) => e.file), ['c.baton.json', 'nested/d.baton.json', 'b.baton.json', 'broken.baton.json', 'a.baton.json']);
    const entry = (file: string) => all.bundles.find((e) => e.file === file)!;
    assert.deepEqual(Object.keys(entry('a.baton.json')), ['file', 'ok', 'session', 'agent', 'exportedAt', 'title', 'tags']);
    assert.deepEqual(entry('a.baton.json').tags, ['plan', 'pr:142']);
    assert.equal('tags' in entry('c.baton.json'), false, 'an untagged bundle has no tags key');
    assert.equal('tags' in entry('broken.baton.json'), false);

    // one tag; normalized, matching case-insensitively; report keeps the filter and how many were found
    const plan = await inspectBundles(root, { tags: ['PLAN'] });
    assert.deepEqual(plan.bundles.map((b) => b.file), ['nested/d.baton.json', 'b.baton.json', 'a.baton.json']);
    assert.equal(plan.total, 3);
    assert.equal(plan.ok, 3);
    assert.equal(plan.broken, 0);
    assert.deepEqual(plan.tags, ['plan']);
    assert.equal(plan.found, 5);
    assert.deepEqual(Object.keys(plan), ['bundles', 'total', 'ok', 'broken', 'tags', 'found']);

    // every named tag (AND)
    const both = await inspectBundles(root, { tags: ['plan', 'wip'] });
    assert.deepEqual(both.bundles.map((b) => b.file), ['nested/d.baton.json']);
    assert.deepEqual(both.tags, ['plan', 'wip']);
    assert.equal(both.found, 5);

    // a broken bundle carrying a tag is matched too, and still counts as broken
    await writeFile(path.join(root, 'broken.baton.json'), serializeBundle(withTags(tampered(claudeBundle(at('2026-12-23T03:00:00.000Z'))), ['wip'])));
    const wip = await inspectBundles(root, { tags: ['wip'] });
    assert.deepEqual(wip.bundles.map((b) => b.file), ['nested/d.baton.json', 'broken.baton.json']);
    assert.equal(wip.ok, 1);
    assert.equal(wip.broken, 1);
    assert.deepEqual(wip.bundles[1]!.tags, ['wip']);

    // no match
    const none = await inspectBundles(root, { tags: ['nope'] });
    assert.deepEqual(none, { bundles: [], total: 0, ok: 0, broken: 0, tags: ['nope'], found: 5 });
    assert.equal(renderBundles(none), 'No handoff bundles tagged nope (5 bundles in this folder).');

    // an invalid filter is a clear error
    await assert.rejects(inspectBundles(root, { tags: ['bad tag'] }), /Error: "bad tag" is not a valid tag\. Tags are 1-40 chars/);

    // text with tags: Tags column between Title and State; untagged rows show —
    const lines = renderBundles(plan).split('\n');
    assert.match(lines[0]!, /^File\s+Session\s+Agent\s+Exported\s+Title\s+Tags\s+State$/);
    assert.match(lines[2]!, /^nested\/d\.baton\.json\s+0193aaaa\s+Codex\s+2026-12-23 09:00 UTC\s+2 files changed in src, test\s+plan,wip\s+ok$/);
    assert.match(lines[3]!, /^b\.baton\.json\s+0193aaaa\s+Codex\s+2026-12-23 05:00 UTC\s+2 files changed in src, test\s+plan\s+ok$/);
    assert.match(lines[4]!, /^a\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-23 01:02 UTC\s+3 files changed in src\s+plan,pr:142\s+ok$/);
    assert.equal(lines[5], '');
    assert.equal(lines[6], 'Summary: 3 bundles, 3 ok, 0 broken (tagged plan).');
    assert.equal(lines.length, 7);
    // the unfiltered listing in the same folder: untagged rows have — in Tags
    const allText = renderBundles(all);
    assert.match(allText.split('\n')[0]!, /^File\s+Session\s+Agent\s+Exported\s+Title\s+Tags\s+State$/);
    assert.match(allText, /^c\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-24 01:00 UTC\s+3 files changed in src\s+—\s+ok$/m);
    assert.match(allText, /^Summary: 5 bundles, 4 ok, 1 broken\.$/m);

    // a folder with only untagged bundles keeps the old columns (no Tags column)
    const plainText = renderBundles(await inspectBundles(plain));
    assert.match(plainText.split('\n')[0]!, /^File\s+Session\s+Agent\s+Exported\s+Title\s+State$/);
    assert.ok(!plainText.includes('Tags'));

    // a folder with no bundles and a filter
    const emptyFiltered = await inspectBundles(empty, { tags: ['plan'] });
    assert.equal(renderBundles(emptyFiltered), 'No handoff bundles tagged plan: no bundles (*.baton.json) found here.');

    // tag / untag text
    assert.equal(renderBundleTag({ file: 'a.baton.json', tags: ['plan'], added: ['plan'] }), 'Tagged a.baton.json: plan');
    assert.equal(renderBundleTag({ file: 'a.baton.json', tags: ['plan'], added: [] }), 'Already tagged a.baton.json: plan');
    assert.equal(renderBundleTag({ file: 'a.baton.json', tags: ['plan', 'pr:142'], added: ['pl'] }), 'Tagged a.baton.json: plan, pr:142');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
    await rm(empty, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let empty = '';
let codexChecksum = '';
let ignoredBefore = '';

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
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-tag-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  empty = path.join(dir, 'empty');
  for (const d of [home, repo, other, empty, path.join(repo, 'nested', 'deeper'), path.join(repo, 'node_modules', 'pkg')]) await mkdir(d, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { cwd: dir, env: env(), stdio: 'ignore' });

  const claude = claudeBundle(at('2026-12-23T01:02:03.000Z'));
  const codex = codexBundle(at('2026-12-23T05:00:00.000Z'));
  codexChecksum = codex.checksum;
  await writeFile(path.join(repo, 'claude.baton.json'), serializeBundle(claude));
  await writeFile(path.join(repo, 'nested', 'codex.baton.json'), serializeBundle(codex));
  await writeFile(path.join(repo, 'broken.baton.json'), serializeBundle(tampered(claudeBundle(at('2026-12-23T03:00:00.000Z')))));
  await writeFile(path.join(repo, 'tagged-broken.baton.json'), serializeBundle(withTags(tampered(claudeBundle(at('2026-12-23T03:30:00.000Z'))), ['wip'])));
  await writeFile(path.join(repo, 'nested', 'deeper', 'ignored.baton.json'), serializeBundle(claude));
  await writeFile(path.join(repo, 'node_modules', 'pkg', 'ignored.baton.json'), serializeBundle(claude));
  ignoredBefore = serializeBundle(claude);
  await writeFile(path.join(repo, '.git', 'ignored.baton.json'), ignoredBefore);
  await writeFile(path.join(repo, 'notes.json'), JSON.stringify({ hello: 'world' }));
  await writeFile(path.join(other, 'elsewhere.baton.json'), serializeBundle(claudeBundle(at('2026-12-20T08:00:00.000Z'))));
  await writeFile(path.join(empty, 'package.json'), JSON.stringify({ name: 'empty' }));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: tag puts tags on a bundle, keeps its checksum, is idempotent, and --help lists tag, untag, tags and bundles --tag', async () => {
  const beforeText = await readFile(path.join(repo, 'nested', 'codex.baton.json'), 'utf8');
  const statusBefore = git(repo, 'status', '--porcelain');
  const r = await baton(['tag', 'nested/codex.baton.json', 'Plan', 'PR:142']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, 'Tagged nested/codex.baton.json: plan, pr:142\n');
  const parsed = parseBundle(await readFile(path.join(repo, 'nested', 'codex.baton.json'), 'utf8'));
  assert.deepEqual(parsed.tags, ['plan', 'pr:142']);
  assert.equal(parsed.checksum, codexChecksum);
  assert.deepEqual(parsed.record, parseBundle(beforeText).record);

  // verify still passes and prints the tags
  const v = await baton(['verify', 'nested/codex.baton.json']);
  assert.equal(v.code, 0, v.stderr);
  assert.match(v.stdout, /^OK: valid Baton handoff bundle/);
  assert.match(v.stdout, /^  tags: plan, pr:142$/m);

  // idempotent: already tagged, nothing rewritten
  const afterFirst = await readFile(path.join(repo, 'nested', 'codex.baton.json'), 'utf8');
  const again = await baton(['tag', 'nested/codex.baton.json', 'plan']);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(again.stdout, 'Already tagged nested/codex.baton.json: plan, pr:142\n');
  assert.equal(await readFile(path.join(repo, 'nested', 'codex.baton.json'), 'utf8'), afterFirst);

  // --json
  const j = await baton(['tag', 'claude.baton.json', 'plan', '--json']);
  assert.equal(j.code, 0, j.stderr);
  assert.deepEqual(JSON.parse(j.stdout), { file: 'claude.baton.json', tags: ['plan'], added: ['plan'] });

  // --repo from another folder: paths are relative to --repo
  const withRepo = await baton(['tag', 'elsewhere.baton.json', 'team', '--repo', other]);
  assert.equal(withRepo.code, 0, withRepo.stderr);
  assert.equal(withRepo.stdout, 'Tagged elsewhere.baton.json: team\n');
  assert.deepEqual(parseBundle(await readFile(path.join(other, 'elsewhere.baton.json'), 'utf8')).tags, ['team']);

  // a broken bundle cannot be tagged: the error names the file and nothing is written
  const brokenBefore = await readFile(path.join(repo, 'broken.baton.json'), 'utf8');
  const broken = await baton(['tag', 'broken.baton.json', 'plan']);
  assert.equal(broken.code, 1);
  assert.equal(broken.stdout, '');
  assert.match(broken.stderr, /^baton: .*broken\.baton\.json: Handoff bundle checksum does not match/);
  assert.equal(await readFile(path.join(repo, 'broken.baton.json'), 'utf8'), brokenBefore);

  // missing arguments and an invalid tag
  const noArgs = await baton(['tag']);
  assert.equal(noArgs.code, 1);
  assert.match(noArgs.stderr, /^baton: Tag bundles: baton tag <bundle> <tag>/);
  const noTag = await baton(['tag', 'claude.baton.json']);
  assert.equal(noTag.code, 1);
  assert.match(noTag.stderr, /^baton: Tag bundles: baton tag <bundle> <tag>/);
  const badTag = await baton(['tag', 'claude.baton.json', 'bad tag']);
  assert.equal(badTag.code, 1);
  assert.match(badTag.stderr, /^baton: "bad tag" is not a valid tag\. Tags are 1-40 chars/);

  // nothing imported into .git/baton; an untracked scratch repo's git status is unchanged
  assert.equal(git(repo, 'status', '--porcelain'), statusBefore);
  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false);
  assert.equal(await readFile(path.join(repo, '.git', 'ignored.baton.json'), 'utf8'), ignoredBefore);

  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('bundles [--repo DIR] [--json] [--tag TAG]...'), help.stdout);
  assert.ok(help.stdout.includes('array of { file, ok, error?, session, agent, exportedAt, title }'), help.stdout);
  assert.ok(help.stdout.includes('tag <bundle> <tag>... [--repo DIR] [--json]'), help.stdout);
  assert.ok(help.stdout.includes('untag <bundle> <tag>... [--repo DIR] [--json]'), help.stdout);
  assert.ok(help.stdout.includes('tags [<bundle>] [--repo DIR] [--json]'), help.stdout);
});

test('CLI: untag removes tags (and the tags field with the last one) and refuses unknown tags with exit 1', async () => {
  // from the last test: nested/codex has plan, pr:142
  const missing = await baton(['untag', 'nested/codex.baton.json', 'nope']);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /^baton: nested\/codex\.baton\.json has no tag "nope" \(its tags: plan, pr:142\)\.\n?$/);
  assert.deepEqual(parseBundle(await readFile(path.join(repo, 'nested', 'codex.baton.json'), 'utf8')).tags, ['plan', 'pr:142']);

  const one = await baton(['untag', 'nested/codex.baton.json', 'plan', '--json']);
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual(JSON.parse(one.stdout), { file: 'nested/codex.baton.json', tags: ['pr:142'], removed: ['plan'] });

  const text = await baton(['untag', 'nested/codex.baton.json', 'pr:142']);
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stdout, 'Untagged nested/codex.baton.json: no tags\n');
  const onDisk = parseBundle(await readFile(path.join(repo, 'nested', 'codex.baton.json'), 'utf8'));
  assert.equal('tags' in onDisk, false);
  assert.equal(onDisk.checksum, codexChecksum);

  const none = await baton(['untag', 'nested/codex.baton.json', 'plan']);
  assert.equal(none.code, 1);
  assert.equal(none.stdout, '');
  assert.match(none.stderr, /^baton: nested\/codex\.baton\.json has no tags\.\n?$/);

  const noArgs = await baton(['untag']);
  assert.equal(noArgs.code, 1);
  assert.match(noArgs.stderr, /^baton: Untag bundles: baton untag <bundle> <tag>/);
});

test('CLI: tags lists every tag across the folder or one bundle, in text and --json, and reads broken bundles\' tags', async () => {
  // at this point: claude.baton.json = plan; tagged-broken.baton.json = wip; nested/codex = no tags; broken = no tags
  const list = await baton(['tags']);
  assert.equal(list.code, 0, list.stderr);
  assert.equal(list.stderr, '');
  assert.equal(list.stdout, 'plan (1): claude.baton.json\nwip (1): tagged-broken.baton.json\n\nSummary: 2 tags across 2 of 4 bundles.\n');
  const json = await baton(['tags', '--json']);
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), {
    tags: [
      { tag: 'plan', count: 1, bundles: ['claude.baton.json'] },
      { tag: 'wip', count: 1, bundles: ['tagged-broken.baton.json'] },
    ],
    total: 2,
    bundles: 4,
    tagged: 2,
  });

  const one = await baton(['tags', 'nested/codex.baton.json']);
  assert.equal(one.code, 0, one.stderr);
  assert.equal(one.stdout, 'No tags on nested/codex.baton.json.\n');
  const oneJson = await baton(['tags', 'claude.baton.json', '--json']);
  assert.equal(oneJson.code, 0, oneJson.stderr);
  assert.deepEqual(JSON.parse(oneJson.stdout), { file: 'claude.baton.json', tags: ['plan'] });
  const broken = await baton(['tags', 'tagged-broken.baton.json']);
  assert.equal(broken.code, 0, broken.stderr);
  assert.equal(broken.stdout, 'tagged-broken.baton.json: wip\n');

  // --repo reads another folder
  const otherList = await baton(['tags', '--repo', other]);
  assert.equal(otherList.code, 0, otherList.stderr);
  assert.equal(otherList.stdout, 'team (1): elsewhere.baton.json\n\nSummary: 1 tag across 1 bundle.\n');

  // an empty folder
  const emptyText = await baton(['tags', '--repo', empty]);
  assert.equal(emptyText.code, 0, emptyText.stderr);
  assert.equal(emptyText.stdout, 'No bundle tags in this folder.\n');
  const emptyJson = await baton(['tags', '--repo', empty, '--json']);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout), { tags: [], total: 0, bundles: 0, tagged: 0 });

  // errors
  const missing = await baton(['tags', 'nope.baton.json']);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /^baton: Handoff bundle not found: /);
  const notBundle = await baton(['tags', 'notes.json']);
  assert.equal(notBundle.code, 1);
  assert.match(notBundle.stderr, /notes\.json: Invalid handoff bundle: format must be "baton-handoff-bundle"/);
  const tooMany = await baton(['tags', 'claude.baton.json', 'nested/codex.baton.json']);
  assert.equal(tooMany.code, 1);
  assert.match(tooMany.stderr, /^baton: List bundle tags: baton tags \[<bundle>\]/);
});

test('CLI: bundles --tag filters by tag, shows a Tags column when tagged, and keeps --json entries shaped as before plus tags', async () => {
  // give nested/codex two tags again, so one bundle matches one tag and two match both
  const tagged = await baton(['tag', 'nested/codex.baton.json', 'plan', 'wip']);
  assert.equal(tagged.code, 0, tagged.stderr);
  assert.equal(tagged.stdout, 'Tagged nested/codex.baton.json: plan, wip\n');

  // read-only: nothing is written and git status is unchanged
  const statusBefore = git(repo, 'status', '--porcelain');
  const codexBefore = await readFile(path.join(repo, 'nested', 'codex.baton.json'));
  const plan = await baton(['bundles', '--tag', 'plan']);
  assert.equal(plan.code, 0, plan.stderr);
  assert.equal(plan.stderr, '');
  const lines = plan.stdout.trimEnd().split('\n');
  assert.match(lines[0]!, /^File\s+Session\s+Agent\s+Exported\s+Title\s+Tags\s+State$/);
  assert.match(lines[1]!, /^-+(\s+-+)+\s*$/);
  assert.match(lines[2]!, /^nested\/codex\.baton\.json\s+0193aaaa\s+Codex\s+2026-12-23 05:00 UTC\s+2 files changed in src, test\s+plan,wip\s+ok$/);
  assert.match(lines[3]!, /^claude\.baton\.json\s+7a1b2c3d\s+Claude Code\s+2026-12-23 01:02 UTC\s+3 files changed in src\s+plan\s+ok$/);
  assert.equal(lines[4], '');
  assert.equal(lines[5], 'Summary: 2 bundles, 2 ok, 0 broken (tagged plan).');
  assert.equal(lines.length, 6);
  assert.ok(!plan.stdout.includes('tagged-broken.baton.json'));
  assert.equal(git(repo, 'status', '--porcelain'), statusBefore);
  assert.deepEqual(await readFile(path.join(repo, 'nested', 'codex.baton.json')), codexBefore);

  // every named tag (AND), flags in any case and repeated
  const both = await baton(['bundles', '-t', 'plan', '--tag', 'WIP']);
  assert.equal(both.code, 0, both.stderr);
  assert.match(both.stdout, /^nested\/codex\.baton\.json\s+.*\s+plan,wip\s+ok$/m);
  assert.ok(!both.stdout.includes('claude.baton.json'));
  assert.match(both.stdout, /^Summary: 1 bundle, 1 ok, 0 broken \(tagged plan, wip\)\.$/m);

  // --json: the matching entries, tagged ones carrying tags after title; a broken tagged bundle still matches
  const wip = await baton(['bundles', '--tag', 'wip', '--json']);
  assert.equal(wip.code, 0, wip.stderr);
  const wipJson = JSON.parse(wip.stdout) as Record<string, unknown>[];
  assert.deepEqual(wipJson.map((b) => b.file), ['nested/codex.baton.json', 'tagged-broken.baton.json']);
  assert.deepEqual(Object.keys(wipJson[0]!), ['file', 'ok', 'session', 'agent', 'exportedAt', 'title', 'tags']);
  assert.deepEqual(wipJson[0]!.tags, ['plan', 'wip']);
  assert.equal(wipJson[1]!.ok, false);
  assert.deepEqual(wipJson[1]!.tags, ['wip']);
  assert.match(String(wipJson[1]!.error), CHECKSUM_ERROR);

  // no match: a clean sentence and [] in JSON
  const none = await baton(['bundles', '--tag', 'nope']);
  assert.equal(none.code, 0, none.stderr);
  assert.equal(none.stdout, 'No handoff bundles tagged nope (4 bundles in this folder).\n');
  const noneJson = await baton(['bundles', '--tag', 'nope', '--json']);
  assert.equal(noneJson.code, 0, noneJson.stderr);
  assert.equal(noneJson.stdout.trim(), '[]');

  // empty folder with a filter
  const emptyFiltered = await baton(['bundles', '--tag', 'plan', '--repo', empty]);
  assert.equal(emptyFiltered.code, 0, emptyFiltered.stderr);
  assert.equal(emptyFiltered.stdout, 'No handoff bundles tagged plan: no bundles (*.baton.json) found here.\n');

  // invalid filter tag
  const bad = await baton(['bundles', '--tag', 'bad tag']);
  assert.equal(bad.code, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^baton: "bad tag" is not a valid tag\. Tags are 1-40 chars/);
});
