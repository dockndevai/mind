import {
  APPROVAL_WORDS,
  JOB_TYPE_SPECS,
  MAX_PLAN_ROUNDS,
  PARK_KINDS,
  isActive,
  isTerminal,
  type AgentPhase,
  type AgentRecord,
  type Job,
  type JobError,
  type JobEvent,
  type JobEventType,
  type ParkKind,
  type Phase,
  type Verdict,
} from '@openclaw-mind/contracts';

/**
 * The job state machine (ADR-0011): one function, one table of handlers keyed by event.
 * `next` never touches a file or a clock. It returns the new job or an error naming why the event
 * does not fit the job's phase, so a confused caller cannot move a job somewhere the table does not allow.
 */
export function next(job: Job, event: JobEvent): Job | JobError {
  const handler = HANDLERS[event.type] as Handler<JobEventType>;
  return handler(job, event as never);
}

type Handler<T extends JobEventType> = (job: Job, event: Extract<JobEvent, { type: T }>) => Job | JobError;
const refuse = (job: Job, event: JobEvent, why: string): JobError => ({ error: `${event.type} does not apply to job ${job.id} in ${job.phase}: ${why}` });

/** The phases this job will visit, in order. An optional phase is in only when a tag asks for it. */
export function phasesOf(job: Pick<Job, 'type' | 'tags'>): AgentPhase[] {
  const spec = JOB_TYPE_SPECS[job.type];
  return spec.phases.filter((p) => spec.optional[p] === undefined || spec.optional[p].some((t) => job.tags.includes(t)));
}

/** The phase after `phase`, or `done` after the last one. A phase this job skips still has a place in the order. */
export function phaseAfter(job: Pick<Job, 'type' | 'tags'>, phase: Phase): AgentPhase | 'done' {
  const included = new Set(phasesOf(job));
  const full = JOB_TYPE_SPECS[job.type].phases;
  return full.slice(full.indexOf(phase as AgentPhase) + 1).find((p) => included.has(p)) ?? 'done';
}

/** An answer approves only when it is one of the approval words and nothing else. */
export function approves(answer: string): boolean {
  const word = answer.trim().toLowerCase().replace(/[.!\s]+$/, '');
  return (APPROVAL_WORDS as readonly string[]).includes(word);
}

function moved(job: Job, event: JobEvent, to: Phase, patch: Partial<Job> = {}, note?: string): Job {
  const entry = { at: event.at, from: job.phase, to, event: event.type, ...(note === undefined ? {} : { note }) };
  return { ...job, ...patch, phase: to, updatedAt: event.at, history: [...job.history, entry] };
}

/** An event that changes the agents but not the phase. */
const touched = (job: Job, event: JobEvent, agents: AgentRecord[], patch: Partial<Job> = {}): Job => ({ ...job, ...patch, agents, updatedAt: event.at });

const withAgent = (agents: readonly AgentRecord[], id: string, change: (a: AgentRecord) => AgentRecord): AgentRecord[] | undefined =>
  agents.some((a) => a.id === id) ? agents.map((a) => (a.id === id ? change(a) : a)) : undefined;

function park(job: Job, event: JobEvent, kind: ParkKind, reason: string, extra: { missing?: string[]; asker?: string; messageId?: string; lost?: boolean } = {}, agents: AgentRecord[] = [...job.agents], patch: Partial<Job> = {}): Job {
  const from = job.phase as AgentPhase;
  const parked = { from, kind, reason, missing: extra.missing ?? [], ...(extra.asker === undefined ? {} : { asker: extra.asker }), ...(extra.messageId === undefined ? {} : { messageId: extra.messageId }), ...(extra.lost === true ? { lost: true } : {}) };
  return moved({ ...job, agents }, event, 'need_human', { park: parked, ...patch }, `${kind}: ${reason}`);
}

/** Marks the phase's own agents, or the named ones, failed. A job in a state where nobody ran changes nothing. */
const blamed = (job: Job, ids?: readonly string[]): AgentRecord[] =>
  job.agents.map((a) => ((ids === undefined ? a.kind === 'phase' && a.phase === job.phase : ids.includes(a.id)) && a.status !== 'failed' ? { ...a, status: 'failed' as const } : a));

