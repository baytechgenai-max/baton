/**
 * DeepSeek Harness (`dsh`) MCP servers, edited without a YAML library: one splice of the user's home patch layer
 * (`$DSH_HOME/cordis.patch.yml`, default `~/.dsh/cordis.patch.yml`) that inserts (or removes) one
 * `@deepseek-ai/dsh-mcp-client` row and nothing else. Comments, other rows and every other line keep their bytes.
 *
 * From DeepSeek Harness's own source and docs (read 2026-12-22):
 * - the home-level user patch layer `$DSH_HOME/cordis.patch.yml` is applied over every profile's own layer
 *   (`apps/cli/src/profile-boot.ts` `homePatchPath`, `apps/cli/README.md` "Profiles": bundles, then the
 *   profile's `cordis.patch.yml`, then the home one, then `--patch` overlays; `$DSH_HOME` defaults to `~/.dsh`,
 *   `packages/util/home-paths/src/index.ts` `resolveDshHome`);
 * - a user patch is a top-level YAML array of loader patch entries; `- insert: [...]` adds rows
 *   (`docs/user/guide/mcp-memory.md` "Bring another MCP server", `apps/cli/config/examples/mcp-memory/*.cordis.yml`);
 * - a stdio MCP client row is `{ id, name: '@deepseek-ai/dsh-mcp-client', config: { serverName, transport: stdio,
 *   command, args } }` (`packages/mcp/mcp-client/README.md` "Minimal configuration");
 * - the stdio child gets a scrubbed environment (`/KEY|PASSWORD|SECRET|TOKEN/i` and `DSH_*` dropped,
 *   `packages/mcp/mcp-client/README.md` "Environment scrubbing (stdio)"), so Baton's server reads its token from
 *   `~/.baton/config.json` as on every other client.
 *
 * Only plain block-style YAML is understood; anything else is refused (a {@link DshYamlError}) rather than guessed.
 */

export class DshYamlError extends Error {}

export interface DshEdit {
  status: 'add' | 'update' | 'same' | 'remove' | 'absent';
  text: string;
}

export const DSH_CLIENT_PACKAGE = '@deepseek-ai/dsh-mcp-client';

