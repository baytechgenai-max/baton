import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { importBundle, makeBundle } from '../src/bundle.js';
import { DIGEST_DEFAULT_DAYS, DIGEST_LIMITS, buildDigest, renderDigest, renderDigestHtml } from '../src/digest.js';
import type { DigestReport } from '../src/digest.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { parseSession } from '../src/session.js';
import type { SessionAgent, SessionRecord } from '../src/session.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton digest`: what happened in this folder over the last N days — handoffs published with their
 * states, active agents (handoffs each published or picked up, sessions started, most recent
 * handoff), pickups, and what is still waiting. Read-only, masked as in the brief.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = '/Users/me/app';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

/** Compare two CLI outputs without the window's UTC minute, which can tick between two runs. */
function withoutWindow(text: string): string {
  return text.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/g, '<time>');
}

const ago = (days: number, from = NOW): string => new Date(from - days * DAY).toISOString();

function handoff(id: string, created_at: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at,
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/for-bob',
    ...extra,
  };
}

async function writeHandoff(repo: string, h: LocalHandoff, note = `handoff ${h.id}\n`): Promise<void> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${h.id}.json`), JSON.stringify(h, null, 2) + '\n');
  await writeFile(path.join(dir, `${h.id}.md`), note);
}

function record(agent: SessionAgent, id: string, start: number, end: number): SessionRecord {
  return { agent, id, cwd: ROOT, start, end, prompts: ['do the thing'], plan: [], files: new Map(), commands: [], questions: [], toolCalls: 0 };
}

async function importSession(repo: string, rec: SessionRecord): Promise<void> {
  await importBundle(repo, makeBundle(rec, { cwd: ROOT }));
}

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(prefix: string): Promise<string> {
  const root = await scratch(prefix);
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

// Synthetic records: two agents (claude-code, codex), two dates inside the 7-day window and older ones.
const H1 = 'lh_m1a2b01_00a001';
const H2 = 'lh_m1a2b02_00a002';
const H3 = 'lh_m1a2b03_00a003';
const H4 = 'lh_m1a2b10_00a004';
const H5 = 'lh_m1a2b11_00a005';
const H6 = 'lh_m1a2b0f_00a006';

function fixtureHandoffs(): LocalHandoff[] {
  return [
    handoff(H1, ago(1), { name: 'handoff/for-bob', to: 'codex' }), // waiting, claude-code
    handoff(H2, ago(2), {
      name: 'handoff/for-carol',
      picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: ago(1.5), note: 'resumed' },
    }), // picked up by codex
    handoff(H3, ago(3), {
      name: 'handoff/for-dave',
      from: { user: 'bob', agent: 'codex', machine: 'b1' },
      sent: { hub: 'http://127.0.0.1:8787', id: 'a3', name: 'handoff/for-dave', version: 1, at: ago(2.5), by: { user: 'bob', agent: 'codex', machine: 'b1' } },
    }), // sent, codex
    handoff(H4, ago(10), { name: 'handoff/old-waiting' }), // waiting, outside the window
    handoff(H5, ago(12), {
      name: 'handoff/old-pickup',
      from: { user: 'bob', agent: 'codex', machine: 'b1' },
      picked_up: { by: { user: 'alice', agent: 'claude-code', machine: 'a1' }, at: ago(11), note: 'resumed' },
    }), // pickup outside the window
    handoff(H6, new Date(NOW + 60 * 60 * 1000).toISOString(), { name: 'handoff/from-the-future' }), // not yet
  ];
}

function fixtureInputs() {
  return [
    { record: record('claude-code', 'aaaaaaaa-0000-4000-8000-000000000001', NOW - 1.2 * DAY, NOW - 1.1 * DAY), root: ROOT },
    { record: record('codex', 'bbbbbbbb-0000-4000-8000-000000000002', NOW - 2.5 * DAY, NOW - 2.4 * DAY), root: ROOT },
    { record: record('claude-code', 'cccccccc-0000-4000-8000-000000000003', NOW - 10 * DAY, NOW - 9.9 * DAY), root: ROOT },
    // Started before the window and ran into it: it did not start in the window, so it does not count.
    { record: record('claude-code', 'dddddddd-0000-4000-8000-000000000004', NOW - 8 * DAY, NOW - 6 * DAY), root: ROOT },
  ];
}

// ---------------------------------------------------------------------------------------------
// Unit

test('buildDigest counts only the window: states, active agents, sessions started, pickups, latest per agent and open now', () => {
  assert.equal(DIGEST_DEFAULT_DAYS, 7);
  const report = buildDigest(fixtureInputs(), fixtureHandoffs(), { now: NOW });

  assert.equal(report.days, 7);
  assert.equal(report.from, ago(7));
  assert.equal(report.to, new Date(NOW).toISOString());

  // Handoffs published in the window, newest first; the old ones and the future one are left out.
  assert.deepEqual(Object.keys(report.handoffs), ['total', 'waiting', 'picked_up', 'sent', 'items']);
  assert.equal(report.handoffs.total, 3);
  assert.equal(report.handoffs.waiting, 1);
  assert.equal(report.handoffs.picked_up, 1);
  assert.equal(report.handoffs.sent, 1);
  assert.deepEqual(report.handoffs.items, [
    { id: H1, name: 'handoff/for-bob', version: 1, state: 'waiting', from: 'alice/claude-code@a1', to: 'codex', created_at: ago(1) },
    { id: H2, name: 'handoff/for-carol', version: 1, state: 'picked_up', from: 'alice/claude-code@a1', created_at: ago(2) },
    { id: H3, name: 'handoff/for-dave', version: 1, state: 'sent', from: 'bob/codex@b1', created_at: ago(3) },
  ]);

  // Sessions started in the window: two agents, one each; the old and the straddling session do not count.
  assert.deepEqual(report.sessions, { started: 2 });

  // One pickup recorded in the window (H2 by codex); H5's pickup was 11 days ago.
  assert.equal(report.pickedUp, 1);

  // Active agents, busiest first: Claude Code published 2 and started 1 session, Codex published 1, picked up 1 and started 1.
  assert.deepEqual(report.agents, [
    {
      agent: 'claude-code',
      label: 'Claude Code',
      published: 2,
      picked_up: 0,
      sessions: 1,
      latest: { id: H1, name: 'handoff/for-bob', version: 1, state: 'waiting', created_at: ago(1) },
    },
    {
      agent: 'codex',
      label: 'Codex',
      published: 1,
      picked_up: 1,
      sessions: 1,
      latest: { id: H3, name: 'handoff/for-dave', version: 1, state: 'sent', created_at: ago(3) },
    },
  ]);

  // Open now: every waiting handoff, whatever its age, newest first.
  assert.deepEqual(report.open, {
    count: 2,
    items: [
      { id: H1, name: 'handoff/for-bob', version: 1, from: 'alice/claude-code@a1', to: 'codex', created_at: ago(1) },
      { id: H4, name: 'handoff/old-waiting', version: 1, from: 'alice/claude-code@a1', created_at: ago(10) },
    ],
  });

  const text = renderDigest(report);
  assert.deepEqual(text.split('\n'), [
    '# Baton digest: last 7 days',
    '',
    '2026-12-17 12:00 UTC to 2026-12-24 12:00 UTC',
    '',
    '- Handoffs published: 3 (1 waiting, 1 picked up, 1 sent)',
    '- Sessions started: 2',
    '- Picked up: 1',
    '- Open now: 2 waiting',
    '',
    '## Handoffs published',
    '',
    `- handoff/for-bob v1 — waiting — from alice/claude-code@a1 to codex — 2026-12-23 12:00 UTC (${H1})`,
    `- handoff/for-carol v1 — picked up — from alice/claude-code@a1 — 2026-12-22 12:00 UTC (${H2})`,
    `- handoff/for-dave v1 — sent — from bob/codex@b1 — 2026-12-21 12:00 UTC (${H3})`,
    '',
    '## Agents active',
    '',
    '- Claude Code: published 2, picked up 0, 1 session started; latest handoff handoff/for-bob v1 (waiting), 2026-12-23 12:00 UTC',
    '- Codex: published 1, picked up 1, 1 session started; latest handoff handoff/for-dave v1 (sent), 2026-12-21 12:00 UTC',
    '',
    '## Open now',
    '',
    `- handoff/for-bob v1 — from alice/claude-code@a1 to codex — 2026-12-23 12:00 UTC (${H1})`,
    `- handoff/old-waiting v1 — from alice/claude-code@a1 — 2026-12-14 12:00 UTC (${H4})`,
  ]);
  assert.ok(!text.includes(H5) && !text.includes(H6));
  assert.ok(!text.includes('old-pickup') && !text.includes('from-the-future'));
  noLeaks(text);
  noLeaks(JSON.stringify(report));
});

test('--days moves the window; bad days and unknown spaces are refused', () => {
  const handoffs = fixtureHandoffs();
  const inputs = fixtureInputs();

  // 2 days back: H1 (1 day) and H2 (2 days, exactly on the edge) are in; H3 (3 days) is out.
  const two = buildDigest(inputs, handoffs, { days: 2, now: NOW });
  assert.equal(two.days, 2);
  assert.deepEqual(two.handoffs.items.map((h) => h.id), [H1, H2]);
  assert.equal(two.handoffs.waiting, 1);
  assert.equal(two.handoffs.picked_up, 1);
  assert.equal(two.handoffs.sent, 0);
  assert.equal(two.pickedUp, 1);
  assert.equal(two.sessions.started, 1);
  assert.deepEqual(two.agents.map((a) => [a.agent, a.published, a.picked_up, a.sessions]), [
    ['claude-code', 2, 0, 1],
    ['codex', 0, 1, 0],
  ]);
  assert.equal(two.agents[1]!.latest, null);

  // 1 day back: only H1 is inside (created exactly 1 day ago), no pickups, no sessions started.
  const one = buildDigest(inputs, handoffs, { days: 1, now: NOW });
  assert.deepEqual(one.handoffs.items.map((h) => h.id), [H1]);
  assert.equal(one.pickedUp, 0);
  assert.equal(one.sessions.started, 0);
  assert.deepEqual(one.agents.map((a) => [a.agent, a.published, a.picked_up, a.sessions]), [['claude-code', 1, 0, 0]]);

  // 30 days back: everything but the future handoff is in.
  const wide = buildDigest(inputs, handoffs, { days: 30, now: NOW });
  assert.equal(wide.handoffs.total, 5);
  assert.equal(wide.pickedUp, 2);
  assert.equal(wide.sessions.started, 4);

  for (const days of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => buildDigest(inputs, handoffs, { days, now: NOW }), /--days must be a positive whole number\./);
  }
});

test('renderDigest prints one sentence for an empty period, even when older handoffs are still waiting', () => {
  assert.equal(renderDigest(buildDigest([], [], { now: NOW })), 'Nothing happened in the last 7 days.');
  assert.equal(renderDigest(buildDigest([], [], { days: 1, now: NOW })), 'Nothing happened in the last 1 day.');
  assert.equal(renderDigest(buildDigest([], [], { days: 14, now: NOW })), 'Nothing happened in the last 14 days.');

  // Only an old waiting handoff and an old session: nothing happened in the window, so the same sentence.
  const quiet = buildDigest(
    [{ record: record('claude-code', 'eeeeeeee-0000-4000-8000-000000000005', NOW - 10 * DAY, NOW - 9.9 * DAY), root: ROOT }],
    [handoff(H4, ago(10), { name: 'handoff/old-waiting' })],
    { now: NOW },
  );
  assert.equal(quiet.open.count, 1);
  assert.equal(renderDigest(quiet), 'Nothing happened in the last 7 days.');

  // An agent that only started a session: no handoff published, and it still counts as active.
  const sessionsOnly = buildDigest(fixtureInputs().slice(0, 1), [], { now: NOW });
  assert.deepEqual(sessionsOnly.agents, [{ agent: 'claude-code', label: 'Claude Code', published: 0, picked_up: 0, sessions: 1, latest: null }]);
  const text = renderDigest(sessionsOnly);
  assert.match(text, /^- Claude Code: published 0, picked up 0, 1 session started; no handoff published$/m);
  assert.match(text, /^No handoffs waiting\.$/m);
  assert.match(text, /^- Handoffs published: 0 \(0 waiting, 0 picked up, 0 sent\)$/m);
});

test('renderDigest masks secrets and home folders, and caps the lists it prints', () => {
  const masked = handoff('lh_m1a2b20_00b020', ago(1), {
    name: `handoff/for-bob ${SECRET} /Users/me/notes.txt`,
    from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    to: `/Users/me/for-bob`,
  });
  const report = buildDigest([], [masked], { now: NOW });
  const text = renderDigest(report);
  const json = JSON.stringify(report);
  for (const out of [text, json]) {
    assert.ok(!out.includes(SECRET), `secret leaked into:\n${out}`);
    assert.ok(!out.includes('/Users/me'), `home path leaked into:\n${out}`);
    assert.ok(out.includes('gh_***'), 'secret masked as the other commands mask it');
    assert.ok(out.includes('~/notes.txt'), 'home directory shown as ~');
    assert.ok(out.includes('alice/claude-code@~/laptop'), 'machine home directory shown as ~');
  }
  assert.equal(report.handoffs.items[0]!.name, 'handoff/for-bob gh_*** ~/notes.txt');
  assert.equal(report.handoffs.items[0]!.to, '~/for-bob');

  // More than 20 published: the JSON keeps every one, the text lists the newest 20 and counts the rest.
  const many = Array.from({ length: 22 }, (_, i) => handoff(`lh_m1a2b3${String(i).padStart(2, '0')}_00c0${String(i).padStart(2, '0')}`, ago(0.1 + i * 0.1)));
  const long = buildDigest([], many, { now: NOW });
  assert.equal(long.handoffs.total, 22);
  assert.equal(long.handoffs.items.length, 22);
  assert.equal(DIGEST_LIMITS.publishedShown, 20);
  const longText = renderDigest(long);
  assert.match(longText, /^- \.\.\. and 2 more$/m);
  const publishedSection = longText.split('## Handoffs published\n\n')[1]!.split('\n\n## Agents active')[0]!;
  assert.equal(publishedSection.split('\n').filter((l) => l.startsWith('- handoff/')).length, 20);

  // More than 5 waiting: "Open now" lists the newest 5 and counts the rest.
  const waiting = Array.from({ length: 7 }, (_, i) => handoff(`lh_m1a2b4${String(i).padStart(2, '0')}_00d0${String(i).padStart(2, '0')}`, ago(0.2 + i * 0.2)));
  const open = buildDigest([], waiting, { now: NOW });
  assert.equal(open.open.count, 7);
  assert.equal(open.open.items.length, DIGEST_LIMITS.openShown);
  assert.match(renderDigest(open), /^- \.\.\. and 2 more$/m);
});

test('buildDigest handles a handoff without a to and an unknown agent id', () => {
  const custom = handoff(H1, ago(1), { from: { user: 'alice', agent: 'custom-agent', machine: 'a1' } });
  const report = buildDigest([], [custom], { now: NOW });
  assert.equal(report.agents[0]!.label, 'custom-agent');
  assert.equal('to' in report.handoffs.items[0]!, false);
  assert.equal('to' in report.open.items[0]!, false);
  const handoffLine = renderDigest(report)
    .split('\n')
    .find((l) => l.startsWith('- handoff/for-bob'))!;
  assert.ok(handoffLine.endsWith(` — 2026-12-23 12:00 UTC (${H1})`), handoffLine);
  assert.ok(!handoffLine.includes(' to '), handoffLine);
});

// ---------------------------------------------------------------------------------------------
// HTML

const HTML_BANNED = ['<script', '<link', '<img', '<iframe', '<object', '<embed', ' src=', ' href=', '@import', 'url(', 'http://', 'https://', '//cdn', 'javascript:'];

function assertSelfContainedHtml(html: string): void {
  assert.ok(html.startsWith('<!doctype html>\n<html lang="en">'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('break-inside: avoid'));
  for (const banned of HTML_BANNED) assert.ok(!html.includes(banned), `the HTML must not contain ${banned}`);
  assert.ok(!/https?:\/\//i.test(html));
}

test('renderDigestHtml is one self-contained print-friendly page with the counts, agents, handoffs and open now', () => {
  const report = buildDigest(fixtureInputs(), fixtureHandoffs(), { now: NOW });
  const html = renderDigestHtml(report, { folder: 'app' });

  assertSelfContainedHtml(html);
  // Title and header: folder and period.
  assert.match(html, /<title>Baton digest: last 7 days — app<\/title>/);
  assert.match(html, /<h1>Baton digest: last 7 days<\/h1>/);
  assert.match(html, /<dt>Folder<\/dt><dd>app<\/dd>/);
  assert.match(html, /<dt>Period<\/dt><dd>2026-12-17 12:00 UTC to 2026-12-24 12:00 UTC<\/dd>/);
  // Totals and handoffs by state.
  assert.ok(html.includes('<li>Handoffs published: 3 (1 waiting, 1 picked up, 1 sent)</li>'));
  assert.ok(html.includes('<li>Sessions started: 2</li>'));
  assert.ok(html.includes('<li>Picked up: 1</li>'));
  assert.ok(html.includes('<li>Open now: 2 waiting</li>'));
  // Handoffs published, newest first, with state and sender.
  for (const name of ['handoff/for-bob', 'handoff/for-carol', 'handoff/for-dave']) assert.ok(html.includes(name), name);
  assert.ok(html.includes(`<code>${H1}</code></td><td><span class="status">waiting</span></td><td>alice/claude-code@a1</td><td>codex</td>`));
  assert.ok(html.includes(`<span class="status">picked up</span>`));
  assert.ok(html.includes(`<span class="status">sent</span>`));
  // Agents table.
  assert.ok(html.includes('<th>Agent</th><th class="num">Published</th><th class="num">Picked up</th><th class="num">Sessions started</th><th>Latest handoff</th>'));
  assert.ok(html.includes('<tr><td>Claude Code</td><td class="num">2</td><td class="num">0</td><td class="num">1</td><td>handoff/for-bob v1 (waiting), 2026-12-23 12:00 UTC</td></tr>'));
  assert.ok(html.includes('<tr><td>Codex</td><td class="num">1</td><td class="num">1</td><td class="num">1</td><td>handoff/for-dave v1 (sent), 2026-12-21 12:00 UTC</td></tr>'));
  // Open now list (any age, newest first).
  assert.ok(html.includes('<li>handoff/for-bob v1 — from alice/claude-code@a1 to codex — 2026-12-23 12:00 UTC (<code>'));
  assert.ok(html.includes('<li>handoff/old-waiting v1 — from alice/claude-code@a1 — 2026-12-14 12:00 UTC (<code>'));
  // Out-of-window and future handoffs are not on the page.
  assert.ok(!html.includes(H5) && !html.includes(H6));
  assert.ok(!html.includes('old-pickup') && !html.includes('from-the-future'));

  // Without a folder the title and header have none.
  const bare = renderDigestHtml(report);
  assert.match(bare, /<title>Baton digest: last 7 days<\/title>/);
  assert.ok(!bare.includes('<dt>Folder</dt>'));
  noLeaks(html);
  noLeaks(JSON.stringify(report));
});

test('renderDigestHtml escapes markup in handoff names, agents and senders; no raw script or external URL', () => {
  const hostile = handoff('lh_m1a2b60_00f060', ago(1), {
    name: `handoff/<script>alert("x")</script> & <img src=x onerror=alert(1)>`,
    from: { user: 'alice', agent: 'claude-code', machine: '<b>m</b>' },
    to: `bob'"><script>`,
  });
  const report = buildDigest([], [hostile], { now: NOW, days: 1 });
  const html = renderDigestHtml(report, { folder: 'a<script>folder' });

  // The escaped name itself contains " src=" text, so only the template-level bans are checked here.
  assert.ok(html.startsWith('<!doctype html>\n<html lang="en">'));
  assert.ok(html.includes('<style>') && html.includes('@media print'));
  for (const banned of HTML_BANNED.filter((b) => b !== ' src=')) {
    assert.ok(!html.includes(banned), `the HTML must not contain ${banned}`);
  }
  assert.ok(!/https?:\/\//i.test(html));
  assert.ok(!html.includes('<script'), 'no raw <script tag');
  assert.ok(!html.includes('<img'), 'no raw <img tag');
  assert.ok(!html.includes('<b>m</b>'), 'no raw markup from a machine name');
  assert.ok(html.includes('handoff/&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &lt;img src=x onerror=alert(1)&gt; v1'), 'the handoff name is escaped');
  assert.ok(html.includes('alice/claude-code@&lt;b&gt;m&lt;/b&gt;'), 'the sender is escaped');
  assert.ok(html.includes('bob&#39;&quot;&gt;&lt;script&gt;'), 'the addressee is escaped');
  assert.ok(html.includes('<dt>Folder</dt><dd>a&lt;script&gt;folder</dd>'), 'the folder is escaped');
  assert.ok(html.includes('<title>Baton digest: last 1 day — a&lt;script&gt;folder</title>'));
});

