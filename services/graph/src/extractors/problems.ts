import { jobProblems, knownProblems, openJobs, PROBLEM_KINDS } from '@openclaw-mind/harness';
import { idOf } from './util.js';
import type { Extractor } from './types.js';

/** What went wrong in jobs, read from their history: one node per problem, and an edge from each job that had it with why and what was done. */
export const problems: Extractor = {
  id: 'problems',
  title: 'problems in job histories',
  async run({ home }, emit) {
    const { jobs } = await openJobs(home).list();
    for (const p of knownProblems(jobs)) {
      const id = idOf('Problem', p.key);
      if (id === undefined) continue;
      const spec = PROBLEM_KINDS[p.kind];
      emit.node({ id, label: spec.shared ? `${spec.label}: ${p.subject}` : `${spec.label} in ${p.subject}`, at: p.at, props: { kind: p.kind, jobs: p.jobs.length, times: p.times, waitedMinutes: p.waitedMinutes, solved: p.solved, projects: [...new Set(p.jobs.map((j) => j.project))], ...(p.cause === undefined ? {} : { cause: p.cause }), ...(p.fix === undefined ? {} : { fix: p.fix }) } });
    }
    for (const j of jobs) {
      const job = idOf('Job', j.id);
      if (job === undefined) continue;
      emit.node({ id: job });
      for (const p of jobProblems(j)) {
        const to = idOf('Problem', p.key);
        if (to !== undefined) emit.edge({ from: job, to, relation: 'hit', at: p.at, props: { solved: p.solved, times: p.times, waitedMinutes: p.waitedMinutes, ...(p.cause === undefined ? {} : { cause: p.cause }), ...(p.fix === undefined ? {} : { fix: p.fix }) } });
      }
    }
  },
};
