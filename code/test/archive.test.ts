import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import type { ArtifactSummary, Identity, Kind, ListQuery, ListResponse } from 'baton-protocol';
import {
  ARCHIVE_PAGE,
  SPACE_ARCHIVE_FORMAT,
  SPACE_ARCHIVE_LIMITS,
  SPACE_ARCHIVE_VERSION,
  importSpaceArchive,
  listAllVersions,
  makeSpaceArchive,
  parseSpaceArchive,
  readSpaceArchiveFile,
  renderArchiveExport,
  renderArchiveImport,
  runSpaceArchive,
  serializeSpaceArchive,
  spaceArchiveChecksum,
} from '../src/archive.js';
import type { ArchiveHub, SpaceArchive, SpaceArchiveArtifact, SpaceArchiveEntry } from '../src/archive.js';
import { HubClient } from '../src/client.js';
import { programArgs } from './entry.js';

/**
 * `baton archive export` / `baton archive import`: a hub space's artifact metadata and content
 * blobs as one versioned JSON file, restored into another space. Unit cases drive the format and
 * paging; the CLI cases drive the real binary against real hubs and two spaces.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';
const ME: Identity = { user: 'alice', agent: 'claude-code', machine: 'a1' };

function sha(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function textArt(id: string, seq: number, name: string, version: number, data: string, extra: Partial<SpaceArchiveArtifact> = {}): SpaceArchiveEntry {
  const buf = Buffer.from(data, 'utf8');
  return {
    artifact: {
      id,
      seq,
      name,
      version,
      kind: name.endsWith('.md') ? 'markdown' : 'text',
      mime: name.endsWith('.md') ? 'text/markdown' : 'text/plain',
      text: true,
      size: buf.length,
      sha256: sha(buf),
      tags: [],
      author: ME,
      created_at: '2026-12-26T10:00:00.000Z',
      acks: [],
      ...extra,
    },
    data: buf,
  };
}

function binaryArt(id: string, seq: number, name: string, data: Buffer, extra: Partial<SpaceArchiveArtifact> = {}): SpaceArchiveEntry {
  return {
    artifact: {
      id,
      seq,
      name,
      version: 1,
      kind: 'binary',
      mime: 'application/octet-stream',
      text: false,
      size: data.length,
      sha256: sha(data),
      tags: [],
      author: ME,
      created_at: '2026-12-26T10:00:00.000Z',
      acks: [],
      ...extra,
    },
    data,
  };
}

/** Recompute the checksum of an archive whose fields a test changed (to reach the structural checks). */
function reseal(a: SpaceArchive): SpaceArchive {
  const { checksum: _checksum, ...body } = a;
  return { ...body, checksum: spaceArchiveChecksum(body) };
}

function plain(a: SpaceArchive): Omit<SpaceArchive, 'checksum'> {
  const { checksum: _checksum, ...rest } = a;
  return rest;
}

function sample(): { archive: SpaceArchive; entries: SpaceArchiveEntry[] } {
  const img = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0xfe, 0xff]);
  const entries: SpaceArchiveEntry[] = [
    textArt('art_aaaaaaaaaaaa', 1, 'plan.md', 1, '# Plan v1\n', { tags: ['plan'], message: 'first', to: 'bob' }),
    textArt('art_bbbbbbbbbbbb', 2, 'plan.md', 2, '# Plan v2\n', { tags: ['plan', 'final'], message: 'second', parent: 'art_aaaaaaaaaaaa' }),
    binaryArt('art_cccccccccccc', 3, 'img/icon.png', img, { kind: 'image', mime: 'image/png', tags: ['img'] }),
    textArt('art_dddddddddddd', 4, 'dup.md', 1, '# Plan v2\n'),
  ];
  const archive = makeSpaceArchive({ space: { name: 'team space', created_at: '2026-12-01T00:00:00.000Z' }, source_hub: 'http://127.0.0.1:8787', versions: entries, now: new Date('2026-12-26T12:00:00.000Z') });
  return { archive, entries };
}

// ---------------------------------------------------------------------------------------------
// Unit: the archive format

