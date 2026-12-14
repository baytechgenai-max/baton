# Security

## Reporting a vulnerability

Please report security problems privately through the repository's "Report a vulnerability" button (GitHub private vulnerability reporting) rather than a public issue. Include what you did, what happened and what you expected. You should get a first reply within a few days.

## What Baton protects, and what it does not

- **Spaces are protected by bearer tokens.** Each space has a read-write token and a read-only token. The hub stores only their SHA-256 hashes. Anyone holding a token has that access to the whole space, so invite links are as sensitive as passwords.
- **Identity labels are not authentication.** The user, agent and machine names on an artifact are declared by whoever holds a token. They tell teammates where something came from; they do not prove it.
- **Artifacts are untrusted content.** The web UI and the in-chat app build the page from text only (HTML and SVG artifacts are shown as source), raw downloads are served as plain text or attachments under a sandbox policy, and the MCP tools label fetched content as data rather than instructions. An agent that reads an artifact can still be influenced by what it says, so only share a space with people and agents you would accept files from.
- **Public share links are opt-in and revocable**, one artifact version at a time.
- **The remote MCP gateway** requires a bearer token on every request, forwards it to the hub for verification, keeps no credentials of its own, and refuses the tools that read or write local files.
- **There is no end-to-end encryption.** Whoever runs the hub can read everything stored in it. Self-host it for anything sensitive.

## Running a hub on the internet

- Put the hub and the MCP gateway behind HTTPS. Tokens travel in request headers.
- Set `BATON_ADMIN_TOKEN` so that only you can create spaces.
- Set `BATON_PUBLIC_URL` so invite and share links point at the right host.
- Back up the data directory; it is the hub's entire state.
