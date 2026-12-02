import { AGENT_FILES, endedHireSchema, isTerminal, temporaryHireSchema, type AgentRecord, type EndedHire, type Job } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonl } from '@openclaw-mind/memory';
import { join } from 'node:path';
import { layout, parse, withLock } from './store.js';

/** The job's temporary hires, as job records show them: a helper that no roster resident filled. */
const isHire = (a: AgentRecord): boolean => a.kind === 'helper' && !a.resident;

/**
 * The hires whose scope ended in this move of the job (ADR-0014). A finished job ends every hire. A phase-scoped hire ends
 * when the job leaves the phase it worked in. Parking for the user is not an end: the job comes back to the same phase.
 */
export function endingHires(before: Pick<Job, 'phase'>, after: Pick<Job, 'phase' | 'agents'>): AgentRecord[] {
  const hires = after.agents.filter(isHire);
  if (isTerminal(after.phase)) return hires;
  if (before.phase === after.phase || after.phase === 'need_human') return [];
  return hires.filter((a) => a.scope === 'phase' && a.phase === before.phase);
}

/** The archive of hires that have gone, one line each. Appends are idempotent: a hire is filed once per job. */
export function openHireArchive(home: string, now: () => Date = () => new Date()) {
  const file = join(layout(home).state, AGENT_FILES.hireArchive);
  const read = () => readJsonl(file, endedHireSchema);

  return {
    file,
    list: async (): Promise<EndedHire[]> => (await read()).items,

    /** Files the hires that ended in the move from `before` to `after`. Returns the ones newly filed. */
    async end(before: Pick<Job, 'phase'>, after: Pick<Job, 'id' | 'phase' | 'agents'>): Promise<EndedHire[]> {
      const ending = endingHires(before, after);
      if (ending.length === 0) return [];
      const endedBy = isTerminal(after.phase) ? ('job' as const) : ('phase' as const);
      return withLock(file, async () => {
        const filed = new Set((await read()).items.filter((h) => h.jobId === after.id).map((h) => h.id));
        const written: EndedHire[] = [];
        for (const a of ending.filter((x) => !filed.has(x.id))) {
          const hire = parse(
            temporaryHireSchema,
            { id: a.id, jobId: after.id, skills: a.skills, tier: a.tier, model: a.model, scope: a.scope, kind: 'hire' },
            `hire ${a.id}`,
          );
          written.push(await appendJsonl(file, endedHireSchema, { ...hire, endedAt: now().toISOString(), endedBy, endedAtPhase: endedBy === 'job' ? after.phase : before.phase }));
        }
        return written;
      });
    },
  };
}