test('renderDigestHtml masks secrets and home folders, and caps the lists it prints', () => {
  const masked = handoff('lh_m1a2b20_00b020', ago(1), {
    name: `handoff/for-bob ${SECRET} /Users/me/notes.txt`,
    from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    to: `/Users/me/for-bob`,
  });
  const html = renderDigestHtml(buildDigest([], [masked], { now: NOW }), { folder: '/Users/me/app' });
  assert.ok(!html.includes(SECRET), 'secret leaked');
  assert.ok(!html.includes('/Users/me'), 'home path leaked');
  assert.ok(html.includes('handoff/for-bob gh_*** ~/notes.txt'), 'secret masked as the text digest masks it');
  assert.ok(html.includes('alice/claude-code@~/laptop'));
  assert.ok(html.includes('<dt>Folder</dt><dd>~/app</dd>'), 'the folder home path is shown as ~');

  // More than 20 published: the page lists the newest 20 and counts the rest.
  const many = Array.from({ length: 22 }, (_, i) => handoff(`lh_m1a2b3${String(i).padStart(2, '0')}_00c0${String(i).padStart(2, '0')}`, ago(0.1 + i * 0.1)));
  const long = renderDigestHtml(buildDigest([], many, { now: NOW }));
  assert.ok(long.includes('<p class="empty">... and 2 more</p>'));
  assert.equal(long.split('<tr><td>handoff/').length - 1, 20, '20 rows in the published table');

  // More than 5 waiting: "Open now" lists the newest 5 and counts the rest.
  const waiting = Array.from({ length: 7 }, (_, i) => handoff(`lh_m1a2b4${String(i).padStart(2, '0')}_00d0${String(i).padStart(2, '0')}`, ago(0.2 + i * 0.2)));
  const open = renderDigestHtml(buildDigest([], waiting, { now: NOW }));
  const openSection = open.split('<h2>Open now</h2>')[1]!;
  assert.equal(openSection.split('<li>').length - 1, 6, '5 items + ... and 2 more');
  assert.ok(openSection.includes('<li>... and 2 more</li>'));
});

