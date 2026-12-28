import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  HANDOFF_EXPORT_FORMAT,
  HANDOFF_EXPORT_LIMITS,
  HANDOFF_EXPORT_VERSION,
  handoffExportChecksum,
  importHandoffExport,
  makeHandoffExport,
  parseHandoffExport,
  pickExportHandoff,
  readHandoffExportFile,
  renderExportHandoff,
  runExportHandoff,
  serializeHandoffExport,
} from '../src/export-handoff.js';
import type { HandoffExport } from '../src/export-handoff.js';
import { listLocal, localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { maskSecrets } from '../src/mask.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton export-handoff`: one local handoff from the repository's store (the named one, or the
 * newest) as one portable JSON file — record, masked markdown content and a sha256 checksum — that
 * can be sent over chat and brought back with `baton import`. Unit cases drive the module; the CLI
 * cases drive the real binary with a scratch HOME and git repositories.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

function handoff(id: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at: '2026-12-24T10:00:00.000Z',
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/for-bob',
    ...extra,
  };
}

const CONTENT = '# Handoff: handoff/for-bob\n\nImplemented the parser and wired the CLI.\n\nNext steps:\n- Run the tests\n';

const H1 = 'lh_m1a2b01_00a001';
const H2 = 'lh_m1a2b02_00a002';
const H3 = 'lh_m1a2b03_00a003';

function plain(e: HandoffExport): Omit<HandoffExport, 'checksum'> {
  const { checksum: _checksum, ...rest } = e;
  return rest;
}

/** Two exports of the same handoff (their export times may differ): same record, content and masked count. */
function sameHandoff(a: { code: number; stdout: string; stderr: string }, b: HandoffExport): HandoffExport {
  assert.equal(a.code, 0, a.stderr);
  const exp = JSON.parse(a.stdout) as HandoffExport;
  assert.equal(exp.format, b.format);
  assert.equal(exp.version, b.version);
  assert.equal(exp.masked, b.masked);
  assert.equal(exp.truncated, b.truncated);
  assert.deepEqual(exp.record, b.record);
  assert.equal(exp.content, b.content);
  assert.equal(exp.checksum, handoffExportChecksum(plain(exp)));
  return exp;
}

// ---------------------------------------------------------------------------------------------
// Unit

test('makeHandoffExport wraps the record and content with a checksum, and parseHandoffExport reads it back', () => {
  const now = new Date('2026-12-26T12:00:00.000Z');
  const h = handoff(H1, { to: 'codex', message: 'for the parser' });
  const exp = makeHandoffExport(h, CONTENT, { now });
  assert.equal(exp.format, HANDOFF_EXPORT_FORMAT);
  assert.equal(exp.format, 'baton-handoff-export');
  assert.equal(exp.version, HANDOFF_EXPORT_VERSION);
  assert.equal(exp.version, 1);
  assert.equal(exp.created_at, '2026-12-26T12:00:00.000Z');
  assert.equal(exp.masked, 0);
  assert.equal(exp.truncated, false);
  assert.deepEqual(exp.record, h);
  assert.equal(exp.content, CONTENT, 'a clean handoff travels byte for byte');
  assert.match(exp.checksum, /^[0-9a-f]{64}$/);
  assert.equal(exp.checksum, handoffExportChecksum(plain(exp)));
  assert.equal(exp.checksum, handoffExportChecksum({ ...plain(exp), record: { ...h } }), 'the checksum does not depend on key order');

  const text = serializeHandoffExport(exp);
  assert.ok(text.endsWith('\n'));
  const parsed = parseHandoffExport(text);
  assert.deepEqual(parsed, exp);
  assert.deepEqual(Object.keys(parsed), ['format', 'version', 'created_at', 'masked', 'truncated', 'record', 'content', 'checksum']);

  // Pickup and sent records travel too.
  const picked = handoff(H2, { picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: '2026-12-24T11:00:00.000Z', note: 'resumed' } });
  assert.deepEqual(parseHandoffExport(serializeHandoffExport(makeHandoffExport(picked, 'x\n'))).record, picked);
  const sent = handoff(H3, { sent: { hub: 'http://127.0.0.1:8787', id: 'a3', name: 'handoff/for-bob', version: 1, at: '2026-12-24T11:30:00.000Z', by: { user: 'alice', agent: 'claude-code', machine: 'a1' } } });
  assert.deepEqual(parseHandoffExport(serializeHandoffExport(makeHandoffExport(sent, 'x\n'))).record, sent);
});

