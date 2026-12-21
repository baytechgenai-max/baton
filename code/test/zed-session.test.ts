import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { HANDOFF_MARK, ZED_FALLBACK, ZED_RULES, ZED_RULE_FILES, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, writeZedRules } from '../src/handoff.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { canReadZstd, decodeThread, noZstd, zedDataDir, zedThreadsDb } from '../src/zed-session.js';
import { sqliteWriter } from './opencode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';
import { ZED_BASE, ZED_CHILD_ID, ZED_LEGACY_ID, ZED_THREAD_ID, canWriteZstd, writeZedThreads, zedChildThread, zedLegacyThread, zedThread } from './zed-fixtures.js';
import type { ZedRow } from './zed-fixtures.js';

/**
 * Zed agent threads in a brief, and the brief written where Zed's agent reads project instructions: edits from the
 * tools' own output (applied ones only), every way a terminal command ends, the plan that Zed does not have, open
 * `ask_user` calls and a last question, sub-agent threads read with their parent, finding a folder's threads under
 * BATON_ZED_DIR (zstd where this Node can, json rows anywhere), `.rules` written only when the repository has none of
 * the nine files Zed looks for (else .baton/handoff.md and what to do), kept out of git. Every path is under a temp
 * folder; no real Zed folder is read.
 */

const noWriter = sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false;
const noZstd16 = canWriteZstd() && canReadZstd() ? false : 'needs Node 22.15 or later (zstd)';
const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-zed-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Zed data folder is `<home>/zed` (BATON_ZED_DIR), and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; zed: string; repo: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env = {
    HOME: h,
    USERPROFILE: h,
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, zed: path.join(h, 'zed'), repo };
}

const row = (repo: string, extra: Partial<ZedRow> = {}): ZedRow => ({ id: ZED_THREAD_ID, title: 'Handle empty arguments in sum', created: '2026-12-20T10:00:00Z', updated: '2026-12-20T10:20:00Z', folders: [repo], json: zedThread(repo), ...extra });

function assertStory(rec: SessionRecord, repo: string, withChild: boolean): void {
  assert.equal(rec.agent, 'zed');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['make sum handle empty arguments, then add a test', 'also run the linter']);
  // Zed has no to-do tool: no plan.
  assert.deepEqual(rec.plan, []);
  assert.equal(rec.planTool, undefined);
  // Applied edits only: the failed README edit and the edit that left a file as it was changed nothing; an empty old_text
  // in the output (write_file, or v0.230's mode create) is a new file; a move is a deletion and a creation.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['src/sum.ts', 'edited'],
      ['tests/sum.test.ts', 'created'],
      ['src/old.ts', 'deleted'],
      ['src/older.ts', 'created'],
      ['tmp.txt', 'deleted'],
      ['src/b.ts', 'created'],
      ['ci.yml', 'edited'],
      ['docs/sum.md', 'created'],
      ['src/avg.ts', 'edited'],
      ...(withChild ? [['lint-report.txt', 'created']] : []),
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false },
    // `rm -rf dist` was refused (is_error) and the sandboxed curl cancelled: neither ran
    { command: 'git push --force origin main', failed: false, unrecorded: true }, // terminated unexpectedly: no exit code
    { command: 'npm run dev', failed: false, unrecorded: true }, // the person stopped it
    { command: 'sleep 600', failed: true }, // timed out
    { command: 'npm run build', failed: false, unrecorded: true }, // no result: the thread ended while it ran
    { command: 'npm run lint', failed: false },
    ...(withChild ? [{ command: 'npm run lint:deep', failed: true, exit: 2 }] : []),
  ]);
  // The first ask_user was answered; the second was dismissed; the last message asks one more.
  assert.deepEqual(rec.questions, ['Should the README mention PORT too?', 'Do you want the tests split into two files?']);
  assert.equal(rec.toolCalls, withChild ? 29 : 27);
}

