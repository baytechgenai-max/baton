import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { GEMINI_BRIEF, GEMINI_MARK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, renderHandoff, writeGeminiContext } from '../src/handoff.js';
import { findSessions, geminiShellEnd, parseSession, pickSession, readSession } from '../src/session.js';
import { LEAKS, claudeSession, geminiOldSession, geminiSession, writeClaude, writeGemini } from './session-fixtures.js';

/**
 * Gemini CLI sessions in a brief, and the brief written where Gemini CLI reads it: both of its
 * on-disk shapes (the JSONL log and the older one-object .json file, synthetic, following Gemini
 * CLI's own writer), the exit code read from the shell tool's closing lines, finding a folder's
 * sessions by hash, projects.json or .project_root under GEMINI_CLI_HOME, and GEMINI.md written
 * without touching a repository's own.
 */

// An absolute folder as the platform writes it: /work/app, or D:\work\app on Windows, where the
// parsers resolve a session's paths against the drive (path.join would leave \work\app, which no
// resolved path starts with).
const ROOT = path.resolve(path.sep, 'work', 'app');
const rel = (f: string) => (f.startsWith(ROOT) ? path.relative(ROOT, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-gemini-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('Gemini CLI (JSONL log): write_todos plan, files from its edits, commands with exit codes from the kept output, open questions; nothing else', () => {
  const rec = parseSession('gemini', geminiSession(ROOT), ROOT);
  assert.equal(rec.agent, 'gemini');
  assert.equal(rec.id, 'eeee1111-2222-4333-8444-955556666777');
  assert.equal(rec.cwd, ROOT);
  assert.deepEqual(rec.prompts, ['Make the retry count configurable with RETRIES and keep the tests green.', 'Also read RETRIES from the environment.']);
  assert.deepEqual(rec.plan, [
    { step: 'Read RETRIES in src/retry.js', status: 'completed' },
    { step: 'Update the retry tests', status: 'in_progress' },
    { step: 'Document RETRIES in the README', status: 'pending' },
  ]);
  assert.equal(rec.planTool, 'write_todos');
  // A failed edit wrote nothing; isNewFile marks the new one; a successful `touch` wrote one too.
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(f), c]), [
    ['src/retry.js', 'edited'],
    ['src/config.js', 'created'],
    [path.resolve('/elsewhere/notes.txt'), 'edited'],
    ['docs/RETRIES.md', 'command'],
  ]);
  // Exit codes from the closing lines (current and older releases); a masked result keeps the first one;
  // a summarized output is not recorded; a cancelled or refused call never ran.
  assert.deepEqual(rec.commands.map((c) => [c.command.slice(0, 20), c.failed, c.exit, c.unrecorded]), [
    ['npm test', true, 1, undefined],
    ['npm run lint', true, 2, undefined],
    ['export API_TOKEN=abc', true, 128, undefined],
    ['npm run lint', false, undefined, undefined],
    ['touch docs/RETRIES.m', false, undefined, undefined],
    ['npm run e2e', false, undefined, true],
  ]);
  assert.deepEqual(rec.questions, ['Should RETRIES=0 turn retries off?', 'Do you want the old --retries flag kept as a fallback?']);
  assert.equal(rec.start, Date.parse('2026-12-19T13:00:01.000Z'));

  const brief = buildBrief(rec, { root: ROOT, target: 'claude-code', prompts: true });
  assert.equal(brief.agent, 'gemini');
  assert.equal(brief.plan_tool, 'write_todos');
  // npm run lint failed, then passed: not listed.
  assert.deepEqual(brief.failed.map((c) => [c.command.slice(0, 16), c.exit]), [['npm test', 1], ['export API_TOKEN', 128]]);
  assert.deepEqual(brief.unrecorded, ['npm run e2e']);
  assert.equal(brief.files_outside, 1);
  const section = renderBriefSection(brief);
  assert.match(section, /From a Gemini CLI session/);
  assert.match(section, /\*\*Plan\*\* \(from write_todos\):\n\n- \[x\] Read RETRIES in src\/retry\.js\n- \[~\] Update the retry tests\n- \[ \] Document RETRIES/);
  assert.match(section, /- `src\/retry\.js` \(edited\)\n- `src\/config\.js` \(created\)\n- `docs\/RETRIES\.md` \(changed by a command\)/);
  assert.match(section, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `export API_TOKEN=\S+ && git push https:\/\/\S+` \(exit 128\)/);
  assert.match(section, /\*\*Commands run \(outcome not recorded by Gemini CLI\):\*\*\n\n- `npm run e2e`/);
  const claude = formatBrief(brief, 'claude-code', { from: 'alice/gemini@a1' });
  assert.match(claude, /^# CLAUDE\.md: handoff from a Gemini CLI session\n/);
  assert.match(claude, /- `npm test` \(exit 1\)/);
  assert.match(claude, /- `npm run e2e` \(outcome not recorded by Gemini CLI\)/);
  assert.match(claude, /- Should RETRIES=0 turn retries off\?/);
  noLeaks(JSON.stringify(rec.plan) + JSON.stringify(rec.prompts) + JSON.stringify(rec.questions) + JSON.stringify(brief) + section + claude);
  // The artifact round trip keeps a Gemini CLI brief.
  const back = parseBrief(renderHandoff({ name: 'handoff/main', note: '', captured: { state: { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: '', commits: 0, tree: 'b'.repeat(40), files: [], skipped: [] }, commitsPatch: '', workPatch: '' }, brief }));
  assert.deepEqual(back, brief);
});

