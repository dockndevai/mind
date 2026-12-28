import type { ApprovalEvent, CheckoutWork, DigestEntry, EndedEvent, Expected, JobEstimate, OpsReport, ParkKind, UserEvent } from '@openclaw-mind/contracts';
import { duration, FIRST_LINE_MAX, QUOTE_MAX, joinAnd, joinOr, listLines, lowerFirst, mark, money, oneLine, plural, reply, sentence, shortTitle, words } from './voice.js';

export { listLines, MAX_LIST_ITEMS } from './voice.js';

/** A schedule's reply may be a resident's whole report, so it is cut well above a one-line quote. */
const MAX_NOTICE_CHARS = 3500;

type Parked = Extract<UserEvent, { type: 'parked' }>;

/** How a parked job's message opens, and the ask that ends it, by why it parked. */
function parkedLines(e: Parked): { lead: string; ask: string } {
  const t = shortTitle(e.title);
  const retry = `Retry? Reply ${reply('go')} or tell me what to change. ${reply('cancel')} stops it.`;
  const buildAnyway = `Build it anyway? Reply ${reply('yes')}, tell me what to change, or ${reply('cancel')}.`;
  switch (e.kind) {
    case 'missing_outputs':
    case 'no_verdict':
      return { lead: `${t}: ${words(e.from)} left these out:`, ask: retry };
    case 'agent_failed':
      return { lead: `${t} hit an error in ${words(e.from)}.`, ask: retry };
    case 'timeout':
      return { lead: `${t} ran out of time in ${words(e.from)}.`, ask: retry };
    case 'rounds_exhausted':
      return { lead: `The plan for ${t} keeps failing review.`, ask: buildAnyway };
    case 'verdict_need_human':
      return { lead: `Plan review on ${t} wants your call.`, ask: buildAnyway };
    case 'parallel_overlap':
      return { lead: `${t} overlaps another job's files.`, ask: `Build in parallel anyway? Reply ${reply('go')}, tell me what to change, or ${reply('cancel')} and restart it later.` };
    case 'review_blocked':
      return { lead: `${t} didn't pass review.`, ask: `Accept it as is? Reply ${reply('yes')}, tell me what to fix, or ${reply('cancel')}.` };
    case 'review_question':
      return { lead: `The reviewer on ${t} needs your call.`, ask: `Reply with your answer, or ${reply('cancel')}.` };
    case 'awaiting_approval':
      return { lead: `${t} is waiting on your OK.`, ask: `Reply ${reply('yes')} or ${reply('no')}.` };
    case 'budget_exceeded':
      return { lead: `${t} hit its budget.`, ask: `Raise it${e.raiseToUsd === undefined ? '' : ` to ${money(e.raiseToUsd)} in all`} and carry on? Reply ${reply('yes')}, or ${reply('cancel')}.` };
    case 'plan_hold':
    case 'agent_question':
      return { lead: `${t} needs an answer.`, ask: `Reply with your answer, or ${reply('cancel')}.` };
    case 'dirty_checkout':
      return { lead: `${t} found uncommitted changes.`, ask: `Build on top of them? Reply ${reply('go')} (commit or stash first if you'd rather), or ${reply('cancel')}.` };
    case 'checkout_blocked':
      return { lead: `${t} can't get your checkout ready.`, ask: `Sort it out, then reply ${reply('go')}. Or ${reply('cancel')}.` };
    case 'stopped':
      return { lead: `${t} is halted by the kill switch.`, ask: `Reply ${reply('resume')} to bring MIND back.` };
    case 'verification_failed':
      return { lead: `Tests still fail on ${t}.`, ask: `Tell me what to try and it goes back to the builder, or reply ${reply('accept')} to review it unverified. ${reply('cancel')} stops it.` };
    case 'secret_detected':
      return { lead: `Possible secrets in ${t}.`, ask: `Not real? Reply ${reply('allow')}. Otherwise tell me and the builder removes them, or ${reply('cancel')}.` };
    case 'push_approval':
      return { lead: `${t} is ready to push.`, ask: `Push it? Reply ${reply('push')}, or ${reply('done')} to finish without pushing.` };
  }
}

