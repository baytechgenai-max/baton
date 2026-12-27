import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { HubClient } from '../src/client.js';
import type { HubConfig } from '../src/config.js';
import { STATUS_LIMITS, buildStatus, hasBatonConfig, hubStatus, renderStatus } from '../src/status.js';
import type { StatusReport } from '../src/status.js';
import { claudeSession, codexCliSession, writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton status`: one screen — who you are, the hub, the handoffs waiting for you, the handoffs
 * and exported bundles in this folder and the newest session here. Read-only; the hub is asked
 * with a 2 s timeout. The unit cases use a fake hub fetch; the CLI cases drive the real binary
 * with scratch HOME folders, so no real agent store or config is read.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const SESSION = '9f0c2a9e-1111-4222-8333-944445555666';
const TOKEN = `bt_${'0123456789'}_${'a'.repeat(48)}`;

const spaceOverview = (name: string): Record<string, any> => ({
  space: { id: '0123456789', name, created_at: '2026-12-20T08:00:00.000Z' },
  role: 'write',
  you: { user: 'alice', agent: 'claude-code', machine: 'a1' },
  hub: 'http://hub.invalid',
  stats: { artifacts: 2, versions: 2, bytes: 100, users: 2, agents: 2, machines: 2 },
  members: [],
});

let artSeq = 0;

const hubArtifact = (name: string, version: number, from: { user: string; agent: string; machine: string }, created_at: string): Record<string, any> => ({
  id: `art_${String(++artSeq).padStart(12, '0')}`,
  space: '0123456789',
  seq: artSeq,
  name,
  version,
  kind: 'text',
  mime: 'text/plain',
  text: true,
  size: 10,
  sha256: '0'.repeat(64),
  tags: ['handoff'],
  author: from,
  created_at,
  ack_count: 0,
});

function fakeClient(
  handler: (url: URL, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response> | Response,
  cfg: Partial<HubConfig> = {},
): { client: HubClient; calls: { path: string; auth?: string; signal?: AbortSignal }[] } {
  const calls: { path: string; auth?: string; signal?: AbortSignal }[] = [];
  const fetchImpl = (async (input: URL | string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    const url = input instanceof URL ? input : new URL(String(input));
    calls.push({ path: url.pathname + url.search, auth: init?.headers?.authorization, signal: init?.signal });
    return handler(url, init);
  }) as unknown as typeof fetch;
  const client = new HubClient({ hub: 'http://hub.invalid', token: TOKEN, user: 'alice', agent: 'claude-code', machine: 'a1', ...cfg }, fetchImpl);
  return { client, calls };
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---------------------------------------------------------------------------------------------
// The hub probe and the text

test('hubStatus reads the space and the inbox in one round, counts handoffs for your other agents, and survives a silent or refusing hub', async () => {
  assert.equal(STATUS_LIMITS.hubTimeoutMs, 2000);
  assert.equal(STATUS_LIMITS.inboxItems, 3);

  const items = [1, 2, 3, 4, 5].map((n) => hubArtifact(`handoff/n${6 - n}`, 1, { user: 'bob', agent: 'codex', machine: 'b1' }, `2026-12-20T0${n}:00:00.000Z`));
  // Open handoffs addressed to one of alice's other agents (`alice/codex`, `alice@a1`) are hers too, as `baton inbox` and `baton join` read them.
  const otherAgent: Record<string, any> = { ...hubArtifact('handoff/for-my-codex', 1, { user: 'bob', agent: 'codex', machine: 'b1' }, '2026-12-20T07:00:00.000Z'), to: 'alice/codex', ack_count: 0 };
  const otherMachine: Record<string, any> = { ...hubArtifact('handoff/for-my-laptop', 2, { user: 'bob', agent: 'codex', machine: 'b1' }, '2026-12-20T06:30:00.000Z'), to: 'alice@a1', ack_count: 0 };
  const acked: Record<string, any> = { ...hubArtifact('handoff/acked', 1, { user: 'bob', agent: 'codex', machine: 'b1' }, '2026-12-20T06:00:00.000Z'), to: 'alice/codex', ack_count: 1 };
  const someoneElse: Record<string, any> = { ...hubArtifact('handoff/for-dave', 1, { user: 'bob', agent: 'codex', machine: 'b1' }, '2026-12-20T05:00:00.000Z'), to: 'dave/codex', ack_count: 0 };
  const mine: Record<string, any> = { ...hubArtifact('handoff/from-me', 1, { user: 'alice', agent: 'claude-code', machine: 'a1' }, '2026-12-20T04:00:00.000Z'), to: 'alice/codex', ack_count: 0 };
  const listed = [...items, otherAgent, otherMachine, acked, someoneElse, mine];
  const up = fakeClient((url) => {
    if (url.pathname === '/v1/space') return json(spaceOverview('team space'));
    if (url.pathname === '/v1/inbox') return json({ artifacts: items, total: 5, you: { user: 'alice', agent: 'claude-code', machine: 'a1' } });
    if (url.pathname === '/v1/artifacts') return json({ artifacts: listed, seq: 11 });
    return json({ error: { code: 'not_found', message: 'no' } }, 404);
  });
  const status = await hubStatus(up.client);
  const newest = [otherAgent, otherMachine, items[4]!]; // 07:00, 06:30, 05:00
  assert.deepEqual(status, {
    reachable: true,
    space: 'team space',
    inbox: {
      count: 7, // 5 in the inbox + 2 for alice's other agents and machine
      items: newest.map((a) => ({ name: a.name, version: a.version, from: 'bob/codex@b1', created_at: a.created_at })),
    },
  });
  // One round of hub requests, each sent with an abort signal: space (whoami), inbox and the open-handoff listing.
  assert.deepEqual(up.calls.map((c) => c.path).sort(), ['/v1/artifacts?limit=500', '/v1/inbox?limit=100', '/v1/space']);
  for (const call of up.calls) assert.ok(call.signal, `${call.path} has a timeout signal`);

  // A hub that answers with an error status is reachable, just not readable with this token.
  const denied = fakeClient(() => json({ error: { code: 'unauthorized', message: 'bad token' } }, 401));
  assert.deepEqual(await hubStatus(denied.client), { reachable: true, space: null, inbox: null });
  assert.equal(denied.calls.length, 3);

  // No answer at all: unreachable.
  const refused = fakeClient(() => Promise.reject(new TypeError('fetch failed')));
  assert.deepEqual(await hubStatus(refused.client), { reachable: false, space: null, inbox: null });

  // A silent hub is cut off by the timeout (50 ms here; 2 s by default) instead of hanging.
  let aborted = 0;
  const hang = fakeClient(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted++;
          reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        });
      }),
  );
  const started = Date.now();
  const timedOut = await hubStatus(hang.client, 50);
  const elapsed = Date.now() - started;
  assert.deepEqual(timedOut, { reachable: false, space: null, inbox: null });
  assert.equal(aborted, 3, 'every request was aborted at the timeout');
  // A hang guard, not a speed budget (round 46): aborted === 3 above proves the 50 ms cutoff was what ended the
  // requests; on a loaded runner the timers can fire well after 50 ms without anything being wrong.
  assert.ok(elapsed < 20_000, `returned in ${elapsed} ms`);

  // Without a token there is nothing to read: one unauthenticated probe says whether the hub answers.
  const probe = fakeClient(() => json({ ok: true, name: 'baton-hub', version: '0.1.0' }), { token: '' });
  assert.deepEqual(await hubStatus(probe.client), { reachable: true, space: null, inbox: null });
  assert.deepEqual(probe.calls.map((c) => c.path), ['/v1/hub']);
  assert.equal(probe.calls[0]!.auth, undefined);
  const probeDown = fakeClient(() => Promise.reject(new TypeError('fetch failed')), { token: '' });
  assert.deepEqual(await hubStatus(probeDown.client), { reachable: false, space: null, inbox: null });
});

test('renderStatus prints short labelled lines for a hub, a repository inbox and a folder with nothing', () => {
  const base: StatusReport = buildStatus({
    whoami: { user: 'alice', agent: 'claude-code', machine: 'a1', space: 'team space' },
    hub: { address: 'http://127.0.0.1:8787', reachable: true },
    inbox: { count: 2, items: [{ name: 'handoff/a', version: 1, from: 'bob/codex@b1', created_at: '2026-12-20T10:00:00.000Z' }, { name: 'handoff/b', version: 2, from: 'bob/codex@b1', created_at: '2026-12-20T09:00:00.000Z' }] },
    repoHandoffs: 1,
    bundles: 2,
    latestSession: { agent: 'claude-code', label: 'Claude Code', time: '2026-12-20T09:00:00.000Z' },
  });
  assert.deepEqual(renderStatus(base).split('\n'), [
    'You: alice/claude-code@a1',
    'Space: team space',
    'Hub: http://127.0.0.1:8787 (reachable)',
    'Waiting for you: 2 handoffs (handoff/a, handoff/b)',
    'Repository handoffs: 1 (in .git/baton)',
    'Bundles: 2 exported in this folder',
    'Latest session: Claude Code, 2026-12-20 09:00 UTC',
  ]);

  // No hub: the inbox is the repository's, and more waiting than listed is counted.
  const local = buildStatus({
    whoami: { user: 'alice', agent: 'cli', machine: 'a1', space: null },
    hub: { address: null, reachable: false },
    inbox: {
      count: 5,
      items: [
        { name: 'handoff/e', version: 1, from: 'alice/claude-code@a1', created_at: '2026-12-20T10:00:00.000Z' },
        { name: 'handoff/d', version: 1, from: 'alice/claude-code@a1', created_at: '2026-12-20T09:00:00.000Z' },
        { name: 'handoff/c', version: 1, from: 'alice/claude-code@a1', created_at: '2026-12-20T08:00:00.000Z' },
      ],
    },
    repoHandoffs: 5,
    bundles: 0,
    latestSession: null,
  });
  assert.deepEqual(renderStatus(local).split('\n'), [
    'You: alice/cli@a1',
    'Space: none',
    'Hub: no hub',
    'Waiting for you: 5 handoffs in this repository (handoff/e, handoff/d, handoff/c, +2 more)',
    'Repository handoffs: 5 (in .git/baton)',
    'Bundles: 0 exported in this folder',
    'Latest session: none',
  ]);

  // A hub that is set up but does not answer: unreachable, space unknown, inbox from the repository.
  const down = buildStatus({
    whoami: { user: 'alice', agent: 'cli', machine: 'a1', space: null },
    hub: { address: 'http://127.0.0.1:8787', reachable: false },
    inbox: { count: 1, items: [{ name: 'handoff/main', version: 1, from: 'alice/claude-code@a1', created_at: '2026-12-20T10:00:00.000Z' }] },
    repoHandoffs: 1,
    bundles: 0,
    latestSession: { agent: 'codex', label: 'Codex', time: null },
  });
  assert.deepEqual(renderStatus(down).split('\n'), [
    'You: alice/cli@a1',
    'Space: unknown',
    'Hub: http://127.0.0.1:8787 (unreachable)',
    'Waiting for you: 1 handoff in this repository (handoff/main)',
    'Repository handoffs: 1 (in .git/baton)',
    'Bundles: 0 exported in this folder',
    'Latest session: Codex, time unknown',
  ]);
  assert.equal(renderStatus(down, { inboxFrom: 'hub' }).split('\n')[3], 'Waiting for you: 1 handoff (handoff/main)');

  // No config at all: a one-line hint first, text only; the rest of the screen is unchanged.
  const hinted = renderStatus(down, { noConfig: true }).split('\n');
  assert.equal(hinted[0], 'No Baton config yet: run `baton up --local` for this machine, or `baton join <invite-url>` for a shared space.');
  assert.deepEqual(hinted.slice(1), renderStatus(down).split('\n'));
});

test('buildStatus keeps the JSON shape, caps the inbox items and masks a secret in a handoff name', () => {
  const report = buildStatus({
    whoami: { user: 'alice', agent: 'claude-code', machine: 'a1', space: 'team space' },
    hub: { address: 'http://hub.invalid', reachable: true },
    inbox: {
      count: 4,
      items: [1, 2, 3, 4].map((n) => ({ name: n === 1 ? `handoff/${'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234'}` : `handoff/${n}`, version: n, from: 'bob/codex@b1', created_at: '2026-12-20T10:00:00.000Z' })),
    },
    repoHandoffs: 2,
    bundles: 1,
    latestSession: { agent: 'claude-code', label: 'Claude Code', time: '2026-12-20T09:00:00.000Z' },
  });
  assert.deepEqual(Object.keys(report), ['whoami', 'hub', 'inbox', 'repoHandoffs', 'bundles', 'latestSession']);
  assert.deepEqual(Object.keys(report.whoami), ['user', 'agent', 'machine', 'space']);
  assert.deepEqual(Object.keys(report.hub), ['address', 'reachable']);
  assert.deepEqual(Object.keys(report.inbox), ['count', 'items']);
  assert.equal(report.inbox.count, 4);
  assert.equal(report.inbox.items.length, 3);
  assert.ok(!JSON.stringify(report).includes('ghp_LEAK'), 'a secret in a name is masked');
  assert.ok(report.inbox.items[0]!.name.startsWith('handoff/gh_***') || report.inbox.items[0]!.name.startsWith('handoff/***'), report.inbox.items[0]!.name);
});

test('hasBatonConfig sees flags, BATON_* variables and the config file, and nothing when there are none', async () => {
  const empty = path.join(os.tmpdir(), `baton-status-no-config-${process.pid}-${Date.now()}.json`);
  const saved = process.env.BATON_CONFIG;
  process.env.BATON_CONFIG = empty;
  try {
    assert.equal(await hasBatonConfig({}, {}), false);
    assert.equal(await hasBatonConfig({ hub: 'http://127.0.0.1:8787' }, {}), true);
    assert.equal(await hasBatonConfig({ agent: 'codex' }, {}), true);
    assert.equal(await hasBatonConfig({}, { BATON_TOKEN: TOKEN }), true);
    await writeFile(empty, JSON.stringify({ user: 'alice' }));
    assert.equal(await hasBatonConfig({}, {}), true);
  } finally {
    if (saved === undefined) delete process.env.BATON_CONFIG;
    else process.env.BATON_CONFIG = saved;
    await rm(empty, { force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let homeEmpty = '';
let homeDown = '';
let homeHang = '';
let homeHub = '';
let repo = '';
let cleanRepo = '';
let twoRepo = '';
let bundleRepo = '';
let other = '';
let hub: RunningHub;
let hubSpace = '';
let hubToken = '';
let closedPort = 0;
let hangPort = 0;
let hangSockets: import('node:net').Socket[] = [];
let hangServer: import('node:net').Server | undefined;
const SESSION_START = '2026-12-19T09:00:01.000Z';

function env(scratchHome: string, extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: scratchHome,
    USERPROFILE: scratchHome,
    XDG_DATA_HOME: path.join(scratchHome, '.local', 'share'),
    CLAUDE_CONFIG_DIR: path.join(scratchHome, '.claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    ...extra,
  };
}

function baton(args: string[], cwd = repo, scratchHome = home, extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(scratchHome, extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr, ms: Date.now() - started }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(home), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function writeConfig(scratchHome: string, config: Record<string, unknown>): Promise<void> {
  await mkdir(path.join(scratchHome, '.baton'), { recursive: true });
  await writeFile(path.join(scratchHome, '.baton', 'config.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
}

/** A TCP port nothing is listening on. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-status-')));
  home = path.join(dir, 'home');
  homeEmpty = path.join(dir, 'home-empty');
  homeDown = path.join(dir, 'home-down');
  homeHang = path.join(dir, 'home-hang');
  homeHub = path.join(dir, 'home-hub');
  repo = path.join(dir, 'app');
  cleanRepo = path.join(dir, 'clean');
  twoRepo = path.join(dir, 'two-agents');
  bundleRepo = path.join(dir, 'bundle-only');
  other = path.join(dir, 'elsewhere');
  for (const h of [home, homeEmpty, homeDown, homeHang, homeHub, other]) await mkdir(h, { recursive: true });
  // Who you are from the config: a name, an agent and a machine, and no hub.
  await writeConfig(home, { user: 'alice', agent: 'claude-code', machine: 'a1' });

  for (const r of [repo, cleanRepo, twoRepo, bundleRepo]) {
    git(dir, 'init', '--quiet', '-b', 'main', r);
    await writeFile(path.join(r, 'README.md'), `# ${path.basename(r)}\n`);
    git(r, 'add', '-A');
    git(r, 'commit', '--quiet', '-m', 'base');
  }

  // A Claude Code session of this folder, a handoff kept in the repository, and a bundle exported here.
  const file = await writeClaude(path.join(home, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await utimes(file, new Date(SESSION_START), new Date(SESSION_START));
  const handed = await baton(['handoff', '--from-session', '--yes', '-m', 'Over to you.']);
  assert.equal(handed.code, 0, handed.stderr);
  assert.match(handed.stdout, /Handed off, in this repository \(no hub\): handoff\/main v1/);
  const exported = await baton(['export', 'latest', '--out', path.join(repo, 'notes.baton.json')]);
  assert.equal(exported.code, 0, exported.stderr);
  // Files that only look like bundles are not counted.
  await writeFile(path.join(repo, 'notes.baton.json.txt'), 'not a bundle\n');
  await mkdir(path.join(repo, 'folder.baton.json'));

  // A folder with two agents' sessions: Claude Code at 09:00 and Codex at 10:00 (the newest).
  const OLD = '1f0c2a9e-1111-4222-8333-944445555666';
  const NEW = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
  const oldFile = await writeClaude(path.join(home, '.claude'), twoRepo, OLD, claudeSession(twoRepo, OLD));
  await utimes(oldFile, new Date(SESSION_START), new Date(SESSION_START));
  const newFile = await writeCodex(path.join(home, '.codex'), NEW, codexCliSession(twoRepo, NEW));
  await utimes(newFile, new Date('2026-12-19T10:00:02.000Z'), new Date('2026-12-19T10:00:02.000Z'));
  // A repository whose only session is a bundle imported into it (`.git/baton/sessions`, not at the top).
  const imported = await baton(['import', path.join(repo, 'notes.baton.json'), '--repo', bundleRepo]);
  assert.equal(imported.code, 0, imported.stderr);

  // A hub with handoffs waiting for carol (two to her identity, one to her Codex agent, which is
  // hers too), one for someone else, one already picked up, and one carol sent herself.
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  const made = await HubClient.createSpace(hub.url, 'status space');
  hubSpace = made.space.name;
  hubToken = made.token;
  const bob = new HubClient({ hub: hub.url, token: made.token, user: 'bob', agent: 'codex', machine: 'b1' });
  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 3));
  await bob.publish({ name: 'handoff/for-carol', content: 'first\n', to: 'carol/claude-code', message: 'read this', tags: ['handoff'] });
  await tick();
  await bob.publish({ name: 'handoff/second-for-carol', content: 'second\n', to: 'carol/claude-code', message: 'and this', tags: ['handoff'] });
  await tick();
  await bob.publish({ name: 'handoff/for-dave', content: 'not for carol\n', to: 'dave', tags: ['handoff'] });
  await tick();
  const carol = new HubClient({ hub: hub.url, token: made.token, user: 'carol', agent: 'claude-code', machine: 'c1' });
  await carol.publish({ name: 'handoff/from-carol', content: 'mine\n', to: 'carol/claude-code', tags: ['handoff'] });
  await tick();
  await bob.publish({ name: 'handoff/for-carol-codex', content: 'for her codex\n', to: 'carol/codex', message: 'over to your codex', tags: ['handoff'] });
  await tick();
  const picked = await bob.publish({ name: 'handoff/picked-up', content: 'already taken\n', to: 'carol/codex', tags: ['handoff'] });
  await carol.ack(picked.artifact.id, 'got it');
  await writeConfig(homeHub, { hub: hub.url, token: made.token, user: 'carol', agent: 'claude-code', machine: 'c1' });

  // A hub address nothing listens on, and one that accepts the connection and never answers.
  closedPort = await freePort();
  await writeConfig(homeDown, { hub: `http://127.0.0.1:${closedPort}`, token: TOKEN, user: 'bob', agent: 'codex', machine: 'b1' });
  hangServer = createServer((socket) => {
    hangSockets.push(socket);
  });
  await new Promise<void>((resolve) => hangServer!.listen(0, '127.0.0.1', resolve));
  const addr = hangServer.address();
  hangPort = typeof addr === 'object' && addr ? addr.port : 0;
  await writeConfig(homeHang, { hub: `http://127.0.0.1:${hangPort}`, token: TOKEN, user: 'bob', agent: 'codex', machine: 'b1' });
});