const needsAgentPhase = (job: Job, event: JobEvent): JobError | undefined =>
  isActive(job.phase) && job.phase !== 'intake' ? undefined : refuse(job, event, 'no agent works in this phase');

const first = (job: Job): AgentPhase | 'done' => phaseAfter(job, 'intake');

type Outcome = (job: Job, event: JobEvent & { type: 'verdict' }) => Job;

/** What each verdict does, per phase that takes one. */
const VERDICTS: Partial<Record<AgentPhase, Record<Verdict, Outcome>>> = {
  plan_review: {
    pass: (job, event) => {
      const rounded = { planRounds: job.planRounds + 1 };
      return job.planFirst
        ? park(job, event, 'plan_hold', 'the plan passed review and the job is plan-first: waiting for your approval', {}, [...job.agents], rounded)
        : moved(job, event, phaseAfter(job, 'plan_review'), { ...rounded, feedback: undefined });
    },
    fail: (job, event) => {
      const rounds = job.planRounds + 1;
      const counted = { planRounds: rounds, planRejections: job.planRejections + 1 };
      return rounds >= MAX_PLAN_ROUNDS
        ? park(job, event, 'rounds_exhausted', `the plan failed review ${rounds} times`, {}, [...job.agents], counted)
        : moved(job, event, 'plan', { ...counted, feedback: event.critique }, `round ${rounds} failed`);
    },
    'need-human': (job, event) => park(job, event, 'verdict_need_human', event.critique ?? 'the plan reviewer wants a person to decide', {}, [...job.agents], { planRounds: job.planRounds + 1 }),
  },
  review: {
    pass: (job, event) => moved(job, event, 'done', { feedback: undefined }),
    fail: (job, event) => park(job, event, 'review_blocked', event.critique ?? 'the reviewer failed the change'),
    'need-human': (job, event) => park(job, event, 'review_question', event.critique ?? 'the reviewer wants a person to decide'),
  },
};

