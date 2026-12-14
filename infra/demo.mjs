#!/usr/bin/env node
// One-command demo: start a throwaway hub, fill it with the sample handoffs,
// and print a link to open. Nothing is kept: the data directory is removed on exit.
//
//   npm run build && npm run demo          # prints the link
//   npm run demo -- --open                 # also opens it in your browser
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { shutdownSignals, startHub } from 'baton-hub';

const run = promisify(execFile);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-demo-'));
// Port 0 picks a free port, so the demo never collides with a hub you already run.
const hub = await startHub({ dataDir: dir, port: Number(process.env.BATON_DEMO_PORT ?? 0) });

let closing = false;
async function stop(code) {
  if (closing) return;
  closing = true;
  await hub.close();
  await rm(dir, { recursive: true, force: true });
  process.exit(code);
}
// Ctrl+C or SIGTERM, and on Windows also Ctrl+Break or closing the console window.
for (const signal of shutdownSignals()) process.on(signal, () => void stop(0));

try {
  const { stdout } = await run(process.execPath, [path.join(root, 'data', 'seed.mjs'), hub.url]);
  const invite = stdout.split('\n').find((line) => line.includes('#t='))?.trim();
  if (!invite) throw new Error('The seed script did not print an invite link.');

  console.log(
    [
      '',
      '  Baton demo',
      `  hub      ${hub.url}`,
      '',
      '  Open this link to walk the demo space. It has a plan handed from',
      "  alice's Claude Code to bob's Codex, a review handed back, a nightly",
      '  benchmark broadcast, and every artifact tagged with its user, agent',
      '  and machine:',
      '',
      `    ${invite}`,
      '',
      '  The link grants write access to the demo space only; the data lives in a',
      '  temporary directory and is deleted when you press Ctrl-C.',
      '',
    ].join('\n'),
  );

  if (process.argv.includes('--open') || process.env.BATON_DEMO_OPEN === '1') {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', invite] : [invite];
    execFile(opener, args, () => {
      // Opening a browser is best effort; the link is printed either way.
    });
  }
} catch (err) {
  console.error(`baton demo: ${err instanceof Error ? err.message : String(err)}`);
  await stop(1);
}
