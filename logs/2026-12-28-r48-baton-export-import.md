# 2026-12-28 round 48: readable handoff documents — `baton export-handoff --md` / `--html` with `baton import` reading them back (branch `r48/baton-export-import`)

## Why this gap

Baton already moved a handoff between people and machines as JSON: `baton export` / `baton import`
(session bundle), `baton export-handoff` / `baton import` (`baton-handoff-export` v1: one record,
masked markdown content, sha256 checksum), `baton archive export` / `import`. Everything was JSON
only: a person on the receiving end (a teammate reading it in a chat client, a PR description, a
browser or a printout) had no way to read a handoff without a JSON viewer. Of the candidates in
the theme (readable Markdown/HTML of a handoff, CSV/JSON list of local handoffs, Markdown that
imports back), the tight pair chosen is:

- **`baton export-handoff --md FILE`** and **`--html FILE`**: the SAME export rendered as a document
  a person can read — Markdown, or one self-contained print-friendly HTML page; and
- **`baton import FILE.md` / `FILE.html`**: the document carries the export JSON itself at its end,
  so importing a `.md` or `.html` is a true round-trip to the same handoff in another repository's
  store, with the same checksum and field checks as the `.json`.

Why this one: it keeps ONE source of truth (both documents render the export object
`makeHandoffExport` already masks and checksums; nothing re-masks or re-derives data), it is
user-visible depth (a readable artifact + a real round-trip), it adds no MCP tool (still 12) and no
new format version (the JSON stays `baton-handoff-export` v1; the document is a carrier for it).

## What landed

- `code/src/export-handoff.ts`:
  - `HANDOFF_DOC_MARKER = 'baton-handoff-document:v1'`, `HANDOFF_DOC_KIND = 'baton-handoff-document'`,
    `HANDOFF_DOC_BEGIN = '<!-- baton-handoff-export:begin -->'`, `HANDOFF_DOC_END =
    '<!-- baton-handoff-export:end -->'`; `HANDOFF_EXPORT_LIMITS.readableBytes = 16 MB`.
  - `extractHandoffExportPayload(text)`: the export JSON embedded in a readable document, or
    `undefined`. Markers must be alone on their line; the LAST begin-marker line wins (marker text
    quoted in the handoff content cannot hide the real block); a begin marker with no end marker
    after it throws (`... the embedded handoff export block is not complete ...`).
  - `parseHandoffExport(text)`: if the text holds an embedded block, that payload is parsed and
    validated exactly like a `.json` file (2 MB payload limit, format, version, sha256 checksum,
    every record field and cap). Plain JSON behaves as before, and its invalid-JSON message now
    adds "It holds no embedded handoff export block (...)" (the old sentence `Not a handoff
    export: the file is not valid JSON.` is unchanged). A document around a valid payload has no
    size limit here; the payload does.
  - `readHandoffExportFile(file)`: reads a `.json` export or a readable `.md` / `.html` document;
    plain JSON over 2 MB is refused as before, a readable document up to 16 MB.
  - `renderExportHandoff(exp, { file, bytes, format? })`: `format: 'md' | 'html'` names the readable
    format in the summary (`Markdown, baton-handoff-export v1 embedded` / `HTML, ...`) and changes
    the last line to `read it as it is; it still imports:  baton import FILE   then   baton resume
    NAME` (Markdown) or `open it in a browser, or print it from there; it still imports: ...` (HTML);
    the default JSON summary is unchanged.
