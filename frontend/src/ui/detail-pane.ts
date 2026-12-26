/**
 * The detail pane's view half: what a `DetailFlow` (flows/detail.ts) draws into,
 * built from the body, the action bar, the version strip and the feedback line.
 * The flow decides what to show; this only turns its calls into DOM.
 *
 * The flow, the body and the parts around it in; Exit compare and View source go
 * back to the flow. (Positional, like the controller method it came from: props
 * objects keep their key names in the minified bundle.)
 *
 * DOM contract, inside the feedback line ([data-role="action-feedback"]):
 *   span.hint.err[data-role="action-error"] + button.btn[data-action="retry"];
 *   span.ok-note[data-role="action-success"];
 *   div.share-box[data-role="share-url"] > span.meta, code.share-code[tabindex=0], (span.ok-note | span.meta)?
 * and in the body: the compare bar and line diff, the preview with
 *   button.btn[data-action="view-source"], or the rendered body with a truncation hint.
 */
import type { DetailFlow, DetailView } from '../flows/detail';
import { el, errorText, renderBody, renderLineDiff, renderPreview } from '../render';
import type { Artifact } from '../types';
import type { ActionBar } from './action-bar';
import { compareBar, type VersionBar } from './detail-versions';
import type { ActionId } from './policy';

/**
 * `feedback` is the line under the actions, where the results of a click land.
 * `onVersions` runs after the strip is refilled, for a caller restoring focus
 * to a version button (the strip is empty at the moment the pane is rebuilt).
 */
export function detailPane(
  a: Artifact,
  flow: Pick<DetailFlow, 'exitCompare' | 'viewSource'>,
  body: HTMLElement,
  bar: ActionBar,
  versions: VersionBar,
  feedback: HTMLElement,
  onVersions?: () => void,
): DetailView {
  // Leaving a view replaces the button that had focus; put focus on the action
  // that leads back into it instead of letting it fall to <body>.
  const returnFocus = (id: ActionId): void => {
    (bar.button(id) ?? bar.element.querySelector<HTMLButtonElement>('button:not([disabled])'))?.focus();
  };
  return {
    showText: (model) => {
      body.replaceChildren();
      if (model.mode === 'compare') {
        body.append(
          compareBar({
            from: model.from,
            to: model.to,
            onExit: () => {
              flow.exitCompare();
              returnFocus('compare');
            },
          }),
          renderLineDiff(model.text, model.other),
        );
      } else if (model.mode === 'preview') {
        const back = el('button', { type: 'button', class: 'btn', 'data-action': 'view-source' }, '← View source');
        back.addEventListener('click', () => {
          flow.viewSource();
          returnFocus('preview');
        });
        body.append(el('div', { class: 'actions' }, back), renderPreview(a.kind, model.text));
      } else {
        // Under the page's h1 (brand) and the artifact's h2 title.
        body.append(renderBody(a.kind, a.name, model.text, 2));
        if (model.truncated) body.append(el('div', { class: 'hint' }, 'Preview truncated. Fetch or download the artifact for the full content.'));
      }
    },
    showImage: (url) => {
      body.replaceChildren(url ? el('img', { src: url, alt: a.name }) : el('div', { class: 'hint' }, 'No preview available.'));
    },
    showMessage: (text, isError = false) => {
      body.replaceChildren(el('div', { class: isError ? 'hint err' : 'hint' }, text));
    },
    setCopyEnabled: (enabled, title) => bar.setEnabled('copy', enabled, title),
    setVersions: (list, openId) => {
      versions.setVersions(list, openId);
      onVersions?.();
    },
    addAction: (spec) => void bar.add(spec),
    pending: (id, work, enabledAfter) => bar.pending(id, work, enabledAfter),
    clearFeedback: () => feedback.replaceChildren(),
    success: (text) => {
      feedback.replaceChildren(el('span', { class: 'ok-note', 'data-role': 'action-success' }, text));
    },
    // Inline error next to the actions, with a Retry that re-runs the same action.
    failure: (err, retryAction) => {
      const retry = el('button', { type: 'button', class: 'btn', 'data-action': 'retry' }, 'Retry');
      retry.addEventListener('click', retryAction);
      feedback.replaceChildren(el('span', { class: 'hint err', 'data-role': 'action-error' }, errorText(err)), retry);
    },
    copyFailed: (err) => {
      feedback.replaceChildren(
        el('span', { class: 'hint err', 'data-role': 'action-error' }, `Could not copy: ${errorText(err)} Select the text in the preview instead.`),
      );
    },
    shareLink: (url) => {
      const box = el(
        'div',
        { class: 'share-box', 'data-role': 'share-url' },
        el('span', { class: 'meta' }, 'Public read-only link'),
        el('code', { class: 'share-code', tabindex: '0' }, url),
      );
      feedback.replaceChildren(box);
      return {
        copied: (ok) => box.append(ok ? el('span', { class: 'ok-note' }, 'Copied') : el('span', { class: 'meta' }, 'Select the link to copy it.')),
      };
    },
  };
}
