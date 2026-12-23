import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, JANUS_APPEND, JANUS_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { configFile, janusConfigDir, CLIENTS, CLIENT_NAMES, GLOBAL_CLIENTS } from '../src/connect.js';
import { briefNextStep, callingAgent, writeJanusContext } from '../src/handoff.js';
import { findJanusSessions, janusAgentDir, janusFolderName, janusHeader, janusHome, janusSessionDir, janusSessionFile, parseJanusSession } from '../src/janus-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { PI_FORK_ID, PI_ID, at, piForkStory, piLines, piParentStory, piStory, piV1Story, writePiSession } from './pi-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * Janus sessions (janus-sh/Janus v0.3.2, the pi engine under Janus's home ~/.janus and its .janus folder), and the brief
 * written where Janus reads project instructions: the agent dir ($JANUS_HOME/agent, JANUS_CODING_AGENT_DIR,
 * JANUS_CODING_AGENT_SESSION_DIR, the sessionDir setting, BATON_JANUS_DIR), the engine's session files read as pi's
 * (prompts, edits, bash ends, fork copies left out), the agent detected from its own process markers (JANUS_ROOT,
 * JANUS_CODING_AGENT_DIR beside the engine's PI_CODING_AGENT), the brief in `.janus/APPEND_SYSTEM.md` (fallback
 * `.baton/handoff.md`) and the MCP config (`.janus/mcp.json`, --global the agent dir's mcp.json). Every path is under a
 * temp folder; no real Janus or pi folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-janus-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; Janus's home is `<home>/.janus`, its agent dir `<home>/.janus/agent`. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; agent: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    CRUSH_GLOBAL_DATA: path.join(h, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(h, 'crush-config'),
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_QWEN_DIR: path.join(h, 'qwen'),
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, h, repo, agent: path.join(h, '.janus', 'agent') };
}

test('Janus home and agent dir: JANUS_HOME, ANUS_HOME when unset, JANUS_CODING_AGENT_DIR, BATON_JANUS_DIR, ~ expansion and win32', () => {
  const base = { HOME: '/Users/me' };
  // Default: ~/.janus and ~/.janus/agent.
  assert.equal(janusHome(base, 'darwin', '/w'), '/Users/me/.janus');
  assert.equal(janusAgentDir(base, 'darwin', '/w'), '/Users/me/.janus/agent');
  // JANUS_HOME moves both; the old name ANUS_HOME is adopted while JANUS_HOME is unset (lib/home.mjs adoptOldEnv), and JANUS_HOME wins.
  assert.equal(janusAgentDir({ ...base, JANUS_HOME: '/data/j' }, 'darwin', '/w'), '/data/j/agent');
  assert.equal(janusAgentDir({ ...base, ANUS_HOME: '/data/old' }, 'darwin', '/w'), '/data/old/agent');
  assert.equal(janusAgentDir({ ...base, JANUS_HOME: '/data/j', ANUS_HOME: '/data/old' }, 'darwin', '/w'), '/data/j/agent');
  // A tilde (what a person types) is expanded by the engine (pi's normalizePath); a relative home resolves from where janus runs.
  assert.equal(janusAgentDir({ ...base, JANUS_HOME: '~/janus-home' }, 'darwin', '/w'), '/Users/me/janus-home/agent');
  assert.equal(janusAgentDir({ ...base, JANUS_HOME: 'rel' }, 'darwin', '/w'), path.posix.resolve('/w', 'rel/agent'));
  // JANUS_CODING_AGENT_DIR (set by lib/main.mjs, or by the person) wins over the home; a relative one resolves from where janus runs.
  assert.equal(janusAgentDir({ ...base, JANUS_HOME: '/data/j', JANUS_CODING_AGENT_DIR: '/custom/agent' }, 'darwin', '/w'), '/custom/agent');
  assert.equal(janusAgentDir({ ...base, JANUS_CODING_AGENT_DIR: '~/alt' }, 'darwin', '/w'), '/Users/me/alt');
  assert.equal(janusAgentDir({ ...base, JANUS_CODING_AGENT_DIR: 'rel/agent' }, 'darwin', '/w'), '/w/rel/agent');
  // Baton's own override replaces the agent dir as given.
  assert.equal(janusAgentDir({ ...base, BATON_JANUS_DIR: '/tmp/bj', JANUS_CODING_AGENT_DIR: '/custom/agent' }, 'darwin', '/w'), '/tmp/bj');
  // Windows: the home comes from USERPROFILE, paths join with backslashes.
  assert.equal(janusAgentDir({ USERPROFILE: 'C:\\Users\\me' }, 'win32', 'C:\\w'), 'C:\\Users\\me\\.janus\\agent');
  assert.equal(janusAgentDir({ USERPROFILE: 'C:\\Users\\me', JANUS_HOME: 'D:\\j' }, 'win32', 'C:\\w'), 'D:\\j\\agent');
});

