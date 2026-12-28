import {
  HANDOFF_DOC_BEGIN,
  HANDOFF_DOC_END,
  HANDOFF_DOC_KIND,
  HANDOFF_DOC_MARKER,
  HANDOFF_EXPORT_FORMAT,
} from './export-handoff.js';
import type { HandoffExport } from './export-handoff.js';
import { escapeHtml, htmlPage } from './report.js';

/**
 * Readable handoff documents: `baton export-handoff --md FILE` and `--html FILE`.
 *
 * Both render the SAME export object (`makeHandoffExport`) — the one the JSON file carries and
 * `baton import` validates — so there is one source of truth: the title, the record's fields, the
 * masked content, the masked count and the checksum all come from `exp`. Nothing here masks: every
 * string was already masked with `maskSecrets` and capped when the export was made.
 *
 * The Markdown document is the handoff itself (its content verbatim under `## Handoff`) with a
 * header of metadata and how to import it. The HTML document is one self-contained, print-friendly
 * page (inline CSS, no scripts, no external requests, every string escaped) using the shared HTML
 * shell of `baton report --html`, with the handoff content rendered from Markdown.
 *
 * Either document ends with the export JSON itself, unchanged apart from `--` written as
 * `-\u002d` (valid JSON; it reads back as `--`), between two marker comment lines
 * (`HANDOFF_DOC_BEGIN`, `HANDOFF_DOC_END`), so `baton import` reads a `.md` or `.html` back the
 * same way as the `.json` (see `parseHandoffExport`).
 */

const plural = (n: number): string => `${n} secret(s) masked`;

function stateOf(exp: HandoffExport): string {
  return exp.record.picked_up ? 'picked up' : exp.record.sent ? 'sent' : 'waiting';
}

const when = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/** `user/agent@machine` as the rest of Baton writes an identity. */
const who = (w: { user: string; agent: string; machine: string }): string => `${w.user}/${w.agent}@${w.machine}`;

