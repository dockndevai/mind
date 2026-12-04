import { isTerminal, type Job, type Phase } from '@openclaw-mind/contracts';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { cap } from './instructions.js';
import { sectionBody } from './checks.js';
import { paths } from './files.js';
import { phasesOf } from './machine.js';

/** The plan section both the overlap check and the "other work" layer read. */
const SECTION = 'Files likely touched';
const FILES_CAP = 1500;

/** A token is a path when it has a directory separator, or a file name with an extension. */
const looksLikePath = (t: string): boolean => t.includes('/') || /^[\w.-]{2,}\.[A-Za-z0-9]{1,6}$/.test(t);

/**
 * One token of a plan's file list as a path relative to the repository, or undefined when it is not a path.
 * Quotes, trailing punctuation and a `:line` suffix go. A glob stands for the directory before its first `*`.
 * A path under the repository's own absolute path becomes relative to it, and `./` and a trailing `/` go.
 */
function normalise(raw: string, repo: string): string | undefined {
  let t = raw.replace(/^[("'[]+|[)"'\],;:.!?]+$/g, '').replace(/:\d+(?:-\d+)?$/, '');
  if (t.includes('*')) t = t.slice(0, t.indexOf('*')).replace(/[^/]*$/, '');
  t = t.replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '');
  if (t.startsWith(`${repo}/`)) t = t.slice(repo.length + 1);
  t = t.replace(/\/+$/, '');
  return t !== '' && looksLikePath(t) ? t : undefined;
}

/**
 * The paths a plan's "Files likely touched" section names: each backticked span of a line, or each word of a line
 * with none, that looks like a path. Free text such as "the files named in the job" names nothing.
 */
export function filesTouched(section: string, repo: string): string[] {
  const found = new Set<string>();
  for (const line of section.split('\n')) {
    const spans = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');
    for (const token of spans.length > 0 ? spans : line.split(/[\s,]+/)) {
      const path = normalise(token, repo);
      if (path !== undefined) found.add(path);
    }
  }
  return [...found];
}

/** An entry covers itself and everything under it, so a directory entry covers the files in it. */
const covers = (outer: string, inner: string): boolean => outer === inner || inner.startsWith(`${outer}/`);

/** Where two lists of paths meet: for each pair where one covers the other, the more specific path. */
export function overlapping(mine: readonly string[], theirs: readonly string[]): string[] {
  const found = new Set<string>();
  for (const a of mine) for (const b of theirs) if (covers(a, b)) found.add(b);
  for (const a of mine) for (const b of theirs) if (covers(b, a)) found.add(a);
  return [...found].sort();
}

/** A job on the same repository that has not ended, with what its plan says it will touch. */
export interface Neighbour {
  job: Job;
  /** The plan's "Files likely touched" section as written, when the job has a plan with one. */
  filesText: string | undefined;
  files: string[];
}

const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/** Where a job is, or will resume: a parked job is in the phase it left, a queued one in the phase it resumes at. */
const effectivePhase = (job: Job): Phase | undefined => (job.phase === 'need_human' ? job.park?.from : job.phase === 'queued' ? job.resumeAt : job.phase);

/**
 * Whether the job's plan has passed review: it is building or later, or it is parked after a passing review
 * (`plan_hold`, or waiting on an overlap of its own). A job still planning, or whose plan failed, is not.
 */
export function pastPlanning(job: Job): boolean {
  if (job.park?.kind === 'plan_hold' || job.park?.kind === 'parallel_overlap') return true;
  const phases: readonly Phase[] = phasesOf(job);
  const where = effectivePhase(job);
  const at = where === undefined ? -1 : phases.indexOf(where);
  return at >= 0 && at > phases.indexOf('plan_review');
}

/** Every job that has not ended and shares this job's repository (same real path) or project, oldest first. */
export async function neighbours(home: string, job: Job, all: readonly Job[]): Promise<Neighbour[]> {
  const repo = await real(job.repo);
  const out: Neighbour[] = [];
  for (const other of [...all].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (other.id === job.id || isTerminal(other.phase)) continue;
    const sameRepo = (await real(other.repo)) === repo;
    if (other.project !== job.project && !sameRepo) continue;
    // Direct-mode jobs on one checkout run one after another, so they never work at the same time.
    if (job.checkout !== undefined && other.checkout !== undefined && sameRepo) continue;
    const plan = await readFile(join(paths(home).jobDir(other.id), 'plan.md'), 'utf8').catch(() => undefined);
    const filesText = (plan === undefined ? undefined : sectionBody(plan, SECTION)) || undefined;
    out.push({ job: other, filesText, files: filesText === undefined ? [] : filesTouched(filesText, other.repo) });
  }
  return out;
}

/**
 * The first job past planning whose plan shares files with `plan`, and the files. Jobs still planning are not
 * compared: they have not committed to a plan, and the one that passes review second is the one that asks.
 */
export function planOverlap(plan: string, job: Pick<Job, 'repo'>, others: readonly Neighbour[]): { job: Job; files: string[] } | undefined {
  const section = sectionBody(plan, SECTION);
  if (section === undefined || section === '') return undefined;
  const mine = filesTouched(section, job.repo);
  for (const other of others.filter((n) => pastPlanning(n.job))) {
    const files = overlapping(mine, other.files);
    if (files.length > 0) return { job: other.job, files };
  }
  return undefined;
}

/** The layer that tells a planner, plan reviewer or builder who else is working on the repository. Undefined when nobody is. */
export function renderOtherWork(others: readonly Neighbour[]): string | undefined {
  if (others.length === 0) return undefined;
  const entries = others.map(({ job, filesText }) => {
    const where = effectivePhase(job) ?? job.phase;
    const state = job.phase === 'need_human' ? `parked for the user in ${where}` : job.phase === 'queued' ? 'queued' : `in ${where}`;
    const branches = job.agents.filter((a) => a.phase !== 'plan' && a.phase !== 'plan_review').map((a) => a.branch);
    return [
      `## ${job.id}: ${job.title}`,
      `Phase: ${state}. Branches: ${branches.length === 0 ? 'none yet' : branches.join(', ')}.`,
      ...(filesText === undefined ? ['Its plan does not say which files it touches yet.'] : ['Files likely touched, from its plan:', '', cap(filesText, FILES_CAP)]),
    ].join('\n');
  });
  return [
    'These jobs share your repository and have not ended. Their agents work at the same time as you, each on its own branch from its own base commit, so their changes meet only when the branches are merged.',
    'Keep out of the files they list unless the job needs them. Where you must change one, say so in your deliverable so the plan reviewer and the user can weigh it. Never edit their branches or worktrees.',
    '',
    ...entries,
  ].join('\n\n');
}
