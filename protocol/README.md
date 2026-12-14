# baton-protocol

The wire types of the Baton hub: artifacts, identities, spaces, request bodies, response envelopes and live events. Types only; the package contains no JavaScript.

Not on npm yet: `import ... from 'baton-protocol'` works inside the repository's workspaces now, and for other projects after the npm release.

```ts
import type { ArtifactSummary, ListResponse } from 'baton-protocol';
```

Always use `import type` or `export type`. A value import fails at runtime, which is intended: the package adds nothing to a bundle.

- `baton-hub` types its response builders against these shapes, so a renamed or removed field fails the hub's typecheck.
- `baton-agent` (the MCP server and CLI) reads the same definitions in its REST client.
- The gallery (the web UI and the in-chat MCP App) reads them through its data adapters.

Rules: field names are the JSON keys on the wire. Adding an optional field is compatible. Renaming or removing one is a breaking protocol change, and needs a decision record in the repository's `key_decisions/`.

In the repository, `npm run typecheck -w protocol` checks the declarations and the compile-time contract in `test/contract.ts`.

## License

MIT. Copyright (c) 2026 Baton contributors.
