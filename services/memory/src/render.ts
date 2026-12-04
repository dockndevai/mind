import type { LedgerEntry, Lesson } from '@openclaw-mind/contracts';
import type { RouteAdvice, RouteKind, RouteLane } from './routing.js';

const tag = (e: LedgerEntry): string => (e.outcome === 'completed' ? '[pass]' : '[FAIL]');
const list = (xs: readonly string[]): string => (xs.length === 0 ? 'none' : xs.join(','));

/** One line per entry, for an agent's start-of-job context. '' when there is nothing to say. */
export const renderPriorExperience = (entries: readonly LedgerEntry[]): string =>
  entries.map((e) => `${tag(e)} job=${e.job} role=${e.role} skills=${list(e.skills)} output=${e.outputLines} lines plan_rounds=${e.planRounds}`).join('\n');

/** One line per hire, for the planner. '' when there is nothing to say. */
export const renderHiringHistory = (entries: readonly LedgerEntry[]): string =>
  entries.map((e) => `${tag(e)} job=${e.job} role=${e.role} model=${e.model} skills=${list(e.skills)} scope=${e.scope}`).join('\n');

/** One bullet per lesson, in the order given. '' when there are none. */
export const renderLessons = (lessons: readonly Lesson[]): string => lessons.map((l) => `- ${l.text}`).join('\n');

const percent = (share: number): string => `${Math.round(share * 100)}%`;
const dollars = (usd: number): string => `$${usd.toFixed(usd < 0.1 ? 3 : 2)}`;

/** One line for a lane and model: `helper on haiku: 4 of 5 worked (80%), 1 corrected, about $0.004 a task`. */
export const renderRouteLane = (l: RouteLane): string =>
  `${l.lane} on ${l.model}: ${l.worked} of ${l.count} worked (${percent(l.workedShare)}), ${l.corrected} corrected${l.avgCostUsd === undefined ? '' : `, about ${dollars(l.avgCostUsd)} a task`}`;

/** The recommendation sentence, then one line per lane with its newest note. */
export function renderRouteAdvice(a: RouteAdvice): string {
  const head = a.best === undefined ? 'No record yet, the default rule applies.' : `Use ${a.best.lane} on ${a.best.model}.`;
  if (a.lanes.length === 0) return head;
  const rows = a.lanes.map((l) => `- ${renderRouteLane(l)}${l.newestNote === undefined ? '' : `. Note: ${l.newestNote}`}`);
  return [`${head} Over the newest ${a.considered} "${a.kind}" records:`, ...rows].join('\n');
}

/** One line per kind, for an orchestrator picking a slug. '' when there are none. */
export const renderRouteKinds = (kinds: readonly RouteKind[]): string => kinds.map((k) => `${k.kind}  ${k.count} record${k.count === 1 ? '' : 's'}, newest ${k.newest.slice(0, 10)}`).join('\n');
