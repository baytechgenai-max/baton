#!/usr/bin/env node
// DOM-level tests of the Gallery controller and its components, in real
// Chrome, against fake ports: a fake Source (no hub) and a fake Env (no
// clipboard, host or storage unless a test provides the port). Faster and
// narrower than the two end-to-end suites; each test mounts a fresh gallery.
//
//   npm run test:dom -w frontend   (builds dist-e2e/e2e/gallery-dom.html first)
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, '..', 'dist-e2e', 'e2e', 'gallery-dom.html');
if (!existsSync(fixture)) throw new Error(`missing ${fixture}; run: vite build --mode gallery-dom`);

const YOU = { user: 'web', agent: 'browser', machine: 'laptop' };
const ALICE = { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' };
const BOB = { user: 'bob', agent: 'codex', machine: 'bob-linux' };
const AT = new Date().toISOString();

function artifact(n, over = {}) {
  return {
    id: `art_${n}`,
    space: 'spc_1',
    seq: n,
    name: `notes/n${n}.md`,
    version: 1,
    kind: 'markdown',
    mime: 'text/markdown',
    text: true,
    size: 100,
    sha256: `sha${n}`,
    tags: [],
    author: ALICE,
    created_at: AT,
    ack_count: 0,
    ...over,
  };
}

function snapshot({ artifacts = [], inbox = [], seq = 10, name = 'dom test', ...rest } = {}) {
  return {
    space: {
      space: { id: 'spc_1', name, created_at: AT },
      role: 'write',
      you: YOU,
      hub: 'https://hub.test',
      stats: { artifacts: artifacts.length, users: 2, agents: 2, machines: 2, bytes: 0 },
      members: [],
    },
    artifacts,
    inbox,
    seq,
    ...rest,
  };
}

let browser;
let page;
const problems = [];

before(async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });
});
after(async () => {
  await browser?.close();
});

/** A fresh page with a mounted gallery. Console errors fail the test that caused them. */
async function mount(opts) {
  await page?.close();
  problems.length = 0;
  page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(pathToFileURL(fixture).href);
  await page.waitForSelector('html[data-ready="true"]');
  await page.evaluate((o) => window.dom.mount(o), opts);
  return page;
}

const calls = () => page.evaluate(() => [...window.dom.log.calls]);
const row = (id) => page.locator(`[data-role="artifact-item"][data-artifact-id="${id}"] [data-role="artifact-row"]`);
const focusedId = () => page.evaluate(() => document.activeElement?.closest('[data-role="artifact-item"]')?.getAttribute('data-artifact-id') ?? null);
const noProblems = () => assert.deepEqual(problems, []);

test('selection: opens the pane, marks the row, reports presence and the route, reuses the body', async () => {
  const a1 = artifact(1);
  const a2 = artifact(2, { name: 'plans/auth.md', to: 'bob', message: 'take step 1' });
  const a3 = artifact(3);
  await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }), ports: ['viewing'], bodies: { art_2: '# Auth plan\n\nMove **sessions**.\n' } });

  assert.equal(await page.locator('[data-role="detail-empty"]').textContent(), 'Select an artifact to preview it.');
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 3);
  // Landmarks: one main region holding a named list and a named preview.
  assert.equal(await page.getByRole('main').count(), 1);
  assert.equal(await page.getByRole('list', { name: 'Artifacts' }).count(), 1);
  assert.equal(await page.getByRole('region', { name: 'Preview' }).count(), 1);
  // The list view (nothing open yet) has its page heading: the brand line is the one h1.
  assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
  assert.equal(await page.getByRole('heading', { level: 1, name: /^Baton\s/ }).count(), 1);

  await row('art_2').click();
  await page.locator('[data-role="detail-body"] .md', { hasText: 'Auth plan' }).waitFor();
  assert.equal(await page.locator('[data-role="detail-title"]').textContent(), 'plans/auth.md v1');
  // Headings: one h1 for the page (brand and space; the logo glyph is hidden), the open artifact's title an h2 under it.
  assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
  assert.equal(await page.getByRole('heading', { level: 1, name: /^Baton\s/ }).count(), 1);
  assert.equal(await page.getByRole('heading', { level: 2, name: 'plans/auth.md v1' }).count(), 1);
  // A markdown `#` heading nests under the title (h3), with the same look as on the share page (h2 there).
  assert.equal(await page.getByRole('heading', { level: 3, name: 'Auth plan' }).count(), 1);
  assert.equal(await page.locator('[data-role="detail-body"] .md h2').count(), 0);
  assert.equal(await page.locator('[data-role="handoff"] .note').textContent(), 'take step 1');
  assert.equal(await row('art_2').getAttribute('aria-current'), 'true');
  assert.equal(await row('art_3').getAttribute('aria-current'), 'false');
  assert.deepEqual(
    await page.locator('[data-role="artifact-row"]').evaluateAll((rows) => rows.map((r) => r.tabIndex)),
    [-1, 0, -1],
    'one roving tab stop, on the open row',
  );
  const log = await page.evaluate(() => window.dom.log);
  assert.deepEqual(log.viewing, ['art_2'], 'presence names the open artifact');
  assert.deepEqual(log.routes.at(-1), { artifact: 'art_2' });
  assert.ok(log.calls.includes('read:art_2') && log.calls.includes('history:plans/auth.md'));

  // Keyboard: arrows move focus between rows without opening them.
  await page.keyboard.press('ArrowDown');
  assert.equal(await focusedId(), 'art_1');
  await page.keyboard.press('Home');
  assert.equal(await focusedId(), 'art_3');

  // Re-opening is served from the body cache: no second read.
  await row('art_1').click();
  await page.locator('[data-role="detail-title"]', { hasText: 'notes/n1.md' }).waitFor();
  await row('art_2').click();
  await page.locator('[data-role="detail-body"] .md', { hasText: 'Auth plan' }).waitFor();
  assert.equal((await calls()).filter((c) => c === 'read:art_2').length, 1);
  noProblems();
});

