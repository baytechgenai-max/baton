#!/usr/bin/env node
// Real-browser check of the static, read-only demo (frontend/dist-demo/site, made by
// `npm run demo:static` at the repo root). Needs Google Chrome.
//
//   npm run test:demo -w frontend                      # the local build
//   node e2e/demo.e2e.mjs --url https://<deployed>/     # a deployed copy
//   ... --shots <dir>                                   # also save a PNG per step
//
// Each step opens as a deep link (?step=N&play=0) and is checked through the gallery's
// data-role contract: the right artifact open, the inbox count, the pickup record, the
// compare bar, and no write action anywhere. The intro above the replay (what Baton is,
// what the replay is, how to get it) is checked at 1280 px and at 390 px, light and dark. It also checks that the page makes no
// request outside its own origin and that autoplay reaches step 2 by itself.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const site = path.join(here, '..', 'dist-demo', 'site');
const shots = arg('--shots');
let server;
let base = arg('--url');

if (!base) {
  try {
    await stat(path.join(site, 'replay.json'));
  } catch {
    console.error('demo e2e: frontend/dist-demo/site is missing. Run `npm run build && npm run demo:static` at the repo root.');
    process.exit(1);
  }
  const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json' };
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!['index.html', 'replay.json'].includes(name)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(name)] });
    createReadStream(path.join(site, name)).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
}
const origin = new URL(base).origin;

