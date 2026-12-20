/**
 * The static demo's terminal panel: the command a step ran and what it printed,
 * as recorded from the real CLI by `infra/export-demo.mjs`. Text only (no HTML
 * from the recording is ever parsed); props in, element out.
 *
 * DOM contract: section[data-role="replay-terminal"] >
 *   pre > code > [data-role="terminal-command"] (the prompt line) and [data-role="terminal-output"].
 */
import type { ReplayTerminal } from '../data/static-source';
import { el } from '../render';

export function replayTerminal(t: ReplayTerminal): HTMLElement {
  const note = [t.exit ? `exit ${t.exit}` : '', t.stream === 'stdout' ? 'standard output' : ''].filter(Boolean).join(', ');
  return el(
    'section',
    { class: 'replay-terminal', 'data-role': 'replay-terminal', 'aria-label': `Terminal, in ${t.cwd}/` },
    el(
      'p',
      { class: 'replay-terminal-head' },
      el('span', { class: 'replay-terminal-where' }, `Terminal, in ${t.cwd}/`),
      note ? el('span', { class: 'replay-terminal-note' }, note) : '',
    ),
    el('pre', { class: 'replay-terminal-body', tabindex: '0' }, el('code', {}, el('span', { class: 'replay-terminal-cmd', 'data-role': 'terminal-command' }, `$ ${t.command}`), '\n', el('span', { 'data-role': 'terminal-output' }, t.output))),
  );
}