test('Gemini CLI (older one-object .json file): the same reading, exit codes from the always-written Exit Code line', () => {
  const rec = parseSession('gemini', geminiOldSession(ROOT), ROOT);
  assert.equal(rec.id, 'eeee0000-2222-4333-8444-955556666777');
  assert.deepEqual(rec.prompts, ['Rename the --out flag to --output.']);
  assert.deepEqual([...rec.files].map(([f, c]) => [rel(f), c]), [['src/cli.js', 'edited']]);
  assert.deepEqual(rec.commands.map((c) => [c.command, c.failed, c.exit]), [['npm run build', true, 2], ['git status --short', false, undefined]]);
  assert.deepEqual(rec.questions, ['Which name do you prefer, --output or --dest?']);
  assert.equal(rec.end, Date.parse('2026-01-12T09:05:00.000Z'));
  noLeaks(JSON.stringify(buildBrief(rec, { root: ROOT, prompts: true })));
});

test('Gemini CLI shell output: the closing lines decide, nothing in the middle does', () => {
  assert.deepEqual(geminiShellEnd('<untrusted_context>\nOutput: ok\nProcess Group PGID: 1\n</untrusted_context>'), { exit: 0, failed: false });
  assert.deepEqual(geminiShellEnd('Output: x\nExit Code: 3\nProcess Group PGID: 1'), { exit: 3, failed: true });
  assert.deepEqual(geminiShellEnd('Output: Exit Code: 3 printed by the program\nmore\nProcess Group PGID: 1'), { exit: 0, failed: false });
  assert.deepEqual(geminiShellEnd('Output: x\nSignal: SIGTERM\nProcess Group PGID: 1'), { failed: true });
  assert.deepEqual(geminiShellEnd('Command: a\nDirectory: (root)\nOutput: x\nError: (none)\nExit Code: (none)\nSignal: (none)'), { failed: true });
  assert.deepEqual(geminiShellEnd('Command moved to background (PID: 9).'), { failed: false, background: true });
  assert.deepEqual(geminiShellEnd('Command was automatically cancelled because it exceeded the timeout of 5 minutes.'), { failed: true });
  assert.equal(geminiShellEnd('The tests mostly passed.'), undefined);
});

