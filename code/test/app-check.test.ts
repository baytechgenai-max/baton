import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { builtIsCurrent } from './entry.js';

/**
 * `npm run check:app` runs mcp-app-check on `infra/app-check-server.mjs` (a throwaway hub, the
 * sample space, Baton's MCP server) and calls each UI tool with `infra/app-check.calls.json`.
 * The checker ignores an entry for a tool that does not exist and falls back to arguments it
 * makes up, so a renamed tool or a stale argument would quietly stop testing the real call.
 * This drives the same server: every UI tool has an entry, every entry is one, each call
 * succeeds on a space with something in it, and the temporary folder is gone after it exits.
 */

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.join(pkg, '..');
const calls = JSON.parse(readFileSync(path.join(root, 'infra', 'app-check.calls.json'), 'utf8')) as Record<string, Record<string, unknown>>;

test('infra/app-check.calls.json matches the server that check:app runs', { skip: builtIsCurrent(pkg) ? false : 'needs a current build (npm run build)' }, async () => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'infra', 'app-check-server.mjs')], env, stderr: 'pipe' });
  let stderr = '';
  transport.stderr?.on('data', (chunk: Buffer) => void (stderr += chunk.toString('utf8')));
  const client = new Client({ name: 'app-check-calls-test', version: '0.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const ui = tools.filter((t) => (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).map((t) => t.name);
    assert.ok(ui.length > 0);
    assert.deepEqual(Object.keys(calls).sort(), ui.sort());
    for (const [name, args] of Object.entries(calls)) {
      const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: any };
      assert.equal(res.isError ?? false, false, `${name}: ${res.content[0]?.text}`);
      if (name === 'baton_gallery') {
        // bob's Codex, in the seeded space: artifacts to show and a handoff waiting for him.
        assert.ok(res.structuredContent.artifacts.length > 0, 'the gallery shows artifacts');
        assert.ok(res.structuredContent.inbox.length > 0, 'the gallery shows an open handoff');
      }
    }
  } finally {
    await client.close();
  }
  const dir = /temporary folder (.+) \(removed on exit\)/.exec(stderr)?.[1];
  assert.ok(dir, `the wrapper names its temporary folder: ${stderr}`);
  // client.close() resolves when the wrapper has exited, after its cleanup.
  assert.equal(existsSync(dir), false, `${dir} was removed`);
});
