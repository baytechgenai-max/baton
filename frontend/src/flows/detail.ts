/**
 * The open artifact's detail pane, as a flow: what loads, in which order, what
 * each action does, and what happens when the viewer has moved on meanwhile.
 * No DOM and no platform calls: data arrives through `Source`, abilities
 * through `Env`, the controller's state through `DetailPorts`, and everything
 * visible goes out through a `DetailView` the controller draws with the `ui/`
 * components. Unit tests drive it with fakes for all four (test/detail-flow.test.ts).
 *
 * One flow per rendered pane. A later render of the same artifact (a live ack,
 * a re-read) starts a new flow; an older one may still settle, and only
 * affects the pane it drew, as before the extraction.
 */
import { downloadName, type Env } from '../data/env';
import { canPreview, errorText, humanSize } from '../render';
import type { Artifact, Body, Source } from '../types';
import { availableActions, capabilities, compareSpec, type ActionId, type ActionSpec } from '../ui/policy';

/** What the body area shows for a text artifact. */
export type TextModel =
  | { mode: 'source'; text: string; truncated: boolean }
  | { mode: 'preview'; text: string }
  | { mode: 'compare'; from: number; to: number; text: string; other: string };

/** Everything the flow shows. The controller implements it with `ui/` components. */
export interface DetailView {
  showText(model: TextModel): void;
  /** An image body: its object URL, or null when there is nothing to show. */
  showImage(url: string | null): void;
  /** A one-line body: a binary artifact's description, or an error. */
  showMessage(text: string, isError?: boolean): void;
  setCopyEnabled(enabled: boolean, title?: string): void;
  setVersions(list: readonly Artifact[], openId: string): void;
  /** Add an action found later (Compare, once the history says there is a newer version). */
  addAction(spec: ActionSpec): void;
  /** Run an action with its button busy; resolves undefined when it was already running. */
  pending<T>(id: ActionId, work: () => Promise<T>, enabledAfter?: () => boolean): Promise<T | undefined>;
  clearFeedback(): void;
  success(text: string): void;
  /** An action failed: say why, next to the actions, with a Retry that runs it again. */
  failure(err: unknown, retry: () => void): void;
  copyFailed(err: unknown): void;
  /** Show a created public link; the flow then reports whether it reached the clipboard. */
  shareLink(url: string): { copied(ok: boolean): void };
}

/** The controller state and behaviour the flow needs, and nothing else. */
export interface DetailPorts {
  source: Source;
  env: Env;
  /** The viewer holds a write token. */
  canWrite: boolean;
  /** The artifact is an open handoff addressed to the viewer. */
  inInbox: boolean;
  /** Whether this artifact is still the open one (the viewer may have moved on). */
  isCurrent(): boolean;
  /** Bodies cache (immutable per id). */
  cachedBody(id: string): Body | undefined;
  rememberBody(id: string, body: Body): void;
  /** The version list already known for this name, when a re-render may reuse it. */
  knownHistory(name: string): Artifact[] | undefined;
  rememberHistory(name: string, list: Artifact[]): void;
  /** The version being compared with (part of the route). */
  compareVersion(): number | undefined;
  setCompareVersion(version: number | undefined): void;
  /** Tell the address bar (or whoever listens) that the route changed. */
  emitRoute(): void;
  /** Patch the open record everywhere from a full record (a pickup's answer). */
  applyArtifact(next: Artifact): void;
  refresh(): Promise<void>;
  /** Re-read the open artifact (used when a pickup answered no record). */
  reloadDetail(): Promise<void>;
}

export class DetailFlow {
  /** The actions the bar starts with (Compare may be added once history arrives). */
  readonly actions: ActionSpec[];
  #view: DetailView | null = null;
  #text: string;
  #truncated: boolean;
  #showPreview = false;
  #compareWith: { version: number; text: string } | null = null;
  #newest: Artifact | null = null;
  readonly #cached: Body | undefined;
  readonly #ports: DetailPorts;
  readonly #reuseHistory: boolean;

