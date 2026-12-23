#!/usr/bin/env node
// Git-install check: the README's no-clone way to try Baton, from this checkout's commit.
//
//   npx -y git+file://<this checkout>#<HEAD> handoff --from-session --yes -m <message>
//   npx -y git+file://<this checkout>#<HEAD> resume
//   npx -y -p git+file://<this checkout>#<short HEAD> baton-mcp
//
// is what `npx -y github:baytechgenai-max/baton#main ...` does, with the repository read from disk
// instead of GitHub: npm clones it, runs `npm install` in the clone (the root `prepare` builds,
// infra/git-install-prepare.mjs), packs it by the root `files` and installs that with the root
// `dependencies`. Empty npm cache; a sandbox for Baton's config, Claude Code's and Codex's folders
// and git's config, as in `npm run try`; one synthetic Claude Code session, no real agent.
//
// Checks: the first handoff (the whole install happens here) hands the session off with no hub;
// `resume` picks it up in place, byte for byte; the install holds the builds alone (no sources,
// tests, maps or declarations); `baton-mcp`, installed again from another empty cache by the
// short hash (what npm 10 can fetch from GitHub) as an agent's first start would, answers over
// stdio with nothing but JSON-RPC on stdout (the build's output stays off it), serves the built
// gallery and lists that handoff with no hub; and `npm run try`'s whole walk passes with the
// installed `baton` (its last steps start a hub with `baton up --local`, which finds the hub's
// build beside the CLI). Prints the times and sizes. Only the commit is installed, so commit
// first when running it by hand. Linux, macOS and Windows (npx is npx.cmd there, started through
// cmd.exe and stopped with its process tree: infra/commands.mjs). The scratch folder is removed
// unless `KEEP=1`.
//
//   npm run check:git-install
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { command, stop, windows } from './commands.mjs';
import { writeClaudeSession } from './synthetic-sessions.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'baton-git-install-')));
const sha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const spec = `git+${pathToFileURL(root).href}#${sha}`;