test('makeSpaceArchive stores metadata and each distinct blob once, and parseSpaceArchive reads it back', () => {
  const { archive, entries } = sample();
  assert.equal(archive.format, SPACE_ARCHIVE_FORMAT);
  assert.equal(archive.format, 'baton-space-archive');
  assert.equal(archive.version, SPACE_ARCHIVE_VERSION);
  assert.equal(archive.version, 1);
  assert.equal(archive.created_at, '2026-12-26T12:00:00.000Z');
  assert.deepEqual(archive.space, { name: 'team space', created_at: '2026-12-01T00:00:00.000Z' });
  assert.equal(archive.source_hub, 'http://127.0.0.1:8787');
  // 3 names, 4 versions, 3 blobs (dup.md shares plan v2's bytes).
  assert.deepEqual(archive.counts, { names: 3, versions: 4, blobs: 3, bytes: Buffer.byteLength('# Plan v1\n') + Buffer.byteLength('# Plan v2\n') + 12 });
  assert.deepEqual(Object.keys(archive.blobs).sort(), [sha('# Plan v1\n'), sha('# Plan v2\n'), sha(entries[2]!.data)].sort());
  assert.deepEqual(archive.blobs[sha('# Plan v1\n')], { encoding: 'utf8', bytes: 10, data: '# Plan v1\n' });
  assert.deepEqual(archive.blobs[sha(entries[2]!.data)], { encoding: 'base64', bytes: 12, data: entries[2]!.data.toString('base64') });
  assert.match(archive.checksum, /^[0-9a-f]{64}$/);
  assert.equal(archive.checksum, spaceArchiveChecksum(plain(archive)));
  assert.equal(archive.checksum, spaceArchiveChecksum({ ...plain(archive), artifacts: plain(archive).artifacts.map((a) => ({ ...a })) }), 'the checksum does not depend on key order');

  const text = serializeSpaceArchive(archive);
  assert.ok(text.endsWith('\n'));
  const parsed = parseSpaceArchive(text);
  assert.deepEqual(parsed, archive);
  assert.deepEqual(Object.keys(parsed), ['format', 'version', 'created_at', 'space', 'source_hub', 'counts', 'artifacts', 'blobs', 'checksum']);
  // Content is not masked: bytes and paths travel as they are.
  assert.ok(text.includes('# Plan v1\\n'), text.slice(0, 200));
});

test('makeSpaceArchive order is ascending seq, text that is not UTF-8 is base64, and bad bytes are refused', () => {
  const entries = [textArt('art_bbbbbbbbbbbb', 5, 'b.md', 1, 'second\n'), textArt('art_aaaaaaaaaaaa', 2, 'a.md', 1, 'first\n')];
  const a = makeSpaceArchive({ space: { name: 's' }, versions: entries });
  assert.deepEqual(a.artifacts.map((x) => x.name), ['a.md', 'b.md']);
  assert.equal(a.source_hub, undefined);
  assert.equal(a.space.created_at, undefined);
  assert.equal('source_hub' in a, false);
  assert.equal(parseSpaceArchive(serializeSpaceArchive(a)).counts.versions, 2);

  // Bytes holding NUL are base64 even when the metadata calls them text.
  const nul = Buffer.from([0x61, 0x00, 0x62]);
  const oddEntry: SpaceArchiveEntry = { artifact: { ...textArt('art_cccccccccccc', 1, 'odd.txt', 1, 'x').artifact, size: 3, sha256: sha(nul) }, data: nul };
  const odd2 = makeSpaceArchive({ space: { name: 's' }, versions: [oddEntry] });
  assert.equal(odd2.blobs[sha(nul)]!.encoding, 'base64');
  assert.deepEqual(parseSpaceArchive(serializeSpaceArchive(odd2)).blobs[sha(nul)]!.data, nul.toString('base64'));

  // Content that does not match the metadata is refused before an archive is built.
  const bad = { artifact: { ...entries[0]!.artifact, sha256: 'f'.repeat(64) }, data: entries[0]!.data };
  assert.throws(() => makeSpaceArchive({ space: { name: 's' }, versions: [bad] }), /does not match its metadata/);
  assert.throws(() => makeSpaceArchive({ space: { name: 's' }, versions: [entries[0]!, entries[0]!] }), /Duplicate artifact id/);
});

