import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { listLocal } from '../src/local.js';
import { LEAKS, claudeSession, writeClaude } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * One machine, no hub, the receiving agent asked to "resume the handoff" through MCP: the
 * baton-mcp server (stdio, as `baton mcp-config` sets it up) finds the handoff `baton handoff`
 * kept in the repository, as `baton resume` does, and gives the same result, the same brief and
 * the same pickup record. A synthetic Claude Code session; no hub is started anywhere.
 */

// Children start in the synthetic repository, where `--import tsx` would not resolve: give its full URL.
const program = (name: 'cli' | 'mcp'): string[] => programArgs(name).map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const cli = program('cli');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000beef';
let dir = '';
let home = '';
let repo = '';
const clients: Client[] = [];

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('GIT_') || k.startsWith('CODEX_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    BATON_USER: 'alice',
    BATON_MACHINE: 'a1',
    ...extra,
  };
}

function baton(args: string[], cwd: string, extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** The MCP server as `baton mcp-config --client codex` starts it: `--agent codex`, nothing about a hub. */
async function agent(cwd: string, extra: Record<string, string> = {}, as = 'codex'): Promise<Client> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [...program('mcp'), '--agent', as], env: env(extra), cwd, stderr: 'ignore' });
  const client = new Client({ name: as, version: '0.0.0' });
  await client.connect(transport);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<{ text: string; res: any }> {
  const res: any = await client.callTool({ name, arguments: args });
  return { text: (res.content as any[]).map((c) => c.text ?? '').join('\n'), res };
}

