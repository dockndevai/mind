import type { Job, UserEvent } from '@openclaw-mind/contracts';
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

type Section = { heading: string; lines: string[] };
const DAY_MS = 86_400_000;
const usd = (n: number): string => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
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
export async function lastScheduleOutcomes(home: string, max = 5): Promise<string[]> {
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
    const at = firstText(o, ['finishedAt', 'at', 'ts', 'startedAt']);
    return `${name}: ${outcome}${at === undefined ? '' : ` (${at})`}`;
  });
}

async function pendingApprovals(home: string): Promise<string[]> {
  try {
    return (await (await openPolicy(home).approvals()).pending()).map((a) => `${a.id}: ${a.question}`);
  } catch {
    return [];
  }
}

function healthSection(health: HealthFile | undefined, autoFixed: string[]): Section {
  if (health === undefined) return { heading: 'System health', lines: ['No check has run yet. Run `mind ops check`.'] };
  const bad = health.checks.filter((c) => c.status !== 'ok');
  const lines = bad.length === 0 ? [`All ${health.checks.length} checks pass.`] : bad.map((c) => `${c.title} (${c.status}): ${c.detail}${c.fixId !== undefined ? ` Fix: mind ops fix ${c.fixId}` : c.command === undefined ? '' : ` Run: ${c.command}`}`);
  return { heading: 'System health', lines: [...lines, ...autoFixed.map((d) => `Fixed on its own: ${d}`)] };
}

function jobsSection(jobs: readonly Job[], now: Date): Section {
  const start = dayBefore(now).getTime();
  const end = localDayStart(now).getTime();
  const within = (iso: string): boolean => Date.parse(iso) >= start && Date.parse(iso) < end;
  const ended = (to: string): Job[] => jobs.filter((j) => j.history.some((h) => h.to === to && within(h.at)));
  const done = ended('done');
  const cancelled = ended('cancelled');
  const parked = jobs.filter((j) => j.phase === 'need_human' && within(new Date(phaseSince(j)).toISOString()));
  const failed = parked.filter((j) => FAILURE_PARKS.includes(j.park?.kind ?? ''));
  const lines = [
    `${done.length} done, ${cancelled.length} cancelled, ${parked.length} parked${failed.length === 0 ? '' : ` (${failed.length} because something failed)`}.`,
    ...done.map((j) => `Done: ${j.id} ${j.title}`),
    ...failed.map((j) => `Failed: ${j.id} ${j.title} (${j.park?.reason ?? 'no reason given'})`),
  ];
  return { heading: 'Yesterday\'s jobs', lines };
}

function spendSection(jobs: readonly Job[], now: Date, capUsd: number): Section {
  const today = localDayStart(now).getTime();
  const yesterday = dayBefore(now).getTime();
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
  const spent = (from: number, to: number): number => spendSince(jobs, from) - spendSince(jobs, to);
  return { heading: 'Spend', lines: [`Yesterday ${usd(spent(yesterday, today))} of the ${usd(capUsd)} daily cap. The 7 days before today ${usd(spent(weekStart, today))}.`] };
}

async function learnedSection(home: string, now: Date): Promise<Section | undefined> {
  const since = now.getTime() - DAY_MS;
  const recent = (await readReflections(home)).filter((r) => Date.parse(r.ts) >= since);
  if (recent.length === 0) return undefined;
  const lines = recent.map((r) => (r.outcome === 'failed' ? `The reflection failed${r.error === undefined ? '' : `: ${r.error}`}.` : `${plural(r.lessons.added, 'lesson')} added, ${r.lessons.updated} updated, ${r.lessons.retired} retired (${r.lessons.total} in all).`));
  return { heading: 'Learned overnight', lines };
}

/** The sections of the morning report. Every optional source may be missing. */
export async function buildReport(home: string, now: Date, health: HealthFile | undefined): Promise<UserEvent & { type: 'ops_report' }> {
  const [{ jobs }, config, fixes, approvals, triage, schedules, learned] = await Promise.all([openJobs(home).list(), readHarnessConfig(home), readFixes(home).catch(() => []), pendingApprovals(home), newTriageItems(home), lastScheduleOutcomes(home), learnedSection(home, now)]);
  const autoFixed = fixes.filter((f) => f.by === 'auto' && f.ok && Date.parse(f.ts) >= now.getTime() - DAY_MS && !/^No /.test(f.detail)).map((f) => f.detail);
  const waiting = jobs.filter((j) => j.phase === 'need_human' && j.worker === undefined);
  const sections: Section[] = [
    healthSection(health, autoFixed),
    jobsSection(jobs, now),
    spendSection(jobs, now, config.budgets.dailyCostUsd),
    ...(learned === undefined ? [] : [learned]),
    ...(approvals.length === 0 && triage.length === 0 && waiting.length === 0 ? [] : [{ heading: 'Waiting on you', lines: [...waiting.map((j) => `Job ${j.id} ${j.title}: ${j.park?.reason ?? 'parked'}`), ...approvals.map((a) => `Approval ${a}`), ...triage.map((t) => `Triage: ${t}`)] }]),
    ...(schedules.length === 0 ? [] : [{ heading: 'Schedules', lines: schedules }]),
  ];
  return { type: 'ops_report', date: localDate(now), sections, at: now.toISOString() };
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
