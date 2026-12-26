import type {
  Ack,
  ActivityResponse,
  ArtifactDetail,
  ArtifactFull,
  ArtifactFullResponse,
  ArtifactResponse,
  ArtifactSummary,
  CreatedSpace,
  DeleteResponse,
  ErrorResponse,
  HistoryResponse,
  HubInfo,
  Identity,
  InboxResponse,
  Kind,
  ListQuery,
  ListResponse,
  Member,
  PublishRequest,
  PublishResponse,
  Role,
  ShareResponse,
  SpaceInfo,
  SpaceOverview,
} from 'baton-protocol';
import type { HubConfig } from './config.js';
import { formatFingerprint, isUntrustedCertError, parsePin, pinMismatch, pinnedFetch } from './tls.js';

// The hub's wire types, from baton-protocol (types only). Re-exported so existing imports keep working.
export type {
  Ack,
  ArtifactDetail,
  ArtifactFull,
  ArtifactSummary,
  CreatedSpace,
  Identity,
  Kind,
  ListQuery,
  Member,
  Role,
  SpaceInfo,
  SpaceOverview,
};

/**
 * Any artifact as the hub returns it: listings carry `ack_count` only, the single
 * artifact endpoints also carry the acknowledgements and preview. Both protocol
 * shapes (`ArtifactSummary`, `ArtifactFull`) are assignable to this.
 */
export type ArtifactMeta = ArtifactSummary & { acks?: Ack[]; preview?: string };

/** Body of a publish. Alias of the protocol's `PublishRequest`. */
export type PublishInput = PublishRequest;

export class HubError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

export interface ReadOptions {
  content?: boolean;
  binary?: boolean;
  max_bytes?: number;
}

interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  auth?: boolean;
  timeoutMs?: number;
}

/** Thin, dependency-free client for the Baton hub REST API. */
/** Said when a command needs a space and none is configured. */
export const NO_TOKEN =
  'No space token configured. On this machine only: start `baton up --local` in another terminal (it makes a space and saves it). ' +
  'To use someone else\'s hub: `baton join <invite-url>`. Or set BATON_TOKEN.';

/** True when a URL points at this machine only (127.0.0.0/8, ::1, localhost). */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}

export class HubClient {
  private info?: Promise<HubInfo>;
  private readonly fetchImpl: typeof fetch;

  /** `fetchImpl` defaults to fetch, or to a fetch pinned to `cfg.pin` when the config has one. */
  constructor(
    readonly cfg: HubConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? hubFetch(cfg);
  }

  get identity(): Identity {
    return { user: this.cfg.user, agent: this.cfg.agent, machine: this.cfg.machine };
  }

  /** Create a space on a hub. No space token needed; an admin token only if the hub is locked. */
  static async createSpace(hub: string, name: string, adminToken?: string, fetchImpl?: typeof fetch, pin?: string): Promise<CreatedSpace> {
    const cfg: HubConfig = { hub: hub.replace(/[/]+$/, ''), token: adminToken ?? '', user: '', agent: '', machine: '', ...(pin ? { pin } : {}) };
    const client = new HubClient(cfg, fetchImpl);
    return client.request<CreatedSpace>('POST', '/v1/spaces', { json: { name }, auth: Boolean(adminToken) });
  }

  /** The hub's name, version and limits (no token needed). Fetched once per client; a failure is not cached. */
  hubInfo(): Promise<HubInfo> {
    this.info ??= this.request<HubInfo>('GET', '/v1/hub', { auth: false }).catch((err: unknown) => {
      this.info = undefined;
      throw err;
    });
    return this.info;
  }

  space(): Promise<SpaceOverview> {
    return this.request('GET', '/v1/space');
  }

  publish(input: PublishInput): Promise<PublishResponse> {
    return this.request('POST', '/v1/artifacts', { json: input });
  }

  list(query: ListQuery = {}): Promise<ListResponse> {
    const { all_versions, ...rest } = query;
    return this.request('GET', '/v1/artifacts', { query: { ...rest, all_versions: all_versions ? 1 : undefined } });
  }

  async get(id: string, opts: ReadOptions = {}): Promise<ArtifactDetail> {
    const res = await this.request<ArtifactResponse>('GET', `/v1/artifacts/${encodeURIComponent(id)}`, { query: readQuery(opts) });
    return res.artifact;
  }

  async resolve(name: string, version?: number, opts: ReadOptions = {}): Promise<ArtifactDetail> {
    const res = await this.request<ArtifactResponse>('GET', '/v1/resolve', { query: { name, version, ...readQuery(opts) } });
    return res.artifact;
  }

  /** Fetch by artifact id (`art_...`) or by name (latest version unless one is given). */
  async fetchRef(ref: string, version?: number, opts: ReadOptions = {}): Promise<ArtifactDetail> {
    if (version === undefined && /^art_[a-z0-9]{12}$/.test(ref)) {
      try {
        return await this.get(ref, opts);
      } catch (err) {
        // Names may be spelled like ids; fall through to a name lookup rather than 404.
        if (!(err instanceof HubError) || err.status !== 404) throw err;
      }
    }
    return this.resolve(ref, version, opts);
  }

  async history(name: string): Promise<ArtifactSummary[]> {
    const res = await this.request<HistoryResponse>('GET', '/v1/history', { query: { name } });
    return res.versions;
  }

  /** The space's stored event log as a chronological activity list, oldest first. */
  activity(): Promise<ActivityResponse> {
    return this.request<ActivityResponse>('GET', '/v1/activity');
  }

