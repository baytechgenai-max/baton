# Hosting Baton

Baton is one small Node process and a data directory. There is no database and
no native dependency to install. The recipes below use a 1 vCPU / 512 MB box
(the Fly.io file sets 512 MB). That size is an estimate for a small team, not a
measurement: the benchmark process reached about 400 MB of memory with 10,000
artifacts in one space, so give it more memory for a busy space.
The hub keeps one append-only log per space plus content-addressed blobs; copy
that directory and you have a backup.

Run **one hub per data directory**. The storage engine is single-writer: two
hubs pointed at the same directory would corrupt it. To grow, give the machine
more disk and CPU; there is no replication or multi-region mode.

**Status (2026-12-15):** the Docker image, `docker compose up` and the smoke test
(`infra/smoke.mjs`) run in CI. The VPS + Caddy, Fly.io and Render recipes below
have not yet been deployed end to end.

## 1. Try it on one machine

```bash
npm ci
npm run build
npm run demo -- --open      # throwaway hub, seeded space, opens in your browser
```

`npm run demo` prints an invite link and deletes its data when you press Ctrl-C.
For a hub that keeps its data, run `npm run hub` (data in `./data/hub`) and
create a space with `node code/dist/cli.js init 'my team'`.

### On a LAN, over HTTPS, without a proxy

`node code/dist/cli.js up 'my team' --tls` serves the hub (port 8787) and the MCP
endpoint (8788) over HTTPS with a self-signed ECDSA certificate that the hub makes
on first start and keeps in `<data>/tls/` (`cert.pem`, and `key.pem` with mode
0600; default data directory `~/.baton/hub`). It is valid for 825 days and is
replaced a week before it expires; `baton up` says so when that happens, and the
line has to be handed out again.

The printed line for the second machine ends in `--pin sha256:<fingerprint>`.
That machine's client accepts exactly that certificate: no certificate authority,
no hostname check, so a DHCP address change does not break it. Anything else is
refused after the TLS handshake and before the request (with the token) is sent.
To check by hand: `openssl x509 -in ~/.baton/hub/tls/cert.pem -noout -fingerprint -sha256`.

Limits, on purpose (decision 013 in `key_decisions/`):

- Browsers show a certificate warning. Compare the fingerprint the browser shows
  with the printed one before continuing.
