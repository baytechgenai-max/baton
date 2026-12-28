# 2026-12-28 round 48: fuzz/malformed-input hardening QA of the merged tree — MCP tools, readable handoff documents and import, gallery quick filters (branch `r48/baton-hardening-qa`)

Base: `main` `506acc8` (round-48 readable handoff documents and gallery quick filters merged).
Scope: no feature redesign. Probed the built server, CLI and gallery; fixed two real bugs with failing-first
tests; added the missing checks.

## What was probed

### 1. MCP tool handlers: 12 tools × malformed values, raw JSON-RPC over stdio and the HTTP gateway

Against the built `code/dist/mcp.js` (stdio) and `baton-mcp --http` with a scratch hub:

- 428 cases per transport: every tool with non-object `arguments` (null, `[]`, string, number, boolean, array,
  JSON text); every schema key of every tool with `null`, `[]`, `{}`, `0`, `-1`, `1e20`, `true`, wrong-typed
  strings/arrays/objects; 10 hostile strings (ANSI escape, NUL, CRLF/newline, `../../etc/passwd`, `<script>`,
  quotes/backslashes, `$(rm -rf /) ; \`id\``, an `sk-…` token, bidi/zero-width, emoji); 5000- and 300-char
  strings; missing required keys; unknown keys; `__proto__` / `constructor` payloads; over-limit fields; bad
  option pairs (`code_from` without a checkout, `from_session` without `code_from`, `prompts` without
  `from_session`, `path` + `code_from`, `path` + `from_session`, `prompts: false`); `limit` 0/-1/201/1e20/1.5;
  `wait_seconds` 31/-1/1.5/"30"; `version`/`max_bytes` 0/-1/1.5/1e20; `branch` with spaces / leading `-` / `..`;
  `format` unknown/upper-case; `save_to` an existing directory or file; ids `art_`, `lh_`, 60-char, `../…`.
- Edge probe: deep nesting 1,000 / 20,000 / 200,000 in `arguments`, in unknown fields and in `params`; extreme
  numbers (`Number.MAX_SAFE_INTEGER`, 2^31, 2^32, `-0`, `1e-7`); ids `null`/object/array/float/bool/1e20/5000-char
  string/empty/unicode; lone surrogates; NUL and newline in template names; NUL/empty paths through `save_to`,
  `path`, `code_from`, `repo`; `/dev/null`, a directory, a deep missing folder; duplicate JSON keys; escaped
  unicode names; `resources/read` with a traversal-looking URI; `resources/list`; notifications
  (`cancelled`, `progress`, `roots/list_changed`); `tools/list`.

Result: **no crash, hang, stack trace, leak or prototype pollution.** Every case got a JSON-RPC error or a
`result` with `isError: true` and `Input validation error: …` / `Baton error: …`. 72 calls succeeded: exactly
the well-typed values and the stripped unknown keys (publishing with an unknown key is a normal publish).
Two rough edges, left as they are (limits below): a caller's own `ref`/`id`/`name` is echoed in the error text
with its control characters (ANSI, NUL) — only the caller's input, never a hub-stored name (the hub's name
rule excludes them); a `save_to` that is a directory or holds a NUL gives Node's raw message (`EISDIR: …`,
`The argument 'path' must be … without null bytes`) inside `Baton error: …`.

### 2. Round-48 CLI / import paths: `baton export-handoff`, `baton import`, `baton templates` / `template`

121 checks against the built `code/dist/cli.js` in a scratch HOME and git repositories:

- `baton import FILE.md|.html`: truncated at 9 offsets (start, in markers, in payload, in multi-byte text),
  end marker cut by 5/15/25/35 bytes, fake begin after the end marker, fake end before the payload, two begins
  with one end, nested `<!-- <!-- <!--`, a 200 KB comment, markers not alone on their line, CR-only line
  endings, CRLF copies, BOM (document and JSON), garbled / empty / array / null payloads, a `__proto__`
  payload, invalid UTF-8 in the prose (accepted, export unchanged) and in the payload (refused), UTF-16,
  17 MB and 3 MB documents, a plain note mentioning the marker, an unrelated JSON naming the marker, a
  tampered payload, trailing spaces on a marker line, mixed CRLF, control characters in the label.
- `baton import` argument shapes: `-- <file named --md>`, `./--md`, missing file, directory, no args, a foreign
  option, a missing `--repo`, a `--repo` that is not a repository.
- `export-handoff` flag conflicts: `--md`+`--html`, `--out`+`--md`, `--out`+`--html`, all three, empty values
  (`--md=`, `--md ""`), missing values, another command's option, unknown name, `--version` 0/-1/abc/1.5/1e20/
  99999999999999999999/empty/1e309, `--md` a directory or under a file, `--repo` missing / not a repo, extra
  positionals, `--json` with `--md`.
