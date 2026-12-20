#!/usr/bin/env node
// Baton across a real network boundary: a hub and two people's machines in separate
// containers on a user-defined Docker bridge network, installed from the packed tarballs.
//
//   node infra/two-machine/run.mjs [--json] [--keep]      (needs `npm run build` and Docker)
//
// Containers (one image, built from infra/two-machine/Dockerfile with the three packed
// packages installed offline):
//   team-hub     `baton up team --tls --for alice,bob`, exactly as a person would type it
//   alice-laptop Alice: her own clone, git identity, home, and a Claude Code session file
//   bob-desktop  Bob: his own clone, git identity and home; his agent is `baton-mcp --agent
//                codex` over stdio, driven by this script in place of Codex itself
//   git-host     `git daemon`, the shared origin both clone from
//   home-hub     `baton up home --for bob` without --tls: the zero-install agent path
//   cafe-router  on the hub's network and a third one; NATs (MASQUERADE) and adds netem delay/loss
//   carol-cafe   Carol on that third network, routed through the router, her link 80 ms ± 20 ms, 1 % loss
//   stranger     the same image on a second bridge network, with the same join line
// Each container has its own filesystem and network namespace; all traffic between them
// crosses a Linux bridge (veth pairs, the bridge, iptables), not loopback, and not the host
// network. They share one kernel (the Docker VM's): this is not two physical machines, and
// NAT, Wi-Fi, packet loss and clock skew are not exercised.
//
// The journey (each step timed):
//   1. the hub prints its join line; the certificate the hub serves on the wire (openssl,
//      from Bob's machine) has the fingerprint the line pins;
//   2. Alice joins with her line, makes an unpushed commit, staged,
//      unstaged and untracked changes (a binary and an `.env` too), and runs
//      `baton handoff --from-session -y --to-user bob`: code state plus a brief from her
//      Claude Code session, addressed to bob/codex;
//   3. negative: on Bob's machine the line with one fingerprint digit changed is refused
//      (pin_mismatch, nothing saved), the line without --pin is refused, plain HTTP gets
//      nothing;
//   4. Bob joins with the printed line, unchanged; it tells him what is waiting and the
//      command that picks it up;
//   5. Bob's Codex (`baton-mcp --agent codex` over stdio, on Bob's machine) sees the handoff
//      in baton_inbox and runs baton_resume in Bob's clone: commits and changes rebuilt,
//      Baton's tree check passes, the brief arrives as an AGENTS.md block, and an
//      independent digest of every file (computed by sha256sum in each container) is equal
//      on both machines; the `.env` and the session's secrets did not travel;
//   6. Alice sees the pickup: bob / codex @ bob-desktop;
//   7. the other way: Bob hands his follow-up back with a brief from his Codex session
//      (`baton handoff --from-session --to-user alice`: to alice/claude-code); Alice's
//      `baton inbox` lists it under her other agents, she resumes it in a fresh clone with
//      `baton resume`, gets a CLAUDE.md block, trees equal, Bob sees the pickup;
//   8. zero install: on a second hub without --tls, Bob's agent uses only the printed
//      `claude mcp add --transport http` URL and headers (the MCP client package, no Baton)
//      to publish; the hub's machine sees it from bob;
//   9. Carol behind NAT on a lossy link: joins pinned, waits on her inbox (long-poll she opened),
//      Alice hands off while she waits, it wakes, she resumes byte for byte, Alice sees the
//      pickup, and the router's NAT counters show the traffic went through it;
//  10. negative: the stranger on the other network cannot resolve or reach the hub, and the
//      join line times out there; connected to the hub's network (the control), the same
//      line works.
//
// Exit code 0 when every check passed. `--json` prints the result object; `--keep` leaves
// the containers, networks and image for inspection (`docker ps -a --filter name=<prefix>`).
// Everything is removed otherwise, also after a failure.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packWorkspaces, vendorThirdParty } from '../pack-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');

/** Run docker with arguments; never throws. */
function docker(args, { input, timeout = 120_000 } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = execFile('docker', args, { timeout, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '', ms: performance.now() - started, error: err && !err.code ? String(err.message) : undefined });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

/**
 * Docker is installed and its daemon answers. `docker version` exits 1 when the daemon does
 * not answer; `docker info --format` exits 0 with an empty answer, so it cannot be used.
 */
export async function dockerAvailable() {
  const r = await docker(['version', '--format', '{{.Server.Version}}'], { timeout: 20_000 });
  const version = r.stdout.trim();
  return r.code === 0 && version ? { ok: true, version } : { ok: false, reason: (r.stderr || r.error || 'docker version gave no server version').trim().split('\n')[0] };
}

/** A synthetic Claude Code session in `cwd` (same entry shapes as code/test/session-fixtures.ts). */
function claudeSession(cwd, id) {
  let t = Date.parse('2026-12-20T01:00:00.000Z');
  const base = (type, extra) => ({ type, sessionId: id, cwd, gitBranch: 'feat/port', isSidechain: false, uuid: `u${t}`, timestamp: new Date((t += 1000)).toISOString(), ...extra });
  const user = (content, extra = {}) => base('user', { message: { role: 'user', content }, ...extra });
  const assistant = (content) => base('assistant', { message: { role: 'assistant', content } });
  const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const result = (id, isError, toolUseResult, text = 'TOOL-OUTPUT-STAYS-HOME') => user([{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }], { toolUseResult });
  return (
    [
      user([{ type: 'text', text: 'Read the port from the environment and add a test for it.' }]),
      assistant([
        { type: 'thinking', thinking: 'REASONING-STAYS-HOME', signature: 'x' },
        use('t1', 'TodoWrite', {
          todos: [
            { content: 'Read PORT from the environment', status: 'completed', activeForm: 'Reading PORT' },
            { content: 'Add a test for PORT', status: 'in_progress', activeForm: 'Adding the test' },
            { content: 'Document PORT in the README', status: 'pending', activeForm: 'Documenting' },
          ],
        }),
      ]),
      result('t1', false, { oldTodos: [], newTodos: [] }),
      assistant([use('t2', 'Edit', { file_path: `${cwd}/server.js`, old_string: 'listen(80)', new_string: 'listen(port)' })]),
      result('t2', false, { filePath: `${cwd}/server.js`, oldString: 'a', newString: 'b', structuredPatch: [] }),
      assistant([use('t3', 'Bash', { command: 'export API_TOKEN=abc123secretvalue && npm test', description: 'run tests' })]),
      result('t3', true, 'Error: Exit code 1\nTOOL-OUTPUT-STAYS-HOME'),
      assistant([{ type: 'text', text: 'The PORT test fails when PORT is unset. Should it fall back to 8080 or refuse to start?' }]),
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n'
  );
}

/** A synthetic Codex CLI rollout in `cwd` (same entry shapes as code/test/session-fixtures.ts). */
function codexRollout(cwd, id) {
  let t = Date.parse('2026-12-20T02:00:00.000Z');
  const at = () => new Date((t += 1000)).toISOString();
  const item = (payload) => ({ timestamp: at(), type: 'response_item', payload });
  const event = (payload) => ({ timestamp: at(), type: 'event_msg', payload });
  const call = (call_id, name, args) => item({ type: 'function_call', name, arguments: JSON.stringify(args), call_id });
  const out = (call_id, output) => item({ type: 'function_call_output', call_id, output });
  const question = 'Test added. Should the fallback port be documented in the README?';
  return (
    [
      { timestamp: at(), type: 'session_meta', payload: { id, timestamp: at(), cwd, originator: 'codex_cli_rs', cli_version: '0.0.0', instructions: null } },
      item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Write the PORT fallback test from the handoff.' }] }),
      event({ type: 'user_message', message: 'Write the PORT fallback test from the handoff.', images: [] }),
      item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'REASONING-STAYS-HOME' }], encrypted_content: 'REASONING-STAYS-HOME' }),
      call('c1', 'update_plan', {
        plan: [
          { step: 'Write the PORT fallback test', status: 'completed' },
          { step: 'Run the suite on CI', status: 'pending' },
        ],
      }),
      out('c1', 'Plan updated'),
      call('c2', 'shell', { command: ['bash', '-lc', 'git push https://ghp_STAYSHOMESTAYSHOMESTAYSHOME12@example.com/app.git'], workdir: cwd }),
      out('c2', JSON.stringify({ output: 'TOOL-OUTPUT-STAYS-HOME', metadata: { exit_code: 128, duration_seconds: 0.4 } })),
      item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: question }] }),
      event({ type: 'agent_message', message: question }),
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n'
  );
}

