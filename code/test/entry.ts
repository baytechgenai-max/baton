import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Node arguments that start one of the package's programs (`cli` or `mcp`) in a child
 * process, for the tests that drive the real binaries.
 *
 * When `dist/` holds a build at least as new as every file in `src/` (as it does in
 * `npm run verify`, which builds first), the child runs the compiled `dist/<name>.js`,
 * which is also what the package ships. Otherwise it runs `src/<name>.ts` through tsx,
 * so a test run after an edit without a build still tests the edit. tsx costs a loader
 * thread per child (about 0.2 s each, more on a busy machine), and the CLI suite starts
 * about thirty children. `BATON_TEST_SOURCE=1` forces the tsx path.
 */
/**
 * Variables a coding agent sets for the commands it runs (`callingAgent` reads them). The suites
 * run inside Claude Code or Codex as often as in CI; the children they start must not take that
 * agent's name, so the variables are cleared here, once, for every test that starts a program.
 */
export const AGENT_ENV = ['CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'MIMOCODE'] as const;
for (const name of AGENT_ENV) delete process.env[name];

export function programArgs(name: 'cli' | 'mcp'): string[] {
  const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = path.join(pkg, 'src', `${name}.ts`);
  if (process.env.BATON_TEST_SOURCE !== '1' && builtIsCurrent(pkg)) return [path.join(pkg, 'dist', `${name}.js`)];
  return ['--import', 'tsx', source];
}

let current: boolean | undefined;

/**
 * Whether `pkg/dist` holds a build of every `pkg/src/**.ts` as it is now: each output exists
 * and is at least as new as the newest source change. Exported for its own test.
 */
export function builtIsCurrent(pkg: string): boolean {
  if (pkg === packageDir && current !== undefined) return current;
  return builtIsCurrentNow(pkg);
}

function builtIsCurrentNow(pkg: string): boolean {
  let result: boolean;
  try {
    const sources = (readdirSync(path.join(pkg, 'src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    // A source's last change is the later of its mtime and ctime: a file restored with `mv` or
    // `cp -p` keeps an old mtime, but its ctime is the moment it came back (review 2026-12-13).
    const changed = (f: string): number => {
      const s = statSync(path.join(pkg, 'src', f));
      return Math.max(s.mtimeMs, s.ctimeMs);
    };
    const newestSource = Math.max(...sources.map(changed));
    // Each source's emitted file exists and is at least as new as the newest source.
    result =
      sources.length > 0 &&
      sources.every((f) => statSync(path.join(pkg, 'dist', f.replace(/\.ts$/, '.js'))).mtimeMs >= newestSource);
  } catch {
    result = false; // no build, or a source without its output
  }
  if (pkg === packageDir) current = result;
  return result;
}

const packageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
