import { MAX_SEATS, seatSpecSchema, temporaryHireSchema, type LedgerEntry, type Resident, type SeatSpec, type TemporaryHire } from '@openclaw-mind/contracts';
import { newestFirst } from '@openclaw-mind/memory';
import { parse } from './store.js';

/** Every problem found in a plan's `Agents needed` section, so the planner can fix them in one round. */
export class AgentsNeededError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Agents needed: ${problems.join('; ')}`);
    this.name = 'AgentsNeededError';
  }
}

const SECTION = /^##\s+agents needed\s*$/i;
const SEAT_LINE = /^-\s+([^:\s]+):\s*(.*)$/;
const KEYS = ['skills', 'tools', 'tier', 'model', 'scope', 'feeds'] as const;
const csv = (v: string): string[] => v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Lines of one `##` section, with their 1-based line numbers. Fenced code is skipped, so a plan can quote an example. */
function sectionLines(markdown: string, heading: RegExp): { n: number; text: string }[] | undefined {
  const out: { n: number; text: string }[] = [];
  let inFence = false;
  let inSection = false;
  let found = false;
  markdown.split('\n').forEach((raw, i) => {
    const text = raw.trim();
    if (text.startsWith('```')) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    if (/^#{1,2}\s/.test(text)) {
      inSection = heading.test(text);
      found ||= inSection;
      return;
    }
    if (inSection && text !== '') out.push({ n: i + 1, text });
  });
  return found ? out : undefined;
}

/**
 * Reads `- <id>: skills=a,b [tools=x] [tier=low|mid|high] [model=m] [scope=phase|job] [feeds=builder]`, one seat per line.
 * `- none` means no helpers. Throws `AgentsNeededError` listing every problem, including more than four seats.
 */
export function parseAgentsNeeded(planMarkdown: string): SeatSpec[] {
  const lines = sectionLines(planMarkdown, SECTION);
  if (lines === undefined) throw new AgentsNeededError(['the plan has no "## Agents needed" section']);
  const problems: string[] = [];
  const seats: SeatSpec[] = [];
  for (const { n, text } of lines) {
    if (!text.startsWith('-')) continue;
    if (/^-\s+none\s*$/i.test(text)) continue;
    const m = SEAT_LINE.exec(text);
    if (m === null) {
      problems.push(`line ${n}: expected "- <id>: skills=<csv> ..." but got "${text}"`);
      continue;
    }
    const [, id = '', rest = ''] = m;
    const raw: Record<string, unknown> = { id };
    let ok = true;
    for (const token of rest.split(/\s+/).filter(Boolean)) {
      const eq = token.indexOf('=');
      const key = token.slice(0, eq);
      if (eq <= 0 || !(KEYS as readonly string[]).includes(key)) {
        problems.push(`line ${n} (${id}): "${token}" is not one of ${KEYS.map((k) => `${k}=`).join(' ')}`);
        ok = false;
        continue;
      }
      const value = token.slice(eq + 1);
      raw[key] = key === 'skills' || key === 'tools' ? csv(value) : value;
    }
    if (!ok) continue;
    const r = seatSpecSchema.safeParse(raw);
    if (r.success) seats.push(r.data);
    else problems.push(...r.error.issues.map((i) => `line ${n} (${id}): ${i.path.join('.') || 'seat'} ${i.message}`));
  }
  const dupes = seats.filter((s, i) => seats.findIndex((x) => x.id === s.id) !== i).map((s) => s.id);
  if (dupes.length > 0) problems.push(`seat ids must be unique: ${[...new Set(dupes)].join(', ')}`);
  if (seats.length > MAX_SEATS) problems.push(`the plan asks for ${seats.length} helpers and the limit is ${MAX_SEATS}`);
  if (problems.length > 0) throw new AgentsNeededError(problems);
  return seats;
}

/** What one agent of a job should know, in the plan's words: a library skill's name, or a technology such as `jetpack compose`. */
export interface SkillNeed {
  agent: string;
  need: string;
}

