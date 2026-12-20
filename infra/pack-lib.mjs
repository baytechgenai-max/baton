// Shared by infra/check-pack.mjs (the release rehearsal) and infra/two-machine/run.mjs:
// pack the three publishable workspaces and vendor the third-party packages they need from
// this repository's node_modules, so an offline `npm install` of the result works without
// the registry. Nothing here touches the network.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { command, tar } from './commands.mjs';

/** The workspaces that become npm packages, by directory. */
export const WORKSPACES = ['protocol', 'backend', 'code'];
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Each publishable workspace's package.json, keyed by directory. */
export function readManifests(root) {
  return Object.fromEntries(WORKSPACES.map((ws) => [ws, readJson(path.join(root, ws, 'package.json'))]));
}

/** `npm pack` each publishable workspace into `dest`; returns the tarball paths. Needs `npm run build`. */
export function packWorkspaces(root, dest) {
  return WORKSPACES.map((ws) => {
    const out = execFileSync(
      ...command('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dest], {
        cwd: path.join(root, ws),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
    return path.join(dest, JSON.parse(out)[0].filename);
  });
}

/**
 * Tar every third-party package the published packages need at runtime from the
 * repository's node_modules, as npm tarballs (`package/` prefix). The set is the closure
 * of their dependencies and non-optional peers over package-lock.json.
 */
export async function vendorThirdParty(root, dir) {
  await mkdir(dir, { recursive: true });
  const manifests = readManifests(root);
  const lock = readJson(path.join(root, 'package-lock.json')).packages;
  const ours = new Set(Object.values(manifests).map((m) => m.name));
  const todo = Object.values(manifests).flatMap((m) => Object.keys(m.dependencies ?? {}));
  const seen = new Set();
  while (todo.length > 0) {
    const name = todo.pop();
    if (ours.has(name) || seen.has(name)) continue;
    seen.add(name);
    const entry = lock[`node_modules/${name}`];
    if (!entry) throw new Error(`${name} is not installed at the top of node_modules; run npm install first`);
    todo.push(...Object.keys(entry.dependencies ?? {}));
    const optional = entry.peerDependenciesMeta ?? {};
    todo.push(...Object.keys(entry.peerDependencies ?? {}).filter((p) => !optional[p]?.optional));
  }
  const out = [];
  for (const name of [...seen].sort()) {
    const file = path.join(dir, `${name.replace('/', '__')}.tgz`);
    // Copied to `<stage>/package` and tarred from there: renaming inside tar differs by tar
    // (GNU --transform, bsdtar -s) and Windows' own bsdtar has neither.
    const stage = path.join(dir, `.stage-${name.replace('/', '__')}`);
    cpSync(path.join(root, 'node_modules', name), path.join(stage, 'package'), { recursive: true });
    execFileSync(tar, ['-czf', file, '-C', stage, 'package']);
    rmSync(stage, { recursive: true, force: true });
    out.push(file);
  }
  return out;
}
