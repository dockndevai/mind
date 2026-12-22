import type { Step, StepContext } from '../step.js';
import { applySettings, type Setting, undoSettings, unmet } from './settings.js';

const RECORD = 'instant-ack';
/** What OpenClaw reports for a scope nobody set. It leaves direct messages out. */
const DEFAULT_SCOPE = 'group-mentions';

/**
 * OpenClaw reacts to a direct message as it arrives, before the model runs, then changes the reaction as the turn goes
 * on: thinking, working, done or failed. So the user knows at once that a message was received. Groups get none. An
 * emoji or a scope the user chose is kept.
 */
async function settings(ctx: StepContext): Promise<Setting[]> {
  const chosen = async (path: string, unset?: string): Promise<boolean> => ![undefined, unset].includes((await ctx.openclaw.getConfig(path)) as string | undefined);
  return [
    ...((await chosen('messages.ackReaction')) ? [] : [{ path: 'messages.ackReaction', value: '👀' }]),
    ...((await chosen('messages.ackReactionScope', DEFAULT_SCOPE)) ? [] : [{ path: 'messages.ackReactionScope', value: 'direct' }]),
    ...((await chosen('messages.statusReactions.enabled')) ? [] : [{ path: 'messages.statusReactions.enabled', value: true }]),
  ];
}

export const instantAck: Step = {
  id: 'instant-ack',
  needs: ['orchestrator-delegation'],
  title: 'A reaction to every message as it arrives',
  async check(ctx) {
    return (await unmet(ctx.openclaw, await settings(ctx))).length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: 'messages are not acknowledged as they arrive' };
  },
  async apply(ctx) {
    await applySettings(ctx.openclaw, await settings(ctx), ctx.restore, RECORD);
  },
  async undo(ctx) {
    await undoSettings(ctx.openclaw, ctx.restore, RECORD);
  },
};
