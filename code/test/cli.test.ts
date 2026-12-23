import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { programArgs } from './entry.js';

/** Drives the real CLI as two people on two machines, each with their own config file. */

const cli = programArgs('cli');

let dir = '';
let hub: RunningHub;
let invite = '';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the CLI with `config`; `extra` adds environment variables, and an undefined value removes one. */
function baton(config: string, args: string[], extra: Record<string, string | undefined> = {}): Promise<Result> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  }
  env.BATON_CONFIG = path.join(dir, config);
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return new Promise((resolve) => {
    execFile(process.execPath, [...cli, ...args], { env }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, stdout, stderr });
    });
  });
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-cli-test-'));
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
});

after(async () => {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
});

test('init creates a space and saves a private config', async () => {
  const res = await baton('alice.json', ['init', 'cli space', '--hub', hub.url, '--user', 'alice', '--agent', 'cli', '--machine', 'a1']);
  assert.equal(res.code, 0, res.stderr);
  const line = res.stdout.split('\n').find((l) => l.includes('#t=bt_'));
  assert.ok(line, res.stdout);
  invite = line.slice(line.indexOf('http')).trim();
  // The test hub is on loopback, so init warns that the link works on this machine only.
  assert.ok(res.stdout.includes('only works on this machine'), res.stdout);
  assert.ok(res.stdout.includes('Connect your agent on this machine:  baton mcp-config --client claude-code --write'), res.stdout);
  const mode = (await stat(path.join(dir, 'alice.json'))).mode & 0o777;
  if (process.platform !== 'win32') assert.equal(mode, 0o600); // Windows has no POSIX modes (files read 0o666)
  const who = await baton('alice.json', ['whoami']);
  assert.equal(who.code, 0, who.stderr);
  assert.ok(who.stdout.includes('You are alice/cli@a1'), who.stdout);
});

test('join, push, inbox, pull and ack across two configs', async () => {
  const joined = await baton('bob.json', ['join', invite, '--user', 'bob', '--agent', 'codex', '--machine', 'b1']);
  assert.equal(joined.code, 0, joined.stderr);
  assert.ok(joined.stdout.includes('Joined space "cli space"'), joined.stdout);
  assert.ok(joined.stdout.includes('as bob/codex@b1'), joined.stdout);

  const src = path.join(dir, 'notes.md');
  await writeFile(src, '# Notes\n\nship it\n');
  const pushed = await baton('alice.json', ['push', src, '--name', 'docs/notes.md', '--to', 'bob', '-m', 'read this', '-t', 'doc']);
  assert.equal(pushed.code, 0, pushed.stderr);
  assert.ok(pushed.stdout.startsWith('Published: docs/notes.md v1'), pushed.stdout);

  // Reads that do not depend on each other run together.
  const dest = path.join(dir, 'bob', 'notes.md');
  const [inbox, printed, saved, listed] = await Promise.all([
    baton('bob.json', ['inbox']),
    baton('bob.json', ['pull', 'docs/notes.md']),
    baton('bob.json', ['pull', 'docs/notes.md', '-o', dest]),
    baton('bob.json', ['ls', 'notes', '--json']),
  ]);
  assert.ok(inbox.stdout.includes('docs/notes.md v1'), inbox.stdout);
  assert.ok(inbox.stdout.includes('by alice/cli@a1'), inbox.stdout);

  assert.equal(printed.stdout, '# Notes\n\nship it\n');

  assert.equal(saved.code, 0, saved.stderr);
  assert.equal(await readFile(dest, 'utf8'), '# Notes\n\nship it\n');
  const clobber = await baton('bob.json', ['pull', 'docs/notes.md', '-o', dest]);
  assert.equal(clobber.code, 1);
  assert.ok(clobber.stderr.includes('already exists'), clobber.stderr);

  const id = JSON.parse(listed.stdout).artifacts[0].id as string;
  const acked = await baton('bob.json', ['ack', id, 'got', 'it']);
  assert.equal(acked.code, 0, acked.stderr);
  const [after, emptied] = await Promise.all([baton('alice.json', ['ls']), baton('bob.json', ['inbox'])]);
  assert.ok(after.stdout.includes('picked up by 1'), after.stdout);
  assert.ok(emptied.stdout.includes('Inbox is empty for bob/codex@b1'));
});

