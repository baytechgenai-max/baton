import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { LEAKS, claudeSession, codexExecSession, cursorSession, geminiSession, writeClaude, writeCodex, writeCursor, writeGemini, writeOpenInterpreter } from './session-fixtures.js';
import { programArgs } from './entry.js';
import { openCodeV1Story, sqliteWriter, writeOpenCodeStorage } from './opencode-fixtures.js';
import { COPILOT_ID, copilotStory, writeCopilotSession } from './copilot-fixtures.js';
import { CLINE_TASK_ID, clineApi, clineUi, writeClineTask } from './cline-fixtures.js';
import { aiderStory, writeAiderHistory } from './aider-fixtures.js';
import { ROO_TASK_ID, rooApi, rooUi, writeRooTask } from './roo-fixtures.js';
import { CONTINUE_IDE_ID, continueIdeSession, writeContinueSessions } from './continue-fixtures.js';
import { ZED_THREAD_ID, writeZedThreads, zedThread } from './zed-fixtures.js';
import { VSCODE_SESSION_ID, chatLog, folderMeta, vscodeChat, writeVscodeChat } from './vscode-fixtures.js';
import { GOOSE_ID, gooseMessages, writeGooseDb } from './goose-fixtures.js';
import { writeQwenSession } from './qwen-fixtures.js';
import { qwenProjectName } from '../src/qwen-session.js';
import { crushRows, writeCrushDb } from './crush-fixtures.js';
import { KIMI_ID, kimiStory, writeKimiSession } from './kimi-fixtures.js';
import { CODEWHALE_ID, codewhaleDoc, codewhaleStory, writeCodewhaleSession } from './codewhale-fixtures.js';
import { FREEHAND_ID, freehandStory, writeFreehandSession } from './freehand-fixtures.js';
import { forgeRows, writeForgeDb } from './forge-fixtures.js';
import { OPENHANDS_ID, openhandsStory, writeOpenHandsConversation } from './openhands-fixtures.js';
import { VIBE_ID, vibeLegacyStory, vibeUnifiedStory, writeVibeLegacy, writeVibeUnified } from './vibe-fixtures.js';
import { amazonqStoryState, writeAmazonQDb } from './amazonq-fixtures.js';
import { CODEBUFF_ID, codebuffStory, writeCodebuffChat } from './codebuff-fixtures.js';
import { DEEPCODE_ID, deepCodeStory, writeDeepCodeSession } from './deepcode-fixtures.js';
import { MIMOCODE_ID, mimoSql, mimoStory, writeMimoDb } from './mimocode-fixtures.js';
import { OMP_ID, ompStory, writeOmpSession } from './omp-fixtures.js';
import { PI_ID, piStory, writePiSession } from './pi-fixtures.js';
import { JCODE_ID, jcodeStory, writeJcodeSession } from './jcode-fixtures.js';

/**
 * A Claude Code session's work handed to Codex, end to end: Alice's home holds a Claude Code
 * transcript (synthetic) for her dirty checkout; `baton handoff --from-session` shows her the
 * brief, refuses to publish without her yes, then publishes brief + code. Bob, in a second home
 * folder with his own config and clone, runs `baton resume`: the code matches byte for byte and
 * the brief comes back as an AGENTS.md block; his Codex gets the same through `baton_resume`.
 */

// Children run in the people's clones, so tsx must resolve from here.
const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const mcp = programArgs('mcp').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
let dir = '';
let hub: RunningHub;
let alice = '';
let bob = '';
let origin = '';
let aliceRepo = '';
const clients: Client[] = [];

