import type { OrchestratorStep } from '../step.js';

/**
 * Pins the orchestrator to a Claude model and runs it through the local Claude Code login, for this agent only.
 * OpenClaw's own `models auth login --method cli` would switch every agent on the machine, so it is not used.
 */
export const personaModel: OrchestratorStep = {
  id: 'persona-model',
  needs: ['openclaw-agent'],
  title: 'Orchestrator model through Claude Code',
  async check(ctx) {
    const { id: personaId, model } = ctx.orchestrator;
    const current = await ctx.openclaw.agentModel(personaId);
    if (!current) return { kind: 'blocked', reason: `OpenClaw does not know agent "${personaId}"`, fix: 'Run `mind setup`.' };
    if (current.model === model && current.runtime === 'claude-cli') return { kind: 'satisfied' };
    if (ctx.claudeCode.kind !== 'logged-in') {
      return {
        kind: 'blocked',
        reason: ctx.claudeCode.kind === 'not-installed' ? 'Claude Code is not installed' : 'Claude Code is not logged in',
        fix:
          ctx.claudeCode.kind === 'not-installed'
            ? 'Install Claude Code (curl -fsSL https://claude.ai/install.sh | bash), run `claude auth login`, then `mind setup` again.'
            : 'Run `claude auth login`, then `mind setup` again.',
      };
    }
    return { kind: 'needed', reason: `agent "${personaId}" does not run ${model} through Claude Code` };
  },
  async apply(ctx) {
    await ctx.openclaw.routeAgentThroughClaudeCode(ctx.orchestrator.id, ctx.orchestrator.model);
  },
  async undo(ctx) {
    if (await ctx.openclaw.agentModel(ctx.orchestrator.id)) {
      await ctx.openclaw.clearAgentModel(ctx.orchestrator.id, ctx.orchestrator.model);
    }
  },
};
