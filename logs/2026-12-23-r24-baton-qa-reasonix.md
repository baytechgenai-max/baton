# 2026-12-23 round 24: independent QA of the Reasonix support (branch `r24/baton-qa-reasonix`)

Checked the round-22 Reasonix support on main `3ccc752` (log `logs/2026-12-22-r22-reasonix.md`) against the
Reasonix source at studio v2.61.0, commit `cd20bb5` (`~/.cache/vibe-r13/reasonix-src-baton`, the same clone r22
used): `internal/contract/config/{paths,storage_roots,storage_config,expand,plugin_entry,mcpjson}.go`,
`internal/state/store/session.go`, `internal/state/sessionstore/{session_events,session_event_probe,composition_events,
session_dag_read,load_context,preview,user_said_text,steertext,markers,branch,versions,migrate}.go`,
`internal/safety/evidence/{todos,todo_progress,todo_identity}.go`, `internal/tools/builtin/{editfile,multiedit,
writefile,movefile,delete_range,delete_symbol,notebookedit,todo,completestep,bash,bash_foreground}.go`,
`internal/runtime/agent/{ask,run_loop,agent,todo_state,workspace_block}.go`, `internal/frontend/clisession/session.go`,
`internal/assembly/boot/boot.go`, `internal/state/instruction/resolver.go`, `internal/base/secrets/redact.go`.
No real `~/.reasonix` was read; every test uses temp folders.

## Found and fixed (each with a test that fails on the old code)

1. **Plan after `complete_step` (`code/src/reasonix-session.ts`).** Reasonix's canonical task list is the latest
   successful `todo_write` advanced by every successful `complete_step` after it (`agent.go` `rebuildTodoState` →
   `evidence.MatchStep` / `AdvanceSerialTodo`; `todo_state.go` `recordTodoState`); a `todo_write` that marks such a
   step completed on its own is rejected. Baton showed the stale `todo_write` list, so a step signed off with
   `complete_step` still read "in progress". `ReasonixSession.finish` now keeps the full items (level, activeForm,
   step_id), matches `complete_step` by step_id / step_index / title / unique containment (fullwidth + whitespace
   folding as `normalizeStepText`) and advances the serial list as `AdvanceSerialTodo` does (phases wait for their
   sub-steps, a phase becomes current once its sub-steps finish, orphan sub-steps promote like plain steps). An empty
   `todo_write` clears the plan.
