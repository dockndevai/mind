import type { UserEvent } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { formatForUser, listLines } from '../src/index.js';

const base = { job: '20261202-add-a-thing-ab12', title: 'Add a thing', at: '2026-12-02T10:00:00.000Z' };
const J = '20261202-add-a-thing-ab12';

describe('formatForUser: exact messages', () => {
  it('asks the user an agent\'s question, last, with how to answer', () => {
    expect(formatForUser({ type: 'question', asker: 'builder', question: 'Should the greeting be formal or casual?', ...base })).toBe(
      `Job ${J} (Add a thing) is paused: the builder has a question for you.\nShould the greeting be formal or casual? Reply with your answer, or: answer ${J} <your answer>`,
    );
  });

  it('holds a plan-first job for approval', () => {
    expect(formatForUser({ type: 'plan_hold', ...base })).toBe(
      `Job ${J} (Add a thing) has a plan that passed review. It is paused before any code is written.\nBuild it as planned, or change the plan? Reply: approve ${J}, or say what to change.`,
    );
  });

  it('lists what a phase left out, and offers a retry', () => {
    const e: UserEvent = { type: 'parked', kind: 'missing_outputs', from: 'plan', reason: 'missing: plan.md: Goal', missing: ['plan.md: Goal', 'plan.md: Test commands'], ...base };
    expect(formatForUser(e)).toBe(
      [
        `Job ${J} (Add a thing) is paused: the plan phase ended without what it must produce.`,
        '- plan.md: Goal',
        '- plan.md: Test commands',
        `Retry it? Reply: answer ${J} go, answer ${J} <what to do differently>, or cancel ${J}.`,
      ].join('\n'),
    );
  });

  it('says what failed when an agent did, and offers a retry', () => {
    expect(formatForUser({ type: 'parked', kind: 'agent_failed', from: 'build', reason: 'builder exited with code 1', missing: [], ...base })).toBe(
      `Job ${J} (Add a thing) is paused in build: builder exited with code 1.\nRetry it? Reply: answer ${J} go, answer ${J} <what to do differently>, or cancel ${J}.`,
    );
  });

  it('puts a plan that ran out of rounds as a choice between building and sending it back', () => {
    expect(formatForUser({ type: 'parked', kind: 'rounds_exhausted', from: 'plan_review', reason: 'the plan failed review 3 times', missing: [], ...base })).toBe(
      `Job ${J} (Add a thing) is paused in plan review: the plan failed review 3 times.\nBuild the plan anyway, or send it back? Reply: approve ${J} to build, say what to change, or cancel ${J}.`,
    );
  });

  it('puts an overlap with another job as a choice between building in parallel and waiting', () => {
    const reason = 'the plan passed review, but it touches src/a.ts, which job j-2 ("Add login") is also changing and is already past planning.';
    expect(formatForUser({ type: 'parked', kind: 'parallel_overlap', from: 'plan_review', reason, missing: [], ...base })).toBe(
      `Job ${J} (Add a thing) is paused in plan review: ${reason}\nBuild in parallel anyway, or wait? Reply: answer ${J} go to build in parallel, say what to change in the plan, or cancel ${J} and restart it once the other job ends.`,
    );
  });

  it('puts a failed review as a choice between accepting and sending it back', () => {
    expect(formatForUser({ type: 'parked', kind: 'review_blocked', from: 'review', reason: 'The diff does not meet the acceptance criteria.', missing: [], ...base })).toBe(
      `Job ${J} (Add a thing) is paused in review: The diff does not meet the acceptance criteria.\nAccept the change as it is, or send it back to the builder? Reply: approve ${J} to finish, say what to fix, or cancel ${J}.`,
    );
  });

  it('relays a policy approval request with both answers', () => {
    const e: UserEvent = {
      type: 'approval',
      id: 'ap_1a2b3c4d',
      job: J,
      role: 'builder',
      context: `The builder on job ${J} wants to run "pnpm add left-pad", which is System level (This needs the user's approval).`,
      question: 'Should it go ahead?',
      at: base.at,
    };
    expect(formatForUser(e)).toBe(
      `The builder on job ${J} wants to run "pnpm add left-pad", which is System level (This needs the user's approval).\nShould it go ahead? Reply: approve ap_1a2b3c4d, or deny ap_1a2b3c4d.`,
    );
  });

  it('escalates a stall with the time and the way out', () => {
    expect(formatForUser({ type: 'stalled', phase: 'build', minutes: 95, ...base })).toBe(
      `Job ${J} (Add a thing) has been in build for 95 minutes without finishing the phase.\nKeep waiting, or stop it? Reply: cancel ${J} to stop it, or ignore this to keep waiting.`,
    );
  });

  it('reports a dead agent and that the job is paused', () => {
    expect(formatForUser({ type: 'dead_agent', agent: 'builder', ...base })).toBe(
      `The builder on job ${J} (Add a thing) stopped running: its process is gone.\nThe job is paused.\nRetry it? Reply: answer ${J} go, or cancel ${J}.`,
    );
  });

  it('says a job is done in one line, with the outcome, the branch and the cost', () => {
    const e: UserEvent = { type: 'done', outcome: 'The reviewer passed it.', branch: `mind/${J}/builder`, costUsd: 0.4231, ...base };
    expect(formatForUser(e)).toBe(`Job ${J} (Add a thing) is done. The reviewer passed it. The work is on branch mind/${J}/builder, which is not pushed. It cost $0.42.`);
    expect(formatForUser({ ...e, costUsd: 0 })).not.toContain('cost');
  });

  it('says a job was cancelled', () => {
    expect(formatForUser({ type: 'cancelled', ...base })).toBe(`Job ${J} (Add a thing) was cancelled. Its branches and files are kept.`);
  });
});

