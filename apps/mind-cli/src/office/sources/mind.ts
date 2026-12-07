import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentPhase, AgentRecord, Job, Message, OfficeAgent, OfficeLink, OfficeMessage, OfficeSnapshot } from '@openclaw-mind/contracts';
import { AGENT_PHASES, EVERYONE, OFFICE_EVERYONE, OFFICE_USER_ID, PHASE_SPECS, isActive, jobCost, messageSchema } from '@openclaw-mind/contracts';
import { openJobs } from '@openclaw-mind/harness';
import { readJsonl } from '@openclaw-mind/memory';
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

/** Talk older than this is history, not something happening in the office. */
const TALK_MS = 10 * 60_000;
const TALK_PER_JOB = 12;
const MAX_TEXT = 160;

/**
 * Everything said on a job's bus: its discussion channel and every inbox, in time order. A job with no bus has said
 * nothing. Lines that do not parse are skipped: the office only reads.
 */
export async function readTeamTalk(home: string, jobId: string): Promise<Message[]> {
  const dir = join(home, 'state', 'jobs', jobId, 'a2a');
  const inboxes = await readdir(join(dir, 'inbox')).catch(() => [] as string[]);
  const files = [join(dir, 'discussion.jsonl'), ...inboxes.filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, 'inbox', f))];
  const read = await Promise.all(files.map((f) => readJsonl(f, messageSchema).then((r) => r.items, () => [] as Message[])));
  const seen = new Set<string>();
  return read.flat().filter((m) => !seen.has(m.id) && seen.add(m.id)).sort((a, b) => a.ts.localeCompare(b.ts));
}

/** A bus message as the office tells it. The harness's own instructions to agents are plumbing and are left out. */
function officeMessage(job: Job, m: Message): OfficeMessage | undefined {
  const agentId = (id: string): string => (id === EVERYONE ? OFFICE_EVERYONE : `${job.id}/${id}`);
  const base = { id: `${job.id}:${m.id}`, jobId: job.id, at: m.ts };
  const say = (text: string): string => {
    const t = text.replace(/\s+/g, ' ').trim();
    return t.length <= MAX_TEXT ? t : `${t.slice(0, MAX_TEXT - 1)}…`;
  };
  switch (m.type) {
    case 'TeamChat':
      return { ...base, from: agentId(m.from), to: agentId(m.to), kind: 'chat', text: say(m.payload.text) };
    case 'Progress':
      return { ...base, from: agentId(m.from), kind: 'progress', text: say(m.payload.text) };
    case 'NeedHuman':
      return { ...base, from: agentId(m.from), to: OFFICE_USER_ID, kind: 'question', text: say(m.payload.question) };
    case 'HumanAnswer':
      return { ...base, from: OFFICE_USER_ID, to: agentId(m.to), kind: 'answer', text: say(m.payload.answer) };
    default:
      return undefined;
  }
}

/**
 * Who is in the office, read from job directories. An agent is working while its record says running,
 * waiting for you while its job is parked on it, and idle while it stands by for the rest of a job. A job
 * between phases has nobody in it.
 */
export function mapJobs(jobs: readonly Job[], nowMs: number, talk: ReadonlyMap<string, readonly Message[]> = new Map()): OfficeSnapshot {
  const agents: OfficeAgent[] = [];
  const links: OfficeLink[] = [];
  const messages: OfficeMessage[] = [];
  for (const job of jobs) {
    const recent = (talk.get(job.id) ?? []).filter((m) => nowMs - Date.parse(m.ts) < TALK_MS);
    messages.push(...recent.flatMap((m) => officeMessage(job, m) ?? []).slice(-TALK_PER_JOB));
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
  messages.sort((a, b) => a.at.localeCompare(b.at));
  return { at: new Date(nowMs).toISOString(), agents, links, messages, jobs: shown, source: 'mind' };
}

/** Reads `<MIND home>/state/jobs`. Never writes. */
export function createJobsSource(home: string, now: () => number = Date.now): OfficeSource {
  const store = openJobs(home);
  return {
    id: 'mind',
    intervalMs: 1000,
    async read() {
      try {
        const { jobs } = await store.list();
        const live = jobs.filter((j) => isActive(j.phase) || j.phase === 'need_human');
        const talk = new Map(await Promise.all(live.map(async (j) => [j.id, await readTeamTalk(home, j.id)] as const)));
        return mapJobs(jobs, now(), talk);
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
      return { ...own, agents: [...own.agents, ...other.agents.filter((a) => !seen.has(a.id))], links: [...own.links, ...other.links], messages: [...own.messages, ...other.messages] };
    },
  };
}