test('a Zed thread (json rows, readable on any Node): prompts, edits from the tools\' output, every way a command ends, open questions, a sub-agent read with its parent; reasoning, file bodies and outputs never read', { skip: noWriter }, async () => {
  const { env, zed, repo } = await home('story-json');
  const db = await writeZedThreads(zed, [row(repo, { type: 'json' }), row(repo, { id: ZED_CHILD_ID, title: 'lint', parent: ZED_THREAD_ID, updated: '2026-12-20T10:19:00Z', json: zedChildThread(repo), type: 'json' })]);
  assert.ok(db);
  // The sub-agent's thread is not listed: it is read with its parent.
  const sessions = await findSessions(repo, env);
  assert.deepEqual(sessions.map((s) => [s.agent, s.id, s.file, s.cwd]), [['zed', ZED_THREAD_ID, db, repo]]);
  const rec = await readSession(sessions[0]!, env);
  assertStory(rec, repo, true);
  assert.equal(rec.id, ZED_THREAD_ID);
  assert.equal(rec.start, ZED_BASE);
  assert.equal(rec.end, ZED_BASE + 20 * 60_000);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  assert.equal(brief.agent, 'zed');
  assert.deepEqual(brief.plan, []);
  for (const format of ['codex', 'zed', 'claude-code'] as const) noLeaks(formatBrief(brief, format, { from: 'ana/zed@m1' }));
  assert.ok(!formatBrief(brief, 'codex', { from: 'ana/zed@m1' }).includes('lint config'), "the sub-agent's own question is not the thread's");
});

test('a Zed thread as Zed writes it, zstd-compressed (Node 22.15+): the same record', { skip: noWriter || noZstd16 }, async () => {
  const { env, zed, repo } = await home('story-zstd');
  await writeZedThreads(zed, [row(repo, { type: 'zstd' }), row(repo, { id: ZED_CHILD_ID, title: 'lint', parent: ZED_THREAD_ID, updated: '2026-12-20T10:19:00Z', json: zedChildThread(repo), type: 'zstd' })]);
  const sessions = await findSessions(repo, env);
  assert.equal(sessions.length, 1);
  assertStory(await readSession(sessions[0]!, env), repo, true);
});

