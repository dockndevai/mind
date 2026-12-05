import type { Job, OpsReport, UserEvent } from '@openclaw-mind/contracts';
import { localDate, localDayStart, openJobs, phaseSince, readHarnessConfig, readReflections, spendSince } from '@openclaw-mind/harness';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { openPolicy } from '@openclaw-mind/policy';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { opsPaths } from './files.js';
import { readFixes } from './fixes.js';
import { readHealth } from './runner.js';
import type { HealthFile } from './types.js';

const DAY_MS = 86_400_000;
/** Parks that mean something broke, as opposed to a job waiting for a decision. */
const FAILURE_PARKS: readonly string[] = ['agent_failed', 'timeout', 'no_verdict', 'missing_outputs'];

/** `state/ops/report.json`: the local date the morning report was last offered for. */
export const reportStateSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

const dayBefore = (at: Date): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate() - 1);

/** Text of a file that another branch may not have built yet. */
const readOptional = (file: string): Promise<string | undefined> => readFile(file, 'utf8').then((t) => t, () => undefined);

const asRecord = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const firstText = (o: Record<string, unknown>, keys: readonly string[]): string | undefined => {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return undefined;
};

/** Triage items waiting to be looked at: `state/triage/queue.json` (a list, or `{ items }`), status `new`. Anything unreadable is no items. */
export async function newTriageItems(home: string): Promise<string[]> {
  const text = await readOptional(join(home, 'state', 'triage', 'queue.json'));
  if (text === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : asRecord(parsed)?.items;
    if (!Array.isArray(items)) return [];
    return items.flatMap((item) => {
      const o = asRecord(item);
      return o !== undefined && o.status === 'new' ? [firstText(o, ['title', 'summary', 'subject', 'text', 'id']) ?? 'an item'] : [];
    });
  } catch {
    return [];
  }
}

/** The last outcomes of scheduled work: the newest lines of `state/schedules/runs.jsonl`, read as loosely as the file's builder may write them. */
export async function lastScheduleOutcomes(home: string, max = 5): Promise<OpsReport['schedules']> {
  const text = await readOptional(join(home, 'state', 'schedules', 'runs.jsonl'));
  if (text === undefined) return [];
  const lines = text.split('\n').flatMap((raw) => {
    try {
      const o = asRecord(JSON.parse(raw));
      return o === undefined ? [] : [o];
    } catch {
      return [];
    }
  });
  return lines.slice(-max).reverse().map((o) => {
    const name = firstText(o, ['name', 'schedule', 'scheduleId', 'id', 'title']) ?? 'a schedule';
    const outcome = firstText(o, ['outcome', 'status', 'result']) ?? 'ran';
    return { name, outcome };
  });
}

async function pendingApprovals(home: string): Promise<OpsReport['waiting']['approvals']> {
  try {
    return (await (await openPolicy(home).approvals()).pending()).map((a) => ({ id: a.id, question: `the ${a.role} wants to run "${a.action}"` }));
  } catch {
    return [];
  }
}

/** What the latest checks say, without the ones that pass. */
function healthOf(health: HealthFile, autoFixed: string[]): NonNullable<OpsReport['health']> {
  const problems = health.checks.flatMap((c) =>
    c.status === 'ok' ? [] : [{ title: c.title, status: c.status, detail: c.detail, ...(c.fixId !== undefined ? { fix: `mind ops fix ${c.fixId}` } : c.command === undefined ? {} : { fix: c.command }), ...(c.look === undefined ? {} : { look: c.look }) }],
  );
  return { total: health.checks.length, problems, autoFixed };
}

