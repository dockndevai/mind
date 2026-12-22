import type { UserEvent } from '@openclaw-mind/contracts';
import { planMorningReport } from './report.js';
import { checksDue, pendingEvents, readHealth, runChecks } from './runner.js';
import type { OpsContext } from './types.js';

/** What happened to an event handed to the notifier: the dispatcher's own words. */
export type Delivery = 'sent' | 'duplicate' | 'rate_limited' | 'failed';

export interface TickResult {
  /** Whether the checks ran this time. */
  checked: boolean;
  /** Whether the morning report went out this time. */
  reported: boolean;
}

/**
 * One turn of the steward, called by the watcher after each sweep. Reads the urgent checks and tells them at once, runs
 * all the checks when `checkEveryMinutes` have passed, hands the alerts and recoveries that are current to `send` (which
 * sends each once), and, once per local day at
 * or after `reportHour`, sends the morning report and records the date once it was delivered. Without `send` nobody can be
 * told, so the report date is recorded and nothing is sent. A turn
 * sends one new message besides the report: each can take minutes, and the next turn must read the battery again. It never throws: a failure is the caller's to ignore.
 */
export async function opsTick(ctx: OpsContext, send?: (event: UserEvent) => Promise<Delivery>): Promise<TickResult> {
  const result: TickResult = { checked: false, reported: false };
  const tellNext = async (): Promise<boolean> => {
    if (send === undefined) return false;
    for (const event of await pendingEvents(ctx.home, ctx.now, ctx.config.ops.tell)) if ((await send(event)) === 'sent') return true;
    return false;
  };
  const health = await readHealth(ctx.home);
  // Not waiting for the full run: one slow check in it can take minutes.
  if (health !== undefined && ctx.config.ops.checkEveryMinutes !== null) await runChecks(ctx, { urgentOnly: true });
  const told = await tellNext();
  if (checksDue(health, ctx.now, ctx.config.ops.checkEveryMinutes)) {
    await runChecks(ctx, { autoFix: true });
    result.checked = true;
  }
  if (result.checked && !told) await tellNext();
  const report = await planMorningReport(ctx.home, ctx.now, ctx.config.ops.reportHour);
  if (report !== undefined) {
    const delivered = send === undefined ? true : ['sent', 'duplicate'].includes(await send(report.event));
    if (delivered) {
      await report.commit();
      result.reported = send !== undefined;
    }
  }
  return result;
}
