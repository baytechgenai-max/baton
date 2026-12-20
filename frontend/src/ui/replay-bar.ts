/**
 * The static demo's replay bar: which step of the story is on screen, what
 * just happened, and Back / Play / Next. Props in, callbacks out; the entry
 * (`demo.ts`) owns the timer and the gallery.
 *
 * DOM contract (inside [data-role="replay"]):
 *   ol[data-role="replay-steps"] > li > button[data-step="<i>"][aria-current="step"]?;
 *   p[data-role="replay-caption"];
 *   button[data-action="replay-prev"], [data-action="replay-play"], [data-action="replay-next"].
 */
import { el } from '../render';

export interface ReplayBarProps {
  titles: readonly string[];
  /** Short line above the steps, e.g. what the page is. */
  intro: string;
  onStep(index: number): void;
  onPlay(): void;
  onPause(): void;
}

export interface ReplayBar {
  element: HTMLElement;
  /** Show step `index` with its caption; `playing` sets the Play/Pause button. */
  show(index: number, caption: string, playing: boolean): void;
}

export function replayBar(props: ReplayBarProps): ReplayBar {
  const stepButtons = props.titles.map((title, i) => {
    const button = el('button', { type: 'button', class: 'replay-step', 'data-step': String(i) }, el('span', { class: 'replay-num' }, String(i + 1)), ` ${title}`);
    button.addEventListener('click', () => props.onStep(i));
    return button;
  });
  const caption = el('p', { class: 'replay-caption', 'data-role': 'replay-caption', 'aria-live': 'polite' });
  // The arrows are decoration; the visible words are the names (WCAG 2.5.3: a voice user says what they see).
  const prev = el('button', { type: 'button', class: 'btn mini', 'data-action': 'replay-prev' }, el('span', { 'aria-hidden': 'true' }, '‹'), ' Back');
  const play = el('button', { type: 'button', class: 'btn mini primary', 'data-action': 'replay-play' }, 'Pause');
  const next = el('button', { type: 'button', class: 'btn mini', 'data-action': 'replay-next' }, 'Next ', el('span', { 'aria-hidden': 'true' }, '›'));
  let current = 0;
  let playing = false;
  prev.addEventListener('click', () => props.onStep(current - 1));
  next.addEventListener('click', () => props.onStep(current + 1));
  play.addEventListener('click', () => (playing ? props.onPause() : props.onPlay()));

  const list = el('ol', { class: 'replay-steps', 'data-role': 'replay-steps' }, ...stepButtons.map((b) => el('li', {}, b)));
  const element = el(
    'section',
    { class: 'replay', 'data-role': 'replay', 'aria-label': 'Demo replay' },
    el('div', { class: 'replay-top' }, el('p', { class: 'replay-intro' }, props.intro), el('div', { class: 'replay-controls' }, prev, play, next)),
    list,
    caption,
  );
  /** On a phone the steps are one row that scrolls sideways: keep the current one in view (the row only, never the page). */
  const reveal = (button: HTMLElement): void => {
    if (list.scrollWidth <= list.clientWidth) return;
    const b = button.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (b.left < l.left || b.right > l.right) list.scrollLeft += b.left - l.left - 16;
  };

  return {
    element,
    show(index, text, isPlaying) {
      current = index;
      playing = isPlaying;
      stepButtons.forEach((b, i) => {
        if (i === index) b.setAttribute('aria-current', 'step');
        else b.removeAttribute('aria-current');
        b.classList.toggle('done', i < index);
      });
      const currentButton = stepButtons[index];
      if (currentButton) reveal(currentButton);
      caption.textContent = text;
      prev.disabled = index <= 0;
      next.disabled = index >= stepButtons.length - 1;
      const atEnd = index >= stepButtons.length - 1;
      play.textContent = isPlaying ? 'Pause' : atEnd ? 'Replay' : 'Play';
    },
  };
}