test('renderDigestHtml shows an empty period and empty sections with zeros', () => {
  const quiet = renderDigestHtml(buildDigest([], [], { now: NOW, days: 3 }), { folder: 'elsewhere' });
  assertSelfContainedHtml(quiet);
  assert.ok(quiet.includes('<li>Handoffs published: 0 (0 waiting, 0 picked up, 0 sent)</li>'));
  assert.ok(quiet.includes('<li>Sessions started: 0</li>'));
  assert.ok(quiet.includes('<li>Picked up: 0</li>'));
  assert.ok(quiet.includes('<li>Open now: 0 waiting</li>'));
  assert.ok(quiet.includes('<p class="empty">Nothing happened in the last 3 days.</p>'));
  assert.ok(quiet.includes('<p class="empty">No handoffs published.</p>'));
  assert.ok(quiet.includes('<p class="empty">No agents active.</p>'));
  assert.ok(quiet.includes('<p class="empty">No handoffs waiting.</p>'));

  // An old waiting handoff still shows under Open now, even in a quiet period.
  const old = buildDigest([], [handoff(H4, ago(10), { name: 'handoff/old-waiting' })], { now: NOW });
  const oldHtml = renderDigestHtml(old);
  assert.ok(oldHtml.includes('Nothing happened in the last 7 days.'));
  assert.ok(oldHtml.includes('<li>handoff/old-waiting v1 — from alice/claude-code@a1 — 2026-12-14 12:00 UTC (<code>'));
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let maskRepo = '';
let files: string[] = [];

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    ...extra,
  };
}

