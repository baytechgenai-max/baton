/**
 * The action bar: buttons rendered from `ActionSpec[]`, per-button pending
 * state, and one `onAction(id)` callback. It decides nothing about which
 * actions exist (that is `policy.ts`) and performs none of them (the
 * controller does).
 *
 * DOM contract: div.actions[data-role="action-bar"] > button[data-action=<id>]
 */
import { el } from '../render';
import type { ActionId, ActionSpec } from './policy';

export interface ActionBar {
  readonly element: HTMLElement;
  button(id: ActionId): HTMLButtonElement | undefined;
  /** Append an action discovered later (Compare, once history arrives). */
  add(spec: ActionSpec): HTMLButtonElement;
  setEnabled(id: ActionId, enabled: boolean, title?: string): void;
  /**
   * Run an async action with the button marked busy. A second call while one
   * is in flight is ignored. The button's enabled state is restored after,
   * unless `enabledAfter` says otherwise.
   */
  pending<T>(id: ActionId, work: () => Promise<T>, enabledAfter?: () => boolean): Promise<T | undefined>;
}

export function actionBar(specs: readonly ActionSpec[], onAction: (id: ActionId) => void): ActionBar {
  const element = el('div', { class: 'actions', 'data-role': 'action-bar' });
  const buttons = new Map<ActionId, HTMLButtonElement>();

  const add = (spec: ActionSpec): HTMLButtonElement => {
    const button = el('button', { type: 'button', class: spec.style === 'primary' ? 'btn primary' : 'btn', 'data-action': spec.id }, spec.label);
    button.disabled = !spec.enabled;
    button.addEventListener('click', () => {
      if (!button.disabled) onAction(spec.id);
    });
    buttons.set(spec.id, button);
    element.append(button);
    return button;
  };
  for (const spec of specs) add(spec);

  return {
    element,
    button: (id) => buttons.get(id),
    add,
    setEnabled(id, enabled, title) {
      const button = buttons.get(id);
      if (!button) return;
      button.disabled = !enabled;
      if (title !== undefined) button.title = title;
    },
    async pending(id, work, enabledAfter) {
      const button = buttons.get(id);
      if (button?.getAttribute('aria-busy') === 'true') return undefined;
      if (button) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
      }
      try {
        return await work();
      } finally {
        if (button) {
          button.disabled = enabledAfter ? !enabledAfter() : false;
          button.removeAttribute('aria-busy');
        }
      }
    },
  };
}