/** One line of markdown for a list item: no line breaks, no leading markup. */
function inline(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' ').replace(/^([#>*+-]|\d+[.)])\s/, '\\$1 ');
}

/** A code span that survives backticks in the text. */
function code(text: string): string {
  const one = text.replace(/\n+/g, ' ');
  let ticks = '`';
  while (one.includes(ticks)) ticks += '`';
  const pad = one.startsWith('`') || one.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${one}${pad}${ticks}`;
}

/** One metadata field, ready for both renderings: label, the Markdown value and the HTML value. */
interface Field {
  label: string;
  md: string;
  html: string;
}

function fieldsOf(exp: HandoffExport): Field[] {
  const h = exp.record;
  const esc = escapeHtml;
  const out: Field[] = [
    { label: 'State', md: stateOf(exp), html: esc(stateOf(exp)) },
    { label: 'From', md: code(who(h.from)), html: `<code>${esc(who(h.from))}</code>` },
  ];
  if (h.to !== undefined) out.push({ label: 'To', md: code(h.to), html: `<code>${esc(h.to)}</code>` });
  if (h.message !== undefined) out.push({ label: 'Message', md: inline(h.message), html: esc(h.message) });
  out.push({ label: 'Created', md: when(h.created_at), html: esc(when(h.created_at)) });
  if (h.picked_up) {
    const p = h.picked_up;
    out.push({
      label: 'Picked up',
      md: `by ${code(who(p.by))} at ${when(p.at)}`,
      html: `by <code>${esc(who(p.by))}</code> at ${esc(when(p.at))}`,
    });
    if (p.note) out.push({ label: 'Pickup note', md: inline(p.note), html: esc(p.note) });
  }
  if (h.sent) {
    const t = h.sent;
    out.push({
      label: 'Sent',
      md: `to ${code(t.hub)} at ${when(t.at)} by ${code(who(t.by))}, as ${code(t.name)} v${t.version} (hub id ${code(t.id)})`,
      html: `to <code>${esc(t.hub)}</code> at ${esc(when(t.at))} by <code>${esc(who(t.by))}</code>, as <code>${esc(t.name)}</code> v${esc(String(t.version))} (hub id <code>${esc(t.id)}</code>)`,
    });
  }
  out.push(
    { label: 'Branch', md: code(h.branch), html: `<code>${esc(h.branch)}</code>` },
    { label: 'Tree', md: code(h.tree), html: `<code>${esc(h.tree)}</code>` },
    { label: 'Handoff id', md: code(h.id), html: `<code>${esc(h.id)}</code>` },
    {
      label: 'Exported',
      md: `${when(exp.created_at)} (${HANDOFF_EXPORT_FORMAT} v${exp.version}, ${plural(exp.masked)}, checksum ${code(`${exp.checksum.slice(0, 12)}…`)})`,
      html: `${esc(when(exp.created_at))} (${esc(HANDOFF_EXPORT_FORMAT)} v${esc(String(exp.version))}, ${esc(plural(exp.masked))}, checksum <code>${esc(`${exp.checksum.slice(0, 12)}…`)}</code>)`,
    },
  );
  return out;
}

/** The page title: the handoff's name and version. */
const titleOf = (exp: HandoffExport): string => `Handoff: ${exp.record.name} (v${exp.record.version})`;

// ---------------------------------------------------------------------------------------------
// Markdown

const MD_FOOTER =
  'Built from the same handoff export as `baton export-handoff`: the record and its markdown content, masked (secrets as ***, home folders as ~). Secrets are masked best effort.';

/**
 * The handoff export as a readable Markdown document. Its content stays verbatim under
 * `## Handoff`; the export JSON itself (with `--` written as `-\u002d` so it can sit inside an HTML
 * comment) is embedded between the marker comments at the end.
 */
export function renderHandoffMarkdown(exp: HandoffExport): string {
  const h = exp.record;
  const out: string[] = [];
  out.push(`# Handoff: ${code(h.name)} (v${h.version})`, '');
  out.push(`<!-- ${HANDOFF_DOC_MARKER} -->`, '');

  for (const f of fieldsOf(exp)) out.push(`- **${f.label}:** ${f.md}`);
  out.push('');

  out.push('## Handoff', '');
  // The content verbatim (its trailing newlines kept as one blank line); a handoff with none says so.
  const content = exp.content.replace(/\r\n?/g, '\n');
  if (content.trim() === '') out.push('_This handoff has no content._', '');
  else out.push(content.replace(/\n+$/, ''), '');

  out.push('## Import', '');
  out.push(
    `Import this file in a clone of the same repository with \`baton import <this file>\` (it reads this document the same way as the JSON export: the export is embedded at the end between the markers), then resume it with \`baton resume <name>\`. It carries the sender's code state, so resuming needs the commits it starts from.`,
    '',
  );

  out.push('---', '', MD_FOOTER, '');
  out.push(HANDOFF_DOC_BEGIN);
  out.push(embedPayload(exp));
  out.push(HANDOFF_DOC_END);
  return out.join('\n') + '\n';
}

/**
 * The export JSON as embedded in a readable document: the same pretty JSON, with `--` written as
 * `-\u002d` and `<`, `>` and `&` as `\u003c`, `\u003e` and `\u0026` (each valid JSON that reads
 * back unchanged). The marker lines are complete comments, so a renderer shows what sits between
 * them as page text; escaping these keeps that text from forming a tag, a comment or an entity
 * (a handoff whose content says `<script>` stays text there, as it is in the page above), and the
 * payload can never hold `-->` or `<!--`. It parses to the same object as
 * `serializeHandoffExport`; the checksum is over the object, not this spelling.
 */
export function embedPayload(exp: HandoffExport): string {
  return (JSON.stringify(exp, null, 2) + '\n')
    .replace(/--/g, '-\\u002d')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .trimEnd();
}

// ---------------------------------------------------------------------------------------------
// Markdown to HTML (a small, linear, closed renderer: no raw HTML, no scripts)

const HTML_EXTRA_STYLE = `
main { overflow-wrap: anywhere; }
.handoff-body blockquote { white-space: normal; }
.handoff-body pre { margin: 0.5rem 0 0.9rem; padding: 0.6rem 0.75rem; background: #f6f6f6; border: 1px solid #e2e2e2; border-radius: 4px; overflow-x: auto; font-size: 0.88rem; line-height: 1.45; }
.handoff-body pre code { background: none; padding: 0; font-size: inherit; }
.handoff-body hr { border: 0; border-top: 1px solid #d4d4d4; margin: 1.25rem 0; }
.handoff-body table { font-size: 0.9rem; }
.handoff-body h2, .handoff-body h3, .handoff-body h4, .handoff-body h5, .handoff-body h6 { margin-top: 1.4rem; }
a { color: #0b4f9c; overflow-wrap: anywhere; }
@media print { .handoff-body pre { white-space: pre-wrap; overflow: visible; } }
`.trim();

const SLUG_RE = /[^a-z0-9\u0080-\uffff]+/g;
const slug = (text: string): string => text.toLowerCase().replace(/[`*_~]/g, '').replace(SLUG_RE, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';

function escapeAttr(text: string): string {
  return escapeHtml(text);
}

/** True for a link target the HTML document will carry: http(s) or mailto (no scheme-relative, no relative files). */
function safeHref(url: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(url.trim());
}

/** Inline Markdown: code spans, links, strong, emphasis, strikethrough. Everything else is escaped text. */
function inlineHtml(text: string): string {
  const slots: string[] = [];
  const hold = (html: string): string => `\u0000${slots.push(html) - 1}\u0000`;
  // Code spans: a run of N backticks closes at the next run of exactly N backticks; the body is literal.
  let s = '';
  for (let i = 0; i < text.length; ) {
    if (text[i] !== '`') {
      s += text[i];
      i++;
      continue;
    }
    let j = i;
    while (j < text.length && text[j] === '`') j++;
    const n = j - i;
    let k = j;
    let close = -1;
    while (k < text.length) {
      if (text[k] === '`') {
        let m = k;
        while (m < text.length && text[m] === '`') m++;
        if (m - k === n) {
          close = k;
          break;
        }
        k = m;
      } else k++;
    }
    if (close < 0) {
      s += text.slice(i, j);
      i = j;
      continue;
    }
    const raw = text.slice(j, close).replace(/\n/g, ' ');
    const body = raw.length >= 2 && raw.startsWith(' ') && raw.endsWith(' ') && raw.trim() !== '' ? raw.slice(1, -1) : raw;
    s += hold(`<code>${escapeHtml(body)}</code>`);
    i = close + n;
  }
  // Links: [text](url) with a safe target; the rest stays literal text. Scanned once, left to right.
  let linked = '';
  let nextClose = -2; // cached index of the next ']' at or after the cursor (keeps the scan linear)
  // Cached index of the next ')' at or after the cursor's close + 2 (-1: none left after it). `close`
  // only moves forward, so a search never restarts before the last one's start.
  let nextParen = -2;
  for (let i = 0; i < s.length; ) {
    const open = s.indexOf('[', i);
    if (open < 0) {
      linked += s.slice(i);
      break;
    }
    if (nextClose !== -2 && nextClose <= open) nextClose = -2;
    const close = nextClose !== -2 ? nextClose : s.indexOf(']', open + 1);
    if (close < 0) {
      // No ']' left anywhere: nothing after this can be a link.
      linked += s.slice(i);
      break;
    }
    nextClose = close;
    const inner = s.indexOf('[', open + 1);
    if (s[close + 1] !== '(' || (inner >= 0 && inner < close)) {
      linked += s.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    if (nextParen !== -1 && (nextParen === -2 || nextParen < close + 2)) nextParen = s.indexOf(')', close + 2);
    const paren = nextParen;
    const url = paren < 0 ? '' : s.slice(close + 2, paren);
    if (paren < 0 || url === '' || /[\s()]/.test(url) || !safeHref(url) || close === open + 1) {
      // Not a link: keep the text as it is and go on after this '['.
      linked += s.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    linked += `${s.slice(i, open)}${hold(`<a href="${escapeAttr(url)}" rel="noopener noreferrer">`)}${s.slice(open + 1, close)}${hold('</a>')}`;
    i = paren + 1;
    nextClose = -2;
  }
  s = escapeHtml(linked);
  // Emphasis: ** strong ** / __ strong __ / * em * / _ em _ / ~~ del ~~, within a token, not across spaces.
  s = s.replace(/\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^\s_](?:[^_]*?[^\s_])?)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^\s*](?:[^*]*?[^\s*])?)\*(?=[^\w*]|$)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w_])_([^\s_](?:[^_]*?[^\s_])?)_(?=[^\w_]|$)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^\s~](?:[^~]*?[^\s~])?)~~/g, '<del>$1</del>');
  // Put the held HTML back (every slot's value was built here from escaped text).
  for (let guard = 0; guard < 8 && s.includes('\u0000'); guard++) s = s.replace(/\u0000(\d+)\u0000/g, (_all, i: string) => slots[Number(i)] ?? '');
  return s;
}

