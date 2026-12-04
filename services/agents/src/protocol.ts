import type { TeamManifest } from '@openclaw-mind/contracts';

/**
 * The instructions every team member receives. Paths are relative to MIND home.
 * Pass `agentId` to address the reader by name and point at their own inbox.
 */
export function renderTeamProtocol(manifest: TeamManifest, agentId?: string): string {
  const a2a = `state/jobs/${manifest.jobId}/a2a`;
  const roster = manifest.members.map((m) => `${m.id} (${m.role})`).join(', ');
  const me = agentId ?? '<your id>';
  return [
    `# Team protocol for job ${manifest.jobId}`,
    '',
    ...(agentId === undefined ? [] : [`You are ${agentId}.`]),
    `Team: ${roster}.`,
    `Lead: ${manifest.lead}. The builder leads by default. Follow the lead's assignments, and tell the lead when you disagree instead of changing a teammate's work.`,
    '',
    `Messages are append-only JSON lines under ${a2a}/. This team is the only one you can reach.`,
    `- Read your inbox: ${a2a}/inbox/${me}.jsonl. Read it at the start of each phase and before you hand over.`,
    `- Read the discussion: ${a2a}/discussion.jsonl, at the same times. The orchestrator posts updates to the brief there.`,
    '- Message a teammate: send a TeamChat to their id.',
    `- Tell everyone: post to ${a2a}/discussion.jsonl.`,
    '- Ask the user: send a NeedHuman message to harness and wait for a HumanAnswer. Do not ask the user yourself.',
    `- Report progress: append one Progress line to ${a2a}/inbox/harness.jsonl, as {"id":"<12 hex characters>","type":"Progress","from":"${me}","to":"harness","jobId":"${manifest.jobId}","ts":"<ISO time>","payload":{"status":"working","text":"<one short line>"}}. The user is kept posted from these lines, so post one at each real milestone (a piece of the work done, tests passing, a decision made) and no more often than every few minutes. Never post for a routine step.`,
    '- When you are stuck and cannot go on without help, post a Progress line with "status":"blocked" and what you need. It reaches the user at once, so use it only for a real blocker, and send NeedHuman too if only the user can answer.',
    '- A Teardown message means stop and hand over what you have.',
  ].join('\n');
}