function baton(args: string[], cwd = repo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-digest-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  maskRepo = path.join(dir, 'masked');
  for (const d of [home, repo, other, maskRepo]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(maskRepo, 'init', '--quiet', '-b', 'main');

  const t = Date.now();
  const at = (days: number) => new Date(t - days * DAY).toISOString();
  await writeHandoff(repo, handoff(H1, at(0.8), { name: 'handoff/for-bob', to: 'codex' }));
  await writeHandoff(
    repo,
    handoff(H2, at(1.9), { name: 'handoff/for-carol', picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: at(1.5), note: 'resumed' } }),
  );
  await writeHandoff(
    repo,
    handoff(H3, at(3), {
      name: 'handoff/for-dave',
      from: { user: 'bob', agent: 'codex', machine: 'b1' },
      sent: { hub: 'http://127.0.0.1:8787', id: 'a3', name: 'handoff/for-dave', version: 1, at: at(2.5), by: { user: 'bob', agent: 'codex', machine: 'b1' } },
    }),
  );
  await writeHandoff(repo, handoff(H4, at(10), { name: 'handoff/old-waiting' }));
  await writeHandoff(
    repo,
    handoff(H5, at(12), {
      name: 'handoff/old-pickup',
      from: { user: 'bob', agent: 'codex', machine: 'b1' },
      picked_up: { by: { user: 'alice', agent: 'claude-code', machine: 'a1' }, at: at(11), note: 'resumed' },
    }),
  );
  await importSession(repo, record('claude-code', 'aaaaaaaa-0000-4000-8000-000000000001', t - 0.5 * DAY, t - 0.4 * DAY));
  await importSession(repo, record('codex', 'bbbbbbbb-0000-4000-8000-000000000002', t - 2.2 * DAY, t - 2.1 * DAY));
  await importSession(repo, record('claude-code', 'cccccccc-0000-4000-8000-000000000003', t - 10 * DAY, t - 9.9 * DAY));
  files = [H1, H2, H3, H4, H5];

  await writeHandoff(
    maskRepo,
    handoff('lh_m1a2b50_00e050', at(1), {
      name: `handoff/for-bob ${SECRET} /Users/me/notes.txt`,
      from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    }),
  );
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: digest prints the period digest as text, counts only the window and changes nothing', async () => {
  const dirNow = await localDir(repo);
  const beforeFiles = await Promise.all(files.map((id) => readFile(path.join(dirNow, `${id}.json`), 'utf8')));
  const r = await baton(['digest']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines[0], '# Baton digest: last 7 days');
  assert.match(lines[2]!, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC to \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
  assert.deepEqual(lines.slice(4, 8), [
    '- Handoffs published: 3 (1 waiting, 1 picked up, 1 sent)',
    '- Sessions started: 2',
    '- Picked up: 1',
    '- Open now: 2 waiting',
  ]);
  const text = r.stdout;
  assert.match(text, new RegExp(`^- handoff/for-bob v1 — waiting — from alice/claude-code@a1 to codex — .+ \\(${H1}\\)$`, 'm'));
  assert.match(text, new RegExp(`^- handoff/for-carol v1 — picked up — from alice/claude-code@a1 — .+ \\(${H2}\\)$`, 'm'));
  assert.match(text, new RegExp(`^- handoff/for-dave v1 — sent — from bob/codex@b1 — .+ \\(${H3}\\)$`, 'm'));
  assert.match(text, /^- Claude Code: published 2, picked up 0, 1 session started; latest handoff handoff\/for-bob v1 \(waiting\), /m);
  assert.match(text, /^- Codex: published 1, picked up 1, 1 session started; latest handoff handoff\/for-dave v1 \(sent\), /m);
  assert.match(text, new RegExp(`^- handoff/old-waiting v1 — from alice/claude-code@a1 — .+ \\(${H4}\\)$`, 'm'));
  // The old pickup and the old session are not part of the last 7 days' news.
  assert.ok(!text.includes('old-pickup'));
  assert.ok(!text.includes(H5));
  noLeaks(text);

  // Read-only: every handoff file is untouched.
  const afterFiles = await Promise.all(files.map((id) => readFile(path.join(dirNow, `${id}.json`), 'utf8')));
  assert.deepEqual(afterFiles, beforeFiles);
});

