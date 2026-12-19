// `npm run test:two-machine`: the two-machine journey (infra/two-machine/run.mjs) as a test.
// Each check of the run becomes a subtest. Without Docker (no `docker` command, or its daemon
// does not answer) the journey is skipped with the reason; the skip path itself is tested
// every time by pointing DOCKER_HOST at a socket that does not exist.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dockerAvailable, runTwoMachine } from './run.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs');

test('without a Docker daemon the run is skipped cleanly, with the reason', async () => {
  const env = { ...process.env, DOCKER_HOST: 'unix:///nonexistent/baton-two-machine.sock' };
  delete env.DOCKER_CONTEXT;
  const out = await new Promise((resolve) => {
    execFile(process.execPath, [script, '--json'], { env, timeout: 60_000 }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
  });
  assert.equal(out.code, 0, out.stderr);
  const result = JSON.parse(out.stdout);
  assert.match(result.skipped, /^Docker is not available: /);
  assert.equal(result.ok, false);
  assert.deepEqual(result.checks, []);
});

test('without the docker command the run is skipped cleanly too', async () => {
  // A PATH with node and nothing else: execFile cannot find `docker`.
  const env = { ...process.env, PATH: path.dirname(process.execPath) === '/usr/bin' ? '/nonexistent' : path.dirname(process.execPath) };
  delete env.DOCKER_HOST;
  const out = await new Promise((resolve) => {
    execFile(process.execPath, [script, '--json'], { env, timeout: 60_000 }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
  });
  assert.equal(out.code, 0, out.stderr);
  assert.match(JSON.parse(out.stdout).skipped, /^Docker is not available: /);
});

const docker = await dockerAvailable();

test('two machines on a Docker bridge network: join over pinned TLS, hand off code, resume, see the pickup', { skip: docker.ok ? false : `Docker is not available: ${docker.reason}`, timeout: 900_000 }, async (t) => {
  const result = await runTwoMachine();
  assert.equal(result.skipped, undefined, result.skipped);
  for (const c of result.checks) {
    await t.test(c.name, () => assert.ok(c.ok, c.detail));
  }
  t.diagnostic(`timings (ms): ${JSON.stringify(result.timings)}`);
  assert.ok(result.checks.length >= 30, `expected the full journey, got ${result.checks.length} checks`);
  assert.ok(result.ok);
});
