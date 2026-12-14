#!/usr/bin/env node
// Real-browser check of the hub web UI. Needs Google Chrome installed and a
// full build (`npm run build` at the repo root). Run: npm run test:ui -w frontend
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HubClient } from 'baton-agent';
import { startHub } from 'baton-hub';
import { chromium } from 'playwright-core';
import { requireFreshBuilds } from './fresh.mjs';

requireFreshBuilds('web UI e2e');

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, '..', '..', 'data', 'tmp');
await mkdir(shots, { recursive: true });

const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-ui-e2e-'));
// Serve this workspace's build, not the copy `npm run build` puts in backend/dist/ui:
// after `npm run build -w frontend` alone, that copy is stale.
const hub = await startHub({ dataDir: dir, port: 0, uiPath: path.join(here, '..', 'dist', 'index.html') });
const problems = [];
let browser;

function watch(page, sink = problems) {
  page.on('console', (m) => {
    // A previewed artifact's script being blocked is the sandbox working as intended.
    if (m.type() === 'error' && !m.text().includes("Blocked script execution in 'about:srcdoc'")) sink.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => sink.push(`pageerror: ${e.message}`));
  page.on('dialog', (d) => {
    sink.push(`dialog: ${d.message()}`);
    void d.dismiss();
  });
}

try {
  const made = await HubClient.createSpace(hub.url, 'ui e2e');
  const as = (user, agent, machine) => new HubClient({ hub: hub.url, token: made.token, user, agent, machine });
  const alice = as('alice', 'claude-code', 'alice-mbp');
  const bob = as('bob', 'codex', 'bob-linux');

  const plan = await alice.publish({
    name: 'plans/auth.md',
    content: '# Auth plan\n\nMove **sessions** to `redis`.\n\n| Step | Owner |\n| --- | --- |\n| 1 | bob |\n',
    tags: ['plan'],
  });
  await alice.publish({
    name: 'notes/evil.md',
    content:
      '# Hi\n\n<img src=x onerror="window.__pwned=1">\n\n[click](javascript:window.__pwned=2)\n\n<script>window.__pwned=3</script>\n',
  });
  await alice.publish({ name: 'demo/page.html', content: '<script>window.__pwned=4</script><h1>x</h1>' });
  // Pathological markdown: the renderer must stay linear and bounded.
  await alice.publish({ name: 'notes/hostile.md', content: '['.repeat(150000) + '\n\n' + '**'.repeat(20000) + '\n\n' + '[label](javascript:window.__pwned=9)'.repeat(200) });
  await bob.publish({
    name: 'review/session.diff',
    content: '--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n',
    to: 'web',
    message: 'please review',
  });

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  watch(page);

  // Invite link: opens the space and the token leaves the address bar.
  await page.goto(made.invite_url);
  await page.waitForSelector('[data-role="artifact-item"]');
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 5);
  assert.ok(!page.url().includes('#t='), 'token should be removed from the URL');
  assert.equal(await page.locator('.space').textContent(), 'ui e2e');
  assert.equal(await page.locator('[data-role="gallery"]').getAttribute('data-surface'), 'web');

  // Row component contract: every part of a row is addressable by data-role,
  // and the addressed handoff carries its badge.
  const diffRow = page.locator('[data-role="artifact-item"]', { hasText: 'review/session.diff' });
  assert.equal(await diffRow.locator('[data-role="artifact-name"]').textContent(), 'review/session.diff v1');
  assert.ok((await diffRow.locator('[data-role="artifact-meta"]').textContent()).startsWith('bob · codex · bob-linux'));
  assert.equal(await diffRow.locator('[data-role="artifact-message"]').textContent(), 'please review');
  assert.equal(await diffRow.locator('[data-badge="to"]').textContent(), '→ web');
  assert.equal(await diffRow.locator('[data-role="kind"]').textContent(), 'DIFF');

  // Rename this viewer, so a pickup it makes is attributed to a person.
  await page.locator('.who-edit').click();
  await page.locator('.who-input').fill('pat');
  await page.locator('.who-form .btn', { hasText: 'Save' }).click();
  await page.locator('.who-edit .chip.user', { hasText: 'pat' }).waitFor();
  const ownAddress = await page.locator('[data-role="own-address"]').textContent();
  assert.ok(ownAddress.includes('pat/web@browser'), `own address should be visible, got: ${ownAddress}`);

  // Markdown renders as real structure.
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.waitForSelector('[data-role="detail"] .md h3');
  assert.equal(await page.locator('[data-role="detail"] .md table').count(), 1);
  assert.equal(await page.locator('[data-role="detail"] .md strong').textContent(), 'sessions');
  assert.equal(
    await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).getAttribute('aria-current'),
    'true',
    'the selected row is announced to assistive tech',
  );
  assert.ok(await page.locator('[data-action="copy"]').isEnabled(), 'Copy enables once the body is loaded');
  await page.screenshot({ path: path.join(shots, 'web-ui.png') });

  // Download: the source's bytes through the environment's saveFile port,
  // named after the last path segment.
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="download"]').click()]);
  assert.equal(download.suggestedFilename(), 'auth.md');

  // Hostile content stays text: no elements, no script execution, no javascript: links.
  await page.locator('[data-role="artifact-row"]', { hasText: 'notes/evil.md' }).click();
  await page.locator('[data-role="detail"] .md h3', { hasText: 'Hi' }).waitFor();
  assert.equal(await page.locator('[data-role="detail"] .body img').count(), 0);
  assert.equal(await page.locator('[data-role="detail"] .body script').count(), 0);
  assert.equal(await page.locator('[data-role="detail"] .body a').count(), 0);

  // Pathological markdown renders promptly, loses no text, and creates no links.
  const hostileStarted = Date.now();
  await page.locator('[data-role="artifact-row"]', { hasText: 'notes/hostile.md' }).click();
  await page.locator('[data-role="detail"] .md').waitFor({ timeout: 5000 });
  assert.ok(Date.now() - hostileStarted < 4000, `hostile markdown took ${Date.now() - hostileStarted} ms`);
  assert.equal(await page.locator('[data-role="detail"] .md a').count(), 0);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  await page.locator('[data-role="artifact-row"]', { hasText: 'demo/page.html' }).click();
  await page.locator('[data-role="detail"] .body pre', { hasText: '<script>' }).waitFor();
  assert.equal(await page.evaluate(() => window.__pwned), undefined);

  // Preview renders the page in a fully sandboxed frame: its script must not run and it
  // cannot reach this page, so "View source" takes you back to the untouched text.
  await page.locator('[data-role="detail"] .actions button', { hasText: 'Preview' }).click();
  const frame = page.locator('[data-role="detail"] iframe.preview');
  await frame.waitFor();
  assert.equal(await frame.getAttribute('sandbox'), '');
  const preview = page.frames().find((f) => f !== page.mainFrame());
  assert.ok(preview, 'the preview iframe should exist');
  await preview.locator('h1').waitFor();
  assert.equal(await preview.locator('h1').textContent(), 'x');
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  await page.locator('[data-role="detail"] .body button', { hasText: 'View source' }).click();
  await page.locator('[data-role="detail"] .body pre', { hasText: '<script>' }).waitFor();

  // Diff colouring.
  await page.locator('[data-role="artifact-row"]', { hasText: 'review/session.diff' }).click();
  await page.waitForSelector('[data-role="detail"] .diff .add');
  assert.equal(await page.locator('[data-role="detail"] .diff .del').count(), 1);

  // Comparing an older version with the latest shows what changed.
  const v1 = await alice.publish({ name: 'plans/compare.md', content: 'one\ntwo\nthree\n' });
  await alice.publish({ name: 'plans/compare.md', content: 'one\nTWO\nthree\nfour\n' });
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/compare.md' }).click();
  await page.locator('[data-role="detail"] [data-role="version"]').first().waitFor();
  await page.locator('[data-role="detail"] [data-role="version"]', { hasText: 'v1' }).click();
  await page.locator('[data-role="detail"] .actions button', { hasText: 'Compare with v2' }).click();
  await page.locator('[data-role="detail"] .diff .ln.add').first().waitFor();
  assert.equal(await page.locator('[data-role="detail"] .diff .ln.del').count(), 1);
  assert.ok((await page.locator('[data-role="detail"] .diff').textContent()).includes('+four'));

  // The selection and the compare are in the address bar, without copying
  // display preferences into the link.
  const linked = new URL(page.url());
  assert.equal(linked.searchParams.get('artifact'), v1.artifact.id);
  assert.equal(linked.searchParams.get('compare'), '2');
  assert.equal(linked.searchParams.get('theme'), null);
  // A teammate opening that link (through their invite, in a fresh browser)
  // lands on the same compare, even though v1 is not in the latest list.
  const tabContext = await browser.newContext();
  const tab = await tabContext.newPage();
  const tabProblems = [];
  watch(tab, tabProblems);
  const invitedLink = new URL(made.invite_url);
  invitedLink.search = linked.search;
  await tab.goto(invitedLink.href);
  assert.ok(!tab.url().includes('#t='), 'the token still leaves the address bar');
  await tab.locator('[data-role="detail"] .diff .ln.add').first().waitFor();
  assert.equal(await tab.locator('[data-role="detail-title"]').textContent(), 'plans/compare.md v1');
  assert.ok((await tab.locator('[data-role="detail"] .diff').textContent()).includes('+four'));
  await tab.locator('[data-action="exit-compare"]').click();
  await tab.locator('[data-role="detail"] .md').waitFor();
  assert.equal(new URL(tab.url()).searchParams.get('compare'), null, 'leaving the compare updates the link');
  assert.equal(new URL(tab.url()).searchParams.get('artifact'), v1.artifact.id);
  // A link to the newest version of a listed artifact marks its row.
  await tab.goto(`${hub.url}/?artifact=${plan.artifact.id}`);
  await tab.locator('[data-role="detail"] .md h3').waitFor();
  assert.equal(await tab.locator('[data-role="artifact-row"][aria-current="true"]').getAttribute('data-artifact-id'), plan.artifact.id);
  // A dead link says so and is removed from the address bar; the gallery still works.
  await tab.goto(`${hub.url}/?artifact=art_doesnotexist&compare=2`);
  await tab.locator('[data-role="status"].err').waitFor();
  assert.ok((await tab.locator('[data-role="status"]').textContent()).includes('linked artifact'));
  assert.equal(await tab.locator('[data-role="detail-empty"]').count(), 1);
  assert.equal(new URL(tab.url()).search, '');
  // The only console noise allowed in this tab is the dead link's own 404.
  assert.deepEqual(
    tabProblems.filter((p) => !p.includes('status of 404')),
    [],
  );
  assert.ok(tabProblems.length <= 1, tabProblems.join('\n'));
  // The "For me" tab is linkable too.
  await tab.goto(`${hub.url}/?view=inbox`);
  await tab.locator('[data-role="artifact-item"]').first().waitFor();
  assert.equal(await tab.locator('[data-role="tab"][data-view="inbox"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await tab.locator('[data-role="artifact-item"]').count(), 1);
  await tabContext.close();

  await page.locator('[data-role="detail"] .body button', { hasText: 'v1 alone' }).click();
  await page.locator('[data-role="detail"] .md').waitFor();

  // Creating a public link renders the URL as selectable text, so a blocked
  // clipboard degrades visibly instead of failing silently.
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="action-bar"] button', { hasText: 'Create public link' }).click();
  const shareCode = page.locator('[data-role="share-url"] code');
  await shareCode.waitFor();
  assert.ok((await shareCode.textContent()).includes('/s/'), 'the share URL is visible on the page');

  // Handoff addressed to the web agent shows under "For me" and can be picked up.
  assert.equal(await page.locator('[data-role="inbox-count"]').textContent(), '1');
  await page.locator('[data-role="tab"]', { hasText: 'For me' }).click();
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);
  await page.locator('[data-role="artifact-row"]').click();
  await page.locator('[data-role="action-bar"] button', { hasText: 'Mark picked up' }).click();
  await page.locator('[data-role="list"] .empty').waitFor();
  assert.equal(await page.locator('[data-role="inbox-count"]').textContent(), '');
  // The open pane was re-read from the server, so the ack line names the picker.
  const ackLine = page.locator('[data-role="detail"] [data-role="ack"]');
  await ackLine.waitFor();
  assert.ok((await ackLine.textContent()).includes('pat'), 'the open pane shows who picked it up');
  const handoff = (await alice.list({ q: 'review/session.diff' })).artifacts[0];
  const detail = await alice.get(handoff.id);
  assert.equal(detail.acks.length, 1);
  assert.equal(detail.acks[0].by.user, 'pat', 'the pickup is attributed to the renamed viewer');

  // Live update: something published elsewhere appears without a reload.
  await page.locator('[data-role="tab"]', { hasText: 'All' }).click();
  await bob.publish({ name: 'live/new.txt', content: 'fresh' });
  await page.locator('[data-role="artifact-row"]', { hasText: 'live/new.txt' }).waitFor({ timeout: 8000 });
  await page.locator('[data-role="artifact-row"]', { hasText: 'review/session.diff' }).locator('.badge.ok').waitFor();

  // Selecting a row keeps focus; a refresh from another client keeps it there.
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="detail"] .md h3').waitFor();
  const focusedId = await page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-id'));
  assert.ok(focusedId, 'the clicked row keeps focus');
  await bob.publish({ name: 'focus/ping.txt', content: 'x' });
  await page.locator('[data-role="artifact-row"]', { hasText: 'focus/ping.txt' }).waitFor({ timeout: 8000 });
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-id')),
    focusedId,
    'a refresh restores focus to the same row',
  );

  // A pickup made elsewhere arrives as a live `acked` event carrying the full
  // record (ack_count and acks): the row badge and the open pane update in
  // place, with no re-list and no re-read of the artifact.
  const relists = [];
  const onRelist = (req) => {
    if (/\/v1\/artifacts(\?|\/[^/?]+\?)/.test(req.url())) relists.push(req.url());
  };
  page.on('request', onRelist);
  await bob.ack(plan.artifact.id, 'Reviewed');
  const planRow = page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' });
  await planRow.locator('[data-badge="picked-up"]').waitFor({ timeout: 8000 });
  await page.locator('[data-role="detail"] [data-role="ack"]', { hasText: 'Reviewed' }).waitFor();
  await page.waitForTimeout(400);
  page.off('request', onRelist);
  assert.deepEqual(relists, [], 'an ack event patches in place instead of re-listing or re-reading');
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-id')),
    focusedId,
    'focus survives the in-place update',
  );

  // Re-opening an already read artifact is served from the in-memory cache.
  let contentReads = 0;
  page.on('request', (req) => {
    if (/\/v1\/artifacts\/[^/?]+\?content=1/.test(req.url())) contentReads += 1;
  });
  await page.locator('[data-role="artifact-row"]', { hasText: 'live/new.txt' }).click();
  await page.locator('[data-role="detail"] .body pre').waitFor();
  const afterFirstRead = contentReads;
  assert.ok(afterFirstRead >= 1, 'the first open fetches the body');
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/compare.md' }).click();
  await page.waitForFunction(() => document.querySelector('[data-role="detail"] .body')?.textContent?.includes('three'));
  const beforeReopen = contentReads;
  await page.locator('[data-role="artifact-row"]', { hasText: 'live/new.txt' }).click();
  await page.locator('[data-role="detail"] .body pre').waitFor();
  await page.waitForTimeout(300);
  assert.equal(contentReads, beforeReopen, 'a cached artifact is not fetched again');

  // A burst of live events coalesces list refreshes: a leading one, then at most
  // one per 250 ms window. Checked as the gap between refreshes (browser clock),
  // which load cannot shrink, rather than as a count, which a slow burst raises.
  const listStarts = [];
  page.on('requestfinished', (req) => {
    if (req.url().includes('/v1/artifacts?')) listStarts.push(req.timing().startTime);
  });
  await Promise.all(Array.from({ length: 10 }, (_, i) => bob.publish({ name: `burst/${i}.txt`, content: `# ${i}\n` })));
  await page.locator('[data-role="artifact-row"]', { hasText: 'burst/9.txt' }).waitFor({ timeout: 10000 });
  await page.waitForTimeout(600);
  assert.equal(await page.locator('[data-role="artifact-row"]', { hasText: 'burst/' }).count(), 10);
  listStarts.sort((x, y) => x - y);
  const gaps = listStarts.slice(1).map((t, i) => Math.round(t - listStarts[i]));
  assert.ok(listStarts.length >= 1, 'the burst caused no list refresh');
  assert.ok(gaps.every((g) => g >= 240), `list refreshes closer than the 250 ms window: gaps ${gaps.join(', ')} ms`);

  // UI configuration: the view menu is keyboard operable, layout switches pane
  // behaviour, and the choices persist without being part of the invite link.
  await page.evaluate(() => document.querySelector('.baton')?.classList.remove('viewing'));
  await page.locator('.view-btn').click();
  assert.equal(await page.locator('.view-menu').isVisible(), true);
  await page.keyboard.press('ArrowDown');
  assert.ok(await page.evaluate(() => document.activeElement?.getAttribute('data-value')));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.view-menu').isVisible(), false);

  await page.locator('.view-btn').click();
  await page.locator('.view-option[data-value="focus"]').click();
  assert.equal(await page.locator('.baton').getAttribute('data-layout'), 'focus');
  await page.locator('.view-option[data-value="compact"]').click();
  assert.equal(await page.locator('.baton').getAttribute('data-density'), 'compact');
  await page.locator('.view-option[data-value="dark"]').click();
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  assert.ok(page.url().includes('theme=dark'), 'the address bar reflects the chosen view');
  await page.keyboard.press('Escape');

  // Focus layout shows one pane at a time, with a working back button.
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="detail"] .md h3').waitFor();
  assert.equal(await page.locator('[data-role="list"]').isVisible(), false);
  assert.equal(await page.locator('[data-role="back"]').isVisible(), true);
  await page.locator('[data-role="back"]').click();
  assert.equal(await page.locator('[data-role="list"]').isVisible(), true);
  const focusedRowId = () => page.evaluate(() => document.activeElement?.getAttribute('data-artifact-id') ?? '');
  assert.equal(await focusedRowId(), plan.artifact.id, 'Back puts focus on the row that was open');

  // Escape is Back in a one-pane layout.
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="detail"] .md h3').waitFor();
  assert.equal(await page.locator('[data-role="list"]').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-role')), 'back', 'focus moves into the detail, not to <body>');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-role="list"]').isVisible(), true);
  assert.equal(await focusedRowId(), plan.artifact.id);

  // The list is one Tab stop; arrow keys, Home and End move between rows.
  const rowCount = await page.locator('[data-role="artifact-row"]').count();
  assert.equal(await page.locator('[data-role="artifact-row"][tabindex="0"]').count(), 1);
  const ids = await page.locator('[data-role="artifact-row"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-artifact-id')));
  const at = ids.indexOf(plan.artifact.id);
  await page.keyboard.press('ArrowDown');
  assert.equal(await focusedRowId(), ids[Math.min(at + 1, rowCount - 1)]);
  await page.keyboard.press('End');
  assert.equal(await focusedRowId(), ids[rowCount - 1]);
  await page.keyboard.press('Home');
  assert.equal(await focusedRowId(), ids[0]);
  await page.keyboard.press('ArrowUp');
  assert.equal(await focusedRowId(), ids[0], 'ArrowUp stops at the first row');
  assert.equal(await page.locator('[data-role="artifact-row"][tabindex="0"]').getAttribute('data-artifact-id'), ids[0], 'Tab returns to the last focused row');
  await page.keyboard.press('Enter');
  await page.locator(`[data-role="detail-title"]`).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('artifact'), ids[0], 'Enter opens the focused row');
  await page.keyboard.press('Escape');

  // "/" jumps to search from anywhere outside a text field.
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-role')), 'search');
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="back"]').click();

  // A reload keeps what was open (the selection is in the address bar)...
  assert.ok(new URL(page.url()).searchParams.get('artifact'), 'the selection is in the URL');
  await page.reload();
  await page.locator('[data-role="detail"] .md h3').waitFor();
  assert.equal(await page.locator('[data-role="detail-title"]').textContent(), 'plans/auth.md v1');

  // ...and preferences survive a visit with no query string at all (storage).
  await page.goto(`${hub.url}/`);
  await page.waitForSelector('[data-role="artifact-item"]');
  assert.equal(await page.locator('.baton').getAttribute('data-layout'), 'focus');
  assert.equal(await page.locator('.baton').getAttribute('data-density'), 'compact');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');

  // A valid URL parameter wins over the stored choice; an invalid one falls
  // back to the stored choice rather than resetting the page.
  await page.goto(`${hub.url}/?theme=light&layout=nope&density=nope`);
  await page.waitForSelector('[data-role="artifact-item"]');
  assert.equal(await page.locator('.baton').getAttribute('data-layout'), 'focus');
  assert.equal(await page.locator('.baton').getAttribute('data-density'), 'compact');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');

  // Narrow screens switch to a single pane with a back button.
  await page.setViewportSize({ width: 420, height: 760 });
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="detail"] .md h3').waitFor();
  assert.equal(await page.locator('[data-role="list"]').isVisible(), false);
  await page.screenshot({ path: path.join(shots, 'web-ui-narrow.png') });
  await page.locator('[data-role="back"]').click();
  assert.equal(await page.locator('[data-role="list"]').isVisible(), true);

  // Public share page works in a clean browser context with no token at all.
  const shared = await alice.share(plan.artifact.id);
  const anon = await (await browser.newContext()).newPage();
  watch(anon);
  await anon.goto(shared.url);
  await anon.waitForSelector('.shared .md h2');
  assert.equal(await anon.locator('.shared h1').textContent(), 'plans/auth.md v1');
  // The share page reuses the gallery's detail head, without a back button.
  assert.equal(await anon.locator('.shared [data-role="provenance"] .chip.user').textContent(), 'alice');
  assert.equal(await anon.locator('.shared [data-role="back"]').count(), 0);
  assert.equal(await anon.locator('.shared [data-role="tags"]').textContent(), '#plan');
  assert.equal(await anon.getByRole('main').count(), 1, 'the shared artifact is the main landmark');
  assert.deepEqual(await anon.getByRole('heading', { level: 1 }).allTextContents(), ['plans/auth.md v1'], 'the shared title is the page heading');

  assert.deepEqual(problems, []);
  console.log('web UI e2e: ok (screenshots in data/tmp/)');
} finally {
  await browser?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
