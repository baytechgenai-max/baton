/**
 * Starting npm, npx and the shims npm installs into node_modules/.bin, the same way on every OS.
 * Used by the release rehearsal (check-pack.mjs, pack-lib.mjs) and the git-install check.
 *
 * On Windows those are batch files (npm.cmd, npx.cmd, baton.cmd). Node starts a batch file
 * only through cmd.exe (since the fix for CVE-2024-27980 it refuses one without `shell`), and with
 * `shell: true` it joins the arguments with spaces, unquoted. So on Windows `command()` builds
 * the command line itself, quoting each argument for the program cmd starts. Elsewhere it changes
 * nothing. `stop()` ends a child and what it started: on Windows the child is cmd.exe, which does
 * not pass a kill on, so the whole tree goes (`taskkill /T`); on POSIX a detached child's process
 * group, else the child.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

export const windows = process.platform === 'win32';

/** One argument as the Microsoft C runtime parses it (and as cmd passes it on inside quotes). */
export function quoteArg(arg) {
  if (/^[\w\-.,/\\:=@+#]+$/.test(arg)) return arg;
  if (/["%]/.test(arg)) throw new Error(`commands.mjs does not quote ${JSON.stringify(arg)} for cmd.exe`);
  // Backslashes before the closing quote are doubled, so they stay backslashes.
  return `"${arg.replace(/(\\+)$/, '$1$1')}"`;
}

/** A batch file: `npm`, `npx` (npm.cmd, npx.cmd on Windows) or a `.cmd` / `.bat` path. */
const batch = (file) => file === 'npm' || file === 'npx' || /\.(cmd|bat)$/i.test(file);

/** `[file, args, options]` for execFile / execFileSync / spawn; anything but a batch file is left alone. */
export function command(file, args = [], options = {}) {
  if (!windows || !batch(file)) return [file, args, options];
  return [[file, ...args].map(quoteArg).join(' '), [], { ...options, shell: true, windowsHide: true }];
}

/** The name of a bin npm installed into `<dir>/node_modules/.bin`. */
export function binPath(dir, name) {
  return path.join(dir, 'node_modules', '.bin', windows ? `${name}.cmd` : name);
}

/** tar that reads Windows paths: the bsdtar Windows ships, not a GNU tar from Git's tools on PATH. */
export const tar = windows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

/**
 * End a child process and the processes it started; resolves once it has exited. `group`: the
 * child was spawned with `detached: true` on POSIX, so its process group goes too.
 */
export function stop(child, { signal = 'SIGTERM', group = false } = {}) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    if (windows) execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else if (group) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
  return exited;
}
