/**
 * The landing card: paste an invite link or token, or create a space when the
 * hub allows it. Pure composition: the hub calls and token storage are passed
 * in by the entry, so this flow never touches `fetch` or `localStorage`.
 *
 * DOM contract: [data-role="landing"][data-surface="web"] > .card
 */
import { el, errorText } from '../render';

export interface LandingDeps {
  /** Whether the hub lets anyone create a space (`GET /v1/hub`). Failures hide the form. */
  openSignup(): Promise<boolean>;
  /** Create a space; resolves to its write token and invite link. */
  createSpace(name: string): Promise<{ token: string; invite_url: string }>;
  /** Open the space for this token (the entry stores it and starts the gallery). */
  openToken(token: string, note?: string): void;
}

/** What a pasted value means: a full invite link (`…#t=<token>`) or a bare token. */
export function tokenFromInput(raw: string): string {
  const value = raw.trim();
  const at = value.indexOf('#t=');
  return at >= 0 ? value.slice(at + 3) : value;
}

export async function landing(root: HTMLElement, deps: LandingDeps, note = ''): Promise<void> {
  const input = el('input', { type: 'text', placeholder: 'Paste an invite link or space token', 'aria-label': 'Invite link or space token' });
  const go = el('button', { type: 'button', class: 'btn primary' }, 'Open space');
  const msg = el('div', { class: note ? 'status err' : 'status', role: 'status' }, note);
  const open = (): void => {
    const token = tokenFromInput(input.value);
    if (token) deps.openToken(token);
  };
  go.addEventListener('click', open);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') open();
  });
  const card = el(
    'div',
    { class: 'card' },
    el('h1', {}, 'Baton'),
    el('p', {}, 'Pass artifacts between users, agents and machines. Open a space with an invite link, or create a new one.'),
    el('div', { class: 'rowform' }, input, go),
  );
  let signup = false;
  try {
    signup = await deps.openSignup();
  } catch {
    // Hub info is only needed to offer space creation.
  }
  if (signup) {
    const name = el('input', { type: 'text', placeholder: 'New space name', 'aria-label': 'New space name' });
    const make = el('button', { type: 'button', class: 'btn' }, 'Create a space');
    make.addEventListener('click', () => {
      deps
        .createSpace(name.value)
        .then((made) => deps.openToken(made.token, `Space created. Invite link (grants write access, share it privately): ${made.invite_url}`))
        .catch((err: unknown) => {
          msg.textContent = errorText(err);
          msg.className = 'status err';
        });
    });
    card.append(el('div', { class: 'rowform' }, name, make));
  }
  card.append(msg);
  root.replaceChildren(el('div', { class: 'landing', role: 'main', 'data-surface': 'web', 'data-role': 'landing' }, card));
}
