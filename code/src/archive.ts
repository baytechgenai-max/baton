import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { Ack, ArtifactDetail, ArtifactSummary, Identity, Kind, ListQuery, ListResponse, PublishRequest, PublishResponse, SpaceOverview } from 'baton-protocol';
import { canonicalJson, shownValue } from './bundle.js';
import { humanSize } from './server.js';

/**
 * Space archive: everything a hub space holds as one portable JSON file (`baton archive export`),
 * and `baton archive import` to restore it into another space (on the same hub or another one).
 *
 * A space is its artifacts: every live version's metadata (name, version, kind, MIME, size and
 * sha256, tags, message, addressee, parent, author, time and acknowledgements) and its content
 * bytes. The archive holds the metadata list (`artifacts`) and each distinct content blob once
 * (`blobs`, keyed by sha256: text as UTF-8, anything else as base64), plus a sha256 checksum over
 * the canonical JSON of every other field, as the bundle and handoff-export formats do.
 *
 * Unlike `baton export` and `baton export-handoff`, an archive is NOT masked: it is a backup of a
 * space, so its content and metadata travel byte for byte (secrets included) and the file deserves
 * the same care as the hub's data directory. Nothing is redacted or capped for privacy; caps here
 * only bound what one archive may carry.
 *
 * On import, each version is published into the target space in its original order (oldest seq
 * first) with its name, bytes, MIME, tags, message, addressee and parent reference (remapped to
 * the restored parent), so a restored space serves the same artifacts and `baton pull` returns
 * the same bytes. The target hub records the importer as author and the import time, and starts
 * with no acknowledgements (acknowledgements are made by people, not copied); the original
 * author, timestamps and acknowledgements stay in the archive metadata. A version whose name
 * already has a live version in the target with the same content and publishable metadata is
 * left alone (whatever its version number there), so importing the same archive again changes
 * nothing.
 */

/** Marks the file as a Baton space archive. */
export const SPACE_ARCHIVE_FORMAT = 'baton-space-archive';

/** The space archive format this Baton writes and reads. */
export const SPACE_ARCHIVE_VERSION = 1;

/** Caps on what a space archive carries and what an imported one may hold. */
export const SPACE_ARCHIVE_LIMITS = {
  /** The whole file, bytes. */
  bytes: 128 * 1024 * 1024,
  /** Decoded content bytes across all distinct blobs. */
  blob_bytes: 64 * 1024 * 1024,
  /** Artifact versions (one entry each). */
  artifacts: 5000,
  id: 40,
  name: 200,
  mime: 200,
  message: 2000,
  to: 200,
  parent: 40,
  who: 200,
  note: 1000,
  hub: 1000,
  space: 200,
  tags: 20,
  tag: 40,
  acks: 50,
} as const;

const L = SPACE_ARCHIVE_LIMITS;

/** Artifact kinds the hub uses (`baton-protocol`). */
const KINDS: readonly Kind[] = ['markdown', 'code', 'html', 'json', 'image', 'svg', 'diff', 'csv', 'pdf', 'text', 'binary'];
const ARTIFACT_ID = /^art_[a-z0-9]{12}$/;
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._/ @+()-]*$/;
const TAG_RE = /^[a-z0-9][a-z0-9._:-]{0,39}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** One artifact version's metadata, as the hub records it (no content). */
export interface SpaceArchiveArtifact {
  id: string;
  /** Space sequence number at publish time; import publishes in ascending order. */
  seq: number;
  name: string;
  version: number;
  kind: Kind;
  mime: string;
  text: boolean;
  size: number;
  sha256: string;
  tags: string[];
  message?: string;
  to?: string;
  parent?: string;
  author: Identity;
  created_at: string;
  acks: Ack[];
}

/** One distinct content blob: UTF-8 text or base64, with its decoded byte count. */
export interface SpaceArchiveBlob {
  encoding: 'utf8' | 'base64';
  bytes: number;
  data: string;
}

export interface SpaceArchiveCounts {
  /** Distinct artifact names. */
  names: number;
  /** Artifact versions (entries in `artifacts`). */
  versions: number;
  /** Distinct content blobs (entries in `blobs`). */
  blobs: number;
  /** Decoded bytes across the distinct blobs. */
  bytes: number;
}