- `baton templates` / `template`: extra args, `--out`, no name, two names, unknown, empty, 40/41 chars,
  `sk-…` (masked), ANSI/NUL/newline names, spaces, `-- --force`, `-f` without `--out`, `--out` empty / a
  directory / under a file, a foreign option, an existing file with and without `-f`.
- HTML safety invariants on the exported hostile document (name, from, to, message, branch, content holding
  `<script>`, `<img onerror>`, `<svg onload>`, `javascript:`/`vbscript:`/`data:`/protocol-relative/quote-breaking
  links, raw HTML in tables/quotes/lists/fences, 5000 `[`, NUL-digit placeholders): tags, event attributes,
  `href` schemes, `rel`, comment closers, `--` in the payload.

### 3. Browser / visual / a11y on the merged tree (Playwright Chromium under `lockf`)

- The three committed suites: gallery DOM, web UI e2e, MCP App e2e (all pass, see numbers).
- A DOM probe (not committed) plus a new committed DOM test: quick-filter bar contrast in light and dark at
  390 px and 1200 px (WCAG AA, computed colours alpha-composited over the page): 20 text nodes, minimum
  **4.83:1** light, **6.71:1** dark. Roles: the bar `group` "Quick filters", three sub-groups "Filter by
  status/kind/tag", chips are `<button type="button" aria-pressed>` named `Label, N artifact(s)`, the live
  count `role="status" aria-live="polite"`, Clear filters hidden at rest. Keyboard: Tab reaches the chips in
  visual order, a focused chip draws a 2 px accent outline in both schemes, Enter toggles in place and focus
  stays on the chip; the pressed chip's border takes the accent colour. Hostile URL parameters
  (`?state=<script>`, `?tag="><img …>`, a 500-char tag, repeated `tag`/`state`/`kind`, mixed case) are dropped
  or normalised to `plan`, no script ran, no console error; the web page loaded with those parameters plus
  repeated ones ends with no chip and no error.
- Handoff HTML document at 390 px: measured before/after (see bugs).

## What broke (and was fixed)

1. **Stored XSS in the exported HTML handoff (`baton export-handoff --html`).** The two marker lines
   (`<!-- baton-handoff-export:begin -->`, `<!-- baton-handoff-export:end -->`) are each a *complete* HTML
   comment, so the export JSON between them is page text to a browser, not a comment. `embedPayload` only
   escaped `--`, so a handoff whose masked content (note, session brief, code state, patches) held `<script>`,
   `<img onerror>` or `<svg onload>` had those parsed as live markup: the hostile probe document parsed
   **6 `<script>` elements, `<img onerror>` and `<svg onload>`** between the markers, while the visible page
   above them was correctly escaped. Opening a teammate's exported `.html` would run it.
   Fix (`code/src/export-readable.ts`, `embedPayload`): also write `<`, `>` and `&` as `\u003c`, `\u003e` and
   `\u0026` (valid JSON that reads back unchanged; the checksum is over the object, so imports and the
   round-trip do not change). The block can no longer form a tag, a comment or an entity in the HTML page or
   in a Markdown renderer. Measured after: 0 `<script>`, 0 `<img>`, 0 `<svg>`, 0 dialogs, 0 page errors when
   the hostile document is opened; 4 anchors, all `http(s)` / `mailto`.
   Size check (`code/src/export-handoff.ts`, `parseHandoffExport`): the embedded payload is measured with its
   six-character escapes counted as the one character they stand for, so an export at the 2 MB limit still
   imports from a document (tested: a 1,000,000-char `<`-heavy export whose embedded block is > 2 MB as
   written, JSON export < 2 MB, round-trips from both `.md` and `.html`; a payload really over 2 MB is still
   refused).

2. **`baton import` skipped the readable-document size check.** The CLI read the file with `readFile` and
   called `parseHandoffExport` directly, while `readHandoffExportFile` (library) and the README hold a plain
   JSON export to 2 MB and a readable document to 16 MB. A 20 MB `.md` whose kind marker sat in the first
   4 KB imported through the CLI (and the whole file was read into memory first); the library refused the
   same file. Fix (`code/src/cli.ts`): the import path calls `readHandoffExportFile(source)`, so both limits
   apply before the file is read. Measured after: 20 MB refused with `The handoff export is too large
   (… bytes; the limit is 2097152 bytes, or 16777216 bytes for a readable document)`, nothing imported.

3. **Visual: the exported HTML page scrolled sideways on a phone.** At 390 px the document was 612 px wide
   (`scrollWidth` 612 > 390, `main` 592): the bare export JSON text after the footer cannot wrap. Fix: the
   HTML page keeps the export block in `<div class="export" hidden>` (it is for `baton import`, not the
   reader — matching the round-48 design note that it is inert and not shown) and `main { overflow-wrap:
   anywhere; }` in the page's own style wraps long unbroken words in the visible content (a 500-char token in
   a paragraph, a table cell and a code span). The footer shows `` `baton export-handoff` `` as
   `<code>baton export-handoff</code>` instead of literal backticks. Measured after: 390 px `scrollWidth`
   390 in screen and print media, no element past the viewport, payload not rendered (`innerText` ends at the
   footer).

