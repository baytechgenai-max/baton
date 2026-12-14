/**
 * The chat frame's ambient status (P0-7): when the gallery last loaded, and a
 * Refresh. The chat surface has no live stream, so it says how old its data is
 * instead of claiming to be live. Ambient information only (ADR-002): results
 * of a click never land here.
 *
 * Props in, callback out; `updatedText` is the pure half.
 *
 * DOM contract: span[data-role="last-updated-line"]
 *   > span[data-role="last-updated"][title=<local time>],
 *     button.btn.mini[data-role="status-refresh"]
 */
import { el, timeAgo } from '../render';

/** "Updated just now", "Updated 4m ago", "Updated 2h ago". */
export function updatedText(at: number, now: number = Date.now()): string {
  return `Updated ${timeAgo(new Date(at).toISOString(), now)}`;
}

export interface LastUpdatedLine {
  readonly element: HTMLElement;
  /** Data was loaded at `at` (epoch ms). */
  set(at: number): void;
  /** Re-word the age (call on a timer); a no-op before the first `set`. */
  tick(now?: number): void;
}

export function lastUpdatedLine(props: { onRefresh(): Promise<void> }): LastUpdatedLine {
  let at = 0;
  const label = el('span', { 'data-role': 'last-updated' });
  const refresh = el('button', { type: 'button', class: 'btn mini', 'data-role': 'status-refresh' }, 'Refresh');
  refresh.addEventListener('click', () => {
    if (refresh.disabled) return;
    refresh.disabled = true;
    refresh.setAttribute('aria-busy', 'true');
    void props.onRefresh().finally(() => {
      refresh.disabled = false;
      refresh.removeAttribute('aria-busy');
    });
  });
  // The age changes every half minute; a polite live region would read it out
  // each time, so this line opts out (the status line stays live for messages).
  const element = el('span', { 'data-role': 'last-updated-line', 'aria-live': 'off' }, label, ' ', refresh);
  const tick = (now: number = Date.now()): void => {
    if (at) label.textContent = updatedText(at, now);
  };
  return {
    element,
    set(next) {
      at = next;
      label.title = `Loaded at ${new Date(next).toLocaleTimeString()}`;
      tick(next);
    },
    tick,
  };
}
