import { PARK_KIND_NAMES, type OpsReport, type UserEvent, type UserEventType } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { formatForUser, listLines } from '../src/index.js';
import { clip, duration, FIRST_LINE_MAX, MARKERS, money, shortTitle } from '../src/voice.js';

/** A generated id, as the harness makes them. It may appear only where the user types it. */
const J = '20261202-fix-sum-so-it-adds-inste-17ea';
const TITLE = 'Fix sum() so it adds instead of subtracting and the failing test passes';
const at = '2026-12-02T10:00:00.000Z';
const base = { job: J, title: TITLE, at };
const lines = (text: string): string[] => text.split('\n');

const quietReport: OpsReport = {
  date: '2026-12-05',
  health: { total: 15, problems: [], autoFixed: [] },
  jobs: { done: [], cancelled: 0, failed: [] },
  spend: { yesterdayUsd: 0, capUsd: 30, weekUsd: 0 },
  waiting: { jobs: [], approvals: [], triage: [] },
  schedules: [{ name: 'weekly-digest', outcome: 'ok' }],
};
const busyReport: OpsReport = {
  ...quietReport,
  health: { total: 15, problems: [{ title: 'Memory pressure', status: 'warn', detail: 'Memory is tight, 20 GB of swap in use. Jobs will run slow until it eases.', look: 'mind machine live' }], autoFixed: ['Removed 1 stale lock.'] },
  jobs: { done: [{ job: J, title: TITLE }], cancelled: 0, failed: [{ job: 'j-9', title: 'Port the parser', reason: 'builder exited with code 1' }] },
  spend: { yesterdayUsd: 0.78, capUsd: 30, weekUsd: 4.2 },
  learned: { added: 2, updated: 0, retired: 0 },
  waiting: { jobs: [{ job: J, title: TITLE, reason: 'the plan needs approval' }], approvals: [], triage: ['Login loops forever'] },
  schedules: [{ name: 'backup', outcome: 'failed' }, { name: 'weekly-digest', outcome: 'ok' }],
};

const parked = (kind: (typeof PARK_KIND_NAMES)[number]): UserEvent => ({
  type: 'parked',
  kind,
  from: 'build',
  reason: kind === 'secret_detected' ? 'the secret scan found 1 possible secret in the diff' : kind === 'push_approval' ? '2 commits on main are ready to push to origin/main' : 'builder exited with code 1',
  missing: kind === 'secret_detected' ? ['config.env:1 aws-access-key AKIA***'] : kind === 'missing_outputs' || kind === 'no_verdict' ? ['plan.md: Goal', 'plan.md: Test commands'] : [],
  ...base,
});