test('Janus folder name is pi engine layout: --<path without leading separator, / \\ : as ->--', () => {
  assert.equal(janusFolderName('/Users/me/app', 'darwin'), '--Users-me-app--');
  assert.equal(janusFolderName('C:\\Users\\me\\app', 'win32'), '--C--Users-me-app--');
  assert.equal(janusFolderName('/Users/me/app', 'darwin'), piFolderLike('/Users/me/app'));
});
function piFolderLike(d: string): string {
  return `--${path.posix.resolve(d).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
}

test('Janus session dir: <agent dir>/sessions, JANUS_CODING_AGENT_SESSION_DIR, the .janus/settings.json sessionDir, the agent settings.json', async () => {
  const { env, repo, agent } = await home('sessdir');
  assert.deepEqual(await janusSessionDir(repo, env, process.platform), { dir: path.join(agent, 'sessions'), custom: false });
  // The project's .janus/settings.json (not .pi's) names a folder: files directly in it, taken when their header cwd matches.
  await mkdir(path.join(repo, '.pi'), { recursive: true });
  await writeFile(path.join(repo, '.pi', 'settings.json'), JSON.stringify({ sessionDir: '/ignored/pi' }));
  assert.deepEqual(await janusSessionDir(repo, env, process.platform), { dir: path.join(agent, 'sessions'), custom: false });
  await mkdir(path.join(repo, '.janus'), { recursive: true });
  await writeFile(path.join(repo, '.janus', 'settings.json'), JSON.stringify({ sessionDir: path.join(repo, 'janus-sessions') }));
  assert.deepEqual(await janusSessionDir(repo, env, process.platform), { dir: path.join(repo, 'janus-sessions'), custom: true });
  // The agent dir's settings.json is the fallback; the project's wins over it.
  await rm(path.join(repo, '.janus', 'settings.json'));
  await mkdir(agent, { recursive: true });
  await writeFile(path.join(agent, 'settings.json'), JSON.stringify({ sessionDir: '~/janus-agent-sessions' }));
  assert.deepEqual(await janusSessionDir(repo, env, process.platform), { dir: path.join(env.HOME!, 'janus-agent-sessions'), custom: true });
  await writeFile(path.join(repo, '.janus', 'settings.json'), JSON.stringify({ sessionDir: 'rel-sessions' }));
  assert.deepEqual(await janusSessionDir(repo, env, process.platform), { dir: path.resolve(repo, 'rel-sessions'), custom: true });
  // JANUS_CODING_AGENT_SESSION_DIR (the engine's env var) wins over every setting; a tilde is expanded.
  assert.deepEqual(await janusSessionDir(repo, { ...env, JANUS_CODING_AGENT_SESSION_DIR: '~/env-sessions' }, process.platform), { dir: path.join(env.HOME!, 'env-sessions'), custom: true });
});

test('Janus sessions found and read: pi engine files under ~/.janus/agent/sessions, fork copies left out, agent janus', async () => {
  const { env, repo, agent } = await home('find');
  const story = piStory(repo);
  const file = await writePiSession(agent, repo, PI_ID, story);
  // A pi session in the same checkout (~/.pi/agent) is pi's, not Janus's.
  const piAgent = path.join(env.HOME!, '.pi', 'agent');
  const piFile = await writePiSession(piAgent, repo, PI_ID, story);
  const found = await findJanusSessions(repo, env);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.agent, 'janus');
  assert.equal(found[0]!.file, file);
  assert.equal(found[0]!.id, PI_ID);
  assert.equal(found[0]!.cwd, repo);
  // findSessions lists both agents, each under its own name.
  const all = await findSessions(repo, env);
  assert.deepEqual(all.filter((s) => s.agent === 'janus').map((s) => s.file), [file]);
  assert.deepEqual(all.filter((s) => s.agent === 'pi').map((s) => s.file), [piFile]);
  // Picked by agent name and by path (a Janus file is janus; a pi file is pi).
  const byAgent = await pickSession(all, 'janus', repo, env);
  assert.equal(byAgent.file, file);
  const byPath = await pickSession(all, file, repo, env);
  assert.equal(byPath.agent, 'janus');
  const piByPath = await pickSession([], piFile, repo, env);
  assert.equal(piByPath.agent, 'pi');
  // Read as pi's: prompts, edits and bash ends; the agent is janus.
  const rec = await readSession(byAgent, env);
  assertStory(rec, repo, 'janus');
  // parseSession('janus', ...) is the same reader.
  assertStory(parseSession('janus', piLines(story), repo), repo, 'janus');
  assertStory(parseJanusSession(piLines(story), repo), repo, 'janus');
  assertStory(parseSession('pi', piLines(story), repo), repo, 'pi');
  // A version 1 linear file and a /fork copy (parent's entries skipped) read the same for Janus.
  const v1 = await writePiSession(agent, repo, '22222222-2222-4333-8444-555555555502', piV1Story(repo), { file: path.join(agent, 'sessions', janusFolderName(repo), `${at(0).replace(/[:.]/g, '-')}_v1.jsonl`) });
  const v1rec = await readSession((await findJanusSessions(repo, env)).find((s) => s.file === v1)!, env);
  assert.equal(v1rec.agent, 'janus');
  assert.deepEqual([...v1rec.files.values()], ['edited']);
  assert.deepEqual(v1rec.commands, [{ command: 'npm test', failed: true, exit: 2 }]);
  const parentFile = await writePiSession(agent, repo, '11111111-2222-4333-8444-555555555501', piParentStory(repo));
  const forkFile = await writePiSession(agent, repo, PI_FORK_ID, piForkStory(repo, parentFile));
  const forkRec = await readSession({ agent: 'janus', id: PI_FORK_ID, file: forkFile, modified: 0, cwd: repo }, env);
  assert.equal(forkRec.agent, 'janus');
  // Only the fork's own turn: the parent's copied edit is not counted again.
  assert.deepEqual([...forkRec.files.keys()].map((f) => rel(repo, f)), ['docs.md']);
  // The header and the named-file lookup.
  assert.deepEqual(await janusHeader(file), { version: 3, id: PI_ID, cwd: repo });
  assert.deepEqual(await janusSessionFile(file, env), { id: PI_ID, cwd: repo });
  // A file outside any Janus sessions folder is not claimed by Janus (pi's reader takes it).
  const elsewhere = path.join(repo, 'copy.jsonl');
  await writeFile(elsewhere, piLines(story));
  assert.equal(await janusSessionFile(elsewhere, env), undefined);
});

function assertStory(rec: SessionRecord, repo: string, agent: 'pi' | 'janus'): void {
  assert.equal(rec.agent, agent);
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.', 'Go on, ask me what you need.']);
  assert.deepEqual(rec.plan, []);
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [['greet.js', 'edited'], ['test/trim.test.js', 'edited']],
  );
  assert.deepEqual(rec.commands.slice(0, 4), [
    { command: 'node test.js', failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'npm run build', failed: true },
    { command: 'npm run lint -- --fix', failed: false, unrecorded: true },
  ]);
  assert.deepEqual(rec.commands.slice(4), [
    { command: 'npm run serve', failed: true },
    { command: 'npm run e2e', failed: false, unrecorded: true },
  ]);
  assert.deepEqual(rec.questions, ['Should test.js trim GREETING too?']);
}

test('Janus custom session folder ($JANUS_CODING_AGENT_SESSION_DIR / sessionDir): flat files taken only when header cwd is the checkout', async () => {
  const { env, repo, agent } = await home('custom');
  const custom = path.join(env.HOME!, 'my-janus-sessions');
  const other = path.join(env.HOME!, 'other-app');
  await mkdir(other, { recursive: true });
  // Files directly in the named folder: both checkouts' sessions side by side.
  const mine = await writePiSession(agent, repo, PI_ID, piStory(repo), { file: path.join(custom, `2026-12-20T10-00-00-000Z_${PI_ID}.jsonl`) });
  await writePiSession(agent, other, '33333333-2222-4333-8444-555555555503', piStory(other), { file: path.join(custom, '2026-12-20T10-00-00-000Z_other.jsonl') });
  const e = { ...env, JANUS_CODING_AGENT_SESSION_DIR: custom };
  assert.deepEqual((await findJanusSessions(repo, e)).map((s) => s.file), [mine]);
  assert.deepEqual(await janusSessionFile(mine, e), { id: PI_ID, cwd: repo });
});

test('Janus edges: an empty or junk session file is skipped, a header-only file reads as an empty record, a missing home lists nothing, a symlinked checkout finds the same sessions, junk settings are ignored, win32 forms', async () => {
  const { env, h, repo, agent } = await home('edges');
  const dir = path.join(agent, 'sessions', janusFolderName(repo));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, '2026-12-23T00-00-00_empty.jsonl'), '');
  await writeFile(path.join(dir, '2026-12-23T00-00-01_junk.jsonl'), 'not json\n');
  const header = path.join(dir, '2026-12-23T00-00-02_header.jsonl');
  await writeFile(header, JSON.stringify({ type: 'session', version: 3, id: 'jan-hdr', timestamp: '2026-12-23T00:00:00Z', cwd: repo }) + '\n');
  await writeFile(path.join(agent, 'settings.json'), 'not json');
  const found = (await findSessions(repo, env)).filter((s) => s.agent === 'janus');
  assert.deepEqual(found.map((s) => [s.id, s.file, s.cwd]), [['jan-hdr', header, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.agent, 'janus');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, []);

  const link = path.join(h, 'app-link');
  await symlink(repo, link);
  assert.deepEqual((await findSessions(link, env)).filter((s) => s.agent === 'janus').map((s) => s.id), ['jan-hdr']);

  const none = path.join(h, 'none');
  assert.deepEqual((await findSessions(repo, { ...env, HOME: none, USERPROFILE: none, BATON_JANUS_DIR: path.join(none, 'janus'), JANUS_HOME: undefined, ANUS_HOME: undefined })).filter((s) => s.agent === 'janus'), []);

  // win32 path forms: relative homes and agent dirs resolve from the cwd given, with path.win32.
  assert.equal(janusHome({ USERPROFILE: 'C:\\Users\\me', JANUS_HOME: 'rel' }, 'win32', 'C:\\w'), 'C:\\w\\rel');
  assert.equal(janusAgentDir({ USERPROFILE: 'C:\\Users\\me', JANUS_CODING_AGENT_DIR: 'rel' }, 'win32', 'C:\\w'), 'C:\\w\\rel');
  assert.equal(janusFolderName('C:\\Users\\me\\app', 'win32'), '--C--Users-me-app--');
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

test('brief for Janus: formatFor, knownAgent, formatBrief (pi format, .janus names), writeJanusContext to .janus/APPEND_SYSTEM.md or fallback', async () => {
  const { env } = await home('brief');
  const repo = gitRepo('jb-a');
  assert.equal(formatFor('janus'), 'janus');
  assert.equal(formatFor('Janus'), 'janus');
  assert.equal(formatFor('janus-sh'), 'janus');
  assert.equal(formatFor('pi'), 'pi');
  assert.ok(knownAgent('janus'));
  assert.deepEqual([JANUS_APPEND, JANUS_FALLBACK], ['.janus/APPEND_SYSTEM.md', '.baton/handoff.md']);
  const rec = parseJanusSession(piLines(piStory(repo)), repo);
  const brief = buildBrief(rec, { root: repo, target: 'janus', prompts: true });
  const text = formatBrief(brief, 'janus', { from: 'bob/pi@box' });
  assert.ok(text.includes('# Handoff from a Janus session, for Janus'));
  assert.ok(text.includes('Picked up from bob/pi@box'));
  assert.ok(text.includes(HANDOFF_MARK));
  assert.ok(text.includes('.janus/APPEND_SYSTEM.md'));
  // Janus (the pi engine) keeps no to-do list: a plan from another agent's handoff is given as the steps it had in mind.
  const other = buildBrief(parseSession('claude-code', claudeSession(repo)), { root: repo, target: 'janus', prompts: true });
  const fromClaude = formatBrief(other, 'janus', { from: 'pat/claude-code@m1' });
  assert.match(fromClaude, /# Handoff from a Claude Code session, for Janus\n/);
  assert.match(fromClaude, /## Plan\n\nJanus keeps no to-do list; the steps the previous agent had in mind:\n\n- \[x\] Parse --port in the CLI/);
  noLeaks(text);
  // parseBrief reads the rendered session block back as a handoff with the session's agent.
  const parsed = parseBrief(renderBriefSection(brief));
  assert.ok(parsed);
  assert.equal(parsed!.agent, 'janus');

  // Write where Janus reads it: .janus/APPEND_SYSTEM.md, kept out of git.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Ours\n');
  commit(repo, 'AGENTS.md');
  const r = await writeJanusContext(repo, text);
  assert.equal(r.file, path.join(repo, '.janus', 'APPEND_SYSTEM.md'));
  assert.equal(r.via, 'append');
  assert.equal(r.excluded, true);
  assert.equal(await readFile(r.file, 'utf8'), text);
  assert.ok((await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8')).includes('.janus/APPEND_SYSTEM.md'));
  assert.equal(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' }), '', 'the brief is not a change git sees');
  // A second resume rewrites it; the repository's own files stay as they are.
  await writeJanusContext(repo, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(path.join(repo, '.janus', 'APPEND_SYSTEM.md'), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Ours\n');

  // The person's own .janus/APPEND_SYSTEM.md (any case) is left as it is: the brief goes to .baton/handoff.md.
  const repo2 = gitRepo('jb-b');
  await mkdir(path.join(repo2, '.JANUS'), { recursive: true });
  await writeFile(path.join(repo2, '.JANUS', 'Append_System.md'), 'my own instructions\n');
  const r2 = await writeJanusContext(repo2, text);
  assert.equal(r2.via, 'file');
  assert.equal(r2.file, path.join(repo2, '.baton', 'handoff.md'));
  assert.equal(await readFile(path.join(repo2, '.JANUS', 'Append_System.md'), 'utf8'), 'my own instructions\n');
  // A tracked .janus/APPEND_SYSTEM.md is not ours to change either.
  const repo3 = gitRepo('jb-c');
  await mkdir(path.join(repo3, '.janus'), { recursive: true });
  await writeFile(path.join(repo3, '.janus', 'APPEND_SYSTEM.md'), text);
  commit(repo3, '.janus/APPEND_SYSTEM.md');
  const r3 = await writeJanusContext(repo3, text + '\nmore');
  assert.equal(r3.via, 'file');
  assert.equal(r3.file, path.join(repo3, '.baton', 'handoff.md'));
  // From a folder inside the repository: the repository's top, where Janus starts.
  await mkdir(path.join(repo, 'src'), { recursive: true });
  assert.equal((await writeJanusContext(path.join(repo, 'src'), text)).file, path.join(repo, '.janus', 'APPEND_SYSTEM.md'));

  // Calling agent: Janus sets JANUS_ROOT / JANUS_CODING_AGENT_DIR; the pi engine under it still sets PI_CODING_AGENT=true.
  assert.equal(callingAgent({ JANUS_ROOT: '/lib/janus', PI_CODING_AGENT: 'true', AI_AGENT: 'pi' }), 'janus');
  assert.equal(callingAgent({ JANUS_CODING_AGENT_DIR: '/x/agent', PI_CODING_AGENT: 'true' }), 'janus');
  assert.equal(callingAgent({ PI_CODING_AGENT: 'true', AI_AGENT: 'pi' }), 'pi');
  // briefNextStep: inside Janus it says /reload; in a terminal it says start janus and trust the project.
  assert.ok(briefNextStep('janus', { JANUS_ROOT: '/x', PI_CODING_AGENT: 'true' })!.includes('/reload'));
  const next = briefNextStep('janus', {})!;
  assert.ok(next.includes('start janus'));
  assert.ok(next.includes(JANUS_APPEND));
  assert.ok(next.includes(JANUS_FALLBACK));
  void env;
});

test('mcp-config --client janus: project .janus/mcp.json, --global the agent dir mcp.json (JANUS_HOME, ANUS_HOME, JANUS_CODING_AGENT_DIR, ~ expansion)', () => {
  assert.ok((CLIENTS as readonly string[]).includes('janus'));
  assert.equal(CLIENT_NAMES.janus, 'Janus');
  assert.ok(GLOBAL_CLIENTS.includes('janus'));
  const homeDir = '/Users/me';
  const opts = (global: boolean) => ({ global, home: homeDir, env: { HOME: homeDir } as Record<string, string | undefined> });
  const input = { platform: 'darwin' as const, project: '/work/app' };
  assert.equal(configFile('janus', input, opts(false)), '/work/app/.janus/mcp.json');
  assert.equal(configFile('janus', input, opts(true)), '/Users/me/.janus/agent/mcp.json');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { JANUS_HOME: '/data/j' }), '/data/j/agent');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { ANUS_HOME: '/data/old' }), '/data/old/agent');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { JANUS_HOME: '/data/j', ANUS_HOME: '/data/old' }), '/data/j/agent');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { JANUS_HOME: '~/jh' }), '/Users/me/jh/agent');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { JANUS_HOME: 'rel' }), '/work/app/rel/agent');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { JANUS_HOME: '/data/j', JANUS_CODING_AGENT_DIR: '/custom/a' }), '/custom/a');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { JANUS_CODING_AGENT_DIR: '~/alt' }), '/Users/me/alt');
  assert.equal(janusConfigDir(path.posix, homeDir, '/work/app', { BATON_JANUS_DIR: '/tmp/bj', JANUS_CODING_AGENT_DIR: '/custom/a' }), '/tmp/bj');
  assert.equal(configFile('janus', { platform: 'win32', project: 'C:\\work\\app' }, { global: true, home: 'C:\\Users\\me', env: { USERPROFILE: 'C:\\Users\\me', JANUS_HOME: 'D:\\jh' } }), 'D:\\jh\\agent\\mcp.json');
});
