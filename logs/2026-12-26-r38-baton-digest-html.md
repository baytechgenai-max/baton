# 2026-12-26 round 38: the digest as a page you can open or send — `baton digest --html FILE` (branch `r38/baton-digest-html`)

`baton digest` (round 37) already prints the last N days of this folder as text, Markdown (`--md
FILE`) and JSON (`--json`). This round adds `--html FILE`: the same digest as one self-contained,
print-friendly HTML page you can open in a browser, print, or send to someone.

## What landed

- `code/src/digest.ts`:
  - `renderDigestHtml(report, { folder? })`: renders a `DigestReport` as one HTML page, reusing
    `escapeHtml` and the shared shell `htmlPage` from `report.ts` (the shell `baton report --html`
    uses): `<!doctype html>`, inline `<style>`, `@media print`, no scripts, no external requests,
    every text field escaped.
    - Title: `Baton digest: last N days` (the N of `--days`, singular for 1 day), with the folder's
      basename after an em dash when given (`Baton digest: last 7 days — app`).
    - Header (`<dl class="meta">`): `Folder` (when given; masked and capped with the same `clean`
      as every other name, so a home folder shows as `~`), `Period` (the window bounds in UTC, as
      the text digest prints them).
    - `Summary`: the four totals lines as text (`Handoffs published: 3 (1 waiting, 1 picked up, 1
      sent)`, `Sessions started: 2`, `Picked up: 1`, `Open now: 2 waiting`), plus the one-sentence
      note (`Nothing happened in the last N days.`) when the window is quiet.
    - `Handoffs published`: a table (Handoff with version and id, State, From, To, Published), the
      newest `publishedShown` (20) rows in report order, then `... and N more`; `No handoffs
      published.` when none.
    - `Agents active`: a table (Agent, Published, Picked up, Sessions started, Latest handoff), in
      report order; the latest cell is `<name> v<version> (<state>), <time> UTC` or `no handoff
      published`; `No agents active.` when none.
    - `Open now`: a list of the waiting handoffs shown (newest `openShown`, 5) and `... and N more`
      when the count is larger; `No handoffs waiting.` when none.
    - Every string is the report's already-masked, capped text (secrets as `***`, home folders as
      `~`), so the page says exactly what the text digest says; escaping happens at render time.
  - `DigestHtmlOptions` (`{ folder?: string }`).
- `code/src/report.ts`: the shared shell is now exported as `htmlPage(title, content)` (doctype,
  head, inline CSS, main) and used by both `renderReportHtml` and `renderDigestHtml`; `HTML_STYLE`
  gains table rules (and `tr { break-inside: avoid; }` for print). `baton report --html` output is
  unchanged apart from the added table CSS.
- `code/src/cli.ts`: `digest` accepts `--html FILE`: writes `renderDigestHtml(report, { folder:
  path.basename(repo) })`, creating parent directories as `--md` does. Stdout is still the text
  digest, or the JSON with `--json` (the file still gets the HTML page); `--md` and `--html` may
  be given together. Help block updated.
- `code/src/index.ts`: exports `renderDigestHtml`, `DigestHtmlOptions` and `htmlPage`.
- Docs: README intro sentence, `## Digest of the last N days` (example, `--html` paragraph), the CLI
  list block; `code/README.md` CLI line; CHANGELOG's `baton-agent` `baton digest` bullet; STATUS.md's
  round-38 row.