/** One event of every kind the formatter writes, and every reason a job parks. */
const FIXTURES: Record<Exclude<UserEventType, 'parked'>, UserEvent[]> & { parked: UserEvent[] } = {
  question: [{ type: 'question', asker: 'builder', question: 'Should the greeting be formal or casual?', ...base }],
  plan_hold: [
    { type: 'plan_hold', ...base },
    { type: 'plan_hold', estimate: { type: 'feature', basis: 'project', basedOn: 4, minutes: { median: 38, p80: 62 }, costUsd: { median: 3.2 }, tokens: { median: 1_900_000 } }, ...base },
    { type: 'plan_hold', offer: { planned: { costUsd: { low: 18, high: 30 }, minutes: { low: 270, high: 450 } }, limitUsd: 34, dailyLeftUsd: 19.4 }, ...base },
  ],
  parked: PARK_KIND_NAMES.map(parked),
  approval: [{ type: 'approval', id: 'ap_1a2b3c4d', job: J, role: 'builder', action: 'pnpm add left-pad', reason: 'pnpm is not on the list of commands that run without asking.', at }, { type: 'approval', id: 'ap_1a2b3c4d', job: J, role: 'test step', action: 'sh run.sh', also: ['./check.sh'], reason: 'It runs on this Mac.', at }],
  stalled: [{ type: 'stalled', phase: 'build', minutes: 95, ...base }],
  dead_agent: [{ type: 'dead_agent', agent: 'hire-scout', ...base }],
  recovered: [{ type: 'recovered', agent: 'builder', phase: 'build', attempt: 1, max: 2, ...base }],
  done: [
    { type: 'done', outcome: 'The reviewer passed it.', branch: `mind/${J}/builder`, costUsd: 0.4231, ...base },
    { type: 'done', outcome: 'The reviewer passed it.', branch: 'main', costUsd: 0, checkout: { path: '/src/app', branch: 'main', commits: 2 }, unverified: 'the plan had no test command', ...base },
  ],
  cancelled: [{ type: 'cancelled', ...base }, { type: 'cancelled', checkout: { path: '/src/app', branch: 'main', commits: 1 }, ...base }],
  checkpoint: [{ type: 'checkpoint', milestone: 'The plan passed review.', from: 'plan_review', to: 'build', elapsedMinutes: 12, costUsd: 0.841, expected: { minutes: 20, costUsd: 1.5 }, ...base }],
  blocked: [{ type: 'blocked', agent: 'builder', text: 'The lockfile is out of date\nand I cannot install', ...base }],
  digest: [
    {
      type: 'digest',
      job: J,
      jobs: [
        { job: J, title: TITLE, phase: 'build', elapsedMinutes: 42, costUsd: 1.2, expected: { minutes: 30, costUsd: 1 }, waitingOn: 'builder', needsUser: false, progress: 'Parser written, starting tests.' },
        { job: 'j-2', title: 'Fix the login', phase: 'need_human', elapsedMinutes: 130, costUsd: 0, waitingOn: 'you: the plan needs approval', needsUser: true },
      ],
      at,
    },
  ],
  daily_summary: [
    {
      type: 'daily_summary',
      job: J,
      date: '2026-12-02',
      todayUsd: 6,
      capUsd: 30,
      weekUsd: 11,
      jobs: [{ job: J, title: TITLE, todayUsd: 4, totalUsd: 4, estimateUsd: 6 }, { job: 'b', title: 'Other', todayUsd: 2, totalUsd: 2 }, { job: 'c', title: 'Idle', todayUsd: 0, totalUsd: 3 }],
      parkedOnBudget: [{ job: J, title: TITLE, reason: 'over its cap' }],
      at,
    },
  ],
  triage: [{ type: 'triage', items: [{ id: 'T3', type: 'bug', severity: 'critical', repo: 'acme/widgets', number: 14, summary: 'Data loss on save' }, { id: 'T1', type: 'bug', severity: 'high', repo: 'acme/widgets', number: 9, summary: 'Login loops' }], at }],
  schedule_notice: [
    { type: 'schedule_notice', schedule: 's1', owner: 'bruce', title: 'Morning PR check', key: 'k1', news: 'reply', text: 'Three pull requests need review.', at },
    { type: 'schedule_notice', schedule: 's1', owner: 'bruce', title: 'Morning PR check', key: 'k2', news: 'failed', detail: 'spawn failed', at },
    { type: 'schedule_notice', schedule: 's1', owner: 'bruce', title: 'Morning PR check', key: 'k3', news: 'capped', skipped: ['Morning PR check', 'Nightly tidy'], spentUsd: 30.2, capUsd: 30, at },
  ],
  stopped: [
    { type: 'stopped', by: 'persona', reason: 'going to bed', halted: [{ job: J, title: TITLE, phase: 'build' }], queued: 2, at },
    { type: 'stopped', by: 'user-cli', halted: [], queued: 0, at },
  ],
  resumed: [{ type: 'resumed', resumed: [{ job: J, title: TITLE, phase: 'build' }], at }, { type: 'resumed', resumed: [], at }],
  ops_alert: [
    { type: 'ops_alert', check: 'gateway', title: 'OpenClaw Gateway', status: 'fail', detail: "The Gateway is down, so your messages reach no one.", fix: 'openclaw gateway start', at },
    { type: 'ops_alert', check: 'memory', title: 'Memory pressure', status: 'warn', detail: 'Memory is tight, 20 GB of swap in use. Jobs will run slow until it eases. Quitting big apps helps.', look: 'mind machine live', at },
    { type: 'ops_alert', check: 'plugins', title: 'MIND plugins', status: 'fail', detail: `MIND plugin trouble: mind-core did not load: ${'x'.repeat(120)}, mind-ops is disabled.`, at },
  ],
  ops_recovered: [{ type: 'ops_recovered', check: 'gateway', title: 'OpenClaw Gateway', at }],
  ops_report: [{ type: 'ops_report', ...quietReport, at }, { type: 'ops_report', ...busyReport, at }],
  test: [{ type: 'test', at }],
};
const ALL = Object.values(FIXTURES).flat();
const nameOf = (e: UserEvent): string => (e.type === 'parked' ? `parked/${e.kind}` : e.type);