function jobsOf(jobs: readonly Job[], now: Date): OpsReport['jobs'] {
  const start = dayBefore(now).getTime();
  const end = localDayStart(now).getTime();
  const within = (iso: string): boolean => Date.parse(iso) >= start && Date.parse(iso) < end;
  const ended = (to: string): Job[] => jobs.filter((j) => j.history.some((h) => h.to === to && within(h.at)));
  const failed = jobs.filter((j) => j.phase === 'need_human' && within(new Date(phaseSince(j)).toISOString()) && FAILURE_PARKS.includes(j.park?.kind ?? ''));
  return {
    done: ended('done').map((j) => ({ job: j.id, title: j.title })),
    cancelled: ended('cancelled').length,
    failed: failed.map((j) => ({ job: j.id, title: j.title, reason: j.park?.reason ?? 'no reason given' })),
  };
}

function spendOf(jobs: readonly Job[], now: Date, capUsd: number): OpsReport['spend'] {
  const today = localDayStart(now).getTime();
  const yesterday = dayBefore(now).getTime();
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
  const spent = (from: number, to: number): number => spendSince(jobs, from) - spendSince(jobs, to);
  return { yesterdayUsd: spent(yesterday, today), capUsd, weekUsd: spent(weekStart, today) };
}

/** The reflections of the last day, added up. A failed one wins, so a quiet one cannot hide it. */
async function learnedOf(home: string, now: Date): Promise<OpsReport['learned']> {
  const since = now.getTime() - DAY_MS;
  const recent = (await readReflections(home)).filter((r) => Date.parse(r.ts) >= since);
  if (recent.length === 0) return undefined;
  const failed = recent.find((r) => r.outcome === 'failed');
  if (failed !== undefined) return { failed: failed.error ?? 'no error was recorded' };
  return recent.reduce((sum, r) => ({ added: sum.added + r.lessons.added, updated: sum.updated + r.lessons.updated, retired: sum.retired + r.lessons.retired }), { added: 0, updated: 0, retired: 0 });
}

/** The morning report, from what is on disk. Every optional source may be missing. */
export async function buildReport(home: string, now: Date, health: HealthFile | undefined): Promise<Extract<UserEvent, { type: 'ops_report' }>> {
  const [{ jobs }, config, fixes, approvals, triage, schedules, learned] = await Promise.all([openJobs(home).list(), readHarnessConfig(home), readFixes(home).catch(() => []), pendingApprovals(home), newTriageItems(home), lastScheduleOutcomes(home), learnedOf(home, now)]);
  const autoFixed = fixes.filter((f) => f.by === 'auto' && f.ok && Date.parse(f.ts) >= now.getTime() - DAY_MS && !/^No /.test(f.detail)).map((f) => f.detail);
  const waiting = jobs.filter((j) => j.phase === 'need_human' && j.worker === undefined);
  return {
    type: 'ops_report',
    date: localDate(now),
    ...(health === undefined ? {} : { health: healthOf(health, autoFixed) }),
    jobs: jobsOf(jobs, now),
    spend: spendOf(jobs, now, config.budgets.dailyCostUsd),
    ...(learned === undefined ? {} : { learned }),
    waiting: { jobs: waiting.map((j) => ({ job: j.id, title: j.title, reason: j.park?.reason ?? 'parked' })), approvals, triage },
    schedules,
    at: now.toISOString(),
  };
}

/**
 * ARCHITECTURE: System steward. The morning report, due once per local date at or after `ops.reportHour`. Returns the
 * report to send and a `commit` that records the date, or nothing when it is off, not yet the hour, or already done
 * for this date. The caller commits once the report was delivered, so a send that fails is tried again on the next sweep.
 */
export async function planMorningReport(home: string, now: Date, reportHour: number | null): Promise<{ event: UserEvent; commit(): Promise<void> } | undefined> {
  const date = localDate(now);
  if (reportHour === null || now.getHours() < reportHour) return undefined;
  const last = await readJsonFile(opsPaths(home).report, reportStateSchema.nullable(), null).catch(() => null);
  if (last?.date === date) return undefined;
  return { event: await buildReport(home, now, await readHealth(home)), commit: () => writeJsonAtomic(opsPaths(home).report, { date }) };
}
