#!/usr/bin/env node
/**
 * Baton in a real DeepSeek Harness (`dsh web` with the community `dsh-mcp-apps` host plugin),
 * with no model, no API key and no account. Opt in: `npm run check:dsh` (never run by `npm test`).
 *
 * What it does, for each dsh version (default 0.2.3-alpha.4 and 0.3.0-rc.4):
 *
 *   1. Installs `@deepseek-ai/dsh@<version>` into its own npm prefix and `dsh-mcp-apps@0.3.1` into a
 *      throwaway HOME (dsh keeps its profiles under $HOME/.dsh), both under the cache folder
 *      ($DSH_CHECK_CACHE, default ~/.cache/baton-dsh-check). Done once; later runs reuse them.
 *      dsh 0.3.x refuses dsh-mcp-apps 0.3.1 (its peers want dsh ^0.2.1-rc.5) until
 *      `dsh plugin allow-version … --accept-risk`, which this script runs for that throwaway HOME.
 *   2. Registers this repository's stdio server with dsh-mcp-apps, through
 *      `infra/app-check-server.mjs`: a throwaway hub on a free port with the sample space, and the
 *      server (`code/dist/mcp.js`) with a temporary HOME and no config file, so your own ~/.baton
 *      is never read or written; all of it is removed when the server exits.
 *   3. Plays the model with a scripted stand-in: a local HTTP server speaking OpenAI Chat
 *      Completions, registered as a custom provider with a dummy key. It is not a model and calls no
 *      AI service: it calls the app's UI tools in turn (arguments from infra/app-check.calls.json),
 *      then answers with a fixed sentence, and records every request it gets.
 *   4. Runs `dsh web --no-open --port 0` and drives it with headless Chrome (playwright-core, channel
 *      "chrome", a fresh temporary profile): picks a scratch folder, sends a prompt, reads the tool
 *      cards and their view frames, then opens an artifact in the gallery in the view that makes the view call a
 *      server tool, and reads the host's `/api/mcp-apps/tools/call` replies.
 *
 * Scenarios, each a fresh `dsh web` with its own profile patch (`--only` picks some):
 *   allow    allowAppToolCalls: allow. Also sends a second message, to see whether the context the
 *            view reports after a change (ui/update-model-context) reaches the model.
 *   deny     the default (deny).
 *   approve  allowAppToolCalls: approve; the stand-in holds its final answer for a while, so the
 *            view's call is made once while the turn runs (and the "Allow once" prompt is clicked)
 *            and once after the turn is over.
 *
 * Needs Node >= 24.22 (dsh's own requirement), pnpm on PATH (dsh's plugin command runs it), Google
 * Chrome, playwright-core (a dev dependency of frontend/, or $PLAYWRIGHT_CORE, a path to the
 * package) and a build (`npm run build`). Waits
 * while the 1-minute load average is 60 or more, and runs itself and its children at the lowest
 * priority. Everything it starts is stopped before it exits.
 *
 * A long turn ends folded in dsh ("Completed in 40s", then "Called tools"): the script opens both
 * before it looks for the view, as a person would.
 *
 *   node infra/dsh-check.mjs [--versions 0.2.3-alpha.4,0.3.0-rc.4] [--only allow,deny,approve]
 *                            [--setup-only] [--json out.json] [--keep]
 *
 * Debugging: DSH_CHECK_DEBUG=<file> appends every request the stand-in gets; DSH_CHECK_SHOTS=<dir>
 * saves a screenshot when the view's control cannot be found; DSH_CHECK_MAX_LOAD (default 60).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- The app under test --------------------------------------------------------------------------
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = {
  name: 'baton',
  /** The stdio server, as dsh-mcp-apps spawns it: on a throwaway hub with the sample space (removed on exit). */
  server: { command: process.execPath, args: [path.join(repo, 'infra', 'app-check-server.mjs')], env: {} },
  build: path.join(repo, 'code', 'dist', 'mcp.js'),
  calls: path.join(repo, 'infra', 'app-check.calls.json'),
  /** The UI tools the stand-in calls, in order (arguments from the calls file). */
  tools: ['baton_gallery'],
  prompt: 'Show me the Baton gallery for this space.',
  /** A frame is this app's view when it has this element. */
  viewSelector: 'html.mcp [data-role="gallery"]',
  /** The view drew the space (not the skeleton): its header counts the seeded artifacts (the list
   * itself is hidden while an artifact is open). */
  rendered: (text) => /demo: auth refactor/.test(text) && /\b4 artifacts\b/.test(text),
  /** Where the view says what happened to a call (the open artifact's body and its feedback line). */
  messageSelector: '[data-role="detail-body"], [data-role="action-feedback"]',
  /** What the view says when the host refuses its call. */
  refusalText: /The chat app did not let this view call Baton/,
  /** The text the view reports to the host after a change (ui/update-model-context). */
  contextMatch: /The user is viewing Baton artifact/,
  /** Click a control that makes the view call a server tool; returns what was clicked. */
  async interact(frame) {
    // In the chat the open artifact takes the list's place: go back to the list first.
    // After a long turn the pointer could not reach the view's buttons in headless Chrome (Playwright
    // waits for "visible" and times out); press them the way a keyboard user would: the same
    // handler and the same host call.
    let pressed = false;
    const press = (locator) =>
      locator.click({ timeout: 3000 }).catch(async () => {
        pressed = true;
        await locator.evaluate((el) => el.click());
      });
    const back = frame.locator('[data-role="back"]').first();
    if ((await back.count()) > 0 && (await back.isVisible())) await press(back);
    const row = frame.locator('[data-role="artifact-row"]:not([aria-current="true"])').first();
    if ((await row.count()) === 0) throw new Error('no other artifact in the list');
    const name = await row.locator('[data-role="artifact-name"]').first().evaluate((e) => e.firstChild?.textContent ?? '').catch(() => '?');
    await press(row);
    return `the artifact "${name?.trim()}" (opens it through baton_fetch)${pressed ? ', pressed from the script: the pointer could not reach it' : ''}`;
  },
  /** After a successful read the open artifact's body is shown (not "Loading…", not an error). */
  changed: async (frame) => {
    const body = (await frame.locator('[data-role="detail-body"]').first().textContent().catch(() => '')) ?? '';
    return body.trim().length > 0 && !/Loading…|did not let this view|not permitted|idle|failed/i.test(body);
  },
};

