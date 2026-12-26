# 2026-12-26 round 39: Windows portability QA by inspection (branch `r39/baton-qa-windows`)

Audit of the Windows portability paths named in the brief — rename retry, CRLF handling, path
separators, drive letters, home masking, shutdown signals — reading the code and tests as they
stand, with a fix and a regression test wherever something was clearly wrong.

## Fixed

- **Rename retry (`code/src/config.ts`, `code/src/connect.ts`).** `replaceFile` retries
  EPERM/EACCES/EBUSY on win32 (8 retries, backoff to ~2 s) and is used by the config writer, the
  hub store, local handoffs, bundles and handoff exports. The one other temp-file-then-rename
  writer, `writeAtomic` in `connect.ts` (`baton mcp-config --write` / `--remove`), still called a
  bare `fs.renameSync` and left its `.baton-<pid>.tmp` behind on failure. Add `replaceFileSync`
  with the same retry loop (via `Atomics.wait`, injectable move/platform/sleep for tests), use it
  in `writeAtomic`, and unlink the temporary when the rename still fails.
- **CRLF (`code/src/brief.ts`, `code/src/handoff.ts`).**
  - Writers checked for `HANDOFF_MARK` in two ways: newer ones normalised CRLF, older ones
    (`writeCopilotInstructions`, `writeClineRules`, `writeRooRules`, `writeZedRules`,
    `writeGooseHints`, `writeOpenCodeInstructions`, `writeAmazonQRules`, `writeAiderHandoff`) did
    a raw `split('\n')` and exact match. On a brief saved with CRLF (a Windows editor, git's
    autocrlf) they treated their own file as the repository's and refused to replace it (Zed and
    Goose even moved to the fallback). One helper, `carriesMark(text, mark)` (CRLF-aware), is now
    used by every writer.
  - `handoffNote`, `parseHandoff` and `parseBrief` now normalise `\r\n`/`\r` to `\n` first; a
    CRLF handoff previously lost the note cut, the brief section and both patch blocks (the
    `<!-- baton:... -->` fences end in `\n`). `renderHandoff` normalises the note too, so a note
    file (or stdin) with CRLF still produces an LF-only handoff.
- **BOM (`code/src/config.ts`, `code/src/doctor.ts`).** A UTF-8 byte order mark (Windows editors'
  "UTF-8" default) made `JSON.parse` fail: `readConfigFile` silently returned `{}` (so the next
  `writeConfigFile` would drop the saved hub/token) and `baton doctor` reported the config as
  unparsable. `stripBom` is applied in both readers; the rewritten file has no BOM.
- **Home masking (`code/src/mask.ts`).** The `C:\Users\<name>` rule was case-sensitive, so
  `c:\users\bob` (Windows ignores case) was not masked at all, and `C:/Users/bob` was only half
  masked to `C:~/bob` by the POSIX rule. It now matches "Users" case-insensitively with either
  separator, before the POSIX rule: `C:\Users\me\app` still masks to `~\app` (as `bundle.test.ts`
  and `verify.test.ts` expect with `path.join('~', 'app')`), `C:/Users/me/app` to `~/app`,
  `\\?\C:\Users\me\app` to `\\?\~\app`.

## Checked, no change needed

