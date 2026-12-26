import type { HttpBindings } from '@hono/node-server';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { timingSafeEqual } from 'node:crypto';
import { Store, StoreError, addressedTo, cleanLabel, sha256 } from './store.js';
import type { ArtifactMeta, Identity, Role, SpaceInfo, StoreEvent } from './store.js';
import type {
  ActivityResponse,
  ArtifactDetail,
  ArtifactEvent,
  ArtifactFull,
  ArtifactFullResponse,
  ArtifactResponse,
  ArtifactSummary,
  CreatedSpace,
  DeleteResponse,
  ErrorResponse,
  HealthResponse,
  HelloEvent,
  HistoryResponse,
  HubInfo,
  InboxResponse,
  ListResponse,
  PublicArtifact,
  PublishResponse,
  ShareResponse,
  SharedArtifactResponse,
  SpaceOverview,
} from 'baton-protocol';
import { VERSION } from './version.js';

// Bindings are present under @hono/node-server and absent under app.request() in tests.
type Env = { Bindings: Partial<HttpBindings>; Variables: { space: SpaceInfo; role: Role; who: Identity } };

export interface AppOptions {
  /** When set, creating spaces requires this bearer token. Leave unset for local or trusted hubs. */
  adminToken?: string;
  /** Externally visible base URL, used in invite and share links. Defaults to the request origin. */
  publicUrl?: string;
  /** Returns the built web UI (single HTML file), or null when it is not available. */
  loadUi?: () => Promise<string | null>;
  /** Mutating requests allowed per space per minute. */
  writesPerMinute?: number;
  /** Aborted when the hub shuts down: live event streams end and long-polls answer at once. */
  signal?: AbortSignal;
  /**
   * Bytes of events a live stream may have queued for a client that is not reading before
   * the stream is dropped (the client reconnects). Bounds memory per slow or stalled reader.
   * Default 1 MiB.
   */
  streamBacklogBytes?: number;
}

class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private readonly perMinute: number) {}

  allow(key: string): boolean {
    const now = Date.now();
    let h = this.hits.get(key);
    if (!h || now > h.reset) {
      if (this.hits.size > 20000) this.hits.clear();
      h = { n: 0, reset: now + 60000 };
      this.hits.set(key, h);
    }
    h.n++;
    return h.n <= this.perMinute;
  }
}

