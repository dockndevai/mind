import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { JOB_TYPES, MAX_BRIEF_CHARS, estimateSentence, isActive, isTerminal, jobId, type Job } from '@openclaw-mind/contracts';
import { costLimitUsd, estimateJob, estimateNew, isStopped, latestProgress, openProjects, readFailures, readHarnessConfig, resumeAll, stopAll, unpushedBranches, type Harness, type ProgressLine } from '@openclaw-mind/harness';
import { openPolicy } from '@openclaw-mind/policy';
import { z } from 'zod';
import type { JobRunner } from './runner.js';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

/** The engines an orchestrator may choose between. The stub is for tests. */

const text = (max: number) => z.string().trim().min(1).max(max);
const id = jobId.max(128);

export const newInput = z
  .object({
    repo: text(1024).refine(isAbsolute, 'must be the absolute path of a local git repository').optional(),
    /** A registered project. For one bound to a remote worker the repository is on that machine, so this is how a job names it. */
    project: jobId.max(64).optional(),
    title: text(200),
    type: z.enum(JOB_TYPES).optional(),
    tags: z.array(text(32)).max(10).optional(),
    planFirst: z.boolean().optional(),
    brief: text(MAX_BRIEF_CHARS).optional(),
  })
  .strict()
  .refine((v) => v.repo !== undefined || v.project !== undefined, { message: 'give repo, or project for a project that runs on a remote worker', path: ['repo'] });
export const estimateInput = z
  .object({ type: z.enum(JOB_TYPES).optional(), repo: text(1024).refine(isAbsolute, 'must be the absolute path of a local git repository').optional(), project: jobId.max(64).optional() })
  .strict()
  .refine((v) => v.repo !== undefined || v.project !== undefined, { message: 'give repo or project', path: ['repo'] });
export const statusInput = z.object({ id: id.optional() }).strict();
export const answerInput = z.object({ id, text: text(5000), budgetUsd: z.number().positive().max(10_000).optional() }).strict();
export const cancelInput = z.object({ id }).strict();
export const recoverInput = z.object({ id }).strict();
export const stopInput = z.object({ reason: text(500).optional() }).strict();
export const resumeInput = z.object({}).strict();
export const briefInput = z.object({ id, text: text(MAX_BRIEF_CHARS) }).strict();
/** Policy request ids look like `ap_1a2b3c4d`. Only the two answers that mean something are accepted. */
export const approvalAnswerInput = z.object({ id: z.string().regex(/^ap_[0-9a-f]{8}$/, 'must look like ap_1a2b3c4d'), answer: z.enum(['approve', 'deny']) }).strict();

/** What the tools need: the harness of one MIND home and a way to run a job in the background. */
export interface Execution {
  home: string;
  harness: Harness;
  runner: JobRunner;
}

const LIST_LIMIT = 10;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
/** A phase an agent works in. `intake` is a job nobody has admitted yet. */
const working = (job: Job): boolean => isActive(job.phase) && job.phase !== 'intake';

function describe(job: Job): string {
  switch (job.phase) {
    case 'need_human':
      return `needs you: ${job.park?.reason ?? 'it is waiting for an answer'}`;
    case 'queued':
      return `queued, waiting for a free slot${job.checkout === undefined ? '' : ` and for other work in ${job.repo} to end`}`;
    case 'done':
      return 'done';
    case 'cancelled':
      return 'cancelled';
    default:
      return `working, in the ${job.phase.replace('_', ' ')} phase${job.worker === undefined ? '' : ` on worker ${job.worker}`}`;
  }
}

/** What an agent last said about itself, as the status tool shows it. */
const progressOf = (lines: readonly ProgressLine[], agent: string): { progress?: { status: string; text: string; at: string } } => {
  const line = lines.find((l) => l.agent === agent);
  return line === undefined ? {} : { progress: { status: line.status, text: line.text, at: line.at } };
};

const summary = (job: Job) => ({
  id: job.id,
  title: job.title,
  project: job.project,
  type: job.type,
  runner: job.runner,
  phase: job.phase,
  needsYou: job.phase === 'need_human',
  ...(job.park === undefined ? {} : { park: { kind: job.park.kind, reason: job.park.reason, missing: job.park.missing } }),
});

