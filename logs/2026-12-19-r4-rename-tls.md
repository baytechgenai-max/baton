# 2026-12-19 — round 4 (T4): rename-ready, and HTTPS on the LAN

Branch `r4/baton`. Builds and tests ran in `/tmp` copies (esbuild can hang under `~/Documents`); commits are in the worktree. Load average during the runs: 45–100 (other sessions).

## 1. `baton up --tls` (decision [013](../key_decisions/2026-12-19-013-lan-tls-pinning.md))

What was there: `baton up` served the hub and the MCP gateway over plain HTTP on the LAN, so the bearer token crossed the network in clear text.

- `code/src/tls.ts`: a self-signed ECDSA P-256 certificate written with Node built-ins only (no X.509 writer exists in Node, so the DER is encoded by hand and signed with `crypto.sign`; `X509Certificate` and `openssl verify` accept it). It is kept in `<data>/tls/` (key 0600), so the fingerprint survives restarts; renewed a week before its 825 days run out. Checked `node_modules` first: no `selfsigned`, `node-forge`, `undici` or other X.509 package was there, and none was added.
- `pinnedFetch(pin)`: an `https.Agent` whose asynchronous `createConnection` finishes the handshake and compares the SHA-256 fingerprint before handing the socket to HTTP. On a mismatch nothing is written to the socket (a test counts zero requests on an impostor server). No CA, no host-name check: the pin is the trust.
- `HubClient` uses it whenever the config has a `pin`; errors: `pin_mismatch` (both fingerprints, "token was not sent"), `untrusted_certificate` (an https hub and no pin: points at `--pin`), `pin_needs_https` (a pinned config and an `http://` address).
- `startHub({ tls })` and `startGateway({ tls, hubPin })` serve HTTPS through `@hono/node-server`'s `createServer` option. `baton up --tls` wires both and saves this machine's own config pinned.
- CLI: `baton join <invite> --pin sha256:...` (verified before saving; nothing saved on a mismatch), global `--pin`, `BATON_PIN`; `watch` uses the pinned fetch.
- The printed text with `--tls` (the token replaced and the fingerprint shortened here; a throwaway run on 127.0.0.1):

  ```
  Give this line to bob (it grants write access; their baton accepts only this hub's certificate):
      baton join https://127.0.0.1:62460/#t=bt_0000000000_<48 hex> --user bob --pin sha256:25:EF:29:7C:…:E1:02
    then their agent: baton mcp-config --client claude-code   (or codex, cursor, vscode)
  ```

  The zero-install remote MCP snippets are not printed with `--tls` (an agent host cannot pin). Browser: headless Chrome refuses the page (`ERR_CERT_AUTHORITY_INVALID`) until told to proceed; then the gallery loads, and `isSecureContext` is true (so Copy is available, unlike over plain HTTP).
- Opt-in, not the default: see 013 (it would drop the zero-install agent path and greet browser users with a warning page).

Tests: `code/test/tls.test.ts`, 10 tests (certificate validity and SANs, persistence and renewal, HTTPS only, pinned client incl. SSE and the page, refusals with messages, zero requests to an impostor, the token lock over HTTPS, MCP gateway over HTTPS, CLI join right / wrong / missing / malformed pin, the printed line run as printed, restart keeps the pin). `code/test/lan.test.ts` gains a TLS case on the LAN address (links are https, plain HTTP on the port gets nothing, the printed line joins and publishes from another home). All are new behaviour, so they fail on the previous commit (the module does not exist; `up` has no `tls`).

## 2. `scripts/rename.mjs` (decision [014](../key_decisions/2026-12-19-014-rename-script.md))

Dry run, `node scripts/rename.mjs relayx --summary` (the full dry run prints every changed line, 1,460 of them):

