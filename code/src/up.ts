import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { HubClient } from './client.js';
import { startGateway } from './http.js';
import { loadOrCreateCert, parsePin, pinLabel } from './tls.js';

/**
 * `baton up`: one command that makes a space usable by a second person or machine.
 *
 * It starts a hub and the remote MCP gateway in this process, bound to the LAN (not
 * loopback), locks space creation behind a random admin token (so others on the LAN
 * cannot create spaces on it), creates a space the first time (and reuses it after),
 * and returns links that name the LAN address, so they work when pasted on another
 * machine: a browser invite, a `baton join` link, and an MCP endpoint a second agent
 * can add with nothing installed.
 *
 * With `tls`, both servers speak HTTPS with a certificate the hub makes for itself (kept
 * in `<data>/tls/`), and the links carry its SHA-256 fingerprint so the other machine's
 * client accepts that certificate and no other. See key_decisions 013.
 */

export interface UpOptions {
  /** Hub storage directory. Default ~/.baton/hub. */
  dataDir: string;
  /** Hub port. 0 picks a free one. Default 8787. */
  port?: number;
  /** MCP gateway port. 0 picks a free one. Default 8788. */
  mcpPort?: number;
  /** Interface to bind. Default 0.0.0.0 (every interface). A specific LAN address binds only that one. */
  host?: string;
  /** Address other machines should use in links. Default: the first LAN IPv4 address found. */
  publicHost?: string;
  /** Name of the space created on first run. */
  name?: string;
  /** Network interfaces, for tests. Default os.networkInterfaces(). */
  interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  /** Serve HTTPS with the hub's own self-signed certificate; clients pin its fingerprint. */
  tls?: boolean;
}

export interface UpState {
  space: { id: string; name: string };
  /** True when the space was created by this run, false when an earlier one was reused. */
  created: boolean;
  /** Hub URL for this machine. */
  localHub: string;
  /** Hub URL for other machines. */
  hub: string;
  /** MCP endpoint for other machines (remote mode: no install needed). */
  mcp: string;
  /** Write-access invite (web UI and `baton join`). */
  invite: string;
  /** Read-only invite. */
  readInvite: string;
  /** The write token, for building agent configs. */
  token: string;
  /** Every LAN address found, in preference order. */
  addresses: string[];
  dataDir: string;
  /** With `tls`: the certificate's SHA-256 fingerprint (`AB:CD:...`), its file, and whether this run made it. */
  tls?: { fingerprint: string; pin: string; certFile: string; created: boolean; renewed: boolean; expires: string };
  close: () => Promise<void>;
}

interface Saved {
  admin_token?: string;
  space_id?: string;
  space_name?: string;
  token?: string;
  read_token?: string;
}

/** Interface names that are usually not the LAN: VPN tunnels, container and VM bridges. */
const VIRTUAL = /^(utun|tun|tap|docker|br-|veth|vmnet|vboxnet|virbr|bridge|awdl|llw|gif|stf|anpi|ap\d|zt|tailscale|wg)/i;

/**
 * LAN IPv4 addresses, best first: physical-looking interfaces (en*, eth*, wl*) before
 * others, virtual ones (VPN, Docker, VMs) last. Loopback and link-local (169.254/16) are
 * never returned.
 */
export function lanAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string[] {
  const found: { address: string; rank: number; order: number }[] = [];
  let order = 0;
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      order++;
      if (info.internal || info.family !== 'IPv4' || info.address.startsWith('169.254.')) continue;
      const rank = /^(en|eth|wl)/i.test(name) ? 0 : VIRTUAL.test(name) ? 2 : 1;
      found.push({ address: info.address, rank, order });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return [...new Set(found.map((f) => f.address))];
}

function urlHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

/** A free TCP port on `host`, so links can name the port before the servers start. */
async function freePort(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, host, () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

async function readSaved(file: string): Promise<Saved> {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Saved) : {};
  } catch {
    return {};
  }
}

