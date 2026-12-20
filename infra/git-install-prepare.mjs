#!/usr/bin/env node
// The root `prepare` script: builds what the `baton` and `baton-mcp` commands need when npm
// installs this repository as a git dependency, so that
//
//   npx -y github:baytechgenai-max/baton#main handoff --from-session
//   npx -y -p github:baytechgenai-max/baton#main baton-mcp
//
// work with only Node 20+ and git, nothing on npm. npm clones the repository, runs `npm install`
// in the clone (workspaces and devDependencies included, which runs this script), then packs the
// clone by the root `files` (code/dist, code/skills, backend/dist) and installs that tarball with
// the root `dependencies` (the third-party packages those two builds import). The root `bin`
// points at code/dist; `baton up` finds the hub's build beside it (code/src/up.ts, loadHub).
//
// What it builds: the hub (backend, tsc), the MCP server and CLI (code, tsc), and the two
// single-file UIs (frontend, vite: the hub's web UI and the in-chat MCP App), copied into the
// packages that serve them (infra/bundle-ui.mjs). It skips the frontend type check, the tests and
// the demo. baton-protocol is types only: nothing to build.
//
// Anywhere else it does nothing: a clone's `npm ci` must not start a build (the README and CI
// build explicitly). npm marks a git dependency's preparation with `_PACOTE_NO_PREPARE_` (pacote,
// npm 7 to 11); BATON_PREPARE=1 forces a build. npm runs `prepare` again when it packs the
// prepared clone; the builds are there by then, so that run builds nothing. CI installs this way
// from the checked-out commit (infra/git-install-check.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const asGitDependency = process.env._PACOTE_NO_PREPARE_ !== undefined || process.env.BATON_PREPARE === '1';
const outputs = ['code/dist/cli.js', 'code/dist/mcp.js', 'code/dist/ui/mcp-app.html', 'backend/dist/index.js', 'backend/dist/ui/index.html'];

if (asGitDependency && !outputs.every((f) => existsSync(path.join(root, f)))) {
  const started = Date.now();
  console.error('baton: building the CLI, the MCP server and the hub for this install (once; about 15 s)...');
  // The npm that runs this script, so a git install needs nothing but Node and git.
  const npmCli = process.env.npm_execpath;
  const [npm, npmArgs] = npmCli && /\.[cm]?js$/.test(npmCli) ? [process.execPath, [npmCli]] : [process.platform === 'win32' ? 'npm.cmd' : 'npm', []];
  const run = (cmd, args, cwd = root) =>
    execFileSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'], shell: cmd.endsWith('.cmd') });
  run(npm, [...npmArgs, 'run', 'build', '-w', 'backend', '-w', 'code']);
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  for (const mode of ['index', 'mcp-app']) run(process.execPath, [vite, 'build', '--mode', mode, '--logLevel', 'warn'], path.join(root, 'frontend'));
  run(process.execPath, [path.join(root, 'infra', 'bundle-ui.mjs')]);
  console.error(`baton: built in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
}