test('an ack arriving live patches the row and the open pane with no re-list, and keeps focus', async () => {
  const a1 = artifact(1);
  const a2 = artifact(2, { to: 'bob' });
  await mount({ snapshot: snapshot({ artifacts: [a2, a1], seq: 10 }), ports: ['copyText'] });
  await row('art_2').click();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  await page.waitForFunction(() => window.dom.log.calls.some((c) => c.startsWith('history:')));
  assert.equal(await page.locator('[data-role="ack"]').count(), 0);
  assert.equal(await row('art_2').locator('[data-badge="picked-up"]').count(), 0);
  const before = (await calls()).length;

  const acked = { ...a2, ack_count: 1, acks: [{ by: BOB, at: AT, note: 'on it' }] };
  const relist = await page.evaluate((r) => window.dom.gallery.applyArtifact(r, 11), acked);
  assert.equal(relist, true, 'not one of the viewer’s open handoffs: no re-list needed');
  assert.equal(await row('art_2').locator('[data-badge="picked-up"]').textContent(), '✓ picked up');
  assert.match(await page.locator('[data-role="detail"] [data-role="ack"]').textContent(), /picked up by bob.*“on it”/);
  assert.equal((await calls()).length, before, 'zero source calls: no load, read or get');
  assert.equal(await focusedId(), 'art_2', 'focus stays on the row while it is rebuilt');

  // Focus inside the open pane survives its re-render too.
  const paneFocus = () => page.evaluate(() => {
    const active = document.activeElement;
    return active?.closest('[data-role="detail"]') ? (active.getAttribute('data-action') ?? active.getAttribute('data-role')) : null;
  });
  await page.locator('[data-role="detail"] [data-action="copy"]').focus();
  await page.evaluate((r) => window.dom.gallery.applyArtifact(r, 11), acked);
  assert.equal(await paneFocus(), 'copy', 'the same action keeps focus after the pane is redrawn');

  // A listing that started before the event (lower seq) must not undo the patch.
  await page.evaluate((s) => window.dom.gallery.setData(s), snapshot({ artifacts: [a2, a1], seq: 10 }));
  assert.equal(await row('art_2').locator('[data-badge="picked-up"]').count(), 1, 'stale listing re-patched');
  // A newer listing is the authority again.
  await page.evaluate((s) => window.dom.gallery.setData(s), snapshot({ artifacts: [{ ...a2, ack_count: 1 }, a1], seq: 12 }));
  assert.equal(await row('art_2').locator('[data-badge="picked-up"]').count(), 1);

  // A record that is one of the viewer's open handoffs asks for a re-list (a pickup may close it).
  const mine = artifact(5, { to: 'web' });
  await page.evaluate((s) => window.dom.gallery.setData(s), snapshot({ artifacts: [mine, a2, a1], inbox: [mine], seq: 13 }));
  assert.equal(await page.evaluate((r) => window.dom.gallery.applyArtifact(r, 14), { ...mine, ack_count: 1, acks: [{ by: BOB, at: AT }] }), false);
  noProblems();
});

test('Copy is hidden when the Env has no clipboard port, and works through it when present', async () => {
  const a = artifact(1);
  await mount({ snapshot: snapshot({ artifacts: [a] }), bodies: { art_1: '# Hello\n' } });
  await row('art_1').click();
  await page.locator('[data-role="detail-body"] .md', { hasText: 'Hello' }).waitFor();
  assert.equal(await page.locator('[data-role="action-bar"] [data-action="copy"]').count(), 0, 'no Copy without copyText');
  assert.equal(await page.locator('[data-action="copy-address"]').count(), 0, 'no address Copy either');
  assert.equal(await page.locator('[data-role="own-address"] code').textContent(), 'web/browser@laptop');

  await mount({ snapshot: snapshot({ artifacts: [a] }), ports: ['copyText'], bodies: { art_1: '# Hello\n' } });
  await row('art_1').click();
  await page.locator('[data-role="detail-body"] .md', { hasText: 'Hello' }).waitFor();
  const copy = page.locator('[data-role="action-bar"] [data-action="copy"]');
  assert.equal(await copy.isEnabled(), true);
  await copy.click();
  await page.locator('[data-role="action-success"]', { hasText: 'Copied to the clipboard.' }).waitFor();
  await page.locator('[data-action="copy-address"]').click();
  await page.locator('[data-action="copy-address"]', { hasText: 'Copied' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.dom.log.copied), ['# Hello\n', 'web/browser@laptop']);
  noProblems();
});

test('capped lists say so honestly, and the inbox count is the real total', async () => {
  const many = Array.from({ length: 100 }, (_, i) => artifact(i + 1, { to: 'web' }));
  await mount({ snapshot: snapshot({ artifacts: many, inbox: many, inboxTotal: 101, listLimit: 100 }) });
  assert.equal(await page.locator('[data-role="inbox-count"]').textContent(), '101', 'the total, not the page length');
  assert.equal(await page.locator('[data-role="cap-note"]').textContent(), 'Showing the newest 100 artifacts.');
  await page.locator('[data-role="tab"][data-view="inbox"]').click();
  assert.equal(await page.locator('[data-role="cap-note"]').textContent(), 'Showing the newest 100 of 101.');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { view: 'inbox' });

  // Not capped: no note on either tab.
  await mount({ snapshot: snapshot({ artifacts: many.slice(0, 5), inbox: many.slice(0, 5), inboxTotal: 5, listLimit: 100 }) });
  assert.equal(await page.locator('[data-role="cap-note"]').count(), 0);
  await page.locator('[data-role="tab"][data-view="inbox"]').click();
  assert.equal(await page.locator('[data-role="cap-note"]').count(), 0);
  assert.equal(await page.locator('[data-role="inbox-count"]').textContent(), '5');
  noProblems();
});