export interface SpaceArchive {
  format: typeof SPACE_ARCHIVE_FORMAT;
  version: number;
  /** When the archive was written (ISO). */
  created_at: string;
  /** The source space (name, and when it was created when the hub says). */
  space: { name: string; created_at?: string };
  /** The hub the archive was exported from, as configured. */
  source_hub?: string;
  counts: SpaceArchiveCounts;
  /** Every live version, in publish order (ascending `seq`). */
  artifacts: SpaceArchiveArtifact[];
  /** Content blobs keyed by their sha256 hex. */
  blobs: Record<string, SpaceArchiveBlob>;
  /** sha256 (hex) of the canonical JSON of every other field. */
  checksum: string;
}

type ArchiveBody = Omit<SpaceArchive, 'checksum'>;

function checksumInput(a: ArchiveBody): unknown {
  return {
    format: a.format,
    version: a.version,
    created_at: a.created_at,
    space: a.space,
    ...(a.source_hub !== undefined ? { source_hub: a.source_hub } : {}),
    counts: a.counts,
    artifacts: a.artifacts,
    blobs: a.blobs,
  };
}

/** The archive's checksum: sha256 hex over its format, version, metadata, artifacts and blobs. */
export function spaceArchiveChecksum(a: ArchiveBody): string {
  return createHash('sha256').update(canonicalJson(checksumInput(a))).digest('hex');
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * True when the bytes are text that can travel as a JSON string: valid UTF-8, no NUL byte (as the
 * hub's own text detection treats it) and re-encoding to exactly the same bytes.
 */
function isTextBytes(data: Buffer): boolean {
  if (data.includes(0)) return false;
  try {
    return Buffer.from(data.toString('utf8'), 'utf8').equals(data);
  } catch {
    return false;
  }
}

/** A version to put in an archive: its metadata and its content bytes. */
export interface SpaceArchiveEntry {
  artifact: SpaceArchiveArtifact;
  data: Buffer;
}

export interface MakeSpaceArchiveInput {
  space: { name: string; created_at?: string };
  source_hub?: string;
  versions: SpaceArchiveEntry[];
  /** Clock for the archive's `created_at`; default now. */
  now?: Date;
}

/**
 * Build a space archive from artifact metadata and content bytes: pure. Versions are ordered by
 * `seq`, each distinct sha256 is stored once (UTF-8 when the artifact is text and the bytes are
 * valid UTF-8, else base64), and every entry's bytes are checked against its `size` and `sha256`.
 */
export function makeSpaceArchive(input: MakeSpaceArchiveInput): SpaceArchive {
  const versions = [...input.versions].sort((a, b) => a.artifact.seq - b.artifact.seq || a.artifact.id.localeCompare(b.artifact.id));
  if (versions.length > L.artifacts) {
    throw new Error(`This space has ${versions.length} artifact versions; a space archive holds at most ${L.artifacts}.`);
  }
  const blobs: Record<string, SpaceArchiveBlob> = {};
  let blobBytes = 0;
  const names = new Set<string>();
  const seenIds = new Set<string>();
  for (const { artifact: a, data } of versions) {
    if (seenIds.has(a.id)) throw new Error(`Duplicate artifact id ${a.id} in the space listing.`);
    seenIds.add(a.id);
    const digest = sha256(data);
    if (digest !== a.sha256 || data.length !== a.size) {
      throw new Error(
        `The content of ${a.name} v${a.version} does not match its metadata (expected ${a.size} bytes, sha256 ${a.sha256.slice(0, 12)}…; got ${data.length} bytes, sha256 ${digest.slice(0, 12)}…).`,
      );
    }
    names.add(a.name);
    if (blobs[digest]) continue;
    blobBytes += data.length;
    if (blobBytes > L.blob_bytes) {
      throw new Error(`This space's content is larger than a space archive holds (${L.blob_bytes} bytes): ${a.name} v${a.version} is the one that went over.`);
    }
    blobs[digest] = a.text && isTextBytes(data) ? { encoding: 'utf8', bytes: data.length, data: data.toString('utf8') } : { encoding: 'base64', bytes: data.length, data: data.toString('base64') };
  }
  const body: ArchiveBody = {
    format: SPACE_ARCHIVE_FORMAT,
    version: SPACE_ARCHIVE_VERSION,
    created_at: (input.now ?? new Date()).toISOString(),
    space: { name: input.space.name, ...(input.space.created_at !== undefined ? { created_at: input.space.created_at } : {}) },
    ...(input.source_hub !== undefined ? { source_hub: input.source_hub } : {}),
    counts: { names: names.size, versions: versions.length, blobs: Object.keys(blobs).length, bytes: blobBytes },
    artifacts: versions.map((v) => v.artifact),
    blobs,
  };
  return { ...body, checksum: spaceArchiveChecksum(body) };
}

/** The archive as it is written to disk: pretty JSON with a trailing newline. */
export function serializeSpaceArchive(archive: SpaceArchive): string {
  return JSON.stringify(archive, null, 2) + '\n';
}

function bad(message: string): never {
  throw new Error(`Invalid space archive: ${message}`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function checkString(v: unknown, where: string, max: number, opts: { nonEmpty?: boolean } = {}): string {
  if (typeof v !== 'string') bad(`${where} must be a string.`);
  if (opts.nonEmpty && v.trim() === '') bad(`${where} must not be empty.`);
  if (v.length > max) bad(`${where} is too long (${v.length} characters; the limit is ${max}).`);
  return v;
}

function checkIso(v: unknown, where: string): string {
  const s = checkString(v, where, 64, { nonEmpty: true });
  if (Number.isNaN(Date.parse(s))) bad(`${where} must be an ISO date.`);
  return s;
}

function checkWhole(v: unknown, where: string, min: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) bad(`${where} must be an integer.`);
  if (v < min) bad(`${where} must be ${min} or more.`);
  return v;
}

function checkWho(v: unknown, where: string): Identity {
  if (!isObj(v)) bad(`${where} must be an object.`);
  return {
    user: checkString(v.user, `${where}.user`, L.who, { nonEmpty: true }),
    agent: checkString(v.agent, `${where}.agent`, L.who, { nonEmpty: true }),
    machine: checkString(v.machine, `${where}.machine`, L.who, { nonEmpty: true }),
  };
}

function checkName(v: unknown, where: string): string {
  const name = checkString(v, where, L.name, { nonEmpty: true });
  if (!NAME_RE.test(name) || name !== name.trim() || name.endsWith('/') || name.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    bad(`${where} is not a valid artifact name (${JSON.stringify(name)}).`);
  }
  return name;
}

function checkTags(v: unknown, where: string): string[] {
  if (!Array.isArray(v)) bad(`${where} must be an array.`);
  if (v.length > L.tags) bad(`${where} has too many entries (${v.length}; the limit is ${L.tags}).`);
  const out: string[] = [];
  v.forEach((x, i) => {
    if (typeof x !== 'string' || !TAG_RE.test(x)) bad(`${where}[${i}] is not a valid tag.`);
    if (out.includes(x)) bad(`${where}[${i}] repeats a tag.`);
    out.push(x);
  });
  return out;
}

function checkAck(v: unknown, where: string): Ack {
  if (!isObj(v)) bad(`${where} must be an object.`);
  return {
    by: checkWho(v.by, `${where}.by`),
    ...(v.note !== undefined ? { note: checkString(v.note, `${where}.note`, L.note) } : {}),
    at: checkIso(v.at, `${where}.at`),
  };
}

function checkArtifact(v: unknown, where: string): SpaceArchiveArtifact {
  if (!isObj(v)) bad(`${where} must be an object.`);
  const id = checkString(v.id, `${where}.id`, L.id, { nonEmpty: true });
  if (!ARTIFACT_ID.test(id)) bad(`${where}.id must be an artifact id (art_<12 letters or digits>).`);
  const seq = checkWhole(v.seq, `${where}.seq`, 0);
  const name = checkName(v.name, `${where}.name`);
  const version = checkWhole(v.version, `${where}.version`, 1);
  if (typeof v.kind !== 'string' || !(KINDS as readonly string[]).includes(v.kind)) bad(`${where}.kind must be one of: ${KINDS.join(', ')}.`);
  const mime = checkString(v.mime, `${where}.mime`, L.mime, { nonEmpty: true });
  if (typeof v.text !== 'boolean') bad(`${where}.text must be true or false.`);
  const size = checkWhole(v.size, `${where}.size`, 1);
  const digest = checkString(v.sha256, `${where}.sha256`, 64, { nonEmpty: true });
  if (!SHA256_RE.test(digest)) bad(`${where}.sha256 must be a 64-character sha256 hex string.`);
  const tags = checkTags(v.tags, `${where}.tags`);
  const message = v.message !== undefined ? checkString(v.message, `${where}.message`, L.message) : undefined;
  const to = v.to !== undefined ? checkString(v.to, `${where}.to`, L.to, { nonEmpty: true }) : undefined;
  const parent = v.parent !== undefined ? checkString(v.parent, `${where}.parent`, L.parent, { nonEmpty: true }) : undefined;
  const author = checkWho(v.author, `${where}.author`);
  const created_at = checkIso(v.created_at, `${where}.created_at`);
  if (!Array.isArray(v.acks)) bad(`${where}.acks must be an array.`);
  if (v.acks.length > L.acks) bad(`${where}.acks has too many entries (${v.acks.length}; the limit is ${L.acks}).`);
  const acks = v.acks.map((a, i) => checkAck(a, `${where}.acks[${i}]`));
  return {
    id,
    seq,
    name,
    version,
    kind: v.kind as Kind,
    mime,
    text: v.text,
    size,
    sha256: digest,
    tags,
    ...(message !== undefined ? { message } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(parent !== undefined ? { parent } : {}),
    author,
    created_at,
    acks,
  };
}

function checkBlob(v: unknown, key: string, where: string): SpaceArchiveBlob {
  if (!isObj(v)) bad(`${where} must be an object.`);
  if (v.encoding !== 'utf8' && v.encoding !== 'base64') bad(`${where}.encoding must be "utf8" or "base64".`);
  const bytes = checkWhole(v.bytes, `${where}.bytes`, 1);
  if (bytes > L.blob_bytes) bad(`${where}.bytes is over the ${L.blob_bytes}-byte blob limit.`);
  if (typeof v.data !== 'string') bad(`${where}.data must be a string.`);
  let data: Buffer;
  if (v.encoding === 'utf8') {
    data = Buffer.from(v.data, 'utf8');
  } else {
    if (v.data.length === 0 || v.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v.data)) bad(`${where}.data is not valid base64.`);
    data = Buffer.from(v.data, 'base64');
    if (data.toString('base64') !== v.data) bad(`${where}.data is not canonical base64.`);
  }
  if (data.length !== bytes) bad(`${where}.bytes says ${bytes}, but the data decodes to ${data.length} bytes.`);
  const actual = sha256(data);
  if (actual !== key) bad(`${where} does not hash to its key (key ${key.slice(0, 12)}…, data ${actual.slice(0, 12)}…).`);
  return { encoding: v.encoding, bytes, data: v.data };
}

/** Parse and validate a space archive: size, format, version, checksum, then every field, blob hash and cap. */
export function parseSpaceArchive(text: string): SpaceArchive {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > L.bytes) throw new Error(`The space archive is too large (${bytes} bytes; the limit is ${L.bytes} bytes).`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Not a space archive: the file is not valid JSON (it may be truncated or damaged).');
  }
  if (!isObj(raw)) throw new Error('Not a space archive: the file must hold a JSON object.');
  if (raw.format !== SPACE_ARCHIVE_FORMAT) bad(`format must be "${SPACE_ARCHIVE_FORMAT}" (got ${shownValue(raw.format)}). This is not a Baton space archive.`);
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) bad('version must be an integer.');
  if (raw.version !== SPACE_ARCHIVE_VERSION) {
    throw new Error(
      raw.version > SPACE_ARCHIVE_VERSION
        ? `Unsupported space archive version ${raw.version}: this Baton reads version ${SPACE_ARCHIVE_VERSION} (the archive was made by a newer Baton).`
        : `Unsupported space archive version ${raw.version}: this Baton reads version ${SPACE_ARCHIVE_VERSION}.`,
    );
  }
  if (typeof raw.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(raw.checksum)) bad('checksum must be a 64-character sha256 hex string.');
  if (!isObj(raw.space)) bad('space must be an object.');
  if (!isObj(raw.counts)) bad('counts must be an object.');
  if (!Array.isArray(raw.artifacts)) bad('artifacts must be an array.');
  if (!isObj(raw.blobs)) bad('blobs must be an object.');

  // Checksum over every other field, before the detailed checks (so tampering is named as such).
  const body = {
    format: SPACE_ARCHIVE_FORMAT as typeof SPACE_ARCHIVE_FORMAT,
    version: SPACE_ARCHIVE_VERSION,
    created_at: raw.created_at,
    space: raw.space,
    ...(raw.source_hub !== undefined ? { source_hub: raw.source_hub } : {}),
    counts: raw.counts,
    artifacts: raw.artifacts,
    blobs: raw.blobs,
  } as unknown as ArchiveBody;
  let expected: string;
  try {
    expected = spaceArchiveChecksum(body);
  } catch (err) {
    bad(err instanceof Error ? err.message : String(err));
  }
  if (expected !== raw.checksum) {
    throw new Error(`Space archive checksum does not match: the file was changed or damaged after export (expected ${expected.slice(0, 12)}…, got ${raw.checksum.slice(0, 12)}…).`);
  }

  const created_at = checkIso(raw.created_at, 'created_at');
  const spaceName = checkString(raw.space.name, 'space.name', L.space, { nonEmpty: true });
  const spaceCreated = raw.space.created_at !== undefined ? checkIso(raw.space.created_at, 'space.created_at') : undefined;
  const source_hub = raw.source_hub !== undefined ? checkString(raw.source_hub, 'source_hub', L.hub, { nonEmpty: true }) : undefined;

  if (raw.artifacts.length > L.artifacts) bad(`artifacts has too many entries (${raw.artifacts.length}; the limit is ${L.artifacts}).`);
  const artifacts = raw.artifacts.map((a, i) => checkArtifact(a, `artifacts[${i}]`));

  const blobKeys = Object.keys(raw.blobs);
  if (blobKeys.length > L.artifacts) bad(`blobs has too many entries (${blobKeys.length}; the limit is ${L.artifacts}).`);
  const blobs: Record<string, SpaceArchiveBlob> = {};
  let blobBytes = 0;
  for (const key of blobKeys) {
    if (!SHA256_RE.test(key)) bad(`blobs key ${JSON.stringify(key)} must be a 64-character sha256 hex string.`);
    const blob = checkBlob(raw.blobs[key], key, `blobs[${key.slice(0, 12)}…]`);
    blobBytes += blob.bytes;
    if (blobBytes > L.blob_bytes) bad(`blobs hold more than the ${L.blob_bytes}-byte content limit.`);
    blobs[key] = blob;
  }

  // Cross-checks between artifacts and blobs, and ordering (import publishes in file order).
  const ids = new Set<string>();
  const nameVersions = new Set<string>();
  const names = new Set<string>();
  let lastSeq = -1;
  for (const [i, a] of artifacts.entries()) {
    const where = `artifacts[${i}]`;
    if (ids.has(a.id)) bad(`${where}.id ${a.id} appears more than once.`);
    ids.add(a.id);
    const key = `${a.name}\u0000${a.version}`;
    if (nameVersions.has(key)) bad(`${where} repeats ${a.name} v${a.version}.`);
    nameVersions.add(key);
    names.add(a.name);
    if (a.seq <= lastSeq) bad(`artifacts must be in ascending seq order (${where} has seq ${a.seq} after ${lastSeq}).`);
    lastSeq = a.seq;
    const blob = blobs[a.sha256];
    if (!blob) bad(`${where} (${a.name} v${a.version}) refers to blob ${a.sha256.slice(0, 12)}…, which is not in blobs.`);
    if (blob.bytes !== a.size) bad(`${where}.size (${a.size}) does not match its blob (${blob.bytes} bytes).`);
  }
  // A parent is normally an earlier version in this archive. A parent deleted on the source hub
  // before the export is kept as a reference but has no entry here, so import leaves it out.
  const indexById = new Map(artifacts.map((a, i) => [a.id, i] as const));
  for (const [i, a] of artifacts.entries()) {
    if (a.parent === undefined) continue;
    if (a.parent === a.id) bad(`artifacts[${i}].parent points at itself.`);
    const at = indexById.get(a.parent);
    if (at !== undefined && at > i) bad(`artifacts[${i}].parent (${a.parent}) comes after it in the archive.`);
  }

  const counts: SpaceArchiveCounts = {
    names: checkWhole(raw.counts.names, 'counts.names', 0),
    versions: checkWhole(raw.counts.versions, 'counts.versions', 0),
    blobs: checkWhole(raw.counts.blobs, 'counts.blobs', 0),
    bytes: checkWhole(raw.counts.bytes, 'counts.bytes', 0),
  };
  const actual = { names: names.size, versions: artifacts.length, blobs: blobKeys.length, bytes: blobBytes };
  for (const k of ['names', 'versions', 'blobs', 'bytes'] as const) {
    if (counts[k] !== actual[k]) bad(`counts.${k} says ${counts[k]}, but the archive holds ${actual[k]}.`);
  }

  return {
    format: SPACE_ARCHIVE_FORMAT,
    version: SPACE_ARCHIVE_VERSION,
    created_at,
    space: { name: spaceName, ...(spaceCreated !== undefined ? { created_at: spaceCreated } : {}) },
    ...(source_hub !== undefined ? { source_hub } : {}),
    counts,
    artifacts,
    blobs,
    checksum: expected,
  };
}

/** Read and validate a space archive file, rejecting missing, oversized, malformed or tampered files. */
export async function readSpaceArchiveFile(file: string): Promise<SpaceArchive> {
  const info = await stat(file).catch(() => undefined);
  if (!info) throw new Error(`Space archive not found: ${file}`);
  if (!info.isFile()) throw new Error(`Space archive is not a file: ${file}`);
  if (info.size > L.bytes) throw new Error(`The space archive is too large (${info.size} bytes; the limit is ${L.bytes} bytes): ${file}`);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`Could not read space archive ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parseSpaceArchive(text);
}

/** The hub operations archiving and restoring use; `HubClient` satisfies it. */
export interface ArchiveHub {
  readonly cfg: { readonly hub: string };
  readonly identity: Identity;
  space(): Promise<SpaceOverview>;
  hubInfo(): Promise<{ limits: { max_artifact_bytes: number; max_space_bytes: number } }>;
  list(query?: ListQuery): Promise<ListResponse>;
  get(id: string): Promise<ArtifactDetail>;
  raw(id: string): Promise<Buffer>;
  history(name: string): Promise<ArtifactSummary[]>;
  publish(input: PublishRequest): Promise<PublishResponse>;
}

/** How many list entries one hub page holds at most (the hub's `limit` cap). */
export const ARCHIVE_PAGE = 500;

/**
 * Every live version in the space, oldest first. Walks the hub's listing newest first with
 * `before_seq` (the seq of the oldest entry on the previous page) until a short page arrives.
 * A hub that ignores `before_seq` would return the same page for ever, so that is an error.
 */
export async function listAllVersions(source: Pick<ArchiveHub, 'list'>): Promise<ArtifactSummary[]> {
  const all: ArtifactSummary[] = [];
  let before: number | undefined;
  for (;;) {
    const res = await source.list({ all_versions: true, limit: ARCHIVE_PAGE, ...(before !== undefined ? { before_seq: before } : {}) });
    all.push(...res.artifacts);
    if (res.artifacts.length < ARCHIVE_PAGE) break;
    const min = Math.min(...res.artifacts.map((a) => a.seq));
    if (before !== undefined && min >= before) {
      throw new Error(`The hub returned the same page again for before_seq=${before}. It is older than this Baton and cannot page past ${ARCHIVE_PAGE} artifact versions, so this space cannot be archived whole. Update the hub and try again.`);
    }
    before = min;
  }
  return all.sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
}

/** Read the configured space (metadata and content blobs) into one archive. Read-only. */
export async function runSpaceArchive(hub: ArchiveHub, opts: { now?: Date } = {}): Promise<SpaceArchive> {
  const overview = await hub.space();
  const versions = await listAllVersions(hub);
  const entries: SpaceArchiveEntry[] = new Array(versions.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < versions.length) {
      const i = next++;
      const v = versions[i]!;
      const acks = v.ack_count > 0 ? (await hub.get(v.id)).acks : [];
      const data = await hub.raw(v.id);
      const artifact: SpaceArchiveArtifact = {
        id: v.id,
        seq: v.seq,
        name: v.name,
        version: v.version,
        kind: v.kind,
        mime: v.mime,
        text: v.text,
        size: v.size,
        sha256: v.sha256,
        tags: [...v.tags],
        ...(v.message !== undefined ? { message: v.message } : {}),
        ...(v.to !== undefined ? { to: v.to } : {}),
        ...(v.parent !== undefined ? { parent: v.parent } : {}),
        author: { user: v.author.user, agent: v.author.agent, machine: v.author.machine },
        created_at: v.created_at,
        acks,
      };
      entries[i] = { artifact, data };
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, versions.length) }, lane));
  return makeSpaceArchive({
    space: { name: overview.space.name, created_at: overview.space.created_at },
    source_hub: hub.cfg.hub,
    versions: entries,
    ...(opts.now ? { now: opts.now } : {}),
  });
}

/** The blob for a metadata entry as bytes. */
function decodeBlob(archive: SpaceArchive, sha: string): Buffer {
  const blob = archive.blobs[sha];
  if (!blob) throw new Error(`Invalid space archive: blob ${sha.slice(0, 12)}… is missing.`);
  return blob.encoding === 'utf8' ? Buffer.from(blob.data, 'utf8') : Buffer.from(blob.data, 'base64');
}

export interface ArchiveImportEntry {
  name: string;
  /** The version the archive recorded. */
  source_version: number;
  /** The version in the target space (the same, unless the target already had versions of the name). */
  version: number;
  id: string;
  bytes: number;
  /** Already in the target space with the same content and metadata: nothing was published. */
  unchanged: boolean;
  /** The version's parent is not in the archive, so the restored version has no parent. */
  parent_dropped: boolean;
}

export interface ArchiveImportResult {
  space: { id: string; name: string };
  hub: string;
  by: Identity;
  artifacts: ArchiveImportEntry[];
  totals: { names: number; versions: number; published: number; unchanged: number; bytes: number; parents_dropped: number; version_drift: number };
}

/** Whether the target already holds this version's content and publishable metadata under its name. */
function sameVersion(h: ArtifactSummary, a: SpaceArchiveArtifact): boolean {
  return (
    h.sha256 === a.sha256 &&
    h.mime === a.mime &&
    h.tags.join(',') === a.tags.join(',') &&
    (h.message ?? '') === (a.message ?? '') &&
    (h.to ?? '') === (a.to ?? '')
  );
}

/**
 * Restore an archive into the configured space: publish each version, oldest first, with its
 * name, bytes, MIME, tags, message, addressee and parent reference (remapped to the restored
 * parent). A version the target already holds unchanged is skipped, so a second import publishes
 * nothing. Read-only tokens and archives over the hub's limits are refused before anything is
 * written. Returns what was restored and what was already there.
 */
export async function importSpaceArchive(hub: ArchiveHub, archive: SpaceArchive): Promise<ArchiveImportResult> {
  const overview = await hub.space();
  if (overview.role !== 'write') {
    throw new Error(`The token for space "${overview.space.name}" is read-only, so nothing can be imported into it. Use the space's write token (or an invite as someone who can write) and try again.`);
  }
  const info = await hub.hubInfo().catch(() => undefined);
  if (info) {
    const tooBig = archive.artifacts.find((a) => a.size > info.limits.max_artifact_bytes);
    if (tooBig) {
      throw new Error(`${tooBig.name} v${tooBig.version} is ${tooBig.size} bytes, over this hub's ${info.limits.max_artifact_bytes}-byte artifact limit. Nothing was imported.`);
    }
    const total = archive.artifacts.reduce((n, a) => n + a.size, 0);
    if (total > info.limits.max_space_bytes) {
      throw new Error(`The archive holds ${total} bytes, over this hub's ${info.limits.max_space_bytes}-byte space limit. Nothing was imported.`);
    }
  }

  const history = new Map<string, ArtifactSummary[]>();
  const versionsOf = async (name: string): Promise<ArtifactSummary[]> => {
    let list = history.get(name);
    if (!list) {
      list = await hub.history(name);
      history.set(name, list);
    }
    return list;
  };

  const idMap = new Map<string, string>();
  const entries: ArchiveImportEntry[] = [];
  const bytesBySha = new Map<string, Buffer>();
  for (const [i, a] of archive.artifacts.entries()) {
    let data = bytesBySha.get(a.sha256);
    if (!data) {
      data = decodeBlob(archive, a.sha256);
      bytesBySha.set(a.sha256, data);
    }
    const existing = (await versionsOf(a.name)).find((h) => sameVersion(h, a) && !h.deleted);
    if (existing) {
      idMap.set(a.id, existing.id);
      entries.push({ name: a.name, source_version: a.version, version: existing.version, id: existing.id, bytes: a.size, unchanged: true, parent_dropped: false });
      continue;
    }
    const mappedParent = a.parent !== undefined ? idMap.get(a.parent) : undefined;
    const parent_dropped = a.parent !== undefined && mappedParent === undefined;
    const blob = archive.blobs[a.sha256]!;
    const input: PublishRequest = {
      name: a.name,
      ...(blob.encoding === 'utf8' ? { content: blob.data } : { content_base64: blob.data }),
      mime: a.mime,
      tags: [...a.tags],
      // An explicit empty addressee, so a version without one does not inherit an earlier version's.
      to: a.to ?? '',
      ...(a.message !== undefined ? { message: a.message } : {}),
      ...(mappedParent !== undefined ? { parent: mappedParent } : {}),
    };
    let res: PublishResponse;
    try {
      res = await hub.publish(input);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`Import stopped at ${a.name} v${a.version} (${i} of ${archive.artifacts.length} versions done): ${why}`);
    }
    idMap.set(a.id, res.artifact.id);
    (await versionsOf(a.name)).push(res.artifact);
    entries.push({
      name: a.name,
      source_version: a.version,
      version: res.artifact.version,
      id: res.artifact.id,
      bytes: res.artifact.size,
      unchanged: res.unchanged,
      parent_dropped,
    });
  }

  const published = entries.filter((e) => !e.unchanged).length;
  const drift = entries.filter((e) => e.version !== e.source_version).length;
  return {
    space: { id: overview.space.id, name: overview.space.name },
    hub: hub.cfg.hub,
    by: hub.identity,
    artifacts: entries,
    totals: {
      names: new Set(archive.artifacts.map((a) => a.name)).size,
      versions: entries.length,
      published,
      unchanged: entries.length - published,
      bytes: entries.reduce((n, e) => n + e.bytes, 0),
      parents_dropped: entries.filter((e) => e.parent_dropped).length,
      version_drift: drift,
    },
  };
}

