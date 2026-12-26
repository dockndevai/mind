import { basename } from 'node:path';
import { isActive, isTerminal, jobId, type Job } from '@openclaw-mind/contracts';
import { createLocalRepo, createPrivateRepo, openJobs, openProjects, repoRoot, type GhRun, type ProjectEntry } from '@openclaw-mind/harness';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

export const noInput = z.object({}).strict();
export const addInput = z
  .object({ repo: z.string().trim().min(1).max(1024), name: z.string().trim().min(1).max(128).optional(), maxActiveJobs: z.number().int().min(1).max(20).optional() })
  .strict();
export const repoCreateInput = z.object({ repo: z.string().trim().min(1).max(1024), name: z.string().trim().min(1).max(100).optional(), description: z.string().trim().min(1).max(350).optional() }).strict();
export const projectCreateInput = z.object({ path: z.string().trim().min(1).max(1024) }).strict();
export const boardInput = z.object({ name: z.string().trim().min(1).max(128) }).strict();

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A project name from a repository's folder name: letters, digits and . _ -, starting with a letter or digit. */
export function inferProjectName(folder: string): string {
  const slug = folder.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/-+$/, '');
  if (!jobId.safeParse(slug).success) throw new Error(`Cannot infer a project name from "${folder}". Pass name.`);
  return slug;
}

/** Where a project's jobs stand. A job holds one of the project's slots while an agent works in it. */
export function boardOf(project: ProjectEntry, jobs: readonly Job[]) {
  const mine = jobs.filter((j) => j.project === project.name);
  const line = (j: Job) => ({ id: j.id, title: j.title, phase: j.phase, ...(j.park === undefined ? {} : { waitingFor: j.park.reason }) });
  const running = mine.filter((j) => isActive(j.phase) && j.phase !== 'intake');
  const queued = mine.filter((j) => j.phase === 'queued');
  const waiting = mine.filter((j) => j.phase === 'need_human');
  const finished = mine
    .filter((j) => isTerminal(j.phase))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 5);
  return {
    project: project.name,
    repos: project.repos,
    ...(project.worker === undefined ? {} : { worker: project.worker }),
    limit: project.maxActiveJobs,
    slotsInUse: running.length,
    running: running.map(line),
    queued: queued.map(line),
    waitingForUser: waiting.map(line),
    recentlyFinished: finished.map(line),
    message: `${project.name}: ${running.length} of ${plural(project.maxActiveJobs, 'slot')} in use, ${queued.length} queued, ${waiting.length} waiting for the user.`,
  };
}

export async function projects(home: string, input: unknown) {
  parseInput(noInput, input);
  const [entries, { jobs }] = await Promise.all([openProjects(home).list(), openJobs(home).list()]);
  const rows = entries.map((p) => {
    const b = boardOf(p, jobs);
    return { name: p.name, repos: p.repos, ...(p.worker === undefined ? {} : { worker: p.worker }), limit: p.maxActiveJobs, running: b.running.length, queued: b.queued.length, waitingForUser: b.waitingForUser.length };
  });
  return { projects: rows, message: rows.length === 0 ? 'No projects are registered yet. Add one with mind_project_add.' : `${plural(rows.length, 'project')}.` };
}

export async function projectAdd(home: string, input: unknown) {
  const { repo, name, maxActiveJobs } = parseInput(addInput, input);
  const root = await repoRoot(repo).catch(() => {
    throw new Error(`${repo} is not inside a git repository, so it cannot be registered.`);
  });
  const projectName = name ?? inferProjectName(basename(root));
  const { entry, created, added } = await openProjects(home).add({ name: projectName, repo: root, ...(maxActiveJobs === undefined ? {} : { maxActiveJobs }) });
  return {
    project: { name: entry.name, repos: entry.repos, limit: entry.maxActiveJobs },
    created,
    added,
    inferredName: name === undefined,
    message: `${created ? `Created project ${entry.name}` : `Project ${entry.name} already existed`}. ${added ? `Registered ${root}.` : `${root} was already registered.`} It runs ${plural(entry.maxActiveJobs, 'job')} at a time.`,
  };
}

export async function projectCreate(home: string, input: unknown, opts: { userHome?: string } = {}) {
  const { path } = parseInput(projectCreateInput, input);
  const name = inferProjectName(basename(path));
  const taken = await openProjects(home).read(name);
  if (taken !== undefined) throw new Error(`There is already a project named ${name} (${taken.repos.join(', ')}). Use it, or choose another folder name.`);
  const repo = await createLocalRepo(path, opts);
  const { project } = await projectAdd(home, { repo, name });
  return { project, repo, message: `Created ${repo} with a first commit on main and registered it as project ${name}. A job can start there now. It is on this machine only, not on GitHub.` };
}

export async function repoCreate(home: string, input: unknown, gh?: GhRun) {
  const r = await createPrivateRepo(home, parseInput(repoCreateInput, input), gh);
  return { ...r, message: r.created ? `Created the private repository ${r.url} and pushed ${r.branch}.` : `It is already on GitHub at ${r.url} (${r.visibility}), so nothing was changed or pushed.` };
}

export async function projectBoard(home: string, input: unknown) {
  const { name } = parseInput(boardInput, input);
  const project = await openProjects(home).read(name);
  if (project === undefined) {
    const known = (await openProjects(home).list()).map((p) => p.name);
    throw new Error(`No project named ${name}. ${known.length === 0 ? 'None are registered.' : `Registered: ${known.join(', ')}.`}`);
  }
  return boardOf(project, (await openJobs(home).list()).jobs);
}