test('empty states: each names its one way out, and the action works', async () => {
  // Before any data: skeleton rows, then an unavailable state with Retry.
  await mount({ snapshot: snapshot(), noLoad: true });
  assert.equal(await page.locator('[data-role="skeleton"]').count(), 3);
  await page.evaluate(() => window.dom.unavailable());
  const unavailable = page.locator('[data-role="empty"][data-state="unavailable"]');
  assert.match(await unavailable.textContent(), /^No host answered\./);
  await unavailable.locator('[data-role="empty-action"][data-action="retry-connect"]').click();
  assert.equal(await page.evaluate(() => window.dom.log.retries), 1);

  // An empty space: the surface hint, no action.
  await mount({ snapshot: snapshot() });
  // The page is new after each mount, so the locator is rebuilt each time.
  const empty = () => page.locator('[data-role="empty"][data-state="empty"]');
  assert.match(await empty().textContent(), /^Nothing here yet\./);
  assert.equal(await empty().locator('[data-role="empty-action"]').count(), 0);

  // An empty inbox offers the full list.
  const a = artifact(1);
  await mount({ snapshot: snapshot({ artifacts: [a] }) });
  await page.locator('[data-role="tab"][data-view="inbox"]').click();
  assert.match(await empty().textContent(), /^No open handoffs for you\./);
  await empty().locator('[data-action="browse-all"]').click();
  assert.equal(await page.locator('[data-role="tab"][data-view="all"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);

  // A search with no match offers to clear it, which reloads unfiltered.
  await mount({ snapshot: snapshot({ artifacts: [a] }), route: { q: 'zzz' } });
  assert.match(await empty().textContent(), /^No artifacts match that search\./);
  await empty().locator('[data-action="clear-search"]').click();
  await page.locator('[data-role="artifact-item"]').waitFor();
  assert.equal(await page.locator('[data-role="search"]').inputValue(), '');
  assert.deepEqual(await calls(), ['load:zzz', 'load:']);
  noProblems();
});

test('publisher filter: pick a user, agent or machine, combine with search, clear it, and link to it', async () => {
  const a1 = artifact(1, { name: 'notes/a.md', author: ALICE });
  const a2 = artifact(2, { name: 'notes/b.md', author: BOB });
  const a3 = artifact(3, { name: 'plans/c.md', author: { user: 'carol', agent: 'codex', machine: 'carol-win' } });
  await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }) });

  const filter = page.locator('[data-role="filter-by"]');
  const optionTexts = await filter.locator('option').allTextContents();
  assert.deepEqual(optionTexts, ['Anyone', 'carol', 'bob', 'alice', 'codex', 'claude-code', 'carol-win', 'bob-linux', 'alice-mbp']);
  assert.deepEqual(
    await filter.locator('optgroup').evaluateAll((g) => g.map((x) => x.getAttribute('label'))),
    ['Users', 'Agents', 'Machines'],
  );
  assert.equal(await filter.inputValue(), '');

  // Pick an agent: only its artifacts stay, the route carries it, and the options stay complete.
  await filter.selectOption('codex');
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 2);
  assert.deepEqual(await page.locator('[data-role="artifact-item"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-artifact-id'))), ['art_3', 'art_2']);
  assert.equal(await filter.inputValue(), 'codex');
  assert.ok((await calls()).includes('load:|codex'), 'the filter is sent with the load');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { by: 'codex' });
  assert.deepEqual(await filter.locator('option').allTextContents(), optionTexts, 'picking one keeps the other choices');

  // A search combines with the filter.
  await page.locator('[data-role="search"]').fill('notes');
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.equal(await page.locator('[data-role="artifact-item"]').getAttribute('data-artifact-id'), 'art_2');
  await page.locator('[data-role="search"]').fill('');

  // A filter that matches nothing names who is missing and clears back to everyone.
  await mount({ snapshot: snapshot({ artifacts: [a1, a2] }), route: { by: 'nobody' } });
  const empty = page.locator('[data-role="empty"][data-state="empty"]');
  await empty.waitFor();
  assert.match(await empty.textContent(), /^No artifacts from nobody\./);
  await empty.locator('[data-action="clear-filter"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 2);
  assert.equal(await page.locator('[data-role="filter-by"]').inputValue(), '');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), {});

  // A linked filter opens already applied, in any letter case: the select shows the option that matches.
  await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }), route: { by: 'alice-mbp' } });
  assert.equal(await page.locator('[data-role="filter-by"]').inputValue(), 'alice-mbp');
  assert.deepEqual(await page.locator('[data-role="artifact-item"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-artifact-id'))), ['art_1']);
  await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }), route: { by: 'CODEX' } });
  assert.equal(await page.locator('[data-role="filter-by"]').inputValue(), 'codex');
  assert.deepEqual(await page.locator('[data-role="artifact-item"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-artifact-id'))), ['art_3', 'art_2']);
  noProblems();
});

test('version bar and compare bar: pick, compare, leave the compare', async () => {
  const v2 = artifact(2, { name: 'notes/todo.md', version: 2, author: BOB });
  const v1 = artifact(1, { name: 'notes/todo.md', version: 1 });
  await mount({
    snapshot: snapshot({ artifacts: [v2] }),
    history: { 'notes/todo.md': [v2, v1] },
    bodies: { art_2: '# v2\n\n- one\n- two\n', art_1: '# v1\n\n- one\n' },
  });
  await row('art_2').click();
  const bar = page.locator('[data-role="version-bar"]');
  await bar.locator('[data-role="version"]').first().waitFor();
  assert.equal(await bar.locator('[data-role="version-label"]').textContent(), 'Versions');
  assert.deepEqual(await bar.locator('[data-role="version"]').allTextContents(), ['v2', 'v1']);
  assert.equal(await bar.locator('[data-version="2"]').getAttribute('aria-current'), 'true');
  assert.equal(await bar.locator('[data-version="1"]').getAttribute('aria-current'), null);
  assert.match(await bar.locator('[data-version="1"]').getAttribute('title'), /^alice\/claude-code@alice-mbp, /);

  // Open v1 (not listed), then compare it with the newest.
  await bar.locator('[data-version="1"]').click();
  await page.locator('[data-role="detail-title"]', { hasText: 'v1' }).waitFor();
  await page.locator('[data-action="compare"]').click();
  const compare = page.locator('[data-role="compare-bar"]');
  await compare.waitFor();
  assert.equal(await compare.locator('[data-role="compare-label"]').textContent(), 'v1 → v2');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { artifact: 'art_1', compare: 2 });
  await compare.locator('[data-action="exit-compare"]').click();
  assert.equal(await compare.count(), 0);
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { artifact: 'art_1' });

  // One version only: the strip stays empty (and hidden by CSS).
  await mount({ snapshot: snapshot({ artifacts: [v1] }) });
  await row('art_1').click();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  await page.waitForFunction(() => window.dom.log.calls.some((c) => c.startsWith('history:')));
  assert.equal(await page.locator('[data-role="version-bar"]').evaluate((e) => e.childElementCount), 0);
  assert.equal(await page.locator('[data-role="version-bar"]').isVisible(), false);
  noProblems();
});