test('join says what is already waiting and the command that picks each up', async () => {
  // Alice sends before Carol has joined: the usual order (hand off, then send the line).
  const note = path.join(dir, 'review.md');
  await writeFile(note, '# Review\n\nplease\n');
  const plain = await baton('alice.json', ['push', note, '--name', 'docs/review.md', '--to', 'carol', '-m', 'have a look']);
  assert.equal(plain.code, 0, plain.stderr);
  const code = await baton('alice.json', ['push', note, '--name', 'handoff/feat/x', '--to', 'carol', '-m', 'continue feat/x', '-t', 'handoff']);
  assert.equal(code.code, 0, code.stderr);
  // Addressed to Carol's Codex, as `baton handoff --from-session --to-user carol` does: Carol
  // joins by CLI (carol/cli), and it is still hers.
  const forCodex = await baton('alice.json', ['push', note, '--name', 'handoff/feat/y', '--to', 'carol/codex', '-m', 'for your Codex', '-t', 'handoff']);
  assert.equal(forCodex.code, 0, forCodex.stderr);
  // Not Carol's: someone else's agent, and one Carol picked up already is not listed either.
  const other = await baton('alice.json', ['push', note, '--name', 'handoff/feat/z', '--to', 'carolyn/codex', '-t', 'handoff']);
  assert.equal(other.code, 0, other.stderr);

  const joined = await baton('carol.json', ['join', invite, '--user', 'carol', '--machine', 'c1']);
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /Waiting for you: 3 handoffs/);
  assert.match(joined.stdout, /handoff\/feat\/y v1 from alice\/cli@a1 to carol\/codex: "for your Codex"/);
  assert.match(joined.stdout, /or ask your codex to resume handoff\/feat\/y/);
  assert.equal(joined.stdout.includes('handoff/feat/z'), false, joined.stdout);
  assert.match(joined.stdout, /handoff\/feat\/x v1 from alice\/cli@a1 to carol: "continue feat\/x"/);
  assert.match(joined.stdout, /run {2}baton resume handoff\/feat\/x/);
  assert.match(joined.stdout, /baton pull docs\/review\.md {4}then {2}baton ack art_/);
  assert.match(joined.stdout, /Connect your agent to this space: {2}baton mcp-config --client claude-code --write {3}\(or claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh\)/);
  // The same, for scripts.
  const json = JSON.parse((await baton('carol2.json', ['join', invite, '--user', 'carol', '--json'])).stdout);
  assert.equal(json.inbox.total, 3);
  assert.deepEqual(json.inbox.artifacts.map((a: { name: string }) => a.name).sort(), ['docs/review.md', 'handoff/feat/x', 'handoff/feat/y']);

  // `baton inbox` for the person lists the one for their Codex too, apart from their own.
  const inbox = await baton('carol.json', ['inbox']);
  assert.equal(inbox.code, 0, inbox.stderr);
  const [own, alsoPart] = inbox.stdout.split('Also for your other agents');
  assert.ok(own.includes('docs/review.md v1') && own.includes('handoff/feat/x v1') && !own.includes('handoff/feat/y'), inbox.stdout);
  assert.ok(alsoPart?.startsWith(' (1;') && alsoPart.includes('handoff/feat/y v1') && !alsoPart.includes('handoff/feat/z'), inbox.stdout);
  const inboxJson = JSON.parse((await baton('carol.json', ['inbox', '--json'])).stdout);
  assert.deepEqual(inboxJson.also_for_your_agents.map((a: { name: string }) => a.name), ['handoff/feat/y']);

  // Nothing waiting: say how to wait for the first one.
  const dave = await baton('dave.json', ['join', invite, '--user', 'dave']);
  assert.equal(dave.code, 0, dave.stderr);
  assert.match(dave.stdout, /Nothing is waiting for you yet\. `baton inbox --wait 30`/);
});