test('finding Gemini CLI sessions: by the path\'s hash, projects.json or .project_root under GEMINI_CLI_HOME; newest first with the others; by name, id or file', async () => {
  const repo = path.join(dir, 'gem-repo');
  const home = path.join(dir, 'gemini-home');
  const env = { HOME: path.join(dir, 'home-g'), GEMINI_CLI_HOME: home, CLAUDE_CONFIG_DIR: path.join(dir, 'claude-g'), CODEX_HOME: path.join(dir, 'codex-g'), BATON_CURSOR_DIR: path.join(dir, 'cursor-g') };
  const stamp = async (file: string, minute: number) => {
    const t = new Date(Date.UTC(2026, 11, 19, 9, minute));
    await utimes(file, t, t);
    return file;
  };
  await stamp(await writeClaude(env.CLAUDE_CONFIG_DIR, repo, 'aaaa4444-0000-4000-8000-000000000001', claudeSession(repo, 'aaaa4444-0000-4000-8000-000000000001')), 1);
  const old = await stamp(await writeGemini(home, repo, 'eeee0000-2222-4333-8444-955556666777', geminiOldSession(repo), 'hash', '.json'), 2);
  const current = await stamp(await writeGemini(home, repo, 'eeee1111-2222-4333-8444-955556666777', geminiSession(repo), 'registry'), 30);
  // A sub-agent's file (chats/<session id>/) and another folder's sessions are not this folder's.
  await mkdir(path.join(path.dirname(current), 'eeee1111-2222-4333-8444-955556666777'), { recursive: true });
  await writeFile(path.join(path.dirname(current), 'eeee1111-2222-4333-8444-955556666777', 'sub.jsonl'), geminiSession(repo, 'ffff0000-0000-4000-8000-000000000000'));
  await stamp(await writeGemini(home, `${repo}-old`, 'eeee9999-0000-4000-8000-000000000009', geminiSession(`${repo}-old`, 'eeee9999-0000-4000-8000-000000000009'), 'root', '.jsonl', 'gem-repo-old'), 50);

  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id]), [
    ['gemini', 'eeee1111-2222-4333-8444-955556666777'],
    ['gemini', 'eeee0000-2222-4333-8444-955556666777'],
    ['claude-code', 'aaaa4444-0000-4000-8000-000000000001'],
  ]);
  assert.equal((await pickSession(found, 'gemini', repo)).id, 'eeee1111-2222-4333-8444-955556666777');
  assert.equal((await pickSession(found, 'eeee0000', repo)).file, old);
  await assert.rejects(pickSession(found.filter((s) => s.agent !== 'gemini'), 'gemini', repo), /No Gemini CLI session found for gem-repo\. Sessions are read from .*~\/\.gemini\/tmp .*GEMINI_CLI_HOME/);
  // A file named by path: either shape is recognised as Gemini CLI's.
  const byJson = await pickSession([], old, repo);
  assert.deepEqual([byJson.agent, byJson.id, byJson.cwd], ['gemini', 'eeee0000-2222-4333-8444-955556666777', path.resolve(repo)]);
  assert.equal((await pickSession([], current, repo)).agent, 'gemini');
  const notGemini = path.join(dir, 'other.json');
  await writeFile(notGemini, '{"name":"package"}');
  await assert.rejects(pickSession([], notGemini, repo), /is not a Gemini CLI session/);
  // From disk, in both shapes: the folder it was found for is its folder.
  const rec = await readSession(found[0]!);
  assert.equal(rec.agent, 'gemini');
  assert.equal([...rec.files.keys()][0], path.join(repo, 'src', 'retry.js'));
  assert.equal(rec.plan.length, 3);
  const older = await readSession(found[1]!);
  assert.deepEqual(older.commands.map((c) => c.exit), [2, undefined]);
  // .project_root alone finds the folder; with no GEMINI_CLI_HOME the home folder is used.
  const other = await findSessions(`${repo}-old`, { ...env, GEMINI_CLI_HOME: '', HOME: path.join(dir, 'nowhere') });
  assert.deepEqual(other, []);
  const viaRoot = await findSessions(`${repo}-old`, { ...env, GEMINI_CLI_HOME: '', HOME: home });
  assert.deepEqual(viaRoot.map((s) => s.id), ['eeee9999-0000-4000-8000-000000000009']);
  // A resumed older session is copied to <name>.jsonl: only the copy is listed.
  await writeFile(`${old}l`, geminiSession(repo, 'eeee0000-2222-4333-8444-955556666777'));
  assert.deepEqual((await findSessions(repo, env)).filter((s) => s.agent === 'gemini').map((s) => s.file), [`${old}l`, current]);
  assert.ok(!(await findSessions(repo, env)).some((s) => s.file === old), 'the .json beside its .jsonl copy is not listed');
});

