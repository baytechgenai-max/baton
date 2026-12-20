/**
 * The static demo's terminal panels, as recorded from the real CLI by
 * `infra/export-demo.mjs`. Text only (no HTML from the recording is ever
 * parsed); props in, element out.
 *
 * `replayTerminal`: the command a step ran and what it printed.
 * DOM contract: section[data-role="replay-terminal"] >
 *   pre > code > [data-role="terminal-command"] (the prompt line) and [data-role="terminal-output"].
 *
 * `replayStore`: for a step with no hub (so no web UI to show), what the
 * repository keeps after it, as `baton resume --list` printed it.
 * DOM contract: section[data-role="replay-store"] > the same pre > code.
 */
import type { ReplayTerminal } from '../data/static-source';
import { el } from '../render';

const where = (t: ReplayTerminal): string => `Terminal${t.machine ? ` on ${t.machine}` : ''}, in ${t.cwd}/`;

function body(t: ReplayTerminal): HTMLElement {
  return el('pre', { class: 'replay-terminal-body', tabindex: '0' }, el('code', {}, el('span', { class: 'replay-terminal-cmd', 'data-role': 'terminal-command' }, `$ ${t.command}`), '\n', el('span', { 'data-role': 'terminal-output' }, t.output)));
}

export function replayTerminal(t: ReplayTerminal): HTMLElement {
  const note = [t.exit ? `exit ${t.exit}` : '', t.stream === 'stdout' ? 'standard output' : ''].filter(Boolean).join(', ');
  return el(
    'section',
    { class: 'replay-terminal', 'data-role': 'replay-terminal', 'aria-label': where(t) },
    el('p', { class: 'replay-terminal-head' }, el('span', { class: 'replay-terminal-where' }, where(t)), note ? el('span', { class: 'replay-terminal-note' }, note) : ''),
    body(t),
  );
}

export function replayStore(t: ReplayTerminal): HTMLElement {
  return el(
    'section',
    { class: 'replay-terminal replay-store', 'data-role': 'replay-store', 'aria-label': `No hub: what ${t.cwd}/.git/baton/ keeps` },
    el(
      'p',
      { class: 'replay-terminal-head' },
      el('span', { class: 'replay-terminal-where' }, `No hub, so no web UI to show. What ${t.cwd}/.git/baton/ keeps (never committed):`),
    ),
    body(t),
  );
}