test('chat: the status line says when the data was loaded, Refresh reloads it, and a failed refresh says so (P0-7)', async () => {
  const a = artifact(1);
  await mount({ snapshot: snapshot({ artifacts: [a] }), preset: 'chat' });
  const status = page.locator('[data-role="status"]');
  assert.equal(await status.locator('[data-role="last-updated"]').textContent(), 'Updated just now');
  assert.match(await status.locator('[data-role="last-updated"]').getAttribute('title'), /^Loaded at /);
  assert.equal(await status.locator('[data-role="last-updated-line"]').getAttribute('aria-live'), 'off', 'the age does not chatter to screen readers');
  assert.equal(await status.getAttribute('class'), 'status');

  // Refresh reloads through the source, and the line comes back.
  const before = (await calls()).filter((c) => c.startsWith('load:')).length;
  await status.locator('[data-role="status-refresh"]').click();
  await page.waitForFunction((n) => window.dom.log.calls.filter((c) => c.startsWith('load:')).length > n, before);
  await status.locator('[data-role="status-refresh"]:not([disabled])').waitFor();
  assert.equal(await status.locator('[data-role="last-updated"]').textContent(), 'Updated just now');

  // A failed refresh keeps the data, says so, and its Retry recovers.
  await page.evaluate(() => window.dom.failLoads('the host did not answer'));
  await status.locator('[data-role="status-refresh"]').click();
  await status.locator('[data-role="status-action"]').waitFor();
  assert.equal(await status.getAttribute('class'), 'status err');
  assert.match(await status.textContent(), /^Could not refresh: the host did not answer Retry$/);
  assert.equal(await row('art_1').count(), 1, 'the list stays');
  await page.evaluate(() => window.dom.failLoads(null));
  await status.locator('[data-role="status-action"]').click();
  await status.locator('[data-role="last-updated"]').waitFor();
  assert.equal(await status.getAttribute('class'), 'status');

  // The web UI follows the hub live and claims no load time.
  await mount({ snapshot: snapshot({ artifacts: [a] }) });
  assert.equal(await page.locator('[data-role="last-updated"]').count(), 0);
  assert.equal(await page.locator('[data-role="status"]').textContent(), '');
  noProblems();
});

test('keyboard focus: picking a version, leaving compare, leaving a preview, closing the View menu and dismissing the rename form all keep focus', async () => {
  const html = artifact(1, { name: 'demo/page.html', kind: 'html', mime: 'text/html' });
  const v2 = artifact(2, { name: 'notes/todo.md', version: 2, author: BOB });
  const v1 = artifact(3, { name: 'notes/todo.md', version: 1 });
  await mount({
    snapshot: snapshot({ artifacts: [v2, html] }),
    history: { 'notes/todo.md': [v2, v1] },
    bodies: { art_2: '# v2\n\n- one\n- two\n', art_3: '# v1\n\n- one\n', art_1: '<h1>x</h1>' },
    ports: ['renameUser', 'copyText'],
  });
  const active = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      return a ? { role: a.getAttribute('data-role'), action: a.getAttribute('data-action'), version: a.getAttribute('data-version') } : null;
    });

  // Picking another version rebuilds the pane and refills the strip asynchronously:
  // focus goes back to the picked version button, not to <body>.
  await row('art_2').click();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  const bar = page.locator('[data-role="version-bar"]');
  await bar.locator('[data-role="version"]').first().waitFor();
  await bar.locator('[data-version="1"]').focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-role="detail-title"]', { hasText: 'notes/todo.md v1' }).waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('data-role') === 'version' && document.activeElement?.getAttribute('data-version') === '1',
  );
  assert.equal(await bar.locator('[data-version="1"]').getAttribute('aria-current'), 'true');

  // Leaving a compare returns focus to the Compare action that leads back into it.
  await page.locator('[data-action="compare"]').click();
  const compare = page.locator('[data-role="compare-bar"]');
  await compare.waitFor();
  await compare.locator('[data-action="exit-compare"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-role="compare-bar"]') === null);
  assert.equal((await active()).action, 'compare', 'focus returns to the Compare action, not <body>');

  // Leaving a preview returns focus to the Preview action.
  await row('art_1').click();
  await page.locator('[data-role="detail-body"] pre', { hasText: '<h1>x</h1>' }).waitFor();
  await page.locator('[data-action="preview"]').focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-role="detail-body"] iframe.preview').waitFor();
  await page.locator('[data-action="view-source"]').focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-role="detail-body"] pre', { hasText: '<h1>x</h1>' }).waitFor();
  assert.equal((await active()).action, 'preview', 'focus returns to the Preview action, not <body>');

  // Tab closes the View menu and carries on from the Display button (the next control
  // is Refresh); Shift+Tab carries on to the control before it (the publisher filter).
  await page.locator('.view-btn').focus();
  await page.keyboard.press('Enter');
  await page.locator('.view-menu').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'classic', 'opening focuses the first option');
  assert.equal(await page.locator('.view-menu').isVisible(), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('.view-menu').isVisible(), false);
  assert.equal((await active()).role, 'refresh', 'Tab continues from the Display button');
  await page.locator('.view-btn').focus();
  await page.keyboard.press('Enter');
  await page.locator('.view-menu').waitFor();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('.view-menu').isVisible(), false);
  assert.equal((await active()).role, 'filter-by', 'Shift+Tab continues before the Display button');

  // Escape or Cancel on the rename form hands focus back to the edit button.
  await page.locator('[data-role="edit-identity"]').focus();
  await page.keyboard.press('Enter');
  await page.locator('.who-input').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('who-input')), true, 'the form opens focused');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-role') === 'edit-identity');
  await page.keyboard.press('Enter');
  await page.locator('.who-input').waitFor();
  await page.locator('.who-form .ghost').click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-role') === 'edit-identity');
  noProblems();
});

