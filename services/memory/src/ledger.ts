import { ledgerEntrySchema, MEMORY_FILES, type LedgerEntry } from '@openclaw-mind/contracts';
import { join } from 'node:path';
import { appendJsonl, readJsonl, type MalformedLine } from './files.js';

const failed = (e: LedgerEntry): boolean => e.outcome !== 'completed';

/** Newest first. Ties keep file order, so a later line counts as newer. */
export function newestFirst(entries: readonly LedgerEntry[]): LedgerEntry[] {
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.ts < b.e.ts ? 1 : a.e.ts > b.e.ts ? -1 : b.i - a.i))
    .map((x) => x.e);
}

/** Entries whose role matches or whose skills overlap the given ones. Matching is on `skills`, not `skillsUsed`. */
export function priorExperience(entries: readonly LedgerEntry[], role: string | undefined, skills: readonly string[], n = 5): LedgerEntry[] {
  const wanted = new Set(skills);
  return newestFirst(entries)
    .filter((e) => (role !== undefined && e.role === role) || e.skills.some((s) => wanted.has(s)))
    .slice(0, n);
}

/** What a reader of the ledger asks for: the entries matching a role or skills, or just the newest when neither is given. */
export function recentEntries(entries: readonly LedgerEntry[], filter: { role?: string | undefined; skills?: readonly string[] | undefined; limit?: number } = {}): LedgerEntry[] {
  const { role, skills = [], limit = 20 } = filter;
  return role !== undefined || skills.length > 0 ? priorExperience(entries, role, skills, limit) : newestFirst(entries).slice(0, limit);
}

/** The latest helper hires, for a planner deciding whom to hire next. */
export function hiringHistory(entries: readonly LedgerEntry[], n = 5): LedgerEntry[] {
  return newestFirst(entries.filter((e) => e.kind === 'helper')).slice(0, n);
}

export interface FailureOptions {
  /** Look at this many newest entries per role or skill. */
  window?: number;
  /** Flag at or above this failure rate. */
  threshold?: number;
  /** Ignore a role or skill with fewer entries than this in its window. */
  min?: number;
}

export interface Failing {
  name: string;
  total: number;
  failed: number;
  rate: number;
}

const DEFAULTS = { window: 20, threshold: 0.6, min: 3 } as const;

function failingBy(entries: readonly LedgerEntry[], keys: (e: LedgerEntry) => readonly string[], opts: FailureOptions): Failing[] {
  const { window, threshold, min } = { ...DEFAULTS, ...opts };
  const groups = new Map<string, LedgerEntry[]>();
  for (const e of newestFirst(entries)) {
    for (const k of new Set(keys(e))) {
      const g = groups.get(k) ?? [];
      if (g.length < window) g.push(e);
      groups.set(k, g);
    }
  }
  const out: Failing[] = [];
  for (const [name, g] of groups) {
    const bad = g.filter(failed).length;
    const rate = bad / g.length;
    if (g.length >= min && rate >= threshold) out.push({ name, total: g.length, failed: bad, rate });
  }
  return out.sort((a, b) => b.rate - a.rate || b.total - a.total || a.name.localeCompare(b.name));
}

/** Roles that keep ending in anything but `completed`. A `plan_rejected` or `escalated` outcome counts as a failure. */
export const failingRoles = (entries: readonly LedgerEntry[], opts: FailureOptions = {}): Failing[] => failingBy(entries, (e) => [e.role], opts);

/** Library skills that keep appearing in failed jobs, judged over `skillsUsed`. */
export const failingSkills = (entries: readonly LedgerEntry[], opts: FailureOptions = {}): Failing[] => failingBy(entries, (e) => e.skillsUsed, opts);

export interface LedgerRead {
  entries: LedgerEntry[];
  malformed: MalformedLine[];
}

/** The file adapter. Each method reads the file afresh; the pure functions above do the work. */
export function openLedger(stateDir: string) {
  const file = join(stateDir, MEMORY_FILES.ledger);
  const read = async (): Promise<LedgerRead> => {
    const { items, malformed } = await readJsonl(file, ledgerEntrySchema);
    return { entries: items, malformed };
  };
  return {
    file,
    append: (entry: LedgerEntry): Promise<LedgerEntry> => appendJsonl(file, ledgerEntrySchema, entry),
    read,
    priorExperience: async (role: string | undefined, skills: readonly string[], n = 5) => priorExperience((await read()).entries, role, skills, n),
    hiringHistory: async (n = 5) => hiringHistory((await read()).entries, n),
    failingRoles: async (opts?: FailureOptions) => failingRoles((await read()).entries, opts),
    failingSkills: async (opts?: FailureOptions) => failingSkills((await read()).entries, opts),
  };
}
export type Ledger = ReturnType<typeof openLedger>;
