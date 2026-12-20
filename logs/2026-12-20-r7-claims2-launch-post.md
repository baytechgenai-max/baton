# 2026-12-20 r7 claims audit: the launch drafts

`docs/launch-post.md` and `docs/launch-post.html` (owner-posted drafts) checked against `main` (e6e1490),
CI run 50581191012 (all seven jobs green: Linux Node 20 and 22, macOS, Windows, browser, docker, quick start)
and a clean clone built and run under a cache folder.

| Draft said | Now | Evidence |
| --- | --- | --- |
| make the repository public, `<repository-url>` | public, https://github.com/baytechgenai-max/baton | GitHub 200 |
| ten MCP tools | eleven (`baton_resume` added) | `registerTool` / `registerAppTool` in `code/src/server.ts` |
| 215 tests (109 / 70 / 36), CI run 49370976125 | 276 (110 / 72 / 94), run 50581191012; one hub test skipped on Windows | CI log `# tests` lines |
| Windows is untested; all tests on one machine | CI on Linux, macOS, Windows; two-machine test in Docker containers; two physical machines not tried | `.github/workflows/ci.yml`, README Status |
| not yet in a real chat host | MCP Inspector 2.20.0 and Open WebUI 0.14.3 by a robot (2026-12-20); not Claude, ChatGPT or VS Code | `docs/HOST_RUNS.md` on main (93e17a2) |
| replay: five steps, about twenty seconds (html) | two parts, about 45 seconds, handoff first | README, live page |
| Try it: demo only | `npm run try` added (to Codex and back, 2.6 s here after the build) | clean-clone run |
| token file mode 0600 | 0600 on macOS and Linux; Windows uses the profile's ACL | `code/src/config.ts` |
| CLI list | adds `handoff`, `resume`, `up`, `init`, `join` | `baton --help` |

npm: `baton-protocol`, `baton-hub`, `baton-agent` 404 on the registry (free); `baton`, `baton-mcp` taken. No `npx` line in
either draft. Benchmark numbers kept as the README states them (not rerun). The rename script still handles the
drafts (dry run).
