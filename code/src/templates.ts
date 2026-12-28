import { maskSecrets } from './mask.js';

/**
 * Handoff-note templates: short, ready-to-fill notes for the handoffs agents pass to each
 * other. `baton templates` lists them, `baton template <name>` prints one (or writes a starter
 * note file with `--out FILE`), and the MCP tool `baton_template` returns the list or one
 * template to fill in. Every template is a handoff note (`kind: 'handoff-note'`) laid out so a
 * filled-in note carries what `baton lint` looks for — a summary, a next-steps list (read by
 * `baton todo`), a note about tests and open questions — and its sections are the `##` headings
 * of its Markdown body, in order.
 *
 * Read-only and pure: templates are built in, need no hub or repository, and never touch the
 * file system. An unknown name is refused with the available names; the name shown back is
 * masked (`maskSecrets`) and capped.
 */

/** What a template is for: a handoff note to put in a handoff (or publish as a note). */
export const TEMPLATE_KIND = 'handoff-note';

/** The built-in template names, in list order. */
export const TEMPLATE_NAMES = ['bug-fix', 'review', 'release'] as const;
export type HandoffTemplateName = (typeof TEMPLATE_NAMES)[number];

export interface HandoffTemplate {
  /** Short lowercase name used on the command line and in MCP calls. */
  name: HandoffTemplateName;
  kind: typeof TEMPLATE_KIND;
  /** One-line title. */
  title: string;
  /** When to start from it, one sentence. */
  when: string;
  /** The `##` headings of {@link body}, in order. */
  sections: string[];
  /** The note to fill in: Markdown with headings and prompts in square brackets. */
  body: string;
}

/** A template without its body, as `baton templates --json` and the MCP list carry it. */
export type HandoffTemplateSummary = Omit<HandoffTemplate, 'body'>;

/** Caps for template lookups and printed names. */
export const TEMPLATE_LIMITS = {
  /** Longest template name accepted by a lookup (an MCP input limit). */
  name: 40,
  /** Longest unknown name shown back in an error, after masking. */
  shown: 40,
} as const;

const BUG_FIX_BODY = [
  '# Bug fix: [one line]',
  '',
  '## Summary',
  '[What was broken, what you changed, and where you stopped; one or two sentences the next agent can act on.]',
  '',
  '## Root cause',
  '[Why it happened; the failing test, error message or log line that showed it.]',
  '',
  '## Fix',
  '[Files changed and why the change is right; approaches you tried that did not work.]',
  '',
  '## Tests',
  '[Commands run and their result, e.g. `npm test` — 42 pass, 0 fail. Say what was not run.]',
  '',
  '## Next steps',
  '- [ ] [What the next agent should do first.]',
  '',
  '## Open questions',
  '- [Anything to ask the user rather than guess.]',
  '',
].join('\n');

const REVIEW_BODY = [
  '# Review: [what is being reviewed]',
  '',
  '## Summary',
  '[What changed and what you want the reviewer to decide.]',
  '',
  '## What to review',
  '[The branch, commit range or files in scope, and how to see the diff, e.g. `git diff main...HEAD`.]',
  '',
  '## Focus points',
  '- [The part that needs a careful look, and why.]',
  '',
  '## Tests',
  '[Commands run and their result; what the reviewer should rerun to check the change.]',
  '',
  '## Next steps',
  '- [ ] [What you expect from the review, and what happens after it.]',
  '',
  '## Open questions',
  '- [Anything to ask the user rather than guess.]',
  '',
].join('\n');

const RELEASE_BODY = [
  '# Release: [version or name]',
  '',
  '## Summary',
  '[What is being released and where it stands: ready to publish, waiting on a check, or already tagged.]',
  '',
  '## What changed',
  '- [User-visible change since the last release.]',
  '',
  '## Checks run',
  '[Commands run and their result, e.g. `npm run verify` — build, typecheck and tests pass. Say what was not run.]',
  '',
  '## Publish and rollback',
  '[The commands or steps to publish, and how to roll back or undo the release.]',
  '',
  '## Next steps',
  '- [ ] [What is left before or after publishing.]',
  '',
  '## Open questions',
  '- [Anything to ask the user rather than guess.]',
  '',
].join('\n');

/** The `##` headings of a template body, in order. */
function sectionsOf(body: string): string[] {
  return [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
}

function template(name: HandoffTemplateName, title: string, when: string, body: string): HandoffTemplate {
  return { name, kind: TEMPLATE_KIND, title, when, sections: sectionsOf(body), body };
}

/** The built-in handoff-note templates, in list order. */
export const HANDOFF_TEMPLATES: readonly HandoffTemplate[] = [
  template(
    'bug-fix',
    'Bug fix handoff',
    'Hand off a fix that is finished or half done: what was broken, the cause, what changed, tests and what is left.',
    BUG_FIX_BODY,
  ),
  template(
    'review',
    'Review handoff',
    'Hand off a change for review: what to look at, focus points, tests and what comes next.',
    REVIEW_BODY,
  ),
  template(
    'release',
    'Release handoff',
    'Hand off a release to check, publish or roll back: what changed, checks run, rollback and what is next.',
    RELEASE_BODY,
  ),
];

/**
 * Look a template up by name: trimmed and lowercased, so `Bug-Fix` finds `bug-fix`. Undefined
 * when there is none.
 */
export function findTemplate(name: string): HandoffTemplate | undefined {
  const key = name.trim().toLowerCase();
  return HANDOFF_TEMPLATES.find((t) => t.name === key);
}

/** The name shown back in an unknown-template error: masked (`maskSecrets`) and capped. */
export function shownTemplateName(raw: string): string {
  const masked = maskSecrets(raw.trim()).text;
  return masked.length > TEMPLATE_LIMITS.shown ? `${masked.slice(0, TEMPLATE_LIMITS.shown - 1)}…` : masked;
}

/**
 * The named template, or an error naming the available ones. The unknown name shown back is
 * masked and capped so a pasted secret never reaches the error text.
 */
export function requireTemplate(name: string): HandoffTemplate {
  const found = findTemplate(name);
  if (found) return found;
  throw new Error(`Unknown template "${shownTemplateName(name)}": available templates are ${TEMPLATE_NAMES.join(', ')}.`);
}

/** Every template without its body, in list order; each call returns fresh objects and arrays. */
export function templateSummaries(): HandoffTemplateSummary[] {
  return HANDOFF_TEMPLATES.map(({ name, kind, title, when, sections }) => ({ name, kind, title, when, sections: [...sections] }));
}

/** `baton templates` text: one line per template (name, title, when) and how to start a note. */
export function renderTemplateList(): string {
  const width = Math.max(...HANDOFF_TEMPLATES.map((t) => t.name.length)) + 1;
  const lines = [
    'Handoff-note templates: baton template <name> [--out FILE]',
    ...HANDOFF_TEMPLATES.map((t) => `  ${t.name.padEnd(width)}  ${t.title} — ${t.when}`),
    'Fill in the [bracketed] prompts, then: baton handoff note.md',
  ];
  return lines.join('\n');
}
