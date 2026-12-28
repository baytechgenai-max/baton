#!/usr/bin/env node
import { HubClient } from './client.js';
import { hubConfigured, loadConfig } from './config.js';
import { startGateway } from './http.js';
import { buildServer } from './server.js';
import { STDIO_EXIT_GRACE_MS, createStdioTransport } from './stdio.js';
import { onShutdown } from './shutdown.js';
import { VERSION } from './version.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    [
      `baton-mcp ${VERSION}: Baton MCP server`,
      '',
      'Local (stdio, the default):',
      '  baton-mcp [--agent claude-code] [--user alice] [--machine laptop] [--hub URL] [--token TOKEN]',
      '  Configuration is read from flags, then BATON_HUB / BATON_TOKEN / BATON_USER / BATON_AGENT / BATON_MACHINE,',
      '  then ~/.baton/config.json (written by `baton join <invite-url>`).',
      '',
      'Remote (Streamable HTTP):',
      '  baton-mcp --http [--port 8788] [--host 127.0.0.1] [--hub URL]',
      '  Serves the MCP endpoint at /mcp. Clients send their own space token as "Authorization: Bearer <token>"',
      '  and identify themselves with X-Baton-User / X-Baton-Agent / X-Baton-Machine headers',
      '  (or ?user=&agent=&machine= on the URL). Local file paths are disabled in this mode.',
    ].join('\n'),
  );
  process.exit(0);
}

const cfg = await loadConfig({
  hub: arg('hub'),
  token: arg('token'),
  user: arg('user'),
  agent: arg('agent'),
  machine: arg('machine'),
});

if (process.argv.includes('--http')) {
  const host = arg('host') ?? process.env.BATON_MCP_HOST ?? '127.0.0.1';
  const rawPort = arg('port') ?? process.env.BATON_MCP_PORT ?? '8788';
  let gateway: Awaited<ReturnType<typeof startGateway>>;
  try {
    if (!/^\d+$/.test(rawPort.trim())) throw new Error(`Not a port: ${rawPort} (a whole number from 0 to 65535).`);
    gateway = await startGateway({ hub: cfg.hub, port: Number(rawPort.trim()), host });
  } catch (err) {
    // A bad port, a port already in use or a host this machine does not have: one line, no stack trace.
    console.error(`baton-mcp: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  console.error(`baton-mcp ${VERSION} serving MCP over HTTP at ${gateway.url} -> hub ${cfg.hub}`);
  if (host === '127.0.0.1' || host === 'localhost') {
    console.error('  bound to loopback; pass --host 0.0.0.0 to accept other machines (and put it behind HTTPS)');
  }
  // Ctrl+C, SIGTERM, and on Windows Ctrl+Break and closing the console.
  onShutdown(gateway.close, { log: (line) => console.error(`baton-mcp: ${line}`) });
} else {
  // No hub set up: handoffs between agents on this machine are read from the repository (.git/baton), as `baton resume` does.
  const local = !(await hubConfigured({ hub: arg('hub'), token: arg('token') }));
  const server = buildServer(new HubClient(cfg), { local });
  const framed = createStdioTransport();
  await server.connect(framed.transport);
  framed.start();
  // MCP's stdio binding: a server exits promptly once its host closes stdin (or its stdout
  // goes away). Tool calls still in flight are abandoned by the SDK; they may be waiting on
  // the hub (baton_inbox long-polls up to 30 s), which would otherwise keep this process
  // alive after the host is gone.
  let leaving = false;
  server.server.onclose = () => {
    if (leaving) return;
    leaving = true;
    const timer = setTimeout(() => process.exit(0), STDIO_EXIT_GRACE_MS);
    timer.unref();
  };
  // stdout carries the protocol; diagnostics go to stderr.
  console.error(
    `baton-mcp ${VERSION} ready: ${cfg.user}/${cfg.agent}@${cfg.machine} -> ${local ? 'no hub set up: handoffs are read from the repository (.git/baton)' : `${cfg.hub}${cfg.token ? '' : ' (no token configured)'}`}`,
  );
}