const problems = [];
const foreign = [];
let browser;
try {
  if (shots) await mkdir(shots, { recursive: true });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:')) foreign.push(u);
  });

  const open = async (step) => {
    await page.goto(`${base}?step=${step}&play=0`);
    await page.waitForSelector(`body[data-step="${step}"]`);
    await page.waitForSelector('[data-role="artifact-item"]');
    await page.waitForSelector('[data-role="detail-title"]');
  };
  const text = async (sel) => ((await page.locator(sel).first().textContent()) ?? '').trim();
  const inbox = async () => text('[data-role="inbox-count"]');
  const noWrites = async (step) => {
    for (const action of ['pickup', 'share']) {
      assert.equal(await page.locator(`[data-action="${action}"]`).count(), 0, `step ${step}: no ${action} button in a read-only demo`);
    }
  };
  const shot = async (step) => {
    if (shots) await page.screenshot({ path: path.join(shots, `demo-step-${step}.png`) });
  };

  // 0. The intro says what Baton is, what the replay is, and how to get it, before the replay.
  const intro = async (where) => {
    const box = page.locator('[data-role="demo-intro"]');
    assert.ok(await box.isVisible(), `${where}: the intro is visible`);
    const said = (await box.innerText()).replace(/\s+/g, ' ');
    assert.match(said, /Baton is a self-hosted handoff space where people and coding agents publish work, hand it to someone, and see who picked it up\./, `${where}: says what Baton is`);
    assert.match(said, /read-only replay of a scripted story recorded from a real Baton hub on one machine/, `${where}: says what the replay is`);
    assert.match(said, /Agent and machine names are labels\./, `${where}: names are labels`);
    assert.match(said, /How to get it: you run your own hub from source: Baton on GitHub\. Not on npm yet\./, `${where}: says how to get it`);
    assert.doesNotMatch(said, /npm (i|install)\b|npx /, `${where}: no install line before there is a package`);
    const top = await box.boundingBox();
    const bar = await page.locator('[data-role="replay"]').boundingBox();
    assert.ok(top && bar && top.y < bar.y, `${where}: the intro sits above the replay`);
    assert.ok(top.y + top.height <= page.viewportSize().height, `${where}: the intro fits in the first screen`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${where}: no sideways scroll (${wide}px too wide)`);
  };
  await open(1);
  await intro('desktop');
  // At phone width the gallery shows the open artifact alone (the list is one tap back).
  const openPhone = async (query) => {
    await page.goto(`${base}?step=1&play=0${query}`);
    await page.waitForSelector('body[data-step="1"]');
    await page.waitForSelector('[data-role="detail-title"]');
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await openPhone('');
  await intro('390px');
  if (shots) await page.screenshot({ path: path.join(shots, 'demo-phone.png') });
  await openPhone('&theme=dark');
  await intro('390px dark');
  if (shots) await page.screenshot({ path: path.join(shots, 'demo-phone-dark.png') });
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Publish: the plan, with its provenance.
  await open(1);
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);
  assert.match(await text('[data-role="detail-title"]'), /plans\/auth-refactor\.md/);
  assert.match(await text('[data-role="detail"]'), /alice/);
  assert.match(await text('[data-role="detail"]'), /claude-code/);
  assert.match(await text('[data-role="detail"]'), /alice-mbp/);
  assert.match(await text('[data-role="replay-caption"]'), /publishes the plan/);
  await noWrites(1);
  await shot(1);

  // 2. Handoff: in maya's inbox, from another agent on another machine.
  await open(2);
  assert.equal(await inbox(), '1');
  assert.match(await text('[data-role="detail-title"]'), /review\/session-store\.diff/);
  assert.match(await text('[data-role="detail"]'), /bob-linux/);
  assert.match(await text('[data-role="detail"]'), /maya/);
  await noWrites(2);
  await shot(2);

  // 3. Pickup: out of the inbox, the pickup record shown.
  await open(3);
  assert.equal(await page.locator('[data-role="inbox-count"]:visible').count(), 0, 'inbox count hidden once empty');
  await page.waitForSelector('[data-role="ack"]');
  assert.match(await text('[data-role="ack"]'), /maya/);
  await noWrites(3);
  await shot(3);

  // 4. New version: v2 handed to maya.
  await open(4);
  assert.equal(await inbox(), '1');
  assert.match(await text('[data-role="detail-title"]'), /v2/);
  await page.waitForSelector('[data-role="version-bar"]');
  await noWrites(4);
  await shot(4);

  // 5. Compare: v1 (an older version, opened by id) against v2, the new line marked as added.
  await open(5);
  await page.waitForSelector('[data-role="compare-bar"]');
  assert.match(await text('[data-role="compare-bar"]'), /v1 → v2/);
  assert.match(await text('[data-role="detail-title"]'), /v1/);
  const added = page.locator('[data-role="detail-body"] .add', { hasText: 'Redis session TTL matches the cookie max-age' });
  assert.equal(await added.count(), 1, 'the new constraint is marked as added');
  await noWrites(5);
  await shot(5);

  // Back and Next move through the story; the controls say where the ends are.
  await page.click('[data-action="replay-prev"]');
  await page.waitForSelector('body[data-step="4"]');
  assert.equal(await page.locator('[data-action="replay-next"]').isDisabled(), false);
  await page.click('[data-step="0"]');
  await page.waitForSelector('body[data-step="1"]');
  assert.equal(await page.locator('[data-action="replay-prev"]').isDisabled(), true);

  // Autoplay: a plain visit plays on to step 2 by itself (4 s per step).
  await page.goto(base);
  await page.waitForSelector('body[data-step="1"]');
  await page.waitForSelector('body[data-step="2"]', { timeout: 15_000 });
  await page.waitForSelector('[data-role="detail-title"]');

  // The recording reads as recent, whenever it is opened.
  await open(5);
  assert.doesNotMatch(await text('[data-role="gallery"]'), /days? ago|months? ago|years? ago/);

  assert.deepEqual(foreign, [], 'the demo requests nothing outside its own origin');
  assert.deepEqual(problems, []);
  console.log(`demo e2e: ok (${base.startsWith('http://127.0.0.1') ? 'local build' : base})`);
} catch (err) {
  console.error(problems.length ? `${err.stack ?? err}\n${problems.join('\n')}` : err);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.close();
}
