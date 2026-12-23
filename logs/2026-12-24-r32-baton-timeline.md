# 2026-12-24 round 32: a chronological view of this folder's sessions — `baton timeline` (branch `r32/baton-timeline`)

Baton already reads a folder's sessions for `baton handoff --from-session`, compares two with
`baton diff` and searches them with `baton search`. This round adds the chronological listing: the
sessions of this folder, oldest first, with what each one did in numbers, and a mark for the ones
that have a handoff kept in the repository (`.git/baton/handoffs/`) or a bundle kept there
(`.git/baton/sessions/`). Read-only, local, and nothing but counts, times, a masked title and the
handoff id leaves it.

## What landed

- `code/src/timeline.ts` (new):
  - `buildTimeline(inputs, { agent, days, now, handoffs, bundles })`: one `TimelineEntry` per
    session — `time` (start, else end, else transcript last write, ISO; absent when unknown),
    `agent`, `label`, `session` (full id, capped), `title`, `prompts`, `files` (unique files
    changed inside the repository), `files_outside` (counted, not named), `commands`, `handoff`
    (`{ id, name, version, state, created_at }`, state `waiting` | `picked_up` | `sent`) and
    `bundle: true`. Sorted oldest first (unknown time first), then session id, then agent.
  - `--agent` keeps one agent's sessions; `--days N` keeps sessions that ran in the last N days:
    the session's interval `[start, end]` (start falling back to end, else modified) must start
    by now and not end before `now - N days`; unknown-time and future sessions are left out of a
    window. A bad `days` throws `--days must be a positive whole number.`
  - Title: the agent's own when the session record carries one (`rec.title`), else one made from
    the files changed inside the repository (`3 files changed in src, scripts`,
    `no files changed; 2 commands run`, `no files changed`). Masked with `capForMasking` +
    `maskSecrets` and capped at 80 characters with `…`. No prompt text is ever used.
  - Handoff and bundle marks are matched by the session id (and agent): the brief's `session` in
    the handoff markdown, capped at 100 (`BRIEF_LIMITS.id`), the bundle record's `id`, capped at
    200 (`BUNDLE_LIMITS.id`); a capped id matches the start of a longer one. When a session has
    several handoffs (versions, or a handoff sent on), the newest by `created_at` is shown.
  - `renderTimeline(entries, { agent, days })`: one line per session, no heading:
    `time  agent  short-id  title  N prompts, N files (+N outside), N commands  handoff lh_… (state)  bundle`.
    Empty: `No sessions found here.` (`No Codex sessions found here.` with an agent,
    `No sessions in the last N days.` with days).
  - `readRepoMarks(repoDir)`: reads `.git/baton/handoffs/` (`listLocal`, plus each `<id>.md`
    through `parseBrief` for the session id and agent) and `.git/baton/sessions/` (`listBundles`).
    A handoff without a brief, or without its markdown, is skipped.
  - `TIMELINE_LIMITS` (`title` 80, `name` 100, `id` 100).
- `code/src/session.ts`:
  - `SessionRecord.title?: string` — the session's own title when its agent keeps one; never a
    prompt.
  - `ClaudeSession` reads Claude Code's title lines beside the turns (the same shape Qoder CLI and
    Qoder CLI CN write): a rename (`custom-title` / `customTitle`), the AI title (`ai-title` /
    `aiTitle`) or an old compaction `summary`; the newest title of the best kind wins (rename over
    AI title over summary); sidechain lines ignored; lines 4,000 characters or more are not
    searched. `finish()` sets `rec.title`.
  - `readSession` for Codex and Open Interpreter reads the thread's name from
    `<home>/session_index.jsonl` (`thread_name`, last line for the id wins) when the rollout itself
    has none.
- `code/src/cli.ts`: `baton timeline [--agent A] [--repo DIR] [--days N] [--json]` beside
  `diff`, `search`, `handoff` and `resume`. Finds the folder's sessions as `handoff --from-session`
  and `search` do (`findSessions` across every agent Baton reads, then `readSession`), adds
  sessions kept only as bundles in the repository (`baton import`, when no local session of that
  agent and id exists, through `bundleToRecord` with the repository as root), reads the repo marks
  (silently none outside a git checkout), and prints `renderTimeline` as text or the entry array
  with `--json`. `--agent` takes an agent id or label (`searchAgent`); unreadable stores and
  unreadable sessions warn on stderr. `--days` is a new CLI option, validated as a positive whole
  number (`baton:` error). Help block added under the handoff commands.