/** Runs the job in the background when it is in a phase an agent works in. A parked, queued or finished job is left alone. */
async function runInBackground(ex: Execution, job: Job): Promise<boolean> {
  // A job on a remote worker is started by the worker. Nothing here runs it.
  if (!working(job) || job.worker !== undefined) return false;
  // The kill switch holds every launch until `mind resume`.
  if (await isStopped(ex.home)) return false;
  await ex.runner.start(job.id, join(ex.harness.jobs.dir(job.id), 'run.log'));
  return true;
}

/** `orchestrator` is the agent that called the tool, as OpenClaw reports it. The job records it so its notices come back through that agent. */
export async function jobNew(ex: Execution, input: unknown, orchestrator?: string) {
  const { repo, project, title, type, tags, planFirst, brief } = parseInput(newInput, input);
  const entry = project === undefined ? undefined : await openProjects(ex.home).read(project);
  if (project !== undefined && entry === undefined) throw new Error(`There is no project ${project}. Ask the user which one they mean, or register it with \`mind project add\`.`);
  const remote = entry?.worker !== undefined;
  const where = repo ?? entry?.repos[0];
  if (!remote) {
    if (where === undefined) throw new Error(`Project ${project} has no repository. Give repo, the absolute path of a local git repository.`);
    const info = await stat(where).catch(() => undefined);
    if (info === undefined || !info.isDirectory()) throw new Error(`${where} is not a directory on this machine. A job needs the path of a local git repository.`);
  }
  await ex.runner.ensureAvailable();
  const job = await ex.harness
    .create({ repo: where ?? '', ...(project === undefined ? {} : { project }), title, ...(orchestrator === undefined ? {} : { orchestrator }), ...(type === undefined ? {} : { type }), ...(tags === undefined ? {} : { tags }), ...(planFirst === undefined ? {} : { planFirst }), ...(brief === undefined ? {} : { brief }) })
    .catch((e: unknown) => {
      throw new Error(`Cannot start a job in ${remote ? `project ${project}` : where}: ${e instanceof Error ? e.message : String(e)}${remote ? '' : '. A job needs a local git repository with at least one commit.'}`);
    });
  const started = await runInBackground(ex, job);
  const estimate = await estimateFor(ex, { type: job.type, project: job.project, ...(job.repo === '' ? {} : { repo: job.repo }) });
  const what = `${job.type} job ${job.id} for project ${job.project}${job.worker === undefined ? '' : ` on worker ${job.worker}`}`;
  const beside = !remote && job.checkout === undefined ? ' It works in its own copy on its own branch, so it does not wait for other jobs in this repository; its branch is merged after it ends, when the user says so.' : '';
  return {
    ...summary(job),
    estimate,
    message: `${
      started || job.worker !== undefined
        ? `Started ${what}. It runs in the background${job.planFirst ? ' and holds after the plan for your approval' : ''}. Ask for its status any time.`
        : `Created ${what}. It is ${describe(job)}. It starts by itself.`
    }${beside} Tell the user what to expect: ${estimateSentence(estimate)}`,
  };
}

/** What a job like this has taken before: history of the finished jobs of the type, widened from the project's own when it is thin. */
async function estimateFor(ex: Execution, q: { type: Job['type']; project?: string; repo?: string }) {
  const { jobs } = await ex.harness.jobs.list();
  return estimateJob(jobs, q);
}

/** The estimate for a job that has not started, from the tool's input alone. A repository names its project when it is registered. */
export async function jobEstimate(ex: Execution, input: unknown) {
  const { type, repo, project } = parseInput(estimateInput, input);
  const estimate = await estimateNew(ex.home, (await ex.harness.jobs.list()).jobs, { type, repo, project });
  return { estimate, message: estimateSentence(estimate) };
}