after(async () => {
  for (const s of hangSockets) s.destroy();
  await new Promise<void>((resolve) => (hangServer ? hangServer.close(() => resolve()) : resolve()));
  await hub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('no hub, a repository handoff and a bundle here: whoami from config, the repo inbox and count, the newest session', async () => {
  const before = git(repo, 'status', '--porcelain');
  const res = await baton(['status']);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(res.stdout.trimEnd().split('\n'), [
    'You: alice/claude-code@a1',
    'Space: none',
    'Hub: no hub',
    'Waiting for you: 1 handoff in this repository (handoff/main)',
    'Repository handoffs: 1 (in .git/baton)',
    'Bundles: 1 exported in this folder',
    'Latest session: Claude Code, 2026-12-19 09:00 UTC',
  ]);
  assert.ok(!res.stdout.includes('No Baton config yet'), res.stdout);
  for (const leak of ['LEAK', 'Over to you', 'abc123secretvalue']) assert.ok(!res.stdout.includes(leak), `leaked ${leak}`);

  // Read-only: nothing changed in the work tree, the handoff is still waiting and no bundle was imported.
  assert.equal(git(repo, 'status', '--porcelain'), before);
  const listed = await baton(['resume', '--list']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /handoff\/main v1 .*\| waiting/);

  // --repo points at the folder from elsewhere.
  const elsewhere = await baton(['status', '--repo', repo], other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.equal(elsewhere.stdout, res.stdout);
});

test('baton status --json has the whoami, hub, inbox, repoHandoffs, bundles and latestSession shape', async () => {
  const res = await baton(['status', '--json']);
  assert.equal(res.code, 0, res.stderr);
  const status = JSON.parse(res.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(status), ['whoami', 'hub', 'inbox', 'repoHandoffs', 'bundles', 'latestSession']);
  assert.deepEqual(status.whoami, { user: 'alice', agent: 'claude-code', machine: 'a1', space: null });
  assert.deepEqual(status.hub, { address: null, reachable: false });
  assert.equal(status.repoHandoffs, 1);
  assert.equal(status.bundles, 1);
  assert.deepEqual(Object.keys(status.inbox), ['count', 'items']);
  assert.equal(status.inbox.count, 1);
  assert.equal(status.inbox.items.length, 1);
  assert.deepEqual(Object.keys(status.inbox.items[0]), ['name', 'version', 'from', 'created_at']);
  assert.equal(status.inbox.items[0].name, 'handoff/main');
  assert.equal(status.inbox.items[0].version, 1);
  assert.equal(status.inbox.items[0].from, 'alice/claude-code@a1');
  assert.ok(!Number.isNaN(Date.parse(status.inbox.items[0].created_at)), status.inbox.items[0].created_at);
  assert.deepEqual(status.latestSession, { agent: 'claude-code', label: 'Claude Code', time: SESSION_START });
  assert.ok(!res.stdout.includes('LEAK'), 'no session text');
  assert.ok(!res.stdout.includes('Over to you'), 'no handoff note');
});

test('a hub is reachable: the space and the handoffs waiting for you come from the hub', async () => {
  const res = await baton(['status', '--repo', cleanRepo], other, homeHub);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(res.stdout.trimEnd().split('\n'), [
    'You: carol/claude-code@c1',
    `Space: ${hubSpace}`,
    `Hub: ${hub.url} (reachable)`,
    'Waiting for you: 3 handoffs (handoff/for-carol-codex, handoff/second-for-carol, handoff/for-carol)',
    'Repository handoffs: 0 (in .git/baton)',
    'Bundles: 0 exported in this folder',
    'Latest session: none',
  ]);

  const json = await baton(['status', '--repo', cleanRepo, '--json'], other, homeHub);
  assert.equal(json.code, 0, json.stderr);
  const status = JSON.parse(json.stdout) as Record<string, any>;
  assert.deepEqual(status.whoami, { user: 'carol', agent: 'claude-code', machine: 'c1', space: hubSpace });
  assert.deepEqual(status.hub, { address: hub.url, reachable: true });
  assert.equal(status.inbox.count, 3);
  assert.deepEqual(status.inbox.items.map((i: { name: string }) => i.name), ['handoff/for-carol-codex', 'handoff/second-for-carol', 'handoff/for-carol']);
  assert.equal(status.inbox.items[0].from, 'bob/codex@b1');
  assert.equal(status.repoHandoffs, 0);
  assert.equal(status.bundles, 0);
  assert.equal(status.latestSession, null);

  // Read-only on the hub too: nothing was picked up or acknowledged by the two status runs.
  const carol = new HubClient({ hub: hub.url, token: hubToken, user: 'carol', agent: 'claude-code', machine: 'c1' });
  assert.equal((await carol.inbox(0, 50)).total, 2);
  const listed = await carol.list({ limit: 100 });
  assert.equal(listed.artifacts.find((a) => a.name === 'handoff/for-carol-codex')!.ack_count, 0);
  assert.equal(listed.artifacts.find((a) => a.name === 'handoff/picked-up')!.ack_count, 1);
});

test('an unreachable hub (closed port) still prints the screen, with the repository inbox', async () => {
  const res = await baton(['status', '--repo', repo], other, homeDown);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(res.stdout.trimEnd().split('\n'), [
    'You: bob/codex@b1',
    'Space: unknown',
    `Hub: http://127.0.0.1:${closedPort} (unreachable)`,
    'Waiting for you: 1 handoff in this repository (handoff/main)',
    'Repository handoffs: 1 (in .git/baton)',
    'Bundles: 1 exported in this folder',
    'Latest session: none',
  ]);
  assert.ok(!res.stdout.includes('No Baton config yet'), res.stdout);

  const json = await baton(['status', '--repo', repo, '--json'], other, homeDown);
  assert.equal(json.code, 0, json.stderr);
  const status = JSON.parse(json.stdout) as Record<string, any>;
  assert.deepEqual(status.whoami, { user: 'bob', agent: 'codex', machine: 'b1', space: null });
  assert.deepEqual(status.hub, { address: `http://127.0.0.1:${closedPort}`, reachable: false });
  assert.equal(status.inbox.count, 1);
  assert.equal(status.inbox.items[0].name, 'handoff/main');
  assert.equal(status.latestSession, null);
});

test('a hub that never answers is cut off after 2 s and still prints', async () => {
  const res = await baton(['status', '--repo', repo], other, homeHang);
  assert.equal(res.code, 0, res.stderr);
  assert.ok(res.stdout.includes(`Hub: http://127.0.0.1:${hangPort} (unreachable)`), res.stdout);
  assert.ok(res.stdout.includes('Space: unknown'), res.stdout);
  assert.ok(res.stdout.includes('Waiting for you: 1 handoff in this repository (handoff/main)'), res.stdout);
  // A lower bound (the 2 s timer cannot fire early) and a hang guard: spawning the CLI on a slow Windows runner takes
  // seconds, not a fraction of one (round 46).
  assert.ok(res.ms >= 1500, `waited for the 2 s timeout (${res.ms} ms)`);
  assert.ok(res.ms < 30_000, `cut off quickly (${res.ms} ms)`);
});

test('no config at all: status says so and still prints the rest; --json keeps the shape', async () => {
  const res = await baton(['status', '--repo', repo], other, homeEmpty);
  assert.equal(res.code, 0, res.stderr);
  const lines = res.stdout.trimEnd().split('\n');
  assert.equal(lines[0], 'No Baton config yet: run `baton up --local` for this machine, or `baton join <invite-url>` for a shared space.');
  assert.equal(lines[1], `You: ${os.userInfo().username}/cli@${(os.hostname() || 'unknown').replace(/\.local$/, '')}`);
  assert.equal(lines[2], 'Space: none');
  assert.equal(lines[3], 'Hub: no hub');
  assert.equal(lines[4], 'Waiting for you: 1 handoff in this repository (handoff/main)');
  assert.equal(lines[5], 'Repository handoffs: 1 (in .git/baton)');
  assert.equal(lines[6], 'Bundles: 1 exported in this folder');
  assert.equal(lines[7], 'Latest session: none');

  const json = await baton(['status', '--repo', repo, '--json'], other, homeEmpty);
  assert.equal(json.code, 0, json.stderr);
  const status = JSON.parse(json.stdout) as Record<string, any>;
  assert.deepEqual(Object.keys(status), ['whoami', 'hub', 'inbox', 'repoHandoffs', 'bundles', 'latestSession']);
  assert.equal(status.whoami.space, null);
  assert.deepEqual(status.hub, { address: null, reachable: false });
  assert.ok(!json.stdout.includes('No Baton config yet'), 'the hint is text only');
});

test('baton status in a folder that is not a repository, with no sessions and no bundles', async () => {
  const res = await baton(['status', '--repo', other], other, homeEmpty);
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.stdout.trimEnd().split('\n').slice(1), [
    `You: ${os.userInfo().username}/cli@${(os.hostname() || 'unknown').replace(/\.local$/, '')}`,
    'Space: none',
    'Hub: no hub',
    'Waiting for you: 0 handoffs',
    'Repository handoffs: 0 (in .git/baton)',
    'Bundles: 0 exported in this folder',
    'Latest session: none',
  ]);
  const json = await baton(['status', '--repo', other, '--json'], other, homeEmpty);
  assert.equal(json.code, 0, json.stderr);
  const status = JSON.parse(json.stdout) as Record<string, any>;
  assert.deepEqual(status.inbox, { count: 0, items: [] });
  assert.equal(status.repoHandoffs, 0);
  assert.equal(status.bundles, 0);
  assert.equal(status.latestSession, null);
});

test('the newest session here is the newest across agents, and a session kept only as a bundle counts too', async () => {
  const two = await baton(['status', '--repo', twoRepo, '--json']);
  assert.equal(two.code, 0, two.stderr);
  const twoStatus = JSON.parse(two.stdout) as Record<string, any>;
  assert.deepEqual(twoStatus.latestSession, { agent: 'codex', label: 'Codex', time: '2026-12-19T10:00:02.000Z' });
  const twoText = await baton(['status', '--repo', twoRepo]);
  assert.equal(twoText.code, 0, twoText.stderr);
  assert.ok(twoText.stdout.includes('Latest session: Codex, 2026-12-19 10:00 UTC'), twoText.stdout);

  // bundleRepo has no agent store here: its session is the bundle imported into .git/baton/sessions,
  // which is not counted as a bundle exported into the folder.
  const bundle = await baton(['status', '--repo', bundleRepo, '--json']);
  assert.equal(bundle.code, 0, bundle.stderr);
  const bundleStatus = JSON.parse(bundle.stdout) as Record<string, any>;
  assert.equal(bundleStatus.repoHandoffs, 0);
  assert.equal(bundleStatus.bundles, 0);
  assert.deepEqual(bundleStatus.latestSession, { agent: 'claude-code', label: 'Claude Code', time: SESSION_START });
  const bundleText = await baton(['status', '--repo', bundleRepo]);
  assert.equal(bundleText.code, 0, bundleText.stderr);
  assert.ok(bundleText.stdout.includes('Latest session: Claude Code, 2026-12-19 09:00 UTC'), bundleText.stdout);
});

test('--user, --agent and --machine override the config identity; --hub with no token probes the hub', async () => {
  const flags = await baton(['status', '--repo', cleanRepo, '--user', 'zoe', '--agent', 'codex', '--machine', 'm9', '--json']);
  assert.equal(flags.code, 0, flags.stderr);
  const flagged = JSON.parse(flags.stdout) as Record<string, any>;
  assert.deepEqual(flagged.whoami, { user: 'zoe', agent: 'codex', machine: 'm9', space: null });

  const down = await baton(['status', '--repo', cleanRepo, '--hub', `http://127.0.0.1:${closedPort}`, '--json'], other, homeEmpty);
  assert.equal(down.code, 0, down.stderr);
  const downStatus = JSON.parse(down.stdout) as Record<string, any>;
  assert.deepEqual(downStatus.hub, { address: `http://127.0.0.1:${closedPort}`, reachable: false });
  assert.equal(downStatus.whoami.space, null);
});

test('baton --help lists status', async () => {
  const help = await baton(['--help'], other, homeEmpty);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /status\s+one screen: who you are/);
  assert.ok(help.stdout.includes('[--repo DIR] [--json]'));
});