async function writeSaved(file: string, saved: Saved): Promise<void> {
  await writeFile(file, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
}

/**
 * The hub package. Installed from npm it is the `baton-hub` dependency; installed straight
 * from the repository (`npx -y github:<org>/baton#main`, see infra/git-install-prepare.mjs)
 * there is one package, the repository's root, which ships the hub's build beside this one.
 */
async function loadHub(): Promise<typeof import('baton-hub')> {
  try {
    return await import('baton-hub');
  } catch (err) {
    const missing = (err as { code?: string }).code === 'ERR_MODULE_NOT_FOUND' && /'baton-hub'/.test(String((err as Error).message));
    const beside = new URL('../../backend/dist/index.js', import.meta.url);
    if (!missing || !existsSync(beside)) throw err;
    return (await import(beside.href)) as typeof import('baton-hub');
  }
}

export async function up(opts: UpOptions): Promise<UpState> {
  // Loaded here, so the MCP server and the other CLI commands never pay for the hub.
  const { startHub } = await loadHub();
  const host = opts.host ?? '0.0.0.0';
  const wildcard = host === '0.0.0.0' || host === '::';
  const addresses = lanAddresses(opts.interfaces);
  const publicHost = opts.publicHost ?? (wildcard ? addresses[0] : host);
  if (!publicHost) {
    throw new Error('No LAN address found (no network?). Pass --public-host <address> to choose the one other machines should use.');
  }
  const localHost = wildcard ? '127.0.0.1' : host;
  const bindProbe = wildcard ? (host === '::' ? '::' : '0.0.0.0') : host;
  const port = opts.port === 0 ? await freePort(bindProbe) : (opts.port ?? 8787);
  const mcpPort = opts.mcpPort === 0 ? await freePort(bindProbe) : (opts.mcpPort ?? 8788);

  await mkdir(opts.dataDir, { recursive: true, mode: 0o700 });
  const stateFile = path.join(opts.dataDir, 'up.json');
  const saved = await readSaved(stateFile);
  if (!saved.admin_token) {
    saved.admin_token = `ba_${randomBytes(24).toString('hex')}`;
    await writeSaved(stateFile, saved);
  }

  let cert: Awaited<ReturnType<typeof loadOrCreateCert>> | undefined;
  if (opts.tls) {
    const names = [publicHost, ...addresses, localHost, '127.0.0.1', '::1', 'localhost', os.hostname()];
    cert = await loadOrCreateCert(path.join(opts.dataDir, 'tls'), names);
  }
  const pin = cert ? (parsePin(cert.fingerprint) as string) : undefined;
  const scheme = cert ? 'https' : 'http';
  const tlsFiles = cert ? { cert: cert.cert, key: cert.key } : undefined;

  const hubUrl = `${scheme}://${urlHost(publicHost)}:${port}`;
  const hub = await startHub({ dataDir: opts.dataDir, port, host, adminToken: saved.admin_token, publicUrl: hubUrl, tls: tlsFiles });
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  try {
    const localHub = `${scheme}://${urlHost(localHost)}:${hub.port}`;
    gateway = await startGateway({ hub: localHub, port: mcpPort, host, tls: tlsFiles, hubPin: pin });

    // Reuse the space from an earlier run when its token still works on this hub.
    let space: { id: string; name: string } | undefined;
    let created = false;
    if (saved.token) {
      try {
        const s = await new HubClient({ hub: localHub, token: saved.token, user: 'baton-up', agent: 'cli', machine: os.hostname(), ...(pin ? { pin } : {}) }).space();
        if (s.role === 'write') space = { id: s.space.id, name: s.space.name };
      } catch {
        space = undefined;
      }
    }
    if (!space) {
      const made = await HubClient.createSpace(localHub, opts.name ?? 'my space', saved.admin_token, undefined, pin);
      space = { id: made.space.id, name: made.space.name };
      saved.space_id = made.space.id;
      saved.space_name = made.space.name;
      saved.token = made.token;
      saved.read_token = made.read_token;
      created = true;
      await writeSaved(stateFile, saved);
    }
    const token = saved.token as string;
    const closeAll = async (): Promise<void> => {
      await gateway?.close();
      await hub.close();
    };
    return {
      space,
      created,
      localHub,
      hub: hubUrl,
      mcp: `${scheme}://${urlHost(publicHost)}:${gateway.port}/mcp`,
      invite: `${hubUrl}/#t=${token}`,
      readInvite: saved.read_token ? `${hubUrl}/#t=${saved.read_token}` : '',
      token,
      addresses,
      dataDir: opts.dataDir,
      ...(cert && pin
        ? {
            tls: {
              fingerprint: cert.fingerprint,
              pin: pinLabel(pin),
              certFile: path.join(opts.dataDir, 'tls', 'cert.pem'),
              created: cert.created,
              renewed: cert.renewed,
              expires: cert.notAfter.toISOString(),
            },
          }
        : {}),
      close: closeAll,
    };
  } catch (err) {
    await gateway?.close().catch(() => {});
    await hub.close().catch(() => {});
    throw err;
  }
}

/**
 * What a second machine runs to connect its agent with nothing installed (remote MCP
 * gateway). `who` is the name that machine's person should appear under.
 *
 * With TLS the zero-install snippets are not offered: an agent host would refuse the
 * self-signed certificate, and it has no way to pin one. The second machine runs
 * `baton join ... --pin ...` (the `cli` line) and connects its agent to its own
 * `baton-mcp`, which reads the pin from the config `baton join` wrote.
 */
export function joinSnippets(
  state: Pick<UpState, 'mcp' | 'token' | 'invite'> & { tls?: Pick<NonNullable<UpState['tls']>, 'pin'> },
  who: string,
): { claudeCode: string; codex: string; json: string; cli: string } {
  const user = who.replace(/[^\w.@-]/g, '') || 'teammate';
  if (state.tls) {
    return {
      claudeCode: 'claude mcp add baton -- baton-mcp --agent claude-code',
      codex: ['[mcp_servers.baton]', 'command = "baton-mcp"', 'args = ["--agent", "codex"]'].join('\n'),
      json: JSON.stringify({ mcpServers: { baton: { command: 'baton-mcp', args: ['--agent', 'claude-code'] } } }, null, 2),
      cli: `baton join ${state.invite} --user ${user} --pin ${state.tls.pin}`,
    };
  }
  const headers = { Authorization: `Bearer ${state.token}`, 'X-Baton-User': user, 'X-Baton-Agent': 'claude-code' };
  return {
    // The agent header too: without it the gateway records the agent (and machine) as "remote".
    claudeCode: `claude mcp add --transport http baton ${state.mcp} --header "Authorization: Bearer ${state.token}" --header "X-Baton-User: ${user}" --header "X-Baton-Agent: claude-code"`,
    codex: [
      '[mcp_servers.baton]',
      `url = "${state.mcp}"`,
      `http_headers = { "Authorization" = "Bearer ${state.token}", "X-Baton-User" = "${user}", "X-Baton-Agent" = "codex" }`,
    ].join('\n'),
    json: JSON.stringify({ mcpServers: { baton: { type: 'http', url: state.mcp, headers } } }, null, 2),
    cli: `baton join ${state.invite} --user ${user}`,
  };
}
