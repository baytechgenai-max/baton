/**
 * Live updates for the web UI: follow the hub's SSE stream and call back when
 * the space changes. Bursts are coalesced (a leading call, then at most one
 * per window), and the stream reconnects until the token is rejected.
 *
 * The frame parser is pure and accepts LF, CRLF and CR line endings, so a
 * proxy that rewrites line endings cannot silence live updates.
 */
import type { ArtifactEvent } from 'baton-protocol';
import { ApiError, type HubApi } from './rest-source';

export interface SseFrame {
  event: string;
  data: string;
}

/**
 * Split a buffer into complete SSE frames. Returns the frames and the
 * unfinished tail to keep for the next chunk.
 */
export function parseSse(buffer: string): { frames: SseFrame[]; rest: string } {
  // A trailing CR may be the first half of a CRLF; decide when the next chunk arrives.
  const held = buffer.endsWith('\r') ? '\r' : '';
  const text = (held ? buffer.slice(0, -1) : buffer).replace(/\r\n?/g, '\n');
  const frames: SseFrame[] = [];
  let start = 0;
  let cut = text.indexOf('\n\n');
  while (cut >= 0) {
    const block = text.slice(start, cut);
    start = cut + 2;
    cut = text.indexOf('\n\n', start);
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value.trim() || 'message';
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0 || event !== 'message') frames.push({ event, data: data.join('\n') });
  }
  return { frames, rest: text.slice(start) + held };
}

/** Events that say nothing changed. */
const QUIET = new Set(['ping', 'hello']);

/**
 * Events that change one artifact in place (its pickups or its public link),
 * never which artifacts a list holds. Their payload carries the whole record,
 * `ack_count` included, so a client can patch instead of re-listing.
 */
const IN_PLACE = new Set(['acked', 'shared', 'unshared']);

/** The artifact event in a frame, if it is one that can be applied in place. */
export function inPlaceEvent(frame: SseFrame): ArtifactEvent | null {
  if (!IN_PLACE.has(frame.event)) return null;
  try {
    const parsed = JSON.parse(frame.data) as Partial<ArtifactEvent>;
    const a = parsed.artifact;
    if (!a || typeof a.id !== 'string' || typeof a.ack_count !== 'number') return null;
    return parsed as ArtifactEvent;
  } catch {
    return null;
  }
}

/** A leading call, then at most one trailing call per `windowMs`. */
export function coalesce(fn: () => void, windowMs: number, timers: Pick<typeof globalThis, 'setTimeout'> = globalThis): () => void {
  let waiting = false;
  let trailing = false;
  const schedule = (): void => {
    if (waiting) {
      trailing = true;
      return;
    }
    fn();
    waiting = true;
    timers.setTimeout(() => {
      waiting = false;
      if (trailing) {
        trailing = false;
        schedule();
      }
    }, windowMs);
  };
  return schedule;
}

export interface LiveOptions {
  /** Pause between reconnects. */
  retryMs?: number;
  /** Coalescing window for refreshes. */
  windowMs?: number;
  /** Stop following (tests); the loop also ends on 401/403. */
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

export interface LiveHandlers {
  /** The space changed in a way that needs a fresh listing (coalesced). */
  onChange(): void;
  /**
   * One artifact changed in place (a pickup, a public link). Return true when
   * the patch is complete; false asks for a fresh listing as well (for
   * example, a pickup that may close one of the viewer's handoffs).
   */
  onArtifact?(event: ArtifactEvent): boolean;
}

/**
 * Follow `/v1/events`. In-place events go to `onArtifact`; anything else (and
 * any in-place event it cannot finish) triggers a coalesced `onChange`.
 * Resolves only when it stops.
 */
export async function followSpace(api: HubApi, handlers: LiveHandlers | (() => void), options: LiveOptions = {}): Promise<void> {
  const { onChange, onArtifact } = typeof handlers === 'function' ? { onChange: handlers, onArtifact: undefined } : handlers;
  const changed = coalesce(onChange, options.windowMs ?? 250);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  while (!options.signal?.aborted) {
    try {
      const res = await api.send('/v1/events', options.signal ? { signal: options.signal } : {});
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // Whole frames only, so a ping and a change arriving together still count.
        const { frames, rest } = parseSse(buffer);
        buffer = rest;
        let relist = false;
        for (const frame of frames) {
          if (QUIET.has(frame.event)) continue;
          const event = onArtifact ? inPlaceEvent(frame) : null;
          if (event && onArtifact!(event)) continue;
          relist = true;
        }
        if (relist) changed();
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return;
    }
    if (options.signal?.aborted) return;
    await sleep(options.retryMs ?? 3000);
  }
}
