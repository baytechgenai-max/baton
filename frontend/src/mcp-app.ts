import './styles.css';
import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { connectWithDeadline, isStandalone } from './connect';
import { clipboardPort, type Env } from './data/env';
import { askAgentText, mcpSource, resultText, toSnapshot, viewingText } from './data/mcp-source';
import { Gallery } from './gallery';
import { errorText } from './render';
import { applyTheme, readUiConfig, writeStored, type ThemeChoice } from './ui/config';
import { PRESETS } from './ui/presets';
import { applyHostTheme, clearHostTheme } from './ui/host-theme';
import { lastUpdatedLine } from './ui/last-updated';

/**
 * The in-chat MCP App: boot only. It has no network access of its own:
 * everything goes through the host to the Baton MCP server's tools
 * (`data/mcp-source`), so the space token never reaches this frame. The host
 * bridge's abilities reach the gallery as `Env` ports built here.
 */

document.documentElement.classList.add('mcp');
const root = document.getElementById('app') as HTMLElement;
const app = new App({ name: 'Baton gallery', version: '0.1.0' }, {});
const preset = PRESETS.chat;

function uiStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const initialUi = readUiConfig('', uiStorage());
/** The viewer's theme choice; "system" means the chat host's theme, not the browser's. */
let themeChoice: ThemeChoice = initialUi.theme;

const env: Env = {
  copyText: clipboardPort(navigator.clipboard),
  // Markdown links cannot navigate the sandboxed frame; the host opens them.
  openLink: async (url) => {
    await app.openLink({ url });
  },
  viewing: (a) => {
    void app.updateModelContext({ content: [{ type: 'text', text: viewingText(a) }] }).catch(() => {});
  },
  askAgent: async (a) => {
    await app.sendMessage({ role: 'user', content: [{ type: 'text', text: askAgentText(a) }] });
  },
  applyTheme: (theme) => {
    themeChoice = theme;
    applyTheme(theme);
    applyContext(app.getHostContext());
  },
};

const gallery = new Gallery(root, mcpSource(app, { maxBytes: preset.maxBytes }), {
  env,
  ui: initialUi,
  preset,
  onUiChange: (config) => writeStored(uiStorage(), config),
  lastUpdatedLine,
});

function applyContext(ctx: ReturnType<App['getHostContext']>): void {
  if (!ctx) return;
  const followsHost = themeChoice === 'system';
  if (ctx.theme && followsHost) applyDocumentTheme(ctx.theme);
  // Host colours are only adopted while the viewer follows the host theme;
  // switching to an explicit theme clears them instead of leaving a stale mix.
  if (followsHost) applyHostTheme(ctx.styles?.variables as Record<string, string> | undefined);
  else clearHostTheme();
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);

  // The host may grant a fixed height or a maximum; never exceed the grant.
  const dims = ctx.containerDimensions;
  if (dims) {
    const granted =
      'height' in dims && typeof dims.height === 'number'
        ? dims.height
        : 'maxHeight' in dims && typeof dims.maxHeight === 'number'
          ? dims.maxHeight
          : undefined;
    if (granted !== undefined && Number.isFinite(granted) && granted > 0) {
      const height = Math.min(1200, Math.round(granted));
      document.documentElement.style.setProperty('--baton-frame-height', `${height}px`);
    }
  }
}

// Register handlers before connecting so the first tool result is not missed.
app.ontoolresult = (params) => {
  // A failed call (the hub is down, the token was revoked) arrives as an error result: text and
  // no structuredContent. Say what failed and offer Retry; a gallery already on screen stays, with
  // the error over it, instead of passing silently for current data.
  if (params.isError) {
    const text = `The gallery could not be loaded: ${resultText(params, 'the Baton tool failed.')}`;
    const retry = (): void => void gallery.refresh();
    gallery.showUnavailable(text, { label: 'Retry', run: retry });
    gallery.notifyWithAction(text, 'Retry', retry, true);
    return;
  }
  const snapshot = toSnapshot(params.structuredContent);
  if (snapshot) gallery.setData(snapshot);
};
// Without this the App swallows an exception thrown in a handler; log it so it can be seen.
app.onerror = (err) => console.error(err);
// Notifications carry only the fields that changed (a theme toggle sends just
// `theme`). Apply the merged context, or a theme-only change would read as
// "no styles" and wipe the host palette.
app.onhostcontextchanged = () => applyContext(app.getHostContext());

const reload = (): void => location.reload();

function afterConnect(late: boolean): void {
  if (late) {
    // A slow host answered after all: drop the waiting state.
    gallery.notify('');
    gallery.showSkeleton();
  }
  applyContext(app.getHostContext());
  // If the host does not replay a tool result (e.g. the view was reopened), load directly.
  setTimeout(() => {
    if (!gallery.hasData) void gallery.refresh();
  }, preset.initialLoadFallbackMs ?? 1200);
  // Never leave an empty frame with no explanation and no way forward.
  setTimeout(() => {
    if (!gallery.hasData) {
      gallery.notifyWithAction('Waiting for the host to send the gallery…', 'Retry', () => void gallery.refresh());
    }
  }, preset.waitingNoticeMs ?? 4000);
}

void connectWithDeadline({
  connect: () => app.connect(),
  timeoutMs: preset.connectTimeoutMs ?? 3000,
  standalone: isStandalone(window),
  onStandalone: () => {
    // Opened directly in a tab: there is no host to ask, so say what this is.
    const text = 'This is Baton’s in-chat view. It runs inside an MCP host (a chat app with the Baton MCP server connected). To browse a space here, open your hub’s web page instead.';
    gallery.showUnavailable(text);
    gallery.notify('No chat host: nothing to load here.');
  },
  onSlow: () => {
    gallery.showUnavailable('The chat host has not answered yet. It may still be starting.', { label: 'Retry', run: reload });
    gallery.notifyWithAction('No answer from the chat host yet.', 'Retry', reload);
  },
  onConnected: afterConnect,
  onFailed: (err) => {
    // Keep the shell; a connect failure is a state, not a reason to go blank.
    gallery.showUnavailable(`Baton could not connect to the chat host: ${errorText(err)}`, { label: 'Retry', run: reload });
    gallery.notifyWithAction(`Baton could not connect to the host: ${errorText(err)}`, 'Retry', reload, true);
  },
});
