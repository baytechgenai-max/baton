/**
 * Connecting the in-chat app to its host, with a deadline.
 *
 * `App.connect()` waits for the host to answer `ui/initialize`. A host that
 * never answers (the page opened directly, a host without MCP Apps support,
 * a stalled bridge) would otherwise leave three skeleton rows on screen
 * indefinitely. This module decides what the viewer sees and when; it has no
 * DOM or SDK dependency, so the timing rules are unit-tested.
 *
 * - No parent frame: nobody can answer. Say so at once; do not connect.
 * - No answer within `timeoutMs`: show a waiting state with Retry, but keep
 *   the connection attempt alive. A slow host that answers later still wins.
 * - Rejection: report the failure (the shell stays; Retry is offered).
 */

export type ConnectOutcome = 'connected' | 'failed' | 'standalone';

export interface ConnectPlan {
  connect: () => Promise<void>;
  timeoutMs: number;
  /** True when the page is not inside a frame, so no host can answer. */
  standalone: boolean;
  onStandalone: () => void;
  /** The deadline passed without an answer; the attempt continues. */
  onSlow: () => void;
  /** `late` is true when `onSlow` already ran. */
  onConnected: (late: boolean) => void;
  onFailed: (err: unknown) => void;
  /** Injectable for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function connectWithDeadline(plan: ConnectPlan): Promise<ConnectOutcome> {
  if (plan.standalone) {
    plan.onStandalone();
    return Promise.resolve('standalone');
  }
  const setTimer = plan.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = plan.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let slow = false;
  let settled = false;
  const timer = setTimer(() => {
    if (settled) return;
    slow = true;
    plan.onSlow();
  }, plan.timeoutMs);
  let attempt: Promise<void>;
  try {
    attempt = plan.connect();
  } catch (err) {
    attempt = Promise.reject(err);
  }
  return attempt.then(
    () => {
      settled = true;
      clearTimer(timer);
      plan.onConnected(slow);
      return 'connected' as const;
    },
    (err: unknown) => {
      settled = true;
      clearTimer(timer);
      plan.onFailed(err);
      return 'failed' as const;
    },
  );
}

/** True when this document has no parent frame (opened directly in a tab). */
export function isStandalone(win: { parent?: unknown } = globalThis as { parent?: unknown }): boolean {
  try {
    return !win.parent || win.parent === win;
  } catch {
    // A cross-origin parent can throw on access; that still means a parent exists.
    return false;
  }
}
