# Host runs

Dated, factual runs of Baton in MCP Apps hosts. So far these are **open-source hosts driven by a
robot** (a script with headless Chrome): they show that an independent host lists the tools, renders
the view, and passes the view's clicks back to the server. They say nothing yet about Claude, ChatGPT
or VS Code, where Baton has not been run.

## 2026-12-21: DeepSeek Harness (dsh)

- **App:** branch `r13/dsh` from `main` at `15075a8`, `npm run build`, Baton's stdio server through
  `infra/app-check-server.mjs` (a throwaway hub on a free port with the sample space from
  `data/seed.mjs`, the server as bob's Codex, a temporary `HOME`; all removed on exit).
- **Host:** DeepSeek Harness `@deepseek-ai/dsh` (`dsh web`) with the community host plugin
  `dsh-mcp-apps` 0.3.1. Core dsh has no MCP Apps view of its own; this plugin draws the view in
  the tool card.
- **Machine:** macOS, Node 24.22.0, pnpm 11.19.0, Chrome headless with a throwaway profile
  (playwright-core 1.65.2). No account, API key or model: a scripted stand-in on 127.0.0.1 plays
  the model (calls `baton_gallery`, then answers one fixed sentence).
- **How:** `npm run check:dsh` ([`infra/dsh-check.mjs`](../infra/dsh-check.mjs)) installs both dsh
  versions and the plugin into its own cache folder with a throwaway `HOME`, runs `dsh web` once per
  `allowAppToolCalls` mode, and opens an artifact in the gallery (the view calls `baton_fetch` and
  `baton_history`). 22 of 22 checks on each version.

| `allowAppToolCalls` | dsh 0.2.3-alpha.4 | dsh 0.3.0-rc.4 |
|---|---|---|
| install | `dsh plugin add dsh-mcp-apps@0.3.1` | refused (the plugin asks for dsh `^0.2.1-rc.5`) until `dsh plugin allow-version dsh-mcp-apps@0.3.1 --dsh-version 0.3.0-rc.4 --accept-risk` |
| `allow` | the gallery draws in the tool card (space, 4 artifacts, the open handoff); opening `results/bench.json` shows its content | same |
| `deny` (the default) | the gallery draws; opening an artifact is refused. Before this branch the view showed only `Tool "baton_fetch" is not permitted for this session`; now "The chat app did not let this view call Baton (…). Ask in the chat instead (the agent can run baton_fetch itself), or allow this app's tool calls…" | same |
| `approve` | the gallery draws; opening an artifact while the model's turn runs asks "Allow once" (twice: `baton_fetch`, `baton_history`) and shows it; after the turn ends it is refused (`Cannot request approval while agent "…" is idle`), with the same new message | same |
| what the model reads | the `baton_gallery` text only, 991 bytes, the same in every mode; all 11 tools offered (none is view-only) | same |

Notes:

- dsh-mcp-apps 0.3.1 offers the view `serverTools`, `serverResources` and `message` only (read in
  its client bundle). No `ui/update-model-context`: the `allow` run's second message carried no
  "The user is viewing…" line. No `openLinks`: links inside an artifact cannot open from the view
  there (from the code; not clicked in this run).
- A long turn ends folded ("Completed in 40s", then "Called tools"); the gallery is inside. In the
  `approve` run, after the turn, Chrome's pointer could not reach the list in the tool card, so the
  script pressed the artifact from the page (the same handler and the same host call).
- So in dsh, set `allowAppToolCalls: allow` for Baton to open artifacts in the gallery. The view's
  calls go only to Baton's own tools with the space token the server already holds (reads, plus an
  acknowledgement or share link when you press those buttons); with the default
  `deny` the list still draws, and the agent can fetch an artifact when asked.
- Not covered: a real model, dsh's `tui` and desktop profiles, Windows and Linux, the view's "Ask
  the agent to use this" button (`ui/message`, behind dsh-mcp-apps's `allowAppMessages`, default
  `approve`).

```yaml
# $HOME/.dsh/profiles/web/cordis.patch.yml, after `dsh plugin --profile web add dsh-mcp-apps@0.3.1`
- id: mcp-apps
  config:
    servers:
      baton:
        transport: stdio
        command: node
        args: ["/path/to/baton/code/dist/mcp.js"]
        allowAppToolCalls: allow
```

## 2026-12-20