/** Run a command on the host; never throws. */
function hostRun(cmd, args, { cwd, env } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? String(err?.message ?? ''), ms: performance.now() - started });
    });
  });
}

/** The host's LAN IPv4 address, preferring en*, eth* and wl* interfaces (as `baton up` does). */
function hostLanAddress() {
  const found = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.internal || info.family !== 'IPv4' || info.address.startsWith('169.254.')) continue;
      const rank = /^(en|eth|wl)/i.test(name) ? 0 : /^(utun|tun|tap|docker|br-|veth|vmnet|vboxnet|virbr|bridge|awdl|llw|gif|stf|anpi|ap\d|zt|tailscale|wg)/i.test(name) ? 2 : 1;
      found.push({ address: info.address, rank });
    }
  }
  found.sort((a, b) => a.rank - b.rank);
  return found[0]?.address;
}

function canConnect(host, port) {
  return new Promise((resolve) => {
    const sock = createConnection({ host, port });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

function freePort(host) {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * One SHA-256 over every file a checkout has (tracked and untracked, .gitignore respected, `.env`
 * left out): each name, whether it is executable, and its bytes. The same code runs on the host
 * and in a container, so the two sides are compared by something that is not Baton.
 */
const DIGEST_JS = [
  "import { execFileSync } from 'node:child_process';",
  "import { createHash } from 'node:crypto';",
  "import { readFileSync, statSync } from 'node:fs';",
  'const dir = process.env.DIGEST_DIR;',
  "const files = execFileSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard'], { cwd: dir }).toString().split('\\0').filter((f) => f && f !== '.env').sort();",
  "const h = createHash('sha256');",
  "for (const f of files) { const p = dir + '/' + f; h.update(f + '\\0' + (statSync(p).mode & 0o111 ? 'x' : '-') + '\\0'); h.update(readFileSync(p)); h.update('\\0'); }",
  "console.log(h.digest('hex'));",
].join('\n');

async function hostDigest(dir, env) {
  const r = await hostRun(process.execPath, ['--input-type=module', '-e', DIGEST_JS], { env: { ...env, DIGEST_DIR: dir } });
  return r.code === 0 ? r.stdout.trim() : '';
}

async function containerDigest(container, dir) {
  const r = await docker(['exec', '-e', `DIGEST_DIR=${dir}`, container, 'node', '--input-type=module', '-e', DIGEST_JS]);
  return r.code === 0 ? r.stdout.trim() : '';
}

/** Speak newline-delimited JSON-RPC to `baton-mcp` running inside a container. */
function mcpInContainer(container, args) {
  const child = spawn('docker', ['exec', '-i', container, 'baton-mcp', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  let errText = '';
  const waiting = new Map();
  child.stderr.on('data', (d) => (errText += d));
  child.stdout.on('data', (d) => {
    buffer += d;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    }
  });
  let id = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => reject(new Error(`baton-mcp in ${container} did not answer ${method}: ${errText}`)), 60_000);
      waiting.set(n, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  const text = (result) => (result.content ?? []).map((c) => c.text ?? '').join('\n');
  return {
    async init(name) {
      const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '0' } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return init;
    },
    async call(name, args) {
      const r = await request('tools/call', { name, arguments: args });
      return { isError: r.isError === true, text: text(r), structured: r.structuredContent };
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

/** Change the last hex digit of a pin, so it names a different certificate. */
function wrongPin(pin) {
  const last = pin.at(-1);
  return pin.slice(0, -1) + (last.toUpperCase() === 'A' ? 'B' : 'A');
}

/**
 * Run the whole journey. Returns { ok, skipped?, checks: [{ name, ok, detail }], timings: { step: ms },
 * evidence: {...} }. Never throws for a failed check; throws only for a bug in this script.
 */
export async function runTwoMachine({ keep = false, log = () => {} } = {}) {
  const checks = [];
  const timings = {};
  const evidence = {};
  const check = (name, ok, detail = '') => {
    checks.push({ name, ok: Boolean(ok), detail });
    log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `: ${detail}` : ''}`);
    return Boolean(ok);
  };
  const timed = async (step, fn) => {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      timings[step] = Math.round(performance.now() - t0);
    }
  };

  const avail = await dockerAvailable();
  if (!avail.ok) return { ok: false, skipped: `Docker is not available: ${avail.reason}`, checks, timings, evidence };
  evidence.docker = avail.version;
  for (const f of ['code/dist/cli.js', 'code/dist/ui/mcp-app.html', 'backend/dist/ui/index.html']) {
    if (!existsSync(path.join(root, f))) return { ok: false, skipped: `${f} is missing: run \`npm run build\` first`, checks, timings, evidence };
  }

  const prefix = `baton2m-${process.pid}-${Date.now().toString(36)}`;
  const image = `${prefix}:local`;
  const net = `${prefix}-lan`;
  const otherNet = `${prefix}-elsewhere`;
  const c = {
    hub: `${prefix}-hub`,
    plain: `${prefix}-plain`,
    alice: `${prefix}-alice`,
    bob: `${prefix}-bob`,
    git: `${prefix}-git`,
    router: `${prefix}-router`,
    carol: `${prefix}-carol`,
    linuxBob: `${prefix}-linuxbob`,
    stranger: `${prefix}-stranger`,
  };
  /** Processes this run starts on the host itself (the macOS / Linux side of the host phase). */
  const hostProcs = [];
  const cafeNet = `${prefix}-cafe`;
  const ctx = await mkdtemp(path.join(os.tmpdir(), 'baton-two-machine-'));
  const t0 = performance.now();

  /** Run a command in a container; `sh` runs a shell script there. */
  const ex = (container, argv, opts = {}) => docker(['exec', ...(opts.input !== undefined ? ['-i'] : []), ...(opts.cwd ? ['-w', opts.cwd] : []), ...(opts.env ?? []).flatMap((e) => ['-e', e]), container, ...argv], opts);
  const sh = (container, script, opts = {}) => ex(container, ['sh', '-c', script], opts);
  const must = async (what, p) => {
    const r = await p;
    if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().slice(0, 2000)}`);
    return r.stdout;
  };
  const digest = (container, dir) =>
    sh(container, `cd ${dir} && git ls-files -z -c -o --exclude-standard | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1`).then((r) => r.stdout.trim());

  try {
    // ---------------------------------------------------------------- image
    await timed('pack', async () => {
      const pkgs = path.join(ctx, 'pkgs');
      await mkdir(pkgs, { recursive: true });
      const ours = packWorkspaces(root, pkgs);
      const vendored = await vendorThirdParty(root, path.join(pkgs, 'vendor'));
      evidence.tarballs = ours.map((f) => path.basename(f));
      evidence.vendored = vendored.length;
      await copyFile(path.join(here, 'Dockerfile'), path.join(ctx, 'Dockerfile'));
    });
    await timed('image', () => must('docker build', docker(['build', '--quiet', '-t', image, ctx], { timeout: 600_000 })));

    // ---------------------------------------------------------------- network and machines
    await timed('start', async () => {
      await must('network create', docker(['network', 'create', '--driver', 'bridge', net]));
      await must('network create', docker(['network', 'create', '--driver', 'bridge', otherNet]));
      await must('network create', docker(['network', 'create', '--driver', 'bridge', cafeNet]));
      const run = (name, host, network, cmd = [], extra = []) =>
        must(`start ${host}`, docker(['run', '-d', '--name', name, '--hostname', host, '--network', network, '--network-alias', host, ...extra, image, ...cmd]));
      await run(c.git, 'git-host', net, ['sh', '-c', 'git init --quiet --bare -b main /srv/git/app.git && git -C /srv/git/app.git config daemon.receivepack true && exec git daemon --reuseaddr --base-path=/srv/git --export-all --enable=receive-pack /srv/git']);
      await run(c.hub, 'team-hub', net, ['baton', 'up', 'team', '--tls', '--for', 'alice,bob,carol']);
      // A second hub without --tls, for the zero-install path (an agent with nothing but a URL and headers).
      await run(c.plain, 'home-hub', net, ['baton', 'up', 'home', '--for', 'bob']);
      await run(c.alice, 'alice-laptop', net);
      await run(c.bob, 'bob-desktop', net);
      await run(c.stranger, 'stranger', otherNet);
      await run(c.linuxBob, 'linux-bob', net);
      // Carol is in a cafe: her own network behind a NAT router, on a slow and lossy link.
      await run(c.router, 'cafe-router', net, [], ['--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv4.ip_forward=1']);
      await must('router joins the cafe network', docker(['network', 'connect', cafeNet, c.router]));
      const gitIp = (await docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${net}").IPAddress}}`, c.git])).stdout.trim();
      // Name resolution as public DNS would give it; the route there goes through the router (set up below).
      await run(c.carol, 'carol-cafe', cafeNet, [], ['--cap-add', 'NET_ADMIN', '--add-host', `git-host:${gitIp}`]);
    });

    // The hub's printed text, as a person would read it.
    const printed = await timed('hub_ready', async () => {
      for (let i = 0; i < 240; i++) {
        const logs = await docker(['logs', c.hub]);
        if (/Ctrl-C stops the hub/.test(logs.stdout)) return logs.stdout;
        if (/baton: /.test(logs.stderr)) throw new Error(`baton up failed: ${logs.stderr}`);
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error('baton up printed nothing within 60 s');
    });
    evidence.hub_output = printed;
    const line = /^\s+(baton join (https:\/\/\S+) --user bob --pin (sha256:\S+))\s*$/m.exec(printed);
    const aliceLine = /^\s+(baton join https:\/\/\S+ --user alice --pin sha256:\S+)\s*$/m.exec(printed)?.[1];
    const fingerprint = /SHA-256 fingerprint: (\S+)/.exec(printed)?.[1];
    if (!check('baton up --tls --for alice,bob prints a pinned join line for each of them', line && aliceLine && fingerprint, printed)) return finish();
    const [, joinLine, invite, pin] = line;
    const hubUrl = new URL(invite);

    // Where everything is: separate namespaces, addresses and hostnames, one kernel.
    await timed('evidence', async () => {
      evidence.machines = {};
      for (const [role, name] of Object.entries(c)) {
        const r = await sh(name, 'echo "$(hostname)|$(readlink /proc/self/ns/net)|$(ip -4 -o addr show eth0 | awk \'{print $4}\')|$(uname -r)"');
        const [hostname, netns, address, kernel] = r.stdout.trim().split('|');
        evidence.machines[role] = { hostname, netns, address, kernel };
      }
      const m = evidence.machines;
      const ns = new Set(Object.values(m).map((x) => x.netns));
      check('every machine has its own network namespace', ns.size === Object.keys(m).length, JSON.stringify(m));
      check('the printed link names the hub container\'s address on the bridge (not loopback)', `${hubUrl.hostname}/` === m.hub.address.replace(/\/\d+$/, '/'), `${hubUrl.hostname} vs ${m.hub.address}`);
      const subnet = async (n) => (await docker(['network', 'inspect', '-f', '{{range .IPAM.Config}}{{.Subnet}}{{end}}', n])).stdout.trim();
      evidence.subnets = { lan: await subnet(net), elsewhere: await subnet(otherNet) };
      check('the stranger\'s network is a different bridge and subnet', evidence.subnets.lan && evidence.subnets.lan !== evidence.subnets.elsewhere, JSON.stringify(evidence.subnets));
    });

    const onWire = await timed('fingerprint_on_wire', () =>
      sh(c.bob, `openssl s_client -connect ${hubUrl.host} </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256`),
    );
    const wireFp = /=(\S+)/.exec(onWire.stdout)?.[1];
    check('the certificate on the wire (openssl on Bob\'s machine) has the printed fingerprint', wireFp && wireFp.toUpperCase() === fingerprint.toUpperCase(), `${wireFp} vs ${fingerprint}`);

    // ---------------------------------------------------------------- Alice
    const aliceRepo = '/root/app';
    const sessionId = '7a1d0c55-2222-4333-8444-955556666777';
    await timed('alice_setup', async () => {
      await must('alice git identity', sh(c.alice, 'git config --global user.name "Alice" && git config --global user.email alice@example.invalid && git config --global init.defaultBranch main'));
      await must('alice clone', ex(c.alice, ['git', 'clone', '--quiet', 'git://git-host/app.git', aliceRepo]));
      await must(
        'alice base',
        sh(
          c.alice,
          [
            `cd ${aliceRepo}`,
            "printf 'listen(80);\\n' > server.js",
            "printf '# app\\n' > README.md",
            'git add -A && git commit --quiet -m base && git push --quiet -u origin main',
            'git switch --quiet -c feat/port',
            "printf 'const port = Number(process.env.PORT);\\nlisten(port);\\n' > server.js",
            "git commit --quiet -am 'read the port from env'",
            // Staged, unstaged, untracked, binary, and a secret that must stay home.
            "printf '# app\\n\\nSet PORT to choose the port.\\n' > README.md && git add README.md",
            "printf 'const port = Number(process.env.PORT) || 8080;\\nlisten(port);\\n' > server.js",
            "printf 'test(\"PORT\", () => {});\\n' > port.test.js",
            "printf '\\211PNG\\r\\n\\032\\n\\000\\001\\002\\377' > logo.png",
            "printf 'API_TOKEN=abc123secretvalue\\n' > .env",
          ].join(' && '),
        ),
      );
      const folder = aliceRepo.replace(/[^A-Za-z0-9]/g, '-');
      await must('alice session', sh(c.alice, `mkdir -p /root/.claude/projects/${folder} && cat > /root/.claude/projects/${folder}/${sessionId}.jsonl`, { input: claudeSession(aliceRepo, sessionId) }));
    });
    // Alice joins with her own printed line.
    const aliceJoin = await timed('alice_join', () => ex(c.alice, aliceLine.split(' ')));
    check('Alice joins with her printed line over TLS, as alice', aliceJoin.code === 0 && /certificate pinned/.test(aliceJoin.stdout), aliceJoin.stderr || aliceJoin.stdout);
    const handed = await timed('alice_handoff', () =>
      ex(c.alice, ['baton', 'handoff', '--from-session', '-y', '--to-user', 'bob', '-m', 'PORT comes from env now; the test is next. See the plan.', '--json'], { cwd: aliceRepo }),
    );
    let sent;
    try {
      sent = JSON.parse(handed.stdout);
    } catch {
      sent = undefined;
    }
    check(
      'Alice hands off code state and her Claude Code brief, addressed to bob/codex',
      handed.code === 0 && sent?.artifact?.name === 'handoff/feat/port' && sent.artifact.author.machine === 'alice-laptop' && sent.code_state?.commits === 1,
      handed.stderr || handed.stdout,
    );
    evidence.handoff = sent ? { name: sent.artifact.name, to: sent.artifact.to, author: sent.artifact.author, code_state: sent.code_state } : undefined;
    check('the handoff names bob/codex as the addressee', JSON.stringify(sent?.artifact?.to ?? '').includes('bob/codex'), JSON.stringify(sent?.artifact?.to));
    const aliceDigest = await digest(c.alice, aliceRepo);
    const aliceTree = (await ex(c.alice, ['git', 'rev-parse', 'HEAD^{tree}'], { cwd: aliceRepo })).stdout.trim();

    // ---------------------------------------------------------------- negative: the pin
    await timed('wrong_pin', async () => {
      const bad = joinLine.replace(pin, wrongPin(pin));
      const r = await ex(c.bob, bad.split(' '));
      check('a line with a wrong fingerprint is refused (pin_mismatch, token not sent)', r.code !== 0 && /pin_mismatch/.test(r.stderr) && /token was not sent/.test(r.stderr), r.stderr);
      const noPin = await ex(c.bob, joinLine.replace(/ --pin \S+/, '').split(' '));
      check('a line without --pin is refused (untrusted_certificate)', noPin.code !== 0 && /untrusted_certificate/.test(noPin.stderr), noPin.stderr);
      const saved = await sh(c.bob, 'test -e /root/.baton/config.json && echo yes || echo no');
      check('nothing was saved on Bob\'s machine by the refused joins', saved.stdout.trim() === 'no', saved.stdout);
      const plain = await sh(c.bob, `node -e "fetch('http://${hubUrl.host}/v1/hub',{signal:AbortSignal.timeout(5000)}).then(r=>{console.log('status',r.status);process.exit(0)},e=>{console.log('refused',e.cause?.code??e.name);process.exit(3)})"`);
      check('plain HTTP to the hub\'s port gets no answer', plain.code === 3, plain.stdout + plain.stderr);
    });

    // ---------------------------------------------------------------- Bob
    const bobJoin = await timed('bob_join', () => ex(c.bob, joinLine.split(' ')));
    check('Bob joins with the printed line, unchanged', bobJoin.code === 0 && /as bob\//.test(bobJoin.stdout) && /certificate pinned/.test(bobJoin.stdout), bobJoin.stderr || bobJoin.stdout);
    evidence.bob_join_output = bobJoin.stdout;
    check(
      "Bob's join says what is waiting and the command to pick it up",
      /Waiting for you: 1 handoff/.test(bobJoin.stdout) &&
        // A --from-session handoff is published as the session's agent (round 6), not as alice/cli.
        bobJoin.stdout.includes('from alice/claude-code@alice-laptop to bob/codex') &&
        bobJoin.stdout.includes('carries code: branch feat/port, 1 unpushed commit, 4 changed files, from git://git-host/app.git') &&
        bobJoin.stdout.includes('baton resume handoff/feat/port') &&
        bobJoin.stdout.includes('no clone yet:  git clone git://git-host/app.git') &&
        /baton mcp-config --client/.test(bobJoin.stdout),
      bobJoin.stdout,
    );
    // Bob clones with the command his join output printed, run as printed from his home folder.
    const bobRepo = '/root/app';
    const cloneCmd = /no clone yet: {2}(git clone \S+)/.exec(bobJoin.stdout)?.[1] ?? 'git clone git://git-host/app.git';
    await timed('bob_clone', () =>
      must('bob clone', sh(c.bob, `git config --global user.name "Bob" && git config --global user.email bob@example.invalid && cd /root && ${cloneCmd} 2>&1`)),
    );

    const codex = mcpInContainer(c.bob, ['--agent', 'codex']);
    let resumed;
    try {
      await timed('bob_mcp_init', () => codex.init('codex'));
      const inbox = await timed('bob_inbox', () => codex.call('baton_inbox', {}));
      check("Bob's Codex sees the handoff in baton_inbox, from alice@alice-laptop", !inbox.isError && inbox.text.includes('handoff/feat/port') && inbox.text.includes('alice/') && inbox.text.includes('@alice-laptop'), inbox.text);
      resumed = await timed('bob_resume', () => codex.call('baton_resume', { ref: 'handoff/feat/port', repo: bobRepo }));
    } finally {
      codex.close();
    }
    evidence.bob_resume_text = resumed?.text;
    check("Bob's Codex resumes it: commits and changes rebuilt, Baton's tree check passes", resumed && !resumed.isError && /The working tree matches the sender's/.test(resumed.text), resumed?.text);
    check('the brief arrives for Codex (AGENTS.md block, the plan, the open question)', resumed && /AGENTS\.md/.test(resumed.text) && resumed.text.includes('Add a test for PORT') && resumed.text.includes('fall back to 8080'), resumed?.text);
    const leaked = ['REASONING-STAYS-HOME', 'TOOL-OUTPUT-STAYS-HOME', 'abc123secretvalue'].filter((s) => resumed?.text?.includes(s));
    check("none of the session's reasoning, tool output or secrets reached Bob", leaked.length === 0, leaked.join(', '));
    const bobDigest = await digest(c.bob, bobRepo);
    const bobTree = (await ex(c.bob, ['git', 'rev-parse', 'HEAD^{tree}'], { cwd: bobRepo })).stdout.trim();
    const envOnBob = await sh(c.bob, `test -e ${bobRepo}/.env && echo yes || echo no`);
    const aliceDigestNoEnv = (await sh(c.alice, `cd ${aliceRepo} && git ls-files -z -c -o --exclude-standard | grep -zv '^\\.env$' | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1`)).stdout.trim();
    evidence.digests = { alice_all_files: aliceDigest, alice_without_env: aliceDigestNoEnv, bob: bobDigest, alice_head_tree: aliceTree, bob_head_tree: bobTree };
    check('independent digest: every file on Bob\'s machine equals Alice\'s, .env aside', bobDigest && bobDigest === aliceDigestNoEnv, JSON.stringify(evidence.digests));
    check('the committed tree is the same on both machines', aliceTree && aliceTree === bobTree, `${aliceTree} vs ${bobTree}`);
    check('the .env stayed on Alice\'s machine', envOnBob.stdout.trim() === 'no', envOnBob.stdout);
    const binary = await sh(c.bob, `od -An -tx1 ${bobRepo}/logo.png | tr -d ' \\n'`);
    check('the binary file arrived byte for byte', binary.stdout.trim() === '89504e470d0a1a0a000102ff', binary.stdout);

    // ---------------------------------------------------------------- Alice sees the pickup
    await timed('alice_sees_pickup', async () => {
      const hist = await ex(c.alice, ['baton', 'history', 'handoff/feat/port', '--json']);
      const v1 = JSON.parse(hist.stdout || '{}').versions?.[0];
      const pulled = v1 ? await ex(c.alice, ['baton', 'pull', v1.id, '--json']) : { stdout: '{}' };
      const ack = JSON.parse(pulled.stdout || '{}').acks?.[0];
      evidence.pickup = ack;
      check('Alice sees the pickup: bob / codex @ bob-desktop, "working tree matches the sender"', v1?.ack_count === 1 && ack?.by?.user === 'bob' && ack?.by?.agent === 'codex' && ack?.by?.machine === 'bob-desktop' && /matches the sender/.test(ack?.note ?? ''), JSON.stringify({ v1, ack }));
    });

    // ---------------------------------------------------------------- and back
    await timed('bob_handoff_back', async () => {
      await must('bob work', sh(c.bob, `cd ${bobRepo} && printf 'test(\"PORT\", () => { expect(port).toBe(8080); });\\n' > port.test.js && git add -A && git commit --quiet -m 'test PORT fallback'`));
      // Bob's Codex session in this checkout (a rollout in Codex's file shape), handed to Alice's Claude Code.
      const rollout = codexRollout(bobRepo, '0193bbbb-cccc-7ddd-8eee-ffff00000001');
      await must('bob codex session', sh(c.bob, 'mkdir -p /root/.codex/sessions/2026/12/20 && cat > /root/.codex/sessions/2026/12/20/rollout-2026-12-20T02-00-00-0193bbbb-cccc-7ddd-8eee-ffff00000001.jsonl', { input: rollout }));
      const back = await ex(c.bob, ['baton', 'handoff', '--from-session', '-y', '--to-user', 'alice', '-m', 'Test added; please review and merge.', '--json'], { cwd: bobRepo });
      let to;
      try {
        to = JSON.parse(back.stdout).artifact.to;
      } catch {
        to = undefined;
      }
      check("Bob hands his follow-up back with his Codex session's brief, to alice/claude-code", back.code === 0 && to === 'alice/claude-code', back.stderr || back.stdout);
    });
    const reviewRepo = '/root/app-review';
    await timed('alice_resume_back', async () => {
      await must('alice review clone', ex(c.alice, ['git', 'clone', '--quiet', 'git://git-host/app.git', reviewRepo]));
      // Alice's CLI is alice/cli; the handoff is for her Claude Code, and her inbox lists it apart.
      const inbox = await ex(c.alice, ['baton', 'inbox', '--json']);
      const parsed = JSON.parse(inbox.stdout || '{}');
      const name = (parsed.also_for_your_agents ?? []).find((a) => a.author?.user === 'bob')?.name;
      evidence.back_name = name;
      check("Alice's inbox lists Bob's handoff under her other agents", Boolean(name), inbox.stdout + inbox.stderr);
      const r = name ? await ex(c.alice, ['baton', 'resume', name], { cwd: reviewRepo }) : { code: 1, stdout: '', stderr: `no handoff from bob in: ${inbox.stdout}${inbox.stderr}` };
      evidence.alice_resume_text = r.stdout;
      check("Alice resumes Bob's handoff in a fresh clone (baton resume), byte for byte", r.code === 0 && /matches the sender's byte for byte/.test(r.stdout), r.stderr || r.stdout);
      check(
        "Bob's Codex brief arrives for Claude Code (a CLAUDE.md block, Codex's plan, the open question)",
        /CLAUDE\.md/.test(r.stdout) && r.stdout.includes('Run the suite on CI') && r.stdout.includes('documented in the README'),
        r.stdout,
      );
      const leakedBack = ['REASONING-STAYS-HOME', 'TOOL-OUTPUT-STAYS-HOME', 'ghp_STAYSHOMESTAYSHOMESTAYSHOME12'].filter((x) => r.stdout.includes(x));
      check("none of the Codex session's reasoning, tool output or secrets reached Alice", leakedBack.length === 0, leakedBack.join(', '));
      const [a, b] = await Promise.all([digest(c.alice, reviewRepo), digest(c.bob, bobRepo)]);
      check('independent digest: Alice\'s review clone equals Bob\'s tree', a && a === b, `${a} vs ${b}`);
      const hist = name ? await ex(c.bob, ['baton', 'history', name, '--json']) : { stdout: '{}' };
      check('Bob sees Alice\'s pickup', JSON.parse(hist.stdout || '{}').versions?.[0]?.ack_count === 1, hist.stdout);
    });

    // ---------------------------------------------------------------- zero install, plain HTTP
    await timed('zero_install', async () => {
      let text = '';
      for (let i = 0; i < 240 && !/Ctrl-C stops the hub/.test(text); i++) {
        text = (await docker(['logs', c.plain])).stdout;
        if (!/Ctrl-C stops the hub/.test(text)) await new Promise((r) => setTimeout(r, 250));
      }
      const lineText = /^\s*(claude mcp add --transport http .*)$/m.exec(text)?.[1] ?? '';
      const url = /--transport http baton (http:\/\/\S+)/.exec(lineText)?.[1];
      // Every header the line sets, sent as Claude Code would send them.
      const headers = Object.fromEntries([...lineText.matchAll(/--header "([^:"]+): ([^"]*)"/g)].map((h) => [h[1].toLowerCase(), h[2]]));
      if (!check('baton up (no --tls) prints a zero-install Claude Code line for bob', url && headers.authorization && headers['x-baton-user'] === 'bob', text)) return;
      // What Claude Code would do with that line, from Bob's machine, using nothing Baton installs
      // there (the MCP client package and Node only). The script reads the line's values from env.
      const agent = [
        "import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';",
        'const t = new StreamableHTTPClientTransport(new URL(process.env.URL), { requestInit: { headers: JSON.parse(process.env.HEADERS) } });',
        "const client = new Client({ name: 'claude-code', version: '0' });",
        'await client.connect(t);',
        "const pub = await client.callTool({ name: 'baton_publish', arguments: { name: 'notes/from-bob.md', content: '# From Bob\\n\\nsent with nothing installed\\n', to: 'ops', message: 'zero-install test' } });",
        "const inbox = await client.callTool({ name: 'baton_inbox', arguments: {} });",
        'console.log(JSON.stringify({ published: !pub.isError, text: pub.content.map((x) => x.text).join(" ") }));',
        'await client.close();',
      ].join('\n');
      await must('agent script', sh(c.bob, 'cat > /opt/baton/zero-install-agent.mjs', { input: agent }));
      const r = await ex(c.bob, ['node', '/opt/baton/zero-install-agent.mjs'], { env: [`URL=${url}`, `HEADERS=${JSON.stringify(headers)}`] });
      let out;
      try {
        out = JSON.parse(r.stdout.trim().split('\n').pop());
      } catch {
        out = undefined;
      }
      check("Bob's agent publishes through the printed URL and headers over plain HTTP", r.code === 0 && out?.published, r.stderr || r.stdout);
      const seen = await ex(c.plain, ['baton', 'ls', '--json']);
      const art = (JSON.parse(seen.stdout || '{}').artifacts ?? []).find((a) => a.name === 'notes/from-bob.md');
      evidence.zero_install = { url, author: art?.author, to: art?.to };
      check('the hub machine sees it from bob, addressed to ops', art?.author?.user === 'bob' && art?.to === 'ops', seen.stdout + seen.stderr);
      // The provenance the line gives: before 2026-12-20 it carried no agent header, so a Claude
      // Code that joined this way was recorded as bob/remote@remote.
      check('the zero-install line names the agent: bob/claude-code', art?.author?.agent === 'claude-code', JSON.stringify(art?.author));
    });

    // ---------------------------------------------------------------- Carol behind NAT, on a lossy link
    await timed('nat', async () => {
      const ipOn = async (container, network) => (await docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container])).stdout.trim();
      const [routerLan, routerCafe, carolIp, hubIp] = await Promise.all([ipOn(c.router, net), ipOn(c.router, cafeNet), ipOn(c.carol, cafeNet), ipOn(c.hub, net)]);
      const ifaceFor = async (container, ip) => /^\d+:\s+(\S+?)(?:@\S+)?\s+inet\s/.exec((await sh(container, `ip -4 -o addr show | grep ' ${ip}/'`)).stdout)?.[1];
      const [lanIf, cafeIf] = await Promise.all([ifaceFor(c.router, routerLan), ifaceFor(c.router, routerCafe)]);
      const netem = 'delay 80ms 20ms loss 1%';
      await must('router NAT', sh(c.router, `iptables -t nat -A POSTROUTING -o ${lanIf} -j MASQUERADE && tc qdisc add dev ${cafeIf} root netem ${netem}`));
      await must('carol route', sh(c.carol, `ip route replace default via ${routerCafe} && tc qdisc add dev eth0 root netem ${netem}`));
      const route = (await sh(c.carol, `ip route get ${hubIp}`)).stdout.trim();
      evidence.nat = { router_lan: routerLan, router_cafe: routerCafe, carol: carolIp, hub: hubIp, netem: `${netem}, both directions`, route };
      check("Carol's route to the hub goes through the cafe router (a different subnet, NAT)", route.includes(`via ${routerCafe}`) && carolIp.split('.').slice(0, 2).join('.') !== hubIp.split('.').slice(0, 2).join('.'), route);

      const carolLine = /^\s+(baton join https:\/\/\S+ --user carol --pin sha256:\S+)\s*$/m.exec(printed)?.[1];
      const joined = carolLine ? await ex(c.carol, carolLine.split(' ')) : { code: 1, stdout: '', stderr: 'no line for carol', ms: 0 };
      evidence.nat.join_ms = Math.round(joined.ms);
      check('Carol joins from behind NAT on a lossy link with her printed line, pinned', joined.code === 0 && /as carol\/.*certificate pinned/.test(joined.stdout), joined.stderr || joined.stdout);
      await must('carol clone', sh(c.carol, 'git config --global user.name Carol && git config --global user.email carol@example.invalid && git clone --quiet git://git-host/app.git /root/app'));

      // Carol waits (long-poll, a connection she opened from behind NAT); Alice sends while she waits.
      const waiting = docker(['exec', c.carol, 'baton', 'inbox', '--wait', '25', '--json'], { timeout: 90_000 });
      await new Promise((r) => setTimeout(r, 3000));
      const sentAt = performance.now();
      const handed = await ex(c.alice, ['baton', 'handoff', '--name', 'handoff/for-carol', '--to', 'carol', '-m', 'Same branch, for Carol to review.'], { cwd: aliceRepo });
      const doneAt = performance.now();
      const w = await waiting;
      const arrivedAt = performance.now();
      const names = (() => {
        try {
          return JSON.parse(w.stdout).artifacts.map((a) => a.name);
        } catch {
          return [];
        }
      })();
      evidence.nat.handoff_ms = Math.round(doneAt - sentAt);
      evidence.nat.longpoll_after_publish_ms = Math.round(arrivedAt - doneAt);
      check('Alice hands off to Carol while Carol is waiting', handed.code === 0, handed.stderr || handed.stdout);
      check("Carol's waiting inbox wakes with it (long-poll through NAT)", w.code === 0 && names.includes('handoff/for-carol'), w.stderr || w.stdout);

      const r = await ex(c.carol, ['baton', 'resume', 'handoff/for-carol'], { cwd: '/root/app' });
      evidence.nat.resume_ms = Math.round(r.ms);
      check('Carol resumes it byte for byte over the lossy link', r.code === 0 && /matches the sender's byte for byte/.test(r.stdout), r.stderr || r.stdout);
      const carolDigest = await digest(c.carol, '/root/app');
      check('independent digest: Carol\'s tree equals Alice\'s, .env aside', carolDigest === aliceDigestNoEnv, `${carolDigest} vs ${aliceDigestNoEnv}`);
      const hist = await ex(c.alice, ['baton', 'history', 'handoff/for-carol', '--json']);
      const v1 = JSON.parse(hist.stdout || '{}').versions?.[0];
      const pulled = v1 ? await ex(c.alice, ['baton', 'pull', v1.id, '--json']) : { stdout: '{}' };
      const ack = JSON.parse(pulled.stdout || '{}').acks?.[0];
      check('Alice sees Carol\'s pickup from carol-cafe', ack?.by?.user === 'carol' && ack?.by?.machine === 'carol-cafe', JSON.stringify(ack));
      // The traffic really went through the router's NAT.
      const counters = (await sh(c.router, 'iptables -t nat -L POSTROUTING -v -n -x')).stdout;
      const masq = Number(/^\s*(\d+)\s+\d+\s+MASQUERADE/m.exec(counters)?.[1] ?? 0);
      evidence.nat.masqueraded_connections = masq; // the rule sees the first packet of each connection
      // The link really was slow and lossy: netem's own counters on Carol's interface.
      const qdisc = (await sh(c.carol, 'tc -s qdisc show dev eth0')).stdout.trim();
      evidence.nat.carol_qdisc = qdisc;
      check("netem is on Carol's link and carried her traffic", /netem .*delay 80ms\s+20ms loss 1%/.test(qdisc) && Number(/Sent (\d+) bytes/.exec(qdisc)?.[1] ?? 0) > 0, qdisc);
      check('the router masqueraded Carol\'s connections (NAT counters above zero)', masq > 0, counters);
    });

    // ---------------------------------------------------------------- the host itself as a machine
    // On a Mac with colima or Docker Desktop the containers run in a Linux VM, so the host is a
    // second kernel and OS (Darwin): Alice works on the host, Bob in a Linux container, the hub
    // and the git host run on the host's LAN address. On a Linux host it is the same kernel.
    await timed('host', () => hostPhase());

    // ---------------------------------------------------------------- the stranger
    await timed('stranger', async () => {
      const dns = await sh(c.stranger, 'getent hosts team-hub || echo none');
      check('the stranger cannot resolve team-hub', dns.stdout.trim() === 'none', dns.stdout);
      const reach = await sh(c.stranger, `node -e "fetch('https://${hubUrl.host}/v1/hub',{signal:AbortSignal.timeout(4000)}).then(()=>process.exit(0),e=>{console.log(e.cause?.code??e.name);process.exit(3)})"`);
      check("the stranger cannot reach the hub's address", reach.code === 3, reach.stdout + reach.stderr);
      const join = await sh(c.stranger, `timeout 8 ${joinLine.replace('--user bob', '--user stranger')}; echo "exit=$?"`);
      evidence.stranger = { resolve: dns.stdout.trim(), reach: reach.stdout.trim(), join: (join.stdout + join.stderr).trim() };
      check('the join line does not work from the other network', !/exit=0/.test(join.stdout), join.stdout + join.stderr);
      // Control: the same container on the hub's network can join, so the refusal above was the network boundary.
      await must('network connect', docker(['network', 'connect', net, c.stranger]));
      const control = await ex(c.stranger, joinLine.replace('--user bob', '--user stranger').split(' '));
      check('control: connected to the hub\'s network, the same container joins', control.code === 0 && /certificate pinned/.test(control.stdout), control.stderr || control.stdout);
    });

    return finish();
  } catch (err) {
    check('the run finished without an error', false, err instanceof Error ? err.message : String(err));
    return finish();
  } finally {
    timings.total = Math.round(performance.now() - t0);
    for (const proc of hostProcs) {
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((resolve) => proc.once('exit', resolve));
        proc.kill('SIGINT');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }
    }
    if (keep) {
      log(`kept: containers and networks named ${prefix}*, image ${image}, build context ${ctx}`);
    } else {
      await docker(['rm', '-f', ...Object.values(c)]);
      await docker(['network', 'rm', net, otherNet, cafeNet]);
      await docker(['rmi', '-f', image]);
      await rm(ctx, { recursive: true, force: true });
    }
  }

  async function hostPhase() {
    const lan = hostLanAddress();
    const kernel = `${os.type()} ${os.release()}`;
    evidence.host = { kernel, lan };
    if (!lan) {
      evidence.host.skipped = 'the host has no LAN IPv4 address';
      return;
    }
    const base = path.join(ctx, 'host');
    const app = path.join(base, 'install');
    await mkdir(app, { recursive: true });
    await writeFile(path.join(app, 'package.json'), '{"name":"two-machine-host","private":true}');
    const pkgs = path.join(ctx, 'pkgs');
    const tarballs = (await import('node:fs')).readdirSync(pkgs).filter((f) => f.endsWith('.tgz')).map((f) => path.join(pkgs, f));
    const vendor = (await import('node:fs')).readdirSync(path.join(pkgs, 'vendor')).map((f) => path.join(pkgs, 'vendor', f));
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const installed = await hostRun(npm, ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', ...tarballs, ...vendor], { cwd: app });
    if (!check('the packed packages install on the host too (offline)', installed.code === 0, installed.stderr)) return;
    const binDir = path.join(app, 'node_modules', '.bin');
    const person = (name) => {
      const env = {};
      // CLAUDECODE / CODEX_*: the agent running this harness, if any, is not Alice's or Bob's.
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_') && !k.startsWith('GIT_') && !/^(CLAUDECODE|CODEX_THREAD_ID|CODEX_SANDBOX(_NETWORK_DISABLED)?)$/.test(k) && k !== 'CLAUDE_CONFIG_DIR' && k !== 'CODEX_HOME') env[k] = v;
      const home = path.join(base, `home-${name}`);
      return {
        home,
        env: {
          ...env,
          HOME: home,
          USERPROFILE: home,
          PATH: `${binDir}${path.delimiter}${env.PATH ?? ''}`,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: name,
          GIT_AUTHOR_EMAIL: `${name}@example.invalid`,
          GIT_COMMITTER_NAME: name,
          GIT_COMMITTER_EMAIL: `${name}@example.invalid`,
        },
      };
    };
    const ops = person('ops');
    const alice = person('alice');
    for (const p of [ops, alice]) await mkdir(p.home, { recursive: true });

    // The shared origin, served read-only by git daemon on the host's LAN address.
    const gitBase = path.join(base, 'git');
    await mkdir(gitBase, { recursive: true });
    await hostRun('git', ['init', '--quiet', '--bare', '-b', 'main', path.join(gitBase, 'app.git')], { env: ops.env });
    const seed = path.join(base, 'seed');
    await hostRun('git', ['clone', '--quiet', path.join(gitBase, 'app.git'), seed], { env: ops.env });
    await writeFile(path.join(seed, 'server.js'), 'listen(80);\n');
    await writeFile(path.join(seed, 'README.md'), '# app\n');
    await hostRun('git', ['add', '-A'], { cwd: seed, env: ops.env });
    await hostRun('git', ['commit', '--quiet', '-m', 'base'], { cwd: seed, env: ops.env });
    const pushed = await hostRun('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed, env: ops.env });
    const gitPort = await freePort(lan);
    const daemon = spawn('git', ['daemon', '--reuseaddr', '--export-all', `--base-path=${gitBase}`, `--listen=${lan}`, `--port=${gitPort}`, gitBase], { env: ops.env, stdio: 'ignore' });
    hostProcs.push(daemon);
    const origin = `git://${lan}:${gitPort}/app.git`;
    // git daemon takes a moment to listen.
    for (let i = 0; i < 100 && !(await canConnect(lan, gitPort)); i++) await new Promise((r) => setTimeout(r, 100));

    // The hub on the host, as its operator would start it.
    const hub = spawn(path.join(binDir, 'baton'), ['up', 'crossos', '--tls', '--for', 'alice,bob', '--port', '0', '--mcp-port', '0', '--data', path.join(base, 'hub')], { env: ops.env, stdio: ['ignore', 'pipe', 'pipe'] });
    hostProcs.push(hub);
    const printedHost = await new Promise((resolve) => {
      let out = '';
      const timer = setTimeout(() => resolve(out), 60_000);
      hub.stdout.on('data', (d) => {
        out += d;
        if (out.includes('Ctrl-C stops the hub')) {
          clearTimeout(timer);
          resolve(out);
        }
      });
      hub.once('exit', () => resolve(out));
    });
    const bobLine = /^\s+(baton join (https:\/\/\S+) --user bob --pin sha256:\S+)\s*$/m.exec(printedHost);
    const aliceLineHost = /^\s+(baton join https:\/\/\S+ --user alice --pin sha256:\S+)\s*$/m.exec(printedHost)?.[1];
    if (!check(`baton up --tls on the host (${kernel}) prints pinned lines that name its LAN address`, pushed.code === 0 && bobLine && aliceLineHost && new URL(bobLine[2]).hostname === lan, printedHost)) return;

    // Alice on the host: an unpushed commit and changes that differ by OS: an executable script,
    // CRLF line endings, a file name outside ASCII.
    const aliceRepo2 = path.join(alice.home, 'app');
    const ag = (...args) => hostRun('git', args, { cwd: aliceRepo2, env: alice.env });
    const cloned = await hostRun('git', ['clone', '--quiet', origin, aliceRepo2], { env: alice.env });
    if (!check('Alice clones the origin from the host\'s git daemon', cloned.code === 0, cloned.stderr)) return;
    await ag('switch', '--quiet', '-c', 'feat/cross-os');
    await writeFile(path.join(aliceRepo2, 'server.js'), 'listen(Number(process.env.PORT) || 8080);\n');
    await ag('commit', '--quiet', '-am', 'port from env');
    await writeFile(path.join(aliceRepo2, 'README.md'), '# app\n\nPORT chooses the port.\n');
    await ag('add', 'README.md');
    await writeFile(path.join(aliceRepo2, 'run.sh'), '#!/bin/sh\nexec node server.js\n');
    await chmod(path.join(aliceRepo2, 'run.sh'), 0o755);
    await writeFile(path.join(aliceRepo2, 'windows.txt'), 'line one\r\nline two\r\n');
    await writeFile(path.join(aliceRepo2, 'caf\u00e9.md'), 'menu\n');
    const joinedA = await hostRun(path.join(binDir, 'baton'), aliceLineHost.split(' ').slice(1), { env: alice.env });
    check('Alice joins her host\'s hub with her printed line', joinedA.code === 0 && /certificate pinned/.test(joinedA.stdout), joinedA.stderr || joinedA.stdout);
    const handed = await hostRun(path.join(binDir, 'baton'), ['handoff', '-m', 'Port from env; run.sh starts it. Check it on Linux.', '--to', 'bob', '--json'], { cwd: aliceRepo2, env: alice.env });
    let sent;
    try {
      sent = JSON.parse(handed.stdout);
    } catch {
      sent = undefined;
    }
    check('Alice hands off from the host', handed.code === 0 && sent?.code_state?.commits === 1, handed.stderr || handed.stdout);
    const aliceSum = await hostDigest(aliceRepo2, alice.env);

    // Bob in a Linux container: the printed line, unchanged, and the clone it tells him to run.
    const lb = c.linuxBob;
    const bJoin = await ex(lb, bobLine[1].split(' '));
    check(`Bob joins from a Linux container (${evidence.machines?.bob?.kernel ?? 'Linux'}) to the hub on the host`, bJoin.code === 0 && /certificate pinned/.test(bJoin.stdout), bJoin.stderr || bJoin.stdout);
    const clone = /no clone yet: {2}(git clone \S+)/.exec(bJoin.stdout)?.[1];
    check('his join names the origin on the host to clone', clone === `git clone ${origin}`, bJoin.stdout);
    await must('linux bob clone', sh(lb, `git config --global user.name Bob && git config --global user.email bob@example.invalid && cd /root && ${clone ?? `git clone ${origin}`} 2>&1`));
    const res = await ex(lb, ['baton', 'resume', 'handoff/feat/cross-os'], { cwd: '/root/app' });
    check('Bob resumes it on Linux byte for byte', res.code === 0 && /matches the sender's byte for byte/.test(res.stdout), res.stderr || res.stdout);
    const bobSum = await containerDigest(lb, '/root/app');
    check('independent digest (names, executable bits, bytes): Linux equals the host', aliceSum && aliceSum === bobSum, `${aliceSum} vs ${bobSum}`);
    const modes = (await sh(lb, "cd /root/app && stat -c '%a' run.sh && od -An -c windows.txt | tr -s ' ' && ls caf*")).stdout;
    check('run.sh is still executable, windows.txt keeps CR LF, café.md is there', /^755$/m.test(modes) && modes.includes('\\r \\n') && modes.includes('caf\u00e9.md'), modes);

    // And back: Bob's change on Linux to Alice on the host.
    await must('linux bob work', sh(lb, "cd /root/app && printf 'echo ok\\n' > check.sh && chmod +x check.sh && git add -A && git commit --quiet -m 'check script'"));
    const back = await ex(lb, ['baton', 'handoff', '-m', 'check.sh added on Linux.', '--to', 'alice', '--json'], { cwd: '/root/app' });
    let backName;
    try {
      backName = JSON.parse(back.stdout).artifact.name;
    } catch {
      backName = undefined;
    }
    const review = path.join(alice.home, 'review');
    await hostRun('git', ['clone', '--quiet', origin, review], { env: alice.env });
    const res2 = backName ? await hostRun(path.join(binDir, 'baton'), ['resume', backName], { cwd: review, env: alice.env }) : { code: 1, stdout: '', stderr: back.stderr };
    check('Alice resumes Bob\'s Linux handoff on the host byte for byte', res2.code === 0 && /matches the sender's byte for byte/.test(res2.stdout), res2.stderr || res2.stdout);
    const [a2, b2] = await Promise.all([hostDigest(review, alice.env), containerDigest(lb, '/root/app')]);
    check('independent digest: the host equals Linux on the way back', a2 && a2 === b2, `${a2} vs ${b2}`);
    evidence.host = { ...evidence.host, origin, hub: bobLine[2].replace(/#.*$/, '#t=...'), container_kernel: (await sh(lb, 'uname -sr')).stdout.trim(), digests: { there: aliceSum, back: a2 } };
  }

  function finish() {
    return { ok: checks.length > 0 && checks.every((x) => x.ok), checks, timings, evidence, prefix };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const json = process.argv.includes('--json');
  const result = await runTwoMachine({ keep: process.argv.includes('--keep'), log: json ? () => {} : (l) => console.log(l) });
  if (json) console.log(JSON.stringify(result, null, 2));
  else if (result.skipped) console.log(`skipped: ${result.skipped}`);
  else {
    const failed = result.checks.filter((x) => !x.ok);
    console.log(`\n${result.checks.length - failed.length}/${result.checks.length} checks passed; timings (ms): ${JSON.stringify(result.timings)}`);
  }
  process.exitCode = result.ok ? 0 : result.skipped ? 0 : 1;
}
