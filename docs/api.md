# Hub API

The hub speaks plain JSON over HTTP. The `baton-agent` client library wraps all of it; this page documents the wire format for anything that cannot use the client.

Base URL is wherever you run the hub (default `http://127.0.0.1:8787`).

## Tokens and identity

Every request (except `/healthz`, `/v1/hub`, `/v1/spaces` and `/v1/shared/*`) needs a space token:

```
Authorization: Bearer bt_<space>_<secret>     read-write
Authorization: Bearer br_<space>_<secret>     read-only
```

Tokens are issued when a space is created (`POST /v1/spaces`) and can be passed as `?token=` instead of a header for plain `GET` links. Only token hashes are stored on the hub.

Identity is self-declared per request with `X-Baton-User`, `X-Baton-Agent` and `X-Baton-Machine` (percent-encoded; default `anonymous` / `unknown` / `unknown`). These labels are recorded as an artifact's provenance; they are not authentication.

## Errors

Errors are `{"error": {"code": "...", "message": "..."}}` with these codes:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `bad_request`, `bad_json`, `bad_name`, `bad_tags`, `bad_parent`, `empty` | Invalid input; the message says what to fix. |
| 401 | `unauthorized` | Missing or invalid token. (`baton-agent`'s client raises `no_token` itself, before any request, when no token is configured.) |
| 403 | `read_only`, `signup_closed` | A read-only token tried to write, or space creation needs the admin token. |
| 404 | `not_found`, `no_space` | No such artifact, space or share link. |
| 409 | `too_many_acks` | This artifact version already has 50 acknowledgements. |
| 413 | `too_large` | Artifact or request body over this hub's limit (see [Limits](#limits)). |
| 429 | `rate_limited` | Too many writes to this space in the last minute, or too many space creations (or admin-token attempts) on this hub. |
| 500 | `blob_missing`, `blob_corrupt` | The record exists but its stored bytes do not (`blob_missing`), or no longer match their content address (`blob_corrupt`: bit rot, an edited or half-written file). Both should not happen; the message says how to recover. |
| 500 | `internal` | Anything unexpected; the hub logs the details. |
| 503 | `too_many_streams`, `too_many_waiters` | This space already has 100 live event streams, or 200 waiting inbox requests. |
| 503 | `shutting_down` | The hub is stopping; retry in a moment. |
| 503 | `storage_failed` | Only with `BATON_FSYNC=1`: the hub could not confirm a write reached its disk, so it was not saved, and the space takes no more writes until the hub restarts. Reads keep working. |
| 507 | `quota`, `too_many_spaces` | The space or hub is full. |
| 507 | `disk_full` | The hub's disk is full; nothing was saved. |

## Hub

| Endpoint | Returns |
| --- | --- |
| `GET /healthz` | `{"ok": true, "name": "baton-hub", "version": "0.1.0"}` |
| `GET /v1/hub` | `{"name", "version", "open_signup", "limits": {"max_artifact_bytes", "max_space_bytes"}}`. `open_signup` is false when `BATON_ADMIN_TOKEN` is set. |

## Spaces

`POST /v1/spaces` `{"name": "..."}` creates a space. With `BATON_ADMIN_TOKEN` set it needs `Authorization: Bearer <admin token>` (403 `signup_closed` otherwise). It returns `201` and:

```json
{ "space": { "id": "...", "name": "...", "created_at": "..." },
  "token": "bt_...", "read_token": "br_...", "hub": "https://...",
  "invite_url": "https://.../#t=bt_...", "read_invite_url": "https://.../#t=br_..." }
```

`GET /v1/space` returns the space, your role, your identity, totals and up to 100 members (with `last_seen` and `published`).

## Artifacts

`POST /v1/artifacts` publishes:

```json
{ "name": "plans/auth.md", "content": "# ...", "content_base64": "...",
  "mime": "text/markdown", "tags": ["plan"], "message": "please review",
  "to": "bob/codex", "parent": "art_..." }
```

Provide `content` (UTF-8 text) or `content_base64` (binary). Using an existing name creates a new version, and the reply is `201`. The response is `{"artifact": {...}, "unchanged": false}`. The artifact record has `id`, `name`, `version`, `seq`, `kind`, `mime`, `text`, `size`, `sha256`, `tags`, `message`, `to`, `parent`, `author` (`user`, `agent`, `machine`), `created_at`, `ack_count`, `acks` (on single-artifact responses), `preview` (single-artifact responses) and `share` once shared. **Listings are compact**: they carry `ack_count` but not the acknowledgements themselves or the content preview.

Publishing the same content, message, tags, addressee and parent as the latest version returns `200` with `unchanged: true` and creates nothing, so retries are safe. The exception is an addressed publish that has already been acknowledged: that is a new delivery and creates a new version. A new version keeps the previous addressee unless it names another one, so an update does not silently cancel a handoff; pass `"to": ""` to drop the handoff.

Each name keeps its newest 100 live versions by default (per-hub `BATON_VERSIONS_PER_NAME`; 0 keeps everything). Older versions are pruned on publish and their bytes are freed; version numbers keep counting up, so they are never reused.

| Endpoint | Returns |
| --- | --- |
| `GET /v1/artifacts?q=&name=&prefix=&tag=&author=&to=&kind=&all_versions=1&since_seq=&before_seq=&limit=` | `{"artifacts": [...], "seq": N}`, newest first: the latest version of each name unless `all_versions`. `since_seq` returns only newer artifacts (`seq` greater than it); `before_seq` returns only older ones (`seq` smaller than it), so a client can page backwards through a space: pass the smallest `seq` on the page as `before_seq` for the next one. `limit` defaults to 50 (1–500). `seq` is the space's sequence number, to pass as `since_seq` next time. |
| `GET /v1/resolve?name=&version=&content=1&max_bytes=` | `{"artifact": {...}}`, with `content` and `truncated` when asked |
| `GET /v1/history?name=` | `{"versions": [...]}` newest first |
| `GET /v1/artifacts/:id?content=1&binary=1` | `{"artifact": {...}}`; `binary=1` adds `content_base64` |
| `GET /v1/artifacts/:id/raw` | The bytes, under a sandbox content security policy. Text (HTML and SVG included) is served `inline` as `text/plain` (JSON as `application/json`); PNG, JPEG, GIF and WebP images and PDFs `inline` with their own type; everything else as an `attachment`. |
| `POST /v1/artifacts/:id/ack` `{"note": "..."}` | `{"artifact": {...}}`; 409 `too_many_acks` once a version has 50 |
| `DELETE /v1/artifacts/:id` | `{"deleted": id, "name": ..., "version": N}` |
| `POST /v1/artifacts/:id/share` | `{"artifact": {...}, "share": "...", "url": "https://.../s/..."}` |
| `DELETE /v1/artifacts/:id/share` | `{"artifact": {...}}` |

### Handoffs

`to` addresses one or more recipients, comma separated: a user (`bob`), an agent (`codex`), a pair (`bob/codex`), a machine (`bob@bob-linux`), a full triple (`bob/codex@bob-linux`), or everyone (`*`). Matching is case-insensitive.

`GET /v1/inbox?wait=&limit=` returns handoffs addressed to you, published by someone else, and not yet acknowledged, newest first, as `{"artifacts": [...], "total": N, "you": {...}}`. `limit` defaults to 100 (1–500); `total` is the real count when the page is capped. A direct handoff closes on the first acknowledgment; a broadcast stays open until every recipient acknowledges it. `wait=30` long-polls up to 30 seconds and returns as soon as a publish addressed to you (or to everyone) arrives; publishes meant for other people do not wake it. A space allows 200 waiting requests at once; beyond that the hub answers 503 `too_many_waiters`.

### Live events

`GET /v1/events` is a server-sent event stream for the token's space. Events are `published`, `acked`, `deleted`, `shared`, `unshared` (each with the artifact), plus `hello` (with the current `seq`) and `ping` every 25 seconds. Each frame's `id` is the event's `seq`, so a client that reconnects catches up with `GET /v1/artifacts?since_seq=`. A space allows 100 live streams at once; beyond that the hub answers 503 `too_many_streams`. A client that stops reading is disconnected once 1 MiB of events is waiting for it.

### Activity

`GET /v1/activity` returns the token's space and its stored event log (`log.jsonl`) as a chronological timeline, oldest first: `{"space": {...}, "events": [{"action", "at", "actor", "name"?, "version"?, "to"?, "note"?}], "total": N}`. `action` is `published`, `acked`, `deleted` or `joined`; `joined` is derived from the log (the first time an identity appears, since the log keeps no join record) and carries no artifact. `actor` is the identity (`user`, `agent`, `machine`), `at` the time as the log recorded it (ISO 8601), `to` the addressee of a publish that named one and `note` an acknowledgement's note. Shares and unshares carry no actor or time in the log and are not listed; message bodies and content never appear. A read-only token may ask; a space with an empty log returns `events: []` and `total: 0`.

## Limits

| Limit | Default | Set with |
| --- | --- | --- |
| One artifact | 25 MB (decoded) | `BATON_MAX_ARTIFACT_BYTES` |
| Request body of a publish | the artifact limit × 1.4 + 64 KB (base64 overhead) | follows the artifact limit |
| Request body of space creation and of an ack | 16 KB | fixed |
| All artifacts in a space | 1 GB | `BATON_MAX_SPACE_BYTES` |
| Live versions per name | 100 (older ones are pruned on publish) | `BATON_VERSIONS_PER_NAME` (0 keeps all) |
| Acknowledgements per version | 50 | fixed |
| Writes per space | 300 per minute | `BATON_WRITES_PER_MINUTE` |
| Spaces per hub | 10,000 | fixed |
| Tags | 20 per artifact, 1–40 characters of `a-z 0-9 . _ : -` | fixed |
| Names | 1–200 characters of letters, digits, space and `._/@+()-`, no empty, `.` or `..` segment | fixed |
| Request headers / whole request | 15 s / 300 s to arrive | fixed |

**The remote MCP gateway has a smaller limit.** `baton-mcp --http` keeps the MCP SDK's 4 MB limit on each JSON-RPC request, so a remote agent or chat host can publish at most about 4 MB of inline text through `baton_publish`; a larger request gets HTTP 413 from the gateway and never reaches the hub. This is deliberate (owner decision, 2026-12-11). The hub's 25 MB applies to everything else: the REST API, the `baton` CLI, and a local `baton-mcp` (stdio), where `baton_publish` with `path` sends the file straight to the hub.

**Over stdio, `baton-mcp` frames and checks each line itself** (`code/src/stdio.ts`). One JSON-RPC message is one line; a line may be up to `STDIO_MAX_LINE_BYTES` = 157,548,544 bytes (6 × the 25 MB content limit + 256 KiB: enough for any request the tool schemas accept, even with every character JSON-escaped). A bigger line is dropped up to its newline and answered once with JSON-RPC error `-32000` (`Payload Too Large: ...`, id `null`), and the session keeps serving. A line that is not JSON gets `-32700` Parse error; valid JSON that is not a valid JSON-RPC 2.0 message gets `-32600` Invalid Request, with the id the line carried when it had one (a malformed notification-shaped line — a method, no id — is dropped without a reply, as JSON-RPC requires; JSON-RPC batches are refused with `-32600`). Empty lines are ignored and a CR before LF is dropped. When stdin closes, or stdout breaks (EPIPE), the server exits with status 0 within about 100 ms (`STDIO_EXIT_GRACE_MS`), abandoning tool calls still waiting on the hub (an `baton_inbox` long-poll can wait 30 s).

**The HTTP gateway answers bad requests with JSON errors too.** Malformed JSON gets HTTP 400 and a JSON-RPC `-32700` error, JSON that is not a valid JSON-RPC message gets HTTP 400 and `-32600` (`id: null` in both), a notification gets 202 with no body, and a body over 4,194,304 bytes (4 MiB) gets HTTP 413 and `-32000` `Payload Too Large: Request body must not exceed 4194304 bytes`; a body of exactly 4,194,304 bytes is served. `baton-mcp --http` refuses a bad or busy `--port` (or a host this machine does not have) with one `baton-mcp: ...` line on stderr and exit status 1.

## Durability

By default an acknowledged write survives a crash or kill of the hub process, and a full disk (507 `disk_full`, nothing half-written), but not a power cut or kernel crash. With `BATON_FSYNC=1`, every write is flushed to stable storage before its `2xx` and its live event, so it survives those too, at a throughput cost (see [hosting](hosting.md#operations)). In that mode, reads and the `seq` in listings and `hello` also reflect only flushed records: a read that arrives while a write is being flushed waits for it (a few milliseconds).

A write reported as failed is cut back off `log.jsonl` at once (a failed append that left only part of a record, whose cut-back also fails, leaves the next record starting behind a `#` line). If the cut-back fails after a durable flush, or after an append whose whole record had landed, the space's `log.cut.json` sidecar names the byte ranges of the failed writes and a sha256 of their bytes before the error is returned; replay removes the union of every matching range (each replaced by a `#` line, so a torn record never joins the next one), ignores reversed, out-of-range or stale ranges, and the next start's compaction drops the bytes and deletes the sidecar. A durable start flushes a sidecar still on disk right after the log; only if the sidecar cannot be written either does the hub warn that a restart may replay writes reported as failed (see [hosting](hosting.md#operations)).

## Public share links

`GET /v1/shared/:share` and `GET /v1/shared/:share/raw` need no token. They reveal that one version: `name`, `version`, `kind`, `mime`, `text`, `size`, `message`, `tags`, `author`, `created_at` and, with `content=1`, `content` and `truncated`. They never include the addressee, the acknowledgements, the artifact id or the space id, because those belong to other people. Revoke by deleting the share on the artifact.

## MCP tools

The `baton-mcp` server exposes the same operations as tools, so an agent needs no HTTP knowledge: `baton_publish`, `baton_fetch`, `baton_list`, `baton_inbox`, `baton_resume`, `baton_ack`, `baton_history`, `baton_share`, `baton_delete`, `baton_space`, `baton_template`, and `baton_gallery` (an MCP App that renders the gallery in chat). See `README.md` for the summary of each.

`baton_template` takes an optional `name` (a handoff-note template: `bug-fix`, `review` or `release`, case-insensitive; at most 40 characters). With no name it lists them: text plus structured content `{ templates: [{ name, kind, title, when, sections }], total }` (`kind` is `handoff-note`). With a name it returns that template's Markdown to fill in and structured content `{ template: { name, kind, title, when, sections, body } }`; an unknown name is an error naming the available templates (`Unknown template "...": available templates are bug-fix, review, release.`, the name shown masked and capped). It reads no hub, repository or file, so it works in remote mode; the library exports the same templates and lookups from `code/src/templates.ts` (`HANDOFF_TEMPLATES`, `TEMPLATE_NAMES`, `findTemplate`, `requireTemplate`, `templateSummaries`, `renderTemplateList`).

`baton_resume` takes `ref`, `repo`, and optionally `version`, `branch` and `format` (`auto`, `codex`, `open-interpreter`, `claude-code`, ...; `auto` writes for the calling agent's name, else for the agent the sender named). Its structured content is `{ artifact, resume, brief? }`, or `{ handoff, resume, brief? }` when it takes a handoff kept in the repository (no hub set up, or no `ref`): `resume` is `{ branch, commits, files, matches, tree, warnings, committer?, in_place? }` (`in_place: true` when the checkout already had the sender's files, so nothing was rebuilt and `branch` is the current one), and `brief` is present when the handoff carries a session brief.

`baton_publish` with `code_from` makes a code handoff; `from_session` (`true` or `"latest"`, an agent name, a session id or id prefix, or a transcript path) adds a session brief as `baton handoff --from-session` does, and `prompts: true` includes the session's first and latest request (left out by default; it needs `from_session`). Without `to`, a Claude Code session goes to `codex` and a Codex session to `claude-code`. Its structured content is `{ artifact, unchanged, code_state, brief? }` from a hub, or `{ handoff, dir, code_state, brief? }` when the server is local (no hub set up) and keeps the handoff in the repository's `.git/baton/handoffs/` with `saveLocal`, as `baton handoff` does; a local server refuses a publish without `code_from`, and a remote (`--http`) server refuses `code_from` and `from_session`.

### Session briefs in a handoff

`baton handoff --from-session` adds a session brief to the handoff markdown, between the note and `## Code state`: an HTML comment `<!-- baton-session:v1 {json} -->` (any `--` inside the JSON is written `-\u002d`) followed by a readable `## Session brief` section. The JSON (`SessionBrief`, `code/src/brief.ts`):

| Field | Meaning |
| --- | --- |
| `v` | `1` |
| `agent` | `claude-code`, `codex`, `open-interpreter` (Open Interpreter, a fork of Codex), `cursor`, `gemini`, `opencode`, `copilot`, `cline`, `aider`, `roo`, `kilo`, `zed`, `vscode` (Copilot Chat in VS Code), `goose`, `continue`, `qwen` (Qwen Code), `crush` (Crush), `kimi` (Kimi CLI), `codebuff` (Codebuff), `codewhale` (Codewhale), `freehand` (Freehand), `forge` (Forge), `openhands` (OpenHands), `vibe` (Mistral Vibe), `amazon-q` (Amazon Q Developer CLI), `deepcode` (Deep Code CLI), `mimocode` (MiMo Code), `omp` (oh-my-pi), `pi` (pi), `jcode` (jcode), `janus` (Janus), `reasonix` (Reasonix), `qoder` (Qoder CLI), `qodercn` (Qoder CLI CN), `droid` (Factory Droid CLI), `devin` (Devin CLI): whose session it was (a receiver older than Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI, Devin CLI or Open Interpreter support finds no brief in such a handoff; the code state still resumes) |
| `session`, `started`, `ended` | session id (up to 100 characters) and its time span (ISO, UTC) |
| `target` | the receiving agent the sender named (`--to`) |
| `goal`, `latest` | the first prompt and the latest one (if different), up to 2,000 characters each; only when the sender passed `--prompts` (`buildBrief(rec, { prompts: true })`); otherwise absent and `prompts_omitted: true` |
| `prompts`, `commands`, `tool_calls` | counts |
| `plan`, `plan_tool` | up to 40 `{ step, status }` (`pending`, `in_progress`, `completed`) and the tool they came from |
| `files`, `files_outside` | up to 60 `{ path, change }` (`edited`, `created`, `deleted`), relative to the repository; files outside it are only counted |
| `failed` | up to 5 `{ command, exit? }`: commands whose most recent run failed |
| `unrecorded` | up to 10 command lines run whose outcome the session's record does not hold (Cursor's: its transcript has no tool results; Gemini CLI's when it kept a run's output without the exit code, or the run went to the background; OpenCode's for a background run, a process it lost, or a run the session ended during; Copilot CLI's for a run with no result, cut off on resume, still running or stopped; Cline's for `Command executed.` with no exit code, a run still running or cancelled, or one with no result; Aider's for every command but a failed `/test` or auto-test: it writes no exit code; Roo Code's for a terminal that reported no exit code, a run still running or one with no result; Kilo Code's as OpenCode's; Zed's for a command that ended with no exit code, one you stopped, or one with no result); Copilot Chat in VS Code's for a command with no recorded exit code, or one the person stopped; Goose's for a result with no exit code (older releases) or a run with no result; Continue's for a `cn` command that returned normally (its record does not say how it ended), a background run, or one with no end; Crush's for a background run nobody read back, an interrupted run, one with no result, or one whose output ends in `Error:`; Kimi CLI's for a background run nobody looked at, a run it could not finish (`Command execution failed`), or a call with no result; Forge's for a `shell` result with no `exit_code` (killed by a signal) or a call with no result; Codewhale's for a background run, a run moved to the background, a call with no result, or a failed shell call whose error has no exit code or status line; Freehand's for a Freehand error running it, an interrupted run, an output with no closing `[exit ...]` line, or a call with no result; OpenHands's for a run whose terminal returned no exit code (`-1`: still running or timed out without a timeout message), the terminal failing while it ran, or a call with no result; Mistral Vibe's for a background run, a cancelled run, one still running, or a call with no result; Codebuff's for a command whose output the chat kept (stdout+stderr only, no exit code), a background run, a timed-out or aborted run, one with no result, or one its tool could not start (`errorMessage`); Deep Code CLI's for a background run nobody saw end, or a call with no result; pi's for a run aborted, or a call with no result; jcode's for a run promoted to or started in the background, Janus's as pi's (it runs the pi engine), or a call with no result; Qwen Code's for a background run, a run the person stopped, or a call with no result, each once; MiMo Code's as OpenCode's (its bash tool keeps the exit code the same way); Reasonix's for a `bash` result whose `tool_execution.state` is `background_started` or `running` (its `not_run` or `tool_failure` never ran); Amazon Q Developer CLI's for an `execute_bash` or `execute_cmd` result that is not the JSON it returns or has no `exit_status`, or a call with no result (a cancelled, refused, blocked or invalid call never ran); Factory Droid CLI's for a background `Execute` run or one with no result; Devin CLI's for a background `exec` / `shell_command` run or one with no result; absent when there are none. Shown as "outcome not recorded by Cursor" (or Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Factory Droid CLI, Devin CLI), never as passed or failed |
| `commits` | up to 10 `<short hash> <message>` strings, up to 200 characters each: commits the session made itself (Aider commits every edit; `/undo` ones are dropped); absent when there are none |
| `questions` | up to 5 open questions the agent asked |
| `masked`, `truncated` | how many secrets were masked; whether anything was cut to fit (32 KB in all) |

A receiver checks every field again (types, enums, the same caps) before using it, since the artifact comes from someone else. What goes in and what never does: [decision 015](../key_decisions/2026-12-19-015-session-brief-privacy.md).

### Portable handoff bundles

`baton export <session-id|latest|AGENT> --out FILE.baton.json` writes one JSON file (`HandoffBundle`, `code/src/bundle.ts`) that carries everything a brief is built from, so a session can move to a machine with no session store and no hub:

| Field | Meaning |
| --- | --- |
| `format` | `baton-handoff-bundle` |
| `version` | `1` (a bundle from a newer version is refused with its number) |
| `created_at` | ISO time the bundle was written |
| `masked`, `truncated` | secrets and home folders masked; whether anything was capped or trimmed to fit |
| `tags` | absent when none; local labels put on the bundle with `baton tag` / taken off with `baton untag` (lowercase, 1-40 chars of `a-z`, `0-9` and `._:-`, at most 20, deduplicated — the hub's artifact tag rule). Not covered by `checksum`, so tagging never invalidates an export; an untagged bundle has no `tags` key |
| `record` | `{ id, agent, cwd?, start?, end?, prompts, plan, plan_tool?, files: [{ path, change }], commands: [{ command, failed, exit?, unrecorded? }], questions, tool_calls, commits? }` — file paths relative to `cwd`; prompts, plan steps, commands, questions and commits masked and capped (prompts 8,000 chars, plan steps 2,000, commands 2,000, questions 2,000); never reasoning, tool outputs or file contents |
| `checksum` | sha256 hex over the canonical JSON (object keys sorted at every level) of every field above |

`baton tag FILE.baton.json <tag>...` (`code/src/bundle-tags.ts`) writes tags into the bundle's own `tags` array, outside the checksum; `baton untag FILE.baton.json <tag>...` removes them (the last one drops the field); `baton tags [FILE.baton.json] [--repo DIR] [--json]` lists every tag across the folder's bundles (count first, with the bundles that carry each) or one bundle's tags; `baton bundles --tag TAG` keeps only bundles carrying every named tag. Tagging validates the bundle with `parseBundle` first; a bundle with malformed `tags` fails `parseBundle` (and so `baton verify`) with `Invalid handoff bundle: tags…`, while `baton verify`'s summary and `baton bundles` carry valid tags as `tags` (and a broken bundle's tags are still read from its file, since they sit outside the checksum).

`baton import FILE.baton.json` checks the size (at most 2 MB), JSON shape, `format`, `version`, `checksum`, field types, enums and the same caps, rejecting anything else with a clear error, then stores the bundle in `.git/baton/sessions/` (never committed) so `baton handoff --from-session <id|agent|latest>` finds it when the local session store has no match. `baton brief --from-bundle FILE.baton.json --agent TARGET [--prompts] [--write]` validates the bundle, turns it back into a `SessionRecord` (`bundleToRecord`) and builds the brief with `buildBrief` for the target agent's format.

`baton report <session-id|latest|AGENT|bundle.baton.json> [--repo DIR] [--html FILE | --md FILE] [--no-prompt] [--json]` reads a session the way `baton handoff --from-session` does (or a bundle file / an imported bundle), builds the same brief with `buildBrief` (goal and latest prompt included unless `--no-prompt`), and turns it into a `SessionReport` (`buildReport`, `code/src/report.ts`): `title`, `agent`, `agent_label`, `session`, `started`/`ended`/`time`, `goal`/`latest`, `done` (completed plan steps) and `commits`, `next_steps` (open plan steps) and `questions`, `files`/`files_outside`/`files_untraced`, `failed`/`unrecorded` commands, `counts`, `truncated`. `renderReportMarkdown` prints it as Markdown (the default on stdout, or written with `--md FILE`); `renderReportHtml` writes one self-contained HTML file (inline CSS, no scripts or external requests, escaped text, print-friendly, agent/session/time header) for `--html FILE`. Reasoning, tool output and file contents are never included.

`baton verify <FILE.baton.json> [--json]` checks a bundle without importing it or writing anything (`verifyBundleFile` / `verifyBundleText` / `renderVerify`, `code/src/verify.ts`): it reads the file, checks the size, JSON shape, `format`, `version`, the checksum recomputed with `bundleChecksum` over the canonical JSON exactly as `baton export` writes it, and every field, type, enum and cap (through `parseBundle`). It prints `OK` and a masked summary — `VerifySummary`: `format`, `version`, `checksum`, `computed_checksum`, `checksum_ok`, `session`, `agent`, `agent_label`, `title` (made from the files changed, as the timeline's fallback), `time`, `started`/`ended`, `files_changed`, `commands`, `next_steps` (plan steps not completed), `questions`, `prompts`, `exported_at`, `masked`, `truncated`, `tags?`, `cwd?` — or exits 1 with a clear message on a missing or bad file, wrong format or version, or checksum mismatch. `--json` prints `{ ok, errors, summary }` (`summary` is `null` when the file is not a bundle of this format and version; on a checksum mismatch it still describes what the file claims to hold, masked, with `checksum_ok: false`).

`baton doctor [--repo DIR] [--json]` checks this machine's Baton setup without writing or importing anything (`runDoctor` / `renderDoctor`, `code/src/doctor.ts`). Five checks, in this order, each `{ name, state, detail, fix? }` with `state` one of `ok`, `warn` or `fail`: `config` (the config file exists and parses as a JSON object with string fields; missing is `warn`, unreadable/bad JSON/wrong type is `fail`); `hub` (no hub configured is `warn`; otherwise `GET /v1/hub` with a 2 s timeout, over HTTP or pinned TLS through `hubFetch`, no token sent: reachable is `ok`, connection refused or timeout is `warn`, a non-Baton answer, bad address, pin mismatch or untrusted certificate is `fail`); `pin` (no pin is `ok`; a pin must be a SHA-256 fingerprint and go with an `https://` hub; a pin saved for another hub is a `warn` that it does not apply); `handoffs` (reads `.git/baton/handoffs`: `ok` with the handoff count and waiting / picked up / sent counts when every record and its content parse, `fail` naming each unreadable file and a fix, `warn` outside a git repository); `identity` (`whoami`: with a reachable hub and a saved token it calls `GET /v1/space` and reports the space and access; otherwise the local `user/agent@machine`; no token with a reachable hub is `warn`, a rejected token `fail`). `DoctorReport` is `{ ok, checks }`; `ok` is true when no check failed (warnings are allowed). `renderDoctor` prints an aligned table, each `fix:` under its row, and a `Summary: N ok, N warn, N fail — healthy | needs attention.` line. The command exits 1 when `ok` is false. It never writes, imports or changes the config, `.git/baton` or the repository.

`baton_gallery` takes `q`, `tag` and `author` (a user, agent or machine name, the hub's `author` filter on `artifacts`; the view narrows its `inbox` by it too). Its structured content is `GalleryContent` in `baton-protocol`: `space` (as `GET /v1/space`), `artifacts` (the latest version of each matching name, at most `limit`), `limit`, `inbox` (a capped page of your open handoffs), `inbox_total` (their real count), `seq`, and `query` (`q` and `tag` the gallery was opened with).
