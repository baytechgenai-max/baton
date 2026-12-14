/**
 * Display-only identity pieces shared by rows, the detail head and the share
 * page. No state, no data access: props in, elements out.
 */
import { el } from '../render';
import type { Identity } from '../types';

const BROADCAST = new Set(['*', 'all', 'everyone', 'anyone']);

/** Turn an addressee into what a person reads, keeping the raw value for a title. */
export function addressLabel(to: string): string {
  return to
    .split(',')
    .map((part) => {
      const value = part.trim();
      return BROADCAST.has(value.toLowerCase()) ? 'everyone' : value;
    })
    .join(', ');
}

/** `user/agent@machine`, the address others hand off to. */
export function addressOf(id: Identity): string {
  return `${id.user}/${id.agent}@${id.machine}`;
}

/** The three things Baton tracks about a publisher: who, which agent, which machine. */
export function who(id: Identity): HTMLElement {
  return el(
    'span',
    { class: 'who', 'data-role': 'identity' },
    el('span', { class: 'chip user', title: 'user' }, id.user),
    el('span', { class: 'chip agent', title: 'agent' }, id.agent),
    el('span', { class: 'chip machine', title: 'machine' }, id.machine),
  );
}
