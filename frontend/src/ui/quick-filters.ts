/**
 * The quick filter bar: status, kind and tag chips under the toolbar, with a
 * live result count and a Clear filters button.
 *
 * Props in, callbacks out: a clicked chip is the controller's business
 * (selection, route, list). The chips are built once per set of options and
 * updated in place (aria-pressed, count), so keyboard focus stays on the chip
 * that was just toggled instead of dropping to <body>.
 *
 * `quickSummary` is the pure half: the active filters as one readable phrase,
 * shared by the bar's live count and the empty-list message.
 *
 * DOM contract (additive):
 *   div.quick-filters[data-role="quick-filters"][role="group"][aria-label="Quick filters"][hidden]?
 *     > div.qf-group[role="group"][aria-label="Filter by status|kind|tag"][data-group][hidden]?
 *       > button.qf-chip[data-role="quick-filter"][data-filter="state"|"kind"|"tag"][data-value][aria-pressed][aria-label]
 *           > span.qf-label + span.qf-count[aria-hidden="true"]
 *     > div.qf-tail > span.qf-summary[data-role="filter-count"][role="status"][aria-live="polite"],
 *                     button.ghost.mini[data-role="clear-quick-filters"][data-action="clear-quick-filters"]
 */
import { QUICK_STATE_LABELS, type QuickFilter, type QuickFilterGroups, type QuickFilterOption, type QuickState } from '../filter';
import { el } from '../render';
import { KIND_LABEL } from './artifact-row';

export type QuickFilterKind = 'state' | 'kind' | 'tag';

const GROUP_LABELS: Readonly<Record<QuickFilterKind, string>> = {
  state: 'Filter by status',
  kind: 'Filter by kind',
  tag: 'Filter by tag',
};

const GROUPS: readonly QuickFilterKind[] = ['state', 'kind', 'tag'];

/**
 * The visible label of a quick filter chip. (CSS cuts an over-long tag with an
 * ellipsis when the bar runs out of room; the label itself stays whole.)
 */
export function quickOptionLabel(group: QuickFilterKind, value: string): string {
  if (group === 'state') return QUICK_STATE_LABELS[value as QuickState] ?? value;
  if (group === 'kind') return KIND_LABEL[value] ?? 'FILE';
  return `#${value}`;
}

/** The active quick filters as one phrase ("Waiting · DIFF · #plan"), or '' for none. */
export function quickSummary(quick: QuickFilter): string {
  const parts: string[] = [];
  if (quick.state) parts.push(quickOptionLabel('state', quick.state));
  if (quick.kind) parts.push(quickOptionLabel('kind', quick.kind));
  if (quick.tag) parts.push(quickOptionLabel('tag', quick.tag));
  return parts.join(' · ');
}

export interface QuickFilterView {
  /** Options per group, active values included even when missing (count 0). */
  groups: QuickFilterGroups;
  quick: QuickFilter;
  /** Items in hand before the quick filters. */
  total: number;
  /** Items left after the quick filters. */
  shown: number;
}

/** Which facet list each chip group reads from. */
const LIST_OF: Readonly<Record<QuickFilterKind, keyof QuickFilterGroups>> = {
  state: 'states',
  kind: 'kinds',
  tag: 'tags',
};

export interface QuickFilterBarProps {
  onToggle(filter: QuickFilterKind, value: string): void;
  onClear(): void;
}

export interface QuickFilterBar {
  readonly element: HTMLElement;
  render(view: QuickFilterView): void;
  /** Put focus on the first chip; false when the bar is hidden. */
  focusFirst(): boolean;
}