const PARK_MARKER: Partial<Record<ParkKind, 'problem' | 'stopped'>> = { secret_detected: 'problem', stopped: 'stopped' };

function parked(e: Parked): string {
  const { lead, ask } = parkedLines(e);
  const missing = e.kind === 'missing_outputs' || e.kind === 'no_verdict';
  const detail = `${sentence(e.reason)}${e.kind === 'push_approval' ? " Nothing's pushed yet." : e.kind === 'secret_detected' ? ' Values are masked.' : ''}`;
  return [mark(PARK_MARKER[e.kind] ?? 'ask', lead), ...(missing ? [] : [detail]), ...(missing || e.kind === 'secret_detected' ? listLines(e.missing) : []), ask].join('\n');
}

/** What jobs like this one have taken, in a few words. */
function estimateLine(e: JobEstimate): string {
  const spend = `~${duration(e.minutes.median)} and ${money(e.costUsd.median)}`;
  if (e.basis === 'defaults') return `No history yet. A ${e.type} job usually takes ${spend}.`;
  return `Jobs like it take ${spend} (from ${plural(e.basedOn, 'past job')}${e.basis === 'project' ? ' here' : ''}).`;
}

/** Where a direct-mode job's work is: on the user's own branch, in their checkout. */
function kept(c: CheckoutWork): string {
  if (c.commits === 0) return `No commits made on ${c.branch} in ${c.path}.`;
  const commits = plural(c.commits, 'commit');
  return c.pushedTo !== undefined ? `${commits} on ${c.branch} in ${c.path}, pushed to ${c.pushedTo}.` : `${commits} on ${c.branch} in ${c.path}, not pushed.`;
}

/** A range as words, or one figure when both ends read the same. */
const span = (low: number, high: number, show: (n: number) => string): string => (show(low) === show(high) ? show(high) : `${show(low)} to ${show(high)}`);

/** What a yes to a held plan buys: the plan's own time and cost, the most the whole job may then spend, and whether today's cap comes first. */
function offerLine(o: NonNullable<Extract<UserEvent, { type: 'plan_hold' }>['offer']>): string {
  const { minutes, costUsd } = o.planned;
  const cap = o.dailyLeftUsd === undefined ? '' : ` Today's cap has ${money(o.dailyLeftUsd)} left, so it may pause there first.`;
  return `The plan expects ${span(minutes.low, minutes.high, duration)} and ${span(costUsd.low, costUsd.high, money)} from here. A yes lets the whole job spend up to ${money(o.limitUsd)}, planning included.${cap}`;
}

/** What a job was expected to take, to read beside what it has taken: ` (expected: about 5 min of work and $0.39)`. */
const against = (e: Expected | undefined): string => (e === undefined ? '' : e.low !== undefined ? ` (plan: ${span(e.low.minutes, e.minutes, duration)} and ${span(e.low.costUsd, e.costUsd, money)}${e.limitUsd === undefined ? '' : `; your limit is ${money(e.limitUsd)}`})` : ` (${e.guess ? 'rough guess' : 'expected'}: about ${duration(e.minutes)} of work${e.costUsd > 0 ? ` and ${money(e.costUsd)}` : ''})`);

/** One job of a digest on one line: where it is, how long and how much, and what it waits on or did last. */
function digestLine(e: DigestEntry): string {
  const where = `${shortTitle(e.title)}: ${words(e.phase)}, ${duration(e.elapsedMinutes)}${e.costUsd > 0 ? `, ${money(e.costUsd)}` : ''}${against(e.expected)}`;
  if (e.needsUser) return `${where}. Needs you: ${sentence(e.waitingOn.replace(/^you:\s*/, ''), 80, false)}`;
  return `${where}. ${e.progress === undefined ? `Waiting on ${e.waitingOn}.` : sentence(e.progress, 80)}`;
}