test('makeHandoffExport masks secrets and home folders in the record and the content, as the brief and report do', () => {
  const h = handoff(H1, {
    name: `handoff/for-bob ${SECRET}`,
    to: `codex ${SECRET}`,
    message: `use token ${SECRET} from /Users/me/notes.txt`,
    branch: 'baton/for-bob',
    from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    picked_up: { by: { user: 'bob', agent: 'codex', machine: '/Users/a/pc' }, at: '2026-12-24T11:00:00.000Z', note: `key ${SECRET}` },
  });
  const raw = `Token: ${SECRET}\nConfig at /Users/me/app/.env\nAuthorization: Bearer abc123secretvalue\n`;
  const exp = makeHandoffExport(h, raw);
  const text = serializeHandoffExport(exp);
  noLeaks(text);
  assert.ok(!text.includes('/Users/me'), text);
  assert.ok(!text.includes('/Users/a'), text);
  assert.ok(exp.masked >= 6, `masked ${exp.masked}`);
  assert.equal(exp.record.name, 'handoff/for-bob gh_***');
  assert.equal(exp.record.to, 'codex gh_***');
  assert.equal(exp.record.message, 'use token gh_*** from ~/notes.txt');
  assert.equal(exp.record.from.machine, '~/laptop');
  assert.equal(exp.record.picked_up!.by.machine, '~/pc');
  assert.equal(exp.record.picked_up!.note, 'key gh_***');
  assert.equal(exp.content, maskSecrets(raw).text, 'the content is masked with maskSecrets, like the brief');
  assert.equal(exp.content, 'Token: ***\nConfig at ~/app/.env\nAuthorization: Bearer ***\n');
  assert.deepEqual(parseHandoffExport(text), exp);
});

test('makeHandoffExport caps and shortens an over-long handoff; parseHandoffExport still reads it', () => {
  const big = 'a'.repeat(HANDOFF_EXPORT_LIMITS.content + 500);
  const exp = makeHandoffExport(handoff(H1), big);
  assert.equal(exp.truncated, true);
  assert.ok(exp.content.length <= HANDOFF_EXPORT_LIMITS.content);
  assert.ok(exp.content.endsWith('…'));
  const parsed = parseHandoffExport(serializeHandoffExport(exp));
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.content.length, exp.content.length);
});