test('baton up --for alice,bob prints one line per person, each naming that person', { timeout: 120_000 }, async () => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  env.BATON_CONFIG = path.join(dir, 'team-owner.json');
  const child = spawn(
    process.execPath,
    [...cli, 'up', 'team', '--host', '127.0.0.1', '--public-host', '127.0.0.1', '--port', '0', '--mcp-port', '0', '--data', path.join(dir, 'team-hub'), '--for', 'frank, gina,frank'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  try {
    let out = '';
    let err = '';
    child.stderr?.on('data', (d) => (err += d));
    const printed = await new Promise<string>((resolve, reject) => {
      child.stdout!.on('data', (d) => {
        out += d;
        if (out.includes('Ctrl-C stops the hub')) resolve(out);
      });
      child.once('exit', (c) => reject(new Error(`baton up exited with ${c}: ${err}`)));
    });
    assert.match(printed, /Give each person their own lines/);
    const lines = printed.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('baton join '));
    // One line per name, duplicates dropped.
    assert.deepEqual(lines.map((l) => /--user (\S+)/.exec(l)?.[1]), ['frank', 'gina']);
    assert.equal(printed.match(/claude mcp add --transport http/g)?.length, 2);
    assert.match(printed, /X-Baton-User: frank"/);
    assert.match(printed, /X-Baton-User: gina" --header "X-Baton-Agent: claude-code"/);
    // Each runs their own line as printed and is who the line says.
    for (const [who, line] of [['frank', lines[0]!], ['gina', lines[1]!]] as const) {
      const joined = await baton(`${who}.json`, line.split(' ').slice(1));
      assert.equal(joined.code, 0, joined.stderr);
      assert.match(joined.stdout, new RegExp(` as ${who}/`));
    }
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGINT');
    await exited;
  }
});

test('baton up --local: this machine only, a saved space, and the two commands that hand a session over', { timeout: 120_000 }, async () => {
  const conflict = await baton('local-conflict.json', ['up', '--local', '--host', '0.0.0.0']);
  assert.equal(conflict.code, 1);
  assert.match(conflict.stderr, /--local keeps the hub on this machine/);

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  env.BATON_CONFIG = path.join(dir, 'local-owner.json');
  const child = spawn(process.execPath, [...cli, 'up', '--local', '--port', '0', '--mcp-port', '0', '--data', path.join(dir, 'local-hub')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    let err = '';
    child.stderr?.on('data', (d) => (err += d));
    const printed = await new Promise<string>((resolve, reject) => {
      child.stdout!.on('data', (d) => {
        out += d;
        if (out.includes('Leave this running')) resolve(out);
      });
      child.once('exit', (c) => reject(new Error(`baton up --local exited with ${c}: ${err}`)));
    });
    assert.match(printed, /Baton is up on this machine only: space "my space" \(\w+\), created now, hub http:\/\/127\.0\.0\.1:\d+\./);
    assert.match(printed, /nothing listens beyond 127\.0\.0\.1/);
    // Steps that paste as printed: from a checkout, `node <absolute path to cli.js>`.
    const self = /1\. in the folder Claude Code worked in:\s+(.+) handoff --from-session/.exec(printed)?.[1];
    assert.ok(self && (self === 'baton' || /^node \S*cli\.(js|ts)$/.test(self)), printed);
    assert.match(printed, /2\. Codex, in that same folder:\s+.+ resume <the name step 1 prints>/);
    assert.ok(!/claude mcp add --transport http|baton join/.test(printed), 'no links for other machines');
    // The space is saved as this machine's default: the next command just works.
    const who = await baton('local-owner.json', ['whoami']);
    assert.equal(who.code, 0, who.stderr);
    assert.match(who.stdout, /Space "my space" .* access: write/);
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGINT');
    await exited;
  }
});

test('share, history and rm', async () => {
  const src = path.join(dir, 'notes.md');
  await writeFile(src, '# Notes\n\nshipped\n');
  const v2 = await baton('alice.json', ['push', src, '--name', 'docs/notes.md', '--json']);
  const art = JSON.parse(v2.stdout).artifact;
  assert.equal(art.version, 2);

  const history = await baton('alice.json', ['history', 'docs/notes.md']);
  assert.equal(history.stdout.trim().split('\n').length, 2);

  const shared = await baton('alice.json', ['share', art.id, '--json']);
  const url = JSON.parse(shared.stdout).url as string;
  const share = url.slice(url.lastIndexOf('/') + 1);
  assert.equal((await fetch(`${hub.url}/v1/shared/${share}`)).status, 200);
  assert.equal((await baton('alice.json', ['share', art.id, '--revoke'])).code, 0);
  assert.equal((await fetch(`${hub.url}/v1/shared/${share}`)).status, 404);

  const removed = await baton('alice.json', ['rm', art.id]);
  assert.ok(removed.stdout.includes('Deleted docs/notes.md v2'), removed.stdout);
  const old = await baton('alice.json', ['pull', 'docs/notes.md', '--version', '1']);
  assert.ok(old.stdout.includes('ship it'));
});

test('helpful errors and config snippet', async () => {
  // Ten independent runs that write nothing: start them together (each is a Node start-up).
  const [noToken, unknown, badInvite, help, snippet, codex, vscode, badClient, remote, badFormat] = await Promise.all([
    // A command that needs a space (with no hub, `ls` and `pull` read the repository's handoffs: local-send.test.ts).
    baton('empty.json', ['whoami']),
    baton('alice.json', ['frobnicate']),
    baton('empty.json', ['join', 'not-a-link']),
    baton('empty.json', ['--help']),
    baton('alice.json', ['mcp-config', '--agent', 'cursor']),
    baton('alice.json', ['mcp-config', '--client', 'codex']),
    baton('alice.json', ['mcp-config', '--client', 'vscode']),
    baton('alice.json', ['mcp-config', '--client', 'emacs']),
    baton('alice.json', ['mcp-config', '--remote', 'https://baton.example/mcp', '--agent', 'claude-web']),
    // DeepSeek Harness has no brief format (its --client is for mcp-config): resume --format must not offer it.
    baton('alice.json', ['resume', '--format', 'dsh']),
  ]);
  assert.equal(noToken.code, 1);
  assert.ok(noToken.stderr.includes('baton join'), noToken.stderr);

  assert.equal(unknown.code, 1);
  assert.ok(unknown.stderr.includes('Unknown command'), unknown.stderr);

  assert.equal(badInvite.code, 1);

  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes('Usage: baton <command>'));
  const formatLine = help.stdout.split('\n').find((l) => l.includes('[--format ')) ?? '';
  assert.ok(formatLine.includes('janus') && formatLine.includes('reasonix') && formatLine.includes('qoder') && formatLine.includes('qodercn') && formatLine.includes('droid') && formatLine.includes('devin') && !formatLine.includes('dsh'), formatLine);
  assert.equal(badFormat.code, 1);
  assert.match(badFormat.stderr, /--format must be .*janus, reasonix, qoder, qodercn, droid or devin\./);
  assert.ok(!badFormat.stderr.includes('dsh'), badFormat.stderr);

  const parsed = JSON.parse(snippet.stdout);
  assert.equal(parsed.mcpServers.baton.command, 'node');
  assert.deepEqual(parsed.mcpServers.baton.args.slice(1), ['--agent', 'cursor']);
  assert.ok(!snippet.stdout.includes('bt_'), 'snippet must not contain the token');

  assert.ok(codex.stdout.startsWith('[mcp_servers.baton]\ncommand = "node"\nargs = ["'), codex.stdout);
  assert.ok(codex.stdout.includes('"--agent","codex"]'), codex.stdout);
  assert.ok(codex.stderr.includes('config.toml'), codex.stderr);

  const servers = JSON.parse(vscode.stdout).servers;
  assert.equal(servers.baton.type, 'stdio');
  assert.deepEqual(servers.baton.args.slice(1), ['--agent', 'vscode']);

  assert.equal(badClient.code, 1);
  assert.ok(badClient.stderr.includes('Unknown --client'), badClient.stderr);

  const http = JSON.parse(remote.stdout).mcpServers.baton;
  assert.equal(http.type, 'http');
  assert.equal(http.url, 'https://baton.example/mcp');
  assert.equal(http.headers['X-Baton-User'], 'alice');
  assert.equal(http.headers['X-Baton-Agent'], 'claude-web');
  assert.equal(http.headers.Authorization, 'Bearer ${BATON_TOKEN}');
  assert.ok(!remote.stdout.includes('bt_'), 'remote snippet must not contain the token');
});

test('watch follows the space and prints arrivals until stopped', { timeout: 120_000 }, async () => {
  const { spawn } = await import('node:child_process');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  env.BATON_CONFIG = path.join(dir, 'alice.json');
  const child = spawn(process.execPath, [...cli, 'watch'], { env });
  let out = '';
  child.stdout.on('data', (d: Buffer) => {
    out += d.toString();
  });
  let err = '';
  child.stderr.on('data', (d: Buffer) => {
    err += d.toString();
  });
  let exited = false;
  child.on('exit', () => (exited = true));
  // A failed wait ends with the child, so the asserts below report it, the finally runs,
  // and no watcher outlives the test (a test that times out never reaches its finally).
  // A hang guard like the test's own (120 s), and shorter, so the asserts get to report.
  const stop = setTimeout(() => child.kill('SIGTERM'), 100_000);
  // Resolve once `check()` holds after some output, or the child has gone. No polling and
  // no deadline of its own: the test's timeout bounds the wait, and the asserts explain.
  const when = (stream: NodeJS.ReadableStream, check: () => boolean): Promise<void> =>
    new Promise((resolve) => {
      const on = (): void => {
        if (!check() && !exited) return;
        stream.off('data', on);
        child.off('exit', on);
        resolve();
      };
      stream.on('data', on);
      child.on('exit', on);
      on();
    });
  try {
    // Wait for the banner and for the hub to hold the stream, then publish from another identity.
    const streams = hub.store.listenerCount('event');
    await when(child.stderr, () => err.includes('Watching'));
    assert.ok(err.includes('Watching "cli space"'), err);
    while (!exited && hub.store.listenerCount('event') === streams) await new Promise((r) => setImmediate(r));
    const src = path.join(dir, 'live.md');
    await writeFile(src, '# live\n');
    await baton('bob.json', ['push', src, '--name', 'live/watched.md', '-m', 'hello watcher']);
    await when(child.stdout, () => out.includes('live/watched.md'));
    assert.ok(out.includes('live/watched.md'), `watch printed: ${out}`);
    assert.ok(out.includes('hello watcher'), out);
  } finally {
    clearTimeout(stop);
    child.kill('SIGTERM');
  }
});

test('handoff needs a note, and resume refuses an artifact without code state', async () => {
  const bare = await baton('alice.json', ['handoff']);
  assert.equal(bare.code, 1);
  assert.ok(bare.stderr.includes('Write what the next agent should know'), bare.stderr);
  const plain = await baton('bob.json', ['resume', 'docs/notes.md', '--version', '1']);
  assert.equal(plain.code, 1);
  assert.ok(plain.stderr.includes('carries no code state'), plain.stderr);
});

test('resume on a machine with no git identity commits as the Baton identity and says so', async () => {
  // The sender has a git identity; the receiver (a fresh container, a CI runner) has none.
  const sender = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Alice', GIT_AUTHOR_EMAIL: 'alice@example.invalid', GIT_COMMITTER_NAME: 'Alice', GIT_COMMITTER_EMAIL: 'alice@example.invalid' };
  const g = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...sender }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const origin = path.join(dir, 'anon-origin.git');
  g(dir, 'init', '--quiet', '--bare', '-b', 'main', origin);
  const a = path.join(dir, 'anon-a');
  g(dir, 'clone', '--quiet', origin, a);
  await writeFile(path.join(a, 'app.js'), 'run(1);\n');
  g(a, 'add', '-A');
  g(a, 'commit', '--quiet', '-m', 'base');
  g(a, 'push', '--quiet', '-u', 'origin', 'main');
  await writeFile(path.join(a, 'app.js'), 'run(2);\n');
  g(a, 'commit', '--quiet', '-am', 'unpushed step');
  await writeFile(path.join(a, 'todo.md'), '- finish\n');
  const handed = await baton('alice.json', ['handoff', '--repo', a, '--name', 'handoff/anon', '-m', 'Finish todo.md.', '--to', 'bob'], sender);
  assert.equal(handed.code, 0, handed.stderr);

  // Bob joining from a second machine is told which repository and branch to clone before resuming.
  const second = await baton('bob-laptop.json', ['join', invite, '--user', 'bob', '--machine', 'b2']);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /handoff\/anon v1 from alice\/cli@a1 to bob: "Finish todo\.md\."/);
  assert.match(second.stdout, /carries code: branch main, 1 unpushed commit, 1 changed file, from \S*anon-origin\.git/);
  assert.match(second.stdout, /no clone yet: {2}git clone \S*anon-origin\.git/);
  assert.match(second.stdout, /run {2}baton resume handoff\/anon/);

  const b = path.join(dir, 'anon-b');
  g(dir, 'clone', '--quiet', origin, b);
  const global = path.join(dir, 'no-identity.gitconfig');
  await writeFile(global, '[user]\n\tuseConfigOnly = true\n');
  const anon = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: global, GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined };
  // Before 2026-12-17: exit 1, "The commits did not apply: ... Committer identity unknown".
  const resumed = await baton('bob.json', ['resume', 'handoff/anon', '--repo', b], anon);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.ok(resumed.stdout.includes("matches the sender's byte for byte"), resumed.stdout);
  assert.ok(resumed.stdout.includes('warning: This machine has no git identity'), resumed.stdout);
  assert.ok(resumed.stdout.includes('bob/codex@b1 via Baton <bob@baton.invalid>'), resumed.stdout);
  assert.equal(g(b, 'log', '-1', '--format=%s|%an|%cn <%ce>'), 'unpushed step|Alice|bob/codex@b1 via Baton <bob@baton.invalid>');
  assert.equal(await readFile(path.join(b, 'todo.md'), 'utf8'), '- finish\n');
});
