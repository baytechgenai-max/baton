/**
 * baton-protocol: the Baton hub's wire types, and nothing else.
 *
 * Types only. There is no JavaScript in this package, so every consumer must
 * import it with `import type` / `export type`; a value import fails at
 * runtime on purpose. The hub (`baton-hub`) types its response builders
 * against these shapes, so a field that drifts breaks the hub's typecheck,
 * and clients (`baton-agent`, the frontend) read the same definitions.
 *
 * Field names are the JSON keys on the wire (snake_case). Adding an optional
 * field is compatible; renaming or removing one is a breaking protocol change.
 * See docs/api.md for the HTTP routes.
 */

// ------------------------------------------------------------------ basics

/** How the gallery renders an artifact. Derived by the hub from name, MIME and content. */
export type Kind =
  | 'markdown'
  | 'code'
  | 'html'
  | 'json'
  | 'image'
  | 'svg'
  | 'diff'
  | 'csv'
  | 'pdf'
  | 'text'
  | 'binary';

/** What a space token allows. */
export type Role = 'write' | 'read';

/** Who did something: a person, the agent they were driving, and where it ran. */
export interface Identity {
  user: string;
  agent: string;
  machine: string;
}

/** One pickup of an artifact, with an optional note for its author. */
export interface Ack {
  by: Identity;
  note?: string;
  /** ISO 8601 timestamp. */
  at: string;
}

export interface SpaceInfo {
  id: string;
  name: string;
  created_at: string;
}

export interface Member {
  who: Identity;
  last_seen: string;
  /** Live versions this identity has published. */
  published: number;
}

// --------------------------------------------------------------- artifacts

/**
 * The complete record of one artifact version, as the hub stores it and as
 * live events carry it. HTTP responses use {@link ArtifactSummary} or
 * {@link ArtifactFull}, which add `ack_count`.
 */
export interface ArtifactRecord {
  id: string;
  space: string;
  /** Space sequence number at publish time; newer artifacts have larger numbers. */
  seq: number;
  name: string;
  /** Starts at 1 per name and never repeats, even after deletes. */
  version: number;
  kind: Kind;
  mime: string;
  text: boolean;
  size: number;
  sha256: string;
  tags: string[];
  message?: string;
  /** Addressee(s) for a handoff: a user, an agent, a machine, combos, or `*`. Comma separated. */
  to?: string;
  /** Id of the artifact this one was derived from, if any. */
  parent?: string;
  /** First characters of a text artifact; used for search. Not in listings. */
  preview?: string;
  author: Identity;
  created_at: string;
  acks: Ack[];
  /** Public share token, when a public link exists. */
  share?: string;
  deleted?: boolean;
}

/**
 * Listing form (list, inbox, history, publish): acknowledgements are reduced
 * to a count and the preview is dropped, so listings stay small in an agent's context.
 */
export type ArtifactSummary = Omit<ArtifactRecord, 'acks' | 'preview'> & { ack_count: number };

/** Single-artifact form (get, resolve, ack, share, live events): everything plus the count. */
export type ArtifactFull = ArtifactRecord & { ack_count: number };

/** A single artifact with optional inline content (`?content=1`). */
export interface ArtifactDetail extends ArtifactFull {
  content?: string;
  /** Binary content, only with `?binary=1` and when it fits `max_bytes`. */
  content_base64?: string;
  truncated?: boolean;
}

/**
 * What a public share link reveals: one version's content and author. Never the
 * addressee, acknowledgements, ids or space, which other people wrote or own.
 */
export interface PublicArtifact {
  name: string;
  version: number;
  kind: Kind;
  mime: string;
  text: boolean;
  size: number;
  message?: string;
  tags: string[];
  author: Identity;
  created_at: string;
  content?: string;
  truncated?: boolean;
}

// ---------------------------------------------------------------- requests

/** Body of `POST /v1/artifacts`. Exactly one of `content` or `content_base64`. */
export interface PublishRequest {
  name: string;
  content?: string;
  content_base64?: string;
  mime?: string;
  tags?: string[];
  message?: string;
  /** Addressee(s); an explicit empty string clears a carried-over handoff. */
  to?: string;
  parent?: string;
}

/** Query parameters of `GET /v1/artifacts`. */
export interface ListQuery {
  q?: string;
  name?: string;
  prefix?: string;
  tag?: string;
  author?: string;
  to?: string;
  kind?: string;
  all_versions?: boolean;
  /** Only artifacts with a larger seq (newer than this one). */
  since_seq?: number;
  /** Only artifacts with a smaller seq (older than this one), to page backwards through a space. */
  before_seq?: number;
  limit?: number;
}

/** Body of `POST /v1/spaces`. */
export interface CreateSpaceRequest {
  name?: string;
}

/** Body of `POST /v1/artifacts/:id/ack`. */
export interface AckRequest {
  note?: string;
}

// --------------------------------------------------------------- responses

/** `GET /healthz` */
export interface HealthResponse {
  ok: true;
  name: string;
  version: string;
}

