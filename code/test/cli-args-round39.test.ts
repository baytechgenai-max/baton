import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { GLOBAL_OPTIONS, commandFlagError } from '../src/args.js';
import { makeBundle, parseBundle, serializeBundle } from '../src/bundle.js';
import { HubClient } from '../src/client.js';
import { parseSession } from '../src/session.js';
import { claudeSession, codexCliSession } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * Round-40 CLI argument hardening for the round-39 commands: `space-stats`, `tag` / `untag` /
 * `tags`, `bundles --tag`, `activity`, `archive export` / `archive import` and `pin` / `unpin`,
 * driven as a hostile user: an option that belongs to another command (`--tag` on `activity`,
 * `--repo` on `pin`, `--version N` where it means nothing) is refused instead of silently
 * ignored; extra positional arguments are refused; a directory given where a bundle or archive
 * file is expected says so instead of "not found"; `archive export --out` refuses a folder or a
 * file's path as its parent in plain words (not raw EISDIR / EEXIST); a truncated archive says it
 * may be truncated; `pin` names a missing bundle file and a non-file, and `unpin` names itself;
 * and --json and text agree.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

let dir = '';
let home = '';
let repo = '';
let hub: RunningHub;
let hubUrl = '';
let cfgA = '';
let cfgB = '';
let cfgC = '';
let tokenA = '';
let tokenB = '';
let tokenC = '';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** The child's environment: no BATON_* inherited from the shell, a scratch HOME, no agent marks. */
function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE')) continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    BATON_CONFIG: path.join(dir, 'none.json'),
    ...extra,
  };
}

function baton(args: string[], extra: Record<string, string> = {}, cwd = repo): Promise<Result> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { cwd, env: cleanEnv(extra) }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

const looksLikeCrash = (text: string): boolean => /node:internal|TypeError|ERR_PARSE_ARGS|EISDIR|EEXIST|ENOTDIR|\n\s+at /.test(text);

function assertRefused(res: Result, message: string, label: string): void {
  assert.equal(res.code, 1, `${label}: exit code\n${res.stderr}`);
  assert.equal(res.stdout, '', `${label}: stdout`);
  assert.equal(res.stderr, `baton: ${message}\n`, label);
  assert.ok(!looksLikeCrash(res.stderr), `${label}: a raw Node error leaked:\n${res.stderr}`);
}

const usage = (message: string): string => `${message}. Run \`baton --help\` for usage.`;

const ROOT = '/Users/me/app';
const claudeBundle = (now: string) => makeBundle(parseSession('claude-code', claudeSession(ROOT, '7a1b2c3d-0000-4000-8000-00000000abcd')), { cwd: ROOT, now: new Date(now) });
const codexBundle = (now: string) => makeBundle(parseSession('codex', codexCliSession(ROOT, '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001')), { cwd: ROOT, now: new Date(now) });

async function writeConfig(file: string, hubUrlNow: string, token: string, user: string, machine: string): Promise<void> {
  await writeFile(file, JSON.stringify({ hub: hubUrlNow, token, user, agent: 'cli', machine }, null, 2) + '\n');
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-cli-args-r39-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  for (const d of [home, repo]) await mkdir(d, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { cwd: dir, env: cleanEnv(), stdio: 'ignore' });
  await writeFile(path.join(repo, 'readme.md'), '# app\n');
  execFileSync('git', ['add', '.'], { cwd: repo, env: cleanEnv(), stdio: 'ignore' });
  execFileSync('git', ['commit', '--quiet', '-m', 'init'], { cwd: repo, env: cleanEnv(), stdio: 'ignore' });

  // Bundles for the tag / bundles commands.
  await writeFile(path.join(repo, 'one.baton.json'), serializeBundle(claudeBundle('2026-12-23T01:02:03.000Z')));
  await writeFile(path.join(repo, 'two.baton.json'), serializeBundle(codexBundle('2026-12-24T01:02:03.000Z')));

  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  hubUrl = hub.url;
  const madeA = await HubClient.createSpace(hubUrl, 'team space');
  const madeB = await HubClient.createSpace(hubUrl, 'target space');
  const madeC = await HubClient.createSpace(hubUrl, 'drift space');
  tokenA = madeA.token;
  tokenB = madeB.token;
  tokenC = madeC.token;
  cfgA = path.join(dir, 'alice.json');
  cfgB = path.join(dir, 'bob.json');
  cfgC = path.join(dir, 'carol.json');
  await writeConfig(cfgA, hubUrl, tokenA, 'alice', 'a1');
  await writeConfig(cfgB, hubUrl, tokenB, 'bob', 'b1');
  await writeConfig(cfgC, hubUrl, tokenC, 'carol', 'c1');

  // Space A: two versions of one document; space C starts with what will be archive v2 as its v1.
  const a = new HubClient({ hub: hubUrl, token: tokenA, user: 'alice', agent: 'cli', machine: 'a1' });
  await a.publish({ name: 'docs/doc.md', content: '# doc v1\n', tags: ['plan', 'pr:142'] });
  await a.publish({ name: 'docs/doc.md', content: '# doc v2\n', tags: ['plan', 'wip'], message: 'v2' });
  const c = new HubClient({ hub: hubUrl, token: tokenC, user: 'carol', agent: 'cli', machine: 'c1' });
  await c.publish({ name: 'docs/doc.md', content: '# doc v2\n', tags: ['plan', 'wip'], message: 'v2' });
});

