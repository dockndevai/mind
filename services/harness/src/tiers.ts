import { DEFAULT_TIERS, type AgentRecord, type Tier, type TierModels } from '@openclaw-mind/contracts';

export interface ChosenModel {
  model: string;
  /** Set when the model is not simply the tier's, so the choice can be read later. */
  note?: string;
}

/** The roles whose model must differ from the builder's (ADR-0015). */
const INDEPENDENT_OF_BUILDER = new Set(['reviewer']);

/** Another configured model, then MIND's own defaults, never `avoid`. */
function otherModel(tiers: TierModels, avoid: string): string | undefined {
  return [tiers.high, tiers.mid, tiers.low, DEFAULT_TIERS.high, DEFAULT_TIERS.mid].find((m) => m !== avoid);
}

/**
 * The model a role runs on. A seat's own model wins over its tier. The reviewer never shares the builder's model:
 * when the two would match, it takes another configured model and the note says why.
 */
export function chooseModel(opts: { role: string; tier: Tier; tiers: TierModels; override?: string; agents: readonly AgentRecord[] }): ChosenModel {
  const model = opts.override ?? opts.tiers[opts.tier];
  if (!INDEPENDENT_OF_BUILDER.has(opts.role)) return { model };
  const builder = opts.agents.find((a) => a.role === 'builder');
  if (builder === undefined || builder.model !== model) return { model };
  const other = otherModel(opts.tiers, builder.model);
  if (other === undefined) return { model, note: `the builder and the ${opts.role} share ${model} and no other model is known` };
  return { model: other, note: `tier ${opts.tier} maps to ${model}, which the builder ran on; the ${opts.role} uses ${other} instead (ADR-0015)` };
}