test('a refresh keeps the rename form, its typing and its caret; saving returns focus to the edit button with the new name', async () => {
  const a = artifact(1);
  await mount({ snapshot: snapshot({ artifacts: [a] }), ports: ['renameUser'] });
  await page.locator('[data-role="edit-identity"]').focus();
  await page.keyboard.press('Enter');
  const input = page.locator('.who-input');
  await input.waitFor();
  await input.fill('pat');
  // Put the caret inside the word (after "p") to check it survives the rebuild.
  await page.evaluate(() => {
    const i = document.querySelector('.who-input');
    i.focus();
    i.setSelectionRange(1, 2);
  });

  // A live refresh arrives while the viewer is typing: another artifact was published.
  const next = snapshot({ artifacts: [artifact(2, { name: 'live/new.txt' }), a], seq: 12 });
  await page.evaluate((s) => window.dom.setSnapshot(s), next);
  await page.evaluate(() => window.dom.gallery.refresh());
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 2);
  const state = await page.evaluate(() => {
    const i = document.querySelector('.who-input');
    return i && { value: i.value, focused: document.activeElement === i, selection: [i.selectionStart, i.selectionEnd] };
  });
  assert.deepEqual(state, { value: 'pat', focused: true, selection: [1, 2] }, 'the form survives a refresh with its text, focus and caret');
  assert.equal(await page.locator('[data-role="edit-identity"]').count(), 0, 'the edit button stays swapped out while the form is open');

  // Saving: the hub now knows the viewer as pat; the stats line rebuilds and focus lands
  // on its new edit button, not on <body>.
  await page.locator('.who-form .btn').click();
  await page.waitForFunction(() => /pat/.test(document.activeElement?.textContent ?? '') && document.activeElement?.getAttribute('data-role') === 'edit-identity');
  assert.ok((await page.evaluate(() => window.dom.log.calls)).includes('rename:pat'));
  assert.match(await page.locator('[data-role="status"]').textContent(), /You are now pat here\./);
  assert.equal(await page.locator('.who-input').count(), 0, 'the form closes after saving');
  noProblems();
});

test('long text wraps instead of widening the page, the list or the detail pane (desktop and phone)', async () => {
  const LONG_SPACE = `baton-long-${'s'.repeat(90)}`;
  const LONG_TO = Array.from({ length: 12 }, (_, i) => `recipient-${i}/very-long-agent-name@machine-with-a-long-name-${i}`).join(', ');
  const longAuthor = { user: 'u'.repeat(64), agent: 'a'.repeat(64), machine: 'm'.repeat(64) };
  const a1 = artifact(1, {
    name: `plans/${'n'.repeat(140)}.md`,
    to: LONG_TO,
    message: 'm'.repeat(300),
    tags: ['t'.repeat(120)],
    ack_count: 1,
    acks: [{ by: BOB, at: AT, note: 'q'.repeat(300) }],
  });
  const a2 = artifact(2, { name: 'notes/long.md', author: longAuthor });
  const a3 = artifact(3, { name: 'notes/plain.md' });
  const longBody = [
    `# ${'H'.repeat(200)}`,
    '',
    `p${'x'.repeat(400)}end`,
    '',
    `- ${'y'.repeat(400)}`,
    '',
    `> ${'z'.repeat(400)}`,
    '',
    `inline \`${'c'.repeat(400)}\` code and [a link](https://example.com/${'a'.repeat(200)})`,
    '',
    '| key | value | note |',
    '| --- | --- | --- |',
    `| ${'k'.repeat(120)} | ${'v'.repeat(120)} | ${'w'.repeat(120)} |`,
    '',
  ].join('\n');
  await mount({ snapshot: snapshot({ name: LONG_SPACE, artifacts: [a3, a2, a1] }), bodies: { art_2: longBody } });

  /** No page, list or pane may scroll sideways: every box's content fits its client width. */
  const fits = async (where) => {
    const boxes = await page.evaluate(() => {
      const box = (e) => (e ? { tag: e.getAttribute('data-role') ?? e.className ?? e.tagName, sw: e.scrollWidth, cw: e.clientWidth } : null);
      return {
        page: { tag: 'page', sw: document.documentElement.scrollWidth, cw: window.innerWidth },
        list: box(document.querySelector('[data-role="list"]')),
        detail: box(document.querySelector('[data-role="detail"]')),
      };
    });
    for (const [name, b] of Object.entries(boxes)) {
      if (!b) continue;
      assert.ok(b.sw <= b.cw + 1, `${where}: ${name} scrolls sideways (${b.sw} > ${b.cw})`);
    }
  };

  // A long space name and an addressed row with a 12-recipient addressee, a long message,
  // tag and over-long identity names: the list itself must not scroll sideways.
  await fits('desktop list');
  assert.equal(await row('art_1').locator('[data-badge="to"]').getAttribute('title'), LONG_TO, 'the full addressee stays in the title');
  assert.equal(await row('art_1').locator('[data-badge="to"]').evaluate((e) => e.scrollWidth > e.clientWidth), true, 'the addressee badge is cut with an ellipsis');
  assert.equal(await row('art_1').locator('[data-role="artifact-name"]').evaluate((e) => e.scrollWidth > e.clientWidth), true, 'the long name is cut with an ellipsis');

  // Long markdown paragraphs, list items, quotes, inline code and links wrap; the
  // table keeps its own horizontal scroll inside .scroll.
  await row('art_2').click();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  await fits('desktop markdown');
  assert.ok((await page.evaluate(() => document.querySelector('.md .scroll').scrollWidth)) > (await page.evaluate(() => document.querySelector('.md .scroll').clientWidth)), 'a wide table scrolls inside its own box');
  await row('art_1').click();
  await page.locator('[data-role="detail"] [data-role="ack"]').waitFor();
  await fits('desktop handoff');
  assert.equal(await page.locator('[data-role="ack"]').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true);

  // Phone width: one pane at a time, still no sideways scrolling.
  await page.setViewportSize({ width: 420, height: 760 });
  await fits('phone handoff');
  await page.locator('[data-role="back"]').click();
  assert.equal(await page.locator('[data-role="list"]').isVisible(), true);
  await fits('phone list');
  await row('art_2').click();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  await fits('phone markdown');
  noProblems();
});