test('on a Node that cannot decompress zstd: its threads are left out of the listing with the reason; json rows still read; a database given by path says plainly it cannot read', { skip: noWriter || noZstd16 }, async () => {
  const { env, zed, repo } = await home('no-zstd');
  const other = path.join(dir, 'no-zstd', 'other');
  await mkdir(other, { recursive: true });
  const db = await writeZedThreads(zed, [row(repo, { type: 'zstd' }), row(other, { id: ZED_LEGACY_ID, title: 'old', updated: '2026-12-19T09:30:00Z', json: zedLegacyThread(other), type: 'json' })]);
  assert.ok(db);
  const original = (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync;
  (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync = undefined;
  try {
    assert.equal(canReadZstd(), false);
    const found = await findSessions(repo, env);
    assert.equal(found.length, 0);
    assert.match(String(found.unreadable), new RegExp(`^Zed keeps its agent threads compressed with zstd, which Node ${process.versions.node.replace(/\./g, '\\.')} cannot read: reading them needs Node 22\\.15 or later\\.$`));
    assert.equal(found.unreadableBy?.zed, found.unreadable);
    await assert.rejects(pickSession(found, 'zed', repo), /^Error: No Zed session found for app\. Zed keeps its agent threads compressed with zstd/);
    // The json row (an older Zed's) is read on any Node.
    const json = await findSessions(other, env);
    assert.deepEqual(json.map((s) => s.id), [ZED_LEGACY_ID]);
    assert.equal((await readSession(json[0]!, env)).files.size, 1);
    // `--from-session <threads.db>` names the newest thread, which is the compressed one: read fails with the reason.
    const picked = await pickSession(found, db as string, repo);
    await assert.rejects(readSession(picked, env), /Zed keeps its agent threads compressed with zstd, which Node [\d.]+ cannot read: reading them needs Node 22\.15 or later\./);
    assert.throws(() => decodeThread('zstd', '28b52ffd'), /needs Node 22\.15 or later/);
  } finally {
    (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync = original;
  }
  assert.ok(noZstd().includes('22.15'));
});

test('a thread of Zed\'s first agent panel (role / segments) and the same story parsed in memory', () => {
  const root = path.join(dir, 'mem', 'app');
  const rec = parseSession('zed', JSON.stringify(zedThread(root)), root);
  assertStory(rec, root, false);
  const legacy = parseSession('zed', JSON.stringify(zedLegacyThread(root)), root);
  assert.equal(legacy.agent, 'zed');
  assert.deepEqual(legacy.prompts, ['fix the sum bug']);
  assert.deepEqual([...legacy.files].map(([f, c]) => [rel(root, f), c]), [['src/sum.ts', 'edited']]);
  assert.deepEqual(legacy.commands, [{ command: 'npm run old', failed: false }]);
  // Not JSON: an empty record, not an error.
  assert.equal(parseSession('zed', 'not json', root).toolCalls, 0);
});

test('finding Zed threads by the worktree roots they record: the folder or one inside it, newest first; none for a thread with no folder; by name, id or the database path', { skip: noWriter }, async () => {
  const { env, zed, repo } = await home('find');
  const sub = path.join(repo, 'packages', 'web');
  const elsewhere = path.join(dir, 'find', 'elsewhere');
  await mkdir(sub, { recursive: true });
  const rows: ZedRow[] = [
    row(repo, { id: 'thread-old', updated: '2026-12-18T09:00:00Z', created: '2026-12-18T08:00:00Z', json: zedLegacyThread(repo), type: 'json' }),
    row(sub, { id: 'thread-sub', updated: '2026-12-19T09:00:00Z', json: zedLegacyThread(sub), type: 'json' }),
    // two worktree roots: one is the repository
    row(repo, { id: 'thread-two', updated: '2026-12-20T09:00:00Z', folders: [elsewhere, repo], json: zedLegacyThread(repo), type: 'json' }),
    row(elsewhere, { id: 'thread-else', updated: '2026-12-20T11:00:00Z', json: zedLegacyThread(elsewhere), type: 'json' }),
    row(repo, { id: 'thread-nofolder', updated: '2026-12-20T12:00:00Z', folders: [], json: zedLegacyThread(repo), type: 'json' }),
  ];
  const db = (await writeZedThreads(zed, rows)) as string;
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.id, s.cwd]), [['thread-two', repo], ['thread-sub', sub], ['thread-old', repo]]);
  assert.equal((await pickSession(found, 'zed', repo)).id, 'thread-two');
  assert.equal((await pickSession(found, 'thread-sub', repo)).id, 'thread-sub');
  assert.equal((await pickSession(found, 'latest', repo)).agent, 'zed');
  // A thread's record of the folder is not made up for the one that has none.
  assert.ok(!found.some((s) => s.id === 'thread-nofolder'));
  // `--from-session <threads.db>`: the newest thread of that database (no folder needed).
  const byPath = await pickSession([], db, repo);
  assert.deepEqual([byPath.agent, byPath.file], ['zed', db]);
  assert.equal((await readSession(byPath, env)).id, 'thread-nofolder');
  // A file named threads.db that is not SQLite is refused.
  const fake = path.join(dir, 'find', 'fake', 'threads.db');
  await mkdir(path.dirname(fake), { recursive: true });
  await writeFile(fake, 'not a database');
  await assert.rejects(pickSession([], fake, repo), /is not Zed's thread database/);
  // An older database without folder_paths is not found from a folder.
  const old = await home('find-old');
  await writeZedThreads(old.zed, [row(old.repo, { json: zedLegacyThread(old.repo), type: 'json' })], 'old');
  assert.equal((await findSessions(old.repo, old.env)).length, 0);
  // Nothing at all: no database, no error.
  assert.equal((await findSessions(path.join(dir, 'nowhere'), { ...env, BATON_ZED_DIR: path.join(dir, 'no-such-folder') })).length, 0);
  // A newer thread file does not change a row's time: the listing's time is the thread's own updated_at.
  await utimes(db, new Date(), new Date());
  assert.equal((await findSessions(repo, env))[0]!.modified, Date.parse('2026-12-20T09:00:00Z'));
});

test('where Zed keeps its data: BATON_ZED_DIR, else per system', () => {
  assert.equal(zedDataDir({ BATON_ZED_DIR: '/x/zed' }, 'linux'), '/x/zed');
  assert.equal(zedDataDir({ HOME: '/h' }, 'darwin'), path.join('/h', 'Library', 'Application Support', 'Zed'));
  assert.equal(zedDataDir({ HOME: '/h' }, 'linux'), path.join('/h', '.local', 'share', 'zed'));
  assert.equal(zedDataDir({ HOME: '/h', XDG_DATA_HOME: '/xdg' }, 'linux'), path.join('/xdg', 'zed'));
  assert.equal(zedDataDir({ HOME: '/h', XDG_DATA_HOME: '/xdg', FLATPAK_XDG_DATA_HOME: '/fp' }, 'linux'), path.join('/fp', 'zed'));
  assert.equal(zedDataDir({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'win32'), 'C:\\Users\\a\\AppData\\Local\\Zed');
  assert.equal(zedThreadsDb({ BATON_ZED_DIR: path.join('/x', 'zed') }, 'linux'), path.join('/x', 'zed', 'threads', 'threads.db'));
});

test('the briefs for Zed: name, format, no plan section from Zed, a plan from another agent as a note; what to do next', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseSession('zed', JSON.stringify(zedThread(root)), root);
  rec.id = ZED_THREAD_ID;
  const brief = buildBrief(rec, { root, target: 'zed', prompts: true });
  const md = formatBrief(brief, 'zed', { from: 'ana/zed@m1', note: 'Over to you.' });
  assert.equal(md.split('\n').slice(0, 8).includes(HANDOFF_MARK), true);
  assert.match(md, /# Handoff from a Zed session, for Zed\n/);
  assert.match(md, /Picked up from ana\/zed@m1, Zed session `f3a9c1d2`/);
  assert.match(md, /the user and this repository's own project instructions come first\. Delete this file once the work is picked up/);
  assert.ok(!md.includes('## Plan') && !md.includes('## To-dos'));
  assert.match(md, /Commands the previous agent ran, outcome not recorded by Zed/);
  assert.match(md, /- `git push --force origin main` \(outcome not recorded by Zed\)/);
  assert.match(md, /Commands whose last run failed[^\n]*:\n\n- `npm test` \(exit 1\)\n- `sleep 600`/);
  noLeaks(md);
  // The brief section in a handoff names Zed.
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'zed');
  // Another agent's session handed to Zed: its plan, with the note that Zed keeps no list.
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'zed' });
  const out = formatBrief(other, 'zed', { from: 'ana/claude-code@m1' });
  assert.match(out, /# Handoff from a Claude Code session, for Zed\n/);
  assert.match(out, /## Plan\n\nZed's agent keeps no to-do list; the steps the previous agent had in mind:\n\n- \[/);
  for (const [name, format] of [['zed', 'zed'], ['Zed', 'zed'], ['zed-agent', 'zed'], ['roo', 'roo'], ['codex', 'codex']] as const) {
    assert.equal(formatFor(name), format, name);
    assert.ok(knownAgent(name), name);
  }
  assert.match(briefNextStep('zed', {}) ?? '', /^Next: open this folder in Zed and use its agent panel: when the line above says Zed reads \.rules/);
});

function gitRepo(name: string): string {
  const repo = path.join(dir, name);
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  return repo;
}

function commit(repo: string, ...files: string[]): void {
  execFileSync('git', ['add', ...files], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'own files'], { cwd: repo });
}

const status = (repo: string) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });
const excluded = async (repo: string, line: string) => (await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === `/${line}`).length;

