import { objection, telling } from './problems.js';
import {
  APPROVAL_WORDS,
  JOB_TYPE_SPECS,
  MAX_PLAN_ROUNDS,
  BUDGET_LABELS,
  PARK_KINDS,
  isActive,
  isTerminal,
  type AgentPhase,
  type AgentExit,
  type AgentRecord,
  type Block,
  type Job,
  type JobError,
  type JobEvent,
  type JobEventType,
  type Park,
  type ParkApproval,
  type ParkKind,
  type Phase,
  type PushTarget,
  type SecretFinding,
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

/** An answer as one word: trimmed, lower case, without the full stop or exclamation mark it may end with. */
export const answerWord = (answer: string): string => answer.trim().toLowerCase().replace(/[.!\s]+$/, '');

/** An answer approves only when it is one of the approval words and nothing else. */
export function approves(answer: string): boolean {
  return (APPROVAL_WORDS as readonly string[]).includes(answerWord(answer));
}

function moved(job: Job, event: JobEvent, to: Phase, patch: Partial<Job> = {}, note?: string): Job {
  const entry = { at: event.at, from: job.phase, to, event: event.type, ...(note === undefined ? {} : { note }) };
  return { ...job, ...patch, phase: to, updatedAt: event.at, history: [...job.history, entry] };
}

const DETAIL_CHARS = 600;

/** Adds to the newest history entry why it happened, or what was done about it, for `jobProblems` to read. */
function because(job: Job, detail: string | undefined): Job {
  const last = job.history.at(-1);
  const text = detail?.trim().slice(0, DETAIL_CHARS) ?? '';
  return last === undefined || text === '' ? job : { ...job, history: [...job.history.slice(0, -1), { ...last, detail: text }] };
}

/** An event that changes the agents but not the phase. */
const touched = (job: Job, event: JobEvent, agents: AgentRecord[], patch: Partial<Job> = {}): Job => ({ ...job, ...patch, agents, updatedAt: event.at });

const withAgent = (agents: readonly AgentRecord[], id: string, change: (a: AgentRecord) => AgentRecord): AgentRecord[] | undefined =>
  agents.some((a) => a.id === id) ? agents.map((a) => (a.id === id ? change(a) : a)) : undefined;

type ParkExtra = Partial<Pick<Park, 'missing' | 'asker' | 'messageId' | 'lost' | 'approvals' | 'budget' | 'session' | 'findings' | 'atPush'>>;

function park(job: Job, event: JobEvent, kind: ParkKind, reason: string, extra: ParkExtra = {}, agents: AgentRecord[] = [...job.agents], patch: Partial<Job> = {}): Job {
  // A job parked again keeps the phase it first stopped in.
  const from = (job.phase === 'need_human' ? job.park?.from : job.phase) as AgentPhase;
  const { missing, lost, ...rest } = extra;
  const parked: Park = { from, kind, reason, missing: missing ?? [], ...rest, ...(lost === true ? { lost: true } : {}) };
  return moved({ ...job, agents }, event, 'need_human', { park: parked, ...patch }, `${kind}: ${reason}`);
}

/** Marks the phase's own agents, or the named ones, failed. A job in a state where nobody ran changes nothing. */
const blamed = (job: Job, ids?: readonly string[]): AgentRecord[] =>
  job.agents.map((a) => ((ids === undefined ? a.kind === 'phase' && a.phase === job.phase : ids.includes(a.id)) && a.status !== 'failed' ? { ...a, status: 'failed' as const } : a));

const needsAgentPhase = (job: Job, event: JobEvent): JobError | undefined =>
  isActive(job.phase) && job.phase !== 'intake' ? undefined : refuse(job, event, 'no agent works in this phase');

const first = (job: Job): AgentPhase | 'done' => phaseAfter(job, 'intake');

type Outcome = (job: Job, event: JobEvent & { type: 'verdict' }) => Job;

const commitsOf = (n: number): string => `${n} commit${n === 1 ? '' : 's'}`;

/** A direct-mode job whose work passed waits for the user to say whether the harness pushes it. */
const offerPush = (job: Job, event: JobEvent, push: PushTarget): Job =>
  park(job, event, 'push_approval', `${commitsOf(push.commits)} on ${job.checkout?.branch ?? 'the branch'} ${push.commits === 1 ? 'is' : 'are'} ready to push to ${push.upstream}`, {}, [...job.agents], { feedback: undefined });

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
        : because(moved(job, event, 'plan', { ...counted, feedback: event.critique }, `round ${rounds} failed`), objection(event.critique ?? ''));
    },
    'need-human': (job, event) => park(job, event, 'verdict_need_human', event.critique ?? 'the plan reviewer wants a person to decide', {}, [...job.agents], { planRounds: job.planRounds + 1 }),
  },
  review: {
    pass: (job, event) => (event.push === undefined ? moved(job, event, 'done', { feedback: undefined }) : offerPush(job, event, event.push)),
    fail: (job, event) => park(job, event, 'review_blocked', event.critique ?? 'the reviewer failed the change'),
    'need-human': (job, event) => park(job, event, 'review_question', event.critique ?? 'the reviewer wants a person to decide'),
  },
};

