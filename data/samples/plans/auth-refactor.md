# Auth refactor

Sessions currently live in process memory, so every deploy logs everyone out.

## Steps

1. Move the session store behind a `SessionStore` interface
2. Add a Redis implementation and keep the in-memory one for tests
3. Switch the middleware over, behind the `redis_sessions` flag
4. Benchmark p95 login latency before and after

## Constraints

- No change to the cookie format
- Rollback must be a flag flip, not a deploy

| Step | Owner | Status |
| --- | --- | --- |
| 1 | bob / codex | in progress |
| 2 | bob / codex | todo |
| 3 | alice / claude-code | todo |
| 4 | ci | todo |