test('parseHandoffExport rejects tampered, malformed, wrong-version, oversized and bad-field exports', () => {
  const exp = makeHandoffExport(handoff(H1), CONTENT);
  const text = serializeHandoffExport(exp);

  assert.throws(() => parseHandoffExport('{'), /Not a handoff export: the file is not valid JSON\./);
  assert.throws(() => parseHandoffExport('[]'), /Not a handoff export: the file must hold a JSON object\./);
  assert.throws(() => parseHandoffExport(JSON.stringify({ ...exp, format: 'baton-handoff-bundle' })), /format must be "baton-handoff-export".*This is not a Baton handoff export/s);
  assert.throws(() => parseHandoffExport(JSON.stringify({ ...exp, version: 2 })), /Unsupported handoff export version 2: this Baton reads version 1 \(the export was made by a newer Baton\)\./);
  assert.throws(() => parseHandoffExport(JSON.stringify({ ...exp, version: 0 })), /Unsupported handoff export version 0: this Baton reads version 1\./);
  assert.throws(() => parseHandoffExport(JSON.stringify({ ...exp, checksum: 'abc' })), /checksum must be a 64-character sha256 hex string\./);

  // Changed after export: the checksum catches both the content and the record.
  const changedContent = parseAndCatch({ ...exp, content: `${CONTENT}changed\n` });
  assert.match(changedContent, /Handoff export checksum does not match: the file was changed or damaged after export/);
  const changedRecord = parseAndCatch({ ...exp, record: { ...exp.record, name: 'handoff/other' } });
  assert.match(changedRecord, /Handoff export checksum does not match/);

  // With the checksum recomputed, each field is checked.
  const withBody = (body: Record<string, unknown>): string => {
    const changed = { ...plain(exp), ...body } as Omit<HandoffExport, 'checksum'>;
    return serializeHandoffExport({ ...changed, checksum: handoffExportChecksum(changed) });
  };
  assert.throws(() => parseHandoffExport(withBody({ masked: -1 })), /Invalid handoff export: masked must be at least 0\./);
  assert.throws(() => parseHandoffExport(withBody({ truncated: 'no' })), /Invalid handoff export: truncated must be true or false\./);
  assert.throws(() => parseHandoffExport(withBody({ created_at: 'yesterday' })), /Invalid handoff export: created_at must be an ISO date\./);
  assert.throws(() => parseHandoffExport(withBody({ content: 42 })), /Invalid handoff export: content must be a string\./);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, id: 'not-an-id' } })), /Invalid handoff export: record\.id must be a local handoff id/);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, version: 0 } })), /Invalid handoff export: record\.version must be at least 1\./);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, name: '' } })), /Invalid handoff export: record\.name must not be empty\./);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, branch: 7 } })), /Invalid handoff export: record\.branch must be a string\./);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, from: { user: 'alice', agent: 'claude-code' } } })), /Invalid handoff export: record\.from\.machine must be a string\./);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, picked_up: { by: exp.record.from, at: 'nope', note: '' } } })), /Invalid handoff export: record\.picked_up\.at must be an ISO date\./);
  assert.throws(() => parseHandoffExport(withBody({ record: { ...exp.record, sent: { hub: 'h', id: 'i', name: 'n', version: 1, at: 'nope', by: exp.record.from } } })), /Invalid handoff export: record\.sent\.at must be an ISO date\./);
  assert.throws(() => parseHandoffExport(withBody({ content: 'x'.repeat(HANDOFF_EXPORT_LIMITS.content + 1) })), /content is too long/);

  // Whole-file size cap.
  assert.throws(() => parseHandoffExport(' '.repeat(HANDOFF_EXPORT_LIMITS.bytes + 1)), /too large/);
  // Sanity: the untouched text still parses.
  assert.equal(parseHandoffExport(text).checksum, exp.checksum);
});

