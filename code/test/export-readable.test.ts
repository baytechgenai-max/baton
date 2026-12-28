import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  HANDOFF_DOC_BEGIN,
  HANDOFF_DOC_END,
  HANDOFF_DOC_KIND,
  HANDOFF_DOC_MARKER,
  HANDOFF_EXPORT_FORMAT,
  HANDOFF_EXPORT_LIMITS,
  extractHandoffExportPayload,
  handoffExportChecksum,
  makeHandoffExport,
  parseHandoffExport,
  readHandoffExportFile,
  renderExportHandoff,
  serializeHandoffExport,
} from '../src/export-handoff.js';
import type { HandoffExport } from '../src/export-handoff.js';
import { markdownToHtml, renderHandoffHtml, renderHandoffMarkdown } from '../src/export-readable.js';
import { listLocal, localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { maskSecrets } from '../src/mask.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton export-handoff --md FILE` / `--html FILE`: the same handoff as a readable, self-contained
 * document (Markdown, or one print-friendly HTML page) with the export JSON embedded at its end,
 * so `baton import` reads the .md or .html back the same way as the JSON. Unit cases drive the
 * rendering and the parser; the CLI cases drive the real binary with a scratch HOME and git repos.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const SECRET = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';
const NOW = new Date('2026-12-26T12:00:00.000Z');

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text.slice(0, 2000)}`);
}

function handoff(id: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at: '2026-12-24T10:00:00.000Z',
    tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    branch: 'baton/for-bob',
    ...extra,
  };
}

const CONTENT = '# Handoff: handoff/for-bob\n\nImplemented the parser and wired the CLI.\n\nNext steps:\n- Run the tests\n';
const H1 = 'lh_m1a2b01_00a001';

function plain(e: HandoffExport): Omit<HandoffExport, 'checksum'> {
  const { checksum: _checksum, ...rest } = e;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// Unit: the Markdown document

test('renderHandoffMarkdown: the readable Markdown is built from the export, carries every field, and the embedded export parses back to it', () => {
  const h = handoff(H1, { to: 'codex', message: 'for the parser' });
  const exp = makeHandoffExport(h, CONTENT, { now: NOW });
  const md = renderHandoffMarkdown(exp);

  // Title and marker.
  assert.ok(md.startsWith('# Handoff: `handoff/for-bob` (v1)\n'), md.slice(0, 200));
  assert.ok(md.split('\n').includes(`<!-- ${HANDOFF_DOC_MARKER} -->`), 'the document marker line');
  assert.equal(HANDOFF_DOC_MARKER, 'baton-handoff-document:v1');

  // Every field of the record, from the same export object.
  assert.ok(md.includes('\n- **State:** waiting\n'));
  assert.ok(md.includes('\n- **From:** `alice/claude-code@a1`\n'));
  assert.ok(md.includes('\n- **To:** `codex`\n'));
  assert.ok(md.includes('\n- **Message:** for the parser\n'));
  assert.ok(md.includes('\n- **Created:** 2026-12-24 10:00 UTC\n'));
  assert.ok(md.includes('\n- **Branch:** `baton/for-bob`\n'));
  assert.ok(md.includes(`\n- **Tree:** \`${h.tree}\`\n`));
  assert.ok(md.includes(`\n- **Handoff id:** \`${H1}\`\n`));
  assert.ok(!md.includes('**Picked up:**'), 'no pickup line for a waiting handoff');
  assert.ok(!md.includes('**Sent:**'), 'no sent line for a waiting handoff');
  assert.ok(
    md.includes(`\n- **Exported:** 2026-12-26 12:00 UTC (baton-handoff-export v1, 0 secret(s) masked, checksum \`${exp.checksum.slice(0, 12)}…\`)\n`),
    'the export line names the format, version, masked count and checksum',
  );

  // The handoff content itself, verbatim, under its own heading, then how to import.
  assert.ok(md.includes(`\n## Handoff\n\n${CONTENT.trimEnd()}\n`), 'the content is carried as it is');
  assert.ok(md.includes('\n## Import\n'));
  assert.ok(md.includes('`baton import <this file>`'));
  assert.ok(md.includes('`baton resume <name>`'));

  // The embedded export is the serialized export, and the whole document parses back to the same export.
  assert.equal(extractHandoffExportPayload(md), serializeHandoffExport(exp).trimEnd());
  assert.deepEqual(parseHandoffExport(md), exp);
  assert.ok(md.endsWith(`${HANDOFF_DOC_END}\n`), 'the document ends with the end marker');
  // Deterministic: rendering the same export twice is byte for byte the same.
  assert.equal(renderHandoffMarkdown(exp), md);
});

test('renderHandoffMarkdown and renderHandoffHtml show pickup and sent details, and the state they give', () => {
  const picked = makeHandoffExport(
    handoff(H1, {
      to: 'codex',
      picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: '2026-12-24T11:00:00.000Z', note: 'resumed here' },
    }),
    CONTENT,
    { now: NOW },
  );
  const mdPicked = renderHandoffMarkdown(picked);
  assert.ok(mdPicked.includes('\n- **State:** picked up\n'));
  assert.ok(mdPicked.includes('\n- **Picked up:** by `bob/codex@b1` at 2026-12-24 11:00 UTC\n'));
  assert.ok(mdPicked.includes('\n- **Pickup note:** resumed here\n'));
  assert.ok(!mdPicked.includes('**Sent:**'));
  assert.deepEqual(parseHandoffExport(mdPicked), picked);

  const htmlPicked = renderHandoffHtml(picked);
  assert.ok(htmlPicked.includes('<dt>State</dt><dd>picked up</dd>'));
  assert.ok(htmlPicked.includes('<dt>Picked up</dt><dd>by <code>bob/codex@b1</code> at 2026-12-24 11:00 UTC</dd>'));
  assert.ok(htmlPicked.includes('<dt>Pickup note</dt><dd>resumed here</dd>'));
  assert.deepEqual(parseHandoffExport(htmlPicked), picked);

  const sent = makeHandoffExport(
    handoff(H1, {
      sent: {
        hub: 'http://127.0.0.1:8787',
        id: 'a3',
        name: 'handoff/for-bob',
        version: 2,
        at: '2026-12-24T11:30:00.000Z',
        by: { user: 'alice', agent: 'claude-code', machine: 'a1' },
      },
    }),
    CONTENT,
    { now: NOW },
  );
  const sentLine = '\n- **Sent:** to `http://127.0.0.1:8787` at 2026-12-24 11:30 UTC by `alice/claude-code@a1`, as `handoff/for-bob` v2 (hub id `a3`)\n';
  const mdSent = renderHandoffMarkdown(sent);
  assert.ok(mdSent.includes(sentLine), mdSent.slice(0, 1200));
  assert.ok(mdSent.includes('\n- **State:** sent\n'));
  assert.ok(!mdSent.includes('**Picked up:**'));
  assert.deepEqual(parseHandoffExport(mdSent), sent);
  assert.ok(
    renderHandoffHtml(sent).includes(
      '<dt>Sent</dt><dd>to <code>http://127.0.0.1:8787</code> at 2026-12-24 11:30 UTC by <code>alice/claude-code@a1</code>, as <code>handoff/for-bob</code> v2 (hub id <code>a3</code>)</dd>',
    ),
  );
  assert.ok(renderHandoffHtml(sent).includes('<dt>State</dt><dd>sent</dd>'));
});

