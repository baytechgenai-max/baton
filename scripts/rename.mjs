#!/usr/bin/env node
// Rename the product: its name, npm package names, command names, environment variable
// prefix, config directory, MCP tool names, header names, CSS token prefix and docs.
//
//   node scripts/rename.mjs <name>                       dry run: list every change, write nothing
//   node scripts/rename.mjs <name> --write               do it
//   options:
//     --display <Name>      how the name is written in prose (default: <Name> capitalised)
//     --npm-scope @<scope>  publish the three packages as @<scope>/<name>-protocol, -hub, -agent
//                           (commands stay <name>, <name>-mcp, <name>-hub)
//     --keep-env            keep the BATON_ environment variable prefix (see below)
//     --summary             dry run: counts per file only, not every line
//     --root <dir>          work on another checkout (a copy in /tmp, for a rehearsal)
//     --force               go on although the new name already appears in the files
//
// What it does, for every text file outside the history folders:
//   Baton -> <Display>, baton -> <name>, BATON -> <NAME>   (packages baton-hub, baton-agent,
//   baton-protocol; commands baton, baton-mcp, baton-hub; MCP tools baton_*; headers
//   X-Baton-*; env BATON_*; config dir ~/.baton; CSS --baton-*; repository URL)
// and renames paths that contain the name (code/skills/baton/). With --npm-scope, the
// package names in package.json, package-lock.json, import specifiers and install
// commands get the scope as well. With --write, node_modules' workspace links are
// re-pointed so the checkout builds without a network install.
//
// What it leaves alone, on purpose:
//   - logs/, reviews/, key_decisions/, docs/naming-<date>.md and STATUS.md: dated records of what happened under
//     the old name. Links into them keep working (their file names do not change).
//   - Other projects' names that contain the old one (baton-cli, baton-ai, batonhq) and the
//     deployed demo URL (baton-hub-demo.pages.dev): they are not ours to rename.
//   - Text between <!-- name-clash --> and <!-- /name-clash -->: it explains the clash with
//     those projects, so it is removed instead of renamed.
//   - Binary files (screenshots, the demo video): listed as follow-ups to re-record.
//   - Files that are not valid UTF-8 (a binary with an unlisted extension, a Latin-1 text):
//     decoding and re-encoding them would corrupt bytes, so they are listed for a look by hand.
//   - Symbolic links: never followed, moved or rewritten (a link can point outside the
//     repository); listed. Nothing is ever written outside the repository root, checked on
//     the real path of every file and folder before it is written or moved.
//
// The environment prefix is renamed by default. That is safe now because nothing is
// published or deployed with it: every place that sets a BATON_ variable is in this
// repository (Dockerfile, compose, fly.toml, render.yaml, CI, tests) and is renamed in the
// same pass. Once someone runs a hub with BATON_ variables outside the repository, a
// rename would silently drop their settings; then use --keep-env (or read both prefixes).
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const VALUE_FLAGS = ['--display', '--npm-scope', '--root'];
const name = args.find((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(args[i - 1]));
const write = args.includes('--write');
const summaryOnly = args.includes('--summary');
const keepEnv = args.includes('--keep-env');
const force = args.includes('--force');
const root = path.resolve(opt('--root') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const scope = opt('--npm-scope');

function usage(msg) {
  if (msg) console.error(`rename: ${msg}`);
  console.error('usage: node scripts/rename.mjs <name> [--display Name] [--npm-scope @scope] [--keep-env] [--summary] [--write] [--root dir] [--force]');
  process.exit(2);
}

const from = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).name;
if (!name) usage('give the new name');
// Lowercase letters and digits only: the name becomes part of identifiers (batonRegisterPack,
// BatonController), env names, tool names (baton_publish) and package names, and a hyphen
// or underscore would break some of those.
if (!/^[a-z][a-z0-9]{1,30}$/.test(name)) usage(`"${name}" must be 2-31 lowercase letters or digits, starting with a letter`);
if (name === from) usage(`the product is already called "${from}"`);
if (name.includes(from) || from.includes(name)) usage(`"${name}" and "${from}" contain one another, so a second pass could not tell them apart`);
const display = opt('--display') ?? name[0].toUpperCase() + name.slice(1);
if (display.toLowerCase() !== name || !/^[A-Za-z0-9]+$/.test(display)) usage(`--display "${display}" must be "${name}" with some letters capitalised`);
if (scope !== undefined && !/^@[a-z0-9][a-z0-9-._]*$/.test(scope)) usage(`--npm-scope must look like @my-org, got "${scope}"`);
const fromDisplay = from[0].toUpperCase() + from.slice(1);
const UPPER = name.toUpperCase();
const FROM_UPPER = from.toUpperCase();

// --- Which files --------------------------------------------------------------------------

// Dated records, including the naming research (docs/naming-<date>.md), which compares the old name with others.
const HISTORY = /^(?:(?:logs|reviews|key_decisions)\/|docs\/naming-[\w.-]+\.md$)/;
const SKIP_FILES = new Set(['STATUS.md', 'scripts/rename.mjs']);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'dist-demo', '.claude', 'test-results']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|mp4|webm|mov|woff2?|ttf|otf|pdf|zip|tgz|gz)$/i;

