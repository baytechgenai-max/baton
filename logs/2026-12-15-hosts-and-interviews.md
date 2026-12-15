# 2026-12-15: host steps and interview kit (docs only)

Branch `docs/hosts-and-interviews`. No code changes.

- README: new section "Use it in your chat app" (Claude Desktop, VS Code, Claude on the web,
  ChatGPT developer mode, DeepSeek Harness). Every step is marked "not yet run in these apps; the
  owner's check is in progress". Facts come from the portfolio's `REAL_HOST_CHECK.md` and its
  scripts; each command and flag was checked against the code before it was written down.
- DeepSeek Harness: core `dsh` is an MCP client only and does not render the view. The community
  plugin `dsh-mcp-apps` 0.3.1 (static read, not run) drops result `_meta` and denies app tool
  calls by default. This view draws its first render from `structuredContent`, so the first view
  should show; anything clicked in the view needs `allowAppToolCalls`.
- `docs/USER_INTERVIEWS.md`: the V3 interview kit (who, where, outreach message, the question and
  three follow-ups, a 10-minute script on the live demo, the "real if" bar, an empty results table).
- The quick-start blocks (`<!-- quickstart -->`) were not touched; the new section adds no
  `mcpServers` JSON block that the quick-start check could pick up first.
- Claude on the web and ChatGPT are written as not available: the remote gateway requires
  `Authorization: Bearer <space token>` (`code/src/http.ts`), and those connectors offer only OAuth
  or no authentication.
