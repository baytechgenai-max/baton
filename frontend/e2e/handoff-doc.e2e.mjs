#!/usr/bin/env node
// Real-browser check of the readable handoff documents (`baton export-handoff --html` / `--md`,
// round 48): a handoff whose name, message and content carry hostile markup is imported from its
// JSON export, exported to Markdown and HTML by the real CLI, imported back from both documents
// into fresh repositories, and the HTML is opened in Chrome. It must be one self-contained page:
// no scripts, no images or embeds, no inline handlers, no dialogs, no network requests besides
// the file itself, the embedded export hidden from the page, and no sideways scroll at 390-1200 px.
// Needs Google Chrome and a full build. Run: npm run test:doc -w frontend
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
// This worktree's build (a linked node_modules may point baton-agent at another checkout).
import { HANDOFF_DOC_END, makeHandoffExport, parseHandoffExport, serializeHandoffExport } from '../../code/dist/index.js';
import { requireFreshBuilds } from './fresh.mjs';

requireFreshBuilds('handoff document e2e');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const cli = path.join(root, 'code', 'dist', 'cli.js');
const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-doc-e2e-')));
const home = path.join(dir, 'home');
await mkdir(home, { recursive: true });

function env() {
  const out = {};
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
  };
}

function baton(args, cwd) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [cli, ...args], { env: env(), cwd, maxBuffer: 1 << 24 }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function gitRepo(name) {
  const repo = path.join(dir, name);
  await mkdir(repo, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  await writeFile(path.join(repo, 'README.md'), '# Base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');
  return repo;
}

const HOSTILE_NAME = 'handoff/<img src=x onerror="window.__pwned=name">';
const HOSTILE_MESSAGE = '<script>window.__pwned=message</script> & "quoted"';
const CONTENT = [
  '# Handoff for the recipient',
  '',
  'Implemented the parser and wired the CLI.',
  '',
  '## A section heading',
  '',
  'Raw HTML stays text: <script>window.pwned=content</script> and <img src=x onerror="window.pwned=img">.',
  '',
  'A bad link stays text: [click](javascript:window.pwned=link) and a good one: [ok](https://example.com/ok).',
  '',
  '| Step | Owner |',
  '| --- | --- |',
  '| 1 | bob |',
  '',
  '- one',
  '- two',
  '',
  '```js',
  'const dangerous = "<script>window.__pwned=code</script>";',
  '```',
  '',
  'Quoting a marker: <!-- baton-handoff-export:begin --> and --> and a note that mentions the block.',
  '',
].join('\n');

let browser;
try {
  const record = {
    v: 1,
    id: 'lh_m1a2b01_00a001',
    name: HOSTILE_NAME,
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    to: 'codex',
    message: HOSTILE_MESSAGE,
    created_at: '2026-12-24T10:00:00.000Z',
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/hostile',
  };
  const exp = makeHandoffExport(record, CONTENT, { now: new Date('2026-12-28T09:00:00.000Z') });
  const jsonFile = path.join(dir, 'export.json');
  await writeFile(jsonFile, serializeHandoffExport(exp));

  // The real CLI: import the JSON export, then export the same handoff as HTML and Markdown.
  const src = await gitRepo('source');
  const imported = await baton(['import', jsonFile], src);
  assert.equal(imported.code, 0, imported.stderr);
  const htmlOut = path.join(dir, 'handoff.html');
  const mdOut = path.join(dir, 'handoff.md');
  const toHtml = await baton(['export-handoff', '--html', htmlOut], src);
  assert.equal(toHtml.code, 0, toHtml.stderr);
  const toMd = await baton(['export-handoff', '--md', mdOut], src);
  assert.equal(toMd.code, 0, toMd.stderr);
  assert.match(toHtml.stdout, /^Exported handoff .* \(.*HTML, baton-handoff-export v1 embedded, checksum /);
  assert.match(toMd.stdout, /^Exported handoff .* \(.*Markdown, baton-handoff-export v1 embedded, checksum /);

  const html = await readFile(htmlOut, 'utf8');
  const md = await readFile(mdOut, 'utf8');
  // Static shape: one self-contained document, hostile markup escaped in the source, only
  // http(s) / mailto links, the export block closed exactly once at the end marker.
  assert.match(md, /^# Handoff: /);
  assert.equal(md.split(HANDOFF_DOC_END).length - 1, 1);
  assert.equal(html.split(HANDOFF_DOC_END).length - 1, 1);
  assert.ok(!/<script/i.test(html), 'no script tag in the HTML source');
  assert.ok(!/<img\b/i.test(html), 'no img tag in the HTML source');
  assert.ok(!/href="javascript:/i.test(html), 'no javascript: link in the HTML source');
  assert.ok(html.includes('&lt;script&gt;window.pwned=content&lt;/script&gt;'), 'hostile content is escaped text');
  const fromMd = parseHandoffExport(md);
  assert.deepEqual(fromMd.record, exp.record, 'the Markdown document parses back to the same handoff');
  assert.equal(fromMd.content, exp.content);

  // Both readable documents import back to the same handoff in a fresh repository.
  for (const [name, file] of [
    ['from-html', htmlOut],
    ['from-md', mdOut],
  ]) {
    const repo = await gitRepo(name);
    const res = await baton(['import', file], repo);
    assert.equal(res.code, 0, `${name}: ${res.stderr}`);
    const dirRepo = path.join(repo, '.git', 'baton', 'handoffs');
    assert.deepEqual(JSON.parse(await readFile(path.join(dirRepo, `${record.id}.json`), 'utf8')), exp.record, name);
    assert.equal(await readFile(path.join(dirRepo, `${record.id}.md`), 'utf8'), exp.content, name);
  }

  // The HTML in Chrome (under lockf on the dev machine): inert, self-contained, readable on a phone.
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(120_000);
  const problems = [];
  const dialogs = [];
  const requests = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => requests.push(r.url()));

  const docUrl = pathToFileURL(htmlOut).href;
  await page.goto(docUrl);
  await page.waitForSelector('main');
  // Give any deferred script or timer a moment to run (there must be none).
  await page.waitForTimeout(150);

  const audit = await page.evaluate(() => {
    const hidden = document.querySelector('div.export');
    const all = [...document.querySelectorAll('*')];
    return {
      scripts: document.scripts.length,
      images: document.images.length,
      embeds: document.querySelectorAll('iframe, object, embed, link[rel="stylesheet"], svg, video, audio, form, input, button').length,
      inlineHandlers: all.filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length,
      pwned: window.__pwned,
      title: document.title,
      h1: document.querySelector('h1')?.textContent ?? null,
      hiddenBlock: hidden ? { hidden: hidden.hidden, rects: hidden.getClientRects().length, offsetParentNull: hidden.offsetParent === null } : null,
      bodyText: document.body.innerText,
      anchors: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
      meta: document.querySelector('meta[name="baton-handoff-document"]')?.getAttribute('content') ?? null,
      headings: [...document.querySelectorAll('h2, h3')].map((h) => h.textContent ?? ''),
      tables: document.querySelectorAll('table').length,
      codeBlocks: document.querySelectorAll('pre code').length,
      lang: document.documentElement.getAttribute('lang'),
    };
  });
  assert.equal(audit.scripts, 0, 'no script elements');
  assert.equal(audit.images, 0, 'no image elements');
  assert.equal(audit.embeds, 0, 'no embeds, stylesheets, svg, media or forms');
  assert.equal(audit.inlineHandlers, 0, 'no inline event handler attributes');
  assert.equal(audit.pwned, undefined, 'nothing in the document ran');
  assert.deepEqual(dialogs, [], 'no dialog was opened');
  assert.deepEqual(problems, [], `no console or page errors: ${problems.join('; ')}`);
  assert.equal(audit.meta, 'v1');
  assert.equal(audit.title, `Handoff: ${exp.record.name} (v1)`);
  assert.equal(audit.h1, `Handoff: ${exp.record.name} (v1)`);
  assert.equal(audit.lang, 'en');
  // The embedded export is not drawn and is not in the page's text.
  assert.deepEqual(audit.hiddenBlock, { hidden: true, rects: 0, offsetParentNull: true });
  // (The handoff's own content quotes the begin marker as text on purpose; that is page text,
  // not the embedded export. The export's own JSON keys would only show if the block rendered.)
  for (const leak of ['"checksum"', '"record"', '"format"', '"masked"', '"truncated"', '"created_at"', 'baton-handoff-document']) {
    assert.ok(!audit.bodyText.includes(leak), `the embedded export is not shown as page text (found ${leak})`);
  }
  // The handoff itself is readable: the content, its structure, and hostile text shown literally.
  assert.ok(audit.bodyText.includes('Implemented the parser and wired the CLI.'), 'the handoff content is on the page');
  assert.ok(audit.bodyText.includes('<script>window.pwned=content</script>'), 'a script tag in the content shows as text');
  assert.ok(audit.headings.includes('A section heading'), `markdown headings render (${audit.headings.join(' | ')})`);
  assert.ok(audit.headings.includes('Handoff') && audit.headings.includes('Import'), 'the page sections are there');
  assert.equal(audit.tables, 1, 'the markdown table renders');
  assert.ok(audit.codeBlocks >= 1, 'the fenced code block renders');
  assert.deepEqual(audit.anchors, ['https://example.com/ok'], 'only the safe link becomes a link; the javascript: one stays text');
  // No resource besides the page itself was requested: no network, no fonts, no images.
  assert.equal(requests[0], docUrl);
  assert.deepEqual(requests.filter((u) => u !== docUrl), [], 'the page requests nothing but itself');

  // Phone to desktop: nothing widens the page, the hidden export block included.
  for (const width of [390, 405, 420, 768, 1200]) {
    await page.setViewportSize({ width, height: 860 });
    const fit = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
    assert.ok(fit.doc <= fit.win + 1, `${width}px: the page scrolls sideways (${fit.doc} > ${fit.win})`);
    assert.ok(fit.body <= fit.win + 1, `${width}px: the body is wider than the viewport (${fit.body} > ${fit.win})`);
  }
  // Print stylesheet still applies (a printed copy fits the paper's text width).
  await page.emulateMedia({ media: 'print' });
  const printed = await page.evaluate(() => ({ scripts: document.scripts.length, hidden: document.querySelector('div.export')?.getClientRects().length ?? -1 }));
  assert.deepEqual(printed, { scripts: 0, hidden: 0 });

  console.log('handoff document e2e: ok (0 scripts, 0 images, 0 dialogs, 0 extra requests; 390-1200 px fit)');
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
