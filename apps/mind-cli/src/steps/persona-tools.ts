import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { MindExtension } from '../extensions.js';
import type { Step, StepContext } from '../step.js';

const RECORD = 'persona-tools';
const manifestSchema = z.object({ contracts: z.object({ tools: z.array(z.string()).default([]) }).default({ tools: [] }) }).passthrough();

/** Every tool the MIND extensions declare in their manifests. */
export async function declaredTools(extensions: readonly MindExtension[]): Promise<string[]> {
  const names: string[] = [];
  for (const ext of extensions) {
    const manifest = manifestSchema.parse(JSON.parse(await readFile(join(ext.path, 'openclaw.plugin.json'), 'utf8')));
    names.push(...manifest.contracts.tools);
  }
  return [...new Set(names)].sort();
}

/** The list MIND adds to: `allow` when the agent already has one (OpenClaw rejects setting both), else `alsoAllow`. */
async function target(ctx: StepContext) {
  const { allow, alsoAllow } = await ctx.openclaw.toolAllow(ctx.answers.persona.id);
  return allow !== undefined ? { key: 'allow' as const, list: allow } : { key: 'alsoAllow' as const, list: alsoAllow ?? [] };
}

const added = (ctx: StepContext): string[] => (ctx.restore[RECORD] ? (JSON.parse(ctx.restore[RECORD]) as string[]) : []);

/**
 * A tool profile such as `coding` leaves plugin tools out, so the persona would not see the MIND tools.
 * This grants the persona, and only the persona, exactly the tools the MIND extensions declare.
 */
export const personaTools: Step = {
  id: 'persona-tools',
  needs: ['mind-extensions'],
  title: 'MIND tools allowed for the persona',
  async check(ctx) {
    const { list } = await target(ctx);
    const missing = (await declaredTools(ctx.extensions)).filter((t) => !list.includes(t));
    return missing.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: `the persona is not allowed ${missing.join(', ')}` };
  },
  async apply(ctx) {
    const { key, list } = await target(ctx);
    const missing = (await declaredTools(ctx.extensions)).filter((t) => !list.includes(t));
    ctx.restore[RECORD] = JSON.stringify([...new Set([...added(ctx), ...missing])].sort());
    await ctx.openclaw.setConfig([{ path: `agents.entries.${ctx.answers.persona.id}.tools.${key}`, value: [...list, ...missing] }]);
  },
  async undo(ctx) {
    const mine = new Set(added(ctx));
    const agent = (await ctx.openclaw.listAgents()).some((a) => a.id === ctx.answers.persona.id);
    if (agent && mine.size > 0) {
      const { key, list } = await target(ctx);
      const keep = list.filter((t) => !mine.has(t));
      const path = `agents.entries.${ctx.answers.persona.id}.tools.${key}`;
      if (keep.length > 0) await ctx.openclaw.setConfig([{ path, value: keep }]);
      else if (list.length > 0) await ctx.openclaw.unsetConfig(path);
    }
    ctx.restore[RECORD] = '';
  },
};