- **App:** `main` at `e6e1490`, built from a copy of the checkout (`npm run build`), MCP server over Streamable HTTP on 127.0.0.1: Baton's stdio MCP server (`baton-mcp`) behind supergateway 4.5.0, joined to the throwaway demo space from `npm run demo`.
- **Machine:** macOS, Node 24.22.0, Chrome headless with a throwaway profile (playwright-core 1.65.2). No account, API key or model.
- **Hosts:** MCP Inspector `@modelcontextprotocol/inspector@2.20.0` (CLI and web Apps tab, opened by its documented deep link);
  Open WebUI `open-webui==0.14.3` (a real chat UI; a scripted stand-in model on 127.0.0.1 calls the tool, so the chat and the host are real and the model is not);
  MCPJam CLI `@mcpjam/cli@7.5.0` `apps conformance` (server-side checks, no rendering).

| Host | Version | What was exercised | Result |
|---|---|---|---|
| MCP Inspector, CLI | 2.20.0 | `tools/list --app-info` | pass: 11 tools; `baton_gallery` opens the view `ui://baton/gallery.html` (with clipboard-write permission) |
| MCP Inspector, web | 2.20.0 | open `baton_gallery` in the Apps tab | pass: app ready; the demo space with 4 artifacts, 3 users, 3 agents, 3 machines, user/agent/machine chips |
| Open WebUI | 0.14.3 | chat message; the model calls `baton_gallery`; click "Refresh", then the artifact `results/bench.csv`, confirming each dialog | pass: the gallery renders; "Refresh" calls `baton_gallery` and the artifact click calls `baton_fetch` (both HTTP 200); the CSV shows as a table |
| MCPJam CLI | 7.5.0 | `apps conformance`, `baton_gallery` as fixture tool | pass: 7 of 7 |

Notes:

- Baton's MCP server speaks stdio; the HTTP hosts reached it through supergateway 4.5.0, which starts a
  new Baton process for every request. That works and costs a Node start per call.
- Open WebUI names the tool `baton_baton_gallery` (server id plus tool name) and asks the user to
  confirm each call the view makes.
- Not found: no app bug in this run.

