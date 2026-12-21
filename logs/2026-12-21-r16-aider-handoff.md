# 2026-12-21 round 16: Aider in a handoff, both ways (branch `r16/baton-aider`)

After Cline (round 15), Aider (`aider-chat`, the terminal pair programmer): `baton handoff --from-session`
read seven agents' sessions, and `baton resume` wrote nothing Aider would read.

## Sources

Aider and every other agent were not installed, run or signed in to; no real history was captured.

Aider's public source, github.com/Aider-AI/aider, tag `v0.86.2` (the newest release tag), fetched as raw files into a
scratch folder and read, never run:

- `aider/args.py`: `--chat-history-file` (default `<git root>/.aider.chat.history.md`, or the same name in the
  current folder with no repository), `--input-history-file` (`.aider.input.history`), `--read`.
- `aider/io.py`: the header `"\n# aider chat started at YYYY-MM-DD HH:MM:SS\n\n"` (local time, no zone) written
  at every start; `user_input` (`#### ` per line, `<blank>` for an empty message); `ai_output` (the reply as it
  is, no prefix); `tool_output` / `tool_warning` / `tool_error` and the question plus answer of `confirm_ask`
  (`> ` lines); `append_chat_history` (`blockquote`, `linebreak`: every line of ours ends in two spaces, and the
  file is opened in text mode, so CRLF on Windows).
- `aider/coders/base_coder.py`: `Applied edit to <path>`, `Did not apply edit ... (--dry-run)`,
  `Create new file?` (path as its subject), `Running <command>` after `Run shell command?`, `Added N lines of
  output to the chat.`, `Attempt to fix lint errors?` / `Attempt to fix test errors?`, the auto-lint errors as
  `tool_warning`; `aider/repo.py`: `Commit <hash> <message>`; `aider/commands.py`: `cmd_run` / `cmd_test` (the
  output joins the chat only on a non-zero exit for `/test`), `cmd_lint`, `cmd_undo` (`Removed:`, `Now at:`),
  `cmd_read_only` (`/read`: paths relative to the repository root, quoted names allowed); `aider/main.py`
  (`--read` paths resolved from the current folder; config search path; `check_gitignore` adds `.aider*`);
  `aider/run_cmd.py` (output goes to `print`, never the history file; the exit status is returned, not logged).
