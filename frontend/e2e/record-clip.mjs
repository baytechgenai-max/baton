#!/usr/bin/env node
// Records the short README clip from the static web demo (npm run demo:static), in headless Chrome.
//
//   npm run build && npm run demo:static
//   node frontend/e2e/record-clip.mjs [frontend/dist-demo/site] [/tmp/baton-clip]
//   sh frontend/e2e/cut-clip.sh /tmp/baton-clip/session.webm docs <start> <end>   (printed at the end)
//
// It serves the folder on 127.0.0.1 (not file://) and opens it paused (?play=0) in the installed
// Chrome (channel "chrome", headless, throwaway profile) with Playwright's recordVideo. The page is
// 800x640 and recorded at that size, so the GIF is shown 800 px wide in the README at one pixel per
// CSS pixel and the terminal text stays readable (scaled-down, the 13 px mono text would not). Nothing on the real screen is captured.
// It walks the replay in the README's order, at its own pace: the handoff on one machine with no
// hub first (1. the brief alice reviews, scrolled to the plan, the failing command and the open
// question; 2. the handoff kept in .git/baton/ for codex; 3. Codex's `baton resume` in the same
// folder, scrolled to its AGENTS.md brief, with the pickup in the repository's list), then,
// briefly, the teammate story through a hub (4. the same command into the space for bob's Codex;
// 5. bob's resume on bob-linux and the pickup) and the space under it (9. the line-by-line compare).
// The longer walkthrough with a live hub is record-demo.mjs.
// Writes <out>/session.webm and <out>/marks.json (seconds into the recording where the clip starts and ends).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = path.resolve(process.argv[2] ?? path.join(root, 'frontend', 'dist-demo', 'site'));
const out = path.resolve(process.argv[3] ?? '/tmp/baton-clip');
if (!existsSync(path.join(dir, 'index.html')) || !existsSync(path.join(dir, 'replay.json'))) {
  console.error(`No static demo in ${dir}. Run: npm run build && npm run demo:static`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json' };
const server = createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.join(dir, rel);
  if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const W = 800;
const H = 640;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: W, height: H },
  recordVideo: { dir: out, size: { width: W, height: H } },
  colorScheme: 'light',
});
const page = await context.newPage();
page.setDefaultTimeout(30_000);
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
const wait = (ms) => page.waitForTimeout(ms);
/** Keep the steps, the caption and what follows on screen (the page intro is above), in one paint. */
const settle = () =>
  page.evaluate(() => {
    document.body.style.minHeight = '';
    window.scrollTo({ top: document.querySelector('[data-role="replay-steps"]').getBoundingClientRect().top + window.scrollY - 6 });
  });
const step = async (n, how = 'next') => {
  // The step changes on the click, and the gallery under it re-renders in microtasks (the replay
  // answers without I/O). Hold the page's height while it does, then let go and put the steps at
  // the top, all before the browser paints: one new frame per step, not a jump and then a settle
  // (each extra frame is a whole frame in the GIF). The settle after is a safety net.
  await page.evaluate(
    async ([n, how]) => {
      document.body.style.minHeight = `${document.documentElement.scrollHeight}px`;
      const button = how === 'next' ? document.querySelector('[data-action="replay-next"]') : document.querySelector(`[data-role="replay-steps"] button[data-step="${n - 1}"]`);
      button.click();
      for (let i = 0; i < 200; i++) await Promise.resolve();
      document.body.style.minHeight = '';
      window.scrollTo({ top: document.querySelector('[data-role="replay-steps"]').getBoundingClientRect().top + window.scrollY - 6 });
    },
    [n, how],
  );
  await page.waitForSelector(`body[data-step="${n}"]`);
  await wait(300);
  await settle();
};
/**
 * Scroll the terminal so the line containing `text` is at its top. In one jump, not smoothly: every
 * in-between frame of a scroll is a whole new frame in the GIF, and the jumps keep it well under 2 MB.
 */
const terminalTo = (text) =>
  page.locator('[data-role="replay-terminal"] pre').evaluate((pre, text) => {
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const top = range.getBoundingClientRect().top - pre.getBoundingClientRect().top + pre.scrollTop - 8;
      pre.scrollTo({ top });
      return;
    }
    throw new Error(`not in the terminal: ${text}`);
  }, text);

await page.goto(`http://127.0.0.1:${server.address().port}/?play=0`);
await page.waitForSelector('body[data-step="1"]');
await page.locator('[data-role="replay-terminal"]').waitFor();
await settle();
await wait(600);
const start = now();
await wait(2200); // 1. baton handoff --from-session, no hub: the brief alice reviews before anything is kept
await terminalTo('**Plan**');
await wait(3000); //    the plan, the files changed, the command that last failed
await terminalTo('**Open questions');
await wait(2400); //    the open question, and "Nothing handed off" until she says yes
await step(2);
await wait(3600); // 2. --yes: kept in .git/baton/ for codex; the repository's list shows it waiting
await step(3);
await wait(2600); // 3. Codex runs baton resume in the same folder: in place, the pickup in the list
await terminalTo('# AGENTS.md');
await wait(3000); //    its brief as an AGENTS.md block
await step(4);
await wait(3000); // 4. with a hub set up, the same command: in the space, for bob/codex
await step(5);
await wait(2000); // 5. bob, on bob-linux, resumes it in his clone: rebuilt and checked byte for byte
await page.evaluate(() => {
  const row = document.querySelector('[data-role="artifact-item"]').getBoundingClientRect();
  window.scrollBy({ top: row.bottom - window.innerHeight + 12 });
});
await wait(2200); //    and alice sees it picked up in the space
await step(9, 'chip');
await wait(1200); // 9. the space under it: compare v1 with v2, scrolled to the changed lines
await page.locator('.detail').evaluate((el) => {
  const first = el.querySelector('.ln.add, .ln.del');
  const top = first ? first.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 48 : 260;
  el.scrollTo({ top });
});
await wait(2600);
const end = now();

writeFileSync(path.join(out, 'marks.json'), JSON.stringify({ start: +start.toFixed(2), end: +end.toFixed(2) }) + '\n');
const video = page.video();
await page.close();
await video.saveAs(path.join(out, 'session.webm'));
await video.delete();
await Promise.race([context.close().then(() => browser.close()), new Promise((r) => setTimeout(r, 15_000))]);
server.close();
console.log(`saved ${path.join(out, 'session.webm')}; clip ${start.toFixed(1)} s to ${end.toFixed(1)} s`);
console.log(`next: sh frontend/e2e/cut-clip.sh ${path.join(out, 'session.webm')} docs ${start.toFixed(2)} ${end.toFixed(2)}`);
process.exit(0);
