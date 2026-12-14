#!/usr/bin/env node
// Seed a hub with a demo space: three identities (two people and a CI box,
// three different agents, three machines) handing sample artifacts to each other.
//
//   npm run build && node data/seed.mjs [hub-url]
//
// Prints the invite link for the new space. Open it in a browser to see the gallery.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HubClient } from '../code/dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const hub = (process.argv[2] ?? process.env.BATON_HUB ?? 'http://127.0.0.1:8787').replace(/[/]+$/, '');
const sample = (file) => readFile(path.join(here, 'samples', file), 'utf8');

const made = await HubClient.createSpace(hub, 'demo: auth refactor', process.env.BATON_ADMIN_TOKEN);
const as = (user, agent, machine) => new HubClient({ hub, token: made.token, user, agent, machine });
const alice = as('alice', 'claude-code', 'alice-mbp');
const bob = as('bob', 'codex', 'bob-linux');
const ci = as('ci', 'cursor', 'build-01');

const plan = await alice.publish({
  name: 'plans/auth-refactor.md',
  content: await sample('plans/auth-refactor.md'),
  to: 'bob',
  message: 'Plan for the session store move. Can you take steps 1 and 2?',
  tags: ['plan', 'auth'],
});
await bob.ack(plan.artifact.id, 'On it, starting with step 1.');

await bob.publish({
  name: 'review/session-store.diff',
  content: await sample('review/session-store.diff'),
  to: 'alice/claude-code',
  message: 'Step 1 is done. Please review before I touch the middleware.',
  tags: ['review', 'auth'],
  parent: plan.artifact.id,
});

await ci.publish({
  name: 'results/bench.csv',
  content: await sample('results/bench.csv'),
  to: '*',
  message: 'Nightly benchmark: memory vs redis session store.',
  tags: ['bench'],
});
await ci.publish({
  name: 'results/bench.json',
  content: await sample('results/bench.json'),
  tags: ['bench'],
});

const overview = await alice.space();
console.log(`Seeded space "${made.space.name}" (${made.space.id}) on ${hub}`);
console.log(`  ${overview.stats.artifacts} artifacts from ${overview.stats.users} users, ${overview.stats.agents} agents, ${overview.stats.machines} machines`);
console.log('Invite link (grants write access, treat it like a password):');
console.log(`  ${made.invite_url}`);
