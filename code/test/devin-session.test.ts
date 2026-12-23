import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DEVIN_FALLBACK, DEVIN_RULES, HANDOFF_MARK, buildBrief, formatBrief, formatFor, knownAgent } from '../src/brief.js';
import { CLIENTS, CLIENT_NAMES, DEVIN_KEEP, GLOBAL_CLIENTS, configFile, devinConfigDir, entryFor, runConnect, type ConnectInput } from '../src/connect.js';
import { briefNextStep, writeDevinContext } from '../src/handoff.js';
import { devinCliDir, devinDataDir, devinDatabaseFile, devinSessionAt, devinSessionsDir, findDevinSessions, parseDevinSession, readDevinSession } from '../src/devin-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { DEVIN_ID, DEVIN_SECOND_ID, devinStory, writeDevinDb, writeDevinSession } from './devin-fixtures.js';
import { LEAKS } from './session-fixtures.js';

/**
 * Devin CLI sessions (npm `devin` 3000.18.2: `<data>/cli/sessions/<id>/log.jsonl` with meta.json, or `<data>/cli/sessions.db`
 * with its sessions and message_nodes tables), the brief written to `.devin/rules/baton-handoff.md` (trigger: always_on;
 * fallback .baton/handoff.md), and the MCP config (.devin/mcp_config.local.json in the project, or --global
 * ~/.config/devin/mcp_config.json). Every path is under a temp folder; no real ~/.local/share/devin or ~/.config/devin is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);
const noWriter = (await import('./opencode-fixtures.js')).sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false;

function noLeaks(text: string): void {
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
  for (const leak of ['LEAK-SYSTEM', 'LEAK-REASONING', 'LEAK-TOOL-OUTPUT', 'LEAK-REMINDER', 'LEAK-FILE-BODY', 'LEAK-READ']) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-devin-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home whose Devin data folder is `<home>/devin` (BATON_DEVIN_DIR) and nothing else of any agent's. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; devin: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    BATON_DEVIN_DIR: path.join(h, 'devin'),
    BATON_DEVIN_CONFIG_DIR: path.join(h, 'devin-config'),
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
    BATON_OPENCODE_DIR: path.join(h, 'opencode'),
    BATON_KIMI_DIR: path.join(h, 'kimi'),
    BATON_CODEWHALE_DIR: path.join(h, 'codewhale'),
    BATON_FREEHAND_DIR: path.join(h, 'freehand'),
    BATON_CODEBUFF_DIR: path.join(h, 'codebuff'),
    BATON_FORGE_DIR: path.join(h, 'forge'),
    BATON_OPENHANDS_DIR: path.join(h, 'openhands'),
    BATON_VIBE_DIR: path.join(h, 'vibe'),
    BATON_OI_DIR: path.join(h, 'oi'),
    BATON_AMAZONQ_DIR: path.join(h, 'amazonq'),
    BATON_DEEPCODE_DIR: path.join(h, 'deepcode'),
    BATON_MIMOCODE_DIR: path.join(h, 'mimocode'),
    BATON_OMP_DIR: path.join(h, 'omp'),
    BATON_PI_DIR: path.join(h, 'pi'),
    BATON_JCODE_DIR: path.join(h, 'jcode'),
    BATON_JANUS_DIR: path.join(h, 'janus'),
    BATON_REASONIX_DIR: path.join(h, 'reasonix'),
    BATON_QODER_DIR: path.join(h, 'qoder'),
    BATON_QODERCN_DIR: path.join(h, 'qodercn'),
  };
  return { env, h, repo, devin: env.BATON_DEVIN_DIR! };
}

const asLog = (cwd: string, nodes = devinStory(cwd)): string =>
  nodes.map((n, i) => JSON.stringify({ kind: 'node', at: 1798000000 + i * 2, node: n })).join('\n') + '\n';

test('a Devin CLI session: prompts (is_user_input only), todo_write and update_plan, edits/writes/apply_patch, exec exit codes, open ask_user_question; reasoning, outputs, file bodies and compaction copies never read', async () => {
  const cwd = path.join(dir, 'parse', 'app');
  // Root-relative: resolved against the repo (on Windows that picks the repo's drive).
  const outside = path.resolve(cwd, '/elsewhere/notes.txt');
  const rec: SessionRecord = parseSession('devin', asLog(cwd, devinStory(cwd, outside)), cwd);
  assert.equal(rec.agent, 'devin');
  assert.deepEqual(rec.prompts, [
    'Add a --port flag to the server, default 8080, and make the tests pass.',
    'Also keep the old behaviour behind a flag.',
  ]);
  // Last plan wins: update_plan replaced todo_write.
  assert.equal(rec.planTool, 'update_plan');
  assert.deepEqual(rec.plan, [
    { step: 'Keep the old behaviour behind a flag', status: 'in_progress' },
    { step: 'Run the full test suite', status: 'pending' },
  ]);
  // Files: edit, write, apply_patch (Add / Update / Delete); the failed edit and the read never count.
  assert.deepEqual([...rec.files.keys()].map((f) => rel(cwd, f)), ['src/server.js', 'src/port.js', outside, 'src/patch.js', 'src/old.js']);
  assert.equal(rec.files.get(path.join(cwd, 'src/server.js')), 'edited');
  assert.equal(rec.files.get(path.join(cwd, 'src/port.js')), 'created');
  assert.equal(rec.files.get(path.join(cwd, 'src/patch.js')), 'created');
  assert.equal(rec.files.get(path.join(cwd, 'src/old.js')), 'deleted');
  assert.equal(rec.files.get(outside), 'created');
  // Commands: text exit code, clean run, background (unrecorded), no result (unrecorded), metadata exit code.
  assert.deepEqual(rec.commands, [
    { command: 'npm test', failed: true, exit: 1 },
    { command: 'npm run lint', failed: false },
    { command: 'npm run watch', failed: false, unrecorded: true },
    { command: 'npm run build', failed: false, unrecorded: true },
    { command: 'npm run typecheck', failed: true, exit: 2 },
  ]);
  // Open questions: the unanswered ask_user_question and the last assistant text; the answered one is closed.
  assert.deepEqual(rec.questions, ['Which port range is allowed here?', 'Which flag name do you prefer?']);
  assert.equal(rec.toolCalls, 16);
  // The brief never carries reasoning, outputs, file bodies, injected context or the system prompt.
  const brief = formatBrief(buildBrief(rec, { root: cwd }), 'devin', { from: 'alice/claude-code@laptop' });
  noLeaks(brief);
  assert.match(brief, /`src\/server\.js` \(edited\)/);
  assert.match(brief, /`npm test` \(exit 1\)/);
  assert.match(brief, /Which port range is allowed here\?/);
  assert.match(brief, /Which flag name do you prefer\?/);
});

test('Devin CLI logs: empty and junk files give an empty record; torn lines and other kinds are skipped; compaction copies (same message_id) are read once', () => {
  assert.deepEqual(parseDevinSession('', '/p').prompts, []);
  assert.deepEqual(parseDevinSession('\nnot json\n{"kind":"node"\n', '/p').prompts, []);
  assert.deepEqual(parseDevinSession('{"kind":"head","at":1}\n{"kind":"node","node":{}}\n', '/p').prompts, []);
  const copy = (id: string) => ({ kind: 'node', at: 1, node: { id: 1, parent_id: null, metadata: null, message: { message_id: id, role: 'user', content: 'hello', metadata: { is_user_input: true } } } });
  assert.deepEqual(parseDevinSession(`${JSON.stringify(copy('m1'))}\n${JSON.stringify(copy('m1'))}\n`).prompts, ['hello']);
  // A system prefix node (compaction's system block) is skipped.
  const sys = { kind: 'node', at: 1, node: { id: 0, parent_id: null, metadata: { is_system_prefix: true }, message: { message_id: 's1', role: 'user', content: 'x', metadata: { is_user_input: true } } } };
  assert.deepEqual(parseDevinSession(JSON.stringify(sys)).prompts, []);
});

test('Devin CLI paths: data folder (BATON_DEVIN_DIR, DEVIN_SESSIONS_DIR, XDG_DATA_HOME, LOCALAPPDATA), cli folder, sessions and sessions.db, posix and win32', () => {
  // BATON_DEVIN_DIR wins and is resolved.
  assert.equal(devinDataDir({ BATON_DEVIN_DIR: '/x/devin', DEVIN_SESSIONS_DIR: '/y', XDG_DATA_HOME: '/z' }, 'darwin'), '/x/devin');
  assert.equal(devinCliDir({ BATON_DEVIN_DIR: '/x/devin' }, 'darwin'), '/x/devin/cli');
  assert.equal(devinSessionsDir({ BATON_DEVIN_DIR: '/x/devin' }, 'darwin'), '/x/devin/cli/sessions');
  assert.equal(devinDatabaseFile({ BATON_DEVIN_DIR: '/x/devin' }, 'darwin'), '/x/devin/cli/sessions.db');
  // DEVIN_SESSIONS_DIR (the CLI's own override) is the base data folder, the cli folder below it.
  assert.equal(devinDataDir({ DEVIN_SESSIONS_DIR: '/custom', HOME: '/h' }, 'linux'), '/custom');
  assert.equal(devinDatabaseFile({ DEVIN_SESSIONS_DIR: '/custom', HOME: '/h' }, 'linux'), '/custom/cli/sessions.db');
  // XDG_DATA_HOME on macOS and Linux; ~/.local/share otherwise.
  assert.equal(devinDataDir({ XDG_DATA_HOME: '/d', HOME: '/h' }, 'darwin'), '/d/devin');
  assert.equal(devinDataDir({ HOME: '/h' }, 'linux'), '/h/.local/share/devin');
  assert.equal(devinDataDir({ HOME: '/h', XDG_DATA_HOME: '' }, 'darwin'), '/h/.local/share/devin');
  // win32: %LOCALAPPDATA%\devin, else ~\AppData\Local\devin; paths use backslashes.
  assert.equal(devinDataDir({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', USERPROFILE: 'C:\\Users\\u' }, 'win32'), 'C:\\Users\\u\\AppData\\Local\\devin');
  assert.equal(devinDatabaseFile({ USERPROFILE: 'C:\\Users\\u' }, 'win32'), 'C:\\Users\\u\\AppData\\Local\\devin\\cli\\sessions.db');
  assert.equal(devinSessionsDir({ LOCALAPPDATA: 'C:\\L' }, 'win32'), 'C:\\L\\devin\\cli\\sessions');
});

test('Devin CLI sessions on disk: the folder store (meta.json + log.jsonl) and the SQLite store (sessions.db), matched by working_directory (real path, inside a folder), hidden skipped, newest first; explicit paths picked', async (t) => {
  const { env, repo, devin } = await home('disk');
  const other = path.join(dir, 'disk', 'other');
  await mkdir(other, { recursive: true });
  await writeDevinSession(devin, repo, DEVIN_ID, devinStory(repo), { last_activity_at: 1798000300 });
  await writeDevinSession(devin, other, DEVIN_SECOND_ID, devinStory(other), { last_activity_at: 1798000900 });
  // A hidden session and a folder with no log are not listed.
  await writeDevinSession(devin, repo, 'hidden-one', devinStory(repo), { hidden: true });
  await mkdir(path.join(devin, 'cli', 'sessions', 'empty-one'), { recursive: true });
  await writeFile(path.join(devin, 'cli', 'sessions', 'empty-one', 'meta.json'), JSON.stringify({ v: 1, id: 'empty-one', working_directory: repo }));

  const found = await findDevinSessions(repo, env);
  assert.deepEqual(found.sessions.map((s) => s.id), [DEVIN_ID]);
  assert.equal(found.sessions[0]!.agent, 'devin');
  assert.equal(found.sessions[0]!.cwd, repo);
  assert.equal(found.sessions[0]!.modified, 1798000300 * 1000);
  // Sessions inside the checkout match too.
  const nested = await findDevinSessions(path.join(dir, 'disk'), env);
  assert.deepEqual(nested.sessions.map((s) => s.id).sort(), [DEVIN_ID, DEVIN_SECOND_ID].sort());
  // findSessions sees them as Devin's; pickSession by agent and by path.
  const all = await findSessions(repo, env);
  const devinSessions = all.filter((s) => s.agent === 'devin');
  assert.deepEqual(devinSessions.map((s) => s.id), [DEVIN_ID]);
  const picked = await pickSession(all, 'devin', repo, env);
  assert.equal(picked.id, DEVIN_ID);
  const rec = await readSession(picked, env);
  assert.equal(rec.agent, 'devin');
  assert.equal(rec.prompts.length, 2);
  assert.equal(rec.cwd, repo);
  // An explicit log.jsonl path, its meta.json, and a file outside the store.
  const log = path.join(devin, 'cli', 'sessions', DEVIN_ID, 'log.jsonl');
  assert.deepEqual(await devinSessionAt(log, env), { id: DEVIN_ID, cwd: repo });
  assert.deepEqual(await devinSessionAt(path.join(path.dirname(log), 'meta.json'), env), { id: DEVIN_ID, cwd: repo });
  assert.equal(await devinSessionAt(path.join(dir, 'elsewhere.log.jsonl'), env), undefined);
  const byPath = await pickSession(all, log, repo, env);
  assert.equal(byPath.agent, 'devin');
  assert.equal((await readSession(byPath, env)).id, DEVIN_ID);
  // A symlinked checkout is found through its real path.
  const link = path.join(dir, 'disk', 'app-link');
  await (await import('node:fs/promises')).symlink(repo, link);
  const viaLink = await findDevinSessions(link, env);
  assert.deepEqual(viaLink.sessions.map((s) => s.id), [DEVIN_ID]);

  if (noWriter) return t.skip(noWriter);
  // The SQLite store: <data>/cli/sessions.db, its sessions and message_nodes rows.
  const dbHome = await home('db');
  const db = await writeDevinDb(dbHome.devin, dbHome.repo, 'stellar-neon', devinStory(dbHome.repo));
  assert.ok(db);
  await writeDevinDb(dbHome.devin, dbHome.repo, 'hidden-db', devinStory(dbHome.repo), { hidden: true });
  const dbFound = await findDevinSessions(dbHome.repo, dbHome.env);
  assert.deepEqual(dbFound.sessions.map((s) => s.id), ['stellar-neon']);
  assert.equal(dbFound.sessions[0]!.file, db);
  assert.equal(dbFound.sessions[0]!.modified, 1798000300 * 1000);
  const dbAll = await findSessions(dbHome.repo, dbHome.env);
  const dbPicked = await pickSession(dbAll, 'devin', dbHome.repo, dbHome.env);
  assert.equal(dbPicked.file, db);
  const dbRec = await readSession(dbPicked, dbHome.env);
  assert.deepEqual(dbRec.prompts, ['Add a --port flag to the server, default 8080, and make the tests pass.', 'Also keep the old behaviour behind a flag.']);
  assert.equal(dbRec.planTool, 'update_plan');
  assert.deepEqual(dbRec.commands.map((c) => [c.command, c.failed]), [['npm test', true], ['npm run lint', false], ['npm run watch', false], ['npm run build', false], ['npm run typecheck', true]]);
  assert.deepEqual(dbRec.questions, ['Which port range is allowed here?', 'Which flag name do you prefer?']);
  // The sessions.db path itself: its newest Devin session for this folder.
  const byDb = await pickSession(dbAll, db, dbHome.repo, dbHome.env);
  assert.equal(byDb.agent, 'devin');
  assert.equal(byDb.id, 'stellar-neon');
  // A missing data folder lists nothing and does not throw.
  const missing = await findDevinSessions(path.join(dir, 'nowhere'), { BATON_DEVIN_DIR: path.join(dir, 'no-such-devin') });
  assert.deepEqual(missing.sessions, []);
});

test('Devin CLI brief: format devin, .devin/rules/baton-handoff.md with trigger: always_on read with AGENTS.md (fallback .baton/handoff.md), kept out of git; no calling-agent marker', async () => {
  assert.equal(formatFor('devin'), 'devin');
  assert.equal(formatFor('Devin CLI'), 'devin');
  assert.equal(knownAgent('devin'), true);
  assert.equal(knownAgent('devin-cli'), true);
  assert.equal(knownAgent('devinx'), false);
  assert.equal(formatFor('claude-code'), 'claude-code');

  const cwd = path.join(dir, 'brief', 'app');
  const rec = parseSession('devin', asLog(cwd), cwd);
  const brief = buildBrief(rec, { root: cwd });
  const text = formatBrief(brief, 'devin', { from: 'alice/claude-code@laptop', branch: 'baton/handoff', matches: true });
  assert.ok(text.startsWith('---\ntrigger: always_on\n---\n'), text.slice(0, 80));
  assert.ok(text.includes(HANDOFF_MARK));
  assert.match(text, /# Handoff from a Devin CLI session, for Devin CLI/);
  assert.match(text, /rules \(\.devin\/rules\) and AGENTS\.md come first/);
  assert.match(text, /Recreate it with `todo_write`/);
  assert.match(text, /Keep the old behaviour behind a flag \(in progress\)/);
  assert.match(text, /Delete this file once the work is picked up/);
  noLeaks(text);

  // writeDevinContext: a git repo with its own AGENTS.md keeps it; the rule goes to .devin/rules/baton-handoff.md and is excluded.
  const repo = path.join(dir, 'brief', 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(path.join(repo, 'AGENTS.md'), '# How we work here\n');
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  execFileSync('git', ['add', 'AGENTS.md'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'own'], { cwd: repo });
  const r = await writeDevinContext(repo, text);
  assert.equal(r.via, 'rules');
  assert.equal(rel(repo, r.file), DEVIN_RULES);
  assert.equal(r.excluded, true);
  assert.deepEqual(r.beside, ['AGENTS.md']);
  const written = await readFile(path.join(repo, DEVIN_RULES), 'utf8');
  assert.ok(written.includes(HANDOFF_MARK));
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });
  assert.ok(!status.includes('.devin'), status);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# How we work here\n');
  // Running it again replaces Baton's own file (no error).
  const again = await writeDevinContext(repo, text);
  assert.equal(again.via, 'rules');
  // The person's own .devin/rules/baton-handoff.md is left alone: the brief falls back to .baton/handoff.md.
  const repo2 = path.join(dir, 'brief', 'repo2');
  await mkdir(path.join(repo2, '.devin', 'rules'), { recursive: true });
  await writeFile(path.join(repo2, '.devin', 'rules', 'baton-handoff.md'), '# my own rule\n');
  const r2 = await writeDevinContext(repo2, text);
  assert.equal(r2.via, 'file');
  assert.equal(rel(repo2, r2.file), DEVIN_FALLBACK);
  assert.equal(await readFile(path.join(repo2, '.devin', 'rules', 'baton-handoff.md'), 'utf8'), '# my own rule\n');
  // Both taken by the person's own files: an error, nothing written.
  await mkdir(path.join(repo2, '.baton'), { recursive: true });
  await writeFile(path.join(repo2, '.baton', 'handoff.md'), '# their own fallback\n');
  await assert.rejects(writeDevinContext(repo2, text), /overwrites neither/);

  // briefNextStep names Devin CLI and its rule file.
  const next = briefNextStep('devin', {}) ?? '';
  assert.match(next, /start a new Devin CLI session \(devin\)/);
  assert.match(next, new RegExp(DEVIN_RULES.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('Devin CLI mcp-config: the project\'s .devin/mcp_config.local.json and --global ~/.config/devin/mcp_config.json (%APPDATA% on Windows); JSONC comments and trailing commas kept; --write and --remove', async () => {
  assert.ok((CLIENTS as readonly string[]).includes('devin'));
  assert.equal(CLIENT_NAMES.devin, 'Devin CLI');
  assert.ok(GLOBAL_CLIENTS.includes('devin'));
  assert.deepEqual([...DEVIN_KEEP], ['env', 'disabled', 'url', 'transport', 'headers', 'oauthClientId', 'oauthClientSecret', 'oauthResource', 'oauthScopes', 'disabledTools', 'enabledTools']);
  // configFile: posix and win32, project and --global.
  assert.equal(configFile('devin', { platform: 'darwin', project: '/p' }, { home: '/h', env: {} }), '/p/.devin/mcp_config.local.json');
  assert.equal(configFile('devin', { platform: 'darwin', project: '/p' }, { home: '/h', env: {}, global: true }), '/h/.config/devin/mcp_config.json');
  assert.equal(configFile('devin', { platform: 'linux', project: '/p' }, { home: '/h', env: { XDG_CONFIG_HOME: '/x' }, global: true }), '/x/devin/mcp_config.json');
  assert.equal(configFile('devin', { platform: 'win32', project: 'C:\\p' }, { home: 'C:\\Users\\u', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } }), 'C:\\p\\.devin\\mcp_config.local.json');
  assert.equal(configFile('devin', { platform: 'win32', project: 'C:\\p' }, { home: 'C:\\Users\\u', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, global: true }), 'C:\\Users\\u\\AppData\\Roaming\\devin\\mcp_config.json');
  assert.equal(devinConfigDir(path.posix, '/h', '/p', { BATON_DEVIN_CONFIG_DIR: 'rel' }), '/p/rel');
  // entryFor: { command, args } under mcpServers.
  const input: ConnectInput = { mcp: '/mcp.js', agent: 'devin', node: 'node', nodeAbsolute: '/node/bin/node', project: '/p', platform: process.platform };
  assert.deepEqual(entryFor('devin', input), { command: 'node', args: ['/mcp.js', '--agent', 'devin'] });

  const root = path.join(dir, 'connect');
  const project = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const env: Record<string, string> = { HOME: homeDir, USERPROFILE: homeDir, APPDATA: path.join(homeDir, 'AppData', 'Roaming') };
  const run = (action: 'write' | 'remove', extra: { global?: boolean } = {}) => {
    let out = '';
    return runConnect({
      action,
      client: 'devin',
      yes: true,
      global: extra.global ?? false,
      input: { ...input, project },
      home: homeDir,
      env,
      confirm: null,
      out: (t) => { out += t; },
      claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) },
      self: 'baton',
      configFile: path.join(homeDir, '.baton', 'config.json'),
    }).then((code) => ({ code, out }));
  };
  // Project: .devin/mcp_config.local.json, JSONC (comment, trailing comma), other settings and entry keys kept.
  const projFile = path.join(project, '.devin', 'mcp_config.local.json');
  await mkdir(path.dirname(projFile), { recursive: true });
  await writeFile(projFile, `{\n  // kept: a comment\n  "settings": { "theme": "dark", },\n  "mcpServers": {\n    "other": { "command": "other", "args": ["--flag"], "disabled": true, },\n    "baton": { "command": "node", "args": ["/old.js"], "env": { "X": "1" } },\n  },\n}\n`);
  const w = await run('write');
  assert.equal(w.code, 0, w.out);
  const text = await readFile(projFile, 'utf8');
  assert.ok(text.includes('// kept: a comment'), text);
  assert.ok(text.includes('"theme": "dark",'), text);
  const parsed = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
  assert.deepEqual(parsed.mcpServers.other, { command: 'other', args: ['--flag'], disabled: true });
  assert.deepEqual(parsed.mcpServers.baton, { ...entryFor('devin', { ...input, project }), env: { X: '1' } });
  assert.match(w.out, /\.devin[/\\]mcp_config\.local\.json/);
  assert.match(w.out, /does not draw MCP Apps views/);
  const same = await run('write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  const rm = await run('remove');
  assert.equal(rm.code, 0, rm.out);
  const afterRemove = JSON.parse((await readFile(projFile, 'utf8')).replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
  assert.deepEqual(afterRemove.mcpServers, { other: { command: 'other', args: ['--flag'], disabled: true } });

  // --global: ~/.config/devin/mcp_config.json (XDG_CONFIG_HOME unset in this env).
  // ~/.config/devin/mcp_config.json; %APPDATA%\devin\mcp_config.json on Windows.
  const userFile = process.platform === 'win32'
    ? path.join(env.APPDATA!, 'devin', 'mcp_config.json')
    : path.join(homeDir, '.config', 'devin', 'mcp_config.json');
  await mkdir(path.dirname(userFile), { recursive: true });
  await writeFile(userFile, JSON.stringify({ agent: { model: 'opus' }, mcpServers: { other: { command: 'other', args: [] } } }, null, 2));
  const gw = await run('write', { global: true });
  assert.equal(gw.code, 0, gw.out);
  const gparsed = JSON.parse(await readFile(userFile, 'utf8'));
  assert.deepEqual(gparsed.agent, { model: 'opus' });
  assert.deepEqual(gparsed.mcpServers.baton, entryFor('devin', { ...input, project }));
  assert.match(gw.out, /apply to every project/);
  const gsame = await run('write', { global: true });
  assert.match(gsame.out, /nothing to change/);
  const grm = await run('remove', { global: true });
  assert.equal(grm.code, 0, grm.out);
  assert.deepEqual(JSON.parse(await readFile(userFile, 'utf8')).mcpServers, { other: { command: 'other', args: [] } });
  // A fresh project gets its .devin/mcp_config.local.json created.
  const fresh = path.join(root, 'fresh');
  await mkdir(fresh, { recursive: true });
  const freshRun = await runConnect({
    action: 'write', client: 'devin', yes: true, global: false,
    input: { ...input, project: fresh }, home: homeDir, env, confirm: null,
    out: () => {}, claude: { find: () => null, run: () => ({ status: 0, stdout: '', stderr: '' }) }, self: 'baton', configFile: path.join(homeDir, '.baton', 'config.json'),
  });
  assert.equal(freshRun, 0);
  assert.deepEqual(JSON.parse(await readFile(path.join(fresh, '.devin', 'mcp_config.local.json'), 'utf8')), { mcpServers: { baton: entryFor('devin', { ...input, project: fresh }) } });
});
