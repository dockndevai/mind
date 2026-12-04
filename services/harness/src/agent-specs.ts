import { PHASE_SPECS, type AgentPhase, type AgentRecord, type Job, type Resident, type TierModels } from '@openclaw-mind/contracts';
import type { SeatDecision } from '@openclaw-mind/agents';
import { join } from 'node:path';
import { paths } from './files.js';
import { chooseModel } from './tiers.js';

/** Who is about to run, and where. Becomes an `AgentRecord` once the agent starts. */
export interface AgentSpec {
  id: string;
  role: string;
  kind: 'phase' | 'helper';
  phase: AgentPhase;
  tier: AgentRecord['tier'];
  model: string;
  modelNote?: string;
  scope: 'phase' | 'job';
  skills: string[];
  skillsUsed: string[];
  feeds?: 'builder';
  resident?: Resident;
  branch: string;
  worktree: string;
  /** The ref the worktree is cut from on first use. */
  baseFrom: string;
  /** Absolute files in the job directory this agent writes. */
  deliverables: string[];
}

export const branchFor = (job: Pick<Job, 'id'>, agentId: string): string => `mind/${job.id}/${agentId}`;

const slug = (s: string): string => s.toLowerCase().replace(/\s+/g, '-');

/** Where an agent works: in direct mode the project's own checkout on its branch, else its own worktree on its own branch. */
const placeOf = (home: string, job: Job, id: string): Pick<AgentSpec, 'branch' | 'worktree'> =>
  job.checkout === undefined ? { branch: branchFor(job, id), worktree: paths(home).worktree(job.project, job.id, id) } : { branch: job.checkout.branch, worktree: job.repo };

/** A phase's agent. A resident whose role names it fills the seat and brings its persona and model. */
export function phaseSpec(opts: { home: string; job: Job; phase: AgentPhase; tiers: TierModels; residents: readonly Resident[] }): AgentSpec {
  const { home, job, phase } = opts;
  const spec = PHASE_SPECS[phase];
  const resident = opts.residents.find((r) => slug(r.role) === spec.role);
  const id = spec.role;
  const chosen = chooseModel({ role: spec.role, tier: spec.tier, tiers: opts.tiers, ...(resident?.model === undefined ? {} : { override: resident.model }), agents: opts.job.agents });
  const builder = job.agents.find((a) => a.role === 'builder');
  return {
    id,
    role: spec.role,
    kind: 'phase',
    phase,
    tier: spec.tier,
    model: chosen.model,
    ...(chosen.note === undefined ? {} : { modelNote: chosen.note }),
    scope: 'phase',
    skills: resident === undefined ? [] : [...resident.skills],
    skillsUsed: resident === undefined ? [] : [...resident.equipped],
    ...(resident === undefined ? {} : { resident }),
    ...placeOf(home, job, id),
    // Later phases look at the builder's code, so they start from it.
    baseFrom: phase === 'test' || phase === 'review' ? (builder?.branch ?? job.baseRef) : job.baseRef,
    deliverables: spec.deliverable === null ? [] : [join(paths(home).jobDir(job.id), spec.deliverable)],
  };
}

export function helperSpec(opts: { home: string; job: Job; decision: SeatDecision; tiers: TierModels }): AgentSpec {
  const { home, job, decision } = opts;
  const { agent, seat } = decision;
  const resident = agent.kind === 'resident' ? agent : undefined;
  const chosen = chooseModel({ role: 'helper', tier: seat.tier, tiers: opts.tiers, ...(agent.model === undefined ? {} : { override: agent.model }), agents: job.agents });
  return {
    id: agent.id,
    role: 'helper',
    kind: 'helper',
    phase: 'build',
    tier: seat.tier,
    model: chosen.model,
    ...(chosen.note === undefined ? {} : { modelNote: chosen.note }),
    scope: seat.scope,
    skills: seat.skills,
    skillsUsed: resident === undefined ? [] : [...resident.equipped],
    ...(seat.feeds === undefined ? {} : { feeds: seat.feeds }),
    ...(resident === undefined ? {} : { resident }),
    ...placeOf(home, job, agent.id),
    baseFrom: job.baseRef,
    deliverables: [join(paths(home).jobDir(job.id), 'helpers', `${agent.id}.md`)],
  };
}

/** A helper as it was hired, rebuilt from its record when a build phase runs again. */
export function helperSpecFromRecord(home: string, job: Job, r: AgentRecord, residents: readonly Resident[]): AgentSpec {
  const resident = r.resident ? residents.find((x) => x.id === r.id) : undefined;
  return {
    id: r.id,
    role: r.role,
    kind: 'helper',
    phase: r.phase,
    tier: r.tier,
    model: r.model,
    ...(r.modelNote === undefined ? {} : { modelNote: r.modelNote }),
    scope: r.scope,
    skills: r.skills,
    skillsUsed: r.skillsUsed,
    ...(r.feeds === undefined ? {} : { feeds: r.feeds }),
    ...(resident === undefined ? {} : { resident }),
    branch: r.branch,
    worktree: r.worktree,
    baseFrom: job.baseRef,
    deliverables: [join(paths(home).jobDir(job.id), 'helpers', `${r.id}.md`)],
  };
}
