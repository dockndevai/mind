import { access } from 'node:fs/promises';
import { newScheduleSchema, scheduleIdSchema, scheduleUpdateSchema, type RunRecord } from '@openclaw-mind/contracts';
import type { ScheduleView, Schedules } from '@openclaw-mind/harness';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

export const addInput = newScheduleSchema;
export const updateInput = z.object({ id: scheduleIdSchema }).passthrough();
export const idInput = z.object({ id: scheduleIdSchema }).strict();

/** What the tools act on: one MIND home's schedules, and where the CLI is that runs a schedule's work in the background. */
export interface Scheduling {
  schedules: Schedules;
  mindCli: string;
}

const describeAction = (s: ScheduleView): string => {
  const a = s.action;
  switch (a.kind) {
    case 'job':
      return `a ${a.jobType} job in ${a.repo ?? `project ${a.project}`}`;
    case 'agent':
      return `a turn of ${a.agentId}: ${a.prompt.length > 80 ? `${a.prompt.slice(0, 79)}…` : a.prompt}`;
    case 'command':
      return `the ${a.name} command${a.repo === undefined ? '' : ` for ${a.repo}`}`;
  }
};

const summary = (s: ScheduleView) => ({
  id: s.id,
  title: s.title,
  cadence: s.cadence,
  enabled: s.enabled,
  action: s.action.kind,
  does: describeAction(s),
  owner: s.owner,
  ...(s.maxCostUsdPerRun === undefined ? {} : { maxCostUsdPerRun: s.maxCostUsdPerRun }),
  ...(s.nextRunAt === undefined ? {} : { nextRunAt: s.nextRunAt }),
  ...(s.lastRunAt === undefined ? {} : { lastRunAt: s.lastRunAt }),
  ...(s.lastOutcome === undefined ? {} : { lastOutcome: s.lastOutcome }),
});

const PAUSE = 'The user can pause it any time: ask you, or run "mind schedule pause <id>".';

export async function schedulesList(ex: Scheduling) {
  const list = await ex.schedules.list();
  return {
    schedules: list.map(summary),
    message: list.length === 0 ? 'There are no schedules.' : `${list.length} schedule${list.length === 1 ? '' : 's'}: ${list.map((s) => `${s.id} (${s.cadence}${s.enabled ? '' : ', paused'})`).join('; ')}.`,
  };
}

/** `owner` is the agent that called the tool: the orchestrator whose voice the schedule's notices come in. */
export async function scheduleAdd(ex: Scheduling, input: unknown, owner: string | undefined) {
  if (owner === undefined) throw new Error('Cannot tell which agent is adding this schedule, so there is nobody to send its notices through.');
  const parsed = parseInput(addInput, input);
  const s = await ex.schedules.add(parsed, { owner, createdBy: owner });
  const view = await ex.schedules.get(s.id);
  return { ...summary(view), message: `Added schedule ${s.id} (${s.title}): ${s.cadence}, ${describeAction(view)}. Next run ${view.nextRunAt ?? 'unknown'}. Notices come to ${owner}. ${PAUSE}` };
}

export async function scheduleUpdate(ex: Scheduling, input: unknown) {
  const { id, ...change } = parseInput(updateInput, input);
  const view = await ex.schedules.update(id, parseInput(scheduleUpdateSchema, change));
  return { ...summary(view), message: `Schedule ${id} is ${view.enabled ? `on, ${view.cadence}, next run ${view.nextRunAt ?? 'unknown'}` : 'paused'}.` };
}

export async function scheduleRemove(ex: Scheduling, input: unknown) {
  const { id } = parseInput(idInput, input);
  const gone = await ex.schedules.remove(id);
  return { id, message: `Removed schedule ${id} (${gone.title}). Its run history stays in the log.` };
}

const runMessage = (r: RunRecord): string => (r.outcome === 'started' ? `Started: ${r.detail}.` : r.outcome === 'skipped' ? `Not run: ${r.detail}.` : `Could not run it: ${r.detail}.`);

/** Fires a schedule now. It is detached like any run, so this returns once the work has started. */
export async function scheduleRunNow(ex: Scheduling, input: unknown) {
  const { id } = parseInput(idInput, input);
  await access(ex.mindCli).catch(() => {
    throw new Error(`The mind CLI is not at ${ex.mindCli}. Run \`pnpm build\` in the MIND checkout, then \`mind setup\`.`);
  });
  const run = await ex.schedules.runNow(id);
  return { id, outcome: run.outcome, detail: run.detail, ...(run.jobId === undefined ? {} : { jobId: run.jobId }), message: `${runMessage(run)}${run.jobId === undefined ? '' : ` Follow it with mind_job_status ${run.jobId}.`}` };
}
