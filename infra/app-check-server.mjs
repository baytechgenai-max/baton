#!/usr/bin/env node
// The MCP server as `npm run check:app` checks it: Baton's own stdio server (code/dist/mcp.js)
// connected to a throwaway hub with a seeded space, so the gallery tool has something to show.
//
//   node infra/app-check-server.mjs      speaks MCP on stdin/stdout, like `node code/dist/mcp.js`
//
// A hub on a free port (data in a temporary folder), the sample space from data/seed.mjs, then
// the server as bob's Codex on bob-linux, the addressee of an open handoff in that space. The
// server gets a temporary HOME and no config file, so nothing is read from or written to your
// own ~/.baton. Everything is removed when the server exits (the checker closes its stdin,
// then sends SIGTERM). Nothing but the server writes to stdout: it carries the protocol.
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { shutdownSignals, startHub } from 'baton-hub';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-app-check-'));
const home = path.join(dir, 'home');
await mkdir(home);
const hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });

let cleaned = false;
async function cleanUp() {
  if (cleaned) return;
  cleaned = true;
  await hub.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

let invite;
try {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(root, 'data', 'seed.mjs'), hub.url]);
  invite = stdout.split('\n').find((line) => line.includes('#t='))?.trim();
} catch (err) {
  console.error(`app-check-server: seeding the space failed: ${err.message ?? err}`);
}
const token = invite ? new URLSearchParams(new URL(invite).hash.slice(1)).get('t') : null;
if (!token) {
  console.error('app-check-server: no space token from data/seed.mjs (run `npm run build` first).');
  await cleanUp();
  process.exit(2);
}

const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('BATON_')) delete env[key];
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  BATON_CONFIG: path.join(home, 'no-config.json'),
  BATON_HUB: hub.url,
  BATON_TOKEN: token,
  BATON_USER: 'bob',
  BATON_AGENT: 'codex',
  BATON_MACHINE: 'bob-linux',
});
console.error(`app-check-server: hub ${hub.url}, seeded space, temporary folder ${dir} (removed on exit)`);
const server = spawn(process.execPath, [path.join(root, 'code', 'dist', 'mcp.js')], { cwd: home, env, stdio: 'inherit' });

server.on('exit', async (code, signal) => {
  await cleanUp();
  process.exit(code ?? (signal ? 1 : 0));
});
// The checker (and any MCP client) ends a stdio server by closing stdin, then SIGTERM.
for (const signal of shutdownSignals()) {
  process.on(signal, () => {
    if (server.exitCode === null && server.signalCode === null) server.kill(signal === 'SIGTERM' ? 'SIGTERM' : 'SIGINT');
  });
}