export function quickFilterBar(props: QuickFilterBarProps): QuickFilterBar {
  const groups: Record<QuickFilterKind, HTMLElement> = {
    state: el('div', { class: 'qf-group', role: 'group', 'aria-label': GROUP_LABELS.state, 'data-group': 'state' }),
    kind: el('div', { class: 'qf-group', role: 'group', 'aria-label': GROUP_LABELS.kind, 'data-group': 'kind' }),
    tag: el('div', { class: 'qf-group', role: 'group', 'aria-label': GROUP_LABELS.tag, 'data-group': 'tag' }),
  };
  const chips = new Map<string, HTMLButtonElement>();
  const counts = new Map<string, HTMLElement>();
  const summary = el('span', { class: 'qf-summary', role: 'status', 'aria-live': 'polite', 'data-role': 'filter-count' });
  const clear = el('button', { type: 'button', class: 'ghost mini', 'data-role': 'clear-quick-filters', 'data-action': 'clear-quick-filters' }, 'Clear filters');
  clear.addEventListener('click', () => props.onClear());
  const element = el(
    'div',
    { class: 'quick-filters', role: 'group', 'aria-label': 'Quick filters', 'data-role': 'quick-filters', hidden: '' },
    groups.state,
    groups.kind,
    groups.tag,
    el('div', { class: 'qf-tail' }, summary, clear),
  );
  let optionsKey = '';

  const focusFirst = (): boolean => {
    if (element.hidden) return false;
    const first = [...chips.values()].find((b) => b.isConnected);
    if (!first) return false;
    first.focus();
    return true;
  };

  return {
    element,
    focusFirst,
    render(view) {
      const { quick, groups: options } = view;
      const entries: { group: QuickFilterKind; option: QuickFilterOption }[] = [];
      for (const group of GROUPS) for (const option of options[LIST_OF[group]]) entries.push({ group, option });
      const key = entries.map((e) => `${e.group}:${e.option.value}`).join(',');

      // Remember where focus was so a rebuild (options changed) puts it back.
      const active = document.activeElement as HTMLElement | null;
      const hadFocus = Boolean(active && element.contains(active));
      const focusKey = hadFocus ? (active === clear ? 'clear' : `${active?.getAttribute('data-filter')}:${active?.getAttribute('data-value')}`) : '';

      if (key !== optionsKey) {
        optionsKey = key;
        chips.clear();
        counts.clear();
        for (const group of GROUPS) groups[group].replaceChildren();
        for (const { group, option } of entries) {
          const k = `${group}:${option.value}`;
          const count = el('span', { class: 'qf-count', 'aria-hidden': 'true' });
          const label = el('span', { class: 'qf-label' }, quickOptionLabel(group, option.value));
          const chip = el(
            'button',
            {
              type: 'button',
              class: 'qf-chip',
              'data-role': 'quick-filter',
              'data-filter': group,
              'data-value': option.value,
              'aria-pressed': 'false',
            },
            label,
            count,
          );
          chip.addEventListener('click', () => props.onToggle(group, option.value));
          chips.set(k, chip);
          counts.set(k, count);
          groups[group].append(chip);
        }
      }

      for (const { group, option } of entries) {
        const k = `${group}:${option.value}`;
        const chip = chips.get(k)!;
        const pressed = (group === 'state' && quick.state === option.value) || (group === 'kind' && quick.kind === option.value) || (group === 'tag' && quick.tag === option.value);
        chip.setAttribute('aria-pressed', pressed ? 'true' : 'false');
        const label = quickOptionLabel(group, option.value);
        chip.setAttribute('aria-label', `${label}, ${option.count} ${option.count === 1 ? 'artifact' : 'artifacts'}`);
        if (group === 'tag') chip.title = `#${option.value}`;
        const count = counts.get(k)!;
        if (count.textContent !== String(option.count)) count.textContent = String(option.count);
      }

      const activeFilter = Boolean(quick.state || quick.kind || quick.tag);
      const text = activeFilter ? `Showing ${view.shown} of ${view.total} · ${quickSummary(quick)}` : '';
      if (summary.textContent !== text) summary.textContent = text;
      clear.hidden = !activeFilter;
      for (const group of GROUPS) groups[group].hidden = options[LIST_OF[group]].length === 0;
      element.hidden = entries.length === 0;

      if (hadFocus) {
        if (focusKey === 'clear' && !clear.hidden) clear.focus();
        else if (focusKey !== 'clear') chips.get(focusKey)?.focus();
        if (!element.contains(document.activeElement)) focusFirst();
      }
    },
  };
}