/** `123 B` / `1.2 KB` / `3.4 MB`, as the rest of the CLI prints sizes. */
const size = humanSize;

/** The summary `baton archive export --out FILE` prints: what was written and how to restore it. */
export function renderArchiveExport(archive: SpaceArchive, opts: { file: string; bytes: number }): string {
  const c = archive.counts;
  const src = archive.source_hub ? ` from ${archive.source_hub}` : '';
  const lines = [
    `Exported space "${archive.space.name}"${src} to ${opts.file} (${size(opts.bytes)}, ${SPACE_ARCHIVE_FORMAT} v${archive.version}, checksum ${archive.checksum.slice(0, 12)}…):`,
    `  ${c.names} artifact${c.names === 1 ? '' : 's'}, ${c.versions} version${c.versions === 1 ? '' : 's'}, ${c.blobs} content blob${c.blobs === 1 ? '' : 's'} (${size(c.bytes)})${archive.artifacts.length > 0 && c.versions !== c.names ? `; ${c.versions - c.names} older version${c.versions - c.names === 1 ? '' : 's'}` : ''}`,
    '  content is not masked: the archive holds the space\'s bytes as they are, so keep the file as safe as the hub\'s data',
    `  restore it into another space (with that space's config: baton init, baton join, or --hub/--token):  baton archive import ${pathBase(opts.file)}`,
  ];
  return lines.join('\n');
}

