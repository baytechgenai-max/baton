#!/usr/bin/env node
// Visual regression helper for refactors that must not change pixels
// (token layers, component extraction). Needs Google Chrome and a full build.
//
//   node e2e/visual.mjs                   capture, then compare with the baseline in
//                                         data/tmp/visual/ (the first run makes the baseline;
//                                         an identical run keeps it; a difference exits 1)
//   node e2e/visual.mjs accept            take the last capture as the new baseline
//   node e2e/visual.mjs capture <dir>     screenshot a fixed set of states into <dir>
//   node e2e/visual.mjs compare <a> <b>   pixel-compare every PNG in <a> with <b>
//                                         (or two PNG files, e.g. docs/mcp-app.png before/after)
//
// Typical use: `npm run visual -w frontend` before a change and again after it (or
// capture before, capture after, compare). `compare` exits
// 1 and names the files that differ (with the count of differing pixels).
// The data is fixed and published seconds before the shots, so relative times
// read "just now" in both runs. Nothing here is part of `npm run verify`.
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HubClient } from 'baton-agent';
import { startHub } from 'baton-hub';
import { chromium } from 'playwright-core';
import { requireFreshBuilds } from './fresh.mjs';

requireFreshBuilds('visual gate');

const [mode, a, b] = process.argv.slice(2);

