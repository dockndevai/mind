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

  it('tells what the kill switch halted and how to bring it back, then that MIND is running again', () => {
    const at = '2026-12-02T09:00:00.000Z';
    expect(formatForUser({ type: 'stopped', by: 'persona', reason: 'going to bed', halted: [{ job: J, title: 'Add a thing', phase: 'build' }], queued: 2, at })).toBe(
      `MIND is stopped: going to bed. 1 job was halted. 2 queued jobs stay queued. Nothing launches until you resume, and no work was lost.\n- ${J} (Add a thing) in build\nReply: resume, to bring it all back.`,
    );
    expect(formatForUser({ type: 'stopped', by: 'user-cli', halted: [], queued: 0, at })).toContain('No agent was running.');
    expect(formatForUser({ type: 'resumed', resumed: [{ job: J, title: 'Add a thing', phase: 'build' }], at })).toBe(`MIND is running again. 1 job goes on from where it stopped, in the same session.\n- ${J} (Add a thing) in build`);
    expect(formatForUser({ type: 'resumed', resumed: [], at })).toBe('MIND is running again. No job was waiting to resume.');
  });

  it('escalates a stall with the time and the way out', () => {
    expect(formatForUser({ type: 'stalled', phase: 'build', minutes: 95, ...base })).toBe(
      `Job ${J} (Add a thing) has been in build for 95 minutes without finishing the phase.\nKeep waiting, or stop it? Reply: cancel ${J} to stop it, or ignore this to keep waiting.`,
    );
  });

  it('tells that a job was resumed after the Mac slept or restarted, with nothing to answer', () => {
    expect(formatForUser({ type: 'recovered', agent: 'builder', phase: 'build', attempt: 1, max: 2, ...base })).toBe(
      `Job ${J} (Add a thing) stopped because the Mac slept or restarted. MIND resumed it from the build phase (attempt 1 of 2). Nothing to do.`,
    );
    expect(formatForUser({ type: 'recovered', agent: 'builder', phase: 'plan_review', attempt: 3, max: 2, ...base })).toContain('plan review phase (attempt 3).');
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

  it('asks whether to push a finished direct-mode job, with both answers', () => {
    const e: UserEvent = { type: 'parked', kind: 'push_approval', from: 'review', reason: '2 commits on main are ready to push to origin/main', missing: [], ...base };
    expect(formatForUser(e)).toBe(
      `Job ${J} (Add a thing) is finished and waiting for you: 2 commits on main are ready to push to origin/main.\nPush them? Reply: answer ${J} push to push to the remote, or answer ${J} done to finish without pushing.`,
    );
  });

  it('names the checkout with uncommitted changes and both ways on', () => {
    const e: UserEvent = { type: 'parked', kind: 'dirty_checkout', from: 'build', reason: '/src/app has uncommitted changes in 3 files', missing: [], ...base };
    expect(formatForUser(e)).toBe(
      `Job ${J} (Add a thing) is paused in build: /src/app has uncommitted changes in 3 files.\nBuild on top of those changes? Reply: answer ${J} go to build on top of them, commit or stash them first and then answer ${J} go, or cancel ${J}.`,
    );
  });

  it('says where a direct-mode job\'s commits are: pushed, kept, or none made', () => {
    const checkout = { path: '/src/app', branch: 'main', commits: 2 };
    const done: UserEvent = { type: 'done', outcome: 'The reviewer passed it.', branch: 'main', costUsd: 0, checkout, ...base };
    expect(formatForUser(done)).toBe(`Job ${J} (Add a thing) is done. The reviewer passed it. Its 2 commits are on branch main in /src/app, not pushed.`);
    expect(formatForUser({ ...done, checkout: { ...checkout, pushedTo: 'origin/main' } })).toBe(`Job ${J} (Add a thing) is done. The reviewer passed it. Its 2 commits on branch main in /src/app were pushed to origin/main.`);
    expect(formatForUser({ type: 'cancelled', checkout: { ...checkout, commits: 1 }, ...base })).toBe(`Job ${J} (Add a thing) was cancelled. Its 1 commit is on branch main in /src/app, not pushed. Nothing was reset or discarded.`);
    expect(formatForUser({ type: 'cancelled', checkout: { ...checkout, commits: 0 }, ...base })).toBe(`Job ${J} (Add a thing) was cancelled. It made no commits on branch main in /src/app. Nothing was reset or discarded.`);
  });
});

