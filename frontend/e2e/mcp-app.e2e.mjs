#!/usr/bin/env node
// Real-browser check of the in-chat MCP App: the built gallery runs in a
// sandboxed iframe inside a minimal host (e2e/host.ts), and its tool calls go
// through a real baton-mcp process to a real hub.
// Needs Google Chrome and a full build. Run: npm run test:app -w frontend
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { HubClient } from 'baton-agent';
import { startHub } from 'baton-hub';
import { chromium } from 'playwright-core';
import { requireFreshBuilds } from './fresh.mjs';

requireFreshBuilds('MCP App e2e');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const shots = path.join(root, 'data', 'tmp');
const hostHtml = path.join(here, '..', 'dist-e2e', 'e2e', 'host.html');
const appHtml = path.join(here, '..', 'dist', 'mcp-app.html');
await mkdir(shots, { recursive: true });

const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-app-e2e-'));
const hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
const problems = [];
let browser;
let client;
let server;

function send(res, status, type, body) {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
}

try {
  const made = await HubClient.createSpace(hub.url, 'app e2e');
  const alice = new HubClient({ hub: hub.url, token: made.token, user: 'alice', agent: 'claude-code', machine: 'alice-mbp' });
  const plan = await alice.publish({
    name: 'plans/auth.md',
    content: '# Auth plan\n\nMove **sessions** to `redis`.\n',
    to: 'bob',
    message: 'Can you take step 1?',
    tags: ['plan'],
  });
  await alice.publish({ name: 'results/bench.csv', content: 'scenario,p95_ms\nlogin,41\nrefresh,15\n', tags: ['bench'] });
  await alice.publish({
    name: 'notes/evil.md',
    content: '# Hi\n\n<img src=x onerror="window.__pwned=1">\n\n<script>window.__pwned=2</script>\n\nSee [the runbook](https://example.com/runbook) or [this](javascript:window.__pwned=3).\n',
  });

  // The MCP server the host talks to: bob's Codex on another machine.
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  }
  Object.assign(env, {
    BATON_HUB: hub.url,
    BATON_TOKEN: made.token,
    BATON_USER: 'bob',
    BATON_AGENT: 'codex',
    BATON_MACHINE: 'bob-linux',
    BATON_CONFIG: path.join(dir, 'no-config.json'),
  });
  client = new Client({ name: 'baton-e2e-host', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'code', 'dist', 'mcp.js')], env, stderr: 'ignore' }),
  );

  server = http.createServer((req, res) => {
    void (async () => {
      try {
        if (req.method === 'GET' && (req.url === '/' || req.url?.startsWith('/?'))) return send(res, 200, 'text/html', await readFile(hostHtml));
        if (req.method === 'GET' && req.url === '/mcp-app.html') return send(res, 200, 'text/html', await readFile(appHtml));
        if (req.method === 'POST' && req.url === '/tool') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const params = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          return send(res, 200, 'application/json', JSON.stringify(await client.callTool(params)));
        }
        return send(res, req.url === '/favicon.ico' ? 204 : 404, 'text/plain', '');
      } catch (err) {
        problems.push(`test server: ${err instanceof Error ? err.message : String(err)}`);
        return send(res, 500, 'text/plain', 'error');
      }
    })();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });

  // A hang guard for every wait below, not a speed budget: nothing here races the real clock.
  const HANG_GUARD_MS = 120_000;

  // A host that never answers the handshake: after the 3 s deadline the frame says so and
  // offers Retry, instead of waiting out the SDK's request timeout (60 s). Checked without an
  // upper wall-clock bound (it was 2.5-8 s, and failed at load ~44-60 with 8.4 and 12.8 s):
  // - not before the deadline: at least 3 s pass between starting the page (before the view
  //   boots and sets its timer) and the waiting state; a timer never fires early, so load
  //   cannot break this, only lengthen it;
  // - the deadline, not the SDK's timeout: that one would end the attempt and show "could not
  //   connect", not "has not answered", so the text tells the two paths apart.
  // The deadline's arithmetic is unit-tested with injected timers (test/connect.test.ts).
  // A paused Playwright clock was tried here first: in this sandboxed srcdoc frame its timers
  // were not always installed before the view's boot under load, so it is used only for the
  // standalone page below, which is a top-level document.
  // It runs in its own page alongside the main flow and is checked at the end.
  const silentPage = await browser.newPage({ viewport: { width: 960, height: 700 } });
  silentPage.setDefaultTimeout(HANG_GUARD_MS);
  const silentProblems = [];
  silentPage.on('pageerror', (e) => silentProblems.push(`pageerror: ${e.message}`));
  silentPage.on('console', (m) => {
    if (m.type() === 'error') silentProblems.push(`console: ${m.text()}`);
  });
  const silentCheck = (async () => {
    const started = performance.now();
    await silentPage.goto(`${base}/?silent`);
    await silentPage.waitForSelector('iframe');
    const silentFrame = await (await silentPage.$('iframe')).contentFrame();
    const waiting = silentFrame.locator('[data-role="empty"][data-state="unavailable"]');
    await waiting.waitFor();
    return {
      waited: performance.now() - started,
      text: await waiting.textContent(),
      retries: await silentFrame.locator('[data-action="retry-connect"]').count(),
      action: await silentFrame.locator('[data-role="status-action"]').textContent(),
    };
  })();
  silentCheck.catch(() => {}); // awaited, and its failure reported, at the end

  const page = await browser.newPage({ viewport: { width: 960, height: 700 } });
  page.setDefaultTimeout(HANG_GUARD_MS);
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}\n${(e.stack ?? '').slice(0, 600)}`));

  await page.goto(base);
  await page.waitForFunction(() => window.__host?.initialized === true);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  assert.ok(frame, 'the gallery iframe should exist');

  // The view initialised over postMessage and drew the tool result the host pushed.
  await frame.waitForSelector('[data-role="artifact-item"]');
  assert.equal(await frame.locator('[data-role="artifact-item"]').count(), 3);
  assert.equal(await frame.locator('.space').textContent(), 'app e2e');
  assert.equal(await frame.locator('[data-role="inbox-count"]').textContent(), '1');
  assert.equal(await frame.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  assert.equal(await frame.locator('[data-role="gallery"]').getAttribute('data-surface'), 'chat');
  assert.equal(
    await frame.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),
    '#101014',
    'the host background variable is adopted (read through the legacy alias)',
  );
  assert.equal(
    await frame.evaluate(() => document.documentElement.style.getPropertyValue('--baton-color-bg')),
    '#101014',
    'host colours are written onto the semantic --baton-color-* tokens',
  );
  assert.equal(
    await frame.evaluate(() => document.documentElement.style.getPropertyValue('--baton-frame-height')),
    '540px',
    'the frame height never exceeds the host grant',
  );
  assert.equal(
    await frame.evaluate(() => Math.round(document.querySelector('.baton').getBoundingClientRect().height)),
    540,
    'the gallery takes the granted height through --baton-frame-height',
  );
  // Legacy alias: a page that still sets only --baton-height keeps working until M4.
  assert.equal(
    await frame.evaluate(() => {
      const root = document.documentElement.style;
      const granted = root.getPropertyValue('--baton-frame-height');
      root.removeProperty('--baton-frame-height');
      root.setProperty('--baton-height', '500px');
      const h = Math.round(document.querySelector('.baton').getBoundingClientRect().height);
      root.removeProperty('--baton-height');
      root.setProperty('--baton-frame-height', granted);
      return h;
    }),
    500,
    'the legacy --baton-height alias is still honoured',
  );

  // The view menu works inside the frame: explicit theme beats the host theme,
  // and choosing "System" hands control back to the host.
  assert.equal(await frame.locator('.baton').getAttribute('data-layout'), 'classic');
  await frame.locator('.view-btn').click();
  await frame.locator('.view-option[data-value="focus"]').click();
  assert.equal(await frame.locator('.baton').getAttribute('data-layout'), 'focus');
  await frame.locator('.view-option[data-value="compact"]').click();
  assert.equal(await frame.locator('.baton').getAttribute('data-density'), 'compact');
  await frame.locator('.view-option[data-value="light"]').click();
  assert.equal(await frame.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
  assert.notEqual(
    await frame.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),
    '#101014',
    'an explicit theme clears the adopted host colours',
  );
  await frame.locator('.view-option[data-value="system"]').click();
  assert.equal(await frame.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  assert.equal(
    await frame.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),
    '#101014',
    'following the host again re-adopts its colours',
  );
  // Restore the split layout so later row clicks keep the list visible.
  await frame.locator('.view-option[data-value="classic"]').click();
  await frame.locator('.view-option[data-value="comfortable"]').click();
  await page.keyboard.press('Escape');

  // Host context notifications are deltas. A palette using light-dark() is
  // adopted; for each token the primary host key beats the secondary one.
  const bodyBg = () => frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.evaluate(() =>
    window.__setContext({
      styles: {
        variables: {
          '--color-background-primary': 'light-dark(#fafafa, #101014)',
          '--color-text-primary': 'light-dark(#111111, #f5f5f5)',
          '--color-border-primary': '#333333',
          '--color-border-secondary': '#999999',
        },
      },
    }),
  );
  await frame.waitForFunction(() => document.documentElement.style.getPropertyValue('--baton-color-border') === '#333333');
  assert.equal(await bodyBg(), 'rgb(16, 16, 20)', 'light-dark() resolves to the dark side under a dark host');
  // A theme-only change must keep the palette (the notification has no styles).
  await page.evaluate(() => window.__setContext({ theme: 'light' }));
  await frame.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light');
  await frame.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(250, 250, 250)');
  assert.equal(await frame.evaluate(() => document.documentElement.style.getPropertyValue('--baton-color-border')), '#333333');

  // A pinned theme wins over later host changes; un-pinning adopts the
  // palette the host sent in the meantime.
  await frame.locator('.view-btn').click();
  await frame.locator('.view-option[data-value="dark"]').click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__setContext({ styles: { variables: { '--color-background-primary': '#203040' } } }));
  // The view writes the host's raw variables whatever the theme choice, in the same step that
  // decides on the palette: once this one is there, the notification has been handled.
  // (It was a 250 ms sleep, which load could outrun.)
  await frame.waitForFunction(() => document.documentElement.style.getPropertyValue('--color-background-primary') === '#203040');
  assert.equal(await frame.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  assert.equal(await frame.evaluate(() => document.documentElement.style.getPropertyValue('--baton-color-bg')), '', 'no host colour while pinned');
  assert.equal(await bodyBg(), 'rgb(22, 24, 29)', 'Baton dark palette while pinned');
  await frame.locator('.view-btn').click();
  await frame.locator('.view-option[data-value="system"]').click();
  await page.keyboard.press('Escape');
  await frame.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(32, 48, 64)');
  assert.equal(await frame.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light', 'back to the host theme');
  assert.equal(await frame.evaluate(() => document.documentElement.style.getPropertyValue('--baton-color-border')), '', 'keys the host dropped are cleared');
  // Restore the original host context for the rest of the run and the screenshot.
  await page.evaluate(() =>
    window.__setContext({ theme: 'dark', styles: { variables: { '--color-background-primary': '#101014', '--color-text-primary': '#f5f5f5' } } }),
  );
  await frame.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(16, 16, 20)');

  // Quick filters work inside the frame too: status, kind and tag chips narrow the
  // list in place without another baton_gallery call, and the count is announced.
  const qchip = (filter, value) => frame.locator(`[data-role="quick-filter"][data-filter="${filter}"][data-value="${value}"]`);
  await frame.locator('[data-role="quick-filters"]').waitFor();
  assert.equal(await qchip('kind', 'csv').locator('.qf-count').textContent(), '1');
  assert.equal(await qchip('tag', 'plan').locator('.qf-count').textContent(), '1');
  assert.equal(await qchip('state', 'waiting').locator('.qf-count').textContent(), '1');
  await qchip('kind', 'csv').click();
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.ok((await frame.locator('[data-role="artifact-item"]').textContent()).includes('results/bench.csv'));
  assert.equal(await frame.locator('[data-role="filter-count"]').textContent(), 'Showing 1 of 3 · CSV');
  await qchip('kind', 'csv').click();
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 3);
  await qchip('tag', 'plan').click();
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.ok((await frame.locator('[data-role="artifact-item"]').textContent()).includes('plans/auth.md'));
  await frame.locator('[data-role="clear-quick-filters"]').click();
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 3);

  // Selecting an artifact reads it through baton_fetch and tells the model what is on screen.
  await frame.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).click();
  await frame.waitForSelector('[data-role="detail"] .md h3');
  assert.ok(await frame.locator('[data-action="copy"]').isEnabled(), 'Copy enables after baton_fetch resolves');
  const actions = (await frame.locator('[data-role="action-bar"] button').allTextContents()).join(' | ');
  assert.ok(actions.includes('Mark picked up'), actions);
  assert.ok(actions.includes('Ask the agent to use this'), actions);
  assert.ok(!actions.includes('Download'), actions);
  await page.waitForFunction(() => window.__host.context.length > 0);
  // Presence port: the model is told what is on screen, without a turn.
  assert.ok(JSON.stringify(await page.evaluate(() => window.__host.context.at(-1))).includes('plans/auth.md'));
  // P0-7: no live stream in chat, so the status line says how old the data is, with Refresh.
  // "just now" is under 45 s, which a loaded machine can pass between the load and here; the
  // exact wording is unit-tested (last-updated.test.ts), so any age is accepted.
  assert.match(await frame.locator('[data-role="status"] [data-role="last-updated"]').textContent(), /^Updated (just now|\d+m ago)$/);
  assert.equal(await frame.locator('[data-role="status"] [data-role="status-refresh"]').textContent(), 'Refresh');
  // The README uses the frame itself, not this test host's page around it.
  await page.locator('iframe').screenshot({ path: path.join(root, 'docs', 'mcp-app.png') });

  // "Ask the agent" sends a chat message through the host.
  await frame.locator('[data-role="action-bar"] button', { hasText: 'Ask the agent to use this' }).click();
  await page.waitForFunction(() => window.__host.messages.length === 1);
  const message = await page.evaluate(() => JSON.stringify(window.__host.messages[0]));
  assert.ok(message.includes('plans/auth.md'), message);

  // Picking up the handoff from inside the chat acks it on the hub as bob/codex.
  await frame.locator('[data-role="action-bar"] button', { hasText: 'Mark picked up' }).click();
  await frame.waitForFunction(() => document.querySelector('[data-role="inbox-count"]')?.textContent === '');
  // baton_ack answers with the full record, so the open pane names the picker
  // without another baton_fetch round trip.
  await frame.locator('[data-role="detail"] [data-role="ack"]', { hasText: 'bob' }).waitFor();
  await frame.locator('[data-role="artifact-row"]', { hasText: 'plans/auth.md' }).locator('[data-badge="picked-up"]').waitFor();
  const acked = await alice.get(plan.artifact.id);
  assert.equal(acked.acks.length, 1);
  assert.deepEqual(acked.acks[0].by, { user: 'bob', agent: 'codex', machine: 'bob-linux' });

  // The pickup moved the handoff from Waiting to Picked up in the chips.
  await frame.waitForFunction(() => document.querySelector('[data-role="quick-filter"][data-filter="state"][data-value="picked-up"] .qf-count')?.textContent === '1');
  assert.equal(await frame.locator('[data-role="quick-filter"][data-filter="state"][data-value="waiting"]').count(), 0, 'no handoff is waiting any more');
  await frame.locator('[data-role="quick-filter"][data-filter="state"][data-value="picked-up"]').click();
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);
  assert.ok((await frame.locator('[data-role="artifact-item"]').textContent()).includes('plans/auth.md'));
  await frame.locator('[data-role="clear-quick-filters"]').click();
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 3);

  // CSV renders as a table; hostile markdown stays inert inside the frame too.
  await frame.locator('[data-role="artifact-row"]', { hasText: 'results/bench.csv' }).click();
  await frame.waitForSelector('[data-role="detail"] table th');
  await frame.locator('[data-role="artifact-row"]', { hasText: 'notes/evil.md' }).click();
  await frame.locator('[data-role="detail"] .md h3', { hasText: 'Hi' }).waitFor();
  assert.equal(await frame.locator('[data-role="detail"] .body img').count(), 0);
  assert.equal(await frame.evaluate(() => window.__pwned), undefined);
  // The sandboxed frame cannot navigate: an allowlisted link goes to the host
  // (the openLink port); a javascript: link was never rendered as a link.
  assert.equal(await frame.locator('[data-role="detail"] .md a').count(), 1);
  await frame.locator('[data-role="detail"] .md a', { hasText: 'the runbook' }).click();
  await page.waitForFunction(() => window.__host.links.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__host.links), ['https://example.com/runbook']);
  assert.equal(await frame.evaluate(() => window.__pwned), undefined);

  // Search goes back through the baton_gallery tool.
  await frame.locator('input[type=search]').fill('bench');
  await frame.waitForFunction(() => document.querySelectorAll('[data-role="artifact-item"]').length === 1);

  // A capped page says so honestly: baton_gallery returns 100 handoffs plus
  // inbox_total, and the chat shows the real count and "N of M" like the web UI.
  // (After the screenshot, so docs/mcp-app.png keeps its small demo space.)
  for (let i = 0; i < 101; i++) await alice.publish({ name: `queue/${i}.md`, content: `# job ${i}\n`, to: 'bob' });
  await frame.locator('input[type=search]').fill('');
  await frame.locator('[data-role="tab"][data-view="inbox"]').click();
  // Wait for each state rather than reading it once: the search's 220 ms refresh and the tab
  // click can land in either order on a loaded machine. (2026-12-19, load ~65: the note read
  // "Showing the newest 100 artifacts.", the All view's wording, once.)
  await frame.locator('[data-role="tab"][data-view="inbox"][aria-pressed="true"]').waitFor();
  await frame.waitForFunction(() => document.querySelector('[data-role="inbox-count"]')?.textContent === '101');
  await frame.waitForFunction(() => document.querySelector('[data-role="cap-note"]')?.textContent?.trim() === 'Showing the newest 100 of 101.');
  assert.equal(await frame.locator('[data-role="artifact-item"]').count(), 100);

  // A failed call reaches the view as an error result (text, no structuredContent). The view
  // says what failed and offers Retry; the list on screen stays, and Retry loads it again.
  // (Before 2026-12-17 the view dropped it: the old list passed for current data.)
  const failure = 'Baton hub unreachable (e2e error result).';
  await page.evaluate((text) => window.__sendResult({ isError: true, content: [{ type: 'text', text }] }), failure);
  const status = frame.locator('[data-role="status"]');
  await frame.waitForFunction((text) => document.querySelector('[data-role="status"]')?.textContent?.includes(text), failure);
  assert.equal(await status.getAttribute('class'), 'status err');
  assert.equal(await frame.locator('[data-role="artifact-item"]').count(), 100, 'the gallery on screen stays');
  await status.locator('[data-role="status-action"]', { hasText: 'Retry' }).click();
  await frame.waitForFunction(() => document.querySelector('[data-role="status"]')?.className === 'status');
  assert.equal(await frame.locator('[data-role="artifact-item"]').count(), 100);

  const calls = await page.evaluate(() => window.__host.calls);
  for (const name of ['baton_gallery', 'baton_fetch', 'baton_history', 'baton_ack']) {
    assert.ok(calls.includes(name), `expected a ${name} call, got ${calls.join(', ')}`);
  }
  // Opened directly in a tab, with no host: an explanation at once instead of
  // skeleton rows forever, and the shell stays usable.
  // The clock is paused before the page loads: the explanation must come with no time passing
  // at all, which is what "at once" means (it was a 1.5 s wall-clock window).
  const direct = await browser.newPage({ viewport: { width: 960, height: 700 } });
  direct.setDefaultTimeout(HANG_GUARD_MS);
  await direct.clock.install({ time: new Date('2026-12-19T00:00:00Z') });
  await direct.clock.pauseAt(new Date('2026-12-19T00:00:01Z'));
  const directProblems = [];
  direct.on('pageerror', (e) => directProblems.push(`pageerror: ${e.message}`));
  direct.on('console', (m) => {
    if (m.type() === 'error') directProblems.push(`console: ${m.text()}`);
  });
  await direct.goto(`${base}/mcp-app.html`);
  const standalone = direct.locator('[data-role="empty"][data-state="unavailable"]');
  await standalone.waitFor();
  assert.equal(await direct.evaluate(() => Date.now()), Date.parse('2026-12-19T00:00:01Z'), 'no time passed');
  assert.ok((await standalone.textContent()).includes('MCP host'), await standalone.textContent());
  assert.equal(await direct.locator('[data-role="skeleton"]').count(), 0);
  await direct.locator('.view-btn').click();
  await direct.locator('.view-option[data-value="dark"]').click();
  assert.equal(await direct.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');

  assert.deepEqual(directProblems, []);
  await direct.close();

  // The silent host, started at the beginning.
  const silent = await silentCheck;
  assert.ok(silent.waited >= 3000, `the waiting state came ${Math.round(silent.waited)} ms after the page started, before the 3 s deadline`);
  assert.ok(silent.text.includes('has not answered'), silent.text);
  assert.equal(silent.retries, 1);
  assert.equal(silent.action, 'Retry');
  assert.deepEqual(silentProblems, []);
  await silentPage.close();

  assert.deepEqual(problems, []);
  console.log(`MCP App e2e: ok (${calls.length} tool calls through the host; screenshot in docs/mcp-app.png)`);
} finally {
  await browser?.close();
  await client?.close().catch(() => {});
  server?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
