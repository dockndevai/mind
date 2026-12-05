import { duration, estimateSentence, type AgentPhase, type CheckoutWork, type DigestEntry, type ParkKind, type UserEvent } from '@openclaw-mind/contracts';

/** A list longer than this is cut and ends with "and N more". */
export const MAX_LIST_ITEMS = 5;
const MAX_QUOTE = 300;
/** A schedule's notice may be a resident's whole report, so it is cut well above a one-line quote. */
const MAX_NOTICE_CHARS = 3500;

const isControl = (ch: string): boolean => {
  const code = ch.charCodeAt(0);
  return code < 32 || code === 127;
};

/** Text an agent or a tool wrote becomes one line, without control characters, no longer than `max`. */
const oneLine = (text: string, max = MAX_QUOTE): string => {
  const flat = [...text].map((ch) => (isControl(ch) ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};
const sentence = (text: string): string => {
  const t = oneLine(text);
  return /[.?!…]$/.test(t) ? t : `${t}.`;
};
const words = (s: string): string => s.replace(/[-_]+/g, ' ');
const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

/** Lines for list-shaped data: at most five, then how many more there are. */
export function listLines(items: readonly string[], width = 120): string[] {
  const shown = items.slice(0, MAX_LIST_ITEMS).map((i) => `- ${oneLine(i, width)}`);
  return items.length > MAX_LIST_ITEMS ? [...shown, `and ${items.length - MAX_LIST_ITEMS} more`] : shown;
}

const about = (e: { job: string; title: string }): string => `Job ${e.job} (${oneLine(e.title, 80)})`;

/** The question that ends a parked job's message, by why it parked. How to reply is part of the question. */
function parkedAsk(kind: ParkKind, job: string): string {
  switch (kind) {
    case 'missing_outputs':
    case 'no_verdict':
    case 'agent_failed':
    case 'timeout':
      return `Retry it? Reply: answer ${job} go, answer ${job} <what to do differently>, or cancel ${job}.`;
    case 'rounds_exhausted':
    case 'verdict_need_human':
      return `Build the plan anyway, or send it back? Reply: approve ${job} to build, say what to change, or cancel ${job}.`;
    case 'parallel_overlap':
      return `Build in parallel anyway, or wait? Reply: answer ${job} go to build in parallel, say what to change in the plan, or cancel ${job} and restart it once the other job ends.`;
    case 'review_blocked':
      return `Accept the change as it is, or send it back to the builder? Reply: approve ${job} to finish, say what to fix, or cancel ${job}.`;
    case 'review_question':
      return `What is your call? Reply: answer ${job} <your decision>, or cancel ${job}.`;
    case 'awaiting_approval':
      return `Reply: approve ${job}, or deny ${job}.`;
    case 'budget_exceeded':
      return `Raise the budget and carry on, or stop? Reply: approve ${job} to raise it, or cancel ${job}.`;
    case 'plan_hold':
    case 'agent_question':
      return `Reply: answer ${job} <your answer>, or cancel ${job}.`;
    case 'dirty_checkout':
      return `Build on top of those changes? Reply: answer ${job} go to build on top of them, commit or stash them first and then answer ${job} go, or cancel ${job}.`;
    case 'checkout_blocked':
      return `Try again once the checkout is fixed? Reply: answer ${job} go, or cancel ${job}.`;
    case 'stopped':
      return 'Reply: resume, to bring MIND back.';
    case 'verification_failed':
      return `Send it back to the builder, or go on to review without passing? Reply: answer ${job} <what to do differently> to retry, answer ${job} accept to review it unverified, or cancel ${job}.`;
    case 'secret_detected':
      return `Are these real secrets? Reply: answer ${job} allow if they are not, say what to fix and the builder removes them, or cancel ${job}.`;
    case 'push_approval':
      return `Push them? Reply: answer ${job} push to push to the remote, or answer ${job} done to finish without pushing.`;
  }
}

const commitCount = (n: number): string => `${n} commit${n === 1 ? '' : 's'}`;

/** Where a direct-mode job's work is: on the user's own branch, in their checkout. */
const kept = (c: CheckoutWork): string =>
  c.commits === 0
    ? `It made no commits on branch ${c.branch} in ${c.path}.`
    : c.pushedTo !== undefined
    ? `Its ${commitCount(c.commits)} on branch ${c.branch} in ${c.path} ${c.commits === 1 ? 'was' : 'were'} pushed to ${c.pushedTo}.`
    : `Its ${commitCount(c.commits)} ${c.commits === 1 ? 'is' : 'are'} on branch ${c.branch} in ${c.path}, not pushed.`;

const phaseName = (p: AgentPhase | string): string => words(p);

/** One job of a digest on one line: where it is, how long and how much, whom it waits on, and its newest progress line. */
const digestLine = (e: DigestEntry): string =>
  `${e.job} (${oneLine(e.title, 40)}): ${phaseName(e.phase)}, ${duration(e.elapsedMinutes)} in${e.costUsd > 0 ? `, ${dollars(e.costUsd)}` : ''}, waiting on ${e.waitingOn}.${e.progress === undefined ? '' : ` Latest: ${oneLine(e.progress, 80)}`}`;

/**
 * ARCHITECTURE: Talking to the user. The one place a message to the user is written.
 * Two to six short sentences, what happened first. A list only for list-shaped data. When the user must decide,
 * the last line is one concrete question with the options and how to reply: "approve <job>", "cancel <job>"
 * or "answer <job> <text>", which the persona turns into the matching tool call.
 */
export function formatForUser(event: UserEvent): string {
  switch (event.type) {
    case 'question':
      return [`${about(event)} is paused: the ${words(event.asker)} has a question for you.`, `${sentence(event.question)} Reply with your answer, or: answer ${event.job} <your answer>`].join('\n');
    case 'plan_hold':
      return [`${about(event)} has a plan that passed review. It is paused before any code is written.`, ...(event.estimate === undefined ? [] : [estimateSentence(event.estimate)]), `Build it as planned, or change the plan? Reply: approve ${event.job}, or say what to change.`].join('\n');
    case 'parked': {
      if (event.kind === 'push_approval') return [`${about(event)} is finished and waiting for you: ${sentence(event.reason)}`, parkedAsk(event.kind, event.job)].join('\n');
      const missingOutput = event.kind === 'missing_outputs' || event.kind === 'no_verdict';
      if (event.kind === 'secret_detected') return [`${about(event)} is paused in ${phaseName(event.from)}: ${sentence(event.reason)} The values are masked here.`, ...listLines(event.missing), parkedAsk(event.kind, event.job)].join('\n');
      const lead = missingOutput ? `${about(event)} is paused: the ${phaseName(event.from)} phase ended without what it must produce.` : `${about(event)} is paused in ${phaseName(event.from)}: ${sentence(event.reason)}`;
      return [lead, ...(missingOutput ? listLines(event.missing) : []), parkedAsk(event.kind, event.job)].join('\n');
    }
    case 'approval':
      return [sentence(event.context), `${sentence(event.question)} Reply: approve ${event.id}, or deny ${event.id}.`].join('\n');
    case 'stalled':
      return [`${about(event)} has been in ${phaseName(event.phase)} for ${event.minutes} minutes without finishing the phase.`, `Keep waiting, or stop it? Reply: cancel ${event.job} to stop it, or ignore this to keep waiting.`].join('\n');
    case 'dead_agent':
      return [`The ${words(event.agent)} on ${about(event).replace(/^Job/, 'job')} stopped running: its process is gone.`, 'The job is paused.', `Retry it? Reply: answer ${event.job} go, or cancel ${event.job}.`].join('\n');
    case 'recovered':
      return `${about(event)} stopped because the Mac slept or restarted. MIND resumed it from the ${phaseName(event.phase)} phase (${event.attempt <= event.max ? `attempt ${event.attempt} of ${event.max}` : `attempt ${event.attempt}`}). Nothing to do.`;
    case 'checkpoint':
      return `${about(event)}: ${event.milestone} It is now in ${phaseName(event.to)}, ${duration(event.elapsedMinutes)} in${event.costUsd > 0 ? ` and ${dollars(event.costUsd)} so far` : ''}.`;
    case 'blocked':
      return [`The ${words(event.agent)} on ${about(event).replace(/^Job/, 'job')} says it is blocked: ${sentence(event.text)}`, `Can you unblock it? Say what it should do and it goes in the job's brief, or reply: cancel ${event.job} to stop it.`].join('\n');
    case 'digest':
      return [
        `MIND check-in: ${event.jobs.length} job${event.jobs.length === 1 ? '' : 's'} in flight.`,
        ...listLines(event.jobs.map(digestLine), 220),
        event.jobs.some((j) => j.needsUser) ? 'Some wait on you: answer their notices to move them on.' : 'Nothing needs you right now.',
      ].join('\n');
    case 'daily_summary': {
      const over = event.todayUsd >= event.capUsd ? ' That is at the daily cap.' : '';
      return [
        `MIND spend for ${event.date}: ${dollars(event.todayUsd)} of the ${dollars(event.capUsd)} daily cap.${over} This week so far: ${dollars(event.weekUsd)}.`,
        ...listLines(event.jobs.map((j) => `${j.job} (${oneLine(j.title, 40)}): ${dollars(j.todayUsd)} today, ${dollars(j.totalUsd)} in all${j.estimateUsd === undefined ? ', no estimate' : `, estimated ${dollars(j.estimateUsd)}`}`), 160),
        ...(event.parkedOnBudget.length === 0 ? [] : [`Waiting on a budget: ${event.parkedOnBudget.map((p) => `${p.job} (${oneLine(p.reason, 100)})`).join('; ')}. Reply: approve <job> to raise its budget and carry on, or cancel <job>.`]),
      ].join('\n');
    }
    case 'triage': {
      const order = ['critical', 'high', 'medium', 'low'] as const;
      const ranked = [...event.items].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.number - b.number);
      const counts = order.flatMap((s) => (ranked.some((i) => i.severity === s) ? [`${ranked.filter((i) => i.severity === s).length} ${s}`] : []));
      const first = ranked[0];
      return [
        `Issue triage: ${ranked.length} new or updated issue${ranked.length === 1 ? '' : 's'} (${counts.join(', ')}).`,
        ...listLines(ranked.map((i) => `${i.id} [${i.type}/${i.severity}] ${oneLine(i.repo.split('/').pop() ?? i.repo, 40)}#${i.number} ${oneLine(i.summary, 90)}`), 160),
        `Nothing is written to GitHub until you say so. Reply: label ${first?.id ?? 'T1'}, fix ${first?.id ?? 'T1'}, reply ${first?.id ?? 'T1'}, or dismiss ${first?.id ?? 'T1'}.`,
      ].join('\n');
    }
    case 'schedule_notice':
      return event.text.trim().slice(0, MAX_NOTICE_CHARS);
    case 'ops_alert':
      return [`MIND system check: ${event.title} is ${event.status === 'fail' ? 'failing' : 'worth a look'}. ${sentence(event.detail)}`, event.fix === undefined ? 'MIND has no safe fix for it.' : `To fix it, run: ${oneLine(event.fix, 200)}`].join('\n');
    case 'ops_recovered':
      return `MIND system check: ${event.title} is fine again. Nothing to do.`;
    case 'ops_report':
      return [`MIND system report for ${event.date}.`, ...event.sections.flatMap((s) => [`${s.heading}:`, ...listLines(s.lines, 200)])].join('\n');
    case 'done': {
      const where = event.checkout === undefined ? `The work is on branch ${event.branch}, which is not pushed.` : kept(event.checkout);
      const unverified = event.unverified === undefined ? '' : ` It is unverified: ${sentence(event.unverified)}`;
      return `${about(event)} is done. ${sentence(event.outcome)} ${where}${event.costUsd > 0 ? ` It cost ${dollars(event.costUsd)}.` : ''}${unverified}`;
    }
    case 'cancelled':
      return `${about(event)} was cancelled. ${event.checkout === undefined ? 'Its branches and files are kept.' : `${kept(event.checkout)} Nothing was reset or discarded.`}`;
    case 'stopped': {
      const n = event.halted.length;
      const lead = `MIND is stopped${event.reason === undefined ? '.' : `: ${sentence(event.reason)}`}`;
      const halted = n === 0 ? 'No agent was running.' : `${n} job${n === 1 ? ' was' : 's were'} halted.`;
      const queued = event.queued === 0 ? '' : ` ${event.queued} queued job${event.queued === 1 ? ' stays' : 's stay'} queued.`;
      return [`${lead} ${halted}${queued} Nothing launches until you resume, and no work was lost.`, ...listLines(event.halted.map((j) => `${j.job} (${oneLine(j.title, 40)}) in ${phaseName(j.phase)}`), 120), 'Reply: resume, to bring it all back.'].join('\n');
    }
    case 'resumed':
      return event.resumed.length === 0 ? 'MIND is running again. No job was waiting to resume.' : [`MIND is running again. ${event.resumed.length} job${event.resumed.length === 1 ? ' goes' : 's go'} on from where ${event.resumed.length === 1 ? 'it' : 'they'} stopped, in the same session.`, ...listLines(event.resumed.map((j) => `${j.job} (${oneLine(j.title, 40)}) in ${phaseName(j.phase)}`), 120)].join('\n');
    case 'test':
      return 'This is a test message from MIND. If you can read it, job updates will reach you here. There is nothing to answer.';
  }
}
