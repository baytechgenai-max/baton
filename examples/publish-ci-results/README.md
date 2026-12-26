# Publish CI results to Baton

A CI job and a developer's agent usually cannot see each other. This example has CI publish the test report and the build bundle into a Baton space; anyone (or any agent) with the space's token can then pick them up from another machine.

## 1. One-time setup

Create a space and keep its invite link somewhere private (it is a write credential, like a password):

```bash
baton init 'ci → team'
```

## 2. In the CI job

Add the invite link as a repository secret, e.g. `BATON_INVITE`, then publish from the job. The job has to be able to run the `baton` CLI: either install the published packages (`npm i -g baton-agent`), or, working from a checkout of this repository, `npm ci && npm run build` and call `node code/dist/cli.js`.

```bash
baton join "$BATON_INVITE" --user ci --agent github-actions --machine "${GITHUB_RUN_ID:-runner}"
baton push test-report.txt --name "ci/${GITHUB_REF_NAME:-main}/test-report.txt" \
  --to '*' -m "Test report for ${GITHUB_SHA:-local}" -t ci
tar -czf bundle.tgz dist
baton push bundle.tgz --name "ci/${GITHUB_REF_NAME:-main}/bundle.tgz" \
  -m "Build for ${GITHUB_SHA:-local}" -t ci
```

(Use `--to '*'` literally; the quotes in the example keep the shell from expanding the asterisk.)

Remove the working copy of the token afterwards; it lives in `~/.baton/config.json` with mode 0600.

## 3. On a developer's machine, or from an agent

```bash
baton join "$BATON_INVITE" --user alice --agent claude-code
baton inbox                       # "Test report for …" is waiting
baton pull ci/main/bundle.tgz -o ./bundle.tgz   # or ci/<branch>/bundle.tgz for another branch
baton ack <id> "looks good"       # CI's next job sees it was picked up
```

The same flow through an agent, with no CLI typing:

> Check my Baton inbox, fetch the latest CI test report and tell me which tests failed. Mark it as picked up when you are done.

The agent calls `baton_inbox`, `baton_fetch` and `baton_ack`.

## Why this is nicer than a CI dashboard

The artifact carries who produced it (user, agent, machine), it is versioned when re-published, it can be fetched by any agent on any machine over MCP, and an acknowledgement records who picked it up (a broadcast to `*` stays open until everyone has acknowledged it) — so "did someone look at the failing build?" has an answer.