- `code/test/digest.test.ts` (+6 tests: 4 unit + 2 real CLI; the `--help` test now checks `--html`):
  - unit: the page is self-contained and print-friendly (doctype, meta, inline style, `@media
    print`, no `<script` / `<link` / `<img` / `href=` / `src=` / `url(` / external URL), with title,
    folder, period, totals, the handoffs published with states and ids, the agents table and the
    open-now list in the synthetic store; out-of-window and future handoffs absent; no folder row
    when no folder is given;
  - unit: escaping of a handoff name, sender, addressee and folder containing `<script>`, `<img>`,
    quotes and `&`: no raw `<script` or `<img`, every hostile string escaped, no URL;
  - unit: masking of a secret and `/Users/me` paths in name, sender, addressee and folder (`gh_***`,
    `~/notes.txt`, `@~/laptop`, `~/app`); published cap (20 rows + `... and 2 more`); open cap (5 +
    `... and 2 more`);
  - unit: empty period still renders the page with zeros, the one-sentence note and empty-section
    notes; an old waiting handoff still shows under `Open now`;
  - CLI: `--html FILE` writes the page (counts, Claude Code, Codex, handoff names, no old pickup),
    stdout still the text; `--html FILE --json` prints JSON to stdout and writes the same HTML;
    `--days 2` narrows the page; `--repo` from elsewhere names the folder `app`; an empty period
    writes a page with zeros;
  - CLI: `--html` in the masked store carries `gh_***`, `~/notes.txt`, `@~/laptop` and no secret
    or `/Users/me` path;
  - CLI: `--help` lists `[--html FILE]` and its description.

## Design notes

- **Same shell as `baton report --html`.** `htmlPage` was pulled out of `renderReportHtml` and
  exported; both pages share the doctype, head, inline CSS (plus table rules) and print rules, so
  the two HTML outputs look like the same document.
- **Same data, same masking.** `renderDigestHtml` only reads `DigestReport` (no new I/O, no new
  stored data); names, identities, agent labels and the folder are the masked, capped strings the
  text and JSON carry, and `escapeHtml` is applied at render time only.
- **No scripts, no requests.** Inline CSS only; no links, images, fonts or URLs; print rules avoid
  breaking table rows across pages.

## Gates (cache copy `~/.cache/vibe-r13/r38-baton-digest-html`, Node 24.22.0, `heavy.sh baton` / `nice -n 19`)

- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; import boundaries ok, design tokens ok, `check-scripts: 42
  scripts parse`).
- `node --import tsx --test test/digest.test.ts` (dist build): 17 pass, 0 fail (the 11 r37 tests
  + the 6 new HTML tests; all 17 passed in the full run too).
- `node --import tsx --test test/report.test.ts`: 8 pass, 0 fail (the shared `htmlPage` shell
  leaves the report output as it was).
- `npm test -w code` (first full run, build in place, machine load 100+: 768 tests, **755 pass,
  12 fail, 1 cancelled**): the 12 failures and the cancellation were load timeouts in files this
  round does not touch — `connect.test.ts` (the CLI test timed out after 120 s), `mcp.test.ts` (the
  hook's local hub did not answer within its timeout, cascading to 11 tests) and `status.test.ts`
  (`a hub that never answers is cut off after 2 s` took 12 s). Rerun alone at lower load:
  `node --import tsx --test test/connect.test.ts test/mcp.test.ts test/status.test.ts`: **254
  pass, 0 fail**. Every digest and report test passed in the full run.
- `npm run check:pack`: pass (`baton-agent` 135 files, 638.1 KB packed; `check-version: ok
  (0.1.0)`).
- `npm test -w frontend`: 83 pass, 0 fail.
- `npm test -w backend` (first run, load 100+): 107 tests, 103 pass, 4 file-level timeouts
  (`concurrency.test.ts`, `consistency.test.ts`, `review.test.ts`, `store-faults.test.ts` — files
  this round does not touch; backend is unchanged apart from the rebuilt dist). Rerun alone:
  `node --import tsx --test test/concurrency.test.ts test/consistency.test.ts test/review.test.ts
  test/store-faults.test.ts`: **20 pass, 0 fail**.

Two r37 digest CLI tests compared the output of two separate invocations (`--md` file vs earlier
stdout, and `--repo` from elsewhere vs stdout); under heavy load the minute in the window line
ticked between runs. They now compare through a small `withoutWindow` helper (the window's UTC
minute replaced by `<time>`), so they are not clock-boundary flaky; nothing else in those tests
changed.

## Not done / notes

- Local and CLI-only: no MCP tool, no web view, no hub change; not published.
- `--html` with `--json` keeps stdout as the JSON report (as `--md` already did); the page is only
  in the file.
