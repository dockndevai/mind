import { jobSchema, type Job, type JobEvent } from '@openclaw-mind/contracts';
import { parse, withLock } from '@openclaw-mind/agents';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { appendFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { next } from './machine.js';
import { paths } from './files.js';

/** A job event the machine refused. The job is unchanged. */
export class TransitionError extends Error {}

/** An event before the store stamps its time. */
export type NewEvent = JobEvent extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never;

const describe = (e: JobEvent): string => {
  switch (e.type) {
    case 'agent_started':
      return `started ${e.agent.id} on ${e.agent.model} (attempt ${e.agent.attempts})`;
    case 'agent_exited':
      return `${e.agentId} exited with code ${e.code ?? 'none'}`;
    case 'agent_lost':
      return `${e.agentId} is gone`;
    case 'agent_recovered':
      return `${e.agentIds.join(', ')} ${e.agentIds.length === 1 ? 'is' : 'are'} gone: ${e.reason}`;
    default:
      return '';
  }
};

/**
 * The job files of one MIND home. This is the only code that writes `job.json` (ADR-0011).
 * Every change is one event through `next`, applied under the job's lock, then appended to `notes.md`.
 */
export function openJobs(home: string, now: () => Date = () => new Date()) {
  const p = paths(home);
  const file = (id: string): string => join(p.jobDir(id), 'job.json');
  const notes = (id: string): string => join(p.jobDir(id), 'notes.md');

  async function read(id: string): Promise<Job> {
    const job = await readJsonFile(file(id), jobSchema.nullable(), null);
    if (job === null) throw new Error(`no job ${id}. Run "mind job status" to list jobs.`);
    return job;
  }

  async function note(id: string, text: string): Promise<void> {
    await appendFile(notes(id), `- ${now().toISOString()} ${text}\n`);
  }

  return {
    dir: p.jobDir,
    read,
    note,
    async create(job: Job): Promise<Job> {
      const checked = parse(jobSchema, job, `job ${job.id}`);
      await mkdir(p.jobDir(job.id), { recursive: true });
      await writeFile(file(job.id), `${JSON.stringify(checked, null, 2)}\n`, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
        throw e.code === 'EEXIST' ? new Error(`job ${job.id} already exists`) : e;
      });
      await writeFile(notes(job.id), `# ${job.id}: ${job.title}\n\n`, { flag: 'a' });
      await note(job.id, `created ${job.type} job for project ${job.project} (runner ${job.runner}, base ${job.baseRef.slice(0, 10)})`);
      return checked;
    },
    /** Every job, newest first. A directory without a readable `job.json` is skipped and named in `unreadable`. */
    async list(): Promise<{ jobs: Job[]; unreadable: string[] }> {
      const names = await readdir(p.jobs).catch(() => [] as string[]);
      const jobs: Job[] = [];
      const unreadable: string[] = [];
      for (const n of names) {
        try {
          const job = await readJsonFile(file(n), jobSchema.nullable(), null);
          if (job !== null) jobs.push(job);
        } catch {
          unreadable.push(n);
        }
      }
      return { jobs: jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), unreadable };
    },
    /** Applies one event and returns the job before and after. Throws `TransitionError` with the machine's reason when the event does not fit. */
    async apply(id: string, event: NewEvent): Promise<{ before: Job; after: Job }> {
      const at = now().toISOString();
      const full = { ...event, at } as JobEvent;
      const { before, after } = await withLock(file(id), async () => {
        const before = await read(id);
        // The coordinator's copy of a remote job is a mirror. Only the worker that runs the job moves it (ADR-0019).
        if (before.worker !== undefined) throw new TransitionError(`job ${id} runs on worker ${before.worker}, which is the only place that can change it`);
        const after = next(before, full);
        if ('error' in after) throw new TransitionError(after.error);
        await writeJsonAtomic(file(id), after);
        return { before, after };
      });
      const line = before.phase === after.phase ? describe(full) : `${before.phase} -> ${after.phase} (${full.type}${after.history.at(-1)?.note ? `: ${after.history.at(-1)?.note}` : ''})`;
      if (line !== '') await note(id, line);
      return { before, after };
    },
  };
}
export type Jobs = ReturnType<typeof openJobs>;
