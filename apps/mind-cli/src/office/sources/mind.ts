import type { AgentPhase, AgentRecord, Job, OfficeAgent, OfficeLink, OfficeSnapshot } from '@openclaw-mind/contracts';
import { AGENT_PHASES, OFFICE_USER_ID, PHASE_SPECS, isActive, jobCost } from '@openclaw-mind/contracts';
import { openJobs } from '@openclaw-mind/harness';
import { OfficeSourceUnavailable, type OfficeSource } from '../source.js';

/** An agent that just finished stays seated this long before it walks out. */
const LINGER_MS = 3_000;
const MAX_ACTIVITY = 120;

const words = (s: string): string => s.replace(/[-_]+/g, ' ');
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const short = (s: string): string => (s.length <= MAX_ACTIVITY ? s : `${s.slice(0, MAX_ACTIVITY - 1)}…`);

function officeAgent(job: Job, a: AgentRecord, status: OfficeAgent['status'], activity: string, since: string): OfficeAgent {
  const hire = a.id.startsWith('hire-');
  return {
    id: `${job.id}/${a.id}`,
    name: capital(words(hire ? a.id.slice(5) : a.id)),
    role: a.kind === 'helper' ? (hire ? 'Temporary hire' : 'Helper') : capital(words(a.role)),
    kind: hire ? 'hire' : 'resident',
    status,
    activity: short(activity),
    jobId: job.id,
    since,
  };
}

/** The agent a parked job is waiting on: the one who asked, or the one whose phase parked. */
const waitingOn = (job: Job): AgentRecord | undefined =>
  job.agents.find((a) => a.id === job.park?.asker) ?? job.agents.findLast((a) => a.kind === 'phase' && a.phase === job.park?.from);

/** A hand-off or a send-back stays on screen this long after the job moved. */
const LINK_MS = 45_000;
/** What a phase hands on when it ends. */
const HANDS_ON: Record<AgentPhase, string> = { plan: 'plan', plan_review: 'approved plan', build: 'build', test: 'tests', review: 'review', execute: 'result' };
const ASKS: Partial<Record<NonNullable<Job['park']>['kind'], string>> = { agent_question: 'question', review_question: 'question', awaiting_approval: 'approval', push_approval: 'approval', plan_hold: 'approval' };

const isAgentPhase = (p: string): p is AgentPhase => (AGENT_PHASES as readonly string[]).includes(p);
/** The office id of the agent that works a phase: its latest record, or the phase's role when none started yet. */
const phaseAgentId = (job: Job, phase: AgentPhase): string => `${job.id}/${job.agents.findLast((a) => a.kind === 'phase' && a.phase === phase)?.id ?? PHASE_SPECS[phase].role}`;

/**
 * Work passing between a job's agents, from its history and records. A phase moving forward hands its output on; moving
 * back is a reviewer sending work back. A parked job's agent asks the user, and the answer goes back to the phase it
 * resumes. A running helper that feeds the builder works for it.
 */
export function linksOf(job: Job, nowMs: number): OfficeLink[] {
  const links: OfficeLink[] = [];
  for (const e of job.history) {
    if (nowMs - Date.parse(e.at) >= LINK_MS) continue;
    const id = `${job.id}:${e.at}:${e.from}>${e.to}`;
    if (e.from === 'need_human' && isAgentPhase(e.to)) {
      links.push({ id, from: OFFICE_USER_ID, to: phaseAgentId(job, e.to), kind: 'handoff', label: 'your answer', at: e.at });
    } else if (isAgentPhase(e.from) && isAgentPhase(e.to)) {
      const back = AGENT_PHASES.indexOf(e.to) < AGENT_PHASES.indexOf(e.from);
      links.push({ id, from: phaseAgentId(job, e.from), to: phaseAgentId(job, e.to), kind: back ? 'review' : 'handoff', label: back ? 'changes' : HANDS_ON[e.from], at: e.at });
    }
  }
  for (const a of job.agents) {
    if (a.status === 'running' && a.feeds !== undefined) links.push({ id: `${job.id}:${a.id}>${a.feeds}`, from: `${job.id}/${a.id}`, to: phaseAgentId(job, 'build'), kind: 'feeds', label: 'notes', at: a.startedAt ?? job.updatedAt });
  }
  const asker = job.phase === 'need_human' ? waitingOn(job) : undefined;
  if (asker !== undefined && job.park !== undefined) {
    links.push({ id: `${job.id}:asks:${job.updatedAt}`, from: `${job.id}/${asker.id}`, to: OFFICE_USER_ID, kind: 'asks', label: ASKS[job.park.kind] ?? 'decision', at: job.updatedAt });
  }
  return links;
}

