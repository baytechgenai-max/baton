# 2026-12-21 round 12: Gemini CLI sessions in a handoff (branch `r12/baton-gemini`)

After Cursor (round 11), Gemini CLI: `baton handoff --from-session` read Claude Code, Codex and
Cursor sessions only, and `baton resume` wrote no brief Gemini CLI would load on its own.

## What changed

- **Reading Gemini CLI sessions** (`code/src/session.ts`, `GeminiSession`). Gemini CLI keeps one file
  per session in `~/.gemini/tmp/<project>/chats/session-<time>-<id8>.json(l)`; `GEMINI_CLI_HOME`
  replaces `~`, and `~/.cache/.gemini` (macOS Seatbelt sandbox) is looked at too. `<project>` is the
  SHA-256 of the folder's path (older releases) or a short name in `~/.gemini/projects.json`, with the
  path also in that folder's `.project_root`; all three are tried. Both on-disk shapes are read: the
  older one JSON object per session (`{ sessionId, projectHash, startTime, lastUpdated, messages }`,
  `session-*.json`) and the current JSONL log (header; each message written again whole as its tool
  calls end; `$set`, `$patch`, `$rewindTo`). A resumed older file's `.jsonl` copy replaces it in the
  list; sub-agents' files (`chats/<session id>/`) are not the session's. `--from-session gemini`
  picks the newest; a `.json` or `.jsonl` path is recognised by its header.
- **What the brief takes from it**: the plan from `write_todos` (cancelled to-dos dropped), files from
  `write_file` and `replace` (an `error` or `cancelled` status wrote nothing; `isNewFile` or "created"
  in the result marks a new file), open `ask_user` questions (no `answers` in the result) and question
  sentences in its last message, prompts (only with `--prompts`; `<session_context>` and slash commands
  are not prompts), and every `run_shell_command` with its outcome: the exit code is read from the
  closing lines of the output Gemini CLI kept (`Exit Code: N`, only when not 0 in current releases,
  always in older ones; `Signal:` or `Error:` = failed; a program printing "Exit Code: 3" mid-output
  does not count). Unknown (summarized output, background run, no result) goes to the brief's
  `unrecorded` list as "outcome not recorded by Gemini CLI"; a call refused or cancelled before it
  ran is not a run. A masked result (`$patch`) or a rewind does not hide what ran. Only the exit
  code is kept, never the output.
- **Labels**: published as `<user>/gemini`; a Gemini CLI session goes to Codex unless `--to` says
  otherwise. Run inside Gemini CLI (`GEMINI_CLI=1`, set by its shell tool), `baton resume` is
  recorded as `gemini`.
- **Receiving as Gemini CLI** (`baton resume --agent gemini`, a handoff sent `--to gemini`, or run by
  Gemini CLI): the brief is written to `GEMINI.md` at the top of the checkout. Gemini CLI's documentation
  ("Provide context with GEMINI.md files", shipped in the 0.74.1 package) loads GEMINI.md from the
  starting folder and each folder above it up to the repository's top, with every prompt; the loader
  (`memoryDiscovery.js`) does exactly that. The path goes into `.git/info/exclude`, as Cursor's rule.
  A GEMINI.md of the repository's own (Baton's begins with a `<!-- baton-handoff: ... -->` line) is
  never overwritten: the brief goes to `BATON-HANDOFF.md` and that name is added to the documented
  `context.fileName` setting in `.gemini/settings.json`, after the names already in effect (workspace,
  else the user's settings, else GEMINI.md). A settings file Baton makes is excluded too; one git tracks,
  or that is not plain JSON (comments), is left alone and the output says what to add. `--format gemini`
  and `baton_resume`'s `format: "gemini"` give the same text (to-dos for `write_todos`).
- **`npm run try`**: steps 9 to 12 are new, on synthetic sessions in both shapes under the sandbox's
  `GEMINI_CLI_HOME`: an older release's `.json` session handed to Claude Code (exit code shown), a
  Codex session handed to Gemini CLI (GEMINI.md written, git does not see it), then a current release's
  JSONL session (folder named in `projects.json`) handed to Codex, with one run "outcome not recorded".
  The hub steps are now 13 and 14.

## Sources, read-only

The parser follows Vibe Atlas's Gemini CLI reader (`backend/src/gemini-session.ts` there; nothing
imported) and Gemini CLI's own code and docs in the published npm packages `@google/gemini-cli-core`
and `@google/gemini-cli` 0.74.1 (tool names and argument names from `definitions/base-declarations.js`,
`write_todos` statuses, `ask_user`'s result, the context loader, the docs on GEMINI.md, `context.fileName`,
trusted folders and `GEMINI_CLI=1`). No real agent ran, no account was used, and no local session was read.

## Gates

At `nice -n 19`, from a copy under the cache folder, load 17 to 35: `npm run verify` exit 0, 16.9 s
(concurrent). Backend 110/110, frontend 73/73, code **122/122** (+7), gallery DOM 7/7, web UI e2e ok,
MCP App e2e ok, `check:pack` ok, typecheck ok, `npm run try` ok (14 steps).
On `main`'s `code/src` with the new tests: `gemini-session.test.ts` cannot load (no Gemini exports), the
Gemini end-to-end test fails, and `npm run try` stops at step 9.

## Not done

- Not run inside Gemini CLI: that it loads GEMINI.md and `context.fileName` rests on its docs and loader code.
- A Gemini CLI session started in a folder inside the repository is not found (the file names only its folder's hash or short name).
- `baton_resume` (the MCP tool) returns the Gemini text but writes no file, as for Cursor.
- A receiver older than this change finds no brief in a Gemini CLI handoff; the code state still resumes.
