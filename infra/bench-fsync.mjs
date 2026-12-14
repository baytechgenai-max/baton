#!/usr/bin/env node
// Where the cost of StoreOptions.fsync goes (decision 007). The Store is called directly
// (no HTTP), C concurrent puts into one space, three rounds in alternating order.
//
//   npm run build && node infra/bench-fsync.mjs [puts-per-run] [--concurrency C]
//       [--variants off,full,log-only,files-only] [--old <store module>]
//
// Variants: off; full (fsync: true); log-only (path flushes made no-ops);
// files-only (the log flush made a no-op). With --old, an extra variant "old-full" runs
// fsync: true against another Store implementation (e.g. a copy of the store before a
// change, loaded through tsx), so before/after can alternate in one process:
//   node --import tsx infra/bench-fsync.mjs 600 --variants full,old-full --old /tmp/old/store.ts
// Each run also counts real flush calls (log, files and directories), reported per publish. Prints raw append+datasync latency.
import { mkdtemp, open, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { NODE_IO, Store } from 'baton-hub';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const N = Number(args.find((a, i) => /^\d+$/.test(a) && !args[i - 1]?.startsWith('--')) ?? 600);
const C = Number(flag('--concurrency', 16));
const oldModule = flag('--old');
const OldStore = oldModule ? (await import(pathToFileURL(path.resolve(oldModule)).href)).Store : undefined;
const noop = async () => {};
const variants = {
  off: [Store, NODE_IO, {}],
  full: [Store, NODE_IO, { fsync: true }],
  'log-only': [Store, { ...NODE_IO, syncPath: noop }, { fsync: true }],
  'files-only': [Store, { ...NODE_IO, sync: noop }, { fsync: true }],
  ...(OldStore ? { 'old-full': [OldStore, NODE_IO, { fsync: true }] } : {}),
};
const order = (flag('--variants') ?? Object.keys(variants).join(',')).split(',');
for (const k of order) if (!variants[k]) throw new Error(`unknown variant ${k}${k === 'old-full' ? ' (needs --old)' : ''}`);

const who = { user: 'a', agent: 'b', machine: 'c' };
async function run(name) {
  const [Impl, base, opts] = variants[name];
  // Count real flushes only (a variant's no-op stand-in is not a flush).
  const flushes = { log: 0, path: 0 };
  const counted = (fn, kind) => (fn === noop ? fn : async (...a) => { flushes[kind]++; return fn(...a); });
  const io = { ...base, sync: counted(base.sync ?? NODE_IO.sync, 'log'), syncPath: counted(base.syncPath ?? NODE_IO.syncPath, 'path') };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-fsv-'));
  const store = new Impl(dir, undefined, io, opts);
  await store.init();
  const space = (await store.createSpace('s')).space.id;
  const body = 'lorem ipsum '.repeat(180);
  flushes.log = flushes.path = 0;
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: C }, async () => {
    for (let i = next++; i < N; i = next++) await store.put(space, { name: `d/${i}.md`, data: Buffer.from(`# ${i}\n${body}`) }, who);
  }));
  const rate = N / ((performance.now() - t0) / 1000);
  await store.close();
  await rm(dir, { recursive: true, force: true });
  return { rate, perPublish: `log ${(flushes.log / N).toFixed(2)} + files ${(flushes.path / N).toFixed(2)}` };
}
// Raw flush latency, serial, on one file.
async function rawFlush(n = 200) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-fsr-'));
  const h = await open(path.join(dir, 'f'), 'a');
  const t = [];
  for (let i = 0; i < n; i++) { await h.write('x'.repeat(300) + '\n'); const s = performance.now(); await h.datasync(); t.push(performance.now() - s); }
  await h.close(); await rm(dir, { recursive: true, force: true });
  t.sort((a, b) => a - b);
  return `p50 ${t[n >> 1].toFixed(2)} ms p95 ${t[Math.floor(n * 0.95)].toFixed(2)} ms`;
}
console.log(`raw append+datasync: ${await rawFlush()}   (${N} puts per run, ${C} concurrent)`);
const results = Object.fromEntries(order.map((k) => [k, []]));
const perPublish = {};
for (let round = 0; round < 3; round++) {
  const seq = round % 2 ? [...order].reverse() : order;
  for (const k of seq) {
    const r = await run(k);
    results[k].push(Math.round(r.rate));
    perPublish[k] = r.perPublish;
  }
}
for (const k of order) {
  const s = [...results[k]].sort((a, b) => a - b);
  console.log(k.padEnd(11), results[k].join(' / ').padEnd(24), 'median', String(s[1]).padStart(6), '  flushes/publish:', perPublish[k]);
}
console.log('raw append+datasync:', await rawFlush());