test('parseSpaceArchive refuses a tampered or malformed archive, naming what is wrong', () => {
  const { archive } = sample();
  const text = serializeSpaceArchive(archive);
  assert.throws(() => parseSpaceArchive(text.replace('# Plan v1', '# Plan vX')), /Space archive checksum does not match/);
  assert.throws(() => parseSpaceArchive(text.replace('"tags": [\n        "plan"', '"tags": [\n        "other"')), /Space archive checksum does not match/);
  assert.throws(() => parseSpaceArchive(text.replace(archive.checksum, '0'.repeat(64))), /Space archive checksum does not match/);
  assert.throws(() => parseSpaceArchive('{not json'), /Not a space archive: the file is not valid JSON/);
  assert.throws(() => parseSpaceArchive('[]'), /Not a space archive: the file must hold a JSON object/);
  assert.throws(() => parseSpaceArchive(JSON.stringify({ ...archive, format: 'baton-handoff-bundle' })), /format must be "baton-space-archive"/);
  assert.throws(() => parseSpaceArchive(JSON.stringify({ ...archive, version: 2 })), /Unsupported space archive version 2/);
  assert.throws(() => parseSpaceArchive(JSON.stringify({ ...archive, version: 0 })), /Unsupported space archive version 0/);
  assert.throws(() => parseSpaceArchive(JSON.stringify({ ...archive, checksum: 'short' })), /checksum must be a 64-character sha256 hex string/);

  // A blob whose bytes no longer hash to its key (checksum resealed, as a hostile file would).
  const wrongBlob = structuredClone(archive);
  const key = sha('# Plan v1\n');
  wrongBlob.blobs[key]!.data = '# Plan vX\n';
  wrongBlob.blobs[key]!.bytes = Buffer.byteLength('# Plan vX\n');
  wrongBlob.artifacts[0]!.size = Buffer.byteLength('# Plan vX\n');
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(wrongBlob))), /does not hash to its key/);

  const missingBlob = structuredClone(archive);
  delete missingBlob.blobs[key];
  missingBlob.counts.blobs = 2;
  missingBlob.counts.bytes -= 10;
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(missingBlob))), /refers to blob .*, which is not in blobs/);

  const sizeMismatch = structuredClone(archive);
  sizeMismatch.artifacts[0]!.size = 999;
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(sizeMismatch))), /size \(999\) does not match its blob/);

  const badCounts = structuredClone(archive);
  badCounts.counts.versions = 99;
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(badCounts))), /counts\.versions says 99, but the archive holds 4/);

  const badName = structuredClone(archive);
  badName.artifacts[0]!.name = '../etc/passwd';
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(badName))), /is not a valid artifact name/);

  const badTag = structuredClone(archive);
  badTag.artifacts[0]!.tags = ['Not A Tag'];
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(badTag))), /is not a valid tag/);

  const badBase64 = structuredClone(archive);
  badBase64.blobs[archive.artifacts[2]!.sha256]!.data = 'not base64!';
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(badBase64))), /is not valid base64/);

  const descending = structuredClone(archive);
  descending.artifacts.reverse();
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(descending))), /ascending seq order/);

  const duplicate = structuredClone(archive);
  duplicate.artifacts[3]!.name = 'plan.md';
  duplicate.artifacts[3]!.version = 2;
  duplicate.counts.names = 2;
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(duplicate))), /repeats plan\.md v2/);

  const selfParent = structuredClone(archive);
  selfParent.artifacts[0]!.parent = selfParent.artifacts[0]!.id;
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(selfParent))), /parent points at itself/);

  const laterParent = structuredClone(archive);
  laterParent.artifacts[0]!.parent = laterParent.artifacts[1]!.id;
  assert.throws(() => parseSpaceArchive(serializeSpaceArchive(reseal(laterParent))), /comes after it in the archive/);
});

test('a dangling parent (parent deleted on the source hub) is allowed in an archive', () => {
  const { archive } = sample();
  const dangling = structuredClone(archive);
  dangling.artifacts[1]!.parent = 'art_ffffffffffff';
  const parsed = parseSpaceArchive(serializeSpaceArchive(reseal(dangling)));
  assert.equal(parsed.artifacts[1]!.parent, 'art_ffffffffffff');
});

test('readSpaceArchiveFile reads a valid file and refuses a missing or oversized one', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-archive-file-'));
  try {
    const { archive } = sample();
    const file = path.join(dir, 'space.json');
    await writeFile(file, serializeSpaceArchive(archive));
    assert.deepEqual(await readSpaceArchiveFile(file), archive);
    await assert.rejects(readSpaceArchiveFile(path.join(dir, 'nope.json')), /Space archive not found/);
    // A sparse file past the size cap is refused without being read.
    const big = path.join(dir, 'big.json');
    const fh = await open(big, 'w');
    await fh.truncate(SPACE_ARCHIVE_LIMITS.bytes + 1);
    await fh.close();
    await assert.rejects(readSpaceArchiveFile(big), /The space archive is too large/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listAllVersions pages backwards with before_seq and refuses a hub that ignores it', async () => {
  const mk = (seq: number): ArtifactSummary => ({
    id: `art_${String(seq).padStart(12, '0')}`,
    space: 's',
    seq,
    name: `n${seq}.md`,
    version: 1,
    kind: 'markdown' as Kind,
    mime: 'text/markdown',
    text: true,
    size: 1,
    sha256: '0'.repeat(64),
    tags: [],
    author: ME,
    created_at: '2026-12-26T00:00:00.000Z',
    ack_count: 0,
  });
  const all = Array.from({ length: ARCHIVE_PAGE + 1 }, (_, i) => mk(i + 1));
  const calls: ListQuery[] = [];
  const good = {
    list: async (q: ListQuery = {}): Promise<ListResponse> => {
      calls.push(q);
      const filtered = all.filter((a) => q.before_seq === undefined || a.seq < q.before_seq).sort((a, b) => b.seq - a.seq).slice(0, q.limit ?? 50);
      return { artifacts: filtered, seq: all.length };
    },
  };
  const got = await listAllVersions(good);
  assert.equal(got.length, ARCHIVE_PAGE + 1);
  assert.deepEqual(got.map((a) => a.seq), all.map((a) => a.seq), 'oldest first');
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.before_seq, undefined);
  assert.equal(calls[0]!.all_versions, true);
  assert.equal(calls[0]!.limit, ARCHIVE_PAGE);
  assert.equal(calls[1]!.before_seq, 2);

  const stubborn = {
    list: async (): Promise<ListResponse> => ({ artifacts: all.slice(1).sort((a, b) => b.seq - a.seq), seq: all.length }),
  };
  await assert.rejects(listAllVersions(stubborn), /returned the same page again for before_seq=/);
});