function parseAndCatch(value: unknown): string {
  try {
    parseHandoffExport(JSON.stringify(value));
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

test('pickExportHandoff takes the newest handoff, a name, name@N, an id or a version, and lists what exists on a miss', () => {
  const h1 = handoff(H1, { created_at: '2026-12-24T10:00:00.000Z' });
  const h2 = handoff(H2, { name: 'handoff/for-carol', created_at: '2026-12-24T12:00:00.000Z', version: 2 });
  const h3 = handoff(H3, { name: 'handoff/for-carol', created_at: '2026-12-24T09:00:00.000Z', version: 1 });
  const all = [h1, h3, h2]; // unsorted on purpose

  assert.equal(pickExportHandoff(all).id, H2, 'no name: the newest handoff, waiting or not');
  assert.equal(pickExportHandoff(all, 'handoff/for-bob').id, H1);
  assert.equal(pickExportHandoff(all, 'handoff/for-carol').id, H2, 'a name picks its newest version');
  assert.equal(pickExportHandoff(all, 'handoff/for-carol@1').id, H3);
  assert.equal(pickExportHandoff(all, 'handoff/for-carol', 1).id, H3);
  assert.equal(pickExportHandoff(all, H1).id, H1, 'an id picks exactly that handoff');
  assert.equal(pickExportHandoff([h3, handoff(H2, { name: 'handoff/for-carol', created_at: '2026-12-24T12:00:00.000Z', picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: '2026-12-24T13:00:00.000Z', note: 'ok' } })]).id, H2, 'a picked-up handoff can be exported too');

  const missing = (fn: () => unknown): string => {
    try {
      fn();
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    return '';
  };
  const miss = missing(() => pickExportHandoff(all, 'handoff/nope'));
  assert.match(miss, /^No handoff "handoff\/nope" in this repository's store\. It has: /);
  assert.ok(miss.includes(`handoff/for-carol v2 (${H2})`), miss);
  assert.ok(miss.includes(`handoff/for-bob v1 (${H1})`), miss);
  assert.ok(!miss.includes(`v1 (${H3})`), `only the newest version of each name is listed:\n${miss}`);
  assert.match(missing(() => pickExportHandoff(all, 'handoff/for-carol@9')), /It has: /);
  assert.match(missing(() => pickExportHandoff([])), /No handoff in this repository's store yet\./);
  assert.match(missing(() => pickExportHandoff([], 'handoff/for-bob')), /No handoff "handoff\/for-bob" in this repository's store: it is empty\./);

  // Names in the error are masked as everywhere else.
  const masked = missing(() => pickExportHandoff([handoff(H1, { name: `handoff/for-bob ${SECRET} /Users/me/x` })], 'nope'));
  noLeaks(masked);
  assert.ok(!masked.includes('/Users/me'));
  assert.ok(masked.includes('handoff/for-bob gh_*** ~/x'));
});

test('renderExportHandoff says what was written, what was masked, and how to import and resume it', () => {
  const exp = makeHandoffExport(handoff(H1, { to: 'codex', message: `key ${SECRET}` }), `note ${SECRET}\n`);
  const out = renderExportHandoff(exp, { file: '/tmp/out/for-bob.json', bytes: 2048 });
  assert.match(out, /^Exported handoff handoff\/for-bob v1 \(lh_m1a2b01_00a001\) to \/tmp\/out\/for-bob\.json \(2\.0 KB, baton-handoff-export v1, checksum [0-9a-f]{12}…\):$/m);
  assert.match(out, /^  state: waiting; from alice\/claude-code@a1; to codex; created 2026-12-24 10:00 UTC$/m);
  assert.match(out, /^  content: \d+ B of markdown; 2 secret\(s\) masked \(secrets as \*\*\*, home folders as ~, as in baton brief and baton report\)$/m);
  assert.match(out, /^  send the file over chat; on the other machine, in the same repository:  baton import for-bob\.json   then   baton resume handoff\/for-bob$/m);
  noLeaks(out);
  assert.ok(!out.includes(SECRET));
});

test('importHandoffExport adds the handoff to another repository store, atomically and idempotently', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-handoff-unit-')));
  try {
    const a = await gitRepo(path.join(dir, 'a'));
    const b = await gitRepo(path.join(dir, 'b'));
    await writeHandoff(a, handoff(H1, { to: 'codex' }), CONTENT);
    const exp = await runExportHandoff(a);
    assert.equal(exp.record.id, H1);
    assert.equal(exp.content, CONTENT);

    // readHandoffExportFile reads the file written to disk; a missing one is a clear error.
    const exportFile = path.join(dir, 'handoff.json');
    await writeFile(exportFile, serializeHandoffExport(exp));
    assert.deepEqual(await readHandoffExportFile(exportFile), exp);
    await assert.rejects(readHandoffExportFile(path.join(dir, 'nope.json')), /Handoff export not found/);

    const first = await importHandoffExport(b, exp);
    assert.equal(first.already, false);
    assert.equal(first.file, path.join(await localDir(b), `${H1}.json`));
    assert.equal(await readFile(first.contentFile, 'utf8'), CONTENT);
    const listed = await listLocal(b);
    assert.deepEqual(listed, [exp.record]);

    const second = await importHandoffExport(b, exp);
    assert.equal(second.already, true);

    // Exporting it again from b gives the same handoff back.
    const again = await runExportHandoff(b);
    assert.deepEqual(again.record, exp.record);
    assert.equal(again.content, exp.content);
    assert.equal(again.checksum, handoffExportChecksum(plain(again)));

    // Missing content file: clear error.
    const c = await gitRepo(path.join(dir, 'c'));
    const expC = makeHandoffExport(handoff(H2), 'x\n');
    await importHandoffExport(c, expC);
    await rm(path.join(await localDir(c), `${H2}.md`));
    await assert.rejects(runExportHandoff(c), new RegExp(`Handoff handoff/for-bob v1 \\(${H2}\\) has no content file`));
    // Not a git repository: listLocal's error.
    const plainDir = path.join(dir, 'plain');
    await mkdir(plainDir, { recursive: true });
    await assert.rejects(runExportHandoff(plainDir), /not inside a git checkout/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(root: string): Promise<string> {
  await mkdir(root, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

async function writeHandoff(repo: string, h: LocalHandoff, content = CONTENT): Promise<void> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${h.id}.json`), JSON.stringify(h, null, 2) + '\n');
  await writeFile(path.join(dir, `${h.id}.md`), content);
}

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let store = '';
let maskRepo = '';
let emptyRepo = '';
let importRepo = '';

const H_NEW = 'lh_m1a2c50_00a050';
const H_OLD = 'lh_m1a2c40_00a040';
const H_V1 = 'lh_m1a2c30_00a030';
const H_SECRET = 'lh_m1a2c60_00a060';

function env(): Record<string, string> {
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
  };
}

function baton(args: string[], cwd = repo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-handoff-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  store = path.join(dir, 'store');
  maskRepo = path.join(dir, 'masked');
  emptyRepo = path.join(dir, 'empty');
  importRepo = path.join(dir, 'other');
  for (const d of [home, repo, store, maskRepo, emptyRepo, importRepo]) await mkdir(d, { recursive: true });
  for (const d of [repo, store, maskRepo, emptyRepo, importRepo]) git(d, 'init', '--quiet', '-b', 'main');

  // The newest handoff (waiting), two versions of another name, and one picked up.
  await writeHandoff(repo, handoff(H_OLD, { name: 'handoff/for-bob', created_at: '2026-12-24T10:00:00.000Z', to: 'codex', message: 'older one' }), '# Older handoff\n\nFirst version.\n');
  await writeHandoff(repo, handoff(H_NEW, { name: 'handoff/for-carol', created_at: '2026-12-24T12:00:00.000Z', version: 2, to: 'codex', message: 'newest one' }), '# Newest handoff\n\nSecond version of carol.\n');
  await writeHandoff(repo, handoff(H_V1, { name: 'handoff/for-carol', created_at: '2026-12-24T09:00:00.000Z', version: 1, picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: '2026-12-24T09:30:00.000Z', note: 'took it' } }), '# Carol v1\n');

  // A handoff holding secrets and a home folder in its record and its content.
  await writeHandoff(
    maskRepo,
    handoff(H_SECRET, {
      name: `handoff/for-bob ${SECRET}`,
      created_at: '2026-12-24T13:00:00.000Z',
      message: `token ${SECRET} at /Users/me/notes.txt`,
      from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    }),
    `# Handoff\n\nToken: ${SECRET}\nSaved in /Users/me/app/config.json\n`,
  );
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: export-handoff with no name exports the newest local handoff as one portable file on stdout', async () => {
  const before = await readFile(path.join(await localDir(repo), `${H_NEW}.md`), 'utf8');
  const r = await baton(['export-handoff']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const exp = JSON.parse(r.stdout) as HandoffExport;
  assert.deepEqual(Object.keys(exp), ['format', 'version', 'created_at', 'masked', 'truncated', 'record', 'content', 'checksum']);
  assert.equal(exp.format, 'baton-handoff-export');
  assert.equal(exp.version, 1);
  assert.equal(exp.created_at, new Date(exp.created_at).toISOString());
  assert.equal(exp.masked, 0);
  assert.equal(exp.truncated, false);
  assert.equal(exp.record.id, H_NEW);
  assert.equal(exp.record.name, 'handoff/for-carol');
  assert.equal(exp.record.version, 2);
  assert.equal(exp.record.to, 'codex');
  assert.equal(exp.record.message, 'newest one');
  assert.deepEqual(exp.record.from, { user: 'alice', agent: 'claude-code', machine: 'a1' });
  assert.equal(exp.content, before);
  assert.equal(exp.content, '# Newest handoff\n\nSecond version of carol.\n');
  assert.equal(exp.checksum, handoffExportChecksum(plain(exp)));
  assert.deepEqual(parseHandoffExport(r.stdout), exp);
  // Read-only: the stored handoff is untouched.
  assert.equal(await readFile(path.join(await localDir(repo), `${H_NEW}.md`), 'utf8'), before);
  assert.deepEqual((await listLocal(repo)).map((h) => h.id), [H_NEW, H_OLD, H_V1]);
});

test('CLI: export-handoff takes a name, name@N, an id or --version, and refuses an unknown name listing what exists', async () => {
  const byName = await baton(['export-handoff', 'handoff/for-bob']);
  assert.equal(byName.code, 0, byName.stderr);
  const old = JSON.parse(byName.stdout) as HandoffExport;
  assert.equal(old.record.id, H_OLD);
  assert.equal(old.content, '# Older handoff\n\nFirst version.\n');

  const byNewestVersion = await baton(['export-handoff', 'handoff/for-carol']);
  assert.equal(byNewestVersion.code, 0, byNewestVersion.stderr);
  assert.equal((JSON.parse(byNewestVersion.stdout) as HandoffExport).record.id, H_NEW);

  const byAt = await baton(['export-handoff', 'handoff/for-carol@1']);
  assert.equal(byAt.code, 0, byAt.stderr);
  const v1 = JSON.parse(byAt.stdout) as HandoffExport;
  assert.equal(v1.record.id, H_V1);
  assert.equal(v1.record.picked_up!.by.user, 'bob');
  assert.equal(v1.content, '# Carol v1\n');

  const byVersion = await baton(['export-handoff', 'handoff/for-carol', '--version', '1']);
  sameHandoff(byVersion, v1);

  const byId = await baton(['export-handoff', H_OLD]);
  sameHandoff(byId, old);

  // From another folder, --repo points at the repository.
  const elsewhere = await baton(['export-handoff', 'handoff/for-bob', '--repo', repo], emptyRepo);
  sameHandoff(elsewhere, old);

  const unknown = await baton(['export-handoff', 'handoff/nope']);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /^baton: No handoff "handoff\/nope" in this repository's store\. It has: /);
  assert.ok(unknown.stderr.includes(`handoff/for-carol v2 (${H_NEW})`), unknown.stderr);
  assert.ok(unknown.stderr.includes(`handoff/for-bob v1 (${H_OLD})`), unknown.stderr);

  const badVersion = await baton(['export-handoff', 'handoff/for-carol', '--version', '0']);
  assert.equal(badVersion.code, 1);
  assert.equal(badVersion.stderr.trimEnd(), 'baton: --version must be a positive whole number.');

  // An empty store is a clear error too.
  const empty = await baton(['export-handoff', '--repo', emptyRepo]);
  assert.equal(empty.code, 1);
  assert.equal(empty.stdout, '');
  assert.match(empty.stderr, /No handoff in this repository's store yet/);
  const emptyNamed = await baton(['export-handoff', 'handoff/for-bob', '--repo', emptyRepo]);
  assert.equal(emptyNamed.code, 1);
  assert.match(emptyNamed.stderr, /No handoff "handoff\/for-bob" in this repository's store: it is empty\./);
});

test('CLI: --out writes a file identical to stdout and prints how to import it; --json prints the file JSON regardless', async () => {
  const plainRun = await baton(['export-handoff']);
  assert.equal(plainRun.code, 0, plainRun.stderr);
  const base = JSON.parse(plainRun.stdout) as HandoffExport;

  const out = path.join(dir, 'sent', 'for-carol.json');
  const written = await baton(['export-handoff', '--out', out]);
  assert.equal(written.code, 0, written.stderr);
  // The same file stdout prints without --out (the export time is the only field that moves).
  sameHandoff({ code: 0, stdout: await readFile(out, 'utf8'), stderr: '' }, base);
  assert.match(written.stdout, /^Exported handoff handoff\/for-carol v2 \(lh_m1a2c50_00a050\) to .*for-carol\.json \(.+baton-handoff-export v1, checksum [0-9a-f]{12}…\):$/m);
  assert.match(written.stdout, /^  state: waiting; from alice\/claude-code@a1; to codex; created 2026-12-24 12:00 UTC$/m);
  assert.match(written.stdout, /^  content: \d+ B of markdown; 0 secret\(s\) masked \(secrets as \*\*\*, home folders as ~, as in baton brief and baton report\)$/m);
  assert.match(written.stdout, /^  send the file over chat; on the other machine, in the same repository:  baton import for-carol\.json   then   baton resume handoff\/for-carol$/m);

  // --json prints the file JSON to stdout even with --out, byte for byte the file written.
  const outJson = path.join(dir, 'sent', 'for-carol-json.json');
  const asJson = await baton(['export-handoff', '--json', '--out', outJson]);
  assert.equal(asJson.code, 0, asJson.stderr);
  assert.equal(await readFile(outJson, 'utf8'), asJson.stdout);
  sameHandoff(asJson, base);
  // --json without --out is the same JSON too.
  const jsonOnly = await baton(['export-handoff', '--json']);
  sameHandoff(jsonOnly, base);
  assert.ok(jsonOnly.stdout.endsWith('}\n'));
});

test('CLI: a handoff with a secret is exported masked like the brief and the report, in the record and the content', async () => {
  const stored = await readFile(path.join(await localDir(maskRepo), `${H_SECRET}.md`), 'utf8');
  const r = await baton(['export-handoff'], maskRepo);
  assert.equal(r.code, 0, r.stderr);
  noLeaks(r.stdout);
  assert.ok(!r.stdout.includes('/Users/me'), r.stdout);
  assert.ok(!r.stdout.includes('/Users/a'), r.stdout);
  const exp = JSON.parse(r.stdout) as HandoffExport;
  assert.ok(exp.masked >= 4, `masked ${exp.masked}`);
  assert.equal(exp.record.name, 'handoff/for-bob gh_***');
  assert.equal(exp.record.message, 'token gh_*** at ~/notes.txt');
  assert.equal(exp.record.from.machine, '~/laptop');
  assert.equal(exp.content, maskSecrets(stored).text, 'masked the same way as maskSecrets (the brief masks with it)');
  assert.equal(exp.content, '# Handoff\n\nToken: ***\nSaved in ~/app/config.json\n');
  assert.deepEqual(parseHandoffExport(r.stdout), exp);

  // The --out summary is masked too.
  const out = path.join(dir, 'sent', 'secret.json');
  const written = await baton(['export-handoff', '--out', out], maskRepo);
  assert.equal(written.code, 0, written.stderr);
  noLeaks(written.stdout);
  assert.ok(!written.stdout.includes('/Users/me'));
  assert.ok(written.stdout.includes('gh_***'));
  sameHandoff({ code: 0, stdout: await readFile(out, 'utf8'), stderr: '' }, exp);
});

test('CLI: export-handoff then baton import on another repository brings the handoff back into its store', async () => {
  const out = path.join(dir, 'sent', 'carol.json');
  await baton(['export-handoff', H_NEW, '--out', out]);

  const statusBefore = git(importRepo, 'status', '--porcelain');
  const imp = await baton(['import', out, '--repo', importRepo], importRepo);
  assert.equal(imp.code, 0, imp.stderr);
  assert.match(imp.stdout, new RegExp(`Imported handoff handoff/for-carol v2 \\(${H_NEW}, from alice/claude-code@a1; 0 secret\\(s\\) masked\\):`));
  assert.match(imp.stdout, /inside \.git: never committed/);
  assert.match(imp.stdout, /baton resume handoff\/for-carol/);
  assert.equal(git(importRepo, 'status', '--porcelain'), statusBefore, 'imported into .git: nothing new in the working tree');

  const listed = await baton(['resume', '--list', '--repo', importRepo], importRepo);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`handoff/for-carol v2 id=${H_NEW} by alice/claude-code@a1 .* \\| waiting`));
  assert.deepEqual((await listLocal(importRepo)).map((h) => h.id), [H_NEW]);

  const again = await baton(['import', out, '--repo', importRepo], importRepo);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, new RegExp(`Already imported handoff handoff/for-carol v2 \\(${H_NEW}`));

  // Exporting from the receiving repository gives the same handoff and content back.
  const reexport = await baton(['export-handoff', H_NEW, '--repo', importRepo], importRepo);
  assert.equal(reexport.code, 0, reexport.stderr);
  const a = JSON.parse(await readFile(out, 'utf8')) as HandoffExport;
  const b = JSON.parse(reexport.stdout) as HandoffExport;
  assert.deepEqual(b.record, a.record);
  assert.equal(b.content, a.content);

  // A tampered export is refused, and nothing is imported.
  const tampered = path.join(dir, 'sent', 'tampered.json');
  await writeFile(tampered, JSON.stringify({ ...a, content: `${a.content}tampered` }));
  const bad = await baton(['import', tampered, '--repo', emptyRepo], emptyRepo);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /baton: Handoff export checksum does not match/);
  assert.deepEqual(await listLocal(emptyRepo), []);

  // A newer format version and a bad field are refused with clear errors.
  const newer = path.join(dir, 'sent', 'newer.json');
  await writeFile(newer, JSON.stringify({ ...a, version: 2 }));
  const badVersion = await baton(['import', newer, '--repo', emptyRepo], emptyRepo);
  assert.equal(badVersion.code, 1);
  assert.match(badVersion.stderr, /Unsupported handoff export version 2: this Baton reads version 1/);

  const badField = path.join(dir, 'sent', 'bad-field.json');
  const body = { ...plain(a), record: { ...a.record, id: 'not-an-id' } };
  await writeFile(badField, serializeHandoffExport({ ...body, checksum: handoffExportChecksum(body) }));
  const badFieldRes = await baton(['import', badField, '--repo', emptyRepo], emptyRepo);
  assert.equal(badFieldRes.code, 1);
  assert.match(badFieldRes.stderr, /baton: Invalid handoff export: record\.id must be a local handoff id/);

  // A missing file keeps the bundle error, and the bundle import is untouched.
  const missing = await baton(['import', path.join(dir, 'sent', 'nope.json'), '--repo', emptyRepo], emptyRepo);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Handoff bundle not found/);

  const noArg = await baton(['import'], importRepo);
  assert.equal(noArg.code, 1);
  assert.match(noArg.stderr, /Missing file: baton import/);
});

test('CLI: --help lists export-handoff and its flags, and import mentions handoff exports', async () => {
  const help = await baton(['--help'], repo);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  export-handoff \[name\]  one local handoff from this repository's store/m);
  assert.ok(help.stdout.includes('[--out FILE] [--md FILE] [--html FILE] [--version N] [--repo DIR] [--json]'));
  assert.ok(help.stdout.includes('--md FILE or'));
  assert.ok(help.stdout.includes('--html FILE writes it as a readable document instead'));
  assert.ok(help.stdout.includes('[--json: { format, version, created_at, masked, truncated, record, content, checksum }]'));
  assert.ok(help.stdout.includes("A handoff export (from `baton export-handoff`) is checked the same way"));
});

test('a deeply nested export value is refused with a clear error, never a stack overflow', () => {
  const deep = (n: number): string => '['.repeat(n) + '1' + ']'.repeat(n);
  const record = { v: 1, id: 'lh_a_abcdef', name: 'n', version: 1, from: { user: 'u', agent: 'a', machine: 'm' }, created_at: '2026-01-01T00:00:00.000Z', tree: 't', branch: 'b' };
  const body = { format: HANDOFF_EXPORT_FORMAT, version: HANDOFF_EXPORT_VERSION, created_at: '2026-01-01T00:00:00.000Z', masked: 0, truncated: false, record, content: '', checksum: '0'.repeat(64) };
  const text = JSON.stringify(body).replace('"from":{"user":"u","agent":"a","machine":"m"}', `"from":${deep(50_000)}`);
  assert.throws(
    () => parseHandoffExport(text),
    (err: Error) => !(err instanceof RangeError) && /^Invalid handoff export: .*nested too deeply/.test(err.message),
  );
  const fmt = `{"format":${deep(50_000)},"version":1}`;
  assert.throws(
    () => parseHandoffExport(fmt),
    (err: Error) => err.message.startsWith(`Invalid handoff export: format must be "${HANDOFF_EXPORT_FORMAT}" (got an array). This is not a Baton handoff export.`),
  );
  assert.throws(() => parseHandoffExport('{"format":"something-else"}'), /format must be "baton-handoff-export"/);
});
