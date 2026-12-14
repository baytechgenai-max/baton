#!/usr/bin/env node
// Build the static, read-only web demo: the real web UI reading a recorded replay.
//
//   npm run build && npm run demo:static            # writes frontend/dist-demo/site/
//   node infra/export-demo.mjs [--out <dir>]
//
// It starts a throwaway hub, plays a short story against it through the real REST API
// (an agent publishes, another agent under a different machine label hands work to a person, she picks
// it up, a new version lands, she compares), and after each step saves what the web UI
// reads for that person: the listing, the inbox, version lists, full records and bodies.
// The result is replay.json next to the demo page (index.html, from `vite build --mode demo`).
// No token, hub address or local path is kept; check-demo.mjs scans the folder before it
// is declared done. The hub and its temporary data are removed on exit.
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHub } from 'baton-hub';
import { HubClient } from '../code/dist/index.js';
import { findLeaks } from './check-demo.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const out = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(root, 'frontend', 'dist-demo', 'site'));
const page = path.join(root, 'frontend', 'dist-demo', 'build', 'demo.html');

/** The person the replay is seen as. */
const VIEWER = { user: 'maya', agent: 'web', machine: 'browser' };
const LIST_LIMIT = 200;
const MAX_BYTES = 400_000;
/** Minutes before the end of the story at which each step happened (the recording takes milliseconds). */
const STEP_MINUTES = [-48, -31, -27, -9, -2];
const BEFORE_MINUTES = -60;

try {
  await stat(page);
} catch {
  console.error('export-demo: frontend/dist-demo/build/demo.html is missing. Run `npm run build:demo -w frontend` first.');
  process.exit(1);
}

const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-export-'));
const hub = await startHub({ dataDir: dir, port: 0 });
let failed = false;
try {
  const made = await HubClient.createSpace(hub.url, 'auth refactor');
  const token = made.token;
  const as = (user, agent, machine) => new HubClient({ hub: hub.url, token, user, agent, machine });
  const alice = as('alice', 'claude-code', 'alice-mbp');
  const bob = as('bob', 'codex', 'bob-linux');
  const maya = as(VIEWER.user, VIEWER.agent, VIEWER.machine);

  /** GET as the viewer, the way the web UI's rest-source asks. */
  const read = async (route) => {
    const res = await fetch(hub.url + route, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-baton-user': encodeURIComponent(VIEWER.user),
        'x-baton-agent': VIEWER.agent,
        'x-baton-machine': VIEWER.machine,
      },
    });
    if (!res.ok) throw new Error(`GET ${route}: HTTP ${res.status}`);
    return res.json();
  };

  const bodies = {};
  /** What the web UI would read after a step. */
  const snap = async () => {
    const enc = encodeURIComponent;
    const [space, list, inbox] = await Promise.all([read('/v1/space'), read(`/v1/artifacts?limit=${LIST_LIMIT}&q=`), read('/v1/inbox')]);
    const history = {};
    const records = {};
    for (const name of new Set([...list.artifacts, ...inbox.artifacts].map((a) => a.name))) {
      history[name] = (await read(`/v1/history?name=${enc(name)}`)).versions;
      for (const v of history[name]) {
        const { content, truncated, content_base64, ...record } = (await read(`/v1/artifacts/${enc(v.id)}?content=1&max_bytes=${MAX_BYTES}`)).artifact;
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

  // 1. Publish.
  marks.push(Date.now());
  const planText = await sample('plans/auth-refactor.md');
  const plan = await alice.publish({ name: 'plans/auth-refactor.md', content: planText, message: 'Plan for moving sessions out of process memory.', tags: ['plan', 'auth'] });
  steps.push({
    title: 'Publish',
    caption: 'Claude Code on alice-mbp publishes the plan. Every artifact records the person, the agent and the machine it came from.',
    route: { artifact: plan.artifact.id },
    ...(await snap()),
  });

  // 2. Addressed handoff.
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
    title: 'Handoff',
    caption: 'Codex, under the machine label bob-linux, hands its diff to maya by name. It lands in her "For me" inbox.',
    route: { view: 'inbox', artifact: diff.artifact.id },
    ...(await snap()),
  });

  // 3. Pickup.
  marks.push(Date.now());
  await maya.ack(diff.artifact.id, 'Reviewing now.');
  steps.push({
    title: 'Pickup',
    caption: 'maya picks it up. The handoff leaves her inbox, and everyone in the space sees who took it and when.',
    route: { artifact: diff.artifact.id },
    ...(await snap()),
  });

  // 4. New version.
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

  // 5. Compare (no write; the same data, opened as a comparison).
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
  const size = (await stat(path.join(out, 'replay.json'))).size;
  console.log(`export-demo: ${steps.length} steps, ${Object.keys(bodies).length} bodies, replay.json ${size} bytes -> ${path.relative(root, out) || out}`);
  console.log('leak check: ok');
} catch (err) {
  failed = true;
  console.error(`export-demo: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
