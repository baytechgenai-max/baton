#!/usr/bin/env node
// Release rehearsal for the three publishable packages: baton-protocol, baton-hub and
// baton-agent. Nothing is published and nothing goes over the network.
//
//   node infra/check-pack.mjs            check what `npm pack` would ship (needs `npm run build`)
//   node infra/check-pack.mjs --install  also pack the tarballs, install them into a temporary
//                                        directory with `npm install --offline`, and run the
//                                        installed binaries: `baton --help`, `baton-hub --help`,
//                                        a hub with one publish and fetch, `baton-mcp` over stdio
//                                        (initialize + tools/list), and a type check of the
//                                        packages' declarations from a consumer project.
//   node infra/check-pack.mjs --release  also fail while package metadata still holds the
//                                        GitHub org placeholder (run before `npm publish`).
//
// Content checks, for each package:
//   - README.md, LICENSE (identical to the repository's) and package.json are in the tarball,
//     and so are the bundled UIs and the Agent Skill;
//   - no tests, fixtures, sources, tsconfig or source maps;
//   - `main`, `types`, every `exports` target and every `bin` target are in the tarball, and
//     each bin starts with a node shebang;
//   - every bare import in the shipped .js and .d.ts files is a declared dependency, and every
//     declared dependency is imported somewhere (a .d.ts import counts: consumers need it);
//   - a dependency on another workspace package pins that package's exact current version;
//   - `author`, `repository` (with its `directory`), `homepage` and `bugs` are set. While the
//     GitHub organization is unnamed they hold ORG_PLACEHOLDER: a warning, or with
//     `--release` a failure.
//
// `--install` never goes to the registry. With `--vendor`, every third-party package the
// three need at runtime (dependencies and required peers, from package-lock.json) is
// tarred from this repository's node_modules and installed next to them, so the npm cache
// does not have to hold them. That tests our manifests, not the registry. Exit code 0
// means every check passed.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACES = ['protocol', 'backend', 'code'];
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const FORBIDDEN = [/(^|\/)(test|tests|fixtures|e2e|src|scripts)\//, /\.test\./, /(^|\/)tsconfig[^/]*\.json$/, /\.map$/, /(?<!\.d)\.ts$/];
const SHEBANG = '#!/usr/bin/env node';
/** Stands in for the GitHub organization in package metadata until the owner names it. */
const ORG_PLACEHOLDER = 'ORG-NAME-TBD';
const RELEASE = process.argv.includes('--release');
const AUTHOR = 'Baton contributors';
/**
 * Files a package is useless without that no entry point names. The UIs are copied in by
 * the root build's bundle step (infra/bundle-ui.mjs), so a package built on its own
 * would otherwise pack fine and serve no web UI or in-chat gallery. Keyed by workspace
 * directory, so a package rename (scripts/rename.mjs, an npm scope) cannot skip the check.
 */
const REQUIRED = {
  backend: ['dist/ui/index.html'],
  code: ['dist/ui/mcp-app.html', 'skills/baton/SKILL.md'],
};

const problems = [];
const warnings = [];
const fail = (pkg, msg) => problems.push(`${pkg}: ${msg}`);
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const manifests = Object.fromEntries(WORKSPACES.map((ws) => [ws, readJson(path.join(root, ws, 'package.json'))]));
const versions = Object.fromEntries(Object.values(manifests).map((m) => [m.name, m.version]));
const license = readFileSync(path.join(root, 'LICENSE'));

/** Bare module specifiers imported by a .js or .d.ts file. */
function importsOf(source) {
  const out = new Set();
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
  for (const m of source.matchAll(re)) {
    const spec = m[1];
    if (spec.startsWith('.') || spec.startsWith('node:') || spec.startsWith('/')) continue;
    const parts = spec.split('/');
    out.add(spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
  }
  return out;
}

function checkPackage(ws) {
  const dir = path.join(root, ws);
  const pkg = manifests[ws];
  const [info] = JSON.parse(execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  const files = new Set(info.files.map((f) => f.path));
  for (const required of ['package.json', 'README.md', 'LICENSE', ...(REQUIRED[ws] ?? [])]) {
    if (!files.has(required)) fail(pkg.name, `${required} is not in the tarball`);
  }
  if (files.has('LICENSE') && !readFileSync(path.join(dir, 'LICENSE')).equals(license)) fail(pkg.name, 'LICENSE differs from the repository LICENSE');
  for (const f of files) {
    if (FORBIDDEN.some((re) => re.test(f))) fail(pkg.name, `ships ${f}`);
  }
  const entry = (p) => (p ? p.replace(/^\.\//, '') : p);
  const targets = [pkg.main, pkg.types];
  const walk = (node) => {
    if (typeof node === 'string') targets.push(node);
    else if (node && typeof node === 'object') Object.values(node).forEach(walk);
  };
  walk(pkg.exports);
  for (const t of targets.filter(Boolean).map(entry)) {
    if (!files.has(t)) fail(pkg.name, `entry point ${t} is not in the tarball`);
  }
  for (const [bin, target] of Object.entries(pkg.bin ?? {})) {
    const t = entry(target);
    if (!files.has(t)) fail(pkg.name, `bin ${bin} -> ${t} is not in the tarball`);
    else if (!readFileSync(path.join(dir, t), 'utf8').startsWith(SHEBANG)) fail(pkg.name, `bin ${bin} has no "${SHEBANG}" line`);
  }
  const used = new Set();
  for (const f of files) {
    if (!/\.(m?js|d\.ts)$/.test(f)) continue;
    for (const spec of importsOf(readFileSync(path.join(dir, f), 'utf8'))) used.add(spec);
  }
  const declared = { ...(pkg.dependencies ?? {}), ...(pkg.peerDependencies ?? {}) };
  for (const spec of used) {
    if (!(spec in declared)) fail(pkg.name, `imports "${spec}" but does not declare it as a dependency`);
  }
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    if (!used.has(dep)) fail(pkg.name, `declares "${dep}" but nothing it ships imports it (a devDependency?)`);
  }
  for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
    if (dep in versions && range !== versions[dep]) fail(pkg.name, `depends on ${dep}@${range}, but the workspace is ${versions[dep]}`);
  }
  checkMetadata(pkg, ws);
  console.log(`${pkg.name}@${pkg.version}: ${files.size} files, ${(info.size / 1024).toFixed(1)} KB packed, ${(info.unpackedSize / 1024).toFixed(1)} KB unpacked; imports ${[...used].sort().join(', ') || 'nothing'}`);
}

/** Author, repository, homepage and bugs: present, and not placeholders when releasing. */
function checkMetadata(pkg, ws) {
  if (pkg.author !== AUTHOR) fail(pkg.name, `author is ${JSON.stringify(pkg.author)}, expected "${AUTHOR}"`);
  if (!pkg.repository?.url) fail(pkg.name, 'no repository.url');
  else if (pkg.repository.directory !== ws) fail(pkg.name, `repository.directory is ${JSON.stringify(pkg.repository.directory)}, expected "${ws}"`);
  if (!pkg.homepage) fail(pkg.name, 'no homepage');
  if (!pkg.bugs?.url) fail(pkg.name, 'no bugs.url');
  const urls = [pkg.repository?.url, pkg.homepage, pkg.bugs?.url].filter(Boolean);
  if (urls.some((u) => u.includes(ORG_PLACEHOLDER))) {
    const msg = `repository/homepage/bugs still use the placeholder GitHub org "${ORG_PLACEHOLDER}"`;
    if (RELEASE) fail(pkg.name, msg);
    else warnings.push(`${pkg.name}: ${msg}`);
  }
}

for (const ws of WORKSPACES) checkPackage(ws);
for (const w of new Set(warnings)) console.warn(`warning: ${w} (fails with --release)`);

if (process.argv.includes('--install') && problems.length === 0) await rehearseInstall();

if (problems.length > 0) {
  console.error(`\n${problems.length} packaging problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('\npackaging checks passed');

// ------------------------------------------------------------------ install

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

async function rehearseInstall() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'baton-release-'));
  let hub;
  try {
    const tarballs = WORKSPACES.map((ws) => {
      const [info] = JSON.parse(run(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp], { cwd: path.join(root, ws) }));
      return path.join(tmp, info.filename);
    });
    const app = path.join(tmp, 'app');
    await mkdir(app, { recursive: true });
    await writeFile(path.join(app, 'package.json'), JSON.stringify({ name: 'baton-release-rehearsal', private: true, type: 'module' }, null, 2));
    if (process.argv.includes('--vendor')) {
      const vendored = await vendorThirdParty(path.join(tmp, 'vendor'));
      console.log(`\nvendored ${vendored.length} third-party packages from node_modules: ${vendored.map((v) => path.basename(v, '.tgz')).join(', ')}`);
      tarballs.push(...vendored);
    }
    const started = Date.now();
    run(npm, ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', ...tarballs], { cwd: app });
    const installed = readJson(path.join(app, 'package-lock.json'));
    const count = Object.keys(installed.packages).filter((k) => k.startsWith('node_modules/')).length;
    console.log(`\ninstalled the three tarballs offline in ${((Date.now() - started) / 1000).toFixed(1)} s: ${count} packages`);
    const bin = (name) => path.join(app, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name);
    const env = { ...process.env, BATON_CONFIG: path.join(tmp, 'config.json'), BATON_USER: 'rehearsal', BATON_AGENT: 'check-pack', BATON_MACHINE: 'ci' };
    delete env.BATON_HUB;
    delete env.BATON_TOKEN;

    const help = run(bin('baton'), ['--help'], { env });
    if (!help.includes('Usage: baton <command>')) fail('baton-agent', '`baton --help` did not print its usage');
    else console.log('baton --help: ok');
    const hubHelp = run(bin('baton-hub'), ['--help'], { env });
    if (!hubHelp.includes('BATON_FSYNC')) fail('baton-hub', '`baton-hub --help` did not print its environment list');
    else console.log('baton-hub --help: ok');

    // A hub on a free port, from the installed package.
    hub = spawn(bin('baton-hub'), ['--port', '0', '--data', path.join(tmp, 'hub')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const url = await new Promise((resolve, reject) => {
      let out = '';
      hub.stdout.on('data', (d) => {
        out += d;
        const m = /listening on (http:\/\/\S+)/.exec(out);
        if (m) resolve(m[1]);
      });
      hub.once('exit', (code) => reject(new Error(`baton-hub exited with ${code}: ${out}`)));
    });
    console.log(`baton-hub: listening on ${url}`);
    const page = await (await fetch(url)).text();
    if (!page.includes('<html')) fail('baton-hub', 'GET / did not serve the bundled web UI');
    else console.log(`GET /: web UI served (${(page.length / 1024).toFixed(1)} KB)`);

    // One publish and one fetch through the installed CLI.
    const benv = { ...env, BATON_HUB: url };
    run(bin('baton'), ['init', 'rehearsal'], { env: benv });
    const file = path.join(tmp, 'note.md');
    const body = `# release rehearsal\n\n${new Date().toISOString()}\n`;
    await writeFile(file, body);
    run(bin('baton'), ['push', file, '--name', 'notes/rehearsal.md', '-m', 'packed and installed'], { env: benv });
    const pulled = run(bin('baton'), ['pull', 'notes/rehearsal.md'], { env: benv });
    if (!pulled.includes(body.trim())) fail('baton-agent', `\`baton pull\` returned something else: ${JSON.stringify(pulled.slice(0, 200))}`);
    else console.log('baton init, push and pull: ok, bytes round-tripped');

    // baton-mcp over stdio: initialize, then tools/list, then one tool call.
    const tools = await mcpSession(bin('baton-mcp'), benv);
    // Eleven since baton_resume (2026-12-17); this said 10 and failed the rehearsal until 2026-12-19.
    if (tools.names.length !== 11 || !tools.names.includes('baton_resume') || !tools.names.includes('baton_gallery')) fail('baton-agent', `baton-mcp listed ${tools.names.length} tools: ${tools.names.join(', ')}`);
    else console.log(`baton-mcp: initialize (${tools.server}), tools/list (${tools.names.length} tools), tools/call baton_fetch: ${tools.fetched ? 'ok' : 'FAILED'}`);
    if (!tools.fetched) fail('baton-agent', 'baton_fetch over stdio did not return the published note');

    // `baton up` from the installed agent loads the installed hub (baton-agent -> baton-hub).
    const upHome = path.join(tmp, 'up-home');
    const up = spawn(bin('baton'), ['up', 'rehearsal', '--json', '--port', '0', '--mcp-port', '0', '--host', '127.0.0.1', '--data', path.join(tmp, 'up-hub')], {
      env: { ...env, HOME: upHome, USERPROFILE: upHome },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const info = await new Promise((resolve, reject) => {
        let out = '';
        let errOut = '';
        up.stderr.on('data', (d) => (errOut += d));
        up.stdout.on('data', (d) => {
          out += d;
          const nl = out.indexOf('\n');
          if (nl >= 0) resolve(JSON.parse(out.slice(0, nl)));
        });
        up.once('exit', (code) => reject(new Error(`baton up exited with ${code}: ${errOut}`)));
      });
      const health = await (await fetch(info.mcp.replace(/\/mcp$/, '/healthz'))).json();
      const hubInfo = await (await fetch(`${info.hub}/v1/hub`)).json();
      if (!health.ok || !hubInfo) fail('baton-agent', '`baton up` started, but its hub or MCP endpoint did not answer');
      else console.log(`baton up: hub and MCP endpoint answer (space ${info.space.id})`);
    } catch (err) {
      fail('baton-agent', `\`baton up\` failed: ${err.message}`);
    } finally {
      if (up.exitCode === null) {
        const exited = new Promise((resolve) => up.once('exit', resolve));
        up.kill('SIGINT');
        await exited;
      }
    }

    // The declarations resolve for a consumer (types condition, the baton-protocol dependency).
    await writeFile(
      path.join(app, 'consumer.ts'),
      [
        "import type { ArtifactSummary } from 'baton-protocol';",
        "import { startHub, type HubOptions } from 'baton-hub';",
        "import { HubClient, type PublishInput } from 'baton-agent';",
        'const opts: HubOptions = { dataDir: "./x", fsync: true };',
        'const input: PublishInput = { name: "a.md", content: "# a" };',
        'const pick = (a: ArtifactSummary): number => a.ack_count;',
        'export { opts, input, pick, startHub, HubClient };',
        '',
      ].join('\n'),
    );
    await writeFile(
      path.join(app, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2022',
          strict: true,
          noEmit: true,
          typeRoots: [path.join(root, 'node_modules', '@types')],
          types: ['node'],
        },
        files: ['consumer.ts'],
      }),
    );
    const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    try {
      run(process.execPath, [tsc, '-p', 'tsconfig.json'], { cwd: app });
      console.log('consumer typecheck (baton-protocol, baton-hub, baton-agent declarations): ok');
    } catch (err) {
      fail('types', `a consumer project does not typecheck:\n${err.stdout || err.message}`);
    }
  } finally {
    if (hub && hub.exitCode === null) {
      const exited = new Promise((resolve) => hub.once('exit', resolve));
      hub.kill('SIGTERM');
      await exited;
    }
    if (process.argv.includes('--keep')) console.log(`kept ${tmp}`);
    else await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Tar every third-party package the published packages need at runtime from this
 * repository's node_modules, as npm tarballs (`package/` prefix). The set is the closure
 * of their dependencies and non-optional peers over package-lock.json.
 */
async function vendorThirdParty(dir) {
  await mkdir(dir, { recursive: true });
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
    // bsdtar (macOS, Windows) renames with -s, GNU tar with --transform.
    const rename = process.platform === 'linux' ? [`--transform=s,^${name.split('/').pop()},package,`] : ['-s', `,^${name.split('/').pop()},package,`];
    execFileSync('tar', ['-czf', file, ...rename, '-C', path.join(root, 'node_modules', path.dirname(name)), name.split('/').pop()]);
    out.push(file);
  }
  return out;
}

/** Speak newline-delimited JSON-RPC to an MCP server over stdio. */
async function mcpSession(command, env) {
  const child = spawn(command, [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buffer += d;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    }
  });
  let id = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => reject(new Error(`baton-mcp did not answer ${method}`)), 15000);
      waiting.set(n, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check-pack', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await request('tools/list', {});
    const fetched = await request('tools/call', { name: 'baton_fetch', arguments: { ref: 'notes/rehearsal.md' } });
    const text = (fetched.content ?? []).map((c) => c.text ?? '').join('\n');
    return {
      server: `${init.serverInfo?.name} ${init.serverInfo?.version}`,
      names: list.tools.map((t) => t.name),
      fetched: !fetched.isError && text.includes('release rehearsal'),
    };
  } finally {
    child.stdin.end();
    child.kill('SIGTERM');
  }
}
