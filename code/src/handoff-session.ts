/**
 * Picking the agent session a handoff brief is built from, shared by the CLI
 * (`baton handoff --from-session`) and the MCP server (`baton_publish` with `from_session`),
 * so both read the same sessions, fall back to the same imported bundles, and default to the
 * same receiving agent.
 */
import type { SessionBrief } from './brief.js';
import { bundleToRecord, listBundles, pickBundle } from './bundle.js';
import { findSessions, pickSession, readSession } from './session.js';
import type { SessionAgent, SessionRecord } from './session.js';

/**
 * The receiving agent a session handoff goes to when the sender named none: the other of
 * Claude Code and Codex (from Open Interpreter, a fork of Codex: Claude Code).
 */
export function defaultHandoffTarget(agent: SessionAgent): string {
  return agent === 'codex' || agent === 'open-interpreter' ? 'claude-code' : 'codex';
}

export interface HandoffSession {
  rec: SessionRecord;
  agent: SessionAgent;
  id: string;
  modified: number;
  fromBundle: boolean;
}

/** One line on what a session brief carries, for the sender after a handoff was saved or published. */
export function briefLine(brief: SessionBrief): string {
  return `  brief: ${brief.prompts_omitted ? 'prompts left out' : 'goal'}, ${brief.plan.length} plan step(s), ${brief.files.length} file(s), ${brief.failed.length} failing command(s), ${brief.questions.length} open question(s); ${brief.masked} secret(s) masked`;
}

/**
 * The session a handoff brief is built from: a session found in the local agent stores for
 * this checkout (or its worktrees), or — when none matches, e.g. on a machine with no session
 * store — a bundle registered with `baton import` in this repository.
 */
export async function sessionForHandoff(repo: string, root: string[], wanted: string): Promise<HandoffSession> {
  const sessions = await findSessions(root);
  let session;
  try {
    session = await pickSession(sessions, wanted, repo);
  } catch (err) {
    const imported = await listBundles(repo).catch(() => []);
    if (imported.length === 0) throw err;
    const bundle = pickBundle(imported, wanted);
    const rec = bundleToRecord(bundle, { root: repo });
    return { rec, agent: rec.agent, id: rec.id, modified: Date.parse(bundle.created_at) || Date.now(), fromBundle: true };
  }
  // OpenCode's database or Cline 4.x's could not be read here: its sessions were not (all) among those to pick from.
  for (const [agent, why] of Object.entries(sessions.unreadableBy ?? {})) if (agent !== session.agent) console.error(`warning: ${why}`);
  const rec = await readSession(session);
  return { rec, agent: session.agent, id: session.id, modified: session.modified, fromBundle: false };
}
