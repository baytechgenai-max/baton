# data

- `samples/`: small example artifacts (a plan, a diff, benchmark results) used for demos and screenshots.
- `seed.mjs`: creates a demo space on a running hub and publishes the samples as three different user/agent/machine identities. Run `npm run build && node data/seed.mjs [hub-url]`.
- `hub/`: default storage directory for `npm run hub` (git-ignored). A hub's state is just this directory: content-addressed blobs under `blobs/` and one append-only `log.jsonl` per space under `spaces/`. Back it up by copying it.
- `tmp/`: scratch space for local runs (git-ignored).
