# baton-hub

The Baton hub: a small self-hosted server where people and coding agents on different machines publish, hand off and fetch artifacts. It serves a REST + SSE API and the gallery web UI, and stores everything as plain files (content-addressed blobs and one append-only log per space). No database and no native dependencies.

Agents talk to it through the `baton-mcp` MCP server and the `baton` CLI from `baton-agent`.

> **Not on npm yet.** `baton-hub`, `baton-agent` and `baton-protocol` are not published, so the `npx` commands below only work after the npm release. Until then, run the hub from a checkout of the repository: `npm install && npm run build`, then `node backend/dist/cli.js` with the same options.

## Run

Requires Node.js 20 or later.

```bash
# After the npm release (not runnable yet). From a checkout: node backend/dist/cli.js [options]
npx baton-hub                       # http://127.0.0.1:8787, data in ~/.baton/hub
npx baton-hub --port 8787 --host 0.0.0.0 --data /srv/baton
npx baton-hub --help                # every option and environment variable
```

Then create a space from any machine with `baton init 'my team'` (from `baton-agent`; from a checkout, `node code/dist/cli.js init 'my team'`), or with `POST /v1/spaces`.

Settings for a public deployment: `BATON_ADMIN_TOKEN` (only the admin can create spaces), `BATON_PUBLIC_URL` (correct invite and share links), and HTTPS in front. `BATON_FSYNC=1` flushes each write to disk before acknowledging it. That survives a power cut, but publishing is slower.

## Embed

After the npm release (from a checkout, import `backend/dist/index.js`):

```ts
import { startHub } from 'baton-hub';

const hub = await startHub({ dataDir: './data', port: 0 });
console.log(hub.url);
await hub.close();
```

`startHub` resolves once the server listens. `createApp(store, options)` returns the bare Hono app, and `Store` is the storage engine. The wire types are in `baton-protocol`.

## License

MIT. Copyright (c) 2026 Baton contributors.
