/**
 * The "View" control: layout, density and theme in one small popover.
 *
 * It is a plain DOM menu (no framework) so it works in both the hub page and
 * the sandboxed MCP App. Options come from the layout registry and the config
 * labels, so registering a layout adds it here automatically.
 */
import { el } from '../render';
import {
  DENSITY_LABELS,
  DENSITIES,
  THEME_LABELS,
  THEMES,
  type Density,
  type ThemeChoice,
  type UiConfig,
} from './config';
import { listLayouts } from './registry';

type Group = 'layout' | 'density' | 'theme';

interface Option {
  group: Group;
  value: string;
  label: string;
  description: string;
}

export class ViewMenu {
  readonly element: HTMLElement;
  readonly #button: HTMLButtonElement;
  readonly #panel: HTMLElement;
  readonly #options = new Map<string, HTMLButtonElement>();
  #config: UiConfig;
  readonly #onChange: (config: UiConfig) => void;

  constructor(config: UiConfig, onChange: (config: UiConfig) => void) {
    this.#config = config;
    this.#onChange = onChange;

    this.#button = el(
      'button',
      {
        type: 'button',
        class: 'tab view-btn',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        title: 'Layout, density and theme',
      },
      'Display ',
      el('span', { class: 'caret', 'aria-hidden': 'true' }, '▾'),
    );

    this.#panel = el('div', { class: 'view-menu', role: 'menu', 'aria-label': 'View options', hidden: '' });
    this.#panel.append(
      this.#section('Layout', listLayouts().map((l) => ({ group: 'layout' as const, value: l.id, label: l.label, description: l.description }))),
      this.#section('Density', DENSITIES.map((d) => ({ group: 'density' as const, value: d, ...DENSITY_LABELS[d] }))),
      this.#section('Theme', THEMES.map((t) => ({ group: 'theme' as const, value: t, ...THEME_LABELS[t] }))),
    );

    this.element = el('div', { class: 'view' }, this.#button, this.#panel);
    this.#button.addEventListener('click', () => (this.#panel.hidden ? this.#open() : this.#close()));
    this.update();
  }

  get value(): UiConfig {
    return this.#config;
  }

  update(config?: UiConfig): void {
    if (config) this.#config = config;
    for (const button of this.#options.values()) button.setAttribute('aria-checked', 'false');
    for (const group of ['layout', 'density', 'theme'] as const) {
      this.#options.get(`${group}:${this.#config[group]}`)?.setAttribute('aria-checked', 'true');
    }
  }

  #section(title: string, options: Option[]): HTMLElement {
    const group = el('div', { class: 'view-group', role: 'group', 'aria-label': title });
    group.append(el('div', { class: 'view-label' }, title));
    for (const option of options) {
      const button = el(
        'button',
        {
          type: 'button',
          class: 'view-option',
          role: 'menuitemradio',
          'aria-checked': 'false',
          'data-value': option.value,
        },
        el('span', { class: 'view-check', 'aria-hidden': 'true' }),
        el(
          'span',
          { class: 'view-copy' },
          el('span', { class: 'view-name' }, option.label),
          el('span', { class: 'view-desc' }, option.description),
        ),
      );
      button.addEventListener('click', () => this.#pick(option.group, option.value));
      this.#options.set(`${option.group}:${option.value}`, button);
      group.append(button);
    }
    return group;
  }

  #pick(group: Group, value: string): void {
    if (this.#config[group] === value) return;
    this.#config = { ...this.#config, [group]: value } as UiConfig;
    this.update();
    this.#onChange(this.#config);
  }

  #open(): void {
    this.#panel.hidden = false;
    this.#button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', this.#onPointerDown, true);
    document.addEventListener('keydown', this.#onKeyDown, true);
    this.#buttons()[0]?.focus();
  }

  #close(focusButton = true): void {
    if (this.#panel.hidden) return;
    this.#panel.hidden = true;
    this.#button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', this.#onPointerDown, true);
    document.removeEventListener('keydown', this.#onKeyDown, true);
    if (focusButton) this.#button.focus();
  }

  readonly #onPointerDown = (event: PointerEvent): void => {
    if (!this.element.contains(event.target as Node)) this.#close(false);
  };

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.#close();
      return;
    }
    if (event.key === 'Tab') {
      // Hand focus back to the Display button so Tab carries on from there
      // rather than from a now-hidden option (which would drop it to <body>).
      this.#close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const buttons = this.#buttons();
    if (buttons.length === 0) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (event.key === 'End') next = buttons.length - 1;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      next = index < 0 ? 0 : (index + step + buttons.length) % buttons.length;
    }
    buttons[next]?.focus();
  };

  #buttons(): HTMLButtonElement[] {
    return [...this.#options.values()];
  }
}