test('renderArchiveExport says what was written, that it is not masked, and how to restore it', () => {
  const { archive } = sample();
  const out = renderArchiveExport(archive, { file: '/tmp/space.json', bytes: 4096 });
  assert.ok(out.includes('Exported space "team space" from http://127.0.0.1:8787 to /tmp/space.json'), out);
  assert.ok(out.includes('3 artifacts, 4 versions, 3 content blobs'), out);
  assert.ok(out.includes('content is not masked'), out);
  assert.ok(out.includes('baton archive import space.json'), out);
});

// ---------------------------------------------------------------------------------------------
// The CLI against real hubs

let dir = '';
let home = '';
let hub: RunningHub;
let hubUrl = '';
let cfgA = '';
let cfgB = '';
let cfgRead = '';
let cfgEmptyA = '';
let cfgEmptyB = '';
let cfgDrift = '';
let cfgNoToken = '';
let tokenA = '';
let tokenB = '';
let readTokenA = '';
let spaceA = { id: '', name: '' };
let spaceB = { id: '', name: '' };
let spaceEmptyA = { id: '', name: '' };
let spaceEmptyB = { id: '', name: '' };
let spaceDrift = { id: '', name: '' };
let tokenDrift = '';

const IMAGE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0xfe, 0xff, 0x7f]);

function envFor(config: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return { ...out, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), BATON_CONFIG: config };
}

function baton(config: string, args: string[], cwd = dir): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: envFor(config), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function hubClient(token: string, user: string, agent = 'claude-code', machine = 'a1'): HubClient {
  return new HubClient({ hub: hubUrl, token, user, agent, machine });
}

async function writeConfig(file: string, token: string, user: string, agent = 'cli', machine = 'a1'): Promise<void> {
  await writeFile(file, JSON.stringify({ hub: hubUrl, token, user, agent, machine }, null, 2) + '\n');
}

let archiveFile = '';
let exportArchive: SpaceArchive;
const originals = new Map<string, { data: Buffer; meta: any }>();
let ackedId = '';
let orphanId = '';

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-archive-cli-')));
  home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  hubUrl = hub.url;

  const madeA = await HubClient.createSpace(hubUrl, 'source space');
  spaceA = { id: madeA.space.id, name: madeA.space.name };
  tokenA = madeA.token;
  readTokenA = madeA.read_token;
  const madeB = await HubClient.createSpace(hubUrl, 'target space');
  spaceB = { id: madeB.space.id, name: madeB.space.name };
  tokenB = madeB.token;
  const madeEA = await HubClient.createSpace(hubUrl, 'empty source');
  spaceEmptyA = { id: madeEA.space.id, name: madeEA.space.name };
  const madeEB = await HubClient.createSpace(hubUrl, 'empty target');
  spaceEmptyB = { id: madeEB.space.id, name: madeEB.space.name };
  const madeD = await HubClient.createSpace(hubUrl, 'drift target');
  spaceDrift = { id: madeD.space.id, name: madeD.space.name };
  tokenDrift = madeD.token;

  cfgA = path.join(dir, 'alice.json');
  cfgB = path.join(dir, 'bob.json');
  cfgRead = path.join(dir, 'reader.json');
  cfgEmptyA = path.join(dir, 'empty-a.json');
  cfgEmptyB = path.join(dir, 'empty-b.json');
  cfgDrift = path.join(dir, 'drift.json');
  cfgNoToken = path.join(dir, 'none.json');
  await writeConfig(cfgA, tokenA, 'alice', 'cli', 'a1');
  await writeConfig(cfgB, tokenB, 'bob', 'cli', 'b1');
  await writeConfig(cfgRead, readTokenA, 'carol', 'cli', 'c1');
  await writeConfig(cfgEmptyA, madeEA.token, 'alice', 'cli', 'a1');
  await writeConfig(cfgEmptyB, madeEB.token, 'bob', 'cli', 'b1');
  await writeConfig(cfgDrift, madeD.token, 'dave', 'cli', 'd1');

  // Fill the source space through the hub client: two versions of one handoff, a binary, a
  // child with a parent, an orphan whose parent is deleted, and an artifact that is deleted.
  const a = hubClient(tokenA, 'alice');
  const p1 = await a.publish({ name: 'plan.md', content: '# Plan v1\n', tags: ['plan'], message: 'first version', to: 'bob' });
  const p2 = await a.publish({ name: 'plan.md', content: '# Plan v2\n', tags: ['plan', 'final'], message: 'second version', to: '', parent: p1.artifact.id });
  const child = await a.publish({ name: 'notes/child.md', content: `# Child\n\ntoken ${SECRET}\npath /Users/me/app\n`, parent: p2.artifact.id });
  const img = await a.publish({ name: 'img/icon.png', content_base64: IMAGE.toString('base64'), mime: 'image/png', tags: ['img'] });
  const task = await a.publish({ name: 'handoff/task.md', content: 'pick this up\n', to: 'bob/codex', tags: ['handoff'], message: 'please pick up' });
  await a.ack(task.artifact.id, 'on it');
  const dup = await a.publish({ name: 'notes/dup.md', content: '# Plan v2\n' });
  const tempParent = await a.publish({ name: 'temp/parent.md', content: 'parent\n' });
  const orphan = await a.publish({ name: 'notes/orphan.md', content: 'orphan\n', parent: tempParent.artifact.id });
  await a.remove(tempParent.artifact.id);
  const gone = await a.publish({ name: 'gone.md', content: 'deleted\n' });
  await a.remove(gone.artifact.id);

  ackedId = task.artifact.id;
  orphanId = orphan.artifact.id;
  for (const [name, id, data] of [
    ['plan.md@1', p1.artifact.id, Buffer.from('# Plan v1\n')],
    ['plan.md@2', p2.artifact.id, Buffer.from('# Plan v2\n')],
    ['notes/child.md@1', child.artifact.id, Buffer.from(`# Child\n\ntoken ${SECRET}\npath /Users/me/app\n`)],
    ['img/icon.png@1', img.artifact.id, IMAGE],
    ['handoff/task.md@1', task.artifact.id, Buffer.from('pick this up\n')],
    ['notes/dup.md@1', dup.artifact.id, Buffer.from('# Plan v2\n')],
    ['notes/orphan.md@1', orphan.artifact.id, Buffer.from('orphan\n')],
  ] as const) {
    originals.set(name, { data, meta: await a.get(id) });
  }
});

