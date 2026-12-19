import { setMaxListeners } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { Server, ServerOptions } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { DEFAULT_LIMITS, Store } from './store.js';
import type { Limits } from './store.js';

export interface HubOptions {
  /** Directory that holds blobs and space logs. Created if missing. */
  dataDir: string;
  /** Port to listen on. 0 picks a free port. Default 8787. */
  port?: number;
  /** Interface to bind. Default 127.0.0.1; use 0.0.0.0 to accept other machines. */
  host?: string;
  adminToken?: string;
  publicUrl?: string;
  /** Path to the built single-file web UI. Auto-detected inside the repo and the published package. */
  uiPath?: string;
  limits?: Partial<Limits>;
  /** Mutating requests allowed per space per minute. Default 300. */
  writesPerMinute?: number;
  /** Connection timeouts; see {@link HubTimeouts}. */
  timeouts?: HubTimeouts;
  /** Bytes of unread events a live stream may queue before it is dropped. Default 1 MiB. */
  streamBacklogBytes?: number;
  /**
   * Flush every write to stable storage before acknowledging it, so an acknowledged
   * publish survives power loss. Default false (survives a process crash only). Costs
   * publish throughput; see key_decisions/2026-12-11-007-fsync-durability.md.
   */
  fsync?: boolean;
  /**
   * Serve HTTPS with this certificate and key (PEM) instead of plain HTTP. `baton up --tls`
   * passes its self-signed certificate here; clients pin its fingerprint.
   */
  tls?: { cert: string; key: string };
}

/**
 * Bounds on how long a client may take to send a request. They apply to receiving the
 * request only, so long-lived event streams and long-polls are not affected.
 */
export interface HubTimeouts {
  /** Time to receive the request headers (slow-loris). Default 15 s. */
  headersMs?: number;
  /** Time to receive the whole request, body included. Default 300 s, enough for a 25 MB upload on a slow link. */
  requestMs?: number;
  /** On close, how long in-flight requests get to finish before their connections are cut. Default 5 s. */
  closeGraceMs?: number;
}

export interface RunningHub {
  url: string;
  port: number;
  store: Store;
  /**
   * Stop gracefully: refuse new connections, end event streams and long-polls, let
   * in-flight requests finish (up to the close grace), then wait for every started write
   * to reach the disk. Safe to call more than once.
   */
  close: () => Promise<void>;
}

export async function startHub(opts: HubOptions): Promise<RunningHub> {
  const merged: Partial<Limits> = opts.limits ?? {};
  const defined = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as Partial<Limits>;
  const store = new Store(opts.dataDir, { ...DEFAULT_LIMITS, ...defined }, undefined, { fsync: opts.fsync === true });
  await store.init();

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    opts.uiPath,
    process.env.BATON_UI_PATH,
    path.join(here, 'ui', 'index.html'),
    path.join(here, '..', '..', 'frontend', 'dist', 'index.html'),
  ].filter((p): p is string => Boolean(p));

  const stopping = new AbortController();
  // Every live event stream and long-poll listens for the shutdown (each space caps both).
  // Without this, the 11th one makes Node print a false "possible memory leak" warning.
  setMaxListeners(0, stopping.signal);
  const app = createApp(store, {
    adminToken: opts.adminToken,
    publicUrl: opts.publicUrl,
    writesPerMinute: opts.writesPerMinute,
    signal: stopping.signal,
    streamBacklogBytes: opts.streamBacklogBytes,
    loadUi: async () => {
      for (const file of candidates) {
        if (existsSync(file)) return readFile(file, 'utf8');
      }
      return null;
    },
  });

  const host = opts.host ?? '127.0.0.1';
  const { server, port } = await new Promise<{ server: Server; port: number }>((resolve, reject) => {
    const serverOptions = serverTimeouts(opts.timeouts);
    const s = serve(
      opts.tls
        ? { fetch: app.fetch, port: opts.port ?? 8787, hostname: host, createServer: createHttpsServer, serverOptions: { ...serverOptions, cert: opts.tls.cert, key: opts.tls.key } }
        : { fetch: app.fetch, port: opts.port ?? 8787, hostname: host, serverOptions },
      (info) => {
        resolve({ server: s as unknown as Server, port: info.port });
      },
    );
    (s as unknown as Server).once('error', reject);
  });

  // Requests with a response still open. Once the hub is stopping and none is left, every
  // remaining connection is cut: Node's closeIdleConnections() skips a connection that has
  // never sent a request (a browser's or fetch's spare preconnected socket), and server.close()
  // would wait on it until the client gave up or the grace period ran out (~4 s with fetch).
  let inFlight = 0;
  server.on('request', (_req, res) => {
    inFlight++;
    res.once('close', () => {
      inFlight--;
      if (inFlight === 0 && stopping.signal.aborted) server.closeAllConnections?.();
    });
  });

  let closing: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    stopping.abort();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    // Connections go idle as their responses finish (streams and long-polls end on the abort above);
    // close each as soon as it does, all of them once no request is left, and whatever is
    // still busy once the grace period is over.
    const idle = setInterval(() => server.closeIdleConnections?.(), 20);
    const grace = setTimeout(() => server.closeAllConnections?.(), opts.timeouts?.closeGraceMs ?? 5000);
    if (inFlight === 0) server.closeAllConnections?.();
    else server.closeIdleConnections?.();
    try {
      await closed;
    } finally {
      clearInterval(idle);
      clearTimeout(grace);
    }
    // A request cut off above may still have a write in progress: let it land.
    await store.close();
  };

  const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  return {
    url: opts.publicUrl ?? `${opts.tls ? 'https' : 'http'}://${shown}:${port}`,
    port,
    store,
    close: () => (closing ??= close()),
  };
}

/** Node's request timeouts, tightened for headers (Node checks them every 30 s by default). */
export function serverTimeouts(t: HubTimeouts = {}): ServerOptions {
  const requestTimeout = Math.max(1, t.requestMs ?? 300_000);
  const headersTimeout = Math.min(Math.max(1, t.headersMs ?? 15_000), requestTimeout);
  return {
    headersTimeout,
    requestTimeout,
    // How often Node checks the two timeouts above; a fraction of the shorter one, at most 1 s.
    connectionsCheckingInterval: Math.max(10, Math.min(1000, Math.floor(headersTimeout / 4))),
  };
}
