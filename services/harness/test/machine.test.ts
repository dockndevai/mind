import { JOB_TYPE_SPECS, MAX_PLAN_ROUNDS, PHASES, isJobError, jobCost, type Job, type JobEvent, type Phase } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { approves, next, phaseAfter, phasesOf } from '../src/machine.js';
import { agent, job } from './helpers.js';

const at = '2026-12-02T10:00:00.000Z';
type E = JobEvent extends infer T ? (T extends unknown ? Omit<T, 'at'> : never) : never;
const ok = (j: Job, e: E): Job => {
  const r = next(j, { ...e, at } as JobEvent);
  if (isJobError(r)) throw new Error(r.error);
  return r;
};
const refused = (j: Job, e: E): string => {
  const r = next(j, { ...e, at } as JobEvent);
  if (!isJobError(r)) throw new Error(`expected a refusal, got ${r.phase}`);
  return r.error;
};
const parked = (kind: string, from: string, extra: Partial<Job> = {}): Job =>
  job({ phase: 'need_human', park: { from, kind, reason: 'r', missing: [] } as Job['park'], ...extra });

describe('phase order', () => {
  it('follows the job type table and skips test unless tagged', () => {
    expect(phasesOf(job())).toEqual(['plan', 'plan_review', 'build', 'review']);
    expect(phasesOf(job({ tags: ['ui'] }))).toEqual(['plan', 'plan_review', 'build', 'test', 'review']);
    expect(phasesOf(job({ type: 'cleanup' }))).toEqual(['execute']);
    expect(phaseAfter(job(), 'intake')).toBe('plan');
    expect(phaseAfter(job({ tags: ['qa'] }), 'build')).toBe('test');
    expect(phaseAfter(job(), 'review')).toBe('done');
    expect(JOB_TYPE_SPECS.review.phases).toEqual(['execute']);
  });
});

describe('slot', () => {
  it('admits a new job to its first phase, or queues it', () => {
    expect(ok(job({ phase: 'intake' }), { type: 'slot', granted: true }).phase).toBe('plan');
    expect(ok(job({ phase: 'intake', type: 'review' }), { type: 'slot', granted: true }).phase).toBe('execute');
    expect(ok(job({ phase: 'intake' }), { type: 'slot', granted: false }).phase).toBe('queued');
  });
  it('sends a queued job to where it was going, and leaves it queued without a slot', () => {
    expect(ok(job({ phase: 'queued', resumeAt: 'build' }), { type: 'slot', granted: true })).toMatchObject({ phase: 'build' });
    expect(ok(job({ phase: 'queued' }), { type: 'slot', granted: true }).phase).toBe('plan');
    expect(ok(job({ phase: 'queued' }), { type: 'slot', granted: false }).phase).toBe('queued');
  });
  it('refuses a job that is already running', () => {
    expect(refused(job(), { type: 'slot', granted: true })).toMatch(/only a new or queued job/);
  });
});