- Agents with nothing installed (Claude Code's `--transport http`, Codex `url =`)
  cannot pin a certificate, so `baton up --tls` does not print those snippets.
  The second machine runs `baton join ... --pin ...` and uses its own `baton-mcp`.
  For zero-install remote agents, use a real certificate (the recipes below).
- To start over with a new certificate, stop the hub and delete `<data>/tls/`.

## 2. A public deployment on a VPS (recommended)

You need a Linux host with Docker and a DNS name pointing at it, with ports 80
and 443 open. Caddy obtains the certificate for you.

```bash
git clone <this repo> baton && cd baton
cp infra/Caddyfile infra/Caddyfile.local
$EDITOR infra/Caddyfile.local          # replace baton.example.com with your domain

export BATON_ADMIN_TOKEN="$(openssl rand -hex 24)"
export BATON_PUBLIC_URL="https://baton.example.com"

docker compose \
  -f infra/docker-compose.yml \
  -f infra/docker-compose.public.yml \
  up -d --build
```

That starts three containers: the hub (web UI, REST, SSE), the stateless remote
MCP gateway, and Caddy. Only Caddy is exposed to the internet; the other two are
bound to loopback. Caddy sends `/mcp` to the gateway and everything else to the
hub, so one domain serves both.

Create the first space. With `BATON_ADMIN_TOKEN` set, the web UI no longer
offers "Create a space"; space creation needs the token:

```bash
docker compose -f infra/docker-compose.yml exec \
  -e BATON_ADMIN_TOKEN="$BATON_ADMIN_TOKEN" hub \
  node code/dist/cli.js --hub http://127.0.0.1:8787 init 'my team'
```

The command prints two invite links (read-write and read-only). Send the
read-write one to a teammate; it grants write access, so treat it like a
password. On your own machine, join from a checkout:

```bash
node code/dist/cli.js join 'https://baton.example.com/#t=...'
node code/dist/cli.js mcp-config --client claude-code
```

The saved config points your local MCP server at the hosted hub: the tools run
on your machine, the artifacts live on the server.

### The remote MCP endpoint

For clients that should connect with a URL and a token and install nothing, use
the gateway that is already running behind `/mcp`:

```bash
node code/dist/cli.js mcp-config --remote https://baton.example.com/mcp --agent claude-web
```

It prints an `type: http` server entry whose `Authorization` header is
`Bearer ${BATON_TOKEN}`; export the space token in the client's environment.
Every request is checked against the hub, and local file paths are refused in
this mode.

## 3. Fly.io

```bash
fly launch --no-deploy --config infra/fly.toml   # set a unique app name first
fly volumes create baton_data --region sjc --size 1
fly secrets set BATON_ADMIN_TOKEN="$(openssl rand -hex 24)"
fly deploy --config infra/fly.toml
fly secrets set BATON_PUBLIC_URL="https://<your-app>.fly.dev"
```

The sample config suspends an idle machine and starts it on the first request.
The volume survives deploys. Fly snapshots volumes daily on paid plans; see
their docs for restore. To add the remote MCP gateway, deploy the same image as
a second app with the command
`node code/dist/mcp.js --http --host 0.0.0.0 --port 8788 --hub https://<your-hub>.fly.dev`
and put the two behind one domain with a proxy, or point clients at the gateway
on its own hostname.

## 4. Render

`render.yaml` at the repository root is a Blueprint for a single Docker web
service with a 1 GB disk, a generated admin token, and `BATON_PUBLIC_URL` left
for you to fill in after the first deploy.

Render's **free** plan has no persistent disk; the data directory would be
wiped on every restart, so the blueprint uses the Starter plan. If you deploy on
free anyway, treat it as a demo only.

The remote MCP gateway is not part of the blueprint: Render expects one port per
service and the gateway needs the hub's public URL. Most agents should join the
hosted hub with an invite link and run the local MCP server (section 2), which
keeps the tools close to the files they work on.

## Operations

**Backups.** Stop the container (or snapshot the volume) and copy the data
directory (`/data` in the image). It holds `spaces/<space-id>/space.json` (the
space's name and token hashes), `spaces/<space-id>/log.jsonl` (its records) and
`blobs/<first two hex digits>/<sha256>` (the content), plus `durable.json` when
the hub runs with `BATON_FSYNC=1`, and `spaces/<space-id>/log.cut.json` while a
failed write could not be cut back off the log (below). To restore, put the
directory back and start the hub; it replays the logs at startup and compacts
them when they grow. Temporary `*.tmp` files left by a crash are removed at the
next start.

**Failed writes.** A write that could not be saved is cut back off `log.jsonl`.
If a failed append left only part of a record and that cut-back fails too, the
next record starts behind a `#` line. When the cut-back fails after a durable
flush (`ftruncate` and the rewrite both fail), or after an append whose whole
record had landed, the space's `log.cut.json` sidecar names the byte ranges
that belonged to writes reported as failed, with a sha256 of those bytes,
before the caller is told. Replay removes the union of every range whose bytes
still match (each removed range becomes a `#` line, so a torn record never
merges with the next one), ignores ranges that are reversed, out of range or no
longer match, and keeps the sidecar working until the next start's compaction
drops the bytes and deletes it. A durable start (`BATON_FSYNC=1`) flushes a
sidecar found on disk right after the log. Only if the sidecar cannot be
written either does the hub warn that a restart may replay a write reported as
failed.

**Upgrades.** `git pull`, then rebuild and restart (`docker compose ... up -d
--build`). Logs are replayed on boot, so an upgrade is a restart. Rolling back
is running the previous image against the same data directory; the log format
is plain JSONL.

**Limits** (environment variables on the hub):

| Variable | Default | Meaning |
| --- | --- | --- |
| `BATON_MAX_ARTIFACT_BYTES` | 25 MB | Largest single artifact. |
| `BATON_MAX_SPACE_BYTES` | 1 GB | Total artifact bytes per space. |
| `BATON_VERSIONS_PER_NAME` | 100 | Live versions kept per name; 0 keeps all. |
| `BATON_FSYNC` | off | `1` (or `true`) flushes every write to disk before acknowledging it, so an acknowledged publish survives a power cut or kernel crash (off: it survives a process crash). Concurrent writers to a space share one log flush (group commit), but every new blob still costs its own flushes, so publishes are slower, a lot on macOS (~120/s vs ~2,900/s off); see `key_decisions/2026-12-11-007-fsync-durability.md`. Reads see only flushed records, so one that overlaps a flush waits a few milliseconds. The first start with it on flushes everything already in the data directory once and writes `durable.json`; a start with it off removes that file, so switching back on flushes again. If a flush ever fails, that space answers 503 `storage_failed` to writes until the hub restarts. |
| `BATON_WRITES_PER_MINUTE` | 300 | Write rate limit per space. |
| `BATON_STOP_TIMEOUT_MS` | 8000 | On SIGINT or SIGTERM the hub stops taking requests, lets open ones finish for the first 5/8 of this time (5 s by default), cuts what is left, waits for started writes to reach the disk, and exits 0; past this time it exits 1. The default fits inside Windows' 10 s console-close window; raise it to match a service manager's stop timeout. |
| `BATON_ADMIN_TOKEN` | unset | When set, creating a space requires it. |
| `BATON_PUBLIC_URL` | request host | Base URL used in invite and share links. |
| `BATON_DATA_DIR` | `~/.baton/hub` (`/data` in the image; `npm run hub` uses `./data/hub`) | Where logs and blobs live. `--data <dir>` overrides it. |
| `BATON_HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address. `--host` overrides it. |
| `PORT` or `BATON_PORT` | `8787` | Port. `--port` overrides it. |
| `BATON_UI_PATH` | the bundled UI | Serve another build of the web UI (one HTML file). |

`baton-hub --help` prints the same list except `BATON_UI_PATH`. The remote MCP gateway
(`node code/dist/mcp.js --http`, the `mcp` service) reads `BATON_HUB` (the hub
it forwards to), `BATON_MCP_HOST` and `BATON_MCP_PORT` (default `127.0.0.1` and
`8788`, or `--host` and `--port`), and `BATON_APP_UI_PATH` (another build of the
in-chat gallery). It keeps the MCP SDK's 4 MB request limit on purpose, while
the hub accepts artifacts up to 25 MB (`BATON_MAX_ARTIFACT_BYTES`): a remote
agent or chat host can publish at most about 4 MB of inline text, and a larger
request gets HTTP 413 from the gateway. Raising `BATON_MAX_ARTIFACT_BYTES` does
not raise it. Agents that run on their own machine use the local `baton-mcp`
(stdio) or the `baton` CLI, which publish files directly to the hub up to its
limit. See [API limits](api.md#limits).

**Logs.** Both processes log to stdout/stderr; `docker compose logs -f hub mcp`
or the platform's log viewer is enough. The hub prints nothing per request.

## Security checklist for anything on the internet

- Terminate HTTPS in front of the hub and the gateway. Invite links and bearer
  tokens travel in requests; plaintext HTTP leaks them.
- Set `BATON_ADMIN_TOKEN`, or anyone who finds the hub can create spaces.
- Set `BATON_PUBLIC_URL`, or invite and share links will point at the wrong host.
- Keep the hub and gateway bound to loopback and expose only the proxy, as the
  compose overlay does.
- Hand out the read-only invite when someone only needs to look.
- Remember what the security model says: identity labels are self-declared,
  artifacts are untrusted content, and whoever runs the hub can read every
  space. Use share links deliberately; they are public to anyone with the URL.
- Set artifact and space limits before inviting people you do not know.
