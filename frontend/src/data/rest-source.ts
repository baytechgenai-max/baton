/**
 * The hub web UI's data adapter: the hub REST API behind the `Source` port.
 *
 * Everything here is platform I/O through an injected `fetch`, so tests run it
 * against a fake hub. The viewer's identity is read on every request through
 * a callback, so a rename (an `Env` preference) applies to the next call.
 */
import type {
  ArtifactFullResponse,
  ArtifactResponse,
  HistoryResponse,
  InboxResponse,
  ListResponse,
  ShareResponse,
  SpaceOverview,
} from 'baton-protocol';
import type { Artifact, Body, Identity, Source } from '../types';

/** A non-2xx hub response, with the hub's own message when it sent one. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface HubApiOptions {
  /** Space token; empty for the public routes (hub info, create space, shared links). */
  token: string;
  /** Who this viewer acts as; read per request. */
  identity?: () => Identity;
  fetch?: typeof fetch;
  /** Origin prefix for the routes; the web UI is same-origin, so empty. */
  base?: string;
}

export interface HubApi {
  send(path: string, init?: RequestInit): Promise<Response>;
  json<T>(path: string, init?: RequestInit): Promise<T>;
}

export function hubApi(options: HubApiOptions): HubApi {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const base = options.base ?? '';
  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers: Record<string, string> = {};
    const who = options.identity?.();
    if (who) {
      headers['x-baton-user'] = encodeURIComponent(who.user);
      headers['x-baton-agent'] = who.agent;
      headers['x-baton-machine'] = who.machine;
    }
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (init.body) headers['content-type'] = 'application/json';
    const res = await doFetch(base + path, { ...init, headers });
    if (res.ok) return res;
    let message = `The hub responded with HTTP ${res.status}.`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      // Non-JSON error body: keep the generic message.
    }
    throw new ApiError(res.status, message);
  };
  return {
    send,
    async json<T>(path: string, init: RequestInit = {}): Promise<T> {
      return (await (await send(path, init)).json()) as T;
    },
  };
}

export interface RestSourceOptions {
  /** Largest body to inline when opening an artifact (the surface preset's `maxBytes`). */
  maxBytes: number;
  /** Page size for the main list; a full page is reported as capped. */
  listLimit?: number;
  /** Turns raw bytes into something an `<img>` can show (default: an object URL). */
  objectUrl?: (blob: Blob) => string;
}

export function restSource(api: HubApi, options: RestSourceOptions): Source {
  const enc = encodeURIComponent;
  const { maxBytes } = options;
  const listLimit = options.listLimit ?? 200;
  const objectUrl = options.objectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));
  const raw = async (a: Artifact): Promise<Blob> => (await api.send(`/v1/artifacts/${enc(a.id)}/raw`)).blob();
  return {
    async load(q, by = '') {
      const [space, list, inbox] = await Promise.all([
        api.json<SpaceOverview>('/v1/space'),
        api.json<ListResponse>(`/v1/artifacts?limit=${listLimit}&q=${enc(q)}${by ? `&author=${enc(by)}` : ''}`),
        api.json<InboxResponse>('/v1/inbox'),
      ]);
      return {
        space,
        artifacts: list.artifacts,
        inbox: inbox.artifacts,
        seq: list.seq,
        inboxTotal: inbox.total,
        listLimit,
      };
    },
    async read(a): Promise<Body> {
      return (await api.json<ArtifactResponse>(`/v1/artifacts/${enc(a.id)}?content=1&max_bytes=${maxBytes}`)).artifact;
    },
    async get(id) {
      return (await api.json<ArtifactResponse>(`/v1/artifacts/${enc(id)}?content=1&max_bytes=${maxBytes}`)).artifact;
    },
    async history(name) {
      return (await api.json<HistoryResponse>(`/v1/history?name=${enc(name)}`)).versions;
    },
    async ack(a) {
      return (await api.json<ArtifactFullResponse>(`/v1/artifacts/${enc(a.id)}/ack`, { method: 'POST', body: '{}' })).artifact;
    },
    async share(a) {
      return (await api.json<ShareResponse>(`/v1/artifacts/${enc(a.id)}/share`, { method: 'POST', body: '{}' })).url;
    },
    async imageUrl(a) {
      return objectUrl(await raw(a));
    },
    raw,
  };
}
