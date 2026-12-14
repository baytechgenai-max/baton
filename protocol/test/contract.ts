// Compile-time contract checks, run by `npm run typecheck -w protocol`.
// Nothing here executes; a wrong shape is a type error.
import type {
  ArtifactDetail,
  ArtifactEvent,
  ArtifactFull,
  ArtifactRecord,
  ArtifactSummary,
  GalleryContent,
  ListResponse,
  PublicArtifact,
} from '../index.js';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type Keys<T> = keyof T;

const who = { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' };

const record: ArtifactRecord = {
  id: 'art_abcdefabcdef',
  space: 'sp0123456789',
  seq: 1,
  name: 'plans/auth.md',
  version: 1,
  kind: 'markdown',
  mime: 'text/markdown',
  text: true,
  size: 10,
  sha256: '0'.repeat(64),
  tags: [],
  author: who,
  created_at: '2026-12-11T00:00:00.000Z',
  acks: [],
};

// Listings never carry acknowledgements or the preview; single reads add only the count.
export type SummaryDropsAcks = Expect<Equal<'acks' extends Keys<ArtifactSummary> ? true : false, false>>;
export type SummaryDropsPreview = Expect<Equal<'preview' extends Keys<ArtifactSummary> ? true : false, false>>;
export type FullAddsOnlyCount = Expect<Equal<Exclude<Keys<ArtifactFull>, Keys<ArtifactRecord>>, 'ack_count'>>;

// A full artifact is usable wherever a summary is expected (clients rely on this).
const full: ArtifactFull = { ...record, ack_count: 0 };
const { acks: _acks, preview: _preview, ...rest } = full;
export const asSummary: ArtifactSummary = rest;
export const detail: ArtifactDetail = { ...full, content: '# hi', truncated: false };
export const list: ListResponse = { artifacts: [asSummary], seq: 1 };
export const event: ArtifactEvent = { type: 'published', space: record.space, seq: 1, artifact: full };

// A public share never reveals who it was handed to, who picked it up, or where it lives.
export type PublicHidesPrivate = Expect<
  Equal<Extract<Keys<PublicArtifact>, 'to' | 'acks' | 'ack_count' | 'id' | 'space' | 'share' | 'sha256'>, never>
>;

// @ts-expect-error kind is a closed set
export const badKind: ArtifactRecord = { ...record, kind: 'spreadsheet' };

// The gallery snapshot always reports how much there is beyond its capped pages.
type _galleryCounts = Expect<Equal<Pick<GalleryContent, 'inbox_total' | 'limit'>, { inbox_total: number; limit: number }>>;
// Its lists are listing-shaped: no acknowledgement bodies or previews in the chat context.
type _galleryLists = Expect<Equal<GalleryContent['artifacts'] | GalleryContent['inbox'], ArtifactSummary[]>>;
