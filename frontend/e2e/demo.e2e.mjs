#!/usr/bin/env node
// Real-browser check of the static, read-only demo (frontend/dist-demo/site, made by
// `npm run demo:static` at the repo root). Needs Google Chrome.
//
//   npm run test:demo -w frontend                      # the local build
//   node e2e/demo.e2e.mjs --url https://<deployed>/     # a deployed copy
//   ... --shots <dir>                                   # also save a PNG per step
//
// Each step opens as a deep link (?step=N&play=0) and is checked through the data-role
// contract. Steps 1-3 are the handoff the README leads with, recorded from the real CLI: the
// brief the sender reviews (plan, files changed, a failing command, an open question; nothing
// sent yet), the handoff in the space from alice/claude-code to codex, and Codex's resume with
// its AGENTS.md brief and the pickup. Steps 4-8 are the space under it: the right artifact open,
// the inbox count, the pickup record, the compare bar. No write action anywhere. The intro above
// the replay must say what the README's first screen says (read from README.md) and is checked
// at 1280 px and at 390 px, light and dark, where the handoff's terminal must start in the first
// screen. It also checks that the page makes no request outside its own origin and that autoplay
// reaches step 2 by itself.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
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

// The README's first screen: the bold opening line and the sentences after it, up to "Try it first".
const readme = await readFile(path.join(here, '..', '..', 'README.md'), 'utf8');
const lead = /^\*\*(.+?)\*\* (.+)$/m.exec(readme);
if (!lead) throw new Error('README.md has no bold opening line to compare the demo intro with');
const squash = (t) => t.replace(/\s+/g, ' ').trim();
const readmeTitle = squash(lead[1]);
const readmeWhat = squash(lead[2]);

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

  const open = async (step, { empty = false } = {}) => {
    await page.goto(`${base}?step=${step}&play=0`);
    await page.waitForSelector(`body[data-step="${step}"]`);
    if (empty) return;
    await page.waitForSelector('[data-role="artifact-item"]');
    await page.waitForSelector('[data-role="detail-title"]');
  };
  const terminal = async () => ({
    command: (await text('[data-role="replay-terminal"] [data-role="terminal-command"]')).replace(/^\$ /, ''),
    output: await text('[data-role="replay-terminal"] [data-role="terminal-output"]'),
  });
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

  // 0. The intro says what the README's first screen says, what the replay is, and how to get it, before the replay.
  const intro = async (where) => {
    const box = page.locator('[data-role="demo-intro"]');
    assert.ok(await box.isVisible(), `${where}: the intro is visible`);
    const said = squash(await box.innerText());
    const title = squash(await page.locator('.demo-intro-title').innerText());
    assert.ok(title.endsWith(readmeTitle), `${where}: the headline is the README's first line ("${readmeTitle}"), got "${title}"`);
    assert.equal(squash(await page.locator('[data-role="demo-intro-what"]').innerText()), readmeWhat, `${where}: the next sentences are the README's`);
    assert.match(said, /read-only replay of the real baton handoff --from-session and baton resume on a sample Claude Code session, recorded from a real hub/, `${where}: says what the replay is`);
    assert.match(said, /names are labels/, `${where}: names are labels`);
    assert.match(said, /How to get it: clone Baton on GitHub and run npm run try: the same handoff on your machine, in a sandbox\. Not on npm yet\./, `${where}: says how to get it`);
    assert.doesNotMatch(said, /npm (i|install)\b|npx /, `${where}: no install line before there is a package`);
    const top = await box.boundingBox();
    const bar = await page.locator('[data-role="replay"]').boundingBox();
    assert.ok(top && bar && top.y < bar.y, `${where}: the intro sits above the replay`);
    assert.ok(top.y + top.height <= page.viewportSize().height, `${where}: the intro fits in the first screen`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${where}: no sideways scroll (${wide}px too wide)`);
    // The handoff is the first thing on screen: its terminal starts within the first screen.
    const term = await page.locator('[data-role="replay-terminal"]').boundingBox();
    assert.ok(term && term.y + 80 <= page.viewportSize().height, `${where}: the handoff's terminal starts in the first screen (top ${term?.y})`);
  };
  await open(1, { empty: true });
  await intro('desktop');
  // At phone width the gallery shows the open artifact alone (the list is one tap back).
  const openPhone = async (query) => {
    await page.goto(`${base}?step=1&play=0${query}`);
    await page.waitForSelector('body[data-step="1"]');
    await page.waitForSelector('[data-role="replay-terminal"]');
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await openPhone('');
  await intro('390px');
  if (shots) await page.screenshot({ path: path.join(shots, 'demo-phone.png') });
  await openPhone('&theme=dark');
  await intro('390px dark');
  if (shots) await page.screenshot({ path: path.join(shots, 'demo-phone-dark.png') });
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. The brief, as the sender reviews it: the real `baton handoff --from-session`, nothing sent yet.
  await open(1, { empty: true });
  let t = await terminal();
  assert.match(t.command, /^baton handoff --from-session -m /);
  assert.doesNotMatch(t.command, /--yes/);
  assert.match(t.output, /Brief from your Claude Code session \w{8} .*, for codex:/);
  assert.match(t.output, /\*\*Plan\*\* \(from TodoWrite\):[\s\S]*- \[~\] Update test\.js for the new default/, 'the plan, with the step in progress');
  assert.match(t.output, /\*\*Files the session changed:\*\*[\s\S]*`greet\.js` \(edited\)[\s\S]*`NOTES\.md` \(created\)/, 'the files changed');
  assert.match(t.output, /\*\*Commands whose last run failed:\*\*[\s\S]*`node test\.js` \(exit 1\)/, 'the last failing command');
  assert.match(t.output, /\*\*Open questions the agent asked:\*\*[\s\S]*Should GREETING be empty-string aware\?/, 'the open question');
  assert.match(t.output, /Nothing published/, 'nothing is sent before the yes');
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 0, 'the space is still empty');
  assert.match(await text('[data-role="replay-caption"]'), /shows her the brief/);
  await noWrites(1);
  await shot(1);

  // 2. Sent: in the space as a handoff from alice/claude-code to codex.
  await open(2);
  t = await terminal();
  assert.match(t.command, /^baton handoff --from-session --yes -m /);
  assert.match(t.output, /Handed off: handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: codex/);
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);
  assert.match(await text('[data-role="detail-title"]'), /handoff\/main/);
  const detail2 = await text('[data-role="detail"]');
  for (const bit of ['alice', 'claude-code', 'alice-mbp', 'codex', 'Session brief']) assert.ok(detail2.includes(bit), `step 2: the handoff shows ${bit}`);
  assert.equal(await page.locator('[data-role="ack"]').count(), 0, 'not picked up yet');
  await noWrites(2);
  await shot(2);

  // 3. Codex resumes it in the same folder: the AGENTS.md brief it reads, the acknowledgement, the pickup in the space.
  await open(3);
  t = await terminal();
  assert.equal(t.command, 'baton resume handoff/main');
  assert.match(t.output, /Picked up handoff\/main v1 from alice\/claude-code@alice-mbp in place/);
  assert.match(t.output, /Acknowledged as alice\/codex@alice-mbp, so alice\/claude-code@alice-mbp sees the pickup\./);
  assert.match(t.output, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(t.output, /## Plan[\s\S]*2\. \[in_progress\] Update test\.js for the new default/);
  assert.match(t.output, /`node test\.js` \(exit 1\)/);
  await page.waitForSelector('[data-role="ack"]');
  assert.match(await text('[data-role="ack"]'), /codex/);
  await noWrites(3);
  await shot(3);

  // 4. Publish: the plan, with its provenance.
  await open(4);
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 2, 'the plan joins the handoff in the space');
  assert.match(await text('[data-role="detail-title"]'), /plans\/auth-refactor\.md/);
  assert.match(await text('[data-role="detail"]'), /alice/);
  assert.match(await text('[data-role="detail"]'), /claude-code/);
  assert.match(await text('[data-role="detail"]'), /alice-mbp/);
  assert.match(await text('[data-role="replay-caption"]'), /publishes a plan/);
  await noWrites(4);
  await shot(4);

  // 5. To a person: in maya's inbox, from another agent on another machine.
  await open(5);
  assert.equal(await inbox(), '1');
  assert.match(await text('[data-role="detail-title"]'), /review\/session-store\.diff/);
  assert.match(await text('[data-role="detail"]'), /bob-linux/);
  assert.match(await text('[data-role="detail"]'), /maya/);
  await noWrites(5);
  await shot(5);

  // 6. Pickup: out of the inbox, the pickup record shown.
  await open(6);
  assert.equal(await page.locator('[data-role="inbox-count"]:visible').count(), 0, 'inbox count hidden once empty');
  assert.equal(await page.locator('[data-role="replay-terminal"]').count(), 0, 'no terminal on the space steps');
  await page.waitForSelector('[data-role="ack"]');
  assert.match(await text('[data-role="ack"]'), /maya/);
  await noWrites(6);
  await shot(6);

  // 7. New version: v2 handed to maya.
  await open(7);
  assert.equal(await inbox(), '1');
  assert.match(await text('[data-role="detail-title"]'), /v2/);
  await page.waitForSelector('[data-role="version-bar"]');
  await noWrites(7);
  await shot(7);

  // 8. Compare: v1 (an older version, opened by id) against v2, the new line marked as added.
  await open(8);
  await page.waitForSelector('[data-role="compare-bar"]');
  assert.match(await text('[data-role="compare-bar"]'), /v1 → v2/);
  assert.match(await text('[data-role="detail-title"]'), /v1/);
  const added = page.locator('[data-role="detail-body"] .add', { hasText: 'Redis session TTL matches the cookie max-age' });
  assert.equal(await added.count(), 1, 'the new constraint is marked as added');
  await noWrites(8);
  await shot(8);

  // Back and Next move through the story; the controls say where the ends are.
  await page.click('[data-action="replay-prev"]');
  await page.waitForSelector('body[data-step="7"]');
  assert.equal(await page.locator('[data-action="replay-next"]').isDisabled(), false);
  await page.click('[data-step="0"]');
  await page.waitForSelector('body[data-step="1"]');
  assert.equal(await page.locator('[data-action="replay-prev"]').isDisabled(), true);

  // Autoplay: a plain visit plays on to step 2 by itself (8 s on a terminal step).
  await page.goto(base);
  await page.waitForSelector('body[data-step="1"]');
  await page.waitForSelector('body[data-step="2"]', { timeout: 15_000 });
  await page.waitForSelector('[data-role="detail-title"]');

  // The recording reads as recent, whenever it is opened.
  await open(8);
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
