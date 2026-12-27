import type { PlanEstimate } from '@openclaw-mind/contracts';
import { sectionBody } from './checks.js';

const RANGE = String.raw`(\d+(?:\.\d+)?)(?:\s*(?:-|–|—|to)\s*\$?(\d+(?:\.\d+)?))?`;
const COST = new RegExp(String.raw`^[-*]\s*\**cost:?\**:?\s*\$${RANGE}\s*$`, 'im');
const TIME = new RegExp(String.raw`^[-*]\s*\**time:?\**:?\s*${RANGE}\s*(min|minutes?|h|hours?)\s*$`, 'im');

const range = (m: RegExpExecArray, unit = 1): { low: number; high: number } | undefined => {
  const low = Number(m[1]) * unit;
  const high = m[2] === undefined ? low : Number(m[2]) * unit;
  return high > 0 && high >= low ? { low, high } : undefined;
};

/**
 * The plan's own cost and time, from its `## Estimate` section: `- Cost: $18-30` and `- Time: 4.5-7.5 h`. Undefined when
 * either line is missing or reads any other way, so a figure the user is asked to approve is never a guess at prose.
 */
export function parsePlanEstimate(plan: string): PlanEstimate | undefined {
  const body = sectionBody(plan, 'Estimate') ?? '';
  const cost = COST.exec(body);
  const time = TIME.exec(body);
  if (cost === null || time === null) return undefined;
  const costUsd = range(cost);
  const minutes = range(time, /^h/i.test(time[3] ?? '') ? 60 : 1);
  return costUsd === undefined || minutes === undefined ? undefined : { costUsd, minutes };
}
