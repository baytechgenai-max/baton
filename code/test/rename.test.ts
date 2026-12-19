import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

/**
 * scripts/rename.mjs on a small throwaway repository (QA 2026-12-19, B-1 and B-2): it must not
 * re-encode bytes that are not UTF-8, and must never follow a symbolic link out of the
 * repository. The product in the fixture is called "acorn", so this test reads the same after
 * the real product is renamed.
 */

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'rename.mjs');
const dir = mkdtempSync(path.join(os.tmpdir(), 'rename-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('rename skips files that are not UTF-8 and symbolic links, and writes nothing outside the repository', () => {
  const repo = path.join(dir, 'repo');
  const outside = path.join(dir, 'outside');
  mkdirSync(path.join(repo, 'docs'), { recursive: true });
  mkdirSync(outside);
  const outsideFile = path.join(outside, 'target.md');
  writeFileSync(outsideFile, 'acorn outside the repo\n');

  writeFileSync(path.join(repo, 'package.json'), '{\n  "name": "acorn",\n  "version": "0.0.0"\n}\n');
  writeFileSync(path.join(repo, 'README.md'), '# Acorn\n\nRun acorn. Set ACORN_HOME. Names: [docs/naming-2026-01-01.md](docs/naming-2026-01-01.md).\n');
  // The naming research is a dated record that compares the old name with others: kept as written.
  writeFileSync(path.join(repo, 'docs', 'naming-2026-01-01.md'), '# Naming\n\nacorn is taken; Acorn clashes.\n');
  // A UTF-8 file with a byte-order mark keeps it.
  writeFileSync(path.join(repo, 'docs', 'bom.md'), '\uFEFFacorn café\n');
  // A binary with an extension the script does not know, no NUL in it, and the name inside.
  const binary = Buffer.concat([Buffer.from('GIF89a\x01\x02 acorn ', 'latin1'), Buffer.from([0xff, 0xfe, 0x80, 0x41])]);
  writeFileSync(path.join(repo, 'planted.bin'), binary);
  // A Latin-1 text file.
  const latin1 = Buffer.from('caf\xe9 acorn\n', 'latin1');
  writeFileSync(path.join(repo, 'latin1.txt'), latin1);
  // Tracked links: one to a file outside the repository, one named after the product.
  symlinkSync(outsideFile, path.join(repo, 'planted-link.md'));
  symlinkSync('README.md', path.join(repo, 'acorn-link.md'));
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });

  const out = execFileSync(process.execPath, [script, 'walnut', '--root', repo, '--write'], { encoding: 'utf8' });

  // Text files are renamed.
  assert.equal(readFileSync(path.join(repo, 'README.md'), 'utf8'), '# Walnut\n\nRun walnut. Set WALNUT_HOME. Names: [docs/naming-2026-01-01.md](docs/naming-2026-01-01.md).\n');
  assert.equal(readFileSync(path.join(repo, 'docs', 'naming-2026-01-01.md'), 'utf8'), '# Naming\n\nacorn is taken; Acorn clashes.\n');
  assert.equal(JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).name, 'walnut');
  assert.equal(readFileSync(path.join(repo, 'docs', 'bom.md'), 'utf8'), '\uFEFFwalnut café\n');
  // Bytes that are not UTF-8 are untouched, and listed.
  assert.deepEqual(readFileSync(path.join(repo, 'planted.bin')), binary);
  assert.deepEqual(readFileSync(path.join(repo, 'latin1.txt')), latin1);
  assert.match(out, /skipped, not valid UTF-8 .*: latin1\.txt, planted\.bin/);
  // Links are not followed, rewritten or moved, and listed; the file outside is untouched.
  assert.equal(readFileSync(outsideFile, 'utf8'), 'acorn outside the repo\n');
  assert.ok(lstatSync(path.join(repo, 'planted-link.md')).isSymbolicLink());
  assert.equal(readlinkSync(path.join(repo, 'planted-link.md')), outsideFile);
  assert.ok(lstatSync(path.join(repo, 'acorn-link.md')).isSymbolicLink());
  assert.match(out, /skipped, symbolic links .*: acorn-link\.md, planted-link\.md/);
});
