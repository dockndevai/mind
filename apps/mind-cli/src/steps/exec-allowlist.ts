import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Step, StepContext } from '../step.js';

const allowlistSchema = z.object({ patterns: z.array(z.string().min(1)).min(1) });

async function starterPatterns(ctx: StepContext): Promise<string[]> {
  return allowlistSchema.parse(JSON.parse(await readFile(ctx.allowlistFile, 'utf8'))).patterns;
}

/**
 * Per-agent policy: allowlist, ask on a miss, deny when nobody answers (ADR-0007).
 * `exec-policy set` is host-wide only, so the mode is set with `config set agents.entries.<id>.tools.exec`.
 * The deny fallback is OpenClaw's default and is verified here, not set.
 */
export const execAllowlist: Step = {
  id: 'exec-allowlist',
  needs: ['openclaw-agent'],
  title: 'Command allowlist for the persona',
  async check(ctx) {
    const { id } = ctx.answers.persona;
    const policy = await ctx.openclaw.execPolicy(id);
    if (!policy) return { kind: 'blocked', reason: `OpenClaw does not know agent "${id}"`, fix: 'Run `mind setup`.' };
    const have = new Set(await ctx.openclaw.allowlist(id));
    const missing = (await starterPatterns(ctx)).filter((p) => !have.has(p));
    const problems: string[] = [];
    if (policy.security !== 'allowlist') problems.push(`security is "${policy.security}", not "allowlist"`);
    if (policy.ask !== 'on-miss') problems.push(`ask is "${policy.ask}", not "on-miss"`);
    if (policy.askFallback !== 'deny') problems.push(`fallback is "${policy.askFallback}", not "deny"`);
    if (missing.length > 0) problems.push(`${missing.length} starter commands are not allowed yet`);
    return problems.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: problems.join('; ') };
  },
  async apply(ctx) {
    const { id } = ctx.answers.persona;
    const have = new Set(await ctx.openclaw.allowlist(id));
    for (const p of await starterPatterns(ctx)) if (!have.has(p)) await ctx.openclaw.allowCommand(id, p);
    await ctx.openclaw.setAgentExec(id, { security: 'allowlist', ask: 'on-miss' });
  },
  async undo(ctx) {
    const { id } = ctx.answers.persona;
    const have = new Set(await ctx.openclaw.allowlist(id));
    for (const p of await starterPatterns(ctx)) if (have.has(p)) await ctx.openclaw.disallowCommand(id, p);
    await ctx.openclaw.clearAgentExec(id);
  },
};
