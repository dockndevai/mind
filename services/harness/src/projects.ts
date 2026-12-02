import { jobId, projectConfigSchema, type ProjectConfig } from '@openclaw-mind/contracts';
import { withLock } from '@openclaw-mind/agents';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { paths } from './files.js';
import { repoRoot } from './worktrees.js';

/** One registered project: its config as written, with the defaults filled in and the name settled. */
export interface ProjectEntry extends Omit<ProjectConfig, 'name'> {
  name: string;
  /** Where its files live under MIND home. */
  dir: string;
}

const realRepo = async (path: string): Promise<string> => {
  try {
    return await realpath(await repoRoot(resolve(path)));
  } catch {
    throw new Error(`${path} is not inside a git repository, so it cannot be registered. Give --repo the path of a repository with at least one commit.`);
  }
};

/**
 * ARCHITECTURE: the project registry. `<MIND home>/projects/<name>/project.json` names the repositories a project
 * owns, how many jobs it runs at once and where its policy overrides are. A job started in a registered repository
 * belongs to that project, so nobody has to say which.
 */
export function openProjects(home: string) {
  const p = paths(home);
  const read = async (name: string): Promise<ProjectEntry | undefined> => {
    const config = await readJsonFile(p.projectConfig(name), projectConfigSchema.nullable(), null);
    if (config === null) return undefined;
    return { ...config, name: config.name ?? name, dir: dirname(p.projectConfig(name)) };
  };
  async function list(): Promise<ProjectEntry[]> {
    const names = await readdir(p.projects).catch(() => [] as string[]);
    const found = await Promise.all(names.filter((n) => jobId.safeParse(n).success).map((n) => read(n).catch(() => undefined)));
    return found.filter((e): e is ProjectEntry => e !== undefined).sort((a, b) => a.name.localeCompare(b.name));
  }
  return {
    list,
    read,
    /** The project that owns the repository `path` is in, if one was registered. */
    async forRepo(path: string): Promise<string | undefined> {
      const root = await realRepo(path).catch(() => undefined);
      if (root === undefined) return undefined;
      for (const e of await list()) {
        for (const r of e.repos) if ((await realpath(r).catch(() => r)) === root) return e.name;
      }
      return undefined;
    },
    /**
     * Registers `repo` under `name`, creating the project if it is new. Adding a repository that is already there
     * changes nothing. A repository belongs to one project, so one registered elsewhere is refused. Keeps every
     * other key the file has.
     */
    async add(input: { name: string; repo?: string; maxActiveJobs?: number; policy?: string; worker?: string }): Promise<{ entry: ProjectEntry; created: boolean; added: boolean }> {
      const name = jobId.safeParse(input.name);
      if (!name.success) throw new Error(`"${input.name}" cannot be a project name: use letters, digits and . _ -, starting with a letter or digit.`);
      // A project bound to a worker keeps the repository's path on the worker's machine. It is not a path here, so it is not checked here (ADR-0019).
      const remote = input.worker !== undefined;
      if (remote && input.repo !== undefined && !isAbsolute(input.repo)) throw new Error(`${input.repo} is a path on worker ${input.worker}, so it must be absolute.`);
      if (!remote && input.repo === undefined) throw new Error('A project needs --repo, the path of a git repository.');
      const bound = (await read(input.name))?.worker;
      if (bound !== undefined && !remote) throw new Error(`project ${input.name} is bound to worker ${bound}. Its repositories are on that machine, so add them there.`);
      const root = input.repo === undefined ? undefined : remote ? input.repo : await realRepo(input.repo);
      if (root !== undefined && !remote) {
        const owner = await this.forRepo(root);
        if (owner !== undefined && owner !== input.name) throw new Error(`${root} already belongs to project ${owner}. A repository belongs to one project.`);
      }
      const file = p.projectConfig(input.name);
      return withLock(file, async () => {
        const current = await readJsonFile(file, projectConfigSchema.nullable(), null);
        const repos = current?.repos ?? [];
        const added = root !== undefined && !repos.includes(root);
        const next = projectConfigSchema.parse({
          ...(current ?? {}),
          name: input.name,
          repos: added ? [...repos, root] : repos,
          ...(input.maxActiveJobs === undefined ? {} : { maxActiveJobs: input.maxActiveJobs }),
          ...(input.policy === undefined ? {} : { policy: isAbsolute(input.policy) ? input.policy : resolve(input.policy) }),
          ...(input.worker === undefined ? {} : { worker: input.worker }),
        });
        await writeJsonAtomic(file, next);
        return { entry: { ...next, name: input.name, dir: dirname(file) }, created: current === null, added };
      });
    },
  };
}
export type Projects = ReturnType<typeof openProjects>;