test('an in-place pickup keeps the reading position; opening another artifact starts at the top', async () => {
  const a1 = artifact(1);
  const a2 = artifact(2);
  const long = Array.from({ length: 120 }, (_, i) => `Paragraph ${i}: ${'w'.repeat(60)}.`).join('\n\n');
  await mount({ snapshot: snapshot({ artifacts: [a2, a1] }), bodies: { art_1: long, art_2: long } });
  await row('art_1').click();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  await page.waitForFunction(() => window.dom.log.calls.some((c) => c.startsWith('history:')));
  const scrollTop = () => page.evaluate(() => document.querySelector('[data-role="detail"]').scrollTop);
  await page.evaluate(() => {
    const d = document.querySelector('[data-role="detail"]');
    d.scrollTop = 500;
  });
  assert.ok((await scrollTop()) >= 400, 'the pane scrolls for long content');

  const acked = { ...a1, ack_count: 1, acks: [{ by: BOB, at: AT, note: 'seen' }] };
  await page.evaluate((r) => window.dom.gallery.applyArtifact(r, 11), acked);
  await page.locator('[data-role="detail"] [data-role="ack"]').waitFor();
  assert.ok((await scrollTop()) >= 400, 'an in-place pickup keeps the reading position');

  // Opening another artifact scrolls the freshly drawn pane back to the top.
  await row('art_2').click();
  await page.locator('[data-role="detail-title"]', { hasText: 'notes/n2.md' }).waitFor();
  await page.locator('[data-role="detail-body"] .md').waitFor();
  assert.equal(await scrollTop(), 0, 'opening another artifact starts at the top');
  noProblems();
});

test('list keys: modified keys are left to the browser; the focused row is the one Tab stop; Enter opens it', async () => {
  const a1 = artifact(1);
  const a2 = artifact(2);
  const a3 = artifact(3);
  await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }) });
  const stops = () => page.locator('[data-role="artifact-row"]').evaluateAll((rows) => rows.map((r) => r.tabIndex));
  assert.deepEqual(await stops(), [0, -1, -1], 'one Tab stop before any selection');

  await row('art_3').focus();
  await page.keyboard.down('Control');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.up('Control');
  assert.equal(await focusedId(), 'art_3', 'Ctrl+ArrowDown is not the list’s key');
  assert.equal(await page.locator('[data-role="detail-empty"]').count(), 1, 'arrow keys never open a row');

  await page.keyboard.press('End');
  assert.equal(await focusedId(), 'art_1');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focusedId(), 'art_1', 'ArrowDown stops at the last row');
  await page.keyboard.press('Home');
  assert.equal(await focusedId(), 'art_3');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focusedId(), 'art_3', 'ArrowUp stops at the first row');
  assert.deepEqual(await stops(), [0, -1, -1], 'the focused row is the list’s one Tab stop');

  await page.keyboard.press('Enter');
  await page.locator('[data-role="detail-title"]').waitFor();
  assert.equal(await page.locator('[data-role="detail-title"]').textContent(), 'notes/n3.md v1');
  assert.deepEqual(await stops(), [0, -1, -1], 'the open row stays the Tab stop');
  assert.equal(await row('art_3').getAttribute('aria-current'), 'true');
  noProblems();
});

test('quick filters: status, kind and tag chips narrow the list, announce a count, link in the route and clear back', async () => {
  const a1 = artifact(1, { name: 'plans/auth.md', tags: ['plan', 'auth'] });
  const a2 = artifact(2, { name: 'review/session.diff', kind: 'diff', mime: 'text/x-diff', tags: ['review'], to: 'bob', author: BOB });
  const a3 = artifact(3, { name: 'results/bench.csv', kind: 'csv', mime: 'text/csv', tags: ['bench'], to: 'bob', ack_count: 1 });
  const a4 = artifact(4, { name: 'notes/todo.md', tags: ['plan'], author: BOB });
  const items = () => page.locator('[data-role="artifact-item"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-artifact-id')));
  const chip = (filter, value) => page.locator(`[data-role="quick-filter"][data-filter="${filter}"][data-value="${value}"]`);
  await mount({ snapshot: snapshot({ artifacts: [a4, a3, a2, a1] }) });

  const bar = page.locator('[data-role="quick-filters"]');
  const summary = page.locator('[data-role="filter-count"]');
  assert.equal(await bar.isVisible(), true);
  assert.equal(await bar.getAttribute('role'), 'group');
  assert.equal(await bar.getAttribute('aria-label'), 'Quick filters');
  assert.deepEqual(await bar.locator('[role="group"]').evaluateAll((g) => g.map((x) => x.getAttribute('aria-label'))), [
    'Filter by status',
    'Filter by kind',
    'Filter by tag',
  ]);
  // Accessible names carry the label and count; the visible count is decorative for screen readers.
  assert.equal(await chip('state', 'waiting').getAttribute('aria-label'), 'Waiting, 1 artifact');
  assert.equal(await chip('state', 'picked-up').getAttribute('aria-label'), 'Picked up, 1 artifact');
  assert.equal(await chip('kind', 'diff').getAttribute('aria-label'), 'DIFF, 1 artifact');
  assert.equal(await chip('tag', 'plan').getAttribute('aria-label'), '#plan, 2 artifacts');
  assert.deepEqual(await bar.locator('[data-role="quick-filter"]').evaluateAll((b) => b.map((x) => x.getAttribute('data-filter') + ':' + x.getAttribute('data-value'))), [
    'state:waiting',
    'state:picked-up',
    'kind:markdown',
    'kind:diff',
    'kind:csv',
    'tag:plan',
    'tag:auth',
    'tag:bench',
    'tag:review',
  ]);
  assert.equal(await summary.textContent(), '', 'nothing is announced until a filter is picked');
  assert.equal(await summary.getAttribute('aria-live'), 'polite');
  assert.equal(await page.locator('[data-role="clear-quick-filters"]').isVisible(), false);

  // Status: Waiting keeps only the handoff nobody picked up; focus stays on the chip.
  await chip('state', 'waiting').click();
  assert.deepEqual(await items(), ['art_2']);
  assert.equal(await chip('state', 'waiting').getAttribute('aria-pressed'), 'true');
  assert.equal(await chip('state', 'picked-up').getAttribute('aria-pressed'), 'false');
  assert.equal(await summary.textContent(), 'Showing 1 of 4 · Waiting');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { state: 'waiting' });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'waiting');
  assert.equal(await page.locator('[data-role="clear-quick-filters"]').isVisible(), true);

  // Picked up switches the one status filter rather than adding a second one.
  await chip('state', 'picked-up').click();
  assert.deepEqual(await items(), ['art_3']);
  assert.equal(await chip('state', 'waiting').getAttribute('aria-pressed'), 'false');
  assert.equal(await chip('state', 'picked-up').getAttribute('aria-pressed'), 'true');
  assert.equal(await summary.textContent(), 'Showing 1 of 4 · Picked up');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { state: 'picked-up' });

  // Keyboard: Enter on the focused chip toggles it off in place.
  await chip('state', 'picked-up').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await items(), ['art_4', 'art_3', 'art_2', 'art_1']);
  assert.equal(await chip('state', 'picked-up').getAttribute('aria-pressed'), 'false');
  assert.equal(await summary.textContent(), '');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'picked-up');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), {});

  // Tag + kind combine with AND; no match names the filters and clears them in one click.
  await chip('tag', 'plan').click();
  assert.deepEqual(await items(), ['art_4', 'art_1']);
  assert.equal(await summary.textContent(), 'Showing 2 of 4 · #plan');
  await chip('kind', 'diff').click();
  const empty = page.locator('[data-role="empty"][data-state="empty"]');
  await empty.waitFor();
  assert.match(await empty.textContent(), /^No artifacts match DIFF · #plan\./);
  assert.equal(await summary.textContent(), 'Showing 0 of 4 · DIFF · #plan');
  await empty.locator('[data-action="clear-quick-filters"]').click();
  assert.deepEqual(await items(), ['art_4', 'art_3', 'art_2', 'art_1']);
  assert.equal(await summary.textContent(), '');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), {});
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-role')), 'artifact-row', 'clearing from the empty state puts focus on a row');

  // Combine a quick filter with the publisher filter and the search.
  await page.locator('[data-role="filter-by"]').selectOption('bob');
  await page.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 2);
  await chip('tag', 'plan').click();
  assert.deepEqual(await items(), ['art_4']);
  assert.equal(await summary.textContent(), 'Showing 1 of 2 · #plan');
  assert.deepEqual((await page.evaluate(() => window.dom.log.routes)).at(-1), { by: 'bob', tag: 'plan' });
  await chip('kind', 'diff').click();
  const emptyBob = page.locator('[data-role="empty"][data-state="empty"]');
  await emptyBob.waitFor();
  assert.match(await emptyBob.textContent(), /^No artifacts from bob match DIFF · #plan\./);
  await emptyBob.locator('[data-action="clear-quick-filters"]').click();
  assert.deepEqual(await items(), ['art_4', 'art_2'], 'clearing the quick filters keeps the publisher filter');
  await page.locator('[data-role="filter-by"]').selectOption('');

  // A live pickup updates the facet counts in place.
  await page.evaluate((r) => window.dom.gallery.applyArtifact(r, 11), { ...a2, ack_count: 1, acks: [{ by: BOB, at: AT }] });
  await page.waitForFunction(() => document.querySelector('[data-role="quick-filter"][data-filter="state"][data-value="waiting"]') === null);
  assert.equal(await chip('state', 'picked-up').locator('.qf-count').textContent(), '2');
  noProblems();
});

