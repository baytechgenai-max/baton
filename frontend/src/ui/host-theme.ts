/**
 * Host theme adoption for the in-chat app.
 *
 * MCP Apps hosts advertise a palette of `--color-*` custom properties next to
 * the light/dark theme (`McpUiHostContext.styles.variables`). Baton maps the
 * neutral ones onto its own design tokens; components only ever read Baton
 * tokens, so a host palette reaches the whole UI through this one module.
 *
 * Rules:
 * - Host values are data, not trusted CSS: each must be a single colour
 *   (`CSS.supports('color', v)` in a browser, a strict pattern elsewhere).
 * - For each Baton token the first valid host key in priority order wins, so a
 *   host that sends both a primary and a secondary border does not get the
 *   secondary one painted over the primary.
 * - Semantic colours (ok/err, identity chips, diff) and the accent are never
 *   taken from the host: their contrast against Baton's own text is designed.
 * - Every application first clears what the previous one set, and callers
 *   clear entirely when the viewer pins an explicit theme, so a pinned theme
 *   always wins and no stale host colour survives a switch.
 */

/**
 * Baton token → host keys in priority order. The targets are the semantic
 * `--baton-color-*` tokens (styles/tokens.css); the legacy names (`--bg`, …)
 * are aliases of these, so they follow automatically.
 */
export const HOST_TOKEN_MAP: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['--baton-color-fg', ['--color-text-primary']],
  ['--baton-color-fg-muted', ['--color-text-secondary', '--color-text-tertiary']],
  ['--baton-color-bg', ['--color-background-primary']],
  ['--baton-color-surface', ['--color-background-secondary', '--color-background-tertiary']],
  ['--baton-color-border', ['--color-border-primary', '--color-border-secondary']],
];

// Fallback shape check when `CSS.supports` is unavailable (unit tests, old
// engines): hex, a colour function, or a named colour.
const COLOR_SHAPE = /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|hwb|oklch|oklab|lab|lch|color|color-mix|light-dark)\([^;{}]{0,140}\)|[a-zA-Z]{3,20})$/;
// Anything that can fetch, reference other values or smuggle a second value.
const FORBIDDEN = /url\(|image\(|var\(|attr\(|env\(|expression|@|\\|!|;|\{|\}|<|>/i;

type Supports = (property: string, value: string) => boolean;

function browserSupports(): Supports | undefined {
  const css = (globalThis as { CSS?: { supports?: Supports } }).CSS;
  return typeof css?.supports === 'function' ? css.supports.bind(css) : undefined;
}

/** A host value is usable only if it is one colour and nothing else. */
export function isSafeColor(raw: unknown, supports: Supports | undefined = browserSupports()): raw is string {
  if (typeof raw !== 'string') return false;
  const value = raw.trim();
  if (value.length === 0 || value.length > 160) return false;
  if (FORBIDDEN.test(value) || !COLOR_SHAPE.test(value)) return false;
  // Balanced parentheses: "rgb(0 0 0) x(" style tails are rejected even without CSS.supports.
  let depth = 0;
  for (const ch of value) {
    if (ch === '(') depth += 1;
    else if (ch === ')' && --depth < 0) return false;
  }
  if (depth !== 0) return false;
  return supports ? supports('color', value) : true;
}

/** Pure: which Baton tokens a host palette sets, and to what. */
export function mapHostColors(
  variables: Record<string, string | undefined> | undefined,
  supports: Supports | undefined = browserSupports(),
): Map<string, string> {
  const out = new Map<string, string>();
  if (!variables) return out;
  for (const [token, hostKeys] of HOST_TOKEN_MAP) {
    for (const key of hostKeys) {
      const raw = variables[key];
      if (isSafeColor(raw, supports)) {
        out.set(token, raw.trim());
        break;
      }
    }
  }
  return out;
}

let applied: string[] = [];

export function clearHostTheme(doc: Document = document): void {
  const html = doc.documentElement;
  for (const key of applied) html.style.removeProperty(key);
  applied = [];
}

export function applyHostTheme(variables: Record<string, string | undefined> | undefined, doc: Document = document): void {
  clearHostTheme(doc);
  const html = doc.documentElement;
  for (const [token, value] of mapHostColors(variables)) {
    html.style.setProperty(token, value);
    applied.push(token);
  }
}
