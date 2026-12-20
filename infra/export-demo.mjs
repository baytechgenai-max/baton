#!/usr/bin/env node
// Build the static, read-only web demo: the real web UI reading a recorded replay.
//
//   npm run build && npm run demo:static            # writes frontend/dist-demo/site/
//   node infra/export-demo.mjs [--out <dir>]
//
// It starts a throwaway hub and records two parts against it.
//
// 1. The handoff the README leads with, with the real CLI (as `npm run try` does): a scratch git
//    project with uncommitted edits and a synthetic Claude Code session transcript for it (no real
//    agent, no account), then `baton handoff --from-session` (the brief the sender reviews; nothing
//    is sent), the same with --yes (the handoff lands in the space for codex), and
//    `baton resume handoff/main` in the same folder (the AGENTS.md brief Codex reads, the pickup).
//    Each step keeps the command and what it printed, word for word.
// 2. The space under it, through the real REST API: an agent publishes a plan, another agent under
//    a different machine label hands work to a person, she picks it up, a new version lands, she
//    compares.
//
// After each step it saves what the web UI reads for the viewer: the listing, the inbox, version
// lists, full records and bodies. The result is replay.json next to the demo page (index.html,
// from `vite build --mode demo`). No token, hub address or local path is kept; check-demo.mjs
// scans the folder (and checks the story is the handoff) before it is declared done. The hub and
// its temporary data are removed on exit.
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHub } from 'baton-hub';
import { HubClient } from '../code/dist/index.js';
import { findLeaks, findStoryProblems } from './check-demo.mjs';
import { writeClaudeSession } from './synthetic-sessions.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const out = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(root, 'frontend', 'dist-demo', 'site'));
const page = path.join(root, 'frontend', 'dist-demo', 'build', 'demo.html');

const cli = path.join(root, 'code', 'dist', 'cli.js');

/** Who the replay is seen as: alice in part 1 (her own handoff), maya in part 2. */
const ALICE = { user: 'alice', agent: 'web', machine: 'alice-mbp' };
const VIEWER = { user: 'maya', agent: 'web', machine: 'browser' };
/** The handoff note alice writes, and the repository her project says it came from. */
const NOTE = 'GREETING should override the default greeting; test.js is still red.';
const REMOTE = 'https://git.example.com/alice/greeter.git';
const LIST_LIMIT = 200;
const MAX_BYTES = 400_000;
/** Minutes before the end of the story at which each step happened (the recording takes milliseconds). */
const STEP_MINUTES = [-58, -57, -55, -48, -31, -27, -9, -2];
const BEFORE_MINUTES = -60;

try {
  await stat(page);
  await stat(cli);
} catch {
  console.error('export-demo: frontend/dist-demo/build/demo.html or code/dist/cli.js is missing. Run `npm run build` and `npm run build:demo -w frontend` first.');
  process.exit(1);
}

