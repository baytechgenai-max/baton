# 2026-12-28 round 49: security & parser hardening — audit and fuzz of the handoff, export, archive, bundle, hub and session parsers (branch `r49/baton-security`)

Base: `main` `3a24ee7` (round-47/48 work merged: readable handoff documents `export-handoff --md/--html`
and `baton import` of them, `baton archive export/import`, bundles, templates, the 12 MCP tools, the hub
store and the CLI loaders). Scope: no feature redesign. Probed every item of the security slice, fixed six
real bugs with failing-first regression tests, and recorded what held.

## What was probed

1. **Stored XSS / injection.** `markdownToHtml` (code/src/export-readable.ts) and the `htmlPage` shell
   (report.ts) with 37 hostile inputs × 2 option sets (raw `<script>`, `<img onerror>`, `"><svg onload>`,
   `javascript:` / `data:` / `vbscript:` / whitespace-split / quote-breaking links, autolinks, image
   syntax, raw HTML in tables, quotes, lists and code fences, nested emphasis, comment markers, CDATA,
   bidi controls, NUL, CRLF, fake begin/end markers, `\u0000N\u0000` placeholder collisions): output
   parsed for every tag and attribute — only the allowed element set, `a[href]` http(s)/mailto only,
   `rel`, `code.language-*`, heading ids; zero `<script>`, `<img>`, `<svg>`, event attributes; full
   `renderHandoffHtml` / `renderHandoffMarkdown` with a hostile record (name, from, to, message, branch,
   sent hub/id): 0 scripts, 0 images, 2 comment closers, 1 safe href. `renderReportHtml`,
   `renderDigestHtml`: every field `esc()`d. Frontend (web UI, MCP App, share page, landing, gallery
   routes): `innerHTML` / `outerHTML` / `document.write` / `eval` absent; `el()` builds DOM with
   `append(text)` and `setAttribute`; links go through `safeUrl` (http/https/mailto) or `isExternalLink`;
   HTML/SVG preview is an `iframe sandbox=""` (`srcdoc`, SVG as `data:` in `<img>`); download names are a
   basename; hub raw responses are `text/plain` (JSON as `application/json`) with `CSP: sandbox;
   default-src 'none'` + `nosniff` + `Content-Disposition` filename sanitised; the hub UI has its own CSP.
   Template output is static built-in text. **No XSS hole found.**
2. **Prototype pollution.** `__proto__` / `constructor` / `prototype` in handoff exports, archives,
   bundles, MCP arguments (the round-48 215-case matrix), `space.json`, `log.jsonl` (store replay uses
   `Map`s; names in a `names` record go to a `Map`), route/URL params (validated against fixed lists),
   `config.json` (spread copies are own data properties), TOML/JSONC splices in `mcp-config` (fixed keys,
   `hasOwnProperty` compare). **One real bug:** the VS Code chat-log replay.
