# 2026-12-27 round 45: adversarial QA of the round-44 handoff boundary (branch `r45/baton-qa-round44`)

Base: main `c5a9bd1` (round 44: `parseHandoff` searches for both patch blocks after the generated
`## Code state` heading; `handoffNote` ends the note at the same heading).
Task: probe the round-44 fix harder — a note/brief holding a literal `## Code state` line (what
happens on parse/resume, whether `renderHandoff` escapes it, whether it breaks round-trip),
commits-only / work-only / both / neither, no heading (hand-edited), heading with CRLF/BOM,
heading inside a fenced block in the note, marker lines before/after the heading, multiple
headings, multiple headings with a pasted table, resume into a fresh clone with origin moved, and
renderHandoff → parseHandoff → renderHandoff round-trip stability.

## Probe

### Real bug found: a note's own `## Code state` line ended the note and started the patch search

`handoffNote` and the round-44 `parseHandoff` both used the first `\n## Code state` in the file as
the boundary. The note is free text written by the sender and sits before the generated tail, so
a note holding that line (in prose, or inside a fenced example — e.g. explaining the format)
moved the boundary into the note itself. Two consequences, both reproduced on `c5a9bd1`:

1. **Data loss in the note.** `handoffNote` returned only the text before the note's own heading
   line. Probe: a 636-character note became 34 characters (`Format notes: the tail starts with`);
   a fenced example ```` ```md / ## Code state / … ``` ```` cut the note after the opening fence
   (`Example of the generated tail:\n\n```md`), dropping everything after it. `baton resume`
   shows this note to the receiver (and `baton lint` / `baton todo` read it), so the receiver
   silently lost the sender's instructions. Round-tripping through `handoffNote` changed the
   artifact (`render → parse → render` was 1458 vs 1541 bytes) and not only for clean handoffs:
   commits-only, work-only and both all lost the note text after the line.
2. **The note's example patch taken as the handoff's patch (round-44 bug re-opened).** With the
   note holding `## Code state` followed by a `<!-- baton:work -->` + ```diff example (and a
   `<!-- baton:commits -->` example before `## Uncommitted changes`):
   - clean handoff (nothing to carry): `parseHandoff` returned the 417-byte commits example and
     the 102-byte work example as the patches; `resumeHandoff` into a fresh clone (origin moved
     on) ran `git apply` on the example — receiver's `app.js` changed from `console.log(1);` to
     `console.log(99);`, `matches: false`, warning "rebuilt working tree differs".
   - work-only handoff: `parseHandoff` returned the 417-byte commits example as `commitsPatch`;
     resume would run `git am` on it (an unintended commit, or a refused resume).
   - The brief is safe: `renderBriefSection` prefixes multi-line text with `> ` (`quote`) and list
     items with `- ` (`inline`), so a brief never emits a column-0 `## Code state` line (probed
     with the heading in goal, latest, a plan step, a failed command and a question).

Round 44's log noted this boundary as "unchanged, not worsened"; the parse side is the same
root cause as the round-44 bugs (the fix only works while the boundary is the generated heading),
and the note truncation is silent data loss, so it was fixed rather than just documented.

## Fix

`code/src/handoff.ts`:

- `codeStateLines(state)`: the generated `## Code state` heading and table, extracted from
  `renderHandoff` so the writer and the boundary check share one definition.
- `generatedCodeStateAt(md, state)`: the first line-start `## Code state` heading whose following
  lines equal this handoff's own table (CRLF allowed on each line, mixed endings included). A
  note's heading or a pasted table of another handoff does not match.
- `codeStateHeadingAt(md)`: first plain `## Code state` heading line (trimmed), the fallback for
  a hand-edited handoff whose table was changed or removed; no heading is still searched from
  offset 0 as before.
- `codeStateBoundary(md, state)`: generated heading if found, else plain heading, else -1. Used
  by both `handoffNote` and `parseHandoff`. `handoffNote` parses the handoff's header state for
  the table check (`headerState`); a corrupt header keeps the old plain-heading behavior.
