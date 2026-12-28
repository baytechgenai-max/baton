# 2026-12-28 round 47: handoff-note templates — `baton templates`, `baton template <name> [--out FILE]` and MCP `baton_template` (branch `r47/templates`)

Baton carried handoff notes (`baton handoff -m NOTE` / `[note-file]`, `baton_publish` `message` /
`content`) and `baton lint` said what a good note needs (summary or goal, next steps, test state,
files or code state, context), but nothing gave a user or agent a starting point for the note
itself. This round adds three built-in handoff-note templates — `bug-fix`, `review` and `release`
— that can be listed, printed to fill in, written as a starter note file from the CLI, and fetched
over MCP. Each template is a handoff note shaped so a filled-in note passes `baton lint` and its
next steps are read by `baton todo`.

## What landed

- `code/src/templates.ts` (new):
  - `TEMPLATE_KIND = 'handoff-note'`; `TEMPLATE_NAMES = ['bug-fix', 'review', 'release']`;
    `HandoffTemplate` (`name`, `kind`, `title`, `when`, `sections`, `body`);
    `HandoffTemplateSummary` (no `body`); `TEMPLATE_LIMITS = { name: 40, shown: 40 }`.
  - `HANDOFF_TEMPLATES` (three templates, in list order), each body Markdown with `[bracketed]`
    prompts to replace and `- [ ]` next steps; `sections` is derived from the body's `##` headings
    in order (`sectionsOf`), so summary and body cannot drift apart:
    - `bug-fix` / **Bug fix handoff** — Summary, Root cause, Fix, Tests, Next steps, Open questions.
    - `review` / **Review handoff** — Summary, What to review, Focus points, Tests, Next steps,
      Open questions.
    - `release` / **Release handoff** — Summary, What changed, Checks run, Publish and rollback,
      Next steps, Open questions.
  - `findTemplate(name)` trims and lowercases the name (`Bug-Fix` finds `bug-fix`), undefined when
    none. `shownTemplateName(raw)` masks the name (`maskSecrets`) and caps it at 40 characters with
    `…`. `requireTemplate(name)` returns the template or throws
    `Unknown template "<shown>": available templates are bug-fix, review, release.` (empty name
    shows `""`).
  - `templateSummaries()` returns fresh `{ name, kind, title, when, sections }` objects (mutating
    one does not touch the built-ins). `renderTemplateList()` is the `baton templates` text:
    header `Handoff-note templates: baton template <name> [--out FILE]`, aligned lines
    `  <name>  <title> — <when>`, footer `Fill in the [bracketed] prompts, then: baton handoff note.md`.
  - Each template body passes `baton lint` with no error or warning findings (summary not empty,
    `## Next steps` matches `NEXT_STEPS_NOTE`, tests mentioned) when rendered as a handoff note,
    and `noteNextSteps` reads its one open `- [ ]` step; `release`'s `## Checks run` prompt
    mentions tests so `TEST_MENTION` matches.
- `code/src/cli.ts`: `templates [--json]` and `template <name> [--out FILE] [-f] [--json]`
  commands, help lines, and `COMMAND_OPTIONS` entries. Errors: no name
  (`Which template: baton template <name> (baton templates lists them).`), extra name
  (`baton template takes one name ...`), extra argument to `templates` (`baton templates takes no
  arguments; to print one template run \`baton template <name>\`.`), `-f`/`--force` without `--out`,
  `--out ''`. `template <name> --out FILE` resolves `FILE` against the cwd, refuses an existing
  file without `-f` (`<file> already exists. Pass -f to replace it.`), creates parent folders,
  writes the body LF, and prints `Wrote the <name> template to <file> (N bytes).` plus
  `Fill in the [bracketed] prompts, then hand it off: baton handoff <file>`. `--json` prints
  `{ templates, total }` for the list and `{ name, kind, title, when, sections, body }` (plus
  `file`, the absolute path, with `--out`) for one. No hub, repository or config is read.
- `code/src/args.ts`: `templates: { allow: [] }` (with a hint on `--out` pointing at
  `baton template <name> --out FILE`), `template: { allow: ['out', 'force'] }`.
- `code/src/server.ts`: `baton_template` MCP tool (read-only, no hub or filesystem, works in remote
  mode): optional `name` (max `INPUT_LIMITS.template = TEMPLATE_LIMITS.name = 40`). No name lists
  the templates as `- <name>: <title> — <when>` with structured `{ templates, total }`; a name
  returns `Template "<name>" (<title>): ...\n\n<body>` with structured `{ template }`; an unknown
  name is an `isError` result carrying the same error text. Server `INSTRUCTIONS` mentions
  `baton_template`.
- `code/src/index.ts`: exports `HANDOFF_TEMPLATES`, `TEMPLATE_KIND`, `TEMPLATE_LIMITS`,
  `TEMPLATE_NAMES`, `findTemplate`, `renderTemplateList`, `requireTemplate`, `shownTemplateName`,
  `templateSummaries` and the three types.
