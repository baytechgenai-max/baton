/**
 * The public, read-only page for one shared artifact. No token is involved:
 * the entry fetches the public record and passes it in. It reuses the
 * gallery's detail head and body renderer, so the two never drift.
 *
 * DOM contract: .baton.shared[data-surface="share"][data-role="gallery"] >
 * header[data-role="header"], section[data-role="detail"] >
 * [data-role="detail-head"], [data-role="detail-body"]
 */
import type { PublicArtifact } from 'baton-protocol';
import { el, errorText, humanSize, renderBody } from '../render';
import { detailHead } from '../ui/detail-head';
import type { SurfaceId } from '../ui/presets';

export interface SharedPageDeps {
  surface: SurfaceId;
  /** The public record with inline content (`GET /v1/shared/:share?content=1`). */
  load(): Promise<PublicArtifact>;
  /** Where an image's bytes can be loaded from by an `<img>`. */
  imageSrc: string;
  /** Called with the document title once the artifact is known. */
  setTitle?(title: string): void;
}

export async function sharedPage(root: HTMLElement, deps: SharedPageDeps): Promise<void> {
  const brand = el('div', { class: 'brand' }, el('span', { class: 'logo' }, '⇄'), el('b', {}, 'Baton'), el('span', { class: 'space' }, 'shared, read-only'));
  try {
    const a = await deps.load();
    let body: HTMLElement;
    if (a.text) body = renderBody(a.kind, a.name, a.content ?? '');
    else if (a.kind === 'image') body = el('img', { src: deps.imageSrc, alt: a.name });
    else body = el('div', { class: 'hint' }, `Binary artifact (${a.mime}, ${humanSize(a.size)}).`);
    // Same head component as the gallery. A public page shows what was
    // published, not who it was addressed to or who picked it up, even if a
    // future hub sent those fields.
    const head = detailHead({ ...a, to: undefined, acks: undefined }, { pageTitle: true });
    deps.setTitle?.(`${a.name} · Baton`);
    root.replaceChildren(
      el(
        'div',
        { class: 'baton shared', 'data-surface': deps.surface, 'data-role': 'gallery' },
        el('header', { class: 'bar', 'data-role': 'header' }, brand),
        el('section', { class: 'detail', role: 'main', 'data-role': 'detail' }, head, el('div', { class: 'body', 'data-role': 'detail-body' }, body)),
      ),
    );
  } catch (err) {
    root.replaceChildren(
      el('div', { class: 'landing', role: 'main', 'data-surface': deps.surface, 'data-role': 'landing' }, el('div', { class: 'card' }, el('h1', {}, 'Baton'), el('p', {}, errorText(err)))),
    );
  }
}
