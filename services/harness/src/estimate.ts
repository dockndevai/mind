import { ESTIMATE_DEFAULTS, isActive, type Job, type JobEstimate, type JobType } from '@openclaw-mind/contracts';
import { realpath } from 'node:fs/promises';
import { openProjects } from './projects.js';

/** Finished jobs an estimate looks at: the newest this many. */
export const ESTIMATE_SAMPLE = 10;
/** What a job that has not started is known by, to find the past jobs most like it. */
export interface SimilarityQuery {
  repo?: string | undefined;
  project?: string | undefined;
  type?: JobType | undefined;
  text?: string | undefined;
}

/**
 * The ids of the past jobs most like the described one, best first, at most `k`. The knowledge graph supplies it
 * (`@openclaw-mind/graph` depends on this package, so the harness takes it as a port). A throw or an empty answer
 * leaves the estimate on its own history.
 */
export type SimilarJobs = (query: SimilarityQuery, k: number) => Promise<string[]>;

/** How many similar jobs to ask for: more than a sample, because some are not finished or not of the type. */
export const SIMILAR_ASKED = ESTIMATE_SAMPLE * 3;

/** Fewer than this many finished jobs in the project or repository, and the estimate widens to every job of the type. */
export const ESTIMATE_MIN_NEAR = 3;

/** Milliseconds agents worked on a job: time in a phase an agent works in, not time parked for the user or queued. */
export function workedMs(job: Pick<Job, 'history' | 'updatedAt'>): number {
  return job.history.reduce((sum, h, i) => {
    if (!isActive(h.to) || h.to === 'intake') return sum;
    const end = Date.parse(job.history[i + 1]?.at ?? job.updatedAt);
    return sum + Math.max(0, end - Date.parse(h.at));
  }, 0);
}

/** The value at rank ceil(p * n) of the sorted numbers: for 80, the one 80% of them are at or below. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

/** The middle number, or the mean of the two in the middle. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}
const tokensOf = (j: Job): number => j.agents.reduce((n, a) => n + (a.inputTokens ?? 0) + (a.outputTokens ?? 0), 0);
const spentOf = (j: Job): number => j.agents.reduce((n, a) => n + (a.costUsd ?? 0), 0);

/**
 * ARCHITECTURE: Estimates. What a new job of this type will probably take, from the newest finished jobs of the same
 * type. Jobs in the same project or repository are preferred when there are enough of them. Cancelled jobs say nothing
 * about how long finishing takes, so only `done` ones count. A job that reported no spend adds nothing to the cost and
 * token medians, and when none did, they are the type's defaults. With no finished job of the type at all, every figure is
 * the default, and `basis` says so. `similar`, ranked ids from the knowledge graph, comes first when at least `ESTIMATE_MIN_NEAR`
 * of them are finished jobs of the type: the sample is then the likeliest comparables, and `basis` is `similar`.
 */
export function estimateJob(jobs: readonly Job[], query: { type: JobType; project?: string | undefined; repo?: string | undefined; similar?: readonly string[] | undefined }): JobEstimate {
  const finished = jobs.filter((j) => j.phase === 'done' && j.type === query.type).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const near = finished.filter((j) => (query.project !== undefined && j.project === query.project) || (query.repo !== undefined && j.repo === query.repo));
  // Ranked by likeness, not recency: the graph already weighs the same repository, project, type, skills and wording.
  const rank = new Map((query.similar ?? []).map((id, i) => [id, i]));
  const alike = finished.filter((j) => rank.has(j.id)).sort((a, b) => (rank.get(a.id) as number) - (rank.get(b.id) as number));
  const basis = alike.length >= ESTIMATE_MIN_NEAR ? 'similar' : near.length >= ESTIMATE_MIN_NEAR ? 'project' : finished.length > 0 ? 'type' : 'defaults';
  const sample = (basis === 'similar' ? alike : basis === 'project' ? near : finished).slice(0, ESTIMATE_SAMPLE);
  const defaults = ESTIMATE_DEFAULTS[query.type];
  if (sample.length === 0) return { type: query.type, basis: 'defaults', basedOn: 0, ...defaults };
  const minutes = sample.map((j) => Math.round(workedMs(j) / 60_000));
  const spent = sample.map(spentOf).filter((n) => n > 0);
  const tokens = sample.map(tokensOf).filter((n) => n > 0);
  return {
    type: query.type,
    basis,
    basedOn: sample.length,
    minutes: { median: Math.round(median(minutes)), p80: percentile(minutes, 0.8) },
    costUsd: { median: spent.length === 0 ? defaults.costUsd.median : median(spent) },
    tokens: { median: tokens.length === 0 ? defaults.tokens.median : Math.round(median(tokens)) },
  };
}

/**
 * The estimate for a job that has not been created: it names a project, or a repository that may belong to a registered
 * project. The repository is compared by its real path, which is what a job records.
 */
export async function estimateNew(
  home: string,
  jobs: readonly Job[],
  input: { type?: JobType | undefined; repo?: string | undefined; project?: string | undefined; title?: string | undefined },
  similarJobs?: SimilarJobs,
): Promise<JobEstimate> {
  const repo = input.repo === undefined ? undefined : await realpath(input.repo).catch(() => input.repo);
  const project = input.project ?? (repo === undefined ? undefined : await openProjects(home).forRepo(repo));
  const type = input.type ?? 'feature';
  const similar = await similarJobs?.({ repo, project, type, text: input.title }, SIMILAR_ASKED).catch(() => undefined);
  return estimateJob(jobs, { type, project, repo, similar });
}
