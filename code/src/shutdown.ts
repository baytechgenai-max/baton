/**
 * Graceful shutdown on every platform. Mirrors baton-hub's `shutdown.ts`; only `baton up`
 * loads the hub (lazily), so the MCP server and the other commands never import it.
 *
 * POSIX service managers send SIGTERM and terminals send SIGINT. Windows never delivers
 * SIGTERM: there the signals are Ctrl+C (SIGINT), Ctrl+Break (SIGBREAK) and closing the
 * console window (SIGHUP, after which Windows ends the process about 10 s later). SIGHUP
 * is left alone on POSIX, where `nohup` relies on it being ignored.
 */

export type ShutdownSignal = 'SIGINT' | 'SIGTERM' | 'SIGBREAK' | 'SIGHUP';

export function shutdownSignals(platform: NodeJS.Platform = process.platform): ShutdownSignal[] {
  return platform === 'win32' ? ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM'] : ['SIGINT', 'SIGTERM'];
}

/** The parts of `process` this needs, so tests can drive it with a plain EventEmitter. */
export interface SignalSource {
  on(event: ShutdownSignal, listener: () => void): unknown;
  off(event: ShutdownSignal, listener: () => void): unknown;
  exit(code?: number): void;
}

export interface ShutdownOptions {
  platform?: NodeJS.Platform;
  source?: SignalSource;
  /** Exit with code 1 if `close` has not finished by then. Default 8 s, inside Windows' 10 s console-close window. */
  timeoutMs?: number;
  /** Progress lines ("stopping", "stopped"). Default: stderr. */
  log?: (line: string) => void;
}

/**
 * Run `close` once on the first shutdown signal, then exit 0 (or 1 if it failed or took
 * longer than `timeoutMs`). A second signal exits at once. Returns a function that
 * removes the handlers.
 */
export function onShutdown(close: () => Promise<void>, opts: ShutdownOptions = {}): () => void {
  const source: SignalSource = opts.source ?? process;
  const log = opts.log ?? ((line: string) => console.error(line));
  const signals = shutdownSignals(opts.platform);
  let started = false;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Exit once: a late close after the deadline or a second signal must not change the code. */
  const finish = (code: number): void => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    source.exit(code);
  };
  const handler = (signal: ShutdownSignal): void => {
    if (started) {
      log(`${signal} again: exiting without waiting`);
      finish(1);
      return;
    }
    started = true;
    log(`${signal} received: finishing in-flight requests and writes`);
    timer = setTimeout(() => {
      log('did not stop in time: exiting');
      finish(1);
    }, opts.timeoutMs ?? 8000);
    timer.unref?.();
    // Wrapped so a `close` that throws synchronously is reported and exits 1 like a rejection.
    Promise.resolve()
      .then(close)
      .then(
        () => {
          if (!finished) log('stopped');
          finish(0);
        },
        (err: unknown) => {
          if (!finished) log(`shutdown failed: ${err instanceof Error ? err.message : String(err)}`);
          finish(1);
        },
      );
  };
  const bound = signals.map((signal) => [signal, () => handler(signal)] as const);
  for (const [signal, fn] of bound) source.on(signal, fn);
  return () => {
    for (const [signal, fn] of bound) source.off(signal, fn);
  };
}