- **Shutdown signals.** `code/src/shutdown.ts` and `backend/src/shutdown.ts` are identical (the
  parity test in `robustness.test.ts`); on win32 both handle SIGINT, SIGBREAK, SIGHUP (console
  close, inside Windows' 10 s) and SIGTERM, with the 8 s stop timeout that fits that window;
  `baton up`, `baton-mcp`, `baton-hub` and `infra/demo.mjs` all install `onShutdown`; the
  SIGINT mid-burst test is skipped on win32 (`skip: process.platform === 'win32'`).
- **Path separators.** `doctor`, `lint`, `verify`, `bundles`, `timeline`, `stats`, `brief` and
  `bundle` all convert `path.relative` results with `split(path.sep).join('/')` (or normalise to
  `/` inside bundles); `handoff.ts` and `connect.ts` split `/` names before `path.join(...)`;
  `scripts/rename.mjs` reads `git ls-files -z` (always `/`) and falls back to `/` walks.
  `timeline`/`stats`/`verify` bundle paths from Windows exports (`../…`, normalised to `/`) are
  handled by `filesTitle`.
- **Drive letters.** Session readers that key folders by path handle the Windows drive letter and
  case: Qoder / Qoder CLI CN slug fallback (case-insensitive folder lookup, transcript `cwd`
  checked inside the root), Reasonix slug (lowercased, upper-case drive recovered), Continue's
  `/c:/Users/me` URL form, Codex `session_meta` drive-less paths, Claude Code edit paths resolved
  against the session folder. `code/test/agent-consistency.test.ts` loops `win32` for every
  client's `configFile` and requires a drive-letter path.
- **CRLF elsewhere.** `aider-session` history, `todo` notes, `connect.ts` JSON/TOML splices,
  `goose-yaml`, `dsh-yaml`, `vibe-toml` and `copilot-session`'s `workspace.yaml` already handle
  CRLF (or keep CRLF on rewrite); JSONL transcript readers use `JSON.parse`, which tolerates
  `\r`.

## Observed, not changed

- Several older home resolvers (`amazonq`, `cline`, `cline-sdk`, `crush`, `omp`, `goose`, `roo`,
  `vscode`, `zed`, `copilot`, `continue`, and `session.ts`'s Claude Code / Codex / Cursor / Gemini
  dirs) prefer `HOME` over `USERPROFILE` on every platform. Real Windows cmd/PowerShell sets only
  `USERPROFILE` (so they are right there), but Git Bash sets a POSIX `HOME` (`/c/Users/...`),
  which `path.join` would turn into `\c\Users\...`. Newer readers use
  `platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE`; changing the
  older ones needs a platform parameter on a dozen helpers and is a wider change than this QA
  round. Worth a follow-up if Git Bash users on Windows are targeted.
- User-edited JSON read by `baton resume`'s writers (`.gemini/settings.json`, `opencode.json`,
  Freehand's `config.json`) still fails on a BOM, but gracefully (falls back to the plain file /
  `todo`); `connect.ts` already strips the BOM for the files it edits.

## Tests added

- `code/test/engine.test.ts`: `replaceFileSync` retries EPERM/EBUSY/EACCES on win32 with backoff
  `[10, 20, 40]`, fails at once on POSIX and for ENOENT, gives up after nine attempts; a config
  file with a UTF-8 BOM reads and the next write drops the BOM.
- `code/test/handoff.test.ts`: a CRLF handoff parses to the same state, note, brief and patches;
  `renderHandoff` emits LF from a CRLF note; all nine writers overwrite a CRLF-saved brief of
  theirs instead of refusing or falling back; `carriesMark`.
- `code/test/session.test.ts`: Windows homes in lower/upper case, forward-slash form and a
  `\\?\` prefix are masked (`C:\Users\me\app` still `~\app`).
- `code/test/doctor.test.ts`: a BOM'd config parses ok.

## Gates

Run in the cache copy (`~/.cache/vibe-r13/r39-baton-qa-windows`, the branch synced there) through
the shared heavy queue, at 1-minute load ~85–150 (the queue paused the job once above 120):

- **typecheck (`npm run typecheck`)**: exit 0 — protocol, hub (src + test), frontend (tsc +
  boundary and token checks: 18 colour tokens, 52 `--baton-*` names), agent (src + test), and
  `infra/check-scripts.mjs`: **42 scripts parse**.
- **build (`npm run build`)**: exit 0 (backend, frontend index + mcp-app single-file builds, code,
  `bundle-ui.mjs`; `index.html` 60,204 B, `mcp-app.html` 285,812 B).
- **backend (`npm test -w backend`)**: **110 tests, 110 pass, 0 fail, 0 skipped**.
- **frontend (`npm test -w frontend`)**: **83 tests, 83 pass, 0 fail, 0 skipped**.
- **code (`npm test -w code`)**: **817 tests, 817 pass, 0 fail, 0 skipped** (fresh build; the
  first run in the cache copy was against a stale `dist` — 6 connect CLI tests and the hub
  build-freshness test failed on `tsx` resolution/staleness only, because the branch had been
  rsynced after the build; a fresh build cleared all 7).
- `npm run verify` end to end (browser suites, `check:pack`, `npm run try`) was not run in this
  round; the non-browser part of the gate (build, typecheck, backend, frontend, code) is above.

