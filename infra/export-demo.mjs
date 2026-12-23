#!/usr/bin/env node
// Build the static, read-only web demo: the real web UI reading a recorded replay.
//
//   npm run build && npm run demo:static            # writes frontend/dist-demo/site/
//   node infra/export-demo.mjs [--out <dir>]
//
// It records two stories, each step with the real CLI or the real REST API.
//
// 1. The handoff the README leads with, on one machine with no hub (as `npm run try` does): a
//    scratch git project with uncommitted edits and a synthetic Claude Code session transcript for
//    it (no real agent, no account), then `baton handoff --from-session` (the brief the sender
//    reviews; nothing is kept), the same with --yes (kept in the project's .git/baton/, for codex),
//    and `baton resume` in the same folder (checked in place, the AGENTS.md brief, the pickup). No
//    hub is running yet. After each step it also runs `baton resume --list`, which shows what the
//    repository keeps: these steps have no web UI to show.
// 2. A teammate's machine, through a hub (a throwaway one, started after story 1): `baton handoff
//    --from-session --yes`, now to bob's Codex in the space, and bob's `baton resume handoff/main`
//    in his own clone under another machine label. Then the space under it, through the real REST
//    API: a plan, a diff handed to a person, her pickup, a new version, a comparison.
// Each CLI step keeps the command and what it printed, word for word.
//
// After each hub step it saves what the web UI reads for the viewer: the listing, the inbox,
// version lists, full records and bodies. The result is replay.json next to the demo page
// (index.html, from `vite build --mode demo`). No token, hub address or local path is kept;
// check-demo.mjs scans the folder (and checks the story opens on the no-hub handoff) before it is
// declared done. The hub and its temporary data are removed on exit.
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

/** Who the replay is seen as: alice in the hub handoff (her own), maya in the space under it. */
const ALICE = { user: 'alice', agent: 'web', machine: 'alice-mbp' };
const VIEWER = { user: 'maya', agent: 'web', machine: 'browser' };
/** The handoff notes alice writes, and the repository her project says it came from. */
const NOTE = 'GREETING should override the default greeting; test.js is still red.';
const TEAM_NOTE = 'For bob: the empty GREETING case is still open.';
const REMOTE = 'https://git.example.com/alice/greeter.git';
const LIST_LIMIT = 200;
const MAX_BYTES = 400_000;
/** Minutes before the end of the story at which each step happened (the recording takes milliseconds). */
const STEP_MINUTES = [-58, -57, -55, -41, -33, -20, -12, -4, -2];
const BEFORE_MINUTES = -60;

try {
  await stat(page);
  await stat(cli);
} catch {
  console.error('export-demo: frontend/dist-demo/build/demo.html or code/dist/cli.js is missing. Run `npm run build` and `npm run build:demo -w frontend` first.');
  process.exit(1);
}