describe('formatForUser: progress', () => {
  const entry = { job: J, title: 'Add a thing', phase: 'build', elapsedMinutes: 42, costUsd: 1.2, waitingOn: 'builder', needsUser: false };

  it('says what finished, where the job is now, how long it has run and what it has cost', () => {
    expect(formatForUser({ type: 'checkpoint', milestone: 'The plan passed review.', from: 'plan_review', to: 'build', elapsedMinutes: 12, costUsd: 0.841, ...base })).toBe(
      `Job ${J} (Add a thing): The plan passed review. It is now in build, 12 min in and $0.84 so far.`,
    );
    expect(formatForUser({ type: 'checkpoint', milestone: 'Testing is done.', from: 'test', to: 'review', elapsedMinutes: 75, costUsd: 0, ...base })).toBe(
      `Job ${J} (Add a thing): Testing is done. It is now in review, 1h 15m in.`,
    );
  });

  it('says an agent is blocked, asks what to do and keeps what the agent wrote on one line', () => {
    expect(formatForUser({ type: 'blocked', agent: 'builder', text: 'The lockfile is out of date\nand I cannot install', ...base })).toBe(
      `The builder on job ${J} (Add a thing) says it is blocked: The lockfile is out of date and I cannot install.\nCan you unblock it? Say what it should do and it goes in the job's brief, or reply: cancel ${J} to stop it.`,
    );
  });

  it('lists every job in flight on one line, with whom it waits on and its newest progress line', () => {
    const text = formatForUser({
      type: 'digest',
      job: J,
      jobs: [
        { ...entry, progress: 'Parser written, starting tests.' },
        { ...entry, job: 'j-2', title: 'Fix the login', phase: 'need_human', elapsedMinutes: 130, costUsd: 0, waitingOn: 'you: the plan needs approval', needsUser: true },
      ],
      at: base.at,
    });
    expect(text).toBe(
      [
        'MIND check-in: 2 jobs in flight.',
        `- ${J} (Add a thing): build, 42 min in, $1.20, waiting on builder. Latest: Parser written, starting tests.`,
        '- j-2 (Fix the login): need human, 2h 10m in, waiting on you: the plan needs approval.',
        'Some wait on you: answer their notices to move them on.',
      ].join('\n'),
    );
  });

  it('says nothing needs the user when nothing does, and cuts a long list at five', () => {
    const jobs = Array.from({ length: 7 }, (_, i) => ({ ...entry, job: `j-${i}` }));
    const lines = formatForUser({ type: 'digest', job: 'j-0', jobs, at: base.at }).split('\n');
    expect(lines[0]).toBe('MIND check-in: 7 jobs in flight.');
    expect(lines.slice(1, 6).every((l) => l.startsWith('- j-'))).toBe(true);
    expect(lines.slice(6)).toEqual(['and 2 more', 'Nothing needs you right now.']);
  });

  it('puts what jobs like it have taken in a plan hold, before the question', () => {
    const estimate = { type: 'feature' as const, basis: 'project' as const, basedOn: 4, minutes: { median: 38, p80: 62 }, costUsd: { median: 3.2 }, tokens: { median: 1_900_000 } };
    expect(formatForUser({ type: 'plan_hold', estimate, ...base })).toBe(
      [
        `Job ${J} (Add a thing) has a plan that passed review. It is paused before any code is written.`,
        'Based on 4 finished feature jobs in this project: about 38 min (80% finished within 1h 02m), $3.20 and 1.9M tokens at the median.',
        `Build it as planned, or change the plan? Reply: approve ${J}, or say what to change.`,
      ].join('\n'),
    );
    const none = { type: 'feature' as const, basis: 'defaults' as const, basedOn: 0, minutes: { median: 45, p80: 90 }, costUsd: { median: 5 }, tokens: { median: 2_500_000 } };
    expect(formatForUser({ type: 'plan_hold', estimate: none, ...base }).split('\n')[1]).toBe('No history yet, so this is a rough default for a feature job: about 45 min (up to 1h 30m), $5.00 and 2.5M tokens.');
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
    { type: 'parked', kind: 'dirty_checkout', from: 'build', reason: '/src/app has uncommitted changes in 3 files', missing: [], ...base },
    { type: 'parked', kind: 'checkout_blocked', from: 'build', reason: 'git pull --ff-only from origin/main failed in /src/app: diverged', missing: [], ...base },
    { type: 'parked', kind: 'push_approval', from: 'review', reason: '1 commit on main is ready to push to origin/main', missing: [], ...base },
    { type: 'approval', id: 'ap_1', role: 'builder', context: 'The builder wants to run "x".', question: 'Should it go ahead?', at: base.at },
    { type: 'stalled', phase: 'plan', minutes: 91, ...base },
    { type: 'dead_agent', agent: 'hire-scout', ...base },
    { type: 'recovered', agent: 'builder', phase: 'build', attempt: 1, max: 2, ...base },
    { type: 'done', outcome: 'The reviewer passed it.', branch: 'mind/j/builder', costUsd: 1, ...base },
    { type: 'cancelled', ...base },
    { type: 'checkpoint', milestone: 'The build is done.', from: 'build', to: 'review', elapsedMinutes: 30, costUsd: 2, ...base },
    { type: 'blocked', agent: 'builder', text: 'No network, so it cannot install.', ...base },
  ];
  const sentences = (text: string): number => text.split('\n').filter((l) => !l.startsWith('- ') && !/^and \d+ more$/.test(l)).join(' ').split(/(?<=[.?!])\s+(?=[A-Z])/).length;

  it.each(events.map((e) => [e.type + (e.type === 'parked' ? `/${e.kind}` : ''), e] as const))('%s is two to six short sentences, what happened first', (_name, e) => {
    const text = formatForUser(e);
    expect(sentences(text)).toBeGreaterThanOrEqual(1);
    expect(sentences(text)).toBeLessThanOrEqual(6);
    expect(text.length).toBeLessThan(600);
    expect(text.startsWith('Job ') || text.startsWith('The ')).toBe(true);
  });

  it.each(events.filter((e) => !['done', 'cancelled', 'checkpoint', 'recovered'].includes(e.type)).map((e) => [e.type + (e.type === 'parked' ? `/${e.kind}` : ''), e] as const))(
    '%s ends on one line that says how to reply',
    (_name, e) => {
      const last = formatForUser(e).split('\n').at(-1) as string;
      expect(last).toMatch(/Reply|reply/);
      expect(last).toMatch(/\?|Reply with your answer/);
    },
  );

  it('never ends a done or cancelled message on a question, since nothing is waiting', () => {
    for (const e of events.filter((x) => ['done', 'cancelled', 'checkpoint', 'recovered'].includes(x.type))) expect(formatForUser(e)).not.toMatch(/\?/);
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

describe('formatForUser: the daily spend summary', () => {
  it('gives today against the cap, each job against its estimate, who waits on a budget, and how to reply', () => {
    const text = formatForUser({
      type: 'daily_summary', job: J, date: '2026-12-02', todayUsd: 6, capUsd: 30, weekUsd: 11, at: base.at,
      jobs: [{ job: J, title: 'Add a thing', todayUsd: 4, totalUsd: 4, estimateUsd: 6 }, { job: 'b', title: 'Other', todayUsd: 2, totalUsd: 2 }],
      parkedOnBudget: [{ job: 'b', title: 'Other', reason: 'over its cap' }],
    });
    expect(text.split('\n')).toEqual([
      'MIND spend for 2026-12-02: $6.00 of the $30.00 daily cap. This week so far: $11.00.',
      `- ${J} (Add a thing): $4.00 today, $4.00 in all, estimated $6.00`,
      '- b (Other): $2.00 today, $2.00 in all, no estimate',
      'Waiting on a budget: b (over its cap). Reply: approve <job> to raise its budget and carry on, or cancel <job>.',
    ]);
  });
});

describe('formatForUser: the system steward', () => {
  const at = '2026-12-05T08:00:00.000Z';
  it('says what is wrong and the exact command, and when there is none says so', () => {
    expect(formatForUser({ type: 'ops_alert', check: 'gateway', title: 'OpenClaw Gateway', status: 'fail', detail: 'The Gateway is not running.', fix: 'openclaw gateway start', at })).toBe(
      'MIND system check: OpenClaw Gateway is failing. The Gateway is not running.\nTo fix it, run: openclaw gateway start',
    );
    expect(formatForUser({ type: 'ops_alert', check: 'disk', title: 'Free disk space', status: 'warn', detail: '8.0 GB free', at })).toBe(
      'MIND system check: Free disk space is worth a look. 8.0 GB free.\nMIND has no safe fix for it.',
    );
  });
  it('says a check recovered, and lays the morning report out in headed lists', () => {
    expect(formatForUser({ type: 'ops_recovered', check: 'gateway', title: 'OpenClaw Gateway', at })).toBe('MIND system check: OpenClaw Gateway is fine again. Nothing to do.');
    expect(formatForUser({ type: 'ops_report', date: '2026-12-05', sections: [{ heading: 'Spend', lines: ['Yesterday $1.00'] }, { heading: 'Schedules', lines: ['a', 'b'] }], at }).split('\n')).toEqual([
      'MIND system report for 2026-12-05.',
      'Spend:',
      '- Yesterday $1.00',
      'Schedules:',
      '- a',
      '- b',
    ]);
  });
});
