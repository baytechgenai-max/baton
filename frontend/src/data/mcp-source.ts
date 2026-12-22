/**
 * The in-chat MCP App's data adapter: the Baton MCP server's tools, called
 * through the host, behind the `Source` port. The frame has no network access
 * of its own, so the space token never reaches it.
 *
 * It takes a `ToolCaller` (the one method of the ext-apps `App` it needs), so
 * tests drive it with a fake host.
 */
import type { GalleryContent } from 'baton-protocol';
import type { Artifact, Body, Snapshot, Source } from '../types';
import { authorMatches } from '../filter';

/** The slice of a tool result the gallery reads. */
export interface ToolResult {
  isError?: boolean;
  content?: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

export interface ToolCaller {
  callServerTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<ToolResult>;
}

/** The text of a tool result (an error result's message), or `fallback` when it has none. */
export function resultText(res: ToolResult, fallback: string): string {
  const text = (Array.isArray(res.content) ? res.content : [])
    .map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .join(' ')
    .trim();
  return text || fallback;
}

/**
 * A chat app refusing the view's own call by policy, not failing to reach Baton. DeepSeek Harness
 * with dsh-mcp-apps refuses by default (`Tool "baton_fetch" is not permitted for this session`) and,
 * under `approve`, once the chat turn is over (`Cannot request approval while agent "…" is idle`).
 * Wording of dsh-mcp-apps 0.3.1, read and seen on 2026-12-21 (infra/dsh-check.mjs).
 */
const REFUSED = /not permitted for this session|cannot request approval|rejected by approval policy|approval request .* was cancelled|approval service is unavailable/i;

/** The message for a refused call: what happened and what to do instead; undefined for anything else. */
export function refusedCallText(name: string, err: unknown): string | undefined {
  const message = (err instanceof Error ? err.message : String(err)).trim();
  if (!REFUSED.test(message)) return undefined;
  return `The chat app did not let this view call Baton (${message}). Ask in the chat instead (the agent can run ${name} itself), or allow this app's tool calls in the chat app's settings (DeepSeek Harness: allowAppToolCalls: allow).`;
}

/** Call one tool; a tool-level error becomes an exception carrying the tool's own text. */
export async function callTool(host: ToolCaller, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let res: ToolResult;
  try {
    res = await host.callServerTool({ name, arguments: args });
  } catch (err) {
    const refused = refusedCallText(name, err);
    throw refused ? new Error(refused) : err;
  }
  if (res.isError) throw new Error(resultText(res, `${name} failed.`));
  const data = res.structuredContent;
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

/** A `baton_gallery` result (pushed by the host or fetched) has the snapshot shape. */
export function isSnapshot(value: unknown): value is Snapshot {
  const v = value as Partial<Snapshot> | undefined;
  return Boolean(v && v.space && Array.isArray(v.artifacts) && Array.isArray(v.inbox));
}

const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);

/**
 * A `baton_gallery` result as the gallery's snapshot, or null when it is not
 * one. The page size (`limit`) and the real handoff count (`inbox_total`)
 * map onto `listLimit`/`inboxTotal`, so the chat can say "showing N of M"
 * honestly; an older server without them still works.
 */
export function toSnapshot(value: unknown): Snapshot | null {
  if (!isSnapshot(value)) return null;
  const v = value as unknown as Partial<GalleryContent>;
  return {
    space: value.space,
    artifacts: value.artifacts,
    inbox: value.inbox,
    seq: count(v.seq),
    inboxTotal: count(v.inbox_total),
    listLimit: count(v.limit),
  };
}

export interface McpSourceOptions {
  /** Largest body to inline when opening an artifact (the chat preset's `maxBytes`). */
  maxBytes: number;
}

export function mcpSource(host: ToolCaller, options: McpSourceOptions): Source {
  const tool = (name: string, args: Record<string, unknown>) => callTool(host, name, args);
  return {
    async load(q, by = '') {
      const filter = by.trim();
      // The hub narrows the listing by publisher (the whole space, not just one page); the inbox has no
      // publisher query, so it is narrowed here (bounded by the inbox page), like the web UI.
      const snapshot = toSnapshot(await tool('baton_gallery', { ...(q ? { q } : {}), ...(filter ? { author: filter } : {}) }));
      if (!snapshot) throw new Error('Unexpected response from baton_gallery.');
      if (filter) snapshot.inbox = snapshot.inbox.filter((a) => authorMatches(a.author, filter));
      return snapshot;
    },
    async read(a) {
      const res = await tool('baton_fetch', { ref: a.id, max_bytes: options.maxBytes });
      return (res.artifact ?? {}) as Body;
    },
    async get(id) {
      // The listing omits acknowledgements; baton_fetch returns the full record.
      const res = await tool('baton_fetch', { ref: id, max_bytes: 1 });
      return (res.artifact ?? {}) as Artifact & Body;
    },
    async history(name) {
      const res = await tool('baton_history', { name });
      return (res.versions ?? []) as Artifact[];
    },
    async ack(a) {
      // baton_ack answers with the full record (ack_count included) when it can.
      const res = await tool('baton_ack', { id: a.id });
      const updated = res.artifact as Artifact | undefined;
      return updated && updated.id === a.id && typeof updated.ack_count === 'number' ? updated : undefined;
    },
    async share(a) {
      const res = await tool('baton_share', { id: a.id });
      return String(res.url ?? '');
    },
  };
}

/** What the agent is told when the viewer opens an artifact (presence, no turn spent). */
export function viewingText(a: Artifact): string {
  return `The user is viewing Baton artifact "${a.name}" v${a.version} (id ${a.id}), published by ${a.author.user}/${a.author.agent}@${a.author.machine}.`;
}

/** The chat message "Ask the agent to use this" sends. */
export function askAgentText(a: Artifact): string {
  return `Fetch the Baton artifact "${a.name}" (id ${a.id}) with baton_fetch and use it for what we are working on.`;
}
