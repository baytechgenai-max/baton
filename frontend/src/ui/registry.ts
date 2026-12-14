/**
 * Layout registry. The gallery shell asks this module which layouts exist and
 * which one is active. A layout is an id plus presentation metadata; the
 * actual arrangement lives in CSS keyed off the shell's `data-layout`
 * attribute, so a new layout can be added without touching the data flow.
 *
 * The registry is intentionally static: both UIs are built as single HTML
 * files with no network of their own, so loading third-party layout code at
 * runtime is not supported yet. Registering a layout at startup (or extending
 * this map in a fork) is the supported seam.
 */

export interface LayoutDefinition {
  /** Lowercase slug used in config, URLs and `data-layout`. */
  id: string;
  /** Human name shown in the view menu. */
  label: string;
  /** One line explaining when to use it. */
  description: string;
}

const LAYOUT_ID = /^[a-z][a-z0-9-]{0,31}$/;

const layouts = new Map<string, LayoutDefinition>([
  [
    'classic',
    {
      id: 'classic',
      label: 'Split',
      description: 'List and preview side by side.',
    },
  ],
  [
    'focus',
    {
      id: 'focus',
      label: 'Focus',
      description: 'One artifact at a time, with a back button.',
    },
  ],
]);

export const DEFAULT_LAYOUT = 'classic';

export function registerLayout(layout: LayoutDefinition): void {
  if (!LAYOUT_ID.test(layout.id)) {
    throw new Error(`Invalid layout id "${layout.id}"; use lowercase letters, digits and dashes.`);
  }
  layouts.set(layout.id, layout);
}

export function hasLayout(id: string): boolean {
  return layouts.has(id);
}

export function getLayout(id: string): LayoutDefinition {
  return layouts.get(id) ?? layouts.get(DEFAULT_LAYOUT)!;
}

export function listLayouts(): LayoutDefinition[] {
  return [...layouts.values()];
}
