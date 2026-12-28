#!/usr/bin/env node
// The whole gate (`npm run verify`): the build, then every check that only reads the
// build, run side by side. The checks are the same commands CI runs as separate steps;
// they share nothing but the build output (each suite has its own temporary directory,
// port 0 hubs and its own Chrome), so running them together changes the wall time, not
// what is checked.
//
//   node infra/verify.mjs            build, then the checks concurrently
//   node infra/verify.mjs --serial   build, then the checks one after another (the old
//                                    `&&` chain; slower, but output streams as it runs)
//
// Each check's output is printed in full when it finishes, under a header with its time.
// The exit code is 1 if the build or any check failed; a failed build skips the checks.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const serial = process.argv.includes('--serial');

const BUILD = 'npm run build';
const CHECKS = [
  // The slowest first, so they start before the machine is busy with the rest.
  'npm test -w code',
  'npm run test:dom -w frontend',
  'npm run test:app -w frontend',
  'npm run test:doc -w frontend',
  'npm test -w backend',
  'npm run test:ui -w frontend',
  'npm run check:pack',
  'npm run typecheck',
  'npm test -w frontend',
  // The README's first try: a Claude Code session handed to Codex on one machine, real CLI, sandboxed.
  'npm run try',
];

/** Run one command through the shell (npm is npm.cmd on Windows). */
function run(cmd, { stream = false } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd: root, shell: true, stdio: stream ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout?.on('data', (d) => chunks.push(d));
    child.stderr?.on('data', (d) => chunks.push(d));
    child.on('error', (err) => chunks.push(Buffer.from(`${err.stack ?? err}\n`)));
    child.on('close', (code, signal) => {
      resolve({ cmd, ok: code === 0, code: code ?? signal, ms: performance.now() - started, output: Buffer.concat(chunks).toString() });
    });
  });
}

function report(r) {
  const head = `── ${r.ok ? 'ok  ' : 'FAIL'} ${r.cmd} (${(r.ms / 1000).toFixed(1)} s${r.ok ? '' : `, exit ${r.code}`})`;
  if (r.output) process.stdout.write(`\n${head}\n${r.output.replace(/\n?$/, '\n')}`);
  else console.log(`\n${head}`);
}

const t0 = performance.now();
const build = await run(BUILD, { stream: true });
if (!build.ok) {
  console.error(`\nverify: the build failed (exit ${build.code}); checks skipped`);
  process.exit(1);
}

let results;
if (serial) {
  results = [];
  for (const cmd of CHECKS) {
    const r = await run(cmd, { stream: true });
    results.push(r);
    if (!r.ok) break;
  }
} else {
  // Report each check as it finishes, so a failure shows up without waiting for the rest.
  results = await Promise.all(CHECKS.map((cmd) => run(cmd).then((r) => (report(r), r))));
}

const failed = results.filter((r) => !r.ok);
const total = ((performance.now() - t0) / 1000).toFixed(1);
console.log(`\nverify: build ${(build.ms / 1000).toFixed(1)} s, then ${results.length} check${results.length === 1 ? '' : 's'}${serial ? ' in series' : ' concurrently'}; ${total} s in all`);
for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${(r.ms / 1000).toFixed(1).padStart(5)} s  ${r.cmd}`);
if (failed.length > 0) {
  console.error(`verify: ${failed.length} check(s) failed: ${failed.map((r) => r.cmd).join(', ')}`);
  process.exit(1);
}