after(async () => {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
});

test('--help lists archive export and import with their flags', async () => {
  const res = await baton(cfgA, ['--help']);
  assert.equal(res.code, 0, res.stderr);
  assert.ok(res.stdout.includes('Space archive: back up a hub space to one file and restore it into another space'), res.stdout);
  assert.ok(res.stdout.includes('archive export [--out FILE] [--json]'), res.stdout);
  assert.ok(res.stdout.includes('archive import <FILE> [--json]'), res.stdout);
  assert.ok(res.stdout.includes('baton-space-archive'), res.stdout);
});

test('archive export writes the space JSON to stdout, read-only, unmasked, and --out writes the same file', async () => {
  const beforeA = await hubClient(tokenA, 'alice').space();

  const out = await baton(cfgA, ['archive', 'export']);
  assert.equal(out.code, 0, out.stderr);
  const fromStdout = JSON.parse(out.stdout) as SpaceArchive;
  assert.equal(fromStdout.format, SPACE_ARCHIVE_FORMAT);
  assert.equal(fromStdout.version, 1);
  assert.equal(fromStdout.space.name, 'source space');
  assert.equal(fromStdout.source_hub, hubUrl);
  // 6 live names, 7 versions, 6 distinct blobs (dup.md shares plan v2); deleted artifacts are out.
  const childBytes = Buffer.byteLength(`# Child\n\ntoken ${SECRET}\npath /Users/me/app\n`);
  assert.deepEqual(fromStdout.counts, { names: 6, versions: 7, blobs: 6, bytes: 10 + 10 + childBytes + IMAGE.length + 13 + 7 });
  assert.deepEqual(fromStdout.artifacts.map((a) => `${a.name}@${a.version}`), ['plan.md@1', 'plan.md@2', 'notes/child.md@1', 'img/icon.png@1', 'handoff/task.md@1', 'notes/dup.md@1', 'notes/orphan.md@1']);
  assert.ok(!out.stdout.includes('gone.md'));
  const task = fromStdout.artifacts.find((a) => a.name === 'handoff/task.md')!;
  assert.equal(task.to, 'bob/codex');
  assert.equal(task.message, 'please pick up');
  assert.equal(task.acks.length, 1);
  assert.equal(task.acks[0]!.by.user, 'alice');
  assert.equal(task.acks[0]!.note, 'on it');
  const plan2 = fromStdout.artifacts.find((a) => a.name === 'plan.md' && a.version === 2)!;
  assert.equal(plan2.to, undefined, 'a version without an addressee stays without one');
  assert.equal(plan2.parent, fromStdout.artifacts[0]!.id);
  const orphan = fromStdout.artifacts.find((a) => a.name === 'notes/orphan.md')!;
  assert.ok(orphan.parent && !fromStdout.artifacts.some((x) => x.id === orphan.parent), 'the deleted parent id stays as a dangling reference');
  assert.equal(fromStdout.artifacts.find((a) => a.name === 'img/icon.png')!.kind, 'image');
  assert.deepEqual(parseSpaceArchive(out.stdout), fromStdout);
  // Not masked: the secret and home path in the child artifact are in the archive bytes.
  assert.ok(out.stdout.includes(SECRET));
  assert.ok(out.stdout.includes('/Users/me/app'));

  // Read-only on the hub.
  const afterA = await hubClient(tokenA, 'alice').space();
  assert.deepEqual(afterA.stats, beforeA.stats);

  // --out writes the file and prints a summary; --json prints the archive JSON as stdout.
  archiveFile = path.join(dir, 'space archive.json');
  const wrote = await baton(cfgA, ['archive', 'export', '--out', archiveFile]);
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.ok(wrote.stdout.includes('Exported space "source space"'), wrote.stdout);
  assert.ok(wrote.stdout.includes('6 artifacts, 7 versions, 6 content blobs'), wrote.stdout);
  assert.ok(wrote.stdout.includes('content is not masked'), wrote.stdout);
  assert.ok(wrote.stdout.includes('baton archive import "space archive.json"'), wrote.stdout);
  const summaryFile = await readSpaceArchiveFile(archiveFile);
  assert.equal(summaryFile.counts.versions, 7);

  const jsonOut = await baton(cfgA, ['archive', 'export', '--out', archiveFile, '--json']);
  assert.equal(jsonOut.code, 0, jsonOut.stderr);
  exportArchive = JSON.parse(jsonOut.stdout) as SpaceArchive;
  assert.equal(exportArchive.counts.versions, 7);
  assert.ok(exportArchive.created_at >= fromStdout.created_at, 'a later export does not predate the first');
  const fromFile = await readSpaceArchiveFile(archiveFile);
  assert.deepEqual(fromFile, exportArchive);

  const again = await baton(cfgA, ['archive', 'export', '--out', path.join(dir, 'again.json')]);
  assert.equal(again.code, 0, again.stderr);
  const fromAgain = await readSpaceArchiveFile(path.join(dir, 'again.json'));
  assert.deepEqual(plain(fromAgain).counts, plain(fromStdout).counts);
  assert.deepEqual(plain(fromAgain).artifacts, plain(fromStdout).artifacts);
  assert.deepEqual(plain(fromAgain).blobs, plain(fromStdout).blobs);
});

