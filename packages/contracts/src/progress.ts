import type { JobType } from './jobs.js';

/** `harness.json`'s `notify.progress`. ARCHITECTURE: Talking to the user. */
export const PROGRESS_MODES = ['checkpoints', 'quiet'] as const;
export type ProgressMode = (typeof PROGRESS_MODES)[number];

/** What the history of finished jobs says a new one will take. ARCHITECTURE: Estimates. */
export interface JobEstimate {
  type: JobType;
  /**
   * Which history the figures come from: `similar` (the knowledge graph's closest finished jobs), `project` (the project's or
   * repository's own), `type` (every job of the type), or `defaults` when there is none, which the sentence says.
   */
  basis: 'similar' | 'project' | 'type' | 'defaults';
  /** Finished jobs the figures come from. 0 for defaults. */
  basedOn: number;
  /** Time agents worked, not time parked for the user or queued. */
  minutes: { median: number; p80: number };
  costUsd: { median: number };
  /** Input and output tokens together. */
  tokens: { median: number };
}

/** What a job of each type is assumed to take until MIND has seen one finish. Rough on purpose, and always labelled. */
export const ESTIMATE_DEFAULTS: Record<JobType, Pick<JobEstimate, 'minutes' | 'costUsd' | 'tokens'>> = {
  feature: { minutes: { median: 45, p80: 90 }, costUsd: { median: 5 }, tokens: { median: 2_500_000 } },
  review: { minutes: { median: 15, p80: 30 }, costUsd: { median: 1.5 }, tokens: { median: 600_000 } },
  cleanup: { minutes: { median: 20, p80: 40 }, costUsd: { median: 2 }, tokens: { median: 1_000_000 } },
};

const kilo = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const money = (n: number): string => `$${n.toFixed(2)}`;

/** Minutes as a person says them: "38 min", "1h 05m". */
export const duration = (minutes: number): string => (minutes < 60 ? `${Math.max(0, Math.round(minutes))} min` : `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, '0')}m`);

/** How big a job is, in a word, from the working time it should take. */
export const effortOf = (minutes: number): 'small' | 'medium' | 'large' => (minutes <= 15 ? 'small' : minutes <= 60 ? 'medium' : 'large');

/** An estimate as sentences, for the user: the effort, then the time and cost and what they rest on. */
export function estimateSentence(e: JobEstimate): string {
  const spend = `${money(e.costUsd.median)} and ${kilo(e.tokens.median)} tokens`;
  const effort = `Effort: ${effortOf(e.minutes.median)}.`;
  if (e.basis === 'defaults') return `${effort} No history yet, so this is a rough default for a ${e.type} job: about ${duration(e.minutes.median)} (up to ${duration(e.minutes.p80)}), ${spend}.`;
  const from = `${e.basedOn} finished ${e.type} job${e.basedOn === 1 ? '' : 's'}${e.basis === 'project' ? ' in this project' : e.basis === 'similar' ? ' like this one' : ''}`;
  return `${effort} Based on ${from}: about ${duration(e.minutes.median)} (80% finished within ${duration(e.minutes.p80)}), ${spend} at the median.`;
}