const HANDLERS: { [T in JobEventType]: Handler<T> } = {
  slot(job, event) {
    if (job.phase !== 'intake' && job.phase !== 'queued') return refuse(job, event, 'only a new or queued job waits for a slot');
    if (!event.granted) return job.phase === 'queued' ? job : moved(job, event, 'queued');
    const target = job.phase === 'queued' && job.resumeAt !== undefined ? job.resumeAt : first(job);
    return moved(job, event, target, { resumeAt: undefined });
  },

  agent_started(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    const at = job.agents.findIndex((a) => a.id === event.agent.id);
    // A retry replaces the record of the attempt before it, but what the earlier attempts cost has been spent.
    const spent = (old: AgentRecord | undefined): Partial<AgentRecord> => ({
      ...(old?.costUsd === undefined ? {} : { costUsd: old.costUsd }),
      ...(old?.inputTokens === undefined ? {} : { inputTokens: old.inputTokens }),
      ...(old?.outputTokens === undefined ? {} : { outputTokens: old.outputTokens }),
    });
    const agents = at < 0 ? [...job.agents, event.agent] : job.agents.map((a, i) => (i === at ? { ...event.agent, ...spent(a) } : a));
    return touched(job, event, agents);
  },

  agent_exited(job, event) {
    const agents = withAgent(job.agents, event.agentId, (a) => {
      const ok = event.code === 0;
      return {
        ...a,
        pid: undefined,
        status: !ok ? 'failed' : a.kind === 'helper' && a.scope === 'job' ? 'standing' : 'done',
        endedAt: event.at,
        exitCode: event.code,
        ...(event.outputLines === undefined ? {} : { outputLines: event.outputLines }),
        costUsd: (a.costUsd ?? 0) + (event.costUsd ?? 0),
        ...(a.inputTokens === undefined && event.inputTokens === undefined ? {} : { inputTokens: (a.inputTokens ?? 0) + (event.inputTokens ?? 0) }),
        ...(a.outputTokens === undefined && event.outputTokens === undefined ? {} : { outputTokens: (a.outputTokens ?? 0) + (event.outputTokens ?? 0) }),
      };
    });
    if (agents === undefined) return refuse(job, event, `no agent ${event.agentId} on this job`);
    const who = agents.find((a) => a.id === event.agentId);
    if (event.code !== 0 && who?.kind === 'phase' && isActive(job.phase) && who.phase === job.phase) {
      return park(job, event, 'agent_failed', `${who.role} exited with code ${event.code ?? 'none'}`, {}, agents);
    }
    return touched(job, event, agents);
  },

  agent_lost(job, event) {
    const agents = withAgent(job.agents, event.agentId, (a) => {
      return { ...a, pid: undefined, status: 'lost' as const, endedAt: event.at };
    });
    if (agents === undefined) return refuse(job, event, `no agent ${event.agentId} on this job`);
    const who = agents.find((a) => a.id === event.agentId);
    if (who?.kind === 'phase' && isActive(job.phase) && who.phase === job.phase) return park(job, event, 'agent_failed', `${who.role}'s process disappeared`, { lost: true }, agents);
    return touched(job, event, agents);
  },

  outputs_ok(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (verdictPhase(job.phase)) return refuse(job, event, 'this phase ends with a verdict, not with outputs_ok');
    const to = phaseAfter(job, job.phase);
    return moved(job, event, to, { feedback: undefined });
  },

  outputs_missing(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (event.missing.length === 0) return refuse(job, event, 'name what is missing');
    return park(job, event, event.noVerdict === true ? 'no_verdict' : 'missing_outputs', `missing: ${event.missing.join('; ')}`, { missing: event.missing }, blamed(job, event.blame));
  },

  verdict(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    const outcome = VERDICTS[job.phase as AgentPhase]?.[event.verdict];
    return outcome === undefined ? refuse(job, event, 'this phase takes no verdict') : outcome(job, event);
  },

  question(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    return park(job, event, 'agent_question', event.question, { asker: event.asker, messageId: event.messageId }, [...job.agents], { inboxCursor: event.messageId });
  },

  timeout(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    const agents = job.agents.map((a) =>
      a.status === 'running' ? { ...a, pid: undefined, endedAt: event.at, status: a.kind === 'phase' && a.phase === job.phase ? ('failed' as const) : ('stopped' as const) } : a,
    );
    return park(job, event, 'timeout', 'the phase ran past its time limit and its agents were stopped', {}, agents);
  },

  human_answer(job, event) {
    if (job.phase !== 'need_human' || job.park === undefined) return refuse(job, event, 'the job is not waiting for an answer');
    const rule: { retry: boolean; approveTo?: AgentPhase | 'done'; otherwise?: AgentPhase } = PARK_KINDS[job.park.kind];
    const { from, kind } = job.park;
    const resumed = (at: AgentPhase, feedback: string | undefined, patch: Partial<Job> = {}): Job => moved(job, event, 'queued', { park: undefined, resumeAt: at, feedback, ...patch }, `${kind} answered`);
    if (rule.retry) return resumed(from, event.answer);
    if (approves(event.answer) && rule.approveTo !== undefined) {
      return rule.approveTo === 'done' ? moved(job, event, 'done', { park: undefined, feedback: undefined }, `${kind} approved`) : resumed(rule.approveTo, undefined);
    }
    const again = rule.otherwise ?? from;
    return resumed(again, event.answer, kind === 'rounds_exhausted' ? { planRounds: 0 } : {});
  },

  cancel(job, event) {
    if (isTerminal(job.phase)) return refuse(job, event, 'the job has already ended');
    const agents = job.agents.map((a) => (a.status === 'running' || a.status === 'pending' || a.status === 'standing' ? { ...a, status: 'stopped' as const, endedAt: event.at } : a));
    return moved({ ...job, agents }, event, 'cancelled', { park: undefined, resumeAt: undefined });
  },
};

const verdictPhase = (p: Phase): boolean => VERDICTS[p as AgentPhase] !== undefined;