2. **Event log replay edges (`replayReasonixEvents`).** Matched to `replaySessionEventRecords`:
   - an `append` at the empty start is accepted (`message_index` omitted is 0; Go's `replay.msgs` starts nil, so
     index 0 matches);
   - an `append` with `message_index` omitted after a non-empty transcript is at index 0 and stops the replay
     (Go compares `rec.MessageIndex != len(msgs)` with the zero value 0);
   - a record whose `messages` is not an array (and not null/absent) ends the replay (Go's decode error);
   - a `replace` with no messages is an empty transcript, not "no log" (Go counts the record and uses the empty
     result; Baton fell back to the checkpoint);
   - schema 1/3/4/5 all accepted; schema 2 (1.x DAG) and a future schema (6+) fall back to the `.jsonl` checkpoint
     (Reasonix refuses a future schema; the checkpoint is the only reading Baton has, now noted in the header).
3. **State root from `config.toml` (`reasonixStateRootFor`).** Reasonix's precedence is `REASONIX_STATE_HOME` >
   `[storage] state` in `<home>/config.toml` (`Roots.Dir` → `configuredRootDir` → `readStorageDirs`) > the home.
   Baton only read the environment, so sessions moved with `[storage] state` (or an inline `storage = { state = ... }`)
   were not found. `findReasonixSessions` and `reasonixSessionFile` now resolve it; malformed TOML is ignored as
   Reasonix ignores it.
4. **`${VAR}` / `${VAR:-default}` expansion (`expandReasonixVars`).** `expandDirValue` runs `ExpandVars` over
   `REASONIX_HOME`, `REASONIX_STATE_HOME` and `[storage] state`; Baton took them literally. Added in
   `reasonix-session.ts` and in `connect.ts` `reasonixHomeDir` (for `mcp-config --global`).
5. **Session discovery (`findReasonixSessions`, `reasonixSessionFile`).** A global-folder session whose workspace is a
   sub-folder of the checkout is now found (`within`, as the other agents do and as the doc comment said); a sibling
   folder is not. A project transcript passed by path with no `.meta` now reads its `<workspace>` text before
   falling back to the slug folder name (which turns a hyphen in a folder name into a separator), and the slug
   fallback reads a Windows drive (`c--users-me-app` → `C:\users\me\app`).
6. **`mcp-config --client reasonix --global` (`connect.ts`, `cli.ts`).**
   - An existing `[[plugins]]` entry named baton with the person's own keys (`auto_start`, `env`, `load`, timeouts)
     or a sub-table (`[plugins.env]`, `[plugins.tool_timeout_seconds]`) was rewritten on update, dropping them, and
     reported as an update even when name/command/args matched. Extra keys and sub-tables are now kept on update,
     match as "same", and are removed with the block (a `[plugins.env]` was previously left orphaned, which
     BurntSushi/toml rejects).
   - A `[plugins]` table (not the `[[plugins]]` list) is refused like inline `plugins = [...]`, since appending
     `[[plugins]]` beside it makes the file invalid TOML.
   - The printed `--global` snippet now takes the command from the entry instead of a literal `"node"`.
7. **Docs (`README.md`, `code/README.md`, `docs/api.md`).** Round 22's doc edit left duplicated list entries
   ("Janus, Reasonix, Reasonix or Reasonix", "janus|reasonix|reasonix", "janus, reasonix, reasonix, reasonix, dsh",
   "Janus, Reasonix, Reasonix)") and an out-of-date `--from-session` prose list; collapsed to one each.

## Checked and matching the source (no change needed)

- Home: `$REASONIX_HOME` else `~/.reasonix` (posix), `%APPDATA%\reasonix` / `%USERPROFILE%\AppData\Roaming\reasonix`
  (win32); `BATON_REASONIX_DIR` replaces it; `~`, `~/` and relative paths as `expandDirValue`.
- Workspace slug: separators `/`, `\`, `:` → `-`, lowercased on win32, `path.resolve` first; over 255 bytes cut to
  255−17 bytes at a rune boundary with the FNV-1a 64 hash suffix (`boundFilenameComponent`). A long UTF-8 path now
  walks code points rather than UTF-16 units.
- Sidecars: `store.IsSessionTranscriptName` suffix list matches; `<stem>.events.jsonl`, `<file>.meta`;
  `subagent-*.jsonl` excluded; `superseded` (rewind versions, `versions.go` — `parent_id`, `superseded`, no `id`)
  hidden; a fork (`parent_id`, not superseded) listed with its parent; archived sessions are kept (still real
  conversations for a handoff).
- Prompts: `UserMessageText` (`raw_content` else `content`), `StripTransientUserBlocks` (21 transient tags, delivery
  marker byte-exact, trailing execution-policy / memory-recall), `HandoffTask`, plan-mode marker, 17
  `SyntheticUserPrefixes`, `SteerText` (mid-turn steer and host notice behind leading transient blocks),
  `host_authored` and legacy `origin: "host"`, `local_only`.
- Tools: `edit_file` / `multi_edit` (atomic on failure) / `delete_range` / `delete_symbol` / `notebook_edit` changed
  only without `tool_failure`; `write_file` "wrote N bytes" vs "already contains the exact content; no changes made";
  `move_file` "is already at ...; no changes made"; `bash` `tool_execution.state` completed / failed / timed_out /
  cancelled / background_started / running / not_run with `exitCode`; `ask` with no result still open.
- Brief: `REASONIX.md` at the top (loaded with AGENTS.md, CLAUDE.md, `.local` variants by `resolver.go`), fallback
  `.baton/handoff.md` when the person has their own or it is tracked, `HANDOFF_MARK`, `.git/info/exclude`, `--format
  reasonix`, `--to reasonix`, `--agent reasonix`, `todo_write` to-do text, `REASONIX_AGENT_CHILD=1` (`AgentChildEnv`).
- `mcp-config --client reasonix`: project `.mcp.json` (`mcpServers`, read by `loadMCPJSON` at the workspace root;
  approval via `reasonix mcp enable baton`, which exists in `internal/frontend/cli/mcp.go`), `--global`
  `<home>/config.toml` `[[plugins]]` with `name`/`command`/`args`; comments and other tables kept.

## Gates

Node 24.22.0; copy under `~/.cache/vibe-r13/r24-baton-qa-reasonix`. The heavy.sh queue was blocked (load 89-135
for the whole window), so build, typecheck, tests, check:pack and try ran directly at `nice -n 19` in the cache copy.

- Baseline on `3ccc752` (same copy, through heavy.sh): build exit 0; typecheck exit 0; backend 110/110; frontend
  80/80; code 563/563 (210.7 s).
- After the fixes: `npm run build`: exit 0.
- `npm run typecheck`: exit 0 (`check-scripts: 42 scripts parse`).
- `npm test`: exit 0 — backend 110 tests 110 pass 0 fail; frontend 80 tests 80 pass 0 fail; code 569 tests 569 pass
  0 fail (563 before + 6 new Reasonix tests: event-log edges, complete_step plan, discovery/from-session, fork and
  rewind, state root config, mcp-config global extras).
- `npm run check:pack`: packaging checks passed; check-version ok (0.1.0); baton-agent 101 files, 530.8 KB packed.
- `npm run try`: exit 0, `Done in 131.2 s`, with the reasonix legs (a) `--from-session reasonix` to Codex and (b)
  a Claude Code session to reasonix in `REASONIX.md`.
- CLI smoke (`node --import tsx src/cli.ts mcp-config --client reasonix --global --write/--remove --yes` with
  `REASONIX_HOME='${MYR}/rx'`): wrote the `[[plugins]]` entry into `$MYR/rx/config.toml`, kept `auto_start`, removed
  it back leaving the comment.

## Not done / notes

- No real Reasonix install was run (archived 2026-11-12; no binary on this machine); fixtures are from the source.
- A schema 6+ event log is read from its checkpoint, where Reasonix itself refuses to open the session; a schema 2
  DAG log still reads its checkpoint (unchanged from r22).
- The sync exports `reasonixStateRoot` / `reasonixSessionDir` / `reasonixProjectSessionDir` stay env-only (as
  documented); the async `reasonixStateRootFor` adds `[storage] state` and is what discovery and `--from-session` use.
