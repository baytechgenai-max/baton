/**
 * The header's stats line: the space's counts, who you act as (an edit button
 * when the platform can rename you), the address others hand off to (with Copy
 * when the platform has a clipboard), and the honest cap note.
 *
 * Props in, callbacks out; `capNote` is the pure half. The edit button swaps in
 * the rename form (`identityForm`).
 *
 * DOM contract (children of [data-role="stats"]):
 *   span.meta (counts);
 *   button.who-edit[data-role="edit-identity"] > [data-role="identity"], or [data-role="identity"];
 *   span.you-address[data-role="own-address"] > code, button[data-action="copy-address"]?;
 *   span.meta.cap[data-role="cap-note"]?
 *   identityForm: span.who-form > input.who-input, button.btn (Save), button.ghost (Cancel)
 */
import { el } from '../render';
import type { SpaceOverview } from '../types';
import { addressOf, who } from './identity';

/** Honest cap note: only says something when the page is really truncated. */
export function shownNote(shown: number, total?: number): string {
  if (!total || total <= shown) return '';
  return `Showing the newest ${shown} of ${total}.`;
}

/**
 * What the stats line says about a capped list: the inbox reports the real total,
 * the full list only that a full page means there may be more. When quick filters
 * narrow a full page, `filteredBase` is how many artifacts the page held before
 * them, and the note says so instead of hiding the cap.
 */
export function capNote(view: 'all' | 'inbox', shown: number, inboxTotal?: number, listLimit?: number, filteredBase?: number): string {
  if (view === 'inbox') return shownNote(shown, inboxTotal);
  if (filteredBase !== undefined) return listLimit && filteredBase >= listLimit ? `Showing the newest ${filteredBase} artifacts, narrowed by the filters.` : '';
  return listLimit && shown >= listLimit ? `Showing the newest ${shown} artifacts.` : '';
}

/**
 * The inbox total `capNote` compares against when a publisher filter narrows the inbox: the filtered count
 * when the whole inbox is in hand (the filter is not a cut, so nothing is said), or undefined when the inbox
 * page itself was capped and how many of the handoffs match the filter is not known.
 */
export function filteredInboxTotal(by: string, shown: number, inboxInHand: number, inboxTotal?: number): number | undefined {
  if (!by) return inboxTotal;
  return inboxInHand < (inboxTotal ?? 0) ? undefined : shown;
}

export interface SpaceStatsProps {
  space: SpaceOverview;
  /** From `capNote`; empty for none. */
  cap: string;
  /** Present when the platform can rename the viewer: the identity becomes an edit button. */
  rename?: (user: string) => Promise<void>;
  /** After a rename: reload and say so. */
  onRenamed(user: string): Promise<void>;
  /** Present when the platform has a clipboard: the address gets a Copy button. */
  copyText?: (text: string) => Promise<void>;
  /** A failed copy or rename. */
  onError(err: unknown): void;
}

/** The stats line's children, in order. */
export function spaceStats(props: SpaceStatsProps): HTMLElement[] {
  const s = props.space;
  const out: HTMLElement[] = [
    el('span', { class: 'meta' }, `${s.stats.artifacts} artifacts · ${s.stats.users} users · ${s.stats.agents} agents · ${s.stats.machines} machines`),
  ];
  if (props.rename) {
    const edit = el('button', { type: 'button', class: 'who-edit', title: 'Change the name you act as', 'data-role': 'edit-identity' }, who(s.you), el('span', { class: 'meta' }, 'edit'));
    edit.addEventListener('click', () => identityForm(edit, s.you.user, props));
    out.push(edit);
  } else {
    out.push(who(s.you));
  }

  // Say the full address others can hand off to, not just the three chips.
  const address = addressOf(s.you);
  const own = el(
    'span',
    { class: 'you-address', 'data-role': 'own-address', title: `Others can address you as ${address}` },
    el('span', { class: 'meta' }, 'you: '),
    el('code', {}, address),
  );
  const copyText = props.copyText;
  if (copyText) {
    const copyAddress = el('button', { type: 'button', class: 'ghost mini', 'data-action': 'copy-address', 'aria-label': `Copy your address ${address}` }, 'Copy');
    copyAddress.addEventListener('click', () => {
      void copyText(address)
        .then(() => {
          copyAddress.textContent = 'Copied';
          setTimeout(() => {
            if (copyAddress.isConnected) copyAddress.textContent = 'Copy';
          }, 1500);
        })
        .catch(props.onError);
    });
    own.append(copyAddress);
  }
  out.push(own);
  if (props.cap) out.push(el('span', { class: 'meta cap', 'data-role': 'cap-note' }, props.cap));
  return out;
}

/**
 * Swap `replace` (the edit button) for a small rename form, so "picked up by" says who
 * really did. Without `rename`, Save only closes the form; after a rename the form is
 * closed before `onRenamed` runs.
 */
export function identityForm(replace: HTMLElement, current: string, props: Pick<SpaceStatsProps, 'rename' | 'onRenamed' | 'onError'>): void {
  const input = el('input', { type: 'text', class: 'who-input', 'aria-label': 'Your name in this space', value: current });
  const save = el('button', { type: 'button', class: 'btn' }, 'Save');
  const cancel = el('button', { type: 'button', class: 'ghost' }, 'Cancel');
  const form = el('span', { class: 'who-form' }, input, save, cancel);
  const rename = props.rename;
  const finish = (): void => {
    form.replaceWith(replace);
    // Closing the form must not drop focus to <body>: put it back on the edit button.
    if (replace.isConnected) replace.focus();
  };
  save.addEventListener('click', () => {
    const value = input.value.trim();
    if (!value || !rename) return finish();
    save.disabled = true;
    rename(value)
      .then(async () => {
        finish();
        await props.onRenamed(value);
      })
      .catch((err: unknown) => {
        save.disabled = false;
        props.onError(err);
      });
  });
  cancel.addEventListener('click', finish);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save.click();
    if (e.key === 'Escape') finish();
  });
  replace.replaceWith(form);
  input.focus();
  input.select();
}