/** Outcomes a schedule's run log uses for a run that went fine. */
const FINE = /^(ok|success|succeeded|done|completed|ran|started|skipped)\b/i;

/** The morning report: one line when all is quiet, else the headline and only what is not zero or empty. */
function opsReport(r: OpsReport): string {
  const spent = `${money(r.spend.yesterdayUsd)} spent${r.spend.weekUsd > r.spend.yesterdayUsd ? ` (${money(r.spend.weekUsd)} this week)` : ''}`;
  const h = r.health;
  const problems = h?.problems ?? [];
  const lines: string[] = [];
  if (h === undefined) lines.push('- No health check has run yet. Run: mind ops check');
  for (const p of problems) lines.push(`- ${sentence(p.detail, 160)}${p.fix !== undefined ? ` Fix: ${p.fix}` : p.look !== undefined ? ` See: ${p.look}` : ''}`);
  for (const f of h?.autoFixed ?? []) lines.push(`- Fixed it myself: ${lowerFirst(oneLine(f, 160))}`);
  const { done, cancelled, failed } = r.jobs;
  const ended = [...(done.length === 0 ? [] : [`${done.length} done (${joinAnd(done.slice(0, 3).map((j) => shortTitle(j.title)))}${done.length > 3 ? ' and more' : ''})`]), ...(failed.length === 0 ? [] : [`${failed.length} failed`]), ...(cancelled === 0 ? [] : [`${cancelled} cancelled`])];
  if (ended.length > 0) lines.push(`Yesterday: ${joinAnd(ended)}.`);
  for (const j of failed.slice(0, 3)) lines.push(`- ${shortTitle(j.title)}: ${lowerFirst(oneLine(j.reason, 120))}`);
  if (r.spend.capUsd > 0 && r.spend.yesterdayUsd >= r.spend.capUsd) lines.push(`Yesterday hit the ${money(r.spend.capUsd)} daily cap.`);
  if (r.learned !== undefined) lines.push('failed' in r.learned ? `Last night's reflection failed: ${lowerFirst(oneLine(r.learned.failed, 120))}` : r.learned.added + r.learned.updated + r.learned.retired === 0 ? '' : `Learned overnight: ${joinAnd([...(r.learned.added > 0 ? [`${plural(r.learned.added, 'new lesson')}`] : []), ...(r.learned.updated > 0 ? [`${r.learned.updated} updated`] : []), ...(r.learned.retired > 0 ? [`${r.learned.retired} retired`] : [])])}.`);
  const w = r.waiting;
  const waiting = [...w.jobs.map((j) => `${shortTitle(j.title)} (${oneLine(j.reason, 60)})`), ...w.approvals.map((a) => `an approval (${oneLine(a.question, 60)})`), ...(w.triage.length === 0 ? [] : [plural(w.triage.length, 'triage item')])];
  if (waiting.length > 0) lines.push(`Waiting on you: ${joinAnd(waiting)}.`);
  const badRuns = r.schedules.filter((s) => !FINE.test(s.outcome));
  if (badRuns.length > 0) lines.push(`Schedules that didn't go well: ${joinAnd(badRuns.map((s) => `${oneLine(s.name, 40)} (${oneLine(s.outcome, 40)})`))}.`);
  const body = lines.filter((l) => l !== '');
  const checks = h === undefined ? '' : `${h.total - problems.length}/${h.total} checks green, `;
  if (problems.length > 0) return [mark('problem', `Morning: ${plural(problems.length, 'check')} need${problems.length === 1 ? 's' : ''} attention, ${spent}.`), ...body].join('\n');
  if (body.length === 0) return `All quiet overnight: ${checks}${spent}.`;
  return [`Morning: ${checks}${spent}.`, ...body].join('\n');
}