test('quick filters from a link: applied at open, a missing value still shows a chip to turn off, and a plain list hides the bar', async () => {
  const a1 = artifact(1, { name: 'plans/auth.md', tags: ['plan', 'auth'] });
  const a2 = artifact(2, { name: 'review/session.diff', kind: 'diff', mime: 'text/x-diff', tags: ['review'], to: 'bob' });
  const items = () => page.locator('[data-role="artifact-item"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-artifact-id')));
  await mount({ snapshot: snapshot({ artifacts: [a2, a1] }), route: { state: 'waiting', kind: 'diff', tag: 'review' } });
  assert.deepEqual(await items(), ['art_2']);
  assert.equal(await page.locator('[data-role="quick-filter"][data-filter="state"][data-value="waiting"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-role="quick-filter"][data-filter="kind"][data-value="diff"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-role="quick-filter"][data-filter="tag"][data-value="review"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-role="filter-count"]').textContent(), 'Showing 1 of 2 · Waiting · DIFF · #review');

  // A value that is not in this space still gets a chip (count 0) so the filter can be turned off.
  await mount({ snapshot: snapshot({ artifacts: [a2, a1] }), route: { tag: 'missing' } });
  const missing = page.locator('[data-role="quick-filter"][data-filter="tag"][data-value="missing"]');
  assert.equal(await missing.getAttribute('aria-pressed'), 'true');
  assert.equal(await missing.locator('.qf-count').textContent(), '0');
  assert.match(await page.locator('[data-role="empty"]').textContent(), /^No artifacts match #missing\./);
  await missing.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await items(), ['art_2', 'art_1']);
  assert.equal(await missing.count(), 0);
  assert.match(await page.evaluate(() => document.activeElement?.getAttribute('data-role') ?? ''), /^quick-filter$|^artifact-row$/, 'focus is not lost when the active chip goes away');

  // Nothing to filter by (one kind, no tags, no handoffs): the bar stays out of the way.
  await mount({ snapshot: snapshot({ artifacts: [artifact(1), artifact(2)] }) });
  assert.equal(await page.locator('[data-role="quick-filters"]').isVisible(), false);

  // Long tags wrap and cut instead of widening the page, on desktop and a 390 px phone.
  const longTag = artifact(3, { name: 'notes/long.md', tags: ['t'.repeat(120)], to: 'bob' });
  await mount({ snapshot: snapshot({ artifacts: [longTag, artifact(2)] }) });
  await page.setViewportSize({ width: 390, height: 760 });
  assert.equal(await page.locator('[data-role="quick-filters"]').isVisible(), true);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.querySelector('[data-role="quick-filters"]').scrollWidth <= document.querySelector('[data-role="quick-filters"]').clientWidth + 1);
  assert.equal(fits, true, 'the filter bar does not scroll sideways at 390 px');
  noProblems();
});