let failures = 0;
function check(ok, label, detail) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : ` — ${detail}`}`);
  return ok;
}
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const env = {
  ...process.env,
  npm_config_cache: path.join(scratch, 'npm-cache'),
  npm_config_update_notifier: 'false',
  npm_config_fund: 'false',
  npm_config_audit: 'false',
  BATON_CONFIG: path.join(scratch, 'baton', 'config.json'),
  CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'),
  CODEX_HOME: path.join(scratch, 'codex'),
  BATON_CURSOR_DIR: path.join(scratch, 'cursor'),
  GEMINI_CLI_HOME: path.join(scratch, 'gemini'),
  XDG_DATA_HOME: path.join(scratch, 'data'),
  COPILOT_HOME: path.join(scratch, 'copilot'),
  BATON_CLINE_DIR: path.join(scratch, 'cline'),
  BATON_AIDER_HOME: path.join(scratch, 'aider-home'),
  BATON_ROO_DIR: path.join(scratch, 'roo'),
  BATON_KILO_DIR: path.join(scratch, 'kilo'),
  BATON_ZED_DIR: path.join(scratch, 'zed'),
  BATON_VSCODE_DIR: path.join(scratch, 'vscode'),
  BATON_GOOSE_DIR: path.join(scratch, 'goose'),
  CONTINUE_GLOBAL_DIR: path.join(scratch, 'continue'),
  BATON_QWEN_DIR: path.join(scratch, 'qwen'),
  BATON_CRUSH_DIR: path.join(scratch, 'crush'),
  BATON_AMAZONQ_DIR: path.join(scratch, 'amazonq'),
  BATON_KIMI_DIR: path.join(scratch, 'kimi'),
  BATON_CODEWHALE_DIR: path.join(scratch, 'codewhale'),
  BATON_FREEHAND_DIR: path.join(scratch, 'freehand'),
  BATON_FORGE_DIR: path.join(scratch, 'forge'),
  BATON_OPENHANDS_DIR: path.join(scratch, 'openhands'),
  BATON_VIBE_DIR: path.join(scratch, 'vibe'),
  INTERPRETER_HOME: path.join(scratch, 'openinterpreter'),
  BATON_CODEBUFF_DIR: path.join(scratch, 'codebuff'),
  BATON_DEEPCODE_DIR: path.join(scratch, 'deepcode'),
  BATON_MIMOCODE_DIR: path.join(scratch, 'mimocode'),
  // oh-my-pi's agent folder (~/.omp/agent, $PI_CONFIG_DIR / $PI_CODING_AGENT_DIR / a profile): the scratch one, via our own override.
  BATON_OMP_DIR: path.join(scratch, 'omp'),
  BATON_PI_DIR: path.join(scratch, 'pi'),
  BATON_JANUS_DIR: path.join(scratch, 'janus'),
  BATON_REASONIX_DIR: path.join(scratch, 'reasonix'),
  BATON_QODER_DIR: path.join(scratch, 'qoder'),
  BATON_QODERCN_DIR: path.join(scratch, 'qodercn'),
  BATON_DROID_DIR: path.join(scratch, 'droid'),
  BATON_DEVIN_DIR: path.join(scratch, 'devin'),
  BATON_DEVIN_CONFIG_DIR: path.join(scratch, 'devin-config'),
  // jcode's home (~/.jcode, $JCODE_HOME): the scratch one, via our own override.
  BATON_JCODE_DIR: path.join(scratch, 'jcode'),
  GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'You',
  GIT_AUTHOR_EMAIL: 'you@example.invalid',
  GIT_COMMITTER_NAME: 'You',
  GIT_COMMITTER_EMAIL: 'you@example.invalid',
};
// As in `npm run try`: nothing from your own hub or the agent this runs in; and no npm lifecycle state.
for (const name of ['BATON_HUB', 'BATON_TOKEN', 'BATON_PIN', 'BATON_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'GEMINI_CLI', 'OPENCODE', 'OPENCODE_DB', 'COPILOT_CLI', 'XDG_STATE_HOME', 'CLINE_DIR', 'AIDER_CHAT_HISTORY_FILE', 'ROO_ACTIVE', 'KILO', 'KILO_DB', 'GOOSE_PATH_ROOT', 'QWEN_HOME', 'QWEN_RUNTIME_DIR', 'QWEN_CODE', 'CRUSH_DATA_DIR', 'CRUSH_GLOBAL_DATA', 'CRUSH_GLOBAL_CONFIG', 'CRUSH', 'AGENT', 'AI_AGENT', 'KIMI_SHARE_DIR', 'INTERPRETER_HOME', 'BATON_OI_DIR', 'CODEWHALE_HOME', 'CODEWHALE_MCP_CONFIG', 'DEEPSEEK_MCP_CONFIG', 'CODEWHALE_AGENT_PROJECT', 'CODEWHALE_AGENT_THREAD_ID', 'CODEWHALE_AGENT_POSTURE', 'CODEWHALE_AGENT_TURN_ID', 'CODEWHALE_AGENT_TOOL_CALL_ID', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'OPENHANDS_CONVERSATIONS_DIR', 'OPENHANDS_PERSISTENCE_DIR', 'OH_CONVERSATIONS_PATH', 'OH_CANVAS_SAFE_STATE_DIR', 'VIBE_HOME', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'FREEBUFF_CONFIG_DIR', 'NEXT_PUBLIC_CB_ENVIRONMENT', 'MIMOCODE_HOME', 'MIMOCODE_DB', 'MIMOCODE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'OMP_PROFILE', 'PI_PROFILE', 'PI_CODING_AGENT', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'JCODE_HOME', 'JCODE_SESSION_ID', '_PACOTE_NO_PREPARE_', 'BATON_PREPARE']) delete env[name];
writeFileSync(env.GIT_CONFIG_GLOBAL, '');

function run(file, args, cwd, timeout = 10 * 60_000) {
  return new Promise((resolve) => {
    const started = Date.now();
    execFile(...command(file, args, { cwd, env, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 }), (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr, ms: Date.now() - started });
    });
  });
}
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim();
const npmVersion = execFileSync(...command('npx', ['--version'], { encoding: 'utf8', env })).trim();
console.log(`Node ${process.version}, npm ${npmVersion}; installing ${spec}${dirty ? '\n(uncommitted changes in this checkout are not part of the install)' : ''}`);

try {
  // The project Claude Code worked in, as in `npm run try`: pushed once, then edited, and its session.
  const origin = path.join(scratch, 'origin.git');
  const project = path.join(scratch, 'greeter');
  git(scratch, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(scratch, 'clone', '--quiet', origin, project);
  writeFileSync(path.join(project, 'greet.js'), "export const greeting = () => 'hello';\n");
  git(project, 'add', '-A');
  git(project, 'commit', '--quiet', '-m', 'greeter');
  git(project, 'push', '--quiet', 'origin', 'HEAD:main');
  writeFileSync(path.join(project, 'greet.js'), "export const greeting = () => process.env.GREETING ?? 'hello';\n");
  writeFileSync(path.join(project, 'NOTES.md'), 'GREETING overrides the default greeting.\n');
  await writeClaudeSession(env.CLAUDE_CONFIG_DIR, project);

  // 1. The first command: clone, install, build, pack, install, run.
  const handoff = await run('npx', ['-y', spec, 'handoff', '--from-session', '--yes', '-m', 'GREETING should override the default greeting.'], project);
  const cacheBytes = existsSync(env.npm_config_cache) ? walk(env.npm_config_cache).reduce((n, f) => n + statSync(f).size, 0) : 0;
  if (!check(handoff.code === 0 && /Handed off, in this repository \(no hub\): handoff\/main v1 .*\| to: codex/.test(handoff.stdout), 'npx <repo> handoff --from-session: the first command installs and hands the session off, no hub', `${seconds(handoff.ms)} from an empty npm cache, which then holds ${mb(cacheBytes)} (the clone's build tools included)`)) {
    console.log(handoff.stdout, handoff.stderr);
  }

  // 2. Codex, in the same folder, from the same (now cached) install.
  const resume = await run('npx', ['-y', spec, 'resume'], project);
  if (!check(resume.code === 0 && /in place[\s\S]*byte for byte[\s\S]*# AGENTS\.md: handoff from a Claude Code session/.test(resume.stdout), 'npx <repo> resume: picked up in place, byte for byte, an AGENTS.md brief', `${seconds(resume.ms)}, cached`)) {
    console.log(resume.stdout, resume.stderr);
  }

  // 3. What got installed: the root package with the builds only, and its third-party dependencies.
  const installs = path.join(env.npm_config_cache, '_npx');
  const modules = existsSync(installs) ? readdirSync(installs).map((d) => path.join(installs, d, 'node_modules')).find((d) => existsSync(path.join(d, 'baton', 'package.json'))) : undefined;
  const pkgDir = modules ? path.join(modules, 'baton') : undefined;
  const own = pkgDir ? walk(pkgDir).map((f) => path.relative(pkgDir, f).split(path.sep).join('/')).sort() : [];
  const ownBytes = pkgDir ? walk(pkgDir).reduce((n, f) => n + statSync(f).size, 0) : 0;
  const allBytes = modules ? walk(modules).reduce((n, f) => n + statSync(f).size, 0) : 0;
  const packages = modules ? readdirSync(modules).filter((d) => !d.startsWith('.')).flatMap((d) => (d.startsWith('@') ? readdirSync(path.join(modules, d)).map((s) => `${d}/${s}`) : [d])) : [];
  const allowed = /^(package\.json|README\.md|LICENSE|code\/dist\/[\w.-]+\.js|code\/dist\/ui\/mcp-app\.html|code\/skills\/baton\/[\w./-]+|backend\/dist\/[\w.-]+\.js|backend\/dist\/ui\/index\.html)$/;
  const stray = own.filter((n) => !allowed.test(n));
  check(own.length > 0 && stray.length === 0 && ['code/dist/cli.js', 'code/dist/mcp.js', 'code/dist/ui/mcp-app.html', 'backend/dist/index.js', 'backend/dist/ui/index.html'].every((f) => own.includes(f)), 'installed: the CLI, the MCP server, the hub and their two UIs, no sources, tests or maps', `baton ${own.length} files ${mb(ownBytes)}; with ${packages.length - 1} dependencies ${mb(allBytes)}`);
  if (stray.length > 0) console.log(stray.join('\n'));

  // 4. baton-mcp, as an agent's first start: another empty cache, the short hash, over stdio in the project.
  const mcp = await mcpSession(project, `git+${pathToFileURL(root).href}#${sha.slice(0, 7)}`, path.join(scratch, 'npm-cache-mcp'));
  check(mcp.tools.includes('baton_resume') && mcp.tools.includes('baton_gallery') && mcp.noise === '', 'npx -p <repo>#<short hash> baton-mcp, first start: initialize and tools/list over stdio, nothing else on stdout', `${mcp.server}, ${mcp.tools.length} tools, ${seconds(mcp.ms)} to the tool list from an empty npm cache${mcp.noise ? `; stdout also had: ${mcp.noise.slice(0, 200)}` : ''}`);
  check(mcp.uiBytes > 20_000 && !mcp.uiFallback, 'baton-mcp serves the built gallery (the MCP App), not the placeholder', `${Math.round(mcp.uiBytes / 1024)} KB`);
  check(/handoff\/main/.test(mcp.listed), 'baton_list in the project, no hub: lists the handoff from step 1');

  // 5. `npm run try`'s whole walk with the installed `baton`, hub steps included.
  const tried = await run(process.execPath, [path.join(root, 'infra', 'try-handoff.mjs'), '--cli', path.join(pkgDir ?? '', 'code', 'dist', 'cli.js')], scratch, 5 * 60_000);
  const done = /Done in ([\d.]+ s)/.exec(tried.stdout);
  if (!check(tried.code === 0 && done, 'npm run try with the installed baton: no-hub handoffs both ways, then `baton up --local` and a teammate\'s clone', done?.[1])) {
    console.log(tried.stdout, tried.stderr);
  }
} catch (err) {
  check(false, 'git install check', err instanceof Error ? err.message : String(err));
} finally {
  if (process.env.KEEP === '1') console.log(`kept ${scratch}`);
  else rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
console.log(failures === 0 ? 'git install: all checks passed' : `git install: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);

/** `npx -y -p <from> baton-mcp` over stdio: initialize, tools/list, the gallery resource, baton_list. */
async function mcpSession(cwd, from, cache) {
  const started = Date.now();
  const child = spawn(...command('npx', ['-y', '-p', from, 'baton-mcp'], { cwd, env: { ...env, npm_config_cache: cache }, stdio: ['pipe', 'pipe', 'pipe'], detached: !windows }));
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const waiting = new Map();
  let buffer = '';
  let noise = '';
  child.stdout.on('data', (d) => {
    buffer += d;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        noise += `${line}\n`;
        continue;
      }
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
      const timer = setTimeout(() => reject(new Error(`baton-mcp did not answer ${method}: ${stderr.trim()}`)), 120_000);
      waiting.set(n, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'git-install-check', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await request('tools/list', {});
    const ms = Date.now() - started;
    const resources = await request('resources/list', {});
    const ui = resources.resources.find((r) => r.uri.startsWith('ui://baton/gallery.html'));
    const read = ui ? await request('resources/read', { uri: ui.uri }) : { contents: [] };
    const html = read.contents[0]?.text ?? '';
    const listed = await request('tools/call', { name: 'baton_list', arguments: {} });
    return {
      ms,
      noise,
      server: `${init.serverInfo?.name} ${init.serverInfo?.version}`,
      tools: list.tools.map((t) => t.name),
      uiBytes: html.length,
      uiFallback: html.includes('has not been built'),
      listed: (listed.content ?? []).map((c) => c.text ?? '').join('\n'),
    };
  } finally {
    child.stdin.end();
    await stop(child, { group: !windows });
  }
}