function homeEnv(home: string, user: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('BATON_') && !k.startsWith('GIT_') && !['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'GEMINI_CLI', 'XDG_DATA_HOME', 'OPENCODE', 'OPENCODE_DB', 'COPILOT_HOME', 'COPILOT_CLI', 'CLINE_DIR', 'AIDER_CHAT_HISTORY_FILE', 'ROO_ACTIVE', 'KILO', 'KILO_DB', 'GOOSE_PATH_ROOT', 'XDG_STATE_HOME', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'QWEN_HOME', 'QWEN_RUNTIME_DIR', 'QWEN_CODE', 'CRUSH_DATA_DIR', 'CRUSH_GLOBAL_DATA', 'CRUSH_GLOBAL_CONFIG', 'CRUSH', 'AGENT', 'AI_AGENT', 'KIMI_SHARE_DIR', 'FORGE_CONFIG', 'INTERPRETER_HOME', 'CODEWHALE_HOME', 'CODEWHALE_MCP_CONFIG', 'DEEPSEEK_MCP_CONFIG', 'CODEWHALE_AGENT_PROJECT', 'CODEWHALE_AGENT_THREAD_ID', 'CODEWHALE_AGENT_POSTURE', 'CODEWHALE_AGENT_TURN_ID', 'CODEWHALE_AGENT_TOOL_CALL_ID', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'OPENHANDS_CONVERSATIONS_DIR', 'OPENHANDS_PERSISTENCE_DIR', 'OH_CONVERSATIONS_PATH', 'OH_CANVAS_SAFE_STATE_DIR', 'VIBE_HOME', 'FREEBUFF_CONFIG_DIR', 'NEXT_PUBLIC_CB_ENVIRONMENT', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'MIMOCODE_HOME', 'MIMOCODE_DB', 'MIMOCODE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'OMP_PROFILE', 'PI_PROFILE', 'PI_CODING_AGENT', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR'].includes(k)) env[k] = v;
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    // Zed's data folder: never the real one, on any system (its place differs per OS).
    BATON_ZED_DIR: path.join(home, 'zed-data'),
    // VS Code's user data folder: never the real one, on any system.
    BATON_VSCODE_DIR: path.join(home, 'vscode-data'),
    // Goose's data folder: never the real one (~/.local/share/goose, %APPDATA%\\Block\\goose\\data on Windows).
    BATON_GOOSE_DIR: path.join(home, 'goose-data'),
    // Continue's folder: never the real ~/.continue.
    CONTINUE_GLOBAL_DIR: path.join(home, 'continue-data'),
    // Crush's global folders (projects.json, crush.json): never the real ones.
    CRUSH_GLOBAL_DATA: path.join(home, 'crush-data'),
    CRUSH_GLOBAL_CONFIG: path.join(home, 'crush-config'),
    // Kimi CLI's share folder (sessions, kimi.json): never the real ~/.kimi.
    KIMI_SHARE_DIR: path.join(home, 'kimi-share'),
    // Codewhale's home (sessions, mcp.json): never the real ~/.codewhale.
    BATON_CODEWHALE_DIR: path.join(home, 'codewhale-data'),
    // Freehand's home (sessions, config.json): never the real ~/.freehand.
    FREEHAND_HOME: path.join(home, 'freehand-home'),
    // OpenHands's conversation folders: never the real ~/.openhands.
    BATON_OPENHANDS_DIR: path.join(home, 'openhands'),
    // Mistral Vibe's home (config.toml, logs/session): never the real ~/.vibe.
    BATON_VIBE_DIR: path.join(home, 'vibe-home'),
    // Amazon Q's data folder (data.sqlite3): never the real amazon-q folder.
    BATON_AMAZONQ_DIR: path.join(home, 'amazonq'),
    // Codebuff's config folder (projects/<folder>/chats): never the real ~/.config/manicode.
    BATON_CODEBUFF_DIR: path.join(home, 'codebuff-store'),
    // Deep Code CLI's folder (projects, settings.json): never the real ~/.deepcode.
    BATON_DEEPCODE_DIR: path.join(home, '.deepcode'),
    // MiMo Code's data folder (mimocode.db): never the real ~/.local/share/mimocode or ~/Library/Application Support/mimocode.
    BATON_MIMOCODE_DIR: path.join(home, 'mimocode-data'),
    // pi's agent dir (sessions, mcp.json): never the real ~/.pi.
    BATON_PI_DIR: path.join(home, 'pi-agent'),
    // jcode's home (sessions, mcp.json): never the real ~/.jcode.
    BATON_JCODE_DIR: path.join(home, 'jcode-home'),
    // Janus's agent dir (sessions, mcp.json): never the real ~/.janus.
    BATON_JANUS_DIR: path.join(home, 'janus-agent'),
    // Reasonix's home (sessions, config.toml): never the real ~/.reasonix.
    BATON_REASONIX_DIR: path.join(home, 'reasonix-home'),
    // Qoder CLI's home (sessions, settings.json): never the real ~/.qoder.
    BATON_QODER_DIR: path.join(home, 'qoder-home'),
    // Qoder CLI CN's home (sessions, settings.json): never the real ~/.qoder-cn.
    BATON_QODERCN_DIR: path.join(home, 'qodercn-home'),
    // Factory Droid CLI's home (sessions, mcp.json): never the real ~/.factory.
    BATON_DROID_DIR: path.join(home, 'droid-home'),
    // Devin CLI's data and config folders (sessions, mcp_config.json): never the real ~/.local/share/devin or ~/.config/devin.
    BATON_DEVIN_DIR: path.join(home, 'devin-home'),
    BATON_DEVIN_CONFIG_DIR: path.join(home, 'devin-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: user,
    GIT_AUTHOR_EMAIL: `${user}@example.invalid`,
    GIT_COMMITTER_NAME: user,
    GIT_COMMITTER_EMAIL: `${user}@example.invalid`,
  };
}

function baton(home: string, user: string, args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // stdin is not a terminal here, so the CLI cannot ask: it must refuse without --yes.
    const child = execFile(process.execPath, [...cli, ...args], { env: homeEnv(home, user), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(home: string, user: string, cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: homeEnv(home, user), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

async function clone(home: string, user: string, name: string): Promise<string> {
  const to = path.join(home, name);
  git(home, user, dir, 'clone', '--quiet', origin, to);
  return to;
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-session-handoff-'));
  alice = path.join(dir, 'home-alice');
  bob = path.join(dir, 'home-bob');
  await mkdir(alice, { recursive: true });
  await mkdir(bob, { recursive: true });
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });

  origin = path.join(dir, 'origin.git');
  git(alice, 'alice', dir, 'init', '--quiet', '--bare', '-b', 'main', origin);
  aliceRepo = await clone(alice, 'alice', 'app');
  await mkdir(path.join(aliceRepo, 'src'));
  await writeFile(path.join(aliceRepo, 'src', 'server.js'), 'listen(80);\n');
  git(alice, 'alice', aliceRepo, 'add', '-A');
  git(alice, 'alice', aliceRepo, 'commit', '--quiet', '-m', 'base');
  git(alice, 'alice', aliceRepo, 'push', '--quiet', '-u', 'origin', 'main');
  // The session's uncommitted work, and a secret that must stay behind.
  await writeFile(path.join(aliceRepo, 'src', 'server.js'), 'listen(port());\n');
  await writeFile(path.join(aliceRepo, 'src', 'port.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  await writeFile(path.join(aliceRepo, '.env'), 'API_TOKEN=abc123secretvalue\n');
  // Claude Code's record of that session, where Claude Code keeps it.
  await writeClaude(path.join(alice, '.claude'), aliceRepo, SESSION, claudeSession(aliceRepo, SESSION, path.join(alice, 'notes.txt')));

  const init = await baton(alice, 'alice', ['init', 'team', '--hub', hub.url, '--user', 'alice', '--agent', 'claude-code', '--machine', 'a1']);
  assert.equal(init.code, 0, init.stderr);
  const invite = init.stdout.split('\n').find((l) => l.includes('#t=bt_'))!.trim();
  const joined = await baton(bob, 'bob', ['join', invite, '--user', 'bob', '--agent', 'codex', '--machine', 'b1']);
  assert.equal(joined.code, 0, joined.stderr);
});

after(async () => {
  await Promise.allSettled(clients.map((c) => c.close()));
  await hub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('handoff --from-session shows the brief and publishes nothing without a yes; prompts stay home unless asked for', async () => {
  const res = await baton(alice, 'alice', ['handoff', '--from-session', '--to', 'codex', '--to-user', 'bob', '--repo', aliceRepo]);
  assert.equal(res.code, 1, res.stdout);
  assert.match(res.stderr, /Brief from your Claude Code session 7a1b2c3d .* for bob\/codex:/);
  // Prompts are opt-in (decision 015, amended after QA): by default the preview has none.
  assert.ok(!res.stderr.includes('--port flag to the server'), res.stderr);
  assert.match(res.stderr, /The sender left the prompts out\./);
  assert.match(res.stderr, /Nothing published\. The brief is above and in \S*review\.md \(inside \.git: never committed or sent\)\. Read it, then run again with --yes to publish it \(add --prompts to send your first and latest prompt too\)/);
  const withPrompts = await baton(alice, 'alice', ['handoff', '--from-session', '--prompts', '--to', 'codex', '--repo', aliceRepo]);
  assert.equal(withPrompts.code, 1, withPrompts.stdout);
  assert.match(withPrompts.stderr, /> Add a --port flag to the server, default 8080, and make the tests pass\./);
  assert.match(withPrompts.stderr, /\(drop --prompts to leave your prompts out\)/);
  const inbox = await baton(bob, 'bob', ['inbox', '--json']);
  assert.deepEqual(JSON.parse(inbox.stdout).artifacts, []);
});

test('a Claude Code session handed to Codex in a second home: code matches, the brief comes back as AGENTS.md', async () => {
  const sent = await baton(alice, 'alice', ['handoff', '--from-session', 'latest', '--prompts', '--to', 'codex', '--to-user', 'bob', '--yes', '-m', 'Port parsing is done; CI is still red.', '--repo', aliceRepo, '--json']);
  assert.equal(sent.code, 0, sent.stderr);
  const out = JSON.parse(sent.stdout);
  assert.equal(out.artifact.name, 'handoff/main');
  assert.equal(out.artifact.to, 'bob/codex');
  assert.deepEqual(out.artifact.tags.sort(), ['handoff', 'session']);
  assert.equal(out.brief.agent, 'claude-code');
  assert.equal(out.brief.target, 'codex');
  // The session's files sit in a temp folder git names through /private on macOS: still relative.
  assert.deepEqual(out.brief.files, [
    { path: 'src/server.js', change: 'edited' },
    { path: 'src/port.js', change: 'created' },
  ]);
  assert.equal(out.brief.files_outside, 1);

  // What travelled: no reasoning, tool output, file bodies, sub-agent turns, secrets or home folders.
  const pulled = await baton(bob, 'bob', ['pull', 'handoff/main']);
  assert.equal(pulled.code, 0, pulled.stderr);
  for (const leak of LEAKS) assert.ok(!pulled.stdout.includes(leak), `"${leak}" travelled`);
  assert.ok(!pulled.stdout.includes(alice), 'no local path of the sender');
  // The secret file stays behind; the artifact only names it as left out.
  assert.ok(!pulled.stdout.includes('b/.env'), 'the secret file is not in the patch');
  assert.match(pulled.stdout, /Left out \(may hold secrets\) \| `\.env`/);

  // Bob's inbox has it, addressed to his Codex.
  const inbox = await baton(bob, 'bob', ['inbox']);
  assert.match(inbox.stdout, /handoff\/main v1 .* to: bob\/codex/);

  const bobRepo = await clone(bob, 'bob', 'app');
  const resumed = await baton(bob, 'bob', ['resume', 'handoff/main', '--repo', bobRepo]);
  assert.equal(resumed.code, 0, resumed.stderr);
  const text = resumed.stdout;
  assert.match(text, /The working tree matches the sender's byte for byte/);
  assert.equal(await readFile(path.join(bobRepo, 'src', 'port.js'), 'utf8'), await readFile(path.join(aliceRepo, 'src', 'port.js'), 'utf8'));
  assert.equal(await readFile(path.join(bobRepo, 'src', 'server.js'), 'utf8'), 'listen(port());\n');
  await assert.rejects(readFile(path.join(bobRepo, '.env')));
  // The brief, written for Codex.
  assert.match(text, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(text, /Picked up from alice\/claude-code@a1, Claude Code session `7a1b2c3d`/);
  assert.match(text, /## Task\n\n> Add a --port flag/);
  assert.match(text, /Latest request:\n\n> Also accept PORT from the environment\./);
  assert.match(text, /1\. \[completed\] Parse --port in the CLI\n2\. \[in_progress\] Update the server tests\n3\. \[pending\] Document the flag in the README/);
  assert.match(text, /Rebuilt on branch `baton\/main`; the working tree matches/);
  assert.match(text, /`src\/server\.js` \(edited\), `src\/port\.js` \(created\)/);
  assert.match(text, /- `npm test` \(exit 1\)/);
  assert.match(text, /- `export API_TOKEN=\*\*\* && git push https:\/\/gh_\*\*\*@example\.com\/r\.git` \(exit 128\)/);
  assert.match(text, /- Should --port accept 0 for a random port\?/);
  assert.match(text, /Handoff note from alice\/claude-code@a1:\n\n> Port parsing is done; CI is still red\./);
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" in the resume output`);

  // Alice sees the pickup by Bob's Codex.
  const history = await baton(alice, 'alice', ['history', 'handoff/main', '--json']);
  assert.equal(JSON.parse(history.stdout).versions[0].ack_count, 1);
});

test('by default (and with the old --no-prompt) the prompts stay home; baton_resume gives Codex an AGENTS.md block and Claude Code a CLAUDE.md block', async () => {
  const both = await baton(alice, 'alice', ['handoff', '--from-session', SESSION.slice(0, 8), '--prompts', '--no-prompt', '--yes', '--repo', aliceRepo]);
  assert.equal(both.code, 1);
  assert.match(both.stderr, /--prompts and --no-prompt contradict each other/);
  const old = await baton(alice, 'alice', ['handoff', '--from-session', SESSION.slice(0, 8), '--no-prompt', '--yes', '--name', 'handoff/old-flag', '--repo', aliceRepo]);
  assert.equal(old.code, 0, old.stderr);
  assert.match(old.stdout, /brief: prompts left out/);
  const sent = await baton(alice, 'alice', ['handoff', '--from-session', SESSION.slice(0, 8), '--yes', '--name', 'handoff/quiet', '--repo', aliceRepo]);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /brief: prompts left out, 3 plan step\(s\), 2 file\(s\), 2 failing command\(s\), 2 open question\(s\)/);
  const pulled = await baton(bob, 'bob', ['pull', 'handoff/quiet']);
  assert.ok(!pulled.stdout.includes('--port flag to the server'), 'the first prompt stayed home');
  assert.ok(!pulled.stdout.includes('PORT from the environment'), 'the latest prompt stayed home');
  assert.match(pulled.stdout, /The sender left the prompts out\./);
  // Without --to, a Claude Code session goes to Codex.
  assert.match(pulled.stdout, /for codex\./);

  const env = homeEnv(bob, 'bob');
  Object.assign(env, { BATON_USER: 'bob', BATON_AGENT: 'codex', BATON_MACHINE: 'b1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: mcp, env, stderr: 'ignore' });
  const agent = new Client({ name: 'codex', version: '0.0.0' });
  await agent.connect(transport);
  clients.push(agent);
  const repoA = await clone(bob, 'bob', 'app-mcp-a');
  const res: any = await agent.callTool({ name: 'baton_resume', arguments: { ref: 'handoff/quiet', repo: repoA } });
  const text = (res.content as any[]).map((c) => c.text ?? '').join('\n');
  assert.ok(!res.isError, text);
  assert.equal(res.structuredContent.resume.matches, true);
  assert.equal(res.structuredContent.brief.prompts_omitted, true);
  assert.match(text, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(text, /The sender left the prompts out of this handoff\. Ask the user what the goal is\./);
  assert.ok(!text.includes('Handoff note from'), 'no note was written, so none is shown');
  assert.match(text, /Load it with `update_plan`/);
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" in the tool result`);

  // The same handoff asked for in Claude Code's terms.
  const repoB = await clone(bob, 'bob', 'app-mcp-b');
  const asClaude: any = await agent.callTool({ name: 'baton_resume', arguments: { ref: 'handoff/quiet', repo: repoB, branch: 'baton/quiet-2', format: 'claude-code' } });
  const claudeText = (asClaude.content as any[]).map((c) => c.text ?? '').join('\n');
  assert.ok(!asClaude.isError, claudeText);
  assert.match(claudeText, /# CLAUDE\.md: handoff from a Claude Code session/);
  assert.match(claudeText, /Recreate it with TodoWrite/);
  assert.match(claudeText, /- \[ \] Update the server tests \(in progress\)/);
});

test('--from-session without a session for this checkout says where it looked', async () => {
  const other = path.join(dir, 'other');
  git(alice, 'alice', dir, 'clone', '--quiet', origin, other);
  const res = await baton(alice, 'alice', ['handoff', '--from-session', 'codex', '--yes', '--repo', other]);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /No Codex session found for other/);
  const bad = await baton(alice, 'alice', ['handoff', '-m', 'x', '--no-prompt', '--repo', aliceRepo]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--to-user, --prompts and --no-prompt go with --from-session/);
});

test('one machine, one folder: Codex picks up in the folder Claude Code worked in, by CLI and by baton_resume', async () => {
  const sent = await baton(alice, 'alice', ['handoff', '--from-session', '--yes', '--name', 'handoff/same-folder', '-m', 'Over to Codex here.'], aliceRepo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /on this machine, in this same folder too: nothing is rebuilt/);
  const before = git(alice, 'alice', aliceRepo, 'status', '--porcelain');

  // Alice's Codex, same home and same folder.
  const resumed = await baton(alice, 'alice', ['resume', 'handoff/same-folder', '--agent', 'codex'], aliceRepo);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, /Picked up handoff\/same-folder v1 from alice\/claude-code@a1 in place, on main\./);
  assert.match(resumed.stdout, /already has the sender's files, byte for byte .*nothing was rebuilt/);
  assert.match(resumed.stdout, /Same folder as the previous agent, on branch `main`: its files are already here/);
  assert.match(resumed.stdout, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.equal(git(alice, 'alice', aliceRepo, 'status', '--porcelain'), before, 'the folder is untouched');
  assert.equal(git(alice, 'alice', aliceRepo, 'branch', '--list', 'baton/*'), '', 'no branch made');
  const history = await baton(alice, 'alice', ['history', 'handoff/same-folder', '--json']);
  assert.equal(JSON.parse(history.stdout).versions[0].ack_count, 1);

  // The same through the MCP tool Codex calls.
  const env = homeEnv(alice, 'alice');
  Object.assign(env, { BATON_AGENT: 'codex' });
  const transport = new StdioClientTransport({ command: process.execPath, args: mcp, env, stderr: 'ignore' });
  const agent = new Client({ name: 'codex', version: '0.0.0' });
  await agent.connect(transport);
  clients.push(agent);
  const res: any = await agent.callTool({ name: 'baton_resume', arguments: { ref: 'handoff/same-folder', repo: aliceRepo } });
  const text = (res.content as any[]).map((c) => c.text ?? '').join('\n');
  assert.ok(!res.isError, text);
  assert.equal(res.structuredContent.resume.in_place, true);
  assert.match(text, /in place, on main\./);
  assert.match(text, /Load it with `update_plan`/);
  assert.equal(git(alice, 'alice', aliceRepo, 'status', '--porcelain'), before);
});

test('a session handoff from a CLI with no agent configured is published as the session\'s agent', async () => {
  const carol = path.join(dir, 'home-carol');
  await mkdir(carol, { recursive: true });
  const { token } = JSON.parse(await readFile(path.join(alice, '.baton', 'config.json'), 'utf8')) as { token: string };
  const joined = await baton(carol, 'carol', ['join', `${hub.url}/#t=${token}`, '--user', 'carol', '--machine', 'c1']);
  assert.equal(joined.code, 0, joined.stderr);
  const repo = await clone(carol, 'carol', 'app');
  await writeFile(path.join(repo, 'carol.txt'), 'work\n');
  const file = await writeClaude(path.join(carol, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  assert.ok(file);
  const sent = await baton(carol, 'carol', ['handoff', '--from-session', '--yes', '--name', 'handoff/carol', '--json'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  const author = JSON.parse(sent.stdout).artifact.author;
  assert.deepEqual([author.user, author.agent, author.machine], ['carol', 'claude-code', 'c1']);
  // An explicit --agent still wins.
  const named = await baton(carol, 'carol', ['handoff', '--from-session', '--yes', '--name', 'handoff/carol-2', '--agent', 'laptop-cli', '--json'], repo);
  assert.equal(JSON.parse(named.stdout).artifact.author.agent, 'laptop-cli');
});

test('and back: a Codex session to Claude Code in the same folder, published as codex and picked up as claude-code', async () => {
  const erin = path.join(dir, 'home-erin');
  await mkdir(erin, { recursive: true });
  const { token } = JSON.parse(await readFile(path.join(alice, '.baton', 'config.json'), 'utf8')) as { token: string };
  // No --agent: her CLI is erin/cli, as for anyone who joins by CLI.
  const joined = await baton(erin, 'erin', ['join', `${hub.url}/#t=${token}`, '--user', 'erin', '--machine', 'e1']);
  assert.equal(joined.code, 0, joined.stderr);
  const repo = await clone(erin, 'erin', 'app');
  await writeFile(path.join(repo, 'src', 'cache.js'), 'export const size = Number(process.env.CACHE_SIZE ?? 100);\n');
  // Codex's record of the session, where Codex keeps it (~/.codex/sessions/YYYY/MM/DD).
  const id = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0003';
  await writeCodex(path.join(erin, '.codex'), id, codexExecSession(repo, id));

  const sent = await baton(erin, 'erin', ['handoff', '--from-session', '--yes', '--name', 'handoff/erin', '-m', 'Back to Claude Code.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Codex session 0193aaaa .* for claude-code:/);
  assert.match(sent.stdout, /Handed off: handoff\/erin v1 .* by erin\/codex@e1 .*\| to: claude-code/);

  // Claude Code, in the same folder, with nothing configured: the pickup is Claude Code's, not erin/cli.
  const resumed = await baton(erin, 'erin', ['resume', 'handoff/erin'], repo);
  assert.equal(resumed.code, 0, resumed.stderr);
  const text = resumed.stdout;
  assert.match(text, /Picked up handoff\/erin v1 from erin\/codex@e1 in place, on main\./);
  assert.match(text, /Acknowledged as erin\/claude-code@e1, so erin\/codex@e1 sees the pickup\./);
  assert.match(text, /# CLAUDE\.md: handoff from a Codex session/);
  assert.match(text, /Handoff note from erin\/codex@e1:\n\n> Back to Claude Code\./);
  assert.match(text, /Files the session changed: `src\/cache\.js` \(edited\)\./);
  assert.ok(!text.includes('missing.js'), 'a patch that exited 1 changed nothing');
  assert.match(text, /- `npm test` \(exit 1\)/);
  assert.match(text, /- Should 0 turn the cache off\?/);
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" in the resume output`);
  const history = await baton(erin, 'erin', ['history', 'handoff/erin', '--json']);
  const v1 = JSON.parse(history.stdout).versions[0];
  const pulled = await baton(erin, 'erin', ['pull', v1.id, '--json']);
  assert.deepEqual(JSON.parse(pulled.stdout).acks[0].by, { user: 'erin', agent: 'claude-code', machine: 'e1' });
});

test('Cursor on one machine, no hub: its session handed to Codex as gina/cursor, and a Claude Code session handed to Cursor as a .cursor rule kept out of git', async () => {
  const gina = path.join(dir, 'home-gina');
  await mkdir(gina, { recursive: true });
  const repo = await clone(gina, 'gina', 'app');
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(port());\n');
  await writeFile(path.join(repo, 'src', 'port.js'), 'export const port = () => 8080;\n');
  // Cursor's record of the chat, where Cursor keeps it: ~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl.
  const id = 'dddd0000-1111-4222-8333-944445555666';
  await writeCursor(path.join(gina, '.cursor'), repo, id, cursorSession(repo));
  await writeClaude(path.join(gina, '.claude'), repo, SESSION, claudeSession(repo, SESSION));

  // --from-session cursor names the source (the Claude Code transcript is the newest here).
  const sent = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'handoff', '--from-session', 'cursor', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Cursor session dddd0000 \(2026-12-19 09:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Cursor\):\*\*/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by gina\/cursor@\S+ .*\| to: codex/);
  assert.match(sent.stdout, /brief: prompts left out, 3 plan step\(s\), 4 file\(s\), 0 failing command\(s\), 2 open question\(s\)/);

  const codex = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'resume', '--agent', 'codex'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /in place, on main\./);
  assert.match(codex.stdout, /Pickup recorded as gina\/codex@/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Cursor session/);
  assert.match(codex.stdout, /1\. \[completed\] Parse --port in the CLI\n2\. \[in_progress\] Update the server tests/);
  assert.match(codex.stdout, /- `npm test` \(outcome not recorded by Cursor\)/);
  assert.ok(!/\(exit \d+\)/.test(codex.stdout), 'no exit code is made up');
  assert.match(codex.stdout, /- Should --port accept 0 for a random port\?/);
  assert.ok(!codex.stdout.includes('.cursor/rules'), 'a Codex pickup writes no Cursor rule');
  for (const leak of LEAKS) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Cursor: the brief goes where Cursor reads project rules.
  const toCursor = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'handoff', '--from-session', 'claude-code', '--to', 'cursor', '--yes', '-m', 'Over to Cursor.'], repo);
  assert.equal(toCursor.code, 0, toCursor.stderr);
  assert.match(toCursor.stdout, /handoff\/main v2 .* by gina\/claude-code@\S+ .*\| to: cursor/);
  const before = git(gina, 'gina', repo, 'status', '--porcelain');
  const picked = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as gina\/cursor@/);
  assert.match(picked.stdout, /Brief written to \.cursor\/rules\/baton-handoff\.mdc for Cursor \(a rule applied to every chat; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: open this folder in Cursor/);
  const rule = await readFile(path.join(repo, '.cursor', 'rules', 'baton-handoff.mdc'), 'utf8');
  assert.match(rule, /^---\ndescription: Handoff from a Claude Code session, passed on by Baton\. [^\n]*\nalwaysApply: true\n---\n\n# \.cursor\/rules\/baton-handoff\.mdc: handoff from a Claude Code session\n/);
  assert.match(rule, /Handoff note from gina\/claude-code@\S+:\n\n> Over to Cursor\./);
  assert.match(rule, /## To-dos/);
  assert.equal(git(gina, 'gina', repo, 'status', '--porcelain'), before, 'the rule is not a change git sees');
  // A second pickup as Cursor rewrites it; the exclude line is added once.
  const again = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'resume', 'handoff/main', '--version', '2', '--agent', 'cursor', '--json'], repo);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).rule, path.join(await realpath(repo), '.cursor', 'rules', 'baton-handoff.mdc'));
  const exclude = await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((l) => l === '/.cursor/rules/baton-handoff.mdc').length, 1);
  // The rule never travels: the next handoff's code state does not carry it.
  const next = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'handoff', '--from-session', 'cursor', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.startsWith('.cursor/')), next.stdout);
  const list = await baton(gina, 'gina', ['--user', 'gina', '--machine', 'g1', 'resume', '--list'], repo);
  assert.match(list.stdout, /handoff\/main v2 .*picked up by gina\/cursor@/);
});

test('Gemini CLI on one machine, no hub: its session handed to Claude Code as hana/gemini with exit codes, and a Codex session handed to Gemini CLI as a GEMINI.md kept out of git', async () => {
  const hana = path.join(dir, 'home-hana');
  await mkdir(hana, { recursive: true });
  const repo = await clone(hana, 'hana', 'app');
  await writeFile(path.join(repo, 'src', 'retry.js'), 'export const retries = () => Number(process.env.RETRIES ?? 3);\n');
  // Gemini CLI's record of the session, where Gemini CLI keeps it: ~/.gemini/tmp/<project>/chats/, the project named in ~/.gemini/projects.json.
  await writeGemini(hana, repo, 'eeee1111-2222-4333-8444-955556666777', geminiSession(repo), 'registry');

  const sent = await baton(hana, 'hana', ['--user', 'hana', '--machine', 'h1', 'handoff', '--from-session', 'gemini', '--to', 'claude-code', '--yes', '-m', 'Over to Claude Code.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Gemini CLI session eeee1111 \(2026-12-19 13:00 to [^)]+ UTC\), for claude-code:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Gemini CLI\):\*\*\n\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by hana\/gemini@h1 .*\| to: claude-code/);
  assert.match(sent.stdout, /brief: prompts left out, 3 plan step\(s\), \d+ file\(s\), 2 failing command\(s\), 2 open question\(s\)/);

  const claude = await baton(hana, 'hana', ['--user', 'hana', '--machine', 'h1', 'resume'], repo);
  assert.equal(claude.code, 0, claude.stderr);
  assert.match(claude.stdout, /in place, on main\./);
  assert.match(claude.stdout, /Pickup recorded as hana\/claude-code@h1/);
  assert.match(claude.stdout, /# CLAUDE\.md: handoff from a Gemini CLI session/);
  assert.match(claude.stdout, /- \[x\] Read RETRIES in src\/retry\.js\n- \[ \] Update the retry tests \(in progress\)/);
  assert.match(claude.stdout, /`src\/retry\.js` \(edited\), `src\/config\.js` \(created\)/);
  assert.match(claude.stdout, /- `npm test` \(exit 1\)/);
  assert.match(claude.stdout, /- `npm run e2e` \(outcome not recorded by Gemini CLI\)/);
  assert.match(claude.stdout, /- Should RETRIES=0 turn retries off\?/);
  for (const leak of LEAKS) assert.ok(!claude.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Gemini CLI: a Codex session, handed over by name; the brief goes where Gemini CLI reads project context.
  await writeCodex(path.join(hana, '.codex'), '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0003', codexExecSession(repo));
  const toGemini = await baton(hana, 'hana', ['--user', 'hana', '--machine', 'h1', 'handoff', '--from-session', 'codex', '--to', 'gemini', '--yes', '-m', 'Over to Gemini CLI.'], repo);
  assert.equal(toGemini.code, 0, toGemini.stderr);
  assert.match(toGemini.stdout, /handoff\/main v2 .* by hana\/codex@h1 .*\| to: gemini/);
  const before = git(hana, 'hana', repo, 'status', '--porcelain');
  const picked = await baton(hana, 'hana', ['--user', 'hana', '--machine', 'h1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as hana\/gemini@h1/);
  assert.match(picked.stdout, /Brief written to GEMINI\.md for Gemini CLI \(its context file, loaded with every prompt; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start Gemini CLI in this folder/);
  const md = await readFile(path.join(repo, 'GEMINI.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# GEMINI\.md: handoff from a Codex session\n/);
  assert.match(md, /Handoff note from hana\/codex@h1:\n\n> Over to Gemini CLI\./);
  assert.match(md, /- `npm test` \(exit 1\)/);
  assert.equal(git(hana, 'hana', repo, 'status', '--porcelain'), before, 'GEMINI.md is not a change git sees');
  // --agent gemini on an older handoff rewrites it; the exclude line is added once; JSON names the file.
  const again = await baton(hana, 'hana', ['--user', 'hana', '--machine', 'h1', 'resume', 'handoff/main', '--version', '2', '--agent', 'gemini', '--json'], repo);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).rule, path.join(await realpath(repo), 'GEMINI.md'));
  const exclude = await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((l) => l === '/GEMINI.md').length, 1);
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(hana, 'hana', ['--user', 'hana', '--machine', 'h1', 'handoff', '--from-session', 'gemini', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.includes('GEMINI.md'), next.stdout);
});

test('OpenCode on one machine, no hub: its session handed to Claude Code as olga/opencode with exit codes, and a Codex session handed to OpenCode as an AGENTS.md kept out of git', async () => {
  const olga = path.join(dir, 'home-olga');
  await mkdir(olga, { recursive: true });
  const repo = await clone(olga, 'olga', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // OpenCode's record of the session, where OpenCode 1.0-1.1 keeps it: ~/.local/share/opencode/storage/ (no XDG_DATA_HOME here).
  await writeOpenCodeStorage(path.join(olga, '.local', 'share', 'opencode'), openCodeV1Story(repo));

  const sent = await baton(olga, 'olga', ['--user', 'olga', '--machine', 'o1', 'handoff', '--from-session', 'opencode', '--to', 'claude-code', '--yes', '-m', 'Over to Claude Code.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your OpenCode session ses_4c1f \(2026-12-19 15:00 to [^)]+ UTC\), for claude-code:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by OpenCode\):\*\*\n\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by olga\/opencode@o1 .*\| to: claude-code/);
  assert.match(sent.stdout, /brief: prompts left out, 3 plan step\(s\), \d+ file\(s\), 3 failing command\(s\), 2 open question\(s\)/);

  const claude = await baton(olga, 'olga', ['--user', 'olga', '--machine', 'o1', 'resume'], repo);
  assert.equal(claude.code, 0, claude.stderr);
  assert.match(claude.stdout, /Pickup recorded as olga\/claude-code@o1/);
  assert.match(claude.stdout, /# CLAUDE\.md: handoff from an OpenCode session/);
  assert.match(claude.stdout, /- \[x\] Read PORT in src\/server\.js\n- \[ \] Update the server tests \(in progress\)/);
  assert.match(claude.stdout, /`src\/server\.js` \(edited\), `src\/config\.js` \(created\)/);
  assert.match(claude.stdout, /- `npm test` \(exit 1\)/);
  assert.match(claude.stdout, /- `npm run e2e` \(outcome not recorded by OpenCode\)/);
  assert.match(claude.stdout, /- Should PORT=0 pick a free port\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!claude.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to OpenCode: a Codex session, handed over by name; the brief goes where OpenCode reads instructions.
  await writeCodex(path.join(olga, '.codex'), '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0004', codexExecSession(repo));
  const toOpenCode = await baton(olga, 'olga', ['--user', 'olga', '--machine', 'o1', 'handoff', '--from-session', 'codex', '--to', 'opencode', '--yes', '-m', 'Over to OpenCode.'], repo);
  assert.equal(toOpenCode.code, 0, toOpenCode.stderr);
  assert.match(toOpenCode.stdout, /handoff\/main v2 .* by olga\/codex@o1 .*\| to: opencode/);
  const before = git(olga, 'olga', repo, 'status', '--porcelain');
  const picked = await baton(olga, 'olga', ['--user', 'olga', '--machine', 'o1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as olga\/opencode@o1/);
  assert.match(picked.stdout, /Brief written to AGENTS\.md for OpenCode \(its instructions file, read with every message; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start OpenCode in this folder/);
  const md = await readFile(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Codex session, for OpenCode\n/);
  assert.match(md, /Handoff note from olga\/codex@o1:\n\n> Over to OpenCode\./);
  assert.match(md, /- `npm test` \(exit 1\)/);
  assert.equal(git(olga, 'olga', repo, 'status', '--porcelain'), before, 'AGENTS.md is not a change git sees');
  // --agent opencode on an older handoff rewrites the brief in place; the exclude line is added once; JSON names the file.
  const again = await baton(olga, 'olga', ['--user', 'olga', '--machine', 'o1', 'resume', 'handoff/main', '--version', '2', '--agent', 'opencode', '--json'], repo);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).rule, path.join(await realpath(repo), 'AGENTS.md'));
  const exclude = await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((l) => l === '/AGENTS.md').length, 1);
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(olga, 'olga', ['--user', 'olga', '--machine', 'o1', 'handoff', '--from-session', 'opencode', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.includes('AGENTS.md'), next.stdout);
});

test('Copilot CLI on one machine, no hub: its session handed to Codex as cleo/copilot with exit codes, and a Claude Code session handed to Copilot CLI as an instructions file kept out of git', async () => {
  const cleo = path.join(dir, 'home-cleo');
  await mkdir(cleo, { recursive: true });
  const repo = await clone(cleo, 'cleo', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Copilot CLI's log of the session, where it keeps them: ~/.copilot/session-state/<id>/ (no COPILOT_HOME here).
  await writeCopilotSession(path.join(cleo, '.copilot'), COPILOT_ID, copilotStory(repo), repo);

  const sent = await baton(cleo, 'cleo', ['--user', 'cleo', '--machine', 'c1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Copilot CLI session 4f7c2a91 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `npx tsc --noEmit` \(exit 2\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Copilot CLI\):\*\*\n\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by cleo\/copilot@c1 .*\| to: codex/);
  assert.match(sent.stdout, /brief: prompts left out, 3 plan step\(s\), \d+ file\(s\), 2 failing command\(s\), 2 open question\(s\)/);

  const codex = await baton(cleo, 'cleo', ['--user', 'cleo', '--machine', 'c1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as cleo\/codex@c1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Copilot CLI session/);
  assert.match(codex.stdout, /1\. \[completed\] Read PORT in src\/server\.js\n2\. \[in_progress\] Update the server tests/);
  assert.match(codex.stdout, /`src\/config\.js` \(created\)/);
  assert.match(codex.stdout, /- `npx tsc --noEmit` \(exit 2\)/);
  assert.match(codex.stdout, /- `npm run build` \(outcome not recorded by Copilot CLI\)/);
  assert.match(codex.stdout, /- Should PORT=0 pick a free port\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Copilot CLI: a Claude Code session, handed over by name; the brief goes where Copilot CLI reads custom instructions.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  await writeClaude(path.join(cleo, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toCopilot = await baton(cleo, 'cleo', ['--user', 'cleo', '--machine', 'c1', 'handoff', '--from-session', 'claude-code', '--to', 'copilot', '--yes', '-m', 'Over to Copilot CLI.'], repo);
  assert.equal(toCopilot.code, 0, toCopilot.stderr);
  assert.match(toCopilot.stdout, /handoff\/main v2 .* by cleo\/claude-code@c1 .*\| to: copilot/);
  const before = git(cleo, 'cleo', repo, 'status', '--porcelain');
  const picked = await baton(cleo, 'cleo', ['--user', 'cleo', '--machine', 'c1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as cleo\/copilot@c1/);
  assert.match(picked.stdout, /Brief written to \.github\/instructions\/baton-handoff\.instructions\.md for Copilot CLI \(a custom instructions file for every file, applyTo "\*\*"; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Copilot CLI reads them together\./);
  assert.match(picked.stdout, /Next: start Copilot CLI \(copilot\) in this folder/);
  const md = await readFile(path.join(repo, '.github', 'instructions', 'baton-handoff.instructions.md'), 'utf8');
  assert.match(md, /^---\napplyTo: "\*\*"\n---\n\n<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Copilot CLI\n/);
  assert.match(md, /Handoff note from cleo\/claude-code@c1:\n\n> Over to Copilot CLI\./);
  assert.match(md, /Recreate them with update_todo/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(cleo, 'cleo', repo, 'status', '--porcelain'), before, 'the instructions file is not a change git sees');
  // --agent copilot on an older handoff rewrites the brief in place; the exclude line is added once; JSON names the file.
  const again = await baton(cleo, 'cleo', ['--user', 'cleo', '--machine', 'c1', 'resume', 'handoff/main', '--version', '2', '--agent', 'copilot', '--json'], repo);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).rule, path.join(await realpath(repo), '.github', 'instructions', 'baton-handoff.instructions.md'));
  const exclude = await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((l) => l === '/.github/instructions/baton-handoff.instructions.md').length, 1);
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(cleo, 'cleo', ['--user', 'cleo', '--machine', 'c1', 'handoff', '--from-session', 'copilot', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff')), next.stdout);
});

test('Cline on one machine, no hub: its task handed to Codex as drew/cline with exit codes, and a Claude Code session handed to Cline as a rules file kept out of git, beside the repository\'s own', async () => {
  const drew = path.join(dir, 'home-drew');
  await mkdir(drew, { recursive: true });
  const repo = await clone(drew, 'drew', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Cline's task folder, where its standalone build keeps them: ~/.cline/data/tasks/<id>/ (no BATON_CLINE_DIR here).
  await writeClineTask(path.join(drew, '.cline', 'data'), CLINE_TASK_ID, clineApi(repo), clineUi());

  const sent = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Cline session 17977608 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `sleep 30`/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Cline\):\*\*\n\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by drew\/cline@d1 .*\| to: codex/);

  const codex = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as drew\/codex@d1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Cline session/);
  assert.match(codex.stdout, /1\. \[completed\] Read PORT in src\/server\.js\n2\. \[completed\] Update the server tests\n3\. \[pending\] Document PORT in the README/);
  assert.match(codex.stdout, /`src\/config\.js` \(created\)/);
  assert.match(codex.stdout, /- `npm run build` \(outcome not recorded by Cline\)/);
  assert.match(codex.stdout, /- Should the README mention PORT as well\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Cline: a Claude Code session, handed over by name; the brief goes where Cline reads its rules, beside AGENTS.md.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  await writeClaude(path.join(drew, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toCline = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'handoff', '--from-session', 'claude-code', '--to', 'cline', '--yes', '-m', 'Over to Cline.'], repo);
  assert.equal(toCline.code, 0, toCline.stderr);
  assert.match(toCline.stdout, /handoff\/main v2 .* by drew\/claude-code@d1 .*\| to: cline/);
  const before = git(drew, 'drew', repo, 'status', '--porcelain');
  const picked = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as drew\/cline@d1/);
  assert.match(picked.stdout, /Brief written to \.clinerules\/baton-handoff\.md for Cline \(a rules file that applies to every request; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Cline reads them together\./);
  assert.match(picked.stdout, /Next: open this folder in Cline /);
  const md = await readFile(path.join(repo, '.clinerules', 'baton-handoff.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Cline\n/);
  assert.match(md, /Handoff note from drew\/claude-code@d1:\n\n> Over to Cline\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(drew, 'drew', repo, 'status', '--porcelain'), before, 'the rules file is not a change git sees');
  // A repository whose .clinerules is a file: the brief goes to Cursor's rules folder, which Cline reads too, and the file stays as it is.
  await rm(path.join(repo, '.clinerules'), { recursive: true });
  await writeFile(path.join(repo, '.clinerules'), 'Always be terse.\n');
  const third = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'handoff', '--from-session', 'claude-code', '--to', 'cline', '--yes', '-m', 'Again.'], repo);
  assert.equal(third.code, 0, third.stderr);
  const fallback = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'resume', '--json'], repo);
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.equal(JSON.parse(fallback.stdout).rule, path.join(await realpath(repo), '.cursor', 'rules', 'baton-handoff-cline.mdc'));
  assert.equal(await readFile(path.join(repo, '.clinerules'), 'utf8'), 'Always be terse.\n');
  assert.match(await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\n\/\.cursor\/rules\/baton-handoff-cline\.mdc\n/);
  // The brief never travels: the next handoff's code state does not carry either file.
  const next = await baton(drew, 'drew', ['--user', 'drew', '--machine', 'd1', 'handoff', '--from-session', 'cline', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff')), next.stdout);
});

test('Aider on one machine, no hub: its history handed to Codex as ada/aider with no exit codes, and a Claude Code session handed to Aider as .baton/handoff.md read by a config Baton made, never over the repository\'s own', async () => {
  const ada = path.join(dir, 'home-ada');
  await mkdir(ada, { recursive: true });
  const repo = await clone(ada, 'ada', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Aider's history, at the top of the repository (not in the repository's .gitignore here: it must still not travel).
  await writeAiderHistory(repo, aiderStory());

  const sent = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  // Aider's header is local time with no zone and the brief prints UTC, so the expected UTC start depends on this
  // machine's time zone (a 10:00 header is the previous UTC day at UTC+11 and east; round 46).
  const aiderStartIso = new Date(2026, 11, 20, 10, 0, 0).toISOString();
  const aiderStart = `${aiderStartIso.slice(0, 10)} ${aiderStartIso.slice(11, 16)}`;
  assert.match(sent.stderr, new RegExp(`Brief from your Aider session 20261220 \\(${aiderStart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to [^)]+ UTC\\), for codex:`));
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test`\n- `aider's auto-lint`\n/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Aider\):\*\*\n\n- `npm run build`\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by ada\/aider@a1 .*\| to: codex/);
  assert.match(sent.stdout, /left out \(names suggest secrets\): \.aider\.chat\.history\.md/);

  const codex = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as ada\/codex@a1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from an Aider session/);
  assert.match(codex.stdout, /`src\/config\.js` \(created\)/);
  assert.match(codex.stdout, /Commits the session made \(Aider commits each edit itself\): `3f2a9c1 feat: read PORT from the environment`/);
  assert.match(codex.stdout, /- Should the README also list the default port, 3000\?/);
  for (const leak of [...LEAKS, 'LEAK-FILE-BODY', 'LEAK-OLD-SESSION', 'LEAK-TOOL-OUTPUT']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Aider: a Claude Code session, handed over by name; the repository has no .aider.conf.yml, so Baton makes one.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  await writeClaude(path.join(ada, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toAider = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'handoff', '--from-session', 'claude-code', '--to', 'aider', '--yes', '-m', 'Over to Aider.'], repo);
  assert.equal(toAider.code, 0, toAider.stderr);
  const before = git(ada, 'ada', repo, 'status', '--porcelain');
  const picked = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as ada\/aider@a1/);
  assert.match(picked.stdout, /Brief written to \.baton\/handoff\.md for Aider \(a read-only file in its chat; listed in \.git\/info\/exclude, so never committed or handed on\)\. A new Aider started in this repository reads it: Baton made \.aider\.conf\.yml here with "read:" naming it \(also kept out of git; delete it with the brief\)\. In an Aider already running, type:  \/read \.baton\/handoff\.md/);
  assert.match(picked.stdout, /Next: start Aider \(aider\) in this folder/);
  const md = await readFile(path.join(repo, '.baton', 'handoff.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Aider\n/);
  assert.match(md, /Handoff note from ada\/claude-code@a1:\n\n> Over to Aider\./);
  const conf = await readFile(path.join(repo, '.aider.conf.yml'), 'utf8');
  assert.match(conf, /^# baton-handoff: [^\n]*\nread: \['.*handoff\.md'\]\n$/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(ada, 'ada', repo, 'status', '--porcelain'), before, 'neither file is a change git sees');
  // The repository's own .aider.conf.yml: left exactly as it is, and the command is given instead.
  await rm(path.join(repo, '.aider.conf.yml'));
  await writeFile(path.join(repo, '.aider.conf.yml'), 'model: sonnet\n');
  const third = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'handoff', '--from-session', 'claude-code', '--to', 'aider', '--yes', '-m', 'Again.'], repo);
  assert.equal(third.code, 0, third.stderr);
  const own = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'resume'], repo);
  assert.equal(own.code, 0, own.stderr);
  assert.equal(await readFile(path.join(repo, '.aider.conf.yml'), 'utf8'), 'model: sonnet\n');
  assert.match(own.stdout, /Baton left \.aider\.conf\.yml alone: this repository has its own \.aider\.conf\.yml, which Baton does not edit\)/);
  assert.match(own.stdout, /aider --read \.baton\/handoff\.md/);
  // The brief never travels: the next handoff's code state carries neither the history nor the brief.
  const next = await baton(ada, 'ada', ['--user', 'ada', '--machine', 'a1', 'handoff', '--from-session', 'aider', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  const files: string[] = JSON.parse(next.stdout).code_state.files;
  assert.ok(!files.some((f) => f.includes('baton') || f.includes('.aider.chat')), next.stdout);
});

test('Roo Code on one machine, no hub: its task handed to Codex as rae/roo with exit codes, and a Claude Code session handed to Roo Code as .roo/rules/baton-handoff.md kept out of git, beside the repository\'s own rules (AGENTS.local.md when a .roorules file would be hidden)', async () => {
  const rae = path.join(dir, 'home-rae');
  await mkdir(rae, { recursive: true });
  const repo = await clone(rae, 'rae', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Roo Code's task folder, where its CLI keeps them: ~/.vscode-mock/global-storage/tasks/<id>/ (no BATON_ROO_DIR here).
  await writeRooTask(path.join(rae, '.vscode-mock', 'global-storage'), ROO_TASK_ID, rooApi(repo), rooUi());

  const sent = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Roo Code session 0194a3c2 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `sleep 30`/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Roo Code\):\*\*\n\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by rae\/roo@r1 .*\| to: codex/);

  const codex = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as rae\/codex@r1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Roo Code session/);
  assert.match(codex.stdout, /1\. \[completed\] Read PORT in src\/server\.js\n2\. \[in_progress\] Update the server tests\n3\. \[pending\] Document PORT in the README/);
  assert.match(codex.stdout, /`src\/config\.js` \(created\)/);
  assert.match(codex.stdout, /- Should the README mention PORT as well\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Roo Code: a Claude Code session, handed over by name; the brief goes where Roo reads its rules, beside AGENTS.md.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  await writeClaude(path.join(rae, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toRoo = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'handoff', '--from-session', 'claude-code', '--to', 'roo', '--yes', '-m', 'Over to Roo.'], repo);
  assert.equal(toRoo.code, 0, toRoo.stderr);
  assert.match(toRoo.stdout, /handoff\/main v2 .* by rae\/claude-code@r1 .*\| to: roo/);
  const before = git(rae, 'rae', repo, 'status', '--porcelain');
  const picked = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as rae\/roo@r1/);
  assert.match(picked.stdout, /Brief written to \.roo\/rules\/baton-handoff\.md for Roo Code \(a rules file read with every request; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Roo Code reads it too\./);
  assert.match(picked.stdout, /Next: open this folder in Roo Code /);
  const md = await readFile(path.join(repo, '.roo', 'rules', 'baton-handoff.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Roo Code\n/);
  assert.match(md, /Handoff note from rae\/claude-code@r1:\n\n> Over to Roo\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(rae, 'rae', repo, 'status', '--porcelain'), before, 'the rules file is not a change git sees');
  // A repository with a .roorules file and no .roo/rules/: Baton puts the brief in AGENTS.local.md so a new rules folder does not hide it.
  await rm(path.join(repo, '.roo'), { recursive: true });
  await writeFile(path.join(repo, '.roorules'), 'Always be terse.\n');
  const third = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'handoff', '--from-session', 'claude-code', '--to', 'roo', '--yes', '-m', 'Again.'], repo);
  assert.equal(third.code, 0, third.stderr);
  const fallback = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'resume', '--json'], repo);
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.equal(JSON.parse(fallback.stdout).rule, path.join(await realpath(repo), 'AGENTS.local.md'));
  assert.equal(await readFile(path.join(repo, '.roorules'), 'utf8'), 'Always be terse.\n');
  assert.match(await readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /\n\/AGENTS\.local\.md\n/);
  // The brief never travels: the next handoff's code state does not carry either file.
  const next = await baton(rae, 'rae', ['--user', 'rae', '--machine', 'r1', 'handoff', '--from-session', 'roo', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff') || f.includes('AGENTS.local')), next.stdout);
});

test('Kilo Code 7 on one machine, no hub: its session (~/.local/share/kilo, OpenCode\'s shapes) handed to Codex as kit/kilo, and a Claude Code session handed to Kilo Code as BATON-HANDOFF.md named in kilo.json beside the repository\'s own CLAUDE.md', async () => {
  const kit = path.join(dir, 'home-kit');
  await mkdir(kit, { recursive: true });
  const repo = await clone(kit, 'kit', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  await writeOpenCodeStorage(path.join(kit, '.local', 'share', 'kilo'), openCodeV1Story(repo));

  const sent = await baton(kit, 'kit', ['--user', 'kit', '--machine', 'k1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Kilo Code session ses_4c1f /);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by kit\/kilo@k1 .*\| to: codex/);
  const codex = await baton(kit, 'kit', ['--user', 'kit', '--machine', 'k1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Kilo Code session/);
  assert.match(codex.stdout, /outcome not recorded by Kilo Code/);

  // And to Kilo Code: the repository has a CLAUDE.md, which a new AGENTS.md would take the place of in Kilo's instruction loader.
  await writeFile(path.join(repo, 'CLAUDE.md'), '# Our own Claude rules\n');
  await writeClaude(path.join(kit, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toKilo = await baton(kit, 'kit', ['--user', 'kit', '--machine', 'k1', 'handoff', '--from-session', 'claude-code', '--to', 'kilo', '--yes', '-m', 'Over to Kilo.'], repo);
  assert.equal(toKilo.code, 0, toKilo.stderr);
  const picked = await baton(kit, 'kit', ['--user', 'kit', '--machine', 'k1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as kit\/kilo@k1/);
  assert.match(picked.stdout, /Brief written to BATON-HANDOFF\.md for Kilo Code; listed in \.git\/info\/exclude, so never committed or handed on\. This repository's own CLAUDE\.md is left as it is/);
  assert.match(picked.stdout, /is added to "instructions" in kilo\.json, so Kilo Code reads it too/);
  assert.deepEqual(JSON.parse(await readFile(path.join(repo, 'kilo.json'), 'utf8')).instructions, ['BATON-HANDOFF.md']);
  assert.equal(await readFile(path.join(repo, 'CLAUDE.md'), 'utf8'), '# Our own Claude rules\n');
  assert.match(await readFile(path.join(repo, 'BATON-HANDOFF.md'), 'utf8'), /# Handoff from a Claude Code session, for Kilo Code\n/);
  const next = await baton(kit, 'kit', ['--user', 'kit', '--machine', 'k1', 'handoff', '--from-session', 'kilo', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('BATON-HANDOFF') || f.includes('kilo.json')), next.stdout);
});

test('a hub named but no space for it: handoff fails before the brief, and says how to start one', async () => {
  const dan = path.join(dir, 'home-dan');
  await mkdir(dan, { recursive: true });
  const repo = await clone(dan, 'dan', 'app');
  await writeClaude(path.join(dan, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  // With no hub at all the handoff stays in the repository (local-handoff.test.ts); naming one means the hub path.
  const res = await baton(dan, 'dan', ['handoff', '--from-session', '--yes', '--hub', 'http://127.0.0.1:8787'], repo);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /No space token configured\. On this machine only: start `baton up --local`/);
  assert.ok(!res.stderr.includes('Brief from your'), 'no brief shown for a handoff that cannot be sent');
});

test('Zed on one machine, no hub: its thread handed to Codex as zoe/zed with exit codes, and a Claude Code session handed to Zed as .rules kept out of git (.baton/handoff.md and what to do when the repository has an AGENTS.md Zed would read instead)', { skip: sqliteWriter() === undefined ? 'no SQLite writer here' : false }, async () => {
  const zoe = path.join(dir, 'home-zoe');
  await mkdir(zoe, { recursive: true });
  const repo = await clone(zoe, 'zoe', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Zed's thread database, where BATON_ZED_DIR points it (the child processes get <home>/zed-data).
  await writeZedThreads(path.join(zoe, 'zed-data'), [{ id: ZED_THREAD_ID, title: 'Handle empty arguments in sum', created: '2026-12-20T10:00:00Z', updated: '2026-12-20T10:20:00Z', folders: [repo], json: zedThread(repo) }]);

  const sent = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Zed session f3a9c1d2 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `sleep 600`/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Zed\):\*\*\n\n- `git push --force origin main`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by zoe\/zed@z1 .*\| to: codex/);
  const codex = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as zoe\/codex@z1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Zed session/);
  assert.match(codex.stdout, /- Should the README mention PORT too\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Zed: a Claude Code session; the repository has none of Zed's nine instructions files, so the brief is .rules.
  await writeClaude(path.join(zoe, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toZed = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'handoff', '--from-session', 'claude-code', '--to', 'zed', '--yes', '-m', 'Over to Zed.'], repo);
  assert.equal(toZed.code, 0, toZed.stderr);
  assert.match(toZed.stdout, /handoff\/main v2 .* by zoe\/claude-code@z1 .*\| to: zed/);
  const before = git(zoe, 'zoe', repo, 'status', '--porcelain');
  const picked = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as zoe\/zed@z1/);
  assert.match(picked.stdout, /Brief written to \.rules for Zed \(its project instructions file, read with every request; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: open this folder in Zed /);
  const md = await readFile(path.join(repo, '.rules'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Zed\n/);
  assert.match(md, /Handoff note from zoe\/claude-code@z1:\n\n> Over to Zed\./);
  assert.equal(git(zoe, 'zoe', repo, 'status', '--porcelain'), before, 'the rules file is not a change git sees');

  // The repository has an AGENTS.md of its own: Zed would read .rules instead of it, so the brief goes to .baton/handoff.md and the line says what to do.
  await rm(path.join(repo, '.rules'));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const again = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'handoff', '--from-session', 'claude-code', '--to', 'zed', '--yes', '-m', 'Again.'], repo);
  assert.equal(again.code, 0, again.stderr);
  const fallback = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'resume'], repo);
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.match(fallback.stdout, /Brief written to \.baton\/handoff\.md for Zed; listed in \.git\/info\/exclude, so never committed or handed on\. Zed reads only the first instructions file it finds \([^)]*\): here AGENTS\.md, so a \.rules file would have hidden it and Baton left it as it is\. To give Zed the brief: open \.baton\/handoff\.md in Zed, select all and run "agent: add selection to thread"/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  await assert.rejects(readFile(path.join(repo, '.rules'), 'utf8'), /ENOENT/);
  assert.match(await readFile(path.join(repo, '.baton', 'handoff.md'), 'utf8'), /# Handoff from a Claude Code session, for Zed\n/);
  // The brief never travels: the next handoff's code state does not carry either file.
  const next = await baton(zoe, 'zoe', ['--user', 'zoe', '--machine', 'z1', 'handoff', '--from-session', 'zed', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff') || f.endsWith('.rules') || f.includes('.baton/handoff')), next.stdout);
});

test('Copilot Chat in VS Code on one machine, no hub: its chat log handed to Codex as vic/vscode, and a Claude Code session handed to VS Code as the .github/instructions file Copilot CLI reads too, beside the repository\'s own copilot-instructions.md and AGENTS.md, kept out of git', async () => {
  const vic = path.join(dir, 'home-vic');
  await mkdir(vic, { recursive: true });
  const repo = await clone(vic, 'vic', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // The editor's user data folder, where BATON_VSCODE_DIR points it (the child processes get <home>/vscode-data).
  await writeVscodeChat(path.join(vic, 'vscode-data'), 'abc123', folderMeta(repo), VSCODE_SESSION_ID, 'jsonl', chatLog(vscodeChat(repo)));

  const sent = await baton(vic, 'vic', ['--user', 'vic', '--machine', 'v1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Copilot Chat in VS Code session 7c1d4e2a \(2026-12-20 10:00 to 10:04 UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Copilot Chat in VS Code\):\*\*\n\n- `git push --force origin main`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by vic\/vscode@v1 .*\| to: codex/);
  const codex = await baton(vic, 'vic', ['--user', 'vic', '--machine', 'v1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as vic\/codex@v1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Copilot Chat in VS Code session/);
  assert.match(codex.stdout, /\[in_progress\] Add a test/);
  assert.match(codex.stdout, /- Should the README mention PORT too\?/);
  for (const leak of [...LEAKS, 'LEAK-PERSON', 'LEAK-STREAMING-STAND-IN']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to VS Code: a Claude Code session; the repository has its own copilot-instructions.md and AGENTS.md.
  await mkdir(path.join(repo, '.github'), { recursive: true });
  await writeFile(path.join(repo, '.github', 'copilot-instructions.md'), '# Our own Copilot rules\n');
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  await writeClaude(path.join(vic, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toVscode = await baton(vic, 'vic', ['--user', 'vic', '--machine', 'v1', 'handoff', '--from-session', 'claude-code', '--to', 'vscode', '--yes', '-m', 'Over to VS Code.'], repo);
  assert.equal(toVscode.code, 0, toVscode.stderr);
  assert.match(toVscode.stdout, /handoff\/main v2 .* by vic\/claude-code@v1 .*\| to: vscode/);
  const before = git(vic, 'vic', repo, 'status', '--porcelain');
  const picked = await baton(vic, 'vic', ['--user', 'vic', '--machine', 'v1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as vic\/vscode@v1/);
  assert.match(picked.stdout, /Brief written to \.github\/instructions\/baton-handoff\.instructions\.md for Copilot Chat in VS Code \(a custom instructions file for every file, applyTo "\*\*"; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own \.github\/copilot-instructions\.md, AGENTS\.md are left as they are/);
  assert.match(picked.stdout, /Next: open this folder in VS Code and use Copilot Chat \(agent mode\)/);
  const md = await readFile(path.join(repo, '.github', 'instructions', 'baton-handoff.instructions.md'), 'utf8');
  assert.match(md, /^---\napplyTo: "\*\*"\n---\n\n<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Copilot Chat in VS Code\n/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(await readFile(path.join(repo, '.github', 'copilot-instructions.md'), 'utf8'), '# Our own Copilot rules\n');
  assert.equal(git(vic, 'vic', repo, 'status', '--porcelain'), before, 'the instructions file is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(vic, 'vic', ['--user', 'vic', '--machine', 'v1', 'handoff', '--from-session', 'vscode', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff')), next.stdout);
});

test('Goose on one machine, no hub: its session handed to Codex as gil/goose with exit codes and the plan, and a Claude Code session handed to Goose as .goosehints kept out of git (AGENTS.md when the repository has its own .goosehints, .baton/handoff.md when it has both)', { skip: sqliteWriter() === undefined ? 'no SQLite writer here' : false }, async () => {
  const gil = path.join(dir, 'home-gil');
  await mkdir(gil, { recursive: true });
  const repo = await clone(gil, 'gil', 'app');
  // Goose's session database, where BATON_GOOSE_DIR points it (the child processes get <home>/goose-data).
  await writeGooseDb(path.join(gil, 'goose-data'), [{ id: GOOSE_ID, cwd: repo, messages: gooseMessages(), updated: 20 * 60 }]);

  const sent = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Goose session 20261220 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `sleep 600`/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Goose\):\*\*\n\n- `npm run build`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by gil\/goose@g1 .*\| to: codex/);
  const codex = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as gil\/codex@g1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Goose session/);
  assert.match(codex.stdout, /\[in_progress\] run the linter/);
  assert.match(codex.stdout, /- Should the README mention PORT too\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Goose: a Claude Code session; the repository has no hints of its own, so the brief is .goosehints.
  await writeClaude(path.join(gil, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toGoose = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'handoff', '--from-session', 'claude-code', '--to', 'goose', '--yes', '-m', 'Over to Goose.'], repo);
  assert.equal(toGoose.code, 0, toGoose.stderr);
  assert.match(toGoose.stdout, /handoff\/main v2 .* by gil\/claude-code@g1 .*\| to: goose/);
  const before = git(gil, 'gil', repo, 'status', '--porcelain');
  const picked = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as gil\/goose@g1/);
  assert.match(picked.stdout, /Brief written to \.goosehints for Goose \(its project hints, put in the system prompt when a session starts in this folder; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start Goose /);
  const md = await readFile(path.join(repo, '.goosehints'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Goose\n/);
  assert.match(md, /Handoff note from gil\/claude-code@g1:\n\n> Over to Goose\./);
  assert.equal(git(gil, 'gil', repo, 'status', '--porcelain'), before, 'the hints file is not a change git sees');

  // The repository has a .goosehints of its own: the brief goes to AGENTS.md, which Goose reads too.
  await rm(path.join(repo, '.goosehints'));
  await writeFile(path.join(repo, '.goosehints'), '# Our own hints\n');
  const again = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'handoff', '--from-session', 'claude-code', '--to', 'goose', '--yes', '-m', 'Again.'], repo);
  assert.equal(again.code, 0, again.stderr);
  const viaAgents = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'resume'], repo);
  assert.equal(viaAgents.code, 0, viaAgents.stderr);
  assert.match(viaAgents.stdout, /Brief written to AGENTS\.md for Goose; listed in \.git\/info\/exclude, so never committed or handed on\. This repository has its own \.goosehints, which Baton left as it is: Goose reads both files by default/);
  assert.equal(await readFile(path.join(repo, '.goosehints'), 'utf8'), '# Our own hints\n');
  assert.match(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), /# Handoff from a Claude Code session, for Goose\n/);

  // Both of its own: .baton/handoff.md and what to tell Goose.
  await rm(path.join(repo, 'AGENTS.md'));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const more = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'handoff', '--from-session', 'claude-code', '--to', 'goose', '--yes', '-m', 'Once more.'], repo);
  assert.equal(more.code, 0, more.stderr);
  const fallback = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'resume'], repo);
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.match(fallback.stdout, /Brief written to \.baton\/handoff\.md for Goose; listed in \.git\/info\/exclude, so never committed or handed on\. This repository has its own \.goosehints and AGENTS\.md, which Baton left as they are\. To give Goose the brief, tell it "read \.baton\/handoff\.md"/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  // The brief never travels: the next handoff's code state does not carry the files.
  const next = await baton(gil, 'gil', ['--user', 'gil', '--machine', 'g1', 'handoff', '--from-session', 'goose', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff') || f.includes('.baton/handoff')), next.stdout);
});

test('Continue on one machine, no hub: its session handed to Codex as cora/continue with exit codes only where Continue records them, and a Claude Code session handed to Continue as a rule in .continue/rules kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const cora = path.join(dir, 'home-cora');
  await mkdir(cora, { recursive: true });
  const repo = await clone(cora, 'cora', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Continue's sessions, where CONTINUE_GLOBAL_DIR points them (the child processes get <home>/continue-data).
  const json = continueIdeSession(repo);
  await writeContinueSessions(path.join(cora, 'continue-data'), [{ id: CONTINUE_IDE_ID, dir: json.workspaceDirectory as string, created: Date.parse('2026-12-20T10:00:00Z'), json }]);

  const sent = await baton(cora, 'cora', ['--user', 'cora', '--machine', 'c1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Continue session 3f2b8c1e \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `npm test` \(exit 1\)\n- `node \.\/missing\.js`/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Continue\):\*\*\n\n- `sleep 600`\n- `git push --force origin main`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by cora\/continue@c1 .*\| to: codex/);
  const codex = await baton(cora, 'cora', ['--user', 'cora', '--machine', 'c1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as cora\/codex@c1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Continue session/);
  assert.match(codex.stdout, /- Should the README mention PORT too\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Continue: a Claude Code session, beside the repository's own AGENTS.md (which Continue reads too).
  await writeClaude(path.join(cora, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toContinue = await baton(cora, 'cora', ['--user', 'cora', '--machine', 'c1', 'handoff', '--from-session', 'claude-code', '--to', 'continue', '--yes', '-m', 'Over to Continue.'], repo);
  assert.equal(toContinue.code, 0, toContinue.stderr);
  assert.match(toContinue.stdout, /handoff\/main v2 .* by cora\/claude-code@c1 .*\| to: continue/);
  const before = git(cora, 'cora', repo, 'status', '--porcelain');
  const picked = await baton(cora, 'cora', ['--user', 'cora', '--machine', 'c1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as cora\/continue@c1/);
  assert.match(picked.stdout, /Brief written to \.continue\/rules\/baton-handoff\.md for Continue \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Continue reads it too\./);
  assert.match(picked.stdout, /Next: open this folder in Continue /);
  const md = await readFile(path.join(repo, '.continue', 'rules', 'baton-handoff.md'), 'utf8');
  assert.match(md, /^---\nname: Baton handoff\ndescription: [^\n]*\nalwaysApply: true\n---\n\n<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Continue\n/);
  assert.match(md, /Handoff note from cora\/claude-code@c1:\n\n> Over to Continue\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(cora, 'cora', repo, 'status', '--porcelain'), before, 'the rule file is not a change git sees');
  // The rule never travels: the next handoff's code state does not carry it.
  const next = await baton(cora, 'cora', ['--user', 'cora', '--machine', 'c1', 'handoff', '--from-session', 'continue', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('baton-handoff') || f.includes('.continue')), next.stdout);
});

test('Qwen Code on one machine, no hub: its session handed to Codex as quinn/qwen with its plan and exit codes, and a Claude Code session handed to Qwen Code as .qwen/QWEN.local.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const quinn = path.join(dir, 'home-quinn');
  await mkdir(quinn, { recursive: true });
  const repo = await clone(quinn, 'quinn', 'app');
  await writeFile(path.join(repo, 'src', 'config.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  // Qwen Code's session where it keeps them: ~/.qwen/projects/<folder>/chats (HOME is this person's temp home).
  await writeQwenSession(path.join(quinn, '.qwen'), qwenProjectName(repo), repo);

  const sent = await baton(quinn, 'quinn', ['--user', 'quinn', '--machine', 'q1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Qwen Code session 7c1e9a42 \(2026-12-20 09:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /\*\*Commands whose last run failed:\*\*\n\n- `node test\.js` \(exit 1\)\n- `sleep 999`/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Qwen Code\):\*\*\n\n- `npm run e2e`\n- `node slow\.js`\n- `git push --force origin main`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by quinn\/qwen@q1 .*\| to: codex/);
  const codex = await baton(quinn, 'quinn', ['--user', 'quinn', '--machine', 'q1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as quinn\/codex@q1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Qwen Code session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Which file holds the default greeting\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Qwen Code: a Claude Code session, beside the repository's own AGENTS.md (which Qwen Code reads too).
  await writeClaude(path.join(quinn, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toQwen = await baton(quinn, 'quinn', ['--user', 'quinn', '--machine', 'q1', 'handoff', '--from-session', 'claude-code', '--to', 'qwen', '--yes', '-m', 'Over to Qwen Code.'], repo);
  assert.equal(toQwen.code, 0, toQwen.stderr);
  assert.match(toQwen.stdout, /handoff\/main v2 .* by quinn\/claude-code@q1 .*\| to: qwen/);
  const before = git(quinn, 'quinn', repo, 'status', '--porcelain');
  const picked = await baton(quinn, 'quinn', ['--user', 'quinn', '--machine', 'q1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as quinn\/qwen@q1/);
  assert.match(picked.stdout, /Brief written to \.qwen\/QWEN\.local\.md for Qwen Code \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Qwen Code reads it too\./);
  assert.match(picked.stdout, /Next: start Qwen Code \(qwen\) in this folder/);
  const md = await readFile(path.join(repo, '.qwen', 'QWEN.local.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Qwen Code\n/);
  assert.match(md, /Handoff note from quinn\/claude-code@q1:\n\n> Over to Qwen Code\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(quinn, 'quinn', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(quinn, 'quinn', ['--user', 'quinn', '--machine', 'q1', 'handoff', '--from-session', 'qwen', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('QWEN.local') || f.includes('.qwen')), next.stdout);
});

test('Crush on one machine, no hub: its session handed to Codex as chuck/crush with its plan and exit codes, and a Claude Code session handed to Crush as CRUSH.local.md kept out of git, beside the repository\'s own AGENTS.md', { skip: sqliteWriter() === undefined ? 'no SQLite writer here' : false }, async () => {
  const chuck = path.join(dir, 'home-chuck');
  await mkdir(chuck, { recursive: true });
  const repo = await clone(chuck, 'chuck', 'app');
  // Crush's database where Crush keeps it: <repo>/.crush/crush.db, with the .gitignore Crush writes beside it.
  assert.ok(await writeCrushDb(path.join(repo, '.crush'), crushRows(repo)));

  const sent = await baton(chuck, 'chuck', ['--user', 'chuck', '--machine', 'c1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Crush session 5f0c2a9e \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `npm test` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run long` \(exit 2\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Crush\):\*\*\n\n- `npm run build`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by chuck\/crush@c1 .*\| to: codex/);
  const codex = await baton(chuck, 'chuck', ['--user', 'chuck', '--machine', 'c1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as chuck\/codex@c1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Crush session/);
  assert.match(codex.stdout, /\[in_progress\] run the linter/);
  assert.match(codex.stdout, /- Should the README mention PORT too\?/);
  for (const leak of [...LEAKS, 'LEAK-PERSON']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Crush: a Claude Code session, beside the repository's own AGENTS.md (which Crush reads too).
  await writeClaude(path.join(chuck, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toCrush = await baton(chuck, 'chuck', ['--user', 'chuck', '--machine', 'c1', 'handoff', '--from-session', 'claude-code', '--to', 'crush', '--yes', '-m', 'Over to Crush.'], repo);
  assert.equal(toCrush.code, 0, toCrush.stderr);
  assert.match(toCrush.stdout, /handoff\/main v2 .* by chuck\/claude-code@c1 .*\| to: crush/);
  const before = git(chuck, 'chuck', repo, 'status', '--porcelain');
  const picked = await baton(chuck, 'chuck', ['--user', 'chuck', '--machine', 'c1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as chuck\/crush@c1/);
  assert.match(picked.stdout, /Brief written to CRUSH\.local\.md for Crush \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Crush reads it too\./);
  assert.match(picked.stdout, /Next: start Crush \(crush\) at the top of this repository/);
  const md = await readFile(path.join(repo, 'CRUSH.local.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Crush\n/);
  assert.match(md, /Handoff note from chuck\/claude-code@c1:\n\n> Over to Crush\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(chuck, 'chuck', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels, nor Crush's database: the next handoff's code state carries neither.
  const next = await baton(chuck, 'chuck', ['--user', 'chuck', '--machine', 'c1', 'handoff', '--from-session', 'crush', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('CRUSH.local') || f.includes('.crush')), next.stdout);
});

test('Kimi CLI on one machine, no hub: its session handed to Codex as kim/kimi with its plan and exit codes, and a Claude Code session handed to Kimi CLI as .kimi/AGENTS.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const kim = path.join(dir, 'home-kim');
  await mkdir(kim, { recursive: true });
  const repo = await clone(kim, 'kim', 'app');
  // Kimi CLI's session where it keeps them: <share>/sessions/<MD5 of the folder>/<id>/wire.jsonl (KIMI_SHARE_DIR is this person's temp folder).
  await writeKimiSession(path.join(kim, 'kimi-share'), repo, KIMI_ID, kimiStory(repo));

  const sent = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Kimi CLI session 6a1f3c2e \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run build` \(exit 2\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Kimi CLI\):\*\*\n\n- `npm run serve`\n- `node slow\.js`\n- `npm run lint -- --fix`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by kim\/kimi@k1 .*\| to: codex/);
  const codex = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as kim\/codex@k1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Kimi CLI session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Keep the flag on by default\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Kimi CLI: a Claude Code session, beside the repository's own AGENTS.md (which Kimi CLI reads too).
  await writeClaude(path.join(kim, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toKimi = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'handoff', '--from-session', 'claude-code', '--to', 'kimi', '--yes', '-m', 'Over to Kimi CLI.'], repo);
  assert.equal(toKimi.code, 0, toKimi.stderr);
  assert.match(toKimi.stdout, /handoff\/main v2 .* by kim\/claude-code@k1 .*\| to: kimi/);
  const before = git(kim, 'kim', repo, 'status', '--porcelain');
  const picked = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as kim\/kimi@k1/);
  assert.match(picked.stdout, /Brief written to \.kimi\/AGENTS\.md for Kimi CLI \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Kimi CLI reads it too\./);
  assert.match(picked.stdout, /Next: start a new Kimi CLI session \(kimi\) in this repository/);
  const md = await readFile(path.join(repo, '.kimi', 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Kimi CLI\n/);
  assert.match(md, /Handoff note from kim\/claude-code@k1:\n\n> Over to Kimi CLI\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(kim, 'kim', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'handoff', '--from-session', 'kimi', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.kimi')), next.stdout);
});

test('Codewhale on one machine, no hub: its session handed to Codex as cw/codewhale with its plan and exit codes, and a Claude Code session handed to Codewhale as .codewhale/rules/baton-handoff.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const cw = path.join(dir, 'home-cw');
  await mkdir(cw, { recursive: true });
  const repo = await clone(cw, 'cw', 'app');
  // Codewhale's saved session where it keeps them: <codewhale home>/sessions/<id>.json (BATON_CODEWHALE_DIR is this person's temp folder).
  await writeCodewhaleSession(path.join(cw, 'codewhale-data'), CODEWHALE_ID, codewhaleDoc(repo, codewhaleStory(repo)));

  const sent = await baton(cw, 'cw', ['--user', 'cw', '--machine', 'm1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Codewhale session c0de3a1e \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run build` \(exit 2\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Codewhale\):\*\*\n\n- `node mystery\.js`\n- `npm run serve`\n- `npm run e2e`\n- `npm run watch`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by cw\/codewhale@m1 .*\| to: codex/);
  const codex = await baton(cw, 'cw', ['--user', 'cw', '--machine', 'm1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as cw\/codex@m1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Codewhale session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Keep the flag on by default\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Codewhale: a Claude Code session, beside the repository's own AGENTS.md (which Codewhale reads too).
  await writeClaude(path.join(cw, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toCw = await baton(cw, 'cw', ['--user', 'cw', '--machine', 'm1', 'handoff', '--from-session', 'claude-code', '--to', 'codewhale', '--yes', '-m', 'Over to Codewhale.'], repo);
  assert.equal(toCw.code, 0, toCw.stderr);
  assert.match(toCw.stdout, /handoff\/main v2 .* by cw\/claude-code@m1 .*\| to: codewhale/);
  const before = git(cw, 'cw', repo, 'status', '--porcelain');
  const picked = await baton(cw, 'cw', ['--user', 'cw', '--machine', 'm1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as cw\/codewhale@m1/);
  assert.match(picked.stdout, /Brief written to \.codewhale\/rules\/baton-handoff\.md for Codewhale \(a project rule read beside your AGENTS\.md and \.codewhale\/rules when Codewhale starts at the top of this repository; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: Codewhale reads it too\./);
  assert.match(picked.stdout, /Next: start a new Codewhale session \(codewhale\) at the top of this repository/);
  const md = await readFile(path.join(repo, '.codewhale', 'rules', 'baton-handoff.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Codewhale\n/);
  assert.match(md, /Handoff note from cw\/claude-code@m1:\n\n> Over to Codewhale\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(cw, 'cw', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(cw, 'cw', ['--user', 'cw', '--machine', 'm1', 'handoff', '--from-session', 'codewhale', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.codewhale')), next.stdout);
});

test('Freehand on one machine, no hub: its session handed to Codex as freehand/freehand with its exit codes, and a Claude Code session handed to Freehand as AGENTS.md (the repository has none of its own), kept out of git', async () => {
  const who = path.join(dir, 'home-freehand');
  await mkdir(who, { recursive: true });
  const repo = await clone(who, 'freehand', 'app');
  // Freehand's session where it keeps them: <home>/sessions/<id>/transcript.json (FREEHAND_HOME is this person's temp folder).
  await writeFreehandSession(path.join(who, 'freehand-home'), repo, FREEHAND_ID, freehandStory(repo));

  const sent = await baton(who, 'freehand', ['--user', 'freehand', '--machine', 'f1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Freehand session 20261220 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Freehand\):\*\*\n\n- `node flaky\.js`\n- `npm run lint -- --fix`\n- `echo hi`\n- `npm run serve`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by freehand\/freehand@f1 .*\| to: codex/);
  const codex = await baton(who, 'freehand', ['--user', 'freehand', '--machine', 'f1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as freehand\/codex@f1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Freehand session/);
  assert.match(codex.stdout, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(codex.stdout, /- Should test\.js trim GREETING too\?/);
  for (const leak of [...LEAKS, 'LEAK-USER-AGENTS', 'LEAK-PROJECT-AGENTS', 'LEAK-STATUS', 'LEAK-SUMMARY']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Freehand: a Claude Code session. The repository has no AGENTS.md of its own, so the brief goes to AGENTS.md.
  await writeClaude(path.join(who, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toFreehand = await baton(who, 'freehand', ['--user', 'freehand', '--machine', 'f1', 'handoff', '--from-session', 'claude-code', '--to', 'freehand', '--yes', '-m', 'Over to Freehand.'], repo);
  assert.equal(toFreehand.code, 0, toFreehand.stderr);
  assert.match(toFreehand.stdout, /handoff\/main v2 .* by freehand\/claude-code@f1 .*\| to: freehand/);
  const before = git(who, 'freehand', repo, 'status', '--porcelain');
  const picked = await baton(who, 'freehand', ['--user', 'freehand', '--machine', 'f1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as freehand\/freehand@f1/);
  assert.match(picked.stdout, /Brief written to AGENTS\.md for Freehand \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start a new Freehand session \(freehand\) in this repository, in a folder you trust/);
  const md = await readFile(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Freehand\n/);
  assert.match(md, /Handoff note from freehand\/claude-code@f1:\n\n> Over to Freehand\./);
  assert.equal(git(who, 'freehand', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(who, 'freehand', ['--user', 'freehand', '--machine', 'f1', 'handoff', '--from-session', 'freehand', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f === 'AGENTS.md' || f.includes('.baton')), next.stdout);

});

test('Forge on one machine, no hub: its session handed to Codex as fay/forge with its plan and exit codes, and a Claude Code session handed to Forge as AGENTS.md kept out of git', { skip: sqliteWriter() === undefined ? 'no SQLite writer here' : false }, async () => {
  const fay = path.join(dir, 'home-fay');
  await mkdir(fay, { recursive: true });
  const repo = await clone(fay, 'fay', 'app');
  // Forge's one database for every workspace: ~/.forge/.forge.db (FORGE_CONFIG, or ~/forge if that folder exists); this person's HOME is the temp folder.
  await writeForgeDb(path.join(fay, '.forge'), forgeRows(repo));

  const sent = await baton(fay, 'fay', ['--user', 'fay', '--machine', 'f1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Forge session 2f4c5e6a \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Forge\):\*\*\n\n- `node slow\.js`\n- `npm run dev`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by fay\/forge@f1 .*\| to: codex/);
  for (const leak of [...LEAKS, 'LEAK-RENDERED', 'LEAK-PIPED', 'LEAK-TASK', 'LEAK-OTHER']) assert.ok(!sent.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked into the handoff`);
  const codex = await baton(fay, 'fay', ['--user', 'fay', '--machine', 'f1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as fay\/codex@f1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Forge session/);
  assert.match(codex.stdout, /\[in_progress\] run the linter/);
  assert.match(codex.stdout, /- Should test\.js trim GREETING too\?/);
  for (const leak of [...LEAKS, 'LEAK-RENDERED', 'LEAK-PIPED', 'LEAK-TASK', 'LEAK-OTHER']) assert.ok(!codex.stdout.includes(leak), `"${leak}" leaked into the brief`);

  // And to Forge: a Claude Code session, as AGENTS.md at the top of the repository (Forge reads it with the git root's when a session starts).
  await writeClaude(path.join(fay, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toForge = await baton(fay, 'fay', ['--user', 'fay', '--machine', 'f1', 'handoff', '--from-session', 'claude-code', '--to', 'forge', '--yes', '-m', 'Over to Forge.'], repo);
  assert.equal(toForge.code, 0, toForge.stderr);
  assert.match(toForge.stdout, /handoff\/main v2 .* by fay\/claude-code@f1 .*\| to: forge/);
  const before = git(fay, 'fay', repo, 'status', '--porcelain');
  const picked = await baton(fay, 'fay', ['--user', 'fay', '--machine', 'f1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as fay\/forge@f1/);
  assert.match(picked.stdout, /Brief written to AGENTS\.md for Forge \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start a new Forge session \(forge\) in this repository/);
  const md = await readFile(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Forge\n/);
  assert.match(md, /Handoff note from fay\/claude-code@f1:\n\n> Over to Forge\./);
  assert.equal(git(fay, 'fay', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(fay, 'fay', ['--user', 'fay', '--machine', 'f1', 'handoff', '--from-session', 'forge', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f === 'AGENTS.md'), next.stdout);
});

test('OpenHands on one machine, no hub: its conversation handed to Codex as owen/openhands with its plan and exit codes, and a Claude Code session handed to OpenHands as .openhands/skills/baton-handoff.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const owen = path.join(dir, 'home-owen');
  await mkdir(owen, { recursive: true });
  const repo = await clone(owen, 'owen', 'app');
  // OpenHands's conversations where its CLI keeps them (~/.openhands/conversations, here under BATON_OPENHANDS_DIR): base_state.json names the folder.
  await writeOpenHandsConversation(path.join(owen, 'openhands'), repo, OPENHANDS_ID, openhandsStory(repo));

  const sent = await baton(owen, 'owen', ['--user', 'owen', '--machine', 'o1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your OpenHands session 1f0e9d8c \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `npm run slow`\n- `npm run build` \(exit 2\)/);
  assert.doesNotMatch(sent.stderr, /- `node test\.js`/, 'the command passed on its last run');
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by OpenHands\):\*\*\n\n- `node slow\.js`\n- `npm run watch`\n- `npm run serve`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by owen\/openhands@o1 .*\| to: codex/);
  const codex = await baton(owen, 'owen', ['--user', 'owen', '--machine', 'o1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as owen\/codex@o1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from an OpenHands session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Keep the flag on by default\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-FILE-BODY', 'LEAK-TOOL-OUTPUT', 'LEAK-REASONING']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to OpenHands: a Claude Code session, beside the repository's own AGENTS.md (which OpenHands reads too).
  await writeClaude(path.join(owen, '.claude'), repo, SESSION, claudeSession(repo));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toOpenHands = await baton(owen, 'owen', ['--user', 'owen', '--machine', 'o1', 'handoff', '--from-session', 'claude-code', '--to', 'openhands', '--yes', '-m', 'Over to OpenHands.'], repo);
  assert.equal(toOpenHands.code, 0, toOpenHands.stderr);
  assert.match(toOpenHands.stdout, /handoff\/main v2 .* by owen\/claude-code@o1 .*\| to: openhands/);
  const before = git(owen, 'owen', repo, 'status', '--porcelain');
  const picked = await baton(owen, 'owen', ['--user', 'owen', '--machine', 'o1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as owen\/openhands@o1/);
  assert.match(picked.stdout, /Brief written to \.openhands\/skills\/baton-handoff\.md for OpenHands \(a project skill loaded into its repository context with the AGENTS\.md files when a conversation starts in this repository; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: OpenHands reads it too\./);
  assert.match(picked.stdout, /Next: start a new OpenHands conversation \(openhands, or a new conversation in Agent Canvas\) in this repository/);
  const md = await readFile(path.join(repo, '.openhands', 'skills', 'baton-handoff.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for OpenHands\n/);
  assert.match(md, /Handoff note from owen\/claude-code@o1:\n\n> Over to OpenHands\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(owen, 'owen', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(owen, 'owen', ['--user', 'owen', '--machine', 'o1', 'handoff', '--from-session', 'openhands', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.openhands')), next.stdout);
});

test('Mistral Vibe on one machine, no hub: its Unified session handed to Codex as v/vibe with its plan and exit codes, and a Claude Code session handed to Vibe as AGENTS.md kept out of git, or .baton/handoff.md beside the repository\'s own AGENTS.md', async () => {
  const v = path.join(dir, 'home-vibe');
  await mkdir(v, { recursive: true });
  const repo = await clone(v, 'v', 'app');
  // Vibe 3.x keeps its sessions in <VIBE_HOME>/logs/session/unified/<id>/ (BATON_VIBE_DIR is this person's temp folder).
  await writeVibeUnified(path.join(v, 'vibe-home'), repo, VIBE_ID, vibeUnifiedStory(repo));

  const sent = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Mistral Vibe session 7b2e4f10 \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run serve`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by v\/vibe@v1 .*\| to: codex/);
  const codex = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as v\/codex@v1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Mistral Vibe session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Keep the flag on by default\?/);
  for (const leak of [...LEAKS, 'LEAK-REASONING', 'LEAK-FILE-BODY', 'LEAK-TOOL-OUTPUT']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Vibe: a Claude Code session; the repository has no AGENTS.md yet, so the brief is AGENTS.md at its top.
  await writeClaude(path.join(v, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toVibe = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'handoff', '--from-session', 'claude-code', '--to', 'vibe', '--yes', '-m', 'Over to Vibe.'], repo);
  assert.equal(toVibe.code, 0, toVibe.stderr);
  assert.match(toVibe.stdout, /handoff\/main v2 .* by v\/claude-code@v1 .*\| to: vibe/);
  const before = git(v, 'v', repo, 'status', '--porcelain');
  const picked = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as v\/vibe@v1/);
  assert.match(picked.stdout, /Brief written to AGENTS\.md for Mistral Vibe \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start a new Mistral Vibe session \(vibe\) in this repository/);
  const md = await readFile(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Mistral Vibe\n/);
  assert.match(md, /Handoff note from v\/claude-code@v1:\n\n> Over to Vibe\./);
  assert.equal(git(v, 'v', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'handoff', '--from-session', 'vibe', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('AGENTS.md')), next.stdout);

  // A repository with its own AGENTS.md: the brief goes to .baton/handoff.md and Vibe is told to read it.
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  execFileSync('git', ['add', '-f', 'AGENTS.md'], { cwd: repo, env: homeEnv(v, 'v') });
  execFileSync('git', ['-c', 'user.name=v', '-c', 'user.email=v@example.invalid', 'commit', '--quiet', '-m', 'own AGENTS.md'], { cwd: repo, env: homeEnv(v, 'v') });
  const again = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'handoff', '--from-session', 'claude-code', '--to', 'vibe', '--yes', '-m', 'Over to Vibe again.'], repo);
  assert.equal(again.code, 0, again.stderr);
  const picked2 = await baton(v, 'v', ['--user', 'v', '--machine', 'v1', 'resume'], repo);
  assert.equal(picked2.code, 0, picked2.stderr);
  assert.match(picked2.stdout, /Brief written to \.baton\/handoff\.md for Mistral Vibe[^\n]*This repository has an AGENTS\.md of your own/);
  assert.match(picked2.stdout, /Next: start a new Mistral Vibe session \(vibe\) in this repository/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.match(await readFile(path.join(repo, '.baton', 'handoff.md'), 'utf8'), /# Handoff from a Claude Code session, for Mistral Vibe/);

  // And a Vibe 2.0+ folder (meta.json + messages.jsonl) is read the same way.
  const legacy = path.join(dir, 'home-vibe-legacy');
  await mkdir(legacy, { recursive: true });
  const repo2 = await clone(legacy, 'v2', 'app');
  await writeVibeLegacy(path.join(legacy, 'vibe-home'), repo2, VIBE_ID, vibeLegacyStory(repo2));
  const old = await baton(legacy, 'v2', ['--user', 'v2', '--machine', 'v2', 'handoff', '--from-session', 'vibe', '--yes', '-m', 'Old folder.'], repo2);
  assert.equal(old.code, 0, old.stderr);
  assert.match(old.stderr, /Brief from your Mistral Vibe session 7b2e4f10/);
});

test('Open Interpreter on one machine, no hub: its rollout under ~/.openinterpreter handed off as ana/open-interpreter with plan and exit codes, and a Claude Code session handed to Open Interpreter as its AGENTS.md block', async () => {
  const ana = path.join(dir, 'home-ana-oi');
  await mkdir(ana, { recursive: true });
  const repo = await clone(ana, 'ana', 'oi-app');
  // Open Interpreter keeps Codex's rollouts under its own home: ~/.openinterpreter/sessions/YYYY/MM/DD/rollout-*.jsonl (HOME is this person's temp folder).
  const oiId = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0110';
  await writeOpenInterpreter(path.join(ana, '.openinterpreter'), oiId, codexExecSession(repo, oiId));

  // From an Open Interpreter session: published as ana/open-interpreter; Codex is the default receiver (Open Interpreter is a Codex fork).
  const sent = await baton(ana, 'ana', ['--user', 'ana', '--machine', 'a1', 'handoff', '--from-session', 'open-interpreter', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Open Interpreter session 0193aaaa \(2026-12-19 12:00 to [^)]+ UTC\), for claude-code:/);
  assert.match(sent.stderr, /- `npm test` \(exit 1\)/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by ana\/open-interpreter@a1 .*\| to: claude-code/);
  const picked = await baton(ana, 'ana', ['--user', 'ana', '--machine', 'a1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as ana\/claude-code@a1/);
  assert.match(picked.stdout, /# CLAUDE\.md: handoff from an Open Interpreter session/);
  assert.match(picked.stdout, /- `npm test` \(exit 1\)/);
  assert.match(picked.stdout, /Files the session changed: `src\/cache\.js` \(edited\)/);
  for (const leak of [...LEAKS, 'LEAK-REASONING']) assert.ok(!picked.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // To Open Interpreter: a Claude Code session; the brief is the AGENTS.md block (Open Interpreter reads AGENTS.md, plan in update_plan).
  await writeClaude(path.join(ana, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  const toOi = await baton(ana, 'ana', ['--user', 'ana', '--machine', 'a1', 'handoff', '--from-session', 'claude-code', '--to', 'open-interpreter', '--yes', '-m', 'Over to Open Interpreter.'], repo);
  assert.equal(toOi.code, 0, toOi.stderr);
  assert.match(toOi.stdout, /handoff\/main v2 .* by ana\/claude-code@a1 .*\| to: open-interpreter/);
  const before = git(ana, 'ana', repo, 'status', '--porcelain');
  const resumed = await baton(ana, 'ana', ['--user', 'ana', '--machine', 'a1', 'resume', '--agent', 'open-interpreter'], repo);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, /Pickup recorded as ana\/open-interpreter@a1/);
  assert.match(resumed.stdout, /^# Handoff from a Claude Code session, for Open Interpreter$/m);
  assert.match(resumed.stdout, /Load it with `update_plan` \(same statuses\) and keep it current/);
  assert.match(resumed.stdout, /Handoff note from ana\/claude-code@a1:\n\n> Over to Open Interpreter\./);
  assert.match(resumed.stdout, /Next: start Open Interpreter \(interpreter\) in this folder and give it the AGENTS\.md block below/);
  // Like Codex, the block is printed, not written: the checkout stays clean.
  assert.equal(git(ana, 'ana', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
});

test('Amazon Q Developer CLI on one machine, no hub: its session handed to Codex as ana/amazon-q with its plan and exit codes, and a Claude Code session handed to Amazon Q as .amazonq/rules/baton-handoff.md kept out of git, beside the repository\'s own rules and AGENTS.md', { skip: sqliteWriter() === undefined ? 'no SQLite writer here (needs Node 22.13+ or the sqlite3 command)' : false }, async () => {
  const aq = path.join(dir, 'home-aq');
  await mkdir(aq, { recursive: true });
  const repo = await clone(aq, 'ana', 'app');
  // Amazon Q's saved conversation: a row of <data folder>/amazon-q/data.sqlite3 keyed by the folder it ran in.
  await writeAmazonQDb(path.join(aq, 'amazonq'), [{ key: repo, state: amazonqStoryState(repo) }]);

  const sent = await baton(aq, 'ana', ['--user', 'ana', '--machine', 'a1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Amazon Q Developer CLI session 8c4f1a2b \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Amazon Q Developer CLI\):\*\*\n\n- `npm run serve`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by ana\/amazon-q@a1 .*\| to: codex/);
  const codex = await baton(aq, 'ana', ['--user', 'ana', '--machine', 'a1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as ana\/codex@a1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from an Amazon Q Developer CLI session/);
  assert.match(codex.stdout, /\[completed\] read greet\.js/);
  assert.match(codex.stdout, /\[completed\] trim GREETING/);
  assert.match(codex.stdout, /\[pending\] run the tests/);
  assert.match(codex.stdout, /- Should test\.js trim GREETING too\?/);
  assert.ok(!codex.stdout.includes('I deny this tool request'), 'the refusal text is not a prompt');
  for (const leak of [...LEAKS, 'LEAK-TOOL-OUTPUT', 'LEAK-FILE-BODY', 'LEAK-TRANSCRIPT', 'LEAK-CONTEXT']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Amazon Q: a Claude Code session, beside the repository's own rules and AGENTS.md (which Amazon Q reads too).
  await writeClaude(path.join(aq, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  await mkdir(path.join(repo, '.amazonq', 'rules'), { recursive: true });
  await writeFile(path.join(repo, '.amazonq', 'rules', 'style.md'), '# Our style rule\n');
  const toAq = await baton(aq, 'ana', ['--user', 'ana', '--machine', 'a1', 'handoff', '--from-session', 'claude-code', '--to', 'amazon-q', '--yes', '-m', 'Over to Amazon Q.'], repo);
  assert.equal(toAq.code, 0, toAq.stderr);
  assert.match(toAq.stdout, /handoff\/main v2 .* by ana\/claude-code@a1 .*\| to: amazon-q/);
  const before = git(aq, 'ana', repo, 'status', '--porcelain');
  const picked = await baton(aq, 'ana', ['--user', 'ana', '--machine', 'a1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as ana\/amazon-q@a1/);
  assert.match(picked.stdout, /Brief written to \.amazonq\/rules\/baton-handoff\.md for Amazon Q Developer CLI \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own \.amazonq\/rules\/style\.md, AGENTS\.md are left as they are: Amazon Q reads them too\./);
  assert.match(picked.stdout, /Next: start a new Amazon Q Developer CLI session \(q chat\) at the top of this repository/);
  const md = await readFile(path.join(repo, '.amazonq', 'rules', 'baton-handoff.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Amazon Q Developer CLI\n/);
  assert.match(md, /Handoff note from ana\/claude-code@a1:\n\n> Over to Amazon Q\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(await readFile(path.join(repo, '.amazonq', 'rules', 'style.md'), 'utf8'), '# Our style rule\n');
  assert.equal(git(aq, 'ana', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(aq, 'ana', ['--user', 'ana', '--machine', 'a1', 'handoff', '--from-session', 'amazon-q', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.endsWith('.amazonq/rules/baton-handoff.md')), next.stdout);
});

test('Deep Code CLI on one machine, no hub: its session handed to Codex as dana/deepcode with its plan and exit codes, and a Claude Code session handed to Deep Code CLI as .deepcode/AGENTS.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const dana = path.join(dir, 'home-dana');
  await mkdir(dana, { recursive: true });
  const repo = await clone(dana, 'dana', 'app');
  // Deep Code CLI's session where it keeps them: ~/.deepcode/projects/<project code>/<id>.jsonl (BATON_DEEPCODE_DIR is this person's temp home).
  await writeDeepCodeSession(path.join(dana, '.deepcode'), repo, DEEPCODE_ID, deepCodeStory(repo));

  const sent = await baton(dana, 'dana', ['--user', 'dana', '--machine', 'd1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Deep Code CLI session 9b3e7c1a \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run build` \(exit 2\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Deep Code CLI\):\*\*\n\n- `npm run lint -- --fix`\n- `npm run serve`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by dana\/deepcode@d1 .*\| to: codex/);
  const codex = await baton(dana, 'dana', ['--user', 'dana', '--machine', 'd1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as dana\/codex@d1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Deep Code CLI session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Keep the flag on by default\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Deep Code CLI: a Claude Code session, beside the repository's own AGENTS.md (which stays as it is).
  await writeClaude(path.join(dana, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toDc = await baton(dana, 'dana', ['--user', 'dana', '--machine', 'd1', 'handoff', '--from-session', 'claude-code', '--to', 'deepcode', '--yes', '-m', 'Over to Deep Code CLI.'], repo);
  assert.equal(toDc.code, 0, toDc.stderr);
  assert.match(toDc.stdout, /handoff\/main v2 .* by dana\/claude-code@d1 .*\| to: deepcode/);
  const before = git(dana, 'dana', repo, 'status', '--porcelain');
  const picked = await baton(dana, 'dana', ['--user', 'dana', '--machine', 'd1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as dana\/deepcode@d1/);
  assert.match(picked.stdout, /Brief written to \.deepcode\/AGENTS\.md for Deep Code CLI \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is\./);
  assert.match(picked.stdout, /Next: start a new Deep Code CLI session \(deepcode\) at the top of this repository/);
  const md = await readFile(path.join(repo, '.deepcode', 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Deep Code CLI\n/);
  assert.match(md, /Handoff note from dana\/claude-code@d1:\n\n> Over to Deep Code CLI\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(dana, 'dana', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(dana, 'dana', ['--user', 'dana', '--machine', 'd1', 'handoff', '--from-session', 'deepcode', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.deepcode')), next.stdout);
});

test('MiMo Code on one machine, no hub: its session handed to Codex as kim/mimocode with its task plan and exit codes, and a Claude Code session handed to MiMo Code as BATON-HANDOFF.md named in mimocode.json "instructions", beside the repository\'s own AGENTS.md', async () => {
  const kim = path.join(dir, 'home-kim-mimo');
  await mkdir(kim, { recursive: true });
  const repo = await clone(kim, 'kim', 'app-mimo');
  // MiMo Code's session where it keeps it: mimocode.db in its data folder (BATON_MIMOCODE_DIR is this person's temp folder).
  const db = await writeMimoDb(path.join(kim, 'mimocode-data'), mimoSql(mimoStory(repo)));
  assert.ok(db, 'no SQLite writer here');

  const sent = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'handoff', '--from-session', 'mimocode', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your MiMo Code session ses_8f3a \(2026-12-21 09:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `npm test` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by MiMo Code\):\*\*\n\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by kim\/mimocode@k1 .*\| to: codex/);
  const codex = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as kim\/codex@k1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a MiMo Code session/);
  assert.match(codex.stdout, /Read PORT in src\/server\.js/);
  assert.match(codex.stdout, /Wait on the API review/);
  assert.match(codex.stdout, /- Do you want the old --port flag kept as a fallback\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);
  assert.ok(codex.stdout.includes(MIMOCODE_ID.slice(0, 4)), 'the session id is named');

  // And to MiMo Code: a Claude Code session, beside the repository's own AGENTS.md (which MiMo Code reads too).
  await writeClaude(path.join(kim, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toMimo = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'handoff', '--from-session', 'claude-code', '--to', 'mimocode', '--yes', '-m', 'Over to MiMo Code.'], repo);
  assert.equal(toMimo.code, 0, toMimo.stderr);
  assert.match(toMimo.stdout, /handoff\/main v2 .* by kim\/claude-code@k1 .*\| to: mimocode/);
  const before = git(kim, 'kim', repo, 'status', '--porcelain');
  const picked = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as kim\/mimocode@k1/);
  assert.match(picked.stdout, /Brief written to BATON-HANDOFF\.md for MiMo Code; listed in \.git\/info\/exclude, so never committed or handed on\. This repository's own AGENTS\.md is left as it is \(a new AGENTS\.md would be read in its place\); BATON-HANDOFF\.md is added to "instructions" in mimocode\.json, so MiMo Code reads it too/);
  assert.match(picked.stdout, /Next: start MiMo Code \(mimo\) in this folder/);
  const md = await readFile(path.join(repo, 'BATON-HANDOFF.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for MiMo Code\n/);
  assert.match(md, /Handoff note from kim\/claude-code@k1:\n\n> Over to MiMo Code\./);
  assert.deepEqual(JSON.parse(await readFile(path.join(repo, 'mimocode.json'), 'utf8')), { $schema: 'https://mimo.xiaomi.com/mimocode/config.json', instructions: ['BATON-HANDOFF.md'] });
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(kim, 'kim', repo, 'status', '--porcelain'), before, 'the brief and config are not changes git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(kim, 'kim', ['--user', 'kim', '--machine', 'k1', 'handoff', '--from-session', 'mimocode', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('mimocode') || f.includes('BATON-HANDOFF')), next.stdout);
});

test("oh-my-pi on one machine, no hub: its session handed to Codex as yuki/omp with its plan and exit codes, and a Claude Code session handed to oh-my-pi as .omp/AGENTS.md kept out of git, beside the repository's own AGENTS.md", async () => {
  const yuki = path.join(dir, 'home-yuki');
  await mkdir(yuki, { recursive: true });
  const repo = await clone(yuki, 'yuki', 'app');
  // oh-my-pi's sessions where it keeps them: <agent dir>/sessions/<bucket>/<timestamp>_<id>.jsonl (~/.omp/agent here, HOME is this person's temp folder).
  await writeOmpSession(path.join(yuki, '.omp', 'agent'), repo, OMP_ID, ompStory(repo));

  const sent = await baton(yuki, 'yuki', ['--user', 'yuki', '--machine', 'm1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your oh-my-pi session 019c625b \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `npm run lint` \(exit 1\)/);
  assert.match(sent.stderr, /- `make test` \(exit 2\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by oh-my-pi\):\*\*\n\n- `npm run serve`\n- `node slow\.js`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by yuki\/omp@m1 .*\| to: codex/);
  const codex = await baton(yuki, 'yuki', ['--user', 'yuki', '--machine', 'm1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as yuki\/codex@m1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a oh-my-pi session/);
  assert.match(codex.stdout, /\[in_progress\] trim GREETING/);
  assert.match(codex.stdout, /- Which node version \(and & why\)\?/);
  for (const leak of [...LEAKS, 'LEAK-SIDECHAIN', 'LEAK-REASONING', 'LEAK-FILE-BODY']) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to oh-my-pi: a Claude Code session, beside the repository's own AGENTS.md (which oh-my-pi reads too).
  await writeClaude(path.join(yuki, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toOmp = await baton(yuki, 'yuki', ['--user', 'yuki', '--machine', 'm1', 'handoff', '--from-session', 'claude-code', '--to', 'omp', '--yes', '-m', 'Over to oh-my-pi.'], repo);
  assert.equal(toOmp.code, 0, toOmp.stderr);
  assert.match(toOmp.stdout, /handoff\/main v2 .* by yuki\/claude-code@m1 .*\| to: omp/);
  const before = git(yuki, 'yuki', repo, 'status', '--porcelain');
  const picked = await baton(yuki, 'yuki', ['--user', 'yuki', '--machine', 'm1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as yuki\/omp@m1/);
  assert.match(picked.stdout, /Brief written to \.omp\/AGENTS\.md for oh-my-pi \([^)]*; listed in \.git\/info\/exclude, so never committed or handed on\)\. This repository's own AGENTS\.md is left as it is: oh-my-pi reads it too\./);
  assert.match(picked.stdout, /Next: start an oh-my-pi session \(omp\) at the top of this repository/);
  const md = await readFile(path.join(repo, '.omp', 'AGENTS.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for oh-my-pi\n/);
  assert.match(md, /Handoff note from yuki\/claude-code@m1:\n\n> Over to oh-my-pi\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(yuki, 'yuki', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(yuki, 'yuki', ['--user', 'yuki', '--machine', 'm1', 'handoff', '--from-session', 'omp', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.omp')), next.stdout);
});

test('pi on one machine, no hub: its session handed to Codex as pat/pi with its exit codes and open question, and a Claude Code session handed to pi as .pi/APPEND_SYSTEM.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const pat = path.join(dir, 'home-pat');
  await mkdir(pat, { recursive: true });
  const repo = await clone(pat, 'pat', 'app');
  // pi's session where it keeps them: <agent dir>/sessions/--<encoded folder>--/<timestamp>_<id>.jsonl (BATON_PI_DIR is this person's temp agent dir: homeEnv sets it to pi-data).
  await writePiSession(path.join(pat, 'pi-agent'), repo, PI_ID, piStory(repo));

  const sent = await baton(pat, 'pat', ['--user', 'pat', '--machine', 'p1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your pi session 6a1f3c2e \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run build`\n/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by pi\):\*\*\n\n- `npm run lint -- --fix`\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by pat\/pi@p1 .*\| to: codex/);
  const codex = await baton(pat, 'pat', ['--user', 'pat', '--machine', 'p1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as pat\/codex@p1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a pi session/);
  assert.match(codex.stdout, /- Should test\.js trim GREETING too\?/);
  for (const leak of [...LEAKS]) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to pi: a Claude Code session, beside the repository's own AGENTS.md (which pi reads too).
  await writeClaude(path.join(pat, '.claude'), repo, SESSION, claudeSession(repo));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toPi = await baton(pat, 'pat', ['--user', 'pat', '--machine', 'p1', 'handoff', '--from-session', 'claude-code', '--to', 'pi', '--yes', '-m', 'Over to pi.'], repo);
  assert.equal(toPi.code, 0, toPi.stderr);
  assert.match(toPi.stdout, /handoff\/main v2 .* by pat\/claude-code@p1 .*\| to: pi/);
  const before = git(pat, 'pat', repo, 'status', '--porcelain');
  const picked = await baton(pat, 'pat', ['--user', 'pat', '--machine', 'p1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as pat\/pi@p1/);
  assert.match(picked.stdout, /Brief written to \.pi\/APPEND_SYSTEM\.md for pi \(appended to its system prompt when a session starts at the top of this repository, in a project you trust; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start pi at the top of this repository and trust the project when pi asks/);
  const md = await readFile(path.join(repo, '.pi', 'APPEND_SYSTEM.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for pi\n/);
  assert.match(md, /Handoff note from pat\/claude-code@p1:\n\n> Over to pi\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(pat, 'pat', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(pat, 'pat', ['--user', 'pat', '--machine', 'p1', 'handoff', '--from-session', 'pi', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.pi')), next.stdout);
});

test('Janus on one machine, no hub: its session handed to Codex as jan/janus with its exit codes and open question, and a Claude Code session handed to Janus as .janus/APPEND_SYSTEM.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const jan = path.join(dir, 'home-jan');
  await mkdir(jan, { recursive: true });
  const repo = await clone(jan, 'jan', 'app');
  // Janus's session where it keeps them: <agent dir>/sessions/--<encoded folder>--/<timestamp>_<id>.jsonl (BATON_JANUS_DIR is this person's temp agent dir: homeEnv sets it to janus-agent).
  await writePiSession(path.join(jan, 'janus-agent'), repo, PI_ID, piStory(repo));

  const sent = await baton(jan, 'jan', ['--user', 'jan', '--machine', 'j1', 'handoff', '--from-session', 'janus', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your Janus session 6a1f3c2e \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /- `npm run build`\n/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by Janus\):\*\*\n\n- `npm run lint -- --fix`\n- `npm run e2e`/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by jan\/janus@j1 .*\| to: codex/);
  const codex = await baton(jan, 'jan', ['--user', 'jan', '--machine', 'j1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as jan\/codex@j1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a Janus session/);
  assert.match(codex.stdout, /- Should test\.js trim GREETING too\?/);
  for (const leak of [...LEAKS]) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to Janus: a Claude Code session, beside the repository's own AGENTS.md (which Janus reads too).
  await writeClaude(path.join(jan, '.claude'), repo, SESSION, claudeSession(repo));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toJanus = await baton(jan, 'jan', ['--user', 'jan', '--machine', 'j1', 'handoff', '--from-session', 'claude-code', '--to', 'janus', '--yes', '-m', 'Over to Janus.'], repo);
  assert.equal(toJanus.code, 0, toJanus.stderr);
  assert.match(toJanus.stdout, /handoff\/main v2 .* by jan\/claude-code@j1 .*\| to: janus/);
  const before = git(jan, 'jan', repo, 'status', '--porcelain');
  const picked = await baton(jan, 'jan', ['--user', 'jan', '--machine', 'j1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as jan\/janus@j1/);
  assert.match(picked.stdout, /Brief written to \.janus\/APPEND_SYSTEM\.md for Janus \(appended to its system prompt when a session starts at the top of this repository, in a project you trust; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start janus at the top of this repository and trust the project when Janus asks/);
  const md = await readFile(path.join(repo, '.janus', 'APPEND_SYSTEM.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for Janus\n/);
  assert.match(md, /Handoff note from jan\/claude-code@j1:\n\n> Over to Janus\./);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(jan, 'jan', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(jan, 'jan', ['--user', 'jan', '--machine', 'j1', 'handoff', '--from-session', 'janus', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.janus')), next.stdout);
});

test('jcode on one machine, no hub: its session handed to Codex as jess/jcode with its exit codes and open question, and a Claude Code session handed to jcode as .jcode/prompt-overlay.md kept out of git, beside the repository\'s own AGENTS.md', async () => {
  const jess = path.join(dir, 'home-jess');
  await mkdir(jess, { recursive: true });
  const repo = await clone(jess, 'jess', 'app');
  // jcode's session where it keeps it: <jcode home>/sessions/<id>.json (BATON_JCODE_DIR is this person's temp home: homeEnv sets it to jcode-home).
  await writeJcodeSession(path.join(jess, 'jcode-home'), JCODE_ID, jcodeStory(repo));

  const sent = await baton(jess, 'jess', ['--user', 'jess', '--machine', 'q1', 'handoff', '--from-session', '--yes', '-m', 'Over to Codex.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /Brief from your jcode session session_ \(2026-12-20 10:00 to [^)]+ UTC\), for codex:/);
  assert.match(sent.stderr, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(sent.stderr, /\*\*Commands run \(outcome not recorded by jcode\):\*\*\n\n- `npm run build`\n- `npm run serve`\n- `npm run e2e`/);
  assert.match(sent.stderr, /- Should test\.js trim GREETING too\?/);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by jess\/jcode@q1 .*\| to: codex/);
  const codex = await baton(jess, 'jess', ['--user', 'jess', '--machine', 'q1', 'resume'], repo);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /Pickup recorded as jess\/codex@q1/);
  assert.match(codex.stdout, /# AGENTS\.md: handoff from a jcode session/);
  assert.match(codex.stdout, /- Should test\.js trim GREETING too\?/);
  for (const leak of [...LEAKS]) assert.ok(!codex.stdout.includes(leak) && !sent.stderr.includes(leak), `"${leak}" leaked`);

  // And to jcode: a Claude Code session, beside the repository's own AGENTS.md (which jcode reads too).
  await writeClaude(path.join(jess, '.claude'), repo, SESSION, claudeSession(repo));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Our own agent rules\n');
  const toJcode = await baton(jess, 'jess', ['--user', 'jess', '--machine', 'q1', 'handoff', '--from-session', 'claude-code', '--to', 'jcode', '--yes', '-m', 'Over to jcode.'], repo);
  assert.equal(toJcode.code, 0, toJcode.stderr);
  assert.match(toJcode.stdout, /handoff\/main v2 .* by jess\/claude-code@q1 .*\| to: jcode/);
  const before = git(jess, 'jess', repo, 'status', '--porcelain');
  const picked = await baton(jess, 'jess', ['--user', 'jess', '--machine', 'q1', 'resume'], repo);
  assert.equal(picked.code, 0, picked.stderr);
  assert.match(picked.stdout, /Pickup recorded as jess\/jcode@q1/);
  assert.match(picked.stdout, /Brief written to \.jcode\/prompt-overlay\.md for jcode \(read into its system prompt when a session starts at the top of this repository; listed in \.git\/info\/exclude, so never committed or handed on\)\./);
  assert.match(picked.stdout, /Next: start a new jcode session \(jcode\) at the top of this repository/);
  const md = await readFile(path.join(repo, '.jcode', 'prompt-overlay.md'), 'utf8');
  assert.match(md, /^<!-- baton-handoff: [^\n]*-->\n\n# Handoff from a Claude Code session, for jcode\n/);
  assert.match(md, /Handoff note from jess\/claude-code@q1:\n\n> Over to jcode\./);
  assert.match(md, /## To-dos\n\nRecreate them with todo \(add items with name, status pending, in_progress or completed, priority and confidence\)/);
  assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# Our own agent rules\n');
  assert.equal(git(jess, 'jess', repo, 'status', '--porcelain'), before, 'the brief is not a change git sees');
  // The brief never travels: the next handoff's code state does not carry it.
  const next = await baton(jess, 'jess', ['--user', 'jess', '--machine', 'q1', 'handoff', '--from-session', 'jcode', '--yes', '--json'], repo);
  assert.equal(next.code, 0, next.stderr);
  assert.ok(!JSON.parse(next.stdout).code_state.files.some((f: string) => f.includes('.jcode')), next.stdout);
});

test('baton_publish over MCP with code_from and from_session publishes the brief with the code, as `baton handoff --from-session` does', async () => {
  const env = homeEnv(alice, 'alice');
  Object.assign(env, { BATON_USER: 'alice', BATON_AGENT: 'claude-code', BATON_MACHINE: 'a1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: mcp, env, stderr: 'ignore' });
  const claude = new Client({ name: 'claude-code', version: '0.0.0' });
  await claude.connect(transport);
  clients.push(claude);
  const call = async (c: Client, name: string, args: Record<string, unknown>): Promise<{ text: string; res: any }> => {
    const res: any = await c.callTool({ name, arguments: args });
    return { text: (res.content as any[]).map((x) => x.text ?? '').join('\n'), res };
  };

  // Without "prompts": the prompts stay home; a Claude Code session is addressed to Codex by default.
  const quiet = await call(claude, 'baton_publish', { name: 'handoff/mcp-quiet', code_from: aliceRepo, from_session: true, content: 'Over to Codex by MCP.' });
  assert.ok(!quiet.res.isError, quiet.text);
  assert.match(quiet.text, /Published: handoff\/mcp-quiet v1 .* to: codex/);
  assert.match(quiet.text, /  code: main at [0-9a-f]{12}, starts from [0-9a-f]{12} \(origin\/main\), 0 unpushed commit\(s\), 2 uncommitted file\(s\)/);
  assert.match(quiet.text, /  brief: prompts left out, 3 plan step\(s\), 2 file\(s\), 2 failing command\(s\), 2 open question\(s\); \d+ secret\(s\) masked/);
  // The brief line reads as `baton handoff` prints it: one "brief:" at the start of the line.
  assert.match(quiet.text, /\n  brief: prompts left out, 3 plan step\(s\)/);
  assert.ok(!/brief:\s+brief:/.test(quiet.text), quiet.text);
  assert.match(quiet.text, /  the receiver runs: baton resume handoff\/mcp-quiet/);
  assert.equal(quiet.res.structuredContent.artifact.name, 'handoff/mcp-quiet');
  assert.equal(quiet.res.structuredContent.artifact.to, 'codex');
  assert.deepEqual(quiet.res.structuredContent.artifact.tags.sort(), ['handoff', 'session']);
  assert.equal(quiet.res.structuredContent.artifact.message, 'Over to Codex by MCP.');
  assert.equal(quiet.res.structuredContent.brief.agent, 'claude-code');
  assert.equal(quiet.res.structuredContent.brief.target, 'codex');
  assert.equal(quiet.res.structuredContent.brief.prompts_omitted, true);
  assert.deepEqual(quiet.res.structuredContent.brief.files, [
    { path: 'src/server.js', change: 'edited' },
    { path: 'src/port.js', change: 'created' },
  ]);
  assert.equal(quiet.res.structuredContent.brief.files_outside, 1);
  const quietFetched = await call(claude, 'baton_fetch', { ref: 'handoff/mcp-quiet' });
  const quietMd: string = quietFetched.res.structuredContent.artifact.content;
  assert.match(quietMd, /<!-- baton-handoff:v1 /);
  assert.match(quietMd, /## Session brief/);
  assert.match(quietMd, /The sender left the prompts out\./);
  assert.match(quietMd, /Over to Codex by MCP\./);
  assert.ok(!quietMd.includes('--port flag to the server'), 'the prompt stayed home');
  assert.ok(!quietMd.includes('b/.env'), 'the secret file is not in the patch');
  for (const leak of LEAKS) assert.ok(!quietMd.includes(leak), `"${leak}" in the published handoff`);

  // With "prompts": true the first and latest request travel (masked), and nothing from the sender's machine.
  const loud = await call(claude, 'baton_publish', {
    name: 'handoff/mcp-loud',
    code_from: aliceRepo,
    from_session: 'claude-code',
    prompts: true,
    content: 'Port parsing is done; CI is still red.',
  });
  assert.ok(!loud.res.isError, loud.text);
  assert.match(loud.text, /Published: handoff\/mcp-loud v1 /);
  assert.match(loud.text, /  brief: goal, 3 plan step\(s\), 2 file\(s\), 2 failing command\(s\), 2 open question\(s\)/);
  assert.equal(loud.res.structuredContent.artifact.message, 'Port parsing is done; CI is still red.');
  assert.equal(loud.res.structuredContent.brief.prompts_omitted, undefined);
  const loudFetched = await call(claude, 'baton_fetch', { ref: 'handoff/mcp-loud' });
  const loudMd: string = loudFetched.res.structuredContent.artifact.content;
  assert.match(loudMd, /\*\*Goal\*\* \(the first request\):/);
  assert.match(loudMd, /Add a --port flag to the server, default 8080, and make the tests pass\./);
  assert.match(loudMd, /Also accept PORT from the environment\./);
  assert.match(loudMd, /Parse --port in the CLI/);
  assert.match(loudMd, /- `npm test` \(exit 1\)/);
  assert.match(loudMd, /Should --port accept 0 for a random port\?/);
  for (const leak of LEAKS) assert.ok(!loudMd.includes(leak), `"${leak}" in the published handoff`);
  assert.ok(!loudMd.includes(alice), 'no local path of the sender');

  // Bob's Codex picks it up through baton_resume: the code matches byte for byte and the brief is an AGENTS.md block.
  const bobRepo = await clone(bob, 'bob', 'app-mcp-pub');
  const bobEnv = homeEnv(bob, 'bob');
  Object.assign(bobEnv, { BATON_USER: 'bob', BATON_AGENT: 'codex', BATON_MACHINE: 'b1' });
  const bobTransport = new StdioClientTransport({ command: process.execPath, args: mcp, env: bobEnv, stderr: 'ignore' });
  const codex = new Client({ name: 'codex', version: '0.0.0' });
  await codex.connect(bobTransport);
  clients.push(codex);
  const resumed = await call(codex, 'baton_resume', { ref: 'handoff/mcp-loud', repo: bobRepo });
  assert.ok(!resumed.res.isError, resumed.text);
  assert.equal(resumed.res.structuredContent.resume.matches, true);
  assert.match(resumed.text, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(resumed.text, /Port parsing is done; CI is still red\./);
  assert.match(resumed.text, /- Should --port accept 0 for a random port\?/);
  await assert.rejects(readFile(path.join(bobRepo, '.env')));
  for (const leak of LEAKS) assert.ok(!resumed.text.includes(leak), `"${leak}" in the resume result`);

  // Option pairs that make no sense are refused before anything is read or published.
  const promptsAlone = await call(claude, 'baton_publish', { code_from: aliceRepo, prompts: true });
  assert.equal(promptsAlone.res.isError, true);
  assert.match(promptsAlone.text, /"prompts" goes with "from_session"/);
  const sessionAlone = await call(claude, 'baton_publish', { from_session: true });
  assert.equal(sessionAlone.res.isError, true);
  assert.match(sessionAlone.text, /"from_session" needs "code_from"/);
});