test('CLI: digest --json prints the structured report with the expected shape', async () => {
  const r = await baton(['digest', '--json']);
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as DigestReport;
  assert.deepEqual(Object.keys(parsed), ['days', 'from', 'to', 'handoffs', 'sessions', 'agents', 'pickedUp', 'open']);
  assert.equal(parsed.days, 7);
  assert.equal(parsed.to, new Date(Date.parse(parsed.to)).toISOString());
  assert.equal(Date.parse(parsed.to) - Date.parse(parsed.from), 7 * DAY);
  assert.deepEqual(Object.keys(parsed.handoffs), ['total', 'waiting', 'picked_up', 'sent', 'items']);
  assert.equal(parsed.handoffs.total, 3);
  assert.equal(parsed.handoffs.waiting, 1);
  assert.equal(parsed.handoffs.picked_up, 1);
  assert.equal(parsed.handoffs.sent, 1);
  assert.deepEqual(parsed.handoffs.items.map((h) => [h.id, h.state]), [[H1, 'waiting'], [H2, 'picked_up'], [H3, 'sent']]);
  assert.deepEqual(Object.keys(parsed.handoffs.items[0]!), ['id', 'name', 'version', 'state', 'from', 'to', 'created_at']);
  assert.deepEqual(Object.keys(parsed.handoffs.items[1]!), ['id', 'name', 'version', 'state', 'from', 'created_at']);
  assert.deepEqual(parsed.sessions, { started: 2 });
  assert.equal(parsed.pickedUp, 1);
  assert.deepEqual(parsed.agents, [
    {
      agent: 'claude-code',
      label: 'Claude Code',
      published: 2,
      picked_up: 0,
      sessions: 1,
      latest: { id: H1, name: 'handoff/for-bob', version: 1, state: 'waiting', created_at: parsed.handoffs.items[0]!.created_at },
    },
    {
      agent: 'codex',
      label: 'Codex',
      published: 1,
      picked_up: 1,
      sessions: 1,
      latest: { id: H3, name: 'handoff/for-dave', version: 1, state: 'sent', created_at: parsed.handoffs.items[2]!.created_at },
    },
  ]);
  assert.deepEqual(parsed.open, {
    count: 2,
    items: [
      { id: H1, name: 'handoff/for-bob', version: 1, from: 'alice/claude-code@a1', to: 'codex', created_at: parsed.handoffs.items[0]!.created_at },
      { id: H4, name: 'handoff/old-waiting', version: 1, from: 'alice/claude-code@a1', created_at: parsed.open.items[1]!.created_at },
    ],
  });
  noLeaks(r.stdout);
});