function listFiles() {
  if (existsSync(path.join(root, '.git'))) {
    try {
      const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const files = out.split('\0').filter(Boolean);
      if (files.length > 0) return files.filter((f) => existsSync(path.join(root, f)));
    } catch {
      // Not a usable git checkout: walk the tree instead.
    }
  }
  const files = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && child !== 'data/tmp' && child !== 'data/hub') walk(child);
      } else if (entry.isFile()) files.push(child);
    }
  };
  walk('');
  return files.sort();
}

const rootReal = realpathSync(root);
/** True when `abs` (a file or folder) really sits inside the repository: no link on its way leads out. */
function inside(abs) {
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    // Not there yet (a move's destination): judge by the nearest folder that exists.
    const parent = path.dirname(abs);
    return parent !== abs && inside(parent);
  }
  return real === rootReal || real.startsWith(rootReal + path.sep);
}
/** Refuse to write or move anything that is a link or resolves outside the repository. */
function guard(abs, what) {
  if (isLink(abs) || !inside(abs)) throw new Error(`rename: refusing to ${what} ${path.relative(root, abs)}: it is a symbolic link or leads outside ${root}`);
}

const listed = listFiles();
// Symbolic links (git tracks them as files): never read through, rewritten or moved.
const links = listed.filter((f) => isLink(path.join(root, f)));
const all = listed.filter((f) => !links.includes(f) && inside(path.join(root, f)));
const outsideRoot = listed.filter((f) => !links.includes(f) && !all.includes(f));
const candidates = all.filter((f) => !HISTORY.test(f) && !SKIP_FILES.has(f) && !BINARY.test(f));
const binaries = all.filter((f) => BINARY.test(f) && !HISTORY.test(f));
// Text is decoded strictly: a file that is not valid UTF-8 is skipped, not re-encoded.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const notUtf8 = [];

// --- The text transform ------------------------------------------------------------------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Spans never renamed: links into the history folders, other projects' names, the live demo URL. */
const PROTECT = new RegExp(
  [
    '(?:logs|reviews|key_decisions)/[\\w./#-]*',
    'docs/naming-[\\w.-]+\\.md[\\w#-]*',
    `\\b${esc(from)}-cli\\b(?!-)`,
    `\\b${esc(from)}-ai\\b(?!-)`,
    `\\b${esc(from)}hq\\b`,
    `\\b${esc(from)}-hub-demo\\b`,
  ].join('|'),
  'gi',
);
const CLASH = /<!-- name-clash -->[\s\S]*?<!-- \/name-clash -->/g;
const NAME_RE = new RegExp(esc(from), 'gi');
const BASE64ISH = /[A-Za-z0-9+/=]/;

const oddCase = [];

