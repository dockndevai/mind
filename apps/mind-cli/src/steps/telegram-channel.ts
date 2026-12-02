import type { OrchestratorStep } from '../step.js';

export const TELEGRAM_TOKEN_ENV = 'MIND_TELEGRAM_TOKEN';

/**
 * The Telegram account is named after the orchestrator, so uninstall removes only what MIND added
 * and an existing `default` Telegram account is never touched. The token is handed to OpenClaw and never kept.
 */
export const telegramChannel: OrchestratorStep = {
  id: 'telegram-channel',
  needs: ['openclaw-agent'],
  title: 'Telegram channel bound to the orchestrator',
  async check(ctx) {
    const { id } = ctx.orchestrator;
    const bound = (await ctx.openclaw.bindings(id)).some((b) => b.channel === 'telegram' && b.accountId === id);
    if (bound) return { kind: 'satisfied' };
    if (ctx.telegramToken === undefined) {
      return {
        kind: 'blocked',
        reason: 'Telegram needs a bot token and none was supplied',
        fix: `Create a bot with @BotFather, then run \`mind setup\` again and enter the token, or set ${TELEGRAM_TOKEN_ENV}.`,
      };
    }
    return { kind: 'needed', reason: `no Telegram account "${id}" bound to agent "${id}"` };
  },
  async apply(ctx) {
    const { id } = ctx.orchestrator;
    if (ctx.telegramToken === undefined) throw new Error('No Telegram token to apply');
    await ctx.openclaw.addTelegramAccount({ accountId: id, agentId: id, token: ctx.telegramToken });
    await ctx.openclaw.bind(id, 'telegram', id);
  },
  async undo(ctx) {
    const { id } = ctx.orchestrator;
    await ctx.openclaw.unbind(id, 'telegram', id);
    await ctx.openclaw.removeTelegramAccount(id);
  },
};
