import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  HANDOFF_DOC_END,
  extractHandoffExportPayload,
  handoffExportChecksum,
  importHandoffExport,
  makeHandoffExport,
  parseHandoffExport,
  readHandoffExportFile,
  serializeHandoffExport,
} from '../src/export-handoff.js';
import type { HandoffExport } from '../src/export-handoff.js';
import { renderHandoffHtml, renderHandoffMarkdown } from '../src/export-readable.js';
import { listLocal, localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { programArgs } from './entry.js';

/**
 * Round 49 resilience slice: corrupt, truncated and older-schema files, and atomic writes.
 *
 * A local handoff store (`.git/baton/handoffs/`) that lost a content file or holds a damaged
 * record; `baton import` of JSON / Markdown / HTML exports cut off at many offsets, with garbled
 * embedded JSON, wrong versions or wrong shapes; a folder or a vanished path; and the write
 * paths: a failed import or a failed export leaves the store and the old file byte-identical,
 * with no leftover temporaries.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const NOW = new Date('2026-12-28T09:00:00.000Z');
const H = 'lh_m1a2b01_00a001';
const CONTENT = '# Handoff: handoff/probe\n\nA note with `code` and a list:\n\n- one\n- two\n';

function handoff(id: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/probe',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at: '2026-12-24T10:00:00.000Z',
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/probe',
    ...extra,
  };
}

function plain(e: HandoffExport): Omit<HandoffExport, 'checksum'> {
  const { checksum: _checksum, ...rest } = e;
  return rest;
}

/** An export with its checksum recomputed after a change (as a newer Baton might write). */
function resealed(change: (base: Record<string, unknown>) => Record<string, unknown>): string {
  const exp = makeHandoffExport(handoff(H), CONTENT, { now: NOW });
  const base = change(plain(exp) as unknown as Record<string, unknown>);
  return JSON.stringify({ ...base, checksum: handoffExportChecksum(base as unknown as Omit<HandoffExport, 'checksum'>) }, null, 2);
}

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

function baton(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const noStack = (text: string): boolean => !/\n\s+at /.test(text);

/** Store files and their exact bytes (base64), or null when the store folder does not exist. */
async function storeOf(repo: string): Promise<Record<string, string> | null> {
  const d = await localDir(repo);
  let names: string[];
  try {
    names = await readdir(d);
  } catch {
    return null;
  }
  const out: Record<string, string> = {};
  for (const n of names.sort()) {
    const info = await lstat(path.join(d, n));
    out[n] = info.isDirectory() ? '<dir>' : Buffer.from(await readFile(path.join(d, n))).toString('base64');
  }
  return out;
}

async function writeHandoff(repo: string, h: LocalHandoff, content = CONTENT): Promise<void> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${h.id}.json`), JSON.stringify(h, null, 2) + '\n');
  await writeFile(path.join(dir, `${h.id}.md`), content);
}

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

let dir = '';
let home = '';
let seq = 0;

async function freshRepo(label: string): Promise<string> {
  const repo = path.join(dir, `repo-${++seq}-${label}`);
  await mkdir(repo, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  await writeFile(path.join(repo, 'README.md'), '# Base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');
  return repo;
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-resilience-r49-')));
  home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// Unit: atomic local store writes

test('importHandoffExport: a failed write leaves the store as it was, with no orphan content file and no temporary', async () => {
  const repo = await freshRepo('atomic');
  const store = await localDir(repo);
  await mkdir(store, { recursive: true });
  // An existing, unrelated handoff that must stay byte for byte.
  const oldExp = makeHandoffExport(handoff('lh_m1a2b01_00a000', { name: 'handoff/old' }), '# Old\n', { now: NOW });
  assert.equal((await importHandoffExport(repo, oldExp)).already, false);
  const exp = makeHandoffExport(handoff(H), CONTENT, { now: NOW });

  // The record's path is blocked by a folder, so the second write cannot land after the first.
  const blocker = path.join(store, `${H}.json`);
  await mkdir(blocker);
  const beforeBlocked = await storeOf(repo);
  await assert.rejects(importHandoffExport(repo, exp));
  assert.deepEqual(await storeOf(repo), beforeBlocked, 'nothing new is in the store after the failed import');
  assert.ok(!(await readdir(store)).includes(`${H}.md`), 'the content file written first is rolled back');
  assert.deepEqual((await readdir(store)).filter((n) => n.endsWith('.tmp')), [], 'no temporary is left behind');
  assert.deepEqual(await listLocal(repo), [oldExp.record], 'the other handoff is untouched');

  // An existing content file without a record: the failed import restores its old bytes.
  await writeFile(path.join(store, `${H}.md`), 'OLD content\n');
  const beforeOrphan = await storeOf(repo);
  await assert.rejects(importHandoffExport(repo, exp));
  assert.deepEqual(await storeOf(repo), beforeOrphan, 'the old content file is put back');
  assert.equal(await readFile(path.join(store, `${H}.md`), 'utf8'), 'OLD content\n');

  // A blocked content path fails before anything is written.
  await rm(blocker, { recursive: true, force: true });
  await rm(path.join(store, `${H}.md`));
  await mkdir(path.join(store, `${H}.md`));
  const beforeMdBlocked = await storeOf(repo);
  await assert.rejects(importHandoffExport(repo, exp));
  assert.deepEqual(await storeOf(repo), beforeMdBlocked);
  assert.deepEqual((await readdir(store)).filter((n) => n.endsWith('.tmp')), []);
  await rm(path.join(store, `${H}.md`), { recursive: true, force: true });

  // Once nothing blocks it, the same import lands whole and is idempotent.
  const done = await importHandoffExport(repo, exp);
  assert.equal(done.already, false);
  assert.equal(await readFile(done.contentFile, 'utf8'), CONTENT);
  assert.deepEqual(JSON.parse(await readFile(done.file, 'utf8')), exp.record);
  assert.deepEqual((await readdir(store)).filter((n) => n.endsWith('.tmp')), []);
  assert.equal((await importHandoffExport(repo, exp)).already, true);
});

// ---------------------------------------------------------------------------------------------
// CLI: damaged local handoffs

test('CLI: a local handoff whose content file is missing is named, never a raw ENOENT', async () => {
  const repo = await freshRepo('missing-md');
  const store = await localDir(repo);
  await mkdir(store, { recursive: true });
  await writeFile(path.join(store, `${H}.json`), JSON.stringify(handoff(H, { name: 'handoff/solo' }), null, 2) + '\n');
  const missing = path.join(store, `${H}.md`);
  const say = `Handoff handoff/solo v1 (${H}) has no content file in this repository's store: ${missing}`;

  const pull = await baton(['pull', 'handoff/solo'], repo);
  assert.equal(pull.code, 1);
  assert.equal(pull.stdout, '');
  assert.equal(pull.stderr, `baton: ${say}\n`);
  assert.ok(!/ENOENT/.test(pull.stderr));

  const resume = await baton(['resume', 'handoff/solo'], repo);
  assert.equal(resume.code, 1);
  assert.equal(resume.stderr, `baton: ${say}\n`);

  // export-handoff already named it; the wording is the same everywhere now.
  const exp = await baton(['export-handoff', '--md', path.join(dir, 'missing-out.md')], repo);
  assert.equal(exp.code, 1);
  assert.equal(exp.stderr, `baton: ${say}\n`);
});

