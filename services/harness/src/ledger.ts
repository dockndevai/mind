import { PARK_KINDS, type AgentRecord, type Job, type LedgerEntry, type LedgerOutcome } from '@openclaw-mind/contracts';

/**
 * How one agent's part in a finished job is classified for the ledger.
 * - failed: its process failed, vanished, or its deliverable never passed the check.
 * - plan_rejected: the planner, when plan review failed a plan at least once.
 * - escalated: the job went to the user, or the user stopped it, while this agent's phase was open.
 * - completed: everything else.
 */
export function outcomeFor(agent: AgentRecord, job: Job): LedgerOutcome {
  if (agent.status === 'failed' || agent.status === 'lost') return 'failed';
  if (agent.role === 'planner' && job.planRejections > 0) return 'plan_rejected';
  if (agent.status === 'stopped' || job.history.some((h) => h.to === 'need_human' && h.from === agent.phase && h.event !== 'human_answer' && escalates(h.note))) return 'escalated';
  return 'completed';
}

/** Parks that are not the agent's doing: a hold the user asked for, one another job caused, or a question about the user's own checkout. */
const NOT_ESCALATIONS = new Set(['plan_hold', 'parallel_overlap', 'dirty_checkout', 'checkout_blocked', 'push_approval']);

/** A park the agent's phase caused the user to be asked about. */
const escalates = (note: string | undefined): boolean => {
  const kind = note?.split(':')[0];
  return kind !== undefined && kind in PARK_KINDS && !NOT_ESCALATIONS.has(kind);
};

/** One ledger entry per agent. A helper is filed under the id of the agent that filled its seat, so hiring can find its record. */
export function ledgerEntries(job: Job, at: string): LedgerEntry[] {
  return job.agents.map((a) => ({
    ts: at,
    job: job.id,
    project: job.project,
    type: job.type,
    outcome: outcomeFor(a, job),
    planRounds: job.planRounds,
    role: a.kind === 'helper' ? a.id : a.role,
    kind: a.kind,
    model: a.model,
    skills: a.skills,
    scope: a.scope,
    outputLines: a.outputLines ?? 0,
    skillsUsed: a.skillsUsed,
  }));
}
