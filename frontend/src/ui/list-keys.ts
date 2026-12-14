/**
 * Keyboard movement in the artifact list: one Tab stop for the whole list (the
 * open or last-focused row, a roving tabindex), arrow keys, Home and End move
 * focus between rows without opening them.
 *
 * Plain functions over the list element; no state of their own.
 *
 * DOM contract: the list's [data-role="artifact-row"][data-artifact-id] buttons.
 */

/** The row buttons, in list order. */
export function rowButtons(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>('[data-role="artifact-row"]')];
}

/** Make the row for `activeId` (else the first row) the list's only Tab stop. */
export function syncTabStops(list: HTMLElement, activeId: string): void {
  const rows = rowButtons(list);
  if (rows.length === 0) return;
  const current = rows.find((r) => r.getAttribute('data-artifact-id') === activeId) ?? rows[0]!;
  for (const r of rows) r.tabIndex = r === current ? 0 : -1;
}

/** A keydown in the list: move focus for the arrow keys, Home and End; ignore the rest. */
export function onListKey(list: HTMLElement, event: KeyboardEvent): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const rows = rowButtons(list);
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (rows.length === 0 || at < 0) return;
  event.preventDefault();
  let next = at;
  if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, at + 1);
  else if (event.key === 'ArrowUp') next = Math.max(0, at - 1);
  else if (event.key === 'Home') next = 0;
  else next = rows.length - 1;
  const row = rows[next]!;
  syncTabStops(list, row.getAttribute('data-artifact-id') ?? '');
  row.focus();
}
