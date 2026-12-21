# 2026-12-21 round 17: Zed in a handoff, both ways (branch `r17/baton-zed`)

After Roo Code and Kilo Code (round 16): `baton handoff --from-session` read ten agents' sessions; it now reads Zed's
agent panel too (eleven), and `baton resume --agent zed` writes the brief where Zed's agent reads it. Zed and every
other agent were not installed, run or signed in to; no real Zed folder was read (every test and manual run set
`BATON_ZED_DIR` and HOME to scratch folders). Sources: Zed's public repository, tag `v1.33.0` (3b41dc2) and, for older
tool shapes, `v0.230.0`; the reader is adapted, with attribution in its header, from Vibe Atlas's `backend/src/zed-session.ts`
and its log `logs/2026-12-21-r17-zed.md` (Atlas itself was not changed).

## Reading (`code/src/zed-session.ts`)

- Where: `threads/threads.db` under Zed's data folder (macOS `~/Library/Application Support/Zed`, Linux
  `$XDG_DATA_HOME/zed`, Windows `%LOCALAPPDATA%\Zed`; `BATON_ZED_DIR` is Baton's own override). SQLite table `threads`;
  `folder_paths` (the worktree roots, one per line) matches a checkout; `parent_id` marks sub-agent threads, which are
  read with their parent. Read through `sqlite-read.ts` (immutable-first, so Zed's database is not touched); the blob is
  fetched as `hex(data)`.
- zstd: Zed writes each thread's JSON zstd-compressed (`data_type` `zstd`; older rows are `json`).
  `zlib.zstdDecompressSync` exists from Node 22.15. On Node 20 (and 22.13/22.14) Zed threads cannot be read: the finder
  leaves the compressed ones out and `unreadable` says "Zed keeps its agent threads compressed with zstd, which Node X
  cannot read: reading them needs Node 22.15 or later"; `--from-session <threads.db>` fails with the same sentence. `json`
  rows read anywhere. No dependency was added, and no decoder was written.
- Plan: **checked, there is none.** `crates/agent/src/tools.rs` at v1.33.0 lists every tool of Zed's own agent
  (apply_code_action, ask_user, copy_path, create_directory, create_thread, delete_path, diagnostics, edit_file, fetch,
  find_path, find_references, get_code_actions, go_to_definition, grep, list_agents_and_models, list_directory,
  move_path, read_file, rename, skill, spawn_agent, terminal, web_search, write_file); none keeps a plan or to-do list.
  So a Zed brief has no plan section. (An external agent run inside Zed keeps its own thread, not in `threads.db`.)
- Files: `edit_file` / `write_file` once their result shows they applied (not `is_error`), judged from Zed's own `output`
  (`old_text`, `new_text`, `diff`): `old_text` empty on a write is a new file, equal texts ("No edits were made.") is
  nothing; v0.230's `edit_file` (description and mode in the input, the edit in the output) is read from the output;
  `edits` given as a JSON string work; `move_path` is a deletion and a creation, `copy_path` a creation, `delete_path` a
  deletion. Reads, searches, `fetch`, MCP tools touch nothing.
- Commands (`terminal`, `sandboxed_terminal`), from the result text in `terminal_tool.rs`: `failed with exit code N` is
  that exit code; `timed out` a failure with no code; exit 0 passed; `Command terminated unexpectedly` (no exit code),
  `The user stopped this command` and a call with no result are "outcome not recorded by Zed"; an `is_error` result and
  `Command cancelled:` (sandbox permission refused) never ran and are left out.
- Open questions: `ask_user` calls whose result is not `The user selected: ...`, plus question sentences in the last
  agent message after the person's last prompt. A sub-agent's own prompt and question are not the thread's.
- Not known / not read: the person rejecting an edit afterwards in Zed's review, single-step times (the record has
  `created_at` and `updated_at` only), a thread saved before Zed kept `folder_paths` (not found from a folder; reachable
  with `--from-session <threads.db>`), `--user-data-dir` (use `BATON_ZED_DIR`), external agents' threads, images,
  compaction summaries.

