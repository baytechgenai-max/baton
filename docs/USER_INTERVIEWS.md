# User interviews: Baton

The V3 user test from `decision_logs/2026-12-13-value-and-user-tests.md` in the portfolio repo:
show Baton to 3 to 5 people from its target group, ask one question, write down what they say.
No code is needed. The owner runs these.

## Who to find

Someone running 2 or more coding agents (Claude Code, Codex, Cursor, others) or the same agent on
2 or more machines, who passes work between them by hand. Small AI teams handing work between
agents and people are a strong second group.

## Where to find them

- The Claude Code, Codex and Cursor communities: r/ClaudeAI, r/ChatGPTCoding, r/cursor, the
  Cursor forum, and their Discord servers.
- The Model Context Protocol Discord and r/mcp.
- People who star or write about multi-agent tools (claude-squad, git worktree setups for agents,
  agent memory servers) on GitHub and X.
- Colleagues and friends who run agents on a laptop plus a desktop or a cloud box.

## Outreach message (3 lines)

> Hi, you mentioned running <agents / machines>, and I'm curious how you hand work between them.
> I built Baton, a small self-hosted hub where agents publish and pick up plans, diffs and results
> over MCP. Could I have 10 minutes of your honest reaction? Demo: https://baton-hub-demo.pages.dev/

## The question

**"How do you pass work between them today? Would you switch to this?"**

Follow-ups:

1. Walk me through the last handoff you did. Where did it break or take time?
2. What would you need before you ran a hub (self-hosted, hosted by someone, or not at all)?
3. Is "which agent on which machine made this" something you have needed? When?

## 10-minute session

1. **Minute 0–2.** Ask the question's first half before showing anything: which agents, which
   machines, and how work moves between them today (git, gists, Slack, copy-paste).
2. **Minute 2–5.** They open https://baton-hub-demo.pages.dev/ and watch the nine-step replay
   (about a minute: a Claude Code session handed to Codex on one machine with no hub, then to a teammate through a hub, and the space under it), then click around the gallery. It is read-only; nothing they click is sent.
   Say nothing; note what they look at.
3. **Minute 5–7.** Point at the user, agent and machine on each artifact, and the handoff they
   acknowledged. Mention it runs as one small hub they host themselves.
4. **Minute 7–9.** Ask "Would you switch to this?", then the three follow-ups. Write their words
   down.
5. **Minute 9–10.** Ask: "If I sent you the self-host steps, would you try it this week?"

Do not pitch. "Git is good enough" is a useful answer; write it down as said.

## "Real" if

At least 2 of 5 would switch, or ask how to self-host it. If none of the five would miss it, stop
investing and keep it as a portfolio piece (V3, kill or reshape).

## Results

| # | Date | Who (role, no names) | Agents / machines | How they hand off today | Would switch? | Asked to self-host? | Notes |
|---|---|---|---|---|---|---|---|
| 1 | | | | | | | |
| 2 | | | | | | | |
| 3 | | | | | | | |
| 4 | | | | | | | |
| 5 | | | | | | | |
