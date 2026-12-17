#!/usr/bin/env node
// Deployment smoke test: exercises a running hub and its remote MCP endpoint
// end to end, the way a remote agent would.
//
//   node infra/smoke.mjs [hub-url] [mcp-url]
//
// Creates a throwaway space named "smoke test" (set BATON_ADMIN_TOKEN if the
// hub is locked). Exits non-zero on any failure.
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { HubClient } from '../code/dist/index.js';

const hub = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/[/]+$/, '');
const mcp = process.argv[3] ?? 'http://127.0.0.1:8788/mcp';

const health = await (await fetch(`${hub}/healthz`)).json();
assert.equal(health.ok, true);
console.log(`hub ok: ${health.name} ${health.version} at ${hub}`);

const made = await HubClient.createSpace(hub, 'smoke test', process.env.BATON_ADMIN_TOKEN);

async function connect(user, agent, machine) {
  const transport = new StreamableHTTPClientTransport(new URL(mcp), {
    requestInit: {
      headers: { authorization: `Bearer ${made.token}`, 'x-baton-user': user, 'x-baton-agent': agent, 'x-baton-machine': machine },
    },
  });
  const client = new Client({ name: 'baton-smoke', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

const text = (res) => res.content.map((c) => c.text ?? '').join('\n');
const alice = await connect('smoke-alice', 'agent-a', 'machine-a');
const bob = await connect('smoke-bob', 'agent-b', 'machine-b');
try {
  const { tools } = await alice.listTools();
  assert.equal(tools.length, 11);
  console.log(`mcp ok: ${tools.length} tools at ${mcp}`);

  const pub = await alice.callTool({ name: 'baton_publish', arguments: { name: 'smoke/hello.md', content: '# hello\n', to: 'smoke-bob' } });
  assert.ok(!pub.isError, text(pub));
  const inbox = await bob.callTool({ name: 'baton_inbox', arguments: {} });
  assert.ok(text(inbox).includes('smoke/hello.md'), text(inbox));
  const got = await bob.callTool({ name: 'baton_fetch', arguments: { ref: 'smoke/hello.md' } });
  assert.ok(text(got).includes('# hello'), text(got));
  await bob.callTool({ name: 'baton_ack', arguments: { id: pub.structuredContent.artifact.id } });
  console.log('handoff ok: agent-a@machine-a -> agent-b@machine-b, published, fetched and acknowledged');

  // The resource URI is versioned by a hash of the view, so read it from the tool, as a host does.
  const uri = tools.find((t) => t.name === 'baton_gallery')?._meta?.ui?.resourceUri;
  assert.ok(uri?.startsWith('ui://baton/gallery.html?v='), `unexpected gallery resource URI: ${uri}`);
  const ui = await alice.readResource({ uri });
  assert.ok(ui.contents[0].text.length > 10000, 'the gallery app should be the built UI, not the fallback');
  console.log(`gallery app ok: ${ui.contents[0].text.length} bytes`);
} finally {
  await Promise.allSettled([alice.close(), bob.close()]);
}
console.log('smoke test passed');
