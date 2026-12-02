import { realpathSync } from 'node:fs';
import { rename, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { OrchestratorContext, OrchestratorStep } from '../step.js';

const workspaceDir = (ctx: OrchestratorContext): string => join(ctx.answers.mindHome, 'agents', ctx.orchestrator.id);

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

export const openclawAgent: OrchestratorStep = {
  id: 'openclaw-agent',
  title: 'OpenClaw agent',
  async check(ctx) {
    const { id, name } = ctx.orchestrator;
    const agent = (await ctx.openclaw.listAgents()).find((a) => a.id === id);
    if (!agent) return { kind: 'needed', reason: `agent "${id}" is not registered` };
    if (canonical(agent.workspace) !== canonical(workspaceDir(ctx))) {
      return {
        kind: 'blocked',
        reason: `OpenClaw already has an agent "${id}" with workspace ${agent.workspace}, which MIND did not create`,
        fix: 'Choose a different orchestrator name so the new agent does not collide with it.',
      };
    }
    return agent.name === name ? { kind: 'satisfied' } : { kind: 'needed', reason: `agent "${id}" is not named "${name}"` };
  },
  async apply(ctx) {
    const { id, name } = ctx.orchestrator;
    if (!(await ctx.openclaw.listAgents()).some((a) => a.id === id)) {
      await ctx.openclaw.addAgent(id, workspaceDir(ctx));
    }
    await ctx.openclaw.setAgentName(id, name);
  },
  /** `openclaw agents delete` moves the workspace to the Trash. The workspace is the user's, so set it aside while OpenClaw prunes. */
  async undo(ctx) {
    const { id } = ctx.orchestrator;
    const agent = (await ctx.openclaw.listAgents()).find((a) => a.id === id);
    if (!agent) return;
    const keep = `${agent.workspace}.mind-keep`;
    const hasWorkspace = await exists(agent.workspace);
    if (hasWorkspace) await rename(agent.workspace, keep);
    try {
      await ctx.openclaw.deleteAgent(id);
    } finally {
      if (hasWorkspace) await rename(keep, agent.workspace);
    }
  },
};
