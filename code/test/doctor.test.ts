import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { renderDoctor, runDoctor } from '../src/doctor.js';
import type { DoctorCheck, DoctorReport } from '../src/doctor.js';
import { markPickedUp, markSent } from '../src/local.js';
import { selfSignedCert } from '../src/tls.js';
import { programArgs } from './entry.js';

/**
 * `baton doctor`: check the config file, the hub address (short timeout, http or pinned TLS), the
 * certificate pin, the repository's `.git/baton/handoffs` and the identity; read-only. Unit cases
 * call `runDoctor` with a scratch config and environment; the CLI cases drive the real binary
 * with a scratch HOME and a real local HTTP/HTTPS stand-in for the hub.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

let dir = '';
let home = '';
let validRepo = '';
let emptyRepo = '';
let badRepo = '';
let countsRepo = '';
let notGit = '';
let validHandoff = '';

function env(extra: Record<string, string> = {}, scratchHome = home): Record<string, string> {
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
    BATON_USER: 'alice',
    BATON_MACHINE: 'a1',
    ...extra,
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function baton(args: string[], extra: Record<string, string> = {}, cwd = validRepo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

async function initRepo(repo: string): Promise<void> {
  await mkdir(path.join(repo, 'src'), { recursive: true });
  await writeFile(path.join(repo, 'src', 'app.js'), 'console.log("hi");\n');
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');
}

async function handoff(repo: string, name: string, note = 'carry on'): Promise<void> {
  const r = await baton(['handoff', '-m', note, '--name', name, '--local'], {}, repo);
  assert.equal(r.code, 0, r.stderr);
}

const handoffsDir = (repo: string): string => path.join(repo, '.git', 'baton', 'handoffs');

async function writeConfig(file: string, value: unknown): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

const config = (name: string): string => path.join(dir, 'configs', name);

function check(report: DoctorReport, name: string): DoctorCheck {
  const c = report.checks.find((x) => x.name === name);
  assert.ok(c, `no check named ${name}`);
  return c;
}

const MISSING = (): string => path.join(dir, 'configs', 'missing.json');

function hubBody(name = 'team', you = { user: 'alice', agent: 'cli', machine: 'a1' }): unknown {
  return {
    space: { id: 'sp_1', name, created_at: '2026-12-01T00:00:00.000Z' },
    role: 'write',
    you,
    hub: 'http://127.0.0.1',
    stats: { artifacts: 0, versions: 0, bytes: 0, users: 1, agents: 1, machines: 1 },
    members: [],
  };
}

interface Logged {
  method?: string;
  url?: string;
  auth?: string;
}

function hubHandler(opts: { token: string; log?: Logged[]; space?: string; you?: { user: string; agent: string; machine: string }; failSpace?: { status: number; code?: string; message?: string } }): http.RequestListener {
  return (req: IncomingMessage, res: ServerResponse) => {
    opts.log?.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/v1/hub') {
      json(200, { name: 'baton-hub', version: '0.1.0', open_signup: true, limits: { max_artifact_bytes: 1048576, max_space_bytes: 10485760 } });
      return;
    }
    if (req.url === '/v1/space') {
      if (opts.failSpace) {
        json(opts.failSpace.status, { error: { code: opts.failSpace.code ?? 'internal', message: opts.failSpace.message ?? 'Boom.' } });
        return;
      }
      if (req.headers.authorization !== `Bearer ${opts.token}`) {
        json(401, { error: { code: 'invalid_token', message: 'Invalid token.' } });
        return;
      }
      json(200, hubBody(opts.space, opts.you));
      return;
    }
    json(404, { error: { code: 'not_found', message: 'No such route.' } });
  };
}

async function startHttp(handler: http.RequestListener): Promise<{ url: string; port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startHttps(cert: { cert: string; key: string }, handler: http.RequestListener): Promise<{ url: string; port: number; close: () => Promise<void> }> {
  const server = https.createServer({ cert: cert.cert, key: cert.key }, handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `https://127.0.0.1:${port}`,
    port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

function localRecord(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    id,
    name: 'handoff/main',
    version: 1,
    from: { user: 'alice', agent: 'cli', machine: 'a1' },
    created_at: '2026-12-24T01:00:00.000Z',
    tree: 'a'.repeat(40),
    branch: 'main',
    ...extra,
  };
}

// A handoff with a whole code state, as `renderHandoff` writes it: a header missing a field (or with the
// wrong type) is not a readable code state (round 49: `baton resume` would have no `skipped`/`files` to read).
const goodMarkdown = (): string =>
  `<!-- baton-handoff:v1 ${JSON.stringify({ v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'b'.repeat(40), base_ref: '', commits: 0, tree: 'c'.repeat(40), files: [], skipped: [] })} -->\n\ncarry on\n`;

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-doctor-')));
  home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  validRepo = path.join(dir, 'valid');
  emptyRepo = path.join(dir, 'empty');
  badRepo = path.join(dir, 'bad');
  countsRepo = path.join(dir, 'counts');
  notGit = path.join(dir, 'not-git');
  await mkdir(notGit, { recursive: true });
  for (const repo of [validRepo, emptyRepo, badRepo, countsRepo]) await initRepo(repo);

  await handoff(validRepo, 'handoff/main');
  const files = (await readdir(handoffsDir(validRepo))).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 1);
  validHandoff = files[0]!.slice(0, -5);

  await handoff(badRepo, 'handoff/main');
  await writeFile(path.join(handoffsDir(badRepo), 'lh_badbad_000000.json'), '{ not json');

  await handoff(countsRepo, 'handoff/main');
  await handoff(countsRepo, 'handoff/two');
  const counted = (await readdir(handoffsDir(countsRepo))).filter((f) => f.endsWith('.json')).sort();
  const first = JSON.parse(await readFile(path.join(handoffsDir(countsRepo), counted[0]!), 'utf8')) as { id: string; created_at: string };
  const second = JSON.parse(await readFile(path.join(handoffsDir(countsRepo), counted[1]!), 'utf8')) as { id: string; created_at: string; name: string; version: number };
  await markPickedUp(countsRepo, first.id, { user: 'bob', agent: 'codex', machine: 'b1' }, 'picked up');
  await markSent(countsRepo, second.id, { hub: 'http://127.0.0.1:8787', id: 'art_123456789012', name: second.name, version: second.version, at: '2026-12-24T02:00:00.000Z', by: { user: 'alice', agent: 'cli', machine: 'a1' } });
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('a repository with a valid handoff is healthy, and with no hub configured the hub check warns', async () => {
  let fetched = false;
  const report = await runDoctor({
    repo: validRepo,
    configFile: MISSING(),
    env: env(),
    fetchImpl: (async () => {
      fetched = true;
      throw new Error('must not fetch with no hub configured');
    }) as typeof fetch,
  });
  assert.equal(fetched, false);
  assert.deepEqual(report.checks.map((c) => c.name), ['config', 'hub', 'pin', 'handoffs', 'identity']);
  assert.equal(report.ok, true);
  assert.equal(check(report, 'config').state, 'warn');
  assert.match(check(report, 'config').detail, /No config file at /);
  assert.ok(check(report, 'config').fix);
  assert.equal(check(report, 'hub').state, 'warn');
  assert.match(check(report, 'hub').detail, /No hub configured; handoffs stay in this repository \(\.git\/baton\)\./);
  assert.match(check(report, 'hub').fix!, /baton up/);
  assert.equal(check(report, 'pin').state, 'ok');
  assert.equal(check(report, 'pin').detail, 'No certificate pin configured.');
  assert.equal(check(report, 'handoffs').state, 'ok');
  assert.equal(check(report, 'handoffs').detail, '1 handoff in .git/baton/handoffs: 1 waiting, 0 picked up, 0 sent; all readable.');
  assert.equal(check(report, 'handoffs').fix, undefined);
  assert.equal(check(report, 'identity').state, 'ok');
  assert.equal(check(report, 'identity').detail, 'alice/cli@a1 (local identity; no hub configured).');
  assert.equal(check(report, 'identity').fix, undefined);

  // An existing config file parses: that check is ok.
  const cfg = await writeConfig(config('valid-identity.json'), { user: 'alice', machine: 'a1' });
  const again = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
  assert.equal(check(again, 'config').state, 'ok');
  assert.match(check(again, 'config').detail, /parses\.$/);
  assert.equal(again.ok, true);
});

test('renderDoctor prints a small table, fix hints under their row and a summary line', () => {
  const report: DoctorReport = {
    ok: false,
    checks: [
      { name: 'config', state: 'ok', detail: 'fine' },
      { name: 'pin', state: 'fail', detail: 'bad', fix: 'fix it' },
    ],
  };
  assert.equal(
    renderDoctor(report),
    ['Check   State  Detail', '------  -----  ------', 'config  ok     fine', 'pin     fail   bad', '               fix: fix it', '', 'Summary: 1 ok, 0 warn, 1 fail — needs attention.'].join('\n'),
  );
  const healthy: DoctorReport = { ok: true, checks: [{ name: 'hub', state: 'warn', detail: 'nothing running', fix: 'start it' }] };
  assert.equal(renderDoctor(healthy).split('\n').at(-1), 'Summary: 0 ok, 1 warn, 0 fail — healthy.');

  // The real report's table: header, one row per check, the fix under the detail column, summary.
  return runDoctor({ repo: validRepo, configFile: MISSING(), env: env() }).then((real) => {
    const text = renderDoctor(real);
    assert.match(text.split('\n')[0]!, /^Check\s+State\s+Detail$/);
    assert.match(text, /^handoffs\s+ok\s+1 handoff in \.git\/baton\/handoffs: 1 waiting, 0 picked up, 0 sent; all readable\.$/m);
    assert.match(text, /^ {17}fix: To share with another machine: run `baton up`/m);
    assert.equal(text.split('\n').at(-1), 'Summary: 3 ok, 2 warn, 0 fail — healthy.');
  });
});

test('a healthy setup: reachable hub, saved token, pinned-or-not and identity all ok', async () => {
  const log: Logged[] = [];
  const hub = await startHttp(hubHandler({ token: 'bt_test', log, space: 'my team' }));
  try {
    const cfg = await writeConfig(config('healthy.json'), { hub: hub.url, token: 'bt_test', user: 'alice', machine: 'a1' });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(report.ok, true);
    assert.deepEqual(report.checks.map((c) => c.state), ['ok', 'ok', 'ok', 'ok', 'ok']);
    assert.equal(check(report, 'hub').detail, `Reachable at ${hub.url} (baton-hub 0.1.0).`);
    assert.equal(check(report, 'identity').detail, `alice/cli@a1 in space "my team" on ${hub.url} (write access).`);
    assert.equal(check(report, 'pin').detail, 'No certificate pin configured.');
    assert.equal(check(report, 'handoffs').state, 'ok');
    // The hub check sends no token; only whoami (identity) does.
    const toHub = log.filter((r) => r.url === '/v1/hub');
    const toSpace = log.filter((r) => r.url === '/v1/space');
    assert.equal(toHub.length, 1);
    assert.equal(toHub[0]!.method, 'GET');
    assert.equal(toHub[0]!.auth, undefined);
    assert.equal(toSpace.length, 1);
    assert.equal(toSpace[0]!.auth, 'Bearer bt_test');
    assert.ok(log.every((r) => r.method === 'GET'));
  } finally {
    await hub.close();
  }
});

test('a corrupt handoff fails with the file named and a fix hint', async () => {
  const report = await runDoctor({ repo: badRepo, configFile: MISSING(), env: env() });
  assert.equal(report.ok, false);
  const h = check(report, 'handoffs');
  assert.equal(h.state, 'fail');
  assert.equal(h.detail, '1 readable handoff in .git/baton/handoffs; 1 unreadable file: lh_badbad_000000.json (invalid JSON).');
  assert.match(h.fix!, /\.git[\\/]baton[\\/]handoffs[\\/]lh_badbad_000000\.json/);
  assert.match(h.fix!, /baton resume --list/);
  assert.match(renderDoctor(report), /^ {17}fix: Remove or repair \.git[\\/]baton[\\/]handoffs[\\/]lh_badbad_000000\.json/m);
  assert.equal(renderDoctor(report).split('\n').at(-1), 'Summary: 2 ok, 2 warn, 1 fail — needs attention.');
});

test('handoff problems are each named: record fields, missing content, no code state, orphan, temp, unknown', async () => {
  const repo = path.join(dir, 'cases');
  await initRepo(repo);
  const hdir = handoffsDir(repo);
  await mkdir(hdir, { recursive: true });
  const reset = async (files: Record<string, string>): Promise<void> => {
    await rm(hdir, { recursive: true, force: true });
    await mkdir(hdir, { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(hdir, name), text);
  };
  const run = async (): Promise<DoctorCheck> => check(await runDoctor({ repo, configFile: MISSING(), env: env() }), 'handoffs');
  const id = 'lh_abc_012345';

  // A record that is valid JSON but the wrong shape.
  for (const [label, record, why] of [
    ['not an object', [], 'not a JSON object'],
    ['wrong version', localRecord(id, { v: 2 }), 'unsupported version 2'],
    ['id mismatch', localRecord(id, { id: 'lh_other_abcdef' }), 'id does not match the file name'],
    ['missing name', localRecord(id, { name: undefined }), 'missing or invalid field "name"'],
    ['bad from', localRecord(id, { from: { user: 'alice' } }), 'missing or invalid field "from"'],
    ['bad time', localRecord(id, { created_at: 'yesterday' }), 'missing or invalid field "created_at"'],
    ['bad picked_up', localRecord(id, { picked_up: { at: 'now' } }), 'missing or invalid field "picked_up"'],
    ['bad sent', localRecord(id, { sent: { hub: 'x' } }), 'missing or invalid field "sent"'],
  ] as const) {
    await reset({ [`${id}.json`]: JSON.stringify(record), [`${id}.md`]: goodMarkdown() });
    const c = await run();
    assert.equal(c.state, 'fail', label);
    assert.equal(c.detail, `No readable handoffs in .git/baton/handoffs; 1 unreadable file: ${id}.json (${why}).`, label);
    assert.match(c.fix!, new RegExp(`${id}\\.json`), label);
  }

  // A valid record whose content file is missing, unreadable as code state, or absent.
  await reset({ [`${id}.json`]: JSON.stringify(localRecord(id)) });
  assert.equal((await run()).detail, `No readable handoffs in .git/baton/handoffs; 1 unreadable file: ${id}.md (missing (the record ${id}.json has no handoff content)).`);
  await reset({ [`${id}.json`]: JSON.stringify(localRecord(id)), [`${id}.md`]: 'just a note, no code state\n' });
  assert.equal((await run()).detail, `No readable handoffs in .git/baton/handoffs; 1 unreadable file: ${id}.md (no readable code state).`);
  await reset({ [`${id}.md`]: goodMarkdown() });
  assert.equal((await run()).detail, `No readable handoffs in .git/baton/handoffs; 1 unreadable file: ${id}.md (no ${id}.json record beside it).`);

  // Leftover temp files and files that are not handoffs are named; other files are ignored.
  await reset({ [`${id}.json.deadbeef.tmp`]: 'x', 'notes.json': '{}', '.DS_Store': 'x' });
  const c = await run();
  assert.equal(c.state, 'fail');
  assert.match(c.detail, /2 unreadable files: lh_abc_012345\.json\.deadbeef\.tmp \(leftover temporary file\), notes\.json \(not a handoff file name\)\./);

  // One good handoff beside one bad file: the good one is still counted.
  await reset({ [`${id}.json`]: JSON.stringify(localRecord(id)), [`${id}.md`]: goodMarkdown(), 'notes.json': '{}' });
  const mixed = await run();
  assert.equal(mixed.state, 'fail');
  assert.equal(mixed.detail, '1 readable handoff in .git/baton/handoffs; 1 unreadable file: notes.json (not a handoff file name).');
  assert.match(mixed.fix!, /\.git[\\/]baton[\\/]handoffs[\\/]notes\.json/);

  // Only unrelated files: nothing to check, healthy.
  await reset({ '.DS_Store': 'x' });
  const ignored = await run();
  assert.equal(ignored.state, 'ok');
  assert.equal(ignored.detail, 'No handoffs in .git/baton/handoffs; nothing to check.');
});

test('handoff counts by state, an empty repository and a folder outside git', async () => {
  const counts = check(await runDoctor({ repo: countsRepo, configFile: MISSING(), env: env() }), 'handoffs');
  assert.equal(counts.state, 'ok');
  assert.equal(counts.detail, '2 handoffs in .git/baton/handoffs: 0 waiting, 1 picked up, 1 sent; all readable.');

  const empty = check(await runDoctor({ repo: emptyRepo, configFile: MISSING(), env: env() }), 'handoffs');
  assert.equal(empty.state, 'ok');
  assert.equal(empty.detail, 'No handoffs in .git/baton/handoffs; nothing to check.');

  const outside = await runDoctor({ repo: notGit, configFile: MISSING(), env: env() });
  const h = check(outside, 'handoffs');
  assert.equal(h.state, 'warn');
  assert.match(h.detail, /^Not inside a git repository \(.*\); no \.git\/baton handoffs to check\.$/);
  assert.match(h.fix!, /--repo DIR/);
  assert.equal(outside.ok, true);

  // A --repo that does not exist (or is a file) is a warning with the path named, not "git is not installed".
  const gone = await runDoctor({ repo: path.join(dir, 'no-such-folder'), configFile: MISSING(), env: env() });
  assert.equal(check(gone, 'handoffs').state, 'warn');
  assert.match(check(gone, 'handoffs').detail, /^Repository folder .*no-such-folder does not exist; no \.git\/baton handoffs to check\.$/);
  assert.equal(gone.ok, true);
  const fileRepo = path.join(dir, 'a-file');
  await writeFile(fileRepo, 'x');
  const notFolder = await runDoctor({ repo: fileRepo, configFile: MISSING(), env: env() });
  assert.equal(check(notFolder, 'handoffs').state, 'warn');
  assert.match(check(notFolder, 'handoffs').detail, /^Repository path .* is not a folder; no \.git\/baton handoffs to check\.$/);
});

test('config check: missing warns; unparsable, non-object, wrong field type and unreadable fail', async () => {
  const c = async (value: unknown): Promise<DoctorCheck> => {
    const file = await writeConfig(config(`case-${Math.random().toString(36).slice(2)}.json`), value);
    return check(await runDoctor({ repo: validRepo, configFile: file, env: env() }), 'config');
  };
  const missing = check(await runDoctor({ repo: validRepo, configFile: MISSING(), env: env() }), 'config');
  assert.equal(missing.state, 'warn');

  const badJson = await c('{ not json');
  assert.equal(badJson.state, 'fail');
  assert.match(badJson.detail, /^Config file .* does not parse: .+\.$/);
  assert.match(badJson.fix!, /Fix the JSON in /);

  const notObject = await c('[]');
  assert.equal(notObject.state, 'fail');
  assert.match(notObject.detail, /is not a JSON object\.$/);

  const badField = await c({ hub: 'http://127.0.0.1:8787', pin: 123 });
  assert.equal(badField.state, 'fail');
  assert.equal(badField.detail, 'Config field "pin" must be a string, not a number.');

  // A UTF-8 byte order mark, as a Windows editor saves it, does not make a plain config unparsable.
  const bom = await c('\ufeff{"user":"alice"}');
  assert.equal(bom.state, 'ok');
  assert.match(bom.detail, /parses\.$/);

  const asDir = await runDoctor({ repo: validRepo, configFile: dir, env: env() });
  assert.equal(check(asDir, 'config').state, 'fail');
  assert.match(check(asDir, 'config').detail, /^Cannot read the config file .*: .+\.$/);
  assert.equal(asDir.ok, false);

  const closed = await closedPort();
  const good = await c({ hub: `http://127.0.0.1:${closed}`, token: 'bt_x' });
  assert.equal(good.state, 'ok');
  assert.match(good.detail, /parses\.$/);

  // Without configFile, the config comes from the given environment (BATON_CONFIG, else HOME).
  const home2 = path.join(dir, 'home-env');
  const envCfgFile = await writeConfig(path.join(home2, '.baton', 'config.json'), { user: 'alice' });
  const viaHome = await runDoctor({ repo: validRepo, env: env({}, home2) });
  assert.equal(check(viaHome, 'config').state, 'ok');
  assert.equal(check(viaHome, 'config').detail, `Config file ${envCfgFile} parses.`);
  const viaBatonConfig = await runDoctor({ repo: validRepo, env: env({ BATON_CONFIG: envCfgFile }, home2) });
  assert.equal(check(viaBatonConfig, 'config').state, 'ok');
});

test('pin check: a valid pin with https is ok; bad format, plain http and a pin for another hub are reported', async () => {
  const closed = await closedPort();
  const hex = 'ab'.repeat(32);
  const label = `sha256:${'AB:'.repeat(31)}AB`;

  const okCfg = await writeConfig(config('pin-ok.json'), { hub: `https://127.0.0.1:${closed}`, token: 'bt_x', pin: hex });
  const okReport = await runDoctor({ repo: validRepo, configFile: okCfg, env: env() });
  assert.equal(check(okReport, 'pin').state, 'ok');
  assert.equal(check(okReport, 'pin').detail, `Certificate pinned to ${label}; the client accepts only that certificate.`);
  // The pinned client tried the closed https port and reported the hub unreachable as a warning.
  assert.equal(check(okReport, 'hub').state, 'warn');
  assert.match(check(okReport, 'hub').detail, /connection refused/);
  assert.equal(okReport.ok, true);

  const badCfg = await writeConfig(config('pin-bad.json'), { hub: `https://127.0.0.1:${closed}`, pin: 'not-a-fingerprint' });
  const badReport = await runDoctor({ repo: validRepo, configFile: badCfg, env: env() });
  assert.equal(check(badReport, 'pin').state, 'fail');
  assert.match(check(badReport, 'pin').detail, /not a SHA-256 fingerprint: "not-a-fingerprint"\./);
  assert.ok(check(badReport, 'pin').fix);
  assert.equal(check(badReport, 'hub').state, 'fail');
  assert.match(check(badReport, 'hub').detail, /Not checked: the configured certificate pin is not a SHA-256 fingerprint\./);
  assert.equal(badReport.ok, false);

  const httpCfg = await writeConfig(config('pin-http.json'), { hub: `http://127.0.0.1:${closed}`, pin: hex });
  const httpReport = await runDoctor({ repo: validRepo, configFile: httpCfg, env: env() });
  assert.equal(check(httpReport, 'pin').state, 'fail');
  assert.match(check(httpReport, 'pin').detail, /plain http:\/\/; the client refuses to connect\./);
  assert.equal(check(httpReport, 'hub').state, 'fail');
  assert.match(check(httpReport, 'hub').detail, /a certificate is pinned but .* is plain http:\/\//);
  assert.equal(httpReport.ok, false);

  // A saved pin does not apply when --hub / BATON_HUB points at another hub, or when no hub is saved with it.
  const otherCfg = await writeConfig(config('pin-other.json'), { hub: 'https://saved.example:8787', pin: hex });
  const other = await runDoctor({ repo: validRepo, configFile: otherCfg, env: env(), hub: `http://127.0.0.1:${closed}` });
  assert.equal(check(other, 'pin').state, 'warn');
  assert.match(check(other, 'pin').detail, /saved for https:\/\/saved\.example:8787, but the hub in use is http:\/\/127\.0\.0\.1:\d+; the saved pin does not apply\./);
  assert.equal(other.ok, true);

  const lonelyCfg = await writeConfig(config('pin-lonely.json'), { pin: hex });
  const lonely = await runDoctor({ repo: validRepo, configFile: lonelyCfg, env: env() });
  assert.equal(check(lonely, 'pin').state, 'warn');
  assert.match(check(lonely, 'pin').detail, /saved with no hub saved beside it/);

  const badSavedCfg = await writeConfig(config('pin-lonely-bad.json'), { pin: 'oops' });
  const badSaved = await runDoctor({ repo: validRepo, configFile: badSavedCfg, env: env() });
  assert.equal(check(badSaved, 'pin').state, 'fail');
  assert.match(check(badSaved, 'pin').detail, /The certificate pin saved in .* is not a SHA-256 fingerprint: "oops"\./);
});

test('pinned TLS: the pinned certificate is accepted; a wrong pin or an untrusted certificate fails', async () => {
  const cert = selfSignedCert(['127.0.0.1']);
  const log: Logged[] = [];
  const hub = await startHttps(cert, hubHandler({ token: 'bt_test', log, space: 'tls team' }));
  try {
    const hex = cert.fingerprint.replace(/:/g, '').toLowerCase();
    const cfg = await writeConfig(config('tls-ok.json'), { hub: hub.url, token: 'bt_test', pin: hex });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(report.ok, true);
    assert.equal(check(report, 'hub').state, 'ok');
    assert.equal(check(report, 'pin').state, 'ok');
    assert.match(check(report, 'pin').detail, /^Certificate pinned to sha256:[0-9A-F:]{95}; /);
    assert.equal(check(report, 'identity').state, 'ok');
    assert.match(check(report, 'identity').detail, /alice\/cli@a1 in space "tls team"/);
    assert.equal(log.filter((r) => r.url === '/v1/hub')[0]!.auth, undefined);
  } finally {
    await hub.close();
  }

  // A different certificate from the one pinned: refused, naming both, and nothing is sent.
  const wrongLog: Logged[] = [];
  const wrongHub = await startHttps(selfSignedCert(['127.0.0.1']), hubHandler({ token: 'bt_test', log: wrongLog }));
  try {
    const cfg = await writeConfig(config('tls-wrong.json'), { hub: wrongHub.url, token: 'bt_test', pin: 'ab'.repeat(32) });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(report.ok, false);
    const h = check(report, 'hub');
    assert.equal(h.state, 'fail');
    assert.match(h.detail, /not the pinned AB:AB:AB:AB/);
    assert.match(h.fix!, /baton up --tls/);
    assert.equal(check(report, 'pin').state, 'ok');
    assert.equal(wrongLog.length, 0, 'no request or token reaches a server with another certificate');
  } finally {
    await wrongHub.close();
  }

  // The hub's self-signed certificate without a pin: not trusted; the fix says how to pin it.
  const selfHub = await startHttps(selfSignedCert(['127.0.0.1']), hubHandler({ token: 'bt_test' }));
  try {
    const cfg = await writeConfig(config('tls-nopin.json'), { hub: selfHub.url, token: 'bt_test' });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(report.ok, false);
    assert.equal(check(report, 'hub').state, 'fail');
    assert.match(check(report, 'hub').detail, /uses a certificate this machine does not trust/);
    assert.match(check(report, 'hub').fix!, /--pin sha256:/);
  } finally {
    await selfHub.close();
  }
});

test('an unreachable hub warns quickly (closed port, timeout) and does not fail the command', async () => {
  const port = await closedPort();
  const cfg = await writeConfig(config('closed.json'), { hub: `http://127.0.0.1:${port}`, token: 'bt_test' });
  const t0 = Date.now();
  const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
  const elapsed = Date.now() - t0;
  // A hang guard, not a speed budget (round 46): the "connection refused" detail below proves it did not wait for
  // the timeout; a loaded machine can stretch in-process checks past a second or two without a defect.
  assert.ok(elapsed < 20_000, `took ${elapsed} ms`);
  assert.equal(report.ok, true);
  const h = check(report, 'hub');
  assert.equal(h.state, 'warn');
  assert.equal(h.detail, `Cannot reach the hub at http://127.0.0.1:${port} (connection refused).`);
  assert.match(h.fix!, /baton up --local/);
  assert.equal(check(report, 'identity').state, 'ok');
  assert.equal(check(report, 'identity').detail, 'alice/cli@a1 (local identity; hub not reachable to confirm).');
  assert.equal(check(report, 'handoffs').state, 'ok');

  // BATON_HUB / BATON_TOKEN count as a configured hub too, even with no config file.
  const viaEnv = await runDoctor({ repo: validRepo, configFile: MISSING(), env: env({ BATON_HUB: `http://127.0.0.1:${port}`, BATON_TOKEN: 'bt_test' }) });
  assert.equal(viaEnv.ok, true);
  assert.equal(check(viaEnv, 'config').state, 'warn');
  assert.equal(check(viaEnv, 'hub').state, 'warn');
  assert.equal(check(viaEnv, 'hub').detail, `Cannot reach the hub at http://127.0.0.1:${port} (connection refused).`);

  // A server that accepts and never answers: the short timeout ends the check, as a warning.
  const hang = http.createServer(() => {});
  await new Promise<void>((resolve) => hang.listen(0, '127.0.0.1', resolve));
  const hangPort = (hang.address() as AddressInfo).port;
  try {
    const hangCfg = await writeConfig(config('hang.json'), { hub: `http://127.0.0.1:${hangPort}`, token: 'bt_test' });
    const start = Date.now();
    const slow = await runDoctor({ repo: validRepo, configFile: hangCfg, env: env(), timeoutMs: 150 });
    const took = Date.now() - start;
    // The lower bound proves the 150 ms timeout was waited out; the ceiling is a hang guard (round 46), not a speed budget.
    assert.ok(took >= 100 && took < 20_000, `took ${took} ms`);
    assert.equal(slow.ok, true);
    assert.equal(check(slow, 'hub').state, 'warn');
    assert.match(check(slow, 'hub').detail, /timed out after 150 ms/);
  } finally {
    hang.closeAllConnections();
    await new Promise<void>((resolve) => hang.close(() => resolve()));
  }
});

test('hub check: a non-Baton service or a bad address fails; identity: hub confirms, missing token warns, rejected token fails', async () => {
  // Wrong service on the configured port.
  const plain = await startHttp((req, res) => {
    if (req.url === '/v1/hub') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    const cfg = await writeConfig(config('not-baton.json'), { hub: plain.url, token: 'bt_test' });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(report.ok, false);
    assert.equal(check(report, 'hub').state, 'fail');
    assert.equal(check(report, 'hub').detail, `Something answered at ${plain.url}, but it is not a Baton hub.`);
    assert.equal(check(report, 'identity').state, 'ok');
    assert.match(check(report, 'identity').detail, /hub not reachable to confirm/);
  } finally {
    await plain.close();
  }

  const notFound = await startHttp((_req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    const cfg = await writeConfig(config('not-found.json'), { hub: notFound.url, token: 'bt_test' });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(check(report, 'hub').state, 'fail');
    assert.match(check(report, 'hub').detail, /answered HTTP 404, not as a Baton hub\./);
  } finally {
    await notFound.close();
  }

  const badUrl = await writeConfig(config('bad-url.json'), { hub: 'not a url' });
  const bad = await runDoctor({ repo: validRepo, configFile: badUrl, env: env() });
  assert.equal(check(bad, 'hub').state, 'fail');
  assert.match(check(bad, 'hub').detail, /is not an http:\/\/ or https:\/\/ URL\./);
  assert.equal(bad.ok, false);

  // Credentials in a hub address never reach the output.
  const credPort = await closedPort();
  const credUrl = await writeConfig(config('cred-url.json'), { hub: `http://user:secret@127.0.0.1:${credPort}`, token: 'bt_x' });
  const cred = await runDoctor({ repo: validRepo, configFile: credUrl, env: env() });
  assert.equal(cred.ok, false);
  assert.equal(check(cred, 'hub').state, 'fail');
  assert.equal(check(cred, 'hub').detail, 'The hub address contains credentials (user:password@); Baton sends its space token in the Authorization header instead.');
  assert.match(check(cred, 'hub').fix!, /Remove the username and password/);
  assert.ok(!JSON.stringify(cred).includes('secret'));
  const credBad = await writeConfig(config('cred-bad.json'), { hub: 'http://user:secret@' });
  const credBadReport = await runDoctor({ repo: validRepo, configFile: credBad, env: env() });
  assert.equal(check(credBadReport, 'hub').state, 'fail');
  assert.match(check(credBadReport, 'hub').detail, /http:\/\/\*\*\*@/);
  assert.ok(!JSON.stringify(credBadReport).includes('secret'));

  // A reachable hub, with and without a token, and with a rejected token.
  const log: Logged[] = [];
  const hub = await startHttp(hubHandler({ token: 'bt_good', log, space: 'team', you: { user: 'alice', agent: 'codex', machine: 'a1' } }));
  try {
    const noToken = await writeConfig(config('hub-no-token.json'), { hub: hub.url });
    const noTokenReport = await runDoctor({ repo: validRepo, configFile: noToken, env: env() });
    assert.equal(check(noTokenReport, 'hub').state, 'ok');
    assert.equal(check(noTokenReport, 'identity').state, 'warn');
    assert.equal(check(noTokenReport, 'identity').detail, 'alice/cli@a1 (local identity); no space token saved, so the hub cannot confirm it.');
    assert.match(check(noTokenReport, 'identity').fix!, /baton join/);
    assert.equal(noTokenReport.ok, true);

    const good = await writeConfig(config('hub-good.json'), { hub: hub.url, token: 'bt_good' });
    const goodReport = await runDoctor({ repo: validRepo, configFile: good, env: env() });
    assert.equal(check(goodReport, 'identity').state, 'ok');
    // The hub attributes the request from the identity headers; the detail shows what it answered.
    assert.equal(check(goodReport, 'identity').detail, `alice/codex@a1 in space "team" on ${hub.url} (write access).`);
    assert.equal(log.filter((r) => r.url === '/v1/space').length, 1, 'the no-token check did not ask; the good one did');

    const rejected = await writeConfig(config('hub-rejected.json'), { hub: hub.url, token: 'bt_wrong' });
    const rejectedReport = await runDoctor({ repo: validRepo, configFile: rejected, env: env() });
    assert.equal(rejectedReport.ok, false);
    assert.equal(check(rejectedReport, 'identity').state, 'fail');
    assert.equal(check(rejectedReport, 'identity').detail, 'The hub rejected the space token (Invalid token.; invalid_token).');
    assert.match(check(rejectedReport, 'identity').fix!, /baton join/);
  } finally {
    await hub.close();
  }

  // A hub that answers /v1/space with an error is a warning, not a failure.
  const failing = await startHttp(hubHandler({ token: 'bt_x', failSpace: { status: 500, code: 'internal', message: 'Internal error.' } }));
  try {
    const cfg = await writeConfig(config('hub-500.json'), { hub: failing.url, token: 'bt_x' });
    const report = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(report.ok, true);
    assert.equal(check(report, 'identity').state, 'warn');
    assert.match(check(report, 'identity').detail, /\(internal: Internal error\.\); local identity is alice\/cli@a1\./);
  } finally {
    await failing.close();
  }

  // Identity comes from the config and env: user/agent/machine overrides.
  const identCfg = await writeConfig(config('ident.json'), { user: 'bob', agent: 'codex', machine: 'b2' });
  const identEnv = env();
  delete identEnv.BATON_USER;
  delete identEnv.BATON_MACHINE;
  const ident = await runDoctor({ repo: validRepo, configFile: identCfg, env: identEnv });
  assert.equal(check(ident, 'identity').detail, 'bob/codex@b2 (local identity; no hub configured).');
});

test('CLI: doctor prints the table, --json is { ok, checks }, exit 1 on a failed check, and help lists it', async () => {
  const noHub = await baton(['doctor', '--repo', validRepo]);
  assert.equal(noHub.code, 0, noHub.stderr);
  assert.equal(noHub.stderr, '');
  assert.match(noHub.stdout.split('\n')[0]!, /^Check\s+State\s+Detail$/);
  assert.match(noHub.stdout, /^config\s+warn\s+No config file at /m);
  assert.match(noHub.stdout, /^hub\s+warn\s+No hub configured; handoffs stay in this repository \(\.git\/baton\)\.$/m);
  assert.match(noHub.stdout, /^ {17}fix: To share with another machine: run `baton up`/m);
  assert.match(noHub.stdout, /^handoffs\s+ok\s+1 handoff in \.git\/baton\/handoffs: 1 waiting, 0 picked up, 0 sent; all readable\.$/m);
  assert.match(noHub.stdout, /^identity\s+ok\s+alice\/cli@a1 \(local identity; no hub configured\)\.$/m);
  assert.equal(noHub.stdout.trimEnd().split('\n').at(-1), 'Summary: 3 ok, 2 warn, 0 fail — healthy.');

  // --json with a healthy hub: exact shape { ok, checks: [{ name, state, detail, fix? }] }.
  const hub = await startHttp(hubHandler({ token: 'bt_test', space: 'cli team' }));
  try {
    const cfg = await writeConfig(config('cli-hub.json'), { hub: hub.url, token: 'bt_test', user: 'alice', machine: 'a1' });
    const res = await baton(['doctor', '--json', '--repo', validRepo], { BATON_CONFIG: cfg });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stderr, '');
    const parsed = JSON.parse(res.stdout) as { ok: boolean; checks: Array<Record<string, unknown>> };
    assert.deepEqual(Object.keys(parsed), ['ok', 'checks']);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.checks.map((c) => c.name), ['config', 'hub', 'pin', 'handoffs', 'identity']);
    for (const c of parsed.checks) {
      assert.deepEqual(Object.keys(c), ['name', 'state', 'detail']);
      assert.ok(['ok', 'warn', 'fail'].includes(c.state as string));
      assert.equal(typeof c.detail, 'string');
      assert.ok(!/\n/.test(c.detail as string));
    }
    assert.equal(parsed.checks[1]!.state, 'ok');
    assert.equal(parsed.checks[1]!.detail, `Reachable at ${hub.url} (baton-hub 0.1.0).`);
    assert.equal(parsed.checks[4]!.detail, `alice/cli@a1 in space "cli team" on ${hub.url} (write access).`);
  } finally {
    await hub.close();
  }

  // A corrupt handoff: --json keeps the shape, adds fix, and exits 1; text mode prints the fix too.
  const badJson = await baton(['doctor', '--json', '--repo', badRepo]);
  assert.equal(badJson.code, 1);
  assert.equal(badJson.stderr, '');
  const bad = JSON.parse(badJson.stdout) as { ok: boolean; checks: Array<{ name: string; state: string; detail: string; fix?: string }> };
  assert.deepEqual(Object.keys(bad), ['ok', 'checks']);
  assert.equal(bad.ok, false);
  const handoffs = bad.checks.find((c) => c.name === 'handoffs')!;
  assert.deepEqual(Object.keys(handoffs), ['name', 'state', 'detail', 'fix']);
  assert.equal(handoffs.state, 'fail');
  assert.match(handoffs.fix!, /\.git[\\/]baton[\\/]handoffs[\\/]lh_badbad_000000\.json/);

  const badText = await baton(['doctor', '--repo', badRepo]);
  assert.equal(badText.code, 1);
  assert.equal(badText.stderr, '');
  assert.match(badText.stdout, /^handoffs\s+fail\s+1 readable handoff in \.git\/baton\/handoffs; 1 unreadable file: lh_badbad_000000\.json \(invalid JSON\)\.$/m);
  assert.match(badText.stdout, /^ {17}fix: Remove or repair \.git[\\/]baton[\\/]handoffs[\\/]lh_badbad_000000\.json/m);
  assert.equal(badText.stdout.trimEnd().split('\n').at(-1), 'Summary: 2 ok, 2 warn, 1 fail — needs attention.');

  // Not a git repository: a warning, not a failure.
  const outside = await baton(['doctor', '--repo', notGit]);
  assert.equal(outside.code, 0, outside.stderr);
  assert.match(outside.stdout, /^handoffs\s+warn\s+Not inside a git repository /m);

  const help = await baton(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^  doctor\s+check this Baton setup/m);
  assert.match(help.stdout, /\[--repo DIR\] \[--json\]/);
});

test('CLI: an unreachable hub is a quick warning in text and --json, exit 0', async () => {
  const port = await closedPort();
  const cfg = await writeConfig(config('cli-closed.json'), { hub: `http://127.0.0.1:${port}`, token: 'bt_test' });
  const t0 = Date.now();
  const res = await baton(['doctor', '--json', '--repo', validRepo], { BATON_CONFIG: cfg });
  const elapsed = Date.now() - t0;
  // A hang guard, not a speed budget (round 46): this spawns the CLI, and startup on a loaded or slow Windows
  // runner can take over 10 s (the same ceiling other multi-spawn CLI tests use).
  assert.ok(elapsed < 30_000, `took ${elapsed} ms`);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');
  const parsed = JSON.parse(res.stdout) as { ok: boolean; checks: Array<{ name: string; state: string; detail: string; fix?: string }> };
  assert.equal(parsed.ok, true);
  const hub = parsed.checks.find((c) => c.name === 'hub')!;
  assert.equal(hub.state, 'warn');
  assert.equal(hub.detail, `Cannot reach the hub at http://127.0.0.1:${port} (connection refused).`);
  assert.match(hub.fix!, /baton up --local/);
  const identity = parsed.checks.find((c) => c.name === 'identity')!;
  assert.equal(identity.state, 'ok');
  assert.match(identity.detail, /hub not reachable to confirm/);

  const text = await baton(['doctor', '--repo', validRepo], { BATON_CONFIG: cfg });
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, new RegExp(`^hub\\s+warn\\s+Cannot reach the hub at http://127\\.0\\.0\\.1:${port} \\(connection refused\\)\\.$`, 'm'));
  assert.equal(text.stdout.trimEnd().split('\n').at(-1), 'Summary: 4 ok, 1 warn, 0 fail — healthy.');
});

test('doctor is read-only: no file is written or changed, git stays clean, the hub only sees GETs', async () => {
  const log: Logged[] = [];
  const hub = await startHttp(hubHandler({ token: 'bt_test', log }));
  try {
    const cfg = await writeConfig(config('ro.json'), { hub: hub.url, token: 'bt_test', user: 'alice', machine: 'a1' });
    const beforeConfig = await readFile(cfg, 'utf8');
    const beforeFiles = await readdir(handoffsDir(validRepo));
    const beforeContents = await Promise.all(beforeFiles.map((f) => readFile(path.join(handoffsDir(validRepo), f), 'utf8')));
    const beforeStatus = git(validRepo, 'status', '--porcelain');
    const beforeTop = await readdir(validRepo);

    const unit = await runDoctor({ repo: validRepo, configFile: cfg, env: env() });
    assert.equal(unit.ok, true);
    const text = await baton(['doctor', '--repo', validRepo], { BATON_CONFIG: cfg });
    assert.equal(text.code, 0, text.stderr);
    const json = await baton(['doctor', '--json', '--repo', validRepo], { BATON_CONFIG: cfg });
    assert.equal(json.code, 0, json.stderr);

    assert.equal(await readFile(cfg, 'utf8'), beforeConfig);
    assert.deepEqual(await readdir(handoffsDir(validRepo)), beforeFiles);
    assert.deepEqual(await Promise.all(beforeFiles.map((f) => readFile(path.join(handoffsDir(validRepo), f), 'utf8'))), beforeContents);
    assert.equal(git(validRepo, 'status', '--porcelain'), beforeStatus);
    assert.deepEqual(await readdir(validRepo), beforeTop);
    assert.equal(await readFile(path.join(handoffsDir(validRepo), `${validHandoff}.json`), 'utf8'), beforeContents.find((_, i) => beforeFiles[i] === `${validHandoff}.json`));
    const sessions = await readdir(path.join(validRepo, '.git', 'baton')).catch(() => []);
    assert.deepEqual(sessions.sort(), ['handoffs'], 'no sessions, review or other files appear under .git/baton');
    assert.ok(log.length >= 3);
    assert.ok(log.every((r) => r.method === 'GET'), JSON.stringify(log));
  } finally {
    await hub.close();
  }
});
