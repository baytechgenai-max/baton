/**
 * Surface presets: the one place where "hub web page" and "in-chat MCP App"
 * differ as data instead of as branches. Entries pick a preset; the gallery
 * and its components read values from it and never ask which surface they
 * are on.
 */

export type SurfaceId = 'web' | 'chat' | 'share';

export interface SurfacePreset {
  /** Written to `data-surface` on the gallery shell (a CSS and test hook). */
  id: SurfaceId;
  /** Who owns the palette when the viewer's theme is "system". */
  systemTheme: 'page' | 'host';
  /** Largest body the surface asks for when opening an artifact. */
  maxBytes: number;
  /** The address bar can carry the selection (deep links); a chat frame has none. */
  addressable: boolean;
  /** Chat only: how long to wait for the host's handshake before showing a fallback. */
  connectTimeoutMs?: number;
  /** Chat only: load directly if the host has not pushed a tool result by then. */
  initialLoadFallbackMs?: number;
  /** Chat only: offer Retry if still no data by then. */
  waitingNoticeMs?: number;
  /**
   * Chat only: there is no live stream, so the status line says when the data
   * was last loaded ("Updated 2m ago") and offers Refresh (P0-7). The web UI
   * follows the hub live and does not claim a load time.
   */
  lastUpdated?: boolean;
  /** What the empty "All" list suggests doing. */
  emptyHint: string;
}

const EMPTY_HINT = 'Nothing here yet. Ask an agent to publish something with baton_publish, or run: baton push <file>';

export const PRESETS: Readonly<Record<SurfaceId, SurfacePreset>> = {
  web: {
    id: 'web',
    systemTheme: 'page',
    maxBytes: 400_000,
    addressable: true,
    emptyHint: EMPTY_HINT,
  },
  chat: {
    id: 'chat',
    systemTheme: 'host',
    maxBytes: 200_000,
    addressable: false,
    connectTimeoutMs: 3000,
    initialLoadFallbackMs: 1200,
    waitingNoticeMs: 4000,
    lastUpdated: true,
    emptyHint: EMPTY_HINT,
  },
  share: {
    id: 'share',
    systemTheme: 'page',
    maxBytes: 400_000,
    addressable: false,
    emptyHint: '',
  },
};
