import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

/**
 * A minimal MCP Apps host for tests: renders the Baton gallery in a sandboxed
 * iframe and forwards its tool calls to the test server's /tool endpoint,
 * which relays them to a real baton-mcp process.
 */

interface HostState {
  initialized: boolean;
  calls: string[];
  messages: unknown[];
  context: unknown[];
  links: string[];
}

const state: HostState = { initialized: false, calls: [], messages: [], context: [], links: [] };
(window as unknown as { __host: HostState }).__host = state;

async function callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<any> {
  state.calls.push(params.name);
  const res = await fetch('/tool', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

// Scripts only: no same-origin access, no forms, no popups, no top navigation.
const iframe = document.createElement('iframe');
iframe.setAttribute('sandbox', 'allow-scripts');
iframe.style.cssText = 'width: 900px; height: 580px; border: 1px solid #ccc; border-radius: 10px';
document.body.append(iframe);

const bridge = new AppBridge(null, { name: 'baton-test-host', version: '0.0.0' }, { serverTools: {}, openLinks: {}, logging: {} });
bridge.oncalltool = (params) => callTool(params);
bridge.onmessage = async (params) => {
  state.messages.push(params);
  return {};
};
bridge.onupdatemodelcontext = async (params) => {
  state.context.push(params);
  return {};
};
bridge.onopenlink = async ({ url }) => {
  state.links.push(url);
  return {};
};
bridge.oninitialized = () => {
  state.initialized = true;
  // What a chat host does after the model calls the tool: hand the result to the view.
  void callTool({ name: 'baton_gallery', arguments: {} }).then((result) => bridge.sendToolResult(result));
};

// `?silent` simulates a host that never answers the view's handshake.
const silent = new URLSearchParams(location.search).has('silent');
if (!silent) {
  // Listen before the view loads so its initialize request is not missed.
  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
  // Set after connecting (the bridge notifies the view of context changes) and before the view loads.
  let context: Parameters<AppBridge['setHostContext']>[0] = {
    theme: 'dark',
    displayMode: 'inline',
    styles: { variables: { '--color-background-primary': '#101014', '--color-text-primary': '#f5f5f5' } },
    containerDimensions: { maxHeight: 540, maxWidth: 900 },
  };
  bridge.setHostContext(context);
  // Tests change the context like a real host does: the bridge sends the view a
  // notification carrying only the fields that changed.
  (window as unknown as { __setContext: (patch: typeof context) => void }).__setContext = (patch) => {
    context = { ...context, ...patch };
    bridge.setHostContext(context);
  };
  // Tests hand the view a result directly, like a host passing on a failed call.
  (window as unknown as { __sendResult: (result: Parameters<AppBridge['sendToolResult']>[0]) => void }).__sendResult = (result) => {
    void bridge.sendToolResult(result);
  };
}
iframe.srcdoc = await (await fetch('/mcp-app.html')).text();
