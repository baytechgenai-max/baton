# 2026-12-23 round 30: portable handoff bundles (branch `r30/baton-bundle`)

A session brief could only be built where the agent's session store was, or from a handoff that had already
travelled with the code through a hub or a repository. This round adds one versioned JSON file that carries
everything a brief is built from, so a session can move to a machine with neither the original session store
nor a hub: `baton export`, `baton import`, and `baton brief --from-bundle`.

## What landed

- `code/src/bundle.ts` (new):
  - `BUNDLE_FORMAT = "baton-handoff-bundle"`, `BUNDLE_VERSION = 1`, `BUNDLE_LIMITS` (2 MB file; prompts 8,000 chars,
    plan steps 2,000, commands 2,000, questions 2,000, commits 1,000; 100 prompts, 200 plan steps, 1,000 files,
    2,000 commands, 100 questions, 100 commits).
  - `makeBundle(rec, { cwd, now })`: turns a `SessionRecord` into a `BundleRecord` — `id`, `agent`, `cwd`, `start`,
    `end`, `prompts`, `plan`, `plan_tool`, `files` (paths relative to `cwd`, `/`-separated), `commands` (command
    line, `failed`, `exit`, `unrecorded`), `questions`, `tool_calls`, `commits`. Every text field is masked with
    `maskSecrets` (`capForMasking` first, as `buildBrief` does) and capped; `cwd` is masked (home → `~`). Never
    reasoning, tool outputs or file bodies. Trims the least useful entries (oldest commands, later files, middle
    prompts) if the pretty JSON would pass 2 MB and sets `truncated`.
  - `canonicalJson` (sorted object keys at every level) and `bundleChecksum`: sha256 hex over `format`, `version`,
    `created_at`, `masked`, `truncated` and `record`. Key order does not change the checksum; changing any field does.
  - `parseBundle(text)` / `readBundleFile(file)`: rejects files over 2 MB before reading, invalid JSON, non-objects,
    wrong `format`, any `version` other than 1 (naming a newer version as such), missing or malformed `checksum`,
    a checksum mismatch (clear "changed or damaged after export" error), unknown agents, wrong field types, bad
    enums (`plan.status`, `files.change`), negative/non-integer counts, missing/empty ids, and every cap (with the
    actual length or count and the limit in the message). Unknown extra keys are ignored once the checksum matches.
  - `bundleToRecord(bundle, { root })`: back to a `SessionRecord`; with `root` (the local repository) file paths
    resolve under it and `cwd` is that folder, so relative paths in the brief come out right on a different machine
    (a leading `~` in the bundle's `cwd` expands to this machine's home when no root is given).
  - `importBundle(repoDir, bundle)` / `listBundles(repoDir)` / `pickBundle(bundles, wanted)`: imported bundles live
    in `.git/baton/sessions/<sha256(id)>.baton.json` (shared by every worktree, never committed; same directory
    family as `.git/baton/handoffs/`). Re-importing the same bytes says "Already imported"; a damaged file is
    replaced. `pickBundle` takes `latest`, an agent id (that agent's newest) or an id / 4+ char id prefix.
  - `bundleSummary`, `serializeBundle` (pretty JSON + newline), `expandHome`.
- `code/src/cli.ts`:
  - `baton export <session-id|latest|AGENT> --out FILE.baton.json [--repo DIR]`: picks the session with the same
    `findSessions` / `pickSession` / `readSession` as `handoff --from-session`, writes the bundle, prints the
    summary, byte size, checksum prefix and the next commands (`--json` gives `{ bundle, file, bytes }`).
  - `baton import FILE.baton.json [--repo DIR]`: validates, registers in `.git/baton/sessions/`, prints where it
    is kept and how to build a brief or hand it off (`--json` gives `{ bundle, file, already, source }`).
  - `baton brief --from-bundle FILE.baton.json --agent TARGET [--prompts] [--repo DIR] [--write] [--json]`: builds
    the brief from the bundle alone (`buildBrief` → `formatBrief` for the target's format, sender shown as
    "a handoff bundle"); `--prompts` includes the goal and latest prompt (opt-in as everywhere else); `--write`
    reuses `writeFor` to put it where that agent reads project instructions; default output is the formatted brief.
  - `baton handoff --from-session`: when `pickSession` finds no local session for the ref and the repository has
    imported bundles, `pickBundle` picks one and the brief is built from `bundleToRecord` (preview says "from an
    imported bundle"); code state, publish/local save, `resume` and the pickup record are unchanged.
  - CLI help: new "Portable session bundles" section; `--from-bundle` option.
- `code/src/index.ts`: exports `BUNDLE_FORMAT`, `BUNDLE_VERSION`, `BUNDLE_LIMITS`, `bundleChecksum`,
  `bundleSummary`, `bundleToRecord`, `importBundle`, `listBundles`, `makeBundle`, `parseBundle`, `pickBundle`,
  `readBundleFile`, `serializeBundle` and the bundle types.
- `code/test/bundle.test.ts` (new, 5 tests): Claude Code bundle fields, masking (secrets, `/Users/me` → `~/app`),
  checksum, round trip to the same brief for Codex and Claude Code; Codex bundle → Claude Code brief; malformed /
  wrong format / wrong version / wrong checksum / tampered / badly typed / over-cap / oversized rejection; CLI
  export → import → brief for both agents (no session store on the second machine), imported-session
  `handoff --from-session` → `resume`, help text, and clear CLI errors; `LEAKS` checked on bundle text and every
  brief.
- Docs: README (portable bundle paragraph and CLI block), `code/README.md` CLI block, `docs/api.md` (bundle format
  and commands), CHANGELOG, STATUS.

## Design notes

- The bundle is the brief's allow-list and nothing more: the same fields `buildBrief` reads from a `SessionRecord`,
  masked and capped at export, then masked and capped again by `buildBrief` (so the brief's own limits and
  `truncated` flag still apply). Prompts travel in the bundle because the brief builder needs them; like
  `handoff --from-session`, `brief` leaves them out of the brief unless `--prompts` is passed.
- File paths are stored relative to the session's `cwd`, so no home folder is written; `cwd` itself is masked to
  `~`. With `--repo`, the imported record's paths resolve under the local repository, so the brief names the files
  relative to it even when the two machines keep the checkout somewhere else.
- `import` is repository-scoped (`.git/baton/sessions/`), matching decision 017's local handoffs: nothing enters a
  commit, every worktree sees it, and a repository without a session store still gets a local session to hand off
  and resume. `brief --from-bundle` needs no repository at all (it only reads the file; `--write` writes into
  `--repo` or the current folder).
- The checksum is over canonical JSON (sorted keys), so a bundle re-serialized by another tool still verifies; the
  version is checked before the checksum so a newer bundle is reported as newer rather than as damaged.

## Gates (cache copy `~/.cache/vibe-r13/r30-baton-bundle`, Node 24.22.0, `nice -n 19`)

- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; check-scripts: 42 scripts parse).
- `npm run check:pack`: pass (baton-agent 111 files, 574.0 KB packed; check-version ok 0.1.0).
- `node --import tsx --test test/bundle.test.ts`: 5/5 pass.
- `node --import tsx --test test/agent-consistency.test.ts test/errors.test.ts`: 9/9 pass.
- `node --import tsx --test test/local-handoff.test.ts`: 7/7 pass; `test/cli.test.ts`: 10/10 pass.
- Full `npm test -w code` (through `heavy.sh baton`, with `dist/` built so `programArgs` runs the compiled CLI): exit 0 —
  637 tests, 637 pass, 0 fail, 0 cancelled, 0 skipped (the 5 new `bundle.test.ts` tests included). An
  earlier run started concurrently with `npm run build` in a copy with no `dist/` yet failed 7 tests for that reason
  only (6 `connect.test.ts` CLI cases whose `--import tsx` could not resolve from a temp project folder, and
  `entry.test.ts`'s "backend/dist is current" check); all 7 pass once the build is in place (231/231 with
  `connect.test.ts` and 3/3 `entry.test.ts` re-run).

## Not done / notes

- No MCP tool and no web view: the feature is CLI-only (the hub and the gallery are not involved).
- `baton export` includes masked prompts by default (the bundle is meant to carry everything a brief can use);
  the brief still omits them unless `--prompts` is given.
- A bundle from a newer format version is refused (no forward compatibility), as asked.
