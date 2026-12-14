/**
 * One list row: `<li class="item">` wrapping a `<button class="row">`.
 *
 * Props in, callback out. The row knows nothing about sources, surfaces or
 * selection state beyond the `selected` flag it is given; the controller owns
 * all of that. `artifactRowModel` is the pure half, so what a row says can be
 * unit-tested without a DOM.
 *
 * DOM contract (additive; class names are unchanged and still style the row):
 *   li[data-role="artifact-item"][data-artifact-id]   one per artifact
 *   button[data-role="artifact-row"][data-version][aria-current]
 *   [data-role="kind"] [data-role="artifact-name"] [data-role="artifact-meta"]
 *   [data-role="artifact-message"] [data-role="badges"] [data-badge="to"|"picked-up"]
 */
import { el, humanSize, timeAgo } from '../render';
import type { Artifact } from '../types';
import { addressLabel } from './identity';

export const KIND_LABEL: Readonly<Record<string, string>> = {
  markdown: 'MD',
  code: 'CODE',
  html: 'HTML',
  json: 'JSON',
  image: 'IMG',
  svg: 'SVG',
  diff: 'DIFF',
  csv: 'CSV',
  pdf: 'PDF',
  text: 'TXT',
  binary: 'BIN',
};

export type RowBadge = { kind: 'to'; text: string; title: string } | { kind: 'picked-up'; text: string };

export interface ArtifactRowModel {
  kindLabel: string;
  name: string;
  version: string;
  meta: string;
  message: string;
  badges: RowBadge[];
}

/** Pickups: the records when present, else the listing's count, else none. */
export function ackCount(a: { acks?: readonly unknown[]; ack_count?: number }): number {
  return a.acks?.length ?? a.ack_count ?? 0;
}

/** Everything a row shows, as plain data. */
export function artifactRowModel(a: Artifact): ArtifactRowModel {
  const badges: RowBadge[] = [];
  if (a.to) badges.push({ kind: 'to', text: `→ ${addressLabel(a.to)}`, title: a.to });
  if (ackCount(a) > 0) badges.push({ kind: 'picked-up', text: '✓ picked up' });
  return {
    kindLabel: KIND_LABEL[a.kind] ?? 'FILE',
    name: a.name,
    version: ` v${a.version}`,
    meta: `${a.author.user} · ${a.author.agent} · ${a.author.machine} · ${timeAgo(a.created_at)} · ${humanSize(a.size)}`,
    message: a.message ? (a.message.split('\n')[0] ?? '') : '',
    badges,
  };
}

export interface ArtifactRowProps {
  selected: boolean;
  onSelect: (artifact: Artifact) => void;
}

export function artifactRow(a: Artifact, props: ArtifactRowProps): HTMLLIElement {
  const model = artifactRowModel(a);
  const main = el(
    'span',
    { class: 'main' },
    el('span', { class: 'name', 'data-role': 'artifact-name' }, model.name, el('span', { class: 'ver' }, model.version)),
    el('span', { class: 'meta', 'data-role': 'artifact-meta' }, model.meta),
  );
  if (model.message) main.append(el('span', { class: 'msg', 'data-role': 'artifact-message' }, model.message));
  // Badges get their own line so they never squeeze the name or the author line.
  if (model.badges.length > 0) {
    main.append(
      el(
        'span',
        { class: 'badges', 'data-role': 'badges' },
        ...model.badges.map((b) =>
          b.kind === 'to'
            ? el('span', { class: 'badge to', title: b.title, 'data-badge': 'to' }, b.text)
            : el('span', { class: 'badge ok', 'data-badge': 'picked-up' }, b.text),
        ),
      ),
    );
  }
  const button = el(
    'button',
    {
      type: 'button',
      class: 'row',
      'data-role': 'artifact-row',
      'data-artifact-id': a.id,
      'data-version': String(a.version),
      'aria-current': props.selected ? 'true' : 'false',
    },
    el('span', { class: `kind k-${a.kind}`, 'data-role': 'kind' }, model.kindLabel),
    main,
  );
  button.addEventListener('click', () => props.onSelect(a));
  return el(
    'li',
    { class: props.selected ? 'item sel' : 'item', 'data-id': a.id, 'data-role': 'artifact-item', 'data-artifact-id': a.id },
    button,
  );
}

/** Update selection in place, so the focused button survives (no rebuild). */
export function setRowSelected(item: Element, selected: boolean): void {
  item.classList.toggle('sel', selected);
  item.querySelector('[data-role="artifact-row"]')?.setAttribute('aria-current', selected ? 'true' : 'false');
}
