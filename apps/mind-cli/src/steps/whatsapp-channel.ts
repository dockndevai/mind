import type { OrchestratorStep } from '../step.js';

const DEFAULT_ACCOUNT = 'default';

/** The WhatsApp account an orchestrator answers on: the linked one unless it names another. */
export const whatsappAccount = (o: { account?: string | undefined }): string => o.account ?? DEFAULT_ACCOUNT;

/** A binding routes the account when it names it. For the linked account that includes no account at all and `*`. */
const routes =
  (account: string) =>
  (b: { channel: string; accountId: string | undefined }): boolean =>
    b.channel === 'whatsapp' && (b.accountId === account || (account === DEFAULT_ACCOUNT && (b.accountId === undefined || b.accountId === '*')));

/**
 * Routes a linked WhatsApp account to the orchestrator. A WhatsApp account routes to one agent, so if another agent
 * had it, that agent is recorded and gets it back on uninstall. An account another orchestrator answers on is never
 * taken: a second orchestrator on WhatsApp needs its own linked account (`account` in its answers). Linking WhatsApp
 * itself (the QR code) stays with OpenClaw.
 */
export const whatsappChannel: OrchestratorStep = {
  id: 'whatsapp-channel',
  needs: ['openclaw-agent'],
  title: 'WhatsApp routed to the orchestrator',
  async check(ctx) {
    const { id } = ctx.orchestrator;
    const account = whatsappAccount(ctx.orchestrator);
    const owners = (await ctx.openclaw.allBindings()).filter(routes(account));
    if (owners.length > 0 && owners.every((o) => o.agentId === id)) return { kind: 'satisfied' };
    const peers = new Set<string>(ctx.answers.orchestrators.filter((o) => o.id !== id).map((o) => o.id));
    const taken = owners.find((o) => peers.has(o.agentId));
    if (taken) {
      return {
        kind: 'blocked',
        reason: `The WhatsApp account "${account}" already answers as the orchestrator "${taken.agentId}", and one account routes to one agent`,
        fix: `Link a second WhatsApp account in OpenClaw and set "account" to its id in this orchestrator's answers, or give it Telegram instead.`,
      };
    }
    if (!(await ctx.openclaw.chatAccounts('whatsapp')).includes(account)) {
      return {
        kind: 'blocked',
        reason: account === DEFAULT_ACCOUNT ? 'WhatsApp is not linked in OpenClaw' : `The WhatsApp account "${account}" is not linked in OpenClaw`,
        fix: `Run \`${ctx.answers.profile ? `openclaw --profile ${ctx.answers.profile}` : 'openclaw'} channels login --channel whatsapp${account === DEFAULT_ACCOUNT ? '' : ` --account ${account}`}\`, scan the QR code, then \`mind setup\` again.`,
      };
    }
    const others = owners.filter((o) => o.agentId !== id).map((o) => o.agentId);
    return { kind: 'needed', reason: others.length > 0 ? `WhatsApp is routed to ${others.join(', ')}` : 'WhatsApp is not routed to any agent' };
  },
  async apply(ctx) {
    const { id } = ctx.orchestrator;
    const account = whatsappAccount(ctx.orchestrator);
    const owners = (await ctx.openclaw.allBindings()).filter(routes(account));
    const previous = owners.find((o) => o.agentId !== id)?.agentId;
    if (previous !== undefined && ctx.restore['whatsapp-channel'] === undefined) ctx.restore['whatsapp-channel'] = previous;
    // Each binding is removed by its own account id: OpenClaw turns removing `default` from a `*` route into nothing.
    for (const o of owners) if (o.agentId !== id) await ctx.openclaw.unbind(o.agentId, 'whatsapp', o.accountId ?? account);
    if (!owners.some((o) => o.agentId === id)) await ctx.openclaw.bind(id, 'whatsapp', account);
  },
  async undo(ctx) {
    const { id } = ctx.orchestrator;
    const account = whatsappAccount(ctx.orchestrator);
    const bindings = await ctx.openclaw.allBindings();
    if (bindings.some((b) => b.agentId === id && routes(account)(b))) await ctx.openclaw.unbind(id, 'whatsapp', account);
    const previous = ctx.restore['whatsapp-channel'];
    const agents = await ctx.openclaw.listAgents();
    if (previous && agents.some((a) => a.id === previous) && !bindings.some((b) => b.agentId === previous && routes(account)(b))) {
      await ctx.openclaw.bind(previous, 'whatsapp', account);
    }
    ctx.restore['whatsapp-channel'] = '';
  },
};