/** The file name as typed for the next command (the base name when it is the current folder's). */
function pathBase(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  return /\s/.test(base) ? JSON.stringify(base) : base;
}

/** The summary `baton archive import` prints: what was restored, what was already there, and where. */
export function renderArchiveImport(result: ArchiveImportResult, archive: SpaceArchive): string {
  const t = result.totals;
  const by = `${result.by.user}/${result.by.agent}@${result.by.machine}`;
  const out: string[] = [];
  if (t.versions === 0) {
    out.push(`Imported an empty space archive ("${archive.space.name}") into space "${result.space.name}" at ${result.hub}: nothing to restore.`);
    return out.join('\n');
  }
  out.push(`Imported into space "${result.space.name}" at ${result.hub} as ${by}:`);
  for (const e of result.artifacts) {
    const ver = e.version === e.source_version ? `v${e.version}` : `v${e.version} (archive v${e.source_version})`;
    const parent = e.parent_dropped ? '; parent not in the archive, left out' : '';
    out.push(`  ${e.unchanged ? '=' : '+'} ${e.name} ${ver} (${size(e.bytes)})${e.unchanged ? '  already there, unchanged' : ''}${parent}`);
  }
  const parts = [`${t.published} published`, `${t.unchanged} unchanged`];
  // Only a version this import published was renumbered; an unchanged one that matched an
  // existing version at another number was simply already there (so the summary does not say
  // "0 published, 2 unchanged, 2 renumbered" when nothing was written).
  const renumbered = result.artifacts.filter((e) => !e.unchanged && e.version !== e.source_version).length;
  const elsewhere = result.artifacts.filter((e) => e.unchanged && e.version !== e.source_version).length;
  if (renumbered > 0) parts.push(`${renumbered} renumbered because the space already had versions`);
  if (elsewhere > 0) parts.push(`${elsewhere} already held at a different version number`);
  if (t.parents_dropped > 0) parts.push(`${t.parents_dropped} parent reference${t.parents_dropped === 1 ? '' : 's'} dropped`);
  const head = `Summary: ${t.versions} version${t.versions === 1 ? '' : 's'} of ${t.names} artifact${t.names === 1 ? '' : 's'} (${size(t.bytes)}): ${parts.join(', ')}.`;
  // Only say who and when when something was published; a no-op import changed nothing.
  if (t.published > 0) {
    out.push(head);
    out.push('  the target hub records these versions as published by you now; original authors, times and acknowledgements stay in the archive metadata');
  } else {
    out.push(head);
  }
  return out.join('\n');
}
