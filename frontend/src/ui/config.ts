/**
 * UI configuration: which layout, density and theme this viewer wants.
 *
 * Precedence is URL query > saved preference > defaults. Values are validated
 * against the registries here, so an unknown `?layout=` or a corrupted
 * localStorage entry falls back instead of breaking the page.
 *
 * Storage access is wrapped: private windows and embedded frames can throw on
 * `localStorage` access, and the gallery must render without it.
 */
import { DEFAULT_LAYOUT, hasLayout } from './registry';

export type Density = 'comfortable' | 'compact';
export type ThemeChoice = 'system' | 'light' | 'dark';

export interface UiConfig {
  layout: string;
  density: Density;
  theme: ThemeChoice;
}

export const DEFAULT_UI: UiConfig = {
  layout: DEFAULT_LAYOUT,
  density: 'comfortable',
  theme: 'system',
};

export const UI_STORAGE_KEY = 'baton.ui';
export const DENSITIES: readonly Density[] = ['comfortable', 'compact'];
export const THEMES: readonly ThemeChoice[] = ['system', 'light', 'dark'];

export const DENSITY_LABELS: Record<Density, { label: string; description: string }> = {
  comfortable: { label: 'Comfortable', description: 'More breathing room per row.' },
  compact: { label: 'Compact', description: 'See more artifacts at once.' },
};

export const THEME_LABELS: Record<ThemeChoice, { label: string; description: string }> = {
  system: { label: 'System', description: 'Follow the page or chat host.' },
  light: { label: 'Light', description: 'Light palette, regardless of the host.' },
  dark: { label: 'Dark', description: 'Dark palette, regardless of the host.' },
};

export function isDensity(value: unknown): value is Density {
  return typeof value === 'string' && (DENSITIES as readonly string[]).includes(value);
}

export function isTheme(value: unknown): value is ThemeChoice {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

export function isLayout(value: unknown): value is string {
  return typeof value === 'string' && hasLayout(value);
}

function pickString(value: unknown, valid: (v: unknown) => boolean, fallback: string): string {
  return valid(value) ? (value as string) : fallback;
}

/** Read one stored preference set; malformed JSON is treated as no preference. */
export function parseStored(raw: string | null | undefined): Partial<UiConfig> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== 'object') return {};
    const out: Partial<UiConfig> = {};
    if (isLayout(value.layout)) out.layout = value.layout;
    if (isDensity(value.density)) out.density = value.density;
    if (isTheme(value.theme)) out.theme = value.theme;
    return out;
  } catch {
    return {};
  }
}

/** Read saved preferences without ever throwing. */
export function readStored(storage: Storage | undefined): Partial<UiConfig> {
  if (!storage) return {};
  try {
    return parseStored(storage.getItem(UI_STORAGE_KEY));
  } catch {
    return {};
  }
}

/** Save preferences; quota and privacy errors are ignored. */
export function writeStored(storage: Storage | undefined, config: UiConfig): void {
  if (!storage) return;
  try {
    storage.setItem(UI_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Private windows and some embedded frames refuse writes; the config
    // still applies for this page view.
  }
}

/** Resolve the effective config: a valid URL choice, else a stored one, else the default. */
export function readUiConfig(search: string, storage?: Storage): UiConfig {
  const stored = readStored(storage);
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    params = new URLSearchParams();
  }
  const layout = params.get('layout');
  const density = params.get('density');
  const theme = params.get('theme');
  return {
    layout: isLayout(layout) ? layout : isLayout(stored.layout) ? stored.layout : DEFAULT_UI.layout,
    density: isDensity(density) ? density : isDensity(stored.density) ? stored.density : DEFAULT_UI.density,
    theme: isTheme(theme) ? theme : isTheme(stored.theme) ? stored.theme : DEFAULT_UI.theme,
  };
}

/** Put layout and density on the gallery shell; CSS keys off these. */
export function applyChrome(root: HTMLElement, config: UiConfig): void {
  root.dataset.layout = config.layout;
  root.dataset.density = config.density;
}

/**
 * Apply an explicit theme, or clear it so `prefers-color-scheme` and the chat
 * host decide. Callers that have a host theme re-apply it after clearing.
 */
export function applyTheme(theme: ThemeChoice, doc: Document = document): void {
  const html = doc.documentElement;
  if (theme === 'system') {
    html.removeAttribute('data-theme');
    html.style.removeProperty('color-scheme');
  } else {
    html.setAttribute('data-theme', theme);
    html.style.colorScheme = theme;
  }
}

/** Query string carrying non-default choices, for shareable URLs. */
export function uiQuery(config: UiConfig): string {
  const params = new URLSearchParams();
  if (config.layout !== DEFAULT_UI.layout) params.set('layout', config.layout);
  if (config.density !== DEFAULT_UI.density) params.set('density', config.density);
  if (config.theme !== DEFAULT_UI.theme) params.set('theme', config.theme);
  return params.toString();
}
