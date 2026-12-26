/**
 * Rendering helpers. Artifact content comes from other people and agents, so
 * everything here builds DOM nodes with text content only: no innerHTML, and
 * links are limited to http(s) and mailto.
 */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

export function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function timeAgo(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function safeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Positions of "](" in the text, so a "[" never has to rescan the rest of the string. */
function linkPositions(text: string): number[] {
  const out: number[] = [];
  for (let k = text.indexOf(']('); k >= 0; k = text.indexOf('](', k + 1)) out.push(k);
  return out;
}

const MAX_INLINE_DEPTH = 8;
const MAX_LINK_LABEL = 400;
const MAX_LINK_TARGET = 2000;
/** Characters of markdown rendered at once; the rest is a note, not a frozen tab. */
const MAX_RENDER_CHARS = 200000;

/** Inline markdown: code, bold, italic and links. Anything else stays plain text. */
function inline(parent: Node, text: string, depth = 0): void {
  // Hostile input (thousands of unclosed markers) must not recurse or rescan without bound.
  if (depth > MAX_INLINE_DEPTH) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  const links = text.includes('](') ? linkPositions(text) : [];
  let li = 0;
  let buf = '';
  let i = 0;
  const flush = (): void => {
    if (buf) parent.appendChild(document.createTextNode(buf));
    buf = '';
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i) {
        flush();
        parent.appendChild(el('code', {}, text.slice(i + 1, end)));
        i = end + 1;
        continue;
      }
    }
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        const node = el('strong');
        inline(node, text.slice(i + 2, end), depth + 1);
        parent.appendChild(node);
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' && text[i + 1] !== ' ' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1) {
        flush();
        const node = el('em');
        inline(node, text.slice(i + 1, end), depth + 1);
        parent.appendChild(node);
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      while (li < links.length && links[li]! <= i) li++;
      const mid = links[li] ?? -1;
      if (mid > i && mid - i <= MAX_LINK_LABEL) {
        const end = text.indexOf(')', mid + 2);
        const href = end > mid && end - mid <= MAX_LINK_TARGET ? safeUrl(text.slice(mid + 2, end).trim()) : null;
        if (href) {
          flush();
          const node = el('a', { href, target: '_blank', rel: 'noopener noreferrer nofollow' });
          inline(node, text.slice(i + 1, mid), depth + 1);
          parent.appendChild(node);
          i = end + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
}

const HEADING = /^(#{1,6}) +(.*)$/;
const BULLET = /^ *[-*+] +(.*)$/;
const NUMBER = /^ *[0-9]+[.)] +(.*)$/;
const RULE = /^ *(-{3,}|[*]{3,}|_{3,}) *$/;
const TABLE_SEP = /^ *[|]?[ :-]*-[ :|-]*$/;

function cells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((c) => c.trim());
}

function blockStart(line: string): boolean {
  return line.startsWith('```') || line.startsWith('>') || HEADING.test(line) || RULE.test(line) || BULLET.test(line) || NUMBER.test(line);
}

/**
 * A small, safe markdown subset: headings, lists, quotes, rules, fenced code, tables, paragraphs.
 * `depth` is how many heading levels sit above the content: a `#` heading renders as
 * `h{depth + 1}`, so it nests under the page's own headings.
 */
export function renderMarkdown(src: string, depth = 1): HTMLElement {
  const out = el('div', { class: 'md' });
  // Rendering is bounded: a huge artifact shows its beginning rather than freezing the page.
  const clipped = src.length > MAX_RENDER_CHARS;
  const lines = (clipped ? src.slice(0, MAX_RENDER_CHARS) : src).split('\r').join('').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }
    if (line.startsWith('```')) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++]);
      i++;
      out.append(el('pre', {}, el('code', {}, code.join('\n'))));
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      // The tag carries the outline (under the share page's h1 title, or the gallery's h2
      // title); `data-md` carries the look, so both pages style `#` alike.
      const node = el(`h${Math.min(h[1].length + depth, 6)}` as 'h2', { 'data-md': String(Math.min(h[1].length, 3)) });
      inline(node, h[2]);
      out.append(node);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.append(el('hr'));
      i++;
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) quote.push(lines[i++].slice(1).trim());
      const node = el('blockquote');
      inline(node, quote.join(' '));
      out.append(node);
      continue;
    }
    if (BULLET.test(line) || NUMBER.test(line)) {
      const bullets = BULLET.test(line);
      const re = bullets ? BULLET : NUMBER;
      const list = el(bullets ? 'ul' : 'ol');
      while (i < lines.length) {
        const m = re.exec(lines[i]);
        if (!m) break;
        const item = el('li');
        inline(item, m[1]);
        list.append(item);
        i++;
      }
      out.append(list);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && TABLE_SEP.test(lines[i + 1])) {
      const table = el('table');
      const head = el('tr');
      for (const c of cells(line)) {
        const th = el('th');
        inline(th, c);
        head.append(th);
      }
      table.append(head);
      i += 2;
      while (i < lines.length && lines[i].includes('|')) {
        const tr = el('tr');
        for (const c of cells(lines[i])) {
          const td = el('td');
          inline(td, c);
          tr.append(td);
        }
        table.append(tr);
        i++;
      }
      out.append(el('div', { class: 'scroll' }, table));
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !(para.length > 0 && blockStart(lines[i]))) {
      para.push(lines[i++].trim());
    }
    const p = el('p');
    inline(p, para.join(' '));
    out.append(p);
  }
  if (clipped) {
    out.append(el('div', { class: 'hint' }, `Showing the first ${MAX_RENDER_CHARS} characters. Download the artifact for the rest.`));
  }
  return out;
}