// ---- Options ---------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const versions = (opt('--versions') ?? '0.2.3-alpha.4,0.3.0-rc.4').split(',').filter(Boolean);
const only = opt('--only')?.split(',');
const PLUGIN = 'dsh-mcp-apps@0.3.1';
const cache = path.resolve(process.env.DSH_CHECK_CACHE ?? path.join(os.homedir(), '.cache', `${APP.name}-dsh-check`));
const jsonOut = opt('--json');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 22)) {
  console.error(`FATAL  Node ${process.versions.node}: dsh needs Node >= 24.22. Run this script with it.`);
  process.exit(2);
}
if (!fs.existsSync(APP.build)) {
  console.error(`FATAL  ${path.relative(repo, APP.build)} is missing: run \`npm run build\` first.`);
  process.exit(2);
}
try {
  os.setPriority(19); // children (dsh, the server, Chrome) inherit it
} catch {
  // not allowed here; carry on
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const baseEnv = () => {
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}` };
  for (const key of Object.keys(env)) if (/^(DSH_|DEEPSEEK|OPENAI|ANTHROPIC)/i.test(key)) delete env[key];
  return env;
};
function sh(cmd, args, options = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

/** Waits while the machine is busy: browser runs only start under a 1-minute load of 60. */
async function waitForQuietMachine() {
  const limit = Number(process.env.DSH_CHECK_MAX_LOAD ?? 60);
  let told = false;
  for (let waited = 0; os.loadavg()[0] >= limit; waited += 30_000) {
    if (waited > 60 * 60_000) throw new Error(`load stayed at ${os.loadavg()[0].toFixed(0)} for an hour`);
    if (!told) console.log(`       waiting: 1-minute load ${os.loadavg()[0].toFixed(0)} >= ${limit}`);
    told = true;
    await sleep(30_000);
  }
}

// ---- Setup ---------------------------------------------------------------------------------------
/** dsh and dsh-mcp-apps for one version: { dsh, home, version }. Installs once. */
function setup(version) {
  const prefix = path.join(cache, `dsh-${version}`);
  const home = path.join(cache, `home-${APP.name}-${version}`);
  const bin = path.join(prefix, 'bin', process.platform === 'win32' ? 'dsh.cmd' : 'dsh');
  const env = { ...baseEnv(), HOME: home, USERPROFILE: home };
  fs.mkdirSync(home, { recursive: true });
  if (!fs.existsSync(bin)) {
    console.log(`setup  npm install @deepseek-ai/dsh@${version} (prefix ${prefix})`);
    sh('npm', ['install', '--global', '--prefix', prefix, '--cache', path.join(cache, 'npm-cache'), '--no-audit', '--no-fund', `@deepseek-ai/dsh@${version}`], { env, stdio: 'inherit' });
  }
  const exact = sh(bin, ['--version'], { env }).trim().replace(/^dsh\s*/i, '');
  const marker = path.join(home, `.dsh-check-${PLUGIN}`);
  if (!fs.existsSync(marker)) {
    if (!exact.startsWith('0.2.')) {
      console.log(`setup  dsh ${exact}: allow ${PLUGIN} (its peers ask for dsh ^0.2.1-rc.5)`);
      sh(bin, ['plugin', '--profile', 'web', 'allow-version', PLUGIN, '--dsh-version', exact, '--accept-risk'], { env, stdio: 'inherit' });
    }
    console.log(`setup  dsh ${exact}: plugin add ${PLUGIN} (HOME ${home})`);
    sh(bin, ['plugin', '--profile', 'web', 'add', PLUGIN], { env, stdio: 'inherit' });
    fs.writeFileSync(marker, `${new Date().toISOString()}\n`);
  }
  return { dsh: bin, home, version: exact };
}

function loadPlaywright() {
  const bases = [import.meta.url, path.join(process.cwd(), 'x.js')];
  if (process.env.PLAYWRIGHT_CORE) bases.unshift(path.join(path.resolve(process.env.PLAYWRIGHT_CORE), '..', 'x.js'));
  for (const base of bases) {
    try {
      return createRequire(base)('playwright-core');
    } catch {
      // next
    }
  }
  console.error('FATAL  playwright-core not found: npm i --no-save playwright-core, or set PLAYWRIGHT_CORE to its folder.');
  process.exit(2);
}

// ---- The stand-in model --------------------------------------------------------------------------
const textOf = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((c) => c?.text ?? '').join(' ') : JSON.stringify(m.content ?? ''));
/** Indexes of the person's own messages (dsh adds its context as user messages in <system-reminder>). */
const typed = (messages) => messages.flatMap((m, i) => (m.role === 'user' && !textOf(m).trimStart().startsWith('<system-reminder>') ? [i] : []));

/**
 * Answers the first user message by calling APP.tools in turn, then with a fixed sentence; any later
 * user message gets the fixed sentence at once. `finalDelayMs` holds the first turn's final answer
 * (the turn stays "running" meanwhile). Requests without tools (the session title) get plain text.
 */
function startModel(calls, finalDelayMs) {
  const requests = [];
  const state = { firstTurnAnsweredAt: undefined };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        // not JSON
      }
      const messages = parsed.messages ?? [];
      const users = typed(messages).length;
      const lastUser = typed(messages).at(-1) ?? -1;
      const done = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
      const step = parsed.tools?.length && users === 1 && done < APP.tools.length ? APP.tools[done] : undefined;
      if (parsed.tools?.length) requests.push({ at: Date.now(), body: parsed, bytes: body.length });
      if (process.env.DSH_CHECK_DEBUG) fs.appendFileSync(process.env.DSH_CHECK_DEBUG, `${body}\n`);
      const delay = !step && parsed.tools?.length && users === 1 ? finalDelayMs : 0;
      setTimeout(() => {
        const base = { id: 'stand-in', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'stand-in-1' };
        const name = `mcp__${APP.name}__${step}`;
        const delta = step
          ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call_${done}`, type: 'function', function: { name, arguments: JSON.stringify(calls[step] ?? {}) } }] }
          : { role: 'assistant', content: parsed.tools?.length ? 'Stand-in reply: done.' : 'dsh check' };
        if (!step && parsed.tools?.length && users === 1) state.firstTurnAnsweredAt ??= Date.now();
        const chunks = [
          { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: step ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
        ];
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
        res.end('data: [DONE]\n\n');
      }, delay);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, requests, state, port: server.address().port })));
}

