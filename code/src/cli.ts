#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HubClient, HubError } from './client.js';
import type { ArtifactEvent } from 'baton-protocol';
import type { ArtifactMeta } from './client.js';
import { configPath, loadConfig, parseInvite, writeConfigFile } from './config.js';
import { artifactLine, humanSize, readUpload, whoLabel } from './server.js';
import { SseParser } from './sse.js';
import { VERSION } from './version.js';

const HELP = [
  `baton ${VERSION}: pass artifacts between users, agents and machines`,
  '',
  'Usage: baton <command> [options]',
  '',
  'Setup',
  '  init [name]            create a space on the hub and save it as your default',
  '  join <invite-url>      join a space someone invited you to',
  '  whoami                 show the space, your identity and its members',
  '  mcp-config             print the MCP client config snippet for this machine',
  '                         [--client claude-code|codex|cursor|vscode] [--agent NAME] [--remote https://host/mcp]',
  '',
  'Artifacts',
  '  push <file>            publish a file          [--name N] [--to WHO] [-m MSG] [-t TAG]...',
  '  pull <name|id>         print an artifact, or save it with -o FILE [--version N] [-f]',
  '  ls [search]            list artifacts          [--prefix P] [-t TAG] [--to WHO] [--all-versions]',
  '  history <name>         list the versions of an artifact',
  '  inbox                  open handoffs addressed to you [--wait SECONDS]',
  '  ack <id> [note]        acknowledge a handoff',
  '  share <id>             create a public read-only link [--revoke]',
  '  rm <id>                delete one artifact version',
  '  watch                  follow the space live: publishes, pickups and deletes [--json]',
  '',
  'Global options',
  '  --hub URL  --token T  --user U  --agent A  --machine M  --json  -h, --help',
  '',
  `Config file: ${configPath()} (override with BATON_CONFIG).`,
  'Environment: BATON_HUB, BATON_TOKEN, BATON_USER, BATON_AGENT, BATON_MACHINE.',
].join('\n');

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    hub: { type: 'string' },
    token: { type: 'string' },
    user: { type: 'string' },
    agent: { type: 'string' },
    machine: { type: 'string' },
    name: { type: 'string', short: 'n' },
    to: { type: 'string' },
    message: { type: 'string', short: 'm' },
    tag: { type: 'string', short: 't', multiple: true },
    out: { type: 'string', short: 'o' },
    version: { type: 'string' },
    prefix: { type: 'string' },
    wait: { type: 'string' },
    'all-versions': { type: 'boolean' },
    revoke: { type: 'boolean' },
    remote: { type: 'string' },
    client: { type: 'string' },
    force: { type: 'boolean', short: 'f' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

function need(value: string | undefined, what: string): string {
  if (!value) throw new Error(`Missing ${what}. Run \`baton --help\` for usage.`);
  return value;
}

function isText(data: Buffer): boolean {
  if (data.subarray(0, 8192).includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

function show(data: unknown, text: string): void {
  console.log(values.json ? JSON.stringify(data, null, 2) : text);
}

function lines(artifacts: ArtifactMeta[], empty: string): string {
  return artifacts.length === 0 ? empty : artifacts.map(artifactLine).join('\n');
}

/** Identity flags that were given explicitly, for saving into the config file. */
function givenIdentity(): { user?: string; agent?: string; machine?: string } {
  const who: { user?: string; agent?: string; machine?: string } = {};
  if (values.user) who.user = values.user;
  if (values.agent) who.agent = values.agent;
  if (values.machine) who.machine = values.machine;
  return who;
}

async function client(extra: { hub?: string; token?: string } = {}): Promise<HubClient> {
  const cfg = await loadConfig({
    hub: extra.hub ?? values.hub,
    token: extra.token ?? values.token,
    user: values.user,
    agent: values.agent,
    machine: values.machine,
  });
  // A person typing commands is not an agent; label them as the CLI unless told otherwise.
  if (cfg.agent === 'unknown') cfg.agent = 'cli';
  return new HubClient(cfg);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = positionals;
  if (!cmd || cmd === 'help' || values.help) {
    console.log(HELP);
    return;
  }

  switch (cmd) {
    case 'version': {
      console.log(VERSION);
      return;
    }

    case 'init': {
      const cfg = await loadConfig({ hub: values.hub });
      const made = await HubClient.createSpace(cfg.hub, values.name ?? rest[0] ?? 'my space', process.env.BATON_ADMIN_TOKEN);
      const file = await writeConfigFile({ hub: cfg.hub, token: made.token, ...givenIdentity() });
      show(
        made,
        [
          `Created space "${made.space.name}" (${made.space.id}) on ${cfg.hub}`,
          `Saved as your default space in ${file}`,
          '',
          'Invite teammates and other machines (this link grants write access, treat it like a password):',
          `  ${made.invite_url}`,
          'Read-only invite:',
          `  ${made.read_invite_url}`,
          '',
          'On another machine: baton join <invite-url>',
        ].join('\n'),
      );
      return;
    }

    case 'join': {
      const invite = parseInvite(need(rest[0], 'invite URL'));
      if (!invite) throw new Error('That does not look like a Baton invite link (expected https://hub.example/#t=...).');
      const hub = values.hub ?? invite.hub;
      // Verify before saving, so a bad link never replaces a working config.
      const s = await (await client({ hub, token: invite.token })).space();
      const file = await writeConfigFile({ hub, token: invite.token, ...givenIdentity() });
      show(s, `Joined space "${s.space.name}" (${s.space.id}) on ${hub} as ${whoLabel(s.you)}, access: ${s.role}\nSaved to ${file}`);
      return;
    }

    case 'whoami': {
      const s = await (await client()).space();
      const members = s.members.slice(0, 30).map((m) => `  ${whoLabel(m.who)}  last seen ${m.last_seen}  published ${m.published}`);
      show(
        s,
        [
          `Space "${s.space.name}" (${s.space.id}) on ${s.hub}, access: ${s.role}`,
          `You are ${whoLabel(s.you)}`,
          `${s.stats.artifacts} artifact(s), ${s.stats.versions} version(s), ${humanSize(s.stats.bytes)}; ${s.stats.users} user(s), ${s.stats.agents} agent(s), ${s.stats.machines} machine(s)`,
          members.length > 0 ? `Members:\n${members.join('\n')}` : 'No members yet.',
        ].join('\n'),
      );
      return;
    }

    case 'mcp-config': {
      const entry = fileURLToPath(new URL('./mcp.js', import.meta.url));
      const target = values.client ?? 'claude-code';
      if (!['claude-code', 'codex', 'cursor', 'vscode'].includes(target)) {
        throw new Error(`Unknown --client "${target}". Use claude-code, codex, cursor or vscode.`);
      }
      // The agent label defaults to the client, so handoffs can be addressed to it by name.
      const agent = values.agent ?? target;
      if (values.remote) {
        const cfg = await loadConfig({ user: values.user, machine: values.machine });
        // The token is referenced as an environment variable, never written into the snippet.
        const headers = {
          Authorization: 'Bearer ${BATON_TOKEN}',
          'X-Baton-User': encodeURIComponent(cfg.user),
          'X-Baton-Agent': encodeURIComponent(agent),
          'X-Baton-Machine': encodeURIComponent(cfg.machine),
        };
        console.log(JSON.stringify({ mcpServers: { baton: { type: 'http', url: values.remote, headers } } }, null, 2));
        return;
      }
      // No secrets here: the MCP server reads the token from the config file written by init/join.
      const args = [entry, '--agent', agent];
      // The snippet goes to stdout; where to put it goes to stderr, so the output can be piped into a file.
      if (target === 'codex') {
        console.log(`[mcp_servers.baton]\ncommand = "node"\nargs = ${JSON.stringify(args)}`);
        console.error('Add this to ~/.codex/config.toml');
      } else if (target === 'vscode') {
        console.log(JSON.stringify({ servers: { baton: { type: 'stdio', command: 'node', args } } }, null, 2));
        console.error('Save this as .vscode/mcp.json in your workspace (or merge it into the existing file)');
      } else {
        console.log(JSON.stringify({ mcpServers: { baton: { command: 'node', args } } }, null, 2));
        console.error(
          target === 'cursor'
            ? 'Save this as .cursor/mcp.json in your project, or ~/.cursor/mcp.json for all projects'
            : `Save this as .mcp.json in your project, or run: claude mcp add baton -- node ${args.join(' ')}`,
        );
      }
      return;
    }

    case 'push': {
      const file = path.resolve(need(rest[0], 'file to push'));
      const c = await client();
      const data = await readUpload(file, c);
      const text = isText(data);
      const res = await c.publish({
        name: values.name ?? path.basename(file),
        content: text ? data.toString('utf8') : undefined,
        content_base64: text ? undefined : data.toString('base64'),
        to: values.to,
        message: values.message,
        tags: values.tag,
      });
      show(res, `${res.unchanged ? 'Unchanged (identical to the latest version)' : 'Published'}: ${artifactLine(res.artifact)}`);
      return;
    }

    case 'pull': {
      const ref = need(rest[0], 'artifact name or id');
      const version = values.version === undefined ? undefined : Number(values.version);
      if (version !== undefined && !Number.isInteger(version)) throw new Error('--version must be an integer.');
      const c = await client();
      if (values.out) {
        const meta = await c.fetchRef(ref, version);
        const dest = path.resolve(values.out);
        if (existsSync(dest) && !values.force) throw new Error(`${dest} already exists. Pass -f to replace it.`);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, await c.raw(meta.id));
        show({ artifact: meta, saved_to: dest }, `Saved ${meta.name} v${meta.version} (${humanSize(meta.size)}) to ${dest}`);
        return;
      }
      const a = await c.fetchRef(ref, version, { content: true, max_bytes: 8 * 1024 * 1024 });
      if (!a.text) throw new Error(`${a.name} is binary (${a.mime}). Use -o FILE to save it.`);
      if (values.json) console.log(JSON.stringify(a, null, 2));
      else process.stdout.write(a.content ?? '');
      return;
    }

    case 'ls': {
      const res = await (await client()).list({
        q: rest.join(' ') || undefined,
        prefix: values.prefix,
        tag: values.tag?.[0],
        to: values.to,
        all_versions: values['all-versions'],
        limit: 100,
      });
      show(res, lines(res.artifacts, 'No artifacts match.'));
      return;
    }

    case 'history': {
      const name = need(rest[0], 'artifact name');
      const versions = await (await client()).history(name);
      show({ versions }, lines(versions, `No artifact named "${name}".`));
      return;
    }

    case 'inbox': {
      const wait = Math.min(Math.max(Number(values.wait ?? 0) || 0, 0), 30);
      const res = await (await client()).inbox(wait);
      show(res, lines(res.artifacts, `Inbox is empty for ${whoLabel(res.you)}.`));
      return;
    }

    case 'ack': {
      const a = await (await client()).ack(need(rest[0], 'artifact id'), rest.slice(1).join(' ') || undefined);
      show({ artifact: a }, `Acknowledged: ${artifactLine(a)}`);
      return;
    }

    case 'share': {
      const id = need(rest[0], 'artifact id');
      const c = await client();
      if (values.revoke) {
        const a = await c.unshare(id);
        show({ artifact: a }, `Public link revoked: ${artifactLine(a)}`);
        return;
      }
      const res = await c.share(id);
      show(res, `Public link (anyone with it can read this artifact): ${res.url}`);
      return;
    }

    case 'rm': {
      const res = await (await client()).remove(need(rest[0], 'artifact id'));
      show(res, `Deleted ${res.name} v${res.version} (${res.deleted}).`);
      return;
    }

    case 'watch': {
      const cfg = await loadConfig({
        hub: values.hub,
        token: values.token,
        user: values.user,
        agent: values.agent ?? 'cli',
        machine: values.machine,
      });
      if (!cfg.token) throw new Error('No space token configured. Run `baton join <invite-url>` or set BATON_TOKEN.');
      const c = new HubClient(cfg);
      const s = await c.space();
      console.error(`Watching "${s.space.name}" on ${cfg.hub} as ${whoLabel(s.you)}. Ctrl-C to stop.`);
      console.error(`${s.stats.artifacts} artifact(s), ${s.stats.versions} version(s) so far.\n`);
      const headers: Record<string, string> = {
        authorization: `Bearer ${cfg.token}`,
        'x-baton-user': encodeURIComponent(cfg.user),
        'x-baton-agent': encodeURIComponent(cfg.agent),
        'x-baton-machine': encodeURIComponent(cfg.machine),
      };
      // Reconnect whenever the stream drops, so a laptop sleeping or a hub restart is not fatal.
      for (;;) {
        try {
          const res = await fetch(`${cfg.hub}/v1/events`, { headers });
          if (!res.ok || !res.body) throw new Error(`the hub answered ${res.status}`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          const parser = new SseParser();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
              const event = frame.event;
              if (event !== 'published' && event !== 'acked' && event !== 'deleted') continue;
              try {
                const payload = JSON.parse(frame.data) as ArtifactEvent;
                const a = payload.artifact;
                if (values.json) console.log(JSON.stringify({ event, seq: payload.seq, artifact: a }));
                else {
                  const prefix = event === 'published' ? '+' : event === 'acked' ? '✓' : '-';
                  console.log(`${new Date().toLocaleTimeString()} ${prefix} ${artifactLine(a)}`);
                }
              } catch {
                // Ignore frames we cannot parse; keep the stream alive.
              }
            }
          }
        } catch (err) {
          console.error(`baton: ${err instanceof Error ? err.message : String(err)}; reconnecting in 3s`);
          await new Promise((resolve) => setTimeout(resolve, 3000));
          continue;
        }
        // A cleanly closed stream (hub restart, laptop sleep) gets a short pause, not a hot loop.
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    default:
      throw new Error(`Unknown command "${cmd}". Run \`baton --help\` for usage.`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof HubError ? `${err.message} (${err.code})` : err instanceof Error ? err.message : String(err);
  console.error(`baton: ${message}`);
  process.exitCode = 1;
});
