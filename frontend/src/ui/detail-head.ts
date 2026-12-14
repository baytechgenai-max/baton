/**
 * The detail head: title and version, provenance, handoff, pickups and tags.
 *
 * It takes an `ArtifactView`, the structural subset both a space artifact and
 * a public share record satisfy, so the gallery and the share page render the
 * same markup. A back control is drawn only when the caller passes `onBack`.
 *
 * DOM contract: [data-role="detail-head"] > [data-role="back"]?,
 * h2[data-role="detail-title"] (h1 with `pageTitle`), [data-role="provenance"], [data-role="handoff"]?,
 * [data-role="ack"]*, [data-role="tags"]?
 */
import { el, humanSize, timeAgo } from '../render';
import type { Ack, Identity } from '../types';
import { addressLabel, who } from './identity';

export interface ArtifactView {
  name: string;
  version: number;
  kind: string;
  size: number;
  author: Identity;
  created_at: string;
  message?: string;
  to?: string;
  tags?: string[];
  acks?: Ack[];
}

export interface DetailHeadProps {
  /** Present on surfaces with a list to go back to (narrow and focus layouts). */
  onBack?: () => void;
  /** The title is the page's main heading (the share page): an h1, not an h2 under the gallery's h1. */
  pageTitle?: boolean;
}

export function detailHead(a: ArtifactView, props: DetailHeadProps = {}): HTMLElement {
  const head = el('div', { class: 'head', 'data-role': 'detail-head' });
  if (props.onBack) {
    const back = el('button', { type: 'button', class: 'ghost back', 'data-role': 'back' }, '← Back');
    back.addEventListener('click', props.onBack);
    head.append(back);
  }
  head.append(
    el(props.pageTitle ? 'h1' : 'h2', { 'data-role': 'detail-title' }, a.name, el('span', { class: 'ver' }, ` v${a.version}`)),
    el(
      'div',
      { class: 'by', 'data-role': 'provenance' },
      who(a.author),
      el('span', { class: 'meta' }, `${timeAgo(a.created_at)} · ${humanSize(a.size)} · ${a.kind}`),
    ),
  );
  if (a.to || a.message) {
    const handoff = el('div', { class: 'handoff', 'data-role': 'handoff' });
    if (a.to) handoff.append(el('span', { class: 'badge to', title: a.to }, `→ ${addressLabel(a.to)}`));
    if (a.message) handoff.append(el('span', { class: 'note' }, a.message));
    head.append(handoff);
  }
  for (const k of a.acks ?? []) {
    head.append(
      el('div', { class: 'ack', 'data-role': 'ack' }, '✓ picked up by ', who(k.by), k.note ? ` “${k.note}” ` : ' ', el('span', { class: 'meta' }, timeAgo(k.at))),
    );
  }
  const tags = a.tags ?? [];
  if (tags.length > 0) head.append(el('div', { class: 'tags', 'data-role': 'tags' }, ...tags.map((t) => el('span', { class: 'tag' }, `#${t}`))));
  return head;
}
