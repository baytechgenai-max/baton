import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { HubClient } from '../src/client.js';
import { startGateway } from '../src/http.js';
import type { RunningGateway } from '../src/http.js';

/** Remote mode: MCP over Streamable HTTP, nothing installed on the client side. */

let dir = '';
let hub: RunningHub;
let gateway: RunningGateway;
let token = '';
let readToken = '';
const clients: Client[] = [];

async function connect(url: string, bearer: string, headers: Record<string, string> = {}): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${bearer}`, ...headers } },
  });
  const client = new Client({ name: 'baton-http-test', version: '0.0.0' });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function text(res: any): string {
  return (res.content as any[]).map((c) => c.text ?? '').join('\n');
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
  return client.callTool({ name, arguments: args });
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-http-test-'));
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  gateway = await startGateway({ hub: hub.url, port: 0 });
  const made = await HubClient.createSpace(hub.url, 'remote space');
  token = made.token;
  readToken = made.read_token;
});

after(async () => {
  await Promise.allSettled(clients.map((c) => c.close()));
  await gateway?.close();
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
});

test('the endpoint refuses requests without a well-formed space token', async () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const none = await fetch(gateway.url, { method: 'POST', headers, body });
  assert.equal(none.status, 401);
  assert.ok(none.headers.get('www-authenticate')?.startsWith('Bearer'));
  const junk = await fetch(gateway.url, { method: 'POST', headers: { ...headers, authorization: 'Bearer hunter2' }, body });
  assert.equal(junk.status, 401);

  const health = await fetch(gateway.url.replace('/mcp', '/healthz'));
  assert.equal(health.status, 200);
  assert.equal(((await health.json()) as any).ok, true);
});

test('two remote clients hand work to each other over HTTP', async () => {
  const alice = await connect(gateway.url, token, {
    'x-baton-user': 'alice',
    'x-baton-agent': 'claude-web',
    'x-baton-machine': 'browser',
  });
  // Identity via the URL, for clients that can only configure a URL and a token.
  const bob = await connect(`${gateway.url}?user=bob&agent=chatgpt&machine=phone`, token);

  const { tools } = await alice.listTools();
  assert.equal(tools.length, 12);
  // The gateway builds a server per request; each must advertise the same versioned URI.
  const uri = (tools.find((t) => t.name === 'baton_gallery') as any)._meta.ui.resourceUri as string;
  assert.equal(((await bob.listTools()).tools.find((t) => t.name === 'baton_gallery') as any)._meta.ui.resourceUri, uri);
  const ui = (await alice.readResource({ uri })) as any;
  assert.equal(ui.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(ui.contents[0]._meta?.ui?.permissions, { clipboardWrite: {} });

  const pub = await call(alice, 'baton_publish', { name: 'notes/idea.md', content: '# Idea\n\nship remote mode\n', to: 'bob' });
  assert.ok(!pub.isError, text(pub));
  assert.ok(text(pub).includes('by alice/claude-web@browser'), text(pub));

  const inbox = await call(bob, 'baton_inbox');
  assert.ok(text(inbox).includes('1 open handoff(s) for bob/chatgpt@phone'), text(inbox));

  const got = await call(bob, 'baton_fetch', { ref: 'notes/idea.md' });
  assert.ok(text(got).includes('ship remote mode'));

  const template = await call(alice, 'baton_template', { name: 'bug-fix' });
  assert.ok(!template.isError, text(template));
  assert.ok(text(template).includes('## Next steps'));
  assert.equal(template.structuredContent.template.name, 'bug-fix');

  await call(bob, 'baton_ack', { id: pub.structuredContent.artifact.id, note: 'nice' });
  const space = await call(alice, 'baton_space');
  assert.ok(text(space).includes('bob/chatgpt@phone'), text(space));

  const gallery = await call(bob, 'baton_gallery');
  assert.equal(gallery.structuredContent.artifacts.length, 1);
});

test('remote mode never touches the server filesystem', async () => {
  const client = await connect(gateway.url, token, { 'x-baton-user': 'mallory' });
  const secret = path.join(dir, 'server-secret.txt');
  await writeFile(secret, 'do not leak');

  const read = await call(client, 'baton_publish', { path: secret, name: 'stolen.txt' });
  assert.equal(read.isError, true);
  assert.ok(text(read).includes('remote'), text(read));
  // Code handoffs and session briefs read the server's checkouts and agent stores: refused here too.
  const codeHandoff = await call(client, 'baton_publish', { code_from: dir, name: 'stolen-handoff' });
  assert.equal(codeHandoff.isError, true);
  assert.ok(text(codeHandoff).includes('cannot read your local files or sessions'), text(codeHandoff));
  const sessionBrief = await call(client, 'baton_publish', { from_session: true, code_from: dir });
  assert.equal(sessionBrief.isError, true);
  assert.ok(text(sessionBrief).includes('cannot read your local files or sessions'), text(sessionBrief));
  const list = await call(client, 'baton_list', { q: 'stolen' });
  assert.equal(list.structuredContent.artifacts.length, 0);

  await call(client, 'baton_publish', { name: 'payload.txt', content: 'overwrite me' });
  const dest = path.join(dir, 'written-by-remote.txt');
  const write = await call(client, 'baton_fetch', { ref: 'payload.txt', save_to: dest });
  assert.equal(write.isError, true);
  assert.equal(existsSync(dest), false);
});

test('concurrent callers through one gateway never see each other\'s space', async () => {
  const other = await HubClient.createSpace(hub.url, 'other space');
  // `a` holds the test space's token; `b` holds a different space's token. Same gateway process.
  const a = await connect(gateway.url, token, { 'x-baton-user': 'ann' });
  const b = await connect(gateway.url, other.token, { 'x-baton-user': 'ben' });
  await call(b, 'baton_publish', { name: 'only-in-other-space.txt', content: 'x' });

  const work = Array.from({ length: 12 }, async (_, i) => {
    const client = i % 2 === 0 ? a : b;
    const res = await call(client, 'baton_list', { all_versions: true });
    return { mine: i % 2 === 0, names: (res.structuredContent.artifacts as any[]).map((x) => x.name) };
  });
  for (const { mine, names } of await Promise.all(work)) {
    if (mine) assert.ok(!names.some((n) => n.includes('only-in-other-space')), `leaked into the test space: ${names.join(', ')}`);
    else assert.ok(!names.some((n) => n.startsWith('notes/')), `leaked into the other space: ${names.join(', ')}`);
  }
  assert.notEqual((await call(a, 'baton_space')).structuredContent.space.id, (await call(b, 'baton_space')).structuredContent.space.id);
});

test('tokens are enforced by the hub: read-only and unknown tokens', async () => {
  const reader = await connect(gateway.url, readToken, { 'x-baton-user': 'viewer' });
  const list = await call(reader, 'baton_list');
  assert.ok(!list.isError, text(list));
  const write = await call(reader, 'baton_publish', { name: 'nope.txt', content: 'x' });
  assert.equal(write.isError, true);
  assert.ok(text(write).includes('read-only'), text(write));

  // Well-formed but not a real token: the gateway forwards it and the hub rejects it.
  const fake = `bt_aaaaaaaaaa_${'0'.repeat(48)}`;
  const stranger = await connect(gateway.url, fake);
  const denied = await call(stranger, 'baton_list');
  assert.equal(denied.isError, true);
  assert.ok(text(denied).includes('unauthorized'), text(denied));
});
