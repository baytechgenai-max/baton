/**
 * Goose's `config.yaml`, edited without a YAML library: one splice of the original text that adds, replaces or
 * removes the `extensions: > baton:` entry and nothing else (comments, other entries and every other key keep
 * their bytes). It understands only plain block-style YAML, which is what Goose writes and its docs show; anything
 * else it refuses (a {@link YamlError}) rather than guess, and the caller leaves the file as it is:
 *
 * - a tab in the indentation, several documents (`---` after the first key, `...`), a `%` directive;
 * - a top level that is not a block mapping of plain or quoted keys (a flow-style `{...}` file, a list, a key with
 *   an anchor, tag or `?` complex key);
 * - `extensions` twice, or written as anything but a block mapping, `{}`, `null` or `~`;
 * - the `baton` entry twice, written inline (`baton: {type: stdio, ...}`), with an anchor, alias or tag, with a
 *   block scalar (`|`, `>`), or with a value that runs over several lines.
 *
 * The entry is Goose's stdio form (github.com/block/goose, tag v1.64.0, `crates/goose/src/agents/extension.rs` and
 * `config/extensions.rs`; documentation/docs/guides/config-files.md): `name`, `type: stdio`, `enabled` (required, no
 * default), `cmd`, `args` (required), `envs` (alias `env`), `env_keys`, `timeout`, `description`, `cwd`,
 * `available_tools`, `bundled`. Goose parses its config with serde_yaml, so the plain subset below is read the same
 * way. Keys of an existing entry that are the user's (`enabled`, `timeout`, `description`, `display_name`,
 * `env_keys`, `available_tools`, `bundled`) are kept when it is updated; any other key of the old entry (a `cwd`,
 * say) is replaced, which the diff shown before writing makes plain.
 *
 * Adapted from the same owner's FounderKit and Vibe Atlas `setup --write goose` (setup-yaml.ts); Goose was not run here.
 */

/** A config file this does not edit, or one that does not parse as plain block-style YAML. */
export class YamlError extends Error {}

export interface YamlServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface YamlEdit {
  status: 'add' | 'update' | 'same' | 'remove' | 'absent';
  /** The whole new file (the old text when nothing changes). */
  text: string;
}

/** The entry keys that belong to the user (their `enabled`, `timeout`...): ignored when comparing, kept on update. */
export const GOOSE_KEEP = ['enabled', 'timeout', 'description', 'display_name', 'env_keys', 'available_tools', 'bundled'] as const;

/** The `description` of Baton's Goose extension (Goose shows it in its Extensions screen). */
export const GOOSE_DESCRIPTION = 'Hand off work and pass artifacts between agents, people and machines';

const DEFAULT_NAME = 'baton';

interface Line {
  text: string;
  start: number;
  /** Offset after the line break (or the end of the text). */
  end: number;
  indent: number;
  kind: 'blank' | 'comment' | 'content';
}

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\[\]{},&*!|>%@`:?-][^:#]*?|-[^\s:#][^:#]*?)\s*:(?=\s|$)/;

function lineNo(text: string, at: number): number {
  return text.slice(0, at).split('\n').length;
}

function scan(text: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  while (at < text.length) {
    let end = text.indexOf('\n', at);
    end = end === -1 ? text.length : end + 1;
    let raw = text.slice(at, end).replace(/\r?\n$/, '');
    if (at === 0 && raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    const indent = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    const kind = trimmed === '' ? 'blank' : trimmed.startsWith('#') ? 'comment' : 'content';
    if (kind === 'content' && /^[ ]*\t/.test(raw)) throw new YamlError(`line ${lineNo(text, at)} is indented with a tab, which YAML does not allow.`);
    lines.push({ text: raw, start: at, end, indent, kind });
    at = end;
  }
  return lines;
}

/** `rest` of a line with its trailing comment (a `#` after a space, outside quotes) cut off, trimmed. */
function stripComment(rest: string): { value: string; comment: string } {
  let quote: '' | '"' | "'" = '';
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (quote === '"') {
      if (c === '\\') i++;
      else if (c === '"') quote = '';
    } else if (quote === "'") {
      if (c === "'") {
        if (rest[i + 1] === "'") i++;
        else quote = '';
      }
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s,\[{:]/.test(rest[i - 1]!)) quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(rest[i - 1]!))) {
      return { value: rest.slice(0, i).trim(), comment: rest.slice(i) };
    }
  }
  return { value: rest.trim(), comment: '' };
}

