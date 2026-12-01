import type { Step } from '../step.js';

const ACCOUNT = 'default';

/** A binding with no account, the default account, or `*` routes the linked WhatsApp account. */
const routesDefault = (b: { channel: string; accountId: string | undefined }): boolean =>
  b.channel === 'whatsapp' && (b.accountId === undefined || b.accountId === ACCOUNT || b.accountId === '*');

/**
 * Routes the already linked WhatsApp account to the persona. A WhatsApp account routes to one agent, so if
 * another agent had it, that agent is recorded and gets it back on uninstall. Linking WhatsApp itself (the QR
 * code) stays with OpenClaw.
 */
export const whatsappChannel: Step = {
  id: 'whatsapp-channel',
  needs: ['openclaw-agent'],
  title: 'WhatsApp routed to the persona',
  async check(ctx) {
    const { id } = ctx.answers.persona;
    const owners = (await ctx.openclaw.allBindings()).filter(routesDefault);
    if (owners.length > 0 && owners.every((o) => o.agentId === id)) return { kind: 'satisfied' };
    if (!(await ctx.openclaw.chatAccounts('whatsapp')).includes(ACCOUNT)) {
      return {
        kind: 'blocked',
        reason: 'WhatsApp is not linked in OpenClaw',
        fix: `Run \`${ctx.answers.profile ? `openclaw --profile ${ctx.answers.profile}` : 'openclaw'} channels login --channel whatsapp\`, scan the QR code, then \`mind setup\` again.`,
      };
    }
    const others = owners.filter((o) => o.agentId !== id).map((o) => o.agentId);
    return { kind: 'needed', reason: others.length > 0 ? `WhatsApp is routed to ${others.join(', ')}` : 'WhatsApp is not routed to any agent' };
  },
  async apply(ctx) {
    const { id } = ctx.answers.persona;
    const owners = (await ctx.openclaw.allBindings()).filter(routesDefault);
    const previous = owners.find((o) => o.agentId !== id)?.agentId;
    if (previous !== undefined && ctx.restore['whatsapp-channel'] === undefined) ctx.restore['whatsapp-channel'] = previous;
    // Each binding is removed by its own account id: OpenClaw turns removing `default` from a `*` route into nothing.
    for (const o of owners) if (o.agentId !== id) await ctx.openclaw.unbind(o.agentId, 'whatsapp', o.accountId ?? ACCOUNT);
    if (!owners.some((o) => o.agentId === id)) await ctx.openclaw.bind(id, 'whatsapp', ACCOUNT);
  },
  async undo(ctx) {
    const { id } = ctx.answers.persona;
    const bindings = await ctx.openclaw.allBindings();
    if (bindings.some((b) => b.agentId === id && b.channel === 'whatsapp')) await ctx.openclaw.unbind(id, 'whatsapp', ACCOUNT);
    const previous = ctx.restore['whatsapp-channel'];
    const agents = await ctx.openclaw.listAgents();
    if (previous && agents.some((a) => a.id === previous) && !bindings.some((b) => b.agentId === previous && b.channel === 'whatsapp')) {
      await ctx.openclaw.bind(previous, 'whatsapp', ACCOUNT);
    }
    ctx.restore['whatsapp-channel'] = '';
  },
};