```
=== Dry run: baton -> relayx (prose: Baton -> Relayx) ===
132 file(s), 1460 line(s) change; 1 path(s) move.
  environment variables and other NAME_ constants: 224 occurrence(s)
  npm packages: 196 occurrence(s)
  MCP tool and identifier names (name_*): 267 occurrence(s)
  HTTP headers (x-name-*): 73 occurrence(s)
  CSS tokens (--name-*): 321 occurrence(s)
  config directory and .name keys (~/.name, mcpServers.name): 57 occurrence(s)
  prose (Name): 181 occurrence(s)
  commands, file names and other lowercase uses: 428 occurrence(s)
  environment prefix: BATON_ -> RELAYX_
  move code/skills/baton/SKILL.md -> code/skills/relayx/SKILL.md
Not changed, on purpose:
  logs/, reviews/, key_decisions/, STATUS.md (dated records; add a STATUS row about the rename yourself)
  other projects' names (baton-cli, baton-ai, batonhq) and the live demo URL (baton-hub-demo.pages.dev)
Follow-ups by hand: re-record screenshots and demo media; rename the GitHub repo and Pages project;
  check the names on npm / GitHub / the web; copy ~/.baton/ to ~/.relayx/ for existing installs
```

Proof, on `/tmp` copies of this branch:

| Run | Result |
| --- | --- |
| `rename.mjs relayx --write`, then `npm run verify` | exit 0, 28.0 s: backend 109/109, frontend 70/70, code 61/61, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok ("server exposes the Relayx tools"), `check:pack` ok, typecheck ok, 32 scripts parse. `git grep -i baton` outside the records: only the live demo URL. |
| `rename.mjs relayx --display RelayX --npm-scope @acme --write`, then `npm run verify` | exit 0, 29.0 s, same counts; packages `@acme/relayx-protocol`, `@acme/relayx-hub`, `@acme/relayx-agent`; `node_modules/@acme/*` links made by the script |
| the scoped copy, `npm run release:rehearse` | pass: the scoped tarballs install offline; `relayx --help`, `relayx-hub`, `relayx init/push/pull`, `relayx-mcp` (11 tools, fetch), `relayx up`, consumer typecheck |

Found on the way: `check-pack --install` still asserted 10 MCP tools after `baton_resume` made 11, so `npm run release:rehearse` failed on this branch's base. Fixed (now 11, and checks `baton_resume` by name). `infra/check-pack.mjs` and `infra/check-version.mjs` no longer hard-code package names (keyed by workspace / read from the manifest), so a scope cannot quietly skip a check. `infra/check-scripts.mjs` parses `scripts/`. Four sentences about the npm clash are wrapped in `<!-- name-clash -->` markers so the rename removes them. CHANGELOG and `code/README.md` said "ten tools"; now eleven.

## Gate on the branch itself (not renamed)

| Check | Result |
| --- | --- |
| `npm run verify` (`/tmp` copy, final code) | exit 0, 33.0 s at load ~50: backend 109/109, frontend 70/70, code 61/61 (was 50: +10 TLS, +1 LAN TLS), gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, `check:pack` ok, typecheck ok (32 scripts) |
| `npm run release:rehearse` | pass (failed before the 11-tool fix) |
| `mcp-app-check --render --strict` (TripCanvas's `scripts/app-check.mjs`) on `baton-mcp`, plain hub | 17 pass, 0 warn, 0 fail |
| the same, `baton-mcp` reading a pinned config against a `baton up --tls` hub | 17 pass, 0 warn, 0 fail |

## Still weak

- Not run between two physical machines (the LAN test uses one machine's LAN address and two homes), not on Windows, not in Safari or Firefox.
- Zero-install remote agents get nothing from `--tls`; whether an agent host would accept the certificate through `NODE_EXTRA_CA_CERTS` is untested.
- The pin is as trustworthy as the channel the line travels over (the same channel as the token).
- The rename leaves 49 bare `relayx-hub` mentions unscoped under `--npm-scope` (package or command, by context); a person reads them once. Screenshots and the demo video keep the old name until re-recorded.
