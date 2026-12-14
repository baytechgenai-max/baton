#!/usr/bin/env node
// Record docs/demo.mp4 (and a compact docs/demo.gif) by driving the real hub web
// UI in Chrome against a throwaway hub. Needs Google Chrome and ffmpeg.
//
//   npm run build && npm run demo:video
//
// The video is assembled from Playwright's screen recording; a fake cursor and
// captions are injected into the page so the recording reads without narration.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HubClient } from 'baton-agent';
import { startHub } from 'baton-hub';
import { chromium } from 'playwright-core';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const out = path.join(root, 'docs');
const tmp = await mkdtemp(path.join(os.tmpdir(), 'baton-demo-video-'));
const videoDir = path.join(tmp, 'video');
await mkdir(videoDir, { recursive: true });
await mkdir(out, { recursive: true });

const sample = (file) => readFile(path.join(root, 'data', 'samples', file), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const hub = await startHub({ dataDir: path.join(tmp, 'hub'), port: 0 });
let browser;

try {
  // Seed the space the video opens: three people, three agents, three machines.
  const made = await HubClient.createSpace(hub.url, 'demo: auth refactor');
  const as = (user, agent, machine) => new HubClient({ hub: hub.url, token: made.token, user, agent, machine });
  const alice = as('alice', 'claude-code', 'alice-mbp');
  const bob = as('bob', 'codex', 'bob-linux');
  const ci = as('ci', 'cursor', 'build-01');
  const dana = as('dana', 'cursor', 'dana-pc');

  const plan = await alice.publish({
    name: 'plans/auth-refactor.md',
    content: await sample('plans/auth-refactor.md'),
    to: 'bob',
    message: 'Plan for the session store move. Can you take steps 1 and 2?',
    tags: ['plan', 'auth'],
  });
  await bob.ack(plan.artifact.id, 'On it, starting with step 1.');

  await bob.publish({
    name: 'review/session-store.diff',
    content: await sample('review/session-store.diff'),
    to: 'alice/claude-code',
    message: 'Step 1 is done. Please review before I touch the middleware.',
    tags: ['review', 'auth'],
    parent: plan.artifact.id,
  });

  const bench = await ci.publish({
    name: 'results/bench.csv',
    content: await sample('results/bench.csv'),
    to: '*',
    message: 'Nightly benchmark: memory vs redis session store.',
    tags: ['bench'],
  });
  await ci.publish({ name: 'results/bench.json', content: await sample('results/bench.json'), tags: ['bench'] });

  // A plan with two versions, for the "compare" scene.
  await alice.publish({
    name: 'plans/rollout.md',
    content: '# Rollout\n\n1. Ship behind the `redis_sessions` flag\n2. Watch p95 login latency for a day\n3. Enable for everyone\n',
    tags: ['plan'],
  });
  await alice.publish({
    name: 'plans/rollout.md',
    content:
      '# Rollout\n\n1. Ship behind the `redis_sessions` flag\n2. Watch p95 login latency for a day\n3. Enable for the internal team first\n4. Enable for everyone after a clean day\n',
    tags: ['plan'],
    message: 'Split step 3: internal first, then everyone.',
  });

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    recordVideo: { dir: videoDir, size: { width: 1280, height: 800 } },
  });
  const page = await context.newPage();
  const video = page.video();

  // Camera helpers: glide the (fake) cursor to a target before clicking.
  const center = async (locator) => {
    const box = await locator.boundingBox();
    if (!box) throw new Error('Target is not visible.');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const glide = async (x, y) => {
    await page.mouse.move(x, y, { steps: 20 });
    await sleep(180);
  };
  const click = async (locator) => {
    const { x, y } = await center(locator);
    await glide(x, y);
    await page.mouse.down();
    await sleep(110);
    await page.mouse.up();
    await sleep(420);
  };
  const caption = (text) =>
    page.evaluate((value) => {
      const el = document.getElementById('demo-caption');
      if (!el) return;
      el.textContent = value;
      el.classList.add('on');
    }, text);
  const hideCaption = () =>
    page.evaluate(() => document.getElementById('demo-caption')?.classList.remove('on'));

  await page.goto(made.invite_url);
  await page.waitForSelector('[data-role="artifact-item"]');

  // Draw the cursor, the caption pill and hit animations into the page.
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'demo-overlay-style';
    style.textContent = `
      #demo-cursor {
        position: fixed; left: -12px; top: -12px; width: 24px; height: 24px;
        border: 2px solid #fff; border-radius: 50%; background: rgba(79, 70, 229, 0.9);
        box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35); pointer-events: none;
        z-index: 2147483647; transform: translate(-100px, -100px);
        transition: transform 90ms linear, box-shadow 140ms ease;
      }
      #demo-cursor.down { box-shadow: 0 0 0 9px rgba(79, 70, 229, 0.25), 0 2px 12px rgba(0, 0, 0, 0.35); }
      #demo-caption {
        position: fixed; left: 50%; bottom: 24px; z-index: 2147483647;
        max-width: min(88vw, 900px); padding: 10px 20px; border-radius: 999px;
        background: rgba(17, 18, 24, 0.9); color: #fff;
        font: 600 15px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
        letter-spacing: 0.01em; text-align: center;
        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.28);
        opacity: 0; transform: translate(-50%, 10px);
        transition: opacity 260ms ease, transform 260ms ease;
        pointer-events: none;
      }
      #demo-caption.on { opacity: 1; transform: translate(-50%, 0); }
      #demo-end {
        position: fixed; inset: 0; z-index: 2147483646; display: grid; place-items: center;
        background: #fbfbfd; color: #1b1d22;
        font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif;
      }
      #demo-end .card { display: flex; flex-direction: column; align-items: center; gap: 16px; text-align: center; }
      #demo-end .mark {
        display: grid; place-items: center; width: 76px; height: 76px; border-radius: 22px;
        background: #4f46e5; color: #fff; font: 700 42px/1 system-ui, sans-serif;
      }
      #demo-end h1 { margin: 0; font-size: 46px; letter-spacing: -0.02em; }
      #demo-end p { margin: 0; color: #6b7280; font-size: 19px; }
      #demo-end code {
        padding: 11px 18px; border-radius: 11px; background: #16181d; color: #fff;
        font: 600 17px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
    `;
    document.head.append(style);
    const cursor = document.createElement('div');
    cursor.id = 'demo-cursor';
    document.body.append(cursor);
    window.addEventListener('mousemove', (event) => {
      cursor.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`;
    }, { passive: true });
    window.addEventListener('mousedown', () => cursor.classList.add('down'));
    window.addEventListener('mouseup', () => cursor.classList.remove('down'));
    const pill = document.createElement('div');
    pill.id = 'demo-caption';
    document.body.append(pill);
  });
  await page.mouse.move(640, 500, { steps: 2 });
  await sleep(500);

  await caption('One link opens the space. Nothing to install.');
  await sleep(2600);
  await caption('Every artifact records who made it, with which agent, on which machine.');
  await sleep(3000);

  // A handed-off plan, already picked up.
  await click(page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth-refactor.md' }));
  await page.waitForSelector('[data-role="detail"] .md h3');
  await sleep(500);
  await caption('Handoffs carry an addressee and a pickup record, not a lost chat message.');
  await sleep(3400);

  // A diff and a CSV, rendered in place.
  await click(page.locator('[data-role="artifact-row"]', { hasText: 'review/session-store.diff' }));
  await page.waitForSelector('[data-role="detail"] .diff .add');
  await sleep(600);
  await caption('Diffs are colourised. No download to read a review.');
  await sleep(2600);
  await click(page.locator('[data-role="artifact-row"]', { hasText: 'results/bench.csv' }));
  await page.waitForSelector('[data-role="detail"] table');
  await sleep(500);
  await caption('CSV, JSON, markdown, code and images render in place.');
  await sleep(2400);
  await hideCaption();

  // Two versions of one plan: show v1, compare it with v2.
  await click(page.locator('[data-role="artifact-row"]', { hasText: 'plans/rollout.md' }));
  await page.locator('[data-role="detail"] [data-role="version"]').first().waitFor();
  await click(page.locator('[data-role="detail"] [data-role="version"]', { hasText: 'v1' }));
  await page.locator('[data-role="detail"] .actions button', { hasText: 'Compare with v2' }).waitFor();
  await click(page.locator('[data-role="detail"] .actions button', { hasText: 'Compare with v2' }));
  await page.locator('[data-role="detail"] .diff .ln.add').first().waitFor();
  await sleep(600);
  await caption('Every version is kept. Compare exactly what changed.');
  await sleep(3400);

  // This viewer becomes a named person; the inbox holds their work.
  await click(page.locator('.who-edit'));
  await page.locator('.who-input').fill('pat');
  await click(page.locator('.who-form .btn', { hasText: 'Save' }));
  await page.locator('.who-edit .chip.user', { hasText: 'pat' }).waitFor();
  await sleep(400);
  await caption('You act as a person here, so pickups are attributed.');
  await sleep(2400);
  await click(page.locator('.tab', { hasText: 'For me' }));
  await page.locator('[data-role="artifact-row"]', { hasText: 'results/bench.csv' }).waitFor();
  await sleep(500);
  await caption('Work addressed to you lands here, broadcasts included.');
  await sleep(2800);
  await click(page.locator('[data-role="artifact-row"]', { hasText: 'results/bench.csv' }));
  await page.waitForSelector('[data-role="detail"] table');
  await click(page.locator('[data-role="detail"] .actions button', { hasText: 'Mark picked up' }));
  await page.waitForFunction(() => document.querySelector('.count')?.textContent === '');
  await sleep(500);
  await caption('Pick up what you take. Everyone can see it is handled.');
  await sleep(2600);
  await hideCaption();

  // Another machine hands over work while we watch; SSE makes it appear live.
  await dana.publish({
    name: 'tasks/migrate-endpoint.md',
    content:
      '# Migrate the /login endpoint\n\nWhile you are in the auth module:\n\n- [ ] Move the handler to `routes/login.ts`\n- [ ] Keep the response shape identical\n- [ ] Add one test per branch\n',
    to: 'pat',
    message: 'Small one while you are in there.',
    tags: ['task', 'auth'],
  });
  await page.locator('[data-role="artifact-row"]', { hasText: 'tasks/migrate-endpoint.md' }).waitFor({ timeout: 8000 });
  await sleep(900);
  await caption("A teammate's agent just handed you a task. It appeared live.");
  await sleep(2600);
  await click(page.locator('[data-role="artifact-row"]', { hasText: 'tasks/migrate-endpoint.md' }));
  await page.waitForSelector('[data-role="detail"] .md h3');
  await click(page.locator('[data-role="detail"] .actions button', { hasText: 'Mark picked up' }));
  await page.waitForFunction(() => document.querySelector('.count')?.textContent === '');
  await sleep(600);
  await caption('Picked up, under your name.');
  await sleep(2200);

  // End card.
  await page.evaluate(() => {
    const end = document.createElement('div');
    end.id = 'demo-end';
    end.innerHTML =
      '<div class="card">' +
      '<div class="mark">⇄</div>' +
      '<h1>Baton</h1>' +
      '<p>Pass artifacts between users, agents and machines.</p>' +
      '<code>npm run demo</code>' +
      '</div>';
    document.body.append(end);
  });
  await caption('Self-hosted · MIT · MCP · Claude Code, Codex, Cursor, VS Code');
  await sleep(3600);

  await context.close();
  const [file] = (await readdir(videoDir)).filter((f) => f.endsWith('.webm'));
  if (!file) throw new Error('Playwright did not write a recording.');
  const source = path.join(videoDir, file);

  // Transcode: mp4 for the README/video tag, GIF for people who will not click play.
  await run('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', source,
    '-vf', 'scale=1280:800:flags=lanczos,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-movflags', '+faststart',
    path.join(out, 'demo.mp4'),
  ]);
  await run('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', path.join(out, 'demo.mp4'),
    '-vf', 'fps=10,scale=760:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160[p];[b][p]paletteuse=dither=bayer:bayer_scale=4',
    '-loop', '0', path.join(out, 'demo.gif'),
  ]);

  const sizes = (await Promise.all(['demo.mp4', 'demo.gif'].map((f) => readFile(path.join(out, f))))).map((b) => (b.length / 1e6).toFixed(1));
  console.log(`recorded docs/demo.mp4 (${sizes[0]} MB) and docs/demo.gif (${sizes[1]} MB)`);
} finally {
  await browser?.close();
  await hub.close();
  await rm(tmp, { recursive: true, force: true });
}
