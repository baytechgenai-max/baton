#!/usr/bin/env node
// Token check for frontend/src/styles (ADR-003 D2), run by `npm run typecheck`.
//
// 1. Every literal colour token in the light :root block is redefined in every
//    dark block, so a light colour can never leak into dark mode unnoticed.
// 2. Every var(--baton-*) used anywhere in the stylesheets is defined, so a
//    typo cannot silently fall back to the browser default.
// 3. Component rules (styles.css) use no raw colours: colours come from tokens.
// 4. Text colour pairs meet WCAG AA (4.5:1) in the light and both dark blocks.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const tokens = readFileSync(path.join(src, 'styles', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const styles = readFileSync(path.join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const problems = [];

/** The declarations inside the first block whose selector matches. */
function block(css, selector) {
  const at = css.indexOf(selector);
  if (at < 0) return null;
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  return null;
}

function declarations(body) {
  const out = new Map();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  return out;
}

const light = declarations(block(tokens, ':root {') ?? '');
const blocks = {
  'prefers-color-scheme: dark': block(tokens, ":root:not([data-theme='light'])"),
  "[data-theme='dark']": block(tokens, ":root[data-theme='dark']"),
};
const colours = [...light].filter(([k, v]) => k.startsWith('--baton-color-') && !v.startsWith('var('));
if (colours.length === 0) problems.push('no literal --baton-color-* tokens found in the light :root block');
for (const [name, body] of Object.entries(blocks)) {
  if (body === null) {
    problems.push(`dark block missing: ${name}`);
    continue;
  }
  const dark = declarations(body);
  for (const [token] of colours) if (!dark.has(token)) problems.push(`${token} has a light value but none in the ${name} block`);
}

const defined = new Set([...tokens.matchAll(/(--baton-[\w-]+)\s*:/g)].map((m) => m[1]));
// Set at runtime by the in-chat entry from the host's height grant.
// --baton-height is the legacy alias, read as a fallback until M4.
const RUNTIME = new Set(['--baton-frame-height', '--baton-height']);
for (const css of [tokens, styles]) {
  for (const m of css.matchAll(/var\((--baton-[\w-]+)/g)) {
    if (!defined.has(m[1]) && !RUNTIME.has(m[1])) problems.push(`${m[1]} is used but never defined`);
  }
}

for (const m of styles.matchAll(/:\s*[^;{}]*?(#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\()/g)) problems.push(`raw colour in styles.css: ${m[0].trim()}`);

// Text and the background it sits on, as styles.css pairs them. Small text
// (the count badge is --baton-text-xs) needs 4.5:1.
const TEXT_PAIRS = [
  ['--baton-color-fg', '--baton-color-bg'],
  ['--baton-color-fg', '--baton-color-surface'],
  ['--baton-color-fg-muted', '--baton-color-bg'],
  ['--baton-color-fg-muted', '--baton-color-surface'],
  ['--baton-color-accent-fg', '--baton-color-accent'],
  ['--baton-color-attention-fg', '--baton-color-attention'],
  ['--baton-color-fg', '--baton-color-diff-add'],
  ['--baton-color-fg', '--baton-color-diff-del'],
  // Accent used as text: markdown links, the view-menu check, diff hunks.
  ['--baton-color-accent', '--baton-color-bg'],
  ['--baton-color-accent', '--baton-color-surface'],
  // Semantic text (badges, chips, errors) on either page background.
  ...['ok', 'danger', 'provenance-user', 'provenance-agent', 'provenance-machine'].flatMap((c) => [
    [`--baton-color-${c}`, '--baton-color-bg'],
    [`--baton-color-${c}`, '--baton-color-surface'],
  ]),
];
// Non-text contrast (WCAG 1.4.11, 3:1): the keyboard focus ring on either page background.
const NON_TEXT_PAIRS = [
  ['--baton-color-focus-ring', '--baton-color-bg'],
  ['--baton-color-focus-ring', '--baton-color-surface'],
];
/** WCAG 2 contrast ratio of two #rrggbb (or #rgb) colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1, 7);
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const themes = { light, ...Object.fromEntries(Object.entries(blocks).map(([n, body]) => [n, new Map([...light, ...declarations(body ?? '')])])) };
for (const [theme, values] of Object.entries(themes)) {
  // A token may alias another (`--baton-color-focus-ring: var(--baton-color-accent)`).
  const resolve = (token) => {
    let v = values.get(token);
    for (let hops = 0; hops < 4 && v?.startsWith('var('); hops++) v = values.get(v.slice(4, -1).trim());
    return v;
  };
  for (const [pairs, min] of [[TEXT_PAIRS, 4.5], [NON_TEXT_PAIRS, 3]]) {
    for (const [fg, bg] of pairs) {
      const [a, b] = [resolve(fg), resolve(bg)];
      if (!/^#[0-9a-fA-F]{3,6}$/.test(a ?? '') || !/^#[0-9a-fA-F]{3,6}$/.test(b ?? '')) {
        if (pairs === NON_TEXT_PAIRS) problems.push(`${theme}: ${fg} or ${bg} does not resolve to a #hex colour`);
        continue;
      }
      const ratio = contrast(a, b);
      if (ratio < min) problems.push(`${theme}: ${fg} (${a}) on ${bg} (${b}) is ${ratio.toFixed(2)}:1, under ${min}:1`);
    }
  }
}

if (problems.length) {
  console.error(`Design tokens:\n  ${[...new Set(problems)].join('\n  ')}`);
  process.exit(1);
}
console.log(`design tokens: ok (${colours.length} colour tokens, ${defined.size} --baton-* names, ${TEXT_PAIRS.length} text pairs at 4.5:1 and the focus ring at 3:1 in ${Object.keys(themes).length} themes)`);