  /** Open handoffs addressed to this identity. `waitSeconds` long-polls (max 30). */
  inbox(waitSeconds = 0, limit?: number): Promise<InboxResponse> {
    return this.request('GET', '/v1/inbox', {
      query: { wait: waitSeconds > 0 ? waitSeconds : undefined, limit },
      timeoutMs: (waitSeconds + 15) * 1000,
    });
  }

  async ack(id: string, note?: string): Promise<ArtifactFull> {
    const res = await this.request<ArtifactFullResponse>('POST', `/v1/artifacts/${encodeURIComponent(id)}/ack`, { json: { note } });
    return res.artifact;
  }

  remove(id: string): Promise<DeleteResponse> {
    return this.request('DELETE', `/v1/artifacts/${encodeURIComponent(id)}`);
  }

  share(id: string): Promise<ShareResponse> {
    return this.request('POST', `/v1/artifacts/${encodeURIComponent(id)}/share`, { json: {} });
  }

  async unshare(id: string): Promise<ArtifactFull> {
    const res = await this.request<ArtifactFullResponse>('DELETE', `/v1/artifacts/${encodeURIComponent(id)}/share`);
    return res.artifact;
  }

  /** Raw bytes of an artifact. */
  async raw(id: string): Promise<Buffer> {
    const res = await this.send('GET', `/v1/artifacts/${encodeURIComponent(id)}/raw`, {});
    if (!res.ok) throw await toError(res);
    return Buffer.from(await res.arrayBuffer());
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.send(method, path, opts);
    if (!res.ok) throw await toError(res);
    try {
      return (await res.json()) as T;
    } catch {
      const type = res.headers.get('content-type') ?? 'no content type';
      throw new HubError(0, 'bad_response', `The service at ${this.cfg.hub} answered, but it is not a Baton hub (HTTP ${res.status}, ${type}). Check BATON_HUB.`);
    }
  }

  private async send(method: string, path: string, opts: RequestOptions): Promise<Response> {
    let url: URL;
    try {
      url = new URL(this.cfg.hub + path);
    } catch {
      throw new HubError(0, 'bad_hub', `This is not a hub address: "${this.cfg.hub}". Use a URL like http://127.0.0.1:8787, or run \`baton up --local\` for a hub on this machine.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new HubError(0, 'bad_hub', `A hub address must be an http:// or https:// URL (got "${this.cfg.hub}").`);
    }
    if (this.cfg.pin && url.protocol !== 'https:') {
      throw new HubError(
        0,
        'pin_needs_https',
        `This space is pinned to a certificate, but the hub address ${this.cfg.hub} is plain HTTP, so the token would travel unencrypted. Not connecting. Use the https:// line that \`baton up --tls\` printed.`,
      );
    }
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.auth !== false) {
      if (!this.cfg.token) {
        throw new HubError(401, 'no_token', NO_TOKEN);
      }
      headers.authorization = `Bearer ${this.cfg.token}`;
    }
    // Header values must be ASCII; the hub decodes these.
    if (this.cfg.user) headers['x-baton-user'] = encodeURIComponent(this.cfg.user);
    if (this.cfg.agent) headers['x-baton-agent'] = encodeURIComponent(this.cfg.agent);
    if (this.cfg.machine) headers['x-baton-machine'] = encodeURIComponent(this.cfg.machine);
    if (opts.json !== undefined) headers['content-type'] = 'application/json';
    try {
      return await this.fetchImpl(url, {
        method,
        headers,
        body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30000),
      });
    } catch (err) {
      const mismatch = pinMismatch(err);
      if (mismatch) {
        throw new HubError(
          0,
          'pin_mismatch',
          `The hub at ${this.cfg.hub} presented a certificate with SHA-256 fingerprint ${mismatch.actual ? formatFingerprint(mismatch.actual) : '(none)'}, ` +
            `but this space is pinned to ${formatFingerprint(mismatch.expected)}. Not connecting, and the token was not sent: someone may be ` +
            'intercepting the connection, or the hub made a new certificate. If its owner confirms a new one, join again with the line `baton up --tls` prints now.',
        );
      }
      if (isUntrustedCertError(err)) {
        throw new HubError(
          0,
          'untrusted_certificate',
          `The hub at ${this.cfg.hub} uses a certificate this machine does not trust (a hub started with \`baton up --tls\` makes its own). ` +
            'Join with the whole line it printed, including --pin sha256:..., so the client checks that exact certificate.',
        );
      }
      const reason = err instanceof Error ? err.message : String(err);
      throw new HubError(
        0,
        'unreachable',
        `Cannot reach the Baton hub at ${this.cfg.hub} (${reason}). Is it running?` +
          (isLoopbackUrl(this.cfg.hub) ? ' To run one for this machine, start `baton up --local` in another terminal and leave it running.' : ''),
      );
    }
  }
}

/**
 * The fetch a client of this hub should use: pinned to the configured certificate
 * fingerprint, or the global fetch when there is no pin.
 */
export function hubFetch(cfg: Pick<HubConfig, 'pin'>): typeof fetch {
  if (!cfg.pin) return fetch;
  if (!parsePin(cfg.pin)) throw new HubError(0, 'bad_pin', `The configured certificate pin is not a SHA-256 fingerprint: ${cfg.pin}`);
  return pinnedFetch(cfg.pin);
}

function readQuery(opts: ReadOptions): Record<string, string | number | undefined> {
  return {
    content: opts.content ? 1 : undefined,
    binary: opts.binary ? 1 : undefined,
    max_bytes: opts.max_bytes,
  };
}

async function toError(res: Response): Promise<HubError> {
  let code = 'http_error';
  let message = `Hub responded with HTTP ${res.status}.`;
  try {
    const body = (await res.json()) as Partial<ErrorResponse>;
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
  } catch {
    // Non-JSON error body: keep the generic message.
  }
  return new HubError(res.status, code, message);
}
