import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * The renderer's safety and long-text edges, without a browser: a tiny fake DOM
 * (as in render-budget.test.ts) plus the pure helpers.
 */

class FakeNode {
  readonly children: FakeNode[] = [];
  readonly attrs: Record<string, string> = {};
  className = '';
  constructor(
    readonly tag: string,
    readonly text = '',
  ) {}
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) this.children.push(typeof n === 'string' ? new FakeNode('#text', n) : n);
  }
  appendChild(node: FakeNode): FakeNode {
    this.children.push(node);
    return node;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  get textContent(): string {
    return this.tag === '#text' ? this.text : this.children.map((c) => c.textContent).join('');
  }
  count(tag: string): number {
    return (this.tag === tag ? 1 : 0) + this.children.reduce((sum, c) => sum + c.count(tag), 0);
  }
  find(tag: string): FakeNode[] {
    const out: FakeNode[] = this.tag === tag ? [this] : [];
    for (const c of this.children) out.push(...c.find(tag));
    return out;
  }
}

(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string) => new FakeNode(tag),
  createTextNode: (text: string) => new FakeNode('#text', text),
};
const { canPreview, humanSize, renderBody, renderCsv, renderDiff, renderLineDiff, renderMarkdown, renderPreview, timeAgo } = await import(
  '../src/render'
);

test('humanSize and timeAgo boundaries', () => {
  assert.equal(humanSize(0), '0 B');
  assert.equal(humanSize(1023), '1023 B');
  assert.equal(humanSize(1024), '1.0 KB');
  assert.equal(humanSize(1024 * 1024), '1.0 MB');
  assert.equal(humanSize(5 * 1024 * 1024), '5.0 MB');

  const now = Date.parse('2026-12-26T12:00:00Z');
  const ago = (s: number): string => new Date(now - s * 1000).toISOString();
  assert.equal(timeAgo(ago(0), now), 'just now');
  assert.equal(timeAgo(ago(44), now), 'just now');
  assert.equal(timeAgo(ago(-300), now), 'just now', 'a clock ahead of ours never reads negative');
  assert.equal(timeAgo(ago(45), now), '1m ago');
  assert.equal(timeAgo(ago(3599), now), '60m ago');
  assert.equal(timeAgo(ago(3600), now), '1h ago');
  assert.equal(timeAgo(ago(86400), now), '1d ago');
  assert.equal(timeAgo(ago(86400 * 29), now), '29d ago');
  assert.ok(!timeAgo(ago(86400 * 30), now).endsWith('ago'), 'older than a month is a date');
});

test('markdown: headings nest by depth, lists, quotes, rules, tables, fenced code and inline marks render', () => {
  const md = renderMarkdown(
    [
      '# Title',
      '',
      'Para with **bold**, *em*, `code` and [link](https://example.com/x) and [mail](mailto:a@b.example).',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '> quote',
      '',
      '---',
      '',
      '| a | b |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```',
      'const x = 1;',
      '```',
    ].join('\n'),
  ) as unknown as FakeNode;
  assert.equal(md.className, 'md');
  assert.equal(md.find('h2').length, 1, 'a # heading under the page title is an h2');
  assert.equal(md.find('h2')[0]!.attrs['data-md'], '1');
  assert.equal(md.find('h3').length, 0);
  assert.equal(md.find('strong')[0]!.textContent, 'bold');
  assert.equal(md.find('em')[0]!.textContent, 'em');
  assert.equal(md.find('code').length, 2, 'inline code and the fenced block');
  assert.deepEqual(
    md.find('a').map((a) => a.attrs.href),
    ['https://example.com/x', 'mailto:a@b.example'],
  );
  assert.equal(md.find('ul')[0]!.find('li').length, 2);
  assert.equal(md.find('ol')[0]!.find('li').length, 2);
  assert.equal(md.find('blockquote')[0]!.textContent, 'quote');
  assert.equal(md.find('hr').length, 1);
  assert.equal(md.find('table')[0]!.find('th').length, 2);
  assert.equal(md.find('table')[0]!.find('td').length, 2);
  assert.equal(md.find('pre')[0]!.textContent, 'const x = 1;');

  // Depth shifts headings under a deeper page title, and h1..h6 is the ceiling.
  const deep = renderMarkdown('# one\n\n###### six\n\n####### seven', 2) as unknown as FakeNode;
  assert.equal(deep.find('h3').length, 1, '# with depth 2 is an h3');
  assert.equal(deep.find('h6').length, 1, '###### never goes past h6');
  assert.equal(deep.find('p')[0]!.textContent, '####### seven', 'seven hashes is not a heading');
});