test('corrupt local records are skipped: list, ls and resume keep working beside a damaged record', async () => {
  const repo = await freshRepo('corrupt');
  const store = await localDir(repo);
  await mkdir(store, { recursive: true });
  const good = handoff(H, { name: 'handoff/good', created_at: '2026-12-24T10:00:00.000Z' });
  await writeHandoff(repo, good, '# Good\n');
  // Half-written JSON, valid JSON of the wrong version, another handoff's id, a stray folder.
  await writeFile(path.join(store, 'lh_m1a2b01_00a002.json'), '{"v":1,"id":"lh_m1a2b01_00a002');
  await writeFile(path.join(store, 'lh_m1a2b01_00a003.json'), JSON.stringify({ ...handoff('lh_m1a2b01_00a003'), v: 2 }));
  await writeFile(path.join(store, 'lh_m1a2b01_00a004.json'), JSON.stringify(handoff('lh_m1a2b01_00a099')));
  await mkdir(path.join(store, 'lh_m1a2b01_00a005.json'));
  await writeFile(path.join(store, 'notes.md'), '# Not a handoff\n');
  await writeFile(path.join(store, `${H}.json.0a1b2c3d.tmp`), '{"half');

  assert.deepEqual(await listLocal(repo), [good]);
  const ls = await baton(['ls'], repo);
  assert.equal(ls.code, 0);
  assert.ok(ls.stdout.includes('handoff/good'), ls.stdout);
  assert.ok(!ls.stdout.includes('handoff/probe'), ls.stdout);
  const list = await baton(['resume', '--list'], repo);
  assert.equal(list.code, 0);
  assert.equal(list.stdout.trim().split('\n').length, 1);
  assert.ok(list.stdout.includes('handoff/good'), list.stdout);
  const pull = await baton(['pull', 'handoff/good'], repo);
  assert.equal(pull.code, 0);
  assert.ok(pull.stdout.includes('# Good'));
  // A new handoff saved beside the junk still lands as version 2 of the good name.
  const again = await baton(['handoff', '-m', 'second', '--name', 'handoff/good'], repo);
  assert.equal(again.code, 0, again.stderr);
  assert.equal((await listLocal(repo)).filter((h) => h.name === 'handoff/good').length, 2);
});