test('archive import restores the space into another space: bytes, versions, metadata, parents and handoffs', async () => {
  const res = await baton(cfgB, ['archive', 'import', archiveFile, '--json']);
  assert.equal(res.code, 0, res.stderr);
  const result = JSON.parse(res.stdout);
  assert.equal(result.space.name, 'target space');
  assert.equal(result.space.id, spaceB.id);
  assert.equal(result.hub, hubUrl);
  assert.deepEqual(result.by, { user: 'bob', agent: 'cli', machine: 'b1' });
  const versionBytes = exportArchive.artifacts.reduce((n, a) => n + a.size, 0);
  assert.equal(versionBytes, exportArchive.counts.bytes + 10, "dup.md shares plan v2's blob, so distinct bytes are 10 less");
  assert.deepEqual(result.totals, { names: 6, versions: 7, published: 7, unchanged: 0, bytes: versionBytes, parents_dropped: 1, version_drift: 0 });
  assert.equal(result.artifacts.length, 7);
  assert.ok(result.artifacts.every((e: any) => e.unchanged === false));
  assert.equal(result.artifacts.filter((e: any) => e.parent_dropped).length, 1);

  const b = hubClient(tokenB, 'bob');
  const listed = await b.list({ all_versions: true, limit: 500 });
  const byRef: Map<string, (typeof listed.artifacts)[number]> = new Map(listed.artifacts.map((x) => [`${x.name}@${x.version}`, x] as const));
  assert.deepEqual([...byRef.keys()].sort(), [...originals.keys()].sort());
  const bPlan2 = byRef.get('plan.md@2')!;
  for (const [ref, orig] of originals) {
    const got = byRef.get(ref)!;
    assert.equal(got.sha256, orig.meta.sha256, ref);
    assert.equal(got.mime, orig.meta.mime, ref);
    assert.equal(got.kind, orig.meta.kind, ref);
    assert.equal(got.text, orig.meta.text, ref);
    assert.equal(got.size, orig.meta.size, ref);
    assert.deepEqual(got.tags, orig.meta.tags, ref);
    assert.equal(got.message, orig.meta.message, ref);
    assert.equal(got.to, orig.meta.to, ref);
    assert.deepEqual(await b.raw(got.id), orig.data, `${ref} bytes`);
    assert.deepEqual(got.author, { user: 'bob', agent: 'cli', machine: 'b1' }, `${ref} author is the importer`);
  }
  // Parents are remapped to the restored parent; a deleted parent stays out.
  assert.equal(byRef.get('notes/child.md@1')!.parent, bPlan2.id);
  assert.equal(byRef.get('plan.md@1')!.parent, undefined);
  assert.equal(byRef.get('notes/orphan.md@1')!.parent, undefined);
  // Acknowledgements travel in the archive metadata only; the target starts with none.
  const task = byRef.get('handoff/task.md@1')!;
  assert.equal(task.ack_count, 0);
  assert.equal(task.to, 'bob/codex');
  // The deleted artifact was not restored, and the target space holds only these.
  assert.equal((listed.artifacts as any[]).some((x) => x.name === 'gone.md' || x.name === 'temp/parent.md'), false);

  // The text summary names each version and the counts.
  const text = await baton(cfgB, ['archive', 'import', archiveFile]);
  assert.equal(text.code, 0, text.stderr);
  assert.ok(text.stdout.includes('Imported into space "target space"'), text.stdout);
  assert.ok(text.stdout.includes('= plan.md v1 (10 B)  already there, unchanged'), text.stdout);
  assert.ok(text.stdout.includes('= notes/orphan.md v1 (7 B)  already there, unchanged'), text.stdout);
  assert.ok(text.stdout.includes('Summary: 7 versions of 6 artifacts (131 B): 0 published, 7 unchanged.'), text.stdout);
});

