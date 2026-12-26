# 2026-12-27 round 40: GitHub CI docker job after round 39 (branch `r40/baton-ci-docker`)

The `docker` job (`npm run test:two-machine`) failed at commit `a7caefc` on three checks of the
host phase: Bob's `baton resume` in the Linux container reported a working tree that differs from
the sender's, the independent digest differed, and `windows.txt` had lost its CR LF line endings
(`run.sh` stayed `755`, `café.md` was there).

## Cause

Round 39's CRLF normalisation (commit `206f555`) put `md.replace(/\r\n?/g, '\n')` at the top of
`parseHandoff`. A handoff written by `renderHandoff` has LF line breaks, but the work patch inside
it carries the sender's file bytes: for `windows.txt` (`line one\r\nline two\r\n`) the diff lines
are `+line one\r\n` — the `\r` is part of the file. Normalising the whole document turned those
into `+line one\n`, so `git apply` wrote LF-only bytes and the tree no longer matched. The other
direction passed (checks 54–55) because Bob had committed the files before handing back.

## Fix

- `code/src/handoff.ts`: `handoffLines(md)` converts CRLF line breaks back to LF only when the
  handoff's first line (the `<!-- baton-handoff:v1 ... -->` header) itself ends with CRLF — a copy
  saved again with CRLF line endings by a Windows editor. Such a copy is turned back with
  `\r\n` → `\n` only (never lone `\r`), which restores a CRLF file's patch lines (`\r\r\n` → `\r\n`)
  exactly. An LF handoff is returned untouched, so a patch keeps every `\r` that is content.
  `parseHandoff` and `handoffNote` use it.
- `code/test/handoff.test.ts`: regression test with uncommitted `windows.txt` (CR LF), `café.md`
  and an unpushed commit; the handoff as written and a copy with every LF turned into CRLF must
  both parse to the same patches and resume to a matching tree with `windows.txt` byte for byte.

## Verified

- `npm test -w code`: 888/888 pass (11 in `handoff.test.ts`, including the new test).
- `npm test -w backend`: 128/128 pass. `npm test -w frontend`: 92/92 pass.
- `npm run typecheck`: all workspaces and `check-scripts` (42 scripts) pass.
- A standalone repro (temp repo, `captureCodeState` → `renderHandoff` → `parseHandoff` →
  `resumeHandoff`) fails on `main` (`windows.txt` becomes `line one\nline two\n`, trees differ) and
  passes with the fix, for the LF handoff and the CRLF-saved copy.
- `npm run test:two-machine`: Docker daemon not available on this machine (colima socket not
  running); the two skip-path tests pass and the Docker journey is skipped with the reason. The
  Docker journey itself was not re-run locally.

## Open

- Re-run the GitHub `docker` job on the merged branch to confirm checks 51–53 pass.
