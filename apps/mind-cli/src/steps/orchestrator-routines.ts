import { dropSchedule, ensureSchedule, scheduleIds } from '@openclaw-mind/harness';
import type { Schedule } from '@openclaw-mind/contracts';
import type { OrchestratorContext, OrchestratorStep } from '../step.js';

const RECORD = 'orchestrator-routines';

/** What every routine run reads first, so a run that starts with no chat history still knows what is open. */
const GATHER = [
  'Gather first, read only:',
  '- memory: today\'s and yesterday\'s notes in `memory/`, `memory/commitments.md`, and `MEMORY.md`;',
  '- `mind_whos_doing_what`, `mind_system_health`, and `mind_budget`;',
  '- if your browser\'s `chrome` profile is reachable, open Gmail and Google Calendar in new tabs, read them, and close the tabs. Never send, reply, accept or archive anything there.',
].join('\n');

const BRIEF = [
  'Write the user\'s morning brief.',
  '',
  GATHER,
  '',
  'Then write at most 12 short lines, in this order, leaving out any part with nothing in it:',
  '1. The two or three things that matter most today, and why.',
  '2. Today\'s meetings, each with one line of prep.',
  '3. Decisions waiting for the user, each with your recommendation.',
  '4. Promises due today or overdue, from `memory/commitments.md`.',
  '5. Jobs that finished, failed or are waiting since yesterday.',
  '6. Threads the user started that have gone quiet for two days or more.',
  'If mail or calendar could not be read, say so in one line. Never include passwords, codes, account numbers or the user\'s private identifiers.',
].join('\n');

const CHECK_IN = [
  'Check in on the user\'s day.',
  '',
  GATHER,
  '',
  'Report only what changed since the last brief or check-in and needs the user today: something urgent, a promise due within a day or overdue, a job waiting for their answer, a meeting in the next three hours that needs prep. Give each item one line and, when it asks for a decision, your recommendation. If nothing needs them, reply with exactly NOTHING_TO_REPORT.',
].join('\n');

/** The routines an orchestrator with a chat channel gets: a daily brief and two check-ins on working days. */
export const ROUTINES = [
  { key: 'morning-brief', title: 'Morning brief', cadence: 'daily 08:30', prompt: BRIEF },
  { key: 'midday-check-in', title: 'Midday check-in', cadence: 'weekdays 13:00', prompt: CHECK_IN },
  { key: 'evening-check-in', title: 'Evening check-in', cadence: 'weekdays 18:00', prompt: CHECK_IN },
] as const;

const routineId = (o: OrchestratorContext['orchestrator'], key: string): string => `${o.id}-${key}`;

/** The ids setup created for this orchestrator. A created routine the user removed since stays removed. */
const created = (ctx: OrchestratorContext): string[] => (ctx.restore[RECORD] ? (JSON.parse(ctx.restore[RECORD]) as string[]) : []);

/**
 * Gives the orchestrator a morning brief and check-ins as MIND schedules, so it reaches out on its own instead of only
 * answering. Each run is an `agent` schedule: a separate turn whose reply the orchestrator passes on, and a check-in with
 * nothing to say is not sent. The user pauses, retimes or removes them like any schedule.
 */
export const orchestratorRoutines: OrchestratorStep = {
  id: 'orchestrator-routines',
  needs: ['openclaw-agent'],
  title: 'Morning brief and check-ins',
  async check(ctx) {
    const done = new Set(created(ctx));
    const missing = ROUTINES.filter((r) => !done.has(routineId(ctx.orchestrator, r.key)));
    return missing.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: `${missing.map((r) => r.title).join(', ')} not scheduled` };
  },
  async apply(ctx) {
    const done = new Set(created(ctx));
    const now = new Date().toISOString();
    for (const r of ROUTINES) {
      const id = routineId(ctx.orchestrator, r.key);
      if (done.has(id)) continue;
      const schedule: Schedule = {
        id,
        title: r.title,
        cadence: r.cadence,
        action: { kind: 'agent', agentId: ctx.orchestrator.id, prompt: r.prompt },
        enabled: true,
        owner: ctx.orchestrator.id,
        createdAt: now,
        createdBy: 'mind setup',
      };
      await ensureSchedule(ctx.answers.mindHome, schedule);
      done.add(id);
    }
    ctx.restore[RECORD] = JSON.stringify([...done].sort());
  },
  async undo(ctx) {
    const present = new Set(await scheduleIds(ctx.answers.mindHome));
    for (const id of created(ctx)) if (present.has(id)) await dropSchedule(ctx.answers.mindHome, id);
    ctx.restore[RECORD] = '';
  },
};
