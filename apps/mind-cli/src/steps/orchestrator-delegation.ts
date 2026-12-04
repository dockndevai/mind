import type { Orchestrator } from '@openclaw-mind/contracts';
import type { OrchestratorStep } from '../step.js';
import { applySettings, type Setting, undoSettings, unmet } from './settings.js';

/** The cheaper model the orchestrator's background helpers run on by default: gathering, reading, summarising. */
export const HELPER_MODEL = 'anthropic/claude-haiku-5-5';
/** The stronger model the orchestrator consults for a plan or a decision that matters. */
export const ADVISOR_MODEL = 'anthropic/claude-opus-5-5';

const RECORD = 'orchestrator-delegation';
const claudeCode = { agentRuntime: { id: 'claude-cli' } };

/**
 * How the orchestrator hands work to OpenClaw sub-agents and how its context ends.
 * - The helper and advisor models run through the same Claude Code login as the orchestrator's own model, and the
 *   orchestrator may pick them per spawn. Without its own `modelPolicy` an agent inherits the default one, which may
 *   name only some other model.
 * - Helpers default to the helper model. OpenClaw takes sub-agent limits (depth, children, run timeout, archiving) only
 *   for every agent at once, so they keep its defaults, and the orchestrator passes a run timeout on each spawn.
 * - Active memory may recall the orchestrator's other private conversations.
 * - The conversation on the orchestrator's chat channel starts fresh at 4 am each day. OpenClaw sets resets for all
 *   agents or per channel, not per agent, so this is per channel.
 */
export function delegationSettings(o: Orchestrator): Setting[] {
  const entry = `agents.entries.${o.id}`;
  return [
    { path: `${entry}.models`, value: { [o.model]: claudeCode, [HELPER_MODEL]: claudeCode, [ADVISOR_MODEL]: claudeCode } },
    { path: `${entry}.modelPolicy`, value: { allow: [o.model, HELPER_MODEL, ADVISOR_MODEL] } },
    { path: `${entry}.subagents`, value: { model: HELPER_MODEL } },
    { path: `${entry}.memory`, value: { search: { rememberAcrossConversations: true } } },
    ...(o.channel === 'none' ? [] : [{ path: 'session.resetByChannel', value: { [o.channel]: { mode: 'daily', atHour: 4 } } }]),
  ];
}

export const orchestratorDelegation: OrchestratorStep = {
  id: 'orchestrator-delegation',
  needs: ['persona-model'],
  title: 'Orchestrator helpers, advisor and context lifecycle',
  async check(ctx) {
    const missing = await unmet(ctx.openclaw, delegationSettings(ctx.orchestrator));
    return missing.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: `not yet set: ${missing.map((s) => s.path).join(', ')}` };
  },
  async apply(ctx) {
    await applySettings(ctx.openclaw, delegationSettings(ctx.orchestrator), ctx.restore, RECORD);
  },
  async undo(ctx) {
    await undoSettings(ctx.openclaw, ctx.restore, RECORD);
  },
};