Tests added (failing first; the four export tests failed on the pre-fix source and pass after):

- `code/test/export-readable.test.ts`: whole-page no-script/no-image/no-svg and "payload holds no HTML-significant
  character" assertions in the escaping test; hidden wrapper + footer + wrap rule in the HTML test; the 2 MB
  embedded-block / 6 MB document round-trip test; the CLI 16 MB refusal test.
- `code/test/mcp-resilience.test.ts`: two tests — the 215-case malformed-value matrix in process (clean
  refusals, no stack, no prototype pollution, the session still answers) and the raw-stdio / HTTP-gateway
  slice (12 tools: wrong type, over-limit string, `arguments: null`, unknown method, `__proto__`/`constructor`
  tool names, batch, truncated JSON; the gateway 4 MB cap stays a clean 413; health and `baton_space` after).
- `frontend/e2e/gallery.dom.mjs`: quick-filter bar contrast in light and dark at 390 and 1200 px, focus ring
  and in-place toggle on a chip.
- `frontend/test/route.test.ts`: hostile and repeated `state`/`kind`/`tag` parameters dropped or first-wins.

Docs: `README.md` (marker paragraph: escaping, hidden block, wrapping), `CHANGELOG.md` (round-48 hardening
bullet), `STATUS.md` (top entry, Last updated, Recent changes), this log.

## Gates (worktree, Node 20.19.4, via `sh ~/.cache/vibe-r13/heavy.sh baton …`)

- `npm run build`: exit 0 (`frontend/dist/index.html` 69,390 B; `mcp-app.html` 294,830 B; bundled into
  `backend/dist/ui` and `code/dist/ui`).
- `npm run typecheck`: exit 0 — `check-scripts: 42 scripts parse`, `import boundaries: ok`, `design tokens:
  ok (18 colour tokens, 52 --baton-* names, 20 text pairs at 4.5:1 and the focus ring at 3:1 in 3 themes)`.
- `npm test -w backend`: **133 / 133**.
- `npm test -w frontend`: **101 / 101**.
- `npm test -w code`: **947 tests, 944 pass, 0 fail, 3 skipped** (Node 20 zstd/sqlite skips; 200 s). Before:
  943 (940 pass); +2 in `export-readable.test.ts`, +2 in `mcp-resilience.test.ts`.
- Browser suites under `lockf` with Playwright Chromium (the tree's launch lines temporarily switched from
  `channel: 'chrome'` to Playwright Chromium with `--use-mock-keychain --password-store=basic`, restored
  before commit; this Mac's Chrome.app is empty): gallery DOM **16 / 16** (+1), web UI e2e **ok**, MCP App
  e2e **ok (12 tool calls through the host)**.
- `npm run check:pack`: ok — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files 69.2 KB, `baton-agent`
  163 files 739.1 KB packed; `check-version: ok (0.1.0)`.
- `npm run release:rehearse`: pass — tarballs install offline, `baton --help`, hub UI served (67.7 KB),
  `baton init/push/pull` round-trip, `baton-mcp` tools/list (12 tools) and `baton_fetch`, consumer typecheck.

## Limits (not changed)

- Error text echoes the caller's own `ref`/`id`/`name` as sent, control characters included (ANSI, NUL); names
  stored on the hub cannot hold them (the hub's name rule). `save_to` a directory or with a NUL byte returns
  Node's raw message inside `Baton error: …` (no stack).
- MCP `arguments: null` is refused for tools with required fields and read as no arguments for tools whose
  fields are all optional (`baton_space`, `baton_list`, `baton_inbox`, `baton_template`, `baton_gallery`).
- The gateway's 4 MB body cap still applies before tool validation (a 25 MB inline publish over HTTP is 413;
  the exact boundary is pinned in the round-47 tests).
- `baton import a b` and `export-handoff <ref> extra` ignore extra positional arguments; `export-handoff <id>
  --version N` ignores the version (an id picks exactly that handoff, as the README says).
- The exported `.md` still shows the export JSON as text at its end (escaped, so inert); only the HTML page
  hides it.
- The HTML payload's escaping grows it (up to 6× for `<`, `>`, `&`, `-`); the 16 MB document cap covers a
  legal 2 MB export, and the embedded block is measured un-escaped for the 2 MB rule.
- Gallery quick filters still narrow the list in hand (the newest page); the hostile-parameter checks cover the
  route and the chip bar, not a hub round-trip (none is made for quick filters).
- The MCP matrix tests run in process against the real hub and over the real stdio / HTTP paths; the hub-call
  spy tests from round 47 still cover "refused before any hub call" for `baton_publish` options.