/** Split a table row into trimmed cells, keeping `\|` inside a cell. */
function tableCells(line: string): string[] {
  const s = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

/** A table separator row: `| --- | :---: |` (every cell is dashes with optional colons). Linear. */
function isTableSep(line: string): boolean {
  if (!line.includes('-') || /[^-|:\s]/.test(line)) return false;
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c.trim()));
}
const isTableStart = (lines: string[], i: number): boolean => lines[i]!.includes('|') && i + 1 < lines.length && lines[i + 1]!.includes('|') && isTableSep(lines[i + 1]!);

/** A horizontal rule: three or more of the same -, * or _ (spaces between allowed). Linear. */
function isRule(line: string): boolean {
  const t = line.trim();
  if (t.length < 3) return false;
  const c = t[0]!;
  if (c !== '-' && c !== '*' && c !== '_') return false;
  let count = 0;
  for (const ch of t) {
    if (ch === c) count++;
    else if (ch !== ' ') return false;
  }
  return count >= 3;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
/** Deepest block-quote nesting rendered as quotes; deeper lines stay plain text. */
const MAX_QUOTE_DEPTH = 8;
const UL_RE = /^(\s*)([-*+])\s+(.*)$/;
const OL_RE = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE_RE = /^ {0,3}> ?(.*)$/;

/**
 * Markdown to HTML with a closed, small subset: ATX headings (offset by `headingOffset`, capped at
 * h6, with an id), paragraphs, fenced code (escaped, language class), block quotes, horizontal
 * rules, pipe tables, ordered / unordered lists (nested by indentation), and inline code, links
 * (http / https / mailto only), strong, em and strikethrough. Raw HTML in the Markdown is escaped
 * text, never markup. Linear in the input; deterministic.
 */
export function markdownToHtml(md: string, opts: { headingOffset?: number; headingIds?: boolean; depth?: number } = {}): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const offset = opts.headingOffset ?? 0;
  const ids = opts.headingIds === true;
  const depth = opts.depth ?? 0;
  const blocks: string[] = [];
  const usedIds = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed === '') {
      i++;
      continue;
    }

    // Fenced code.
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const lang = fence[2] ?? '';
      const body: string[] = [];
      let closed = false;
      i++;
      while (i < lines.length) {
        const close = FENCE_RE.exec(lines[i]!);
        if (close && close[1]![0] === mark[0] && close[1]!.length >= mark.length && (close[2] ?? '') === '') {
          i++;
          closed = true;
          break;
        }
        body.push(lines[i]!);
        i++;
      }
      if (!closed && body.length && body[body.length - 1] === '') body.pop(); // the empty tail after the last newline
      const cls = /^[A-Za-z0-9_+-]{1,30}$/.test(lang) ? ` class="language-${escapeAttr(lang)}"` : '';
      blocks.push(`<pre><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    // Heading (a blank line or "#" alone is not one).
    const heading = HEADING_RE.exec(line);
    if (heading && heading[2] !== undefined) {
      const level = Math.min(6, heading[1]!.length + offset);
      const text = heading[2];
      const id = ids ? ` id="${escapeAttr(uniqueId(slug(text), usedIds))}"` : '';
      blocks.push(`<h${level}${id}>${inlineHtml(text)}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule (before lists, so "- - -" is a rule, not a list item).
    if (isRule(line)) {
      blocks.push('<hr>');
      i++;
      continue;
    }

    // Table.
    if (isTableStart(lines, i)) {
      const head = tableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim() !== '') {
        rows.push(tableCells(lines[i]!));
        i++;
      }
      const cols = head.length;
      const cell = (tag: string, text: string | undefined): string => `<${tag}>${text === undefined ? '' : inlineHtml(text)}</${tag}>`;
      const out = ['<table>', `<thead><tr>${head.map((c) => cell('th', c)).join('')}</tr></thead>`, '<tbody>'];
      for (const r of rows) {
        const padded = Array.from({ length: cols }, (_v, k) => r[k]);
        out.push(`<tr>${padded.map((c) => cell('td', c)).join('')}</tr>`);
      }
      out.push('</tbody>', '</table>');
      blocks.push(out.join('\n'));
      continue;
    }

    // Block quote: the lines with ">", rendered as Markdown inside (up to a nesting limit).
    if (QUOTE_RE.test(line) && depth < MAX_QUOTE_DEPTH) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) {
        quoted.push(QUOTE_RE.exec(lines[i]!)![1]!);
        i++;
      }
      blocks.push(`<blockquote>${markdownToHtml(quoted.join('\n'), { headingOffset: offset, depth: depth + 1 })}</blockquote>`);
      continue;
    }

    // Lists: collect items with their indentation, then build nested lists.
    const ulFirst = UL_RE.exec(line);
    const olFirst = OL_RE.exec(line);
    if (ulFirst || olFirst) {
      const items: { ordered: boolean; depth: number; html: string; indent: number }[] = [];
      // Indent stacks of list levels: each entry is the indent that opened a level.
      const stack: number[] = [line.length - line.trimStart().length];
      while (i < lines.length) {
        const l = lines[i]!;
        if (l.trim() === '') break; // a blank line ends the list
        const u = UL_RE.exec(l);
        const o = OL_RE.exec(l);
        if (!u && !o) break;
        const indent = l.length - l.trimStart().length;
        const ordered = Boolean(o);
        let depth = stack.length - 1;
        if (indent > stack[stack.length - 1]!) {
          stack.push(indent);
          depth = stack.length - 1;
        } else {
          while (stack.length > 1 && indent < stack[stack.length - 1]!) stack.pop();
          depth = stack.length - 1;
        }
        items.push({ ordered, depth, html: inlineHtml((o ? o[3] : u![3])!), indent });
        i++;
      }
      blocks.push(renderList(items));
      continue;
    }

    // Paragraph: consecutive plain lines joined with spaces.
    const para: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (l.trim() === '' || FENCE_RE.test(l) || (HEADING_RE.test(l) && HEADING_RE.exec(l)![2] !== undefined) || isRule(l) || (QUOTE_RE.test(l) && depth < MAX_QUOTE_DEPTH) || UL_RE.test(l) || OL_RE.test(l) || isTableStart(lines, i)) break;
      para.push(l.trim());
      i++;
    }
    blocks.push(`<p>${inlineHtml(para.join(' '))}</p>`);
  }

  return blocks.join('\n');
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  for (let n = 1; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

/** Build nested lists from items collected in source order (depth 0 is the outer list). */
function renderList(items: { ordered: boolean; depth: number; html: string }[]): string {
  interface Node {
    ordered: boolean;
    children: { html: string; sub: Node | null }[];
  }
  const root: Node = { ordered: items[0]?.ordered ?? false, children: [] };
  const parents: Node[] = [root];
  for (const it of items) {
    while (parents.length > it.depth + 1) parents.pop();
    let parent = parents[parents.length - 1]!;
    if (parents.length - 1 < it.depth) {
      // A deeper item opens a sub-list under the item above it.
      const holder = parent.children[parent.children.length - 1];
      if (!holder) {
        parent.children.push({ html: '', sub: { ordered: it.ordered, children: [] } });
      } else {
        holder.sub ??= { ordered: it.ordered, children: [] };
      }
      const sub = holder ? holder.sub! : parent.children[parent.children.length - 1]!.sub!;
      parents.push(sub);
      parent = sub;
    }
    parent.children.push({ html: it.html, sub: null });
  }
  const emit = (node: Node): string => {
    const tag = node.ordered ? 'ol' : 'ul';
    const lis = node.children.map((c) => `<li>${c.html}${c.sub ? `\n${emit(c.sub)}` : ''}</li>`);
    return `<${tag}>\n${lis.join('\n')}\n</${tag}>`;
  };
  return emit(root);
}

// ---------------------------------------------------------------------------------------------
// HTML

const HTML_FOOTER =
  'Built from the same handoff export as `baton export-handoff`: the record and its markdown content, masked (secrets as ***, home folders as ~). Secrets are masked best effort.';

/** The same footer for the page: the command in `<code>`, not literal Markdown backticks. */
const HTML_FOOTER_MARKUP = HTML_FOOTER.replace(/`([^`]+)`/g, '<code>$1</code>');

/**
 * The handoff export as one self-contained, print-friendly HTML page: inline CSS, no scripts, no
 * external requests, every string from the export escaped, the handoff content rendered from
 * Markdown with `markdownToHtml` (raw HTML in it stays text). The page ends with the export JSON
 * in a comment between the marker lines, so `baton import` reads the HTML back.
 */
export function renderHandoffHtml(exp: HandoffExport): string {
  const esc = escapeHtml;
  const h = exp.record;
  const title = titleOf(exp);
  const fields = fieldsOf(exp)
    .map((f) => `    <dt>${esc(f.label)}</dt><dd>${f.html}</dd>`)
    .join('\n');

  const content = exp.content.replace(/\r\n?/g, '\n');
  const bodyHtml = content.trim() === '' ? '<p class="empty">This handoff has no content.</p>' : markdownToHtml(content, { headingOffset: 1, headingIds: true });

  const importBody = `Import this file in a clone of the same repository with <code>baton import &lt;this file&gt;</code> (it reads this document the same way as the JSON export: the export is embedded at the end of this page between the marker lines), then resume it with <code>baton resume &lt;name&gt;</code>. It carries the sender's code state, so resuming needs the commits it starts from.`;

  const contentHtml = [
    '<header>',
    `  <h1>${esc(title)}</h1>`,
    '  <dl class="meta">',
    fields,
    '  </dl>',
    '</header>',
    '<section>',
    '  <h2>Handoff</h2>',
    `  <div class="handoff-body">\n${bodyHtml}\n  </div>`,
    '</section>',
    '<section>',
    '  <h2>Import</h2>',
    `  <p>${importBody}</p>`,
    '</section>',
    '<footer>',
    `  <p>${HTML_FOOTER_MARKUP}${exp.truncated ? ' Shortened to fit.' : ''}</p>`,
    '</footer>',
    // The export JSON is for `baton import`, not for the reader: hidden, it does not show up on
    // the page (or in its accessibility tree) and cannot widen it on a phone. The escaping in
    // `embedPayload` is what keeps it inert to a renderer; `hidden` keeps it out of the page.
    '<div class="export" hidden>',
    HANDOFF_DOC_BEGIN,
    embedPayload(exp),
    HANDOFF_DOC_END,
    '</div>',
  ].join('\n');

  const page = htmlPage(title, contentHtml);
  // The shared shell has no extra style slot: add the handoff rules beside its own.
  return page
    .replace('<style>\n', `<meta name="${HANDOFF_DOC_KIND}" content="v1">\n<style>\n`)
    .replace('</style>', `${HTML_EXTRA_STYLE}\n</style>`);
}