export async function jobStatus(ex: Execution, input: unknown) {
  const { id: jobIdArg } = parseInput(statusInput, input);
  if (jobIdArg !== undefined) {
    const job = await ex.harness.jobs.read(jobIdArg);
    const lines = await latestProgress(ex.home, job.id);
    const newest = lines[0];
    // One failure is enough to act on, and commands that run the same tests repeat it.
    const failures = job.park?.kind === 'verification_failed' || (job.verifyRounds ?? 0) > 0 ? (await readFailures(join(ex.harness.jobs.dir(job.id), 'evidence')).catch(() => [])).slice(0, 1) : [];
    // Where an ended job's commits are now: the user may have pushed them since its notice went out.
    const unpushed = job.checkout === undefined || job.worker !== undefined || !isTerminal(job.phase) ? undefined : await unpushedBranches(job.repo);
    const asks = (await (await openPolicy(ex.home).approvals()).pending()).filter((a) => a.jobId === job.id);
    return {
      ...summary(job),
      ...(asks.length === 0 ? {} : { waitingApprovals: asks.map((a) => ({ id: a.id, asks: a.context })) }),
      agents: job.agents.map((a) => ({ role: a.id, status: a.status, model: a.model, ...progressOf(lines, a.id) })),
      timeline: job.history.slice(-5).map((h) => ({ at: h.at, from: h.from, to: h.to, ...(h.note === undefined ? {} : { note: h.note }) })),
      ...(failures.length === 0 ? {} : { failedTests: failures }),
      ...(unpushed === undefined ? {} : { unpushed }),
      message: `Job ${job.id} (${job.title}) is ${describe(job)}.${newest === undefined ? '' : ` Latest from ${newest.agent}${newest.status === 'blocked' ? ' (blocked)' : ''}: ${newest.text}`}`,
    };
  }
  const { jobs } = await ex.harness.jobs.list();
  if (jobs.length === 0) return { jobs: [], message: 'No jobs yet.' };
  const shown = jobs.slice(0, LIST_LIMIT);
  const needYou = jobs.filter((j) => j.phase === 'need_human').length;
  const active = jobs.filter(working).length;
  return {
    jobs: shown.map(summary),
    message: `${plural(jobs.length, 'job')}: ${active} working, ${needYou} waiting for you.${jobs.length > shown.length ? ` Showing the newest ${shown.length}.` : ''}`,
  };
}

export async function jobAnswer(ex: Execution, input: unknown) {
  const { id: jobIdArg, text, budgetUsd } = parseInput(answerInput, input);
  await ex.runner.ensureAvailable();
  const before = await ex.harness.jobs.read(jobIdArg);
  const job = await ex.harness.answer(jobIdArg, text, budgetUsd === undefined ? {} : { budgetUsd });
  const resumed = await runInBackground(ex, job);
  // The persona quotes the limit to the user, so it gets the one in force now, not one it remembers.
  const raised = job.approvedUsd !== before.approvedUsd || job.budgetRaises !== before.budgetRaises;
  const limit = raised ? ` The whole job may now spend up to $${costLimitUsd(job, (await readHarnessConfig(ex.home)).budgets).toFixed(2)}; say that amount if you name its limit.` : '';
  return {
    ...summary(job),
    message: `${resumed ? `Answer recorded. Job ${job.id} is running again in the ${job.phase.replace('_', ' ')} phase.` : `Answer recorded. Job ${job.id} is ${describe(job)}.`}${limit}`,
  };
}

/** Adds the user's newer word to a job's brief. The harness refuses an ended job, and says why. */
export async function jobBrief(ex: Execution, input: unknown) {
  const { id: jobIdArg, text: update } = parseInput(briefInput, input);
  const { job, posted } = await ex.harness.brief(jobIdArg, update);
  return {
    ...summary(job),
    message: `Job ${job.id}'s brief has the update. ${posted ? 'The team has it in its discussion too.' : 'Agents that start from now on read it in their instructions.'}`,
  };
}

export async function jobCancel(ex: Execution, input: unknown) {
  const { id: jobIdArg } = parseInput(cancelInput, input);
  const job = await ex.harness.cancel(jobIdArg);
  return { ...summary(job), message: `Job ${job.id} is ${describe(job)}.` };
}

/**
 * The kill switch, on the user's word in chat: every running agent is stopped and every launch, recovery and schedule fire
 * is held until `mind_resume_all`. Jobs keep their sessions, worktrees and branches. Safe to call twice.
 */
export async function stopAllTool(ex: Execution, input: unknown) {
  const { reason } = parseInput(stopInput, input);
  const r = await stopAll({ home: ex.home, harness: ex.harness, by: 'persona', reason });
  const halted = r.halted.map((j) => `${j.job} (${j.title}) in ${j.phase.replace('_', ' ')}`);
  return {
    stopped: true,
    alreadyStopped: r.alreadyStopped,
    halted: r.halted,
    queued: r.queued,
    message: `${r.alreadyStopped ? 'MIND was already stopped.' : 'MIND is stopped.'} ${halted.length === 0 ? 'No agent was running.' : `Halted ${halted.join('; ')}: their sessions are kept.`}${r.queued === 0 ? '' : ` ${plural(r.queued, 'queued job')} stay queued.`} Nothing launches, recovers or fires until the user says resume. Tell the user exactly this.`,
  };
}