// ---------------------------------------------------------------------------------------------
// CLI: import of unreadable paths and vanished files

test('CLI: baton import of a folder or a vanished path says not found in plain words, never raw EISDIR/ENOENT', async () => {
  const repo = await freshRepo('paths');
  const empty = await freshRepo('paths-empty');
  const folder = path.join(dir, 'a-folder');
  await mkdir(folder, { recursive: true });

  const isDir = await baton(['import', folder], repo);
  assert.equal(isDir.code, 1);
  assert.equal(isDir.stdout, '');
  assert.match(isDir.stderr, /^baton: Handoff (bundle|export) not found: /);
  assert.ok(!/EISDIR|ENOENT/.test(isDir.stderr), isDir.stderr);

  const mdFolder = path.join(dir, 'folder.md');
  await mkdir(mdFolder, { recursive: true });
  const mdIsDir = await baton(['import', mdFolder], repo);
  assert.equal(mdIsDir.code, 1);
  assert.match(mdIsDir.stderr, /^baton: Handoff export not found: /);
  assert.ok(!/EISDIR|ENOENT/.test(mdIsDir.stderr), mdIsDir.stderr);

  const missing = path.join(dir, 'nope.json');
  const gone = await baton(['import', missing], repo);
  assert.equal(gone.code, 1);
  assert.equal(gone.stderr, `baton: Handoff bundle not found: ${missing}\n`);

  if (process.platform !== 'win32') {
    // A file that was there when the path was named and has gone by the time it is read.
    const link = path.join(dir, 'vanished.md');
    await symlink(path.join(dir, 'gone-target.md'), link);
    const dangling = await baton(['import', link], repo);
    assert.equal(dangling.code, 1);
    assert.equal(dangling.stderr, `baton: Handoff export not found: ${link}\n`);
    const danglingJson = path.join(dir, 'vanished.json');
    await symlink(path.join(dir, 'gone-target.json'), danglingJson);
    const dangling2 = await baton(['import', danglingJson], repo);
    assert.equal(dangling2.code, 1);
    assert.equal(dangling2.stderr, `baton: Handoff bundle not found: ${danglingJson}\n`);
  }

  if (process.platform !== 'win32' && !isRoot) {
    // An unreadable document or bundle: named with what could not be read, never a raw errno.
    const exp = makeHandoffExport(handoff(H), CONTENT, { now: NOW });
    const lockedMd = path.join(dir, 'locked.md');
    await writeFile(lockedMd, renderHandoffMarkdown(exp));
    const lockedJson = path.join(dir, 'locked.json');
    await writeFile(lockedJson, serializeHandoffExport(exp));
    await chmod(lockedMd, 0o000);
    await chmod(lockedJson, 0o000);
    try {
      const md = await baton(['import', lockedMd], repo);
      assert.equal(md.code, 1);
      assert.ok(md.stderr.startsWith(`baton: Could not read handoff export ${lockedMd}: `), md.stderr);
      assert.ok(noStack(md.stderr));
      const js = await baton(['import', lockedJson], repo);
      assert.equal(js.code, 1);
      assert.ok(js.stderr.startsWith(`baton: Could not read handoff bundle ${lockedJson}: `), js.stderr);
      assert.ok(noStack(js.stderr));
    } finally {
      await chmod(lockedMd, 0o600);
      await chmod(lockedJson, 0o600);
    }
  }
  assert.equal(await storeOf(empty), null);
});

// ---------------------------------------------------------------------------------------------
// CLI: truncated, garbled and wrong-version handoff exports