/** Applies what an agent's process reported to its record. The attempt's cost and time add to what earlier attempts spent. */
function recordExit(job: Job, event: AgentExit & { at: string }, status?: AgentRecord['status']): AgentRecord[] | undefined {
  return withAgent(job.agents, event.agentId, (a) => {
    const ok = event.code === 0;
    const ran = a.startedAt === undefined ? 0 : Math.max(0, Date.parse(event.at) - Date.parse(a.startedAt));
    return {
      ...a,
      pid: undefined,
      status: status ?? (!ok ? 'failed' : a.kind === 'helper' && a.scope === 'job' ? 'standing' : 'done'),
      endedAt: event.at,
      exitCode: event.code,
      ...(event.outputLines === undefined ? {} : { outputLines: event.outputLines }),
      costUsd: (a.costUsd ?? 0) + (event.costUsd ?? 0),
      runMs: (a.runMs ?? 0) + ran,
      ...(a.turns === undefined && event.turns === undefined ? {} : { turns: (a.turns ?? 0) + (event.turns ?? 0) }),
      ...(a.inputTokens === undefined && event.inputTokens === undefined ? {} : { inputTokens: (a.inputTokens ?? 0) + (event.inputTokens ?? 0) }),
      ...(a.outputTokens === undefined && event.outputTokens === undefined ? {} : { outputTokens: (a.outputTokens ?? 0) + (event.outputTokens ?? 0) }),
    };
  });
}

/** Resumes the builder's session with `note`, when it has one, so a fix round keeps what the builder already knows. */
const toBuilder = (job: Job, note: string): Partial<Job> => {
  const builder = job.agents.find((a) => a.role === 'builder');
  return { feedback: note, ...(builder?.sessionId === undefined ? {} : { resume: { agentId: builder.id, sessionId: builder.sessionId, note } }) };
};

const maskedFinding = (f: SecretFinding): string => `${f.file}:${f.line} ${f.rule} ${f.preview}`;

const money = (n: number): string => `$${n.toFixed(2)}`;
const BUDGET_UNITS: Record<string, (n: number) => string> = { agent_cost: money, job_cost: money, over_estimate: money, daily_cost: money, job_turns: (n) => `${Math.round(n)} turns`, job_minutes: (n) => `${Math.round(n)} minutes` };

/** Why a budget parked the job, in words that name what was spent and what it was held against. */
function budgetReason(job: Job, block: Extract<Block, { kind: 'budget' }>): string {
  const unit = BUDGET_UNITS[block.budget] ?? String;
  if (block.budget === 'over_estimate' && job.estimate !== undefined) {
    return `the job has spent ${unit(block.spent)}, over its ${unit(block.limit)} cap (${(block.limit / job.estimate.costUsd).toFixed(1)}x its ${unit(job.estimate.costUsd)} estimate)`;
  }
  if (block.budget === 'daily_cost') return `today's spend across all jobs reached ${unit(block.spent)}, at the ${unit(block.limit)} daily cap`;
  return `the ${BUDGET_LABELS[block.budget]} budget ran out: ${unit(block.spent)} spent of ${unit(block.limit)} allowed`;
}

