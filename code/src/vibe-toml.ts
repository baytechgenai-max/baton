/**
 * Mistral Vibe's `config.toml` (the user config, `<VIBE_HOME>/config.toml`), edited as plain text without a TOML
 * library: one splice of the original text that adds, replaces or removes the `[[mcp_servers]]` entry named `baton`
 * and nothing else (comments, other servers and every other table keep their bytes).
 *
 * Mistral Vibe (github.com/mistralai/mistral-vibe at tag v3.2.7, commit c3b1461) reads `mcp_servers` as a list of
 * tables (`vibe/core/config/vibe_schema.py`, `vibe/core/config/models.py` `MCPStdio`, `vibe/core/config/mcp_servers.py`):
 *
 *     [[mcp_servers]]
 *     name = "baton"
 *     transport = "stdio"
 *     command = "node"
 *     args = ["/path/to/mcp.js", "--agent", "vibe"]
 *
 * `name` is normalized to letters, digits, `_` and `-`; `transport = "stdio"` picks the stdio form (`command` a string
 * or a list, `args` a list of strings, optional `env`, `cwd`). A `[mcp_servers.<name>]` table or an inline
 * `mcp_servers = [...]` array is a form this does not edit: it refuses ({@link VibeTomlError}) rather than guess.
 */

/** A config file this does not edit, or one that is not in the form Vibe reads. */
export class VibeTomlError extends Error {}

export interface VibeServer {
  command: string;
  args: string[];
}

export interface VibeTomlEdit {
  status: 'add' | 'update' | 'same' | 'remove' | 'absent';
  /** The whole new file (the old text when nothing changes). */
  text: string;
}