- `renderHandoff` writes a note line that would read as the heading escaped as `\## Code state`
  (markdown still shows `## Code state`, not a heading; any leading backslashes are kept so the
  escaping is reversible); `handoffNote` removes one leading backslash from those lines. Render
  output is byte-identical to before for every note without such a line (checked against main's
  `renderHandoff`: 10/10 identical).

## Matrix probed with the fix (all pass)

- **Cases**: commits-only, work-only, both, neither; each with notes holding the heading +
  both example blocks, the heading alone, the heading inside a fenced block with a marker
  example, a trailing-space heading, bare markers, and the empty note; each checked for exact
  patches, `handoffNote`, `render → parse → render` stability, LF / all-CRLF / BOM+CRLF /
  CRLF-from-heading / CRLF-until-heading, and resume into a fresh clone of an origin that moved
  on (`matches: true`, no warnings, exact `app.js`, CRLF file bytes, untracked file, commit
  subject). 565/565 checks (one known residual below).
- **Hand-edited**: heading removed; heading replaced by prose; heading kept with the table edited
  out (falls back to the plain heading: note ends there, blocks read after it); no heading —
  read from offset 0; multiple headings (note heading + generated heading, and note starting
  with the heading + pasted identical table in a new-format artifact, where escaping keeps the
  note's line from matching).
- **Brief**: goal / latest / plan / failed command / question holding `## Code state`; note
  heading + brief together; note and patches intact.
- **Escaping round trip**: notes with `\## Code state`, `## Code state  ` (trailing spaces),
  repeated heading lines, and a backslash heading with trailing space all read back unchanged.

### Residual (documented, not fixed)

- A handoff written **before** this change (heading not escaped) whose note pastes a
  byte-identical copy of **this same handoff's** generated code-state table (same repository,
  branch, base, commit count, file list and working-tree hash) and then an example patch block:
  the pasted table matches first, so its example can still be taken. New artifacts escape the
  note's heading line, so they are not affected. Contrived: the sender would need the exact
  rendered table of the handoff being created.
- A note line `<!-- baton-session:v1 … -->` can still end `handoffNote` at the brief marker and
  can be picked by `parseBrief` (its own first-match boundary, same family, pre-existing). Not
  touched: no resume risk found, only the brief display; left for a separate round.
- A hand-edited handoff whose table was changed and whose note holds a `## Code state` line
  still falls back to the first plain heading (old behavior), and a marker block placed before
  the heading by hand is not read (the round-44 design: everything before the heading is note).

## Gates (cache copy `~/.cache/vibe-r13/r45-baton-qa`, Node 24.22.0, `nice -n 19`)

- `npm run build`: exit 0.
- `npm run typecheck`: exit 0 (`check-scripts: 42 scripts parse`).
- `npm test -w backend`: **133 pass, 0 fail**.
- `npm test -w frontend`: **92 pass, 0 fail**.
- `npm test -w code`: **904 pass, 0 fail** (903 + the round-45 test).
- `node infra/check-pack.mjs`: exit 0 — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files
  67.2 KB, `baton-agent` 155 files 712.2 KB packed.
- `node infra/check-version.mjs`: exit 0 — `check-version: ok (0.1.0)`.
- Adversarial probe: 565/566 matrix checks pass; the 1 expected failure is the documented
  residual (old unescaped artifact with a pasted identical table).

## Files

- `code/src/handoff.ts`: `codeStateLines`, `escapeNote` / `unescapeNote`, `headerState`,
  `generatedCodeStateAt`, `codeStateHeadingAt`, `codeStateBoundary`; `renderHandoff`,
  `handoffNote` and `parseHandoff` use them.
- `code/test/handoff.test.ts`: one new test (note heading: note text, examples not taken, old
  unescaped artifact, CRLF/BOM, resume in fresh clones, fenced heading + pasted table, edited
  table fallback).
- `CHANGELOG.md`: one bullet under `baton-agent`.
- `STATUS.md`: round-45 entry, `Last updated`, `Latest loop` row (code 904, `baton-agent`
  712.2 KB).
- `logs/2026-12-27-r45-baton-qa-round44.md`: this log.