3. **Path traversal / symlink escape.** Archive entries and artifact names (`..`, empty segments, leading
   `/`, `\`, `.`, trailing `/`, duplicates, case) are refused by both archive and hub name rules; bundle
   files and session ids are sha256-hashed (`bundleFile`); handoff ids match `lh_<base36>_<hex6>`;
   `.git/baton/handoffs/<id>.{json,md}` and `.git/baton/sessions/*.baton.json` use validated/hashed
   names; `pull --out`, `export-handoff --out|--md|--html`, `export --out`, `template --out` write only to
   the path the user named (created with the CLI's plain-words error). `baton resume`'s git calls:
   `state.base` is validated hex (no option injection), `state.skipped` goes through
   `:(exclude,literal)` pathspecs, `git apply`/`am` get the patches on stdin. **One real bug:** brief
   writers and `.git/baton` followed symbolic links.
4. **ReDoS.** Every regex literal and `new RegExp` in `code/src` and `backend/src` listed and the
   suspicious ones timed on adversarial inputs (1 MB scale): markdown emphasis / code spans / tables /
   lists / block quotes, mask rules (1 MB linear test), session parser heads, lint and todo patterns,
   CLI arg parsers. **Two real bugs:** the handoff/brief header regex (quadratic) and `markdownToHtml`'s
   link scan (quadratic). Everything else was linear or anchored single-start.
5. **Unbounded allocations / deep JSON.** Import paths go through `stat` size checks before reading
   (handoff export 2 MB / readable 16 MB, bundle 2 MB, archive 128 MB, decoded blobs 64 MB); archive
   base64 canonical and byte-counted; hub body capped before parsing; `zod` bounds on MCP inputs.
   **One real bug:** a value nested 50,000 deep overflowed the stack in the checksum (`canonicalJson`)
   and in the `format` error message (`JSON.stringify`).
6. **Secret redaction.** `maskSecrets` corpus of 40+ secret shapes through `maskSecrets`, and through
   `makeHandoffExport` + both readable renderers (mask count, `ghp_***`, `~/…`, no `LEAKS`), template
   unknown-name masking, CLI error text (no stack traces: `main().catch` prints `err.message` only;
   `doctor` redacts; `stats` carries counts only; `archive` is documented as not masked). **One real
   gap:** several common token formats had no rule.

## What broke (and was fixed)

1. **Prototype pollution and list stretching from a VS Code chat log (code/src/vscode-session.ts,
   `replayChatLog`).** The `.jsonl` log (`{kind:1,k:[path],v}`, `{kind:2,...,i}`) was replayed with
   `at = at[key[i]]` and `at[last] = v`: a log line with `k: ["__proto__","polluted"]` (or
   `["constructor","prototype",…]`) wrote to `Object.prototype` (confirmed: `({}).polluted === 'pwned'`
   after replaying a 2-line log), and `{kind:2,k:["requests"],i:1000000000,v:[]}` set `requests.length`
   to a billion, which `parseVscodeSession` then iterates (`arr(requests).map(...)`). Fix: path steps
   must be own properties and never `__proto__`/`constructor`/`prototype`; a non-object container or
   non-index array key is skipped; a push's cut `i` only applies when `0 <= i <= list.length` (shortens,
   never stretches). Regression test in `code/test/vscode-session.test.ts` (failing first: 5 prototype
   keys polluted, length 0 → 1e9).
2. **Quadratic handoff/brief header scan (code/src/handoff.ts `headerState`, code/src/brief.ts
   `parseBrief`).** `new RegExp('<!-- MARK (\\{.*?\\}) -->')` rescanned to the end of the text from every
   marker-looking line: a 896 KB handoff of `<!-- baton-handoff:v1 {` lines and `-- x ` took **13.8 s**
   (336 KB took 5.9 s); `baton resume` / `handoffNote` / `lint` / `todo` parse imported handoff content
   (up to 1,000,000 chars). Fix: `headerJson(md, marker)` scans with `indexOf` once from left to right,
   same semantics (first marker followed by `{`, its `} -->` on the same line, else the next marker).
   Tests in `code/test/handoff.test.ts`: 336 KB hostile text < 750 ms of CPU (failing first at 5,884 ms),
   plus header edge cases.
3. **Quadratic link scan in `markdownToHtml` (code/src/export-readable.ts).** Each `[a](` with no `)`
   after it ran `s.indexOf(')', close + 2)` to the end of the text: `'[a]('.repeat(250_000)` (1,000,000
   chars, the export content cap) took **10.5 s**. Fix: cache the next `)` (starts only move forward;
   `-1` means none left). Differential fuzz against the old renderer on 40,000 random 1–24-char strings
   over `[]()https:/x.mn\`*_~\t ` — 0 differences. Test in `code/test/export-readable.test.ts` (failing
   first at 10,547 ms, now milliseconds).
4. **Deep JSON crashed the checksum with `RangeError` (code/src/bundle.ts, archive.ts, export-handoff.ts,
   bundle-tags.ts).** `parseSpaceArchive`, `parseBundle` and `parseHandoffExport` checksum the raw parsed
   value before validating fields; a value nested 50,000 deep (only ~100 KB) made the recursive
   `canonicalJson` throw `RangeError: Maximum call stack size exceeded` (an uncaught non-Error-style
   crash from `baton import`, `baton archive import`, `baton verify`, `baton compare`, `baton tags`), and
   a deep `format` value overflowed `JSON.stringify(raw.format)` in the error message. Fix:
   `canonicalJson(value, depth)` caps nesting at 128 (`CANONICAL_JSON_MAX_DEPTH`) with a plain error;
   the three parsers wrap the checksum so it reads `Invalid handoff bundle: the value is nested too
   deeply to checksum (more than 128 levels).`; `shownValue()` names a non-scalar value by type
   (`(got an array)`), keeps short JSON as before (`(got "nope")`) and caps long ones at 80 chars. Tests
   in `code/test/archive.test.ts`, `code/test/bundle.test.ts`, `code/test/export-handoff.test.ts`
   (failing first with `RangeError`).
5. **Symbolic links inside the checkout were written through by `baton resume` / `baton brief --write` /
   MCP `baton_resume`, and `.git/baton` could be a link (code/src/handoff.ts, code/src/local.ts).** All
   30 brief writers (`writeCursorRule`, `writeGeminiContext`, `writeOpenCodeInstructions`,
   `writeCopilotInstructions`, `writeClineRules`, `writeRooRules`, `writeContinueRules`,
   `writeZedRules`, `writeGooseHints`, `writeQwenContext`, `writeCrushContext`, `writeKimiContext`,
   `writeCodebuffContext`, `writeCodewhaleContext`, `writeAmazonQRules`, `writeFreehandContext`,
   `writeForgeContext`, `writeOpenHandsContext`, `writeVibeContext`, `writeDeepCodeContext`,
   `writeOmpContext`, `writeDroidContext`, `writeJcodeContext`, `writePiContext`, `writeJanusContext`,
   `writeReasonixContext`, `writeQoderRules`/`writeQoderContext`/`writeQoderCNContext`,
   `writeDevinContext`, `writeAiderHandoff`) called `mkdir(dirname)` + `writeFile`: a repository with a
   linked `.cursor -> /outside`, a dangling `AGENTS.md -> /outside/x`, a linked `.baton -> /outside` or
   a linked `opencode.json` made the brief land outside the checkout (confirmed: `.cursor` symlink wrote
   `outside/rules/baton-handoff.mdc`; `AGENTS.md` dangling symlink wrote `outside/agents-target.md`).
   Fix: `writeInRepo(repo, file, body)` — every path part from the repo top down is `lstat`ed; a symbolic
   link or a file-where-a-folder-belongs is refused (`<rel> is a symbolic link; Baton does not write
   through a link out of the repository. The brief is printed below instead.`), and the folder is made
   only after the check (the old pre-`writeFile` `mkdir` calls, which created `outside/rules` before the
   write, are gone). `localDir()` refuses a symlinked `.git/baton` or `.git/baton/handoffs` (so handoffs,
   bundles, exports and imported sessions stay inside `.git`). Tests in `code/test/handoff.test.ts` and
   `code/test/local-handoff.test.ts` (failing first: nothing rejected, files written outside).
6. **A code-state header of the wrong shape reached `resumeHandoff` as a raw `TypeError` (code/src/handoff.ts,
   `headerState`).** `headerState` checked only `v === 1` and the hex `base`; a hand-edited or hostile
   header missing `skipped` (or with `skipped: "nope"`, or `commits: "0"`) parsed as a code state, and
   then `baton resume` (local store or hub) failed inside `snapshot()` with `TypeError: Cannot read
   properties of undefined (reading 'map')` / `exclude.map is not a function` instead of a clean
   message. Fix: `wholeState()` requires the whole shape `captureCodeState` writes (`hasTable` fields,
   string `head`, whole `commits` >= 0, string arrays `files`/`skipped`); otherwise `parseHandoff` is
   null and `baton resume` says the handoff carries no code state. Test in
   `code/test/local-handoff.test.ts` (failing first: `TypeError`); `code/test/doctor.test.ts`'s
   `goodMarkdown` fixture, a bare `{ v, base }` header, now carries a whole code state.
7. **Masking coverage (code/src/mask.ts).** Added linear rules for Slack app-level tokens (`xapp-<n>-A…`,
   shape-checked so `xapp-server-configuration` is left alone), Stripe webhook secrets (`whsec_`),
   DigitalOcean (`dop_v1_`, 64 hex), Shopify (`shpat_`/`shpca_`/`shppa_`/`shpss_` + 32 hex, prefix
   kept), PyPI (`pypi-`), Groq (`gsk_`), Supabase (`sbp_`, 40+ hex) and Linear (`lin_api_`) keys. Test in
   `code/test/mask.test.ts` (+ false-positive prose cases); the 1 MB linear mask test still passes.

## What held (no change)

- Readable handoff HTML/Markdown renderer escaping and the closed tag set (37 hostile inputs ×2),
  removed `<script>`/`<img>`/`<svg>`, safe links, two comment closers, inert embedded payload.
- Frontend DOM building (no HTML sinks), `safeUrl`/`isExternalLink` allowlists, sandboxed preview iframe,
  hub raw `text/plain` + sandbox CSP + sanitised `Content-Disposition`, hub UI CSP.
- Archive/bundle/handoff id and name validation, checksum ordering, blob hashing, base64 canonical check,
  file size gates before `readFile` (handoff export 2 MB / 16 MB, bundle 2 MB, archive 128 MB, contract
  in `parseSpaceArchive` 128 MB text cap and 64 MB decoded blobs).
- All other regexes tested (markdown emphasis/code/tables/lists/quotes, mask, session heads, lint/todo,
  CLI args) on adversarial inputs stayed linear; Store replay/activity/compaction use `Map`s and
  validated fields; MCP argument matrix from round 48 still clean.

## Limits (not changed)

- `baton handoff <note-file>` / stdin reads the note file with `readFile` and no size cap (it is the
  user's own CLI input; the hub's 25 MB artifact cap and `MAX_PATCH_BYTES` 5 MB still bound what is sent).
- `baton resume` applies the sender's patches with `git apply` / `git am`; a patch that creates a symlink
  is git's own behaviour (the brief writers never write through one now). `git apply` runs with the
  worktree root as cwd.
- `baton pull --out` / `export --out` / `export-handoff --out` / `template --out` still follow a symlink
  at the path the user names (that path is the user's choice, not data from a handoff).
- Other agents' session logs are parsed as JSON/JSONL data (no mutation log); only VS Code's chat log replays
  paths, and that replay is now guarded.
- Masking is still best effort: a password with no telltale shape or secret-like name is not caught; the
  new rules cover the listed prefixes only (e.g. a Resend `re_` key is too short a prefix to mask safely).
- The exported `.md` still shows the embedded export JSON as text at its end (escaped, inert; round 48).
- Archive exports remain unmasked by design (documented backup format).

## Tests added (+10, failing first)

- `code/test/vscode-session.test.ts` +1: hostile log (`__proto__`, `constructor.prototype`, `prototype`,
  own-check traversal, `i` past the end, `length` on an array) leaves `Object.prototype` untouched and
  the list unstretched while later ordinary lines still replay.
- `code/test/handoff.test.ts` +2: `parseHandoff`/`parseBrief` linear on 336 KB of hostile markers
  (< 750 ms; was 5.9 s) and headers still parse; brief writers refuse `.cursor`, dangling `AGENTS.md`
  and `.baton` links and write nothing outside.
- `code/test/export-readable.test.ts` +1: `markdownToHtml` linear on 1,000,000 chars of `[a](` (< 1 s of
  CPU, measured with `process.cpuUsage`, as the frontend render-budget test does; was 10.5 s), output
  unchanged, a real link after the run still renders.
- `code/test/archive.test.ts`, `code/test/bundle.test.ts`, `code/test/export-handoff.test.ts` +1 each:
  50,000-deep JSON gives a clean `Invalid …` error (no `RangeError`), deep `format` named as `an array`,
  short wrong format still `(got "…")`.
- `code/test/local-handoff.test.ts` +2: symlinked `.git/baton` and `.git/baton/handoffs` refused,
  nothing written outside; a handoff whose code-state header has a missing/wrong-typed field is refused
  as carrying no code state (was a raw `TypeError`).
- `code/test/mask.test.ts` +1: eight new token formats masked, near-prefix prose untouched.

## Gates (worktree, Node 20.19.4, via `sh ~/.cache/vibe-r13/heavy.sh baton …`, one at a time)

- `npm run build`: exit 0 (`frontend/dist/index.html` 69,390 B, `mcp-app.html` 294,830 B; bundled into
  `backend/dist/ui` and `code/dist/ui`).
- `npm run typecheck`: exit 0 (`check-scripts: 42 scripts parse`, `import boundaries: ok`, `design tokens:
  ok (18 colour tokens, 52 --baton-* names, 20 text pairs at 4.5:1 and the focus ring at 3:1 in 3 themes)`).
- `npm test -w code`: **957 tests: 951 pass, 2 fail, 1 cancelled, 3 skipped** on the full run under the owner's
  Dota 2 load (one CLI child took 9 s; the run took 39 min). None of the three non-passes is a product bug:
  (a) the new `export-readable.test.ts` linearity test measured wall time and took 3.1 s under load — it now
  measures `process.cpuUsage()` (CPU time); re-run: `export-readable.test.ts` 17/17, `handoff.test.ts` 18/18;
  (b) `connect.test.ts`'s CLI `--write` test hit its 5-minute timeout under load — standalone 229/229 pass;
  (c) `http.test.ts`'s gateway concurrency test — standalone 5/5 pass. The run before it (same sources;
  `doctor.test.ts`'s fixture was updated mid-run) was 957: 952 pass, 1 fail (the same connect timeout),
  1 cancelled (doctor; `doctor.test.ts` 14/14 pass after the fixture). Expected on an idle machine: 957
  tests, 954 pass / 3 skipped.
- `npm test -w backend`: **133/133** pass.
- `npm test -w frontend`: **101/101** pass.
- `npm run check:pack`: pass — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files 69.2 KB, `baton-agent` 163
  files 742.4 KB packed (2785.9 KB unpacked); `check-version: ok (0.1.0)`.
- `npm run release:rehearse`: pass — the three tarballs install offline (21 packages, 2.2 s); `baton --help`,
  `baton-hub --help`, web UI 67.7 KB, `baton init/push/pull` round-trip, `baton-mcp` 12 tools and
  `baton_fetch`, `baton up`, consumer typecheck; packaging checks passed.
- Browser suites: not run (no frontend source or template changed; this Mac's Google Chrome.app is empty
  and the round-48 Chrome suites pass only under `lockf` with Playwright Chromium; untouched here).