- `code/src/export-readable.ts` (new):
  - `renderHandoffMarkdown(exp)`: `# Handoff: \`<name>\` (v<version>)`, the document marker comment,
    a list of fields (State, From, To?, Message?, Created, Picked up? / Pickup note?, Sent?, Branch,
    Tree, Handoff id, Exported — the masked count and checksum short), the content verbatim under
    `## Handoff`, a `## Import` paragraph, a footer, then the export JSON between the two markers.
    Free text goes on one list line (a leading `#`, `-`, `>` or `1.` in a message is escaped);
    names / addressees / branch / ids are code spans that survive backticks in them.
  - `embedPayload(exp)`: pretty JSON with `--` written as `-\u002d` (valid JSON, reads back as
    `--`), so the payload can never contain `-->` and end the comment early.
  - `renderHandoffHtml(exp)`: the shared `htmlPage` shell (`report.ts`: inline CSS, no scripts, no
    external requests, print rules) plus a `<meta name="baton-handoff-document" content="v1">`, a
    header `<dl>` of the same fields (each value escaped; code values in `<code>`), the content
    rendered by `markdownToHtml(content, { headingOffset: 1, headingIds: true })`, the Import
    paragraph, a footer, then the export JSON between the markers (inside the `<main>`, after the
    footer). Hostile content in the name / message / content is escaped; the embedded JSON sits
    inert in the comment and the page has exactly two `-->` closers.
  - `markdownToHtml(md, { headingOffset?, headingIds?, depth? })`: a small closed renderer, linear
    in the input (link scan with a cached next `]`, table-separator and rule checks as scanners,
    block quotes capped at 8 levels): ATX headings (offset, capped at h6, optional ids), paragraphs,
    fenced code (`` ` `` / `~`, escaped, language class), block quotes, horizontal rules, pipe tables
    (empty header cells included; `\|` stays in the cell), nested ordered / unordered lists, and
    inline code spans (matched runs of backticks), links (http / https / mailto only; others stay
    literal text), strong, em, del. Raw HTML in the Markdown is escaped text, never markup.
- `code/src/cli.ts`: `export-handoff` takes `--md FILE` / `--html FILE` besides `--out FILE`; more
  than one is refused (`Give one of --out FILE, --md FILE or --html FILE, not more than one.`);
  an empty value is named (`--md must name a file: baton export-handoff [name] --md FILE.`); the
  file is written with `writeOutFile` (plain-words error when the file system refuses); `--json`
  prints the export JSON as before; `looksLikeHandoffExport` recognises a readable document from
  its kind marker in the first 4 KB (`baton-handoff-document:v1` comment, or the meta tag in the
  HTML head), so `baton import` routes it to `parseHandoffExport`; help text for `export-handoff`
  and `import` updated.
- `code/src/args.ts`: `COMMAND_OPTIONS['export-handoff'] = { allow: ['out', 'md', 'html', 'version', 'repo'] }`
  — another command's option (`--tag`, `--force`, ...) is now refused instead of silently ignored.
- `code/src/index.ts`: exports `HANDOFF_DOC_BEGIN`, `HANDOFF_DOC_END`, `HANDOFF_DOC_KIND`,
  `HANDOFF_DOC_MARKER`, `extractHandoffExportPayload`, `embedPayload`, `markdownToHtml`,
  `renderHandoffHtml`, `renderHandoffMarkdown`.
- Tests: `code/test/export-readable.test.ts` (14 tests). Unit (8): Markdown fields and embedded
  export round-trip; picked-up / sent lines in both renderings; one-line free text and code-span
  titles; HTML self-contained page (no scripts, no external links, no images, metadata, rendered
  content, ends with the embedded export, parses back); `markdownToHtml` subset (headings offset /
  capped, emphasis, code spans, links safe / unsafe, nested lists, quotes, rules, tables, fences,
  raw HTML escaped); escaping with hostile name / content / comment markers / `javascript:` links
  and fake begin / end markers in the content (exactly two `-->` in the page; payload has no `--`);
  secrets masked in both (no leaks, masks travel back); round-trip from `.json`, `.md`, `.html` and
  CRLF copies on disk via `readHandoffExportFile`, and errors for cut-off, garbled, tampered,
  newer-version, oversized payloads and plain notes. Hostile inputs (200k dashes, 100k `[`, deep
  quotes, 2000-line content). Real CLI (6, scratch HOME + git repos, against the built `dist`):
  `--md` / `--html` export → `baton import` into two other repositories → `resume --list` sees the
  handoff, stored `.md` / `.json` equal the JSON export's content / record, re-export equal,
  `Already imported`, tampered and cut-off documents refused, plain note refused; masked handoff
  (no leaks in stdout / files, masks stored on import); flag conflicts, empty values, foreign
  options, store errors; `--help` text. `code/test/export-handoff.test.ts`: help assertion updated
  to the new flag list.
- Docs: README intro sentence, `## Export one handoff as a file` (examples, two new paragraphs on
  the readable documents, the embedded export, markers and import rules), CLI block; `code/README.md`
  CLI lines; `CHANGELOG.md` round-48 bullet; `STATUS.md` round-48 row; this log.

## Design notes

- **One source of truth.** Both renderers take the `HandoffExport` that `makeHandoffExport` built
  (already masked, capped and checksummed) and the embedded JSON is that same object serialized.
  The document is a rendering, not a second copy of the data: editing the readable prose does not
  change what imports; editing the embedded export is caught by the checksum.
- **Why embed the JSON rather than re-parse the Markdown.** The export already has a strict,
  versioned, checksummed schema (`parseHandoffExport`); a Markdown table parser as an import format
  would be a second schema to keep in step and would still not carry the checksum. Embedding the
  exact export JSON gives a true round-trip with the same guarantees, and the markers keep the
  JSON out of the visible document (an HTML comment; inert in Markdown renderers).
- **`--` in the payload.** An HTML comment ends at the first `-->`; a handoff content can hold
  `-->` (or `<!-- ... -->`). `embedPayload` writes every `--` as `-\u002d`, which is valid JSON and
  reads back as `--`, so the comment cannot be closed early (tested: exactly two `-->` in the page,
  payload holds none).
- **Closed HTML renderer.** The HTML document must not run anything or fetch anything: no scripts,
  no external CSS / fonts / images, raw HTML in the handoff content escaped, links only to
  http(s) / mailto with `rel="noopener noreferrer"`, and the scanner linear so a hostile megabyte
  line cannot stall the export.
- **Size limits.** The export JSON keeps its 2 MB limit (as payload in a document too); a document
  may be larger (rendered text, escaping) up to 16 MB (`readableBytes`). `makeHandoffExport`
  already trims content so the JSON fits 2 MB.
- **Detection on import.** `looksLikeHandoffExport` reads the first 4 KB: a JSON export names its
  format there; a readable document names its kind there (Markdown marker comment on line 3; HTML
  meta in the head). Anything else takes the existing bundle path.

## Gates (worktree, Node 20.19.4, `sh ~/.cache/vibe-r13/heavy.sh baton ...`)

- `npm run build` (root: backend, frontend, code, bundle-ui): exit 0.
- `npm run typecheck -w code`: exit 0.
- `npm test -w code`: **943 tests, 940 pass, 3 skipped, 0 fail** (baseline 929 = 926 pass / 3
  skipped, plus 14 new tests). A first run had one failure in `code/test/entry.test.ts` because
  `backend/dist` was stale in this fresh worktree ("Run `npm run build -w backend` first"); after
  the root build it passes.
- `npm test -w backend`: 133 / 133. `npm test -w frontend`: 92 / 92 (before the merge below; 101 /
  101 after it).
- `npm run check:pack`: pass (`baton-agent` 163 files, 736.3 KB packed; `check-version: ok (0.1.0)`).
- `npm run release:rehearse`: pass — three tarballs installed offline, `baton --help`, hub UI, init /
  push / pull, `baton-mcp` tools/list (12 tools), `baton up`, consumer typecheck.
- After `git merge main` (`91933e2`, r48/baton-interactive: gallery quick filters; the only conflict
  was `STATUS.md`, both round-48 entries kept): root `npm run build` exit 0; `npm run typecheck -w
  code` exit 0; `npm test -w code` **943 tests: 940 pass / 3 skipped / 0 fail**; `npm test -w
  backend` 133 / 133; `npm test -w frontend` 101 / 101; `npm run check:pack` pass (`baton-agent`
  163 files, 738.3 KB); `npm run release:rehearse` pass (12 tools).

## Limits

- The browser suites (frontend DOM / UI / app, Chrome) were not run: Google Chrome.app is empty on
  this machine (environment limit); they pass with Playwright Chromium per earlier rounds. The
  HTML document was checked structurally by the tests (self-contained, escaped, parses back),
  not screenshotted in a browser.
- `baton verify` still checks session bundles only; a readable handoff document is checked by
  `baton import` (and `readHandoffExportFile` / `parseHandoffExport` in the library).
- The Markdown-to-HTML renderer covers the subset Baton handoffs use and common Markdown (headings,
  paragraphs, emphasis, code, fences, lists, quotes, tables, rules, http(s)/mailto links); it is
  not a full CommonMark implementation (no setext headings, indented code blocks, reference links,
  images, inline HTML — raw HTML stays text by design).
- Editing the readable prose of a document does not make the import fail (the embedded export is
  the data); the checksum covers the embedded export only.
- No MCP tool was added (the MCP surface stays at 12 tools); the readable export is a CLI feature.
