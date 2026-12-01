import type { LedgerEntry, Lesson } from '@openclaw-mind/contracts';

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