/** A stop for the user: either requests waiting for approval, or a budget that ran out. The reason names which. */
function parkOnBlock(job: Job, event: JobEvent, block: Block, session: Pick<Park, 'session'>, agents: AgentRecord[]): Job {
  if (block.kind === 'approval') {
    const what = block.approvals.map((a) => `"${a.command}"`).join(', ');
    return park(job, event, 'awaiting_approval', `an agent wants to run ${what}, which needs your approval`, { approvals: block.approvals, ...session }, agents);
  }
  const reason = budgetReason(job, block);
  return park(job, event, 'budget_exceeded', reason, { budget: { name: block.budget, limit: block.limit, spent: block.spent }, ...session }, agents);
}

const sentenceOf = (a: ParkApproval): string =>
  a.status === 'approved'
    ? `The user approved "${a.command}". It is allowed now, exactly as written: another form of it needs a new yes. Carry on from where you stopped.`
    : `${a.status === 'expired' ? `The user did not answer in time, so the request to run "${a.command}" counts as a no.` : `The user declined "${a.command}".`} Do not run it or work around the refusal. Finish what you can without it, and say in your deliverable what is left undone and why.`;

/** What the resumed agent is told: one line per request, answered one way or the other. */
const approvalNote = (approvals: readonly ParkApproval[]): string => approvals.map(sentenceOf).join('\n');

export const RECOVERY_NOTE = 'Your process stopped because the machine slept or restarted. Look at your worktree and the files you have written, then carry on from where you stopped.';

export const STOPPED_NOTE = 'You were stopped on purpose and the user has now resumed MIND. Look at your worktree and the files you have written, then carry on from where you stopped.';