function scheduleNotice(e: Extract<UserEvent, { type: 'schedule_notice' }>): string {
  switch (e.news) {
    case 'reply':
      return `Scheduled: ${oneLine(e.title, 80)}\n${e.text.trim()}`.slice(0, MAX_NOTICE_CHARS);
    case 'failed':
      return [mark('problem', `Scheduled ${shortTitle(e.title)} didn't run.`), sentence(e.detail, 200)].join('\n');
    case 'capped': {
      const cap = e.capUsd === undefined ? 'the daily cap' : `the ${money(e.capUsd)} daily cap`;
      const spent = e.spentUsd === undefined ? '' : ` (${money(e.spentUsd)} spent)`;
      return [mark('problem', `Skipped ${plural(e.skipped.length, 'scheduled run')}: today hit ${cap}${spent}.`), `${joinAnd(e.skipped.slice(0, 3).map(shortTitle))}${e.skipped.length > 3 ? ' and more' : ''} run at the next slot once there's room.`].join('\n');
    }
  }
}

/** Several jobs that ended, as one message: how many, then a line each. Every line is there, so the orchestrator can count what worked. */
export function formatEnded(events: readonly EndedEvent[]): string {
  const cost = events.reduce((sum, e) => sum + (e.type === 'done' ? e.costUsd : 0), 0);
  const line = (e: EndedEvent): string => {
    if (e.type === 'cancelled') return `- ${shortTitle(e.title)}: cancelled.`;
    const unverified = e.unverified === undefined ? '' : ' Not verified.';
    const work = e.checkout === undefined ? ` Not pushed, on ${e.branch}.` : ` ${plural(e.checkout.commits, 'commit')}${e.checkout.pushedTo === undefined ? ', not pushed' : ', pushed'}.`;
    return `- ${shortTitle(e.title)}: ${sentence(e.outcome, 120)}${unverified}${work}`;
  };
  return [`${plural(events.length, 'job')} ended.${cost > 0 ? ` Cost ${money(cost)} in all.` : ''}`, ...events.map(line)].join('\n');
}

/** Requests from several jobs, as one question. Jobs that ask for the same commands share a line, and no request is left out: one yes covers them all. */
export function formatApprovals(events: readonly ApprovalEvent[]): string {
  const byAsk = new Map<string, number>();
  for (const e of events) {
    const ask = [e.action, ...(e.also ?? [])].map((a) => oneLine(a, 200)).join('; ');
    byAsk.set(ask, (byAsk.get(ask) ?? 0) + 1);
  }
  return [mark('ask', `${plural(events.length, 'job')} need your OK to run commands:`), ...[...byAsk].map(([ask, n]) => `- ${plural(n, 'job')}: ${ask}`), `Reply ${reply('yes')} or ${reply('no')} for all of them.`].join('\n');
}

/**
 * ARCHITECTURE: Talking to the user. The one place a message to the user is written, in the voice `voice.ts` sets:
 * the point first, in a line that fits a phone's preview; a job by its title, never its id; only what is not zero;
 * and when the user must act, one last line with the exact words to reply. The words are ones a person types on a phone,
 * never an id: the notice's header tells the orchestrator which job or request the reply is for.
 */