test('markdown links: only http(s) and mailto become links; labels and targets are capped', () => {
  const md = renderMarkdown(
    '[a](javascript:alert(1)) [b](data:text/html,x) [c](//evil.example) [d](https://ok.example) [e](mailto:x@y.example)',
  ) as unknown as FakeNode;
  assert.deepEqual(
    md.find('a').map((a) => a.attrs.href),
    ['https://ok.example/', 'mailto:x@y.example'],
  );
  for (const a of md.find('a')) {
    assert.equal(a.attrs.target, '_blank');
    assert.equal(a.attrs.rel, 'noopener noreferrer nofollow');
  }
  assert.ok(md.textContent.includes('javascript:alert(1)'), 'a rejected link stays text');

  const longLabel = `[${'L'.repeat(401)}](https://example.com/)`;
  assert.equal((renderMarkdown(longLabel) as unknown as FakeNode).find('a').length, 0, 'a label over 400 characters is not a link');
  const longTarget = `[x](https://example.com/${'t'.repeat(2100)})`;
  assert.equal((renderMarkdown(longTarget) as unknown as FakeNode).find('a').length, 0, 'a target over 2000 characters is not a link');
});

test('markdown clips at 200,000 characters and says so; exactly 200,000 is whole', () => {
  const clipped = renderMarkdown(`${'a'.repeat(200000)}TAIL-MARKER`) as unknown as FakeNode;
  assert.ok(clipped.textContent.includes('Showing the first 200000 characters. Download the artifact for the rest.'));
  assert.ok(!clipped.textContent.includes('TAIL-MARKER'), 'nothing past the cut is drawn');
  const whole = renderMarkdown('a'.repeat(200000)) as unknown as FakeNode;
  assert.ok(!whole.textContent.includes('Showing the first'));
  assert.equal(whole.find('p')[0]!.textContent.length, 200000);
});

test('diff: line classes, the no-change note, the char and line caps, and the large-pair fallback', () => {
  const d = renderDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same\n') as unknown as FakeNode;
  assert.deepEqual(
    d.find('span').map((s) => [s.className, s.textContent]),
    [
      ['ln file', 'diff --git a/x b/x'],
      ['ln file', '--- a/x'],
      ['ln file', '+++ b/x'],
      ['ln hunk', '@@ -1 +1 @@'],
      ['ln del', '-old'],
      ['ln add', '+new'],
      ['ln', ' same'],
      ['ln', ' '],
    ],
  );

  const manyLines = renderDiff(Array.from({ length: 20001 }, (_, i) => `+l${i}`).join('\n')) as unknown as FakeNode;
  assert.equal(manyLines.find('span').length, 20001, '20,000 lines plus one note');
  assert.ok(manyLines.find('span').at(-1)!.textContent.includes('Showing the first 20000 lines. Download the artifact for the rest.'));

  const longLine = renderDiff(`+${'x'.repeat(200005)}`) as unknown as FakeNode;
  assert.equal(longLine.find('span').length, 2);
  assert.ok(longLine.find('span').at(-1)!.textContent.includes('Showing the first 200000 characters. Download the artifact for the rest.'));

  // Two big changed blocks (501 x 501 = 251,001 pairs, over the DP cell limit):
  // degrades to all removed, then all added.
  const oldText = Array.from({ length: 501 }, (_, i) => `o${i}`).join('\n');
  const newText = Array.from({ length: 501 }, (_, i) => `n${i}`).join('\n');
  const fallback = renderLineDiff(oldText, newText) as unknown as FakeNode;
  const spans = fallback.find('span');
  assert.equal(spans.filter((s) => s.className === 'ln del').length, 501);
  assert.equal(spans.filter((s) => s.className === 'ln add').length, 501);
  assert.deepEqual(spans.slice(0, 2).map((s) => s.textContent), ['-o0', '-o1']);

  // A line diff over 20,000 lines is capped and says so.
  const huge = renderLineDiff(Array.from({ length: 100 }, (_, i) => `o${i}`).join('\n'), Array.from({ length: 25000 }, (_, i) => `n${i}`).join('\n')) as unknown as FakeNode;
  assert.equal(huge.find('span').length, 20001);
  assert.ok(huge.find('span').at(-1)!.textContent.includes('Showing the first 20000 lines. Download the artifacts for the rest.'));
});

