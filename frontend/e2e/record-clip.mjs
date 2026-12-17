#!/usr/bin/env node
// Records the short README clip from the static web demo (npm run demo:static), in headless Chrome.
//
//   npm run build && npm run demo:static
//   node frontend/e2e/record-clip.mjs [frontend/dist-demo/site] [/tmp/baton-clip]
//   sh frontend/e2e/cut-clip.sh /tmp/baton-clip/session.webm docs <start> <end>   (printed at the end)
//
// It serves the folder on 127.0.0.1 (not file://) and opens it paused (?play=0) in the installed
// Chrome (channel "chrome", headless, throwaway profile) at 1280x720 with Playwright's recordVideo.
// Nothing on the real screen is captured. It steps through the replay with Next at its own pace:
// publish, handoff (the "For me" inbox), pickup, a new version, then the line-by-line compare,
// scrolled to the changed lines. The longer walkthrough with a live hub is record-demo.mjs.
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

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: out, size: { width: 1280, height: 720 } },
  colorScheme: 'light',
});
const page = await context.newPage();
page.setDefaultTimeout(30_000);
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
const next = async (n) => {
  await page.click('[data-action="replay-next"]');
  await page.waitForSelector(`body[data-step="${n}"]`);
};

await page.goto(`http://127.0.0.1:${server.address().port}/?play=0`);
await page.waitForSelector('body[data-step="1"]');
await page.locator('.detail').waitFor();
await page.waitForTimeout(600);
const start = now();
await page.waitForTimeout(1800); // 1. Claude Code publishes the plan
await next(2);
await page.waitForTimeout(2800); // 2. Codex hands its diff to maya: her "For me" inbox
await next(3);
await page.waitForTimeout(2600); // 3. she picks it up
await next(4);
await page.waitForTimeout(2200); // 4. version 2 of the plan lands
await next(5);
await page.waitForTimeout(1200); // 5. compare v1 with v2, scrolled to the changed lines
await page.locator('.detail').evaluate((el) => el.scrollTo({ top: 260, behavior: 'smooth' }));
await page.waitForTimeout(2600);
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
