#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { startHub } from './server.js';
import { onShutdown } from './shutdown.js';
import { VERSION } from './version.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    [
      `baton-hub ${VERSION}`,
      '',
      'Usage: baton-hub [--port 8787] [--host 127.0.0.1] [--data <dir>]',
      '',
      'Environment:',
      '  PORT / BATON_PORT    port to listen on (default 8787)',
      '  BATON_HOST           interface to bind (default 127.0.0.1; use 0.0.0.0 for other machines)',
      '  BATON_DATA_DIR       storage directory (default ~/.baton/hub)',
      '  BATON_ADMIN_TOKEN    if set, creating spaces requires this token',
      '  BATON_PUBLIC_URL     external base URL used in invite and share links',
      '  BATON_WRITES_PER_MINUTE  write rate limit per space (default 300)',
      '  BATON_MAX_ARTIFACT_BYTES max size of one artifact (default 25 MB)',
      '  BATON_MAX_SPACE_BYTES    max total artifact bytes per space (default 1 GB)',
      '  BATON_VERSIONS_PER_NAME  live versions kept per name, 0 for unlimited (default 100)',
      '  BATON_FSYNC=1            flush each write to disk before acknowledging it (power-loss safe, slower)',
      '  BATON_STOP_TIMEOUT_MS    on SIGINT/SIGTERM, exit with code 1 if stopping takes longer (default 8000;',
      '                           open requests get the first 5/8 of it before their connections are cut)',
    ].join('\n'),
  );
  process.exit(0);
}

const dataDir = path.resolve(arg('data') ?? process.env.BATON_DATA_DIR ?? path.join(os.homedir(), '.baton', 'hub'));
const port = Number(arg('port') ?? process.env.PORT ?? process.env.BATON_PORT ?? 8787);
const host = arg('host') ?? process.env.BATON_HOST ?? '127.0.0.1';

function numericEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

// How long a stop may take. The default 8 s fits inside Windows' 10 s console-close window;
// a service manager with a longer stop timeout, or a slow disk, can allow more.
const stopTimeoutMs = numericEnv('BATON_STOP_TIMEOUT_MS') ?? 8000;

const hub = await startHub({
  dataDir,
  port,
  host,
  adminToken: process.env.BATON_ADMIN_TOKEN || undefined,
  publicUrl: process.env.BATON_PUBLIC_URL || undefined,
  writesPerMinute: numericEnv('BATON_WRITES_PER_MINUTE'),
  fsync: process.env.BATON_FSYNC === '1' || process.env.BATON_FSYNC === 'true',
  // 5 s at the default: in-flight requests finish, then the writes they started reach the disk.
  timeouts: { closeGraceMs: Math.round((stopTimeoutMs * 5) / 8) },
  // Only keys that are set, so defaults are never replaced by undefined.
  limits: {
    maxArtifactBytes: numericEnv('BATON_MAX_ARTIFACT_BYTES'),
    maxSpaceBytes: numericEnv('BATON_MAX_SPACE_BYTES'),
    versionsPerName: numericEnv('BATON_VERSIONS_PER_NAME'),
  },
});

console.log(`baton-hub ${VERSION} listening on ${hub.url}`);
console.log(`  data:    ${dataDir}`);
console.log(`  spaces:  ${hub.store.spaceCount()}`);
if (hub.store.durable) console.log('  fsync:   on (each write is flushed before it is acknowledged)');
console.log(`  signup:  ${process.env.BATON_ADMIN_TOKEN ? 'admin token required' : 'open (set BATON_ADMIN_TOKEN to lock)'}`);
if (host === '127.0.0.1' || host === 'localhost') {
  console.log('  note:    bound to loopback; pass --host 0.0.0.0 to accept other machines');
}

// Ctrl+C, SIGTERM, and on Windows Ctrl+Break and closing the console: drain writes, then exit.
onShutdown(hub.close, { timeoutMs: stopTimeoutMs, log: (line) => console.log(`baton-hub: ${line}`) });
