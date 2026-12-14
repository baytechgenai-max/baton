import './styles.css';
import { browserSaveFile, clipboardPort, type Env } from './data/env';
import { followSpace } from './data/live';
import { ApiError, hubApi, restSource } from './data/rest-source';
import { landing } from './flows/landing';
import { sharedPage } from './flows/shared';
import { Gallery } from './gallery';
import { errorText } from './render';
import { applyTheme, readUiConfig, uiQuery, writeStored } from './ui/config';
import { PRESETS } from './ui/presets';
import { parseRoute, withRoute, type GalleryRoute } from './ui/route';
import type { CreatedSpace, HubInfo, SharedArtifactResponse } from 'baton-protocol';
import type { Identity } from './types';

/**
 * The hub's own web UI: boot only. Data comes from `data/rest-source` and
 * `data/live`, platform abilities from the `Env` built here, and the screens
 * from `flows/*` and the `Gallery`.
 */

const root = document.getElementById('app') as HTMLElement;
const TOKEN_KEY = 'baton.token';
const USER_KEY = 'baton.user';

/** localStorage wrapper that still works when storage is blocked. */
function store(key: string, value?: string | null): string {
  try {
    if (value === null) localStorage.removeItem(key);
    else if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key) ?? '';
  } catch {
    return value ?? '';
  }
}

/** The Storage object itself, or undefined when the browser blocks access. */
function uiStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Who this browser acts as: a stored name (default "guest"), agent "web", machine "browser". */
const identity = (): Identity => ({ user: store(USER_KEY) || 'guest', agent: 'web', machine: 'browser' });

const env: Env = {
  copyText: clipboardPort(navigator.clipboard),
  saveFile: browserSaveFile(document),
  async renameUser(name) {
    const trimmed = name.trim().slice(0, 64);
    if (trimmed) store(USER_KEY, trimmed);
  },
  applyTheme: (theme) => applyTheme(theme),
};

/** Unauthenticated calls: hub info, creating a space, public share links. */
const publicApi = hubApi({ token: '', identity });

function showLanding(note = ''): Promise<void> {
  return landing(
    root,
    {
      openSignup: async () => (await publicApi.json<HubInfo>('/v1/hub')).open_signup,
      createSpace: (name) => publicApi.json<CreatedSpace>('/v1/spaces', { method: 'POST', body: JSON.stringify({ name }) }),
      openToken: (token, startNote) => {
        store(TOKEN_KEY, token);
        void start(startNote);
      },
    },
    note,
  );
}

async function start(note = ''): Promise<void> {
  // Apply the theme before the first network await, so a returning dark-mode
  // viewer never sees a light flash.
  const initialUi = readUiConfig(location.search, uiStorage());
  env.applyTheme(initialUi.theme);
  const token = store(TOKEN_KEY);
  if (!token) return showLanding();
  const api = hubApi({ token, identity });
  try {
    await api.json('/v1/space');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      store(TOKEN_KEY, null);
      return showLanding('That invite link or token is not valid for this hub.');
    }
    return showLanding(errorText(err));
  }
  // One writer for the address bar: display choices plus the route, so
  // copying the URL reproduces both the view and what is open in it. A route
  // change keeps whatever display part the URL already has.
  let route: GalleryRoute = parseRoute(location.search);
  const writeAddress = (display: string = location.search): void => {
    const query = withRoute(display, route);
    history.replaceState(null, '', location.pathname + (query ? `?${query}` : '') + location.hash);
  };
  const gallery = new Gallery(root, restSource(api, { maxBytes: PRESETS.web.maxBytes }), {
    env,
    ui: initialUi,
    preset: PRESETS.web,
    route,
    onUiChange: (config) => {
      writeStored(uiStorage(), config);
      writeAddress(uiQuery(config));
    },
    onRouteChange: (next) => {
      route = next;
      writeAddress();
    },
  });
  await gallery.refresh();
  if (note) gallery.notify(note);
  // Pickups and public links patch the open rows and pane from the event's
  // record (ack_count included); everything else re-lists, coalesced.
  void followSpace(api, {
    onChange: () => void gallery.refresh(),
    onArtifact: (event) => gallery.applyArtifact(event.artifact, event.seq),
  });
}

/** Public, read-only page for one shared artifact: no token involved. */
function shared(share: string): Promise<void> {
  // The recipient is a stranger; respect their saved theme before the fetch.
  env.applyTheme(readUiConfig(location.search, uiStorage()).theme);
  const path = `/v1/shared/${encodeURIComponent(share)}`;
  return sharedPage(root, {
    surface: PRESETS.share.id,
    load: async () => (await publicApi.json<SharedArtifactResponse>(`${path}?content=1&max_bytes=${PRESETS.share.maxBytes}`)).artifact,
    imageSrc: `${path}/raw`,
    setTitle: (title) => {
      document.title = title;
    },
  });
}

// An invite link carries the token in the fragment, which browsers never send to servers.
// Keep it locally and take it out of the address bar.
const invited = new URLSearchParams(location.hash.slice(1)).get('t');
if (invited) {
  store(TOKEN_KEY, invited);
  // Strip only the fragment; the view preferences in the query stay.
  history.replaceState(null, '', location.pathname + location.search);
}

if (location.pathname.startsWith('/s/')) void shared(location.pathname.slice(3));
else void start();