const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-')));
/** The hub, started only for the second story: the first runs with none. */
let hub;
const secrets = [dir];
let failed = false;
try {
  const marks = [];
  const steps = [];
  const sample = (file) => readFile(path.join(root, 'data', 'samples', file), 'utf8');

  // Story 1: the handoff on one machine, with the real CLI on a synthetic session and no hub.
  const sandbox = path.join(dir, 'sandbox');
  const env = {
    ...process.env,
    BATON_CONFIG: path.join(sandbox, 'baton', 'config.json'),
    BATON_USER: 'alice',
    BATON_MACHINE: 'alice-mbp',
    CLAUDE_CONFIG_DIR: path.join(sandbox, 'claude'),
    CODEX_HOME: path.join(sandbox, 'codex'),
    BATON_CURSOR_DIR: path.join(sandbox, 'cursor'),
    GEMINI_CLI_HOME: path.join(sandbox, 'gemini'),
  XDG_DATA_HOME: path.join(sandbox, 'data'),
  COPILOT_HOME: path.join(sandbox, 'copilot'),
  BATON_CLINE_DIR: path.join(sandbox, 'cline'),
  BATON_AIDER_HOME: path.join(sandbox, 'aider-home'),
  BATON_ROO_DIR: path.join(sandbox, 'roo'),
  BATON_KILO_DIR: path.join(sandbox, 'kilo'),
  BATON_ZED_DIR: path.join(sandbox, 'zed'),
  BATON_VSCODE_DIR: path.join(sandbox, 'vscode'),
  BATON_GOOSE_DIR: path.join(sandbox, 'goose'),
  CONTINUE_GLOBAL_DIR: path.join(sandbox, 'continue'),
  BATON_QWEN_DIR: path.join(sandbox, 'qwen'),
  BATON_CRUSH_DIR: path.join(sandbox, 'crush'),
  BATON_AMAZONQ_DIR: path.join(sandbox, 'amazonq'),
  BATON_KIMI_DIR: path.join(sandbox, 'kimi'),
  BATON_CODEWHALE_DIR: path.join(sandbox, 'codewhale'),
  BATON_FREEHAND_DIR: path.join(sandbox, 'freehand'),
  BATON_FORGE_DIR: path.join(sandbox, 'forge'),
  BATON_OPENHANDS_DIR: path.join(sandbox, 'openhands'),
  BATON_VIBE_DIR: path.join(sandbox, 'vibe'),
  INTERPRETER_HOME: path.join(sandbox, 'openinterpreter'),
  BATON_CODEBUFF_DIR: path.join(sandbox, 'codebuff'),
    BATON_DEEPCODE_DIR: path.join(sandbox, 'deepcode'),
  BATON_MIMOCODE_DIR: path.join(sandbox, 'mimocode'),
  // oh-my-pi's agent folder (~/.omp/agent, $PI_CONFIG_DIR / $PI_CODING_AGENT_DIR / a profile): the scratch one, via our own override.
  BATON_OMP_DIR: path.join(sandbox, 'omp'),
  BATON_PI_DIR: path.join(sandbox, 'pi'),
  // Janus's agent dir (~/.janus/agent, $JANUS_CODING_AGENT_DIR, $JANUS_HOME/agent): the scratch one, via our own override.
  BATON_JANUS_DIR: path.join(sandbox, 'janus'),
  BATON_REASONIX_DIR: path.join(sandbox, 'reasonix'),
  BATON_QODER_DIR: path.join(sandbox, 'qoder'),
  BATON_QODERCN_DIR: path.join(sandbox, 'qodercn'),
  BATON_DROID_DIR: path.join(sandbox, 'droid'),
  BATON_DEVIN_DIR: path.join(sandbox, 'devin'),
  BATON_DEVIN_CONFIG_DIR: path.join(sandbox, 'devin-config'),
  // jcode's home (~/.jcode, $JCODE_HOME): the scratch one, via our own override.
  BATON_JCODE_DIR: path.join(sandbox, 'jcode'),
    GIT_CONFIG_GLOBAL: path.join(sandbox, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.com',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.com',
  };
  // No hub is set up for story 1 (no BATON_HUB, no saved config); the agent is read from the session
  // and from who runs `resume`, not from the shell this runs in.
  for (const name of ['BATON_HUB', 'BATON_TOKEN', 'BATON_PIN', 'BATON_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'GEMINI_CLI', 'OPENCODE', 'OPENCODE_DB', 'COPILOT_CLI', 'XDG_STATE_HOME', 'CLINE_DIR', 'AIDER_CHAT_HISTORY_FILE', 'ROO_ACTIVE', 'KILO', 'KILO_DB', 'GOOSE_PATH_ROOT', 'QWEN_HOME', 'QWEN_RUNTIME_DIR', 'QWEN_CODE', 'CRUSH_DATA_DIR', 'CRUSH_GLOBAL_DATA', 'CRUSH_GLOBAL_CONFIG', 'CRUSH', 'AGENT', 'AI_AGENT', 'KIMI_SHARE_DIR', 'INTERPRETER_HOME', 'BATON_OI_DIR', 'CODEWHALE_HOME', 'CODEWHALE_MCP_CONFIG', 'DEEPSEEK_MCP_CONFIG', 'CODEWHALE_AGENT_PROJECT', 'CODEWHALE_AGENT_THREAD_ID', 'CODEWHALE_AGENT_POSTURE', 'CODEWHALE_AGENT_TURN_ID', 'CODEWHALE_AGENT_TOOL_CALL_ID', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'OPENHANDS_CONVERSATIONS_DIR', 'OPENHANDS_PERSISTENCE_DIR', 'OH_CONVERSATIONS_PATH', 'OH_CANVAS_SAFE_STATE_DIR', 'VIBE_HOME', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'FREEBUFF_CONFIG_DIR', 'NEXT_PUBLIC_CB_ENVIRONMENT', 'MIMOCODE_HOME', 'MIMOCODE_DB', 'MIMOCODE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'OMP_PROFILE', 'PI_PROFILE', 'PI_CODING_AGENT', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'JCODE_HOME', 'JCODE_SESSION_ID']) delete env[name];
  const exec = (file, args, cwd, extra = {}) =>
    new Promise((resolve) => {
      execFile(file, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
      });
    });
  const git = async (cwd, ...args) => {
    const r = await exec('git', args, cwd);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  };
  const project = path.join(sandbox, 'greeter');
  /**
   * Run `baton <args>` in `cwd` (alice's project unless named) with `extra` environment; keep the
   * command and what it printed, as the terminal showed it, and the machine label it ran under.
   */
  const baton = async (args, { stream = 'both', expect, cwd = project, extra = {} }) => {
    const r = await exec(process.execPath, [cli, ...args], cwd, extra);
    if (!expect(r)) throw new Error(`\`baton ${args.join(' ')}\` did not do what it should (exit ${r.code}):\n${r.stderr}${r.stdout}`);
    const output = (stream === 'stdout' ? [r.stdout] : [r.stderr, r.stdout]).filter((x) => x.trim()).join('\n').trimEnd();
    const shown = args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    const machine = extra.BATON_MACHINE ?? env.BATON_MACHINE;
    return { cwd: path.basename(cwd), machine, command: `baton ${shown}`, output, ...(r.code ? { exit: r.code } : {}), ...(stream === 'stdout' ? { stream } : {}) };
  };
  /** What the repository keeps after a no-hub step, as `baton resume --list` prints it. */
  const kept = (expect) => baton(['resume', '--list'], { stream: 'stdout', expect: (r) => r.code === 0 && expect.test(r.stdout) });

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

  // 1. The brief, as the sender reviews it. Without --yes (and no terminal to answer in) nothing is kept.
  marks.push(Date.now());
  const review = await baton(['handoff', '--from-session', '-m', NOTE], { expect: (r) => r.code !== 0 && /## Session brief/.test(r.stderr) && /Nothing handed off/.test(r.stderr) });
  steps.push({
    title: 'Brief',
    caption: "Claude Code stopped halfway in alice's greeter/ folder. No hub, no daemon: baton handoff --from-session reads the session and shows her the brief (the plan, the files changed, the command that last failed, the open question) before anything is kept.",
    terminal: review,
    store: await kept(/^No handoff in this repository yet/),
  });

  // 2. Kept: the brief and the state of the uncommitted code, in .git/baton/, addressed to codex.
  marks.push(Date.now());
  const sent = await baton(['handoff', '--from-session', '--yes', '-m', NOTE], {
    stream: 'stdout',
    expect: (r) => r.code === 0 && /Handed off, in this repository \(no hub\): handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: codex/.test(r.stdout) && /\.git\/baton\//.test(r.stdout),
  });
  steps.push({
    title: 'Handoff',
    caption: 'She says yes. The brief and her uncommitted code are kept in the repository, in .git/baton/ (never committed), for codex. Nothing is sent anywhere: no hub is running.',
    terminal: sent,
    store: await kept(/^handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: codex \| waiting$/m),
  });

  // 3. Codex resumes in the same folder: nothing rebuilt, the brief as AGENTS.md, the pickup recorded.
  marks.push(Date.now());
  const resumed = await baton(['resume'], {
    stream: 'stdout',
    expect: (r) =>
      r.code === 0 && /in place/.test(r.stdout) && /byte for byte/.test(r.stdout) && /Pickup recorded as alice\/codex@alice-mbp in this repository \(no hub\)/.test(r.stdout) && /# AGENTS\.md: handoff from a Claude Code session/.test(r.stdout),
  });
  steps.push({
    title: 'Resume',
    caption: "Codex runs baton resume in the same folder: the files are checked byte for byte (nothing is rebuilt), it gets the brief as an AGENTS.md block, and the pickup is recorded in the repository, where alice's Claude Code sees it.",
    terminal: resumed,
    store: await kept(/^handoff\/main v1 .*\| to: codex \| picked up by alice\/codex@alice-mbp/m),
  });

  // Story 2: a teammate's machine, through a hub. `baton up` would start one; a throwaway hub stands in.
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  const made = await HubClient.createSpace(hub.url, 'demo team');
  const token = made.token;
  secrets.push(token, made.read_token, hub.url);
  const withHub = { BATON_HUB: hub.url, BATON_TOKEN: token };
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

  // 4. The same command, with a hub set up: the brief and the code go to the space, for bob's Codex.
  marks.push(Date.now());
  const toBob = await baton(['handoff', '--from-session', '--yes', '--to-user', 'bob', '-m', TEAM_NOTE], {
    stream: 'stdout',
    extra: withHub,
    expect: (r) => r.code === 0 && /Handed off: handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: bob\/codex/.test(r.stdout),
  });
  const handoff = (await read('/v1/history?name=handoff%2Fmain', ALICE)).versions[0];
  steps.push({
    title: 'To a teammate',
    caption: "For a teammate's machine, alice sets up a hub once (baton up). The same command now puts the brief and her uncommitted code in the team's space, for bob's Codex.",
    terminal: toBob,
    route: { artifact: handoff.id },
    ...(await snap(ALICE)),
  });

  // 5. Bob, on his own machine and in his own clone, resumes it: rebuilt on a branch and checked.
  marks.push(Date.now());
  const bobDir = path.join(sandbox, 'bob');
  const bobProject = path.join(bobDir, 'greeter');
  await mkdir(bobDir, { recursive: true });
  await git(bobDir, 'clone', '--quiet', origin, bobProject);
  await git(bobProject, 'remote', 'set-url', 'origin', REMOTE);
  const bobEnv = { ...withHub, BATON_USER: 'bob', BATON_MACHINE: 'bob-linux', GIT_AUTHOR_NAME: 'bob', GIT_AUTHOR_EMAIL: 'bob@example.com', GIT_COMMITTER_NAME: 'bob', GIT_COMMITTER_EMAIL: 'bob@example.com' };
  const bobResumed = await baton(['resume', 'handoff/main'], {
    stream: 'stdout',
    cwd: bobProject,
    extra: bobEnv,
    expect: (r) =>
      r.code === 0 &&
      /Resumed handoff\/main v1 from alice\/claude-code@alice-mbp on branch/.test(r.stdout) &&
      /matches the sender's byte for byte/.test(r.stdout) &&
      /Acknowledged as bob\/codex@bob-linux/.test(r.stdout) &&
      /# AGENTS\.md: handoff from a Claude Code session/.test(r.stdout),
  });
  steps.push({
    title: "Bob's machine",
    caption: "On bob-linux, in bob's own clone, Codex runs baton resume handoff/main: her code is rebuilt on a branch and checked byte for byte, it gets the same brief, and alice sees the pickup in the space.",
    terminal: bobResumed,
    route: { artifact: handoff.id },
    ...(await snap(ALICE)),
  });

  // 6. The space under it: a plan, and a diff addressed to a person.
  marks.push(Date.now());
  const planText = await sample('plans/auth-refactor.md');
  const plan = await alice.publish({ name: 'plans/auth-refactor.md', content: planText, message: 'Plan for moving sessions out of process memory.', tags: ['plan', 'auth'] });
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
    caption: 'Under the handoff is a shared space for people and agents, each artifact marked with its person, agent and machine. Claude Code on alice-mbp publishes a plan; Codex on bob-linux hands its diff to maya by name, into her "For me" inbox.',
    route: { view: 'inbox', artifact: diff.artifact.id },
    ...(await snap()),
  });

  // 7. Pickup.
  marks.push(Date.now());
  await maya.ack(diff.artifact.id, 'Reviewing now.');
  steps.push({
    title: 'Pickup',
    caption: 'maya picks it up. The handoff leaves her inbox, and everyone in the space sees who took it and when.',
    route: { artifact: diff.artifact.id },
    ...(await snap()),
  });

  // 8. New version.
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

  // 9. Compare (no write; the same data, opened as a comparison).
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

  const leaks = findLeaks(out, secrets.filter(Boolean));
  if (leaks.length) throw new Error(`leak check failed:\n  ${leaks.join('\n  ')}`);
  const story = findStoryProblems(out);
  if (story.length) throw new Error(`story check failed:\n  ${story.join('\n  ')}`);
  const size = (await stat(path.join(out, 'replay.json'))).size;
  console.log(`export-demo: ${steps.length} steps, ${Object.keys(bodies).length} bodies, replay.json ${size} bytes -> ${path.relative(root, out) || out}`);
  console.log('leak check: ok; story check: ok (the no-hub handoff first, then the hub)');
} catch (err) {
  failed = true;
  console.error(`export-demo: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