function renameSegment(text, file) {
  return text.replace(NAME_RE, (match, offset, whole) => {
    // Inside a long base64-looking run (an embedded image), a match is a coincidence.
    let a = offset;
    let b = offset + match.length;
    while (a > 0 && BASE64ISH.test(whole[a - 1])) a--;
    while (b < whole.length && BASE64ISH.test(whole[b])) b++;
    if (b - a > 200) return match;
    if (match === from) return name;
    if (match === fromDisplay) return display;
    if (match === FROM_UPPER) return keepEnv && whole[offset + match.length] === '_' ? match : UPPER;
    oddCase.push(`${file}: "${match}"`);
    return match;
  });
}

const PACKAGES = ['protocol', 'hub', 'agent'];
const scoped = (pkg) => `${scope}/${pkg}`;
const newPackages = PACKAGES.map((p) => `${name}-${p}`);

/** package.json / package-lock.json: scope the three package names where they are package names. */
function scopeJson(text) {
  const data = JSON.parse(text);
  const DEP_KEYS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  const fixDeps = (node) => {
    for (const key of DEP_KEYS) {
      const deps = node?.[key];
      if (!deps || typeof deps !== 'object') continue;
      node[key] = Object.fromEntries(Object.entries(deps).map(([k, v]) => [newPackages.includes(k) ? scoped(k) : k, v]));
    }
    if (newPackages.includes(node?.name)) node.name = scoped(node.name);
  };
  fixDeps(data);
  if (data.packages && typeof data.packages === 'object') {
    data.packages = Object.fromEntries(
      Object.entries(data.packages).map(([key, node]) => {
        fixDeps(node);
        const m = /^(.*node_modules\/)(.+)$/.exec(key);
        return [m && newPackages.includes(m[2]) ? m[1] + scoped(m[2]) : key, node];
      }),
    );
  }
  return JSON.stringify(data, null, 2) + '\n';
}

/** Elsewhere: import specifiers, install commands, and the two names that are only packages. */
function scopeText(text) {
  let out = text;
  for (const pkg of newPackages) {
    const p = esc(pkg);
    out = out
      .replace(new RegExp(`(\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\bimport\\s+|\\brequire\\s*\\(\\s*)(['"])${p}(?=['"/])`, 'g'), `$1$2${scoped(pkg)}`)
      .replace(new RegExp(`(\\bnpm\\s+(?:i|install|view|pack|publish)(?:\\s+(?:-g|--global))?\\s+)${p}\\b`, 'g'), `$1${scoped(pkg)}`)
      .replace(new RegExp(`(\\bnpx\\s+)${p}\\b`, 'g'), `$1${scoped(pkg)}`);
    // The agent and protocol packages have no command of the same name, so in prose a
    // backticked mention is the package. `<name>-hub` is also a command: left as it is.
    if (!pkg.endsWith('-hub')) out = out.replace(new RegExp('`' + p + '`', 'g'), '`' + scoped(pkg) + '`');
  }
  return out;
}

function transform(text, file) {
  let out = text.replace(CLASH, '');
  let result = '';
  let last = 0;
  for (const m of out.matchAll(PROTECT)) {
    result += renameSegment(out.slice(last, m.index), file) + m[0];
    last = m.index + m[0].length;
  }
  result += renameSegment(out.slice(last), file);
  out = result;
  if (scope) {
    const base = path.basename(file);
    out = base === 'package.json' || base === 'package-lock.json' ? scopeJson(out) : scopeText(out);
  }
  return out;
}

// --- Plan ------------------------------------------------------------------------------------

const lower = name.toLowerCase();
const collisions = [];
const changes = [];
for (const file of candidates) {
  const abs = path.join(root, file);
  const buf = readFileSync(abs);
  if (buf.subarray(0, 8192).includes(0)) continue;
  let text;
  try {
    text = UTF8.decode(buf);
  } catch {
    // Listed only when it mentions the name (it would have been rewritten).
    if (buf.toString('latin1').toLowerCase().includes(from)) notUtf8.push(file);
    continue;
  }
  if (text.toLowerCase().includes(lower)) collisions.push(file);
  const next = transform(text, file);
  if (next !== text) changes.push({ file, text, next });
}
if (collisions.length && !force) {
  usage(`"${name}" already appears in ${collisions.length} file(s) (${collisions.slice(0, 5).join(', ')}): after the rename it could not be told apart. Pick another name or pass --force.`);
}