// ---- One dsh web session -------------------------------------------------------------------------
const q = (s) => JSON.stringify(s);

function serverPatch(policy) {
  const env = Object.entries(APP.server.env);
  return [
    '- id: mcp-apps',
    '  config:',
    '    servers:',
    `      ${APP.name}:`,
    '        transport: stdio',
    `        command: ${q(APP.server.command)}`,
    `        args: [${APP.server.args.map(q).join(', ')}]`,
    `        cwd: ${q(repo)}`,
    ...(env.length ? ['        env:', ...env.map(([k, v]) => `          ${k}: ${q(v)}`)] : []),
    ...(policy ? [`        allowAppToolCalls: ${policy}`] : []),
    '',
  ].join('\n');
}

async function run(install, scenario, scratch, calls, chromium) {
  const project = path.join(scratch, 'project');
  const profilePatch = path.join(install.home, '.dsh', 'profiles', 'web', 'cordis.patch.yml');
  const saved = fs.existsSync(profilePatch) ? fs.readFileSync(profilePatch, 'utf8') : undefined;
  fs.writeFileSync(profilePatch, serverPatch(scenario.policy));
  const model = await startModel(calls, scenario.finalDelayMs ?? 0);
  const providerPatch = path.join(scratch, `provider-${scenario.name}.yml`);
  fs.writeFileSync(
    providerPatch,
    `- id: llm-pi-ai\n  config:\n    providers:\n      standin:\n        apiKeyEnv: DSH_CHECK_STANDIN_KEY\n        api: openai-completions\n        baseURL: http://127.0.0.1:${model.port}/v1\n        models:\n          - id: stand-in-1\n- id: agent-default-model\n  config:\n    provider: standin\n    model: stand-in-1\n`,
  );
  const child = spawn(install.dsh, ['--profile', 'web', '--patch', providerPatch, '--no-open', '--port', '0'], {
    cwd: project,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    // SSH_CONNECTION: dsh's folder picker then uses its in-app dialog, never a system window.
    env: { ...baseEnv(), HOME: install.home, USERPROFILE: install.home, DSH_CHECK_STANDIN_KEY: 'not-a-key', SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2' },
  });
  let log = '';
  child.stdout.on('data', (c) => (log += c));
  child.stderr.on('data', (c) => (log += c));
  const browserDir = fs.mkdtempSync(path.join(scratch, 'chrome-'));
  let browser;
  const out = { scenario: scenario.name, calls: [], prompts: 0, interactions: [] };
  try {
    const started = Date.now();
    while (!/token=/.test(log) && Date.now() - started < 90_000) await sleep(500);
    const url = /(http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(log)?.[1];
    if (!url) throw new Error(`dsh web did not print its link: ${log.slice(-400)}`);
    browser = await chromium.launchPersistentContext(browserDir, { channel: 'chrome', headless: true, viewport: { width: 1400, height: 1100 } });
    const page = browser.pages()[0] ?? (await browser.newPage());
    page.on('requestfinished', async (req) => {
      if (!req.url().endsWith('/api/mcp-apps/tools/call')) return;
      let tool;
      try {
        const sent = JSON.parse(req.postData() ?? '{}');
        tool = sent.payload?.name ?? sent.name;
        if (!tool && process.env.DSH_CHECK_DEBUG) fs.appendFileSync(process.env.DSH_CHECK_DEBUG, `CALL ${req.postData()}\n`);
      } catch {
        // unreadable
      }
      try {
        const result = JSON.parse(await (await req.response()).text()).result;
        out.calls.push({ at: Date.now(), tool, ok: Boolean(result?.ok && !result.value?.isError), error: result?.error?.message ?? (result?.value?.isError ? 'tool error' : undefined) });
      } catch {
        out.calls.push({ at: Date.now(), tool, ok: false, error: 'unreadable reply' });
      }
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await sleep(4000);
    const click = async (locator, ms = 3000) => {
      if ((await locator.count()) === 0) return false;
      await locator.first().click({ timeout: ms }).catch(() => {});
      return true;
    };
    await click(page.getByRole('button', { name: 'Continue' }));
    if (await click(page.getByRole('button', { name: 'Choose workspace' }))) {
      await sleep(1000);
      await click(page.locator("button[aria-label='Edit path']"));
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await page.keyboard.type(project);
      await page.keyboard.press('Enter');
      await sleep(1500);
      await click(page.getByText('Open', { exact: true }));
      await sleep(2000);
    }
    const send = async (text) => {
      await page.locator('div[role=textbox]').first().click({ timeout: 30_000 });
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };
    const approveLoop = async () => {
      if (scenario.policy !== 'approve') return;
      const allow = page.getByRole('button', { name: 'Allow once' });
      if ((await allow.count()) > 0 && (await click(allow))) out.prompts += 1;
    };
    const readViews = async () => {
      const views = [];
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        try {
          const text = await frame.evaluate((sel) => (document.querySelector(sel) ? (document.body?.innerText ?? '').replace(/\s+/g, ' ') : null), APP.viewSelector);
          if (text !== null) views.push({ frame, text });
        } catch {
          // a frame that went away
        }
      }
      return views;
    };
    const firstTurnOver = () => model.requests.some((r) => r.body.messages.filter((m) => m.role === 'tool').length >= APP.tools.length);

    await send(APP.prompt);
    let views = [];
    const until = Date.now() + 60_000;
    while (Date.now() < until) {
      await sleep(2000);
      await approveLoop();
      views = await readViews();
      if (firstTurnOver() && views.length >= APP.tools.length && views.every((v) => APP.rendered(v.text))) break;
    }
    await sleep(1500);
    views = await readViews();
    out.views = views.map((v) => ({ rendered: APP.rendered(v.text), text: v.text.slice(0, 160) }));
    out.interactive = /Interactive App/.test(await page.evaluate(() => document.body.innerText));

    /** Clicks the view's control once and waits for the host's reply to the view's tool call. */
    const interact = async (when) => {
      // A tool card may still be mounting its frame (dsh re-renders the chat when a turn ends):
      // look for a drawn view with the control for up to 20 s.
      let target;
      let clicked;
      let found = [];
      let lastError;
      let unfolded = false;
      let before = out.calls.length;
      for (const limit = Date.now() + 20_000; !clicked && Date.now() < limit; ) {
        found = await readViews();
        for (const v of found.filter((x) => APP.rendered(x.text))) {
          // Counted before the click: a refusal can come back before the click returns.
          before = out.calls.length;
          try {
            clicked = await APP.interact(v.frame);
          } catch (error) {
            clicked = undefined;
            lastError = String(error.message ?? error).split('\n').slice(0, 6).join(' | ').slice(0, 400);
          }
          if (clicked) {
            target = v;
            break;
          }
        }
        if (!clicked && !unfolded) {
          // A long turn ends folded: "Completed in 40s", and inside it "Called tools". Open each
          // once if it is closed, as a person would, to reach the cards (a second click closes it).
          unfolded = true;
          const visible = async (re) => (await page.getByText(re).count()) > 0 && (await page.getByText(re).first().isVisible().catch(() => false));
          if ((await visible(/^Completed in /)) && !(await visible(/^Called tools/))) {
            await page.getByText(/^Completed in /).last().click({ timeout: 3000 }).catch(() => {});
            out.unfolded = true;
            await sleep(800);
          }
          if ((await visible(/^Called tools/)) && !(await visible(/^Context injection/))) {
            await page.getByText(/^Called tools/).last().click({ timeout: 3000 }).catch(() => {});
            out.unfolded = true;
            await sleep(800);
          }
        }
        if (!clicked) await sleep(1500);
      }
      if (!clicked && process.env.DSH_CHECK_SHOTS) {
        await page.screenshot({ path: path.join(process.env.DSH_CHECK_SHOTS, `${scenario.name}-${when.replace(/\W+/g, '-')}.png`), fullPage: true }).catch(() => {});
        if (found[0]) fs.writeFileSync(path.join(process.env.DSH_CHECK_SHOTS, `${scenario.name}-view.html`), await found[0].frame.content().catch(() => ''));
        fs.writeFileSync(path.join(process.env.DSH_CHECK_SHOTS, `${scenario.name}-frames.json`), JSON.stringify(await Promise.all(page.frames().map(async (f) => ({ url: f.url().slice(0, 80), box: await (await f.frameElement().catch(() => null))?.boundingBox().catch(() => null) })))));
      }
      if (!clicked) return out.interactions.push({ when, clicked: undefined, views: found.map((v) => v.text.slice(0, 100)), frames: page.frames().length - 1, error: lastError });
      const limit = Date.now() + 30_000;
      while (out.calls.length === before && Date.now() < limit) {
        await sleep(1000);
        await approveLoop();
      }
      await sleep(2500);
      const call = out.calls.slice(before)[0];
      const after = (await readViews()).find((v) => v.frame === target.frame);
      const changed = after ? await APP.changed(target.frame, clicked).catch(() => false) : false;
      const shown = after ? await target.frame.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent?.trim()).filter(Boolean).join(' / '), APP.messageSelector).catch(() => '') : '';
      out.interactions.push({ when, clicked, call, changed, viewSays: shown?.slice(0, 200) });
    };
    if (scenario.policy === 'approve') await interact(model.state.firstTurnAnsweredAt ? 'after the turn (the stand-in answered too early)' : 'during the turn');
    // Wait for the first turn's final answer, then use the view as a person would afterwards.
    const end = Date.now() + (scenario.finalDelayMs ?? 0) + 30_000;
    while (!model.state.firstTurnAnsweredAt && Date.now() < end) await sleep(1000);
    while (!/Stand-in reply: done\./.test(await page.evaluate(() => document.body.innerText)) && Date.now() < end) await sleep(1000);
    await sleep(3000);
    await interact('after the turn');
    if (scenario.secondTurn) {
      const before = model.requests.length;
      await send('What did I change in the view?');
      const limit = Date.now() + 30_000;
      while (model.requests.length === before && Date.now() < limit) await sleep(1000);
      const second = model.requests.at(-1)?.body;
      out.secondTurn = second
        ? {
            context: [second.system, ...second.messages]
              .filter(Boolean)
              .map((m) => (typeof m === 'string' ? m : textOf(m)))
              .filter((t) => APP.contextMatch.test(t))
              .map((t) => t.slice(Math.max(0, t.search(APP.contextMatch) - 40), t.search(APP.contextMatch) + 200)),
          }
        : undefined;
    }
    out.model = modelSide(model.requests);
    return out;
  } finally {
    await browser?.close().catch(() => {});
    stop(child);
    await sleep(1500);
    stop(child, 'SIGKILL');
    model.server.close();
    if (saved === undefined) fs.rmSync(profilePatch, { force: true });
    else fs.writeFileSync(profilePatch, saved);
  }
}

function stop(child, signal = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

/** What the model was sent: the app tools it was offered and the tool results it read (first turn). */
function modelSide(requests) {
  const first = requests[0]?.body;
  const prefix = `mcp__${APP.name}__`;
  const offered = (first?.tools ?? []).map((t) => t.function?.name).filter((n) => n?.startsWith(prefix)).map((n) => n.slice(prefix.length));
  const firstTurn = requests.filter((r) => typed(r.body.messages).length === 1).at(-1)?.body;
  const results = (firstTurn?.messages ?? [])
    .filter((m) => m.role === 'tool')
    .map(textOf);
  return { offered, results: results.map((t) => ({ bytes: Buffer.byteLength(t), text: t.slice(0, 300) })), firstRequestBytes: requests[0]?.bytes };
}

// ---- Main ----------------------------------------------------------------------------------------
let checks = 0;
let failures = 0;
function check(label, ok, detail) {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}
function note(label, detail) {
  console.log(`NOTE  ${label}${detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

const calls = JSON.parse(fs.readFileSync(APP.calls, 'utf8'));
const installs = versions.map(setup);
if (argv.includes('--setup-only')) process.exit(0);
const { chromium } = loadPlaywright();
const scenarios = [
  { name: 'allow', policy: 'allow', secondTurn: true },
  { name: 'deny' },
  { name: 'approve', policy: 'approve', finalDelayMs: 40_000 },
].filter((s) => !only || only.includes(s.name));

const report = [];
for (const install of installs) {
  console.log(`\n=== dsh ${install.version} + ${PLUGIN}, ${APP.name}`);
  for (const scenario of scenarios) {
    console.log(`--- ${scenario.name}`);
    await waitForQuietMachine();
    const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `${APP.name}-dsh-`)));
    const project = path.join(scratch, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'README.md'), '# dsh check\n\nAn empty folder for the chat.\n');
    sh('git', ['init', '-q'], { cwd: project });
    let r;
    try {
      r = await run(install, scenario, scratch, calls, chromium);
    } catch (error) {
      check(`${scenario.name}: the session ran`, false, String(error.message ?? error).slice(0, 300));
      continue;
    } finally {
      if (argv.includes('--keep')) console.log(`       scratch kept at ${scratch}`);
      else fs.rmSync(scratch, { recursive: true, force: true });
    }
    report.push({ dsh: install.version, ...r });
    const m = r.model;
    check(`${scenario.name}: the model was offered ${APP.tools.join(' and ')} and every call ran`, APP.tools.every((t) => m.offered.includes(t)) && m.results.length === APP.tools.length, { offered: m.offered, results: m.results.length });
    note(`${scenario.name}: what the model read (tool results)`, m.results.map((x) => `${x.bytes} B: ${x.text.slice(0, 90)}`));
    check(`${scenario.name}: every tool card shows the view with the result drawn`, r.views.length >= APP.tools.length && r.views.every((v) => v.rendered), r.views.map((v) => v.text.slice(0, 90)));
    for (const i of r.interactions) {
      const what = `${scenario.name}, ${i.when}: clicked ${i.clicked ?? '(nothing to click)'}`;
      const expectOk = scenario.policy === 'allow' || (scenario.policy === 'approve' && i.when === 'during the turn');
      if (expectOk) check(`${what} → the view's call ran and the view changed`, Boolean(i.call?.ok && i.changed), { call: i.call, changed: i.changed });
      else check(`${what} → the host refused the view's call${APP.refusalText ? ' and the view says so' : ''}`, Boolean(i.call && !i.call.ok) && (!APP.refusalText || APP.refusalText.test(i.viewSays ?? '')), { call: i.call, changed: i.changed, viewSays: i.viewSays, views: i.views, frames: i.frames, error: i.error });
    }
    if (scenario.policy === 'approve') check('approve: the user was asked ("Allow once") before the view\'s call ran', r.prompts >= 1, { prompts: r.prompts });
    if (r.secondTurn) note('allow: view context (ui/update-model-context) seen by the model in the next turn', r.secondTurn.context.length ? r.secondTurn.context : 'none');
  }
}
if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${checks - failures}/${checks} checks passed.`);
process.exit(failures === 0 ? 0 : 1);
