# 2026-12-20, round 10c: release rehearsal and git install on Windows

Branch `r10/win-release`. CI run 50641000392 (all jobs green).

- `npm run release:rehearse` (`infra/check-pack.mjs --install --vendor`) now runs in the CI `os` job on
  macOS and Windows; `infra/git-install-check.mjs` runs in the `git-install` matrix on `windows-latest`
  (Node 24, npm 11.21).
- What failed first on Windows: `vendorThirdParty` renamed the vendored folders to `package/` with
  `tar -s` (bsdtar) or `--transform` (GNU tar); Windows' own `tar.exe` has neither ("-s is not supported
  by this version of bsdtar"). It now copies each package to `<stage>/package` and tars that, the same on
  every OS.
- What would have failed: `npm.cmd`, `npx.cmd` and the `.bin/*.cmd` shims started without a shell
  (Node refuses batch files since CVE-2024-27980), and `shell: true` joining arguments unquoted (the
  handoff message has spaces). New `infra/commands.mjs` builds the quoted cmd.exe line for batch files
  only, stops a shell-started tree with `taskkill /T`, and names `System32\tar.exe`.
- Windows numbers on the runner: offline install of the three tarballs plus 18 vendored packages
  46.5 s; first `npx git+file:...` handoff 116.5 s from an empty npm cache, `baton-mcp` first start
  85.5 s to the tool list; `npm run try` with the installed CLI 6.7 s.
- POSIX unchanged: rehearsal and git install 7/7 pass on macOS locally (Node 24) and in CI.