describe('agent events', () => {
  it('records a started agent, replacing an earlier attempt', () => {
    const started = ok(job(), { type: 'agent_started', agent: agent() });
    expect(started.agents).toHaveLength(1);
    expect(ok(started, { type: 'agent_started', agent: agent({ attempts: 2 }) }).agents).toEqual([expect.objectContaining({ attempts: 2 })]);
  });
  it('marks a clean exit done and a job-scoped helper standing', () => {
    const j = job({ phase: 'build', agents: [agent({ id: 'b', role: 'builder', phase: 'build' }), agent({ id: 'h', role: 'helper', kind: 'helper', phase: 'build', scope: 'job' })] });
    const a = ok(j, { type: 'agent_exited', agentId: 'b', code: 0, outputLines: 12, costUsd: 0.5 });
    expect(a.agents[0]).toMatchObject({ status: 'done', exitCode: 0, outputLines: 12, costUsd: 0.5 });
    expect(a.agents[0]?.inputTokens).toBeUndefined();
    expect(a.agents[0]?.pid).toBeUndefined();
    expect(ok(j, { type: 'agent_exited', agentId: 'h', code: 0 }).agents[1]?.status).toBe('standing');
  });
  it('adds cost and tokens over attempts, and the job cost is the sum over its agents', () => {
    const j = job({ phase: 'build', agents: [agent({ id: 'b', role: 'builder', phase: 'build' }), agent({ id: 'p', role: 'planner' })] });
    const first = ok(j, { type: 'agent_exited', agentId: 'b', code: 1, costUsd: 0.25, inputTokens: 1000, outputTokens: 100 });
    const retry = ok({ ...first, phase: 'build', park: undefined }, { type: 'agent_exited', agentId: 'b', code: 0, costUsd: 0.5, inputTokens: 2000, outputTokens: 50 });
    expect(retry.agents[0]).toMatchObject({ costUsd: 0.75, inputTokens: 3000, outputTokens: 150 });
    const other = ok(retry, { type: 'agent_exited', agentId: 'p', code: 0, costUsd: 0.1, inputTokens: 40, outputTokens: 10 });
    expect(jobCost(other).costUsd).toBeCloseTo(0.85);
    expect(jobCost(other)).toMatchObject({ inputTokens: 3040, outputTokens: 160 });
    expect(jobCost(job())).toEqual({ costUsd: 0, inputTokens: 0, outputTokens: 0 });
  });
  it('keeps what earlier attempts cost when a retry starts and replaces the agent\'s record', () => {
    const j = job({ phase: 'plan', agents: [agent({ costUsd: 0.2, inputTokens: 2000, outputTokens: 200, status: 'done' })] });
    const retried = ok(j, { type: 'agent_started', agent: agent({ attempts: 2 }) });
    expect(retried.agents[0]).toMatchObject({ attempts: 2, status: 'running', costUsd: 0.2, inputTokens: 2000, outputTokens: 200 });
    const finished = ok(retried, { type: 'agent_exited', agentId: 'planner', code: 0, costUsd: 0.2, inputTokens: 2000, outputTokens: 200 });
    expect(finished.agents[0]).toMatchObject({ costUsd: 0.4, inputTokens: 4000, outputTokens: 400 });
  });
  it('parks the job when a phase agent fails, but not when a helper does', () => {
    const j = job({ phase: 'build', agents: [agent({ id: 'b', role: 'builder', phase: 'build' }), agent({ id: 'h', role: 'helper', kind: 'helper', phase: 'build' })] });
    const builder = ok(j, { type: 'agent_exited', agentId: 'b', code: 1 });
    expect(builder).toMatchObject({ phase: 'need_human', park: { from: 'build', kind: 'agent_failed' } });
    expect(builder.agents[0]?.status).toBe('failed');
    const helper = ok(j, { type: 'agent_exited', agentId: 'h', code: 1 });
    expect(helper.phase).toBe('build');
    expect(helper.agents[1]?.status).toBe('failed');
  });
  it('refuses an exit from an agent the job never had', () => {
    expect(refused(job(), { type: 'agent_exited', agentId: 'ghost', code: 0 })).toMatch(/no agent ghost/);
  });
  it('marks a lost agent and parks the job when it was the phase agent', () => {
    const j = job({ agents: [agent({ pid: 99 })] });
    const lost = ok(j, { type: 'agent_lost', agentId: 'planner' });
    expect(lost).toMatchObject({ phase: 'need_human', park: { kind: 'agent_failed' } });
    expect(lost.agents[0]).toMatchObject({ status: 'lost' });
  });
});

