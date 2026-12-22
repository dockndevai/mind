import type { Step } from '../step.js';

/**
 * OpenHands in MIND home, so jobs that change code can be watched live on its screen (ADR-0021). It comes last: it is
 * a large download, and one that fails must not keep the rest of MIND from being set up.
 */
export const openHands: Step = {
  id: 'openhands',
  title: 'OpenHands, to watch jobs on',
  needs: ['mind-runtime'],
  async check(ctx) {
    const s = await ctx.openHands.state(ctx.answers.mindHome);
    if (s.kind === 'installed') return { kind: 'satisfied' };
    return s.kind === 'missing' ? { kind: 'needed', reason: s.reason } : { kind: 'blocked', reason: s.reason, fix: s.fix };
  },
  async apply(ctx) {
    await ctx.openHands.install(ctx.answers.mindHome, ctx.progress ?? ((): void => undefined));
  },
  async undo(ctx) {
    await ctx.openHands.remove(ctx.answers.mindHome);
  },
};