const HEADER = /^\s*\[/;
const ARRAY_HEADER = /^\s*\[\[\s*mcp_servers\s*\]\]\s*(?:#.*)?$/;
const SUBTABLE_HEADER = /^\s*\[\s*mcp_servers\s*\./;
const OTHER_MCP = /^\s*\[\s*mcp_servers\s*\]\s*(?:#.*)?$|^\s*mcp_servers\s*=/;

interface Line {
  text: string;
  start: number;
  end: number;
}

function linesOf(text: string): Line[] {
  const out: Line[] = [];
  let at = 0;
  while (at < text.length) {
    let end = text.indexOf('\n', at);
    end = end === -1 ? text.length : end + 1;
    out.push({ text: text.slice(at, end), start: at, end });
    at = end;
  }
  return out;
}

/** A TOML string value on a `key = value` line: basic (double-quoted) or literal (single-quoted), or undefined. */
function stringValue(raw: string): string | undefined {
  const v = raw.trim();
  const literal = /^'([^']*)'\s*(?:#.*)?$/.exec(v);
  if (literal) return literal[1];
  const basic = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(v);
  if (!basic) return undefined;
  try {
    return JSON.parse(`"${basic[1]}"`) as string;
  } catch {
    return basic[1];
  }
}

interface Block {
  /** Index of the header line and the line after the block. */
  from: number;
  to: number;
  /** Character offsets of the block in the file. */
  start: number;
  end: number;
  name?: string;
  /** Top-level key/value lines (not inside a sub-table). */
  keys: Map<string, string>;
  /** Whether the block has a sub-table (`[mcp_servers.env]`, ...) or a multi-line value. */
  complex: boolean;
}

function blocks(lines: Line[]): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!ARRAY_HEADER.test(lines[i]!.text)) continue;
    let j = i + 1;
    while (j < lines.length) {
      const t = lines[j]!.text;
      if (HEADER.test(t) && !SUBTABLE_HEADER.test(t)) break;
      j++;
    }
    const block: Block = { from: i, to: j, start: lines[i]!.start, end: lines[j - 1]!.end, keys: new Map(), complex: false };
    let inSub = false;
    for (let k = i + 1; k < j; k++) {
      const t = lines[k]!.text.replace(/\r?\n$/, '');
      if (HEADER.test(t)) {
        inSub = true;
        block.complex = true;
        continue;
      }
      if (inSub) continue;
      const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(t);
      if (!m) continue;
      if (m[1] === 'name') block.name = stringValue(m[2]!);
      else block.keys.set(m[1]!, m[2]!.replace(/\s*#.*$/, '').trim());
      // A multi-line array or string value: not a form this compares.
      if (/^\[[^\]]*$/.test(m[2]!.trim()) || /^"""|^'''/.test(m[2]!.trim())) block.complex = true;
    }
    out.push(block);
  }
  return out;
}

function tomlString(value: string): string {
  // JSON's string quoting is valid TOML basic-string quoting (quotes, backslashes and control characters escaped).
  return JSON.stringify(value);
}

function blockText(entry: VibeServer, name: string, nl: string): string {
  return [`[[mcp_servers]]`, `name = ${tomlString(name)}`, 'transport = "stdio"', `command = ${tomlString(entry.command)}`, `args = [${entry.args.map(tomlString).join(', ')}]`, ''].join(nl);
}

function sameEntry(block: Block, entry: VibeServer): boolean {
  if (block.complex) return false;
  if (block.keys.size !== 3) return false;
  const command = block.keys.get('command');
  const args = block.keys.get('args');
  const transport = block.keys.get('transport');
  if (command === undefined || args === undefined || transport !== '"stdio"') return false;
  const parsedArgs = parseArray(args);
  return stringValue(command) === entry.command && parsedArgs !== undefined && parsedArgs.length === entry.args.length && parsedArgs.every((a, i) => a === entry.args[i]);
}

/** A single-line TOML array of strings, or undefined. */
function parseArray(raw: string): string[] | undefined {
  const m = /^\[(.*)\]$/.exec(raw.trim());
  if (!m) return undefined;
  const out: string[] = [];
  let at = 0;
  const s = m[1]!;
  while (at < s.length) {
    while (at < s.length && /[\s,]/.test(s[at]!)) at++;
    if (at >= s.length) break;
    if (s[at] === '"') {
      let end = at + 1;
      while (end < s.length) {
        if (s[end] === '\\') end += 2;
        else if (s[end] === '"') break;
        else end++;
      }
      if (s[end] !== '"') return undefined;
      try {
        out.push(JSON.parse(s.slice(at, end + 1)) as string);
      } catch {
        return undefined;
      }
      at = end + 1;
    } else if (s[at] === "'") {
      const end = s.indexOf("'", at + 1);
      if (end === -1) return undefined;
      out.push(s.slice(at + 1, end));
      at = end + 1;
    } else return undefined;
  }
  return out;
}

function newline(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function refuse(): never {
  throw new VibeTomlError('mcp_servers is written in a form this does not edit ([mcp_servers] table or an inline mcp_servers array): add or remove the [[mcp_servers]] entry named baton by hand.');
}

/** Adds or replaces the `[[mcp_servers]]` entry named `name`, changing nothing else. */
export function planVibeConfig(text: string | null, entry: VibeServer, name = 'baton'): VibeTomlEdit {
  const old = text ?? '';
  const nl = newline(old);
  const lines = linesOf(old);
  const found = blocks(lines);
  const mine = found.filter((b) => b.name === name);
  if (mine.length > 1) throw new VibeTomlError(`there is more than one [[mcp_servers]] entry named "${name}": Vibe refuses duplicate server names. Remove the extra one by hand.`);
  if (found.length === 0 && lines.some((l) => OTHER_MCP.test(l.text))) refuse();
  const table = blockText(entry, name, nl);
  const block = mine[0];
  if (block) {
    if (sameEntry(block, entry)) return { status: 'same', text: old };
    return { status: 'update', text: old.slice(0, block.start) + table + old.slice(block.end) };
  }
  let base = old;
  if (base.trim() !== '') {
    if (!base.endsWith('\n')) base += nl;
    if (!base.endsWith(nl + nl)) base += nl;
  } else base = '';
  return { status: 'add', text: base + table };
}

/** Takes the `[[mcp_servers]]` entry named `name` out (with its sub-tables), changing nothing else. */
export function removeVibeConfig(text: string | null, name = 'baton'): VibeTomlEdit {
  if (text === null) return { status: 'absent', text: '' };
  const nl = newline(text);
  const lines = linesOf(text);
  const mine = blocks(lines).filter((b) => b.name === name);
  if (mine.length === 0) {
    if (lines.some((l) => OTHER_MCP.test(l.text))) refuse();
    return { status: 'absent', text };
  }
  if (mine.length > 1) throw new VibeTomlError(`there is more than one [[mcp_servers]] entry named "${name}". Remove the extra one by hand.`);
  const block = mine[0]!;
  let before = text.slice(0, block.start);
  let after = text.slice(block.end);
  if ((before === '' || before.endsWith(nl + nl)) && after.startsWith(nl)) after = after.slice(nl.length);
  if (after.trim() === '' && before.endsWith(nl + nl)) before = before.replace(/(\r?\n)+$/, nl);
  return { status: 'remove', text: before + after };
}