const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-')));
const hub = await startHub({ dataDir: dir, port: 0 });
let failed = false;
try {
  const made = await HubClient.createSpace(hub.url, 'demo team');
  const token = made.token;
  const as = (user, agent, machine) => new HubClient({ hub: hub.url, token, user, agent, machine });
  const alice = as('alice', 'claude-code', 'alice-mbp');
  const bob = as('bob', 'codex', 'bob-linux');
  const maya = as(VIEWER.user, VIEWER.agent, VIEWER.machine);

  /** GET as `who`, the way the web UI's rest-source asks. */
  const read = async (route, who) => {
    const res = await fetch(hub.url + route, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-baton-user': encodeURIComponent(who.user),
        'x-baton-agent': who.agent,
        'x-baton-machine': who.machine,
      },
    });
    if (!res.ok) throw new Error(`GET ${route}: HTTP ${res.status}`);
    return res.json();
  };

  const bodies = {};
  /** What the web UI would read after a step, seen as `who`. */
  const snap = async (who = VIEWER) => {
    const enc = encodeURIComponent;
    const get = (route) => read(route, who);
    const [space, list, inbox] = await Promise.all([get('/v1/space'), get(`/v1/artifacts?limit=${LIST_LIMIT}&q=`), get('/v1/inbox')]);
    const history = {};
    const records = {};
    for (const name of new Set([...list.artifacts, ...inbox.artifacts].map((a) => a.name))) {
      history[name] = (await get(`/v1/history?name=${enc(name)}`)).versions;
      for (const v of history[name]) {
        const { content, truncated, content_base64, ...record } = (await get(`/v1/artifacts/${enc(v.id)}?content=1&max_bytes=${MAX_BYTES}`)).artifact;
        if (truncated || content === undefined) throw new Error(`${v.name} v${v.version} did not come back whole`);
        records[v.id] = record;
        bodies[v.id] = content;
      }
    }
    // The hub's own address is not part of the story (and not shown by the UI).
    space.hub = 'https://demo.invalid';
    // A live web UI gets each pickup as a full record (the `acked` event) and shows who
    // picked it up; listings carry only the count. Give the rows the records' pickups, so
    // each step looks as it did to a viewer who was watching.
    const withAcks = (a) => (records[a.id]?.acks?.length ? { ...a, acks: records[a.id].acks } : a);
    return {
      snapshot: { space, artifacts: list.artifacts.map(withAcks), inbox: inbox.artifacts.map(withAcks), seq: list.seq, inboxTotal: inbox.total, listLimit: LIST_LIMIT },
      history,
      records,
    };
  };

  const marks = [];
  const steps = [];
  const sample = (file) => readFile(path.join(root, 'data', 'samples', file), 'utf8');

  // Part 1: the handoff, with the real CLI on a synthetic session (what `npm run try` runs).
  const sandbox = path.join(dir, 'sandbox');
  const env = {
    ...process.env,
    BATON_CONFIG: path.join(sandbox, 'baton', 'config.json'),
    BATON_HUB: hub.url,
    BATON_TOKEN: token,
    BATON_USER: 'alice',
    BATON_MACHINE: 'alice-mbp',
    CLAUDE_CONFIG_DIR: path.join(sandbox, 'claude'),
    CODEX_HOME: path.join(sandbox, 'codex'),
    GIT_CONFIG_GLOBAL: path.join(sandbox, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.com',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.com',
  };
  // The agent is read from the session and from who runs `resume`, not from the shell this runs in.
  for (const name of ['BATON_PIN', 'BATON_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED']) delete env[name];
  const exec = (file, args, cwd) =>
    new Promise((resolve) => {
      execFile(file, args, { cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
      });
    });
  const git = async (cwd, ...args) => {
    const r = await exec('git', args, cwd);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  };
  const project = path.join(sandbox, 'greeter');
  /** Run `baton <args>` in the project; keep the command and what it printed, as the terminal showed it. */
  const baton = async (args, { stream = 'both', expect }) => {
    const r = await exec(process.execPath, [cli, ...args], project);
    if (!expect(r)) throw new Error(`\`baton ${args.join(' ')}\` did not do what it should (exit ${r.code}):\n${r.stderr}${r.stdout}`);
    const output = (stream === 'stdout' ? [r.stdout] : [r.stderr, r.stdout]).filter((x) => x.trim()).join('\n').trimEnd();
    const shown = args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    return { cwd: path.basename(project), command: `baton ${shown}`, output, ...(r.code ? { exit: r.code } : {}), ...(stream === 'stdout' ? { stream } : {}) };
  };

  // A project Claude Code has been working in: pushed once, then edited and not committed.
  const origin = path.join(sandbox, 'origin.git');
  await mkdir(sandbox, { recursive: true });
  await git(sandbox, 'init', '--quiet', '--bare', '-b', 'main', origin);
  await git(sandbox, 'clone', '--quiet', origin, project);
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => 'hello';\n");
  await writeFile(path.join(project, 'test.js'), "import { greeting } from './greet.js';\nif (greeting() !== 'hello') process.exit(1);\n");
  await git(project, 'add', '-A');
  await git(project, 'commit', '--quiet', '-m', 'greeter');
  await git(project, 'push', '--quiet', 'origin', 'HEAD:main');
  // The handoff names the project's remote; a public-looking one, not the sandbox's folder.
  await git(project, 'remote', 'set-url', 'origin', REMOTE);
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => process.env.GREETING ?? 'hello';\n");
  await writeFile(path.join(project, 'NOTES.md'), 'GREETING overrides the default greeting.\n');
  await writeClaudeSession(env.CLAUDE_CONFIG_DIR, project);

  // 1. The brief, as the sender reviews it. Without --yes (and no terminal to answer in) nothing is sent.
  marks.push(Date.now());
  const review = await baton(['handoff', '--from-session', '-m', NOTE], { expect: (r) => r.code !== 0 && /## Session brief/.test(r.stderr) && /Nothing published/.test(r.stderr) });
  steps.push({
    title: 'Brief',
    caption: "Claude Code stopped halfway in alice's greeter/ folder. Before anything leaves her machine, baton handoff --from-session reads the session and shows her the brief: the plan, the files changed, the command that last failed, the open question.",
    terminal: review,
    route: {},
    ...(await snap(ALICE)),
  });

  // 2. Sent: the brief and the uncommitted code land in the space, addressed to codex.
  marks.push(Date.now());
  const sent = await baton(['handoff', '--from-session', '--yes', '-m', NOTE], { stream: 'stdout', expect: (r) => r.code === 0 && /Handed off: handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: codex/.test(r.stdout) });
  const handoff = (await read('/v1/history?name=handoff%2Fmain', ALICE)).versions[0];
  steps.push({
    title: 'Handoff',
    caption: 'She says yes. The brief and her uncommitted code land in the space as handoff/main, from alice/claude-code to codex.',
    terminal: sent,
    route: { artifact: handoff.id },
    ...(await snap(ALICE)),
  });

  // 3. Codex resumes in the same folder: nothing rebuilt, the brief as AGENTS.md, the pickup recorded.
  marks.push(Date.now());
  const resumed = await baton(['resume', 'handoff/main'], {
    stream: 'stdout',
    expect: (r) => r.code === 0 && /in place/.test(r.stdout) && /Acknowledged as alice\/codex@alice-mbp/.test(r.stdout) && /# AGENTS\.md: handoff from a Claude Code session/.test(r.stdout),
  });
  steps.push({
    title: 'Resume',
    caption: 'Codex runs baton resume handoff/main in the same folder: the files are checked byte for byte, it gets the brief as an AGENTS.md block, and the pickup shows as alice/codex.',
    terminal: resumed,
    route: { artifact: handoff.id },
    ...(await snap(ALICE)),
  });

  // Part 2: the space under the handoff.
  // 4. Publish.
  marks.push(Date.now());
  const planText = await sample('plans/auth-refactor.md');
  const plan = await alice.publish({ name: 'plans/auth-refactor.md', content: planText, message: 'Plan for moving sessions out of process memory.', tags: ['plan', 'auth'] });
  steps.push({
    title: 'Publish',
    caption: 'Under the handoff is a shared space for people and agents. Claude Code on alice-mbp publishes a plan; every artifact records the person, the agent and the machine it came from.',
    route: { artifact: plan.artifact.id },
    ...(await snap()),
  });

  // 5. Addressed to a person.
  marks.push(Date.now());
  const diff = await bob.publish({
    name: 'review/session-store.diff',
    content: await sample('review/session-store.diff'),
    to: VIEWER.user,
    message: 'Step 1 is done. Can you review it before I touch the middleware?',
    tags: ['review', 'auth'],
    parent: plan.artifact.id,
  });
  steps.push({
    title: 'To a person',
    caption: 'Codex, under the machine label bob-linux, hands its diff to maya by name. It lands in her "For me" inbox.',
    route: { view: 'inbox', artifact: diff.artifact.id },
    ...(await snap()),
  });

  // 6. Pickup.
  marks.push(Date.now());
  await maya.ack(diff.artifact.id, 'Reviewing now.');
  steps.push({
    title: 'Pickup',
    caption: 'maya picks it up. The handoff leaves her inbox, and everyone in the space sees who took it and when.',
    route: { artifact: diff.artifact.id },
    ...(await snap()),
  });

  // 7. New version.
  marks.push(Date.now());
  const planV2Text = planText
    .replace('| 1 | bob / codex | in progress |', '| 1 | bob / codex | done, in review with maya |')
    .replace('| 2 | bob / codex | todo |', '| 2 | bob / codex | in progress |')
    .replace('- Rollback must be a flag flip, not a deploy', '- Rollback must be a flag flip, not a deploy\n- Redis session TTL matches the cookie max-age');
  if (planV2Text === planText) throw new Error('the sample plan changed; update the v2 edits in export-demo.mjs');
  const planV2 = await alice.publish({
    name: 'plans/auth-refactor.md',
    content: planV2Text,
    to: VIEWER.user,
    message: 'Step 1 landed, so the plan moved on. One new constraint.',
    tags: ['plan', 'auth'],
    parent: diff.artifact.id,
  });
  steps.push({
    title: 'New version',
    caption: 'Claude Code publishes version 2 of the plan to maya. Same name, next version; version 1 is kept.',
    route: { view: 'inbox', artifact: planV2.artifact.id },
    ...(await snap()),
  });

  // 8. Compare (no write; the same data, opened as a comparison).
  marks.push(Date.now());
  steps.push({
    title: 'Compare',
    caption: 'maya compares version 1 with version 2: what changed is marked line by line, without asking either agent.',
    route: { artifact: plan.artifact.id, compare: 2 },
    ...(await snap()),
  });
  marks.push(Date.now() + 1);

  // Spread the story over the last hour: a timestamp recorded during step k is moved to
  // STEP_MINUTES[k] (plus the milliseconds it was into the step). The page then shifts the
  // whole story so that its end is a minute before the visitor opened it.
  const base = Date.parse('2026-01-01T12:00:00.000Z');
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  let end = 0;
  const remap = (v) => {
    if (typeof v === 'string' && ISO.test(v)) {
      const t = Date.parse(v);
      let k = marks.findIndex((m, i) => i < marks.length - 1 && t >= m && t < marks[i + 1]);
      const minutes = k < 0 ? (t < marks[0] ? BEFORE_MINUTES : STEP_MINUTES[STEP_MINUTES.length - 1]) : STEP_MINUTES[k];
      const into = k < 0 ? 0 : t - marks[k];
      const moved = base + minutes * 60_000 + into;
      end = Math.max(end, moved);
      return new Date(moved).toISOString();
    }
    if (Array.isArray(v)) return v.map(remap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, remap(x)]));
    return v;
  };
  const replay = { format: 1, ...remap({ steps, bodies }) };
  replay.story_end = new Date(end).toISOString();

  await mkdir(out, { recursive: true });
  await copyFile(page, path.join(out, 'index.html'));
  await writeFile(path.join(out, 'replay.json'), `${JSON.stringify(replay)}\n`);
  // Cloudflare Pages headers: the same content policy the hub serves its UI with.
  await writeFile(
    path.join(out, '_headers'),
    [
      '/*',
      "  Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      '  X-Frame-Options: DENY',
      '  Referrer-Policy: no-referrer',
      '  X-Content-Type-Options: nosniff',
      '/replay.json',
      '  Cache-Control: no-cache',
      '',
    ].join('\n'),
  );

  const leaks = findLeaks(out, [token, made.read_token, hub.url, dir].filter(Boolean));
  if (leaks.length) throw new Error(`leak check failed:\n  ${leaks.join('\n  ')}`);
  const story = findStoryProblems(out);
  if (story.length) throw new Error(`story check failed:\n  ${story.join('\n  ')}`);
  const size = (await stat(path.join(out, 'replay.json'))).size;
  console.log(`export-demo: ${steps.length} steps, ${Object.keys(bodies).length} bodies, replay.json ${size} bytes -> ${path.relative(root, out) || out}`);
  console.log('leak check: ok; story check: ok (the handoff first)');
} catch (err) {
  failed = true;
  console.error(`export-demo: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