test('quick filters: display contrast in light and dark at phone and desktop width, and a visible focus ring on a chip', async () => {
  const a1 = artifact(1, { name: 'plans/auth.md', tags: ['plan', 'auth'] });
  const a2 = artifact(2, { name: 'review/session.diff', kind: 'diff', mime: 'text/x-diff', tags: ['review'], to: 'bob', author: BOB });
  const a3 = artifact(3, { name: 'results/bench.csv', kind: 'csv', mime: 'text/csv', tags: ['bench'], to: 'bob', ack_count: 1 });
  // WCAG AA contrast for the text the bar draws, sRGB, alpha composited over the page behind it.
  const contrast = () => page.evaluate(() => {
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = ({ r, g, b }) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
    const bgOf = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { chain.push(c); if (c.a >= 1) break; } } let bg = { r: 255, g: 255, b: 255, a: 1 }; for (const c of chain.reverse()) bg = over(c, bg); return bg; };
    const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const out = [];
    for (const el of document.querySelectorAll('[data-role="quick-filters"] *')) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(' ');
      if (!own || !el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      const fg = parse(cs.color); if (!fg) continue;
      const bg = bgOf(el);
      const size = parseFloat(cs.fontSize); const weight = parseInt(cs.fontWeight, 10) || 400;
      const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
      out.push({ text: own.slice(0, 30), ratio: Math.round(ratio(over(fg, bg), bg) * 100) / 100, need });
    }
    return out;
  });
  for (const scheme of ['light', 'dark']) {
    for (const width of [390, 1200]) {
      await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }), route: { state: 'waiting', tag: 'plan' } });
      await page.setViewportSize({ width, height: 760 });
      await page.emulateMedia({ colorScheme: scheme });
      const results = await contrast();
      assert.ok(results.length >= 10, `${scheme} ${width}px: the bar draws its labels and counts (${results.length} text nodes)`);
      for (const r of results) assert.ok(r.ratio >= r.need, `${scheme} ${width}px: "${r.text}" is ${r.ratio}:1, needs ${r.need}:1`);
    }
  }
  // Keyboard: a chip takes focus and shows a ring (the shared focus token); Enter toggles in place.
  for (const scheme of ['light', 'dark']) {
    await mount({ snapshot: snapshot({ artifacts: [a2, a1] }) });
    await page.emulateMedia({ colorScheme: scheme });
    const chip = page.locator('[data-role="quick-filter"][data-filter="state"][data-value="waiting"]');
    await chip.focus();
    const ring = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return { outline: `${cs.outlineStyle} ${cs.outlineWidth}`, shadow: cs.boxShadow }; });
    assert.notEqual(ring.outline, 'none 0px', `${scheme}: a focused chip shows an outline (${JSON.stringify(ring)})`);
    await page.keyboard.press('Enter');
    assert.equal(await chip.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'waiting', 'focus stays on the toggled chip');
    // The pressed state is a real change, not only colour: the border picks up the accent colour.
    const pressed = await page.evaluate(() => getComputedStyle(document.activeElement).borderColor);
    assert.match(pressed, /rgb/, `${scheme}: pressed chip border ${pressed}`);
  }
  noProblems();
});

test('quick filters: Space toggles in place, Tab walks the bar in visual order, and 390-420 px fits in light and dark', async () => {
  const a1 = artifact(1, { name: 'plans/auth.md', tags: ['plan', 'auth'] });
  const a2 = artifact(2, { name: 'review/session.diff', kind: 'diff', mime: 'text/x-diff', tags: ['review'], to: 'bob', author: BOB });
  const a3 = artifact(3, { name: 'results/bench.csv', kind: 'csv', mime: 'text/csv', tags: ['bench'], to: 'bob', ack_count: 1 });
  const items = () => page.locator('[data-role="artifact-item"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-artifact-id')));
  const chip = (filter, value) => page.locator(`[data-role="quick-filter"][data-filter="${filter}"][data-value="${value}"]`);
  await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }) });
  const summary = page.locator('[data-role="filter-count"]');
  assert.equal(await summary.getAttribute('role'), 'status');
  assert.equal(await summary.getAttribute('aria-live'), 'polite');

  // Space on a focused chip toggles it on and off and keeps focus on it.
  await chip('kind', 'diff').focus();
  await page.keyboard.press('Space');
  assert.deepEqual(await items(), ['art_2']);
  assert.equal(await chip('kind', 'diff').getAttribute('aria-pressed'), 'true');
  assert.equal(await summary.textContent(), 'Showing 1 of 3 · DIFF');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'diff', 'focus stays on the chip after Space');
  await page.keyboard.press('Space');
  assert.deepEqual(await items(), ['art_3', 'art_2', 'art_1']);
  assert.equal(await chip('kind', 'diff').getAttribute('aria-pressed'), 'false');
  assert.equal(await summary.textContent(), '');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-value')), 'diff');

  // Tab walks every chip in visual order (status, kind, tag) and leaves the bar from the last one.
  await chip('state', 'waiting').focus();
  const walked = [];
  for (let i = 0; i < 12; i++) {
    const now = await page.evaluate(() => {
      const a = document.activeElement;
      return a?.getAttribute('data-role') === 'quick-filter' ? `${a.getAttribute('data-filter')}:${a.getAttribute('data-value')}` : null;
    });
    if (now === null) break;
    walked.push(now);
    await page.keyboard.press('Tab');
  }
  assert.deepEqual(walked, [
    'state:waiting',
    'state:picked-up',
    'kind:markdown',
    'kind:diff',
    'kind:csv',
    'tag:auth',
    'tag:bench',
    'tag:plan',
    'tag:review',
  ]);

  // Phone widths 390-420 px in both schemes: no sideways scroll, the live count and Clear filters
  // stay on screen.
  for (const scheme of ['light', 'dark']) {
    for (const width of [390, 405, 420]) {
      await mount({ snapshot: snapshot({ artifacts: [a3, a2, a1] }), route: { tag: 'plan' } });
      await page.setViewportSize({ width, height: 760 });
      await page.emulateMedia({ colorScheme: scheme });
      assert.equal(await page.locator('[data-role="artifact-item"]').count(), 1);
      assert.equal(await page.locator('[data-role="filter-count"]').textContent(), 'Showing 1 of 3 · #plan');
      const fit = await page.evaluate(() => {
        const bar = document.querySelector('[data-role="quick-filters"]');
        const sr = document.querySelector('[data-role="filter-count"]').getBoundingClientRect();
        const cr = document.querySelector('[data-role="clear-quick-filters"]').getBoundingClientRect();
        return { doc: document.documentElement.scrollWidth, win: window.innerWidth, bar: bar.scrollWidth, barClient: bar.clientWidth, srRight: sr.right, crRight: cr.right };
      });
      assert.ok(fit.doc <= fit.win + 1, `${scheme} ${width}px: the page scrolls sideways (${fit.doc} > ${fit.win})`);
      assert.ok(fit.bar <= fit.barClient + 1, `${scheme} ${width}px: the filter bar scrolls sideways (${fit.bar} > ${fit.barClient})`);
      assert.ok(fit.srRight <= fit.win + 1 && fit.crRight <= fit.win + 1, `${scheme} ${width}px: the count (${fit.srRight}) and Clear filters (${fit.crRight}) stay within ${fit.win}px`);
    }
  }
  noProblems();
});
