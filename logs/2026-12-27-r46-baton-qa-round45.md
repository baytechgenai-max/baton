# 2026-12-27 round 46: adversarial QA of the round-45 handoff boundary (branch `r46/baton-qa-round45`)

Base: main `6d44794` (round 45: the `## Code state` boundary is the heading plus a line-for-line
match of the handoff's own table, `codeStateLines` shared with `renderHandoff`; a note's own
heading line is written escaped as `\## Code state` and read back unescaped).
Task: try to break the round-45 fixes — notes holding an escaped `\## Code state` heading,
headings with other casing / spacing / trailing spaces, a note's own table with extra or fewer
rows, tables with pipes in cells, CRLF and mixed line endings, several `## Code state` headings
in a note or commit message, notes quoting another handoff block (nested / duplicated tables),
empty tables, notes with no patch block, commit messages whose body holds `## Code state`,
lines like `## Code state ` and `### Code state`, renderHandoff → parseHandoff / handoffNote
round trips, and a seeded randomized fuzz of the invariant `parse(render(x))` recovers the same
handoff and the same note.

## Probe

### New-format artifacts (written by round 45's `renderHandoff`): no bug found

Every shape below passed on `6d44794`: `parseHandoff` returned the captured state and both
patches byte for byte, `handoffNote` returned the exact note, CRLF / BOM+CRLF / mixed (CRLF
above the code state, or inside the table only) read the same, and re-rendering through
`renderHandoff` was byte-identical.

- **Escaping**: `## Code state`, `## Code state   `, `## Code state\t`, `\## Code state`,
  `\\## Code state`, `\## Code state  `, `## Code state` as first / last / only line — all
  round-trip (escape adds one backslash, unescape takes one off).
- **Other headings**: `### Code state`, `#### Code state`, `## CODE STATE`, `## code state`,
  ` ## Code state`, `x ## Code state`, `## Code state ##`, `` `## Code state` `` — none is
  taken for the boundary; the note reads back unchanged.
- **Tables in the note**: the handoff's own table, another handoff's table, own table with
  extra rows, own table with fewer rows, empty table (`| | | / | --- | --- |` only), table with
  no heading, table with pipes in cells (`dir/x|y.md`, branch `a|b`, remote with `|`), files
  named with tabs / spaces / newlines / `\r` — none moves the boundary.
- **Nested / duplicated full handoffs**: a note quoting a complete rendered handoff of the same
  state (clean or with both patches), followed by an example patch and more text — the note is
  recovered whole and the real blocks (or no block) are returned.
- **Commit messages**: a commit message carrying `## Code state`, the exact own table, or the
  whole generated tail (table + `## Resume` steps), at column 0 as `format-patch` leaves it —
  the real generated table before the commits block is still the boundary.
- **Notes with no patch block**: clean handoff with examples in the note, fenced examples, bare
  markers — no patch is taken.
- **Unrelated pre-existing behavior confirmed, not touched**: a note line
  `<!-- baton-session: … -->` still ends `handoffNote` at the brief marker (round-45 residual).

### Randomized fuzz (seeded, `--test`-less script against `code/dist/handoff.js`)

States random: remote present / empty / with `|` / scp-style, branch including `|`, 0–4 commits,
0–24 files (names with tabs, spaces, pipes), optional skipped names. Notes random from an
adversarial pool (all heading variants, table rows and whole tables of the same or another
state, fenced tables, marker lines with ```diff examples, fences, `## Resume` / `## Commits` /
`## Uncommitted changes`, `<!-- baton-handoff:v1 … -->`, `<!-- baton-session: … -->`,
backslash-escaped headings, trailing-space headings). Patches random; commit messages random,
sometimes carrying `## Code state` + a table or a marker + example. Optional session brief whose
goal holds `## Code state` + the own table. Each render checked as LF, all-CRLF, BOM+CRLF,
CRLF above the code state / LF below, and CRLF in a random subset of the table's lines; a check
covers state equality, both patches, the exact note, `parseBrief` equality and re-render
stability.

- On `6d44794` before the fix: 400 iterations (2,286 checks) + 3 × 1,500 iterations
  (8,514 + 8,598 + 8,532 checks) = **4,900 renders, 27,930 checks, 0 failures**.
- After the fix: 3 × 1,200 iterations = **3,600 renders, 20,604 checks, 0 failures**.

### Real bug found: a pre-round-45 handoff whose note pastes its own code-state table

