import { openProjects } from '@openclaw-mind/harness';
import { idOf } from './util.js';
import type { Extractor } from './types.js';

/** `projects/<name>/project.json`: the projects, the repositories they own, and where a bound project's checkouts live. */
export const projects: Extractor = {
  id: 'projects',
  title: 'project registry',
  async run({ home }, emit) {
    for (const p of await openProjects(home).list()) {
      const project = idOf('Project', p.name);
      if (project === undefined) continue;
      emit.node({ id: project, label: p.name, props: { repoCount: p.repos.length, maxActiveJobs: p.maxActiveJobs, ...(p.worker === undefined ? {} : { worker: p.worker }) } });
      const machine = idOf('Machine', p.worker ?? 'local');
      for (const path of p.repos) {
        const repo = idOf('Repo', path);
        if (repo === undefined) continue;
        emit.node({ id: repo });
        emit.edge({ from: repo, to: project, relation: 'belongs_to' });
        // A worker-bound project's paths are on the worker. Local ones are placed by the machine scan, which knows they exist.
        if (p.worker !== undefined && machine !== undefined) emit.edge({ from: repo, to: machine, relation: 'on_machine' });
      }
    }
  },
};
