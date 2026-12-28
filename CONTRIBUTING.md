# Contributing

Thanks for helping with Baton.

## Setup

Node.js 20 or newer.

```bash
npm ci            # npm install only when you change dependencies
npm run build
npm test
```

## Where things live

| Directory | What to change there |
| --- | --- |
| `backend/` | Hub REST API (`src/app.ts`) and storage engine (`src/store.ts`). |
| `code/` | MCP server (`src/server.ts`), remote gateway (`src/http.ts`), CLI (`src/cli.ts`), hub client (`src/client.ts`). |
| `frontend/` | The gallery. `src/gallery.ts` and `src/render.ts` are shared by the web UI (`src/web.ts`) and the in-chat MCP App (`src/mcp-app.ts`). Layout, density and theme live in `src/ui/` (`config.ts`, `registry.ts`, `view-menu.ts`). |
| `infra/` | Dockerfile, compose file, benchmark and smoke scripts. |
| `data/` | Sample artifacts and the demo seed script. |
| `reviews/`, `key_decisions/`, `logs/` | Dated design reviews, architecture decisions and work logs. |

## Adding a UI layout

The gallery's arrangement is a static registry entry plus CSS:

1. Add `{ id, label, description }` to `frontend/src/ui/registry.ts`.
2. Add CSS keyed by `.baton[data-layout='<id>']` in `frontend/src/styles.css`. Single-pane layouts should keep the existing `.viewing` class behaviour so the Back button and mobile mode continue to work.
3. Run the browser suites: `npm run test:ui -w frontend`, `npm run test:app -w frontend` and `npm run test:doc -w frontend`.
4. If the layout changes resolver behaviour, extend `frontend/test/config.test.ts`. Configuration precedence is URL > stored > default, and an invalid URL value falls through to storage.

Layouts do not load code at runtime: the hub is served under a CSP that allows inline script only, and the chat frame has no network of its own. "Pluggable" means a registry entry compiled into the bundle, not a downloadable skin.

## Tests

`npm run verify` is the whole gate: build, the package check (`npm run check:pack`: what `npm pack` would ship), typecheck (including every workspace's tests, and a parse of every plain JavaScript script under `infra/`, `infra/two-machine/`, `data/`, `frontend/e2e/`, `frontend/scripts/`, `backend/scripts/`, `code/scripts/` and `scripts/`), the unit and end-to-end suites, the browser suites (needs Google Chrome), and `npm run try` (the one-machine handoff in a sandbox). Run it before opening a pull request; CI runs the same steps, the non-browser ones on Node 20 and 22.

`infra/verify.mjs` runs the build first, then the ten checks side by side, and prints each check's output in full when it finishes, then a summary with their times. The suites share only the build output (temporary directories, port 0, a Chrome each), so this changes the wall time, not what is checked. `npm run verify:serial` runs the checks one after another with live output, as the old `&&` chain did. A suite that cannot run next to the others is a bug in that suite.

The CLI and MCP tests start the real `baton` and `baton-mcp` as child processes. When `code/dist/` is at least as new as every change in `code/src/` (as after the build in `verify`), they run the compiled files; otherwise they run the sources through tsx, so a test run after an edit still tests the edit. A source's last change is the later of its mtime and ctime, so a file restored from a backup with `mv` or `cp -p` counts as changed. `BATON_TEST_SOURCE=1` forces tsx. These suites import the hub from `backend/dist` (`baton-hub`), so `code/test/entry.test.ts` fails, naming the command to run, when that build is older than `backend/src`. The browser suites (`test:ui`, `test:app`, `test:doc`, `visual`) load `frontend/dist`, `code/dist` and `backend/dist`, and refuse to run on a stale one (`frontend/e2e/fresh.mjs`); `npm run verify` builds first, so this only affects a suite run by hand.

- `npm test` runs the hub API and storage tests, the gallery unit tests, and the end-to-end MCP and CLI tests. They start real hubs and real MCP server processes on free ports with temporary data directories, so they need no setup and leave nothing behind.
- `backend/test/store-faults.test.ts` is a seeded fault-injection fuzz of the store: random publishes, acks and deletes across spaces, with failures injected at every write seam (including `open`, `mkdir` and `unlink` since 2026-12-13), fsync off and on, checked against a model after every step and every restart. `npm test` runs seeds 1–12; for a long local run, `BATON_FUZZ_SEEDS=2000 npm test -w backend` (or a list, `BATON_FUZZ_SEEDS=17,42`), with `BATON_FUZZ_BATCHES=120` for longer histories and `BATON_FUZZ_KEEP=1` to keep a failing run's data directory. A failure prints the seed and the last steps.
- `npm run test:browser` drives the gallery in Google Chrome: with fake ports (the DOM suite), as the hub web UI, and as the in-chat MCP App. Run it after any change under `frontend/`, and `npm run visual -w frontend` before and after a change that must not move pixels.
- `npm run release:rehearse` packs the three npm packages, installs the tarballs offline into a temporary directory and runs the installed `baton`, `baton-hub` and `baton-mcp`. Run it after changing a `package.json`, a `bin` or what a package imports.
- `node infra/bench.mjs 10000` measures the hub. Run it before and after a change to `backend/src/store.ts`, and compare by alternating old and new builds rather than one run each; a loaded machine moves a single number by 2–3×.

Please add a test with every behaviour change. A bug fix should come with a test that fails without it.

## Ground rules

- Artifact content is untrusted. Never put it into the page with `innerHTML` or anything equivalent; build DOM nodes with text content, as `frontend/src/render.ts` does.
- Tokens never go into logs, URLs the server sees, error messages or generated config snippets.
- The hub has no native dependencies and keeps its state as plain files. Keep it that way unless there is a measured reason not to.
- Tool results go into an agent's context window. Keep them compact and cap anything that can grow.