after(async () => {
  await hub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// Unit: the option table behind the refusals

test('commandFlagError: each round-39 command takes only its own options plus the global ones', () => {
  assert.deepEqual([...GLOBAL_OPTIONS], ['hub', 'token', 'user', 'agent', 'machine', 'pin', 'json']);
  // Allowed: the command's own options and the global ones.
  assert.equal(commandFlagError('activity', ['limit', 'json', 'hub', 'token']), undefined);
  assert.equal(commandFlagError('space-stats', ['space', 'local', 'repo', 'json']), undefined);
  assert.equal(commandFlagError('bundles', ['tag', 'repo']), undefined);
  assert.equal(commandFlagError('tag', ['repo']), undefined);
  assert.equal(commandFlagError('archive export', ['out']), undefined);
  assert.equal(commandFlagError('archive import', []), undefined);
  assert.equal(commandFlagError('pin', ['repo', 'space']), undefined);
  // Refused: another command's option, with its short alias when it has one.
  assert.equal(
    commandFlagError('activity', ['tag']),
    'Option \'-t, --tag\' does not go with `baton activity`. Run `baton --help` for usage.',
  );
  assert.equal(
    commandFlagError('space-stats', ['out']),
    'Option \'-o, --out\' does not go with `baton space-stats`. Run `baton --help` for usage.',
  );
  assert.match(commandFlagError('bundles', ['local'])!, /^Option '--local' does not go with `baton bundles`\./);
  assert.match(commandFlagError('archive import', ['out'])!, /^Option '-o, --out' does not go with `baton archive import`\./);
  assert.match(commandFlagError('pin', ['local'])!, /^Option '--local' does not go with `baton pin`\./);
  // Every option with a short alias is named by both spellings (`-n, --name`, `-m, --message`, ...).
  assert.equal(commandFlagError('pin', ['name']), "Option '-n, --name' does not go with `baton pin`. Run `baton --help` for usage.");
  assert.match(commandFlagError('activity', ['message'])!, /^Option '-m, --message' does not go with `baton activity`\./);
  assert.match(commandFlagError('bundles', ['force'])!, /^Option '-f, --force' does not go with `baton bundles`\./);
  assert.match(commandFlagError('tags', ['yes'])!, /^Option '-y, --yes' does not go with `baton tags`\./);
  // Hints for a flag that has a natural correction.
  assert.match(commandFlagError('tag', ['tag'])!, /give the tags as arguments: baton tag <bundle> <tag> \[<tag>\.\.\.\]/);
  assert.match(commandFlagError('untag', ['tag'])!, /give the tags to remove as arguments: baton untag <bundle> <tag> \[<tag>\.\.\.\]/);
  assert.match(commandFlagError('tags', ['tag'])!, /`baton bundles --tag TAG` filters the bundle list/);
  assert.match(commandFlagError('activity', ['version'])!, /`--version N` is only for pull, resume, send and export-handoff/);
  // Commands outside the table are not restricted by this helper (their parsing is unchanged).
  assert.equal(commandFlagError('ls', ['tag', 'limit']), undefined);
  assert.equal(commandFlagError('frobnicate', ['tag']), undefined);
});

// ---------------------------------------------------------------------------------------------
// CLI: options that belong to another command, unknown options, missing values

test('an option meant for another command is refused, one line, exit 1, nothing on stdout', async () => {
  const cases: [string[], string][] = [
    [['activity', '--tag', 'plan'], usage("Option '-t, --tag' does not go with `baton activity`")],
    [['activity', '--local'], usage("Option '--local' does not go with `baton activity`")],
    [['activity', '--repo', '.'], usage("Option '--repo' does not go with `baton activity`")],
    [['activity', '--space', 'local'], usage("Option '--space' does not go with `baton activity`")],
    [['activity', '--out', 'x'], usage("Option '-o, --out' does not go with `baton activity`")],
    [
      ['activity', '--version', '2'],
      usage("Option '--version' does not go with `baton activity`; `--version N` is only for pull, resume, send and export-handoff (write `baton --version` alone to print the version)"),
    ],
    [['space-stats', '--tag', 'plan'], usage("Option '-t, --tag' does not go with `baton space-stats`")],
    [['space-stats', '--out', 'x'], usage("Option '-o, --out' does not go with `baton space-stats`")],
    [['space-stats', '--limit', '2'], usage("Option '--limit' does not go with `baton space-stats`")],
    [['bundles', '--space', 'local'], usage("Option '--space' does not go with `baton bundles`")],
    [['bundles', '--local'], usage("Option '--local' does not go with `baton bundles`")],
    [['bundles', '--limit', '2'], usage("Option '--limit' does not go with `baton bundles`")],
    [
      ['tag', 'one.baton.json', '--tag', 'plan'],
      usage("Option '-t, --tag' does not go with `baton tag`; give the tags as arguments: baton tag <bundle> <tag> [<tag>...]"),
    ],
    [
      ['untag', 'one.baton.json', '--tag', 'plan'],
      usage("Option '-t, --tag' does not go with `baton untag`; give the tags to remove as arguments: baton untag <bundle> <tag> [<tag>...]"),
    ],
    [
      ['tags', '--tag', 'plan'],
      usage("Option '-t, --tag' does not go with `baton tags`; to add or remove a tag on a bundle use `baton tag` / `baton untag`; `baton bundles --tag TAG` filters the bundle list"),
    ],
    [['tags', '--limit', '2'], usage("Option '--limit' does not go with `baton tags`")],
    [['archive', 'export', '--tag', 'plan'], usage("Option '-t, --tag' does not go with `baton archive export`")],
    [['archive', 'export', '--space', 'local'], usage("Option '--space' does not go with `baton archive export`")],
    [['archive', 'export', '--limit', '2'], usage("Option '--limit' does not go with `baton archive export`")],
    [['archive', 'import', 'one.baton.json', '--out', 'x'], usage("Option '-o, --out' does not go with `baton archive import`")],
    [['archive', 'import', 'one.baton.json', '--repo', '.'], usage("Option '--repo' does not go with `baton archive import`")],
    [['pin', '--tag', 'plan', 'notes'], usage("Option '-t, --tag' does not go with `baton pin`")],
    [['pin', '--limit', '2', 'notes'], usage("Option '--limit' does not go with `baton pin`")],
    [['pin', '--local', 'notes'], usage("Option '--local' does not go with `baton pin`")],
    [['unpin', '--out', 'x', 'notes'], usage("Option '-o, --out' does not go with `baton unpin`")],
    [['unpin', '--local', 'notes'], usage("Option '--local' does not go with `baton unpin`")],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => assertRefused(res, cases[i]![1], cases[i]![0].join(' ')));
  // None of them touched the bundle it named.
  const bundle = parseBundle(await readFile(path.join(repo, 'one.baton.json'), 'utf8'));
  assert.equal(bundle.tags, undefined, 'a refused `baton tag --tag` wrote nothing');
});

test('unknown options and missing option values are still refused the round-39 way', async () => {
  const cases: [string[], string][] = [
    [['activity', '--bogus'], usage("Unknown option '--bogus'")],
    [['space-stats', '--bogus'], usage("Unknown option '--bogus'")],
    [['bundles', '--bogus'], usage("Unknown option '--bogus'")],
    [['tags', '--bogus'], usage("Unknown option '--bogus'")],
    [['tag', 'one.baton.json', 'plan', '--bogus'], usage("Unknown option '--bogus'")],
    [['untag', 'one.baton.json', 'plan', '--bogus'], usage("Unknown option '--bogus'")],
    [['archive', 'export', '--bogus'], usage("Unknown option '--bogus'")],
    [['archive', 'import', 'one.baton.json', '--bogus'], usage("Unknown option '--bogus'")],
    [['pin', '--bogus', 'notes'], usage("Unknown option '--bogus'")],
    [['unpin', '--bogus', 'notes'], usage("Unknown option '--bogus'")],
    [['bundles', '--tag'], usage("Option '-t, --tag' needs a value")],
    [['activity', '--limit'], usage("Option '--limit' needs a value")],
    [['space-stats', '--space'], usage("Option '--space' needs a value")],
    [['archive', 'export', '--out'], usage("Option '-o, --out' needs a value")],
    [['pin', '--space'], usage("Option '--space' needs a value")],
    [['tag', 'one.baton.json', '--repo'], usage("Option '--repo' needs a value")],
    [['bundles', '--json=true'], usage("Option '--json' does not take a value")],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => assertRefused(res, cases[i]![1], cases[i]![0].join(' ')));
});

test('extra positional arguments are refused before the command reads a hub or a file', async () => {
  const cases: [string[], string][] = [
    [['activity', 'extra'], usage('baton activity takes no arguments (got "extra")')],
    [['activity', '--limit', '2', 'extra'], usage('baton activity takes no arguments (got "extra")')],
    [['space-stats', 'extra'], usage('baton space-stats takes no arguments (got "extra")')],
    [['space-stats', 'a', 'b'], usage('baton space-stats takes no arguments (got "a", "b")')],
    [['bundles', 'extra'], usage('baton bundles takes no arguments (got "extra")')],
    [['bundles', '--tag', 'plan', 'extra'], usage('baton bundles takes no arguments (got "extra")')],
    [['bundles', '--', '--tag'], usage('baton bundles takes no arguments (got "--tag")')],
    [
      ['archive', 'export', 'extra'],
      usage('baton archive export takes no arguments (got "extra"); use --out FILE to choose where the archive is written'),
    ],
    [
      ['archive', 'export', '--', '--out'],
      usage('baton archive export takes no arguments (got "--out"); use --out FILE to choose where the archive is written'),
    ],
    [
      ['archive', 'import', 'a.json', 'b.json'],
      usage('baton archive import takes one archive file (got 2: "a.json", "b.json")'),
    ],
    [
      ['archive', 'import', '/tmp/a.json', 'b.json', 'c.json'],
      usage('baton archive import takes one archive file (got 3: "/tmp/a.json", "b.json", "c.json")'),
    ],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => assertRefused(res, cases[i]![1], cases[i]![0].join(' ')));
});

// ---------------------------------------------------------------------------------------------
// CLI: tags (empty, duplicate, unicode), `tags` on a folder, 20-tag cap

test('empty, duplicate and odd tags: refused in plain words or normalised, and bundles --tag matches', async () => {
  // Empty and whitespace-only tags, unicode, punctuation, a space inside, and 41 characters.
  const refusals: Promise<{ res: Result; expected: string; label: string }>[] = [];
  for (const bad of ['', '  ', '日本', 'plan wip', 'plan\nwip', 'plan\twip', 'plan/wip', 'bad!', 'a'.repeat(41)]) {
    const shown = bad.trim() === '' ? '' : bad.replace(/\s+/g, ' ').trim();
    const expected = `"${shown}" is not a valid tag. Tags are 1-40 chars of a-z, 0-9 and ._:- (e.g. "plan", "pr:142").`;
    for (const args of [['tag', 'one.baton.json', bad], ['bundles', '--tag', bad]]) {
      refusals.push(baton(args).then((res) => ({ res, expected, label: args.map((a) => JSON.stringify(a)).join(' ') })));
    }
  }
  for (const { res, expected, label } of await Promise.all(refusals)) assertRefused(res, expected, label);
  // The bundle was not touched by any refused tag.
  assert.equal(parseBundle(await readFile(path.join(repo, 'one.baton.json'), 'utf8')).tags, undefined);

  // Uppercase, surrounding spaces and duplicates collapse to one tag.
  const tagged = await baton(['tag', 'one.baton.json', ' Plan ', 'PLAN', 'Wip']);
  assert.equal(tagged.code, 0, tagged.stderr);
  assert.equal(tagged.stdout, 'Tagged one.baton.json: plan, wip\n');
  const j = await baton(['tag', 'one.baton.json', 'plan', '--json']);
  assert.equal(j.code, 0, j.stderr);
  assert.deepEqual(JSON.parse(j.stdout), { file: 'one.baton.json', tags: ['plan', 'wip'], added: [] });
  const again = await baton(['tag', 'one.baton.json', 'plan']);
  assert.equal(again.stdout, 'Already tagged one.baton.json: plan, wip\n');

  // bundles --tag normalises and dedupes: PLAN + plan matches the same one bundle.
  const filtered = await baton(['bundles', '--tag', 'PLAN ', '--tag', 'plan', '--json']);
  assert.equal(filtered.code, 0, filtered.stderr);
  assert.deepEqual((JSON.parse(filtered.stdout) as { file: string }[]).map((b) => b.file), ['one.baton.json']);
  const text = await baton(['bundles', '--tag', 'plan', '--tag', 'wip']);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /^Summary: 1 bundle, 1 ok, 0 broken \(tagged plan, wip\)\.$/m);
  const none = await baton(['bundles', '--tag', 'plan', '--tag', 'nope']);
  assert.equal(none.code, 0, none.stderr);
  assert.equal(none.stdout, 'No handoff bundles tagged plan, nope (2 bundles in this folder).\n');

  // --json and text of `tags` tell the same story.
  const tagsText = await baton(['tags']);
  const tagsJson = await baton(['tags', '--json']);
  assert.equal(tagsText.code, 0, tagsText.stderr);
  assert.equal(tagsJson.code, 0, tagsJson.stderr);
  const report = JSON.parse(tagsJson.stdout) as { tags: { tag: string; count: number }[]; total: number; bundles: number; tagged: number };
  assert.equal(report.total, 2);
  assert.equal(report.bundles, 2);
  assert.equal(report.tagged, 1);
  for (const t of report.tags) assert.ok(tagsText.stdout.includes(`${t.tag} (${t.count}): one.baton.json`), tagsText.stdout);
  assert.match(tagsText.stdout, /^Summary: 2 tags across 1 of 2 bundles\.$/m);

  // A folder where a bundle file belongs says so (not "not found"), for tag, untag and tags.
  for (const args of [
    ['tags', repo],
    ['tag', repo, 'plan'],
    ['untag', repo, 'plan'],
  ]) {
    const res = await baton(args);
    assertRefused(res, `Handoff bundle is not a file: ${repo}`, args.join(' '));
  }
  const missing = await baton(['tags', 'nope.baton.json']);
  assertRefused(missing, `Handoff bundle not found: ${path.join(repo, 'nope.baton.json')}`, 'tags missing bundle');

  // 20 tags is the cap; the 21st is refused and the file is left as it was.
  const fill = Array.from({ length: 20 }, (_, i) => `t${i}`);
  const upTo20 = await baton(['tag', 'two.baton.json', ...fill]);
  assert.equal(upTo20.code, 0, upTo20.stderr);
  const beforeText = await readFile(path.join(repo, 'two.baton.json'), 'utf8');
  const over = await baton(['tag', 'two.baton.json', 'one-too-many']);
  assertRefused(over, 'At most 20 tags per bundle: two.baton.json already has 20, so adding 1 would make 21.', 'tag 21st');
  assert.equal(await readFile(path.join(repo, 'two.baton.json'), 'utf8'), beforeText);

  // untag: a missing tag names the tags it has; removing all drops the tags field.
  const noTag = await baton(['untag', 'one.baton.json', 'plan', 'nope']);
  assertRefused(noTag, 'one.baton.json has no tag "nope" (its tags: plan, wip).', 'untag missing tag');
  const removed = await baton(['untag', 'one.baton.json', 'plan', 'wip', '--json']);
  assert.equal(removed.code, 0, removed.stderr);
  assert.deepEqual(JSON.parse(removed.stdout), { file: 'one.baton.json', tags: [], removed: ['plan', 'wip'] });
  assert.equal('tags' in (JSON.parse(await readFile(path.join(repo, 'one.baton.json'), 'utf8')) as object), false);
  const alone = await baton(['untag', 'one.baton.json', 'plan']);
  assertRefused(alone, 'one.baton.json has no tags.', 'untag untagged bundle');
});

// ---------------------------------------------------------------------------------------------
// CLI: archive files and paths

let archiveFile = '';
let archiveText = '';

test('archive paths: folders, a file where a folder belongs and truncated files are named in plain words', async () => {
  const exported = await baton(['archive', 'export', '--out', path.join(dir, 'source-archive.json')], { BATON_CONFIG: cfgA });
  assert.equal(exported.code, 0, exported.stderr);
  archiveFile = path.join(dir, 'source-archive.json');
  archiveText = await readFile(archiveFile, 'utf8');

  const folder = path.join(dir, 'a-folder');
  await mkdir(folder, { recursive: true });
  const missing = path.join(dir, 'nope.json');
  const emptyFile = path.join(dir, 'empty.json');
  await writeFile(emptyFile, '');
  const truncated = path.join(dir, 'truncated.json');
  await writeFile(truncated, archiveText.slice(0, Math.floor(archiveText.length / 2)));
  const tampered = path.join(dir, 'tampered.json');
  await writeFile(tampered, archiveText.replace('"bytes": 9', '"bytes": 10'));
  const aFile = path.join(dir, 'plain.txt');
  await writeFile(aFile, 'not an archive\n');

  // Importing a path that is a folder (not missing): "is not a file", never raw EISDIR.
  assertRefused(await baton(['archive', 'import', folder], { BATON_CONFIG: cfgB }), `Space archive is not a file: ${folder}`, 'import folder');
  assertRefused(await baton(['archive', 'import', missing], { BATON_CONFIG: cfgB }), `Space archive not found: ${missing}`, 'import missing');
  for (const [label, file] of [
    ['empty', emptyFile],
    ['truncated', truncated],
    ['not json', aFile],
  ] as const) {
    assertRefused(
      await baton(['archive', 'import', file], { BATON_CONFIG: cfgB }),
      'Not a space archive: the file is not valid JSON (it may be truncated or damaged).',
      `import ${label}`,
    );
  }
  const bad = await baton(['archive', 'import', tampered], { BATON_CONFIG: cfgB });
  assert.equal(bad.code, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^baton: Space archive checksum does not match: the file was changed or damaged after export \(expected [0-9a-f]{12}…, got [0-9a-f]{12}…\)\.\n$/);

  // --out that is a folder, empty (the current folder), or under a file: plain words, no EISDIR/EEXIST.
  const outDir = await baton(['archive', 'export', '--out', folder], { BATON_CONFIG: cfgA });
  assertRefused(outDir, `--out is a folder: ${folder}. Give \`--out\` a file path to write the space archive to.`, '--out folder');
  const outEmpty = await baton(['archive', 'export', '--out', ''], { BATON_CONFIG: cfgA });
  assertRefused(outEmpty, `--out is a folder: ${repo}. Give \`--out\` a file path to write the space archive to.`, '--out empty');
  const under = path.join(aFile, 'archive.json');
  const outUnder = await baton(['archive', 'export', '--out', under], { BATON_CONFIG: cfgA });
  assertRefused(outUnder, `Cannot write the space archive to ${under}: ${aFile} is not a folder.`, '--out under a file');
  // The folder checks happen before the hub is asked: no token configured still reports --out first.
  const noToken = await baton(['archive', 'export', '--out', folder]);
  assertRefused(noToken, `--out is a folder: ${folder}. Give \`--out\` a file path to write the space archive to.`, '--out folder, no hub');

  // A nested --out that does not exist yet is made, and writes the same archive as stdout.
  const nested = path.join(dir, 'deep', 'new', 'space-archive.json');
  const wrote = await baton(['archive', 'export', '--out', nested], { BATON_CONFIG: cfgA });
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.ok(wrote.stdout.includes(`Exported space "team space" from ${hubUrl} to ${nested}`), wrote.stdout);
  const a = JSON.parse(await readFile(nested, 'utf8')) as { artifacts: unknown[]; blobs: Record<string, unknown> };
  assert.equal(a.artifacts.length, 2);
  assert.ok(wrote.stdout.includes('1 artifact, 2 versions, 2 content blobs (18 B)'), wrote.stdout);
});

test('archive import into a space that already has the name: renumbers, and --json and text agree on re-import', async () => {
  assert.ok(archiveFile, 'archive file written by the previous test');
  // Space C already holds what the archive has as v2, as its own v1. The archive's v1 is new there.
  const first = await baton(['archive', 'import', archiveFile], { BATON_CONFIG: cfgC });
  assert.equal(first.code, 0, first.stderr);
  assert.ok(first.stdout.includes('+ docs/doc.md v2 (archive v1) (9 B)'), first.stdout);
  assert.ok(first.stdout.includes('= docs/doc.md v1 (archive v2) (9 B)  already there, unchanged'), first.stdout);
  assert.ok(first.stdout.includes('1 renumbered because the space already had versions'), first.stdout);

  const firstJson = JSON.parse((await baton(['archive', 'import', archiveFile, '--json'], { BATON_CONFIG: cfgC })).stdout) as {
    artifacts: { name: string; source_version: number; version: number; unchanged: boolean }[];
    totals: Record<string, number>;
  };
  // Re-import: nothing published, nothing renumbered this time; the two versions merely already
  // sit at other numbers than in the archive.
  assert.equal(firstJson.totals.published, 0);
  assert.equal(firstJson.totals.unchanged, 2);
  assert.equal(firstJson.totals.version_drift, 2);
  assert.deepEqual(firstJson.artifacts.map((e) => [e.source_version, e.version, e.unchanged]), [[1, 2, true], [2, 1, true]]);
  const again = await baton(['archive', 'import', archiveFile], { BATON_CONFIG: cfgC });
  assert.equal(again.code, 0, again.stderr);
  assert.ok(
    again.stdout.includes('Summary: 2 versions of 1 artifact (18 B): 0 published, 2 unchanged, 2 already held at a different version number.'),
    again.stdout,
  );
  assert.ok(!/renumbered/.test(again.stdout), `re-import must not claim anything was renumbered:\n${again.stdout}`);

  // Import into the empty target space publishes both, and --json says the same.
  const intoB = await baton(['archive', 'import', archiveFile, '--json'], { BATON_CONFIG: cfgB });
  assert.equal(intoB.code, 0, intoB.stderr);
  const r = JSON.parse(intoB.stdout) as { space: { name: string }; artifacts: { name: string; version: number }[]; totals: Record<string, number> };
  assert.equal(r.space.name, 'target space');
  assert.deepEqual(r.artifacts.map((e) => [e.name, e.version]), [['docs/doc.md', 1], ['docs/doc.md', 2]]);
  assert.equal(r.totals.published, 2);
  assert.equal(r.totals.unchanged, 0);
  const intoBText = await baton(['archive', 'import', archiveFile], { BATON_CONFIG: cfgB });
  assert.equal(intoBText.code, 0, intoBText.stderr);
  assert.match(intoBText.stdout, /^Summary: 2 versions of 1 artifact \(18 B\): 0 published, 2 unchanged\.$/m);
});

// ---------------------------------------------------------------------------------------------
// CLI: activity and space-stats agree between --json and text, and take the global options

test('activity and space-stats: --json and text agree; global options are accepted, foreign ones refused', async () => {
  // activity: 3 events in space A (joined + two published), oldest first.
  const text = await baton(['activity'], { BATON_CONFIG: cfgA });
  assert.equal(text.code, 0, text.stderr);
  const json = await baton(['activity', '--json'], { BATON_CONFIG: cfgA });
  assert.equal(json.code, 0, json.stderr);
  const report = JSON.parse(json.stdout) as { space: { name: string }; events: { action: string; actor: string }[]; total: number };
  assert.equal(report.total, 3);
  assert.equal(report.events.length, 3);
  assert.match(text.stdout, /^Activity in "team space" \(3 events\):$/m);
  for (const e of report.events) assert.ok(text.stdout.includes(`${e.actor}  ${e.action}`), `${e.action}: ${text.stdout}`);

  // --limit: the text header's counts match the JSON total and events length.
  const limitedJson = await baton(['activity', '--limit', '1', '--json'], { BATON_CONFIG: cfgA });
  const limitedText = await baton(['activity', '--limit', '1'], { BATON_CONFIG: cfgA });
  const limited = JSON.parse(limitedJson.stdout) as { events: unknown[]; total: number };
  assert.equal(limited.events.length, 1);
  assert.equal(limited.total, 3);
  assert.match(limitedText.stdout, /^Activity in "team space" \(last 1 of 3 events\):$/m);

  // Global options (--hub, --token, --json) are accepted and reach the hub without a config file.
  const viaFlags = await baton(['activity', '--hub', hubUrl, '--token', tokenA, '--user', 'alice', '--agent', 'cli', '--machine', 'a1', '--json']);
  assert.equal(viaFlags.code, 0, viaFlags.stderr);
  assert.equal(JSON.parse(viaFlags.stdout).total, 3);

  // space-stats: the same numbers in text and JSON.
  const statsText = await baton(['space-stats'], { BATON_CONFIG: cfgA });
  const statsJson = await baton(['space-stats', '--json'], { BATON_CONFIG: cfgA });
  assert.equal(statsText.code, 0, statsText.stderr);
  assert.equal(statsJson.code, 0, statsJson.stderr);
  const stats = JSON.parse(statsJson.stdout) as { source: string; space: string; artifacts: number; versions: number; bytes: number; truncated: boolean; listed: number };
  assert.equal(stats.source, 'hub');
  assert.equal(stats.space, 'team space');
  assert.equal(stats.artifacts, 1);
  assert.equal(stats.versions, 2);
  assert.equal(stats.bytes, 18);
  assert.equal(stats.listed, 2);
  assert.equal(stats.truncated, false);
  assert.ok(statsText.stdout.includes(`  Bundles      1 (2 versions, 18 B)`), statsText.stdout);
  assert.match(statsText.stdout, /^Space "team space" on http:\/\/127\.0\.0\.1:\d+ \(hub\)$/m);

  // --space may name the token's space or its id; another name is refused; global flags work.
  const byId = await baton(['space-stats', '--space', stats.space, '--json'], { BATON_CONFIG: cfgA });
  assert.equal(byId.code, 0, byId.stderr);
  assert.deepEqual(JSON.parse(byId.stdout), stats);
  const viaFlagsStats = await baton(['space-stats', '--hub', hubUrl, '--token', tokenA, '--user', 'alice', '--agent', 'cli', '--machine', 'a1', '--json']);
  assert.equal(viaFlagsStats.code, 0, viaFlagsStats.stderr);
  assert.equal(JSON.parse(viaFlagsStats.stdout).space, 'team space');
  const wrong = await baton(['space-stats', '--space', 'nope'], { BATON_CONFIG: cfgA });
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /^baton: Unknown space "nope": this token reads space "team space" \(/);
});

// ---------------------------------------------------------------------------------------------
// CLI: pin / unpin with missing, non-file and corrupt bundles

test('pin / unpin: a missing bundle, a folder and a corrupt file are named; unpin names itself; --json matches text', async () => {
  // A local handoff to pin (no hub configured).
  const made = await baton(['handoff', '-n', 'notes', '-m', 'next steps for the next agent']);
  assert.equal(made.code, 0, made.stderr);
  const pinsFile = path.join(repo, '.git', 'baton', 'pins.json');
  assert.equal(existsSync(pinsFile), false);

  // A missing *.baton.json: the unknown-ref error also says there is no such file.
  const missingText = await baton(['pin', 'missing.baton.json']);
  assert.equal(missingText.code, 1);
  assert.equal(missingText.stdout, '');
  assert.match(missingText.stderr, /^baton: No handoff or imported session matches "missing\.baton\.json" in this repository\. There is no file at missing\.baton\.json\. The store has handoffs: /);
  // A ref that is not a bundle path keeps the plain unknown-ref wording.
  const plainMissing = await baton(['pin', 'no-such-handoff']);
  assert.match(plainMissing.stderr, /^baton: No handoff or imported session matches "no-such-handoff" in this repository\. The store has /);

  // A folder named like a bundle, a corrupt bundle, and a JSON file that is not a bundle.
  const namedDir = path.join(repo, 'folder.baton.json');
  await mkdir(namedDir, { recursive: true });
  assertRefused(await baton(['pin', 'folder.baton.json']), 'Handoff bundle is not a file: folder.baton.json', 'pin folder.baton.json');
  const badJson = path.join(dir, 'bad.baton.json');
  await writeFile(badJson, '{ not json');
  assertRefused(await baton(['pin', badJson]), `${badJson}: Not a handoff bundle: the file is not valid JSON.`, 'pin corrupt bundle');
  const notBundle = path.join(dir, 'notbundle.baton.json');
  await writeFile(notBundle, '{"a":1}');
  const nb = await baton(['pin', notBundle]);
  assert.equal(nb.code, 1);
  assert.ok(nb.stderr.startsWith(`baton: ${notBundle}: Invalid handoff bundle: format must be "baton-handoff-bundle"`), nb.stderr);

  // Nothing above wrote a pins file.
  assert.equal(existsSync(pinsFile), false);

  // pin / unpin on a --repo that does not exist (or is a file): each names its own command.
  const missingRepo = path.join(dir, 'not-a-repo');
  assertRefused(
    await baton(['pin', '--repo', missingRepo, 'notes']),
    `baton pin works on this repository's local store (.git/baton), and ${missingRepo} is not a folder.`,
    'pin bad --repo',
  );
  assertRefused(
    await baton(['unpin', '--repo', missingRepo, 'notes']),
    `baton unpin works on this repository's local store (.git/baton), and ${missingRepo} is not a folder.`,
    'unpin bad --repo',
  );
  const aFile = path.join(repo, 'readme.md');
  assertRefused(
    await baton(['unpin', '--repo', aFile, 'notes']),
    `baton unpin works on this repository's local store (.git/baton), and ${aFile} is not a folder.`,
    'unpin --repo file',
  );

  // pin text and --json agree, first time and again; the same for unpin.
  const pinnedText = await baton(['pin', 'notes']);
  assert.equal(pinnedText.code, 0, pinnedText.stderr);
  assert.match(pinnedText.stdout, /^Pinned handoff notes \(lh_[0-9a-z]+_[0-9a-f]{6}\)\. baton gc will keep it\.\n$/);
  const pinnedJson = await baton(['pin', 'notes', '--space', 'local', '--json']);
  assert.equal(pinnedJson.code, 0, pinnedJson.stderr);
  const pj = JSON.parse(pinnedJson.stdout) as { action: string; items: { kind: string; id: string; name?: string; changed: boolean }[]; total: number };
  assert.equal(pj.action, 'pin');
  assert.equal(pj.total, 1);
  assert.deepEqual(pj.items.map((i) => [i.kind, i.name, i.changed]), [['handoff', 'notes', false]]);
  const againText = await baton(['pin', 'notes']);
  assert.equal(againText.stdout, `Already pinned: handoff notes (${pj.items[0]!.id}).\n`);

  const unpinnedJson = await baton(['unpin', 'notes', '--json']);
  assert.equal(unpinnedJson.code, 0, unpinnedJson.stderr);
  const uj = JSON.parse(unpinnedJson.stdout) as { action: string; items: { changed: boolean }[]; total: number };
  assert.equal(uj.action, 'unpin');
  assert.equal(uj.total, 0);
  assert.equal(uj.items[0]!.changed, true);
  const unpinnedText = await baton(['unpin', 'notes']);
  assert.equal(unpinnedText.code, 0, unpinnedText.stderr);
  assert.match(unpinnedText.stdout, /^Not pinned: handoff notes \(lh_[0-9a-z]+_[0-9a-f]{6}\)\.\n$/);
  const pins = JSON.parse(await readFile(pinsFile, 'utf8')) as { v: number; pins: unknown[] };
  assert.deepEqual(pins, { v: 1, pins: [] });
});
