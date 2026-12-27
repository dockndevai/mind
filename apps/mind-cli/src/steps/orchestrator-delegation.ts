import type { Orchestrator } from '@openclaw-mind/contracts';
import { noticeAccount } from '../notify/resolve.js';
import type { OrchestratorContext, OrchestratorStep } from '../step.js';
import { applySettings, type Setting, undoSettings, unmet } from './settings.js';

/** The cheaper model the orchestrator's background helpers run on by default: gathering, reading, summarising. */
export const HELPER_MODEL = 'anthropic/claude-haiku-5-5';
/** The stronger model the orchestrator consults for a plan or a decision that matters. */
export const ADVISOR_MODEL = 'anthropic/claude-opus-5-5';
/**
 * The most characters OpenClaw injects from each of the orchestrator's workspace files. Its default, 20000, cut the end
 * off AGENTS.md (the boundaries, schedules and evaluation rules) without any error. A test keeps the template well under this.
 */
export const BOOTSTRAP_MAX_CHARS = 32000;

/** Helpers one conversation may have at work. OpenClaw starts 5 and refuses the next, so a message with many tasks stalled. */
export const MAX_HELPERS = 10;

/**
 * How much of its conversation the orchestrator carries before Claude Code compacts it. The model's own window is a million
 * tokens, so a chat that never resets grew to 670,000 with every project mixed in, read again on each reply. What matters
 * about each project is in its work notes, so little is lost.
 */
export const CHAT_CONTEXT_TOKENS = 200_000;

const RECORD = 'orchestrator-delegation';
const claudeCode = { agentRuntime: { id: 'claude-cli' } };

/**
 * How the orchestrator hands work to OpenClaw sub-agents and how its context ends.
 * - The helper and advisor models run through the same Claude Code login as the orchestrator's own model, and the
 *   orchestrator may pick them per spawn. Without its own `modelPolicy` an agent inherits the default one, which may
 *   name only some other model.
 * - Helpers default to the helper model, and `MAX_HELPERS` of them run at once per conversation. OpenClaw takes sub-agent
 *   limits only for every agent at once, so that one is set for all; depth, run timeout and archiving keep its defaults,
 *   and the orchestrator passes a run timeout on each spawn.
 * - The orchestrator's workspace files reach its prompt whole, up to `BOOTSTRAP_MAX_CHARS` each.
 * - Memory search covers the orchestrator's notes and its own chat transcripts (current and past), returns up to
 *   `MEMORY_RESULTS` hits, and may recall its other private conversations.
 * - The conversation on the orchestrator's chat channel never resets: it is one session that OpenClaw compacts as it
 *   grows, writing durable notes to memory before each compaction. OpenClaw sets resets for all agents or per
 *   channel, not per agent, so this is per channel.
 * - Its model is held to `CHAT_CONTEXT_TOKENS`, which OpenClaw hands to Claude Code as its compaction window. OpenClaw
 *   takes this per model, not per agent.
 * - The user's own chat address on that channel (`owner`, the first entry of its allowFrom) is a command owner, so a
 *   message from the user carries owner authority. Without one, OpenClaw refuses owner-gated actions such as reading
 *   the channel's conversations, because it cannot tell the user from anyone else allowed to write.
 */
/** Memory hits per search. OpenClaw's default of 6 let large reference notes crowd out the one daily note that mattered. */
const MEMORY_RESULTS = 12;

export function delegationSettings(o: Orchestrator, owner?: string): Setting[] {
  const entry = `agents.entries.${o.id}`;
  return [
    { path: `${entry}.models`, value: { [o.model]: claudeCode, [HELPER_MODEL]: claudeCode, [ADVISOR_MODEL]: claudeCode } },
    { path: `${entry}.modelPolicy`, value: { allow: [o.model, HELPER_MODEL, ADVISOR_MODEL] } },
    { path: `${entry}.subagents`, value: { model: HELPER_MODEL } },
    { path: 'agents.defaults.subagents', value: { maxChildrenPerAgent: MAX_HELPERS, maxConcurrent: MAX_HELPERS } },
    {
      path: `${entry}.memory`,
      value: { search: { rememberAcrossConversations: true, sources: ['memory', 'sessions'], experimental: { sessionMemory: true }, query: { maxResults: MEMORY_RESULTS } } },
    },
    { path: `${entry}.bootstrapMaxChars`, value: BOOTSTRAP_MAX_CHARS },
    ...contextCap(o.model),
    ...(o.channel === 'none' ? [] : [{ path: 'session.resetByChannel', value: { [o.channel]: { mode: 'none' } } }]),
    ...(o.channel === 'none' || owner === undefined ? [] : [{ path: 'commands.ownerAllowFrom', value: [`${o.channel}:${owner}`] }]),
  ];
}

/** The cap for an Anthropic model. OpenClaw needs a name beside the id. */
function contextCap(model: string): Setting[] {
  const id = /^anthropic\/(.+)$/.exec(model)?.[1];
  return id === undefined ? [] : [{ path: 'models.providers.anthropic.models', value: [{ id, name: id, contextTokens: CHAT_CONTEXT_TOKENS }] }];
}

async function settingsFor(ctx: OrchestratorContext): Promise<Setting[]> {
  const o = ctx.orchestrator;
  const owner = o.channel === 'none' ? undefined : await ctx.openclaw.chatOwner(o.channel, noticeAccount(o) ?? 'default');
  return delegationSettings(o, owner);
}

export const orchestratorDelegation: OrchestratorStep = {
  id: 'orchestrator-delegation',
  needs: ['persona-model'],
  title: 'Orchestrator helpers, advisor and context lifecycle',
  async check(ctx) {
    const missing = await unmet(ctx.openclaw, await settingsFor(ctx));
    return missing.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: `not yet set: ${missing.map((s) => s.path).join(', ')}` };
  },
  async apply(ctx) {
    await applySettings(ctx.openclaw, await settingsFor(ctx), ctx.restore, RECORD);
  },
  async undo(ctx) {
    await undoSettings(ctx.openclaw, ctx.restore, RECORD);
  },
};
