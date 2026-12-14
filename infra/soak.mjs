#!/usr/bin/env node
// Soak test: sustained mixed traffic from several identities, live event streams
// and hub restarts in the middle of it, then a full integrity check.
//   npm run build && node infra/soak.mjs [seconds] [--fsync]
// --fsync runs the hub in durable mode (HubOptions.fsync; group commit, decision 007).
// Uses a throwaway data directory and exits non-zero on any unexpected error.
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HubClient, HubError } from 'baton-agent';
import { startHub } from 'baton-hub';

const args = process.argv.slice(2);
const SECONDS = Number(args.find((a) => /^\d+$/.test(a)) ?? 60);
const FSYNC = args.includes('--fsync');
const WORKERS = 6;
const RESTARTS = 3;
const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-soak-'));
let hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9, fsync: FSYNC });
const port = hub.port;
const url = hub.url;

const counts = { publish: 0, unchanged: 0, ack: 0, delete: 0, read: 0, tolerated: 0, events: 0, restarts: 0 };
const failures = [];
let restarting = false;
let lastRestart = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pick = (items) => items[Math.floor(Math.random() * items.length)];

/** Errors that are expected under this workload: races between workers, and requests cut off by a restart. */
function tolerable(err) {
  if (restarting || Date.now() - lastRestart < 1000) return true;
  if (!(err instanceof HubError)) return false;
  return err.status === 404 || ['unreachable', 'bad_response', 'too_many_acks', 'bad_parent'].includes(err.code);
}

async function worker(i, token, deadline) {
  const c = new HubClient({ hub: url, token, user: `user${i % 3}`, agent: `agent${i % 2}`, machine: `box${i}` });
  const known = [];
  while (Date.now() < deadline) {
    const r = Math.random();
    try {
      if (r < 0.45 || known.length === 0) {
        const res = await c.publish({
          name: `soak/f-${Math.floor(Math.random() * 40)}.md`,
          content: `body ${Math.floor(Math.random() * 200)} `.repeat(20),
          to: Math.random() < 0.3 ? `user${Math.floor(Math.random() * 3)}` : undefined,
        });
        if (res.unchanged) counts.unchanged++;
        else counts.publish++;
        known.push(res.artifact.id);
        if (known.length > 50) known.shift();
      } else if (r < 0.6) {
        await c.ack(pick(known));
        counts.ack++;
      } else if (r < 0.72) {
        const at = Math.floor(Math.random() * known.length);
        const id = known[at];
        known.splice(at, 1);
        await c.remove(id);
        counts.delete++;
      } else if (r < 0.82) {
        await c.inbox();
        counts.read++;
      } else if (r < 0.92) {
        await c.list({ limit: 50 });
        counts.read++;
      } else {
        await c.get(pick(known), { content: true });
        counts.read++;
      }
    } catch (err) {
      if (tolerable(err)) {
        counts.tolerated++;
        if (restarting) await sleep(100);
      } else {
        failures.push(`worker ${i}: ${err instanceof Error ? err.message : String(err)}`);
        if (failures.length > 20) return;
      }
    }
  }
}

async function stream(token, deadline) {
  while (Date.now() < deadline) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(deadline - Date.now(), 0));
    try {
      const res = await fetch(`${url}/v1/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        counts.events += decoder.decode(value, { stream: true }).split('event: published').length - 1;
      }
    } catch {
      // Dropped by a restart or the deadline: reconnect or stop.
    }
    clearTimeout(timer);
    await sleep(200);
  }
}

async function restarter(deadline) {
  for (let k = 0; k < RESTARTS; k++) {
    await sleep((SECONDS * 1000) / (RESTARTS + 1));
    if (Date.now() >= deadline) return;
    restarting = true;
    await hub.close();
    // The old store lives in this same process; let its in-flight writes land before the new one replays the log.
    await sleep(300);
    hub = await startHub({ dataDir: dir, port, writesPerMinute: 1e9, fsync: FSYNC });
    lastRestart = Date.now();
    restarting = false;
    counts.restarts++;
  }
}

async function integrity(token) {
  const c = new HubClient({ hub: url, token, user: 'checker', agent: 'soak', machine: 'local' });
  const space = await c.space();
  const list = await c.list({ limit: 500 });
  if (space.stats.artifacts !== list.artifacts.length) {
    failures.push(`stats say ${space.stats.artifacts} artifacts, the listing has ${list.artifacts.length}`);
  }
  for (const a of list.artifacts) {
    const bytes = await c.raw(a.id);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== a.size || digest !== a.sha256) failures.push(`${a.name} v${a.version}: stored bytes do not match its record`);
  }
  return {
    stats: { artifacts: space.stats.artifacts, versions: space.stats.versions, bytes: space.stats.bytes },
    latest: list.artifacts.map((a) => `${a.id} v${a.version} acks ${a.ack_count} to ${a.to ?? ''}`).sort(),
  };
}

try {
  const made = await HubClient.createSpace(url, 'soak');
  const deadline = Date.now() + SECONDS * 1000;
  console.log(`soaking ${url} for ${SECONDS}s${FSYNC ? " (fsync on)" : ""}: ${WORKERS} workers, 3 event streams, ${RESTARTS} restarts`);
  await Promise.all([
    ...Array.from({ length: WORKERS }, (_, i) => worker(i, made.token, deadline)),
    ...Array.from({ length: 3 }, () => stream(made.token, deadline)),
    restarter(deadline),
  ]);
  await sleep(500);

  const before = await integrity(made.token);
  await hub.close();
  await sleep(300);
  hub = await startHub({ dataDir: dir, port, writesPerMinute: 1e9, fsync: FSYNC });
  const after = await integrity(made.token);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    failures.push(`state changed across the final restart: ${JSON.stringify(before.stats)} -> ${JSON.stringify(after.stats)}`);
  }

  console.log(`operations: ${JSON.stringify(counts)}`);
  console.log(`final state: ${JSON.stringify(after.stats)}, ${after.latest.length} live names verified byte for byte`);
  console.log(`memory: rss ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB (hub and clients in one process)`);
  if (failures.length > 0) {
    console.log(`FAILED with ${failures.length} problem(s):`);
    for (const f of failures.slice(0, 20)) console.log(`  ${f}`);
    process.exitCode = 1;
  } else {
    console.log('soak test passed');
  }
} finally {
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
