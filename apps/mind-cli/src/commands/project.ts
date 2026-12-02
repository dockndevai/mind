import { isActive } from '@openclaw-mind/contracts';
import { openJobs, openProjects } from '@openclaw-mind/harness';

type Print = (line: string) => void;

export interface ProjectOptions {
  home: string;
  action: string | undefined;
  /** The project name after `add`. */
  args: string[];
  repo: string | undefined;
  maxActive: string | undefined;
  policy: string | undefined;
}

const USAGE = `Usage:
  mind project add <name> --repo <path> [--max-active <n>] [--policy <file>]
  mind projects
add registers a git repository under a project, creating the project if it is new. A job started in that repository
then belongs to the project. --max-active is how many of its jobs run at once (default 1). --policy is the project's
policy overrides file (default: policy.json in the project's folder).`;

/** `mind project add`: the registry write. */
export async function runProject(opts: ProjectOptions, print: Print): Promise<number> {
  const [name] = opts.args;
  if (opts.action !== 'add' || name === undefined || opts.repo === undefined) {
    print(USAGE);
    return opts.action === undefined ? 0 : 2;
  }
  const max = opts.maxActive === undefined ? undefined : Number(opts.maxActive);
  if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
    print(`--max-active must be a whole number of at least 1, got "${opts.maxActive}".`);
    return 2;
  }
  const { entry, created, added } = await openProjects(opts.home).add({ name, repo: opts.repo, ...(max === undefined ? {} : { maxActiveJobs: max }), ...(opts.policy === undefined ? {} : { policy: opts.policy }) });
  print(created ? `Created project ${entry.name}.` : `Project ${entry.name} already existed.`);
  print(added ? `Registered ${entry.repos.at(-1) ?? opts.repo}. Jobs started there now belong to ${entry.name}.` : `${entry.repos.at(-1) ?? opts.repo} was already registered. Nothing changed.`);
  print(`It runs ${entry.maxActiveJobs} job${entry.maxActiveJobs === 1 ? '' : 's'} at a time.`);
  return 0;
}

/** `mind projects`: what is registered, and how busy each project is. */
export async function runProjects(opts: { home: string }, print: Print): Promise<number> {
  const projects = await openProjects(opts.home).list();
  if (projects.length === 0) {
    print('No projects registered. Add one with: mind project add <name> --repo <path>');
    return 0;
  }
  const { jobs } = await openJobs(opts.home).list();
  for (const p of projects) {
    const mine = jobs.filter((j) => j.project === p.name);
    const working = mine.filter((j) => isActive(j.phase) && j.phase !== 'intake').length;
    const waiting = mine.filter((j) => j.phase === 'need_human').length;
    print(`${p.name}  ${working}/${p.maxActiveJobs} running, ${mine.filter((j) => j.phase === 'queued').length} queued, ${waiting} waiting for you`);
    for (const r of p.repos) print(`    repo ${r}`);
    if (p.repos.length === 0) print('    no repositories registered');
    if (p.policy !== undefined) print(`    policy ${p.policy}`);
  }
  return 0;
}
