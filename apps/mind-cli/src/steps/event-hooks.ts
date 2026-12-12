import { randomBytes } from 'node:crypto';
import type { Step } from '../step.js';

/** Set when MIND turned the hooks on, so uninstall turns off only what it turned on. Never holds the token. */
const RECORD = 'event-hooks';

/** OpenClaw shows a stored token as a redaction marker, so any non-empty value means one is set. */
const hasToken = (v: unknown): boolean => typeof v === 'string' && v.length > 0;

const orchestratorIds = (ctx: Parameters<Step['check']>[0]): string[] => ctx.answers.orchestrators.map((o) => o.id);

/**
 * Turns on OpenClaw's webhook endpoint (`POST /hooks/agent` on the Gateway), so a script, an app on this Mac or a
 * GitHub Action through a tunnel can start a turn of an orchestrator when something happens. The Gateway listens on
 * loopback only. The token is generated here and kept only in OpenClaw's config, never in MIND's files. Only the
 * orchestrators may be targeted, and a caller cannot pick a session.
 */
export const eventHooks: Step = {
  id: 'event-hooks',
  needs: ['orchestrator-delegation'],
  title: 'Webhook triggers for the orchestrators',
  async check(ctx) {
    const enabled = (await ctx.openclaw.getConfig('hooks.enabled')) === true;
    const token = await ctx.openclaw.getConfig('hooks.token');
    const allowed = (await ctx.openclaw.getConfig('hooks.allowedAgentIds')) as string[] | undefined;
    const todo: string[] = [];
    if (!enabled) todo.push('hooks are off');
    if (!hasToken(token)) todo.push('hooks have no token');
    const missing = orchestratorIds(ctx).filter((id) => !(allowed ?? []).includes(id));
    if (missing.length > 0) todo.push(`${missing.join(', ')} cannot be triggered`);
    return todo.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: todo.join(', ') };
  },
  async apply(ctx) {
    const token = await ctx.openclaw.getConfig('hooks.token');
    const allowed = ((await ctx.openclaw.getConfig('hooks.allowedAgentIds')) as string[] | undefined) ?? [];
    const wasOn = (await ctx.openclaw.getConfig('hooks.enabled')) === true;
    if (!wasOn) ctx.restore[RECORD] = 'enabled';
    await ctx.openclaw.setConfig([
      ...(hasToken(token) ? [] : [{ path: 'hooks.token', value: randomBytes(32).toString('base64url') }]),
      { path: 'hooks.allowedAgentIds', value: [...new Set([...allowed, ...orchestratorIds(ctx)])] },
      { path: 'hooks.allowRequestSessionKey', value: false },
      { path: 'hooks.enabled', value: true },
    ]);
  },
  async undo(ctx) {
    if (ctx.restore[RECORD] === 'enabled') {
      await ctx.openclaw.setConfig([{ path: 'hooks.enabled', value: false }]);
      await ctx.openclaw.unsetConfig('hooks.token');
      await ctx.openclaw.unsetConfig('hooks.allowedAgentIds');
    }
    ctx.restore[RECORD] = '';
  },
};