export function renderDiff(src: string): HTMLElement {
  const pre = el('pre', { class: 'diff' });
  // Bounded like markdown: a huge diff shows its beginning rather than freezing the page.
  const byChars = src.length > MAX_RENDER_CHARS ? src.slice(0, MAX_RENDER_CHARS) : src;
  const all = byChars.split('\n');
  const clipped = byChars.length < src.length || all.length > MAX_DIFF_LINES;
  const lines = all.length > MAX_DIFF_LINES ? all.slice(0, MAX_DIFF_LINES) : all;
  for (const line of lines) {
    let cls = 'ln';
    if (line.startsWith('@@')) cls = 'ln hunk';
    else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) cls = 'ln file';
    else if (line.startsWith('+')) cls = 'ln add';
    else if (line.startsWith('-')) cls = 'ln del';
    pre.append(el('span', { class: cls }, line || ' '));
  }
  if (clipped) {
    const limit = byChars.length < src.length ? `the first ${MAX_RENDER_CHARS} characters` : `the first ${MAX_DIFF_LINES} lines`;
    pre.append(el('span', { class: 'ln' }, `… Showing ${limit}. Download the artifact for the rest.`));
  }
  return pre;
}

function parseCsv(src: string, sep: string, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= maxRows) return rows;
    } else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const CSV_ROWS = 300;

/** Above this many line pairs the diff degrades to "all removed, then all added". */
const DIFF_CELL_LIMIT = 250000;
/** Lines a rendered diff draws at most; each line is its own element. */
const MAX_DIFF_LINES = 20000;

/**
 * Line diff of two text versions: common lines unchanged, removals and additions
 * marked. Bounded so comparing two huge artifacts stays fast.
 */