describe('outputs', () => {
  it('moves to the next phase when outputs are fine', () => {
    expect(ok(job(), { type: 'outputs_ok' }).phase).toBe('plan_review');
    expect(ok(job({ phase: 'build' }), { type: 'outputs_ok' }).phase).toBe('review');
    expect(ok(job({ phase: 'build', tags: ['e2e'] }), { type: 'outputs_ok' }).phase).toBe('test');
    expect(ok(job({ phase: 'test' }), { type: 'outputs_ok' }).phase).toBe('review');
    expect(ok(job({ phase: 'execute', type: 'cleanup' }), { type: 'outputs_ok' }).phase).toBe('done');
  });
  it('refuses outputs_ok in a phase that ends in a verdict', () => {
    expect(refused(job({ phase: 'plan_review' }), { type: 'outputs_ok' })).toMatch(/verdict/);
    expect(refused(job({ phase: 'review' }), { type: 'outputs_ok' })).toMatch(/verdict/);
  });
  it('parks with the exact missing items and blames the phase agent', () => {
    const j = job({ agents: [agent()] });
    const r = ok(j, { type: 'outputs_missing', missing: ['plan.md: section "Goal"', 'plan.md: section "Acceptance"'] });
    expect(r).toMatchObject({ phase: 'need_human', park: { kind: 'missing_outputs', missing: ['plan.md: section "Goal"', 'plan.md: section "Acceptance"'] } });
    expect(r.agents[0]?.status).toBe('failed');
  });
  it('parks as no_verdict when the reviewer gave none', () => {
    expect(ok(job({ phase: 'plan_review' }), { type: 'outputs_missing', missing: ['plan-review.md'], noVerdict: true }).park?.kind).toBe('no_verdict');
  });
  it('blames only the named agents', () => {
    const j = job({ phase: 'build', agents: [agent({ id: 'b', role: 'builder', phase: 'build' }), agent({ id: 'h', role: 'helper', kind: 'helper', phase: 'build', status: 'done' })] });
    const r = ok(j, { type: 'outputs_missing', missing: ['helpers/h.md'], blame: ['h'] });
    expect(r.agents.map((a) => a.status)).toEqual(['running', 'failed']);
  });
  it('refuses an empty missing list', () => {
    expect(refused(job(), { type: 'outputs_missing', missing: [] })).toMatch(/name what is missing/);
  });
});

describe('plan review verdicts', () => {
  const inReview = (over: Partial<Job> = {}): Job => job({ phase: 'plan_review', ...over });
  it('pass goes to build and counts the round', () => {
    expect(ok(inReview(), { type: 'verdict', verdict: 'pass' })).toMatchObject({ phase: 'build', planRounds: 1 });
  });
  it('pass holds a plan-first job for the user', () => {
    expect(ok(inReview({ planFirst: true }), { type: 'verdict', verdict: 'pass' })).toMatchObject({ phase: 'need_human', planRounds: 1, park: { from: 'plan_review', kind: 'plan_hold' } });
  });
  it('fail returns to plan with the critique attached', () => {
    expect(ok(inReview(), { type: 'verdict', verdict: 'fail', critique: 'too vague' })).toMatchObject({ phase: 'plan', planRounds: 1, planRejections: 1, feedback: 'too vague' });
  });
  it(`parks after ${MAX_PLAN_ROUNDS} failed rounds`, () => {
    expect(ok(inReview({ planRounds: MAX_PLAN_ROUNDS - 2 }), { type: 'verdict', verdict: 'fail' }).phase).toBe('plan');
    const last = ok(inReview({ planRounds: MAX_PLAN_ROUNDS - 1 }), { type: 'verdict', verdict: 'fail' });
    expect(last).toMatchObject({ phase: 'need_human', planRounds: MAX_PLAN_ROUNDS, planRejections: 1, park: { kind: 'rounds_exhausted' } });
  });
  it('need-human parks with the reviewer words', () => {
    expect(ok(inReview(), { type: 'verdict', verdict: 'need-human', critique: 'pick a db' })).toMatchObject({ phase: 'need_human', park: { kind: 'verdict_need_human', reason: 'pick a db' } });
  });
});