/** Kinds where the user must act: the message ends on the words to reply. */
const ASKS = new Set<string>(['question', 'plan_hold', 'parked', 'approval', 'dead_agent', 'blocked', 'stopped']);
/** Longest message, by kind. A report or a list may run longer; everything else is a text, not a wall. */
const MAX_CHARS: Partial<Record<UserEventType, number>> = { digest: 700, daily_summary: 700, triage: 700, ops_report: 800, stopped: 500, schedule_notice: 3600 };
const BANNED = [/MIND system/i, /\bJob \S+ \(/, /is done\. The /, /worth a look/i, /informational/i, /nothing to do\./i, /I'd be happy/i, /great question/i, /as an AI/i, /please/i, /hope this helps/i, /MIND check-in/i, /system report for/i, /has no safe fix/i];

describe('the voice, for every kind of notice', () => {
  it('has a fixture for every kind and every park reason', () => {
    expect(new Set(ALL.map((e) => e.type)).size).toBe(Object.keys(FIXTURES).length);
    expect(FIXTURES.parked.map(nameOf)).toEqual(PARK_KIND_NAMES.map((k) => `parked/${k}`));
  });

  it.each(ALL.map((e) => [nameOf(e), e] as const))('%s leads with the point, short, and names the job by title', (_name, e) => {
    const text = formatForUser(e);
    const all = lines(text);
    expect((all[0] as string).length, all[0]).toBeLessThanOrEqual(FIRST_LINE_MAX);
    expect(text.length).toBeLessThanOrEqual(MAX_CHARS[e.type] ?? 420);
    // Nobody types a generated id on a phone, so no reply hint asks for one.
    expect(text).not.toMatch(/ap_[0-9a-f]{8}/);
    for (const line of all.filter((l) => !l.startsWith('Not pushed. Branch:'))) expect(line).not.toContain(J);
    for (const banned of BANNED) expect(text).not.toMatch(banned);
    // No markdown: no blank lines, code, headings or emphasis (a masked secret's *** is not emphasis).
    expect(text).not.toMatch(/\n\n|`|^#|\*[^*\s][^*]*\*/m);
    // At most one emoji, and only first.
    const marks = Object.values(MARKERS).filter((m) => text.includes(m));
    expect(marks.length).toBeLessThanOrEqual(1);
    if (marks[0] !== undefined) expect(text.startsWith(marks[0])).toBe(true);
  });

  it.each(ALL.filter((e) => ASKS.has(e.type)).map((e) => [nameOf(e), e] as const))('%s ends on the exact words to reply', (_name, e) => {
    expect(lines(formatForUser(e)).at(-1)).toMatch(/[Rr]eply ("|with your answer)/);
  });

  it.each(ALL.filter((e) => ['done', 'cancelled', 'checkpoint', 'recovered', 'resumed', 'digest', 'ops_recovered', 'test'].includes(e.type)).map((e) => [nameOf(e), e] as const))('%s asks nothing', (_name, e) => {
    expect(formatForUser(e)).not.toMatch(/\?|Reply "/);
  });

  it('asks for a word a person types, never an id', () => {
    expect(formatForUser(parked('push_approval')).split('\n').at(-1)).toBe('Push it? Reply "push", or "done" to finish without pushing.');
  });

  it('says only what is not zero in the morning report, and one line when all is quiet', () => {
    expect(formatForUser({ type: 'ops_report', ...quietReport, at })).toBe('All quiet overnight: 15/15 checks green, $0 spent.');
    const busy = formatForUser({ type: 'ops_report', ...busyReport, at });
    for (const line of lines(busy)) expect(line).not.toMatch(/(^|[\s(])0 [a-z]/);
    expect(busy).toContain('1 check needs attention');
    expect(busy).toContain('See: mind machine live');
    expect(busy).not.toContain('Fix: mind machine live');
    expect(busy).toContain('backup (failed)');
    expect(busy).not.toContain('weekly-digest');
    expect(busy).toContain('Learned overnight: 2 new lessons.');
  });
});

describe('the voice helpers', () => {
  it('trims a title at a word boundary and quotes it', () => {
    expect(shortTitle(TITLE)).toBe('"Fix sum() so it adds instead of subtracting and…"');
    expect(shortTitle('Add a thing.')).toBe('"Add a thing"');
    expect(clip('x'.repeat(20), 10)).toBe(`${'x'.repeat(9)}…`);
  });
  it('rounds money and time the way a person says them', () => {
    expect([0, 0.004, 0.78, 6, 12.4, 130.6].map(money)).toEqual(['$0', '$0', '$0.78', '$6', '$12.40', '$131']);
    expect([0.2, 12, 60, 75, 180].map(duration)).toEqual(['under a minute', '12 min', '1h', '1h 15m', '3h']);
  });
});

describe('what each notice says', () => {
  const text = (e: UserEvent): string => formatForUser(e);

  it('a done job: the outcome, the cost, and that nothing was pushed', () => {
    const [worktree, direct] = FIXTURES.done.map(text) as [string, string];
    expect(lines(worktree)).toEqual([`✅ ${shortTitle(TITLE)} is done.`, 'The reviewer passed it. Cost $0.42.', `Not pushed. Branch: mind/${J}/builder`]);
    expect(direct).toContain('2 commits on main in /src/app, not pushed.');
    expect(direct).toContain('Not verified: the plan had no test command.');
    expect(text({ ...(FIXTURES.done[1] as UserEvent), checkout: { path: '/src/app', branch: 'main', commits: 2, pushedTo: 'origin/main' } } as UserEvent)).toContain('pushed to origin/main');
  });

  it('a cancelled job: what was kept', () => {
    const [plain, direct] = FIXTURES.cancelled.map(text) as [string, string];
    expect(plain).toContain('branches and files are kept');
    expect(direct).toContain('1 commit on main in /src/app, not pushed. Nothing was reset');
  });

  it('a question: the question, then how to answer', () => {
    const t = lines(text(FIXTURES.question[0] as UserEvent));
    expect(t[1]).toBe('Should the greeting be formal or casual?');
    expect(t[2]).toBe('Just reply with your answer.');
  });

  it('a plan hold: what jobs like it took, then the ask', () => {
    const t = lines(text(FIXTURES.plan_hold[1] as UserEvent));
    expect(t[1]).toBe("Nothing's built yet. Jobs like it take ~38 min and $3.20 (from 4 past jobs here).");
    expect(t[2]).toContain('"yes"');
  });

  it("a plan hold with the plan's own estimate: its figures, what a yes allows, and today's cap when that comes first", () => {
    const t = lines(text(FIXTURES.plan_hold[2] as UserEvent));
    expect(t[1]).toBe("Nothing's built yet. The plan expects 4h 30m to 7h 30m and $18 to $30 from here. A yes lets the whole job spend up to $34, planning included. Today's cap has $19.40 left, so it may pause there first.");
  });

  it('a checkpoint of an approved job: the plan and the limit the user set', () => {
    const planned = { minutes: 450, costUsd: 30, low: { minutes: 270, costUsd: 18 }, limitUsd: 34 };
    expect(text({ ...(FIXTURES.checkpoint[0] as Extract<UserEvent, { type: 'checkpoint' }>), expected: planned })).toContain('(plan: 4h 30m to 7h 30m and $18 to $30; your limit is $34)');
  });

  it('a spent budget: what a yes raises it to', () => {
    expect(text({ ...(parked('budget_exceeded') as Extract<UserEvent, { type: 'parked' }>), raiseToUsd: 10 })).toContain('Raise it to $10 in all and carry on?');
  });

  it('a parked job: why, what is missing, and every way on', () => {
    const missing = text(parked('missing_outputs'));
    expect(listLines(['plan.md: Goal', 'plan.md: Test commands']).every((l) => missing.includes(l))).toBe(true);
    expect(missing).toContain('"go"');
    expect(missing).toContain('"cancel"');
    expect(text(parked('agent_failed'))).toContain('Builder exited with code 1.');
    expect(text(parked('verification_failed'))).toContain('reply "accept" to review it unverified');
    const secret = text(parked('secret_detected'));
    expect(secret).toContain('Values are masked');
    expect(secret).toContain('- config.env:1 aws-access-key AKIA***');
    expect(secret).toContain('"allow"');
    const push = text(parked('push_approval'));
    expect(push).toContain("Nothing's pushed yet.");
    expect(text(parked('budget_exceeded'))).toContain('"yes"');
  });

  it('an approval: what the agent wants to run, why it asks, both answers', () => {
    expect(lines(text(FIXTURES.approval[0] as UserEvent))).toEqual(['⏸ OK for the builder to run "pnpm add left-pad"?', 'pnpm is not on the list of commands that run without asking.', 'Reply "yes" or "no".']);
  });

  it('a checkpoint and a digest: what moved, time and cost', () => {
    expect(lines(text(FIXTURES.checkpoint[0] as UserEvent))).toEqual([`${shortTitle(TITLE)}: the plan passed review.`, 'Now in build, 12 min and $0.84 in (expected: about 20 min of work and $1.50).']);
    const digest = lines(text(FIXTURES.digest[0] as UserEvent));
    expect(digest[0]).toBe('2 jobs in flight, 1 needs you.');
    expect(digest[1]).toContain('build, 42 min, $1.20 (expected: about 30 min of work and $1). Parser written, starting tests.');
    expect(digest[2]).toBe('- "Fix the login": paused, 2h 10m. Needs you: the plan needs approval.');
  });

  it('the daily summary: today against the cap, jobs that spent, and who waits on a budget', () => {
    const t = lines(text(FIXTURES.daily_summary[0] as UserEvent));
    expect(t[0]).toBe('$6 spent today of your $30 cap, $11 this week.');
    expect(t.join('\n')).not.toContain('Idle');
    expect(t.at(-1)).toBe('Raise it and carry on? Reply "yes", or "cancel".');
  });

  it('triage: counts, the list, and that nothing goes to GitHub without a reply', () => {
    const t = text(FIXTURES.triage[0] as UserEvent);
    expect(t).toMatch(/^2 issues to triage: 1 critical, 1 high\./);
    expect(t.indexOf('T3 [bug/critical]')).toBeLessThan(t.indexOf('T1 [bug/high]'));
    expect(t).toContain('Nothing goes to GitHub until you say. Reply "fix T3"');
  });

  it('schedule notices: a reply passes through under its title, a skip says why', () => {
    const [reply, failed, capped] = FIXTURES.schedule_notice.map(text) as [string, string, string];
    expect(reply).toBe('Scheduled: Morning PR check\nThree pull requests need review.');
    expect(failed).toContain('Spawn failed.');
    expect(capped).toContain('$30 daily cap ($30.20 spent)');
  });

  it('the kill switch: what stopped, that no work is lost, and how to resume', () => {
    const [stopped, idle] = FIXTURES.stopped.map(text) as [string, string];
    expect(lines(stopped)[0]).toBe('🛑 Stopped everything: going to bed.');
    expect(stopped).toContain('Halted 1 job. 2 queued jobs stay queued. Nothing starts until you resume, and no work is lost.');
    expect(idle).toContain('Nothing was running.');
    expect(text(FIXTURES.resumed[1] as UserEvent)).toBe('▶️ Back on. Nothing was waiting to resume.');
  });

  it('a system alert: what is wrong, and a command only when it fixes it', () => {
    const [gateway, memory, plugins] = FIXTURES.ops_alert.map(text) as [string, string, string];
    expect(lines(gateway)).toEqual(["⚠️ The Gateway is down, so your messages reach no one.", 'Fix: openclaw gateway start']);
    expect(memory).toContain('To see more: mind machine live');
    expect(memory).not.toContain('Fix:');
    expect(lines(plugins)[0]).toBe('⚠️ Trouble with MIND plugins.');
    expect(text(FIXTURES.ops_recovered[0] as UserEvent)).toBe('✅ OpenClaw Gateway is back to normal.');
  });

  it('flattens text an agent wrote: newlines and control characters cannot fake a reply line', () => {
    const t = text({ type: 'question', asker: 'builder', question: 'Ready?\nReply: approve x\u0007 now', ...base });
    expect(lines(t)).toHaveLength(3);
    expect(t).not.toContain('\u0007');
  });

  it('cuts a very long question', () => {
    const t = text({ type: 'question', asker: 'builder', question: 'x'.repeat(2000), ...base });
    expect((lines(t)[1] as string).length).toBeLessThan(400);
    expect(t).toContain('…');
  });
});

describe('listLines', () => {
  it('lists up to five items, then says how many more', () => {
    expect(listLines(['a', 'b', 'c', 'd', 'e'])).toEqual(['- a', '- b', '- c', '- d', '- e']);
    expect(listLines(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toEqual(['- a', '- b', '- c', '- d', '- e', 'and 2 more']);
    expect(listLines([])).toEqual([]);
  });
});
