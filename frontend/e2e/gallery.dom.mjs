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

function snapshot({ artifacts = [], inbox = [], seq = 10, ...rest } = {}) {
  return {
    space: {
      space: { id: 'spc_1', name: 'dom test', created_at: AT },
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
