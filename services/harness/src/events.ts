import { isActive, isTerminal, jobCost, type Alert, type Approval, type BudgetName, type CheckoutWork, type Job, type UserEvent } from '@openclaw-mind/contracts';
import { HARNESS_ACTOR, openPolicy } from '@openclaw-mind/policy';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { costLimitUsd, planLimitUsd } from './budgets.js';
import { commitsAhead } from './git.js';
import { expectedOf } from './digest.js';
import { estimateJob } from './estimate.js';
import { paths, readHarnessConfig } from './files.js';
import { inFlight, latestProgress } from './progress.js';
import { localDayStart, spendSince } from './spend.js';
import { openJobs } from './store.js';

/** Where a harness or a watcher reports what the user should hear about. */
export type EventSink = (event: UserEvent) => void | Promise<void>;

/** A job that ended this recently still counts as news when the sweep looks, so a missed message is sent late, not never. */
export const RECENT_END_MS = 60 * 60_000;

const lastEntry = (job: Job, to: Job['phase']): string => job.history.findLast((h) => h.to === to)?.at ?? job.updatedAt;

/** What a job's `result.md` says in its Summary, as one line. */
async function resultSummary(home: string, job: Job): Promise<string | undefined> {
  const text = await readFile(join(paths(home).jobDir(job.id), 'result.md'), 'utf8').catch(() => undefined);
  const body = text?.split(/^## Summary\s*$/m)[1]?.split(/^## /m)[0];
  const line = body?.split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).find((l) => l !== '');
  return line === undefined ? undefined : line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** What the work came to, in one sentence. A review or cleanup says what its executor wrote. */
async function outcomeOf(home: string, job: Job): Promise<string> {
  if (job.type !== 'feature') return (await resultSummary(home, job)) ?? 'The executor finished and left its result in the job directory.';
  const approved = job.history.some((h) => h.note === 'review_blocked approved');
  return approved ? 'You approved it after the review found problems.' : 'The reviewer passed it.';
}

const branchOf = (job: Job): string => {
  const a = job.agents.find((x) => x.role === 'builder') ?? job.agents.find((x) => x.role === 'executor');
  return a?.branch ?? `mind/${job.id}`;
};

/** A request policy filed for the user, as the event the formatter writes up. */
export const approvalEvent = (a: Approval): UserEvent => ({ type: 'approval', id: a.id, ...(a.jobId === undefined ? {} : { job: a.jobId }), role: a.actor === HARNESS_ACTOR ? 'test step' : a.role, action: a.action, reason: a.actor === HARNESS_ACTOR ? `It runs on this Mac, outside the agents' sandbox. ${a.reason}` : a.reason, at: a.ts });

/**
 * Waiting requests as the events that ask the user: one per job, which names everything that job waits for. A job runs
 * again only when all of them are answered, and the dispatcher holds back a second notice of a kind for the same job,
 * so a request with a notice of its own would go unseen. The oldest leads, so every caller builds the same key.
 */
export function approvalEvents(waiting: readonly Approval[]): UserEvent[] {
  const groups = new Map<string, Approval[]>();
  for (const a of [...waiting].sort((x, y) => x.ts.localeCompare(y.ts) || x.id.localeCompare(y.id))) groups.set(a.jobId ?? a.id, [...(groups.get(a.jobId ?? a.id) ?? []), a]);
  return [...groups.values()].map(([first, ...rest]) => ({ ...approvalEvent(first as Approval), ...(rest.length === 0 ? {} : { also: rest.map((a) => a.action) }) }) as UserEvent);
}

function parkedEvent(job: Job): UserEvent | undefined {
  const park = job.park;
  if (job.phase !== 'need_human' || park === undefined) return undefined;
  const base = { job: job.id, title: job.title, at: lastEntry(job, 'need_human') };
  // The watcher tells the user about a dead agent itself, and the approval requests a job waits on speak for themselves.
  // The kill switch speaks for itself, once, in the `stopped` notice, not once per job.
  if (park.lost === true || park.kind === 'awaiting_approval' || park.kind === 'stopped') return undefined;
  if (park.kind === 'agent_question') return { type: 'question', asker: park.asker ?? park.from, question: park.reason, ...base };
  if (park.kind === 'plan_hold') return { type: 'plan_hold', ...base };
  return { type: 'parked', kind: park.kind, from: park.from, reason: park.reason, missing: park.missing, ...base };
}

/** What a direct-mode job left in the project's checkout: its commits, kept whatever the ending, and where they were pushed. */
async function checkoutWork(job: Job): Promise<{ checkout?: CheckoutWork }> {
  const c = job.checkout;
  if (c === undefined) return {};
  const commits = await commitsAhead(job.repo, job.baseRef, `refs/heads/${c.branch}`);
  const pushedTo = c.push?.ok === true ? `${c.push.remote}/${c.push.target.replace(/^refs\/heads\//, '')}` : undefined;
  return { checkout: { path: job.repo, branch: c.branch, commits, ...(pushedTo === undefined ? {} : { pushedTo }) } };
}

/** The dollar budgets a yes raises to an amount worth naming. The daily cap is shared, and turns and minutes are not money. */
const RAISES_DOLLARS: readonly BudgetName[] = ['agent_cost', 'job_cost', 'over_estimate'];

/**
 * A park with what the user needs to decide on money: a held plan carries its own estimate and what a yes allows, or, when
 * the plan gave none, what jobs like it have taken. A spent dollar budget carries what a yes raises it to.
 */
async function heldEvent(home: string, job: Job): Promise<UserEvent | undefined> {
  const event = parkedEvent(job);
  const budget = job.park?.budget?.name;
  if (event?.type === 'parked' && budget !== undefined && RAISES_DOLLARS.includes(budget)) {
    const { budgets } = await readHarnessConfig(home);
    return { ...event, raiseToUsd: costLimitUsd({ ...job, budgetRaises: (job.budgetRaises ?? 0) + 1 }, budgets) };
  }
  if (event?.type !== 'plan_hold') return event;
  const { jobs } = await openJobs(home).list();
  const { budgets } = await readHarnessConfig(home);
  const limitUsd = planLimitUsd(job, budgets);
  if (job.planned !== undefined && limitUsd !== undefined) {
    const left = Math.max(0, budgets.dailyCostUsd - spendSince(jobs, localDayStart(new Date(job.updatedAt)).getTime()));
    return { ...event, offer: { planned: job.planned, limitUsd, ...(left < limitUsd - jobCost(job).costUsd ? { dailyLeftUsd: left } : {}) } };
  }
  return { ...event, estimate: estimateJob(jobs.filter((j) => j.id !== job.id), { type: job.type, project: job.project, repo: job.repo }) };
}

/** What finished when a job moved between two phases an agent works in. A move out of a park or the queue is the user's own doing. */
const MILESTONES: Record<string, string> = {
  'plan_review>build': 'The plan passed review.',
  'plan_review>plan': 'The plan did not pass review, so the planner is revising it.',
  'build>test': 'The build is done.',
  'build>review': 'The build is done.',
  'test>review': 'Testing is done.',
};

function checkpointEvent(before: Job, after: Job): UserEvent | undefined {
  const milestone = MILESTONES[`${before.phase}>${after.phase}`];
  if (milestone === undefined) return undefined;
  return { type: 'checkpoint', milestone, from: before.phase, to: after.phase, elapsedMinutes: minutesBetween(Date.parse(after.createdAt), Date.parse(after.updatedAt)), costUsd: jobCost(after).costUsd, ...expectedOf(after), job: after.id, title: after.title, at: after.updatedAt };
}

async function endedEvent(home: string, job: Job): Promise<UserEvent | undefined> {
  const base = { job: job.id, title: job.title, at: job.updatedAt };
  if (job.phase === 'cancelled') return { type: 'cancelled', ...(await checkoutWork(job)), ...base };
  if (job.phase === 'done') return { type: 'done', outcome: await outcomeOf(home, job), branch: branchOf(job), costUsd: jobCost(job).costUsd, ...(await checkoutWork(job)), ...(job.unverified === undefined ? {} : { unverified: job.unverified }), ...base };
  return undefined;
}

/**
 * What a job's move from `before` to `after` is news for: it parked for the user, it ended, or, unless `notify.progress`
 * is `quiet`, it finished a milestone. Warnings are not news here. The harness calls this on every transition, so the
 * user hears at once.
 */
export async function transitionEvents(home: string, before: Job, after: Job): Promise<UserEvent[]> {
  // A job parked again for a new reason, such as a push that failed, is news too.
  const reparked = after.phase === 'need_human' && after.history.length > before.history.length;
  if (before.phase === after.phase && !reparked) return [];
  if (after.phase === 'need_human' && after.park?.kind === 'awaiting_approval') return waitingApprovals(home, after);
  const event = after.phase === 'need_human' ? await heldEvent(home, after) : isTerminal(after.phase) ? await endedEvent(home, after) : checkpointEvent(before, after);
  if (event?.type === 'checkpoint' && (await readHarnessConfig(home)).notify.progress === 'quiet') return [];
  return event === undefined ? [] : [event];
}

/** The requests a job parked on approval is waiting for, as the events that ask the user. */
async function waitingApprovals(home: string, job: Job): Promise<UserEvent[]> {
  const approvals = await openPolicy(home).approvals(job.project);
  const found = await Promise.all((job.park?.approvals ?? []).filter((a) => a.status === 'pending').map((a) => approvals.get(a.id)));
  return approvalEvents(found.filter((a): a is Approval => a !== undefined && a.status === 'pending'));
}

const minutesBetween = (from: number, to: number): number => Math.max(0, Math.floor((to - from) / 60_000));

/**
 * Everything the user should know about right now, from the state on disk: jobs parked for them, jobs that just
 * ended, agents that say they are blocked, and the stall and dead-agent alerts the sweep has raised. The sweep sends
 * these through the dispatcher, which sends each once, so an event the job runner already announced is skipped and one that failed to send is
 * sent again. Keys match `transitionEvents` for the same occurrence.
 */
export async function currentEvents(home: string, jobs: readonly Job[], alerts: readonly Alert[], now: Date): Promise<UserEvent[]> {
  const out: UserEvent[] = [];
  const max = (await readHarnessConfig(home)).recovery.maxAutoResumes;
  for (const job of jobs.filter((j) => j.worker === undefined && !isTerminal(j.phase))) {
    // A job resumed after its agent died is news for a while, so a notice that failed to send goes out on a later sweep.
    for (const [i, r] of (job.recoveries ?? []).entries()) {
      if (now.getTime() - Date.parse(r.at) < RECENT_END_MS) out.push({ type: 'recovered', agent: r.agentId, phase: r.phase, attempt: i + 1, max, job: job.id, title: job.title, at: r.at });
    }
  }
  for (const job of jobs) {
    const parked = await heldEvent(home, job);
    if (parked !== undefined) out.push(parked);
    if (isTerminal(job.phase) && now.getTime() - Date.parse(job.updatedAt) < RECENT_END_MS) {
      const ended = await endedEvent(home, job);
      if (ended !== undefined) out.push(ended);
    }
  }
  // An agent that says it is blocked is news while it runs. Once it posts anything newer, or stops, it is not.
  for (const job of jobs.filter((j) => j.worker === undefined && inFlight(j))) {
    for (const line of await latestProgress(home, job.id)) {
      if (line.status === 'blocked' && job.agents.some((a) => a.id === line.agent && a.status === 'running')) out.push({ type: 'blocked', agent: line.agent, text: line.text, job: job.id, title: job.title, at: line.at });
    }
  }
  const byId = new Map(jobs.map((j) => [j.id, j]));
  for (const a of alerts) {
    const job = a.job === undefined ? undefined : byId.get(a.job);
    if (job === undefined) continue;
    if (a.kind === 'stall_escalate' && isActive(job.phase)) {
      const since = Date.parse(lastEntry(job, job.phase));
      out.push({ type: 'stalled', phase: job.phase, minutes: minutesBetween(since, now.getTime()), job: job.id, title: job.title, at: a.ts });
    } else if (a.kind.startsWith('dead_agent:')) {
      out.push({ type: 'dead_agent', agent: a.kind.slice('dead_agent:'.length), job: job.id, title: job.title, at: a.ts });
    }
  }
  return out;
}