async function capture(out) {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-visual-'));
  // Serve this workspace's build, not the copy `npm run build` puts in backend/dist/ui:
  // after `npm run build -w frontend` alone, that copy is stale.
  const hub = await startHub({ dataDir: dir, port: 0, uiPath: fileURLToPath(new URL('../dist/index.html', import.meta.url)) });
  let browser;
  try {
    const made = await HubClient.createSpace(hub.url, 'visual check');
    const as = (user, agent, machine) => new HubClient({ hub: hub.url, token: made.token, user, agent, machine });
    const alice = as('alice', 'claude-code', 'alice-mbp');
    const bob = as('bob', 'codex', 'bob-linux');
    const plan = await alice.publish({
      name: 'plans/auth.md',
      content: '# Auth plan\n\nMove **sessions** to `redis`.\n\n> Quoted note\n\n| Step | Owner |\n| --- | --- |\n| 1 | bob |\n\n```ts\nconst x = 1;\n```\n\n[docs](https://example.com)\n',
      tags: ['plan', 'auth'],
      to: 'bob',
      message: 'Can you take step 1?',
    });
    await bob.ack(plan.artifact.id, 'On it.');
    await bob.publish({ name: 'review/session.diff', content: '--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n', to: 'web', message: 'please review' });
    await alice.publish({ name: 'data/rows.csv', content: 'a,b\n1,2\n3,4\n' });
    await alice.publish({ name: 'notes/todo.md', content: '# v1\n\n- one\n' });
    await alice.publish({ name: 'notes/todo.md', content: '# v2\n\n- one\n- two\n' });
    const shared = await alice.share(plan.artifact.id);

    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const shots = [];
    const shot = async (name, opts, act) => {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...opts });
      const page = await ctx.newPage();
      await act(page);
      // Let fonts and late paints settle; the caret never blinks in a screenshot.
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled', caret: 'hide' });
      shots.push(name);
      await ctx.close();
    };
    const open = async (page, row, ready) => {
      await page.goto(made.invite_url);
      await page.waitForSelector('[data-role="artifact-item"]');
      if (row) {
        await page.locator('[data-role="artifact-row"]', { hasText: row }).click();
        await page.waitForSelector(ready);
        await page.waitForSelector('[data-role="version-bar"] [data-role="version"], [data-role="detail"]');
      }
    };
    for (const scheme of ['light', 'dark']) {
      await shot(`markdown-${scheme}`, { colorScheme: scheme }, (p) => open(p, 'plans/auth.md', '[data-role="detail"] .md table'));
      await shot(`diff-${scheme}`, { colorScheme: scheme }, (p) => open(p, 'review/session.diff', '[data-role="detail"] .diff'));
      await shot(`compare-${scheme}`, { colorScheme: scheme }, async (p) => {
        await open(p, 'notes/todo.md', '[data-role="detail"] .md');
        await p.locator('[data-role="version"][data-version="1"]').click();
        await p.locator('[data-action="compare"]').click();
        await p.waitForSelector('[data-action="exit-compare"]');
      });
      await shot(`menu-${scheme}`, { colorScheme: scheme }, async (p) => {
        await open(p, 'data/rows.csv', '[data-role="detail"] table');
        await p.locator('[data-role="view-toggle"], .view-btn').first().click();
        await p.waitForSelector('.view-menu:not([hidden])');
      });
      await shot(`inbox-keyboard-${scheme}`, { colorScheme: scheme }, async (p) => {
        await open(p);
        await p.locator('[data-role="tab"][data-view="inbox"]').click();
        await p.keyboard.press('Tab');
        await p.keyboard.press('Shift+Tab');
      });
      await shot(`compact-${scheme}`, { colorScheme: scheme }, async (p) => {
        await p.goto(`${hub.url}/?density=compact&theme=${scheme}${made.invite_url.slice(made.invite_url.indexOf('#'))}`);
        await p.waitForSelector('[data-role="artifact-item"]');
      });
      await shot(`narrow-${scheme}`, { colorScheme: scheme, viewport: { width: 390, height: 760 } }, (p) => open(p, 'plans/auth.md', '[data-role="detail"] .md table'));
      await shot(`shared-${scheme}`, { colorScheme: scheme }, async (p) => {
        await p.goto(shared.url);
        await p.waitForSelector('.shared .md table');
      });
      await shot(`landing-${scheme}`, { colorScheme: scheme }, async (p) => {
        await p.goto(hub.url);
        await p.waitForSelector('[data-role="landing"]');
      });
    }
    console.log(`visual: captured ${shots.length} states into ${out}`);
  } finally {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function compare(leftPath, rightPath, hint = '') {
  // Two files compare as a one-file set: same code path, same report.
  const single = (await stat(leftPath)).isFile();
  const left = single ? path.dirname(leftPath) : leftPath;
  const right = single ? path.dirname(rightPath) : rightPath;
  const names = single ? [path.basename(leftPath)] : (await readdir(left)).filter((f) => f.endsWith('.png')).sort();
  const rightFile = (name) => (single ? rightPath : path.join(right, name));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const failed = [];
  try {
    const page = await browser.newPage();
    for (const name of names) {
      let other;
      try {
        other = await readFile(rightFile(name));
      } catch {
        failed.push(`${name}: missing in ${single ? rightPath : right}`);
        continue;
      }
      const mine = await readFile(path.join(left, name));
      if (mine.equals(other)) continue;
      // Byte-different PNGs can still be the same picture; decode and count pixels.
      const diff = await page.evaluate(
        async ([x, y]) => {
          const load = async (b64) => {
            const img = new Image();
            img.src = `data:image/png;base64,${b64}`;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const g = c.getContext('2d');
            g.drawImage(img, 0, 0);
            return g.getImageData(0, 0, img.width, img.height);
          };
          const [p, q] = [await load(x), await load(y)];
          if (p.width !== q.width || p.height !== q.height) return `size ${p.width}x${p.height} vs ${q.width}x${q.height}`;
          let n = 0;
          for (let i = 0; i < p.data.length; i += 4) {
            if (p.data[i] !== q.data[i] || p.data[i + 1] !== q.data[i + 1] || p.data[i + 2] !== q.data[i + 2] || p.data[i + 3] !== q.data[i + 3]) n += 1;
          }
          return n;
        },
        [mine.toString('base64'), other.toString('base64')],
      );
      if (diff !== 0) failed.push(`${name}: ${typeof diff === 'number' ? `${diff} pixels differ` : diff}`);
    }
  } finally {
    await browser.close();
  }
  if (failed.length) {
    console.error(`visual: ${failed.length} of ${names.length} differ\n  ${failed.join('\n  ')}${hint}`);
    process.exit(1);
  }
  console.log(`visual: ${names.length} of ${names.length} identical`);
}

// The default run's captures, in the repository's git-ignored scratch directory.
const VISUAL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'tmp', 'visual');
const baseline = path.join(VISUAL_DIR, 'baseline');
const latest = path.join(VISUAL_DIR, 'latest');
const exists = (p) => stat(p).then(() => true, () => false);

/** Make the last capture the baseline. */
async function accept() {
  if (!(await exists(latest))) {
    console.error('visual: nothing to accept; run `node e2e/visual.mjs` first');
    process.exit(2);
  }
  await rm(baseline, { recursive: true, force: true });
  await rename(latest, baseline);
}

if (mode === 'capture' && a) await capture(path.resolve(a));
else if (mode === 'compare' && a && b) await compare(path.resolve(a), path.resolve(b));
else if (mode === 'accept') {
  await accept();
  console.log(`visual: the last capture is the baseline now (${baseline})`);
} else if (!mode) {
  await rm(latest, { recursive: true, force: true });
  await capture(latest);
  if (!(await exists(baseline))) {
    await accept();
    console.log(`visual: no baseline yet, so this capture is it (${baseline}). Run again after a change.`);
  } else {
    // Exits 1 on a difference and keeps the old baseline.
    await compare(baseline, latest, `\nThe baseline is unchanged. If the change is intended: node e2e/visual.mjs accept`);
    await accept();
  }
} else {
  console.error('usage: node e2e/visual.mjs [accept] | capture <dir> | compare <a> <b>');
  process.exit(2);
}
