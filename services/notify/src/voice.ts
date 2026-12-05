/**
 * ARCHITECTURE: Talking to the user. How MIND sounds: a sharp colleague texting, not a log line. Every message the
 * formatter writes is built from these helpers, so the style is decided here and nowhere else.
 */

/** The one emoji a message may lead with, by what it is. A message that only informs has none. */
export const MARKERS = { done: '✅', ask: '⏸', problem: '⚠️', resumed: '▶️', stopped: '🛑' } as const;
export type Marker = keyof typeof MARKERS;

/** The first line carries the point and fits a phone's preview. */
export const FIRST_LINE_MAX = 90;
/** A job's title as the user sees it. */
export const TITLE_MAX = 50;
/** Text an agent or a tool wrote, quoted in a message. */
export const QUOTE_MAX = 300;
/** A list longer than this is cut and ends with "and N more". */
export const MAX_LIST_ITEMS = 5;

export const mark = (m: Marker, text: string): string => `${MARKERS[m]} ${text}`;

const isControl = (ch: string): boolean => {
  const code = ch.charCodeAt(0);
  return code < 32 || code === 127;
};

/** Cuts at the last word boundary that fits, and ends with an ellipsis when it cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const space = head.lastIndexOf(' ');
  return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,;:.]+$/, '')}…`;
}

/** Text someone else wrote becomes one line, without control characters, no longer than `max`. It cannot fake a reply line. */
export const oneLine = (text: string, max = QUOTE_MAX): string => clip([...text].map((ch) => (isControl(ch) ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim(), max);

/** A plain word that starts a sentence: "the", "Builder". Not a name such as "OpenClaw", "MIND" or "I". */
const PLAIN_WORD = /^(?!I\b)[A-Za-z][a-z]*(?=[^A-Za-z]|$)/;

/** One line that ends like a sentence. `capital` starts a plain word with a capital letter; text that quotes a command passes false. */
export const sentence = (text: string, max = QUOTE_MAX, capital = true): string => {
  const t = oneLine(text, max);
  const s = capital && PLAIN_WORD.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  return /[.?!…]$/.test(s) ? s : `${s}.`;
};

/** Lower-cases the first letter, to continue a sentence: "the plan passed review" after a colon. Names keep theirs. */
export const lowerFirst = (text: string): string => (PLAIN_WORD.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text);

/** A job the way a person names it: its title in quotes, trimmed to about fifty characters at a word boundary. */
export const shortTitle = (title: string): string => `"${clip(oneLine(title, 500).replace(/[.\s]+$/, ''), TITLE_MAX)}"`;

/**
 * What the user types to refer to a job in a reply. The tools that take a reply (`mind_job_answer`, `mind job
 * answer`) accept only the full id, so that is the handle. It appears only in the reply hint, never in prose.
 */
export const jobHandle = (job: string): string => job;

/** A command the user types, quoted so it is plain where it starts and ends. */
export const reply = (words: string): string => `"${words}"`;

/** Dollars rounded for a person: "$0", "$0.78", "$6", "$12.40", "$130". */
export function money(usd: number): string {
  const cents = Math.round(usd * 100);
  if (cents === 0) return '$0';
  if (cents % 100 === 0 || usd >= 100) return `$${Math.round(usd)}`;
  return `$${(cents / 100).toFixed(2)}`;
}

/** Minutes as a person says them: "under a minute", "12 min", "1h 5m", "3h". */
export function duration(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
}

/** "1 job", "3 jobs". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "a", "a and b", "a, b and c". */
export function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) as string}`;
}

/** "a or b", "a, b or c". */
export function joinOr(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')}, or ${items.at(-1) as string}`;
}

const PHASE_NAMES: Record<string, string> = { need_human: 'paused', plan_review: 'plan review', test: 'testing', plan: 'planning', build: 'build', review: 'review', execute: 'the run', intake: 'intake', queued: 'the queue' };
/** A phase or role id as words: "plan review", "hire scout". */
export const words = (id: string): string => PHASE_NAMES[id] ?? id.replace(/[-_]+/g, ' ');

/** Lines for list-shaped data: at most five, then how many more there are. */
export function listLines(items: readonly string[], width = 120): string[] {
  const shown = items.slice(0, MAX_LIST_ITEMS).map((i) => `- ${oneLine(i, width)}`);
  return items.length > MAX_LIST_ITEMS ? [...shown, `and ${items.length - MAX_LIST_ITEMS} more`] : shown;
}
