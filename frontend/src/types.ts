/**
 * The gallery's types. Wire shapes come from `baton-protocol` (types only, so
 * these imports add nothing to the bundle); what is declared here is the
 * gallery's own view of them and the data port it reads through.
 */
import type { Ack, ArtifactRecord, ArtifactSummary, Identity, Kind, Member, Role, SpaceOverview } from 'baton-protocol';

export type { Ack, Identity, Kind, Member, Role, SpaceOverview };

/**
 * An artifact as the gallery holds it: the listing form, plus the pickup
 * records when it was re-read on its own. Both wire forms fit:
 * `ArtifactSummary` (lists, inbox, history) and `ArtifactFull` (single reads,
 * live events).
 */
export type Artifact = ArtifactSummary & Partial<Pick<ArtifactRecord, 'acks'>>;

/** Everything the gallery needs to draw itself. */
export interface Snapshot {
  space: SpaceOverview;
  artifacts: Artifact[];
  inbox: Artifact[];
  /** Space sequence at the time of the list; useful for honest live status. */
  seq?: number;
  /** Real inbox size, even when the page is capped. */
  inboxTotal?: number;
  /** The page size this surface asked for; a full page means it was capped. */
  listLimit?: number;
}

/** Inline content of one artifact version. */
export interface Body {
  content?: string;
  truncated?: boolean;
}

/**
 * Where the gallery gets its data, and nothing else. The web UI talks to the
 * hub's REST API (`data/rest-source.ts`); the MCP App goes through the host to
 * the Baton MCP server's tools (`data/mcp-source.ts`). Optional members are
 * capabilities: the gallery hides actions a source lacks. Platform abilities
 * (clipboard, saving files, links, presence, theme) are not data; they live on
 * `Env` (`data/env.ts`).
 */
export interface Source {
  /** `by` narrows to artifacts whose publisher (user, agent or machine) is that name. */
  load(q: string, by?: string): Promise<Snapshot>;
  read(a: Artifact): Promise<Body>;
  /** Re-read one artifact, including the acknowledgements a listing omits. */
  get?(id: string): Promise<Artifact & Body>;
  history(name: string): Promise<Artifact[]>;
  /** Pick up a handoff; resolves to the updated record when the source returns one. */
  ack?(a: Artifact): Promise<Artifact | void>;
  /** Create a public read-only link; resolves to its URL. */
  share?(a: Artifact): Promise<string>;
  /** An object URL (or null) for an image artifact's bytes. */
  imageUrl?(a: Artifact): Promise<string | null>;
  /** The artifact's raw bytes, for Download (paired with `Env.saveFile`). */
  raw?(a: Artifact): Promise<Blob>;
}
