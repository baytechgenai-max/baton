# 2026-12-27 round 44: adversarial QA of the round-43 handoff marker fix (branch `r44/baton-qa-round43`)

Base: main `ee47dc9` (round 43: `block()` picks the block `renderHandoff` places; `parseHandoff`
passes the commits block end to the work search).
Task: probe the round-43 fix harder — markers in notes and commit messages (both markers, indented,
inside fenced blocks, last line, repeated, marker followed immediately by a valid-looking patch
fence), commits block at EOF vs before `## Uncommitted changes` with the note holding that heading,
work block followed by another heading, CRLF/BOM mixes, empty notes, no blocks, binary patches,
render → parse → render round trips and resume into a fresh clone for every case.

## Probes

### Two real bugs found (both reproduced end to end through `resumeHandoff`)

The round-43 selection rules ("commits block ends at EOF or right before `## Uncommitted changes`;
work block last; last candidate when nothing is placed; work searched after the commits block")
never looked at where the note ends. A note sits before the generated `## Code state` section, so
a marker line in a note is always an example, but an example could still satisfy the placement
rules when the handoff carried no block of its own:

1. **A commits example in the note taken as the commits block of a work-only handoff.**
   A handoff with uncommitted changes but no unpushed commits (`commitsPatch === ''`) and a note
   holding `<!-- baton:commits -->`, a ```` ```diff ```` example block and then a
   `## Uncommitted changes` heading parsed with `commitsPatch` equal to the example patch (the
   example is "placed" by rule 1). With a genuine `git format-patch` in the note,
   `resumeHandoff` ran `git am` on it and created an unintended commit (`injected commit`,
   new file `injected.txt`) on top of the base, applied the real work patch, reported
   `commits: 0` (the state's count) and `matches: false`. With an invalid example, resume threw
   `The commits did not apply` for a handoff that had no commits. Probe on `ee47dc9`:
   `parsed.commitsPatch` was the 132-byte example; resume log
   `33a99aa injected commit | 2d77478 base`, `injected.txt` present.

2. **A work example in the note applied when the handoff has nothing to carry.**
   A clean handoff (no unpushed commits, no uncommitted changes: `commitsPatch === ''` and
   `workPatch === ''`) whose note holds `<!-- baton:work -->` followed by a ```` ```diff ```` example
   parsed with `workPatch` equal to the example: nothing is placed for work (the note is followed
   by `## Code state`), so the "last candidate" fallback returned the example. When the receiver's
   checkout tree differed from the sender's (e.g. origin moved on after the handoff, so resume did
   not take its in-place path), `resumeHandoff` ran `git apply` with the example: the receiver's
   `app.js` changed from `console.log(1);` to `console.log(99);`, `matches: false`. Probe on
   `ee47dc9`: `parsed.workPatch` was the 102-byte example; resume wrote the file.

Both are the same root cause: the search started at offset 0, inside the free-text note.

### Matrix probed with the fix (all pass)

- **Notes**: both markers; bare markers; markers with leading spaces or tabs (indented code);
  markers inside a longer fenced block in the note; a marker as the very last line of the note;
  repeated markers; a marker line with trailing spaces after it; a marker followed immediately by
  a fence line holding a valid-looking patch; a marker + fence + `## Uncommitted changes` heading
  with and without a real commits block; notes containing `## Uncommitted changes` with no marker.
- **Commit messages**: `<!-- baton:commits -->` and `<!-- baton:work -->` (both, repeated, with a
  fenced example, and followed by `## Uncommitted changes`) carried at column 0 by
  `git format-patch`; parser and resume keep the real commits patch, the real work patch and the
  commit message, and no fake file appears.
- **Positions**: commits block at EOF (commits only) and before `## Uncommitted changes` (both);
  work block only; neither block; work block followed by an appended heading or trailing text;
  hand-edited handoff with the `## Code state` heading removed (still read from the start).
- **Endings**: LF, BOM + LF, all CRLF, BOM + CRLF, header CRLF with LF body, LF header with CRLF
  from the first patch fence down, CRLF above/below the code state; CRLF text file and binary
  patch (`GIT binary patch`) in the work patch; all parse to the exact patches and resume with
  `matches: true` and every file byte-identical.
- **Round trip**: `renderHandoff` → `parseHandoff` → `renderHandoff` is byte-identical for every
  variant, including notes holding fake markers and heading-shaped examples.
- **Empty note**: placeholder note, no blocks, commits only, work only, both; patches exact and
  `handoffNote` empty.
- **Binary work patch + fake markers in the note**: work patch exact, commits empty, resume exact.

### Observed, not a Baton bug

A commit message that itself contains a full unified diff at column 0 (`diff --git … --- +++ @@`)
fails `git am` on replay (git's own mailbox splitter tries to apply the message's diff); plain
`git format-patch` + `git am` outside Baton fails the same way. Markers and fenced non-diff
examples in a commit message replay fine.

## Fix

`code/src/handoff.ts`, `parseHandoff`: the search for both patch blocks now starts after the
generated `## Code state` heading (`md.indexOf('\n## Code state') + 1`) — the same boundary
`handoffNote` uses to end the note. A marker line before it is in the note (or brief) and is never
a patch block; a hand-edited handoff without the heading is searched from the start as before.
`block()`'s placement rules are unchanged after that point. Test added in
`code/test/handoff.test.ts` ("a handoff with no commits block does not take a commits example from
the note, and one with no work block does not take a work example (round 44)"): it failed first on
`ee47dc9` (`no work patch from the note example`: the 102-byte example patch instead of `''`),
now passes; it covers both bugs at the parse level (LF and BOM + CRLF), the render → parse →
render round trip, and resume into fresh clones (no unintended commit/file, real work applied,
`matches: true`, no warnings).

## Gates (cache copy `~/.cache/vibe-r13/r44-baton-qa`, Node 24.22.0, `nice -n 19`)

- `npm run build`: exit 0.
- `npm run typecheck`: exit 0 (`check-scripts: 42 scripts parse`).
- `npm test -w backend`: **133 pass, 0 fail**.
- `npm test -w frontend`: **92 pass, 0 fail**.
- `npm test -w code`: **903 pass, 0 fail** (62 s; 902 + the round-44 test).
- `node infra/check-pack.mjs`: exit 0 — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files
  67.2 KB, `baton-agent` 155 files 711.1 KB packed.
- `node infra/check-version.mjs`: exit 0 — `check-version: ok (0.1.0)`.
- Adversarial probes: 56/56 parse checks, 57/57 end-to-end matrix checks, both end-to-end bug
  reproductions green after the fix (before: two failures).

## Files

- `code/src/handoff.ts`: `parseHandoff` searches for both blocks after `## Code state`; comment
  updated in `block()`.
- `code/test/handoff.test.ts`: one new test (two bugs, parse + round trip + resume).
- `CHANGELOG.md`: one bullet under `baton-agent`.
- `STATUS.md`: round-44 entry, `Last updated`, `Verified` counts (code 903, `baton-agent`
  711.1 KB), Latest loop row.
- `logs/2026-12-27-r44-baton-qa-round43.md`: this log.

## Notes / left open

- A note that itself contains a line `## Code state` still ends the note there for `handoffNote`
  (round-41 boundary) and starts the patch search there; unchanged, not worsened.
- A commit message containing a literal unified diff cannot be replayed by `git am` itself (see
  above); Baton's parser returns the exact patch.