export const BUDGET_APPROVED_NOTE = 'The user raised the budget. Carry on from where you stopped.';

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
      ...(old?.runMs === undefined ? {} : { runMs: old.runMs }),
      ...(old?.turns === undefined ? {} : { turns: old.turns }),
      // A resumed agent keeps its prompt, so it still knows what that prompt told it.
      ...(old?.told === undefined || event.agent.told !== undefined ? {} : { told: old.told }),
    });
    const agents = at < 0 ? [...job.agents, event.agent] : job.agents.map((a, i) => (i === at ? { ...event.agent, ...spent(a) } : a));
    return touched(job, event, agents, job.resume?.agentId === event.agent.id ? { resume: undefined } : {});
  },

  agent_exited(job, event) {
    // An agent the kill switch stopped stays `stopped` when its runner reports the exit, so recovery never takes it for a crash.
    const killed = job.park?.kind === 'stopped' && job.agents.find((a) => a.id === event.agentId)?.status === 'stopped';
    const agents = recordExit(job, event, killed ? 'stopped' : undefined);
    if (agents === undefined) return refuse(job, event, `no agent ${event.agentId} on this job`);
    const who = agents.find((a) => a.id === event.agentId);
    if (event.code !== 0 && who?.kind === 'phase' && isActive(job.phase) && who.phase === job.phase) {
      return park(job, event, 'agent_failed', event.error === undefined ? `${who.role} exited with code ${event.code ?? 'none'}` : `${who.role} stopped: ${event.error}`, {}, agents);
    }
    return touched(job, event, agents);
  },

  agent_blocked(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    const agents = recordExit(job, event, 'stopped');
    if (agents === undefined) return refuse(job, event, `no agent ${event.agentId} on this job`);
    const sessionId = agents.find((a) => a.id === event.agentId)?.sessionId;
    const session = sessionId === undefined ? {} : { session: { agentId: event.agentId, sessionId } };
    return parkOnBlock(job, event, event.block, session, agents);
  },

  budget_exceeded(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    return parkOnBlock(job, event, { kind: 'budget', budget: event.budget, limit: event.limit, spent: event.spent }, {}, [...job.agents]);
  },

  approval_answered(job, event) {
    const parked = job.park;
    if (job.phase !== 'need_human' || parked?.kind !== 'awaiting_approval') return refuse(job, event, 'the job is not waiting for an approval');
    const waiting = parked.approvals ?? [];
    if (!waiting.some((a) => a.id === event.approvalId)) return refuse(job, event, `the job is not waiting on ${event.approvalId}`);
    const approvals = waiting.map((a) => (a.id === event.approvalId && a.status === 'pending' ? { ...a, status: event.status } : a));
    if (approvals.some((a) => a.status === 'pending')) return { ...job, park: { ...parked, approvals }, updatedAt: event.at };
    const grants = [...new Set([...(job.grants ?? []), ...approvals.filter((a) => a.status === 'approved').flatMap((a) => a.grants)])];
    const resume = parked.session === undefined ? {} : { resume: { ...parked.session, note: approvalNote(approvals) } };
    return moved(job, event, 'queued', { park: undefined, resumeAt: parked.from, feedback: undefined, grants, ...resume }, `awaiting_approval answered: ${approvals.map((a) => `${a.command} ${a.status}`).join('; ')}`);
  },

  agent_lost(job, event) {
    // Only an agent still counted as running can be lost, so a second report of the same loss changes nothing.
    if (job.agents.find((a) => a.id === event.agentId)?.status !== 'running') return refuse(job, event, `${event.agentId} is not running`);
    const agents = withAgent(job.agents, event.agentId, (a) => {
      return { ...a, pid: undefined, status: 'lost' as const, endedAt: event.at };
    });
    if (agents === undefined) return refuse(job, event, `no agent ${event.agentId} on this job`);
    const who = agents.find((a) => a.id === event.agentId);
    if (who?.kind === 'phase' && isActive(job.phase) && who.phase === job.phase) {
      const session = who.sessionId === undefined ? {} : { session: { agentId: who.id, sessionId: who.sessionId } };
      return park(job, event, 'agent_failed', event.note ?? `${who.role}'s process disappeared`, { lost: true, ...session }, agents);
    }
    return touched(job, event, agents);
  },

  agent_recovered(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    const gone = job.agents.filter((a) => event.agentIds.includes(a.id) && a.status === 'running');
    if (gone.length === 0) return refuse(job, event, 'none of those agents is running');
    const agents = job.agents.map((a) => (gone.includes(a) ? { ...a, pid: undefined, status: 'lost' as const, endedAt: event.at } : a));
    // The phase's own agent is the one to pick up again; the others in its stage start over.
    const lead = gone.find((a) => a.kind === 'phase' && a.phase === job.phase) ?? gone[0] as AgentRecord;
    const recovery = { at: event.at, agentId: lead.id, phase: job.phase as AgentPhase, reason: event.reason };
    const resume = event.resumable && lead.sessionId !== undefined ? { resume: { agentId: lead.id, sessionId: lead.sessionId, note: RECOVERY_NOTE } } : {};
    return touched(job, event, agents, { recoveries: [...(job.recoveries ?? []), recovery], ...resume });
  },

  outputs_ok(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (verdictPhase(job.phase)) return refuse(job, event, 'this phase ends with a verdict, not with outputs_ok');
    const to = phaseAfter(job, job.phase);
    return because(moved(job, event, to, { feedback: undefined }), event.fix);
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
    if (outcome === undefined) return refuse(job, event, 'this phase takes no verdict');
    // Each review replaces what the plan before it said, even with nothing.
    return outcome(job.phase === 'plan_review' ? { ...job, planned: event.planned } : job, event);
  },

  plan_overlap(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (job.phase !== 'plan_review') return refuse(job, event, 'only a plan that just passed review is checked against other jobs');
    const shown = event.files.slice(0, 3).join(', ') + (event.files.length > 3 ? ` and ${event.files.length - 3} more` : '');
    const held = job.planFirst ? ' This job is plan-first, so go also approves the plan.' : '';
    const reason = `the plan passed review, but it touches ${shown}, which job ${event.other} ("${event.otherTitle}") is also changing and is already past planning.${held}`;
    return park(job, event, 'parallel_overlap', reason, {}, [...job.agents], { planRounds: job.planRounds + 1 });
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
    if (kind === 'awaiting_approval') return refuse(job, event, 'answer its approval requests with "mind approve <id>" or "mind deny <id>", or cancel the job');
    if (kind === 'stopped') return refuse(job, event, 'MIND was stopped on purpose. Run "mind resume" to bring it back, or cancel the job');
    const resumed = (at: AgentPhase, feedback: string | undefined, patch: Partial<Job> = {}): Job =>
      because(moved(job, event, 'queued', { park: undefined, resumeAt: at, feedback, ...patch }, `${kind} answered`), approves(event.answer) ? undefined : event.answer);
    if (kind === 'budget_exceeded') {
      if (!approves(event.answer)) return refuse(job, event, 'reply approve to raise the budget and carry on, or cancel the job');
      const resume = job.park.session === undefined ? {} : { resume: { ...job.park.session, note: BUDGET_APPROVED_NOTE } };
      return resumed(from, undefined, { budgetRaises: (job.budgetRaises ?? 0) + 1, ...resume });
    }
    if (kind === 'dirty_checkout') {
      // Building on top of the user's changes needs their yes. Any other answer checks the checkout again.
      return resumed(from, undefined, approves(event.answer) && job.checkout !== undefined ? { checkout: { ...job.checkout, dirtyApproved: true } } : {});
    }
    if (kind === 'verification_failed') {
      if (answerWord(event.answer) === 'accept') return resumed('review', undefined, { unverified: `the user accepted the job although ${job.park.reason}` });
      const note = `${job.park.reason}. The output is in evidence/ in the job directory. ${event.answer}`;
      return resumed('build', note, { verifyRounds: 0, ...toBuilder(job, note) });
    }
    if (kind === 'secret_detected') {
      const found = job.park.findings ?? [];
      if (answerWord(event.answer) === 'allow') {
        const allowedSecrets = [...new Set([...(job.allowedSecrets ?? []), ...found.map((f) => f.fingerprint)])];
        return job.park.atPush === true
          ? park(job, event, 'push_approval', 'the findings were allowed, so the commits are ready to push', {}, [...job.agents], { allowedSecrets })
          : resumed(from, undefined, { allowedSecrets });
      }
      const note = `${job.park.reason}: ${found.map(maskedFinding).join('; ')}. Remove them, or say why they are not secrets. ${event.answer}`;
      return resumed('build', note, toBuilder(job, note));
    }
    if (kind === 'push_approval') {
      // "push" is the harness's to carry out: it runs the push and reports it as push_result.
      if (answerWord(event.answer) !== 'done') return refuse(job, event, 'reply push to push the commits, or done to finish without pushing');
      return moved(job, event, 'done', { park: undefined, feedback: undefined }, 'push_approval: finished without pushing');
    }
    if (rule.retry) {
      // A job parked because its agent was lost picks the agent's session up again.
      const { session } = job.park;
      return resumed(from, event.answer, job.park.lost === true && session !== undefined ? { resume: { ...session, note: RECOVERY_NOTE } } : {});
    }
    if (approves(event.answer) && rule.approveTo !== undefined) {
      return rule.approveTo === 'done' ? moved(job, event, 'done', { park: undefined, feedback: undefined }, `${kind} approved`) : resumed(rule.approveTo, undefined, kind === 'plan_hold' && event.budgetUsd !== undefined ? { approvedUsd: event.budgetUsd, budgetRaises: undefined } : {});
    }
    const again = rule.otherwise ?? from;
    return resumed(again, event.answer, kind === 'rounds_exhausted' ? { planRounds: 0 } : {});
  },

  checkout_blocked(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (job.checkout === undefined || job.phase !== 'build') return refuse(job, event, 'only a direct-mode job about to build checks its checkout');
    return park(job, event, event.kind, event.reason);
  },

  base_moved(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (job.checkout === undefined) return refuse(job, event, 'only a direct-mode job pulls into its checkout');
    return touched(job, event, [...job.agents], { baseRef: event.baseRef });
  },

  push_result(job, event) {
    if (job.phase !== 'need_human' || job.park?.kind !== 'push_approval' || job.checkout === undefined) return refuse(job, event, 'the job is not waiting to push');
    const checkout = { ...job.checkout, push: { ...event.push, at: event.at } };
    if (event.push.ok) return moved(job, event, 'done', { park: undefined, feedback: undefined, checkout }, `pushed ${commitsOf(event.push.commits)} to ${event.push.remote} ${event.push.target}`);
    const reason = `the push to ${event.push.remote} failed: ${event.push.detail.trim() || 'git gave no reason'}. Fix it and reply push to try again, or done to finish without pushing`;
    return park(job, event, 'push_approval', reason, {}, [...job.agents], { checkout });
  },

  stop(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    const agents = job.agents.map((a) => (a.status === 'running' ? { ...a, pid: undefined, status: 'stopped' as const, endedAt: event.at } : a));
    if (agents.every((a, i) => a === job.agents[i])) return refuse(job, event, 'no agent is running');
    return park(job, event, 'stopped', event.reason === undefined ? 'MIND was stopped' : `MIND was stopped: ${event.reason}`, event.session === undefined ? {} : { session: event.session }, agents);
  },

  unstop(job, event) {
    if (job.phase !== 'need_human' || job.park?.kind !== 'stopped') return refuse(job, event, 'the job was not stopped');
    const { from, session } = job.park;
    const resume = session === undefined ? {} : { resume: { ...session, note: STOPPED_NOTE } };
    return moved(job, event, 'queued', { park: undefined, resumeAt: from, feedback: undefined, ...resume }, 'stopped: resumed');
  },

  verify_failed(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (job.phase !== 'review') return refuse(job, event, 'only a job about to be reviewed is verified');
    const rounds = job.verifyRounds ?? 0;
    const what = `"${event.command}" ${event.exitCode === null ? 'did not finish' : `exited with code ${event.exitCode}`}`;
    if (rounds >= event.maxRounds) return because(park(job, event, 'verification_failed', `${what}, after ${rounds} round${rounds === 1 ? '' : 's'} with the builder`, { missing: [event.command] }), telling(event.tail));
    const note = `The harness ran the plan's test command ${what}. Fix the cause, commit, and stop. Its output:\n${event.tail}`;
    return because(moved(job, event, 'build', { verifyRounds: rounds + 1, ...toBuilder(job, note) }, `verify round ${rounds + 1}: ${what}`), telling(event.tail));
  },

  verify_blocked(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    if (job.phase !== 'review') return refuse(job, event, 'only a job about to be reviewed is verified');
    // No session: the yes resumes the phase from its start, which runs the plan's test commands again.
    return park(job, event, 'awaiting_approval', `the plan's tests need ${event.approvals.map((a) => `"${a.command}"`).join(', ')}, which MIND runs only with your approval`, { approvals: event.approvals });
  },

  verify_done(job, event) {
    const bad = needsAgentPhase(job, event);
    if (bad) return bad;
    return { ...job, unverified: event.unverified, updatedAt: event.at };
  },

  secrets_found(job, event) {
    const where = event.atPush === true ? 'the commits about to be pushed' : 'the work';
    const reason = `the secret scan found ${event.findings.length} possible secret${event.findings.length === 1 ? '' : 's'} in ${where}`;
    const extra = { findings: event.findings, missing: event.findings.map(maskedFinding), ...(event.atPush === true ? { atPush: true } : {}) };
    if (event.atPush === true) {
      if (job.phase !== 'need_human' || job.park?.kind !== 'push_approval') return refuse(job, event, 'the job is not waiting to push');
      return park(job, event, 'secret_detected', reason, extra);
    }
    const bad = needsAgentPhase(job, event);
    return bad ?? park(job, event, 'secret_detected', reason, extra);
  },

  cancel(job, event) {
    if (isTerminal(job.phase)) return refuse(job, event, 'the job has already ended');
    const agents = job.agents.map((a) => (a.status === 'running' || a.status === 'pending' || a.status === 'standing' ? { ...a, status: 'stopped' as const, endedAt: event.at } : a));
    return moved({ ...job, agents }, event, 'cancelled', { park: undefined, resumeAt: undefined });
  },
};

const verdictPhase = (p: Phase): boolean => VERDICTS[p as AgentPhase] !== undefined;

/** When the job last finished a phase's work, by its outputs being accepted or a verdict being given. */
export const lastPhaseFinish = (job: Pick<Job, 'history' | 'createdAt'>): number =>
  Date.parse(job.history.findLast((h) => h.event === 'outputs_ok' || h.event === 'verdict')?.at ?? job.createdAt);
