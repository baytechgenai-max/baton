// `baton mcp-config --client <c> --write / --remove` (src/connect.ts and its wiring in cli.ts): the
// edits to each client's own config file, always in a temporary HOME / APPDATA / XDG folder and a
// temporary project, never against a real config. The `claude` CLI is a fake (an object in
// process, or a script on a PATH that holds nothing else); the real one never runs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  CLIENTS,
  blankJsonComments,
  blankTrailingCommas,
  clineFiles,
  configFile,
  continueYaml,
  crushLiteral,
  entryFor,
  openCodeServersEntry,
  planJson,
  removeJson,
  rooFiles,
  sameEntry,
  runConnect,
  scanToml,
  type ClaudeCli,
  type Client,
  type ClineEditor,
  type ConnectInput,
  type RooEditor,
} from '../src/connect.js';
import { GOOSE_DESCRIPTION } from '../src/goose-yaml.js';
import { dshEntryLines, planDshPatch, removeDshPatch } from '../src/dsh-yaml.js';
import { programArgs } from './entry.js';

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Sandbox {
  root: string;
  home: string;
  project: string;
  env: Record<string, string>;
  input: ConnectInput;
}

function sandbox(client: Client = 'claude-code'): Sandbox {
  const root = mkdtempSync(path.join(os.tmpdir(), 'baton-connect-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  mkdirSync(home);
  mkdirSync(project);
  // Built from scratch: no CLAUDE_CONFIG_DIR, CODEX_HOME or GEMINI_CLI_HOME from the real environment.
  const env = { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config'), PATH: '' };
  const input: ConnectInput = {
    mcp: path.join(root, 'clone', 'code', 'dist', 'mcp.js'),
    agent: client,
    node: 'node',
    nodeAbsolute: path.join(root, 'node', 'bin', 'node'),
    project,
    platform: process.platform,
  };
  return { root, home, project, env, input };
}

const noClaude: ClaudeCli = {
  find: () => null,
  run: () => {
    throw new Error('the claude CLI must not run here');
  },
};

interface RunOptions {
  yes?: boolean;
  confirm?: ((q: string) => Promise<boolean>) | null;
  global?: boolean;
  vscodeFile?: 'root' | 'vscode';
  /** Cline: which settings file. Roo Code with global: which editor's storage. */
  editor?: ClineEditor;
  /** Replaces the sandbox's environment (Cline's CLINE_* variables). */
  env?: Record<string, string | undefined>;
  input?: ConnectInput;
  claude?: ClaudeCli;
}

async function run(s: Sandbox, client: Client, action: 'write' | 'remove', o: RunOptions = {}): Promise<{ code: number; out: string }> {
  let out = '';
  const code = await runConnect({
    action,
    client,
    yes: o.yes ?? true,
    global: o.global ?? false,
    ...(o.vscodeFile ? { vscodeFile: o.vscodeFile } : {}),
    ...(o.editor ? { editor: o.editor } : {}),
    input: o.input ?? s.input,
    home: s.home,
    env: o.env ?? s.env,
    confirm: o.confirm === undefined ? null : o.confirm,
    out: (t) => {
      out += t;
    },
    claude: o.claude ?? noClaude,
    now: () => new Date(2026, 11, 21, 3, 4, 5),
  });
  return { code, out };
}

const fileOf = (s: Sandbox, client: Client, global = false) => configFile(client, s.input, { home: s.home, env: s.env, global });
const rooFile = (s: Sandbox, editor?: RooEditor) => configFile('roo', s.input, { home: s.home, env: s.env, global: true, ...(editor ? { editor } : {}) });
const clineFile = (s: Sandbox, editor?: ClineEditor) => configFile('cline', s.input, { home: s.home, env: s.env, ...(editor ? { editor } : {}) });
const backups = (file: string) => (existsSync(path.dirname(file)) ? readdirSync(path.dirname(file)).filter((f) => f.startsWith(`${path.basename(file)}.baton-`) && f.endsWith('.bak')) : []);
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** The servers in a client's file, parsed (TOML values raw). */
function servers(client: Client, text: string): Record<string, unknown> {
  if (client === 'codex' || client === 'open-interpreter') {
    const out: Record<string, Record<string, string>> = {};
    for (const st of scanToml(text)) if (st.kind === 'kv' && st.path[0] === 'mcp_servers') (out[st.path[1]!] ??= {})[st.path[2]!] = st.value!;
    return out;
  }
  if (client === 'vibe') {
    // [[mcp_servers]] blocks: name -> its top-level keys as written.
    const out: Record<string, Record<string, string>> = {};
    let current: Record<string, string> | undefined;
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\[\[\s*mcp_servers\s*\]\]/.test(line)) {
        current = {};
        continue;
      }
      if (/^\s*\[/.test(line)) {
        current = undefined;
        continue;
      }
      if (!current) continue;
      const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      if (m[1] === 'name') out[String(JSON.parse(m[2]!))] = current;
      else current[m[1]!] = m[2]!;
    }
    return out;
  }
  const parsed = JSON.parse(blankTrailingCommas(blankJsonComments(text))) as Record<string, Record<string, unknown>>;
  return parsed[client === 'vscode' || client === 'codewhale' ? 'servers' : client === 'opencode' || client === 'kilo' || client === 'crush' || client === 'mimocode' ? 'mcp' : client === 'zed' ? 'context_servers' : client === 'freehand' ? 'mcp_servers' : 'mcpServers'] ?? {};
}

/** A file with another server, comments where the client allows them, odd indentation, and optionally a stale baton entry. */
function fixture(client: Client, stale: boolean): { text: string; keep: string[] } {
  const old = '"/old/place/code/dist/mcp.js", "--agent", "old"';
  switch (client) {
    case 'codex':
    case 'open-interpreter':
      return {
        text: `model = "gpt-5"\n\n# my servers\n[mcp_servers.other]\ncommand = "other-server"\nargs = ["--flag"]\n${stale ? `\n[mcp_servers.baton]\ncommand = "node"\nargs = [${old}]\n` : ''}`,
        keep: ['model = "gpt-5"', '# my servers', '[mcp_servers.other]\ncommand = "other-server"\nargs = ["--flag"]'],
      };
    case 'opencode':
    case 'kilo':
    case 'mimocode':
      // JSONC as OpenCode (and Kilo, MiMo Code) write it: trailing commas, comments, a $schema.
      return {
        text: `{\n    "$schema": "https://opencode.ai/config.json",\n    // kept: a comment at the top\n    "mcp": {\n        "other": { "type": "local", "command": ["other-server", "--flag"], }, /* kept: inline */\n${stale ? `        "baton": { "type": "local", "command": ["node", ${old}], "enabled": true },\n` : ''}    },\n}\n`,
        keep: ['    // kept: a comment at the top', '    "$schema": "https://opencode.ai/config.json",', '        "other": { "type": "local", "command": ["other-server", "--flag"], }, /* kept: inline */\n'],
      };
    case 'zed':
      // Zed's settings are JSONC: comments and trailing commas, the flat { command, args } entry.
      return {
        text: `// Zed settings\n{\n  "theme": "One Dark",\n  "context_servers": {\n    "other": {\n      "command": "other-server",\n      "args": ["--flag"],\n    }, // kept: after the other server\n${stale ? `    "baton": { "command": "node", "args": [${old}] },\n` : ''}  },\n  "agent": { "default_model": { "provider": "anthropic", "model": "claude-sonnet-4" } },\n}\n`,
        keep: ['// Zed settings', '  "theme": "One Dark",', '      "args": ["--flag"],\n    }, // kept: after the other server\n', '  "agent": { "default_model": { "provider": "anthropic", "model": "claude-sonnet-4" } },\n}\n'],
      };
    case 'crush':
      // Crush's crush.json is plain JSON (it checks it with json.Valid): no comments; a $schema, other settings, a stdio server.
      return {
        text: `{\n  "$schema": "https://charm.land/crush.json",\n  "options": { "debug": false },\n  "mcp": {\n    "other": { "type": "stdio", "command": "other-server", "args": ["--flag"], "timeout": 30 }${stale ? `,\n    "baton": { "type": "stdio", "command": "node", "args": [${old}] }` : ''}\n  }\n}\n`,
        keep: ['  "$schema": "https://charm.land/crush.json",', '  "options": { "debug": false },', '    "other": { "type": "stdio", "command": "other-server", "args": ["--flag"], "timeout": 30 }'],
      };
    case 'vibe':
      // Mistral Vibe's config.toml: [[mcp_servers]] entries, with comments of the person's own.
      return {
        text: `# kept: a comment at the top\nmodel = "x"\n\n[[mcp_servers]]\nname = "other"\ntransport = "stdio"\ncommand = "other-server"\nargs = ["--flag"]\n${stale ? `\n[[mcp_servers]]\nname = "baton"\ntransport = "stdio"\ncommand = "node"\nargs = [${old}]\n` : ''}`,
        keep: ['# kept: a comment at the top', 'model = "x"', '[[mcp_servers]]\nname = "other"\ntransport = "stdio"\ncommand = "other-server"\nargs = ["--flag"]'],
      };
    case 'forge':
      // Forge's .mcp.json: plain JSON (serde_json; McpConfig denies other top-level fields), "mcpServers", stdio { command, args, timeout?, disable? }.
      return {
        text: `{\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": ["--flag"],\n      "timeout": 60,\n      "disable": false\n    }${stale ? `,\n    "baton": {\n      "command": "node",\n      "args": [${old}]\n    }` : ''}\n  }\n}\n`,
        keep: ['      "command": "other-server",', '      "args": ["--flag"],', '      "timeout": 60,', '      "disable": false'],
      };
    case 'kimi':
      // Kimi CLI's mcp.json as `kimi mcp add` writes it (json.dumps, indent 2, non-ASCII kept, no newline at the end): plain JSON.
      return {
        text: `{\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": [\n        "--flag"\n      ],\n      "env": {\n        "NAME": "café"\n      }\n    }${stale ? `,\n    "baton": {\n      "command": "node",\n      "args": [${old}]\n    }` : ''}\n  }\n}`,
        keep: ['      "command": "other-server",', '        "NAME": "café"'],
      };
    case 'codewhale':
      // Codewhale's mcp.json: plain JSON, "servers" (its own spelling; "mcpServers" is the alias), stdio { command, args }.
      return {
        text: `{\n  "timeouts": { "connect_timeout": 30 },\n  "servers": {\n    "other": { "command": "other-server", "args": ["--flag"] }${stale ? `,\n    "baton": { "command": "node", "args": [${old}] }` : ''}\n  }\n}\n`,
        keep: ['  "timeouts": { "connect_timeout": 30 },', '    "other": { "command": "other-server", "args": ["--flag"] }'],
      };
    case 'freehand':
      // Freehand's config.json: plain JSON (read with json.loads), its other settings beside "mcp_servers" and a stdio server.
      return {
        text: `{\n "provider": "openai-responses",\n "model": "gpt-6.1-sol",\n "projects": {\n  "/p": "trusted"\n },\n "mcp_servers": {\n  "other": {\n   "command": "other-server",\n   "args": [\n    "--flag"\n   ],\n   "env": {\n    "NAME": "café"\n   }\n  }${stale ? `,\n  "baton": {\n   "command": "node",\n   "args": [${old}]\n  }` : ''}\n }\n}\n`,
        keep: [' "provider": "openai-responses",', ' "model": "gpt-6.1-sol",', ' "projects": {', '   "env": {', '    "NAME": "café"'],
      };
    case 'openhands':
      // The OpenHands CLI's mcp.json (fastmcp's MCPConfig): plain JSON, no comments, the user's `enabled` on a server.
      return {
        text: `{\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": [\n        "--flag"\n      ],\n      "transport": "stdio"\n    }${stale ? `,\n    "baton": {\n      "command": "node",\n      "args": [${old}]\n    }` : ''}\n  }\n}\n`,
        keep: ['      "command": "other-server",', '      "transport": "stdio"'],
      };
    case 'amazon-q':
      // Amazon Q's mcp.json: serde_json pretty JSON (indent 2, `{ command, args }`), plain JSON with no comments.
      return {
        text: `{\n  "mcpServers": {\n    "other": {\n      "type": "stdio",\n      "command": "other-server",\n      "args": ["--flag"],\n      "timeout": 120000,\n      "disabled": false\n    }${stale ? `,\n    "baton": {\n      "command": "node",\n      "args": [${old}]\n    }` : ''}\n  }\n}\n`,
        keep: ['      "command": "other-server",', '      "disabled": false'],
      };
    case 'codebuff':
      // Codebuff's ~/.agents/mcp.json: plain JSON (checked by zod), "mcpServers", entries { command, args, env? }.
      return {
        text: `{\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": ["--flag"],\n      "env": {\n        "NAME": "café"\n      }\n    }${stale ? `,\n    "baton": { "command": "node", "args": [${old}] }` : ''}\n  }\n}\n`,
        keep: ['      "command": "other-server",', '        "NAME": "café"'],
      };
    case 'deepcode':
      // Deep Code CLI's ~/.deepcode/settings.json: plain JSON (read with JSON.parse), an env block and other settings beside mcpServers.
      return {
        text: `{\n  "env": {\n    "MODEL": "deepseek-v4-pro",\n    "API_KEY": "sk-test-not-real"\n  },\n  "thinkingEnabled": true,\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": ["--flag"],\n      "env": { "NAME": "café" }\n    }${stale ? `,\n    "baton": {\n      "command": "node",\n      "args": [${old}]\n    }` : ''}\n  }\n}\n`,
        keep: ['  "env": {', '    "MODEL": "deepseek-v4-pro",', '    "API_KEY": "sk-test-not-real"', '  "thinkingEnabled": true,', '      "command": "other-server",', '      "env": { "NAME": "café" }'],
      };
    case 'omp':
      // oh-my-pi's ~/.omp/agent/mcp.json: plain JSON, mcpServers, a stdio entry with its explicit type.
      return {
        text: `{\n  "$schema": "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json",\n  "mcpServers": {\n    "other": { "type": "stdio", "command": "other-server", "args": ["--flag"] }${stale ? `,\n    "baton": { "type": "stdio", "command": "node", "args": [${old}] }` : ''}\n  }\n}\n`,
        keep: ['  "$schema": "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json",', '    "other": { "type": "stdio", "command": "other-server", "args": ["--flag"] }'],
      };
    case 'pi':
      // pi's mcp.json is plain JSON (read with JSON.parse): a $schema, another server with env.
      return {
        text: `{\n  "$schema": "https://pi.dev/schemas/mcp.schema.json",\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": ["--flag"],\n      "env": {\n        "NAME": "café"\n      }\n    }${stale ? `,\n    "baton": { "command": "node", "args": [${old}] }` : ''}\n  }\n}\n`,
        keep: ['  "$schema": "https://pi.dev/schemas/mcp.schema.json",', '      "command": "other-server",', '        "NAME": "café"'],
      };
    case 'droid':
      // Factory Droid CLI's mcp.json is JSONC (jsonc-parser: comments and trailing commas allowed and kept): other
      // settings, a comment at the top, a trailing comma and a stdio entry with its user's keys beside baton.
      return {
        text: `{\n  // kept: a comment at the top\n  "settings": { "model": "claude-sonnet-4-5", },\n  "mcpServers": {\n    "other": { "command": "other-server", "args": ["--flag"], "timeout": 30, },\n${stale ? `    "baton": { "command": "node", "args": [${old}] },\n` : ''}  },\n}\n`,
        keep: ['  // kept: a comment at the top\n', '  "settings": { "model": "claude-sonnet-4-5", },', '    "other": { "command": "other-server", "args": ["--flag"], "timeout": 30, },'],
      };
    case 'devin':
      // Devin CLI's mcp_config.local.json is JSONC (comments and trailing commas allowed and kept): other settings, a comment at the top, a trailing comma and a stdio entry with its user's keys beside baton.
      return {
        text: `{\n  // kept: a comment at the top\n  "settings": { "theme": "dark", },\n  "mcpServers": {\n    "other": { "command": "other-server", "args": ["--flag"], "disabled": true, },\n${stale ? `    "baton": { "command": "node", "args": [${old}] },\n` : ''}  },\n}\n`,
        keep: ['  // kept: a comment at the top\n', '  "settings": { "theme": "dark", },', '    "other": { "command": "other-server", "args": ["--flag"], "disabled": true, },'],
      };
    case 'jcode':
      // jcode's mcp.json is plain JSON (McpConfig::load_for_dir): another server with env beside baton.
      return {
        text: `{\n  "mcpServers": {\n    "other": {\n      "command": "other-server",\n      "args": ["--flag"],\n      "env": { "NAME": "café" }\n    }${stale ? `,\n    "baton": { "command": "node", "args": [${old}] }` : ''}\n  }\n}\n`,
        keep: ['      "command": "other-server",', '      "args": ["--flag"],', '      "env": { "NAME": "café" }'],
      };
    case 'vscode':
    case 'cursor':
    case 'copilot':
    case 'gemini':
    case 'qwen': {
      const key = client === 'vscode' ? 'servers' : 'mcpServers';
      return {
        text: `{\n    // kept: a comment at the top\n    "theme": "dark",\n    "${key}": {\n        "other": { "command": "other-server", "args": ["--flag"] } /* kept: inline */${stale ? `,\n        "baton": { "command": "node", "args": [${old}] }` : ''}\n    }\n}\n`,
        // The comment after the other server stays (on its line: a comma may come before it).
        keep: ['    // kept: a comment at the top', '    "theme": "dark",', '        "other": { "command": "other-server", "args": ["--flag"] }', ' /* kept: inline */'],
      };
    }
    default:
      return {
        text: `{\n    "numStartups": 3,\n    "mcpServers": {\n        "other": {\n            "command": "other-server",\n            "args": ["--flag"]\n        }${stale ? `,\n        "baton": {\n            "command": "node",\n            "args": [${old}]\n        }` : ''}\n    }\n}\n`,
        keep: ['    "numStartups": 3,', '        "other": {\n            "command": "other-server",\n            "args": ["--flag"]\n        }'],
      };
  }
}

function assertEntry(s: Sandbox, client: Client, text: string): void {
  const entry = entryFor(client, s.input);
  const got = servers(client, text).baton as Record<string, unknown> | undefined;
  assert.ok(got, `${client}: the baton entry is there`);
  if (client === 'codex' || client === 'open-interpreter') {
    const e = entry as { command: string; args: string[] };
    assert.equal(got.command, JSON.stringify(e.command));
    assert.equal(got.args, `[${e.args.map((a) => JSON.stringify(a)).join(', ')}]`);
  } else if (client === 'vibe') {
    const e = entry as { command: string; args: string[] };
    assert.equal(got.command, JSON.stringify(e.command));
    assert.equal(got.args, `[${e.args.map((a) => JSON.stringify(a)).join(', ')}]`);
    assert.equal(got.transport, '"stdio"');
  } else assert.deepEqual(got, entry);
}

// Claude Desktop does not run on every platform Node does. Continue (a YAML block file of Baton's own) and Goose (YAML, a
// config.yaml that must exist) have their own tests below.
const here = CLIENTS.filter((c) => (c !== 'claude-desktop' || ['darwin', 'win32', 'linux'].includes(process.platform)) && c !== 'continue' && c !== 'goose' && c !== 'dsh');

for (const client of here) {
  test(`${client}: a new file, then a re-run changes nothing, then --remove undoes it`, async () => {
    const s = sandbox(client);
    const file = fileOf(s, client);
    const first = await run(s, client, 'write');
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /^\+.*baton/m, 'the diff is shown');
    const written = readFileSync(file, 'utf8');
    assertEntry(s, client, written);
    assert.deepEqual(backups(file), [], 'nothing to back up for a new file');

    const again = await run(s, client, 'write');
    assert.equal(again.code, 0);
    assert.match(again.out, /nothing to change/);
    assert.equal(readFileSync(file, 'utf8'), written, 'a re-run leaves the file as it was');
    assert.deepEqual(backups(file), [], 'and makes no backup');

    const removed = await run(s, client, 'remove');
    assert.equal(removed.code, 0, removed.out);
    assert.equal(servers(client, readFileSync(file, 'utf8')).baton, undefined);
    assert.equal(backups(file).length, 1, 'the remove backed up the file first');
    assert.match((await run(s, client, 'remove')).out, /nothing to remove/);
  });

  test(`${client}: other servers, comments and indentation are kept; a backup is made; --remove gives the file back byte for byte`, async () => {
    const s = sandbox(client);
    const file = fileOf(s, client);
    const { text, keep } = fixture(client, false);
    put(file, text);
    const { code, out } = await run(s, client, 'write');
    assert.equal(code, 0, out);
    const written = readFileSync(file, 'utf8');
    assertEntry(s, client, written);
    for (const k of keep) assert.ok(written.includes(k), `${client} keeps ${JSON.stringify(k)}`);
    const [copy, ...more] = backups(file);
    assert.equal(more.length, 0);
    assert.match(copy!, /\.baton-20261221-030405\.bak$/);
    assert.equal(readFileSync(path.join(path.dirname(file), copy!), 'utf8'), text, 'the backup is the original');
    assert.match(out, /Backed up the original to /);

    assert.match((await run(s, client, 'write')).out, /nothing to change/);
    assert.equal(readFileSync(file, 'utf8'), written);

    assert.equal((await run(s, client, 'remove')).code, 0);
    assert.equal(readFileSync(file, 'utf8'), text, `${client}: --remove gives back the file byte for byte`);
  });

  test(`${client}: a stale baton entry is replaced, nothing else changes`, async () => {
    const s = sandbox(client);
    const file = fileOf(s, client);
    const { text, keep } = fixture(client, true);
    put(file, text);
    const { code, out } = await run(s, client, 'write');
    assert.equal(code, 0, out);
    assert.match(out, /^Update the baton entry/m);
    const written = readFileSync(file, 'utf8');
    assertEntry(s, client, written);
    assert.ok(!written.includes('/old/place/'), 'the old path is gone');
    for (const k of keep) assert.ok(written.includes(k), `${client} keeps ${JSON.stringify(k)}`);
    assert.deepEqual(Object.keys(servers(client, written)).sort(), ['baton', 'other']);
  });

  test(`${client}: a file that does not parse is refused and left alone`, async () => {
    const s = sandbox(client);
    const file = fileOf(s, client);
    const broken = client === 'codex' || client === 'open-interpreter' ? '[mcp_servers.other\ncommand = "x"\n' : client === 'vibe' ? '[mcp_servers]\nother = { command = "x" }\n' : '{ "mcpServers": { "other": { "command": "x", } \n';
    put(file, broken);
    for (const action of ['write', 'remove'] as const) {
      const { code, out } = await run(s, client, action);
      assert.equal(code, 1, out);
      assert.match(out, client === 'vibe' ? /mcp_servers is written in a form this does not edit/ : /not valid (JSON|TOML)/);
      assert.match(out, /Nothing changed/);
    }
    assert.equal(readFileSync(file, 'utf8'), broken);
    assert.deepEqual(backups(file), []);
  });

  test(`${client}: with no terminal and no --yes nothing is written; "no" changes nothing; "yes" writes`, async () => {
    const s = sandbox(client);
    const file = fileOf(s, client);
    const none = await run(s, client, 'write', { yes: false, confirm: null });
    assert.equal(none.code, 1);
    assert.match(none.out, /Nothing written: this is not a terminal/);
    assert.match(none.out, /^\+.*baton/m, 'the change is still shown');
    assert.ok(!existsSync(file), 'no file was created');

    const { text } = fixture(client, false);
    put(file, text);
    assert.equal((await run(s, client, 'write', { yes: false, confirm: null })).code, 1);
    assert.equal(readFileSync(file, 'utf8'), text);
    const questions: string[] = [];
    const no = await run(s, client, 'write', { yes: false, confirm: async (q) => (questions.push(q), false) });
    assert.equal(no.code, 0);
    assert.match(no.out, /Nothing changed/);
    assert.equal(readFileSync(file, 'utf8'), text);
    assert.deepEqual(backups(file), []);
    assert.match(questions[0]!, /Write this change to .*\? \[y\/N\]/);

    assert.equal((await run(s, client, 'write', { yes: false, confirm: async () => true })).code, 0);
    assertEntry(s, client, readFileSync(file, 'utf8'));
    assert.equal(backups(file).length, 1);
  });
}

test('the files are where each client reads them, inside the temporary HOME, APPDATA, XDG folder and project', () => {
  const s = sandbox();
  const opts = { home: '/h', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming', XDG_CONFIG_HOME: '/h/.xdg' } };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  const linux = { platform: 'linux' as const, project: '/p' };
  assert.equal(configFile('claude-desktop', mac, opts), '/h/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(configFile('claude-desktop', win, opts), 'C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
  assert.equal(configFile('claude-desktop', linux, opts), '/h/.xdg/Claude/claude_desktop_config.json');
  assert.equal(configFile('claude-desktop', linux, { home: '/h', env: {} }), '/h/.config/Claude/claude_desktop_config.json');
  assert.equal(configFile('claude-desktop', linux, { home: '/h', env: { XDG_CONFIG_HOME: 'relative' } }), '/h/.config/Claude/claude_desktop_config.json', 'a relative XDG_CONFIG_HOME is ignored');
  assert.equal(configFile('claude-code', mac, opts), '/p/.mcp.json', 'the project file, as the printed snippet says');
  assert.equal(configFile('claude-code', mac, { ...opts, global: true }), '/h/.claude.json');
  assert.equal(configFile('claude-code', mac, { ...opts, global: true, env: { CLAUDE_CONFIG_DIR: '/c' } }), '/c/.claude.json');
  assert.equal(configFile('codex', mac, opts), '/h/.codex/config.toml');
  assert.equal(configFile('codex', mac, { ...opts, env: { CODEX_HOME: '/x' } }), '/x/config.toml');
  // Open Interpreter: ~/.openinterpreter/config.toml, $INTERPRETER_HOME as given (relative from the project); CODEX_HOME is ignored.
  assert.equal(configFile('open-interpreter', mac, opts), path.posix.join('/h', '.openinterpreter', 'config.toml'));
  assert.equal(configFile('open-interpreter', mac, { ...opts, env: { INTERPRETER_HOME: '/oi' } }), path.posix.join('/oi', 'config.toml'));
  assert.equal(configFile('open-interpreter', linux, { ...opts, env: { INTERPRETER_HOME: 'rel/oi' } }), path.posix.join('/p', 'rel', 'oi', 'config.toml'));
  assert.equal(configFile('open-interpreter', mac, { ...opts, env: { CODEX_HOME: '/x' } }), path.posix.join('/h', '.openinterpreter', 'config.toml'), 'CODEX_HOME is ignored');
  assert.equal(configFile('open-interpreter', mac, { ...opts, env: {}, global: true }), path.posix.join('/h', '.openinterpreter', 'config.toml'), 'one file for every project');
  assert.equal(configFile('open-interpreter', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.openinterpreter', 'config.toml'));
  assert.equal(configFile('open-interpreter', win, { home: 'C:\\Users\\u', env: { INTERPRETER_HOME: 'D:\\oi' } }), path.win32.join('D:\\oi', 'config.toml'));
  assert.equal(configFile('cursor', mac, opts), '/p/.cursor/mcp.json');
  assert.equal(configFile('cursor', mac, { ...opts, global: true }), '/h/.cursor/mcp.json');
  assert.equal(configFile('vscode', mac, opts), '/p/.vscode/mcp.json');
  assert.equal(configFile('vscode', mac, { ...opts, vscodeFile: 'root' }), '/p/.mcp.json');
  assert.equal(configFile('vscode', mac, { ...opts, vscodeFile: 'vscode' }), '/p/.vscode/mcp.json');
  assert.equal(configFile('vscode', win, { ...opts, vscodeFile: 'root' }), 'C:\\p\\.mcp.json');
  assert.equal(configFile('copilot', mac, opts), '/h/.copilot/mcp-config.json');
  assert.equal(configFile('copilot', mac, { ...opts, env: { COPILOT_HOME: '/cp' } }), '/cp/mcp-config.json');
  assert.equal(configFile('copilot', win, { home: 'C:\\Users\\u', env: {} }), 'C:\\Users\\u\\.copilot\\mcp-config.json');
  assert.equal(configFile('copilot', win, { home: 'C:\\Users\\u', env: { COPILOT_HOME: 'D:\\cp' } }), 'D:\\cp\\mcp-config.json');
  assert.equal(configFile('gemini', mac, opts), '/h/.gemini/settings.json');
  assert.equal(configFile('gemini', mac, { ...opts, env: { GEMINI_CLI_HOME: '/g' } }), '/g/.gemini/settings.json');
  // Crush: its global crush.json in ~/.config/crush (Windows too), $XDG_CONFIG_HOME/crush, or $CRUSH_GLOBAL_CONFIG; one file for every project.
  assert.equal(configFile('crush', mac, { home: '/h', env: {} }), path.posix.join('/h', '.config', 'crush', 'crush.json'));
  assert.equal(configFile('crush', linux, opts), path.posix.join('/h/.xdg', 'crush', 'crush.json'));
  assert.equal(configFile('crush', mac, { home: '/h', env: { CRUSH_GLOBAL_CONFIG: '/cc', XDG_CONFIG_HOME: '/x' } }), path.posix.join('/cc', 'crush.json'));
  assert.equal(configFile('crush', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.config', 'crush', 'crush.json'), 'one file for every project');
  assert.equal(configFile('crush', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.config', 'crush', 'crush.json'));
  assert.equal(configFile('crush', win, { home: 'C:\\Users\\u', env: { CRUSH_GLOBAL_CONFIG: 'D:\\cc' } }), path.win32.join('D:\\cc', 'crush.json'));
  // Kimi CLI: <share>/mcp.json, <share> being $KIMI_SHARE_DIR as given (no ~; relative from the project) or ~/.kimi; one file for every project.
  assert.equal(configFile('kimi', mac, { home: '/h', env: {} }), path.posix.join('/h', '.kimi', 'mcp.json'));
  assert.equal(configFile('kimi', linux, { home: '/h', env: { KIMI_SHARE_DIR: '/k' } }), path.posix.join('/k', 'mcp.json'));
  assert.equal(configFile('kimi', linux, { home: '/h', env: { KIMI_SHARE_DIR: 'rel/k' } }), path.posix.join('/p', 'rel', 'k', 'mcp.json'));
  assert.equal(configFile('kimi', mac, { home: '/h', env: { KIMI_SHARE_DIR: '~/k' } }), path.posix.join('/p', '~', 'k', 'mcp.json'), 'no ~ expansion');
  assert.equal(configFile('kimi', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.kimi', 'mcp.json'), 'one file for every project');
  assert.equal(configFile('kimi', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.kimi', 'mcp.json'));
  assert.equal(configFile('kimi', win, { home: 'C:\\Users\\u', env: { KIMI_SHARE_DIR: 'D:\\k' } }), path.win32.join('D:\\k', 'mcp.json'));
  assert.equal(configFile('kimi', win, { home: 'C:\\Users\\u', env: { KIMI_SHARE_DIR: 'k' } }), path.win32.join('C:\\p', 'k', 'mcp.json'));
  // Mistral Vibe: <VIBE_HOME>/config.toml, VIBE_HOME being $VIBE_HOME (a leading ~ expanded, a relative path from the project) or ~/.vibe; one file for every project.
  assert.equal(configFile('vibe', mac, { home: '/h', env: {} }), path.posix.join('/h', '.vibe', 'config.toml'));
  assert.equal(configFile('vibe', linux, { home: '/h', env: { VIBE_HOME: '/v' } }), path.posix.join('/v', 'config.toml'));
  assert.equal(configFile('vibe', linux, { home: '/h', env: { VIBE_HOME: 'rel/v' } }), path.posix.join('/p', 'rel', 'v', 'config.toml'));
  assert.equal(configFile('vibe', mac, { home: '/h', env: { VIBE_HOME: '~/v' } }), path.posix.join('/h', 'v', 'config.toml'), '~ expanded');
  assert.equal(configFile('vibe', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.vibe', 'config.toml'), 'one file for every project');
  assert.equal(configFile('vibe', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.vibe', 'config.toml'));
  assert.equal(configFile('vibe', win, { home: 'C:\\Users\\u', env: { VIBE_HOME: 'D:\\v' } }), path.win32.join('D:\\v', 'config.toml'));
  assert.equal(configFile('vibe', win, { home: 'C:\\Users\\u', env: { VIBE_HOME: 'v' } }), path.win32.join('C:\\p', 'v', 'config.toml'));
  // Codewhale: ~/.codewhale/mcp.json; CODEWHALE_HOME (absolute, ~ expanded; relative ignored) moves the home, CODEWHALE_MCP_CONFIG
  // (or the legacy DEEPSEEK_MCP_CONFIG) an absolute file names the file itself; legacy ~/.deepseek/mcp.json when the primary is missing.
  assert.equal(configFile('codewhale', mac, { home: '/h', env: {} }), path.posix.join('/h', '.codewhale', 'mcp.json'));
  assert.equal(configFile('codewhale', linux, { home: '/h', env: { CODEWHALE_HOME: '/c' } }), '/c/mcp.json');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_HOME: '~/cw' } }), path.posix.join('/h', 'cw', 'mcp.json'));
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_HOME: 'rel/cw' } }), path.posix.join('/h', '.codewhale', 'mcp.json'), 'relative refused');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_MCP_CONFIG: '/m/mcp.json' } }), '/m/mcp.json');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_MCP_CONFIG: '~/m/mcp.json' } }), path.posix.join('/h', 'm', 'mcp.json'));
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_MCP_CONFIG: 'rel/mcp.json' } }), path.posix.join('/h', '.codewhale', 'mcp.json'), 'relative falls back');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { DEEPSEEK_MCP_CONFIG: '/d/mcp.json' } }), '/d/mcp.json');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_MCP_CONFIG: '/m/mcp.json', DEEPSEEK_MCP_CONFIG: '/d/mcp.json' } }), '/m/mcp.json');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.codewhale', 'mcp.json'), 'one file for every project');
  assert.equal(configFile('codewhale', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.codewhale', 'mcp.json'));
  assert.equal(configFile('codewhale', win, { home: 'C:\\Users\\u', env: { CODEWHALE_HOME: 'D:\\cw' } }), 'D:\\cw\\mcp.json');
  assert.equal(configFile('codewhale', win, { home: 'C:\\Users\\u', env: { CODEWHALE_HOME: '~\\cw' } }), path.win32.join('C:\\Users\\u', 'cw', 'mcp.json'));
  assert.equal(configFile('codewhale', win, { home: 'C:\\Users\\u', env: { CODEWHALE_MCP_CONFIG: 'D:\\m.json' } }), 'D:\\m.json');
  const hasFile = (...files: string[]) => (f: string) => files.includes(f);
  assert.equal(configFile('codewhale', mac, { home: '/h', env: {}, exists: hasFile('/h/.deepseek/mcp.json') }), path.posix.join('/h', '.deepseek', 'mcp.json'), 'legacy file in use');
  assert.equal(configFile('codewhale', mac, { home: '/h', env: {}, exists: hasFile('/h/.deepseek/mcp.json', '/h/.codewhale/mcp.json') }), path.posix.join('/h', '.codewhale', 'mcp.json'));
  assert.equal(configFile('codewhale', mac, { home: '/h', env: { CODEWHALE_HOME: '/c' }, exists: hasFile('/h/.deepseek/mcp.json') }), '/c/mcp.json', 'explicit home: no legacy');
  // Freehand: <home>/config.json, <home> being $FREEHAND_HOME as given (no ~; relative from the project) or ~/.freehand; one file for every project.
  assert.equal(configFile('freehand', mac, { home: '/h', env: {} }), path.posix.join('/h', '.freehand', 'config.json'));
  assert.equal(configFile('freehand', linux, { home: '/h', env: { FREEHAND_HOME: '/f' } }), path.posix.join('/f', 'config.json'));
  assert.equal(configFile('freehand', linux, { home: '/h', env: { FREEHAND_HOME: 'rel/f' } }), path.posix.join('/p', 'rel', 'f', 'config.json'));
  assert.equal(configFile('freehand', mac, { home: '/h', env: { FREEHAND_HOME: '~/f' } }), path.posix.join('/p', '~', 'f', 'config.json'), 'no ~ expansion');
  assert.equal(configFile('freehand', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.freehand', 'config.json'), 'one file for every project');
  assert.equal(configFile('freehand', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.freehand', 'config.json'));
  assert.equal(configFile('freehand', win, { home: 'C:\\Users\\u', env: { FREEHAND_HOME: 'D:\\f' } }), path.win32.join('D:\\f', 'config.json'));
  assert.equal(configFile('freehand', win, { home: 'C:\\Users\\u', env: { FREEHAND_HOME: 'f' } }), path.win32.join('C:\\p', 'f', 'config.json'));
  // Forge: <base>/.mcp.json (its user scope): $FORGE_CONFIG (a path, relative from the project), else legacy ~/forge if it exists, else ~/.forge; one file for every project.
  assert.equal(configFile('forge', mac, { home: '/h', env: {} }), path.posix.join('/h', '.forge', '.mcp.json'));
  assert.equal(configFile('forge', linux, { home: '/h', env: { FORGE_CONFIG: '/fc' } }), path.posix.join('/fc', '.mcp.json'));
  assert.equal(configFile('forge', linux, { home: '/h', env: { FORGE_CONFIG: 'rel/forge' } }), path.posix.join('/p', 'rel', 'forge', '.mcp.json'));
  assert.equal(configFile('forge', mac, { home: '/h', env: { FORGE_CONFIG: '/fc', BATON_FORGE_DIR: '/bf' } }), path.posix.join('/bf', '.mcp.json'), 'Baton\'s own override wins');
  assert.equal(configFile('forge', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.forge', '.mcp.json'), 'one file for every project');
  assert.equal(configFile('forge', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.forge', '.mcp.json'));
  assert.equal(configFile('forge', win, { home: 'C:\\Users\\u', env: { FORGE_CONFIG: 'D:\\forge' } }), path.win32.join('D:\\forge', '.mcp.json'));
  assert.equal(configFile('forge', win, { home: 'C:\\Users\\u', env: { FORGE_CONFIG: 'rel' } }), path.win32.join('C:\\p', 'rel', '.mcp.json'));
  // OpenHands: <persistence>/mcp.json, <persistence> being $OPENHANDS_PERSISTENCE_DIR as given (relative from the project) or ~/.openhands; one file for every project.
  assert.equal(configFile('openhands', mac, { home: '/h', env: {} }), path.posix.join('/h', '.openhands', 'mcp.json'));
  assert.equal(configFile('openhands', linux, { home: '/h', env: { OPENHANDS_PERSISTENCE_DIR: '/o' } }), path.posix.join('/o', 'mcp.json'));
  assert.equal(configFile('openhands', linux, { home: '/h', env: { OPENHANDS_PERSISTENCE_DIR: 'rel/o' } }), path.posix.join('/p', 'rel', 'o', 'mcp.json'));
  assert.equal(configFile('openhands', mac, { home: '/h', env: { OPENHANDS_PERSISTENCE_DIR: '~/o' } }), path.posix.join('/p', '~', 'o', 'mcp.json'), 'no ~ expansion');
  assert.equal(configFile('openhands', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.openhands', 'mcp.json'), 'one file for every project');
  assert.equal(configFile('openhands', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.openhands', 'mcp.json'));
  assert.equal(configFile('openhands', win, { home: 'C:\\Users\\u', env: { OPENHANDS_PERSISTENCE_DIR: 'D:\\o' } }), path.win32.join('D:\\o', 'mcp.json'));
  assert.equal(configFile('openhands', win, { home: 'C:\\Users\\u', env: { OPENHANDS_PERSISTENCE_DIR: 'o' } }), path.win32.join('C:\\p', 'o', 'mcp.json'));
  // Amazon Q Developer CLI: ~/.aws/amazonq/mcp.json (its global MCP config); one file for every project.
  assert.equal(configFile('amazon-q', mac, { home: '/h', env: {} }), path.posix.join('/h', '.aws', 'amazonq', 'mcp.json'));
  assert.equal(configFile('amazon-q', linux, { home: '/h', env: {} }), path.posix.join('/h', '.aws', 'amazonq', 'mcp.json'));
  assert.equal(configFile('amazon-q', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.aws', 'amazonq', 'mcp.json'), 'one file for every project');
  assert.equal(configFile('amazon-q', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.aws', 'amazonq', 'mcp.json'));
  // Codebuff: the user's ~/.agents/mcp.json, the same file on every platform; one file for every project.
  assert.equal(configFile('codebuff', mac, { home: '/h', env: {} }), path.posix.join('/h', '.agents', 'mcp.json'));
  assert.equal(configFile('codebuff', linux, opts), path.posix.join('/h', '.agents', 'mcp.json'));
  assert.equal(configFile('codebuff', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.agents', 'mcp.json'), 'one file for every project');
  assert.equal(configFile('codebuff', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.agents', 'mcp.json'));
  assert.equal(configFile('codebuff', win, { home: 'C:\\Users\\u', env: { FREEBUFF_CONFIG_DIR: 'D:\\m' } }), path.win32.join('C:\\Users\\u', '.agents', 'mcp.json'), 'the config dir is not the MCP file');
  // Deep Code CLI: ~/.deepcode/settings.json; BATON_DEEPCODE_DIR (Baton's own) replaces ~/.deepcode; one file for every project.
  assert.equal(configFile('deepcode', mac, { home: '/h', env: {} }), path.posix.join('/h', '.deepcode', 'settings.json'));
  assert.equal(configFile('deepcode', linux, { home: '/h', env: { BATON_DEEPCODE_DIR: '/d' } }), path.posix.join('/d', 'settings.json'));
  assert.equal(configFile('deepcode', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.deepcode', 'settings.json'), 'one file for every project');
  assert.equal(configFile('deepcode', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.deepcode', 'settings.json'));
  // MiMo Code (an OpenCode fork): mimocode.json in the project (or the first of mimocode.jsonc / .mimocode/mimocode.json(.c) there),
  // and --global in ~/.config/mimocode/mimocode.jsonc on every platform, or $MIMOCODE_HOME/config when MIMOCODE_HOME is absolute.
  const existing = (...files: string[]) => (f: string) => files.includes(f);
  assert.equal(configFile('mimocode', mac, { home: '/h', env: {} }), '/p/mimocode.json');
  assert.equal(configFile('mimocode', linux, { home: '/h', env: {}, exists: existing('/p/mimocode.jsonc') }), '/p/mimocode.jsonc');
  assert.equal(configFile('mimocode', linux, { home: '/h', env: {}, exists: existing('/p/mimocode.jsonc', '/p/mimocode.json') }), '/p/mimocode.json');
  assert.equal(configFile('mimocode', linux, { home: '/h', env: {}, exists: existing('/p/.mimocode/mimocode.json') }), '/p/.mimocode/mimocode.json');
  assert.equal(configFile('mimocode', mac, { home: '/h', env: {}, global: true }), '/h/.config/mimocode/mimocode.jsonc');
  assert.equal(configFile('mimocode', linux, { home: '/h', env: { XDG_CONFIG_HOME: '/x' }, global: true }), '/x/mimocode/mimocode.jsonc');
  assert.equal(configFile('mimocode', linux, { home: '/h', env: { MIMOCODE_HOME: '/m' }, global: true }), '/m/config/mimocode.jsonc');
  assert.equal(configFile('mimocode', linux, { home: '/h', env: { MIMOCODE_HOME: 'rel' }, global: true }), '/h/.config/mimocode/mimocode.jsonc', 'a relative MIMOCODE_HOME is refused by MiMo Code');
  assert.equal(configFile('mimocode', win, { home: 'C:\\Users\\u', env: {} }), 'C:\\p\\mimocode.json');
  assert.equal(configFile('mimocode', win, { home: 'C:\\Users\\u', env: {}, global: true }), path.win32.join('C:\\Users\\u', '.config', 'mimocode', 'mimocode.jsonc'));
  assert.equal(configFile('mimocode', win, { home: 'C:\\Users\\u', env: { MIMOCODE_HOME: 'D:\\m' }, global: true }), path.win32.join('D:\\m', 'config', 'mimocode.jsonc'));
  // oh-my-pi: <agent dir>/mcp.json, agent dir ~/.omp/agent (<PI_CONFIG_DIR or .omp>), PI_CODING_AGENT_DIR, a named profile's
  // agent folder (OMP_PROFILE, else PI_PROFILE; empty or default is none); one file for every project.
  assert.equal(configFile('omp', mac, { home: '/h', env: {} }), path.posix.join('/h', '.omp', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', linux, { home: '/h', env: { PI_CONFIG_DIR: '.omp-alt' } }), path.posix.join('/h', '.omp-alt', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', linux, { home: '/h', env: { PI_CODING_AGENT_DIR: '/c/a' } }), path.posix.join('/c', 'a', 'mcp.json'));
  assert.equal(configFile('omp', linux, { home: '/h', env: { PI_CODING_AGENT_DIR: 'rel/agent' } }), path.posix.join('/p', 'rel', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', linux, { home: '/h', env: { OMP_PROFILE: 'work', PI_CODING_AGENT_DIR: '/c/a' } }), path.posix.join('/h', '.omp', 'profiles', 'work', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', linux, { home: '/h', env: { PI_PROFILE: 'work' } }), path.posix.join('/h', '.omp', 'profiles', 'work', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', linux, { home: '/h', env: { OMP_PROFILE: '', PI_PROFILE: 'work' } }), path.posix.join('/h', '.omp', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.omp', 'agent', 'mcp.json'), 'one file for every project');
  assert.equal(configFile('omp', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.omp', 'agent', 'mcp.json'));
  assert.equal(configFile('omp', win, { home: 'C:\\Users\\u', env: { PI_CONFIG_DIR: '.omp-alt', OMP_PROFILE: 'p' } }), path.win32.join('C:\\Users\\u', '.omp-alt', 'profiles', 'p', 'agent', 'mcp.json'));
  // pi: the project's .pi/mcp.json by default; --global the agent dir's mcp.json ($PI_CODING_AGENT_DIR, ~ expanded, a relative one from the project), else ~/.pi/agent.
  assert.equal(configFile('pi', mac, opts), path.posix.join('/p', '.pi', 'mcp.json'));
  assert.equal(configFile('pi', mac, { ...opts, global: true }), path.posix.join('/h', '.pi', 'agent', 'mcp.json'));
  assert.equal(configFile('pi', linux, { ...opts, global: true, env: { PI_CODING_AGENT_DIR: '/pd' } }), path.posix.join('/pd', 'mcp.json'));
  assert.equal(configFile('pi', mac, { ...opts, global: true, env: { PI_CODING_AGENT_DIR: '~/pd' } }), path.posix.join('/h', 'pd', 'mcp.json'));
  assert.equal(configFile('pi', mac, { ...opts, global: true, env: { PI_CODING_AGENT_DIR: 'rel/pd' } }), path.posix.join('/p', 'rel', 'pd', 'mcp.json'));
  assert.equal(configFile('pi', win, opts), path.win32.join('C:\\p', '.pi', 'mcp.json'));
  assert.equal(configFile('pi', win, { home: 'C:\\Users\\u', env: {}, global: true }), path.win32.join('C:\\Users\\u', '.pi', 'agent', 'mcp.json'));
  assert.equal(configFile('pi', win, { home: 'C:\\Users\\u', env: { PI_CODING_AGENT_DIR: '~\\pd' }, global: true }), path.win32.join('C:\\Users\\u', 'pd', 'mcp.json'));
  assert.equal(configFile('pi', win, { ...opts, global: true, env: { PI_CODING_AGENT_DIR: 'D:\\pd' } }), path.win32.join('D:\\pd', 'mcp.json'));
  // jcode: the project's .jcode/mcp.json by default; --global the home's mcp.json ($JCODE_HOME, else ~/.jcode; BATON_JCODE_DIR replaces it).
  assert.equal(configFile('jcode', mac, opts), path.posix.join('/p', '.jcode', 'mcp.json'));
  assert.equal(configFile('jcode', mac, { ...opts, global: true }), path.posix.join('/h', '.jcode', 'mcp.json'));
  assert.equal(configFile('jcode', linux, { ...opts, global: true, env: { JCODE_HOME: '/jh' } }), path.posix.join('/jh', 'mcp.json'));
  assert.equal(configFile('jcode', linux, { ...opts, global: true, env: { JCODE_HOME: 'rel/jh' } }), path.posix.join('/p', 'rel', 'jh', 'mcp.json'));
  assert.equal(configFile('jcode', mac, { ...opts, global: true, env: { JCODE_HOME: '/jh', BATON_JCODE_DIR: '/b' } }), path.posix.join('/b', 'mcp.json'));
  assert.equal(configFile('jcode', win, opts), path.win32.join('C:\\p', '.jcode', 'mcp.json'));
  assert.equal(configFile('jcode', win, { home: 'C:\\Users\\u', env: {}, global: true }), path.win32.join('C:\\Users\\u', '.jcode', 'mcp.json'));
  assert.equal(configFile('jcode', win, { ...opts, global: true, env: { JCODE_HOME: 'D:\\jh' } }), path.win32.join('D:\\jh', 'mcp.json'));
  // DeepSeek Harness: the home patch layer $DSH_HOME/cordis.patch.yml (default ~/.dsh/cordis.patch.yml); one file for every profile.
  assert.equal(configFile('dsh', mac, { home: '/h', env: {} }), path.posix.join('/h', '.dsh', 'cordis.patch.yml'));
  assert.equal(configFile('dsh', linux, { home: '/h', env: { DSH_HOME: '/dsh' } }), path.posix.join('/dsh', 'cordis.patch.yml'));
  assert.equal(configFile('dsh', linux, { home: '/h', env: { DSH_HOME: '  ' } }), path.posix.join('/h', '.dsh', 'cordis.patch.yml'), 'blank DSH_HOME is unset');
  assert.equal(configFile('dsh', linux, { home: '/h', env: { DSH_HOME: '~/d' } }), path.posix.join('/h', 'd', 'cordis.patch.yml'));
  assert.equal(configFile('dsh', linux, { home: '/h', env: { DSH_HOME: 'rel/d' } }), path.posix.join('/p', 'rel', 'd', 'cordis.patch.yml'), 'a relative DSH_HOME is from the cwd');
  assert.equal(configFile('dsh', mac, { home: '/h', env: {}, global: true }), path.posix.join('/h', '.dsh', 'cordis.patch.yml'), 'one file for every profile');
  assert.equal(configFile('dsh', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.dsh', 'cordis.patch.yml'));
  assert.equal(configFile('dsh', win, { home: 'C:\\Users\\u', env: { DSH_HOME: 'D:\\dsh' } }), path.win32.join('D:\\dsh', 'cordis.patch.yml'));
  // Qwen Code: ~/.qwen/settings.json; QWEN_HOME replaces ~/.qwen itself (~ is the home folder, a relative one is from the project).
  assert.equal(configFile('qwen', mac, opts), path.posix.join('/h', '.qwen', 'settings.json'));
  assert.equal(configFile('qwen', linux, { ...opts, env: { QWEN_HOME: '/q' } }), path.posix.join('/q', 'settings.json'));
  assert.equal(configFile('qwen', mac, { ...opts, env: { QWEN_HOME: '~/qh' } }), path.posix.join('/h', 'qh', 'settings.json'));
  assert.equal(configFile('qwen', mac, { ...opts, env: { QWEN_HOME: 'rel/q' } }), path.posix.join('/p', 'rel', 'q', 'settings.json'));
  assert.equal(configFile('qwen', mac, { ...opts, global: true }), path.posix.join('/h', '.qwen', 'settings.json'), 'one file for every project');
  assert.equal(configFile('qwen', win, { home: 'C:\\Users\\u', env: {} }), path.win32.join('C:\\Users\\u', '.qwen', 'settings.json'));
  assert.equal(configFile('qwen', win, { home: 'C:\\Users\\u', env: { QWEN_HOME: 'D:\\qh' } }), path.win32.join('D:\\qh', 'settings.json'));
  assert.equal(configFile('qwen', win, { home: 'C:\\Users\\u', env: { QWEN_HOME: '~\\qh' } }), path.win32.join('C:\\Users\\u', 'qh', 'settings.json'));
  assert.equal(configFile('qwen', win, { home: 'C:\\Users\\u', env: { QWEN_HOME: 'q' } }), path.win32.join('C:\\p', 'q', 'settings.json'));
  // OpenCode: like Cursor, the project's file, or with --global the XDG config folder (on every platform).
  assert.equal(configFile('opencode', mac, opts), '/p/opencode.json');
  assert.equal(configFile('opencode', mac, { ...opts, global: true }), '/h/.xdg/opencode/opencode.json');
  assert.equal(configFile('opencode', mac, { home: '/h', env: {}, global: true }), '/h/.config/opencode/opencode.json');
  assert.equal(configFile('opencode', mac, { home: '/h', env: { XDG_CONFIG_HOME: '/x', OPENCODE_CONFIG_DIR: '/oc' }, global: true }), '/oc/opencode.json');
  assert.equal(configFile('opencode', mac, { home: '/h', env: { OPENCODE_CONFIG_DIR: '/oc' } }), '/p/opencode.json', 'the project file does not move');
  assert.equal(configFile('opencode', win, { home: 'C:\\Users\\u', env: {} }), 'C:\\p\\opencode.json');
  assert.equal(configFile('opencode', win, { home: 'C:\\Users\\u', env: {}, global: true }), 'C:\\Users\\u\\.config\\opencode\\opencode.json');
  // The file `opencode mcp add` picks: the first of its names that exists, else opencode.json.
  const has = (...files: string[]) => ({ home: '/h', env: {}, exists: (f: string) => files.includes(f) });
  assert.equal(configFile('opencode', mac, has('/p/opencode.jsonc')), '/p/opencode.jsonc');
  assert.equal(configFile('opencode', mac, has('/p/opencode.jsonc', '/p/opencode.json')), '/p/opencode.json');
  assert.equal(configFile('opencode', mac, has('/p/.opencode/opencode.jsonc')), '/p/.opencode/opencode.jsonc');
  assert.equal(configFile('opencode', mac, { ...has('/h/.config/opencode/opencode.jsonc'), global: true }), '/h/.config/opencode/opencode.jsonc');
  for (const client of CLIENTS) {
    for (const global of [false, true]) {
      const file = fileOf(s, client, global);
      assert.ok(file.startsWith(s.root), `${client}: ${file} is in the sandbox`);
    }
  }
});

test('crushLiteral: a value Crush expands comes back as written; a plain path (a Windows one too) is left readable', () => {
  // Crush expands command and args as a here-document word: a backslash escapes only \\, $ and a backquote there.
  assert.equal(crushLiteral('/usr/local/bin/node'), '/usr/local/bin/node');
  assert.equal(crushLiteral('C:\\Program Files\\nodejs\\node.exe'), 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(crushLiteral('/a/$b'), '/a/\\$b');
  assert.equal(crushLiteral('/a/`b`'), '/a/\\`b\\`');
  assert.equal(crushLiteral('\\\\server\\share\\mcp.js'), '\\\\\\\\server\\\\share\\\\mcp.js', 'a UNC path: every backslash doubled');
  assert.equal(crushLiteral('C:\\$x'), 'C:\\\\\\$x');
});

test('the entries: the printed server and agent; an absolute Node for the desktop apps; VS Code and Claude Code typed', () => {
  const input: ConnectInput = { mcp: '/c/code/dist/mcp.js', agent: 'x', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'darwin' };
  const args = ['/c/code/dist/mcp.js', '--agent', 'x'];
  assert.deepEqual(entryFor('claude-desktop', input), { command: '/n/bin/node', args });
  assert.deepEqual(entryFor('vscode', input), { type: 'stdio', command: '/n/bin/node', args });
  assert.deepEqual(entryFor('cursor', input), { command: '/n/bin/node', args });
  assert.deepEqual(entryFor('claude-code', input), { type: 'stdio', command: 'node', args });
  assert.deepEqual(entryFor('codex', input), { command: 'node', args });
  // Open Interpreter: Codex's TOML entry, a terminal agent, so `node`.
  assert.deepEqual(entryFor('open-interpreter', input), { command: 'node', args });
  assert.deepEqual(entryFor('gemini', input), { command: 'node', args });
  // Qwen Code: Gemini CLI's shape; a terminal agent, so `node`.
  assert.deepEqual(entryFor('qwen', input), { command: 'node', args });
  // Crush: typed stdio under "mcp"; a terminal agent, so `node`; $, backquotes and backslashes before them escaped for its expansion.
  assert.deepEqual(entryFor('crush', input), { type: 'stdio', command: 'node', args });
  // Kimi CLI: { command, args } as `kimi mcp add --transport stdio` writes it; a terminal agent, so `node`.
  assert.deepEqual(entryFor('kimi', input), { command: 'node', args });
  // Codewhale: { command, args }; a terminal agent, so `node`.
  assert.deepEqual(entryFor('codewhale', input), { command: 'node', args });
  // Freehand: { command, args } as `freehand mcp add` writes it; a terminal/web/desktop agent whose bash reaches servers, so `node`.
  assert.deepEqual(entryFor('freehand', input), { command: 'node', args });
  // Forge: { command, args } (McpStdioServer's fields); a terminal agent, so `node`.
  assert.deepEqual(entryFor('forge', input), { command: 'node', args });
  // OpenHands: { command, args } as `openhands mcp add <name> --transport stdio <command> -- <args...>` writes it; a terminal agent, so `node`.
  assert.deepEqual(entryFor('openhands', input), { command: 'node', args });
  // Mistral Vibe: the stdio table's command and args; a terminal agent, so `node`.
  assert.deepEqual(entryFor('vibe', input), { command: 'node', args });
  // Amazon Q Developer CLI: { command, args } as `q mcp add` writes it; a terminal agent, so `node`.
  assert.deepEqual(entryFor('amazon-q', input), { command: 'node', args });
  // Codebuff: the standard { command, args } in "mcpServers"; a terminal agent, so `node`.
  assert.deepEqual(entryFor('codebuff', input), { command: 'node', args });
  // Deep Code CLI: { command, args } (its McpServerConfig); a terminal agent, so `node`.
  assert.deepEqual(entryFor('deepcode', input), { command: 'node', args });
  // MiMo Code: OpenCode's 1.x entry under "mcp" (one command array, enabled); a terminal agent, so `node`.
  assert.deepEqual(entryFor('mimocode', input), { type: 'local', command: ['node', ...args], enabled: true });
  // oh-my-pi: typed stdio entry under "mcpServers"; a terminal agent, so `node`.
  assert.deepEqual(entryFor('omp', input), { type: 'stdio', command: 'node', args });
  // Factory Droid CLI: { command, args } (type omitted is stdio) under "mcpServers"; a terminal agent, so `node`.
  assert.deepEqual(entryFor('droid', input), { command: 'node', args });
  // Devin CLI: { command, args } (stdio by default) under "mcpServers"; a terminal agent, so `node`.
  assert.deepEqual(entryFor('devin', input), { command: 'node', args });
  // pi: { command, args } as `pi mcp add` writes them; a terminal agent, so `node`.
  assert.deepEqual(entryFor('pi', input), { command: 'node', args });
  // jcode: { command, args }, plain JSON under "mcpServers" (type defaults to stdio); a terminal agent, so `node`.
  assert.deepEqual(entryFor('jcode', input), { command: 'node', args });
  // DeepSeek Harness: a row started by the harness (dsh Desktop may not see the shell's PATH), so this Node by its absolute path; plain command and args.
  assert.deepEqual(entryFor('dsh', input), { command: '/n/bin/node', args });
  assert.deepEqual(entryFor('crush', { ...input, mcp: '/c/$HOME/co`de/mcp.js' }), { type: 'stdio', command: 'node', args: ['/c/\\$HOME/co\\`de/mcp.js', '--agent', 'x'] });
  assert.deepEqual(entryFor('opencode', input), { type: 'local', command: ['/n/bin/node', ...args], enabled: true });
  // Copilot CLI: its own type word, all tools, a terminal agent so `node` (its token is never in it).
  assert.deepEqual(entryFor('copilot', input), { type: 'local', command: 'node', args, tools: ['*'] });
  // Cline: an editor's extension host, so this Node by its absolute path, typed stdio; the token is never in it.
  assert.deepEqual(entryFor('cline', input), { type: 'stdio', command: '/n/bin/node', args });
});

test('Copilot CLI entries: type stdio or local and a missing or full tools list are the same server; anything else is not', () => {
  const wanted = entryFor('copilot', { mcp: '/c/code/dist/mcp.js', agent: 'copilot', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'linux' });
  const base = { command: wanted.command, args: wanted.args };
  assert.ok(sameEntry({ ...base, type: 'local', tools: ['*'] }, wanted));
  assert.ok(sameEntry({ ...base, type: 'stdio', tools: ['*'] }, wanted));
  assert.ok(sameEntry({ ...base }, wanted), 'a missing type and tools are the defaults');
  assert.ok(sameEntry({ ...base, type: 'local', tools: ['*'], env: {} }, wanted));
  assert.ok(!sameEntry({ ...base, type: 'local', tools: ['read'] }, wanted), 'a narrower tools list is the person\'s choice, so it is replaced');
  assert.ok(!sameEntry({ ...base, type: 'local', tools: ['*'], cwd: '/x' }, wanted));
  assert.ok(!sameEntry({ ...base, type: 'http', tools: ['*'] }, wanted));
  assert.ok(!sameEntry({ ...base, args: ['/old.js'], type: 'local', tools: ['*'] }, wanted));
  // `type: local` and `tools` mean nothing to VS Code's or Claude Code's entry.
  const vscode = entryFor('vscode', { mcp: '/c/code/dist/mcp.js', agent: 'vscode', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'linux' });
  assert.ok(!sameEntry({ command: vscode.command, args: vscode.args, type: 'local' }, vscode));
  assert.ok(!sameEntry({ command: vscode.command, args: vscode.args, tools: ['*'] }, vscode));
});

test("OpenCode's JSONC: trailing commas and comments kept, a stale or switched-off entry replaced, 2.x's own mcp.servers left alone", () => {
  const oc = { comments: true, trailingCommas: true, key: 'mcp' };
  const entry = entryFor('opencode', { mcp: '/c/code/dist/mcp.js', agent: 'opencode', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'linux' });
  const texts = [
    '{\n  "model": "x", // the default\n}\n',
    '{\r\n  "mcp": {\r\n    "a": { "type": "remote", "url": "https://a" },\r\n  },\r\n}\r\n',
    '{"mcp": {"a": {"type": "local", "command": ["a"],},},}',
    '{\n  "mcp": {\n    "servers": {\n      "baton": { "type": "local", "command": ["old"] },\n    },\n  },\n}\n',
  ];
  for (const text of texts) {
    const added = planJson(text, entry, oc);
    assert.equal(added.status, 'add');
    assert.deepEqual((JSON.parse(blankTrailingCommas(blankJsonComments(added.text))) as { mcp: Record<string, unknown> }).mcp.baton, entry);
    if (text.includes('// the default')) assert.ok(added.text.startsWith('{\n  "model": "x", // the default\n  "mcp": {\n'), added.text);
    if (text.includes('\r\n')) assert.ok(!/[^\r]\n/.test(added.text), 'CRLF stays CRLF');
    assert.equal(planJson(added.text, entry, oc).status, 'same');
    const removed = removeJson(added.text, oc).text;
    if (text.includes('"mcp"')) assert.equal(removed, text, `round trip of ${JSON.stringify(text)}`);
    else assert.equal(removed, '{\n  "model": "x", // the default\n  "mcp": {},\n}\n');
  }
  // Without "enabled", or an empty environment: the same server. Switched off, or remote: replaced.
  const cmd = JSON.stringify(entry.command);
  assert.equal(planJson(`{"mcp": {"baton": {"type": "local", "command": ${cmd}, "environment": {}}}}`, entry, oc).status, 'same');
  assert.equal(planJson(`{"mcp": {"baton": {"type": "local", "command": ${cmd}, "enabled": false}}}`, entry, oc).status, 'update');
  assert.equal(planJson(`{"mcp": {"baton": {"type": "remote", "url": "https://x"},},}`, entry, oc).status, 'update');
  // OpenCode 2's own form under the same name is seen, not edited.
  assert.equal(openCodeServersEntry(texts[3]!), true);
  assert.equal(openCodeServersEntry(texts[0]!), false);
  // Trailing commas only for OpenCode; `{,}` and `[1,,]` are not trailing commas.
  assert.throws(() => planJson('{"mcpServers": {"a": {},},}', { command: 'n', args: [] }), /not valid JSON/);
  assert.equal(blankTrailingCommas('{"a": ",}", "b": [1,],}'), '{"a": ",}", "b": [1 ] }');
  assert.throws(() => planJson('{"mcp": {,}}', entry, oc), /comments and trailing commas allowed/);
  assert.throws(() => planJson('{"a": [1,,],}', entry, oc), /not valid JSON/);
  assert.throws(() => planJson('{"mcp": [],}', entry, oc), /"mcp" is not an object/);
});

test('--global: Cursor writes ~/.cursor/mcp.json and Claude Code its user scope, in the temporary HOME; elsewhere refused', async () => {
  const s = sandbox('cursor');
  assert.equal((await run(s, 'cursor', 'write', { global: true })).code, 0);
  assertEntry(s, 'cursor', readFileSync(path.join(s.home, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(!existsSync(path.join(s.project, '.cursor')));

  const c = sandbox('claude-code');
  const user = path.join(c.home, '.claude.json');
  put(user, fixture('claude-code', false).text);
  const done = await run(c, 'claude-code', 'write', { global: true });
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /The claude command was not found, so the file was edited directly/);
  assertEntry(c, 'claude-code', readFileSync(user, 'utf8'));
  assert.ok(!existsSync(path.join(c.project, '.mcp.json')));
  assert.equal((await run(c, 'claude-code', 'remove', { global: true })).code, 0);
  assert.equal(readFileSync(user, 'utf8'), fixture('claude-code', false).text);

  // OpenCode: --global writes $XDG_CONFIG_HOME/opencode/opencode.json (inside the sandbox), not the project's.
  const o = sandbox('opencode');
  const ocGlobal = path.join(o.home, '.config', 'opencode', 'opencode.json');
  const wrote = await run(o, 'opencode', 'write', { global: true });
  assert.equal(wrote.code, 0, wrote.out);
  assertEntry(o, 'opencode', readFileSync(ocGlobal, 'utf8'));
  assert.deepEqual(readdirSync(o.project), []);
  assert.match(wrote.out, /does not draw MCP Apps views/);
  assert.match(wrote.out, /the tools still answer in text/);
  assert.match(wrote.out, /opencode mcp list/);
  // An opencode.jsonc in the project is the file used, as opencode mcp add would.
  const jsonc = path.join(o.project, 'opencode.jsonc');
  put(jsonc, '{\n  // mine\n  "model": "x",\n}\n');
  assert.equal((await run(o, 'opencode', 'write')).code, 0);
  assert.ok(!existsSync(path.join(o.project, 'opencode.json')));
  assertEntry(o, 'opencode', readFileSync(jsonc, 'utf8'));
  assert.equal((await run(o, 'opencode', 'remove')).code, 0);
  assert.equal(readFileSync(jsonc, 'utf8'), '{\n  // mine\n  "model": "x",\n  "mcp": {},\n}\n');
  // OpenCode 2's own mcp.servers.baton wins there: pointed out, left alone.
  const native = '{"mcp": {"servers": {"baton": {"type": "local", "command": ["old"]}}}}';
  writeFileSync(ocGlobal, native.replace('{"mcp": {', '{"mcp": {"baton": ' + JSON.stringify(entryFor('opencode', o.input)) + ', '));
  const shadowed = await run(o, 'opencode', 'write', { global: true });
  assert.match(shadowed.out, /nothing to change/);
  assert.match(shadowed.out, /"mcp" > "servers" > "baton" \(OpenCode 2's own form\)/);

  const v = sandbox('vscode');
  const refused = await run(v, 'vscode', 'write', { global: true });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /--global is for claude-code/);
  assert.deepEqual(readdirSync(v.project), []);
});

test("claude-code --global: with claude on PATH its own commands make the change (a fake here), the stale entry removed first; the project file never uses it", async () => {
  const s = sandbox('claude-code');
  const file = fileOf(s, 'claude-code', true);
  const calls: string[][] = [];
  const fake: ClaudeCli = {
    find: () => '/fake/bin/claude',
    run: (exe, args) => {
      assert.equal(exe, '/fake/bin/claude');
      calls.push(args);
      const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
      if (args[1] === 'remove') writeFileSync(file, removeJson(text).text);
      else writeFileSync(file, planJson(text, JSON.parse(args[5]!) as { command: string; args: string[] }).text);
      return { status: 0, stdout: '', stderr: '' };
    },
  };
  put(file, fixture('claude-code', true).text);
  const { code, out } = await run(s, 'claude-code', 'write', { claude: fake, global: true });
  assert.equal(code, 0, out);
  assert.deepEqual(calls.map((c) => c.slice(0, 5).join(' ')), ['mcp remove --scope user baton', 'mcp add-json --scope user baton']);
  assert.deepEqual(JSON.parse(calls[1]![5]!), entryFor('claude-code', s.input));
  assert.match(out, /Claude Code's own command makes the change/);
  assert.equal(backups(file).length, 1);
  calls.length = 0;
  assert.match((await run(s, 'claude-code', 'write', { claude: fake, global: true })).out, /nothing to change/);
  assert.equal(calls.length, 0);
  assert.equal((await run(s, 'claude-code', 'remove', { claude: fake, global: true })).code, 0);
  assert.deepEqual(calls.map((c) => c.slice(0, 5).join(' ')), ['mcp remove --scope user baton']);

  // A failing command: reported, the backup named, exit 1.
  const failing: ClaudeCli = { find: () => '/fake/bin/claude', run: () => ({ status: 3, stdout: '', stderr: 'nope' }) };
  const failed = await run(s, 'claude-code', 'write', { claude: failing, global: true });
  assert.equal(failed.code, 1);
  assert.match(failed.out, /claude mcp add-json --scope user baton failed \(exit 3\): nope/);

  // The project's .mcp.json is spliced directly even with claude on PATH.
  calls.length = 0;
  assert.equal((await run(s, 'claude-code', 'write', { claude: fake })).code, 0);
  assert.equal(calls.length, 0);
  assertEntry(s, 'claude-code', readFileSync(path.join(s.project, '.mcp.json'), 'utf8'));
});

test("cline: the shared 4.x file, or an editor's 3.x file; the environment variables Cline's own code reads", () => {
  const linux = { platform: 'linux' as const, project: '/p' };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  const options = { home: '/home/ana', env: {} };
  const shared = '/home/ana/.cline/data/settings/cline_mcp_settings.json';
  const under = (folder: string) => `${folder}/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json`;
  assert.equal(configFile('cline', linux, options), shared);
  assert.equal(configFile('cline', linux, { ...options, editor: 'shared' }), shared);
  assert.equal(configFile('cline', linux, { ...options, editor: 'code' }), under('/home/ana/.config/Code'));
  assert.equal(configFile('cline', mac, { ...options, editor: 'code' }), under('/home/ana/Library/Application Support/Code'));
  assert.equal(configFile('cline', linux, { ...options, editor: 'insiders' }), under('/home/ana/.config/Code - Insiders'));
  assert.equal(configFile('cline', linux, { ...options, editor: 'vscodium' }), under('/home/ana/.config/VSCodium'));
  assert.equal(configFile('cline', linux, { ...options, editor: 'cursor' }), under('/home/ana/.config/Cursor'));
  assert.equal(configFile('cline', linux, { ...options, editor: 'windsurf' }), under('/home/ana/.config/Windsurf'));
  // Linux: an absolute $XDG_CONFIG_HOME moves VS Code's folder, a relative one does not.
  assert.equal(configFile('cline', linux, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg' }, editor: 'code' }), under('/srv/xdg/Code'));
  assert.equal(configFile('cline', linux, { home: '/home/ana', env: { XDG_CONFIG_HOME: 'rel' }, editor: 'code' }), under('/home/ana/.config/Code'));
  // 4.x: CLINE_MCP_SETTINGS_PATH, else CLINE_DATA_DIR/settings, else CLINE_DIR/data/settings (empty counts as unset).
  assert.equal(configFile('cline', linux, { home: '/home/ana', env: { CLINE_DIR: '/srv/cline' } }), '/srv/cline/data/settings/cline_mcp_settings.json');
  assert.equal(configFile('cline', linux, { home: '/home/ana', env: { CLINE_DIR: '/srv/cline', CLINE_DATA_DIR: '/srv/data' } }), '/srv/data/settings/cline_mcp_settings.json');
  assert.equal(configFile('cline', linux, { home: '/home/ana', env: { CLINE_DIR: '/srv/cline', CLINE_DATA_DIR: '/srv/data', CLINE_MCP_SETTINGS_PATH: '/srv/mcp.json' } }), '/srv/mcp.json');
  assert.equal(configFile('cline', linux, { home: '/home/ana', env: { CLINE_DIR: '', CLINE_DATA_DIR: '  ', CLINE_MCP_SETTINGS_PATH: '' } }), shared);
  // Without --editor: the shared file if it exists, else the first 3.x file that exists, else the shared one.
  const has = (...files: string[]) => ({ home: '/home/ana', env: {}, exists: (file: string) => files.includes(file) });
  const code3 = under('/home/ana/.config/Code');
  const cursor3 = under('/home/ana/.config/Cursor');
  assert.equal(configFile('cline', linux, has()), shared);
  assert.equal(configFile('cline', linux, has(code3)), code3);
  assert.equal(configFile('cline', linux, has(cursor3, code3)), code3);
  assert.equal(configFile('cline', linux, has(cursor3)), cursor3);
  assert.equal(configFile('cline', linux, has(code3, shared)), shared);
  assert.equal(configFile('cline', linux, { ...has(shared), editor: 'code' }), code3, '--editor wins over what exists');
  assert.equal(clineFiles(path.posix, 'linux', '/home/ana', {}).shared, shared);
  // Windows.
  const w = { home: 'C:\\Users\\Ana Li', env: {} };
  assert.equal(configFile('cline', win, w), 'C:\\Users\\Ana Li\\.cline\\data\\settings\\cline_mcp_settings.json');
  assert.equal(configFile('cline', win, { ...w, editor: 'code' }), 'C:\\Users\\Ana Li\\AppData\\Roaming\\Code\\User\\globalStorage\\saoudrizwan.claude-dev\\settings\\cline_mcp_settings.json');
  assert.equal(configFile('cline', win, { home: w.home, env: { APPDATA: 'D:\\Roaming', CLINE_DIR: 'D:\\cline' }, editor: 'vscodium' }), 'D:\\Roaming\\VSCodium\\User\\globalStorage\\saoudrizwan.claude-dev\\settings\\cline_mcp_settings.json');
  assert.equal(configFile('cline', win, { home: w.home, env: { CLINE_DIR: 'D:\\cline' } }), 'D:\\cline\\data\\settings\\cline_mcp_settings.json');
});

test('cline: the shared 4.x file by default; the reply says the gallery does not draw, how to reach Cline 3.x\'s file, what Cline asks, and the entry has no token', async () => {
  const s = sandbox('cline');
  const file = clineFile(s);
  const { code, out } = await run(s, 'cline', 'write');
  assert.equal(code, 0, out);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mcpServers: { baton: entryFor('cline', s.input) } });
  assert.deepEqual((servers('cline', readFileSync(file, 'utf8')).baton as { args: string[] }).args.slice(1), ['--agent', 'cline']);
  assert.ok(!/bt_|token/i.test(readFileSync(file, 'utf8')), 'no token in the file');
  assert.ok(out.includes(file));
  assert.match(out, /The entry holds no token/);
  assert.match(out, /the settings file Cline 4\.x reads/);
  assert.match(out, /--editor code/);
  assert.match(out, /does not draw MCP Apps views/);
  assert.match(out, /the tools still answer in text/);
  assert.match(out, /MCP Servers panel/);
  assert.ok(!existsSync(clineFile(s, 'code')));
});

test('cline: without --editor an existing 3.x file is the one written; --editor decides; the shared file wins once it exists; --remove finds the entry and names the others', async () => {
  const s = sandbox('cline');
  const code3 = clineFile(s, 'code');
  put(code3, '{\n  "mcpServers": {}\n}\n');
  let r = await run(s, 'cline', 'write');
  assert.equal(r.code, 0, r.out);
  assert.equal((servers('cline', readFileSync(code3, 'utf8')).baton as { type: string }).type, 'stdio');
  assert.ok(!existsSync(clineFile(s, 'shared')));
  assert.match(r.out, /Cline 3\.x's file in VS Code's storage/);
  assert.match(r.out, /--editor shared/);
  // --remove finds the entry where it is.
  r = await run(s, 'cline', 'remove');
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(code3, 'utf8'), '{\n  "mcpServers": {}\n}\n');
  assert.ok(!existsSync(clineFile(s, 'shared')));
  // --editor cursor makes Cursor's file though VS Code's exists.
  r = await run(s, 'cline', 'write', { editor: 'cursor' });
  assert.equal(r.code, 0, r.out);
  assert.ok(existsSync(clineFile(s, 'cursor')));
  assert.match(r.out, /Cursor's storage/);
  // --editor shared, and the shared file once it exists, win over the 3.x files.
  assert.equal((await run(s, 'cline', 'write', { editor: 'shared' })).code, 0);
  assert.ok(existsSync(clineFile(s, 'shared')));
  put(code3, '{\n  "mcpServers": {}\n}\n');
  const moved: ConnectInput = { ...s.input, mcp: path.join(s.root, 'moved', 'mcp.js') };
  assert.equal((await run(s, 'cline', 'write', { input: moved })).code, 0);
  assert.ok(readFileSync(clineFile(s, 'shared'), 'utf8').includes('moved'));
  assert.equal(readFileSync(code3, 'utf8'), '{\n  "mcpServers": {}\n}\n');
  // --remove with no --editor takes it out of the first file that has it, and names the others.
  r = await run(s, 'cline', 'remove');
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`${clineFile(s, 'cursor')} has a baton entry too: run this again with --editor cursor`), r.out);
  assert.ok(!readFileSync(clineFile(s, 'shared'), 'utf8').includes('baton'));
});

test("cline: disabled, autoApprove, timeout and metadata are the user's: not a difference, kept on update; the CLI's nested form is the same entry", async () => {
  const s = sandbox('cline');
  const file = clineFile(s);
  const base = entryFor('cline', s.input);
  const mine = { disabled: true, autoApprove: ['baton_status'], timeout: 120, metadata: { note: 'x' } };
  const text = `${JSON.stringify({ mcpServers: { baton: { ...base, ...mine } } }, null, 2)}\n`;
  put(file, text);
  let r = await run(s, 'cline', 'write');
  assert.match(r.out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), text);
  // Cline 4's CLI writes { transport: {...}, disabled }: the same server.
  const nested = `${JSON.stringify({ mcpServers: { baton: { transport: { type: 'stdio', command: base.command, args: base.args }, disabled: false } } }, null, 2)}\n`;
  put(file, nested);
  r = await run(s, 'cline', 'write');
  assert.match(r.out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), nested);
  // The clone moved: the command changes, the user's keys stay.
  put(file, text);
  const moved: ConnectInput = { ...s.input, mcp: path.join(s.root, 'moved', 'mcp.js') };
  r = await run(s, 'cline', 'write', { input: moved });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('cline', readFileSync(file, 'utf8')).baton, { ...entryFor('cline', moved), ...mine });
  assert.equal(backups(file).length, 1);
  // A key that is not Cline's own makes the entry stale.
  put(file, JSON.stringify({ mcpServers: { baton: { ...base, cwd: '/elsewhere' } } }));
  r = await run(s, 'cline', 'write');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('cline', readFileSync(file, 'utf8')).baton, base);
  // Other servers (with Cline's own keys) stay as they were.
  const other = { command: 'other-server', args: [], disabled: false, autoApprove: ['x'], timeout: 60 };
  put(file, `${JSON.stringify({ mcpServers: { other } }, null, 2)}\n`);
  assert.equal((await run(s, 'cline', 'write')).code, 0);
  assert.deepEqual(servers('cline', readFileSync(file, 'utf8')), { other, baton: base });
  assert.equal((await run(s, 'cline', 'remove')).code, 0);
  assert.deepEqual(servers('cline', readFileSync(file, 'utf8')), { other });
});

test('cline reads strict JSON: comments are refused and the file left alone; so is a path Cline would expand (${env:...}) and a relative CLINE_* path', async () => {
  const s = sandbox('cline');
  const file = clineFile(s);
  const commented = '{\n  // mine\n  "mcpServers": {}\n}\n';
  put(file, commented);
  let r = await run(s, 'cline', 'write');
  assert.equal(r.code, 1);
  assert.match(r.out, /not valid JSON/);
  assert.equal(readFileSync(file, 'utf8'), commented);
  rmSync(file);
  const odd: ConnectInput = { ...s.input, mcp: '/opt/${env:HOME}/baton/mcp.js' };
  r = await run(s, 'cline', 'write', { input: odd });
  assert.equal(r.code, 1);
  assert.match(r.out, /Cline reads \${env:NAME}/);
  assert.ok(!existsSync(file));
  // A plain $ is not Cline's syntax.
  assert.equal((await run(s, 'cline', 'write', { input: { ...s.input, mcp: '/opt/$HOME/baton/mcp.js' } })).code, 0);
  for (const name of ['CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH']) {
    r = await run(s, 'cline', 'write', { env: { ...s.env, [name]: 'relative/cline' } });
    assert.equal(r.code, 1, name);
    assert.ok(r.out.includes(`${name} is "relative/cline", a relative path`), r.out);
    assert.ok(!existsSync(path.join(s.project, 'relative')));
  }
});

test('cline: the environment variables Cline reads move the file', async () => {
  const s = sandbox('cline');
  const dir = path.join(s.root, 'cline-dir');
  assert.equal((await run(s, 'cline', 'write', { env: { ...s.env, CLINE_DIR: dir } })).code, 0);
  assert.ok(existsSync(path.join(dir, 'data', 'settings', 'cline_mcp_settings.json')));
  const exact = path.join(s.root, 'somewhere', 'mcp.json');
  assert.equal((await run(s, 'cline', 'write', { env: { ...s.env, CLINE_DIR: dir, CLINE_MCP_SETTINGS_PATH: exact } })).code, 0);
  assert.equal((servers('cline', readFileSync(exact, 'utf8')).baton as { type: string }).type, 'stdio');
  assert.ok(!existsSync(clineFile(s, 'shared')));
});

test("roo: the project's .roo/mcp.json, or mcp_settings.json in an editor's globalStorage; the first editor that has one", () => {
  const posix = { platform: 'linux' as const, project: '/p' };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  const options = { home: '/home/ana', env: {} };
  const under = (folder: string) => `${folder}/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json`;
  const global = { ...options, global: true };
  assert.equal(configFile('roo', posix, options), '/p/.roo/mcp.json');
  // No file anywhere: VS Code's.
  assert.equal(configFile('roo', posix, global), under('/home/ana/.config/Code'));
  assert.equal(configFile('roo', mac, global), under('/home/ana/Library/Application Support/Code'));
  for (const [editor, folder] of [['code', 'Code'], ['insiders', 'Code - Insiders'], ['vscodium', 'VSCodium'], ['cursor', 'Cursor'], ['windsurf', 'Windsurf']] as const) {
    assert.equal(configFile('roo', posix, { ...global, editor }), under(`/home/ana/.config/${folder}`));
  }
  assert.equal(configFile('roo', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg' }, global: true }), under('/srv/xdg/Code'));
  assert.equal(configFile('roo', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: 'rel' }, global: true }), under('/home/ana/.config/Code'));
  const has = (...files: string[]) => ({ ...global, exists: (file: string) => files.includes(file) });
  const cursor = under('/home/ana/.config/Cursor');
  const insiders = under('/home/ana/.config/Code - Insiders');
  assert.equal(configFile('roo', posix, has(cursor)), cursor);
  assert.equal(configFile('roo', posix, has(cursor, insiders)), insiders);
  assert.equal(configFile('roo', posix, { ...has(cursor), editor: 'vscodium' }), under('/home/ana/.config/VSCodium'));
  // The project file does not move with the editor, nor with what exists.
  assert.equal(configFile('roo', posix, { ...options, editor: 'cursor', exists: () => true }), '/p/.roo/mcp.json');
  assert.equal(rooFiles(path.posix, 'linux', '/home/ana', {}).windsurf, under('/home/ana/.config/Windsurf'));
  // Windows.
  assert.equal(configFile('roo', win, { home: 'C:\\Users\\Ana Li', env: {} }), 'C:\\p\\.roo\\mcp.json');
  assert.equal(configFile('roo', win, { home: 'C:\\Users\\Ana Li', env: {}, global: true }), 'C:\\Users\\Ana Li\\AppData\\Roaming\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline\\settings\\mcp_settings.json');
  assert.equal(configFile('roo', win, { home: 'C:\\Users\\Ana Li', env: { APPDATA: 'D:\\Roaming' }, global: true, editor: 'cursor' }), 'D:\\Roaming\\Cursor\\User\\globalStorage\\rooveterinaryinc.roo-cline\\settings\\mcp_settings.json');
});

test('kilo: the file kilo mcp add would pick (.kilo, .kilocode, the folder; kilo before opencode, jsonc before json); the XDG folder or $KILO_CONFIG_DIR for --global', () => {
  const posix = { platform: 'linux' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  const has = (...files: string[]) => ({ home: '/home/ana', env: {}, exists: (file: string) => files.includes(file) });
  const options = { home: '/home/ana', env: {} };
  assert.equal(configFile('kilo', posix, options), '/p/kilo.json');
  assert.equal(configFile('kilo', posix, has('/p/kilo.jsonc')), '/p/kilo.jsonc');
  assert.equal(configFile('kilo', posix, has('/p/kilo.jsonc', '/p/kilo.json')), '/p/kilo.jsonc');
  assert.equal(configFile('kilo', posix, has('/p/opencode.json', '/p/kilo.json')), '/p/kilo.json');
  assert.equal(configFile('kilo', posix, has('/p/opencode.jsonc')), '/p/opencode.jsonc');
  assert.equal(configFile('kilo', posix, has('/p/kilo.json', '/p/.kilo/kilo.jsonc')), '/p/.kilo/kilo.jsonc');
  assert.equal(configFile('kilo', posix, has('/p/kilo.json', '/p/.kilocode/kilo.json')), '/p/.kilocode/kilo.json');
  assert.equal(configFile('kilo', posix, has('/p/.kilocode/kilo.json', '/p/.kilo/opencode.json')), '/p/.kilo/opencode.json');
  // --global: the four names in the user folder only; the project's files do not count.
  assert.equal(configFile('kilo', posix, { ...options, global: true }), '/home/ana/.config/kilo/kilo.json');
  assert.equal(configFile('kilo', posix, { ...has('/home/ana/.config/kilo/kilo.jsonc'), global: true }), '/home/ana/.config/kilo/kilo.jsonc');
  assert.equal(configFile('kilo', posix, { ...has('/p/kilo.jsonc', '/home/ana/.config/kilo/.kilo/kilo.jsonc'), global: true }), '/home/ana/.config/kilo/kilo.json');
  assert.equal(configFile('kilo', { ...posix, platform: 'darwin' }, { ...options, global: true }), '/home/ana/.config/kilo/kilo.json');
  assert.equal(configFile('kilo', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg' }, global: true }), '/srv/xdg/kilo/kilo.json');
  assert.equal(configFile('kilo', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg', KILO_CONFIG_DIR: '/srv/kc' }, global: true }), '/srv/kc/kilo.json');
  assert.equal(configFile('kilo', posix, { home: '/home/ana', env: { KILO_CONFIG_DIR: '' }, global: true }), '/home/ana/.config/kilo/kilo.json');
  assert.equal(configFile('kilo', posix, { home: '/home/ana', env: { KILO_CONFIG_DIR: '/srv/kc' } }), '/p/kilo.json', 'the project file does not move');
  // Windows keeps the XDG layout too.
  assert.equal(configFile('kilo', win, { home: 'C:\\Users\\Ana Li', env: {} }), 'C:\\p\\kilo.json');
  assert.equal(configFile('kilo', win, { home: 'C:\\Users\\Ana Li', env: {}, global: true }), 'C:\\Users\\Ana Li\\.config\\kilo\\kilo.json');
  assert.equal(configFile('kilo', win, { home: 'C:\\Users\\Ana Li', env: { KILO_CONFIG_DIR: 'D:\\kc' }, global: true }), 'D:\\kc\\kilo.json');
});

test("roo and kilo: the entries are Cline's and OpenCode's with this Node by its absolute path and the label roo / kilo; no --root, the token is never in them", () => {
  const input: ConnectInput = { mcp: '/c/code/dist/mcp.js', agent: 'roo', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'darwin' };
  assert.deepEqual(entryFor('roo', input), { type: 'stdio', command: '/n/bin/node', args: ['/c/code/dist/mcp.js', '--agent', 'roo'] });
  assert.deepEqual(entryFor('kilo', { ...input, agent: 'kilo' }), { type: 'local', command: ['/n/bin/node', '/c/code/dist/mcp.js', '--agent', 'kilo'], enabled: true });
  assert.ok(!JSON.stringify([entryFor('roo', input), entryFor('kilo', input)]).includes('bt_'));
});

test('roo: the project\'s .roo/mcp.json by default; the reply says the gallery does not draw, that the file wins over the global one, what Roo asks, and the entry has no token', async () => {
  const s = sandbox('roo');
  const file = fileOf(s, 'roo');
  assert.equal(file, path.join(s.project, '.roo', 'mcp.json'));
  const { code, out } = await run(s, 'roo', 'write');
  assert.equal(code, 0, out);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mcpServers: { baton: entryFor('roo', s.input) } });
  assert.deepEqual((servers('roo', readFileSync(file, 'utf8')).baton as { args: string[] }).args.slice(1), ['--agent', 'roo']);
  assert.ok(!/bt_|token/i.test(readFileSync(file, 'utf8')), 'no token in the file');
  assert.ok(out.includes(file));
  assert.match(out, /The entry holds no token/);
  assert.match(out, /as agent "roo"/);
  assert.match(out, /Edit Project MCP/);
  assert.match(out, /wins over the global file/);
  assert.match(out, /does not draw MCP Apps views/);
  assert.match(out, /the tools still answer in text/);
  assert.match(out, /alwaysAllow/);
  assert.ok(!existsSync(rooFile(s)), 'no global file was made');
});

test("roo --global: mcp_settings.json in VS Code's storage; the first editor that has one; --editor decides; other copies are named", async () => {
  const s = sandbox('roo');
  const global = { global: true };
  // No file anywhere: VS Code's, said so.
  let r = await run(s, 'roo', 'write', global);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /No Roo Code settings file was found/);
  assert.match(r.out, /global settings file in VS Code's storage/);
  assert.ok(rooFile(s, 'code').includes(path.join('globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json')));
  assert.deepEqual(JSON.parse(readFileSync(rooFile(s, 'code'), 'utf8')), { mcpServers: { baton: entryFor('roo', s.input) } });
  assert.ok(!existsSync(fileOf(s, 'roo')), 'the project file was not made');
  // Cursor and Insiders have a file; the first that exists is written, the other is named.
  rmSync(rooFile(s, 'code'));
  put(rooFile(s, 'cursor'), '{\n  "mcpServers": {}\n}\n');
  put(rooFile(s, 'insiders'), '{\n  "mcpServers": {}\n}\n');
  r = await run(s, 'roo', 'write', global);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /No Roo Code settings file/);
  assert.equal((servers('roo', readFileSync(rooFile(s, 'insiders'), 'utf8')).baton as { type: string }).type, 'stdio');
  assert.ok(!existsSync(rooFile(s, 'code')));
  assert.match(r.out, /VS Code Insiders's storage/);
  assert.ok(r.out.includes(`${rooFile(s, 'cursor')} exists too: run this again with --editor cursor`), r.out);
  assert.match(r.out, /roo-cline\.customStoragePath/);
  // --editor decides, whatever exists.
  r = await run(s, 'roo', 'write', { ...global, editor: 'cursor' });
  assert.equal(r.code, 0, r.out);
  assert.ok(readFileSync(rooFile(s, 'cursor'), 'utf8').includes('baton'));
  // --remove finds the entry where it is, and names the other copy.
  r = await run(s, 'roo', 'remove', global);
  assert.equal(r.code, 0, r.out);
  assert.ok(!readFileSync(rooFile(s, 'insiders'), 'utf8').includes('baton'));
  assert.ok(r.out.includes(`${rooFile(s, 'cursor')} has a baton entry too: run this again with --editor cursor`), r.out);
  assert.equal((await run(s, 'roo', 'remove', global)).code, 0);
  assert.equal(readFileSync(rooFile(s, 'cursor'), 'utf8'), '{\n  "mcpServers": {}\n}\n');
  // --editor shared is Cline's, not Roo's.
  r = await run(s, 'roo', 'write', { ...global, editor: 'shared' });
  assert.equal(r.code, 1);
  assert.match(r.out, /Cline's own file/);
});

test("openhands: enabled and a transport: \"stdio\" on the entry are the user's: not a difference, kept on update; another transport or a cwd is stale", async () => {
  const s = sandbox('openhands');
  const file = fileOf(s, 'openhands');
  const base = entryFor('openhands', s.input);
  const mine = { enabled: true, transport: 'stdio' };
  const text = `${JSON.stringify({ mcpServers: { baton: { ...base, ...mine } } }, null, 2)}\n`;
  put(file, text);
  let r = await run(s, 'openhands', 'write');
  assert.match(r.out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), text);
  // The clone moved: the command changes, the user's keys stay.
  const moved: ConnectInput = { ...s.input, mcp: path.join(s.root, 'moved', 'mcp.js') };
  r = await run(s, 'openhands', 'write', { input: moved });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('openhands', readFileSync(file, 'utf8')).baton, { ...entryFor('openhands', moved), ...mine });
  assert.equal(backups(file).length, 1);
  // A key that is not OpenHands's own makes the entry stale.
  put(file, JSON.stringify({ mcpServers: { baton: { ...base, cwd: '/elsewhere' } } }));
  r = await run(s, 'openhands', 'write');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('openhands', readFileSync(file, 'utf8')).baton, base);
  // --global is refused: one file for every project.
  r = await run(s, 'openhands', 'write', { global: true });
  assert.equal(r.code, 1);
  assert.match(r.out, /--global is for .*OpenHands has one config file for every project\. Nothing changed\./);
});

test("roo: disabled, alwaysAllow, timeout, watchPaths and disabledTools are the user's: not a difference, kept on update; cwd and another transport are stale", async () => {
  const s = sandbox('roo');
  const file = fileOf(s, 'roo');
  const base = entryFor('roo', s.input);
  const mine = { disabled: false, alwaysAllow: ['baton_whoami'], timeout: 120, watchPaths: ['/x'], disabledTools: ['other'] };
  const text = `${JSON.stringify({ mcpServers: { baton: { ...base, ...mine } } }, null, 2)}\n`;
  put(file, text);
  let r = await run(s, 'roo', 'write');
  assert.match(r.out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), text);
  // Roo reads a missing type as stdio when there is a command.
  put(file, `${JSON.stringify({ mcpServers: { baton: { command: base.command, args: base.args, ...mine } } }, null, 2)}\n`);
  r = await run(s, 'roo', 'write');
  assert.match(r.out, /nothing to change/);
  // The clone moved: the command changes, the user's keys stay.
  put(file, text);
  const moved: ConnectInput = { ...s.input, mcp: path.join(s.root, 'moved', 'mcp.js') };
  r = await run(s, 'roo', 'write', { input: moved });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('roo', readFileSync(file, 'utf8')).baton, { ...entryFor('roo', moved), ...mine });
  assert.equal(backups(file).length, 1);
  // A cwd (the global entry relies on Roo's default) or another transport is not ours.
  for (const stale of [{ ...base, cwd: '/elsewhere' }, { type: 'streamable-http', url: 'https://example.com/mcp' }]) {
    put(file, JSON.stringify({ mcpServers: { baton: stale } }));
    r = await run(s, 'roo', 'write');
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(servers('roo', readFileSync(file, 'utf8')).baton, base);
  }
  // A file with no mcpServers gets the key, and --remove leaves an empty one.
  put(file, '{\n  "other": 1\n}\n');
  assert.equal((await run(s, 'roo', 'write')).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { other: 1, mcpServers: { baton: base } });
  assert.equal((await run(s, 'roo', 'remove')).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { other: 1, mcpServers: {} });
});

test('roo reads strict JSON: comments are refused and the file left alone; so is a path Roo would expand (${env:...}, ${workspaceFolder})', async () => {
  const s = sandbox('roo');
  const file = fileOf(s, 'roo');
  const commented = '{\n  // mine\n  "mcpServers": {}\n}\n';
  put(file, commented);
  let r = await run(s, 'roo', 'write');
  assert.equal(r.code, 1);
  assert.match(r.out, /not valid JSON/);
  assert.equal(readFileSync(file, 'utf8'), commented);
  rmSync(file);
  for (const mcp of ['/opt/${env:HOME}/baton/mcp.js', '/opt/${workspaceFolder}/baton/mcp.js']) {
    r = await run(s, 'roo', 'write', { input: { ...s.input, mcp } });
    assert.equal(r.code, 1);
    assert.match(r.out, /Roo Code reads \${env:NAME} and \${workspaceFolder}/);
    assert.match(r.out, /Nothing changed/);
    assert.ok(!existsSync(file));
  }
  // A plain $ is not Roo's syntax.
  assert.equal((await run(s, 'roo', 'write', { input: { ...s.input, mcp: '/opt/$HOME/baton/mcp.js' } })).code, 0);
});

test("kilo: the project's kilo.json, or the file it already has; the reply says the gallery does not draw and how to check; the entry has no token", async () => {
  const s = sandbox('kilo');
  let r = await run(s, 'kilo', 'write');
  assert.equal(r.code, 0, r.out);
  const first = fileOf(s, 'kilo');
  assert.equal(first, path.join(s.project, 'kilo.json'));
  assert.deepEqual(JSON.parse(readFileSync(first, 'utf8')), { mcp: { baton: entryFor('kilo', s.input) } });
  assert.ok(!/bt_|token/i.test(readFileSync(first, 'utf8')), 'no token in the file');
  assert.match(r.out, /as agent "kilo"/);
  assert.match(r.out, /kilo mcp list/);
  assert.match(r.out, /does not draw MCP Apps views/);
  assert.match(r.out, /the tools still answer in text/);
  // An existing .kilo/kilo.jsonc is the file kilo mcp add would use: comments and trailing commas stay.
  rmSync(first);
  const jsonc = path.join(s.project, '.kilo', 'kilo.jsonc');
  const text = '{\n  // mine\n  "mcp": {\n    "github": { "type": "local", "command": ["gh-mcp"], },\n  },\n}\n';
  put(jsonc, text);
  r = await run(s, 'kilo', 'write');
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(jsonc), r.out);
  assert.ok(!existsSync(path.join(s.project, 'kilo.json')));
  const after = readFileSync(jsonc, 'utf8');
  assert.ok(after.includes('// mine'));
  assert.equal((servers('kilo', after).baton as { enabled: boolean }).enabled, true);
  // --remove finds the file that has the entry, even when kilo mcp add would pick another one first.
  put(path.join(s.project, 'kilo.jsonc'), '{}\n');
  r = await run(s, 'kilo', 'remove');
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(jsonc, 'utf8'), text);
  assert.equal(readFileSync(path.join(s.project, 'kilo.jsonc'), 'utf8'), '{}\n');
});

test('kilo --global: kilo.json in $XDG_CONFIG_HOME/kilo or $KILO_CONFIG_DIR; a user-set timeout is kept, a switched-off entry is switched on', async () => {
  const s = sandbox('kilo');
  const dir = path.join(s.env.XDG_CONFIG_HOME, 'kilo');
  assert.equal((await run(s, 'kilo', 'write', { global: true })).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'kilo.json'), 'utf8')), { mcp: { baton: entryFor('kilo', s.input) } });
  assert.ok(!existsSync(fileOf(s, 'kilo')), 'the project file was not made');
  const other = path.join(s.root, 'kilo-profile');
  assert.equal((await run(s, 'kilo', 'write', { global: true, env: { ...s.env, KILO_CONFIG_DIR: other } })).code, 0);
  assert.ok(existsSync(path.join(other, 'kilo.json')));
  // timeout is the user's; enabled: false is not.
  const file = fileOf(s, 'kilo');
  const base = entryFor('kilo', s.input);
  put(file, JSON.stringify({ mcp: { baton: { ...base, timeout: 20000 } } }));
  let r = await run(s, 'kilo', 'write');
  assert.match(r.out, /nothing to change/);
  put(file, JSON.stringify({ mcp: { baton: { ...base, enabled: false, timeout: 20000 } } }));
  r = await run(s, 'kilo', 'write');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('kilo', readFileSync(file, 'utf8')).baton, { ...base, enabled: true, timeout: 20000 });
});

test('kilo substitutes {env:NAME} and {file:path} in its config: a path with either is refused', async () => {
  const s = sandbox('kilo');
  for (const mcp of ['/opt/{env:HOME}/baton/mcp.js', '/opt/{file:x}/baton/mcp.js']) {
    const r = await run(s, 'kilo', 'write', { input: { ...s.input, mcp } });
    assert.equal(r.code, 1);
    assert.match(r.out, /Kilo Code reads \{env:NAME\} and \{file:path\}/);
    assert.ok(!existsSync(fileOf(s, 'kilo')));
  }
});

test('zed: the project\'s .zed/settings.json, or the user file: ~/.config/zed on macOS and Linux, $XDG_CONFIG_HOME/zed on Linux, %APPDATA%\\Zed on Windows', () => {
  const posix = { platform: 'linux' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  const options = { home: '/home/ana', env: {} };
  assert.equal(configFile('zed', posix, options), '/p/.zed/settings.json');
  assert.equal(configFile('zed', posix, { ...options, global: true }), '/home/ana/.config/zed/settings.json');
  assert.equal(configFile('zed', { ...posix, platform: 'darwin' }, { home: '/Users/ana', env: { XDG_CONFIG_HOME: '/srv/xdg' }, global: true }), '/Users/ana/.config/zed/settings.json', 'macOS ignores XDG_CONFIG_HOME');
  assert.equal(configFile('zed', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg' }, global: true }), '/srv/xdg/zed/settings.json');
  assert.equal(configFile('zed', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: 'rel', FLATPAK_XDG_CONFIG_HOME: '' }, global: true }), '/home/ana/.config/zed/settings.json', 'a relative XDG_CONFIG_HOME is ignored');
  assert.equal(configFile('zed', posix, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg', FLATPAK_XDG_CONFIG_HOME: '/flat/config' }, global: true }), '/flat/config/zed/settings.json');
  assert.equal(configFile('zed', win, { home: 'C:\\Users\\Ana Li', env: { APPDATA: 'D:\\Roaming' }, global: true }), 'D:\\Roaming\\Zed\\settings.json');
  assert.equal(configFile('zed', win, { home: 'C:\\Users\\Ana Li', env: {}, global: true }), 'C:\\Users\\Ana Li\\AppData\\Roaming\\Zed\\settings.json');
  assert.equal(configFile('zed', win, { home: 'C:\\Users\\Ana Li', env: {} }), 'C:\\p\\.zed\\settings.json');
});

test('zed: the entry is the flat { command, args } with this Node by its absolute path and the label zed; no type, no --root, the token is never in it', () => {
  const input: ConnectInput = { mcp: '/c/code/dist/mcp.js', agent: 'zed', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'darwin' };
  assert.deepEqual(entryFor('zed', input), { command: '/n/bin/node', args: ['/c/code/dist/mcp.js', '--agent', 'zed'] });
  assert.ok(!JSON.stringify(entryFor('zed', input)).includes('bt_'));
});

test("zed: the project's .zed/settings.json; the reply says to trust the worktree, that the gallery does not draw, and how to check; the entry has no token", async () => {
  const s = sandbox('zed');
  const file = fileOf(s, 'zed');
  assert.equal(file, path.join(s.project, '.zed', 'settings.json'));
  const { code, out } = await run(s, 'zed', 'write');
  assert.equal(code, 0, out);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { context_servers: { baton: entryFor('zed', s.input) } });
  assert.deepEqual((servers('zed', readFileSync(file, 'utf8')).baton as { args: string[] }).args.slice(1), ['--agent', 'zed']);
  assert.ok(!/bt_|token/i.test(readFileSync(file, 'utf8')), 'no token in the file');
  assert.match(out, /The entry holds no token/);
  assert.match(out, /as agent "zed"/);
  assert.match(out, /trusted/);
  assert.match(out, /MCP Servers/);
  assert.match(out, /does not draw MCP Apps views/);
  assert.match(out, /the tools still answer in text/);
  // Nothing else was written: no user settings, no other project file.
  assert.deepEqual(readdirSync(path.join(s.project, '.zed')), ['settings.json']);
  assert.ok(!existsSync(fileOf(s, 'zed', true)), 'no user file was made');
});

test("zed --global: Zed's own settings.json, the same entry; the project file is not made", async () => {
  const s = sandbox('zed');
  const folder = process.platform === 'win32' ? path.join(s.env.APPDATA, 'Zed') : process.platform === 'darwin' ? path.join(s.home, '.config', 'zed') : path.join(s.env.XDG_CONFIG_HOME, 'zed');
  const user = fileOf(s, 'zed', true);
  assert.equal(user, path.join(folder, 'settings.json'));
  const { code, out } = await run(s, 'zed', 'write', { global: true });
  assert.equal(code, 0, out);
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { context_servers: { baton: entryFor('zed', s.input) } });
  assert.ok(!existsSync(fileOf(s, 'zed')), 'the project file was not made');
  assert.match(out, /applies to every project/);
  assert.equal((await run(s, 'zed', 'remove', { global: true })).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { context_servers: {} });
});

test("zed: an entry in the older nested shape is replaced; the user's enabled, remote and timeout stay; the same entry is \"nothing to change\"", async () => {
  const s = sandbox('zed');
  const file = fileOf(s, 'zed');
  const flat = entryFor('zed', s.input);
  // Nested command with `source`, as Zed wrote it before its own migration.
  put(file, '{\n  // mine\n  "context_servers": {\n    "baton": { "source": "custom", "command": { "path": "node", "args": ["/old/mcp.js"] } }\n  }\n}\n');
  let r = await run(s, 'zed', 'write');
  assert.equal(r.code, 0, r.out);
  assert.ok(readFileSync(file, 'utf8').includes('// mine'));
  assert.deepEqual(servers('zed', readFileSync(file, 'utf8')).baton, flat);
  // Switched off in Zed's MCP Servers screen, with a timeout: kept, and the same entry is nothing to change.
  put(file, JSON.stringify({ context_servers: { baton: { ...flat, enabled: false, timeout: 120 } } }));
  r = await run(s, 'zed', 'write');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /nothing to change/);
  put(file, JSON.stringify({ context_servers: { baton: { enabled: false, remote: true, timeout: 120, command: 'node', args: ['/old/mcp.js'] } } }));
  r = await run(s, 'zed', 'write');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(servers('zed', readFileSync(file, 'utf8')).baton, { ...flat, enabled: false, remote: true, timeout: 120 });
});

test("zed: a file with no context_servers gets one, the rest untouched; the keys of other tools are not Zed's", async () => {
  const s = sandbox('zed');
  const file = fileOf(s, 'zed');
  put(file, '{\n  // theme\n  "theme": "One Light",\n  "mcpServers": { "not": "zed\'s" }\n}\n');
  assert.equal((await run(s, 'zed', 'write')).code, 0);
  const after = readFileSync(file, 'utf8');
  assert.ok(after.includes('// theme'));
  assert.deepEqual(JSON.parse(blankJsonComments(after)), { theme: 'One Light', mcpServers: { not: "zed's" }, context_servers: { baton: entryFor('zed', s.input) } });
});

test("pi: the project's .pi/mcp.json by default, the agent dir's mcp.json with --global; plain JSON, the user's fields on the entry kept; no gallery", async () => {
  const s = sandbox('pi');
  const proj = fileOf(s, 'pi');
  assert.equal(proj, path.join(s.project, '.pi', 'mcp.json'));
  assert.equal(fileOf(s, 'pi', true), path.join(s.home, '.pi', 'agent', 'mcp.json'));
  put(proj, fixture('pi', true).text);
  const r = await run(s, 'pi', 'write');
  assert.equal(r.code, 0, r.out);
  const text = readFileSync(proj, 'utf8');
  for (const k of fixture('pi', false).keep) assert.ok(text.includes(k), k);
  assert.deepEqual(servers('pi', text).baton, entryFor('pi', s.input));
  assert.match(r.out, /reads it only after you trust the project/);
  assert.match(r.out, /does not render MCP Apps views/);
  assert.match(r.out, /pi mcp list/);
  // Plain JSON: a comment is refused and the file left alone.
  put(proj, '{\n  // mine\n  "mcpServers": {}\n}\n');
  const bad = await run(s, 'pi', 'write');
  assert.equal(bad.code, 1);
  assert.equal(readFileSync(proj, 'utf8'), '{\n  // mine\n  "mcpServers": {}\n}\n');
  // The user's fields on the entry (set by pi mcp add or /mcp) are kept on update and are not a difference.
  const flat = entryFor('pi', s.input);
  put(proj, JSON.stringify({ mcpServers: { baton: { ...flat, enabled: false, exposure: 'deferred', timeout: 120, env: { A: '1' } } } }));
  const same = await run(s, 'pi', 'write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  put(proj, JSON.stringify({ mcpServers: { baton: { enabled: false, timeout: 120, command: 'node', args: ['/old/mcp.js'] } } }));
  const upd = await run(s, 'pi', 'write');
  assert.equal(upd.code, 0, upd.out);
  assert.deepEqual(servers('pi', readFileSync(proj, 'utf8')).baton, { ...flat, enabled: false, timeout: 120 });
  // --global: the agent dir's mcp.json ($PI_CODING_AGENT_DIR), the project file not made.
  const g = sandbox('pi');
  const e = { ...g.env, PI_CODING_AGENT_DIR: path.join(g.home, 'pi-agent') };
  const user = configFile('pi', g.input, { home: g.home, env: e, global: true });
  assert.equal(user, path.join(g.home, 'pi-agent', 'mcp.json'));
  const w = await run(g, 'pi', 'write', { global: true, env: e });
  assert.equal(w.code, 0, w.out);
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { mcpServers: { baton: entryFor('pi', g.input) } });
  assert.ok(!existsSync(path.join(g.project, '.pi')));
  assert.match(w.out, /applies to every project/);
  const rm = await run(g, 'pi', 'remove', { global: true, env: e });
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { mcpServers: {} });
});

test("jcode: the project's .jcode/mcp.json by default, the home's mcp.json with --global; plain JSON, the user's fields on the entry kept; no gallery", async () => {
  const s = sandbox('jcode');
  const proj = fileOf(s, 'jcode');
  assert.equal(proj, path.join(s.project, '.jcode', 'mcp.json'));
  assert.equal(fileOf(s, 'jcode', true), path.join(s.home, '.jcode', 'mcp.json'));
  put(proj, fixture('jcode', true).text);
  const r = await run(s, 'jcode', 'write');
  assert.equal(r.code, 0, r.out);
  const text = readFileSync(proj, 'utf8');
  for (const k of fixture('jcode', false).keep) assert.ok(text.includes(k), k);
  assert.deepEqual(servers('jcode', text).baton, entryFor('jcode', s.input));
  assert.match(r.out, /reads mcp\.json when it starts/);
  assert.match(r.out, /draws no MCP Apps views/);
  // Plain JSON: a comment is refused and the file left alone.
  put(proj, '{\n  // mine\n  "mcpServers": {}\n}\n');
  const bad = await run(s, 'jcode', 'write');
  assert.equal(bad.code, 1);
  assert.equal(readFileSync(proj, 'utf8'), '{\n  // mine\n  "mcpServers": {}\n}\n');
  // The user's fields on the entry (timeout_secs, shared, enabled) are kept on update and are not a difference.
  const flat = entryFor('jcode', s.input);
  put(proj, JSON.stringify({ mcpServers: { baton: { ...flat, timeout_secs: 120, shared: false, enabled: false } } }));
  const same = await run(s, 'jcode', 'write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  put(proj, JSON.stringify({ mcpServers: { baton: { shared: false, timeout_secs: 120, command: 'node', args: ['/old/mcp.js'] } } }));
  const upd = await run(s, 'jcode', 'write');
  assert.equal(upd.code, 0, upd.out);
  assert.deepEqual(servers('jcode', readFileSync(proj, 'utf8')).baton, { ...flat, shared: false, timeout_secs: 120 });
  // --global: the home's mcp.json ($JCODE_HOME), the project file not made.
  const g = sandbox('jcode');
  const e = { ...g.env, JCODE_HOME: path.join(g.home, 'jh') };
  const user = configFile('jcode', g.input, { home: g.home, env: e, global: true });
  assert.equal(user, path.join(g.home, 'jh', 'mcp.json'));
  const w = await run(g, 'jcode', 'write', { global: true, env: e });
  assert.equal(w.code, 0, w.out);
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { mcpServers: { baton: entryFor('jcode', g.input) } });
  assert.ok(!existsSync(path.join(g.project, '.jcode')));
  assert.match(w.out, /applies to every project/);
  const rm = await run(g, 'jcode', 'remove', { global: true, env: e });
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { mcpServers: {} });
});

test('jcode: an mcp.json jcode itself wrote (key "servers") is edited under "servers", so jcode can still parse it; a file with both keys is refused', async () => {
  const s = sandbox('jcode');
  const proj = fileOf(s, 'jcode');
  const flat = entryFor('jcode', s.input);
  // jcode's McpConfig serializes the map as "servers" ("mcpServers" is only a read alias, and serde rejects a
  // file holding both keys); jcode's own save_to_file (its Codex import) writes "servers".
  const own = {
    servers: {
      other: { command: 'other-server', args: ['--flag'], env: { NAME: 'café' } },
      baton: { command: 'node', args: ['/old/mcp.js'], timeout_secs: 60 },
    },
  };
  put(proj, JSON.stringify(own, null, 2) + '\n');
  const r = await run(s, 'jcode', 'write');
  assert.equal(r.code, 0, r.out);
  const written = JSON.parse(readFileSync(proj, 'utf8')) as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(written), ['servers'], 'one key only');
  assert.deepEqual(written.servers!.other, own.servers.other);
  assert.deepEqual(written.servers!.baton, { ...flat, timeout_secs: 60 });
  // Nothing to change on the second run; remove takes baton out of "servers" and keeps the rest.
  const same = await run(s, 'jcode', 'write');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /nothing to change/);
  const rm = await run(s, 'jcode', 'remove');
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(JSON.parse(readFileSync(proj, 'utf8')), { servers: { other: own.servers.other } });

  // Both keys: jcode would fail to parse the file, so nothing is written.
  const both = sandbox('jcode');
  const bothFile = fileOf(both, 'jcode');
  const bothText = JSON.stringify({ servers: {}, mcpServers: {} }, null, 2);
  put(bothFile, bothText);
  const bad = await run(both, 'jcode', 'write');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /has both "servers" and "mcpServers"; jcode reads a file with exactly one of them/);
  assert.equal(readFileSync(bothFile, 'utf8'), bothText);
});

// ---------------------------------------------------------------------------------------------
// DeepSeek Harness: the home patch layer ($DSH_HOME/cordis.patch.yml), a YAML list with one inserted dsh-mcp-client row.

test('dsh: the home patch layer parsed by a strict YAML subset check; plan/remove keep comments and other rows', () => {
  const entry = { command: '/n/bin/node', args: ['/c/mcp.js', '--agent', 'dsh'] };
  const row = dshEntryLines(entry).join('\n');
  // A template file with comments and []: the [] is replaced, the comments stay; remove puts [] back byte for byte.
  const tpl = '# Your patch layer\n# second line\n[]\n';
  const added = planDshPatch(tpl, entry);
  assert.equal(added.status, 'add');
  assert.equal(added.text, '# Your patch layer\n# second line\n' + row + '\n');
  assert.equal(planDshPatch(added.text, entry).status, 'same');
  const updated = planDshPatch(added.text, { command: '/other/node', args: ['/o/mcp.js', '--agent', 'dsh'] });
  assert.equal(updated.status, 'update');
  assert.match(updated.text, /command: '\/other\/node'/);
  const back = removeDshPatch(updated.text);
  assert.equal(back.status, 'remove');
  assert.equal(back.text, tpl);

  // Other rows and comments keep their bytes; Baton's row is appended after a blank line and cut cleanly.
  const other = "# mine\n- id: tool-a\n  disabled: false\n- insert:\n    - id: memory\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: memorix\n        transport: stdio\n        command: memorix\n        args: [serve]\n";
  const both = planDshPatch(other, entry);
  assert.equal(both.status, 'add');
  assert.ok(both.text.startsWith(other + '\n'), 'other rows untouched');
  assert.ok(both.text.includes(row));
  assert.equal(removeDshPatch(both.text).text, other, 'byte for byte back');
  // A comment the person adds after Baton's row is the file's, not Baton's: re-runs keep it and stay a no-op.
  const noted = both.text + '\n# my note about baton\n';
  assert.equal(planDshPatch(noted, entry).status, 'same');
  assert.equal(planDshPatch(noted, entry).text, noted);
  const notedUpdate = planDshPatch(noted, { command: '/other/node', args: ['/o/mcp.js', '--agent', 'dsh'] });
  assert.equal(notedUpdate.status, 'update');
  assert.ok(notedUpdate.text.endsWith('        args: [\'/o/mcp.js\', \'--agent\', \'dsh\']\n\n# my note about baton\n'), notedUpdate.text);
  const notedBack = removeDshPatch(noted);
  assert.equal(notedBack.status, 'remove');
  assert.ok(notedBack.text.startsWith(other), 'the user row keeps its bytes');
  assert.ok(notedBack.text.includes('# my note about baton\n'), 'the comment after Baton\'s row stays');
  // A comment between Baton's row and another row stays too, and no blank line is left at the top.
  const nextRow = both.text + '# between\n- id: later\n  disabled: false\n';
  const cutNext = removeDshPatch(nextRow);
  assert.ok(cutNext.text.startsWith('# mine\n- id: tool-a'), cutNext.text);
  assert.ok(cutNext.text.includes('# between\n- id: later\n  disabled: false\n'), cutNext.text);
  // A comment inside Baton's row is never silently dropped: an unchanged row is a no-op, a change is refused.
  const annotated = added.text.replace('      config:\n', '      # why baton\n      config:\n');
  assert.equal(planDshPatch(annotated, entry).status, 'same');
  assert.equal(planDshPatch(annotated, entry).text, annotated);
  assert.throws(() => planDshPatch(annotated, { command: '/other/node', args: ["/o/mcp.js"] }), /comment inside it/);
  assert.throws(() => removeDshPatch(annotated), /comment inside it/);

  assert.equal(removeDshPatch('[]\n').status, 'absent');
  // Not a plain block list: refused, not guessed.
  assert.throws(() => planDshPatch('[ { id: x } ]\n', entry), /not a plain block-style YAML list/);
  assert.throws(() => planDshPatch('key: value\n', entry), /not a plain block-style YAML list/);
  assert.throws(() => planDshPatch('\t- id: x\n', entry), /tab in the indentation/);
  assert.throws(() => planDshPatch('[]\n- id: x\n', entry), /mixes "\[\]" with other entries/);
});

test('dsh: --write adds the inserted @deepseek-ai/dsh-mcp-client row to $DSH_HOME/cordis.patch.yml in a temp HOME; re-run is a no-op; --remove deletes the file Baton made; the whole flow is in text', async () => {
  const s = sandbox('dsh');
  const dshHome = path.join(s.home, '.dsh');
  const file = fileOf(s, 'dsh');
  assert.equal(file, path.join(dshHome, 'cordis.patch.yml'));
  // No dsh home: refused, nothing is created.
  const missing = await run(s, 'dsh', 'write');
  assert.equal(missing.code, 1);
  assert.match(missing.out, /DeepSeek Harness home \(.*\.dsh\) does not exist/);
  assert.equal(existsSync(file), false);
  mkdirSync(dshHome);
  const first = await run(s, 'dsh', 'write');
  assert.equal(first.code, 0, first.out);
  const written = readFileSync(file, 'utf8');
  assert.equal(written, dshEntryLines(entryFor('dsh', s.input)).join('\n') + '\n');
  assert.ok(written.includes("name: '@deepseek-ai/dsh-mcp-client'"));
  assert.ok(written.includes('transport: stdio'));
  assert.ok(written.includes(`command: '${entryFor('dsh', s.input).command}'`));
  assert.ok(written.includes("args: ['" + s.input.mcp + "', '--agent', 'dsh']"));
  assert.ok(!written.includes('token'), 'no token in the patch');
  assert.equal(first.out.includes('+    - id: mcp-baton'), true, 'the diff is shown');
  const again = await run(s, 'dsh', 'write');
  assert.equal(again.code, 0);
  assert.match(again.out, /already has this baton entry in .* nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), written);
  const rm = await run(s, 'dsh', 'remove');
  assert.equal(rm.code, 0, rm.out);
  assert.match(rm.out, /the patch file Baton made: deleted/);
  assert.equal(existsSync(file), false, 'a file Baton made is removed again');
  assert.match((await run(s, 'dsh', 'remove')).out, /does not exist: nothing to remove/);

  // A profile template (comments + []) is an existing file: the rows go in place of [], and --remove gives it back byte for byte.
  const tpl = '# Your patch layer for this dsh profile.\n[]\n';
  writeFileSync(file, tpl);
  const intoTpl = await run(s, 'dsh', 'write');
  assert.equal(intoTpl.code, 0, intoTpl.out);
  assert.equal(readFileSync(file, 'utf8'), '# Your patch layer for this dsh profile.\n' + dshEntryLines(entryFor('dsh', s.input)).join('\n') + '\n');
  const out = await run(s, 'dsh', 'remove');
  assert.equal(out.code, 0, out.out);
  assert.equal(readFileSync(file, 'utf8'), tpl);

  // Other user rows are kept; shell-quoting: a path with a quote is escaped for YAML.
  const keep = "- id: tool-session-control\n  disabled: false\n";
  writeFileSync(file, keep);
  const quoted = sandbox('dsh');
  mkdirSync(path.join(quoted.home, '.dsh'));
  const tricky = { ...quoted.input, mcp: "/c/o'neil/mcp.js" };
  const w = await run(quoted, 'dsh', 'write', { input: tricky });
  assert.equal(w.code, 0, w.out);
  const trickyText = readFileSync(fileOf(quoted, 'dsh'), 'utf8');
  assert.ok(trickyText.includes("args: ['/c/o''neil/mcp.js', '--agent', 'dsh']"), trickyText);
  const kept = await run(s, 'dsh', 'write');
  assert.equal(kept.code, 0, kept.out);
  assert.ok(readFileSync(file, 'utf8').startsWith(keep), 'the other row keeps its bytes');
  // --global is not taken (one file for every profile).
  const g = await run(s, 'dsh', 'write', { global: true });
  assert.equal(g.code, 1);
  assert.match(g.out, /has one config file for every project/);
  // A broken file is refused and left as it is.
  writeFileSync(file, '[ { id: x } ]\n');
  const bad = await run(s, 'dsh', 'write');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /not a plain block-style YAML list/);
  assert.equal(readFileSync(file, 'utf8'), '[ { id: x } ]\n');
});

test('dsh: $DSH_HOME moves the home patch layer; dsh Home need not be ~/.dsh', async () => {
  const s = sandbox('dsh');
  const alt = path.join(s.root, 'custom-dsh');
  mkdirSync(alt);
  const env = { ...s.env, DSH_HOME: alt };
  const r = await run(s, 'dsh', 'write', { env });
  assert.equal(r.code, 0, r.out);
  assert.equal(existsSync(path.join(alt, 'cordis.patch.yml')), true);
  assert.equal(existsSync(path.join(s.home, '.dsh')), false);
  // A set DSH_HOME that does not exist is refused by name.
  const nope = await run(s, 'dsh', 'write', { env: { ...s.env, DSH_HOME: path.join(s.root, 'nope') } });
  assert.equal(nope.code, 1);
  assert.match(nope.out, /DSH_HOME/);
});

// ---------------------------------------------------------------------------------------------
// Continue: a block file of Baton's own (.continue/mcpServers/baton.yaml), written whole.

test("continue: the project's .continue/mcpServers/baton.yaml, or with --global the one in ~/.continue (an absolute $CONTINUE_GLOBAL_DIR); posix and win32 built their own way", () => {
  const linux = { platform: 'linux' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  assert.equal(configFile('continue', linux, { home: '/home/ana', env: {} }), path.posix.join('/p', '.continue', 'mcpServers', 'baton.yaml'));
  assert.equal(configFile('continue', linux, { home: '/home/ana', env: {}, global: true }), path.posix.join('/home/ana', '.continue', 'mcpServers', 'baton.yaml'));
  assert.equal(configFile('continue', { ...linux, platform: 'darwin' }, { home: '/home/ana', env: { CONTINUE_GLOBAL_DIR: '/srv/continue' }, global: true }), '/srv/continue/mcpServers/baton.yaml');
  assert.equal(configFile('continue', linux, { home: '/home/ana', env: { CONTINUE_GLOBAL_DIR: 'rel' }, global: true }), '/home/ana/.continue/mcpServers/baton.yaml', 'a relative one is not taken (and --global refuses it)');
  assert.equal(configFile('continue', win, { home: 'C:\\Users\\Ana Li', env: {}, global: true }), path.win32.join('C:\\Users\\Ana Li', '.continue', 'mcpServers', 'baton.yaml'));
  assert.equal(configFile('continue', win, { home: 'C:\\Users\\Ana Li', env: { CONTINUE_GLOBAL_DIR: 'D:\\cont' }, global: true }), 'D:\\cont\\mcpServers\\baton.yaml');
  assert.equal(configFile('continue', win, { home: 'C:\\Users\\Ana Li', env: {} }), 'C:\\p\\.continue\\mcpServers\\baton.yaml');
});

test('continue and goose: the entry is { command, args } with this Node by its absolute path and the label of the handoffs (continue, goose); no token', () => {
  const input: ConnectInput = { mcp: '/c/code/dist/mcp.js', agent: 'continue', node: 'node', nodeAbsolute: '/n/bin/node', project: '/p', platform: 'linux' };
  assert.deepEqual(entryFor('continue', input), { command: '/n/bin/node', args: ['/c/code/dist/mcp.js', '--agent', 'continue'] });
  assert.deepEqual(entryFor('goose', { ...input, agent: 'goose' }), { command: '/n/bin/node', args: ['/c/code/dist/mcp.js', '--agent', 'goose'] });
  const yaml = continueYaml(entryFor('continue', input));
  assert.equal(yaml, 'name: Baton\nversion: 0.0.1\nschema: v1\nmcpServers:\n  - name: baton\n    type: stdio\n    command: "/n/bin/node"\n    args:\n      - "/c/code/dist/mcp.js"\n      - "--agent"\n      - "continue"\n');
  assert.ok(!yaml.includes('bt_'));
});

test("continue: a new block file; a re-run changes nothing; the reply says Agent mode, the gallery and cn; --remove deletes the file after a backup", async () => {
  const s = sandbox('continue');
  const file = fileOf(s, 'continue');
  assert.equal(file, path.join(s.project, '.continue', 'mcpServers', 'baton.yaml'));
  const { code, out } = await run(s, 'continue', 'write');
  assert.equal(code, 0, out);
  assert.match(out, /^\+name: Baton$/m, 'the diff is shown');
  const written = readFileSync(file, 'utf8');
  assert.equal(written, continueYaml(entryFor('continue', s.input)));
  assert.match(written, /- "--agent"\n {6}- "continue"\n$/);
  assert.ok(!/bt_|token/i.test(written), 'no token in the file');
  assert.match(out, /The entry holds no token/);
  assert.match(out, /as agent "continue"/);
  assert.match(out, /Agent mode/);
  assert.match(out, /MCP Apps views/);
  assert.match(out, /cn command line reads ~\/\.continue\/config\.yaml/);
  assert.ok(!existsSync(fileOf(s, 'continue', true)), 'no global file was made');
  assert.deepEqual(backups(file), []);

  const again = await run(s, 'continue', 'write');
  assert.match(again.out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), written);

  const removed = await run(s, 'continue', 'remove');
  assert.equal(removed.code, 0, removed.out);
  assert.match(removed.out, /Removed Baton from Continue .*deleted/);
  assert.ok(!existsSync(file), 'the block file is gone');
  const [copy, ...more] = backups(file);
  assert.equal(more.length, 0);
  assert.equal(readFileSync(path.join(path.dirname(file), copy!), 'utf8'), written, 'the backup holds it');
  assert.match((await run(s, 'continue', 'remove')).out, /\) does not exist: nothing to remove/);
});

test("continue --global: the block file in $CONTINUE_GLOBAL_DIR (absolute) or ~/.continue; a relative $CONTINUE_GLOBAL_DIR is refused and nothing is written", async () => {
  const s = sandbox('continue');
  const home = fileOf(s, 'continue', true);
  assert.equal(home, path.join(s.home, '.continue', 'mcpServers', 'baton.yaml'));
  let r = await run(s, 'continue', 'write', { global: true });
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(home, 'utf8'), continueYaml(entryFor('continue', s.input)));
  assert.match(r.out, /global folder: it applies to every project/);
  assert.ok(!existsSync(path.join(s.project, '.continue')), 'the project file was not made');

  const dir = path.join(s.root, 'continue-global');
  const env = { ...s.env, CONTINUE_GLOBAL_DIR: dir };
  r = await run(s, 'continue', 'write', { global: true, env });
  assert.equal(r.code, 0, r.out);
  assert.ok(existsSync(path.join(dir, 'mcpServers', 'baton.yaml')));
  assert.equal((await run(s, 'continue', 'remove', { global: true, env })).code, 0);
  assert.ok(!existsSync(path.join(dir, 'mcpServers', 'baton.yaml')));

  const relative = await run(s, 'continue', 'write', { global: true, env: { ...s.env, CONTINUE_GLOBAL_DIR: 'my-continue' } });
  assert.equal(relative.code, 1);
  assert.match(relative.out, /CONTINUE_GLOBAL_DIR is "my-continue", a relative path.*Nothing changed/);
  assert.ok(!existsSync(path.join(s.project, 'my-continue')));
});

test("continue: a baton.yaml that is not Baton's is refused; the user's connectionTimeout is kept; a stale command is updated; a path with ${{ is refused", async () => {
  const s = sandbox('continue');
  const file = fileOf(s, 'continue');
  const theirs = 'name: My servers\nversion: 1.0.0\nschema: v1\nmcpServers:\n  - name: other\n    command: other-server\n';
  put(file, theirs);
  for (const action of ['write', 'remove'] as const) {
    const r = await run(s, 'continue', action);
    assert.equal(r.code, action === 'write' ? 1 : 0, r.out);
    assert.match(r.out, action === 'write' ? /not the file Baton writes.*\n.*Nothing changed/ : /not the file Baton writes: nothing to remove/);
  }
  assert.equal(readFileSync(file, 'utf8'), theirs);
  assert.deepEqual(backups(file), []);

  // Baton's own, from an older checkout, with a timeout the user set (CRLF, as an editor on Windows may save it).
  const old = continueYaml({ command: 'node', args: ['/old/place/code/dist/mcp.js', '--agent', 'continue'] }, '\r\n', '30');
  put(file, old);
  const r = await run(s, 'continue', 'write');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Update the baton entry/m);
  const now = readFileSync(file, 'utf8');
  assert.equal(now, continueYaml(entryFor('continue', s.input), '\r\n', '30'));
  assert.ok(!now.includes('/old/place/'));
  assert.equal(backups(file).length, 1);
  assert.match((await run(s, 'continue', 'write')).out, /nothing to change/);

  const t = sandbox('continue');
  const input = { ...t.input, mcp: path.join(t.root, '${{ secrets.X }}', 'mcp.js') };
  const refused = await run(t, 'continue', 'write', { input });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /Continue reads \$\{\{ \.\.\. \}\} in a block file as a template/);
  assert.ok(!existsSync(fileOf(t, 'continue')));
});

// ---------------------------------------------------------------------------------------------
// Goose: the baton extension under `extensions:` in its config.yaml, one splice of the text.

test("goose: config.yaml in ~/.config/goose (an absolute $XDG_CONFIG_HOME/goose), %APPDATA%\\Block\\goose\\config on Windows, $GOOSE_PATH_ROOT/config first; posix and win32 built their own way", () => {
  const linux = { platform: 'linux' as const, project: '/p' };
  const mac = { platform: 'darwin' as const, project: '/p' };
  const win = { platform: 'win32' as const, project: 'C:\\p' };
  assert.equal(configFile('goose', linux, { home: '/home/ana', env: {} }), path.posix.join('/home/ana', '.config', 'goose', 'config.yaml'));
  assert.equal(configFile('goose', mac, { home: '/home/ana', env: {} }), '/home/ana/.config/goose/config.yaml', 'macOS too: not ~/Library');
  assert.equal(configFile('goose', linux, { home: '/home/ana', env: { XDG_CONFIG_HOME: '/srv/xdg' } }), '/srv/xdg/goose/config.yaml');
  assert.equal(configFile('goose', linux, { home: '/home/ana', env: { XDG_CONFIG_HOME: 'rel' } }), '/home/ana/.config/goose/config.yaml', 'a relative XDG_CONFIG_HOME is ignored');
  assert.equal(configFile('goose', linux, { home: '/home/ana', env: { GOOSE_PATH_ROOT: '/g', XDG_CONFIG_HOME: '/srv/xdg' } }), '/g/config/config.yaml');
  assert.equal(configFile('goose', linux, { home: '/home/ana', env: { GOOSE_PATH_ROOT: 'g' } }), '/home/ana/.config/goose/config.yaml', 'a relative GOOSE_PATH_ROOT is ignored');
  assert.equal(configFile('goose', win, { home: 'C:\\Users\\Ana Li', env: { APPDATA: 'D:\\Roaming' } }), path.win32.join('D:\\Roaming', 'Block', 'goose', 'config', 'config.yaml'));
  assert.equal(configFile('goose', win, { home: 'C:\\Users\\Ana Li', env: {} }), 'C:\\Users\\Ana Li\\AppData\\Roaming\\Block\\goose\\config\\config.yaml');
  assert.equal(configFile('goose', win, { home: 'C:\\Users\\Ana Li', env: { GOOSE_PATH_ROOT: 'E:\\goose' } }), 'E:\\goose\\config\\config.yaml');
  assert.equal(configFile('goose', linux, { home: '/home/ana', env: {}, global: true }), configFile('goose', linux, { home: '/home/ana', env: {} }), 'one file');
});

/** A config.yaml as Goose writes it, with a comment and blank line the user added and two other extensions. */
const GOOSE_CONFIG = [
  'GOOSE_PROVIDER: anthropic',
  'GOOSE_MODEL: claude-sonnet-4',
  '# my extensions',
  'extensions:',
  '  developer:',
  '    bundled: true',
  '    display_name: Developer',
  '    enabled: true',
  '    name: developer',
  '    timeout: 300',
  '    type: builtin',
  '',
  '  fetch:',
  '    args:',
  '    - mcp-server-fetch',
  '    cmd: uvx',
  '    enabled: false',
  '    envs: {}',
  '    name: fetch',
  '    type: stdio',
  'GOOSE_MODE: smart_approve',
  '',
].join('\n');

test('goose: a missing config.yaml is not created (run goose configure first); nothing is written', async () => {
  const s = sandbox('goose');
  const file = fileOf(s, 'goose');
  const r = await run(s, 'goose', 'write');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /does not exist\. Goose has not been set up on this machine: run goose configure/);
  assert.match(r.out, /Nothing changed/);
  assert.ok(!existsSync(file));
  assert.ok(!existsSync(path.dirname(file)), 'not even the folder');
  assert.match((await run(s, 'goose', 'remove')).out, /\) does not exist: nothing to remove/);
});

test("goose: the baton extension is added after the others, comments and every other key kept; a re-run changes nothing; --remove gives the file back byte for byte", async () => {
  const s = sandbox('goose');
  const file = fileOf(s, 'goose');
  assert.equal(file, process.platform === 'win32' ? path.join(s.env.APPDATA, 'Block', 'goose', 'config', 'config.yaml') : path.join(s.env.XDG_CONFIG_HOME, 'goose', 'config.yaml'));
  put(file, GOOSE_CONFIG);
  const { code, out } = await run(s, 'goose', 'write');
  assert.equal(code, 0, out);
  assert.match(out, /^\+ {2}baton:$/m, 'the diff is shown');
  const written = readFileSync(file, 'utf8');
  const e = entryFor('goose', s.input);
  const lines = ['  baton:', '    name: baton', '    type: stdio', '    enabled: true', `    description: ${JSON.stringify(GOOSE_DESCRIPTION)}`, `    cmd: ${JSON.stringify(e.command)}`, `    args: [${e.args.map((a) => JSON.stringify(a)).join(', ')}]`, '    timeout: 300'];
  assert.equal(written, GOOSE_CONFIG.replace('    type: stdio\nGOOSE_MODE', `    type: stdio\n${lines.join('\n')}\nGOOSE_MODE`));
  assert.ok(written.includes('"--agent", "goose"'), 'the label goose');
  assert.ok(!/bt_|token/i.test(written), 'no token in the file');
  assert.equal(backups(file).length, 1);
  assert.match(out, /as agent "goose"/);
  assert.match(out, /Goose's user config: it applies to every project/);
  assert.match(out, /new session/);
  assert.match(out, /Goose Desktop renders MCP Apps views/);
  assert.match(out, /the Goose CLI is a terminal/);

  assert.match((await run(s, 'goose', 'write')).out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), written);
  assert.equal(backups(file).length, 1, 'no second backup');

  const removed = await run(s, 'goose', 'remove');
  assert.equal(removed.code, 0, removed.out);
  assert.equal(readFileSync(file, 'utf8'), GOOSE_CONFIG, '--remove gives the file back byte for byte');
  assert.match((await run(s, 'goose', 'remove')).out, /has no baton entry: nothing to remove/);
});

test("goose: a stale baton entry is replaced, the user's enabled, timeout and description kept; $GOOSE_PATH_ROOT names the folder; --global is refused", async () => {
  const s = sandbox('goose');
  const root = path.join(s.root, 'goose-root');
  const env = { ...s.env, GOOSE_PATH_ROOT: root };
  const file = path.join(root, 'config', 'config.yaml');
  assert.equal(configFile('goose', s.input, { home: s.home, env }), file);
  const stale = 'extensions:\n  baton:\n    args:\n    - /old/place/code/dist/mcp.js\n    - --agent\n    - goose\n    cmd: node\n    cwd: /somewhere\n    description: my handoffs\n    enabled: false\n    name: baton\n    timeout: 60\n    type: stdio\n  fetch:\n    cmd: uvx\n    enabled: true\n    name: fetch\n    type: stdio\n';
  put(file, stale);
  const r = await run(s, 'goose', 'write', { env });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Update the baton entry/m);
  const now = readFileSync(file, 'utf8');
  const e = entryFor('goose', s.input);
  assert.equal(now, `extensions:\n  baton:\n    name: baton\n    type: stdio\n    enabled: false\n    description: my handoffs\n    cmd: ${JSON.stringify(e.command)}\n    args: [${e.args.map((a) => JSON.stringify(a)).join(', ')}]\n    timeout: 60\n  fetch:\n    cmd: uvx\n    enabled: true\n    name: fetch\n    type: stdio\n`);
  assert.ok(!now.includes('/old/place/') && !now.includes('cwd:'), 'the old path and the cwd are gone (the diff showed it)');
  assert.match((await run(s, 'goose', 'write', { env })).out, /nothing to change/, 'switched off by the user: still the same entry');
  assert.ok(!existsSync(fileOf(s, 'goose')), 'the default folder was not touched');

  const g = await run(s, 'goose', 'write', { env, global: true });
  assert.equal(g.code, 1);
  assert.match(g.out, /--global is for .*Goose has one config file for every project\. Nothing changed\./);
});

test('goose: YAML this does not edit is refused with its line, and left alone', async () => {
  const s = sandbox('goose');
  const file = fileOf(s, 'goose');
  const cases: [string, RegExp][] = [
    ['GOOSE_PROVIDER: openai\nextensions:\n\tfetch:\n', /line 3 is indented with a tab/],
    ['{GOOSE_PROVIDER: openai, extensions: {}}\n', /line 1 is not a plain "key: value" line/],
    ['extensions:\n  baton: {cmd: node, args: [], enabled: true, type: stdio}\n', /line 2: the "baton" entry is written inline/],
    ['extensions:\n  baton:\n    cmd: &n node\n', /line 2: the "baton" entry uses an anchor, alias or tag/],
    ['extensions: [fetch]\n', /"extensions" \(line 1\) is written as "\[fetch\]"/],
    ['extensions: {}\nother: 1\nextensions: {}\n', /"extensions" is there twice \(line 1 and line 3\)/],
    ['GOOSE_MODE: auto\n---\nGOOSE_MODE: chat\n', /line 2: several YAML documents/],
  ];
  for (const [text, why] of cases) {
    put(file, text);
    for (const action of ['write', 'remove'] as const) {
      const r = await run(s, 'goose', action);
      assert.equal(r.code, 1, `${JSON.stringify(text)} ${action}: ${r.out}`);
      assert.match(r.out, why);
      assert.match(r.out, /Nothing changed/);
    }
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  assert.deepEqual(backups(file), []);
});

test('edits are one splice: add then remove gives every file back byte for byte, comments in place', () => {
  const entry = { type: 'stdio' as const, command: '/n/bin/node', args: ['/c/code/dist/mcp.js', '--agent', 'vscode'] };
  const jsonc = [
    '{\n  "servers": {\n    // add servers here\n  }\n}\n',
    '{\r\n  "servers": {\r\n    "a": { "command": "x" } // a\r\n  }\r\n}\r\n',
    '\ufeff{\n\t"servers": {\n\t\t"a": {\n\t\t\t"command": "x"\n\t\t}\n\t}\n}\n',
    '{"servers":{"a":{"command":"x"}}}',
    '{ "servers": { /* none yet */ } }\n',
    '{\n  // no servers yet\n  "inputs": []\n}\n',
  ];
  for (const text of jsonc) {
    const added = planJson(text, entry, { comments: true, key: 'servers' });
    assert.equal(added.status, 'add');
    assert.deepEqual((JSON.parse(blankJsonComments(added.text.replace(/^\ufeff/, ''))) as { servers: Record<string, unknown> }).servers.baton, entry);
    for (const comment of text.match(/\/\/[^\r\n]*|\/\*.*?\*\//g) ?? []) assert.ok(added.text.includes(comment), `${JSON.stringify(text)} keeps ${comment}`);
    if (text.includes('\r\n')) assert.ok(!/[^\r]\n/.test(added.text), 'CRLF stays CRLF');
    assert.equal(planJson(added.text, entry, { comments: true, key: 'servers' }).status, 'same');
    const removed = removeJson(added.text, { comments: true, key: 'servers' });
    if (text.includes('"servers"')) assert.equal(removed.text, text, `round trip of ${JSON.stringify(text)}`);
    else assert.deepEqual(JSON.parse(blankJsonComments(removed.text)), { inputs: [], servers: {} });
  }
  assert.throws(() => planJson('{"servers": []}', entry, { key: 'servers' }), /"servers" is not an object/);
  assert.throws(() => planJson('{"mcpServers": {"baton": {}, "baton": {}}}', entry), /names "baton" 2 times/);
});

test('copilot: the file is $COPILOT_HOME/mcp-config.json, a new one is private (0600), an existing one keeps its mode, and the entry is the label copilot with no token', async () => {
  const s = sandbox('copilot');
  const home = path.join(s.root, 'cp-home');
  s.env = { ...s.env, COPILOT_HOME: home };
  const file = path.join(home, 'mcp-config.json');
  const done = await run(s, 'copilot', 'write');
  assert.equal(done.code, 0, done.out);
  // The sandbox's own helper does not know COPILOT_HOME: the file is where the env says.
  assert.equal(configFile('copilot', s.input, { home: s.home, env: s.env }), file);
  assert.ok(!existsSync(path.join(s.home, '.copilot')), 'nothing in the default folder');
  const entry = (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: { baton: { type: string; command: string; args: string[]; tools: string[] } } }).mcpServers.baton;
  assert.equal(entry.type, 'local');
  assert.deepEqual(entry.tools, ['*']);
  assert.deepEqual(entry.args, [s.input.mcp, '--agent', 'copilot']);
  assert.ok(!/bt_|token/i.test(readFileSync(file, 'utf8')), 'no token in the file');
  assert.match(done.out, /Start copilot/);
  assert.match(done.out, /the tools still answer in text/);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600, 'a file made here is private, as Copilot makes it');
    chmodSync(file, 0o640);
    assert.equal((await run(s, 'copilot', 'remove')).code, 0);
    assert.equal(statSync(file).mode & 0o777, 0o640, 'an existing file keeps its mode');
  }
  // Without COPILOT_HOME it is ~/.copilot, in the temporary HOME.
  const d = sandbox('copilot');
  assert.equal((await run(d, 'copilot', 'write')).code, 0);
  assert.ok(existsSync(path.join(d.home, '.copilot', 'mcp-config.json')));
});

test('copilot: an entry with type stdio and no tools (the same server) is left alone; a narrowed tools list is replaced', async () => {
  const s = sandbox('copilot');
  const file = fileOf(s, 'copilot');
  const e = entryFor('copilot', s.input);
  const text = `{\n  // mine\n  "mcpServers": { "baton": { "type": "stdio", "command": ${JSON.stringify(e.command)}, "args": ${JSON.stringify(e.args)} } }\n}\n`;
  put(file, text);
  const same = await run(s, 'copilot', 'write');
  assert.match(same.out, /nothing to change/);
  assert.equal(readFileSync(file, 'utf8'), text);
  put(file, text.replace('"args"', '"tools": ["read"], "args"'));
  const changed = await run(s, 'copilot', 'write');
  assert.match(changed.out, /^Update the baton entry/m);
  assert.deepEqual((servers('copilot', readFileSync(file, 'utf8')).baton as { tools: string[] }).tools, ['*']);
});

test('copilot and --vscode-file root refuse a path with a $ in it (the host would read it as a variable); other clients do not', async () => {
  const s = sandbox('copilot');
  s.input = { ...s.input, mcp: path.join(s.root, 'clone$HOME', 'code', 'dist', 'mcp.js') };
  const file = fileOf(s, 'copilot');
  const refused = await run(s, 'copilot', 'write');
  assert.equal(refused.code, 1);
  assert.match(refused.out, /reads \$ in a server's command and arguments as an environment variable/);
  assert.match(refused.out, /Nothing changed/);
  assert.ok(!existsSync(file), 'nothing was written');
  const root = await run(s, 'vscode', 'write', { vscodeFile: 'root' });
  assert.equal(root.code, 1);
  assert.match(root.out, /The project's \.mcp\.json reads \$/);
  assert.ok(!existsSync(path.join(s.project, '.mcp.json')));
  // VS Code's own file and the others expand nothing there: written as before.
  assert.equal((await run(s, 'vscode', 'write')).code, 0);
  assert.equal((await run(s, 'cursor', 'write')).code, 0);
  // Taking it out is never refused.
  assert.match((await run(s, 'copilot', 'remove')).out, /nothing to remove/);
});

test('--vscode-file root: the project .mcp.json under mcpServers with VS Code\'s entry; the default is unchanged; comments refused; Claude Code\'s entry in that file is replaced, others kept; --remove is byte for byte', async () => {
  const s = sandbox('vscode');
  // Default: .vscode/mcp.json under servers, and no .mcp.json.
  assert.equal((await run(s, 'vscode', 'write')).code, 0);
  const own = path.join(s.project, '.vscode', 'mcp.json');
  assert.deepEqual(JSON.parse(readFileSync(own, 'utf8')), { servers: { baton: entryFor('vscode', s.input) } });
  assert.ok(!existsSync(path.join(s.project, '.mcp.json')));
  assert.equal((await run(s, 'vscode', 'write', { vscodeFile: 'vscode' })).out.includes('nothing to change'), true, 'vscode is the default spelled out');

  const r = sandbox('vscode');
  const file = path.join(r.project, '.mcp.json');
  const first = await run(r, 'vscode', 'write', { vscodeFile: 'root' });
  assert.equal(first.code, 0, first.out);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mcpServers: { baton: { type: 'stdio', command: r.input.nodeAbsolute, args: [r.input.mcp, '--agent', 'vscode'] } } });
  assert.ok(!existsSync(path.join(r.project, '.vscode')), 'VS Code\'s own file is not made');
  assert.match(first.out, /workspace-root \.mcp\.json/);
  assert.match((await run(r, 'vscode', 'write', { vscodeFile: 'root' })).out, /nothing to change/);
  assert.equal((await run(r, 'vscode', 'remove', { vscodeFile: 'root' })).code, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.baton, undefined);

  // Claude Code reads plain JSON: a comment is refused, not carried into its file.
  const c = sandbox('vscode');
  const commented = '{\n  // mine\n  "mcpServers": {}\n}\n';
  put(path.join(c.project, '.mcp.json'), commented);
  for (const action of ['write', 'remove'] as const) {
    const refused = await run(c, 'vscode', action, { vscodeFile: 'root' });
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /Nothing changed/);
  }
  assert.equal(readFileSync(path.join(c.project, '.mcp.json'), 'utf8'), commented);

  // The same file `--client claude-code` writes: its baton entry is replaced, another server stays, remove restores the bytes.
  const k = sandbox('claude-code');
  const text = '{\n    "mcpServers": {\n        "other": { "command": "other-server", "args": ["--flag"] }\n    }\n}\n';
  put(path.join(k.project, '.mcp.json'), text);
  assert.equal((await run(k, 'claude-code', 'write')).code, 0);
  const swapped = await run(k, 'vscode', 'write', { vscodeFile: 'root' });
  assert.match(swapped.out, /^Update the baton entry/m);
  const after = JSON.parse(readFileSync(path.join(k.project, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
  assert.deepEqual(Object.keys(after.mcpServers).sort(), ['baton', 'other']);
  assert.deepEqual(after.mcpServers.baton, { type: 'stdio', command: k.input.nodeAbsolute, args: [k.input.mcp, '--agent', k.input.agent] });
  assert.equal((await run(k, 'vscode', 'remove', { vscodeFile: 'root' })).code, 0);
  assert.equal(readFileSync(path.join(k.project, '.mcp.json'), 'utf8'), text);
});

// ---------------------------------------------------------------------------------------------
// The real CLI, as a child process in a temporary HOME with a space saved in ~/.baton/config.json.

const cli = programArgs('cli');
const TOKEN = `bt_${'s3cr3t'.repeat(6)}`;

interface Cli {
  root: string;
  home: string;
  project: string;
  bin: string;
  env: Record<string, string>;
}

function cliSandbox(): Cli {
  const root = mkdtempSync(path.join(os.tmpdir(), 'baton-connect-cli-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  // A PATH with nothing on it but what a test puts there: never the real claude.
  const bin = path.join(root, 'bin');
  for (const d of [home, project, bin]) mkdirSync(d);
  put(path.join(home, '.baton', 'config.json'), JSON.stringify({ hub: 'http://127.0.0.1:9', token: TOKEN, user: 'alice', machine: 'a1' }));
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    PATH: bin,
  };
  // Windows needs these to start Node at all.
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k]!;
  return { root, home, project, bin, env };
}

function baton(c: Cli, args: string[], extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // stdin is a pipe here, not a terminal: nothing is written without --yes.
    const child = execFile(process.execPath, [...cli, ...args], { cwd: c.project, env: { ...c.env, ...extra }, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
    child.stdin?.end();
  });
}

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).map((f) => path.join(dir, f)).filter((f) => statSync(f).isFile());
}

test("codewhale: a legacy mcpServers file is edited under mcpServers; a file with both keys is refused; the legacy ~/.deepseek file is the one written while it is in use; --global is refused", async () => {
  const s = sandbox('codewhale');
  const file = fileOf(s, 'codewhale');
  assert.equal(file, path.join(s.home, '.codewhale', 'mcp.json'));
  const legacyText = JSON.stringify({ mcpServers: { other: { command: 'other-server', args: ['--flag'] } } }, null, 2) + '\n';
  put(file, legacyText);
  const w = await run(s, 'codewhale', 'write');
  assert.equal(w.code, 0, w.out);
  const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  assert.ok(!('servers' in written), 'the legacy spelling is kept: one key only');
  assert.deepEqual(Object.keys(written.mcpServers as object).sort(), ['baton', 'other']);
  assert.match(w.out, /Codewhale Desktop and codewhale web draw MCP Apps views/);
  assert.match(w.out, /terminal answers in text/);
  assert.equal((await run(s, 'codewhale', 'remove')).code, 0);
  assert.equal(readFileSync(file, 'utf8'), legacyText);

  // Both keys: Codewhale would fail to parse the file, so nothing is written.
  const both = sandbox('codewhale');
  const bothFile = fileOf(both, 'codewhale');
  const bothText = JSON.stringify({ servers: {}, mcpServers: {} }, null, 2);
  put(bothFile, bothText);
  const bad = await run(both, 'codewhale', 'write');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /has both "servers" and "mcpServers"; Codewhale reads a file with exactly one of them/);
  assert.equal(readFileSync(bothFile, 'utf8'), bothText);

  // The legacy ~/.deepseek/mcp.json in use (no ~/.codewhale/mcp.json yet): written there, so the user's servers are not shadowed.
  const leg = sandbox('codewhale');
  const legacy = path.join(leg.home, '.deepseek', 'mcp.json');
  put(legacy, legacyText);
  const lw = await run(leg, 'codewhale', 'write');
  assert.equal(lw.code, 0, lw.out);
  assert.ok((JSON.parse(readFileSync(legacy, 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers.baton);
  assert.equal(existsSync(path.join(leg.home, '.codewhale', 'mcp.json')), false);

  // One file for every project: --global is refused.
  const g = await run(s, 'codewhale', 'write', { global: true });
  assert.equal(g.code, 1);
  assert.match(g.out, /Codewhale has one config file for every project/);
});

test('the CLI: --write for every client in a temporary HOME; no token in any file it writes; --remove takes each out', { timeout: 120_000 }, async () => {
  const c = cliSandbox();
  const targets: [Client, string[]][] = [
    ['claude-code', []],
    ['claude-code', ['--global']],
    ['claude-desktop', []],
    ['codex', []],
    ['open-interpreter', []],
    ['cursor', []],
    ['cursor', ['--global']],
    ['vscode', []],
    ['gemini', []],
    // Kilo Code before OpenCode: with an opencode.json in the project, `kilo mcp add` (and so --write kilo) would pick that one.
    ['kilo', []],
    ['kilo', ['--global']],
    ['opencode', []],
    ['opencode', ['--global']],
    ['copilot', []],
    ['cline', []],
    ['roo', []],
    ['roo', ['--global']],
    ['zed', []],
    ['zed', ['--global']],
    ['continue', []],
    ['continue', ['--global']],
    ['goose', []],
    ['qwen', []],
    ['crush', []],
    ['kimi', []],
    ['codewhale', []],
    ['freehand', []],
    ['forge', []],
    ['openhands', []],
    ['vibe', []],
    ['amazon-q', []],
    ['codebuff', []],
    ['deepcode', []],
    ['mimocode', []],
    ['mimocode', ['--global']],
    ['omp', []],
    ['pi', []],
    ['pi', ['--global']],
    ['jcode', []],
    ['jcode', ['--global']],
    ['janus', []],
    ['janus', ['--global']],
    // Reasonix's project file is the same .mcp.json as Claude Code's: its project flow is covered in its own test
    // and the per-client loop above; here its --global config.toml is the one that must round-trip.
    ['reasonix', ['--global']],
    ['qoder', []],
    ['qoder', ['--global']],
    // Qoder CLI CN's project file is the same .qoder/settings.local.json as Qoder CLI's (covered above and in
    // qodercn-session.test.ts); its --global ~/.qoder-cn/settings.json is the one that must round-trip here.
    ['qodercn', ['--global']],
    ['droid', []],
    ['droid', ['--global']],
    ['devin', []],
    ['devin', ['--global']],
    ['dsh', []],
  ].filter(([client]) => client !== 'claude-desktop' || ['darwin', 'win32', 'linux'].includes(process.platform)) as [Client, string[]][];
  // Goose's config.yaml must exist (its own first run makes it): a minimal one, as `goose configure` leaves it.
  const goose = configFile('goose', { platform: process.platform, project: c.project }, { home: c.home, env: c.env });
  put(goose, 'GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\nextensions: {}\n');
  // DeepSeek Harness's home must exist (run dsh once first): an empty one.
  mkdirSync(configFile('dsh', { platform: process.platform, project: c.project }, { home: c.home, env: c.env }).replace(/[\\/]cordis\.patch\.yml$/, ''), { recursive: true });
  // One at a time: two clients' files may not be written together, but each run is one Node start-up.
  for (const [client, flags] of targets) {
    const r = await baton(c, ['mcp-config', '--client', client, ...flags, '--write', '--yes']);
    assert.equal(r.code, 0, `${client} ${flags.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^Done: .* as agent "/m);
    assert.match(r.stdout, /The entry holds no token/);
  }
  const written = filesUnder(c.root).filter((f) => !f.includes(`${path.sep}.baton${path.sep}`));
  assert.ok(written.length >= targets.length, written.join('\n'));
  for (const f of written) assert.ok(!readFileSync(f, 'utf8').includes(TOKEN) && !readFileSync(f, 'utf8').includes('bt_'), `${f} holds no token`);

  const desktop = configFile('claude-desktop', { platform: process.platform, project: c.project }, { home: c.home, env: c.env });
  if (targets.some(([client]) => client === 'claude-desktop')) {
    const entry = (JSON.parse(readFileSync(desktop, 'utf8')) as { mcpServers: { baton: { command: string; args: string[] } } }).mcpServers.baton;
    assert.equal(entry.command, process.execPath, 'Claude Desktop gets this Node by its absolute path');
    assert.deepEqual(entry.args.slice(1), ['--agent', 'claude-desktop']);
    assert.ok(path.isAbsolute(entry.args[0]!) && entry.args[0]!.endsWith('mcp.js'), entry.args[0]);
  }
  const vscode = (JSON.parse(readFileSync(path.join(c.project, '.vscode', 'mcp.json'), 'utf8')) as { servers: { baton: Record<string, unknown> } }).servers.baton;
  assert.equal(vscode.type, 'stdio');
  for (const file of [path.join(c.project, 'opencode.json'), path.join(c.home, '.config', 'opencode', 'opencode.json')]) {
    const oc = (JSON.parse(readFileSync(file, 'utf8')) as { mcp: { baton: { type: string; command: string[]; enabled: boolean } } }).mcp.baton;
    assert.equal(oc.type, 'local');
    assert.equal(oc.enabled, true);
    assert.equal(oc.command[0], process.execPath, 'OpenCode gets this Node by its absolute path');
    assert.deepEqual(oc.command.slice(2), ['--agent', 'opencode']);
  }
  // Kimi CLI's one file, <home>/.kimi/mcp.json: plain JSON (Kimi CLI reads it with json.loads), { command, args }.
  const kimiText = readFileSync(path.join(c.home, '.kimi', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(kimiText), 'no comments, no trailing commas');
  const kimiEntry = (JSON.parse(kimiText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(kimiEntry).sort(), ['args', 'command']);
  assert.deepEqual((kimiEntry.args as string[]).slice(1), ['--agent', 'kimi'], 'the label matches the handoff label <user>/kimi');
  // Deep Code CLI's user settings.json, <home>/.deepcode/settings.json: plain JSON, { command, args }.
  const dcText = readFileSync(path.join(c.home, '.deepcode', 'settings.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(dcText), 'no comments, no trailing commas');
  const dcEntry = (JSON.parse(dcText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(dcEntry).sort(), ['args', 'command']);
  assert.deepEqual((dcEntry.args as string[]).slice(1), ['--agent', 'deepcode'], 'the label matches the handoff label <user>/deepcode');
  // Freehand's one file, <home>/.freehand/config.json: plain JSON (read with json.loads), "mcp_servers", { command, args }.
  const freehandText = readFileSync(path.join(c.home, '.freehand', 'config.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(freehandText), 'no comments, no trailing commas');
  const freehandEntry = (JSON.parse(freehandText) as { mcp_servers: { baton: Record<string, unknown> } }).mcp_servers.baton;
  assert.deepEqual(Object.keys(freehandEntry).sort(), ['args', 'command']);
  assert.deepEqual((freehandEntry.args as string[]).slice(1), ['--agent', 'freehand'], 'the label matches the handoff label <user>/freehand');
  // Forge's one file, <home>/.forge/.mcp.json: plain JSON, { command, args }, nothing else at the top (McpConfig denies unknown fields).
  const forgeText = readFileSync(path.join(c.home, '.forge', '.mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(forgeText), 'no comments, no trailing commas');
  const forgeParsed = JSON.parse(forgeText) as Record<string, unknown>;
  assert.deepEqual(Object.keys(forgeParsed), ['mcpServers']);
  const forgeEntry = (forgeParsed.mcpServers as { baton: Record<string, unknown> }).baton;
  assert.deepEqual(Object.keys(forgeEntry).sort(), ['args', 'command']);
  assert.deepEqual((forgeEntry.args as string[]).slice(1), ['--agent', 'forge'], 'the label matches the handoff label <user>/forge');
  // OpenHands's one file, <home>/.openhands/mcp.json: plain JSON (fastmcp's MCPConfig reads it), { command, args }.
  const ohText = readFileSync(path.join(c.home, '.openhands', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(ohText), 'no comments, no trailing commas');
  const ohEntry = (JSON.parse(ohText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(ohEntry).sort(), ['args', 'command']);
  assert.deepEqual((ohEntry.args as string[]).slice(1), ['--agent', 'openhands'], 'the label matches the handoff label <user>/openhands');
  // Mistral Vibe's config.toml: one [[mcp_servers]] table named baton, transport "stdio", command and args.
  const vibeText = readFileSync(path.join(c.home, '.vibe', 'config.toml'), 'utf8');
  const vibe = servers('vibe', vibeText).baton as Record<string, string>;
  assert.equal(vibe.transport, '"stdio"');
  const vibeCommand = JSON.parse(vibe.command!) as string;
  assert.ok(vibeCommand === 'node' || vibeCommand === process.execPath, 'command is node, or this Node by its absolute path when node is not on PATH');
  const vibeArgs = JSON.parse(vibe.args!) as string[];
  assert.ok(Array.isArray(vibeArgs) && vibeArgs.length === 3 && vibeArgs[0]!.endsWith('mcp.js'), 'args are a TOML array of the server and --agent');
  assert.deepEqual(vibeArgs.slice(1), ['--agent', 'vibe'], 'the label matches the handoff label <user>/vibe');
  // Amazon Q's one global file, <home>/.aws/amazonq/mcp.json: plain JSON, { command, args }.
  const aqText = readFileSync(path.join(c.home, '.aws', 'amazonq', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(aqText), 'no comments, no trailing commas');
  const aqEntry = (JSON.parse(aqText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(aqEntry).sort(), ['args', 'command']);
  assert.deepEqual((aqEntry.args as string[]).slice(1), ['--agent', 'amazon-q'], 'the label matches the handoff label <user>/amazon-q');
  // Codebuff's one file, <home>/.agents/mcp.json: plain JSON, { command, args }.
  const codebuffText = readFileSync(path.join(c.home, '.agents', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(codebuffText), 'no comments, no trailing commas');
  const codebuffEntry = (JSON.parse(codebuffText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(codebuffEntry).sort(), ['args', 'command']);
  assert.deepEqual((codebuffEntry.args as string[]).slice(1), ['--agent', 'codebuff'], 'the label matches the handoff label <user>/codebuff');
  // MiMo Code's project file (mimocode.json) and global one (~/.config/mimocode/mimocode.jsonc): OpenCode's entry under "mcp".
  for (const file of [path.join(c.project, 'mimocode.json'), path.join(c.home, '.config', 'mimocode', 'mimocode.jsonc')]) {
    const mm = (JSON.parse(readFileSync(file, 'utf8')) as { mcp: { baton: { type: string; command: string[]; enabled: boolean } } }).mcp.baton;
    assert.equal(mm.type, 'local');
    assert.equal(mm.enabled, true);
    assert.equal(mm.command[0], process.execPath, 'MiMo Code gets this Node by its absolute path, as OpenCode does');
    assert.deepEqual(mm.command.slice(2), ['--agent', 'mimocode']);
  }
  // oh-my-pi's user file, <home>/.omp/agent/mcp.json: plain JSON, { type: "stdio", command, args }.
  const ompText = readFileSync(path.join(c.home, '.omp', 'agent', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(ompText), 'no comments, no trailing commas');
  const ompEntry = (JSON.parse(ompText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(ompEntry).sort(), ['args', 'command', 'type']);
  assert.equal(ompEntry.type, 'stdio');
  assert.deepEqual((ompEntry.args as string[]).slice(1), ['--agent', 'omp'], 'the label matches the handoff label <user>/omp');
  // pi: the project's .pi/mcp.json (plain JSON), and with --global the agent dir's mcp.json: { command, args }.
  const piText = readFileSync(path.join(c.project, '.pi', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(piText), 'no comments, no trailing commas');
  const piEntry = (JSON.parse(piText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(piEntry).sort(), ['args', 'command']);
  assert.deepEqual((piEntry.args as string[]).slice(1), ['--agent', 'pi'], 'the label matches the handoff label <user>/pi');
  const piGlobal = (JSON.parse(readFileSync(path.join(c.home, '.pi', 'agent', 'mcp.json'), 'utf8')) as { mcpServers: { baton: { command: string; args: string[] } } }).mcpServers.baton;
  assert.equal(piGlobal.command, process.execPath, 'pi global gets this Node (the sandbox PATH has no node)');
  assert.deepEqual(piGlobal.args.slice(1), ['--agent', 'pi']);
  // Janus (the pi engine under .janus): the project's .janus/mcp.json, and with --global the agent dir's mcp.json.
  const janusText = readFileSync(path.join(c.project, '.janus', 'mcp.json'), 'utf8');
  assert.ok(!/\/\/|\/\*|,\s*[}\]]/.test(janusText), 'no comments, no trailing commas');
  const janusEntry = (JSON.parse(janusText) as { mcpServers: { baton: Record<string, unknown> } }).mcpServers.baton;
  assert.deepEqual(Object.keys(janusEntry).sort(), ['args', 'command']);
  assert.deepEqual((janusEntry.args as string[]).slice(1), ['--agent', 'janus'], 'the label matches the handoff label <user>/janus');
  const janusGlobal = (JSON.parse(readFileSync(path.join(c.home, '.janus', 'agent', 'mcp.json'), 'utf8')) as { mcpServers: { baton: { command: string; args: string[] } } }).mcpServers.baton;
  assert.equal(janusGlobal.command, process.execPath, 'Janus global gets this Node (the sandbox PATH has no node)');
  assert.deepEqual(janusGlobal.args.slice(1), ['--agent', 'janus']);
  // DeepSeek Harness: the home patch layer, one inserted @deepseek-ai/dsh-mcp-client row with this Node.
  const dshText = readFileSync(path.join(c.home, '.dsh', 'cordis.patch.yml'), 'utf8');
  assert.match(dshText, /^- insert:\n    - id: mcp-baton\n/);
  assert.match(dshText, /name: '@deepseek-ai\/dsh-mcp-client'/);
  assert.match(dshText, /serverName: baton/);
  assert.match(dshText, /transport: stdio/);
  assert.ok(dshText.includes(`command: '${process.execPath}'`), dshText);
  assert.match(dshText, /args: \['.*mcp\.js', '--agent', 'dsh'\]/);
  const copilot = (JSON.parse(readFileSync(path.join(c.home, '.copilot', 'mcp-config.json'), 'utf8')) as { mcpServers: { baton: { type: string; command: string; args: string[]; tools: string[] } } }).mcpServers.baton;
  assert.equal(copilot.type, 'local');
  assert.deepEqual(copilot.tools, ['*']);
  assert.deepEqual(copilot.args.slice(1), ['--agent', 'copilot'], 'the label matches the handoff label <user>/copilot');
  const cline = (JSON.parse(readFileSync(path.join(c.home, '.cline', 'data', 'settings', 'cline_mcp_settings.json'), 'utf8')) as { mcpServers: { baton: { type: string; command: string; args: string[] } } }).mcpServers.baton;
  assert.equal(cline.type, 'stdio');
  assert.equal(cline.command, process.execPath, 'Cline gets this Node by its absolute path');
  assert.deepEqual(cline.args.slice(1), ['--agent', 'cline'], 'the label matches the handoff label <user>/cline');
  const roo = (JSON.parse(readFileSync(path.join(c.project, '.roo', 'mcp.json'), 'utf8')) as { mcpServers: { baton: { type: string; command: string; args: string[] } } }).mcpServers.baton;
  assert.equal(roo.type, 'stdio');
  assert.equal(roo.command, process.execPath, 'Roo Code gets this Node by its absolute path');
  assert.deepEqual(roo.args.slice(1), ['--agent', 'roo'], 'the label matches the handoff label <user>/roo');
  const rooGlobal = (JSON.parse(readFileSync(rooFiles(process.platform === 'win32' ? path.win32 : path.posix, process.platform, c.home, c.env).code, 'utf8')) as { mcpServers: { baton: { args: string[] } } }).mcpServers.baton;
  assert.deepEqual(rooGlobal.args.slice(1), ['--agent', 'roo']);
  for (const file of [path.join(c.project, 'kilo.json'), path.join(c.home, '.config', 'kilo', 'kilo.json')]) {
    const kilo = (JSON.parse(readFileSync(file, 'utf8')) as { mcp: { baton: { type: string; command: string[]; enabled: boolean } } }).mcp.baton;
    assert.equal(kilo.type, 'local');
    assert.equal(kilo.enabled, true);
    assert.equal(kilo.command[0], process.execPath, 'Kilo Code gets this Node by its absolute path');
    assert.deepEqual(kilo.command.slice(2), ['--agent', 'kilo'], 'the label matches the handoff label <user>/kilo');
  }
  for (const file of [path.join(c.project, '.zed', 'settings.json'), configFile('zed', { platform: process.platform, project: c.project }, { home: c.home, env: c.env, global: true })]) {
    const zed = (JSON.parse(readFileSync(file, 'utf8')) as { context_servers: { baton: { type?: string; command: string; args: string[] } } }).context_servers.baton;
    assert.equal(zed.type, undefined, 'the flat entry has no type');
    assert.equal(zed.command, process.execPath, 'Zed gets this Node by its absolute path');
    assert.deepEqual(zed.args.slice(1), ['--agent', 'zed'], 'the label matches the handoff label <user>/zed');
  }
  for (const file of [path.join(c.project, '.continue', 'mcpServers', 'baton.yaml'), path.join(c.home, '.continue', 'mcpServers', 'baton.yaml')]) {
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^name: Baton\n/);
    assert.ok(text.includes(`    command: ${JSON.stringify(process.execPath)}\n`), 'Continue gets this Node by its absolute path');
    assert.match(text, /- "--agent"\r?\n {6}- "continue"\r?\n$/, 'the label matches the handoff label <user>/continue');
  }
  const gooseText = readFileSync(goose, 'utf8');
  assert.ok(gooseText.startsWith('GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\nextensions:\n  baton:\n    name: baton\n    type: stdio\n    enabled: true\n'), gooseText);
  assert.ok(gooseText.includes(`    cmd: ${JSON.stringify(process.execPath)}\n`), 'Goose gets this Node by its absolute path');
  assert.ok(gooseText.includes('"--agent", "goose"]'), 'the label matches the handoff label <user>/goose');
  // --agent still names the label.
  const labelled = await baton(c, ['mcp-config', '--client', 'gemini', '--agent', 'gemini-work', '--write', '--yes']);
  assert.equal(labelled.code, 0, labelled.stdout);
  assert.match(labelled.stdout, /^Update the baton entry/m);
  assert.deepEqual((JSON.parse(readFileSync(path.join(c.home, '.gemini', 'settings.json'), 'utf8')) as { mcpServers: { baton: { args: string[] } } }).mcpServers.baton.args.slice(1), ['--agent', 'gemini-work']);

  for (const [client, flags] of targets) {
    const r = await baton(c, ['mcp-config', '--client', client, ...flags, '--remove', '--yes']);
    assert.equal(r.code, 0, `${client} ${flags.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^Removed Baton from /m);
  }
  assert.ok(!existsSync(path.join(c.project, '.continue', 'mcpServers', 'baton.yaml')), "Continue's block file is deleted");
  assert.equal(readFileSync(goose, 'utf8'), 'GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\nextensions: {}\n', "Goose's config is as it was");
});

test('the CLI: no terminal and no --yes writes nothing (exit 1); --write with --remove or --remote is refused', async () => {
  const c = cliSandbox();
  const [asked, both, remote, global] = await Promise.all([
    baton(c, ['mcp-config', '--client', 'vscode', '--write']),
    baton(c, ['mcp-config', '--client', 'vscode', '--write', '--remove']),
    baton(c, ['mcp-config', '--remote', 'https://h/mcp', '--write', '--yes']),
    baton(c, ['mcp-config', '--client', 'cursor', '--global']),
  ]);
  assert.equal(asked.code, 1, asked.stdout + asked.stderr);
  assert.match(asked.stdout, /Nothing written: this is not a terminal/);
  assert.match(asked.stdout, /^\+.*"baton"/m, 'the change is shown');
  assert.equal(both.code, 1);
  assert.match(both.stderr, /give one of them/);
  assert.equal(remote.code, 1);
  assert.match(remote.stderr, /--remote only prints a snippet/);
  assert.equal(global.code, 1);
  assert.match(global.stderr, /--global goes with --write or --remove/);
  assert.deepEqual(readdirSync(c.project), [], 'nothing was written in the project');
  assert.deepEqual(readdirSync(c.home), ['.baton'], 'nothing was written in HOME');
});

test('the CLI: without --write the snippets print as before; Claude Desktop and Gemini CLI print theirs', async () => {
  const c = cliSandbox();
  const [code, codex, interpreter, cursor, vscode, desktop, gemini, opencode, copilot, cline, roo, kilo, zed, cont, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazonq, deepcode, mimocode, omp, pi] = await Promise.all(['claude-code', 'codex', 'open-interpreter', 'cursor', 'vscode', 'claude-desktop', 'gemini', 'opencode', 'copilot', 'cline', 'roo', 'kilo', 'zed', 'continue', 'goose', 'qwen', 'crush', 'kimi', 'codebuff', 'codewhale', 'freehand', 'forge', 'openhands', 'vibe', 'amazon-q', 'deepcode', 'mimocode', 'omp', 'pi'].map((client) => baton(c, ['mcp-config', '--client', client])));
  const mcp = (JSON.parse(code.stdout) as { mcpServers: { baton: { args: string[] } } }).mcpServers.baton.args[0]!;
  const args = (agent: string) => [mcp, '--agent', agent];
  // Byte for byte what mcp-config printed before --write existed.
  assert.equal(code.stdout, `${JSON.stringify({ mcpServers: { baton: { command: 'node', args: args('claude-code') } } }, null, 2)}\n`);
  assert.equal(code.stderr, `Save this as .mcp.json in your project, or run: claude mcp add baton -- node ${args('claude-code').join(' ')}\n`);
  assert.equal(codex.stdout, `[mcp_servers.baton]\ncommand = "node"\nargs = ${JSON.stringify(args('codex'))}\n`);
  assert.equal(codex.stderr, 'Add this to ~/.codex/config.toml\n');
  assert.equal(interpreter.code, 0, interpreter.stderr);
  assert.equal(interpreter.stdout, `[mcp_servers.baton]\ncommand = "node"\nargs = ${JSON.stringify(args('open-interpreter'))}\n`);
  assert.match(interpreter.stderr, /Add this to ~\/\.openinterpreter\/config\.toml \(\$INTERPRETER_HOME\/config\.toml when set; Open Interpreter ignores CODEX_HOME\)/);
  assert.equal(cursor.stdout, `${JSON.stringify({ mcpServers: { baton: { command: 'node', args: args('cursor') } } }, null, 2)}\n`);
  assert.equal(cursor.stderr, 'Save this as .cursor/mcp.json in your project, or ~/.cursor/mcp.json for all projects\n');
  assert.equal(vscode.stdout, `${JSON.stringify({ servers: { baton: { type: 'stdio', command: 'node', args: args('vscode') } } }, null, 2)}\n`);
  assert.equal(vscode.stderr, 'Save this as .vscode/mcp.json in your workspace (or merge it into the existing file)\n');
  assert.equal(desktop.code, 0, desktop.stderr);
  assert.deepEqual(JSON.parse(desktop.stdout), { mcpServers: { baton: { command: process.execPath, args: args('claude-desktop') } } });
  assert.match(desktop.stderr, /claude_desktop_config\.json .*--write/);
  assert.deepEqual(JSON.parse(gemini.stdout), { mcpServers: { baton: { command: 'node', args: args('gemini') } } });
  assert.match(gemini.stderr, /settings\.json; or run this again with --write/);
  assert.deepEqual(JSON.parse(opencode.stdout), { mcp: { baton: { type: 'local', command: [process.execPath, ...args('opencode')], enabled: true } } });
  assert.match(opencode.stderr, /opencode\.json .*--write \[--global\]\. OpenCode's terminal does not draw Baton's gallery: the tools answer in text\./);
  assert.deepEqual(JSON.parse(copilot.stdout), { mcpServers: { baton: { type: 'local', command: 'node', args: args('copilot'), tools: ['*'] } } });
  assert.match(copilot.stderr, /mcp-config\.json .*--write\. Copilot CLI is a terminal/);
  assert.deepEqual(JSON.parse(cline.stdout), { mcpServers: { baton: { type: 'stdio', command: process.execPath, args: args('cline') } } });
  assert.match(cline.stderr, /cline_mcp_settings\.json \(the file Cline 4\.x reads; Cline 3\.x reads .*saoudrizwan\.claude-dev.*--write --editor code.*Cline's chat does not draw Baton's gallery/);
  assert.deepEqual(JSON.parse(roo.stdout), { mcpServers: { baton: { type: 'stdio', command: process.execPath, args: args('roo') } } });
  assert.match(roo.stderr, /\.roo[\\/]mcp\.json .*mcp_settings\.json in Roo's storage.*--write --global.*Roo Code's chat does not draw Baton's gallery/);
  assert.deepEqual(JSON.parse(kilo.stdout), { mcp: { baton: { type: 'local', command: [process.execPath, ...args('kilo')], enabled: true } } });
  assert.match(kilo.stderr, /kilo\.json .*--write \[--global\]\. Kilo Code does not draw Baton's gallery: the tools answer in text\./);
  assert.deepEqual(JSON.parse(zed.stdout), { context_servers: { baton: { command: process.execPath, args: args('zed') } } });
  assert.match(zed.stderr, /\.zed[\\/]settings\.json .*--write --global.*Zed starts a project's server only in a trusted worktree\. Zed does not draw Baton's gallery: the tools answer in text\./);
  assert.equal(cont.code, 0, cont.stderr);
  assert.equal(cont.stdout, continueYaml({ command: process.execPath, args: args('continue') }));
  assert.match(cont.stderr, /Save this as .*\.continue[\\/]mcpServers[\\/]baton\.yaml .*--write --global.*Agent mode.*cn command line reads ~\/\.continue\/config\.yaml/);
  assert.equal(goose.code, 0, goose.stderr);
  assert.equal(goose.stdout, `extensions:\n  baton:\n    name: baton\n    type: stdio\n    enabled: true\n    description: ${JSON.stringify(GOOSE_DESCRIPTION)}\n    cmd: ${JSON.stringify(process.execPath)}\n    args: [${args('goose').map((a) => JSON.stringify(a)).join(', ')}]\n    timeout: 300\n`);
  assert.match(goose.stderr, /under "extensions:" in .*config\.yaml .*--write \(run goose configure once first\)\. Goose Desktop renders MCP Apps views/);
  assert.equal(qwen.code, 0, qwen.stderr);
  assert.deepEqual(JSON.parse(qwen.stdout), { mcpServers: { baton: { command: 'node', args: args('qwen') } } });
  assert.match(qwen.stderr, /Merge this into "mcpServers" in .*\.qwen[\\/]settings\.json .*qwen mcp add --scope user baton node -- .*--write\. Qwen Code connects servers only in a folder you trust/);
  assert.equal(crush.code, 0, crush.stderr);
  assert.deepEqual(JSON.parse(crush.stdout), { mcp: { baton: { type: 'stdio', command: 'node', args: args('crush').map(crushLiteral) } } });
  assert.match(crush.stderr, /Merge this into "mcp" in .*crush[\\/]crush\.json .*plain JSON.*mcp add baton --command node --args '.*' --args '--agent' --args 'crush'; or run this again with --write\. Crush answers in text: the gallery is a link\./);
  assert.equal(kimi.code, 0, kimi.stderr);
  assert.deepEqual(JSON.parse(kimi.stdout), { mcpServers: { baton: { command: 'node', args: args('kimi') } } });
  assert.match(kimi.stderr, /Merge this into "mcpServers" in .*\.kimi[\\/]mcp\.json .*plain JSON.*kimi mcp add --transport stdio baton -- node .* --agent kimi; or run this again with --write\. Kimi CLI answers in text: the gallery is a link\./);
  assert.equal(codebuff.code, 0, codebuff.stderr);
  assert.deepEqual(JSON.parse(codebuff.stdout), { mcpServers: { baton: { command: 'node', args: args('codebuff') } } });
  assert.match(codebuff.stderr, /Merge this into "mcpServers" in .*\.agents[\\/]mcp\.json .*plain JSON.*run this again with --write.*Codebuff answers in text: the gallery is a link\./);
  assert.equal(codewhale.code, 0, codewhale.stderr);
  assert.deepEqual(JSON.parse(codewhale.stdout), { servers: { baton: { command: 'node', args: args('codewhale') } } });
  assert.match(codewhale.stderr, /Merge this into "servers" in .*\.codewhale[\\/]mcp\.json .*"mcpServers" is also read, use only one of the two keys\), or run this again with --write\. Codewhale Desktop and codewhale web render MCP Apps views/);
  assert.equal(freehand.code, 0, freehand.stderr);
  assert.deepEqual(JSON.parse(freehand.stdout), { mcp_servers: { baton: { command: 'node', args: args('freehand') } } });
  assert.match(freehand.stderr, /Merge this into "mcp_servers" in .*\.freehand[\\/]config\.json .*plain JSON.*freehand mcp add baton -- node .* --agent freehand; or run this again with --write\. Freehand answers in text: the gallery is a link\./);
  assert.equal(forge.code, 0, forge.stderr);
  assert.deepEqual(JSON.parse(forge.stdout), { mcpServers: { baton: { command: 'node', args: args('forge') } } });
  assert.match(forge.stderr, /Merge this into "mcpServers" in .*\.forge[\\/]\.mcp\.json .*plain JSON.*forge mcp import .*--scope user; or run this again with --write\. Forge answers in text: the gallery is a link\./);
  assert.equal(openhands.code, 0, openhands.stderr);
  assert.deepEqual(JSON.parse(openhands.stdout), { mcpServers: { baton: { command: 'node', args: args('openhands') } } });
  assert.match(openhands.stderr, /Merge this into "mcpServers" in .*\.openhands[\\/]mcp\.json .*plain JSON.*openhands mcp add baton --transport stdio node -- .* --agent openhands; or run this again with --write\. OpenHands answers in text: the gallery is a link\./);
  assert.equal(vibe.code, 0, vibe.stderr);
  assert.equal(vibe.stdout, `[[mcp_servers]]\nname = "baton"\ntransport = "stdio"\ncommand = "node"\nargs = ${JSON.stringify(args('vibe'))}\n`);
  assert.match(vibe.stderr, /Add this \[\[mcp_servers\]\] entry to .*\.vibe[\\/]config\.toml .*--write\. Mistral Vibe answers in text: the gallery is a link\./);
  assert.equal(amazonq.code, 0, amazonq.stderr);
  assert.deepEqual(JSON.parse(amazonq.stdout), { mcpServers: { baton: { command: 'node', args: args('amazon-q') } } });
  assert.match(amazonq.stderr, /Merge this into "mcpServers" in .*amazonq[\\/]mcp\.json .*plain JSON.*q mcp add --name baton --command node --args '.*' --args '--agent' --args 'amazon-q'; or run this again with --write\. Amazon Q answers in text: the gallery is a link\./);
  assert.equal(deepcode.code, 0, deepcode.stderr);
  assert.deepEqual(JSON.parse(deepcode.stdout), { mcpServers: { baton: { command: 'node', args: args('deepcode') } } });
  assert.match(deepcode.stderr, /Merge this into "mcpServers" in .*\.deepcode[\\/]settings\.json \(plain JSON\), or run this again with --write\. Deep Code CLI answers in text: the gallery is a link\./);
  assert.equal(mimocode.code, 0, mimocode.stderr);
  assert.deepEqual(JSON.parse(mimocode.stdout), { mcp: { baton: { type: 'local', command: ['node', ...args('mimocode')], enabled: true } } });
  assert.match(mimocode.stderr, /Merge this into "mcp" in .*mimocode\.json .*--write \[--global\]\. MiMo Code's terminal answers in text: the gallery is a link\./);
  assert.equal(omp.code, 0, omp.stderr);
  assert.deepEqual(JSON.parse(omp.stdout), { mcpServers: { baton: { type: 'stdio', command: 'node', args: args('omp') } } });
  assert.match(omp.stderr, /Merge this into "mcpServers" in .*\.omp[\\/]agent[\\/]mcp\.json .*plain JSON.*run this again with --write\. oh-my-pi answers in text: the gallery is a link\./);
  assert.equal(pi.code, 0, pi.stderr);
  assert.deepEqual(JSON.parse(pi.stdout), { mcpServers: { baton: { command: 'node', args: args('pi') } } });
  assert.match(pi.stderr, /Merge this into "mcpServers" in .*\.pi[\\/]mcp\.json .*read only in a project you trust.*--write --global.*pi mcp add baton -- node .* --agent pi .*--write\. pi does not draw MCP Apps views: the tools answer in text, and the gallery is a link\./);
  for (const r of [code, codex, interpreter, cursor, vscode, desktop, gemini, opencode, copilot, cline, roo, kilo, zed, cont, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazonq, deepcode, mimocode, omp, pi]) assert.ok(!r.stdout.includes('bt_'), 'no token in a snippet');
  assert.deepEqual(readdirSync(c.project), []);
});

test('the CLI: --vscode-file root writes the project .mcp.json for vscode (no token), and is refused for other clients, other values and a plain print', async () => {
  const c = cliSandbox();
  const [other, bad, print] = await Promise.all([
    baton(c, ['mcp-config', '--client', 'cursor', '--vscode-file', 'root', '--write', '--yes']),
    baton(c, ['mcp-config', '--client', 'vscode', '--vscode-file', 'both', '--write', '--yes']),
    baton(c, ['mcp-config', '--client', 'vscode', '--vscode-file', 'root']),
  ]);
  assert.equal(other.code, 1);
  assert.match(other.stderr, /--vscode-file is for --client vscode only/);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--vscode-file needs root .* or vscode/);
  assert.equal(print.code, 1);
  assert.match(print.stderr, /--vscode-file goes with --write or --remove/);
  assert.deepEqual(readdirSync(c.project), [], 'nothing was written');

  const w = await baton(c, ['mcp-config', '--client', 'vscode', '--vscode-file', 'root', '--write', '--yes']);
  assert.equal(w.code, 0, w.stdout + w.stderr);
  const text = readFileSync(path.join(c.project, '.mcp.json'), 'utf8');
  assert.ok(!text.includes(TOKEN) && !text.includes('bt_'));
  const baton1 = (JSON.parse(text) as { mcpServers: { baton: { type: string; command: string; args: string[] } } }).mcpServers.baton;
  assert.equal(baton1.type, 'stdio');
  assert.equal(baton1.command, process.execPath);
  assert.deepEqual(baton1.args.slice(1), ['--agent', 'vscode']);
  assert.deepEqual(readdirSync(c.project), ['.mcp.json']);
  const r = await baton(c, ['mcp-config', '--client', 'vscode', '--vscode-file', 'root', '--remove', '--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Removed Baton from /m);
});

test('the CLI: --editor picks Cline\'s file (no token), and is refused for other clients, other values and a plain print', async () => {
  const c = cliSandbox();
  const [other, bad, print] = await Promise.all([
    baton(c, ['mcp-config', '--client', 'cursor', '--editor', 'code', '--write', '--yes']),
    baton(c, ['mcp-config', '--client', 'cline', '--editor', 'zed', '--write', '--yes']),
    baton(c, ['mcp-config', '--client', 'cline', '--editor', 'code']),
  ]);
  assert.equal(other.code, 1);
  assert.match(other.stderr, /--editor is for --client cline or roo only/);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--editor needs shared .* code, insiders, vscodium, cursor or windsurf/);
  assert.equal(print.code, 1);
  assert.match(print.stderr, /--editor goes with --write or --remove/);
  assert.deepEqual(readdirSync(c.project), [], 'nothing was written');
  assert.deepEqual(readdirSync(c.home), ['.baton'], 'nothing was written in HOME');

  // Roo Code: --editor picks the editor of its user file, so it needs --global; shared is Cline's.
  const [rooProject, rooShared] = await Promise.all([
    baton(c, ['mcp-config', '--client', 'roo', '--editor', 'code', '--write', '--yes']),
    baton(c, ['mcp-config', '--client', 'roo', '--global', '--editor', 'shared', '--write', '--yes']),
  ]);
  assert.equal(rooProject.code, 1);
  assert.match(rooProject.stderr, /--editor picks the editor of Roo Code's user file: use it with --global/);
  assert.equal(rooShared.code, 1);
  assert.match(rooShared.stderr, /--editor shared is Cline's own file/);
  assert.deepEqual(readdirSync(c.project), [], 'nothing was written');
  const rooWindsurf = rooFiles(process.platform === 'win32' ? path.win32 : path.posix, process.platform, c.home, c.env).windsurf;
  const rw = await baton(c, ['mcp-config', '--client', 'roo', '--global', '--editor', 'windsurf', '--write', '--yes']);
  assert.equal(rw.code, 0, rw.stdout + rw.stderr);
  assert.match(rw.stdout, /^Done: Roo Code starts Baton's MCP server from .*, as agent "roo"\./m);
  assert.ok(!readFileSync(rooWindsurf, 'utf8').includes(TOKEN));
  assert.equal((await baton(c, ['mcp-config', '--client', 'roo', '--global', '--editor', 'windsurf', '--remove', '--yes'])).code, 0);
  const files = clineFiles(process.platform === 'win32' ? path.win32 : path.posix, process.platform, c.home, c.env);
  const w = await baton(c, ['mcp-config', '--client', 'cline', '--write', '--yes']);
  assert.equal(w.code, 0, w.stdout + w.stderr);
  assert.ok(existsSync(files.shared));
  assert.match(w.stdout, /^Done: Cline starts Baton's MCP server from .*, as agent "cline"\./m);
  const v = await baton(c, ['mcp-config', '--client', 'cline', '--editor', 'code', '--write', '--yes']);
  assert.equal(v.code, 0, v.stdout + v.stderr);
  assert.ok(existsSync(files.editors.code));
  for (const f of [files.shared, files.editors.code]) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!text.includes(TOKEN) && !text.includes('bt_'), `${f} holds no token`);
    assert.deepEqual((JSON.parse(text) as { mcpServers: { baton: { type: string; args: string[] } } }).mcpServers.baton.args.slice(1), ['--agent', 'cline']);
  }
  const r = await baton(c, ['mcp-config', '--client', 'cline', '--remove', '--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /has a baton entry too: run this again with --editor code/);
  assert.equal((await baton(c, ['mcp-config', '--client', 'cline', '--editor', 'code', '--remove', '--yes'])).code, 0);
});

test('the CLI: claude-code --global runs the claude on PATH (a fake script here) and checks what it wrote', { skip: process.platform === 'win32' && 'a POSIX script stands in for claude' }, async () => {
  const c = cliSandbox();
  const log = path.join(c.root, 'claude-calls.log');
  const fake = path.join(c.bin, 'claude');
  // Does what `claude mcp add-json / remove --scope user` do to ~/.claude.json, and logs its arguments.
  writeFileSync(
    fake,
    [
      `#!${process.execPath}`,
      "const fs = require('node:fs'); const path = require('node:path');",
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
      "const file = path.join(process.env.HOME, '.claude.json');",
      "const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};",
      "const [, cmd, , , name, json] = process.argv.slice(2);",
      'cfg.mcpServers = cfg.mcpServers || {};',
      "if (cmd === 'remove') delete cfg.mcpServers[name]; else cfg.mcpServers[name] = JSON.parse(json);",
      "fs.writeFileSync(file, JSON.stringify(cfg, null, 2));",
    ].join('\n'),
  );
  chmodSync(fake, 0o755);
  const wrote = await baton(c, ['mcp-config', '--client', 'claude-code', '--global', '--write', '--yes']);
  assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
  assert.match(wrote.stdout, /Claude Code's own command makes the change \(claude mcp add-json --scope user baton\)/);
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
  assert.deepEqual(calls.map((a) => a.slice(0, 4)), [['mcp', 'add-json', '--scope', 'user']]);
  assert.deepEqual((JSON.parse(calls[0]![5]!) as { args: string[] }).args.slice(1), ['--agent', 'claude-code']);
  assert.ok(!readFileSync(path.join(c.home, '.claude.json'), 'utf8').includes('bt_'));
  const removed = await baton(c, ['mcp-config', '--client', 'claude-code', '--global', '--remove', '--yes']);
  assert.equal(removed.code, 0, removed.stdout + removed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(c.home, '.claude.json'), 'utf8')), { mcpServers: {} });
});

test('forge: the user\'s timeout and disable on the baton entry are kept when the entry is updated, and the file stays as Forge reads it', async () => {
  const s = sandbox('forge');
  const file = fileOf(s, 'forge');
  assert.equal(file, path.join(s.home, '.forge', '.mcp.json'));
  put(
    file,
    `{\n  "mcpServers": {\n    "baton": {\n      "command": "node",\n      "args": [\n        "/old/place/code/dist/mcp.js",\n        "--agent",\n        "old"\n      ],\n      "timeout": 120,\n      "disable": true\n    },\n    "other": {\n      "url": "https://example.invalid/mcp"\n    }\n  }\n}\n`,
  );
  const { code, out } = await run(s, 'forge', 'write');
  assert.equal(code, 0, out);
  assert.match(out, /^Update the baton entry/m);
  const written = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(Object.keys(written.mcpServers).sort(), ['baton', 'other']);
  assert.deepEqual(written.mcpServers.other, { url: 'https://example.invalid/mcp' });
  const baton = written.mcpServers.baton!;
  assert.equal(baton.timeout, 120, 'the user\'s timeout kept');
  assert.equal(baton.disable, true, 'the user\'s disable kept');
  assert.deepEqual(baton.args, entryFor('forge', s.input).args);
  // Rewritten: the same entry now (timeout and disable are the user's, not a difference).
  assert.match((await run(s, 'forge', 'write')).out, /already has this baton entry .*nothing to change/m);
  // --global: one file for every project.
  const g = await run(s, 'forge', 'write', { global: true });
  assert.equal(g.code, 1);
  assert.match(g.out, /--global is for .*Forge has one config file for every project\. Nothing changed\./);
});