test('CLI: baton import refuses every sampled truncation of JSON, Markdown and HTML exports cleanly and imports nothing', async () => {
  const exp = makeHandoffExport(handoff(H, { to: 'codex', message: 'for the parser' }), CONTENT, { now: NOW });
  const docs: [string, string][] = [
    ['.json', serializeHandoffExport(exp)],
    ['.md', renderHandoffMarkdown(exp)],
    ['.html', renderHandoffHtml(exp)],
  ];
  for (const [ext, text] of docs) {
    const repo = await freshRepo(`cut-${ext.slice(1)}`);
    const end = text.trimEnd().length;
    // Where the export itself ends. A readable document's payload sits between the marker lines;
    // anything the renderer wrote after the end marker (the HTML page's closing tags) is not part
    // of the export, so cutting there still leaves a complete document that imports.
    const complete = ext === '.json' ? end : text.indexOf(HANDOFF_DOC_END) + HANDOFF_DOC_END.length;
    const offsets = [...new Set([0, 1, 3, 10, 25, 36, 40, 70, 120, Math.floor(end * 0.25), Math.floor(end * 0.5), Math.floor(end * 0.75), end - 200, end - 80, end - 30, end - 10, end - 3, end - 2, end - 1, complete - 1, complete, complete + 5, end])]
      .filter((o) => o >= 0 && o <= end)
      .sort((a, b) => a - b);
    const file = path.join(dir, `cut-${ext.slice(1)}${ext}`);
    let imported = 0;
    for (const o of offsets) {
      await writeFile(file, text.slice(0, o));
      const r = await baton(['import', file], repo);
      const where = `${ext} cut at ${o} of ${end}`;
      if (o >= complete) {
        // The export itself is whole (JSON without its trailing newline, or a readable document
        // cut in its closing tags): it imports and is the same handoff.
        assert.equal(r.code, 0, `${where}: the export itself is complete: ${r.stderr}`);
        imported++;
        continue;
      }
      assert.equal(r.code, 1, `${where}: should be refused`);
      assert.equal(r.stdout, '', `${where}: says nothing on stdout`);
      assert.ok(noStack(r.stderr), `${where}: no stack trace:\n${r.stderr}`);
      // A readable document is always parsed as a handoff export (by its extension too), never
      // reported as a malformed bundle; JSON is either an export or a bundle depending on what
      // survived.
      assert.match(
        r.stderr,
        ext === '.json' ? /^baton: (Not a handoff (export|bundle): |Handoff export is too large)/ : /^baton: Not a handoff export: /,
        `${where}: ${r.stderr.slice(0, 160)}`,
      );
      // Refused offsets are all before the complete export (the list is sorted), so nothing has
      // been imported yet.
      assert.equal(await storeOf(repo), null, `${where}: nothing is imported`);
    }
    assert.ok(imported >= 1, `${ext}: a cut after the export itself still imports`);
    {
      assert.deepEqual(await listLocal(repo), [exp.record], `${ext}: the recovered document is the same handoff`);
      assert.equal(await readFile(path.join(await localDir(repo), `${H}.md`), 'utf8'), CONTENT);
    }
  }
});

