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
const HANG_GUARD_MS = 120_000;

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

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  watch(page);
  // A hang guard for every wait, not a speed budget: no wait below races the real clock.
  page.setDefaultTimeout(HANG_GUARD_MS);
  // Every fetch the page starts, with the page's own time, recorded as it is called (not when
  // the network gets to it, which load delays unevenly).
  await page.addInitScript(() => {
    const calls = [];
    window.__fetches = calls;
    const original = window.fetch;
    window.fetch = function (input, init) {
      calls.push({ url: String(input instanceof Request ? input.url : input), t: performance.now() });
      return original.call(this, input, init);
    };
  });
  /** URLs of the fetches the page started since `from` (an index into the record). */
  const fetchesSince = (from) => page.evaluate((from) => window.__fetches.slice(from).map((c) => c.url), from);
  const fetchCount = () => page.evaluate(() => window.__fetches.length);
  /**
   * Wait inside the page until every timer it set up to `ms` ago has fired. Timers fire in
   * order of their due time, so after this one, a refresh the page scheduled (the 250 ms live
   * coalescing window) has started, however slow the machine is.
   */
  const pageTimersUpTo = (ms) => page.evaluate((ms) => new Promise((resolve) => setTimeout(resolve, ms)), ms);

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

  // Quick filters: status, kind and tag chips narrow the list in place, with a live
  // count, a shareable URL, and a clear path back to everything.
  const chip = (filter, value) => page.locator(`[data-role="quick-filter"][data-filter="${filter}"][data-value="${value}"]`);
  const summary = page.locator('[data-role="filter-count"]');
  await page.locator('[data-role="quick-filters"]').waitFor();
  assert.equal(await chip('state', 'waiting').locator('.qf-count').textContent(), '1');
  assert.equal(await chip('tag', 'plan').locator('.qf-count').textContent(), '1');
  assert.equal(await chip('kind', 'markdown').locator('.qf-count').textContent(), '3');
  assert.equal(await summary.textContent(), '', 'no count is announced until a filter is picked');
  await chip('tag', 'plan').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.equal(await page.locator('[data-role="artifact-item"]').getAttribute('data-artifact-id'), plan.artifact.id);
  assert.equal(await chip('tag', 'plan').getAttribute('aria-pressed'), 'true');
  assert.equal(await summary.textContent(), 'Showing 1 of 5 · #plan');
  assert.equal(new URL(page.url()).searchParams.get('tag'), 'plan');
  await chip('kind', 'diff').click();
  const qEmpty = page.locator('[data-role="empty"][data-state="empty"]');
  await qEmpty.waitFor();
  assert.match(await qEmpty.textContent(), /^No artifacts match DIFF · #plan\./);
  assert.equal(new URL(page.url()).searchParams.get('kind'), 'diff');
  // Clear from the empty state: everything is back, focus goes to a row, the URL is clean.
  await qEmpty.locator('[data-action="clear-quick-filters"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 5);
  assert.equal(new URL(page.url()).searchParams.get('tag'), null);
  assert.equal(new URL(page.url()).searchParams.get('kind'), null);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-role')), 'artifact-row');
  // Status: the handoff to web is waiting; nothing is picked up yet.
  await chip('state', 'waiting').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.ok((await page.locator('[data-role="artifact-item"]').textContent()).includes('review/session.diff'));
  assert.equal(await summary.textContent(), 'Showing 1 of 5 · Waiting');
  assert.equal(new URL(page.url()).searchParams.get('state'), 'waiting');
  await chip('state', 'waiting').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 5);
  // A link reproduces the filters, and a plain visit shows everything again.
  await page.goto(`${hub.url}/?tag=plan&kind=markdown`);
  await page.waitForSelector('[data-role="artifact-item"]');
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);
  assert.equal(await chip('tag', 'plan').getAttribute('aria-pressed'), 'true');
  assert.equal(await chip('kind', 'markdown').getAttribute('aria-pressed'), 'true');
  assert.equal(await summary.textContent(), 'Showing 1 of 5 · MD · #plan');
  // All three chips together in a link: the status, kind and tag come back pressed.
  await page.goto(`${hub.url}/?state=waiting&kind=diff`);
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.equal(await chip('state', 'waiting').getAttribute('aria-pressed'), 'true');
  assert.equal(await chip('kind', 'diff').getAttribute('aria-pressed'), 'true');
  assert.equal(await summary.textContent(), 'Showing 1 of 5 · Waiting · DIFF');
  // A tag typed in capitals is lowercased like the hub stores it; the first of two repeats wins.
  await page.goto(`${hub.url}/?tag=PLAN&tag=review`);
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.equal(await chip('tag', 'plan').getAttribute('aria-pressed'), 'true');
  assert.equal(await summary.textContent(), 'Showing 1 of 5 · #plan');
  // Hostile values in the link are dropped: nothing runs, no chip is pressed, everything shows.
  const hostile = new URLSearchParams({
    state: 'waiting"><img src=x onerror="window.__pwned=1',
    kind: '<script>window.__pwned=2</script>',
    tag: '<img src=x onerror=window.__pwned=3>',
  });
  await page.goto(`${hub.url}/?${hostile.toString()}`);
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 5);
  assert.equal(await page.locator('[data-role="quick-filter"][aria-pressed="true"]').count(), 0, 'no hostile chip is pressed');
  assert.equal(await page.locator('[data-role="quick-filters"] img, [data-role="quick-filters"] script').count(), 0);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.equal(await summary.textContent(), '');
  // A valid chip still works after the hostile link: ignore the junk, do not break the bar.
  await chip('tag', 'plan').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  await page.goto(`${hub.url}/`);
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 5);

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

  // Pathological markdown renders, loses no text, and creates no links. Its speed budget is
  // CPU time in test/render-budget.test.ts (this used to assert under 4 s of wall time).
  await page.locator('[data-role="artifact-row"]', { hasText: 'notes/hostile.md' }).click();
  await page.locator('[data-role="detail"] .md').waitFor();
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
  await page.locator('[data-role="artifact-row"]', { hasText: 'live/new.txt' }).waitFor();
  await page.locator('[data-role="artifact-row"]', { hasText: 'review/session.diff' }).locator('.badge.ok').waitFor();

  // Selecting a row keeps focus; a refresh from another client keeps it there.
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await page.locator('[data-role="detail"] .md h3').waitFor();
  const focusedId = await page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-id'));
  assert.ok(focusedId, 'the clicked row keeps focus');
  await bob.publish({ name: 'focus/ping.txt', content: 'x' });
  await page.locator('[data-role="artifact-row"]', { hasText: 'focus/ping.txt' }).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-id')),
    focusedId,
    'a refresh restores focus to the same row',
  );

  // A pickup made elsewhere arrives as a live `acked` event carrying the full
  // record (ack_count and acks): the row badge and the open pane update in
  // place, with no re-list and no re-read of the artifact.
  const beforeAck = await fetchCount();
  await bob.ack(plan.artifact.id, 'Reviewed');
  const planRow = page.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' });
  await planRow.locator('[data-badge="picked-up"]').waitFor();
  await page.locator('[data-role="detail"] [data-role="ack"]', { hasText: 'Reviewed' }).waitFor();
  // A re-list the event caused starts in the same step as the patch, or once the coalescing
  // window (250 ms) closes: after the page's own 260 ms timer, either would be on record.
  // (A 400 ms sleep on this side before, which load could outrun.)
  await pageTimersUpTo(260);
  const relists = (await fetchesSince(beforeAck)).filter((url) => /\/v1\/artifacts(\?|\/[^/?]+\?)/.test(url));
  assert.deepEqual(relists, [], 'an ack event patches in place instead of re-listing or re-reading');
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-id')),
    focusedId,
    'focus survives the in-place update',
  );

  // Re-opening an already read artifact is served from the in-memory cache.
  const contentReads = async (from) => (await fetchesSince(from)).filter((url) => /\/v1\/artifacts\/[^/?]+\?content=1/.test(url)).length;
  const beforeFirstRead = await fetchCount();
  await page.locator('[data-role="artifact-row"]', { hasText: 'live/new.txt' }).click();
  await page.locator('[data-role="detail"] .body pre').waitFor();
  assert.ok((await contentReads(beforeFirstRead)) >= 1, 'the first open fetches the body');
  await page.locator('[data-role="artifact-row"]', { hasText: 'plans/compare.md' }).click();
  await page.waitForFunction(() => document.querySelector('[data-role="detail"] .body')?.textContent?.includes('three'));
  const beforeReopen = await fetchCount();
  await page.locator('[data-role="artifact-row"]', { hasText: 'live/new.txt' }).click();
  await page.locator('[data-role="detail"] .body pre').waitFor();
  // A read the click started is on record already; one deferred by a page timer of up to
  // 300 ms would be after this. (A 300 ms sleep on this side before.)
  await pageTimersUpTo(300);
  assert.equal(await contentReads(beforeReopen), 0, 'a cached artifact is not fetched again');

  // A burst of live events coalesces list refreshes: a leading one, then at most
  // one per 250 ms window. Checked as the gap between refreshes rather than as a count,
  // which a slow burst raises. The gaps are taken when the page calls fetch (the coalescing
  // timer calls it directly), not when the request starts: under load the network start lags
  // the call by different amounts, and a gap of 232 ms was seen (2026-12-19 and 2026-12-13).
  const beforeBurst = await fetchCount();
  await Promise.all(Array.from({ length: 10 }, (_, i) => bob.publish({ name: `burst/${i}.txt`, content: `# ${i}\n` })));
  // All ten on screen (one refresh may show only some of them; a trailing one follows).
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-role="artifact-row"]')].filter((r) => r.textContent.includes('burst/')).length === 10,
  );
  // Any refresh still owed to the last window has started by the end of this page timer.
  await pageTimersUpTo(260);
  const listStarts = await page.evaluate((from) => window.__fetches.slice(from).filter((c) => c.url.includes('/v1/artifacts?')).map((c) => c.t), beforeBurst);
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


  // Phone widths 390-420 px: the quick filter bar fits without a sideways scroll, chips toggle
  // with the keyboard in place, and the live count and Clear filters stay on screen.
  for (const width of [390, 405, 420]) {
    await page.setViewportSize({ width, height: 760 });
    await page.goto(`${hub.url}/`);
    await page.waitForSelector('[data-role="artifact-item"]');
    const total = await page.locator('[data-role="artifact-item"]').count();
    await page.goto(`${hub.url}/?tag=plan`);
    await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
    const fit = await page.evaluate(() => {
      const bar = document.querySelector('[data-role="quick-filters"]');
      const doc = document.documentElement;
      return { doc: doc.scrollWidth, win: window.innerWidth, bar: bar.scrollWidth, barClient: bar.clientWidth };
    });
    assert.ok(fit.doc <= fit.win + 1, `${width}px: the page does not scroll sideways (${fit.doc} > ${fit.win})`);
    assert.ok(fit.bar <= fit.barClient + 1, `${width}px: the filter bar does not scroll sideways (${fit.bar} > ${fit.barClient})`);
    assert.equal(await summary.textContent(), `Showing 1 of ${total} · #plan`);
    // Space toggles the focused chip off and focus stays on it; Enter turns it back on.
    const planChip = chip('tag', 'plan');
    await planChip.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction((n) => document.querySelectorAll('[data-role="artifact-item"]').length === n, total);
    assert.equal(await planChip.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'plan', `${width}px: focus stays on the chip after Space`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
    assert.equal(await planChip.getAttribute('aria-pressed'), 'true');
    assert.equal(await summary.textContent(), `Showing 1 of ${total} · #plan`);
    await page.locator('[data-role="clear-quick-filters"]').click();
    await page.waitForFunction((n) => document.querySelectorAll('[data-role="artifact-item"]').length === n, total);
    assert.equal(new URL(page.url()).searchParams.get('tag'), null);
  }
  await page.setViewportSize({ width: 420, height: 760 });
  await page.setViewportSize({ width: 1200, height: 760 });

  // Public share page works in a clean browser context with no token at all.
  const shared = await alice.share(plan.artifact.id);
  const anon = await (await browser.newContext()).newPage();
  anon.setDefaultTimeout(HANG_GUARD_MS);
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
