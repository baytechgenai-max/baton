# 2026-12-28 round 47: MCP resilience — stdio framing, malformed JSON-RPC answers, prompt exit (branch `r47/baton-mcp-resilience`)

Base: `main` `bda618a` (after merging the templates and baton-gap rounds and the CI fix that expects 12 tools).
Scope: Baton's MCP layer (`code/src/mcp.ts`, `code/src/server.ts`, `code/src/http.ts`, new `code/src/stdio.ts`).
Goal: a hostile, buggy or vanishing MCP host/agent must not crash, hang, leak or wedge the stdio server
or the remote HTTP gateway.

## What was probed (raw stdio lines and raw HTTP, plus the SDK client)

- Stdio malformed JSON-RPC: non-JSON lines, JSON that is not an object (`123`, `"str"`, `null`, `[1,2]`),
  `{}`, missing `jsonrpc`, missing `method` with an id, unknown keys, `result` + `error` together, an
  unknown method, `tools/call` with an unknown tool, missing / null / array / string `arguments`, missing
  or null `name`, a string id, an id of `1e20`, batches, a truncated JSON prefix, blank lines, CRLF,
  a request split across writes, a multi-byte character split across writes.
- Notifications without id: `notifications/initialized`, `notifications/cancelled` (with params, without,
  `params: null`), an unknown notification.
- Lifecycle: requests before `initialize`; `initialize` repeated three times; unknown `protocolVersion`
  (`1999-01-01`); absent `protocolVersion`; missing / null `clientInfo`; no `params` at all; a modern
  `2026-07-28` version sent as `initialize`.
- Line sizes: 2, 5, 9.5, 10.5, 11 and 26 MB lines on stdio; content at 25 MB + 1 character.
- Client disappears: stdin closed while idle, during a burst of publishes, and while `baton_inbox
  wait_seconds: 30` was long-polling the hub; stdout destroyed (EPIPE) with requests in flight.
- Concurrency: 10–12 overlapping `tools/call` (long-polls, templates, list, space, history, fetch) on one
  stdio session; a 30-call burst; a 3 MB fetch (6 MB reply, content in text and structured content).
- Arguments: every tool's limits (tags 100k entries, tags with numbers, names null/number, `content`
  null, `from_session` object / number / array / null, `prompts` string, `max_bytes` 0 / -5 / 1.5 / 1e15 /
  1e308, `limit` 0 / 201, `wait_seconds` -1 / 31, `branch` with a space, unknown `format`, `revoke: "yes"`,
  prototype keys `__proto__` / `constructor`), and `baton_publish` option pairs (`from_session` without
  `code_from`, `prompts` without `from_session`, `path` + `code_from`, `path` + `from_session`, missing
  folders, non-checkout folders, a file as `code_from`, local-only and remote servers) plus `baton_template`
  (unknown, empty, case/space, 41 characters, non-string, a secret-looking name).
- HTTP gateway: non-JSON body, `123` / `null` / `{}`, `result` + `error`, notifications, missing id,
  unknown method, unknown tool, null / array / missing arguments, a batch, wrong `Content-Type`, missing
  `Accept`, `GET`/`DELETE`/`OPTIONS`, a bad `Host` header, no `Host` (HTTP/1.0), an absolute-form URL, a
  bad percent escape in the query, a 60 KB header, a 5 MB body, bodies at 4 MiB − 16, 4 MiB, 4 MiB + 1,
  3.99 MB, 4.01 MB and 5 MB, invalid UTF-8 and NUL in the body, chunked bodies cut off, a long-poll against
  a 1 s request timeout, abrupt disconnects mid-long-poll and mid-SSE, a paused (slow) reader, 20 aborted
  long-polls at once.
- Startup: `baton-mcp --http --port abc`, `--port 99999`, `--port 70000`, a port already in use, an
  unresolvable `--host`.

## What broke (and was fixed)

