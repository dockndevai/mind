import type { AgentRecord, Job, OfficeAgent, OfficeSnapshot } from '@openclaw-mind/contracts';
import { isActive, jobCost } from '@openclaw-mind/contracts';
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

/**
 * Who is in the office, read from job directories. An agent is working while its record says running,
 * waiting for you while its job is parked on it, and idle while it stands by for the rest of a job. A job
 * between phases has nobody in it.
 */
export function mapJobs(jobs: readonly Job[], nowMs: number): OfficeSnapshot {
  const agents: OfficeAgent[] = [];
  for (const job of jobs) {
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
  return { at: new Date(nowMs).toISOString(), agents, jobs: shown, source: 'mind' };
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
      return { ...own, agents: [...own.agents, ...other.agents.filter((a) => !seen.has(a.id))] };
    },
  };
}
