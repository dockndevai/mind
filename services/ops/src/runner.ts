import type { UserEvent } from '@openclaw-mind/contracts';
import { openAlerts } from '@openclaw-mind/harness';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { CHECKS } from './checks.js';
import { opsPaths } from './files.js';
import { applyFix, readFixes, SAFE_FIX_IDS } from './fixes.js';
import { healthFileSchema, type Check, type CheckRecord, type CheckResult, type HealthFile, type OpsContext } from './types.js';

const MINUTE_MS = 60_000;
/** A check that has not answered by now is a failure of its own. */
export const CHECK_TIMEOUT_MS = 90_000;
/** How long a check's last result stands while the machine gives no new reading. */
export const READING_MAX_AGE_MS = 3_600_000;
/** The steward applies the same fix by itself at most this often, so a fix that does not help is not repeated all day. */
export const AUTO_FIX_COOLDOWN_MS = 6 * 3_600_000;
/** A recovery stays in `health.json` this long, so a notice that failed to send goes out on a later sweep. */
const RECOVERED_KEEP_MS = 24 * 3_600_000;

const subjectOf = (id: string): string => `ops:${id}`;
const kindOf = (status: 'warn' | 'fail'): string => `ops_${status}`;

/** The last `health.json`, or undefined when there is none or it cannot be read: the next run writes a fresh one. */
export const readHealth = (home: string): Promise<HealthFile | undefined> => readJsonFile(opsPaths(home).health, healthFileSchema.nullable(), null).then((h) => h ?? undefined, () => undefined);

/** Whether the sweep should run the checks now: they are on, and none has run or the last run is `checkEveryMinutes` old. */
export function checksDue(health: HealthFile | undefined, now: Date, everyMinutes: number | null): boolean {
  if (everyMinutes === null) return false;
  return health === undefined || now.getTime() - Date.parse(health.checkedAt) >= everyMinutes * MINUTE_MS;
}