test('importing the same archive again publishes nothing, even after a handoff is acknowledged in the target', async () => {
  const b = hubClient(tokenB, 'bob');
  const before = await b.space();
  const again = await baton(cfgB, ['archive', 'import', archiveFile, '--json']);
  assert.equal(again.code, 0, again.stderr);
  const result = JSON.parse(again.stdout);
  assert.equal(result.totals.published, 0);
  assert.equal(result.totals.unchanged, 7);
  assert.equal(result.totals.version_drift, 0);
  assert.deepEqual((await b.space()).stats, before.stats);

  // Ack the restored handoff in the target: a plain re-publish would deliver it again, but the
  // import sees the version is already there unchanged and skips it.
  const task = (await b.list({ all_versions: true })).artifacts.find((x) => x.name === 'handoff/task.md')!;
  await b.ack(task.id, 'target ack');
  const afterAck = await baton(cfgB, ['archive', 'import', archiveFile, '--json']);
  assert.equal(afterAck.code, 0, afterAck.stderr);
  const r2 = JSON.parse(afterAck.stdout);
  assert.equal(r2.totals.published, 0);
  assert.equal(r2.totals.unchanged, 7);
  const hist = await b.history('handoff/task.md');
  assert.equal(hist.length, 1, 'no new version for the acknowledged handoff');
});

test('re-exporting the restored space gives the same artifacts, blob bytes and counts', async () => {
  const res = await baton(cfgB, ['archive', 'export']);
  assert.equal(res.code, 0, res.stderr);
  const fromB = parseSpaceArchive(res.stdout);
  assert.equal(fromB.space.name, 'target space');
  assert.deepEqual(fromB.counts, exportArchive.counts);
  assert.deepEqual(
    fromB.artifacts.map((a) => [a.name, a.version, a.kind, a.mime, a.text, a.size, a.sha256, a.tags, a.message, a.to]),
    exportArchive.artifacts.map((a) => [a.name, a.version, a.kind, a.mime, a.text, a.size, a.sha256, a.tags, a.message, a.to]),
  );
  assert.deepEqual(fromB.blobs, exportArchive.blobs);
  // Provenance differs as documented: target ids, authors and times; the source acknowledgement
  // (alice's) did not travel, while the one made in the target after import is the target's own.
  assert.ok(fromB.artifacts.every((a) => a.author.user === 'bob'));
  const taskAcks = fromB.artifacts.find((a) => a.name === 'handoff/task.md')!.acks;
  assert.deepEqual(taskAcks.map((k) => [k.by.user, k.note]), [['bob', 'target ack']]);
});

test('a tampered, malformed or missing archive is refused and nothing is published', async () => {
  const b = hubClient(tokenB, 'bob');
  const before = await b.space();
  const tampered = path.join(dir, 'tampered.json');
  await writeFile(tampered, (await readFile(archiveFile, 'utf8')).replace('# Plan v1', '# Plan vX'));
  const bad = await baton(cfgB, ['archive', 'import', tampered]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /Space archive checksum does not match/);
  assert.deepEqual((await b.space()).stats, before.stats);

  const notArchive = path.join(dir, 'other.json');
  await writeFile(notArchive, JSON.stringify({ format: 'baton-handoff-bundle', version: 1 }));
  const wrong = await baton(cfgB, ['archive', 'import', notArchive]);
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /format must be "baton-space-archive"/);

  const missing = await baton(cfgB, ['archive', 'import', path.join(dir, 'nope.json')]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Space archive not found/);

  const noArg = await baton(cfgB, ['archive', 'import']);
  assert.equal(noArg.code, 1);
  assert.match(noArg.stderr, /Missing archive file/);

  const junk = await baton(cfgB, ['archive', 'frobnicate']);
  assert.equal(junk.code, 1);
  assert.match(junk.stderr, /Usage: baton archive export/);

  assert.deepEqual((await b.space()).stats, before.stats);
});