- `code/src/index.ts`: exports `buildTimeline`, `renderTimeline`, `readRepoMarks`,
  `TIMELINE_LIMITS` and the timeline types.
- Docs: README intro sentence, a `## Timeline of your sessions` section (examples, columns, title
  sources, handoff/bundle marks, `--days`, privacy, empty wording) and a `baton timeline` block in
  the CLI list; `code/README.md` CLI line; CHANGELOG's `baton-agent` list; STATUS.md's round-32 row.
- `code/test/timeline.test.ts`: 11 tests (5 unit + 6 real CLI):
  - three synthetic sessions across two agents (two Claude Code transcripts, one Codex rollout)
    with a handoff kept in `.git/baton` and a bundle: order, time, agent and label, titles,
    prompt / file / outside-file / command counts, newest-handoff choice and state, bundle mark,
    and no prompt text, command line, output, reasoning or secret in the entries;
  - `--agent` (id and label), `--days` (window boundary, a session straddling the window, future
    and unknown-time sessions), and bad `days` errors;
  - titles: rename > AI title > summary, newest of a kind, masking of a home folder and a token,
    cap to 80 with `…`, and the files-derived fallbacks (including a root file, commands only,
    nothing) — never a prompt;
  - `readSession` reading a Codex thread name from `session_index.jsonl` (last line for the id);
  - `renderTimeline`: exact lines for the three sessions, the `time unknown` line, and every
    empty message;
  - CLI: text and `--json` (array; exact per-entry keys and handoff keys), `--repo` from another
    folder, `--agent` by id and label, unknown agent error, `--days` against sessions dated
    relative to now (`--days 1`, `2`, `5`), `--days` validation (`0`, `abc`, `1.5`, `-1`), empty
    folder text and `[]`, a session kept only as an imported bundle in a second repository, and
    `--help`. Masked secrets never appear and `LEAK-*` strings never appear.
  The CLI cases run the real binary through `programArgs` with a scratch `HOME`,
  `CLAUDE_CONFIG_DIR`, `XDG_DATA_HOME` and git identity, so no real agent store is read; the
  transcripts are written with `writeClaude` and `writeCodex` and given explicit mtimes.

## Not done / notes

- Local and CLI-only: not published, not in an artifact, and the MCP server has no timeline tool.
- Only sessions are listed: a handoff in `.git/baton/handoffs/` made without `--from-session` (no
  brief, so no session id) is not shown; neither is a handoff whose session is neither in the
  local stores nor kept as a bundle in the repository. A session that was exported with
  `baton export` but never imported into this repository has no trace in `.git/baton` and is not
  marked `bundle`.
- Titles come from the agent only where Baton's reader already sees one (Claude Code and Qoder
  CLI / Qoder CLI CN's title lines, Codex and Open Interpreter's `session_index.jsonl`); every
  other agent's sessions get the files-derived title.
- The title made from files uses the first path segment of each file (`root` for a file at the
  top), at most two areas plus `+N`; it counts the files inside the repository, so files outside
  it do not name an area.
- `--agent` is the filter here (an agent id or label), not the publishing identity the global
  option means for hub commands (as with `baton search`).

## Gates (cache copy `~/.cache/vibe-r13/r32-baton-timeline`, Node 24.22.0, `nice -n 19`)

- `npm run typecheck`: pass (exit 0; check-scripts: 42 scripts parse).
- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `node --import tsx --test test/timeline.test.ts`: 11 pass, 0 fail.
- `node --import tsx --test test/session.test.ts test/qoder-session.test.ts test/qodercn-session.test.ts test/search.test.ts test/diff.test.ts test/agent-consistency.test.ts test/bundle.test.ts`: 73 pass, 0 fail (before the bundle-only test was added; the 11 timeline tests then ran with the built CLI).
- `npm test -w backend`: 110 pass, 0 fail (8.4 s).
- `npm test -w frontend`: 83 pass, 0 fail (0.4 s).
- `npm test -w code`: **669 pass, 0 fail, 0 skipped** (129.7 s; 658 before this round + the 11 timeline tests; the round-31 cache copy predated `bundle.test.ts`'s 5 tests, which pass here).
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 117 files, 589.3 KB packed; `check-version: ok (0.1.0)`).
- Note: one intermediate full `npm test -w code` run failed only `entry.test.ts`'s "backend/dist is current" check (668 pass, 1 fail) because only `code` had been rebuilt after an `rsync` refreshed `backend/src` ctimes; after a full `npm run build`, the clean full run above passed 669/669.
