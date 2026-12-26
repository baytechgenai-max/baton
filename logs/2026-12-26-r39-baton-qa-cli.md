# 2026-12-26 round 39: QA hardening of `baton`'s CLI arguments, errors and exit codes (branch `r39/baton-qa-cli`)

Audit of how every `baton` command reads its arguments, what it says when one is wrong, and
which exit code it leaves. Real bugs found and fixed, each with a test in
`code/test/cli-args.test.ts` (14 tests: 2 unit + 12 that drive the real CLI, one against a
scratch hub).

## Bugs fixed

1. **A bad option crashed with Node's stack trace.** `parseArgs` ran at module load, before
   `main()`'s error handler, so `baton --bogus`, `baton ls --bogus`, `baton push --name`
   (no value), `baton --days -1` and `baton --json=true` printed `node:internal/...` /
   `TypeError [ERR_PARSE_ARGS_*]` and Node's own wording. Now `code/src/args.ts` (`cliArgError`)
   turns each into one line: `Unknown option '--bogus'. Run \`baton --help\` for usage.`,
   `Option '-n, --name' needs a value. ...`, `Option '--days' needs a value; write
   --days=VALUE when it starts with "-". ...`, `Option '--json' does not take a value. ...`;
   exit 1, stdout empty, streams flush naturally (`process.exitCode = 1`, `main()` returns
   before printing anything else).
2. **`baton --version` / `-V` did not work** (it was a string option for `pull`/`resume`/...,
   so alone it said "argument missing" with a stack trace). Now prints the version and exits 0,
   like `baton version`; both are in `--help` and the README command list (`version` was
   undocumented).
3. **`--version N` was unvalidated in three of four commands.** `resume`, `send` and
   `handoff` passed `Number(value)` on (`NaN`, `0`, `1.5`), so `resume --version abc` answered
   "No handoff ..."; `pull` rejected `1.5` but accepted `0` and `""` (as 0). Now
   `versionFlag()` validates once for `pull`, `resume`, `send` and `export-handoff`:
   `--version must be a positive whole number.`
4. **`inbox --wait abc` silently waited 0 s** (`Number(...) || 0`). Now `waitFlag()`: a whole
   number of seconds, 0 to 30 (longer is capped at 30); otherwise `--wait must be a whole
   number of seconds (0 to 30).`
5. **`up --for` was checked after the hub started**: 21 names, or `--for ""`, threw after the
   HTTP server and gateway were listening (a failure that could leave a server running).
   `forPeople()` now runs first and refuses an empty `--for` (`--for needs at least one name,
   comma-separated, e.g. --for alice,bob.`).
6. **`up --port 0x10`, `1.5`, `""` were accepted** (Number() accepts hex, empty is 0). Now
   only digits, 0–65535: `Not a port: 0x10 (a whole number from 0 to 65535).`
7. **`--hub notaurl` said `Invalid URL`; `--hub ftp://x` said `Cannot reach ... (fetch failed)`.**
   `HubClient.send()` now says `This is not a hub address: "notaurl". Use a URL like
   http://127.0.0.1:8787, or run \`baton up --local\` ... (bad_hub)` and `A hub address must be
   an http:// or https:// URL (got "ftp://x"). (bad_hub)`.
8. **`mcp-config --remote notaurl` printed a snippet with an invalid URL.** Now `--remote needs
   the gateway's URL, like https://hub.example/mcp (got "notaurl").`
9. **A missing `--repo` said "git is not installed or not on PATH."** (`execFile` reports a
   missing cwd as ENOENT) or raw `spawn ENOTDIR` when it was a file — for `ls`, `pull`,
   `digest`, `resume --list`, `export-handoff`; `handoff`/`resume` said "is not inside a git
   checkout." Now `${dir} does not exist.` / `${dir} is not a folder.` (local.ts `gitOut`,
   handoff.ts `repoDirIssue`).
10. **Missing input files gave raw ENOENT**: `push /nope` (`ENOENT: no such file or directory,
    stat ...`) and `handoff /nope` (`... open ...`). Now `File not found: /nope` (also the MCP
    publish path through `readUpload`) and `Note file not found: /nope`.
11. **`resume --hub X --local` with no handoff name silently resumed from this repository**
    (the `--local`/`--hub` contradiction was only checked when a name was given, because the
    no-name path short-circuited before `localMode()`). Now refused with or without a name.
12. **`--` did not end options for the `--from-session` rewrite**: `baton ack <id> --
    --from-session` recorded the note as `--from-session latest` (`withSessionDefault` rewrote
    after `--`). Now stops at `--`; `--from-session=` means `latest` too.

## Files

- `code/src/args.ts` (new): `withSessionDefault`, `cliArgError`.
- `code/src/cli.ts`: wrapped `parseArgs` (one-line error, exit 1), `--version`/`-V`,
  `versionFlag`, `waitFlag`, `forPeople` before `up`, port/`--for`/`--remote` validation,
  `resume` contradiction check, `Note file not found`, help lines.
- `code/src/client.ts`: hub address URL and scheme validation (`bad_hub`).
- `code/src/server.ts`: `readUpload` says `File not found: <path>` for ENOENT.
- `code/src/local.ts`, `code/src/handoff.ts`: `--repo` missing / not-a-folder messages.
- `code/test/cli-args.test.ts` (new): 14 tests.
- `README.md`, `code/README.md` (command list: `version`, `--wait` range), `CHANGELOG.md`.

## Gates (cache copy `~/.cache/vibe-r13/r39-baton-qa-cli`, Node 24.22.0, `heavy.sh baton`)

Run as one queued job (load 80–170; the job paused once at load >120, then resumed):

- `npm run build`: **exit 0** (backend, frontend, code, bundle-ui).
- `npm run typecheck`: **exit 0** — protocol, hub (src + tests), frontend (tsc, import boundaries ok,
  design tokens ok), agent (src + tests), `check-scripts: 42 scripts parse`.
- `npm test -w backend`: **110 pass, 0 fail**.
- `npm test -w frontend`: **83 pass, 0 fail**.
- `npm test -w code`: **827 pass, 0 fail, 0 cancelled, 0 skipped** (314.0 s; run after the build, so
  the CLI tests used `dist`; includes the 14 new `cli-args.test.ts` tests).
- `npm run check:pack`: **pass** — `baton-protocol` 4 files 4.4 KB; `baton-hub` 20 files 61.3 KB;
  `baton-agent` 145 files 664.4 KB; `check-version: ok (0.1.0)`.

Not run: the browser suites (`test:dom`, `test:app`, `test:ui`) and `npm run verify` as a whole
(no browser this round; the parts of the gate above are the same commands verify runs).

### Source-mode checks run while the shared heavy queue waited (load 110–266)

- `node --import tsx --test test/cli-args.test.ts` (with a resolve hook pointing `baton-hub` at
  `backend/src/index.ts`): **14/14 pass** (15.7 s).
- `test/export-handoff.test.ts` + `test/gc.test.ts`: **24/24 pass** (21.9 s).
- `node infra/check-scripts.mjs`: 42 scripts parse, exit 0.