test('CLI: garbled embedded JSON, tampered payloads, wrong versions and wrong shapes are refused; the store still imports a good file', async () => {
  const exp = makeHandoffExport(handoff(H, { to: 'codex', message: 'for the parser' }), CONTENT, { now: NOW });
  const json = serializeHandoffExport(exp);
  const md = renderHandoffMarkdown(exp);
  const html = renderHandoffHtml(exp);
  const payload = extractHandoffExportPayload(md)!;
  const htmlPayload = extractHandoffExportPayload(html)!;

  const cases: [string, string, RegExp][] = [
    ['md garbled', md.replace('"content":', '"content":,'), /^baton: Not a handoff export: the embedded handoff export block is not valid JSON \(the document was changed or cut off\)\.\n$/],
    ['html garbled', html.replace('"content":', '"content":,'), /^baton: Not a handoff export: the embedded handoff export block is not valid JSON/],
    ['md end marker broken', md.replace(HANDOFF_DOC_END, '<!-- baton-handoff-export:end->'), /^baton: Not a handoff export: the embedded handoff export block is not complete/],
    ['md payload tampered', md.replace(payload, payload.replace('A note with', 'A different note with')), /^baton: Handoff export checksum does not match:/],
    ['html payload tampered', html.replace(htmlPayload, htmlPayload.replace('A note with', 'A different note with')), /^baton: Handoff export checksum does not match:/],
    ['json partial last line', json.trimEnd().slice(0, -1) + '\n', /^baton: Not a handoff export: /],
    ['json empty object', '{}', /^baton: Invalid handoff bundle: format must be "baton-handoff-bundle"/],
    ['json wrong format', JSON.stringify({ ...exp, format: 'baton-something-else' }), /^baton: /],
    ['json export version 0', resealed((b) => ({ ...b, version: 0 })), /^baton: Unsupported handoff export version 0: this Baton reads version 1\.\n$/],
    ['json export version 2', resealed((b) => ({ ...b, version: 2 })), /^baton: Unsupported handoff export version 2: this Baton reads version 1 \(the export was made by a newer Baton\)\.\n$/],
    ['md export version 2', md.replace(payload, resealed((b) => ({ ...b, version: 2 }))), /^baton: Unsupported handoff export version 2/],
    ['json record version 2', resealed((b) => ({ ...b, record: { ...(b.record as Record<string, unknown>), v: 2 } })), /^baton: Invalid handoff export: record\.v must be 1\.\n$/],
    ['json record missing branch', resealed((b) => ({ ...b, record: { ...(b.record as Record<string, unknown>), branch: undefined } })), /^baton: Invalid handoff export: record\.branch must be a string\.\n$/],
    ['json record bad id', resealed((b) => ({ ...b, record: { ...(b.record as Record<string, unknown>), id: '../escape' } })), /^baton: Invalid handoff export: record\.id must be a local handoff id/],
  ];
  const repo = await freshRepo('refused');
  for (const [label, text, pattern] of cases) {
    const file = path.join(dir, `refused-${label.replace(/[^a-z0-9]+/gi, '-')}`);
    await writeFile(file, text);
    const r = await baton(['import', file], repo);
    assert.equal(r.code, 1, `${label}: refused`);
    assert.equal(r.stdout, '', `${label}: nothing on stdout`);
    assert.match(r.stderr, pattern, `${label}: ${r.stderr}`);
    assert.ok(noStack(r.stderr), `${label}: no stack`);
    assert.equal(await storeOf(repo), null, `${label}: nothing imported`);
  }
  // The store is still healthy: the genuine document imports into the same repository.
  const good = path.join(dir, 'good.md');
  await writeFile(good, md);
  const ok = await baton(['import', good], repo);
  assert.equal(ok.code, 0, ok.stderr);
  assert.deepEqual(await listLocal(repo), [exp.record]);
  assert.equal(await readFile(path.join(await localDir(repo), `${H}.md`), 'utf8'), CONTENT);
});

test('CLI: line-ending and wrapper differences still import; a failed import leaves an existing store byte-identical', async () => {
  const exp = makeHandoffExport(handoff(H, { to: 'codex', message: 'for the parser' }), CONTENT, { now: NOW });
  const md = renderHandoffMarkdown(exp);
  const html = renderHandoffHtml(exp);
  const variants: [string, string][] = [
    ['crlf.md', md.replace(/\n/g, '\r\n')],
    ['bom.md', `\uFEFF${md}`],
    ['bom.html', `\uFEFF${html}`],
    ['prose-after.md', `${md}\n\nA note someone typed after the block.\n`],
    ['prose-after.html', `${html}\n<!-- saved by hand -->\n`],
  ];
  for (const [name, text] of variants) {
    const repo = await freshRepo(`variant-${name}`);
    const file = path.join(dir, `variant-${name}`);
    await writeFile(file, text);
    const r = await baton(['import', file], repo);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.deepEqual(await listLocal(repo), [exp.record], name);
    assert.equal(await readFile(path.join(await localDir(repo), `${H}.md`), 'utf8'), CONTENT, name);
  }

  // A failed import in a repository that already holds this handoff and another one: byte for byte
  // the same store afterwards, and the handoff still exports as before.
  const repo = await freshRepo('byte-identical');
  const file = path.join(dir, 'variant-md');
  await writeFile(file, md);
  assert.equal((await baton(['import', file], repo)).code, 0);
  const other = makeHandoffExport(handoff('lh_m1a2b01_00a000', { name: 'handoff/other' }), '# Other\n', { now: NOW });
  assert.equal((await importHandoffExport(repo, other)).already, false);
  const before = await storeOf(repo);
  const tampered = path.join(dir, 'tampered.md');
  await writeFile(tampered, md.replace('"content":', '"content":,'));
  const cut = path.join(dir, 'cut.md');
  await writeFile(cut, md.slice(0, md.indexOf(HANDOFF_DOC_END)));
  for (const f of [tampered, cut]) {
    const r = await baton(['import', f], repo);
    assert.equal(r.code, 1);
    assert.deepEqual(await storeOf(repo), before, `${path.basename(f)}: the store is untouched`);
  }
  const exported = await baton(['export-handoff', H, '--md', path.join(dir, 'after.md')], repo);
  assert.equal(exported.code, 0, exported.stderr);
  const after = parseHandoffExport(await readFile(path.join(dir, 'after.md'), 'utf8'));
  assert.deepEqual(after.record, exp.record, 'the handoff still exports as before');
  assert.equal(after.content, exp.content);
});