/** One check, with every failure to run it turned into a `fail`: the registry's rows may throw, the steward does not. */
async function runOne(check: Check, ctx: OpsContext): Promise<CheckResult | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      check.run(ctx),
      new Promise<never>((_, reject) => {
        const limit = check.timeoutMs ?? CHECK_TIMEOUT_MS;
        timer = setTimeout(() => reject(new Error(`it did not finish in ${limit / 1000} seconds`)), limit);
      }),
    ]);
  } catch (e) {
    return { status: 'fail', detail: `The check could not run: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

export interface RunOptions {
  /** Run every check, ignoring each one's own minimum interval. `mind ops check` does. */
  force?: boolean;
  /** Apply the fixes `ops.autoFix` lists. The sweep does; `mind ops check` only looks. */
  autoFix?: boolean;
  /** Run only the urgent checks and keep every other result as it was. It does not count as a run of the checks. */
  urgentOnly?: boolean;
  /** Registry to run. Tests give their own. */
  checks?: readonly Check[];
}

/**
 * Runs the check registry, applies the allowed safe fixes, records every result in `state/ops/health.json` and
 * raises or clears one alert per check in the watcher's alert store. Returns the file it wrote.
 */
export async function runChecks(ctx: OpsContext, opts: RunOptions = {}): Promise<HealthFile> {
  const registry = opts.checks ?? CHECKS;
  const now = ctx.now.getTime();
  const iso = ctx.now.toISOString();
  const previous = await readHealth(ctx.home);
  const before = new Map(previous?.checks.map((c) => [c.id, c]));
  const allowed = new Set(ctx.config.ops.autoFix.filter((id) => SAFE_FIX_IDS.includes(id)));
  const recentAuto = (await readFixes(ctx.home)).filter((f) => f.by === 'auto' && now - Date.parse(f.ts) < AUTO_FIX_COOLDOWN_MS).map((f) => f.fix);

  const results = await Promise.all(
    registry.map(async (check): Promise<CheckRecord | undefined> => {
      const prior = before.get(check.id);
      if (opts.urgentOnly === true && check.urgent !== true) return prior;
      if (opts.force !== true && prior !== undefined && check.minIntervalMinutes !== undefined && now - Date.parse(prior.checkedAt) < check.minIntervalMinutes * MINUTE_MS) return prior;
      let result = await runOne(check, ctx);
      const fixId = result?.fixId;
      if (opts.autoFix !== false && result?.status !== 'ok' && fixId !== undefined && allowed.has(fixId) && !recentAuto.includes(fixId)) {
        recentAuto.push(fixId);
        await applyFix(ctx, fixId, 'auto', check.id);
        result = await runOne(check, ctx);
      }
      if (result === undefined && prior !== undefined && now - Date.parse(prior.checkedAt) < READING_MAX_AGE_MS) return prior;
      result ??= { status: 'warn', detail: `${check.title} could not be read.` };
      const { status, detail, fixId: nextFix, command, look } = result;
      return {
        id: check.id,
        title: check.title,
        area: check.area,
        status,
        detail,
        ...(nextFix === undefined ? {} : { fixId: nextFix }),
        ...(command === undefined ? {} : { command }),
        ...(look === undefined ? {} : { look }),
        checkedAt: iso,
        since: prior?.status === status ? prior.since : iso,
      };
    }),
  );
  const records = results.filter((r) => r !== undefined);

  const alerts = openAlerts(ctx.home, () => ctx.now);
  const open = new Map((await alerts.active()).filter((a) => a.subject.startsWith('ops:')).map((a) => [a.subject, a.kind]));
  const recovered = (previous?.recovered ?? []).filter((r) => now - Date.parse(r.at) < RECOVERED_KEEP_MS);
  for (const r of records) {
    const subject = subjectOf(r.id);
    const openKind = open.get(subject);
    if (r.status === 'ok') {
      if (openKind !== undefined) {
        await alerts.clear(subject);
        recovered.push({ id: r.id, title: r.title, at: iso });
      }
      continue;
    }
    const kind = kindOf(r.status);
    if (openKind === kind) continue;
    // Warn turning to fail, or back, is a new message about the same check, so the old alert goes quietly.
    if (openKind !== undefined) await alerts.clear(subject);
    await alerts.raise({ subject, kind, message: `${r.title}: ${r.detail}` });
  }
  // A check that is no longer in the registry cannot clear its own alert.
  const known = new Set(registry.map((c) => subjectOf(c.id)));
  for (const subject of open.keys()) if (!known.has(subject)) await alerts.clear(subject);

  const file: HealthFile = { version: 1, checkedAt: opts.urgentOnly === true && previous !== undefined ? previous.checkedAt : iso, checks: records, recovered };
  await writeJsonAtomic(opsPaths(ctx.home).health, file);
  return file;
}

/** What the user should be told about, from the alerts the steward has open and, when they want `all`, the recoveries it has recorded. The dispatcher sends each once. */
export async function pendingEvents(home: string, now: Date, tell: OpsContext['config']['ops']['tell']): Promise<UserEvent[]> {
  const health = await readHealth(home);
  if (health === undefined) return [];
  const out: UserEvent[] = [];
  for (const a of (await openAlerts(home, () => now).active()).filter((x) => x.subject.startsWith('ops:'))) {
    const rec = health.checks.find((c) => subjectOf(c.id) === a.subject);
    if (rec === undefined || rec.status === 'ok') continue;
    if (tell !== 'all' && rec.status === 'warn' && CHECKS.find((c) => c.id === rec.id)?.warnNeedsUser !== true) continue;
    const fix = rec.fixId !== undefined ? `mind ops fix ${rec.fixId}` : rec.command;
    out.push({ type: 'ops_alert', check: rec.id, title: rec.title, status: a.kind === kindOf('fail') ? 'fail' : 'warn', detail: rec.detail, ...(fix === undefined ? {} : { fix }), ...(rec.look === undefined ? {} : { look: rec.look }), at: a.ts });
  }
  // An urgent check speaks first: behind slow messages it would come too late.
  const urgent = (e: UserEvent): boolean => e.type === 'ops_alert' && CHECKS.find((c) => c.id === e.check)?.urgent === true;
  out.sort((a, b) => Number(urgent(b)) - Number(urgent(a)));
  for (const r of tell === 'all' ? health.recovered : []) {
    if (now.getTime() - Date.parse(r.at) < RECOVERED_KEEP_MS) out.push({ type: 'ops_recovered', check: r.id, title: r.title, at: r.at });
  }
  return out;
}
