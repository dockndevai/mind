import type { OfficeAgent, OfficeSnapshot } from '@openclaw-mind/contracts';

export type OfficeChange =
  | { kind: 'arrive'; agent: OfficeAgent }
  | { kind: 'update'; agent: OfficeAgent }
  | { kind: 'leave'; agentId: string };

const sameLook = (a: OfficeAgent, b: OfficeAgent): boolean =>
  a.status === b.status && a.activity === b.activity && a.jobId === b.jobId && a.name === b.name && a.role === b.role;

/**
 * What changed between two consecutive snapshots, keyed by agent id.
 * Leaves come first so a freed desk can be taken by an arrival in the same step.
 * An agent that is already `done` the first time it is seen never entered the room, so it does not arrive.
 */
export function diffSnapshots(prev: OfficeSnapshot | null, next: OfficeSnapshot): OfficeChange[] {
  const before = new Map((prev?.agents ?? []).map((a) => [a.id, a]));
  const after = new Map(next.agents.map((a) => [a.id, a]));
  const changes: OfficeChange[] = [];
  for (const id of before.keys()) if (!after.has(id)) changes.push({ kind: 'leave', agentId: id });
  for (const agent of after.values()) {
    const was = before.get(agent.id);
    if (!was) {
      if (agent.status !== 'done') changes.push({ kind: 'arrive', agent });
    } else if (!sameLook(was, agent)) {
      changes.push({ kind: 'update', agent });
    }
  }
  return changes;
}
