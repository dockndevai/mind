import { jobCost, type Job } from '@openclaw-mind/contracts';
import { openJobs, workedMs } from '@openclaw-mind/harness';
import { idOf, issueFromUrl } from './util.js';
import type { Extractor } from './types.js';

/** How a job stands when the ledger has nothing to say yet. */
export const outcomeOfPhase = (job: Pick<Job, 'phase'>): string => (job.phase === 'done' ? 'completed' : job.phase === 'cancelled' ? 'cancelled' : job.phase === 'need_human' ? 'parked' : 'active');

const usd = (n: number): number => Math.round(n * 10_000) / 10_000;

/** `state/jobs/<id>/job.json`: each job, where it ran, who worked on it, which skills it needed, and what it is parked on. */
export const jobs: Extractor = {
  id: 'jobs',
  title: 'job records',
  async run({ home }, emit) {
    const { jobs: all, unreadable } = await openJobs(home).list();
    if (unreadable.length > 0) emit.warn(`${unreadable.length} job director${unreadable.length === 1 ? 'y' : 'ies'} without a readable job.json: ${unreadable.slice(0, 5).join(', ')}${unreadable.length > 5 ? ', …' : ''}`);
    for (const j of all) {
      const job = idOf('Job', j.id);
      if (job === undefined) continue;
      emit.node({
        id: job,
        label: j.title,
        at: j.createdAt,
        props: {
          type: j.type,
          phase: j.phase,
          outcome: outcomeOfPhase(j),
          project: j.project,
          costUsd: usd(jobCost(j).costUsd),
          minutes: Math.round(workedMs(j) / 60_000),
          planRounds: j.planRounds,
          tags: j.tags,
          ...(j.orchestrator === undefined ? {} : { orchestrator: j.orchestrator }),
          ...(j.park === undefined ? {} : { parkKind: j.park.kind }),
          ...(j.estimate === undefined ? {} : { estimateBasis: j.estimate.basis, estimateUsd: usd(j.estimate.costUsd) }),
        },
      });
      const at = j.createdAt;
      const project = idOf('Project', j.project);
      if (project !== undefined) {
        emit.node({ id: project });
        emit.edge({ from: job, to: project, relation: 'in_project', at });
      }
      const repo = idOf('Repo', j.repo);
      if (repo !== undefined) {
        emit.node({ id: repo });
        emit.edge({ from: job, to: repo, relation: 'works_on', at });
      }
      const machine = idOf('Machine', j.worker);
      if (machine !== undefined) {
        emit.node({ id: machine });
        emit.edge({ from: job, to: machine, relation: 'ran_on', at });
      }
      const issue = issueFromUrl(j.issue);
      if (issue !== undefined) {
        emit.node({ id: issue });
        emit.edge({ from: issue, to: job, relation: 'fixed_by', at });
      }
      const orchestrator = idOf('Agent', j.orchestrator);
      if (orchestrator !== undefined) {
        emit.node({ id: orchestrator });
        emit.edge({ from: orchestrator, to: job, relation: 'worked_on', at, props: { role: 'orchestrator' } });
      }
      for (const a of j.agents) {
        const agent = idOf('Agent', a.id);
        if (agent !== undefined) {
          emit.node({ id: agent, props: { kind: a.kind === 'helper' ? (a.resident ? 'resident' : 'hire') : 'role' } });
          emit.edge({ from: agent, to: job, relation: 'worked_on', at, props: { role: a.role } });
        }
        for (const name of new Set([...a.skills, ...a.skillsUsed])) {
          const skill = idOf('Skill', name);
          if (skill === undefined) continue;
          emit.node({ id: skill });
          emit.edge({ from: job, to: skill, relation: 'used_skill', at });
        }
      }
      if (j.park !== undefined) {
        for (const a of j.park.approvals ?? []) {
          const approval = idOf('Approval', a.id);
          if (approval === undefined) continue;
          emit.node({ id: approval });
          emit.edge({ from: job, to: approval, relation: 'parked_on', at, props: { kind: j.park.kind } });
        }
        const asker = idOf('Agent', j.park.asker);
        if (asker !== undefined) {
          emit.node({ id: asker });
          emit.edge({ from: job, to: asker, relation: 'parked_on', at, props: { kind: j.park.kind } });
        }
      }
    }
  },
};