test('renderHandoffMarkdown puts free text on one list line: a leading heading or list marker in a message or name stays text', () => {
  const exp = makeHandoffExport(
    handoff(H1, { message: '# not a heading\nsecond line', to: 'codex *bold?*', name: 'handoff/for-`tick`' }),
    CONTENT,
    { now: NOW },
  );
  const md = renderHandoffMarkdown(exp);
  assert.ok(md.includes('\n- **Message:** \\# not a heading second line\n'), md.slice(0, 800));
  assert.ok(!md.includes('\n# not a heading'), 'the message cannot open a heading');
  assert.ok(md.includes('\n- **To:** `codex *bold?*`\n'), 'the addressee is a code span, so its * is literal');
  // The name in the heading is a code span that survives backticks in it.
  assert.ok(md.startsWith('# Handoff: `` handoff/for-`tick` `` (v1)\n'), md.split('\n')[0]);
  assert.deepEqual(parseHandoffExport(md), exp);
});

// ---------------------------------------------------------------------------------------------
// Unit: the HTML document and the Markdown-to-HTML rendering

test('renderHandoffHtml: one self-contained page (no scripts) carrying the metadata, the rendered handoff, and the embedded export that parses back', () => {
  const h = handoff(H1, { to: 'codex', message: 'for the parser' });
  const exp = makeHandoffExport(h, CONTENT, { now: NOW });
  const html = renderHandoffHtml(exp);

  assert.ok(html.startsWith('<!doctype html>\n'), html.slice(0, 40));
  assert.ok(html.includes(`<meta name="${HANDOFF_DOC_KIND}" content="v1">`), 'the document meta marker');
  assert.ok(html.includes('<title>Handoff: handoff/for-bob (v1)</title>'));
  assert.ok(!/<script/i.test(html), 'no scripts');
  assert.ok(!/<link\b/i.test(html), 'no external stylesheets or icons');
  assert.ok(!/<img\b/i.test(html), 'no images');

  // Metadata from the export.
  assert.ok(html.includes('<dt>State</dt><dd>waiting</dd>'));
  assert.ok(html.includes('<dt>From</dt><dd><code>alice/claude-code@a1</code></dd>'));
  assert.ok(html.includes('<dt>To</dt><dd><code>codex</code></dd>'));
  assert.ok(html.includes('<dt>Message</dt><dd>for the parser</dd>'));
  assert.ok(html.includes('<dt>Created</dt><dd>2026-12-24 10:00 UTC</dd>'));
  assert.ok(html.includes('<dt>Branch</dt><dd><code>baton/for-bob</code></dd>'));
  assert.ok(html.includes(`<dt>Tree</dt><dd><code>${h.tree}</code></dd>`));
  assert.ok(html.includes(`<dt>Handoff id</dt><dd><code>${H1}</code></dd>`));
  assert.ok(html.includes(`<dt>Exported</dt><dd>2026-12-26 12:00 UTC (baton-handoff-export v1, 0 secret(s) masked, checksum <code>${exp.checksum.slice(0, 12)}…</code>)</dd>`));
  assert.ok(!html.includes('<dt>Picked up</dt>'));
  assert.ok(!html.includes('<dt>Sent</dt>'));

  // The handoff content rendered: its H1 becomes H2, the rest below.
  assert.ok(html.includes('<section>\n  <h2>Handoff</h2>\n  <div class="handoff-body">\n<h2 id="handoff-handoff-for-bob">Handoff: handoff/for-bob</h2>'), 'the content heading, offset one level below the section');
  assert.ok(html.includes('<p>Implemented the parser and wired the CLI.</p>'));
  assert.ok(html.includes('<li>Run the tests</li>'));
  assert.ok(html.includes('<section>\n  <h2>Import</h2>'));

  // The embedded export is the last thing in the body (hidden from the page), and parses back to the same export.
  assert.ok(html.includes(`<div class="export" hidden>\n${HANDOFF_DOC_BEGIN}\n`), 'the export block is hidden from the rendered page');
  assert.ok(html.includes(`${HANDOFF_DOC_END}\n</div>\n</main>`), 'the embedded export is the last thing in the page body');
  assert.ok(html.indexOf(HANDOFF_DOC_BEGIN) > html.indexOf('<footer>'));
  assert.equal(parseHandoffExport(html).checksum, exp.checksum);
  assert.deepEqual(parseHandoffExport(html), exp);
  assert.equal(renderHandoffHtml(exp), html, 'deterministic');
});

