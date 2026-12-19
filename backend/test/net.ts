import http from 'node:http';

/**
 * Test-side client for bursts of requests.
 *
 * macOS caps a listening socket's queue at `kern.ipc.somaxconn` (128). A burst that opens
 * more new connections than that while the hub's process gets no CPU (a loaded machine;
 * the hub runs in the test's own process) overflows the queue: the kernel drops SYNs, so a
 * connection fails with `ETIMEDOUT` after about 8 s, or resets a queued connection after
 * the request was written (`ECONNRESET`). Measured 2026-12-19 with the event loop blocked
 * for 9 s mid-burst: plain `fetch` failed with both. A reset request may or may not have
 * reached the hub, so it cannot be sent again safely.
 *
 * So bursts go through a keep-alive pool of at most `maxSockets` connections (default 100,
 * under the queue's 128): every request is still started at once and queued in the pool,
 * up to 100 are in the hub together, and no connection waits in an overflowing queue.
 */
export interface BurstClient {
  request(url: string, init: { method: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }>;
  /** Connections opened so far. */
  readonly connections: number;
  close(): void;
}

export function burstClient(maxSockets = 100): BurstClient {
  const agent = new http.Agent({ keepAlive: true, maxSockets });
  let connections = 0;
  return {
    request(url, init) {
      return new Promise((resolve, reject) => {
        const req = http.request(url, { method: init.method, headers: init.headers, agent }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', reject);
        });
        req.on('socket', (socket) => {
          if (!(socket as { __counted?: boolean }).__counted) {
            (socket as { __counted?: boolean }).__counted = true;
            connections++;
          }
        });
        req.on('error', reject);
        req.end(init.body);
      });
    },
    get connections() {
      return connections;
    },
    close() {
      agent.destroy();
    },
  };
}