  constructor(
    readonly artifact: Artifact,
    ports: DetailPorts,
    reuseHistory = false,
  ) {
    this.#ports = ports;
    this.#reuseHistory = reuseHistory;
    // Bodies are immutable per artifact id, so a re-open can skip the fetch.
    this.#cached = artifact.text ? ports.cachedBody(artifact.id) : undefined;
    this.#text = this.#cached?.content ?? '';
    this.#truncated = Boolean(this.#cached?.truncated);
    this.actions = availableActions({
      canWrite: ports.canWrite,
      inInbox: ports.inInbox,
      text: artifact.text,
      previewable: canPreview(artifact.kind),
      bodyLoaded: this.#text.length > 0,
      caps: capabilities(ports.source, ports.env),
    });
  }

  /** Attach the drawn pane and start loading: the body, then (independently) the history. */
  start(view: DetailView): void {
    this.#view = view;
    this.#loadBody();
    this.#loadHistory();
  }

  #stale(): boolean {
    return !this.#ports.isCurrent();
  }

  get #v(): DetailView {
    if (!this.#view) throw new Error('DetailFlow: start(view) first');
    return this.#view;
  }

  // ------------------------------------------------------------- body

  #renderText(): void {
    if (this.#stale()) return;
    const a = this.artifact;
    if (this.#compareWith) {
      this.#v.showText({ mode: 'compare', from: a.version, to: this.#compareWith.version, text: this.#text, other: this.#compareWith.text });
    } else if (this.#showPreview) {
      this.#v.showText({ mode: 'preview', text: this.#text });
    } else {
      this.#v.showText({ mode: 'source', text: this.#text, truncated: this.#truncated });
    }
  }

  #showLoaded(): void {
    this.#renderText();
    this.#v.setCopyEnabled(this.#text.length > 0, this.#truncated ? 'Copies the truncated preview' : undefined);
  }

  #loadBody(): void {
    const { source } = this.#ports;
    const a = this.artifact;
    const fail = (err: unknown): void => {
      if (!this.#stale()) this.#v.showMessage(errorText(err), true);
    };
    if (a.text) {
      if (this.#cached) {
        this.#showLoaded();
        return;
      }
      source
        .read(a)
        .then((res) => {
          if (this.#stale()) return;
          this.#text = res.content ?? '';
          this.#truncated = Boolean(res.truncated);
          this.#ports.rememberBody(a.id, res);
          this.#showLoaded();
        })
        .catch(fail);
    } else if (a.kind === 'image' && source.imageUrl) {
      source
        .imageUrl(a)
        .then((url) => {
          if (!this.#stale()) this.#v.showImage(url);
        })
        .catch(fail);
    } else {
      this.#v.showMessage(binaryNote(a, capabilities(source, this.#ports.env).download));
    }
  }

  /** Back from the sandboxed preview to the source. */
  viewSource(): void {
    this.#showPreview = false;
    this.#renderText();
  }

  /** Leave a compare: back to this version alone, and out of the route. */
  exitCompare(): void {
    this.#compareWith = null;
    this.#ports.setCompareVersion(undefined);
    this.#renderText();
    this.#ports.emitRoute();
  }

  // ---------------------------------------------------------- history

  #loadHistory(): void {
    const a = this.artifact;
    const known = this.#reuseHistory ? this.#ports.knownHistory(a.name) : undefined;
    (known ? Promise.resolve(known) : this.#ports.source.history(a.name))
      .then((list) => {
        if (this.#stale()) return;
        this.#ports.rememberHistory(a.name, list);
        if (list.length < 2) {
          // Nothing to compare with: a linked compare cannot apply.
          if (this.#ports.compareVersion() !== undefined) {
            this.#ports.setCompareVersion(undefined);
            this.#ports.emitRoute();
          }
          return;
        }
        const newest = list[0]!;
        this.#newest = newest;
        const spec = compareSpec(a.text, newest.version, a.version);
        if (spec && newest.id !== a.id) this.#v.addAction(spec);
        // A linked (or still open) compare resumes after a re-render; a
        // version that no longer exists is dropped from the route.
        const wanted = this.#ports.compareVersion();
        if (wanted !== undefined && !this.#compareWith) {
          const target = a.text ? list.find((x) => x.version === wanted && x.id !== a.id) : undefined;
          if (target) this.#startCompare(target);
          else {
            this.#ports.setCompareVersion(undefined);
            this.#ports.emitRoute();
          }
        }
        this.#v.setVersions(list, a.id);
      })
      .catch(() => {});
  }

  /** Compare with another version; bodies are immutable, so a cached one is reused. */
  #startCompare(target: Artifact): void {
    const show = (content: string): void => {
      if (this.#stale()) return;
      this.#compareWith = { version: target.version, text: content };
      this.#ports.setCompareVersion(target.version);
      this.#renderText();
      this.#ports.emitRoute();
    };
    const hit = this.#ports.cachedBody(target.id);
    if (hit?.content !== undefined) return show(hit.content);
    const invoke = (): void => {
      this.#v.clearFeedback();
      this.#v
        .pending('compare', () => this.#ports.source.read(target))
        .then((res) => {
          if (!res) return;
          this.#ports.rememberBody(target.id, res);
          show(res.content ?? '');
        })
        .catch((err: unknown) => this.#v.failure(err, invoke));
    };
    invoke();
  }

  // ---------------------------------------------------------- actions

  /** One action, one feedback channel: pending on the control, result or error next to it. */
  #run(id: ActionId, work: () => Promise<void>, success?: string): void {
    const invoke = (): void => {
      this.#v.clearFeedback();
      this.#v
        .pending(id, work)
        .then(() => {
          if (success) this.#v.success(success);
        })
        .catch((err: unknown) => this.#v.failure(err, invoke));
    };
    invoke();
  }

  /** The action bar's one callback. */
  act(id: ActionId): void {
    const { source, env } = this.#ports;
    const a = this.artifact;
    switch (id) {
      case 'pickup': {
        const ack = source.ack?.bind(source);
        if (!ack) return;
        this.#run('pickup', async () => {
          const updated = await ack(a);
          // The hub answers with the full record: patch the pane from it
          // instead of re-reading. Older sources answer nothing; re-read then.
          if (updated) this.#ports.applyArtifact(updated);
          this.#v.success('Picked up.');
          await this.#ports.refresh();
          if (!updated) await this.#ports.reloadDetail();
        });
        return;
      }
      case 'preview':
        this.#showPreview = true;
        this.#renderText();
        return;
      case 'copy': {
        const copyText = env.copyText?.bind(env);
        const text = this.#text;
        if (!text || !copyText) return;
        this.#v.clearFeedback();
        this.#v
          .pending('copy', () => copyText(text), () => this.#text.length > 0)
          .then(() => this.#v.success(this.#truncated ? 'Copied the visible text (truncated).' : 'Copied to the clipboard.'))
          .catch((err: unknown) => this.#v.copyFailed(err));
        return;
      }
      case 'download': {
        const raw = source.raw?.bind(source);
        const saveFile = env.saveFile?.bind(env);
        if (raw && saveFile) this.#run('download', async () => saveFile(await raw(a), downloadName(a.name)));
        return;
      }
      case 'share': {
        const share = source.share?.bind(source);
        if (!share) return;
        this.#run('share', async () => {
          const url = await share(a);
          const box = this.#v.shareLink(url);
          try {
            if (!env.copyText) throw new Error('no clipboard');
            await env.copyText(url);
            box.copied(true);
          } catch {
            box.copied(false);
          }
        });
        return;
      }
      case 'ask-agent': {
        const ask = env.askAgent?.bind(env);
        if (ask) this.#run('ask-agent', () => ask(a), 'Sent to the chat.');
        return;
      }
      case 'compare':
        if (this.#newest) this.#startCompare(this.#newest);
        return;
    }
  }
}

/** What the body says for a binary artifact, and how to get it. */
export function binaryNote(a: Pick<Artifact, 'mime' | 'size'>, canDownload: boolean): string {
  const how = canDownload ? 'Use Download to save it.' : 'Ask your agent to fetch it with baton_fetch and save_to.';
  return `Binary artifact (${a.mime}, ${humanSize(a.size)}). ${how}`;
}
