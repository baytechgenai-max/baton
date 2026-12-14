/**
 * The detail pane's version strip and compare bar.
 *
 * `versionBar` is the row of version buttons under the actions ("Versions v3
 * v2 v1", the open one highlighted). It starts empty (and hidden by CSS) and
 * is filled once the history arrives. `compareBar` heads the diff while two
 * versions are compared, with the way back to the single version.
 * `versionModel` is the pure half: labels, titles and which button is on.
 *
 * Props in, callbacks out: picking a version or leaving the compare is the
 * controller's business (selection, route, re-render).
 *
 * DOM contract (additive; class names are unchanged and still style it):
 *   div.versions[data-role="version-bar"]
 *     > span.meta[data-role="version-label"],
 *       button.ver-btn[data-role="version"][data-version=<n>][aria-current]?   x n
 *   div.actions[data-role="compare-bar"]
 *     > button[data-action="exit-compare"], span.meta[data-role="compare-label"]
 */
import { el, timeAgo } from '../render';
import type { Artifact } from '../types';
import { addressOf } from './identity';

export interface VersionItem {
  id: string;
  version: number;
  label: string;
  title: string;
  /** The version open in the pane. */
  current: boolean;
}

export function versionModel(list: readonly Artifact[], openId: string): VersionItem[] {
  return list.map((v) => ({
    id: v.id,
    version: v.version,
    label: `v${v.version}`,
    title: `${addressOf(v.author)}, ${timeAgo(v.created_at)}`,
    current: v.id === openId,
  }));
}

export interface VersionBar {
  readonly element: HTMLElement;
  /** Draw the history (newest first). Fewer than two versions leave the strip empty. */
  setVersions(list: readonly Artifact[], openId: string): void;
}

export function versionBar(onPick: (version: Artifact) => void): VersionBar {
  const element = el('div', { class: 'versions', 'data-role': 'version-bar' });
  return {
    element,
    setVersions(list, openId) {
      if (list.length < 2) {
        element.replaceChildren();
        return;
      }
      const items = versionModel(list, openId);
      element.replaceChildren(
        el('span', { class: 'meta', 'data-role': 'version-label' }, 'Versions'),
        ...items.map((item, i) => {
          const attrs: Record<string, string> = {
            type: 'button',
            class: item.current ? 'ver-btn on' : 'ver-btn',
            title: item.title,
            'data-role': 'version',
            'data-version': String(item.version),
          };
          if (item.current) attrs['aria-current'] = 'true';
          const b = el('button', attrs, item.label);
          b.addEventListener('click', () => onPick(list[i]!));
          return b;
        }),
      );
    },
  };
}

export interface CompareBarProps {
  /** The version open in the pane. */
  from: number;
  /** The version it is compared with. */
  to: number;
  onExit: () => void;
}

/** The bar above a diff of two versions: the way back, and which versions these are. */
export function compareBar(props: CompareBarProps): HTMLElement {
  const back = el('button', { type: 'button', class: 'btn', 'data-action': 'exit-compare' }, `← v${props.from} alone`);
  back.addEventListener('click', props.onExit);
  return el('div', { class: 'actions', 'data-role': 'compare-bar' }, back, el('span', { class: 'meta', 'data-role': 'compare-label' }, `v${props.from} → v${props.to}`));
}
