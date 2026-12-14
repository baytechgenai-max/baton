// Refuse to drive a stale build (review 2026-12-13). The browser suites load built files:
// frontend/dist (the web page and the MCP App), code/dist (baton-mcp, baton-agent) and
// backend/dist (`baton-hub`). Run after editing a source without building, they would test
// the previous build and pass or fail for the wrong reason. `npm run verify` builds first,
// so this only fires on a hand-run suite.
//
// A file's last change is the later of its mtime and ctime: a source restored from a backup
// with `mv` or `cp -p` keeps an old mtime, but its ctime is when it came back.
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function changed(file) {
  const s = statSync(file);
  return Math.max(s.mtimeMs, s.ctimeMs);
}

function newest(files) {
  return Math.max(...files.map(changed));
}

function tree(dir, keep) {
  return readdirSync(dir, { recursive: true })
    .map((f) => path.join(dir, f))
    .filter((f) => statSync(f).isFile() && keep(f));
}

/** Problems with the builds the browser suites load; empty when every build is current. */
export function staleBuilds() {
  const problems = [];
  const check = (label, sources, outputs, build) => {
    try {
      const outAt = Math.min(...outputs.map((f) => statSync(f).mtimeMs));
      if (outAt < newest(sources)) problems.push(`${label} is older than its sources (run \`${build}\`)`);
    } catch {
      problems.push(`${label} is missing (run \`${build}\`)`);
    }
  };
  for (const pkg of ['backend', 'code']) {
    const src = path.join(root, pkg, 'src');
    const sources = tree(src, (f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    const outputs = sources.map((f) => path.join(root, pkg, 'dist', path.relative(src, f).replace(/\.ts$/, '.js')));
    check(`${pkg}/dist`, sources, outputs, `npm run build -w ${pkg}`);
  }
  const fe = path.join(root, 'frontend');
  const sources = [
    ...tree(path.join(fe, 'src'), () => true),
    path.join(fe, 'index.html'),
    path.join(fe, 'mcp-app.html'),
    path.join(fe, 'vite.config.ts'),
  ];
  check('frontend/dist', sources, [path.join(fe, 'dist', 'index.html'), path.join(fe, 'dist', 'mcp-app.html')], 'npm run build -w frontend');
  return problems;
}

/** Exit with a clear message instead of testing a stale build. */
export function requireFreshBuilds(suite) {
  const problems = staleBuilds();
  if (problems.length === 0) return;
  console.error(`${suite}: not run, because it would test a stale build:\n  ${problems.join('\n  ')}\nOr run \`npm run build\` for all of them.`);
  process.exit(1);
}
