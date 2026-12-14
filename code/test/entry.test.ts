import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { builtIsCurrent } from './entry.js';

/**
 * Review 2026-12-13: the tests that run compiled code must never test a stale build silently.
 *
 * - `programArgs` picked `dist/` when its files were newer than every source's mtime. A file
 *   restored from a backup with `mv` or `cp -p` (how mutation checks are undone here) keeps
 *   its old mtime, so the build of the mutant counted as current.
 * - The CLI, MCP, gateway and robustness suites start the hub with `import { startHub } from
 *   'baton-hub'`, which resolves to `backend/dist`. Nothing checked that build at all.
 */

const day = 24 * 3600;
const at = (iso: string): number => Date.parse(iso) / 1000;

async function fixture(): Promise<string> {
  const pkg = await mkdtemp(path.join(os.tmpdir(), 'baton-entry-'));
  await mkdir(path.join(pkg, 'src'));
  await mkdir(path.join(pkg, 'dist'));
  return pkg;
}

test('a source restored with an older mtime after the build makes the build stale', async () => {
  const pkg = await fixture();
  try {
    const src = path.join(pkg, 'src', 'cli.ts');
    const backup = path.join(pkg, 'cli.ts.orig');
    // The original, backed up with its mtime kept (as `cp -p` does).
    await writeFile(backup, 'export const answer = 42;\n');
    await utimes(backup, at('2026-01-01'), at('2026-01-01'));
    // A mutant is written and built (the build's outputs are newer than the mutant).
    await writeFile(src, 'export const answer = 41;\n');
    const written = statSync(src);
    const built = Math.max(written.mtimeMs, written.ctimeMs) + 1;
    await writeFile(path.join(pkg, 'dist', 'cli.js'), 'export const answer = 41;\n');
    await utimes(path.join(pkg, 'dist', 'cli.js'), built / 1000, built / 1000);
    assert.equal(builtIsCurrent(pkg), true, 'the build of the mutant is current for the mutant');
    // The original is moved back (after the build, by the clock): its mtime says 2026-01-01,
    // older than the build, but the file changed now.
    while (Date.now() <= built + 2) {
      // a few milliseconds at most; no timer, so nothing to race
    }
    await rename(backup, src);
    assert.equal(builtIsCurrent(pkg), false, 'the build no longer matches the source');
  } finally {
    await rm(pkg, { recursive: true, force: true });
  }
});

test('a build newer than every source change is current; a missing output or a newer nested source is not', async () => {
  const pkg = await fixture();
  try {
    await writeFile(path.join(pkg, 'src', 'a.ts'), 'export {};\n');
    await mkdir(path.join(pkg, 'src', 'sub'));
    await writeFile(path.join(pkg, 'src', 'sub', 'b.ts'), 'export {};\n');
    const future = Date.now() / 1000 + day;
    await writeFile(path.join(pkg, 'dist', 'a.js'), '');
    await utimes(path.join(pkg, 'dist', 'a.js'), future, future);
    assert.equal(builtIsCurrent(pkg), false, 'sub/b.ts has no output');
    await mkdir(path.join(pkg, 'dist', 'sub'));
    await writeFile(path.join(pkg, 'dist', 'sub', 'b.js'), '');
    await utimes(path.join(pkg, 'dist', 'sub', 'b.js'), future, future);
    assert.equal(builtIsCurrent(pkg), true);
    await utimes(path.join(pkg, 'dist', 'sub', 'b.js'), at('2026-01-01'), at('2026-01-01'));
    assert.equal(builtIsCurrent(pkg), false, 'one output older than a source');
  } finally {
    await rm(pkg, { recursive: true, force: true });
  }
});

test('the hub these suites start (baton-hub, imported from backend/dist) is built from the current backend source', () => {
  const backend = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'backend');
  assert.ok(
    builtIsCurrent(backend),
    'backend/dist is older than backend/src, so the CLI, MCP and gateway tests would run the previous hub. Run `npm run build -w backend` (or `npm run build`) first.',
  );
});
