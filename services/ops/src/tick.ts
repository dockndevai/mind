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
 * One turn of the steward, called by the watcher after each sweep. Runs the checks when `checkEveryMinutes` have
 * passed, hands the alerts and recoveries that are current to `send` (which sends each once), and, once per local day at
 * or after `reportHour`, sends the morning report and records the date once it was delivered. Without `send` nobody can be
 * told, so the report date is recorded and nothing is sent. It never throws: a failure is the caller's to ignore.
 */
export async function opsTick(ctx: OpsContext, send?: (event: UserEvent) => Promise<Delivery>): Promise<TickResult> {
  const result: TickResult = { checked: false, reported: false };
  if (checksDue(await readHealth(ctx.home), ctx.now, ctx.config.ops.checkEveryMinutes)) {
    await runChecks(ctx, { autoFix: true });
    result.checked = true;
  }
  if (send !== undefined) for (const event of await pendingEvents(ctx.home, ctx.now, ctx.config.ops.tell)) await send(event);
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
