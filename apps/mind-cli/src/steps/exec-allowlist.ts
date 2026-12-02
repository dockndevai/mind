import { defaultPolicy, openclawAllowlist } from '@openclaw-mind/policy';
import type { OrchestratorStep } from '../step.js';

/**
 * An orchestrator's allowlist comes from the policy service, so policy is the one place a command is allowed:
 * the programs the policy allows an orchestrator to run, as the paths OpenClaw matches. A project's rules do not
 * apply here, because an orchestrator's exec policy is per agent and not per project.
 */
const policyPatterns = (): string[] => openclawAllowlist(defaultPolicy()).patterns;

/**
 * Per-agent policy: allowlist, ask on a miss, deny when nobody answers (ADR-0007).
 * `exec-policy set` is host-wide only, so the mode is set with `config set agents.entries.<id>.tools.exec`.
 * The deny fallback is OpenClaw's default and is verified here, not set.
 */
export const execAllowlist: OrchestratorStep = {
  id: 'exec-allowlist',
  needs: ['openclaw-agent'],
  title: 'Command allowlist for the orchestrator',
  async check(ctx) {
    const { id } = ctx.orchestrator;
    const policy = await ctx.openclaw.execPolicy(id);
    if (!policy) return { kind: 'blocked', reason: `OpenClaw does not know agent "${id}"`, fix: 'Run `mind setup`.' };
    const have = new Set(await ctx.openclaw.allowlist(id));
    const missing = policyPatterns().filter((p) => !have.has(p));
    const problems: string[] = [];
    if (policy.security !== 'allowlist') problems.push(`security is "${policy.security}", not "allowlist"`);
    if (policy.ask !== 'on-miss') problems.push(`ask is "${policy.ask}", not "on-miss"`);
    if (policy.askFallback !== 'deny') problems.push(`fallback is "${policy.askFallback}", not "deny"`);
    if (missing.length > 0) problems.push(`${missing.length} commands the policy allows are not on the allowlist yet`);
    return problems.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: problems.join('; ') };
  },
  async apply(ctx) {
    const { id } = ctx.orchestrator;
    const have = new Set(await ctx.openclaw.allowlist(id));
    for (const p of policyPatterns()) if (!have.has(p)) await ctx.openclaw.allowCommand(id, p);
    await ctx.openclaw.setAgentExec(id, { security: 'allowlist', ask: 'on-miss' });
  },
  async undo(ctx) {
    const { id } = ctx.orchestrator;
    const have = new Set(await ctx.openclaw.allowlist(id));
    for (const p of policyPatterns()) if (have.has(p)) await ctx.openclaw.disallowCommand(id, p);
    await ctx.openclaw.clearAgentExec(id);
  },
};