- Tests: `code/test/templates.test.ts` (8 tests: 3 unit, 4 real CLI with scratch HOME and git repo,
  1 real MCP over stdio); `code/test/mcp.test.ts` tool list adds `baton_template`;
  `code/test/http.test.ts` expects 12 tools and calls `baton_template` through the remote HTTP
  gateway.
- Docs: README intro sentence, tools table row, new `## Start a handoff note from a template`
  section (usage, example output, template list, lint/todo notes, `--json`, errors, MCP), CLI
  block; `code/README.md` (twelve tools, CLI lines); `docs/api.md` (tool list and `baton_template`
  paragraph); `CHANGELOG.md` (twelve tools, round-47 `baton-agent` bullet); `code/skills/baton/
  SKILL.md` (how to start from a template); `docs/launch-post.md` (twelve tools); `STATUS.md`
  round-47 row; this log.

## Design notes

- **Templates are built in and read-only.** Three stable names cover the common handoffs Baton
  carries (a fix, a review, a release); there is no template store, no hub call and no repository
  write except `--out`. The same static data feeds both the CLI and the MCP tool, so they cannot
  disagree.
- **Bracketed prompts, not angle brackets.** `[replace this]` stays visible in Markdown renderers
  (a `<...>` placeholder can be parsed as raw HTML and disappear) and is obvious to replace.
- **Shaped to work with existing Baton commands.** Every template has `## Summary`, mentions tests
  (`## Tests`, or `## Checks run` for a release), has `## Next steps` with `- [ ]` checkboxes that
  `baton todo` collects, and `## Open questions`; `baton lint` reports at most the `info`
  `missing-context` finding for a note without a session brief, and no errors or warnings.
- **Lookup mistakes never echo secrets.** An unknown name in the error goes through `maskSecrets`
  and the 40-character cap, as other Baton commands mask what they print back.
- **Read-only MCP works remotely.** `baton_template` touches no files or hub, so the remote HTTP
  gateway serves it like any other read tool; `--out` lives only on the CLI.

## Gates (merged tree `5ac9510` = `43ba191` + merge of `main` `4fdfcf7` (`r47/baton-gap`), `sh ~/.cache/vibe-r13/heavy.sh baton npm run verify`)

- Merge: `main` (`4fdfcf7`, baton-gap: MCP `baton_publish` `from_session`/`prompts` and local-only
  code handoffs, `code/src/handoff-session.ts`) merged into `r47/templates`; conflicts in
  `STATUS.md`, `code/README.md` and `server.ts` instructions resolved keeping both features (all
  twelve tools, `baton_template` sentence and baton_publish `code_from`/`from_session` sentences).
- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; import boundaries ok; design tokens ok; `check-scripts: 42
  scripts parse`).
- `npm test -w code`: 916 tests, 913 pass, 0 fail, 3 skipped (Node 20.19.4 on this shell: two zstd
  tests need Node 22.15+, one node:sqlite test needs Node 22.13+), exit 0 (176.2 s).
  `code/test/templates.test.ts`: 8/8 pass (3 unit, 4 real CLI, 1 real MCP); targeted
  `templates.test.ts` + `mcp.test.ts` + `http.test.ts`: 24/24 pass after the merge.
- `npm test -w backend`: 133/133 pass. `npm test -w frontend`: 92/92 pass.
- `npm run check:pack`: pass (`baton-protocol` 4 files 4.7 KB; `baton-hub` 20 files 67.2 KB;
  `baton-agent` 159 files 719.8 KB packed; `check-version: ok (0.1.0)`).
- `npm run try`: ok (144.4 s).
- `npm run verify` itself exits 1 because the 3 browser checks fail to launch Chrome on this
  machine: `/Applications/Google Chrome.app` is an empty bundle, and their
  `chromium.launch({ channel: 'chrome' })` fails with `Chromium distribution 'chrome' is not found
  at /Applications/Google Chrome.app/Contents/MacOS/Google Chrome` (the same environment issue
  noted in round 39's logs). Re-ran the same 3 suites on the merged tree in a cache copy
  (`~/.cache/vibe-r14/r47-templates`) under `heavy.sh baton lockf -t 600
  /tmp/headless-browser.lock`, with the launch changed from `channel: 'chrome'` to Playwright's
  bundled Chromium 1259 and `--use-mock-keychain --password-store=basic`: `test:dom` 13/13 pass,
  `test:app` ok (12 tool calls through the host), `test:ui` ok.

## Limits / still open

- Three built-in templates only (no user-defined or repository-local templates, no variable
  fill-in beyond editing the starter note).
- `--out` does not specially handle a target path that is an existing directory (with `-f`,
  `writeFile` fails with the OS error).
- The full `npm run verify` cannot be green on a machine whose Google Chrome bundle is missing;
  the browser checks themselves pass with Playwright Chromium as above.