- Docs at the same tag: `website/docs/config/aider_conf.md` (`.aider.conf.yml` is read from the home folder, the
  repository's top and the current folder, later ones winning; lists as `read: [a, b]` or a bulleted list),
  `website/docs/usage/conventions.md` (`/read CONVENTIONS.md`, `aider --read CONVENTIONS.md`, `read:`).

## Reading (what the brief carries)

- Where: `<repo top>/.aider.chat.history.md`, or the file `AIDER_CHAT_HISTORY_FILE` or `chat-history-file:` in
  the repository's `.aider.conf.yml` names (relative names from the repository). Not followed: a `.env`, the home
  folder's `.aider.conf.yml`, `--config`. The file is found for the folders `findSessions` already tries (the
  checkout's top and the folder given), one entry per history file, `/var` and `/private/var` counted once.
- The last session: the lines after the last `# aider chat started at` header; when it has no input that works
  (Aider started and closed again, only `/exit`, `/add`, `/ls`), the newest one that has some. Read from the end
  of the file (4 MB, widened up to 64 MB until the session's header is in view).
- Told apart by Aider's own trailing two spaces: a `#### ` or `> ` line without them is a Markdown heading or
  quote in a reply, not the person's message or a tool line.
- Goal / latest: the person's messages. `/ask`, `/code`, `/architect`, `/context` with text count as requests;
  other `/commands` and a group-preference echo of a confirm prompt do not.
- Files: `Applied edit to <path>`; new when `Create new file?` was answered `y` just before. A commit that `/undo`
  took back (`Removed: <hash>`) is dropped, with the files applied since the commit before it. Commits are
  new in the brief (`commits`, up to 10): `<short hash> <message>`; files cannot be read off a commit line.
- Commands, with **no exit code anywhere in the file**: `/test` followed by `Added N lines of output to the chat.`
  failed (non-zero, number unknown), else it passed; an auto-test or auto-lint the person was asked to fix
  failed (the question is the record) until a later `Applied edit` after a "yes" says the fix landed; `/lint`
  failed when `Fix lint errors in <file>?` follows. Every other command (`/run`, `!cmd`, `/git`, `Running <cmd>`
  after a suggested command the person allowed) is "outcome not recorded by Aider". A suggested command that
  was refused never ran: no `Running` line, so none is listed.
- Open question: the last reply (prose, fences removed) ends in a question and no real message followed (a `/exit`
  or `/add` is no answer).
- Never kept: replies, SEARCH/REPLACE bodies, lint or test output, file contents.

## Resuming (where Aider reads the brief)

Aider reads no instruction file by itself. So the brief is `.baton/handoff.md` (first line `HANDOFF_MARK`; listed in
`.git/info/exclude`), and:

- no `.aider.conf.yml` at the repository top, git tracks none, and the home folder's has no `read:` (a repository's
  list would replace it): Baton makes one, first line a Baton mark, `read: ['<absolute path>']`, excluded from git.
  The absolute path because `read:` is resolved from where Aider starts. A new Aider started in the repository
  reads the brief with no further step;
- one Baton made earlier: made again;
- the repository's own `.aider.conf.yml` (tracked or not), or a home `read:`: not touched; the output says why and
  prints `/read .baton/handoff.md` (for a running Aider: `/read` resolves from the repository root) and
  `aider --read .baton/handoff.md`;
- a tracked `.baton/handoff.md`, or one Baton did not write: left alone, brief printed instead.

`BATON_AIDER_HOME` (ours, like `BATON_CLINE_DIR`) replaces the home folder for the `read:` check, so no test or sandbox
looks at a real `~/.aider.conf.yml`.

## Carried as code?

Aider's `.aider.chat.history.md` is untracked, and `check_gitignore` only offers `.aider*` for `.gitignore`: when the
person said no, the history (everything typed and answered) and a `.aider.conf.yml` (which can hold API keys) would
have gone into the handoff's code patch. Both, with `.aider.input.history` and `.aider.llm.history`, are now on
`SECRET_NAME`, so they are "left out (names suggest secrets)", as `.env` is. The e2e test shows the history left out
of the handoff and absent from the next one's `code_state.files`.

## Tests (Node 20.19.4)

`npm test -w code`: 237 tests, 236 pass, 1 skip (baseline 227 pass + 1 skip, 9 new). New: `aider-session.test.ts`
(8: the story, CRLF, brief fields and leaks, format for Aider, reading rules incl. headings in replies and empty
last sessions, open questions and fix resolution, finding the file incl. env and conf and `--from-session <path>`,
a history of many megabytes, the writer's every branch), one e2e in `session-handoff.test.ts` (Aider to Codex;
Claude Code to Aider with a made conf, then beside the repository's own conf). `npm run typecheck` clean; `npm run
try` passes with the new steps 19 to 22 (Aider to Codex, Claude Code to Aider, hub publish, teammate clone). One
existing assertion changed: `formatFor('aider')` is now `aider`, no longer the example of an unknown agent (`zed` is).
Built and run from a scratch copy under `~/.cache` (no `node_modules` in the worktree).

## Limits

- Nothing was run against a real Aider; the fixtures follow the source. Aider's startup lines vary by version.
- A multi-line `tool_output` quotes only its first line (`io.py`): a multi-line commit message or a multi-command
  `Run shell commands?` subject leaves its other lines as unquoted text. They read as reply text and are ignored;
  `Running <cmd>` lines still list what ran.
- Times: the header has no zone; it is read as this machine's local time, so a history copied from another zone
  shows a shifted start. The end is the file's last write.
- The history is the repository's, so a session started in a subfolder of the repository is the same file.
- Aider has no MCP client, so there is no `mcp-config --client aider`; `baton_resume`'s `format: aider` only changes
  the text it returns.