describe('a plan that overlaps another job', () => {
  const overlap: E = { type: 'plan_overlap', other: 'j9', otherTitle: 'Add login', files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'] };
  const inReview = (over: Partial<Job> = {}): Job => job({ phase: 'plan_review', ...over });
  it('parks the job after review, naming the other job and the first files', () => {
    const r = ok(inReview(), overlap);
    expect(r).toMatchObject({ phase: 'need_human', planRounds: 1, park: { from: 'plan_review', kind: 'parallel_overlap' } });
    expect(r.park?.reason).toContain('job j9 ("Add login")');
    expect(r.park?.reason).toContain('src/a.ts, src/b.ts, src/c.ts and 1 more');
  });
  it('builds on go and re-plans with anything else', () => {
    expect(ok(parked('parallel_overlap', 'plan_review'), { type: 'human_answer', answer: 'go' })).toMatchObject({ phase: 'queued', resumeAt: 'build' });
    expect(ok(parked('parallel_overlap', 'plan_review'), { type: 'human_answer', answer: 'avoid src/a.ts' })).toMatchObject({ phase: 'queued', resumeAt: 'plan', feedback: 'avoid src/a.ts' });
  });
  it('says that go also approves a plan-first job\'s plan', () => {
    expect(ok(inReview({ planFirst: true }), overlap).park?.reason).toContain('plan-first');
    expect(ok(inReview(), overlap).park?.reason).not.toContain('plan-first');
  });
  it('is refused outside plan review', () => {
    expect(refused(job({ phase: 'build' }), overlap)).toMatch(/just passed review/);
  });
});

describe('review verdicts', () => {
  it('pass ends the job; fail parks it as blocked and need-human as a question', () => {
    expect(ok(job({ phase: 'review' }), { type: 'verdict', verdict: 'pass' }).phase).toBe('done');
    expect(ok(job({ phase: 'review' }), { type: 'verdict', verdict: 'fail', critique: 'bug' })).toMatchObject({ phase: 'need_human', park: { kind: 'review_blocked', reason: 'bug' } });
    expect(ok(job({ phase: 'review' }), { type: 'verdict', verdict: 'need-human' }).park?.kind).toBe('review_question');
  });
  it('is refused in a phase with no verdict', () => {
    expect(refused(job({ phase: 'build' }), { type: 'verdict', verdict: 'pass' })).toMatch(/takes no verdict/);
  });
});

describe('question and timeout', () => {
  it('parks on a question and remembers who asked and the message', () => {
    const r = ok(job({ phase: 'build', agents: [agent({ id: 'builder', role: 'builder', phase: 'build' })] }), { type: 'question', asker: 'builder', question: 'which db?', messageId: 'm1' });
    expect(r).toMatchObject({ phase: 'need_human', inboxCursor: 'm1', park: { kind: 'agent_question', asker: 'builder', messageId: 'm1', reason: 'which db?' } });
  });
  it('parks on timeout and stops what was running', () => {
    const j = job({ phase: 'build', agents: [agent({ id: 'b', role: 'builder', phase: 'build', pid: 4 }), agent({ id: 'h', role: 'helper', kind: 'helper', phase: 'build', pid: 5 })] });
    const r = ok(j, { type: 'timeout' });
    expect(r).toMatchObject({ phase: 'need_human', park: { kind: 'timeout' } });
    expect(r.agents.map((a) => a.status)).toEqual(['failed', 'stopped']);
  });
  it('refuses both outside an agent phase', () => {
    expect(refused(job({ phase: 'queued' }), { type: 'timeout' })).toMatch(/no agent works/);
    expect(refused(job({ phase: 'done' }), { type: 'question', asker: 'a', question: 'q', messageId: 'm' })).toMatch(/no agent works/);
  });
});

describe('human answers', () => {
  it('approval words approve a held plan and anything else re-plans with the answer', () => {
    for (const word of ['approve', 'yes', 'go', 'lgtm', 'ok', 'build', 'OK.', ' Lgtm! ']) {
      expect(ok(parked('plan_hold', 'plan_review'), { type: 'human_answer', answer: word })).toMatchObject({ phase: 'queued', resumeAt: 'build' });
      expect(approves(word)).toBe(true);
    }
    for (const text of ['ok but add logging', 'no', 'use sqlite instead', '', 'approved by me']) {
      expect(ok(parked('plan_hold', 'plan_review'), { type: 'human_answer', answer: text })).toMatchObject({ phase: 'queued', resumeAt: 'plan', feedback: text });
    }
  });
  it('gives a plan that ran out of rounds a fresh budget when re-planned, and builds when approved', () => {
    expect(ok(parked('rounds_exhausted', 'plan_review', { planRounds: 3 }), { type: 'human_answer', answer: 'try X' })).toMatchObject({ resumeAt: 'plan', planRounds: 0, feedback: 'try X' });
    expect(ok(parked('rounds_exhausted', 'plan_review', { planRounds: 3 }), { type: 'human_answer', answer: 'go' })).toMatchObject({ resumeAt: 'build', planRounds: 3 });
    expect(ok(parked('verdict_need_human', 'plan_review'), { type: 'human_answer', answer: 'use postgres' })).toMatchObject({ resumeAt: 'plan', feedback: 'use postgres' });
  });
  it('retries the phase that was parked, whatever the answer says', () => {
    for (const kind of ['missing_outputs', 'no_verdict', 'agent_failed', 'timeout', 'agent_question', 'review_question']) {
      expect(ok(parked(kind, 'build'), { type: 'human_answer', answer: 'approve' })).toMatchObject({ phase: 'queued', resumeAt: 'build', feedback: 'approve' });
    }
  });
  it('ends a blocked review on approval and goes back to build otherwise', () => {
    expect(ok(parked('review_blocked', 'review'), { type: 'human_answer', answer: 'lgtm' }).phase).toBe('done');
    expect(ok(parked('review_blocked', 'review'), { type: 'human_answer', answer: 'fix the null check' })).toMatchObject({ resumeAt: 'build', feedback: 'fix the null check' });
  });
  it('is refused when the job is not waiting', () => {
    expect(refused(job(), { type: 'human_answer', answer: 'x' })).toMatch(/not waiting/);
  });
});

describe('cancel', () => {
  it('ends any live job, stopping its agents', () => {
    for (const phase of PHASES.filter((p: Phase) => p !== 'done' && p !== 'cancelled')) {
      const r = ok(job({ phase, agents: [agent({ status: 'running' })] }), { type: 'cancel' });
      expect(r.phase).toBe('cancelled');
      expect(r.agents[0]?.status).toBe('stopped');
    }
  });
  it('refuses a job that has ended', () => {
    expect(refused(job({ phase: 'done' }), { type: 'cancel' })).toMatch(/already ended/);
    expect(refused(job({ phase: 'cancelled' }), { type: 'cancel' })).toMatch(/already ended/);
  });
});

describe('history', () => {
  it('records each transition and never mutates its input', () => {
    const before = job();
    const frozen = JSON.stringify(before);
    const after = ok(before, { type: 'outputs_ok' });
    expect(JSON.stringify(before)).toBe(frozen);
    expect(after.history).toEqual([{ at, from: 'plan', to: 'plan_review', event: 'outputs_ok' }]);
    expect(after.updatedAt).toBe(at);
  });
});

describe('approvals and budgets', () => {
  const asked = [{ id: 'ap_aaaaaaaa', command: 'pnpm add left-pad', grants: ['pnpm add left-pad'], status: 'pending' as const }];
  const builder = agent({ id: 'builder', role: 'builder', phase: 'build', sessionId: 'sess-1', startedAt: '2026-12-02T09:00:00.000Z' });
  const building = (): Job => job({ phase: 'build', agents: [builder] });
  const exit = { agentId: 'builder', code: 0 as number | null, costUsd: 0.2, turns: 3 };

  it('parks a blocked agent for approval, keeps its session, and records what the attempt cost and how long it ran', () => {
    const j = ok(building(), { type: 'agent_blocked', ...exit, block: { kind: 'approval', approvals: asked } });
    expect(j).toMatchObject({ phase: 'need_human', park: { kind: 'awaiting_approval', from: 'build', approvals: asked, session: { agentId: 'builder', sessionId: 'sess-1' } } });
    expect(j.agents[0]).toMatchObject({ status: 'stopped', costUsd: 0.2, turns: 3, runMs: 3_600_000 });
  });

  it('keeps waiting until every request is answered, then queues the phase with the grants and a note for the agent', () => {
    const two = [...asked, { id: 'ap_bbbbbbbb', command: 'npm i x', grants: ['npm i x'], status: 'pending' as const }];
    const j1 = ok(building(), { type: 'agent_blocked', ...exit, block: { kind: 'approval', approvals: two } });
    const j2 = ok(j1, { type: 'approval_answered', approvalId: 'ap_aaaaaaaa', status: 'approved' });
    expect(j2.phase).toBe('need_human');
    expect(j2.park?.approvals?.map((a) => a.status)).toEqual(['approved', 'pending']);
    const j3 = ok(j2, { type: 'approval_answered', approvalId: 'ap_bbbbbbbb', status: 'denied' });
    expect(j3).toMatchObject({ phase: 'queued', resumeAt: 'build', grants: ['pnpm add left-pad'], resume: { agentId: 'builder', sessionId: 'sess-1' } });
    expect(j3.park).toBeUndefined();
    expect(j3.resume?.note).toContain('approved "pnpm add left-pad"');
    expect(j3.resume?.note).toContain('declined "npm i x"');
  });

  it('refuses an approval it is not waiting on, and a plain answer to an approval park', () => {
    const j = ok(building(), { type: 'agent_blocked', ...exit, block: { kind: 'approval', approvals: asked } });
    expect(refused(j, { type: 'approval_answered', approvalId: 'ap_other', status: 'approved' })).toMatch(/not waiting on ap_other/);
    expect(refused(job(), { type: 'approval_answered', approvalId: 'ap_aaaaaaaa', status: 'approved' })).toMatch(/not waiting for an approval/);
    expect(refused(j, { type: 'human_answer', answer: 'yes' })).toMatch(/mind approve/);
  });

  it('clears the resume note when that agent starts again, and not when another does', () => {
    const queued = job({ phase: 'build', resume: { agentId: 'builder', sessionId: 's', note: 'n' }, agents: [builder] });
    expect(ok(queued, { type: 'agent_started', agent: agent({ id: 'helper-x', role: 'helper', kind: 'helper', phase: 'build' }) }).resume).toBeDefined();
    expect(ok(queued, { type: 'agent_started', agent: { ...builder, attempts: 2 } }).resume).toBeUndefined();
  });

  it('parks on a budget, naming it, and approving raises the ceiling and resumes the session', () => {
    const j = ok(building(), { type: 'agent_blocked', ...exit, block: { kind: 'budget', budget: 'agent_cost', limit: 5, spent: 5.2 } });
    expect(j.park).toMatchObject({ kind: 'budget_exceeded', budget: { name: 'agent_cost', limit: 5, spent: 5.2 }, session: { sessionId: 'sess-1' } });
    expect(j.park?.reason).toBe('the per-agent cost budget ran out: $5.20 spent of $5.00 allowed');
    expect(refused(j, { type: 'human_answer', answer: 'cheaper please' })).toMatch(/approve to raise the budget/);
    expect(ok(j, { type: 'human_answer', answer: 'approve' })).toMatchObject({ phase: 'queued', resumeAt: 'build', budgetRaises: 1, resume: { agentId: 'builder' } });
    const again = ok(ok(ok(j, { type: 'human_answer', answer: 'go' }), { type: 'slot', granted: true }), { type: 'budget_exceeded', budget: 'job_minutes', limit: 480, spent: 481 });
    expect(again.park?.reason).toBe('the job time budget ran out: 481 minutes spent of 480 minutes allowed');
    expect(ok(again, { type: 'human_answer', answer: 'approve' }).budgetRaises).toBe(2);
  });

  it('parks a job that has used its whole-job budget before the phase starts', () => {
    const j = ok(job({ phase: 'review' }), { type: 'budget_exceeded', budget: 'job_cost', limit: 20, spent: 21 });
    expect(j.park).toMatchObject({ kind: 'budget_exceeded', from: 'review' });
    expect(refused(job({ phase: 'queued' }), { type: 'budget_exceeded', budget: 'job_cost', limit: 20, spent: 21 })).toMatch(/no agent works in this phase/);
  });
});