function decodeHeader(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Identity labels are used in addressing (`user/agent@machine`), so keep separators out of them. */
function label(value: string | undefined, fallback: string): string {
  return cleanLabel(decodeHeader(value), 64, fallback).replace(/[,/@]/g, '-');
}

const UI_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self' blob: data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const FALLBACK_UI =
  "<!doctype html><meta charset='utf-8'><title>Baton hub</title>" +
  "<body style='font:16px system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem'>" +
  '<h1>Baton hub is running</h1>' +
  '<p>The web UI has not been built yet. Run <code>npm run build</code> in the repository, ' +
  'or talk to this hub through the Baton MCP server or CLI.</p></body>';

const INLINE_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_STREAMS_PER_SPACE = 100;
/** Concurrent inbox long-polls per space; each holds a socket and an event listener. */
export const MAX_WAITERS_PER_SPACE = 200;
/** Bodies of requests that carry only a few small fields (space name, acknowledgement note). */
const SMALL_BODY_BYTES = 16 * 1024;

export function createApp(store: Store, opts: AppOptions = {}): Hono<Env> {
  const app = new Hono<Env>();
  const writes = new RateLimiter(opts.writesPerMinute ?? 300);
  const signups = new RateLimiter(30);
  const adminAttempts = new RateLimiter(30);
  const streams = new Map<string, number>();
  const waiters = new Map<string, number>();
  const backlogLimit = opts.streamBacklogBytes ?? 1024 * 1024;
  const maxBody = Math.ceil(store.limits.maxArtifactBytes * 1.4) + 64 * 1024;

  app.onError((err, c) => {
    if (err instanceof StoreError) {
      return c.json({ error: { code: err.code, message: err.message } } satisfies ErrorResponse, err.status as ContentfulStatusCode);
    }
    if (err instanceof HTTPException) return err.getResponse();
    console.error('[baton] unhandled error', err);
    return c.json({ error: { code: 'internal', message: 'Internal error.' } }, 500);
  });

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'No such route.' } }, 404));

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    // Tokens may travel in query strings for raw links; never leak them through Referer.
    c.header('Referrer-Policy', 'no-referrer');
  });

  const origin = (c: Context): string => (opts.publicUrl ?? new URL(c.req.url).origin).replace(/[/]+$/, '');

  const auth = (need: Role) =>
    createMiddleware<Env>(async (c, next) => {
      const header = c.req.header('authorization') ?? '';
      let token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
      if (!token && c.req.method === 'GET') token = c.req.query('token') ?? '';
      const found = token ? store.authenticate(token) : null;
      if (!found) throw new StoreError(401, 'unauthorized', 'Missing or invalid space token.');
      if (need === 'write' && found.role !== 'write') {
        throw new StoreError(403, 'read_only', 'This token is read-only.');
      }
      if (c.req.method !== 'GET' && !writes.allow(found.space.id)) {
        throw new StoreError(429, 'rate_limited', 'Too many writes to this space. Slow down and retry in a minute.');
      }
      const who: Identity = {
        user: label(c.req.header('x-baton-user'), 'anonymous'),
        agent: label(c.req.header('x-baton-agent'), 'unknown'),
        machine: label(c.req.header('x-baton-machine'), 'unknown'),
      };
      // Presence is recorded from writes only: a read-only token must not be able to
      // invent members, and presence then means "did something here", not "looked".
      if (c.req.method !== 'GET' && (c.req.header('x-baton-user') || c.req.header('x-baton-agent'))) {
        store.touch(found.space.id, who);
      }
      c.set('space', found.space);
      c.set('role', found.role);
      c.set('who', who);
      await next();
    });

  const tooLarge = (c: Context): Response =>
    c.json({ error: { code: 'too_large', message: 'Request body is too large for this hub.' } } satisfies ErrorResponse, 413);
  const limitBody = bodyLimit({ maxSize: maxBody, onError: tooLarge });
  // Creating a space and acknowledging carry a few short fields; never buffer an artifact-sized body for them.
  const limitSmallBody = bodyLimit({ maxSize: SMALL_BODY_BYTES, onError: tooLarge });

  async function readJson(c: Context): Promise<Record<string, unknown>> {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new StoreError(400, 'bad_json', 'Request body must be JSON.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new StoreError(400, 'bad_json', 'Request body must be a JSON object.');
    }
    return body as Record<string, unknown>;
  }

  // Compact form for listings: acknowledgement contents and content previews stay
  // out of list, inbox and history responses, which go into agents' context windows.
  function summary(a: ArtifactMeta): ArtifactSummary {
    const { acks, preview: _preview, ...rest } = a;
    return { ...rest, ack_count: acks.length };
  }

  /** Full record (including acknowledgements) with the count every response carries. */
  function full(a: ArtifactMeta): ArtifactFull {
    // A copy of the list, so an ack applied while a response is still being built cannot
    // make `acks` disagree with `ack_count`.
    return { ...a, acks: [...a.acks], ack_count: a.acks.length };
  }

  /** Metadata plus (optionally) inline content, capped so agents never get flooded. */
  async function detail(c: Context, a: ArtifactMeta): Promise<ArtifactDetail> {
    const out: ArtifactDetail = full(a);
    if (c.req.query('content') !== '1') return out;
    const requested = Number(c.req.query('max_bytes') ?? 262144);
    const max = Math.min(Math.max(Number.isFinite(requested) ? requested : 262144, 1), 8 * 1024 * 1024);
    if (a.text) {
      const buf = await store.readBlob(a);
      // Cut on a character boundary so truncation never produces a broken character.
      let end = Math.min(max, buf.length);
      while (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) end--;
      out.content = buf.subarray(0, end).toString('utf8');
      out.truncated = end < buf.length;
    } else if (c.req.query('binary') === '1') {
      if (a.size <= max) out.content_base64 = (await store.readBlob(a)).toString('base64');
      else out.truncated = true;
    }
    return out;
  }

  /**
   * What a public share link reveals: that one version's content and author.
   * Never the addressee or acknowledgements, which other people wrote.
   */
  async function publicDetail(c: Context, a: ArtifactMeta): Promise<PublicArtifact> {
    const out: PublicArtifact = {
      name: a.name,
      version: a.version,
      kind: a.kind,
      mime: a.mime,
      text: a.text,
      size: a.size,
      message: a.message,
      tags: a.tags,
      author: a.author,
      created_at: a.created_at,
    };
    if (c.req.query('content') === '1') {
      const requested = Number(c.req.query('max_bytes') ?? 262144);
      const max = Math.min(Math.max(Number.isFinite(requested) ? requested : 262144, 1), 8 * 1024 * 1024);
      if (a.text) {
        const buf = await store.readBlob(a);
        let end = Math.min(max, buf.length);
        while (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) end--;
        out.content = buf.subarray(0, end).toString('utf8');
        out.truncated = end < buf.length;
      }
    }
    return out;
  }

  async function raw(a: ArtifactMeta): Promise<Response> {
    const buf = await store.readBlob(a);
    let type = 'application/octet-stream';
    let disposition = 'attachment';
    if (a.text) {
      // Never serve user HTML or SVG as an active document from the hub origin.
      type = a.kind === 'json' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
      disposition = 'inline';
    } else if (INLINE_IMAGE.has(a.mime)) {
      type = a.mime;
      disposition = 'inline';
    } else if (a.kind === 'pdf') {
      type = 'application/pdf';
      disposition = 'inline';
    }
    const base = a.name.slice(a.name.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9._-]/g, '_') || 'artifact';
    const body = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    return new Response(body, {
      headers: {
        'Content-Type': type,
        'Content-Length': String(buf.length),
        'Content-Disposition': `${disposition}; filename="${base}"`,
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'private, max-age=31536000, immutable',
        ETag: `"${a.sha256}"`,
      },
    });
  }

  // ---------------------------------------------------------------- meta

  app.get('/healthz', (c) => c.json({ ok: true, name: 'baton-hub', version: VERSION } satisfies HealthResponse));

  app.get('/v1/hub', (c) =>
    c.json({
      name: 'baton-hub',
      version: VERSION,
      open_signup: !opts.adminToken,
      limits: { max_artifact_bytes: store.limits.maxArtifactBytes, max_space_bytes: store.limits.maxSpaceBytes },
    } satisfies HubInfo),
  );

  // -------------------------------------------------------------- spaces

  app.post('/v1/spaces', limitSmallBody, async (c) => {
    if (opts.adminToken) {
      if (!adminAttempts.allow('admin')) {
        throw new StoreError(429, 'rate_limited', 'Too many space-creation attempts. Try again in a minute.');
      }
      const header = c.req.header('authorization') ?? '';
      const given = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
      // Compare fixed-length digests in constant time so the check leaks nothing about the token.
      if (!timingSafeEqual(Buffer.from(sha256(given), 'hex'), Buffer.from(sha256(opts.adminToken), 'hex'))) {
        throw new StoreError(403, 'signup_closed', 'Creating spaces on this hub requires the admin token.');
      }
    } else if (!signups.allow('spaces')) {
      throw new StoreError(429, 'rate_limited', 'Too many spaces created recently. Try again in a minute.');
    }
    const body = await readJson(c);
    const made = await store.createSpace(body.name);
    const base = origin(c);
    return c.json(
      {
        ...made,
        hub: base,
        invite_url: `${base}/#t=${made.token}`,
        read_invite_url: `${base}/#t=${made.read_token}`,
      } satisfies CreatedSpace,
      201,
    );
  });

  app.get('/v1/space', auth('read'), async (c) => {
    const space = c.get('space');
    const { stats, members } = await store.view(space.id, () => ({
      stats: store.stats(space.id),
      members: store.members(space.id).slice(0, 100),
    }));
    return c.json({ space, role: c.get('role'), you: c.get('who'), hub: origin(c), stats, members } satisfies SpaceOverview);
  });

  // ----------------------------------------------------------- artifacts

  app.post('/v1/artifacts', limitBody, auth('write'), async (c) => {
    const body = await readJson(c);
    let data: Buffer;
    if (typeof body.content === 'string') data = Buffer.from(body.content, 'utf8');
    else if (typeof body.content_base64 === 'string') {
      // Buffer.from ignores invalid characters, which would store silent garbage; refuse them instead.
      const encoded = body.content_base64;
      if (encoded.length > 0 && (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0)) {
        throw new StoreError(400, 'bad_request', '"content_base64" is not valid base64.');
      }
      data = Buffer.from(encoded, 'base64');
    } else throw new StoreError(400, 'bad_request', 'Provide "content" (UTF-8 text) or "content_base64".');
    const result = await store.put(
      c.get('space').id,
      {
        name: body.name as string,
        data,
        mime: typeof body.mime === 'string' ? body.mime : undefined,
        tags: body.tags,
        message: body.message,
        to: body.to,
        parent: body.parent,
      },
      c.get('who'),
    );
    return c.json({ unchanged: result.unchanged, artifact: summary(result.artifact) } satisfies PublishResponse, result.unchanged ? 200 : 201);
  });

  app.get('/v1/artifacts', auth('read'), async (c) => {
    const q = (k: string): string | undefined => c.req.query(k) || undefined;
    const since = q('since_seq');
    const before = q('before_seq');
    const limit = q('limit');
    const spaceId = c.get('space').id;
    const filter = {
      name: q('name'),
      prefix: q('prefix'),
      tag: q('tag'),
      q: q('q'),
      author: q('author'),
      to: q('to'),
      kind: q('kind'),
      allVersions: q('all_versions') === '1',
      sinceSeq: since === undefined || !Number.isFinite(Number(since)) ? undefined : Number(since),
      beforeSeq: before === undefined || !Number.isFinite(Number(before)) ? undefined : Number(before),
      limit: limit === undefined ? undefined : Number(limit),
    };
    const body = await store.view(spaceId, () => ({ artifacts: store.list(spaceId, filter).map(summary), seq: store.seq(spaceId) }));
    return c.json(body satisfies ListResponse);
  });

  app.get('/v1/inbox', auth('read'), async (c) => {
    const spaceId = c.get('space').id;
    const who = c.get('who');
    let artifacts = await store.view(spaceId, () => store.inbox(spaceId, who));
    const wait = Math.min(Math.max(Number(c.req.query('wait') ?? 0) || 0, 0), 30);
    if (artifacts.length === 0 && wait > 0 && !opts.signal?.aborted) {
      // Each waiter holds a socket and a listener: bound them per space, like event streams.
      const held = (waiters.get(spaceId) ?? 0) + 1;
      if (held > MAX_WAITERS_PER_SPACE) {
        throw new StoreError(503, 'too_many_waiters', `This space already has ${MAX_WAITERS_PER_SPACE} waiting inbox requests. Retry without wait, or later.`);
      }
      waiters.set(spaceId, held);
      try {
        // Long-poll: lets an agent block until something is actually handed to it.
        await new Promise<void>((resolve) => {
          const onEvent = (e: StoreEvent): void => {
            // Only a publish addressed to this caller (or to everyone) counts as an arrival.
            if (e.space === spaceId && e.type === 'published' && addressedTo(e.artifact.to, who)) done();
          };
          const done = (): void => {
            clearTimeout(timer);
            store.off('event', onEvent);
            c.req.raw.signal.removeEventListener('abort', done);
            opts.signal?.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, wait * 1000);
          store.on('event', onEvent);
          c.req.raw.signal.addEventListener('abort', done, { once: true });
          // A shutting-down hub answers now instead of holding the socket open.
          opts.signal?.addEventListener('abort', done, { once: true });
        });
      } finally {
        const left = (waiters.get(spaceId) ?? 1) - 1;
        if (left > 0) waiters.set(spaceId, left);
        else waiters.delete(spaceId);
      }
      artifacts = await store.view(spaceId, () => store.inbox(spaceId, who));
    }
    // Cap the page so a busy inbox never floods an agent's context; `total` reports the real count.
    const requested = Number(c.req.query('limit') ?? 100);
    const limit = Math.min(Math.max(Number.isFinite(requested) ? Math.floor(requested) : 100, 1), 500);
    return c.json({ artifacts: artifacts.slice(0, limit).map(summary), total: artifacts.length, you: who } satisfies InboxResponse);
  });

  app.get('/v1/resolve', auth('read'), async (c) => {
    const name = c.req.query('name');
    if (!name) throw new StoreError(400, 'bad_request', 'Query parameter "name" is required.');
    const v = c.req.query('version');
    const version = v === undefined || v === '' ? undefined : Number(v);
    if (version !== undefined && !Number.isInteger(version)) {
      throw new StoreError(400, 'bad_request', '"version" must be an integer.');
    }
    const spaceId = c.get('space').id;
    return c.json({ artifact: await store.view(spaceId, () => detail(c, store.resolve(spaceId, name, version))) } satisfies ArtifactResponse);
  });

  app.get('/v1/history', auth('read'), async (c) => {
    const name = c.req.query('name');
    if (!name) throw new StoreError(400, 'bad_request', 'Query parameter "name" is required.');
    const spaceId = c.get('space').id;
    return c.json({ versions: await store.view(spaceId, () => store.history(spaceId, name).map(summary)) } satisfies HistoryResponse);
  });

  // The space's stored event log as a chronological timeline: published, acked, deleted
  // and joined (derived from first appearance). Read-only; a read token may ask too.
  app.get('/v1/activity', auth('read'), async (c) => {
    const spaceId = c.get('space').id;
    return c.json((await store.activity(spaceId)) satisfies ActivityResponse);
  });

  app.get('/v1/artifacts/:id', auth('read'), async (c) => {
    const spaceId = c.get('space').id;
    return c.json({ artifact: await store.view(spaceId, () => detail(c, store.get(spaceId, c.req.param('id')))) } satisfies ArtifactResponse);
  });

  app.get('/v1/artifacts/:id/raw', auth('read'), async (c) => {
    const spaceId = c.get('space').id;
    return raw(await store.view(spaceId, () => store.get(spaceId, c.req.param('id'))));
  });

  app.post('/v1/artifacts/:id/ack', limitSmallBody, auth('write'), async (c) => {
    const body = await readJson(c).catch(() => ({}) as Record<string, unknown>);
    const artifact = await store.ack(c.get('space').id, c.req.param('id'), c.get('who'), body.note);
    return c.json({ artifact: full(artifact) } satisfies ArtifactFullResponse);
  });

  app.delete('/v1/artifacts/:id', auth('write'), async (c) => {
    const artifact = await store.remove(c.get('space').id, c.req.param('id'), c.get('who'));
    return c.json({ deleted: artifact.id, name: artifact.name, version: artifact.version } satisfies DeleteResponse);
  });

  app.post('/v1/artifacts/:id/share', auth('write'), async (c) => {
    const { artifact, share } = await store.share(c.get('space').id, c.req.param('id'));
    return c.json({ artifact: full(artifact), share, url: `${origin(c)}/s/${share}` } satisfies ShareResponse);
  });

  app.delete('/v1/artifacts/:id/share', auth('write'), async (c) => {
    return c.json({ artifact: full(await store.unshare(c.get('space').id, c.req.param('id'))) } satisfies ArtifactFullResponse);
  });

  // ------------------------------------------------------ public sharing

  // Durable mode: read what is flushed, like the space routes. A revoke whose record is
  // still being flushed already answers 404 (its token is gone from memory).
  const shared = <T>(share: string, read: (a: ArtifactMeta) => T): Promise<T> => {
    const spaceId = store.shareSpace(share);
    const run = (): T => read(store.getShared(share));
    return spaceId ? store.view(spaceId, run) : Promise.resolve().then(run);
  };

  app.get('/v1/shared/:share', async (c) => {
    return c.json({ artifact: await shared(c.req.param('share'), (a) => publicDetail(c, a)) } satisfies SharedArtifactResponse);
  });

  app.get('/v1/shared/:share/raw', async (c) => raw(await shared(c.req.param('share'), (a) => a)));

  // -------------------------------------------------------------- events

  app.get('/v1/events', auth('read'), (c) => {
    const spaceId = c.get('space').id;
    // Bound the number of live streams per space so one token cannot hold thousands of sockets.
    const live = (streams.get(spaceId) ?? 0) + 1;
    if (live > MAX_STREAMS_PER_SPACE) {
      throw new StoreError(503, 'too_many_streams', `This space already has ${MAX_STREAMS_PER_SPACE} live event streams.`);
    }
    streams.set(spaceId, live);
    const socket = c.env?.outgoing;
    return streamSSE(c, async (stream) => {
      // Bytes written but not yet taken by the client. A reader that stalls (or a client that
      // stops reading without closing) would otherwise grow this queue without bound.
      let backlog = 0;
      const send = (event: string, data: unknown, id?: string): void => {
        if (stream.aborted || stream.closed) return;
        const frame = JSON.stringify(data);
        if (backlog + frame.length > backlogLimit) {
          // Drop the stream; clients reconnect and catch up with since_seq.
          stream.abort();
          socket?.destroy();
          return;
        }
        backlog += frame.length;
        void stream
          .writeSSE({ event, data: frame, id })
          .catch(() => {})
          .finally(() => {
            backlog -= frame.length;
          });
      };
      const onEvent = (e: StoreEvent): void => {
        if (e.space !== spaceId) return;
        // Same artifact shape as the single-artifact endpoints, so clients read `ack_count` everywhere.
        const event: ArtifactEvent = { type: e.type, space: e.space, seq: e.seq, artifact: full(e.artifact) };
        send(e.type, event, String(e.seq));
      };
      store.on('event', onEvent);
      const ping = setInterval(() => send('ping', {}), 25000);
      send('hello', { seq: store.seq(spaceId) } satisfies HelloEvent);
      const stop = opts.signal;
      let onStop: (() => void) | undefined;
      try {
        await new Promise<void>((resolve) => {
          stream.onAbort(resolve);
          // On shutdown, end the stream cleanly so the server can finish closing.
          onStop = resolve;
          if (stop?.aborted) resolve();
          else stop?.addEventListener('abort', onStop, { once: true });
        });
      } finally {
        if (onStop) stop?.removeEventListener('abort', onStop);
        clearInterval(ping);
        store.off('event', onEvent);
        const left = (streams.get(spaceId) ?? 1) - 1;
        if (left > 0) streams.set(spaceId, left);
        else streams.delete(spaceId);
      }
    });
  });

  // ------------------------------------------------------------------ ui

  const ui = async (c: Context): Promise<Response> => {
    const html = (await opts.loadUi?.()) ?? FALLBACK_UI;
    c.header('Content-Security-Policy', UI_CSP);
    // The hub UI is never meant to be embedded, so clicking it through a frame is not possible.
    c.header('X-Frame-Options', 'DENY');
    c.header('Cache-Control', 'no-cache');
    return c.html(html);
  };
  const FAVICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#4f46e5"/>' +
    '<path d="M8 12h14l-4-4M24 20H10l4 4" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  app.get('/favicon.ico', (c) => {
    c.header('Content-Type', 'image/svg+xml');
    c.header('Cache-Control', 'public, max-age=86400');
    return c.body(FAVICON);
  });

  app.get('/', ui);
  app.get('/s/:share', ui);

  return app;
}