test('markdownToHtml: headings (offset and capped), paragraphs, emphasis, code spans, links, lists, quotes, rules, tables and fenced code', () => {
  // Headings and paragraphs.
  assert.equal(markdownToHtml('# One\n\nTwo lines\nsame paragraph.\n'), '<h1>One</h1>\n<p>Two lines same paragraph.</p>');
  assert.equal(markdownToHtml('# One\n\n## Two ##\n', { headingOffset: 1 }), '<h2>One</h2>\n<h3>Two</h3>');
  assert.equal(markdownToHtml('###### Six', { headingOffset: 1 }), '<h6>Six</h6>', 'heading level stops at h6');
  assert.equal(markdownToHtml('#hashtag stays text'), '<p>#hashtag stays text</p>');
  assert.equal(markdownToHtml(''), '');

  // Emphasis and code spans.
  assert.equal(markdownToHtml('some **bold** and *em* and `code`'), '<p>some <strong>bold</strong> and <em>em</em> and <code>code</code></p>');
  assert.equal(markdownToHtml('2 * 3 * 4 stays'), '<p>2 * 3 * 4 stays</p>');
  assert.equal(markdownToHtml('a `` `tick` `` b'), '<p>a <code>`tick`</code> b</p>');
  assert.equal(markdownToHtml('a `**not bold**` b'), '<p>a <code>**not bold**</code> b</p>');
  assert.equal(markdownToHtml('snake_case_name stays'), '<p>snake_case_name stays</p>');

  // Links: http(s) and mailto only.
  assert.equal(
    markdownToHtml('see [the docs](https://example.com/a?b=1&c=2) and [mail](mailto:dev@example.invalid)'),
    '<p>see <a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">the docs</a> and <a href="mailto:dev@example.invalid" rel="noopener noreferrer">mail</a></p>',
  );
  assert.equal(markdownToHtml('[bad](javascript:x) and [bad](data:text/html,x)'), '<p>[bad](javascript:x) and [bad](data:text/html,x)</p>');

  // Lists, nested and ordered.
  const lists = markdownToHtml('- a\n- b\n  - nested\n- c\n\n1. one\n2. two');
  assert.ok(lists.includes('<ul>\n<li>a</li>\n<li>b\n<ul>\n<li>nested</li>\n</ul></li>\n<li>c</li>\n</ul>'), lists);
  assert.ok(lists.includes('<ol>\n<li>one</li>\n<li>two</li>\n</ol>'), lists);

  // Block quotes, horizontal rules.
  assert.equal(markdownToHtml('> quoted **text**\n> second line'), '<blockquote><p>quoted <strong>text</strong> second line</p></blockquote>');
  assert.equal(markdownToHtml('a\n\n---\n\nb'), '<p>a</p>\n<hr>\n<p>b</p>');

  // Tables, including the empty header cells Baton's code-state table uses.
  assert.equal(
    markdownToHtml('| | |\n| --- | --- |\n| Repository | `https://example.invalid/r.git` |\n| Branch | `main` |'),
    '<table>\n<thead><tr><th></th><th></th></tr></thead>\n<tbody>\n<tr><td>Repository</td><td><code>https://example.invalid/r.git</code></td></tr>\n<tr><td>Branch</td><td><code>main</code></td></tr>\n</tbody>\n</table>',
  );
  assert.equal(markdownToHtml('a | b\n--- | ---\n1 | **2**'), '<table>\n<thead><tr><th>a</th><th>b</th></tr></thead>\n<tbody>\n<tr><td>1</td><td><strong>2</strong></td></tr>\n</tbody>\n</table>');
  assert.equal(markdownToHtml('| a |\n| - |\n| x \\| y |'), '<table>\n<thead><tr><th>a</th></tr></thead>\n<tbody>\n<tr><td>x | y</td></tr>\n</tbody>\n</table>', 'an escaped pipe stays in its cell');

  // Fenced code: escaped, never rendered as markdown, language kept as a class.
  assert.equal(
    markdownToHtml('```sh\n<b>*x*</b> [a](https://x.invalid)\n```'),
    '<pre><code class="language-sh">&lt;b&gt;*x*&lt;/b&gt; [a](https://x.invalid)</code></pre>',
  );
  assert.equal(markdownToHtml('~~~\nplain\n~~~'), '<pre><code>plain</code></pre>');
  assert.equal(markdownToHtml('```\nunclosed fence stays code <x>\n'), '<pre><code>unclosed fence stays code &lt;x&gt;</code></pre>');

  // Raw HTML in markdown is text, never markup.
  assert.equal(markdownToHtml('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
});

test('escaping: a handoff whose name and content hold HTML, comment markers and hostile links renders safely and still imports unchanged', () => {
  const content = [
    '# Notes <b>bold</b> & "quotes"',
    '',
    "<script>alert('x')</script>",
    '',
    '<!-- baton-handoff-export:end -->',
    '<!-- baton-handoff-export:begin -->',
    '{"format":"baton-handoff-export"}',
    '<!-- baton-handoff-export:end -->',
    '',
    '[bad](javascript:x) [ok](https://example.com/a?b=1&c=2)',
    '',
    '`<img src=x onerror=alert(1)>`',
    '',
  ].join('\n');
  const h = handoff(H1, { name: 'handoff/<b> & "x"', message: 'a --> b', to: '<i>me</i>' });
  const exp = makeHandoffExport(h, content, { now: NOW });

  // HTML: every hostile character is escaped; nothing can close the embedded comment early.
  const html = renderHandoffHtml(exp);
  // Everything before the embedded export (the visible page) holds no script, no image, no javascript: link.
  const visible = html.slice(0, html.indexOf(HANDOFF_DOC_BEGIN));
  assert.ok(!/<script/i.test(visible), 'no script element in the page');
  assert.ok(!/<img/i.test(visible), 'no image element in the page');
  assert.ok(!visible.includes('href="javascript:'));
  assert.ok(visible.includes('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;'));
  assert.ok(visible.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(visible.includes('<a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">ok</a>'));
  assert.ok(visible.includes('handoff/&lt;b&gt; &amp; &quot;x&quot;'), 'the name is escaped');
  assert.ok(visible.includes('<dt>Message</dt><dd>a --&gt; b</dd>'));
  assert.ok(visible.includes('<dt>To</dt><dd><code>&lt;i&gt;me&lt;/i&gt;</code></dd>'));
  // The embedded export sits in one comment: exactly two comment closers in the whole page, the marker lines.
  assert.equal(html.split('-->').length - 1, 2, 'only the two marker lines close a comment');
  assert.ok(html.indexOf(HANDOFF_DOC_BEGIN) < html.indexOf(HANDOFF_DOC_END), 'begin before end');
  const payload = extractHandoffExportPayload(html)!;
  assert.ok(!payload.includes('--'), 'no -- inside the comment: what a browser reads cannot end it early');
  // The marker lines are complete comments, so a renderer shows the text between them as page
  // text: its `<`, `>`, `&` are escaped as \u00XX (still valid JSON), so no tag, comment or
  // entity can be built from another person's handoff there either.
  assert.ok(!/[<>&]/.test(payload), 'the embedded payload holds no HTML-significant character');
  assert.ok(!/<script/i.test(html), 'no script element anywhere in the page, the embedded export included');
  assert.ok(!/<img/i.test(html), 'no image element anywhere in the page, the embedded export included');
  assert.ok(!/<svg/i.test(html), 'no svg element anywhere in the page, the embedded export included');
  assert.deepEqual(parseHandoffExport(html), exp, 'the HTML imports back to the unchanged export, fake markers in the content and all');

  // The Markdown: the fake markers inside the content do not confuse extraction (the real block is last).
  const md = renderHandoffMarkdown(exp);
  assert.ok(!/[<>&]/.test(extractHandoffExportPayload(md)!), 'the Markdown payload is escaped the same way');

  // The page is built for a phone: long unbroken words wrap instead of widening it, and the
  // hidden export does not render (a DOM check in the browser suites covers the layout itself).
  assert.ok(html.includes('main { overflow-wrap: anywhere; }'), 'long words wrap at phone width');
  assert.ok(html.includes('<p>Built from the same handoff export as <code>baton export-handoff</code>:'), 'the footer shows the command in code, not markdown backticks');
});

test('a handoff with secrets is masked in the readable documents as in the JSON export', () => {
  const h = handoff(H1, {
    name: `handoff/for-bob ${SECRET}`,
    message: `token ${SECRET} at /Users/me/notes.txt`,
    from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
  });
  const raw = `# Handoff\n\nToken: ${SECRET}\nSaved in /Users/me/app/config.json\n`;
  const exp = makeHandoffExport(h, raw, { now: NOW });
  const md = renderHandoffMarkdown(exp);
  const html = renderHandoffHtml(exp);
  for (const [name, text] of [['md', md], ['html', html]] as const) {
    noLeaks(text);
    assert.ok(!text.includes('/Users/me'), `${name}: home folder masked`);
    assert.ok(text.includes('gh_***'), `${name}: secret masked in the name and message`);
    assert.ok(text.includes('~/laptop'), `${name}: machine masked`);
    assert.ok(text.includes('~/app/config.json'), `${name}: home folder in the content masked`);
    assert.ok(text.includes(`${exp.masked} secret(s) masked`), `${name}: the masked count is shown`);
    assert.deepEqual(parseHandoffExport(text), exp, `${name}: masks travel back unchanged`);
  }
  assert.equal(exp.masked, 7);
  assert.equal(parseHandoffExport(md).record.name, 'handoff/for-bob gh_***');
});

test('markdownToHtml stays linear on long or hostile lines: a huge run of dashes, brackets or quote marks', () => {
  // Not a rule (it has an x at the end): one paragraph, escaped.
  const dashes = `${'-'.repeat(200_000)}x`;
  const out = markdownToHtml(dashes);
  assert.ok(out.startsWith('<p>---') && out.endsWith('x</p>'), out.slice(0, 40));
  assert.ok(!out.includes('<hr>'));
  // A run of brackets with no closer is text.
  const opens = '['.repeat(100_000);
  assert.equal(markdownToHtml(opens), `<p>${opens}</p>`);
  // Many unmatched openers before one link: the unmatched ones stay text, the last is a link, and it finishes.
  const tricky = `${'['.repeat(50_000)}x](https://example.invalid)`;
  const outTricky = markdownToHtml(tricky);
  assert.equal(outTricky, `<p>${'['.repeat(49_999)}<a href="https://example.invalid" rel="noopener noreferrer">x</a></p>`);
  // A pipe line whose second line is almost a separator row stays a paragraph; a real one is a table.
  assert.equal(markdownToHtml(`| ${'-'.repeat(100_000)} x |\n| --- x |`), `<p>| ${'-'.repeat(100_000)} x | | --- x |</p>`);
  assert.equal(markdownToHtml('| a |\n| --- |\n| b |'), '<table>\n<thead><tr><th>a</th></tr></thead>\n<tbody>\n<tr><td>b</td></tr>\n</tbody>\n</table>');
  // Deeply nested quotes stop at the nesting limit and stay text after it.
  const quoted = markdownToHtml(`${'> '.repeat(2000)}deep`);
  assert.ok(quoted.includes('deep'));
  assert.equal(quoted.split('<blockquote>').length - 1, 8);
  // A 300 KB handoff content renders to a page that still parses back to the same export.
  const lines = Array.from({ length: 2000 }, (_v, k) => `- item ${k} with **bold** and \`code\` and [a link](https://example.invalid/${k})`).join('\n');
  const exp = makeHandoffExport(handoff(H1), `# Big\n\n${lines}\n`, { now: NOW });
  const html = renderHandoffHtml(exp);
  assert.ok(html.includes('<li>item 1999 with <strong>bold</strong> and <code>code</code> and <a href="https://example.invalid/1999" rel="noopener noreferrer">a link</a></li>'));
  assert.deepEqual(parseHandoffExport(html), exp);
  assert.deepEqual(parseHandoffExport(renderHandoffMarkdown(exp)), exp);
});

// ---------------------------------------------------------------------------------------------
// Unit: reading readable documents back, and the errors on damaged ones

test('parseHandoffExport and readHandoffExportFile read readable documents back; plain JSON behaves as before; damaged ones are refused', async () => {
  const h = handoff(H1, { to: 'codex', message: 'for the parser' });
  const exp = makeHandoffExport(h, CONTENT, { now: NOW });
  const md = renderHandoffMarkdown(exp);
  const html = renderHandoffHtml(exp);
  const json = serializeHandoffExport(exp);

  // Round trip: the export read from the JSON, the Markdown and the HTML is the same export.
  assert.deepEqual(parseHandoffExport(json), exp);
  assert.deepEqual(parseHandoffExport(md), exp);
  assert.deepEqual(parseHandoffExport(html), exp);

  // From disk: readHandoffExportFile reads a .json, a .md and a .html the same way (a Windows CRLF copy too).
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-readable-unit-')));
  try {
    for (const [name, text] of [['h.json', json], ['h.md', md], ['h.html', html], ['crlf.md', md.replace(/\n/g, '\r\n')], ['crlf.html', html.replace(/\n/g, '\r\n')]] as const) {
      const file = path.join(scratch, name);
      await writeFile(file, text);
      assert.deepEqual(await readHandoffExportFile(file), exp, name);
    }
    await assert.rejects(readHandoffExportFile(path.join(scratch, 'nope.md')), /Handoff export not found/);
    // A plain JSON file over the 2 MB limit is refused before it is parsed.
    const bigJson = path.join(scratch, 'big.json');
    await writeFile(bigJson, ' '.repeat(HANDOFF_EXPORT_LIMITS.bytes + 1));
    await assert.rejects(readHandoffExportFile(bigJson), /The handoff export is too large \(\d+ bytes; the limit is 2097152 bytes\): /);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  // Plain JSON rules are unchanged.
  assert.throws(() => parseHandoffExport('{'), /Not a handoff export: the file is not valid JSON\./);
  assert.throws(() => parseHandoffExport('[]'), /Not a handoff export: the file must hold a JSON object\./);
  assert.throws(() => parseHandoffExport(JSON.stringify({ ...exp, version: 2 })), /Unsupported handoff export version 2/);

  // Not a readable document and not JSON: the error says what a readable document looks like.
  assert.throws(() => parseHandoffExport('# Handoff\n\nJust a note.\n'), /^Error: Not a handoff export: the file is not valid JSON\. It holds no embedded handoff export block/);
  // Valid JSON that is not a handoff export keeps its own error.
  assert.throws(() => parseHandoffExport('{"format":"something-else"}'), /format must be "baton-handoff-export"/);

  // A document with the block cut off, or with the payload garbled, says so.
  const noEnd = md.slice(0, md.indexOf(HANDOFF_DOC_END));
  assert.throws(() => parseHandoffExport(noEnd), /embedded handoff export block is not complete \(its begin marker has no end marker after it/);
  const noBegin = md.replace(HANDOFF_DOC_BEGIN, '');
  assert.throws(() => parseHandoffExport(noBegin), /holds no embedded handoff export block/);
  const garbled = md.replace('"record": {', '"record": {,');
  assert.throws(() => parseHandoffExport(garbled), /Not a handoff export: the embedded handoff export block is not valid JSON \(the document was changed or cut off\)\./);

  // The embedded export is what is read: editing the readable text around it does not change what
  // imports (the document is a rendering of the export, not a second copy of the data).
  const editedProse = md.replace('Implemented the parser and wired the CLI.', 'Something else was written here.');
  assert.deepEqual(parseHandoffExport(editedProse), exp);
  // Changing the embedded export itself is caught by the checksum, in Markdown and in HTML.
  const payload = extractHandoffExportPayload(md)!;
  const tampered = md.replace(payload, payload.replace('Implemented the parser and wired the CLI.', 'Implemented something else.'));
  assert.notEqual(tampered, md);
  assert.throws(() => parseHandoffExport(tampered), /Handoff export checksum does not match: the file was changed or damaged after export/);
  const htmlPayload = extractHandoffExportPayload(html)!;
  const tamperedHtml = html.replace(htmlPayload, htmlPayload.replace('Implemented the parser and wired the CLI.', 'Implemented something else.'));
  assert.notEqual(tamperedHtml, html);
  assert.throws(() => parseHandoffExport(tamperedHtml), /Handoff export checksum does not match/);
  // With the checksum recomputed, the fields are validated like JSON (a newer version in a readable document).
  const newer = { ...plain(exp), version: 2 };
  const newerPayload = JSON.stringify({ ...newer, checksum: handoffExportChecksum(newer) }, null, 2);
  assert.throws(() => parseHandoffExport(md.replace(extractHandoffExportPayload(md)!, newerPayload)), /Unsupported handoff export version 2/);

  // Size: the export payload is held to the 2 MB limit wherever it sits.
  const huge = { ...plain(exp), content: 'x'.repeat(HANDOFF_EXPORT_LIMITS.bytes + 10) };
  const hugePayload = JSON.stringify({ ...huge, checksum: handoffExportChecksum(huge) }, null, 2);
  assert.throws(() => parseHandoffExport(`${md.replace(extractHandoffExportPayload(md)!, hugePayload)}`), /The handoff export is too large/);

  // But the page around a valid payload has no limit: a readable document bigger than 2 MB still parses.
  const big = makeHandoffExport(handoff(H1), '&'.repeat(600_000), { now: NOW });
  const bigHtml = renderHandoffHtml(big);
  assert.ok(Buffer.byteLength(bigHtml, 'utf8') > HANDOFF_EXPORT_LIMITS.bytes, `the HTML is ${Buffer.byteLength(bigHtml, 'utf8')} bytes`);
  assert.ok(Buffer.byteLength(serializeHandoffExport(big), 'utf8') < HANDOFF_EXPORT_LIMITS.bytes, 'while its export JSON is under the limit');
  assert.deepEqual(parseHandoffExport(bigHtml), big);
});

// ---------------------------------------------------------------------------------------------
// Unit: the summary line for --md and --html

test('renderExportHandoff names the readable format and how to read and import it; the default stays the JSON summary', () => {
  const exp = makeHandoffExport(handoff(H1, { to: 'codex', message: `key ${SECRET}` }), `note ${SECRET}\n`, { now: NOW });

  const md = renderExportHandoff(exp, { file: '/tmp/out/for-bob.md', bytes: 4096, format: 'md' });
  assert.match(md, /^Exported handoff handoff\/for-bob v1 \(lh_m1a2b01_00a001\) to \/tmp\/out\/for-bob\.md \(4\.0 KB, Markdown, baton-handoff-export v1 embedded, checksum [0-9a-f]{12}…\):$/m);
  assert.match(md, /^  state: waiting; from alice\/claude-code@a1; to codex; created 2026-12-24 10:00 UTC$/m);
  assert.match(md, /^  content: \d+ B of markdown; \d+ secret\(s\) masked \(secrets as \*\*\*, home folders as ~, as in baton brief and baton report\)$/m);
  assert.match(md, /^  read it as it is; it still imports:  baton import for-bob\.md   then   baton resume handoff\/for-bob$/m);

  const html = renderExportHandoff(exp, { file: '/tmp/out/for-bob.html', bytes: 8192, format: 'html' });
  assert.match(html, /^Exported handoff handoff\/for-bob v1 \(lh_m1a2b01_00a001\) to \/tmp\/out\/for-bob\.html \(8\.0 KB, HTML, baton-handoff-export v1 embedded, checksum [0-9a-f]{12}…\):$/m);
  assert.match(html, /^  open it in a browser, or print it from there; it still imports:  baton import for-bob\.html   then   baton resume handoff\/for-bob$/m);

  const json = renderExportHandoff(exp, { file: '/tmp/out/for-bob.json', bytes: 2048 });
  assert.match(json, /\(2\.0 KB, baton-handoff-export v1, checksum [0-9a-f]{12}…\):$/m);
  assert.match(json, /^  send the file over chat; on the other machine, in the same repository:  baton import for-bob\.json   then   baton resume handoff\/for-bob$/m);

  for (const out of [md, html, json]) {
    noLeaks(out);
    assert.ok(!out.includes(SECRET));
  }
});

// ---------------------------------------------------------------------------------------------
// The CLI

async function gitRepo(root: string): Promise<string> {
  await mkdir(root, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

async function writeHandoff(repo: string, h: LocalHandoff, content = CONTENT): Promise<void> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${h.id}.json`), JSON.stringify(h, null, 2) + '\n');
  await writeFile(path.join(dir, `${h.id}.md`), content);
}

let dir = '';
let home = '';
let repo = '';
let maskRepo = '';
let emptyRepo = '';
let mdRepo = '';
let htmlRepo = '';

const H_NEW = 'lh_m1a2c50_00a050';
const H_OLD = 'lh_m1a2c40_00a040';
const H_SECRET = 'lh_m1a2c60_00a060';
let secretRepo = '';
const NEW_CONTENT = '# Newest handoff\n\nSecond version of carol.\n';

function env(): Record<string, string> {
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
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-readable-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  maskRepo = path.join(dir, 'masked');
  emptyRepo = path.join(dir, 'empty');
  mdRepo = path.join(dir, 'md-target');
  htmlRepo = path.join(dir, 'html-target');
  secretRepo = path.join(dir, 'secret-target');
  for (const d of [home, repo, maskRepo, emptyRepo, mdRepo, htmlRepo, secretRepo]) await mkdir(d, { recursive: true });
  for (const d of [repo, maskRepo, emptyRepo, mdRepo, htmlRepo, secretRepo]) git(d, 'init', '--quiet', '-b', 'main');

  await writeHandoff(repo, handoff(H_OLD, { name: 'handoff/for-bob', created_at: '2026-12-24T10:00:00.000Z', to: 'codex', message: 'older one' }), '# Older handoff\n\nFirst version.\n');
  await writeHandoff(repo, handoff(H_NEW, { name: 'handoff/for-carol', created_at: '2026-12-24T12:00:00.000Z', version: 2, to: 'codex', message: 'newest one' }), NEW_CONTENT);

  await writeHandoff(
    maskRepo,
    handoff(H_SECRET, {
      name: `handoff/for-bob ${SECRET}`,
      created_at: '2026-12-24T13:00:00.000Z',
      message: `token ${SECRET} at /Users/me/notes.txt`,
      from: { user: 'alice', agent: 'claude-code', machine: '/Users/me/laptop' },
    }),
    `# Handoff\n\nToken: ${SECRET}\nSaved in /Users/me/app/config.json\n`,
  );
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: export-handoff --md and --html write readable files; baton import adds them back to another repository store unchanged', async () => {
  // The JSON export of the same handoff, for comparison.
  const asJson = await baton(['export-handoff', H_NEW]);
  assert.equal(asJson.code, 0, asJson.stderr);
  const base = JSON.parse(asJson.stdout) as HandoffExport;

  // --md
  const mdFile = path.join(dir, 'sent', 'carol.md');
  const mdRun = await baton(['export-handoff', H_NEW, '--md', mdFile]);
  assert.equal(mdRun.code, 0, mdRun.stderr);
  assert.equal(mdRun.stderr, '');
  assert.match(
    mdRun.stdout,
    /^Exported handoff handoff\/for-carol v2 \(lh_m1a2c50_00a050\) to .*carol\.md \(\d+(\.\d+)? [KMG]?B, Markdown, baton-handoff-export v1 embedded, checksum [0-9a-f]{12}…\):$/m,
    mdRun.stdout,
  );
  assert.match(mdRun.stdout, /^  state: waiting; from alice\/claude-code@a1; to codex; created 2026-12-24 12:00 UTC$/m);
  assert.match(mdRun.stdout, /^  read it as it is; it still imports:  baton import carol\.md   then   baton resume handoff\/for-carol$/m);
  const mdText = await readFile(mdFile, 'utf8');
  assert.ok(mdText.startsWith('# Handoff: `handoff/for-carol` (v2)\n'));
  assert.ok(mdText.includes(`<!-- ${HANDOFF_DOC_MARKER} -->`));
  assert.ok(mdText.includes(NEW_CONTENT.trimEnd()));
  const fromMd = parseHandoffExport(mdText);
  assert.deepEqual(fromMd.record, base.record, 'the Markdown carries the same record as the JSON export');
  assert.equal(fromMd.content, base.content);
  assert.equal(fromMd.masked, base.masked);
  assert.equal(fromMd.truncated, base.truncated);
  assert.equal(fromMd.checksum, handoffExportChecksum(plain(fromMd)), 'the embedded export JSON is its own checksummed export');
  assert.equal(fromMd.created_at, new Date(fromMd.created_at).toISOString());

  // --html
  const htmlFile = path.join(dir, 'sent', 'carol.html');
  const htmlRun = await baton(['export-handoff', H_NEW, '--html', htmlFile]);
  assert.equal(htmlRun.code, 0, htmlRun.stderr);
  assert.equal(htmlRun.stderr, '');
  assert.match(
    htmlRun.stdout,
    /^Exported handoff handoff\/for-carol v2 \(lh_m1a2c50_00a050\) to .*carol\.html \(\d+(\.\d+)? [KMG]?B, HTML, baton-handoff-export v1 embedded, checksum [0-9a-f]{12}…\):$/m,
    htmlRun.stdout,
  );
  assert.match(htmlRun.stdout, /^  open it in a browser, or print it from there; it still imports:  baton import carol\.html   then   baton resume handoff\/for-carol$/m);
  const htmlText = await readFile(htmlFile, 'utf8');
  assert.ok(htmlText.startsWith('<!doctype html>\n'));
  assert.ok(htmlText.includes(`<meta name="${HANDOFF_DOC_KIND}" content="v1">`));
  assert.ok(htmlText.includes('<h1>Handoff: handoff/for-carol (v2)</h1>'));
  assert.ok(htmlText.includes('<h2 id="newest-handoff">Newest handoff</h2>'));
  assert.ok(!/<script/i.test(htmlText));
  const fromHtml = parseHandoffExport(htmlText);
  assert.deepEqual(fromHtml.record, base.record, 'the HTML carries the same record as the JSON export');
  assert.equal(fromHtml.content, base.content);
  assert.equal(fromHtml.checksum, handoffExportChecksum(plain(fromHtml)), 'the embedded export JSON is its own checksummed export');

  // --json with --md prints the export JSON to stdout, the same as the plain JSON export.
  const mdJsonFile = path.join(dir, 'sent', 'carol-json.md');
  const mdJson = await baton(['export-handoff', H_NEW, '--md', mdJsonFile, '--json']);
  assert.equal(mdJson.code, 0, mdJson.stderr);
  const outJson = JSON.parse(mdJson.stdout) as HandoffExport;
  assert.deepEqual(outJson.record, base.record);
  assert.equal(outJson.checksum, handoffExportChecksum(plain(outJson)));
  assert.deepEqual(parseHandoffExport(await readFile(mdJsonFile, 'utf8')), outJson, 'the .md written and the --json printed are the same export');

  // Import the Markdown into another repository: nothing lands in the working tree, the store has it.
  const statusBefore = git(mdRepo, 'status', '--porcelain');
  const impMd = await baton(['import', mdFile, '--repo', mdRepo], mdRepo);
  assert.equal(impMd.code, 0, impMd.stderr);
  assert.match(impMd.stdout, new RegExp(`Imported handoff handoff/for-carol v2 \\(${H_NEW}, from alice/claude-code@a1; 0 secret\\(s\\) masked\\):`));
  assert.match(impMd.stdout, /baton resume handoff\/for-carol/);
  assert.equal(git(mdRepo, 'status', '--porcelain'), statusBefore);
  assert.deepEqual((await listLocal(mdRepo)).map((h) => h.id), [H_NEW]);
  assert.equal(await readFile(path.join(await localDir(mdRepo), `${H_NEW}.md`), 'utf8'), base.content);
  assert.deepEqual(JSON.parse(await readFile(path.join(await localDir(mdRepo), `${H_NEW}.json`), 'utf8')), base.record);
  const listed = await baton(['resume', '--list', '--repo', mdRepo], mdRepo);
  assert.equal(listed.code, 0, listed.stderr);
  assert.ok(listed.stdout.includes(`handoff/for-carol v2 id=${H_NEW}`), listed.stdout);

  // Importing the same document again says Already imported; the HTML imports the same way.
  const again = await baton(['import', mdFile, '--repo', mdRepo], mdRepo);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, new RegExp(`Already imported handoff handoff/for-carol v2 \\(${H_NEW}`));

  const impHtml = await baton(['import', htmlFile, '--repo', htmlRepo], htmlRepo);
  assert.equal(impHtml.code, 0, impHtml.stderr);
  assert.match(impHtml.stdout, new RegExp(`Imported handoff handoff/for-carol v2 \\(${H_NEW}, from alice/claude-code@a1; 0 secret\\(s\\) masked\\):`));
  assert.deepEqual((await listLocal(htmlRepo)).map((h) => h.id), [H_NEW]);
  assert.equal(await readFile(path.join(await localDir(htmlRepo), `${H_NEW}.md`), 'utf8'), base.content);

  // Exported again from the repository that imported the Markdown: the same handoff and content.
  const reexport = await baton(['export-handoff', H_NEW, '--repo', htmlRepo, '--md', path.join(dir, 'sent', 'again.md')], htmlRepo);
  assert.equal(reexport.code, 0, reexport.stderr);
  const againExp = parseHandoffExport(await readFile(path.join(dir, 'sent', 'again.md'), 'utf8'));
  assert.deepEqual(againExp.record, base.record);
  assert.equal(againExp.content, base.content);

  // A readable document whose embedded export was changed is refused and nothing is imported.
  const tamperedFile = path.join(dir, 'sent', 'tampered.html');
  const goodPayload = extractHandoffExportPayload(htmlText)!;
  const editedPayload = goodPayload.replace('Second version of carol.', 'Second version of eve.');
  assert.notEqual(editedPayload, goodPayload);
  await writeFile(tamperedFile, htmlText.replace(goodPayload, editedPayload));
  const bad = await baton(['import', tamperedFile, '--repo', emptyRepo], emptyRepo);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /baton: Handoff export checksum does not match/);
  assert.deepEqual(await listLocal(emptyRepo), []);

  // A Markdown export cut off before its end marker is refused as incomplete.
  const cutFile = path.join(dir, 'sent', 'cut.md');
  await writeFile(cutFile, mdText.slice(0, mdText.indexOf(HANDOFF_DOC_END)));
  const cut = await baton(['import', cutFile, '--repo', emptyRepo], emptyRepo);
  assert.equal(cut.code, 1);
  assert.match(cut.stderr, /baton: Not a handoff export: the embedded handoff export block is not complete/);
  assert.deepEqual(await listLocal(emptyRepo), []);

  // A plain Markdown note (no embedded export) is not a handoff export.
  const noteFile = path.join(dir, 'sent', 'note.md');
  await writeFile(noteFile, '# Handoff\n\nNotes for the next person.\n');
  const note = await baton(['import', noteFile, '--repo', emptyRepo], emptyRepo);
  assert.equal(note.code, 1);
  assert.equal(note.stdout, '');
});

test('CLI: --md and --html of a handoff with a secret carry no leaks, and the masks travel back on import', async () => {
  const mdFile = path.join(dir, 'sent', 'secret.md');
  const mdRun = await baton(['export-handoff', '--md', mdFile], maskRepo);
  assert.equal(mdRun.code, 0, mdRun.stderr);
  noLeaks(mdRun.stdout);
  assert.ok(!mdRun.stdout.includes('/Users/me'), mdRun.stdout);
  assert.match(mdRun.stdout, /^  content: \d+ B of markdown; (\d+) secret\(s\) masked \(secrets as \*\*\*, home folders as ~,/m);
  const mdText = await readFile(mdFile, 'utf8');
  noLeaks(mdText);
  assert.ok(!mdText.includes('/Users/me'));
  assert.ok(mdText.includes('handoff/for-bob gh_***'));

  const htmlFile = path.join(dir, 'sent', 'secret.html');
  const htmlRun = await baton(['export-handoff', '--md', '']); // dry check of the empty value error
  assert.equal(htmlRun.code, 1);
  assert.match(htmlRun.stderr, /^baton: --md must name a file: baton export-handoff \[name\] --md FILE\.$/m);
  const htmlOk = await baton(['export-handoff', '--html', htmlFile], maskRepo);
  assert.equal(htmlOk.code, 0, htmlOk.stderr);
  noLeaks(htmlOk.stdout);
  const htmlText = await readFile(htmlFile, 'utf8');
  noLeaks(htmlText);
  assert.ok(!htmlText.includes('/Users/me'), 'home folders masked in the HTML');
  assert.ok(htmlText.includes('gh_***'));
  assert.ok(htmlText.includes('~/laptop'));
  assert.ok(htmlText.includes('~/app/config.json'));
  // The stored handoff was not changed by rendering it.
  assert.ok((await readFile(path.join(await localDir(maskRepo), `${H_SECRET}.md`), 'utf8')).includes(SECRET));

  // Import of the masked document: the stored record carries the masks, and the export's count.
  const imp = await baton(['import', mdFile, '--repo', secretRepo], secretRepo);
  assert.equal(imp.code, 0, imp.stderr);
  noLeaks(imp.stdout);
  const [stored] = await listLocal(secretRepo);
  assert.equal(stored!.name, 'handoff/for-bob gh_***');
  assert.equal(stored!.message, 'token gh_*** at ~/notes.txt');
  assert.equal(stored!.from.machine, '~/laptop');
});

test('CLI: export-handoff takes one of --out, --md or --html, and only its own options', async () => {
  const both = await baton(['export-handoff', '--md', path.join(dir, 'x.md'), '--html', path.join(dir, 'x.html')]);
  assert.equal(both.code, 1);
  assert.equal(both.stdout, '');
  assert.equal(both.stderr.trimEnd(), 'baton: Give one of --out FILE, --md FILE or --html FILE, not more than one.');
  const outAndMd = await baton(['export-handoff', '--out', path.join(dir, 'x.json'), '--md', path.join(dir, 'x.md')]);
  assert.equal(outAndMd.code, 1);
  assert.equal(outAndMd.stderr.trimEnd(), 'baton: Give one of --out FILE, --md FILE or --html FILE, not more than one.');

  const emptyHtml = await baton(['export-handoff', '--html', '']);
  assert.equal(emptyHtml.code, 1);
  assert.equal(emptyHtml.stderr.trimEnd(), 'baton: --html must name a file: baton export-handoff [name] --html FILE.');
  const emptyOut = await baton(['export-handoff', '--out', '']);
  assert.equal(emptyOut.code, 1);
  assert.equal(emptyOut.stderr.trimEnd(), 'baton: --out must name a file: baton export-handoff [name] --out FILE.');

  // Another command's option is refused instead of ignored.
  const tag = await baton(['export-handoff', '--tag', 'plan']);
  assert.equal(tag.code, 1);
  assert.equal(tag.stderr.trimEnd(), "baton: Option '-t, --tag' does not go with `baton export-handoff`. Run `baton --help` for usage.");
  const force = await baton(['export-handoff', '--force']);
  assert.equal(force.code, 1);
  assert.equal(force.stderr.trimEnd(), "baton: Option '-f, --force' does not go with `baton export-handoff`. Run `baton --help` for usage.");

  // The store errors are the same with --md and --html.
  const empty = await baton(['export-handoff', '--md', path.join(dir, 'x.md'), '--repo', emptyRepo]);
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /No handoff in this repository's store yet/);
  const unknown = await baton(['export-handoff', 'handoff/nope', '--html', path.join(dir, 'x.html')]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^baton: No handoff "handoff\/nope" in this repository's store\. It has: /);
  const badVersion = await baton(['export-handoff', H_OLD, '--version', '0', '--md', path.join(dir, 'x.md')]);
  assert.equal(badVersion.code, 1);
  assert.equal(badVersion.stderr.trimEnd(), 'baton: --version must be a positive whole number.');
});

test('CLI: --help lists --md and --html for export-handoff and says import reads readable documents back', async () => {
  const help = await baton(['--help'], repo);
  assert.equal(help.code, 0, help.stderr);
  const exportBlock = help.stdout.slice(help.stdout.indexOf("  export-handoff [name]  "), help.stdout.indexOf('Portable session bundles:'));
  assert.ok(exportBlock.includes('--md FILE or'), exportBlock);
  assert.ok(exportBlock.includes('--html FILE writes it as a readable document instead (Markdown, or one'));
  assert.ok(exportBlock.includes('self-contained print-friendly HTML page: no scripts, no external requests,'));
  assert.ok(exportBlock.includes('reads the .md or .html back the same way as the JSON.'));
  assert.ok(exportBlock.includes('[--out FILE] [--md FILE] [--html FILE] [--version N] [--repo DIR] [--json]'));
  assert.ok(exportBlock.includes('[--json: { format, version, created_at, masked, truncated, record, content, checksum }]'));
  assert.ok(help.stdout.includes('A Markdown or HTML handoff document'), 'import help mentions readable documents');
  assert.ok(help.stdout.includes('`baton export-handoff --md` / `--html`'));
});

test('import reads a readable document through the size check: an export at its 2 MB limit in a 6 MB document, over the document cap refused', async () => {
  // A handoff whose masked content holds a character the embedded JSON escapes as six bytes
  // (`<`, `>`, `&`, `-`): its JSON export is under the 2 MB limit, the document around it is
  // well over it, and the embedded block is over 2 MB as written. That used to be refused at
  // readHandoffExportFile (whose limit is on the block as written) while `baton import` accepted
  // it; the check now measures the block as the JSON it stands for, and the CLI takes the same path.
  const atLimit = makeHandoffExport(handoff(H1), '<'.repeat(HANDOFF_EXPORT_LIMITS.content - 100), { now: NOW });
  const jsonBytes = Buffer.byteLength(serializeHandoffExport(atLimit), 'utf8');
  assert.ok(jsonBytes < HANDOFF_EXPORT_LIMITS.bytes, `the JSON export is ${jsonBytes} bytes`);
  const md = renderHandoffMarkdown(atLimit);
  const html = renderHandoffHtml(atLimit);
  const blockBytes = Buffer.byteLength(extractHandoffExportPayload(md)!, 'utf8');
  assert.ok(blockBytes > HANDOFF_EXPORT_LIMITS.bytes, `the embedded block as written is ${blockBytes} bytes`);
  assert.deepEqual(parseHandoffExport(md), atLimit);
  assert.deepEqual(parseHandoffExport(html), atLimit);
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-export-readable-size-')));
  try {
    const mdFile = path.join(scratch, 'at-limit.md');
    await writeFile(mdFile, md);
    assert.deepEqual(await readHandoffExportFile(mdFile), atLimit, 'a legal export in a big document reads');
    // The export payload itself is still held to 2 MB: one over, it is refused before parsing.
    const hugePayload = JSON.stringify({ ...plain(atLimit), content: 'x'.repeat(HANDOFF_EXPORT_LIMITS.bytes + 10) });
    const overFile = path.join(scratch, 'over.md');
    await writeFile(overFile, md.replace(extractHandoffExportPayload(md)!, hugePayload));
    await assert.rejects(readHandoffExportFile(overFile), /The handoff export is too large/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('CLI: baton import reads a readable document through the same size check, and refuses one over 16 MB with the limit named', async () => {
  const tooBig = path.join(dir, 'too-big.md');
  const bigJson = path.join(dir, 'too-big.json');
  const doc = path.join(dir, 'big-doc.md');
  const made = await baton(['export-handoff', H_NEW, '--md', doc]);
  assert.equal(made.code, 0, made.stderr);
  const bigDoc = await readFile(doc, 'utf8');
  // 16 MB + 1 byte of document: refused before it is parsed (the limit and the size are named).
  await writeFile(tooBig, bigDoc + 'x'.repeat(Math.max(0, HANDOFF_EXPORT_LIMITS.readableBytes)));
  const refused = await baton(['import', tooBig, '--repo', mdRepo]);
  assert.equal(refused.code, 1, refused.stdout);
  assert.match(refused.stderr, /^baton: The handoff export is too large \(\d+ bytes; the limit is 2097152 bytes, or 16777216 bytes for a readable document\): /);
  // A plain JSON export over 2 MB is refused with the same words as everywhere else.
  const payload = extractHandoffExportPayload(bigDoc)!;
  await writeFile(bigJson, payload.replace(/"masked": 0/, `"masked": 0, "padding": "${'p'.repeat(HANDOFF_EXPORT_LIMITS.bytes)}"`));
  const refusedJson = await baton(['import', bigJson, '--repo', mdRepo]);
  assert.equal(refusedJson.code, 1, refusedJson.stdout);
  assert.match(refusedJson.stderr, /^baton: (The handoff export is too large \(\d+ bytes; the limit is 2097152 bytes\): |Not a handoff export: )/);
});

test('markdownToHtml link scan stays linear on "[a](" runs with no closing parenthesis', () => {
  // Each "[a](" was tried as a link by rescanning the rest of the text for ")" (quadratic: ~2.6 s
  // at this size). The scan now starts from where the last search ended, or stops after one miss
  // that found no ")" anywhere after it.
  const src = '[a]('.repeat(250_000);
  // CPU time, not wall time: a loaded machine stretches wall time of the same linear work.
  const before = process.cpuUsage();
  const out = markdownToHtml(src);
  const used = process.cpuUsage(before);
  const ms = (used.user + used.system) / 1000;
  assert.equal(out, `<p>${src}</p>`);
  assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms of CPU on ${src.length} characters`);
  // The same pattern with a real link after it still renders.
  assert.equal(markdownToHtml('[a]( [a](https://x.example) [a](y'), '<p>[a]( <a href="https://x.example" rel="noopener noreferrer">a</a> [a](y</p>');
});
