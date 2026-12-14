#!/usr/bin/env node
// Regenerate the README screenshots from the demo seed data.
// Needs Google Chrome and a full build. Run: npm run screenshots -w frontend
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startHub } from 'baton-hub';
import { chromium } from 'playwright-core';

const run = promisify(execFile);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = path.join(root, 'docs');
await mkdir(out, { recursive: true });

const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-shots-'));
// Serve this workspace's build, not the copy `npm run build` puts in backend/dist/ui:
// after `npm run build -w frontend` alone, that copy is stale.
const hub = await startHub({ dataDir: dir, port: 0, uiPath: path.join(root, 'frontend', 'dist', 'index.html') });
let browser;
try {
  const { stdout } = await run(process.execPath, [path.join(root, 'data', 'seed.mjs'), hub.url]);
  const line = stdout.split('\n').find((l) => l.includes('#t='));
  if (!line) throw new Error('The seed script did not print an invite link.');
  const invite = line.trim();

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, colorScheme: scheme, deviceScaleFactor: 2 });
    await page.goto(invite);
    await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth-refactor.md' }).click();
    await page.waitForSelector('[data-role="detail"] .md table');
    await page.screenshot({ path: path.join(out, `web-ui-${scheme}.png`) });
    await page.close();
  }
  console.log('wrote docs/web-ui-light.png and docs/web-ui-dark.png');
} finally {
  await browser?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