export function formatForUser(event: UserEvent): string {
  switch (event.type) {
    case 'question': {
      return [mark('ask', `The ${words(event.asker)} on ${shortTitle(event.title)} has a question:`), sentence(event.question), `Just reply with your answer.`].join('\n');
    }
    case 'plan_hold': {
      return [mark('ask', `The plan for ${shortTitle(event.title)} passed review.`), `Nothing's built yet.${event.offer !== undefined ? ` ${offerLine(event.offer)}` : event.estimate === undefined ? '' : ` ${estimateLine(event.estimate)}`}`, `Build it? Reply ${reply('yes')}, or tell me what to change.`].join('\n');
    }
    case 'parked':
      return parked(event);
    case 'approval':
      if (event.also !== undefined && event.also.length > 0) {
        const actions = [event.action, ...event.also];
        return [mark('ask', `OK for the ${words(event.role)} to run these ${actions.length} commands?`), ...listLines(actions.map((a) => oneLine(a, 80))), sentence(event.reason, QUOTE_MAX, false), `Reply ${reply('yes')} or ${reply('no')} for all of them.`].join('\n');
      }
      return [mark('ask', `OK for the ${words(event.role)} to run ${reply(oneLine(event.action, 50))}?`), sentence(event.reason, QUOTE_MAX, false), `Reply ${reply('yes')} or ${reply('no')}.`].join('\n');
    case 'stalled': {
      return [mark('problem', `${shortTitle(event.title)} has been in ${words(event.phase)} for ${duration(event.minutes)}.`), `Keep waiting, or reply ${reply('cancel')} to stop it.`].join('\n');
    }
    case 'dead_agent': {
      return [mark('problem', `The ${words(event.agent)} on ${shortTitle(event.title)} died.`), `The job's paused. Retry? Reply ${reply('go')}, or ${reply('cancel')}.`].join('\n');
    }
    case 'recovered':
      return [mark('resumed', `${shortTitle(event.title)} is running again in ${words(event.phase)}.`), `It stopped when the Mac slept or restarted. Auto-resume ${event.attempt <= event.max ? `${event.attempt} of ${event.max}` : event.attempt}.`].join('\n');
    case 'checkpoint':
      return [`${shortTitle(event.title)}: ${lowerFirst(sentence(event.milestone, 120))}`, `Now in ${words(event.to)}, ${duration(event.elapsedMinutes)}${event.costUsd > 0 ? ` and ${money(event.costUsd)}` : ''} in${against(event.expected)}.`].join('\n');
    case 'blocked': {
      return [mark('ask', `The ${words(event.agent)} on ${shortTitle(event.title)} is blocked.`), sentence(event.text), `Tell me what it should do and it goes in the brief, or reply ${reply('cancel')}.`].join('\n');
    }
    case 'digest': {
      const waiting = event.jobs.filter((j) => j.needsUser).length;
      return [`${plural(event.jobs.length, 'job')} in flight, ${waiting === 0 ? 'nothing needs you' : `${waiting} need${waiting === 1 ? 's' : ''} you`}.`, ...listLines(event.jobs.map(digestLine), 200)].join('\n');
    }
    case 'daily_summary': {
      const over = event.capUsd > 0 && event.todayUsd >= event.capUsd;
      const week = event.weekUsd > event.todayUsd ? `, ${money(event.weekUsd)} this week` : '';
      const lead = over ? mark('problem', `Hit the ${money(event.capUsd)} daily cap: ${money(event.todayUsd)} spent today${week}.`) : event.todayUsd === 0 ? `Nothing spent today${week}.` : `${money(event.todayUsd)} spent today of your ${money(event.capUsd)} cap${week}.`;
      const jobs = event.jobs.filter((j) => j.todayUsd > 0).map((j) => `${shortTitle(j.title)}: ${money(j.todayUsd)} today, ${money(j.totalUsd)} total${j.estimateUsd === undefined ? '' : ` of ~${money(j.estimateUsd)} expected`}`);
      const parkedOn = event.parkedOnBudget;
      const budget =
        parkedOn.length === 0
          ? []
          : [
              `Parked on budget: ${joinAnd(parkedOn.map((p) => `${shortTitle(p.title)} (${oneLine(p.reason, 60)})`))}.`,
              parkedOn.length === 1
                ? `Raise it and carry on? Reply ${reply('yes')}, or ${reply('cancel')}.`
                : `Raise them and carry on? Reply ${reply('yes')} for all, or name the ones to raise or cancel.`,
            ];
      return [lead, ...listLines(jobs, 160), ...budget].join('\n');
    }
    case 'triage': {
      const order = ['critical', 'high', 'medium', 'low'] as const;
      const ranked = [...event.items].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.number - b.number);
      const counts = order.flatMap((s) => (ranked.some((i) => i.severity === s) ? [`${ranked.filter((i) => i.severity === s).length} ${s}`] : []));
      const first = ranked[0]?.id ?? 'T1';
      return [
        `${plural(ranked.length, 'issue')} to triage: ${counts.join(', ')}.`,
        ...listLines(ranked.map((i) => `${i.id} [${i.type}/${i.severity}] ${oneLine(i.repo.split('/').pop() ?? i.repo, 40)}#${i.number} ${oneLine(i.summary, 90)}`), 160),
        `Nothing goes to GitHub until you say. Reply ${joinOr([`fix ${first}`, `label ${first}`, `reply ${first}`, `dismiss ${first}`].map(reply))}.`,
      ].join('\n');
    }
    case 'schedule_notice':
      return scheduleNotice(event);
    case 'ops_alert': {
      const next = event.fix !== undefined ? `Fix: ${oneLine(event.fix, 200)}` : event.look !== undefined ? `To see more: ${oneLine(event.look, 200)}` : undefined;
      const detail = sentence(event.detail, 400);
      const first = detail.split(/(?<=[.?!])\s+/)[0] as string;
      const lines = first.length <= FIRST_LINE_MAX - 3 ? [first, detail.slice(first.length).trim()] : [`Trouble with ${lowerFirst(event.title)}.`, detail];
      return [mark('problem', lines[0] as string), ...lines.slice(1).filter((l) => l !== ''), ...(next === undefined ? [] : [next])].join('\n');
    }
    case 'ops_recovered':
      return mark('done', `${event.title} is back to normal.`);
    case 'ops_report':
      return opsReport(event);
    case 'done': {
      const cost = event.costUsd > 0 ? ` Cost ${money(event.costUsd)}.` : '';
      const unverified = event.unverified === undefined ? '' : ` Not verified: ${lowerFirst(sentence(event.unverified, 200))}`;
      const outcome = `${sentence(event.outcome, 200)}${cost}${unverified}`;
      if (event.checkout !== undefined) return [mark('done', `${shortTitle(event.title)} is done.`), `${outcome} ${kept(event.checkout)}`].join('\n');
      return [mark('done', `${shortTitle(event.title)} is done.`), outcome, `Not pushed. Branch: ${event.branch}`].join('\n');
    }
    case 'cancelled':
      return [`${shortTitle(event.title)} is cancelled.`, event.checkout === undefined ? 'Its branches and files are kept.' : `${kept(event.checkout)} Nothing was reset or thrown away.`].join('\n');
    case 'stopped': {
      const n = event.halted.length;
      const lead = mark('stopped', `Stopped everything${event.reason === undefined ? '.' : `: ${lowerFirst(sentence(event.reason, 60))}`}`);
      const halted = n === 0 ? 'Nothing was running.' : `Halted ${plural(n, 'job')}.`;
      const queued = event.queued === 0 ? '' : ` ${plural(event.queued, 'queued job')} stay${event.queued === 1 ? 's' : ''} queued.`;
      return [lead, `${halted}${queued} Nothing starts until you resume, and no work is lost.`, ...listLines(event.halted.map((j) => `${shortTitle(j.title)} (${words(j.phase)})`), 120), `Reply ${reply('resume')} to start again.`].join('\n');
    }
    case 'resumed':
      return event.resumed.length === 0
        ? mark('resumed', 'Back on. Nothing was waiting to resume.')
        : [mark('resumed', `Back on. ${plural(event.resumed.length, 'job')} pick${event.resumed.length === 1 ? 's' : ''} up where ${event.resumed.length === 1 ? 'it' : 'they'} left off.`), ...listLines(event.resumed.map((j) => `${shortTitle(j.title)} (${words(j.phase)})`), 120)].join('\n');
    case 'test':
      return 'Test from MIND. If you can read this, job updates will reach you here. No need to reply.';
  }
}
