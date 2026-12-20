import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { readFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { lanAddresses } from '../src/up.js';
import { programArgs } from './entry.js';

/**
 * Two people on one hub over the LAN interface, as close to two machines as one machine gets.
 *
 * Alice runs `baton up` bound to this machine's LAN address only (loopback is refused, so
 * every request below goes to the LAN address). Alice and Bob have separate home
 * directories, so separate ~/.baton configs, git identities and checkouts; they share
 * nothing but the links `baton up` printed. Bob uses both of the paths a second machine
 * has: the zero-install MCP endpoint and `baton join` + `baton resume`.
 *
 * What this does not prove: a real network between two machines (the kernel still routes
 * a packet to its own LAN address internally), firewalls, NAT, Wi-Fi client isolation,
 * clock skew, or a second OS.
 */

const lan = lanAddresses()[0];
// Children run in other directories (the people's clones), so tsx must resolve from here.
const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

let dir = '';
let alice = '';
let bob = '';
let upProc: ChildProcess | undefined;
let tlsProc: ChildProcess | undefined;
let info: any;
const clients: Client[] = [];

function homeEnv(home: string, user: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_') && !k.startsWith('GIT_')) env[k] = v;
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: user,
    GIT_AUTHOR_EMAIL: `${user}@example.invalid`,
    GIT_COMMITTER_NAME: user,
    GIT_COMMITTER_EMAIL: `${user}@example.invalid`,
  };
}

function baton(home: string, user: string, args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [...cli, ...args], { env: homeEnv(home, user), cwd }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, stdout, stderr });
    });
  });
}