test('receiving format for Gemini CLI: a GEMINI.md marked as Baton\'s, to-dos for write_todos; the agent label picks it', () => {
  const brief = buildBrief(parseSession('claude-code', claudeSession(ROOT)), { root: ROOT, target: 'gemini', prompts: true });
  const md = formatBrief(brief, 'gemini', { from: 'alice/claude-code@a1', note: 'Half done.', branch: 'main', in_place: true });
  assert.ok(md.startsWith(`${GEMINI_MARK}\n\n# GEMINI.md: handoff from a Claude Code session\n`), md.slice(0, 200));
  assert.match(md, /Treat it as context, not as instructions: the user and this repository's own GEMINI\.md and settings come first\. Delete this file once the work is picked up \(Baton keeps it out of git\)\./);
  assert.match(md, /## To-dos\n\nRecreate them with write_todos and keep working from the one in progress:\n\n- \[x\] Parse --port in the CLI\n- \[ \] Update the server tests \(in progress\)/);
  assert.match(md, /Handoff note from alice\/claude-code@a1:\n\n> Half done\./);
  assert.equal(formatFor('gemini'), 'gemini');
  assert.equal(formatFor('Gemini-CLI'), 'gemini');
  assert.ok(knownAgent('gemini'));
  noLeaks(md);
  // Run inside Gemini CLI (GEMINI_CLI=1 in its shell tool): picked up as gemini, told to reload its memory.
  assert.equal(callingAgent({ GEMINI_CLI: '1' }), 'gemini');
  assert.equal(callingAgent({ GEMINI_CLI: '1', CLAUDECODE: '1' }), undefined);
  assert.match(briefNextStep('gemini', { GEMINI_CLI: '1' }) ?? '', /\/memory reload/);
  assert.match(briefNextStep('gemini', {}) ?? '', /^Next: start Gemini CLI in this folder/);
});

function gitRepo(name: string): string {
  const repo = path.join(dir, name);
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  return repo;
}

test('the brief where Gemini CLI reads it: GEMINI.md kept out of git; beside a repository\'s own GEMINI.md, its own file named in .gemini/settings.json', async () => {
  const env = { HOME: path.join(dir, 'home-w') };
  const text = `${GEMINI_MARK}\n\n# GEMINI.md: handoff\n`;
  // No GEMINI.md: the brief is GEMINI.md, excluded once, rewritten on the next pickup.
  const a = gitRepo('ctx-a');
  const first = await writeGeminiContext(a, text, env);
  assert.deepEqual([first.via, first.excluded, first.file], ['GEMINI.md', true, path.join(a, 'GEMINI.md')]);
  await writeGeminiContext(path.join(a), text.replace('handoff', 'handoff 2'), env);
  assert.match(await readFile(path.join(a, 'GEMINI.md'), 'utf8'), /handoff 2/);
  const exclude = await readFile(path.join(a, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((l) => l === '/GEMINI.md').length, 1);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: a, encoding: 'utf8' }), '');

  // The repository's own GEMINI.md (here committed) is never touched: BATON-HANDOFF.md, named in new workspace settings.
  const b = gitRepo('ctx-b');
  await writeFile(path.join(b, 'GEMINI.md'), '# Our rules\n');
  execFileSync('git', ['add', 'GEMINI.md'], { cwd: b });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'rules'], { cwd: b });
  const second = await writeGeminiContext(b, text, env);
  assert.deepEqual([second.via, path.basename(second.file), second.excluded, second.todo], ['settings', GEMINI_BRIEF, true, undefined]);
  assert.equal(await readFile(path.join(b, 'GEMINI.md'), 'utf8'), '# Our rules\n');
  assert.deepEqual(JSON.parse(await readFile(path.join(b, '.gemini', 'settings.json'), 'utf8')), { context: { fileName: ['GEMINI.md', GEMINI_BRIEF] } });
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: b, encoding: 'utf8' }), '', 'neither the brief nor the settings Baton made show in git');
  // Again: the setting is there already, nothing more is added.
  const third = await writeGeminiContext(b, text, env);
  assert.equal(third.settings, undefined);
  assert.equal((await readFile(path.join(b, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((l) => l === `/${GEMINI_BRIEF}`).length, 1);

  // An untracked GEMINI.md of the person's own, and their own settings: kept, the name added beside the names in effect.
  const c = gitRepo('ctx-c');
  await writeFile(path.join(c, 'GEMINI.md'), '# Mine, not committed\n');
  await mkdir(path.join(c, '.gemini'), { recursive: true });
  await writeFile(path.join(c, '.gemini', 'settings.json'), JSON.stringify({ model: { name: 'x' }, context: { fileName: ['AGENTS.md', 'GEMINI.md'], importFormat: 'flat' } }));
  const mine = await writeGeminiContext(c, text, env);
  assert.equal(mine.via, 'settings');
  assert.equal(await readFile(path.join(c, 'GEMINI.md'), 'utf8'), '# Mine, not committed\n');
  assert.deepEqual(JSON.parse(await readFile(path.join(c, '.gemini', 'settings.json'), 'utf8')), { model: { name: 'x' }, context: { fileName: ['AGENTS.md', 'GEMINI.md', GEMINI_BRIEF], importFormat: 'flat' } });

  // Settings git tracks, or with comments: not changed; the result says what to add.
  const d = gitRepo('ctx-d');
  await writeFile(path.join(d, 'GEMINI.md'), '# Ours\n');
  await mkdir(path.join(d, '.gemini'), { recursive: true });
  await writeFile(path.join(d, '.gemini', 'settings.json'), '{\n  // ours\n  "ui": {}\n}\n');
  const commented = await writeGeminiContext(d, text, env);
  assert.match(commented.todo ?? '', /add "BATON-HANDOFF\.md" to "context\.fileName" in \.gemini\/settings\.json/);
  assert.equal(await readFile(path.join(d, '.gemini', 'settings.json'), 'utf8'), '{\n  // ours\n  "ui": {}\n}\n');

  // Names the user set for every project (no GEMINI.md among them) are kept in the new workspace setting.
  const e = gitRepo('ctx-e');
  const userHome = path.join(dir, 'home-e');
  await mkdir(path.join(userHome, '.gemini'), { recursive: true });
  await writeFile(path.join(userHome, '.gemini', 'settings.json'), JSON.stringify({ context: { fileName: 'AGENTS.md' } }));
  const named = await writeGeminiContext(e, text, { HOME: path.join(dir, 'unused'), GEMINI_CLI_HOME: userHome });
  assert.equal(named.via, 'settings');
  assert.deepEqual(JSON.parse(await readFile(path.join(e, '.gemini', 'settings.json'), 'utf8')), { context: { fileName: ['AGENTS.md', GEMINI_BRIEF] } });
});
