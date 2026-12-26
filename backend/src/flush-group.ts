/**
 * Group commit for one flushable target (a space's log, a blob shard directory).
 *
 * A writer calls {@link FlushGroup.mark} as soon as its bytes have landed (they are in
 * the page cache, not yet on stable storage) and gets a ticket. {@link FlushGroup.wait}
 * resolves once a flush that *started after* that ticket was issued has completed, so
 * the ticket's bytes are covered. Writers that arrive while a flush runs share the next
 * one: N concurrent writers cost about two flushes, not N.
 *
 * There is no timer and no batching delay: an idle group flushes at once, so a lone
 * writer pays exactly what it paid before (one flush).
 *
 * Failure: every writer whose ticket the failed flush covered gets the error. With
 * `sticky`, the group stays failed and every later `wait` rejects with that error too:
 * after a failed fsync the state of the page cache is unknown (PostgreSQL's 2018
 * "fsyncgate"), so a log does not pretend a later flush makes earlier bytes safe.
 */
export interface FlushRun {
  /** Highest ticket this run covers (every ticket issued before it started). */
  readonly upto: number;
  /** Opaque value captured when the run started (a log's byte size at that point). */
  readonly at: number;
  readonly done: Promise<void>;
}

const noop = (): void => {};

export class FlushGroup {
  private issued = 0;
  private durable = 0;
  /** Value of `at` for the last successful run (e.g. the durable log size). */
  private durableAt: number;
  private running: FlushRun | null = null;
  private failure: unknown = null;
  /** Separate from `failure`: a flush may reject with `null` or `undefined`, and that is still a failure. */
  private hasFailed = false;
  /** Flushes started so far; tests and benchmarks read it. */
  flushes = 0;

  constructor(
    private readonly flush: () => Promise<void>,
    private readonly options: {
      /** Stay failed after a failed flush (a log). */
      sticky?: boolean;
      /** Read when a flush starts; the value is kept as {@link durableMark} once it succeeds. */
      at?: () => number;
      /** {@link durableMark} before the first flush. */
      initialAt?: number;
    } = {},
  ) {
    this.durableAt = options.initialAt ?? 0;
  }

  /** Record that a write has landed; returns its ticket. Synchronous on purpose. */
  mark(): number {
    return ++this.issued;
  }

  /** The error a sticky group failed with, if it did (always non-null once it has failed). */
  get failed(): unknown {
    if (!this.hasFailed) return null;
    return this.failure ?? new Error('the flush failed');
  }

  /** Highest ticket covered by a completed flush. */
  get durableTicket(): number {
    return this.durable;
  }

  /** The `at` value of the last successful flush (for a log: how many bytes are durable). */
  get durableMark(): number {
    return this.durableAt;
  }

  /** Resolve once `ticket` (default: everything issued so far) is covered by a completed flush. */
  async wait(ticket: number = this.issued): Promise<void> {
    // A ticket that was never issued can never be covered: refuse it instead of flushing in a loop.
    if (!Number.isInteger(ticket) || ticket > this.issued) {
      throw new RangeError(`FlushGroup: ticket ${ticket} has not been issued (${this.issued} so far)`);
    }
    for (;;) {
      if (this.hasFailed) throw this.failure;
      if (this.durable >= ticket) return;
      const run = this.running ?? this.start();
      if (run.upto >= ticket) {
        await run.done;
        return;
      }
      // That run started before this ticket was issued, so it may miss our bytes: let it
      // finish, then the first waiter to loop round starts the next one for everybody.
      await run.done.catch(noop);
    }
  }

  private start(): FlushRun {
    const upto = this.issued;
    const at = this.options.at?.() ?? 0;
    this.flushes++;
    const done = Promise.resolve()
      .then(this.flush)
      .then(
        () => {
          if (upto > this.durable) {
            this.durable = upto;
            this.durableAt = at;
          }
        },
        (err: unknown) => {
          if (this.options.sticky) {
            this.hasFailed = true;
            this.failure = err;
          }
          throw err;
        },
      );
    const run: FlushRun = { upto, at, done };
    this.running = run;
    const clear = (): void => {
      if (this.running === run) this.running = null;
    };
    done.then(clear, clear);
    return run;
  }
}