/** A single-quoted YAML scalar (a `'` inside is written twice). */
function yq(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The row Baton inserts into the home patch layer, as lines (no line breaks). */
export function dshEntryLines(entry: { command: string; args: string[] }, name = 'baton'): string[] {
  return [
    '- insert:',
    `    - id: mcp-${name}`,
    `      name: ${yq(DSH_CLIENT_PACKAGE)}`,
    '      config:',
    `        serverName: ${name}`,
    '        transport: stdio',
    `        command: ${yq(entry.command)}`,
    `        args: [${entry.args.map(yq).join(', ')}]`,
  ];
}

const ID_LINE = (name: string) => new RegExp(`^\\s+-\\s+id:\\s*['"]?mcp-${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*(?:#.*)?$`);
const SERVER_NAME_LINE = (name: string) => new RegExp(`^\\s+serverName:\\s*['"]?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*(?:#.*)?$`);

interface Scan {
  lines: string[];
  nl: string;
  /** Index of the `[]` empty-list line, when the file has one and no other content. */
  marker: number | null;
  /** Top-level item blocks: [start, end) line indices. */
  blocks: Array<{ start: number; end: number }>;
  /** Non-blank, non-comment lines. */
  content: number[];
  comments: number[];
}

function scan(text: string): Scan {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const blocks: Scan['blocks'] = [];
  const content: number[] = [];
  const comments: number[] = [];
  let marker: number | null = null;
  let current: { start: number; end: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lead = /^[\t ]*/.exec(line)![0];
    if (lead.includes('\t')) throw new DshYamlError(`a tab in the indentation (line ${i + 1}); YAML needs spaces there.`);
    const body = line.slice(lead.length);
    if (body === '' || body.startsWith('#')) {
      if (body.startsWith('#')) comments.push(i);
      if (current) current.end = i + 1;
      continue;
    }
    if (lead.length === 0) {
      if (body === '[]') {
        if (marker !== null) throw new DshYamlError(`a second "[]" (line ${i + 1}).`);
        marker = i;
        content.push(i);
        if (!current) current = { start: i, end: i + 1 };
        continue;
      }
      if (/^-(?:\s|$)/.test(body)) {
        content.push(i);
        current = { start: i, end: i + 1 };
        blocks.push(current);
        continue;
      }
      throw new DshYamlError(`line ${i + 1} is not a plain block-style YAML list entry (start with "- "); Baton edits only that form.`);
    }
    // Indented content belongs to the current top-level item.
    if (!current) throw new DshYamlError(`line ${i + 1} is indented with nothing above it.`);
    content.push(i);
    current.end = i + 1;
  }
  if (marker !== null && content.length > 1) {
    throw new DshYamlError('it mixes "[]" with other entries; remove the "[]" line and run this again.');
  }
  return { lines, nl, marker, blocks, content, comments };
}

const isComment = (line: string): boolean => line.trim().startsWith('#');

/** A top-level item's own lines: blank and comment lines after its last content line belong to the file, not the item. */
function contentRange(lines: string[], b: { start: number; end: number }): { start: number; end: number } {
  let end = b.end;
  while (end > b.start && (lines[end - 1]!.trim() === '' || isComment(lines[end - 1]!))) end--;
  return { start: b.start, end };
}

/** The block Baton inserted, if the file has one (matched by `id: mcp-baton` and `serverName: baton`). */
function batonBlock(s: Scan, name: string): { start: number; end: number } | null {
  const idRe = ID_LINE(name);
  const snRe = SERVER_NAME_LINE(name);
  const found: Array<{ start: number; end: number }> = [];
  for (const raw of s.blocks) {
    const b = contentRange(s.lines, raw);
    let id = false;
    let sn = false;
    for (let i = b.start; i < b.end; i++) {
      if (idRe.test(s.lines[i]!)) id = true;
      if (snRe.test(s.lines[i]!)) sn = true;
    }
    if (id && sn) found.push(b);
  }
  if (found.length > 1) throw new DshYamlError(`more than one mcp-${name} row for Baton; remove the extra one by hand and run this again.`);
  return found[0] ?? null;
}

/** Refuse to replace or cut a Baton row that holds a comment of the person's: comments keep their bytes. */
function noInnerComment(s: Scan, block: { start: number; end: number }, name: string, verb: string): void {
  for (let i = block.start; i < block.end; i++) {
    if (isComment(s.lines[i]!)) {
      throw new DshYamlError(`the mcp-${name} row has a comment inside it (line ${i + 1}); Baton will not ${verb} a row with your comment in it: edit the row by hand and run this again.`);
    }
  }
}

/** Adds or updates Baton's `@deepseek-ai/dsh-mcp-client` row in the home patch layer, changing nothing else. */
export function planDshPatch(text: string | null, entry: { command: string; args: string[] }, name = 'baton'): DshEdit {
  const wanted = dshEntryLines(entry, name);
  if (text === null || text.trim() === '') return { status: 'add', text: wanted.join('\n') + '\n' };
  const s = scan(text);
  const block = batonBlock(s, name);
  const lines = [...s.lines];
  if (block) {
    const have = lines.slice(block.start, block.end).filter((l) => l.trim() !== '' && !isComment(l));
    if (have.length === wanted.length && have.every((l, i) => l === wanted[i])) return { status: 'same', text };
    noInnerComment(s, block, name, 'replace');
    lines.splice(block.start, block.end - block.start, ...wanted);
    return { status: 'update', text: lines.join(s.nl) + s.nl };
  }
  if (s.marker !== null) {
    lines.splice(s.marker, 1, ...wanted);
    return { status: 'add', text: lines.join(s.nl) + s.nl };
  }
  // Append at the end, with one blank line between the user's entries and Baton's.
  let out = text;
  if (!out.endsWith(s.nl)) out += s.nl;
  if (s.content.length > 0 && !out.endsWith(s.nl + s.nl)) out += s.nl;
  return { status: 'add', text: out + wanted.join(s.nl) + s.nl };
}

/**
 * Takes Baton's row out again, changing nothing else. When nothing else is left the text is '' (the caller deletes
 * a file Baton made); when the file had comments (a profile template), `[]` is put back where Baton's row was.
 */
export function removeDshPatch(text: string | null, name = 'baton'): DshEdit {
  if (text === null || text.trim() === '') return { status: 'absent', text: text ?? '' };
  const s = scan(text);
  const block = batonBlock(s, name);
  if (!block) return { status: 'absent', text };
  noInnerComment(s, block, name, 'remove');
  const lines = [...s.lines];
  lines.splice(block.start, block.end - block.start);
  const rest = lines.filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  if (rest.length === 0) {
    if (s.comments.length === 0) return { status: 'remove', text: '' };
    // The template's comments stay, and the empty list marker goes back where Baton's row was (no blank line left at the cut).
    let at = block.start;
    while (at < lines.length && lines[at]!.trim() === '') lines.splice(at, 1);
    if (at > lines.length) at = lines.length;
    lines.splice(at, 0, '[]');
    return { status: 'remove', text: lines.join(s.nl) + s.nl };
  }
  // Drop one blank separator line left at the cut (at the top of the file too), keeping the user's other entries.
  if (block.start < lines.length && lines[block.start]!.trim() === '' && (block.start === 0 || lines[block.start - 1]!.trim() === '')) lines.splice(block.start, 1);
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
  return { status: 'remove', text: lines.join(s.nl) + s.nl };
}