1. **An 11 MB inline publish killed the stdio server silently.** The MCP SDK's `StdioServerTransport` keeps
   a 10 MB line buffer (`STDIO_DEFAULT_MAX_BUFFER_SIZE`) and closes the transport when a line is bigger.
   Baton's `INPUT_LIMITS.content` is 25 MB (the hub's default artifact limit) and is published in the tool
   schema, so a legal publish between 10 MB and 25 MB made `baton-mcp` exit 0 with no reply and nothing
   on stderr; a 25 MB + 1 content (over the documented cap) also killed the process instead of being
   refused at validation. Fixed in `code/src/stdio.ts`: a line framer sits in front of the SDK transport.
   `STDIO_MAX_LINE_BYTES = 6 × INPUT_LIMITS.content + 256 KiB = 157,548,544` bytes (six bytes per character
   is the worst case for `JSON.stringify` of a control character; 256 KiB covers every other field of a
   request at its published limit, escaped the same way), so every request the schemas accept fits.
   A bigger line is dropped up to its newline, answered once with JSON-RPC error `-32000`
   (`Payload Too Large: ...`, id null — the same code the HTTP gateway's 413 body uses), and the session
   keeps serving. 11 MB now publishes; 25 MB + 1 character is refused at validation with the field named.
2. **Malformed stdio lines were dropped without an answer.** The SDK's `ReadBuffer` skips JSON syntax
   errors silently and the transport reports schema errors to `onerror` (unset), so a buggy host got
   nothing for a truncated line, `{}`, a request without a method, or `result` + `error` together (it
   would wait for its id forever). Now each complete line is checked with the SDK's own message schema
   (`checkStdioLine`): non-JSON gets `-32700` `Parse error: Invalid JSON` (id null); JSON that is not a
   valid JSON-RPC 2.0 message gets `-32600` `Invalid Request: not a valid JSON-RPC 2.0 message`, echoing
   the id the line carried when it was a string or number; JSON-RPC batches get `-32600` naming stdio's
   one-message-per-line rule; a malformed notification-shaped line (a method, no id) is still dropped
   without a reply, as JSON-RPC requires; blank lines are ignored; a CR before LF is dropped. Valid
   messages pass to the SDK unchanged (notifications never get a reply; unknown methods `-32601`; unknown
   tools `-32602`).
3. **Closing stdin while a tool call waited on the hub left the process alive.** Closing stdin (or a
   broken stdout) closes the SDK transport and aborts in-flight requests, but Baton's tool handlers do not
   use the abort signal, so a `baton_inbox wait_seconds: 30` long-poll kept the event loop alive until the
   hub answered (up to 30 s; 45 s client timeout). Now `mcp.ts` sets `server.server.onclose` to exit 0
   `STDIO_EXIT_GRACE_MS` (100 ms) after the transport closes; the input stream is detached as soon as the
   transport closes. Measured: idle exit 6–7 ms; exit during a 30 s long-poll 108–109 ms (was > 12 s and
   would have been 30 s). Piped requests already written before EOF are still answered (checked:
   `all-at-once` 3/3 replies; request after init 1/1).
4. **`baton-mcp --http --port abc` crashed with a Node stack trace** (`ERR_SOCKET_BAD_PORT`), and a busy
   port or bad host did too. `startGateway` now throws `Not a port: <value> (a whole number from 0 to
   65535).` for a non-integer or out-of-range port, and `mcp.ts` catches a failed start (bad port, busy
   port, unresolvable host) and prints one `baton-mcp: ...` line, exit 1.

## Verified unchanged (pinned with tests, no code change)

- Notifications (no id) never get a reply or throw, including `notifications/cancelled` with no params or
  `params: null`.
- Requests before `initialize` are answered (the SDK's stateless 2025-era server does not refuse them).
- Repeated `initialize` is answered each time with the requested supported version; an unknown
  `protocolVersion` is negotiated to a version the server speaks (`2025-11-25`); missing `clientInfo`,
  missing `protocolVersion` or no params answer a JSON-RPC error (the SDK's `-32603` with its validation
  message) and the session continues; a valid `initialize` and tools still work afterwards.
- Overlapping and burst `tools/call` on one stdio session keep every id matched, every line valid JSON, no
  interleaving; a 3 MB fetch arrives whole (content in text and structured content).
- Every bad argument / option combination of `baton_publish` (`from_session`, `prompts`, `path`,
  `code_from`, local-only, remote) and `baton_template` is refused with `isError: true`, a clear message
  (validation error naming the field, or `Baton error: ...`), no stack trace, no echoed secret (a
  `sk-...` template name shows as `sk-***`), and zero hub requests.
- HTTP gateway: malformed JSON → 400 `-32700` `Parse error: Invalid JSON`; invalid JSON-RPC → 400
  `-32600` (`id: null`); notifications → 202 with empty body; unknown method → `-32601`; unknown tool →
  `-32602`; null / array / missing arguments → `-32602`; batch of pings → two SSE messages; wrong
  `Content-Type` → 415; missing `Accept` → 406; `GET`/`DELETE` → 405; bad `Host` → 400; 60 KB header →
  431; body of exactly 4,194,304 bytes → 200; 4,194,305 bytes → 413 `-32000`
  `Payload Too Large: Request body must not exceed 4194304 bytes` (`id: null`); abrupt disconnect during
  a long-poll, mid-SSE, a partial body, garbage on the socket and 20 aborted long-polls at once → no
  uncaught exception or unhandled rejection, gateway still answers `/healthz` and `ping`; a paused reader
  gets the whole 700 KB reply after resuming.

## Files

- `code/src/stdio.ts` (new): `STDIO_MAX_LINE_BYTES`, `STDIO_TOO_LARGE_CODE`, `STDIO_PARSE_ERROR_CODE`,
  `STDIO_INVALID_REQUEST_CODE`, `STDIO_EXIT_GRACE_MS`, `stdioTooLargeMessage`, `stdioErrorId`,
  `StdioLineFramer`, `checkStdioLine`, `createStdioTransport` (frames stdin, validates each line, feeds
  only valid lines to the SDK `StdioServerTransport` over a `PassThrough`, writes error replies, detaches
  the real stdin on close).
- `code/src/mcp.ts`: uses `createStdioTransport()`; sets `server.server.onclose` to exit after
  `STDIO_EXIT_GRACE_MS`; validates `--port` / `BATON_MCP_PORT` and wraps gateway startup so a bad or busy
  port or host prints one `baton-mcp: ...` line and exits 1.
- `code/src/http.ts`: `startGateway` validates `opts.port` (`Not a port: ...`); renamed the bound port
  variable to `boundPort`.
- `code/src/index.ts`: exports the new stdio helpers and types.
- Docs: `README.md` (stdio line size and errors under the remote-mode size note), `code/README.md`
  (MCP server + gateway paragraphs), `docs/api.md` (Limits: stdio framing and HTTP gateway error shapes),
  `CHANGELOG.md` (baton-agent bullet), `STATUS.md` (entry and Last updated).
- Tests: `code/test/mcp-resilience.test.ts` (new, 13 tests): framing unit tests; line-check unit tests;
  in-process framed transport with a 1024-byte cap (over-limit, split, malformed, then still serving);
  raw stdio malformed lines / notifications / unknown methods and tools / bad `tools/call` shapes / bad
  options; raw stdio lifecycle; raw stdio 11 MB publish + 25 MB + 1 refusal; raw stdio concurrency, burst
  and 600 KB fetch; raw stdio stdin-close exit, EPIPE and idle exit; `baton-mcp --http` bad/busy port;
  `startGateway` non-integer port; HTTP gateway malformed bodies, 4 MiB boundary and notification 202;
  HTTP gateway abrupt disconnects, slow reader and unhandled-error check; `baton_publish` options and
  `baton_template` refusals across hub, remote and local-only servers with a hub-call spy.

## Gates (worktree, Node 20.19.4, via `heavy.sh baton`)

- `npm run build -w code`: exit 0. Root `npm run build`: exit 0 (UI bundled: `index.html` 61,976 bytes,
  `mcp-app.html` 287,592 bytes).
- `npm run typecheck -w code`: exit 0.
- `npm test -w code`: **929 tests, 926 pass, 0 fail, 3 skipped** (the 3 zstd/sqlite tests skipped on
  Node 20 as expected), 83.5 s. Before this round: 916 tests; +13 in `mcp-resilience.test.ts`.
- `npm run check:pack`: packaging checks passed; `baton-agent` 161 files, 726.4 KB packed (was 712.2 KB
  at round 45); `check-version: ok`.
- `npm run verify`: exit 1 only on the 3 Chrome browser suites (`test:dom`, `test:app`, `test:ui`:
  `Chromium distribution 'chrome' is not found at /Applications/Google Chrome.app/...` — this machine has
  no Google Chrome, an environment limit). The rest passed: build, typecheck, backend **133/133**,
  frontend **92/92**, code **929 (926 pass, 3 skip)**, `check:pack`, `npm run try` (78.2 s).

## Limits

- A stdio line over `STDIO_MAX_LINE_BYTES` (~150 MiB) is dropped and answered with id null (the id cannot
  be read without parsing the oversized line); the client must match it by position. A line whose
  content is at the 25 MB cap but JSON-escaped to more than 6 bytes per character cannot happen for
  valid JSON (the worst escape is `\u00XX`, 6 bytes).
- The stdio server does not buffer more than one oversized line's worth of dropped bytes (it discards
  them as they arrive); it still allocates up to `STDIO_MAX_LINE_BYTES` for a legal line.
- `initialize` requests with invalid params still answer the SDK's `-32603` error with its validation
  message (not `-32602`); the session survives and a later valid `initialize` works.
- The HTTP gateway keeps the MCP SDK's 4 MiB body cap (owner decision 2026-12-11); requests over it get
  413 and never reach the hub. Tool calls already running when an HTTP client disconnects are not
  cancelled (their hub request runs to completion in the gateway process); the gateway stayed healthy
  under 20 aborted long-polls.
- `baton-mcp --http` still binds plain HTTP unless `--tls`; port validation is at startup only.