/** `GET /v1/hub` */
export interface HubInfo {
  name: 'baton-hub';
  version: string;
  /** False when creating spaces requires the admin token. */
  open_signup: boolean;
  limits: { max_artifact_bytes: number; max_space_bytes: number };
}

/** `POST /v1/spaces` */
export interface CreatedSpace {
  space: SpaceInfo;
  token: string;
  read_token: string;
  hub: string;
  invite_url: string;
  read_invite_url: string;
}

export interface SpaceStats {
  /** Live artifact names. */
  artifacts: number;
  /** Live versions across all names. */
  versions: number;
  bytes: number;
  users: number;
  agents: number;
  machines: number;
}

/** `GET /v1/space` */
export interface SpaceOverview {
  space: SpaceInfo;
  role: Role;
  /** The identity this request was attributed to. */
  you: Identity;
  hub: string;
  stats: SpaceStats;
  members: Member[];
}

/** `POST /v1/artifacts`: 201 when a version was created, 200 when `unchanged`. */
export interface PublishResponse {
  artifact: ArtifactSummary;
  /** True when the publish was identical to the latest version and created nothing. */
  unchanged: boolean;
}

/** `GET /v1/artifacts` */
export interface ListResponse {
  artifacts: ArtifactSummary[];
  /** The space's current sequence number. */
  seq: number;
}

/** `GET /v1/inbox` */
export interface InboxResponse {
  artifacts: ArtifactSummary[];
  /** Open handoffs in total; `artifacts` may be capped by `limit`. */
  total: number;
  you: Identity;
}

/** `GET /v1/history` */
export interface HistoryResponse {
  versions: ArtifactSummary[];
}

/** `GET /v1/artifacts/:id`, `GET /v1/resolve` */
export interface ArtifactResponse {
  artifact: ArtifactDetail;
}

/** `POST /v1/artifacts/:id/ack`, `DELETE /v1/artifacts/:id/share` */
export interface ArtifactFullResponse {
  artifact: ArtifactFull;
}

/** `DELETE /v1/artifacts/:id` */
export interface DeleteResponse {
  deleted: string;
  name: string;
  version: number;
}

/** `POST /v1/artifacts/:id/share` */
export interface ShareResponse {
  artifact: ArtifactFull;
  share: string;
  url: string;
}

/** `GET /v1/shared/:share` */
export interface SharedArtifactResponse {
  artifact: PublicArtifact;
}

/** Every non-2xx JSON response. */
export interface ErrorResponse {
  error: { code: string; message: string };
}

// ------------------------------------------------------------- live events

/** SSE event names on `GET /v1/events` that carry an {@link ArtifactEvent}. */
export type ArtifactEventType = 'published' | 'acked' | 'deleted' | 'shared' | 'unshared';

/** Data of an artifact SSE event. The SSE `id` is `seq`. */
export interface ArtifactEvent {
  type: ArtifactEventType;
  space: string;
  seq: number;
  artifact: ArtifactFull;
}

/** Data of the `hello` SSE event sent when a stream opens. `ping` events carry `{}`. */
export interface HelloEvent {
  seq: number;
}

// --------------------------------------------------------------- activity

/**
 * What happened in a space, read from its stored append-only log (`log.jsonl`).
 * `joined` is derived: the log has no join record, so it is the first time an
 * identity appears in the log (its first publish, acknowledgement or deletion).
 * Shares and unshares carry no actor or time in the log and are not listed.
 */
export type ActivityAction = 'joined' | 'published' | 'acked' | 'deleted';

/** One entry in a space's activity, oldest first. */
export interface ActivityEvent {
  action: ActivityAction;
  /** ISO 8601 timestamp of the activity. */
  at: string;
  /** Who did it. */
  actor: Identity;
  /** Artifact name, for `published`, `acked` and `deleted`. */
  name?: string;
  /** Artifact version, for `published`, `acked` and `deleted`. */
  version?: number;
  /** Addressee(s) a publish named, if any. */
  to?: string;
  /** Note the acknowledgement carried, if any. */
  note?: string;
}

/** `GET /v1/activity` */
export interface ActivityResponse {
  space: SpaceInfo;
  /** Oldest first. */
  events: ActivityEvent[];
  total: number;
}

// ------------------------------------------------------------- MCP tools

/**
 * `structuredContent` of the `baton_gallery` MCP tool: the first snapshot the in-chat
 * gallery draws. Both lists may be capped pages; the counts say how much there is, so a
 * surface can say "showing N of M" honestly.
 */
export interface GalleryContent {
  space: SpaceOverview;
  /** Latest version of each matching name, newest first: at most `limit` of them. */
  artifacts: ArtifactSummary[];
  /** The page size the listing asked for. `artifacts.length === limit` means there may be more. */
  limit: number;
  /** Open handoffs for the caller, newest first; a capped page when `inbox_total` is larger. */
  inbox: ArtifactSummary[];
  /** How many open handoffs the caller really has, even when `inbox` is capped. */
  inbox_total: number;
  /** Space sequence at the time of the listing. */
  seq: number;
  /** The search the gallery was opened with ('' when none). */
  query: { q: string; tag: string };
}