const pathRenames = [];
for (const file of candidates.concat(binaries)) {
  const parts = file.split('/');
  const renamed = parts.map((seg) => renameSegment(seg, file)).join('/');
  if (renamed !== file) pathRenames.push({ from: file, to: renamed });
}

// --- Report ----------------------------------------------------------------------------------

/** One category per occurrence, from what surrounds it (first rule that fits wins). */
const CATEGORIES = [
  ['environment variables and other NAME_ constants', (before, after, m) => m === FROM_UPPER],
  ['npm packages', (before, after) => /^-(hub|agent|protocol|frontend)\b/.test(after) && !/[.\w]$/.test(before)],
  ['MCP tool and identifier names (name_*)', (before, after) => after.startsWith('_') && !/_$/.test(before)],
  ['HTTP headers (x-name-*)', (before) => /x-$/i.test(before)],
  ['CSS tokens (--name-*)', (before) => /--$/.test(before)],
  ['config directory and .name keys (~/.name, mcpServers.name)', (before) => /\.$/.test(before)],
  ['prose (Name)', (before, after, m) => m === fromDisplay],
  ['commands, file names and other lowercase uses', () => true],
];
function categorize(text) {
  const counts = {};
  const open = text.replace(PROTECT, ' ').replace(CLASH, ' ');
  for (const m of open.matchAll(NAME_RE)) {
    const before = open.slice(Math.max(0, m.index - 3), m.index);
    const after = open.slice(m.index + m[0].length, m.index + m[0].length + 12);
    const [label] = CATEGORIES.find(([, test]) => test(before, after, m[0]));
    counts[label] = (counts[label] ?? 0) + 1;
  }
  return counts;
}
const tally = Object.fromEntries(CATEGORIES.map(([label]) => [label, 0]));
let changedLines = 0;
for (const { file, text, next } of changes) {
  const before = text.split('\n');
  const after = next.split('\n');
  const lines = [];
  if (before.length === after.length) {
    for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) lines.push([i + 1, before[i], after[i]]);
  } else {
    lines.push([0, `(${before.length} lines)`, `(${after.length} lines: a name-clash passage was removed or JSON reformatted)`]);
  }
  changedLines += lines.length;
  for (const [label, count] of Object.entries(categorize(text))) tally[label] += count;
  if (summaryOnly) {
    console.log(`${file}: ${lines.length} line(s)`);
    continue;
  }
  console.log(`\n${file}`);
  for (const [n, a, b] of lines) {
    console.log(`  ${n}: - ${a.trim().slice(0, 220)}`);
    console.log(`  ${' '.repeat(String(n).length)}  + ${b.trim().slice(0, 220)}`);
  }
}

