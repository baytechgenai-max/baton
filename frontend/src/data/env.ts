/**
 * `Env`: what the surface the gallery runs on can do, as typed ports.
 *
 * The gallery never calls platform APIs (clipboard, file saving, the host
 * bridge, the document theme) itself; each entry builds an `Env` and passes
 * it in. A missing port is a missing ability: the gallery hides or explains
 * the action instead of failing at click time. Tests pass fakes.
 *
 * Data does not live here; that is `Source` (`types.ts`).
 */
import type { Artifact } from '../types';
import type { ThemeChoice } from '../ui/config';

export interface Env {
  /** Put text on the clipboard. Absent: no Copy buttons. */
  copyText?(text: string): Promise<void>;
  /** Save bytes as a file on the viewer's machine (Download, with `Source.raw`). */
  saveFile?(data: Blob, filename: string): Promise<void>;
  /** Open an http(s)/mailto link outside the frame (a sandboxed chat frame cannot navigate). */
  openLink?(url: string): Promise<void>;
  /** Presence: tell the agent what the viewer is looking at, without spending a turn. */
  viewing?(a: Artifact): void;
  /** Hand an artifact to the agent as a chat message. */
  askAgent?(a: Artifact): Promise<void>;
  /** Change the name this viewer acts as (web: a stored preference sent as a header). */
  renameUser?(name: string): Promise<void>;
  /** Apply the viewer's theme choice; "system" means the page or the host decides. */
  applyTheme(theme: ThemeChoice): void;
}

/** Links the gallery may hand to `openLink`: the renderer's own allowlist. */
export function isExternalLink(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href);
}

/** The file name a download is saved under: the last path segment of the artifact name. */
export function downloadName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1) || 'artifact';
}

interface ClipboardLike {
  writeText?(text: string): Promise<void>;
}

/**
 * Clipboard port over `navigator.clipboard`, or undefined when the platform has
 * none. A frame without clipboard permission still gets the port: the browser
 * rejects the write and the gallery shows "select the text instead".
 */
export function clipboardPort(clipboard: ClipboardLike | undefined): Env['copyText'] {
  const write = clipboard?.writeText;
  if (typeof write !== 'function') return undefined;
  return async (text) => {
    await write.call(clipboard, text);
  };
}

/** The browser's "save as file": a temporary object URL behind a download link. */
export function browserSaveFile(doc: Document = document): NonNullable<Env['saveFile']> {
  return async (data, filename) => {
    const url = URL.createObjectURL(data);
    const link = doc.createElement('a');
    link.href = url;
    link.download = filename;
    doc.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
}