export function renderLineDiff(oldText: string, newText: string): HTMLElement {
  const a = oldText.split('\n');
  const b = newText.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const removed = a.slice(start, endA);
  const added = b.slice(start, endB);

  // Trim the identical prefix and suffix, then diff only the changed middle.
  const ops: [string, string][] = [];
  for (const line of a.slice(0, start)) ops.push([' ', line]);
  if (removed.length * added.length <= DIFF_CELL_LIMIT) {
    const n = removed.length;
    const m = added.length;
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = removed[i] === added[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (removed[i] === added[j]) {
        ops.push([' ', removed[i]!]);
        i++;
        j++;
      } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) {
        ops.push(['-', removed[i]!]);
        i++;
      } else {
        ops.push(['+', added[j]!]);
        j++;
      }
    }
    while (i < n) ops.push(['-', removed[i++]!]);
    while (j < m) ops.push(['+', added[j++]!]);
  } else {
    for (const line of removed) ops.push(['-', line]);
    for (const line of added) ops.push(['+', line]);
  }
  for (let k = endA; k < a.length; k++) ops.push([' ', a[k]!]);

  const pre = el('pre', { class: 'diff' });
  let changed = 0;
  const shown = ops.length > MAX_DIFF_LINES ? ops.slice(0, MAX_DIFF_LINES) : ops;
  for (const [sign, line] of shown) {
    if (sign === ' ') {
      pre.append(el('span', { class: 'ln' }, ` ${line}`));
    } else {
      if (sign === '+') changed++;
      pre.append(el('span', { class: sign === '+' ? 'ln add' : 'ln del' }, `${sign}${line}`));
    }
  }
  if (changed === 0 && removed.length === 0) pre.append(el('span', { class: 'ln' }, 'No textual changes.'));
  if (shown.length < ops.length) {
    pre.append(el('span', { class: 'ln' }, `… Showing the first ${MAX_DIFF_LINES} lines. Download the artifacts for the rest.`));
  }
  return pre;
}

export function renderCsv(src: string, sep: string): HTMLElement {
  const rows = parseCsv(src, sep, CSV_ROWS + 1);
  const table = el('table');
  rows.slice(0, CSV_ROWS).forEach((row, r) => {
    const tr = el('tr');
    for (const c of row) tr.append(el(r === 0 ? 'th' : 'td', {}, c));
    table.append(tr);
  });
  const wrap = el('div', { class: 'scroll' }, table);
  if (rows.length > CSV_ROWS) wrap.append(el('div', { class: 'hint' }, `Showing the first ${CSV_ROWS} rows.`));
  return wrap;
}

/**
 * Render text content by artifact kind. HTML and SVG are shown as source, never executed.
 * `depth`: heading levels above the content (see {@link renderMarkdown}).
 */
export function renderBody(kind: string, name: string, content: string, depth = 1): HTMLElement {
  if (kind === 'markdown') return renderMarkdown(content, depth);
  if (kind === 'diff') return renderDiff(content);
  if (kind === 'csv') return renderCsv(content, name.toLowerCase().endsWith('.tsv') ? '\t' : ',');
  if (kind === 'json') {
    try {
      return el('pre', {}, JSON.stringify(JSON.parse(content), null, 2));
    } catch {
      // Not valid JSON: show it as written.
    }
  }
  return el('pre', {}, content);
}

/**
 * Rendered view of an HTML or SVG artifact. It runs in an iframe with an empty
 * sandbox attribute: no scripts, no forms, no navigation, no same-origin access,
 * and no way to reach the hub or the chat. SVG is shown through an <img>, where
 * scripts cannot run either. Only meaningful for artifacts the viewer opted into.
 */
export function renderPreview(kind: string, content: string): HTMLElement {
  const frame = el('iframe', { class: 'preview', sandbox: '', referrerpolicy: 'no-referrer', title: 'Sandboxed preview' });
  if (kind === 'svg') {
    const img = encodeURIComponent(content).replace(/'/g, '%27');
    frame.setAttribute(
      'srcdoc',
      `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;display:grid;place-items:center;background:#fff}img{max-width:100%;max-height:100%}</style><img alt="" src="data:image/svg+xml;charset=utf-8,${img}">`,
    );
  } else {
    frame.setAttribute('srcdoc', content);
  }
  return frame;
}

/** Kinds that can be rendered rather than shown as source. */
export function canPreview(kind: string): boolean {
  return kind === 'html' || kind === 'svg';
}