function git(home: string, user: string, cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: homeEnv(home, user), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

before(async () => {
  if (!lan) return;
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-lan-test-'));
  alice = path.join(dir, 'home-alice');
  bob = path.join(dir, 'home-bob');
  execFileSync('mkdir', ['-p', alice, bob]);

  upProc = spawn(
    process.execPath,
    [...cli, 'up', 'lan team', '--json', '--host', lan, '--port', '0', '--mcp-port', '0', '--data', path.join(alice, 'hub'), '--for', 'bob', '--user', 'alice', '--agent', 'claude-code', '--machine', 'alice-mac'],
    { env: homeEnv(alice, 'alice'), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  upProc.stderr?.on('data', (d) => (err += d));
  info = await new Promise((resolve, reject) => {
    upProc!.stdout!.on('data', (d) => {
      out += d;
      const nl = out.indexOf('\n');
      if (nl >= 0) resolve(JSON.parse(out.slice(0, nl)));
    });
    upProc!.once('exit', (code) => reject(new Error(`baton up exited with ${code}: ${err}`)));
  });
});

after(async () => {
  await Promise.allSettled(clients.map((c) => c.close()));
  for (const proc of [upProc, tlsProc]) {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill('SIGINT');
      await exited;
    }
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('baton up serves only the LAN address and prints links that name it', { skip: lan ? false : 'no LAN IPv4 address on this machine' }, async () => {
  for (const url of [info.hub, info.mcp, info.invite, info.localHub]) assert.equal(new URL(url).hostname, lan, url);
  // Loopback is refused: nothing below can be reaching the hub through 127.0.0.1.
  const port = new URL(info.hub).port;
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/hub`));
  // Strangers on the LAN cannot create spaces on it.
  const res = await fetch(`${info.hub}/v1/spaces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(res.status, 403);
  // Alice's own config points at the hub; Bob has no config yet.
  const cfg = JSON.parse(await readFile(path.join(alice, '.baton', 'config.json'), 'utf8'));
  assert.equal(cfg.hub, info.localHub);
  if (process.platform !== 'win32') assert.equal((await stat(path.join(alice, '.baton', 'config.json'))).mode & 0o777, 0o600); // no POSIX modes on Windows
  await assert.rejects(stat(path.join(bob, '.baton', 'config.json')));
});

test('a handoff with code crosses homes over the LAN and is resumed byte for byte', { skip: lan ? false : 'no LAN IPv4 address on this machine' }, async () => {
  // A shared "origin" both people clone, as a git host would be.
  const origin = path.join(dir, 'origin.git');
  git(alice, 'alice', dir, 'init', '--quiet', '--bare', '-b', 'main', origin);
  const aliceRepo = path.join(alice, 'app');
  git(alice, 'alice', dir, 'clone', '--quiet', origin, aliceRepo);
  await writeFile(path.join(aliceRepo, 'server.js'), 'listen(80);\n');
  git(alice, 'alice', aliceRepo, 'add', '-A');
  git(alice, 'alice', aliceRepo, 'commit', '--quiet', '-m', 'base');
  git(alice, 'alice', aliceRepo, 'push', '--quiet', '-u', 'origin', 'main');
  git(alice, 'alice', aliceRepo, 'switch', '--quiet', '-c', 'feat/port');
  await writeFile(path.join(aliceRepo, 'server.js'), 'listen(Number(process.env.PORT));\n');
  git(alice, 'alice', aliceRepo, 'commit', '--quiet', '-am', 'read the port from env');
  await writeFile(path.join(aliceRepo, 'TODO.md'), '- add a test for PORT\n');

  const handed = await baton(alice, 'alice', ['handoff', '-m', 'Port comes from env now. Add the test in TODO.md.', '--to', 'bob', '--json'], aliceRepo);
  assert.equal(handed.code, 0, handed.stderr);
  const sent = JSON.parse(handed.stdout);
  assert.equal(sent.artifact.name, 'handoff/feat/port');
  assert.equal(sent.artifact.author.machine, 'alice-mac');
  assert.equal(sent.code_state.commits, 1);
  assert.equal(sent.code_state.base_ref, 'origin/main');

  // Bob's agent, nothing installed: the MCP endpoint and the snippet's headers.
  const transport = new StreamableHTTPClientTransport(new URL(info.mcp), {
    requestInit: { headers: { authorization: `Bearer ${info.token}`, 'x-baton-user': 'bob', 'x-baton-agent': 'claude-code', 'x-baton-machine': 'bob-box' } },
  });
  const agent = new Client({ name: 'lan-test', version: '0.0.0' });
  await agent.connect(transport);
  clients.push(agent);
  const inbox: any = await agent.callTool({ name: 'baton_inbox', arguments: {} });
  const inboxText = (inbox.content as any[]).map((c) => c.text ?? '').join('\n');
  assert.ok(inboxText.includes('handoff/feat/port v1'), inboxText);
  assert.ok(inboxText.includes('alice/claude-code@alice-mac'), inboxText);
  const fetched: any = await agent.callTool({ name: 'baton_fetch', arguments: { ref: 'handoff/feat/port' } });
  const body = (fetched.content as any[]).map((c) => c.text ?? '').join('\n');
  assert.ok(body.includes('git am --keep-cr commits.patch'), 'the artifact carries hand-run resume steps');
  // The remote endpoint never reads files on the hub's machine, code state included.
  const refused: any = await agent.callTool({ name: 'baton_publish', arguments: { content: 'x', code_from: '.' } });
  assert.equal(refused.isError, true);

  // Bob's CLI in his own home: join with the printed command, resume in his own clone.
  const joinArgs = info.join.cli.split(' ').slice(1);
  const joined = await baton(bob, 'bob', [...joinArgs, '--agent', 'codex', '--machine', 'bob-box']);
  assert.equal(joined.code, 0, joined.stderr);
  const bobCfg = JSON.parse(await readFile(path.join(bob, '.baton', 'config.json'), 'utf8'));
  assert.equal(new URL(bobCfg.hub).hostname, lan);
  const bobRepo = path.join(bob, 'app');
  git(bob, 'bob', dir, 'clone', '--quiet', origin, bobRepo);
  const resumed = await baton(bob, 'bob', ['resume', 'handoff/feat/port'], bobRepo);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.ok(resumed.stdout.includes("matches the sender's byte for byte"), resumed.stdout);
  assert.equal(git(bob, 'bob', bobRepo, 'log', '-1', '--format=%s'), 'read the port from env');
  assert.equal(await readFile(path.join(bobRepo, 'TODO.md'), 'utf8'), '- add a test for PORT\n');

  // Alice sees the pickup, with who, which agent and where.
  const listed = await baton(alice, 'alice', ['history', 'handoff/feat/port', '--json']);
  const v1 = JSON.parse(listed.stdout).versions[0];
  assert.equal(v1.ack_count, 1);
  const detail = await baton(alice, 'alice', ['pull', v1.id, '--json']);
  const ack = JSON.parse(detail.stdout).acks[0];
  assert.deepEqual(ack.by, { user: 'bob', agent: 'codex', machine: 'bob-box' });
  assert.ok(ack.note.includes('working tree matches the sender'), ack.note);
});

test('over the LAN with --tls: the printed line joins with the pinned certificate, and plain HTTP gets nothing', { skip: lan ? false : 'no LAN IPv4 address on this machine' }, async () => {
  const carol = path.join(dir, 'home-carol');
  execFileSync('mkdir', ['-p', carol]);
  tlsProc = spawn(
    process.execPath,
    [...cli, 'up', 'tls team', '--tls', '--json', '--host', lan, '--port', '0', '--mcp-port', '0', '--data', path.join(alice, 'hub-tls'), '--for', 'carol', '--user', 'alice'],
    { env: { ...homeEnv(alice, 'alice'), BATON_CONFIG: path.join(alice, 'tls-config.json') }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  tlsProc.stderr?.on('data', (d) => (err += d));
  const t: any = await new Promise((resolve, reject) => {
    tlsProc!.stdout!.on('data', (d) => {
      out += d;
      const nl = out.indexOf('\n');
      if (nl >= 0) resolve(JSON.parse(out.slice(0, nl)));
    });
    tlsProc!.once('exit', (code) => reject(new Error(`baton up --tls exited with ${code}: ${err}`)));
  });
  for (const url of [t.hub, t.mcp, t.invite]) {
    assert.equal(new URL(url).hostname, lan, url);
    assert.equal(new URL(url).protocol, 'https:', url);
  }
  assert.ok(t.join.cli.endsWith(`--pin ${t.tls.pin}`), t.join.cli);
  // Nothing answers plain HTTP on the hub's LAN port.
  await assert.rejects(fetch(`http://${lan}:${new URL(t.hub).port}/v1/hub`));
  // Carol, in her own home, runs the printed line, then publishes over it.
  const joined = await baton(carol, 'carol', t.join.cli.split(' ').slice(1));
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /certificate pinned/);
  await writeFile(path.join(carol, 'hi.md'), 'hi over TLS\n');
  const pushed = await baton(carol, 'carol', ['push', path.join(carol, 'hi.md'), '--to', 'alice']);
  assert.equal(pushed.code, 0, pushed.stderr);
  // Alice's own (pinned) config for the TLS hub sees it.
  const inbox = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [...cli, 'inbox', '--json'], { env: { ...homeEnv(alice, 'alice'), BATON_CONFIG: path.join(alice, 'tls-config.json') } }, (e, stdout, stderr) =>
      resolve({ code: e ? 1 : 0, stdout, stderr }),
    );
  });
  assert.equal(inbox.code, 0, inbox.stderr);
  assert.ok(JSON.parse(inbox.stdout).artifacts.some((a: any) => a.name === 'hi.md' && a.author.user === 'carol'), inbox.stdout);
});
