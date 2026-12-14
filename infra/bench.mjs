#!/usr/bin/env node
// Hub benchmark over real HTTP against a throwaway data directory.
//   npm run build && node infra/bench.mjs [artifact-count] [--fsync]
// --fsync starts the hub with HubOptions.fsync (every write flushed before it is acknowledged).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { HubClient } from 'baton-agent';
import { startHub } from 'baton-hub';

const args = process.argv.slice(2);
const FSYNC = args.includes('--fsync');
const N = Number(args.find((a) => !a.startsWith('--')) ?? 2000);
const CONCURRENCY = 16;
const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-bench-'));
let hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9, fsync: FSYNC });
if (FSYNC) console.log('fsync: on');

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

async function timed(label, runs, fn) {
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn(i);
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  console.log(`${label.padEnd(34)} p50 ${pct(samples, 0.5).toFixed(2)} ms   p95 ${pct(samples, 0.95).toFixed(2)} ms`);
}

try {
  const made = await HubClient.createSpace(hub.url, 'bench');
  const as = (user, agent, machine) => new HubClient({ hub: hub.url, token: made.token, user, agent, machine });
  const alice = as('alice', 'claude-code', 'alice-mbp');
  let bob = as('bob', 'codex', 'bob-linux');
  const body = 'lorem ipsum dolor sit amet '.repeat(80);

  let next = 0;
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let i = next++; i < N; i = next++) {
        await alice.publish({
          name: `bench/dir-${i % 50}/file-${i}.md`,
          content: `# File ${i}\n\n${body}`,
          tags: ['bench', `group:${i % 7}`],
          to: i % 10 === 0 ? 'bob' : undefined,
          message: i % 10 === 0 ? `handoff ${i}` : undefined,
        });
      }
    }),
  );
  const secs = (performance.now() - t0) / 1000;
  console.log(`publish ${N} artifacts (${CONCURRENCY} concurrent)`.padEnd(34) + ` ${(N / secs).toFixed(0)} per second, ${secs.toFixed(2)} s total`);

  await timed('list (latest 50)', 200, () => alice.list({ limit: 50 }));
  await timed('search q="file-1999 lorem"', 200, () => alice.list({ q: 'file-1999 lorem' }));
  await timed('list by tag', 200, (i) => alice.list({ tag: `group:${i % 7}`, limit: 50 }));
  await timed('inbox (open handoffs for bob)', 200, () => bob.inbox());
  await timed('space overview', 200, () => alice.space());
  await timed('fetch latest by name + content', 200, (i) => alice.resolve(`bench/dir-${i % 50}/file-${i}.md`, undefined, { content: true }));
  await timed('republish unchanged (idempotent)', 200, (i) =>
    alice.publish({ name: `bench/dir-${i % 50}/file-${i}.md`, content: `# File ${i}\n\n${body}`, tags: ['bench', `group:${i % 7}`], to: i % 10 === 0 ? 'bob' : undefined, message: i % 10 === 0 ? `handoff ${i}` : undefined }),
  );

  await hub.close();
  const t1 = performance.now();
  hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
  console.log('restart (replay log)'.padEnd(34) + ` ${(performance.now() - t1).toFixed(0)} ms`);
  bob = new HubClient({ hub: hub.url, token: made.token, user: 'bob', agent: 'codex', machine: 'bob-linux' });
  const inbox = await bob.inbox();
  console.log('after restart'.padEnd(34) + ` ${inbox.total} open handoffs for bob, rss ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB (hub + client in one process)`);
} finally {
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