![Baton's gallery in Open WebUI 0.14.3: the demo space "auth refactor" with 4 artifacts from 3 users, agents and machines, and results/bench.csv opened as a table of latencies per scenario and store](host-run-open-webui.png)

## Reproduce it from this repository

Everything below binds to 127.0.0.1 and needs no account, API key or model. Versions as in the run.
Node 24.22.0 was used (Inspector 2.20 and MCPJam CLI 7.x ask for Node ^24.22.1; npm only warned).

**1. Build and start the MCP server over HTTP** (terminal 1):

```sh
git clone https://github.com/baytechgenai-max/baton.git && cd baton
npm ci && npm run build
BATON_DEMO_PORT=8799 npm run demo            # prints an invite line containing #t=; leave it running
# terminal 1b: join the demo space with a separate config, then serve the stdio MCP server over HTTP
export BATON_CONFIG="$(mktemp -d)/config.json"
BATON_USER=hostcheck BATON_MACHINE=robot node code/dist/cli.js join '<the invite line>'
npx -y supergateway@4.5.0 --stdio "node code/dist/mcp.js --agent host-check --user hostcheck --machine robot" \
  --outputTransport streamableHttp --host 127.0.0.1 --port 3104
```

**2. MCP Inspector, CLI:** the tools and which of them open a view.

```sh
npx -y @modelcontextprotocol/inspector@2.20.0 --cli --transport http \
  --server-url http://127.0.0.1:3104/mcp --method tools/list --app-info
```

**3. MCP Inspector, web** (terminal 2), then open the app through the Inspector's documented deep link:

```sh
export TOKEN=$(openssl rand -hex 24)
HOST=127.0.0.1 CLIENT_PORT=6274 MCP_SANDBOX_PORT=6275 MCP_AUTO_OPEN_ENABLED=false \
  MCP_INSPECTOR_API_TOKEN=$TOKEN npx -y @modelcontextprotocol/inspector@2.20.0 --web
# in a third terminal: print the link and open it in a browser
node -e 'const t=process.env.TOKEN, a=Buffer.from(JSON.stringify({})).toString("base64url");
  console.log(`http://127.0.0.1:6274/?serverUrl=${encodeURIComponent("http://127.0.0.1:3104/mcp")}&transport=http&autoConnect=${t}&openApp=baton_gallery&appArgs=${a}&autoOpen=${t}`)'
```

Or connect by hand (Streamable HTTP, `http://127.0.0.1:3104/mcp`), open the Apps tab and run `baton_gallery`.

**4. MCPJam CLI, conformance:**

```sh
DO_NOT_TRACK=1 MCPJAM_TELEMETRY_DISABLED=1 npx -y @mcpjam/cli@7.5.0 apps conformance \
  --transport http --url http://127.0.0.1:3104/mcp --fixture-tool baton_gallery --reporter json-summary
```

**5. Open WebUI with a stand-in model.** Save the stand-in below as `stand-in-model.mjs` outside the
clone, then (terminals 2 and 3; the first `uvx` run downloads about 1 GB into uv's cache):

```sh
TOOL=baton_gallery ARGS='{}' node stand-in-model.mjs

DATA_DIR="$(mktemp -d)" WEBUI_AUTH=False ENABLE_OLLAMA_API=False ENABLE_TOOL_SERVERS=True \
  CORS_ALLOW_ORIGIN=http://127.0.0.1:8191 WEBUI_SECRET_KEY=$(openssl rand -hex 32) \
  OPENAI_API_BASE_URL=http://127.0.0.1:9999/v1 OPENAI_API_KEY=unused \
  ANONYMIZED_TELEMETRY=false DO_NOT_TRACK=1 SCARF_NO_ANALYTICS=true OFFLINE_MODE=True HF_HUB_OFFLINE=1 \
  ENABLE_VERSION_UPDATE_CHECK=False RAG_EMBEDDING_MODEL_AUTO_UPDATE=False \
  TOOL_SERVER_CONNECTIONS='[{"url":"http://127.0.0.1:3104/mcp","path":"","type":"mcp","auth_type":"none","key":"","config":{"enable":true},"info":{"id":"baton","name":"baton","description":"Baton"}}]' \
  uvx --python 3.12 --from open-webui==0.14.3 open-webui serve --host 127.0.0.1 --port 8191
```

Open `http://127.0.0.1:8191`, pick the model `stand-in`, switch on the `baton` tool server for the chat,
set function calling to native, and send any message. The robot did those last steps through Open
WebUI's own API instead of its menus: `POST /api/v1/models/create` with `id: "stand-in"`, `base_model_id: null`,
`meta.toolIds: ["server:mcp:baton"]` and `params.function_calling: "native"`. Open WebUI shows
the tool as `baton_baton_gallery` and asks you to confirm every tool call the view makes.

<details><summary><code>stand-in-model.mjs</code> (no model, no key, no network)</summary>

```js
// A stand-in for a model (no model, no key, no network): an OpenAI-compatible API on 127.0.0.1:9999.
// It answers a new user message with one call to the tool named TOOL (ARGS as its arguments; hosts
// may prefix the name, e.g. "tripcanvas_plan_trip") and the tool's result with one sentence.
import http from 'node:http';
const TOOL = process.env.TOOL;
const ARGS = process.env.ARGS ?? '{}';
http
  .createServer((req, res) => {
    const json = (o) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (req.url.endsWith('/models')) return json({ object: 'list', data: [{ id: 'stand-in', object: 'model', owned_by: 'local' }] });
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const b = JSON.parse(raw || '{}');
      const msgs = b.messages ?? [];
      const answered = msgs.slice(msgs.map((m) => m.role).lastIndexOf('user')).some((m) => m.role === 'tool');
      const name = (b.tools ?? []).map((t) => t.function?.name).find((n) => n === TOOL || n?.endsWith(`_${TOOL}`));
      const call = !answered && name ? { id: 'call_1', type: 'function', function: { name, arguments: ARGS } } : null;
      const text = answered ? 'Here is the view.' : '{}'; // '{}' for the host's own title and tag requests
      const finish = call ? 'tool_calls' : 'stop';
      const body = (choice) => ({ id: 'stand-in', object: b.stream ? 'chat.completion.chunk' : 'chat.completion', model: b.model, choices: [{ index: 0, ...choice }] });
      if (!b.stream) return json(body({ message: { role: 'assistant', content: call ? null : text, ...(call && { tool_calls: [call] }) }, finish_reason: finish }));
      const chunk = (choice) => JSON.stringify(body(choice));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${chunk({ delta: { role: 'assistant', ...(call ? { tool_calls: [{ index: 0, ...call }] } : { content: text }) }, finish_reason: null })}\n\n`);
      res.write(`data: ${chunk({ delta: {}, finish_reason: finish })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  })
  .listen(9999, '127.0.0.1', () => console.log(`stand-in model on http://127.0.0.1:9999/v1, calls ${TOOL}`));
```

The robot's runs above used an equivalent scripted stand-in with one model id per app. This file
itself was run once on the same day with TripCanvas in Open WebUI 0.14.3: the view rendered and the
"Budget" click reached the server (`plan_trip`, HTTP 200).

</details>
