import type { OrchestratorStep } from '../step.js';

const DEFAULT_ACCOUNT = 'default';

/** A channel the user links in OpenClaw itself (a QR code, an app registration), which MIND then routes to an orchestrator. */
type LinkedChannel = 'whatsapp' | 'msteams';

interface ChannelSpec {
  channel: LinkedChannel;
  label: string;
  /** Steps that must be done first: the orchestrator's agent, and for Teams the plugin. */
  needs: NonNullable<OrchestratorStep['needs']>;
  /** What links the account in OpenClaw, given the `openclaw` command (with its profile) and the account id. */
  linkHow: (openclaw: string, account: string) => string;
}

/** The account an orchestrator answers on for a linked channel: the default one unless it names another. */
export const linkedAccount = (o: { account?: string | undefined }): string => o.account ?? DEFAULT_ACCOUNT;

/** A binding routes the account when it names it. For the default account that includes no account at all and `*`. */
const routes =
  (channel: LinkedChannel, account: string) =>
  (b: { channel: string; accountId: string | undefined }): boolean =>
    b.channel === channel && (b.accountId === account || (account === DEFAULT_ACCOUNT && (b.accountId === undefined || b.accountId === '*')));

/**
 * Routes a linked account to the orchestrator. An account routes to one agent, so if another agent had it, that agent
 * is recorded and gets it back on uninstall. An account another orchestrator answers on is never taken: a second
 * orchestrator on the same channel needs its own account (`account` in its answers). Linking the account itself, and
 * any credentials it needs, stays with OpenClaw.
 */
const linkedChannel = ({ channel, label, needs, linkHow }: ChannelSpec): OrchestratorStep => {
  const id = `${channel}-channel` as const;
  return {
    id,
    needs,
    title: `${label} routed to the orchestrator`,
    async check(ctx) {
      const agent = ctx.orchestrator.id;
      const account = linkedAccount(ctx.orchestrator);
      const owners = (await ctx.openclaw.allBindings()).filter(routes(channel, account));
      if (owners.length > 0 && owners.every((o) => o.agentId === agent)) return { kind: 'satisfied' };
      const peers = new Set<string>(ctx.answers.orchestrators.filter((o) => o.id !== agent).map((o) => o.id));
      const taken = owners.find((o) => peers.has(o.agentId));
      if (taken) {
        return {
          kind: 'blocked',
          reason: `The ${label} account "${account}" already answers as the orchestrator "${taken.agentId}", and one account routes to one agent`,
          fix: `Add a second ${label} account in OpenClaw and set "account" to its id in this orchestrator's answers, or give it another channel.`,
        };
      }
      if (!(await ctx.openclaw.chatAccounts(channel)).includes(account)) {
        const openclaw = ctx.answers.profile ? `openclaw --profile ${ctx.answers.profile}` : 'openclaw';
        return {
          kind: 'blocked',
          reason: account === DEFAULT_ACCOUNT ? `${label} is not linked in OpenClaw` : `The ${label} account "${account}" is not linked in OpenClaw`,
          fix: `${linkHow(openclaw, account)}, then \`mind setup\` again.`,
        };
      }
      const others = owners.filter((o) => o.agentId !== agent).map((o) => o.agentId);
      return { kind: 'needed', reason: others.length > 0 ? `${label} is routed to ${others.join(', ')}` : `${label} is not routed to any agent` };
    },
    async apply(ctx) {
      const agent = ctx.orchestrator.id;
      const account = linkedAccount(ctx.orchestrator);
      const owners = (await ctx.openclaw.allBindings()).filter(routes(channel, account));
      const previous = owners.find((o) => o.agentId !== agent)?.agentId;
      if (previous !== undefined && ctx.restore[id] === undefined) ctx.restore[id] = previous;
      // Each binding is removed by its own account id: OpenClaw turns removing `default` from a `*` route into nothing.
      for (const o of owners) if (o.agentId !== agent) await ctx.openclaw.unbind(o.agentId, channel, o.accountId ?? account);
      if (!owners.some((o) => o.agentId === agent)) await ctx.openclaw.bind(agent, channel, account);
    },
    async undo(ctx) {
      const agent = ctx.orchestrator.id;
      const account = linkedAccount(ctx.orchestrator);
      const bindings = await ctx.openclaw.allBindings();
      if (bindings.some((b) => b.agentId === agent && routes(channel, account)(b))) await ctx.openclaw.unbind(agent, channel, account);
      const previous = ctx.restore[id];
      const agents = await ctx.openclaw.listAgents();
      if (previous && agents.some((a) => a.id === previous) && !bindings.some((b) => b.agentId === previous && routes(channel, account)(b))) {
        await ctx.openclaw.bind(previous, channel, account);
      }
      ctx.restore[id] = '';
    },
  };
};

export const whatsappChannel = linkedChannel({
  channel: 'whatsapp',
  label: 'WhatsApp',
  needs: ['openclaw-agent'],
  linkHow: (openclaw, account) =>
    `Run \`${openclaw} channels login --channel whatsapp${account === DEFAULT_ACCOUNT ? '' : ` --account ${account}`}\` and scan the QR code`,
});

/** The plugin comes from `msteams-plugin`. The Teams app (its Entra app id, secret and tenant) is the user's to register; OpenClaw keeps the secret, MIND never sees it. */
export const msteamsChannel = linkedChannel({
  channel: 'msteams',
  label: 'Microsoft Teams',
  needs: ['openclaw-agent', 'msteams-plugin'],
  linkHow: (openclaw, account) =>
    `Add your Teams app's tenant id, app id and secret under channels.msteams${account === DEFAULT_ACCOUNT ? '' : `.accounts.${account}`} with \`${openclaw} config set\` (see ONBOARDING.md, "Microsoft Teams")`,
});