console.log(`\n=== ${write ? 'Renamed' : 'Dry run'}: ${from} -> ${name} (prose: ${fromDisplay} -> ${display}${scope ? `; packages under ${scope}` : ''}) ===`);
console.log(`${changes.length} file(s), ${changedLines} line(s) change; ${pathRenames.length} path(s) move.`);
for (const [label, count] of Object.entries(tally)) console.log(`  ${label}: ${count} occurrence(s)`);
console.log(`  environment prefix: ${keepEnv ? `kept as ${FROM_UPPER}_ (--keep-env)` : `${FROM_UPPER}_ -> ${UPPER}_`}`);
if (scope) console.log(`  packages: ${PACKAGES.map((p) => `${from}-${p} -> ${scoped(`${name}-${p}`)}`).join(', ')} (the private frontend workspace is not scoped)`);
for (const p of pathRenames) console.log(`  move ${p.from} -> ${p.to}`);
if (oddCase.length) console.log(`  left as is, unusual capitalisation: ${oddCase.join('; ')}`);
if (notUtf8.length) console.log(`  skipped, not valid UTF-8 (rewriting would corrupt them; check by hand): ${notUtf8.join(', ')}`);
if (links.length) console.log(`  skipped, symbolic links (never followed, rewritten or moved; check where they point): ${links.join(', ')}`);
if (outsideRoot.length) console.log(`  skipped, inside a linked folder that leads outside the repository: ${outsideRoot.join(', ')}`);
console.log('Not changed, on purpose:');
console.log('  logs/, reviews/, key_decisions/, docs/naming-*.md, STATUS.md (dated records; add a STATUS row about the rename yourself)');
console.log(`  other projects' names (${from}-cli, ${from}-ai, ${from}hq) and the live demo URL (${from}-hub-demo.pages.dev)`);
console.log('Follow-ups by hand:');
console.log(`  re-record the screenshots and demo media, which show the old name: ${binaries.filter((b) => b.startsWith('docs/')).join(', ')}`);
console.log(`  rename the GitHub repository to "${name}" (links now point at it; GitHub redirects the old URL), and the Pages project`);
console.log(`  check the new names are free: npm view ${scope ? scoped(`${name}-hub`) : `${name}-hub`} (and -agent, -protocol), the GitHub org, and a web search`);
console.log(`  existing local installs keep ~/.${from}/; copy it to ~/.${name}/ to keep their config and hub data`);
if (scope) {
  const bare = changes.reduce((n, c) => n + (c.next.match(new RegExp(`(?<![/@\\w])${esc(name)}-hub\\b`, 'g')) ?? []).length, 0);
  console.log(`  ${bare} mention(s) of \`${name}-hub\` stay unscoped: it is also the hub's command name; read them once`);
}

if (!write) {
  console.log('\nDry run: nothing was written. Add --write to apply.');
  process.exit(0);
}

// --- Write ---------------------------------------------------------------------------------

for (const { file, next } of changes) {
  if (file.endsWith('.json')) JSON.parse(next); // never write a broken manifest
  guard(path.join(root, file), 'write');
}
for (const p of pathRenames) {
  guard(path.join(root, p.from), 'move');
  guard(path.join(root, p.to), 'move to');
}
for (const { file, next } of changes) writeFileSync(path.join(root, file), next);
for (const p of pathRenames) {
  mkdirSync(path.dirname(path.join(root, p.to)), { recursive: true });
  renameSync(path.join(root, p.from), path.join(root, p.to));
}
// Remove directories the moves emptied (code/skills/baton/).
for (const p of pathRenames) {
  let dir = path.dirname(path.join(root, p.from));
  while (dir.startsWith(root) && dir !== root && existsSync(dir) && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true });
    dir = path.dirname(dir);
  }
}

// Workspace links in node_modules, so the renamed imports resolve without `npm install`.
const nm = path.join(root, 'node_modules');
if (existsSync(nm)) {
  const workspaces = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).workspaces ?? [];
  for (const ws of workspaces) {
    const pkgName = JSON.parse(readFileSync(path.join(root, ws, 'package.json'), 'utf8')).name;
    const link = path.join(nm, ...pkgName.split('/'));
    mkdirSync(path.dirname(link), { recursive: true });
    if (existsSync(link) || isLink(link)) rmSync(link, { recursive: true, force: true });
    symlinkSync(path.relative(path.dirname(link), path.join(root, ws)), link, 'junction');
  }
  // Old links that point at a workspace.
  for (const entry of readdirSync(nm)) {
    const abs = path.join(nm, entry);
    if (entry.toLowerCase().startsWith(from) && isLink(abs) && workspaces.includes(path.basename(readlinkSync(abs)))) rmSync(abs);
  }
  console.log('node_modules: workspace links point at the new package names (or run `npm install`).');
}
console.log(`\nDone. Next: npm run verify, then review \`git diff --stat\`.`);

function isLink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
