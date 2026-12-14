#!/usr/bin/env node
// Round-trip latency of the MCP tools as an agent experiences them: a real
// baton-mcp process over stdio, talking to a real hub, driven by the MCP SDK.
//   npm run build && node infra/bench-mcp.mjs [calls]
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { HubClient } from '../code/dist/index.js';
import { startHub } from '../backend/dist/index.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CALLS = Number(process.argv[2] ?? 200);
const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-mcp-bench-'));
const hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0, writesPerMinute: 1e9 });
let client;

function pct(samples, p) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

async function time(label, runs, fn) {
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn(i);
    samples.push(performance.now() - t);
  }
  console.log(`${label.padEnd(36)} p50 ${pct(samples, 0.5).toFixed(1)} ms   p95 ${pct(samples, 0.95).toFixed(1)} ms`);
}

try {
  const made = await HubClient.createSpace(hub.url, 'mcp bench');
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  Object.assign(env, {
    BATON_HUB: hub.url,
    BATON_TOKEN: made.token,
    BATON_USER: 'bench',
    BATON_AGENT: 'agent',
    BATON_MACHINE: 'box',
    BATON_CONFIG: path.join(dir, 'none.json'),
  });
  client = new Client({ name: 'baton-bench', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'code', 'dist', 'mcp.js')], env, stderr: 'ignore' }));

  const text = 'lorem ipsum dolor sit amet '.repeat(80);
  await time('baton_publish (5 KB markdown)', CALLS, (i) => client.callTool({ name: 'baton_publish', arguments: { name: `bench/f-${i}.md`, content: `# ${i}\n\n${text}` } }));
  await time('baton_publish (unchanged retry)', CALLS, (i) => client.callTool({ name: 'baton_publish', arguments: { name: `bench/f-${i}.md`, content: `# ${i}\n\n${text}` } }));
  await time('baton_list (30 newest)', CALLS, () => client.callTool({ name: 'baton_list', arguments: {} }));
  await time('baton_fetch (1 KB inline)', CALLS, (i) => client.callTool({ name: 'baton_fetch', arguments: { ref: `bench/f-${i}.md` } }));
  await time('baton_inbox (empty)', CALLS, () => client.callTool({ name: 'baton_inbox', arguments: {} }));
  const pub = await client.callTool({ name: 'baton_publish', arguments: { name: 'handoff/x.md', content: 'x', to: 'bench/agent' } });
  const id = pub.structuredContent.artifact.id;
  await time('baton_ack', CALLS, async () => {
    // Each ack needs its own open handoff, so publish one first.
    const p = await client.callTool({ name: 'baton_publish', arguments: { name: 'handoff/y.md', content: String(Math.random()), to: 'bench/agent' } });
    await client.callTool({ name: 'baton_ack', arguments: { id: p.structuredContent.artifact.id } });
  });
  void id;
} finally {
  await client?.close().catch(() => {});
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