/**
 * Who is in the office, read from job directories. An agent is working while its record says running,
 * waiting for you while its job is parked on it, and idle while it stands by for the rest of a job. A job
 * between phases has nobody in it.
 */
export function mapJobs(jobs: readonly Job[], nowMs: number): OfficeSnapshot {
  const agents: OfficeAgent[] = [];
  const links: OfficeLink[] = [];
  for (const job of jobs) {
    if (isActive(job.phase) || job.phase === 'need_human' || job.phase === 'done') links.push(...linksOf(job, nowMs));
    if (job.phase === 'need_human') {
      const a = waitingOn(job);
      if (a !== undefined) agents.push(officeAgent(job, a, 'waiting-human', job.park?.reason ?? 'Waiting for you', job.updatedAt));
    }
    if (!isActive(job.phase) && job.phase !== 'need_human') continue;
    for (const a of job.agents) {
      const since = a.startedAt ?? job.updatedAt;
      if (a.status === 'running') agents.push(officeAgent(job, a, 'working', `${words(a.role)} in ${words(a.phase)}: ${job.title}`, since));
      else if (a.status === 'standing') agents.push(officeAgent(job, a, 'idle', 'Standing by for the rest of the job', a.endedAt ?? since));
      else if (a.status === 'done' && a.endedAt !== undefined && nowMs - Date.parse(a.endedAt) < LINGER_MS) agents.push(officeAgent(job, a, 'done', 'Finished, heading out', a.endedAt));
    }
  }
  const shown = jobs
    .filter((j) => isActive(j.phase) || j.phase === 'need_human' || j.phase === 'queued')
    .map((j) => {
      const costUsd = jobCost(j).costUsd;
      return { id: j.id, title: j.title, phase: j.phase === 'need_human' ? 'needs you' : words(j.phase), ...(costUsd > 0 ? { costUsd } : {}) };
    });
  return { at: new Date(nowMs).toISOString(), agents, links, jobs: shown, source: 'mind' };
}

/** Reads `<MIND home>/state/jobs`. Never writes. */
export function createJobsSource(home: string, now: () => number = Date.now): OfficeSource {
  const store = openJobs(home);
  return {
    id: 'mind',
    intervalMs: 1000,
    async read() {
      try {
        return mapJobs((await store.list()).jobs, now());
      } catch (e) {
        throw new OfficeSourceUnavailable(`Cannot read MIND jobs in ${home}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
      }
    },
  };
}

/**
 * Jobs first, then whatever the second source shows. If the second source is down its agents are simply missing:
 * the office still shows the jobs, which are MIND's own and always readable.
 */
export function mergeSources(primary: OfficeSource, secondary: OfficeSource | undefined): OfficeSource {
  return {
    id: primary.id,
    intervalMs: Math.min(primary.intervalMs, secondary?.intervalMs ?? Infinity),
    async read() {
      const [own, other] = await Promise.all([primary.read(), secondary === undefined ? Promise.resolve(undefined) : secondary.read().catch(() => undefined)]);
      if (other === undefined) return own;
      const seen = new Set(own.agents.map((a) => a.id));
      return { ...own, agents: [...own.agents, ...other.agents.filter((a) => !seen.has(a.id))], links: [...own.links, ...other.links] };
    },
  };
}
