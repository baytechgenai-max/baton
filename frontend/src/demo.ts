import './styles.css';
import './styles/demo.css';
import { browserSaveFile, clipboardPort, type Env } from './data/env';
import { parseReplay, shiftTimes, staticSource, type Replay } from './data/static-source';
import { Gallery } from './gallery';
import { errorText } from './render';
import { applyTheme, readUiConfig } from './ui/config';
import { PRESETS } from './ui/presets';
import { replayBar } from './ui/replay-bar';
import { replayStore, replayTerminal } from './ui/replay-terminal';

/**
 * The static, read-only demo: the real gallery reading a recorded replay
 * (`replay.json`, made by `infra/export-demo.mjs` with the real CLI and a real
 * hub). Steps recorded from the CLI also show their command and output in a
 * terminal panel above the gallery. The first story runs with no hub, so its
 * steps show what the repository keeps (`baton resume --list`) where the
 * gallery would be. There is no hub behind this page and no token in it;
 * nothing here writes anywhere.
 *
 * Query: `?step=<1..n>` opens a step, `?play=0` starts paused, `?theme=dark`.
 */

const root = document.getElementById('app') as HTMLElement;
const barSlot = document.getElementById('replay') as HTMLElement;
const terminalSlot = document.getElementById('terminal') as HTMLElement;
const STEP_MS = 4000;
/** A terminal step has more to read (a brief), so autoplay stays on it longer. */
const TERMINAL_STEP_MS = 8000;

function uiStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const env: Env = {
  copyText: clipboardPort(navigator.clipboard),
  saveFile: browserSaveFile(document),
  applyTheme: (theme) => applyTheme(theme),
};

async function boot(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const ui = readUiConfig(location.search, uiStorage());
  env.applyTheme(ui.theme);

  let replay: Replay;
  try {
    const res = await fetch('./replay.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`The demo recording could not be loaded (HTTP ${res.status}).`);
    replay = parseReplay(await res.json());
  } catch (err) {
    root.textContent = errorText(err);
    return;
  }
  // Move the story so its last moment is a minute ago: times read "2m ago", not "3 days ago".
  replay = shiftTimes(replay, Date.now() - 60_000 - Date.parse(replay.story_end));

  const last = replay.steps.length - 1;
  const wanted = Number(params.get('step'));
  let step = Number.isInteger(wanted) && wanted >= 1 ? Math.min(wanted, last + 1) - 1 : 0;
  // Autoplay changes the whole page every few seconds: with reduced motion asked for, the replay
  // waits for Play (or ?play=1).
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let playing = (calm ? params.get('play') === '1' : params.get('play') !== '0') && step < last;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const source = staticSource(replay, () => step);

  // The no-hub steps come first (the handoff on one machine); then a teammate's machine through a
  // hub, and the shared space under it.
  const noHub = replay.steps.findIndex((s) => !s.store);
  const intro =
    noHub > 0
      ? `Steps 1–${noHub}: a Claude Code session handed to Codex on one machine, no hub. Steps ${noHub + 1}–${replay.steps.length}: to a teammate's machine through a hub, and the shared space under it. Pick one, or use Back, Play and Next.`
      : `The story in ${replay.steps.length} steps: pick one, or use Back, Play and Next.`;
  const bar = replayBar({
    titles: replay.steps.map((s) => s.title),
    intro,
    onStep: (i) => {
      playing = false;
      go(i);
    },
    onPlay: () => {
      playing = true;
      go(step >= last ? 0 : step);
    },
    onPause: () => {
      playing = false;
      clearTimeout(timer);
      bar.show(step, replay.steps[step]!.caption, false);
    },
  });
  barSlot.replaceChildren(bar.element);

  function go(i: number): void {
    clearTimeout(timer);
    step = Math.min(Math.max(i, 0), last);
    if (step >= last) playing = false;
    const s = replay.steps[step]!;
    bar.show(step, s.caption, playing);
    document.body.setAttribute('data-step', String(step + 1));
    document.body.toggleAttribute('data-terminal', Boolean(s.terminal));
    document.body.toggleAttribute('data-no-hub', Boolean(s.store));
    terminalSlot.replaceChildren(...(s.terminal ? [replayTerminal(s.terminal)] : []));
    if (s.store) {
      // No hub, so no gallery: what the repository keeps instead.
      root.replaceChildren(replayStore(s.store));
    } else {
      // A fresh gallery per step opens the step's route (selection, compare, tab)
      // exactly as a deep link would; the source answers for this step.
      const gallery = new Gallery(root, source, { env, ui, preset: PRESETS.web, route: s.route });
      void gallery.refresh();
    }
    if (playing) timer = setTimeout(() => go(step + 1), s.terminal ? TERMINAL_STEP_MS : STEP_MS);
  }

  go(step);
}

void boot();