function unquote(raw: string, where: string): string {
  if (raw.startsWith("'")) {
    if (raw.length < 2 || !raw.endsWith("'")) throw new YamlError(`${where}: a quoted value that does not end on its line.`);
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw.length < 2 || !raw.endsWith('"')) throw new YamlError(`${where}: a quoted value that does not end on its line.`);
  const body = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = body[++i];
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', '"': '"', '\\': '\\', '/': '/', ' ': ' ', b: '\b', f: '\f', e: '\x1b', a: '\x07', v: '\v' };
    if (n !== undefined && n in simple) out += simple[n];
    else if (n === 'x' || n === 'u' || n === 'U') {
      const len = n === 'x' ? 2 : n === 'u' ? 4 : 8;
      const hex = body.slice(i + 1, i + 1 + len);
      if (!new RegExp(`^[0-9A-Fa-f]{${len}}$`).test(hex)) throw new YamlError(`${where}: a bad escape in a quoted value.`);
      out += String.fromCodePoint(parseInt(hex, 16));
      i += len;
    } else throw new YamlError(`${where}: an escape in a quoted value this does not read.`);
  }
  return out;
}

type Scalar = string | number | boolean | null;

function scalar(raw: string, where: string): Scalar {
  if (raw.startsWith('"') || raw.startsWith("'")) return unquote(raw, where);
  if (raw === '' || raw === '~' || /^(null|Null|NULL)$/.test(raw)) return null;
  if (/^(true|True|TRUE)$/.test(raw)) return true;
  if (/^(false|False|FALSE)$/.test(raw)) return false;
  if (/^[+-]?\d+$/.test(raw)) return Number(raw);
  if (/^[&*!|>%@`]/.test(raw)) throw new YamlError(`${where}: a value that starts with "${raw[0]}" (an anchor, alias, tag or block scalar), which this does not edit.`);
  return raw;
}

/** The items of a one-line flow sequence or mapping body (between the brackets), split at the commas outside quotes. */
function flowItems(body: string, where: string): string[] {
  const items: string[] = [];
  let quote: '' | '"' | "'" = '';
  let item = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quote === '"') {
      item += c;
      if (c === '\\') item += body[++i] ?? '';
      else if (c === '"') quote = '';
    } else if (quote === "'") {
      item += c;
      if (c === "'") {
        if (body[i + 1] === "'") item += body[++i];
        else quote = '';
      }
    } else if ((c === '"' || c === "'") && item.trim() === '') {
      quote = c;
      item += c;
    } else if (c === '[' || c === '{') throw new YamlError(`${where}: a nested flow collection, which this does not edit.`);
    else if (c === ',') {
      items.push(item.trim());
      item = '';
    } else item += c;
  }
  if (quote) throw new YamlError(`${where}: a quoted value that does not end.`);
  if (item.trim() !== '') items.push(item.trim());
  return items;
}

function flowValue(value: string, where: string): Scalar | Scalar[] | Record<string, Scalar> {
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) throw new YamlError(`${where}: a list that does not end on its line.`);
    return flowItems(value.slice(1, -1), where).map((i) => scalar(i, where));
  }
  if (!value.endsWith('}')) throw new YamlError(`${where}: a mapping that does not end on its line.`);
  const out: Record<string, Scalar> = {};
  for (const item of flowItems(value.slice(1, -1), where)) {
    const m = KEY.exec(item);
    if (!m) throw new YamlError(`${where}: a mapping entry this does not read.`);
    out[keyName(m[1]!, where)] = scalar(item.slice(m[0].length).trim(), where);
  }
  return out;
}

function keyName(raw: string, where: string): string {
  return raw.startsWith('"') || raw.startsWith("'") ? unquote(raw, where) : raw.trim();
}

type Value = Scalar | Scalar[] | Record<string, Scalar>;

interface Field {
  key: string;
  value: Value;
  /** The lines of the field (key line and its children), as written. */
  lines: Line[];
}

const isSeqItem = (line: Line) => /^-(\s|$)/.test(line.text.slice(line.indent));

/** Reads the body of one entry (its inner lines) into fields. */
function readFields(inner: Line[], text: string): Field[] {
  const content = inner.filter((l) => l.kind === 'content');
  if (content.length === 0) return [];
  const base = content[0]!.indent;
  const fields: Field[] = [];
  let i = 0;
  while (i < inner.length) {
    const line = inner[i]!;
    if (line.kind !== 'content') {
      i++;
      continue;
    }
    const where = `line ${lineNo(text, line.start)}`;
    if (line.indent !== base) throw new YamlError(`${where} is indented unlike the lines around it.`);
    const m = KEY.exec(line.text.slice(line.indent));
    if (!m) throw new YamlError(`${where} is not a "key: value" line, which is all this reads inside an entry.`);
    const key = keyName(m[1]!, where);
    const { value: rest } = stripComment(line.text.slice(line.indent + m[0].length));
    // The lines that belong to it: deeper ones, and `- item` lines at its own indent.
    let j = i + 1;
    let last = i;
    while (j < inner.length) {
      const next = inner[j]!;
      if (next.kind === 'content') {
        const childIsSeq = rest === '' && next.indent === base && isSeqItem(next);
        if (next.indent <= base && !childIsSeq) break;
        last = j;
      }
      j++;
    }
    const lines = inner.slice(i, last + 1);
    const children = lines.slice(1).filter((l) => l.kind === 'content');
    let value: Value;
    if (rest === '') {
      if (children.length === 0) value = null;
      else if (isSeqItem(children[0]!)) {
        const items: Scalar[] = [];
        for (const c of children) {
          if (c.indent !== children[0]!.indent || !isSeqItem(c)) throw new YamlError(`line ${lineNo(text, c.start)}: a list this does not read.`);
          items.push(scalar(stripComment(c.text.slice(c.indent + 1)).value, `line ${lineNo(text, c.start)}`));
        }
        value = items;
      } else {
        const map: Record<string, Scalar> = {};
        const cb = children[0]!.indent;
        for (const c of children) {
          const cm = KEY.exec(c.text.slice(c.indent));
          if (c.indent !== cb || !cm) throw new YamlError(`line ${lineNo(text, c.start)}: a mapping this does not read.`);
          map[keyName(cm[1]!, `line ${lineNo(text, c.start)}`)] = scalar(stripComment(c.text.slice(c.indent + cm[0].length)).value, `line ${lineNo(text, c.start)}`);
        }
        value = map;
      }
    } else {
      if (/^[|>]/.test(rest)) throw new YamlError(`${where}: a block scalar (| or >), which this does not edit.`);
      if (children.length > 0) throw new YamlError(`${where}: a value that runs over several lines, which this does not edit.`);
      value = rest.startsWith('[') || rest.startsWith('{') ? flowValue(rest, where) : scalar(rest, where);
    }
    fields.push({ key, value, lines });
    i = last + 1;
  }
  return fields;
}

interface Entry {
  key: string;
  header: Line;
  /** The header and every line up to the entry's last content line. */
  lines: Line[];
  inner: Line[];
}

interface Extensions {
  /** The `extensions:` header line. */
  header: Line;
  /** What follows `extensions:` on its line: '' for a block, '{}' (or null / ~) for an empty one. */
  inline: string;
  comment: string;
  childIndent: number;
  entries: Entry[];
  /** The last content line of the block (the header when it has none). */
  last: Line;
}

function parse(text: string): { lines: Line[]; ext: Extensions | null } {
  const lines = scan(text);
  let sawContent = false;
  let found = -1;
  for (const [n, line] of lines.entries()) {
    const where = `line ${n + 1}`;
    if (line.kind === 'content' && line.indent === 0) {
      if (/^---(\s|$)/.test(line.text)) {
        if (sawContent) throw new YamlError(`${where}: several YAML documents in one file, which this does not edit.`);
        continue;
      }
      if (/^\.\.\.(\s|$)/.test(line.text)) throw new YamlError(`${where}: a YAML document end marker, which this does not edit.`);
      if (line.text.startsWith('%')) throw new YamlError(`${where}: a YAML directive, which this does not edit.`);
      const m = KEY.exec(line.text);
      if (!m) throw new YamlError(`${where} is not a plain "key: value" line: the file is not the block-style YAML mapping Goose writes.`);
      sawContent = true;
      if (keyName(m[1]!, where) === 'extensions') {
        if (found !== -1) throw new YamlError(`"extensions" is there twice (line ${found + 1} and ${where}).`);
        found = n;
      }
    } else if (line.kind === 'content' && !sawContent) {
      throw new YamlError(`${where} starts the file indented: it is not the block-style YAML mapping Goose writes.`);
    }
  }
  if (found === -1) return { lines, ext: null };
  const header = lines[found]!;
  const m = KEY.exec(header.text)!;
  const { value: inline, comment } = stripComment(header.text.slice(m[0].length));
  if (inline !== '' && inline !== '{}' && inline !== 'null' && inline !== '~') throw new YamlError(`"extensions" (line ${found + 1}) is written as "${inline}", not as a block of entries: this does not edit it.`);
  // The block: the lines after the header up to the next top-level content line.
  let end = found + 1;
  while (end < lines.length && !(lines[end]!.kind === 'content' && lines[end]!.indent === 0)) end++;
  const block = lines.slice(found + 1, end);
  const content = block.filter((l) => l.kind === 'content');
  if (inline !== '' && content.length > 0) throw new YamlError(`"extensions" (line ${found + 1}) is empty on its line and has entries under it.`);
  const entries: Entry[] = [];
  const childIndent = content[0]?.indent ?? 2;
  let last = header;
  for (const line of block) {
    if (line.kind !== 'content') continue;
    const where = `line ${lineNo(text, line.start)}`;
    last = line;
    if (line.indent < childIndent) throw new YamlError(`${where} is indented less than the entries before it.`);
    if (line.indent === childIndent) {
      const km = KEY.exec(line.text.slice(line.indent));
      if (!km) throw new YamlError(`${where} is not an "entry:" line under extensions.`);
      entries.push({ key: keyName(km[1]!, where), header: line, lines: [line], inner: [] });
    } else if (entries.length === 0) throw new YamlError(`${where} is indented under extensions with no entry above it.`);
    else entries[entries.length - 1]!.lines.push(line);
  }
  // An entry runs from its header to its last content line; the comments and blank lines between those belong to it.
  for (const entry of entries) {
    const from = lines.indexOf(entry.header);
    const to = lines.indexOf(entry.lines[entry.lines.length - 1]!);
    entry.lines = lines.slice(from, to + 1);
    entry.inner = entry.lines.slice(1);
  }
  return { lines, ext: { header, inline, comment, childIndent, entries, last } };
}

/** The line without its trailing comment and without what is inside quotes (for looking for anchors). */
function stripCommentAll(line: string): string {
  return stripComment(line).value.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '""');
}

/** Our entry in a parse, with the fields it holds; undefined when there is none. */
function ours(ext: Extensions | null, name: string, text: string): { entry: Entry; fields: Field[] } | undefined {
  const matches = ext?.entries.filter((e) => e.key === name) ?? [];
  if (matches.length > 1) throw new YamlError(`the "${name}" entry is there twice (line ${lineNo(text, matches[1]!.header.start)}): this does not edit that.`);
  const entry = matches[0];
  if (!entry) return undefined;
  const km = KEY.exec(entry.header.text.slice(entry.header.indent))!;
  const rest = stripComment(entry.header.text.slice(entry.header.indent + km[0].length)).value;
  const where = `line ${lineNo(text, entry.header.start)}`;
  if (rest !== '') throw new YamlError(`${where}: the "${name}" entry is written inline ("${rest}"), not as a block: this does not edit it.`);
  if (entry.lines.some((l) => l.kind === 'content' && /(^|[\s:\[{,-])[&*!][^\s]/.test(stripCommentAll(l.text)))) throw new YamlError(`${where}: the "${name}" entry uses an anchor, alias or tag, which this does not edit.`);
  return { entry, fields: readFields(entry.inner, text) };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function sortKeys(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)));
  return value;
}

/** Whether the entry's fields say what Goose is to start: the same command, arguments and environment; other keys only the user's. */
function sameEntry(fields: Field[], server: YamlServer, name: string): boolean {
  const get = (key: string) => fields.find((f) => f.key === key)?.value;
  for (const f of fields) {
    if (['name', 'type', 'cmd', 'args', 'envs', 'env'].includes(f.key)) continue;
    if ((GOOSE_KEEP as readonly string[]).includes(f.key)) continue;
    return false;
  }
  if (fields.some((f) => f.key === 'name') && get('name') !== name) return false;
  if (typeof get('enabled') !== 'boolean') return false;
  if (get('type') !== 'stdio' || get('cmd') !== server.command || !same(get('args'), server.args)) return false;
  if (fields.some((f) => f.key === 'envs') && fields.some((f) => f.key === 'env')) return false;
  const env = get('envs') ?? get('env');
  const empty = env === undefined || env === null || (typeof env === 'object' && !Array.isArray(env) && Object.keys(env).length === 0);
  if (server.env) return !empty && same(sortKeys(env), sortKeys(server.env));
  return empty;
}

const q = (value: string) => JSON.stringify(value);

/**
 * Goose's `extensions:` entry for a server, as YAML lines (no indent): the stdio form of its docs
 * (documentation/docs/guides/config-files.md), every string and list in JSON's quoting, which YAML reads as it is.
 * `timeout` is Goose's own default (300); `enabled` must be there, Goose has no default for it.
 */
export function gooseEntryLines(server: YamlServer, name = DEFAULT_NAME): string[] {
  return [
    `${name}:`,
    `  name: ${name}`,
    '  type: stdio',
    '  enabled: true',
    `  description: ${q(GOOSE_DESCRIPTION)}`,
    `  cmd: ${q(server.command)}`,
    `  args: [${server.args.map(q).join(', ')}]`,
    ...(server.env ? [`  envs: {${Object.entries(server.env).map(([k, v]) => `${q(k)}: ${q(v)}`).join(', ')}}`] : []),
    '  timeout: 300',
  ];
}

/** The entry's lines for `server` at `childIndent` (see {@link gooseEntryLines}), the user's kept fields of the old entry in place of ours. */
function render(server: YamlServer, name: string, childIndent: number, old: Field[], oldInner: number): string[] {
  const pad = ' '.repeat(childIndent);
  const inner = ' '.repeat(childIndent + 2);
  const user = (key: string) => old.find((f) => f.key === key && (GOOSE_KEEP as readonly string[]).includes(key));
  const shift = (field: Field): string[] =>
    field.lines.map((l) => {
      if (l.kind === 'blank') return '';
      const delta = childIndent + 2 - oldInner;
      return delta >= 0 ? ' '.repeat(delta) + l.text : l.text.slice(Math.min(-delta, l.indent));
    });
  const out = [`${pad}${name}:`, `${inner}name: ${name}`, `${inner}type: stdio`];
  const enabled = user('enabled');
  out.push(...(enabled ? shift(enabled) : [`${inner}enabled: true`]));
  const description = user('description');
  out.push(...(description ? shift(description) : [`${inner}description: ${q(GOOSE_DESCRIPTION)}`]));
  out.push(`${inner}cmd: ${q(server.command)}`, `${inner}args: [${server.args.map(q).join(', ')}]`);
  if (server.env) out.push(`${inner}envs: {${Object.entries(server.env).map(([k, v]) => `${q(k)}: ${q(v)}`).join(', ')}}`);
  const timeout = user('timeout');
  out.push(...(timeout ? shift(timeout) : [`${inner}timeout: 300`]));
  for (const key of GOOSE_KEEP) {
    if (['enabled', 'description', 'timeout'].includes(key)) continue;
    const field = user(key);
    if (field) out.push(...shift(field));
  }
  return out;
}

const newline = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');

/**
 * What an edit must leave as it was: the lines outside the `extensions` block, the lines of the block that are
 * not its header or our entry, and every other entry whole.
 */
function untouched(text: string, name: string): string[] {
  const { lines, ext } = parse(text);
  if (!ext) return lines.map((l) => l.text);
  const from = lines.indexOf(ext.header);
  const to = lines.indexOf(ext.last);
  const mine = new Set(ext.entries.find((e) => e.key === name)?.lines ?? []);
  return [...lines.slice(0, from), ...lines.slice(from + 1, to + 1).filter((l) => !mine.has(l)), ...lines.slice(to + 1)].map((l) => l.text);
}

function check(oldText: string, newText: string, name: string, wanted: YamlServer | null): void {
  let ok: boolean;
  try {
    const { ext } = parse(newText);
    const mine = ours(ext, name, newText);
    ok = wanted ? mine !== undefined && sameEntry(mine.fields, wanted, name) : mine === undefined;
    if (ok) ok = same(untouched(oldText, name), untouched(newText, name));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error(`internal check failed: the edited file would differ in more than the ${name} entry. Nothing was written.`);
}

/** True when the text has an entry of that name under `extensions:` (false when it does not parse). */
export function hasGooseEntry(text: string, name = DEFAULT_NAME): boolean {
  try {
    return ours(parse(text).ext, name, text) !== undefined;
  } catch {
    return false;
  }
}

/** Adds or replaces the `extensions: > <name>:` entry, changing nothing else. The file must exist. */
export function planGooseConfig(text: string | null, server: YamlServer, name = DEFAULT_NAME): YamlEdit {
  if (text === null) throw new YamlError('the file does not exist.');
  const nl = newline(text);
  const { ext } = parse(text);
  const mine = ours(ext, name, text);
  if (mine && sameEntry(mine.fields, server, name)) return { status: 'same', text };
  let next: string;
  let status: YamlEdit['status'];
  if (mine) {
    const oldInner = mine.fields.length > 0 ? (mine.entry.inner.find((l) => l.kind === 'content')?.indent ?? 0) : 0;
    const block = render(server, name, ext!.childIndent, mine.fields, oldInner).join(nl);
    const first = mine.entry.lines[0]!;
    const last = mine.entry.lines[mine.entry.lines.length - 1]!;
    const tail = last.end > last.start && text.slice(last.start, last.end).endsWith('\n') ? nl : '';
    next = text.slice(0, first.start) + block + tail + text.slice(last.end);
    status = 'update';
  } else if (ext) {
    if (ext.entries.length === 0) {
      // `extensions: {}`, `extensions:` or `extensions: null`: the header takes the block.
      const h = ext.header;
      const head = `extensions:${ext.comment ? ` ${ext.comment}` : ''}`;
      const eol = text.slice(h.start, h.end).endsWith('\n');
      next = text.slice(0, h.start) + head + nl + render(server, name, 2, [], 0).join(nl) + (eol ? nl : '') + text.slice(h.end);
    } else {
      const last = ext.last;
      const block = render(server, name, ext.childIndent, [], 0);
      const eol = text.slice(last.start, last.end).endsWith('\n');
      next = text.slice(0, last.end) + (eol ? '' : nl) + block.join(nl) + (eol ? nl : '') + text.slice(last.end);
    }
    status = 'add';
  } else {
    let base = text;
    if (base.trim() !== '' && !base.endsWith('\n')) base += nl;
    next = base + ['extensions:', ...render(server, name, 2, [], 0)].join(nl) + nl;
    status = 'add';
  }
  check(text, next, name, server);
  return { status, text: next };
}

/** Takes the `extensions: > <name>:` entry out, changing nothing else. */
export function removeGooseConfig(text: string | null, name = DEFAULT_NAME): YamlEdit {
  if (text === null) return { status: 'absent', text: '' };
  const { ext } = parse(text);
  const mine = ours(ext, name, text);
  if (!mine || !ext) return { status: 'absent', text };
  const first = mine.entry.lines[0]!;
  const last = mine.entry.lines[mine.entry.lines.length - 1]!;
  let next: string;
  if (ext.entries.length === 1) {
    // The only entry: `extensions: {}`, which is what Goose writes for none.
    const h = ext.header;
    const eol = text.slice(h.start, h.end).endsWith('\n') ? newline(text) : '';
    const head = `extensions: {}${ext.comment ? ` ${ext.comment}` : ''}${eol}`;
    next = text.slice(0, h.start) + head + text.slice(h.end, first.start) + text.slice(last.end);
  } else {
    next = text.slice(0, first.start) + text.slice(last.end);
  }
  check(text, next, name, null);
  return { status: 'remove', text: next };
}