test('a read-only token, an archive over the hub limits, and an unconfigured space are refused before writing', async () => {
  const read = await baton(cfgRead, ['archive', 'import', archiveFile]);
  assert.equal(read.code, 1);
  assert.match(read.stderr, /read-only/);

  const none = await baton(cfgNoToken, ['archive', 'export']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /No space token configured/);

  // Over the hub's artifact limit: nothing in the target space changes.
  const tiny = await startHub({ dataDir: path.join(dir, 'tiny-hub'), port: 0, limits: { maxArtifactBytes: 8, maxSpaceBytes: 1024 * 1024, maxSpaces: 10, versionsPerName: 100 } });
  try {
    const made = await HubClient.createSpace(tiny.url, 'tiny');
    const cfgTiny = path.join(dir, 'tiny.json');
    await writeFile(cfgTiny, JSON.stringify({ hub: tiny.url, token: made.token, user: 'eve', agent: 'cli', machine: 'e1' }, null, 2) + '\n');
    // The archive has a 12-byte blob; the hub allows 8 bytes.
    const over = await baton(cfgTiny, ['archive', 'import', archiveFile]);
    assert.equal(over.code, 1);
    assert.match(over.stderr, /over this hub's 8-byte artifact limit\. Nothing was imported\./);
    const cl = new HubClient({ hub: tiny.url, token: made.token, user: 'eve', agent: 'cli', machine: 'e1' });
    assert.equal((await cl.list({ all_versions: true })).artifacts.length, 0);
  } finally {
    await tiny.close();
  }
});

test('an empty space exports and imports as an empty archive', async () => {
  const exported = await baton(cfgEmptyA, ['archive', 'export']);
  assert.equal(exported.code, 0, exported.stderr);
  const empty = JSON.parse(exported.stdout) as SpaceArchive;
  assert.deepEqual(empty.counts, { names: 0, versions: 0, blobs: 0, bytes: 0 });
  assert.deepEqual(empty.artifacts, []);
  assert.deepEqual(empty.blobs, {});
  assert.deepEqual(parseSpaceArchive(exported.stdout), empty);

  const file = path.join(dir, 'empty.json');
  await writeFile(file, exported.stdout);
  const imported = await baton(cfgEmptyB, ['archive', 'import', file]);
  assert.equal(imported.code, 0, imported.stderr);
  assert.ok(imported.stdout.includes('nothing to restore'), imported.stdout);
  const importedJson = await baton(cfgEmptyB, ['archive', 'import', file, '--json']);
  const r = JSON.parse(importedJson.stdout);
  assert.deepEqual(r.totals, { names: 0, versions: 0, published: 0, unchanged: 0, bytes: 0, parents_dropped: 0, version_drift: 0 });
});

test('importing into a space that already has a name renumbers those versions and says so', async () => {
  const d = hubClient(tokenDrift, 'dave', 'cli', 'd1');
  await d.publish({ name: 'plan.md', content: 'an existing plan\n' });
  const res = await baton(cfgDrift, ['archive', 'import', archiveFile]);
  assert.equal(res.code, 0, res.stderr);
  // The text summary marks published lines with +, and says a name was renumbered.
  assert.ok(res.stdout.includes('+ plan.md v2 (archive v1) (10 B)'), res.stdout);
  assert.ok(res.stdout.includes('+ plan.md v3 (archive v2) (10 B)'), res.stdout);
  assert.ok(res.stdout.includes('+ notes/child.md v1 (67 B)'), res.stdout);
  assert.ok(res.stdout.includes('+ notes/orphan.md v1 (7 B); parent not in the archive, left out'), res.stdout);
  assert.ok(res.stdout.includes('Summary: 7 versions of 6 artifacts (131 B): 7 published, 0 unchanged, 2 renumbered because the space already had versions, 1 parent reference dropped.'), res.stdout);

  const again = await baton(cfgDrift, ['archive', 'import', archiveFile, '--json']);
  assert.equal(again.code, 0, again.stderr);
  const r = JSON.parse(again.stdout);
  assert.equal(r.totals.version_drift, 2);
  assert.equal(r.totals.published, 0);
  assert.equal(r.totals.unchanged, 7);
  const planVersions = r.artifacts.filter((e: any) => e.name === 'plan.md');
  assert.deepEqual(planVersions.map((e: any) => [e.source_version, e.version]), [[1, 2], [2, 3]]);
  assert.equal(r.artifacts.find((e: any) => e.name === 'notes/child.md').version, 1);
  // The child's parent points at the restored plan v2 (now target v3).
  const hist = await d.history('plan.md');
  const targetPlan3 = hist.find((x) => x.version === 3)!;
  const child = (await d.list({ all_versions: true })).artifacts.find((x) => x.name === 'notes/child.md')!;
  assert.equal(child.parent, targetPlan3.id);
});

test('a deeply nested archive value is refused with a clear error, never a stack overflow', () => {
  const deep = (n: number): string => '['.repeat(n) + '1' + ']'.repeat(n);
  const base = {
    format: SPACE_ARCHIVE_FORMAT,
    version: SPACE_ARCHIVE_VERSION,
    created_at: '2026-01-01T00:00:00.000Z',
    space: { name: 's' },
    counts: { names: 0, versions: 0, blobs: 0, bytes: 0 },
    artifacts: [],
    blobs: {},
    checksum: '0'.repeat(64),
  };
  // 50,000 nested arrays where artifacts belongs: the checksum used to recurse through them.
  const text = JSON.stringify(base).replace('"artifacts":[]', `"artifacts":${deep(50_000)}`);
  assert.throws(
    () => parseSpaceArchive(text),
    (err: Error) => err instanceof Error && !(err instanceof RangeError) && /^Invalid space archive: .*nested too deeply/.test(err.message),
  );
  // A deep value where `format` belongs is shown as a type, not stringified (JSON.stringify throws on it too).
  const fmt = `{"format":${deep(50_000)},"version":1}`;
  assert.throws(
    () => parseSpaceArchive(fmt),
    (err: Error) => err.message.startsWith(`Invalid space archive: format must be "${SPACE_ARCHIVE_FORMAT}" (got an array). This is not a Baton space archive.`),
  );
  // An ordinary wrong format still shows the value as before.
  assert.throws(() => parseSpaceArchive(JSON.stringify({ ...base, format: 'nope' })), /format must be "baton-space-archive" \(got "nope"\)/);
});