/** Lifts the kill switch. Call it only when the user explicitly says resume. Stopped jobs go back to work in their old sessions. */
export async function resumeAllTool(ex: Execution, input: unknown) {
  parseInput(resumeInput, input);
  await ex.runner.ensureAvailable();
  const r = await resumeAll({ home: ex.home, harness: ex.harness, launch: (id) => ex.runner.start(id, join(ex.harness.jobs.dir(id), 'run.log')) });
  return {
    stopped: false,
    wasStopped: r.wasStopped,
    resumed: r.resumed,
    message: `${r.wasStopped ? 'MIND is running again.' : 'MIND was not stopped.'}${r.resumed.length === 0 ? '' : ` ${r.resumed.map((j) => `${j.job} (${j.title})`).join('; ')} go on from ${plural(r.resumed.length, 'stopped phase')}, in the same sessions.`}`,
  };
}

/**
 * Resumes a job whose agent died, as the watcher does when the Mac slept or restarted: from its checkpoint, in the
 * same Claude session. A job that is parked, queued, ended or on a worker is left alone, and so is one that is running.
 */
export async function jobRecover(ex: Execution, input: unknown) {
  const { id: jobIdArg } = parseInput(recoverInput, input);
  await ex.runner.ensureAvailable();
  const result = await ex.harness.recover(jobIdArg, { manual: true });
  const job = await ex.harness.jobs.read(jobIdArg);
  if (result.outcome === 'declined') return { ...summary(job), recovered: false, message: `Job ${job.id} was not recovered: ${result.why}. It is ${describe(job)}.` };
  const started = await runInBackground(ex, job);
  if (result.outcome === 'idle') return { ...summary(job), recovered: started, message: `No agent of job ${job.id} had died, but nothing was running it. ${started ? 'It runs again in the background.' : `It is ${describe(job)}.`}` };
  if (result.outcome !== 'resumed') return { ...summary(job), recovered: false, message: `Job ${job.id} was not recovered. It is ${describe(job)}.` };
  return {
    ...summary(job),
    recovered: started,
    message: `Job ${job.id} had stopped. It resumed from the ${job.phase.replace('_', ' ')} phase${result.resumable ? ', in the same Claude session' : ', starting the agent over because its session had not begun'} (recovery ${result.attempt}). It runs in the background.`,
  };
}

/**
 * Relays the user's yes or no to a request policy filed for them. The request must exist and still be waiting: an
 * unknown id is an error, and one already answered or expired is reported and left as it is. The answer is recorded
 * in the audit trail as the user's, relayed by the persona.
 */
export async function approvalAnswer(ex: Execution, input: unknown) {
  const { id: approvalId, answer } = parseInput(approvalAnswerInput, input);
  const approvals = await openPolicy(ex.home).approvals();
  const found = await approvals.get(approvalId);
  if (found === undefined) throw new Error(`There is no approval request ${approvalId}. Ask the user which request they mean, or list the waiting ones with \`mind approvals\`.`);
  if (found.status !== 'pending') return { id: found.id, status: found.status, message: `Request ${found.id} was already ${found.status}, so nothing changed.` };
  const done = await approvals.resolve(approvalId, answer, 'user via persona');
  // A job parked on this request carries on, with the answer, in the background.
  const resumed: string[] = [];
  for (const id of await ex.harness.resumeApproved()) {
    if ((await ex.harness.runnerOf(id)) !== undefined || (await runInBackground(ex, await ex.harness.jobs.read(id)))) resumed.push(id);
  }
  // A job that asked for several things stays parked until the last is answered. Say so, or the persona reports it as running.
  const left = done.jobId === undefined ? [] : (await approvals.pending()).filter((a) => a.jobId === done.jobId);
  const waiting = left.length === 0 ? '' : ` Job ${done.jobId} is NOT running yet: it still waits for ${left.length === 1 ? 'one more answer' : `${left.length} more answers`} (${left.map((a) => `${a.id}: ${a.action}`).join('; ')}). Record those the user has already agreed to, and ask about the rest now.`;
  return {
    id: done.id,
    status: done.status,
    ...(left.length === 0 ? {} : { waitingApprovals: left.map((a) => ({ id: a.id, asks: a.context })) }),
    message: `Recorded: request ${done.id} is ${done.status}. ${done.context}${resumed.length === 0 ? '' : ` Job ${resumed.join(', ')} is running again.`}${waiting}`,
  };
}