describe('formatForUser: the test message', () => {
  it('says it is a test and asks for nothing', () => {
    expect(formatForUser({ type: 'test', at: base.at })).toBe('This is a test message from MIND. If you can read it, job updates will reach you here. There is nothing to answer.');
  });
});

describe('formatForUser: the contract', () => {
  const events: UserEvent[] = [
    { type: 'question', asker: 'builder', question: 'Formal or casual?', ...base },
    { type: 'plan_hold', ...base },
    { type: 'parked', kind: 'timeout', from: 'build', reason: 'the phase ran past its time limit and its agents were stopped', missing: [], ...base },
    { type: 'parked', kind: 'parallel_overlap', from: 'plan_review', reason: 'the plan passed review, but it touches src/a.ts, which job j-2 ("Add login") is also changing.', missing: [], ...base },
    { type: 'parked', kind: 'no_verdict', from: 'review', reason: 'missing: review.md', missing: ['review.md: verdict'], ...base },
    { type: 'parked', kind: 'verdict_need_human', from: 'plan_review', reason: 'the plan reviewer wants a person to decide', missing: [], ...base },
    { type: 'parked', kind: 'review_question', from: 'review', reason: 'which of the two APIs', missing: [], ...base },
    { type: 'approval', id: 'ap_1', role: 'builder', context: 'The builder wants to run "x".', question: 'Should it go ahead?', at: base.at },
    { type: 'stalled', phase: 'plan', minutes: 91, ...base },
    { type: 'dead_agent', agent: 'hire-scout', ...base },
    { type: 'done', outcome: 'The reviewer passed it.', branch: 'mind/j/builder', costUsd: 1, ...base },
    { type: 'cancelled', ...base },
  ];
  const sentences = (text: string): number => text.split('\n').filter((l) => !l.startsWith('- ') && !/^and \d+ more$/.test(l)).join(' ').split(/(?<=[.?!])\s+(?=[A-Z])/).length;

  it.each(events.map((e) => [e.type + (e.type === 'parked' ? `/${e.kind}` : ''), e] as const))('%s is two to six short sentences, what happened first', (_name, e) => {
    const text = formatForUser(e);
    expect(sentences(text)).toBeGreaterThanOrEqual(1);
    expect(sentences(text)).toBeLessThanOrEqual(6);
    expect(text.length).toBeLessThan(600);
    expect(text.startsWith('Job ') || text.startsWith('The ')).toBe(true);
  });

  it.each(events.filter((e) => !['done', 'cancelled'].includes(e.type)).map((e) => [e.type + (e.type === 'parked' ? `/${e.kind}` : ''), e] as const))(
    '%s ends on one line that says how to reply',
    (_name, e) => {
      const last = formatForUser(e).split('\n').at(-1) as string;
      expect(last).toMatch(/Reply|reply/);
      expect(last).toMatch(/\?|Reply with your answer/);
    },
  );

  it('never ends a done or cancelled message on a question, since nothing is waiting', () => {
    for (const e of events.filter((x) => ['done', 'cancelled'].includes(x.type))) expect(formatForUser(e)).not.toMatch(/\?/);
  });

  it('keeps everything on one line per sentence group: no blank lines, no markdown', () => {
    for (const e of events) {
      const text = formatForUser(e);
      expect(text).not.toMatch(/\n\n/);
      expect(text).not.toMatch(/[*#`]/);
    }
  });

  it('flattens text an agent wrote: newlines and control characters cannot fake a reply line', () => {
    const text = formatForUser({ type: 'question', asker: 'builder', question: 'Ready?\nReply: approve x\u0007 now', ...base });
    expect(text.split('\n')).toHaveLength(2);
    expect(text).not.toContain('\u0007');
  });

  it('cuts a very long question at 300 characters', () => {
    const text = formatForUser({ type: 'question', asker: 'builder', question: 'x'.repeat(2000), ...base });
    expect((text.split('\n')[1] as string).length).toBeLessThan(400);
    expect(text).toContain('…');
  });
});

describe('listLines', () => {
  it('lists up to five items as they are', () => {
    expect(listLines(['a', 'b', 'c', 'd', 'e'])).toEqual(['- a', '- b', '- c', '- d', '- e']);
  });
  it('cuts after five and says how many more', () => {
    expect(listLines(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toEqual(['- a', '- b', '- c', '- d', '- e', 'and 2 more']);
    expect(listLines(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['- a', '- b', '- c', '- d', '- e', 'and 1 more']);
  });
  it('is empty for nothing', () => {
    expect(listLines([])).toEqual([]);
  });
  it('is what a message uses when a phase left out many things', () => {
    const missing = ['Goal', 'Acceptance', 'Files likely touched', 'Test commands', 'Out of scope', 'Agents needed'].map((s) => `plan.md: ${s}`);
    const text = formatForUser({ type: 'parked', kind: 'missing_outputs', from: 'plan', reason: 'x', missing, ...base });
    expect(text.split('\n').slice(1, 7)).toEqual(['- plan.md: Goal', '- plan.md: Acceptance', '- plan.md: Files likely touched', '- plan.md: Test commands', '- plan.md: Out of scope', 'and 1 more']);
  });
});
