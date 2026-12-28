import { AsyncLocalStorage } from 'node:async_hooks';
import type { Server, ServerOptions } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { serve } from '@hono/node-server';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { HubClient } from './client.js';
import type { HubConfig } from './config.js';
import { buildServer } from './server.js';
import { VERSION } from './version.js';

/**
 * Remote mode: serve the Baton MCP server over Streamable HTTP so agents and
 * chat hosts can connect with just a URL and a token, with nothing installed.
 *
 * The gateway holds no credentials of its own. Every request must carry a
 * space token as `Authorization: Bearer ...`; it is passed through to the hub,
 * which is the only place tokens are verified. Identity comes from
 * `X-Baton-User` / `X-Baton-Agent` / `X-Baton-Machine` headers, or the
 * `user` / `agent` / `machine` query parameters for clients that can only
 * configure a URL.
 */

export interface GatewayOptions {
  /** Base URL of the Baton hub this gateway talks to. */
  hub: string;
  /** Port to listen on. 0 picks a free port. Default 8788. */
  port?: number;
  /** Interface to bind. Default 127.0.0.1; use 0.0.0.0 to accept other machines. */
  host?: string;
  /** Time to receive request headers (slow-loris). Default 15 s. */
  headersTimeoutMs?: number;
  /** Time to receive a whole request. Default 120 s (bodies are capped at 4 MB by the MCP SDK). */
  requestTimeoutMs?: number;
  /** On close, how long in-flight tool calls get to finish before connections are cut. Default 5 s. */
  closeGraceMs?: number;
  /** SHA-256 fingerprint the hub's certificate must have (a hub started with `baton up --tls`). */
  hubPin?: string;
  /** Serve the MCP endpoint over HTTPS with this certificate and key (PEM). */
  tls?: { cert: string; key: string };
}

export interface RunningGateway {
  /** Full URL of the MCP endpoint. */
  url: string;
  port: number;
  close: () => Promise<void>;
}

const TOKEN_RE = /^b[tr]_[a-z0-9]{10}_[a-f0-9]{48}$/;

function label(value: string | null, fallback: string): string {
  if (!value) return fallback;
  let out = value;
  try {
    out = decodeURIComponent(value);
  } catch {
    // Not percent-encoded: use it as given.
  }
  return out.trim().slice(0, 64) || fallback;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export async function startGateway(opts: GatewayOptions): Promise<RunningGateway> {
  const hub = opts.hub.replace(/[/]+$/, '');
  const port = opts.port ?? 8788;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Not a port: ${String(port)} (a whole number from 0 to 65535).`);
  }
  const scope = new AsyncLocalStorage<HubConfig>();

  // One server per request, bound to that request's token and identity.
  const handler = createMcpHandler(() => {
    const cfg = scope.getStore();
    if (!cfg) throw new Error('Baton gateway: request scope is missing.');
    return buildServer(new HubClient(cfg), { remote: true });
  });

  const fetchHandler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return json(200, { ok: true, name: 'baton-mcp', version: VERSION, hub });
    if (url.pathname !== '/mcp') return json(404, { error: { code: 'not_found', message: 'The MCP endpoint is /mcp.' } });

    const header = request.headers.get('authorization') ?? '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!TOKEN_RE.test(token)) {
      return json(
        401,
        { error: { code: 'unauthorized', message: 'Send your Baton space token as "Authorization: Bearer <token>".' } },
        { 'www-authenticate': 'Bearer realm="baton"' },
      );
    }
    const pick = (name: string, fallback: string): string =>
      label(request.headers.get(`x-baton-${name}`) ?? url.searchParams.get(name), fallback);
    const cfg: HubConfig = {
      hub,
      token,
      user: pick('user', 'anonymous'),
      agent: pick('agent', 'remote'),
      machine: pick('machine', 'remote'),
      ...(opts.hubPin ? { pin: opts.hubPin } : {}),
    };
    return scope.run(cfg, () => handler.fetch(request));
  };

  const host = opts.host ?? '127.0.0.1';
  const requestTimeout = Math.max(1, opts.requestTimeoutMs ?? 120_000);
  const headersTimeout = Math.min(Math.max(1, opts.headersTimeoutMs ?? 15_000), requestTimeout);
  const serverOptions: ServerOptions = {
    headersTimeout,
    requestTimeout,
    connectionsCheckingInterval: Math.max(10, Math.min(1000, Math.floor(headersTimeout / 4))),
  };
  const { server, port: boundPort } = await new Promise<{ server: Server; port: number }>((resolve, reject) => {
    const listen = opts.tls
      ? { fetch: fetchHandler, port, hostname: host, createServer: createHttpsServer, serverOptions: { ...serverOptions, cert: opts.tls.cert, key: opts.tls.key } }
      : { fetch: fetchHandler, port, hostname: host, serverOptions };
    const s = serve(listen, (info) => {
      resolve({ server: s as unknown as Server, port: info.port });
    });
    (s as unknown as Server).once('error', reject);
  });

  // Requests with a response still open. Once closing and none is left, every remaining
  // connection is cut: closeIdleConnections() skips a connection that never sent a request
  // (a client's spare preconnected socket), which would hold server.close() until the
  // client dropped it or the grace period ran out. Same as the hub (backend/src/server.ts).
  let inFlight = 0;
  let stopping = false;
  server.on('request', (_req, res) => {
    inFlight++;
    res.once('close', () => {
      inFlight--;
      if (inFlight === 0 && stopping) server.closeAllConnections?.();
    });
  });

  let closing: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    // Stop accepting, let in-flight tool calls answer, then cut whatever is left.
    stopping = true;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    const idle = setInterval(() => server.closeIdleConnections?.(), 20);
    const grace = setTimeout(() => server.closeAllConnections?.(), opts.closeGraceMs ?? 5000);
    if (inFlight === 0) server.closeAllConnections?.();
    else server.closeIdleConnections?.();
    try {
      await closed;
    } finally {
      clearInterval(idle);
      clearTimeout(grace);
    }
    await handler.close().catch(() => {});
  };

  const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  return {
    url: `${opts.tls ? 'https' : 'http'}://${shown}:${boundPort}/mcp`,
    port: boundPort,
    close: () => (closing ??= close()),
  };
}