Round 45's log listed this as a residual (not fixed). Reproduced on `6d44794` with a handoff
written before the escaping (its note's `## Code state` line at column 0) whose note pastes a
byte-identical copy of the handoff's own table and then an example patch block:

1. **Clean handoff** (nothing to carry, origin moved on): `renderHandoff` of the same state a
   second time (same repository, branch, base, commit count, files and tree hash) with a note
   `"quoted below:\n" + ownTable + "\n\n<!-- baton:work -->\n```diff … +console.log(99); ```"`,
   heading unescaped as an old artifact wrote it. `generatedCodeStateAt` returned the **first**
   heading + table match, which is the copy in the note (the note comes before the tail), so
   `handoffNote` returned only `"quoted below:"` and `parseHandoff` returned the note's 6-line
   example as `workPatch` (before the fix, `resume` would `git apply` it).
2. **Both patches**: the same note — `parseHandoff` returned the note's example or lost the
   commits block depending on where the pasted table sat, and the note was cut at the table.
3. **Old-artifact fuzz** (500 renders × 6 line-ending variants = 2,874 checks, notes random as
   above, escapes stripped): before the fix 108 checks had a wrong patch (60 commits, 48 work)
   and 1,044 a wrong note.

New-format artifacts were never affected (their note heading is escaped, so the note's copy is
not a candidate); a hand-edited handoff whose table was changed also falls back to its plain
heading, not the note's.

### Residual after the fix (documented, not fixed)

- A pre-round-45 artifact whose note contains a literal `\## Code state` line (the sender's own
  markdown escape): `handoffNote` takes one backslash off, as it does for new artifacts'
  escaped lines (old and new artifacts cannot be told apart there). New artifacts round-trip
  exactly.
- A hand-edited handoff whose code-state table was changed **and** whose note holds an
  unescaped `## Code state` line (old artifact) still falls back to the first plain heading
  (round-45 residual); a hand-edited handoff whose generated heading was re-cased or deleted
  finds no heading and reads the note as the whole body (pre-existing).
- A hand-edited handoff whose `## Resume` section was reworded and whose note pastes the
  handoff's own table also falls back to the first table match (round-45 behavior).
- A note line `<!-- baton-session: … -->` (round-45 residual).

## Fix

`code/src/handoff.ts`:

- `generatedTailAt(md, p)`: true when the generated `## Resume` steps follow the table that
  ends at `p` — blank line, `## Resume`, blank, the `With Baton, from a clean checkout …` line,
  blank, the `By hand: save the two patch blocks …` line, blank, a ```sh block, and then the
  end of the file or the generated `## Commits` / `## Uncommitted changes` section (CRLF
  allowed on every line). A note's copy of the table is not followed by that (the rest of the
  note or the real `## Code state` comes next), and a copy inside a commit message is followed
  by the patch separator.
- `generatedCodeStateAt(md, state)`: collects every heading + own-table match; among those
  followed by the generated tail, the last wins (the note comes first, the tail last); when
  none is (a hand-edited Resume section), the first match as in round 45; else -1.

With no table match or a hand-edited table the plain-heading fallback is unchanged, so the
round-45 behavior for new artifacts and hand-edited handoffs is the same.

## Matrix probed with the fix

- New-format matrix and fuzz above: all pass (20,604 checks).
- Old-format duplicated table (clean, work-only, both), pasted table + example, quoted full
  handoff block (nested tail), nested tail at the very end of the note: note whole, real
  patches (or none); 2,874 old-format fuzz checks now have **0 wrong patches** (390 note-only
  differences, all from notes holding a literal `\## Code state` line).
- Commit message quoting the whole generated tail (own table + `## Resume` steps + sh block):
  real table chosen, commits and work patches intact (this is why the fix prefers a match
  followed by the **complete** generated tail, not merely `## Resume`: a first version that
  matched only through `## Resume` picked the later copy inside the commit message and broke
  this case — caught by the probe before committing).

## Gates (cache copy `~/.cache/vibe-r13/r46-baton-qa-round45`, Node 24.22.0, `nice -n 19`)

- `npm run build` in the worktree, then again in the cache copy: exit 0 both.
- `npm run typecheck`: exit 0 (`check-scripts: 42 scripts parse`).
- `npm test -w backend`: **133 pass, 0 fail**.
- `npm test -w frontend`: **92 pass, 0 fail**.
- `npm test -w code`: **905 pass, 0 fail** (904 + the round-46 test; the new test fails on
  `6d44794`'s `handoff.ts`: 15 pass, 1 fail, `LF: the whole note`).
- `node infra/check-pack.mjs`: exit 0 — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files
  67.2 KB, `baton-agent` 155 files 712.6 KB packed.
- `node infra/check-version.mjs`: exit 0 — `check-version: ok (0.1.0)`.
- `npm run demo:static`: exit 0 (`export-demo: 9 steps, 4 bodies, replay.json 52117 bytes`).
- `node infra/check-demo.mjs frontend/dist-demo/site`: exit 0 — `leak check: ok (3 files)`
  and `story check: ok`.

## Files

- `code/src/handoff.ts`: `generatedTailAt`; `generatedCodeStateAt` prefers the last table
  match followed by the generated tail, else the first match.
- `code/test/handoff.test.ts`: one new test (round 46): old artifact pasting its own table
  (clean, CRLF/BOM, both patches, nested full handoff block) and a commit message quoting the
  whole generated tail.
- `CHANGELOG.md`: one bullet under `baton-agent`.
- `STATUS.md`: round-46 entry at the top, `Last updated`, `Latest loop` row (code 905,
  `baton-agent` 712.6 KB).
- `logs/2026-12-27-r46-baton-qa-round45.md`: this log.