const SKILLS_SECTION = /^##\s+skills\s*$/i;
/** A need can become a search on a public website, so it is a few plain words and nothing else. */
const NEED = /^[a-z0-9][a-z0-9 .+#_-]{1,49}$/;
const MAX_NEEDS = 12;

/**
 * Reads a plan's optional `## Skills` section: `- <agent>: <need>, <need>`, one agent per line. Skills are a help and
 * never a condition, so a line that cannot be read is reported in `problems` and the rest still counts.
 */
export function parseSkillsNeeded(planMarkdown: string): { needs: SkillNeed[]; problems: string[] } {
  const needs: SkillNeed[] = [];
  const problems: string[] = [];
  for (const { n, text } of sectionLines(planMarkdown, SKILLS_SECTION) ?? []) {
    if (!text.startsWith('-') || /^-\s+none\b/i.test(text)) continue;
    const m = SEAT_LINE.exec(text.replaceAll('`', ''));
    if (m === null) {
      problems.push(`line ${n}: expected "- <agent>: <skill>, <skill>"`);
      continue;
    }
    for (const need of csv(m[2] ?? '')) {
      if (!NEED.test(need) || need.split(' ').length > 5) problems.push(`line ${n}: "${need.slice(0, 60)}" is not a skill's name or a few plain words`);
      else if (!needs.some((x) => x.agent === m[1] && x.need === need)) needs.push({ agent: m[1] ?? '', need });
    }
  }
  return { needs: needs.slice(0, MAX_NEEDS), problems };
}

/** A seat's outcome: who fills it and why. The reason is shown to the user and the planner. */
export interface SeatDecision {
  seat: SeatSpec;
  agent: Resident | TemporaryHire;
  reason: string;
}

/** How a resident has done on jobs with the seat's skills. */
export interface SeatRecord {
  total: number;
  completed: number;
  /** Timestamp of the newest entry. */
  latest: string | undefined;
}

/** Only the newest entries count, so an old failure fades. */
const RECENT = 10;
/** A resident failing this share of at least this many recent jobs is not hired again, as in memory's failing roles. */
const FAILING = { rate: 0.6, min: 3 } as const;
/** A resident with no record ranks as a coin flip: below a proven resident, above a failing one. */
const UNPROVEN = 0.5;

/**
 * The ledger entries for this resident on seats like this one. Helpers are recorded under the filling agent's id as `role`
 * (the harness writes them that way), and a seat's skills must overlap the entry's.
 */
export function recordFor(resident: Resident, seat: SeatSpec, ledger: readonly LedgerEntry[]): SeatRecord {
  const wanted = new Set(seat.skills);
  const mine = newestFirst(ledger.filter((e) => e.role === resident.id && e.skills.some((s) => wanted.has(s)))).slice(0, RECENT);
  return { total: mine.length, completed: mine.filter((e) => e.outcome === 'completed').length, latest: mine[0]?.ts };
}

const score = (r: SeatRecord): number => (r.total === 0 ? UNPROVEN : r.completed / r.total);
const failing = (r: SeatRecord): boolean => r.total >= FAILING.min && 1 - r.completed / r.total >= FAILING.rate;
const covers = (resident: Resident, seat: SeatSpec): boolean => {
  const has = new Set([...resident.skills, ...resident.equipped]);
  return seat.skills.every((s) => has.has(s));
};

interface Candidate {
  resident: Resident;
  record: SeatRecord;
}

/** Best first: higher completed share, then the more recent record, then id so the result never depends on roster order. */
const byFit = (a: Candidate, b: Candidate): number =>
  score(b.record) - score(a.record) || (b.record.latest ?? '').localeCompare(a.record.latest ?? '') || a.resident.id.localeCompare(b.resident.id);

/** Text a hire starts with: the template from ARCHITECTURE (follow the lead, stay inside your skills, escalate forks). */
export const renderHireInstructions = (hire: TemporaryHire): string =>
  [
    `You are a temporary hire for job ${hire.jobId}, here for the ${hire.scope}.`,
    `Your skills: ${hire.skills.join(', ')}.`,
    "- Follow the lead's assignments.",
    '- Stay inside your skills.',
    '- Escalate design forks to the lead instead of choosing alone.',
  ].join('\n');

/**
 * Fills each seat with the best resident whose skills cover it, or a temporary hire when none fits.
 * A resident fills at most one seat. Seats with the fewest candidates choose first, so a seat with one
 * possible resident is not left without them. Decisions come back in seat order.
 */
export function fillSeats(job: string, seats: readonly SeatSpec[], roster: readonly Resident[], ledger: readonly LedgerEntry[]): SeatDecision[] {
  const options = seats.map((seat) => ({ seat, candidates: roster.filter((r) => covers(r, seat)).map((resident) => ({ resident, record: recordFor(resident, seat, ledger) })) }));
  const order = options
    .map((o, i) => ({ o, i, eligible: o.candidates.filter((c) => !failing(c.record)).length }))
    .sort((a, b) => a.eligible - b.eligible || a.i - b.i);
  const used = new Set<string>();
  const decided = new Map<number, SeatDecision>();

  for (const { o, i } of order) {
    const skills = o.seat.skills.join(',');
    const hire = (why: string): SeatDecision => ({
      seat: o.seat,
      agent: parse(
        temporaryHireSchema,
        { id: `hire-${o.seat.id}`, jobId: job, skills: o.seat.skills, tier: o.seat.tier, ...(o.seat.model === undefined ? {} : { model: o.seat.model }), scope: o.seat.scope, kind: 'hire' },
        `hire for seat ${o.seat.id}`,
      ),
      reason: `temporary hire: ${why}`,
    });
    const free = o.candidates.filter((c) => !used.has(c.resident.id)).sort(byFit);
    const best = free.find((c) => !failing(c.record));
    if (best === undefined) {
      const why =
        o.candidates.length === 0
          ? `no resident covers ${skills}`
          : free.length === 0
            ? `every resident who covers ${skills} fills another seat`
            : `${free.map((c) => `${c.resident.id} failed ${c.record.total - c.record.completed} of ${c.record.total} recent jobs on ${skills}`).join('; ')}`;
      decided.set(i, hire(why));
      continue;
    }
    used.add(best.resident.id);
    const { record } = best;
    const history = record.total === 0 ? 'no record on these skills yet' : `${record.completed}/${record.total} recent jobs completed on ${skills}, latest ${(record.latest ?? '').slice(0, 10)}`;
    decided.set(i, { seat: o.seat, agent: best.resident, reason: `resident ${best.resident.id} covers ${skills}; ${history}` });
  }
  return seats.map((_, i) => decided.get(i) as SeatDecision);
}

/** One line per seat, for the user and the planner. */
export const renderSeatDecisions = (decisions: readonly SeatDecision[]): string =>
  decisions.map((d) => `${d.seat.id}: ${d.agent.id} (${d.reason})`).join('\n');
