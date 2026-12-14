/**
 * Which actions an open artifact offers. Pure: no DOM, no source calls, no host SDK
 * (it reads only the types of `Source` and `Env`).
 *
 * The gallery asks this module, renders what it returns through the action
 * bar, and maps ids to handlers. A different action bar (or surface) cannot
 * invent different permission rules, because the rules live only here.
 */

import type { Env } from '../data/env';
import type { Source } from '../types';

export type ActionId = 'pickup' | 'preview' | 'copy' | 'download' | 'share' | 'ask-agent' | 'compare';

export interface ActionSpec {
  id: ActionId;
  label: string;
  style: 'primary' | 'default';
  /** Disabled until something becomes true (Copy waits for the body). */
  enabled: boolean;
}

/** What the source/environment can do; absent capabilities hide their action. */
export interface ActionCapabilities {
  ack: boolean;
  download: boolean;
  share: boolean;
  askAgent: boolean;
  copy: boolean;
}

/**
 * Capabilities from the data source and the environment together. Download
 * needs both the bytes (`Source.raw`) and a way to save them (`Env.saveFile`);
 * Copy depends on the platform, never on which surface this is.
 */
export function capabilities(source: Pick<Source, 'ack' | 'share' | 'raw'>, env: Pick<Env, 'saveFile' | 'askAgent' | 'copyText'>): ActionCapabilities {
  return {
    ack: Boolean(source.ack),
    download: Boolean(source.raw && env.saveFile),
    share: Boolean(source.share),
    askAgent: Boolean(env.askAgent),
    copy: Boolean(env.copyText),
  };
}

export interface ActionContext {
  /** The viewer holds a write token for this space. */
  canWrite: boolean;
  /** The artifact is an open handoff addressed to the viewer. */
  inInbox: boolean;
  /** The artifact is text (copyable, comparable). */
  text: boolean;
  /** Its kind has a sandboxed preview (HTML, SVG). */
  previewable: boolean;
  /** The body is already loaded, so Copy can start enabled. */
  bodyLoaded: boolean;
  caps: ActionCapabilities;
}

export const ACTION_LABELS: Readonly<Record<ActionId, string>> = {
  pickup: '✓ Mark picked up',
  preview: 'Preview',
  copy: 'Copy',
  download: 'Download',
  share: 'Create public link',
  'ask-agent': 'Ask the agent to use this',
  compare: 'Compare',
};

export function availableActions(ctx: ActionContext): ActionSpec[] {
  const out: ActionSpec[] = [];
  const add = (id: ActionId, style: ActionSpec['style'] = 'default', enabled = true): void => {
    out.push({ id, label: ACTION_LABELS[id], style, enabled });
  };
  if (ctx.inInbox && ctx.canWrite && ctx.caps.ack) add('pickup', 'primary');
  if (ctx.text && ctx.previewable) add('preview');
  if (ctx.text && ctx.caps.copy) add('copy', 'default', ctx.bodyLoaded);
  if (ctx.caps.download) add('download');
  if (ctx.canWrite && ctx.caps.share) add('share');
  if (ctx.caps.askAgent) add('ask-agent');
  return out;
}

/** Compare is offered once history shows a newer version of a text artifact. */
export function compareSpec(text: boolean, newestVersion: number, currentVersion: number): ActionSpec | null {
  if (!text || newestVersion === currentVersion) return null;
  return { id: 'compare', label: `Compare with v${newestVersion}`, style: 'default', enabled: true };
}