/** The brief block of a resume's output: from its heading to the end. */
function briefOf(out: string): string {
  const i = out.indexOf('# AGENTS.md');
  assert.ok(i >= 0, out);
  return out.slice(i).trimEnd();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-local-mcp-')));
  home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  repo = path.join(dir, 'app');
  git(dir, 'init', '--quiet', '-b', 'main', repo);
  await mkdir(path.join(repo, 'src'));
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(80);\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');
  await writeFile(path.join(repo, 'src', 'server.js'), 'listen(port());\n');
  await writeFile(path.join(repo, 'src', 'port.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  await writeFile(path.join(repo, '.env'), 'API_TOKEN=abc123secretvalue\n');
  await writeClaude(path.join(home, '.claude'), repo, SESSION, claudeSession(repo, SESSION, path.join(home, 'notes.txt')));
});

after(async () => {
  await Promise.allSettled(clients.map((c) => c.close()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('no hub: Codex calls baton_inbox and baton_resume over stdio and picks up the local handoff in place, as `baton resume` would', async () => {
  const sent = await baton(['handoff', '--from-session', '--yes', '-m', 'Over to Codex, through MCP.'], repo);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1 .*\| to: codex \| waiting/);
  const before = git(repo, 'status', '--porcelain');

  const codex = await agent(repo);
  const inbox = await call(codex, 'baton_inbox', { repo });
  assert.ok(!inbox.res.isError, inbox.text);
  assert.match(inbox.text, /1 handoff\(s\) waiting in this repository \(no hub\):\n- handoff\/main v1 id=lh_\S+ by alice\/claude-code@a1 .*\| to: codex \| waiting/);
  // From the server's own folder too, with no repo given.
  assert.match((await call(codex, 'baton_inbox', {})).text, /1 handoff\(s\) waiting in this repository/);

  const { text, res } = await call(codex, 'baton_resume', { repo });
  assert.ok(!res.isError, text);
  assert.match(text, /Picked up handoff\/main v1 from alice\/claude-code@a1 in place, on main\./);
  assert.match(text, /Pickup recorded as alice\/codex@a1 in this repository \(no hub\)/);
  assert.match(text, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(text, /Over to Codex, through MCP\./);
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" in the tool result`);
  assert.equal(res.structuredContent.resume.in_place, true);
  assert.equal(res.structuredContent.resume.matches, true);
  assert.equal(res.structuredContent.handoff.picked_up.by.agent, 'codex');
  assert.equal(git(repo, 'status', '--porcelain'), before, 'the folder is untouched');

  // The pickup record is the CLI's: `baton resume --list` shows it, nothing is waiting any more.
  const [h] = await listLocal(repo);
  assert.deepEqual(h!.picked_up!.by, { user: 'alice', agent: 'codex', machine: 'a1' });
  assert.match(h!.picked_up!.note, /^picked up in place on main/);
  assert.match((await baton(['resume', '--list'], repo)).stdout, /handoff\/main v1 .*\| picked up by alice\/codex@a1 at /);
  assert.match((await call(codex, 'baton_inbox', { repo })).text, /No handoff is waiting in this repository/);
  const again = await call(codex, 'baton_resume', { repo });
  assert.equal(again.res.isError, true);
  assert.match(again.text, /No handoff is waiting in this repository: the newest, handoff\/main v1, was picked up by alice\/codex@a1/);

  // Taken again by name through the CLI as Codex: the same brief, word for word.
  const viaCli = await baton(['resume', 'handoff/main', '--agent', 'codex'], repo);
  assert.equal(viaCli.code, 0, viaCli.stderr);
  assert.equal(briefOf(text), briefOf(viaCli.stdout));
});

test('no hub, in a worktree: baton_resume rebuilds by name@version on a new branch, byte for byte', async () => {
  const wt = path.join(dir, 'app-codex');
  git(repo, 'worktree', 'add', '--quiet', '--detach', wt, 'HEAD');
  const codex = await agent(wt);
  const { text, res } = await call(codex, 'baton_resume', { ref: 'handoff/main@1', repo: wt });
  assert.ok(!res.isError, text);
  assert.equal(res.structuredContent.resume.branch, 'baton/main');
  assert.equal(res.structuredContent.resume.matches, true);
  assert.equal(res.structuredContent.resume.files, 2);
  assert.equal(await readFile(path.join(wt, 'src', 'port.js'), 'utf8'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  const missing = await call(codex, 'baton_resume', { ref: 'handoff/nope', repo: wt });
  assert.equal(missing.res.isError, true);
  assert.match(missing.text, /No handoff "handoff\/nope" in this repository \(it has: handoff\/main/);
});

test('with a hub set up, baton_resume with a name still asks the hub, not the repository', async () => {
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ hub: 'http://127.0.0.1:9', token: 'bt_x' }));
  const codex = await agent(repo, { BATON_CONFIG: config });
  const { text, res } = await call(codex, 'baton_resume', { ref: 'handoff/main', repo });
  assert.equal(res.isError, true);
  assert.ok(!/in this repository/.test(text), text);
  const inbox = await call(codex, 'baton_inbox', { repo });
  assert.equal(inbox.res.isError, true);
  assert.ok(!/in this repository/.test(inbox.text), inbox.text);
});

test('no hub: baton_publish with code_from and from_session keeps the handoff in the repository, as `baton handoff` does', async () => {
  const pub = path.join(dir, 'pub');
  git(dir, 'init', '--quiet', '-b', 'main', pub);
  await mkdir(path.join(pub, 'src'));
  await writeFile(path.join(pub, 'src', 'server.js'), 'listen(80);\n');
  git(pub, 'add', '-A');
  git(pub, 'commit', '--quiet', '-m', 'base');
  await writeFile(path.join(pub, 'src', 'server.js'), 'listen(port());\n');
  await writeFile(path.join(pub, 'src', 'port.js'), 'export const port = () => Number(process.env.PORT ?? 8080);\n');
  await writeFile(path.join(pub, '.env'), 'API_TOKEN=abc123secretvalue\n');
  const PUB_SESSION = '7a1b2c3d-0000-4000-8000-00000000f00d';
  await writeClaude(path.join(home, '.claude'), pub, PUB_SESSION, claudeSession(pub, PUB_SESSION, path.join(home, 'notes.txt')));
  const before = git(pub, 'status', '--porcelain');

  const codex = await agent(pub);
  // `from_session: true` is "latest"; prompts stay home unless asked for; a Claude Code session goes to Codex.
  const quiet = await call(codex, 'baton_publish', { code_from: pub, from_session: true, content: 'Over to Claude Code, by MCP.' });
  assert.ok(!quiet.res.isError, quiet.text);
  assert.match(quiet.text, /Handed off, in this repository \(no hub\): handoff\/main v1 id=lh_\S+ by alice\/codex@a1 .*\| to: codex \| waiting/);
  assert.match(quiet.text, /  brief: prompts left out, 3 plan step\(s\), 2 file\(s\), 2 failing command\(s\), 2 open question\(s\); \d+ secret\(s\) masked/);
  // The brief line reads as `baton handoff` prints it: one "brief:" at the start of the line.
  assert.match(quiet.text, /\n  brief: prompts left out, 3 plan step\(s\)/);
  assert.ok(!/brief:\s+brief:/.test(quiet.text), quiet.text);
  assert.match(quiet.text, /  the next agent runs, in this folder or a worktree of this repository: baton resume/);
  assert.equal(quiet.res.structuredContent.handoff.name, 'handoff/main');
  assert.equal(quiet.res.structuredContent.handoff.to, 'codex');
  assert.deepEqual(quiet.res.structuredContent.handoff.from, { user: 'alice', agent: 'codex', machine: 'a1' });
  assert.equal(quiet.res.structuredContent.brief.agent, 'claude-code');
  assert.equal(quiet.res.structuredContent.brief.target, 'codex');
  assert.equal(quiet.res.structuredContent.brief.prompts_omitted, true);
  assert.deepEqual(quiet.res.structuredContent.brief.files, [
    { path: 'src/server.js', change: 'edited' },
    { path: 'src/port.js', change: 'created' },
  ]);
  // Kept inside .git: the folder is as it was, the brief and the code are there, the secret file and the prompt are not.
  assert.equal(git(pub, 'status', '--porcelain'), before);
  const md = await readFile(path.join(pub, '.git', 'baton', 'handoffs', `${quiet.res.structuredContent.handoff.id}.md`), 'utf8');
  assert.match(md, /<!-- baton-handoff:v1 /);
  assert.match(md, /## Session brief/);
  assert.match(md, /Over to Claude Code, by MCP\./);
  assert.match(md, /Left out \(may hold secrets\)/);
  assert.ok(!md.includes('b/\.env'), 'the secret file is not in the patch');
  for (const leak of LEAKS) assert.ok(!md.includes(leak), `"${leak}" in the stored handoff`);
  assert.ok(!md.includes('--port flag to the server'), 'the prompt stayed home');

  // Claude Code finds it waiting and picks it up in place, with the brief as a CLAUDE.md block.
  const claude = await agent(pub, {}, 'claude-code');
  assert.match((await call(claude, 'baton_inbox', { repo: pub })).text, /1 handoff\(s\) waiting in this repository \(no hub\)/);
  const resumed = await call(claude, 'baton_resume', { repo: pub });
  assert.ok(!resumed.res.isError, resumed.text);
  assert.match(resumed.text, /Picked up handoff\/main v1 from alice\/codex@a1 in place, on main\./);
  assert.match(resumed.text, /Pickup recorded as alice\/claude-code@a1 in this repository \(no hub\)/);
  assert.match(resumed.text, /# CLAUDE\.md: handoff from a Claude Code session/);
  assert.match(resumed.text, /The sender left the prompts out of this handoff\./);
  assert.match(resumed.text, /Over to Claude Code, by MCP\./);
  for (const leak of LEAKS) assert.ok(!resumed.text.includes(leak), `"${leak}" in the tool result`);

  // With prompts: true and an explicit name: the first and latest request travel; a second handoff is its own record.
  const loud = await call(codex, 'baton_publish', { name: 'handoff/loud', code_from: pub, from_session: 'claude-code', prompts: true });
  assert.ok(!loud.res.isError, loud.text);
  assert.match(loud.text, /Handed off, in this repository \(no hub\): handoff\/loud v1 .*\| to: codex \| waiting/);
  assert.match(loud.text, /  brief: goal, 3 plan step\(s\), 2 file\(s\), 2 failing command\(s\), 2 open question\(s\)/);
  assert.match(loud.text, /\n  brief: goal, 3 plan step\(s\)/);
  assert.ok(!/brief:\s+brief:/.test(loud.text), loud.text);
  assert.equal(loud.res.structuredContent.brief.prompts_omitted, undefined);
  assert.equal(loud.res.structuredContent.handoff.message, 'Claude Code session brief and code, for codex');
  const loudMd = await readFile(path.join(pub, '.git', 'baton', 'handoffs', `${loud.res.structuredContent.handoff.id}.md`), 'utf8');
  assert.match(loudMd, /\*\*Goal\*\* \(the first request\):/);
  assert.match(loudMd, /Add a --port flag to the server, default 8080, and make the tests pass\./);
  assert.match(loudMd, /\*\*Latest request:\*\*/);
  assert.match(loudMd, /Also accept PORT from the environment\./);
  for (const leak of LEAKS) assert.ok(!loudMd.includes(leak), `"${leak}" in the stored handoff`);

  // code_from without a session still keeps a plain code handoff in the repository.
  const plain = await call(codex, 'baton_publish', { name: 'handoff/plain', code_from: pub, content: 'Just the code.' });
  assert.ok(!plain.res.isError, plain.text);
  assert.match(plain.text, /Handed off, in this repository \(no hub\): handoff\/plain v1/);
  assert.equal(plain.res.structuredContent.brief, undefined);
  assert.deepEqual(plain.res.structuredContent.handoff.from, { user: 'alice', agent: 'codex', machine: 'a1' });
});

test('no hub: baton_publish refuses a publish that is not a code handoff, and option pairs that make no sense', async () => {
  const codex = await agent(repo);
  const plain = await call(codex, 'baton_publish', { name: 'notes/nope.md', content: 'no hub, no file to publish' });
  assert.equal(plain.res.isError, true);
  assert.match(plain.text, /No hub set up: baton_publish keeps a handoff in this repository only with "code_from"/);
  const file = await call(codex, 'baton_publish', { path: path.join(repo, 'src', 'server.js') });
  assert.equal(file.res.isError, true);
  assert.match(file.text, /No hub set up: baton_publish keeps a handoff in this repository only with "code_from"/);

  const promptsAlone = await call(codex, 'baton_publish', { code_from: repo, prompts: true });
  assert.equal(promptsAlone.res.isError, true);
  assert.match(promptsAlone.text, /"prompts" goes with "from_session"/);
  const sessionAlone = await call(codex, 'baton_publish', { from_session: true });
  assert.equal(sessionAlone.res.isError, true);
  assert.match(sessionAlone.text, /"from_session" needs "code_from"/);
  const both = await call(codex, 'baton_publish', { path: path.join(repo, 'src', 'server.js'), code_from: repo });
  assert.equal(both.res.isError, true);
  assert.match(both.text, /Give either "path" or "code_from", not both/);

  // No session for that checkout: says so and saves nothing.
  const empty = path.join(dir, 'nosess');
  git(dir, 'init', '--quiet', '-b', 'main', empty);
  await writeFile(path.join(empty, 'a.txt'), 'x\n');
  git(empty, 'add', '-A');
  git(empty, 'commit', '--quiet', '-m', 'base');
  const missing = await call(codex, 'baton_publish', { code_from: empty, from_session: 'claude-code' });
  assert.equal(missing.res.isError, true);
  assert.match(missing.text, /No Claude Code session found for nosess/);
  assert.deepEqual(await listLocal(empty), []);
});
