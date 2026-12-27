import type { Job, WorkerResult } from '@openclaw-mind/contracts';
import type { Harness, NewJob } from '../harness.js';
import { openProjects } from '../projects.js';
import { openWorkers, type NewCommand } from './store.js';

export interface RemoteOptions {
  home: string;
  /** How long a command waits for its worker's answer before the caller is told it is still queued. */
  waitMs?: number;
  now?: () => Date;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Makes a harness send what belongs to a remote worker (ADR-0019) to that worker, and leave the rest alone. A job
 * for a project bound to a worker is created there, and answering or cancelling a mirrored job is a command to the
 * worker, whose own harness then moves it. Reading is unchanged: the mirror is read like any job, so `mind job
 * status`, the tools and the office need no special case. Running and advancing a mirrored job here is refused.
 */
export function withWorkers(harness: Harness, opts: RemoteOptions): Harness {
  const workers = openWorkers(opts.home, opts.now);
  const projects = openProjects(opts.home);
  const waitMs = opts.waitMs ?? 30_000;

  async function send(workerId: string, command: NewCommand): Promise<WorkerResult> {
    const worker = await workers.read(workerId);
    if (worker === undefined) throw new Error(`worker ${workerId} is not registered here. See "mind worker list".`);
    if (!workers.online(worker)) {
      throw new Error(`worker ${workerId} is not connected${worker.lastSeenAt === undefined ? ' and has never connected' : ` (last seen ${worker.lastSeenAt})`}. Run "mind worker connect" on it and try again.`);
    }
    const queued = await workers.enqueue(workerId, command);
    const deadline = Date.now() + waitMs;
    for (;;) {
      const result = await workers.result(workerId, queued.id);
      if (result !== undefined) {
        if (!result.ok) throw new Error(`worker ${workerId}: ${result.message}`);
        return result;
      }
      if (Date.now() >= deadline) throw new Error(`worker ${workerId} did not answer within ${Math.round(waitMs / 1000)} seconds. The request stays queued and runs when it does.`);
      await sleep(150);
    }
  }

  /** The worker a new job belongs on: the one its project is bound to, whether named or found by the repository path. */
  async function workerOf(input: NewJob): Promise<{ worker: string; project: string } | undefined> {
    if (input.project !== undefined) {
      const entry = await projects.read(input.project);
      return entry?.worker === undefined ? undefined : { worker: entry.worker, project: entry.name };
    }
    const bound = (await projects.list()).find((p) => p.worker !== undefined && p.repos.includes(input.repo));
    return bound?.worker === undefined ? undefined : { worker: bound.worker, project: bound.name };
  }

  const refuse = (job: Job): never => {
    throw new Error(`job ${job.id} runs on worker ${job.worker}. The worker runs it; "mind job status ${job.id}" shows where it is.`);
  };

  return {
    ...harness,
    async create(input: NewJob): Promise<Job> {
      const target = await workerOf(input);
      if (target === undefined) {
        if (input.repo === '') throw new Error('a job needs a repository: pass --repo, or --project for a project bound to a worker.');
        return harness.create(input);
      }
      const result = await send(target.worker, {
        type: 'job.new',
        params: {
          title: input.title,
          project: target.project,
          ...(input.repo === '' ? {} : { repo: input.repo }),
          ...(input.type === undefined ? {} : { type: input.type }),
          tags: input.tags ?? [],
          planFirst: input.planFirst ?? false,
          ...(input.runner === undefined ? {} : { runner: input.runner }),
          ...(input.issue === undefined ? {} : { issue: input.issue }),
          ...(input.orchestrator === undefined ? {} : { orchestrator: input.orchestrator }),
          ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
          ...(input.brief === undefined ? {} : { brief: input.brief }),
        },
      });
      if (result.job === undefined) throw new Error(`worker ${target.worker} created a job but did not say which`);
      return harness.jobs.read(result.job);
    },
    async answer(id: string, text: string, opts: { budgetUsd?: number } = {}): Promise<Job> {
      const job = await harness.jobs.read(id);
      if (job.worker === undefined) return harness.answer(id, text, opts);
      await send(job.worker, { type: 'job.answer', params: { job: id, text, ...opts } });
      return harness.jobs.read(id);
    },
    async cancel(id: string): Promise<Job> {
      const job = await harness.jobs.read(id);
      if (job.worker === undefined) return harness.cancel(id);
      await send(job.worker, { type: 'job.cancel', params: { job: id } });
      return harness.jobs.read(id);
    },
    async advance(id: string): Promise<Job> {
      const job = await harness.jobs.read(id);
      return job.worker === undefined ? harness.advance(id) : refuse(job);
    },
    async run(id: string, onStep?: (job: Job) => void): Promise<Job> {
      const job = await harness.jobs.read(id);
      return job.worker === undefined ? harness.run(id, onStep) : refuse(job);
    },
  };
}