## Writing (`baton resume --agent zed`, `writeZedRules` in `handoff.ts`)

Zed (v1.33.0 `crates/prompt_store/src/prompts.rs` `RULES_FILE_NAMES`, `crates/agent/src/agent.rs` `load_worktree_rules_file`;
`docs/src/ai/rules.md` and `instructions.md`: "The first matching file is used") reads **one** project instructions
file per worktree: the first entry that exists, as a file, of `.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules`
(a folder of that name is skipped: "Cline supports `.clinerules` being a directory, but that is not currently
supported"), `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`. It is put in the
system prompt, and `handle_project_event` refreshes the project context when one of these files changes, so a thread
already open picks it up at its next message. The personal `~/.config/zed/AGENTS.md` is separate and never touched.

- None of the nine exists (a brief Baton wrote for another agent, marked with its HANDOFF_MARK, does not count): the
  brief is `.rules`, the first in Zed's list. Listed in `.git/info/exclude`, so never committed or handed on.
- One of the nine exists, whatever its place: a `.rules` file of ours would be read instead of it, hiding the
  repository's own rules (`AGENTS.md` is the common case). Baton changes nothing of the repository's, writes the brief
  to `.baton/handoff.md` (also git-excluded), and the line printed says which of the repository's files Zed still reads
  and how to give Zed the brief: open `.baton/handoff.md` in Zed, select all, run `agent: add selection to thread`
  (`agent::AddSelectionToThread`, cmd-> on macOS in `default-macos.json`), or paste the printed brief. Zed's `@` mention
  picker does not list git-ignored files (`search_files` in `agent_ui/completion_provider.rs` includes ignored files only
  when the worktree root itself is ignored), which is why the brief is not offered through it.
- Never over the repository's own files: a `.rules` (or `.baton/handoff.md`) that git tracks, or that Baton did not
  write, is left alone, an error says so, and the brief is printed.
- Wired in: `--from-session zed`, `--to zed`, `--format zed`, `formatFor`/`knownAgent` (`Zed`), the MCP `baton_resume`
  `format` enum, `SessionAgent`, `AGENT_LABEL`, auto-detection in `findSessions`, `pickSession` for a `threads.db`
  path, the published label `<user>/zed`. The brief says "Zed's agent keeps no to-do list" above another agent's plan.

## Gates

- `npm test -w code`: Node 20.19.4 276 pass, 3 skip, 0 fail (baseline 269 pass + 1 skip: eight new Zed tests, two skipped
  where zstd is needed); Node 24.22.0 279 pass, 0 skip, 0 fail (the zstd tests, and the end-to-end Zed handoff reading
  zstd rows through the CLI, run); the Zed tests alone also on Node 22.16.0: 8 pass. One existing assertion moved:
  `formatFor('zed')` used to stand for an unknown agent and now returns `zed`.
- Tests never read a real Zed folder: `run-tests.mjs` points `BATON_ZED_DIR` at a missing folder, the end-to-end home
  sets it too, the try runner, `export-demo` and `git-install-check` sandboxes set it. Paths are built with `path`.
- `npm run typecheck` clean. `npm run try` clean on Node 20 (the Zed leg is skipped, reason printed) and on Node 24 (steps
  25 and 26: Zed to Codex with its exit codes, Claude Code to Zed; the scratch project has an AGENTS.md, so the brief goes
  to `.baton/handoff.md` and the rules file is unchanged). The hub steps are now 27 and 28.

## Limits

No real Zed thread was seen; the shapes are the source's. Reading needs Node 22.15+. If Zed was opened on a subfolder of
the repository, it reads the rules from that folder, not the repository top (Baton writes at the top). External agents
run inside Zed (their own threads, their own instruction files) are not handled. `mcp-config --client zed` was not part
of this round.