test('CLI: digest --md FILE writes the same text as stdout, and --days narrows the window', async () => {
  const md = path.join(dir, 'out', 'digest.md');
  const r = await baton(['digest', '--md', md]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(withoutWindow(await readFile(md, 'utf8')), withoutWindow(r.stdout));

  // With --json the file still holds the Markdown text and stdout is the JSON report.
  const md2 = path.join(dir, 'out', 'digest2.md');
  const rj = await baton(['digest', '--md', md2, '--json']);
  assert.equal(rj.code, 0, rj.stderr);
  assert.equal(withoutWindow(await readFile(md2, 'utf8')), withoutWindow(r.stdout));
  assert.equal((JSON.parse(rj.stdout) as DigestReport).handoffs.total, 3);

  // --days 2: H1 and H2 are in the window, H3 (3 days) is out.
  const d2 = await baton(['digest', '--days', '2', '--json']);
  assert.equal(d2.code, 0, d2.stderr);
  const two = JSON.parse(d2.stdout) as DigestReport;
  assert.equal(two.days, 2);
  assert.deepEqual(two.handoffs.items.map((h) => h.id), [H1, H2]);
  assert.equal(two.handoffs.sent, 0);
  assert.equal(two.pickedUp, 1);
  assert.equal(two.sessions.started, 1);
  assert.deepEqual(two.agents.map((a) => [a.agent, a.published, a.picked_up, a.sessions]), [
    ['claude-code', 2, 0, 1],
    ['codex', 0, 1, 0],
  ]);

  // --days 1: only H1; the Codex session started 2.2 days ago and the pickup was 1.5 days ago.
  const d1 = await baton(['digest', '--days', '1', '--json']);
  assert.equal(d1.code, 0, d1.stderr);
  const one = JSON.parse(d1.stdout) as DigestReport;
  assert.deepEqual(one.handoffs.items.map((h) => h.id), [H1]);
  assert.equal(one.pickedUp, 0);
  assert.equal(one.sessions.started, 1);
  assert.deepEqual(one.agents.map((a) => [a.agent, a.published, a.picked_up, a.sessions]), [['claude-code', 1, 0, 1]]);

  // --repo points at this folder from elsewhere.
  const elsewhere = await baton(['digest', '--repo', repo], other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.equal(withoutWindow(elsewhere.stdout), withoutWindow(r.stdout));
});

test('CLI: an empty period prints one sentence (exit 0), in text, JSON and --md; bad flags are refused', async () => {
  const empty = await baton(['digest', '--repo', other], other);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout, 'Nothing happened in the last 7 days.\n');

  const emptyDays = await baton(['digest', '--repo', other, '--days', '3'], other);
  assert.equal(emptyDays.code, 0, emptyDays.stderr);
  assert.equal(emptyDays.stdout, 'Nothing happened in the last 3 days.\n');

  const emptyMd = path.join(dir, 'out', 'empty.md');
  const written = await baton(['digest', '--repo', other, '--md', emptyMd], other);
  assert.equal(written.code, 0, written.stderr);
  assert.equal(await readFile(emptyMd, 'utf8'), 'Nothing happened in the last 7 days.\n');
  assert.equal(written.stdout, await readFile(emptyMd, 'utf8'));

  const emptyJson = await baton(['digest', '--repo', other, '--json'], other);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  const parsed = JSON.parse(emptyJson.stdout) as DigestReport;
  assert.equal(parsed.days, 7);
  assert.deepEqual(parsed.handoffs, { total: 0, waiting: 0, picked_up: 0, sent: 0, items: [] });
  assert.deepEqual(parsed.sessions, { started: 0 });
  assert.deepEqual(parsed.agents, []);
  assert.equal(parsed.pickedUp, 0);
  assert.deepEqual(parsed.open, { count: 0, items: [] });

  // --space: only the local store, "local", is read; any other name is refused.
  const spaced = await baton(['digest', '--space', 'local', '--json']);
  assert.equal(spaced.code, 0, spaced.stderr);
  assert.equal((JSON.parse(spaced.stdout) as DigestReport).handoffs.total, 3);
  const badSpace = await baton(['digest', '--space', 'team']);
  assert.equal(badSpace.code, 1);
  assert.equal(badSpace.stdout, '');
  assert.equal(
    badSpace.stderr.trimEnd(),
    'baton: Unknown space "team": baton digest only reads this repository\'s local store (space "local"); it never reads a hub or another space.',
  );

  for (const bad of [['--days', '0'], ['--days', 'abc'], ['--days', '1.5'], ['--days=-1']]) {
    const res = await baton(['digest', ...bad]);
    assert.equal(res.code, 1, bad.join(' '));
    assert.equal(res.stderr.trimEnd(), 'baton: --days must be a positive whole number.', bad.join(' '));
    assert.equal(res.stdout, '', bad.join(' '));
  }
});

test('CLI: digest masks secrets and home folders in text, JSON and the Markdown file', async () => {
  const r = await baton(['digest'], maskRepo);
  assert.equal(r.code, 0, r.stderr);
  const json = await baton(['digest', '--json'], maskRepo);
  assert.equal(json.code, 0, json.stderr);
  const md = path.join(dir, 'out', 'masked.md');
  const written = await baton(['digest', '--md', md], maskRepo);
  assert.equal(written.code, 0, written.stderr);
  const fileText = await readFile(md, 'utf8');
  assert.equal(withoutWindow(fileText), withoutWindow(r.stdout));
  for (const out of [r.stdout, json.stdout, fileText]) {
    assert.ok(!out.includes(SECRET), `secret leaked into:\n${out}`);
    assert.ok(!out.includes('/Users/me'), `home path leaked into:\n${out}`);
    assert.ok(out.includes('gh_***'));
    assert.ok(out.includes('~/notes.txt'));
    assert.ok(out.includes('alice/claude-code@~/laptop'));
  }
});

test('CLI: --html FILE writes the digest as one self-contained page; with --json, stdout is still JSON', async () => {
  const htmlFile = path.join(dir, 'out', 'digest.html');
  const r = await baton(['digest', '--html', htmlFile]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  // The page is written to the file; stdout is still the text digest.
  const html = await readFile(htmlFile, 'utf8');
  assertSelfContainedHtml(html);
  assert.match(html, /<title>Baton digest: last 7 days — app<\/title>/);
  assert.ok(html.includes('<li>Handoffs published: 3 (1 waiting, 1 picked up, 1 sent)</li>'));
  assert.ok(html.includes('<li>Sessions started: 2</li>'));
  assert.ok(html.includes('<li>Picked up: 1</li>'));
  assert.ok(html.includes('<li>Open now: 2 waiting</li>'));
  assert.ok(html.includes('Claude Code'));
  assert.ok(html.includes('Codex'));
  assert.ok(html.includes('handoff/for-bob'));
  assert.ok(html.includes('handoff/for-carol'));
  assert.ok(html.includes('handoff/for-dave'));
  assert.ok(html.includes('handoff/old-waiting'));
  assert.ok(!html.includes('old-pickup') && !html.includes(H5));
  assert.equal(r.stdout.split('\n')[0], '# Baton digest: last 7 days');

  // With --json, stdout is the JSON report and the file still gets the HTML page.
  const html2 = path.join(dir, 'out', 'digest2.html');
  const rj = await baton(['digest', '--html', html2, '--json']);
  assert.equal(rj.code, 0, rj.stderr);
  const parsed = JSON.parse(rj.stdout) as DigestReport;
  assert.equal(parsed.handoffs.total, 3);
  assert.equal(withoutWindow(await readFile(html2, 'utf8')), withoutWindow(html));

  // --days narrows the window in the page too; --repo points at the folder from elsewhere.
  const htmlDays = path.join(dir, 'out', 'days2.html');
  const d2 = await baton(['digest', '--days', '2', '--html', htmlDays]);
  assert.equal(d2.code, 0, d2.stderr);
  const dayHtml = await readFile(htmlDays, 'utf8');
  assert.ok(dayHtml.includes('<li>Handoffs published: 2 (1 waiting, 1 picked up, 0 sent)</li>'));
  assert.ok(dayHtml.includes('<title>Baton digest: last 2 days — app</title>'));

  const elsewhereHtml = path.join(dir, 'out', 'elsewhere.html');
  const elsewhere = await baton(['digest', '--repo', repo, '--html', elsewhereHtml], other);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  const fromElsewhere = await readFile(elsewhereHtml, 'utf8');
  assert.match(fromElsewhere, /<title>Baton digest: last 7 days — app<\/title>/);
  assert.ok(fromElsewhere.includes('<li>Handoffs published: 3 (1 waiting, 1 picked up, 1 sent)</li>'));
  assert.ok(fromElsewhere.includes('handoff/for-bob'));

  // An empty period still writes a page, with zeros and the one-sentence note.
  const emptyHtml = path.join(dir, 'out', 'empty.html');
  const empty = await baton(['digest', '--repo', other, '--html', emptyHtml], other);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout, 'Nothing happened in the last 7 days.\n');
  const quiet = await readFile(emptyHtml, 'utf8');
  assertSelfContainedHtml(quiet);
  assert.match(quiet, /<title>Baton digest: last 7 days — elsewhere<\/title>/);
  assert.ok(quiet.includes('Nothing happened in the last 7 days.'));
  assert.ok(quiet.includes('<li>Handoffs published: 0 (0 waiting, 0 picked up, 0 sent)</li>'));
});

test('CLI: digest --html masks secrets and home folders in the page', async () => {
  const htmlFile = path.join(dir, 'out', 'masked.html');
  const written = await baton(['digest', '--html', htmlFile], maskRepo);
  assert.equal(written.code, 0, written.stderr);
  const html = await readFile(htmlFile, 'utf8');
  assertSelfContainedHtml(html);
  assert.ok(!html.includes(SECRET), `secret leaked into:\n${html}`);
  assert.ok(!html.includes('/Users/me'), `home path leaked into:\n${html}`);
  assert.ok(html.includes('gh_***'));
  assert.ok(html.includes('~/notes.txt'));
  assert.ok(html.includes('alice/claude-code@~/laptop'));
});

test('CLI: --help lists digest and its flags', async () => {
  const help = await baton(['--help'], other);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  digest\s+a digest of what happened in this folder over the last N days/m);
  assert.ok(help.stdout.includes('[--days N] [--space S] [--repo DIR] [--json] [--md FILE] [--html FILE]'));
  assert.ok(help.stdout.includes('--html FILE writes one self-contained print-friendly HTML'));
});
