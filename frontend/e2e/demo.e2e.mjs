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

  const open = async (step, { local = false } = {}) => {
    await page.goto(`${base}?step=${step}&play=0`);
    await page.waitForSelector(`body[data-step="${step}"]`);
    if (local) {
      // A no-hub step: what the repository keeps, in place of the gallery.
      await page.waitForSelector('body[data-no-hub] [data-role="replay-store"]');
      return;
    }
    await page.waitForSelector('[data-role="artifact-item"]');
    await page.waitForSelector('[data-role="detail-title"]');
  };
  const terminal = async () => ({
    command: (await text('[data-role="replay-terminal"] [data-role="terminal-command"]')).replace(/^\$ /, ''),
    output: await text('[data-role="replay-terminal"] [data-role="terminal-output"]'),
  });
  const store = async () => ({
    command: (await text('[data-role="replay-store"] [data-role="terminal-command"]')).replace(/^\$ /, ''),
    output: await text('[data-role="replay-store"] [data-role="terminal-output"]'),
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
    assert.match(said, /read-only replay of the real baton handoff --from-session and baton resume on a sample Claude Code session \(no real agent ran; names are labels\): first on one machine with no hub, then to a teammate's machine through a real hub/, `${where}: says what the replay is`);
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
  await open(1, { local: true });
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

  // 1. The brief, as the sender reviews it, with no hub: the real `baton handoff --from-session`, nothing kept yet.
  await open(1, { local: true });
  let t = await terminal();
  assert.match(await text('[data-role="replay-terminal"] .replay-terminal-where'), /^Terminal on alice-mbp, in greeter\/$/);
  assert.match(t.command, /^baton handoff --from-session -m /);
  assert.doesNotMatch(t.command, /--yes/);
  assert.match(t.output, /Brief from your Claude Code session \w{8} .*, for codex:/);
  assert.match(t.output, /\*\*Plan\*\* \(from TodoWrite\):[\s\S]*- \[~\] Update test\.js for the new default/, 'the plan, with the step in progress');
  assert.match(t.output, /\*\*Files the session changed:\*\*[\s\S]*`greet\.js` \(edited\)[\s\S]*`NOTES\.md` \(created\)/, 'the files changed');
  assert.match(t.output, /\*\*Commands whose last run failed:\*\*[\s\S]*`node test\.js` \(exit 1\)/, 'the last failing command');
  assert.match(t.output, /\*\*Open questions the agent asked:\*\*[\s\S]*Should GREETING be empty-string aware\?/, 'the open question');
  assert.match(t.output, /Nothing handed off\. The brief is above and in \.git\/baton\/review\.md/, 'nothing is kept before the yes; the brief is left to read');
  let s = await store();
  assert.equal(s.command, 'baton resume --list');
  assert.match(s.output, /^No handoff in this repository yet/);
  assert.match(await text('[data-role="replay-store"] .replay-terminal-where'), /No hub, so no web UI/);
  assert.equal(await page.locator('[data-role="gallery"], [data-role="artifact-item"]').count(), 0, 'no gallery: there is no hub');
  assert.match(await text('[data-role="replay-caption"]'), /No hub, no daemon[\s\S]*shows her the brief/);
  await noWrites(1);
  await shot(1);

  // 2. Kept in the repository, in .git/baton/, for codex. No hub.
  await open(2, { local: true });
  t = await terminal();
  assert.match(t.command, /^baton handoff --from-session --yes -m /);
  assert.match(t.output, /Handed off, in this repository \(no hub\): handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: codex \| waiting/);
  assert.match(t.output, /kept in \.git\/baton\/handoffs: inside \.git, so never committed or pushed/);
  assert.match(t.output, /the next agent runs, in this folder or a worktree of this repository: +baton resume/);
  s = await store();
  assert.match(s.output, /^handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: codex \| waiting$/);
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 0, 'nothing in any space');
  await noWrites(2);
  await shot(2);

  // 3. Codex resumes it in the same folder: in place, the AGENTS.md brief it reads, the pickup recorded in the repository.
  await open(3, { local: true });
  t = await terminal();
  assert.equal(t.command, 'baton resume');
  assert.match(t.output, /Picked up handoff\/main v1 from alice\/claude-code@alice-mbp in place, on main\./);
  assert.match(t.output, /already has the sender's files, byte for byte .*; nothing was rebuilt\./);
  assert.match(t.output, /Pickup recorded as alice\/codex@alice-mbp in this repository \(no hub\), so alice\/claude-code@alice-mbp sees it in `baton resume --list`\./);
  assert.match(t.output, /Next: start Codex in this folder and give it the AGENTS\.md block below/, 'a person who ran it is told how the brief reaches Codex');
  assert.match(t.output, /# AGENTS\.md: handoff from a Claude Code session/);
  assert.match(t.output, /## Plan[\s\S]*2\. \[in_progress\] Update test\.js for the new default/);
  assert.match(t.output, /`node test\.js` \(exit 1\)/);
  s = await store();
  assert.match(s.output, /^handoff\/main v1 .*\| to: codex \| picked up by alice\/codex@alice-mbp at /);
  await noWrites(3);
  await shot(3);

  // 4. The teammate story: with a hub set up, the same command puts the handoff in the space, for bob's Codex.
  await open(4);
  t = await terminal();
  assert.match(t.command, /^baton handoff --from-session --yes --to-user bob -m /);
  assert.match(t.output, /Handed off: handoff\/main v1 .* by alice\/claude-code@alice-mbp .*\| to: bob\/codex/);
  assert.equal(await page.locator('[data-role="replay-store"]').count(), 0, 'a hub step shows the gallery, not the repository list');
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);
  assert.match(await text('[data-role="detail-title"]'), /handoff\/main/);
  const detail4 = await text('[data-role="detail"]');
  for (const bit of ['alice', 'claude-code', 'alice-mbp', 'bob', 'codex', 'Session brief']) assert.ok(detail4.includes(bit), `step 4: the handoff shows ${bit}`);
  assert.equal(await page.locator('[data-role="ack"]').count(), 0, 'not picked up yet');
  assert.match(await text('[data-role="replay-caption"]'), /sets up a hub once/);
  await noWrites(4);
  await shot(4);

  // 5. Bob, on his own machine, resumes it in his clone: rebuilt, checked, picked up in the space.
  await open(5);
  t = await terminal();
  assert.match(await text('[data-role="replay-terminal"] .replay-terminal-where'), /^Terminal on bob-linux, in greeter\/$/);
  assert.equal(t.command, 'baton resume handoff/main');
  assert.match(t.output, /Resumed handoff\/main v1 from alice\/claude-code@alice-mbp on branch baton\/main\./);
  assert.match(t.output, /The working tree matches the sender's byte for byte/);
  assert.match(t.output, /Acknowledged as bob\/codex@bob-linux, so alice\/claude-code@alice-mbp sees the pickup\./);
  assert.match(t.output, /# AGENTS\.md: handoff from a Claude Code session/);
  await page.waitForSelector('[data-role="ack"]');
  assert.match(await text('[data-role="ack"]'), /bob/);
  assert.match(await text('[data-role="ack"]'), /codex/);
  await noWrites(5);
  await shot(5);

  // 6. The space under it: a plan published, a diff in maya's inbox from another agent on another machine.
  await open(6);
  assert.equal(await page.locator('[data-role="replay-terminal"]').count(), 0, 'no terminal on the space steps');
  assert.equal(await inbox(), '1');
  assert.match(await text('[data-role="detail-title"]'), /review\/session-store\.diff/);
  assert.match(await text('[data-role="detail"]'), /bob-linux/);
  assert.match(await text('[data-role="detail"]'), /maya/);
  assert.match(await text('[data-role="replay-caption"]'), /publishes a plan/);
  await noWrites(6);
  await shot(6);

  // 7. Pickup: out of the inbox, the pickup record shown.
  await open(7);
  assert.equal(await page.locator('[data-role="inbox-count"]:visible').count(), 0, 'inbox count hidden once empty');
  await page.waitForSelector('[data-role="ack"]');
  assert.match(await text('[data-role="ack"]'), /maya/);
  await noWrites(7);
  await shot(7);

  // 8. New version: v2 handed to maya.
  await open(8);
  assert.equal(await inbox(), '1');
  assert.match(await text('[data-role="detail-title"]'), /v2/);
  await page.waitForSelector('[data-role="version-bar"]');
  await noWrites(8);
  await shot(8);

  // 9. Compare: v1 (an older version, opened by id) against v2, the new line marked as added.
  await open(9);
  await page.waitForSelector('[data-role="compare-bar"]');
  assert.match(await text('[data-role="compare-bar"]'), /v1 → v2/);
  assert.match(await text('[data-role="detail-title"]'), /v1/);
  const added = page.locator('[data-role="detail-body"] .add', { hasText: 'Redis session TTL matches the cookie max-age' });
  assert.equal(await added.count(), 1, 'the new constraint is marked as added');
  await noWrites(9);
  await shot(9);

  // Back and Next move through the story; the controls say where the ends are.
  await page.click('[data-action="replay-prev"]');
  await page.waitForSelector('body[data-step="8"]');
  assert.equal(await page.locator('[data-action="replay-next"]').isDisabled(), false);
  // From a hub step back to a no-hub one: the gallery gives way to the repository's list.
  await page.click('[data-step="2"]');
  await page.waitForSelector('body[data-step="3"][data-no-hub]');
  await page.waitForSelector('[data-role="replay-store"]');
  assert.equal(await page.locator('[data-role="gallery"]').count(), 0);
  await page.click('[data-step="0"]');
  await page.waitForSelector('body[data-step="1"]');
  assert.equal(await page.locator('[data-action="replay-prev"]').isDisabled(), true);
  assert.match(await text('[data-role="replay"]'), /Steps 1–3: a Claude Code session handed to Codex on one machine, no hub\. Steps 4–9: to a teammate's machine through a hub/);

  // Autoplay: a plain visit plays on to step 2 by itself (8 s on a terminal step).
  await page.goto(base);
  await page.waitForSelector('body[data-step="1"]');
  await page.waitForSelector('body[data-step="2"]', { timeout: 15_000 });
  await page.waitForSelector('[data-role="replay-store"]');

  // Reduced motion: the replay does not move on by itself; it waits for Play.
  const calm = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await calm.goto(base);
  await calm.waitForSelector('body[data-step="1"]');
  await calm.waitForTimeout(9_500);
  assert.equal(await calm.getAttribute('body', 'data-step'), '1', 'with reduced motion the replay stays on step 1');
  assert.equal((await calm.textContent('[data-action="replay-play"]')).trim(), 'Play');
  await calm.close();

  // Accessibility at 390 px, light and dark, on a terminal step and a gallery step: one main
  // landmark, Back and Next named by their visible words (WCAG 2.5.3), and every control a 44 px
  // touch target (WCAG 2.5.5; a link inside a sentence is exempt).
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const smallTargets = () => {
    const out = [];
    for (const el of document.querySelectorAll('a[href], button, input, select, textarea, summary, [role=button], [role=tab]')) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || st.visibility === 'hidden' || el.closest('[hidden]')) continue;
      if (el.tagName === 'A' && st.display === 'inline') continue;
      if (r.width < 44 || r.height < 44) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  };
  for (const [n, theme] of [[1, ''], [5, ''], [1, '&theme=dark']]) {
    await phone.goto(`${base}?step=${n}&play=0${theme}`);
    await phone.waitForSelector(`body[data-step="${n}"]`);
    await phone.waitForTimeout(300);
    assert.equal(await phone.locator('main').count(), 1, `step ${n}${theme}: one main landmark`);
    assert.equal(await phone.getByRole('button', { name: 'Back', exact: true }).count(), 1, `step ${n}: the Back button is named "Back"`);
    assert.equal(await phone.getByRole('button', { name: 'Next', exact: true }).count(), 1, `step ${n}: the Next button is named "Next"`);
    const small = await phone.evaluate(smallTargets);
    assert.deepEqual(small, [], `step ${n}${theme} at 390 px: controls under 44 px`);
  }
  await phone.close();

  // The recording reads as recent, whenever it is opened.
  await open(9);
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