// ---------------------------------------------------------------------------------------------
// CLI: export writes are atomic and name refused targets in plain words

test('CLI: export-handoff replaces an existing file atomically, refuses a folder, and a failed write keeps the old file with no temporary', async () => {
  const repo = await freshRepo('export-atomic');
  await writeHandoff(repo, handoff(H, { name: 'handoff/probe' }), CONTENT);
  const outDir = path.join(dir, 'out-files');
  await mkdir(outDir, { recursive: true });
  const out = path.join(outDir, 'handoff.json');

  const first = await baton(['export-handoff', '--out', out], repo);
  assert.equal(first.code, 0, first.stderr);
  const firstExp = parseHandoffExport(await readFile(out, 'utf8'));

  // Writing over an existing file replaces it whole (a new file, not a rewrite in place), with no
  // temporary left beside it.
  const firstIno = (await stat(out)).ino;
  const second = await baton(['export-handoff', '--out', out], repo);
  assert.equal(second.code, 0, second.stderr);
  const secondExp = parseHandoffExport(await readFile(out, 'utf8'));
  assert.deepEqual(secondExp.record, firstExp.record);
  assert.equal(secondExp.content, firstExp.content);
  if (process.platform !== 'win32') assert.notEqual((await stat(out)).ino, firstIno, 'the file was replaced by a rename, not rewritten in place');
  assert.deepEqual((await readdir(outDir)).filter((n) => n.endsWith('.tmp')), []);

  // A folder as the target, or a folder where the file's parent should be: plain words, no temp.
  const folder = path.join(outDir, 'a-folder');
  await mkdir(folder, { recursive: true });
  const toFolder = await baton(['export-handoff', '--html', folder], repo);
  assert.equal(toFolder.code, 1);
  assert.equal(toFolder.stderr, `baton: Cannot write the HTML handoff document to ${folder}: it is a folder.\n`);
  const parentFile = path.join(outDir, 'plain.txt');
  await writeFile(parentFile, 'x\n');
  const underFile = await baton(['export-handoff', '--md', path.join(parentFile, 'note.md')], repo);
  assert.equal(underFile.code, 1);
  assert.match(underFile.stderr, /^baton: Cannot write the Markdown handoff document to /);
  assert.ok(!/EEXIST|ENOTDIR|EISDIR/.test(underFile.stderr), underFile.stderr);
  assert.deepEqual((await readdir(outDir)).filter((n) => n.endsWith('.tmp')), []);

  // A folder that refuses new files: the old file stays exactly as it was and no temporary lands.
  if (process.platform !== 'win32' && !isRoot) {
    const lockedDir = path.join(outDir, 'locked');
    await mkdir(lockedDir, { recursive: true });
    const locked = path.join(lockedDir, 'handoff.json');
    await writeFile(locked, 'OLD export\n', { mode: 0o600 });
    await chmod(lockedDir, 0o500);
    try {
      const failed = await baton(['export-handoff', '--out', locked], repo);
      assert.equal(failed.code, 1);
      assert.equal(failed.stderr, `baton: Cannot write the handoff export to ${locked}: permission denied.\n`);
      assert.equal(await readFile(locked, 'utf8'), 'OLD export\n', 'the old file is untouched');
      assert.deepEqual((await readdir(lockedDir)).filter((n) => n.endsWith('.tmp')), []);
    } finally {
      await chmod(lockedDir, 0o700);
    }
  }
});

test('readHandoffExportFile: an unreadable file is named, never a raw errno', async () => {
  if (process.platform === 'win32' || isRoot) return;
  const exp = makeHandoffExport(handoff(H), CONTENT, { now: NOW });
  const file = path.join(dir, 'unit-locked.md');
  await writeFile(file, renderHandoffMarkdown(exp));
  await chmod(file, 0o000);
  try {
    await assert.rejects(readHandoffExportFile(file), new RegExp(`^Error: Could not read handoff export ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `));
  } finally {
    await chmod(file, 0o600);
  }
});