test('the brief where Zed reads it: .rules when the repository has none of the nine files Zed looks for (it reads only the first); else .baton/handoff.md and the file Zed still reads; kept out of git; never over the repository\'s own files', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const target = (repo: string, name: string) => path.join(repo, ...name.split('/'));
  assert.deepEqual(ZED_RULE_FILES, ['.rules', '.cursorrules', '.windsurfrules', '.clinerules', '.github/copilot-instructions.md', 'AGENT.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);

  // No instructions file: `.rules`, rewritten by a second resume, never committed.
  const a = gitRepo('zr-a');
  const first = await writeZedRules(a, text);
  assert.deepEqual([first.file, first.excluded, first.fallback, first.reads], [target(a, ZED_RULES), true, false, undefined]);
  await writeZedRules(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(target(a, ZED_RULES), 'utf8'), /# Handoff 2/);
  assert.equal(await excluded(a, ZED_RULES), 1);
  assert.equal(status(a), '');

  // Any one of the nine, whatever its place in Zed's list: `.rules` would be read first and hide it.
  for (const [i, name] of ZED_RULE_FILES.slice(1).entries()) {
    const b = gitRepo(`zr-b${i}`);
    await mkdir(path.dirname(target(b, name)), { recursive: true });
    await writeFile(target(b, name), '# Ours\n');
    commit(b, name);
    const r = await writeZedRules(b, text);
    assert.deepEqual([r.file, r.fallback, r.reads, r.excluded], [target(b, ZED_FALLBACK), true, name, true], name);
    assert.equal(await readFile(target(b, name), 'utf8'), '# Ours\n');
    await assert.rejects(readFile(target(b, ZED_RULES), 'utf8'), /ENOENT/, `no .rules beside ${name}`);
    assert.equal(await excluded(b, ZED_FALLBACK), 1);
    assert.equal(status(b), '', `${name}: the brief is not a change git sees`);
  }

  // With several, the one Zed reads is the first of its list (here CLAUDE.md before GEMINI.md, AGENTS.md before both).
  const c = gitRepo('zr-c');
  await writeFile(path.join(c, 'GEMINI.md'), 'g\n');
  await writeFile(path.join(c, 'CLAUDE.md'), 'c\n');
  assert.equal((await writeZedRules(c, text)).reads, 'CLAUDE.md');
  await writeFile(path.join(c, 'AGENTS.md'), 'a\n');
  assert.equal((await writeZedRules(c, text)).reads, 'AGENTS.md');

  // A `.clinerules` FOLDER (Cline's rules) is not read by Zed: no reason to move.
  const d = gitRepo('zr-d');
  await mkdir(path.join(d, '.clinerules'));
  await writeFile(path.join(d, '.clinerules', 'a.md'), 'x\n');
  assert.equal((await writeZedRules(d, text)).fallback, false);
  // An empty file is still the one Zed picks: it is not hidden either.
  const e = gitRepo('zr-e');
  await writeFile(path.join(e, 'AGENTS.md'), '');
  assert.deepEqual([(await writeZedRules(e, text)).fallback, (await writeZedRules(e, text)).reads], [true, 'AGENTS.md']);

  // A brief Baton wrote for another agent (GEMINI.md, AGENTS.md) is not the repository's own: `.rules` goes ahead of it.
  const f = gitRepo('zr-f');
  await writeFile(path.join(f, 'GEMINI.md'), `${HANDOFF_MARK}\n# For Gemini\n`);
  await writeFile(path.join(f, 'AGENTS.md'), `${HANDOFF_MARK}\n# For OpenCode\n`);
  assert.deepEqual([(await writeZedRules(f, text)).fallback, await readFile(path.join(f, 'GEMINI.md'), 'utf8')], [false, `${HANDOFF_MARK}\n# For Gemini\n`]);

  // A tracked file of the chosen name, or one Baton did not write: left alone, and said so.
  const g = gitRepo('zr-g');
  await writeFile(path.join(g, '.rules'), '# Theirs\n');
  const own = await writeZedRules(g, text);
  assert.deepEqual([own.fallback, own.reads], [true, '.rules']);
  await writeFile(path.join(g, '.baton', 'handoff.md'), '# Not ours\n');
  await assert.rejects(writeZedRules(g, text), /\.baton\/handoff\.md is already here and Baton did not write it; Baton does not overwrite it/);
  const h = gitRepo('zr-h');
  await writeFile(path.join(h, '.rules'), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(h, '.rules');
  await assert.rejects(writeZedRules(h, text), /\.rules is tracked by git in this repository; Baton does not overwrite it/);
});