test('line diff: common lines, removals and additions; identical text says so', () => {
  const changed = renderLineDiff('one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n') as unknown as FakeNode;
  const lines = changed.find('span').map((s) => [s.className, s.textContent]);
  assert.deepEqual(lines, [
    ['ln', ' one'],
    ['ln del', '-two'],
    ['ln add', '+TWO'],
    ['ln', ' three'],
    ['ln add', '+four'],
    ['ln', ' '],
  ]);
  const same = renderLineDiff('a\nb', 'a\nb') as unknown as FakeNode;
  assert.ok(same.textContent.includes('No textual changes.'));
  assert.equal(same.find('span').filter((s) => s.className !== 'ln').length, 0);
});

test('csv: quoted cells, escaped quotes, embedded newlines, TSV and the 300-row cap', () => {
  const t = renderCsv('name,note\n"a,b","say ""hi"""\n"multi\nline",x\n', ',') as unknown as FakeNode;
  const rows = t.find('tr');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1]!.find('td').map((c) => c.textContent), ['a,b', 'say "hi"']);
  assert.deepEqual(rows[2]!.find('td').map((c) => c.textContent), ['multi\nline', 'x']);
  assert.equal(t.find('table').length, 1);

  const tsv = renderCsv('a\tb\n1\t2\n', '\t') as unknown as FakeNode;
  assert.deepEqual(tsv.find('tr')[1]!.find('td').map((c) => c.textContent), ['1', '2']);

  const capped = renderCsv(Array.from({ length: 305 }, (_, i) => `r${i},v`).join('\n'), ',') as unknown as FakeNode;
  assert.equal(capped.find('tr').length, 300);
  assert.ok(capped.textContent.includes('Showing the first 300 rows.'));

  const empty = renderCsv('', ',') as unknown as FakeNode;
  assert.equal(empty.find('tr').length, 0);
});

test('renderBody picks the renderer by kind; invalid JSON stays as written', () => {
  const json = renderBody('json', 'x.json', '{"b":1,"a":2}') as unknown as FakeNode;
  assert.equal(json.find('pre')[0]!.textContent, '{\n  "b": 1,\n  "a": 2\n}');
  const bad = renderBody('json', 'x.json', '{not json') as unknown as FakeNode;
  assert.equal(bad.find('pre')[0]!.textContent, '{not json');
  const text = renderBody('text', 'x.txt', '<b>plain</b>') as unknown as FakeNode;
  assert.equal(text.find('b').length, 0, 'text is never parsed as HTML');
  assert.equal(text.find('pre')[0]!.textContent, '<b>plain</b>');
  assert.equal((renderBody('markdown', 'x.md', '# Hi') as unknown as FakeNode).find('h2').length, 1);
});

test('preview: HTML and SVG only, in an empty sandbox; SVG goes through an encoded data URL', () => {
  assert.equal(canPreview('html'), true);
  assert.equal(canPreview('svg'), true);
  assert.equal(canPreview('markdown'), false);
  assert.equal(canPreview('pdf'), false);

  const html = renderPreview('html', '<script>alert(1)</script>') as unknown as FakeNode;
  assert.equal(html.tag, 'iframe');
  assert.equal(html.attrs.sandbox, '');
  assert.equal(html.attrs.referrerpolicy, 'no-referrer');
  assert.equal(html.attrs.title, 'Sandboxed preview');
  assert.equal(html.attrs.srcdoc, '<script>alert(1)</script>');

  const svg = renderPreview('svg', `<svg onload="x"><text>a'b"c</text></svg>`) as unknown as FakeNode;
  assert.equal(svg.attrs.sandbox, '');
  assert.ok(svg.attrs.srcdoc!.includes('data:image/svg+xml;charset=utf-8,'));
  assert.ok(!svg.attrs.srcdoc!.includes('<svg'), 'the SVG is encoded, not inlined as markup');
  assert.ok(!svg.attrs.srcdoc!.includes(`a'b`), 'quotes are percent-encoded');
});
