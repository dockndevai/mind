import { openAgents } from '@openclaw-mind/agents';
import { isActive, type Job } from '@openclaw-mind/contracts';
import { paths, phaseSince, openJobs, readBudgetReport, readReflections } from '@openclaw-mind/harness';
import { readRepos, type LiveDisk, type LiveSnapshot } from '@openclaw-mind/inventory';
import { failingRoles, openMemory } from '@openclaw-mind/memory';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { findBigFiles } from './logs.js';
import { findStaleLocks } from './locks.js';
import type { Check, CheckResult, OpsContext } from './types.js';

const GIB = 1024 ** 3;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A job parked for the user this long earns a reminder. */
export const WAITING_HOURS = 6;
/** An agent phase this long without ending is stuck, whatever the watcher's own stall alerts say. */
export const STUCK_HOURS = 4;
export const BUDGET_WARN_SHARE = 0.8;
/** Swap in use past this many gigabytes means the Mac is short of memory. */
export const SWAP_WARN_GB = 12;
/** Battery percent, while running on it, that earns a warning and then an alarm. */
export const BATTERY_WARN_PERCENT = 20;
export const BATTERY_FAIL_PERCENT = 10;
/** A reflection older than this many days, or a missing one, is a finding. */
export const REFLECTION_MAX_DAYS = 2;
/** A machine scan older than this many hours means the daily rescan is failing. */
export const SCAN_MAX_HOURS = 72;

const ok = (detail: string): CheckResult => ({ status: 'ok', detail });
/** Gigabytes as a person says them: one decimal under 10 GB, whole above. */
const size = (bytes: number): string => (bytes / GIB < 10 ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.round(bytes / GIB)} GB`);
const mb = (bytes: number): string => `${Math.round(bytes / 1024 ** 2)} MB`;
const hours = (ms: number): string => `${Math.round((ms / HOUR_MS) * 10) / 10}`;
/** A job's title, short enough for a list. */
const titleOf = (j: Job): string => (j.title.length > 40 ? `${j.title.slice(0, 39).trimEnd()}…` : j.title);
const list = (items: readonly string[], max = 4): string => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));

/** A section of the live snapshot, or undefined when the machine would not say. */
const section = <K extends keyof LiveSnapshot>(s: LiveSnapshot, key: K): Exclude<LiveSnapshot[K], 'unavailable' | undefined> | undefined => {
  const v = s[key];
  return v === undefined || v === 'unavailable' ? undefined : (v as Exclude<LiveSnapshot[K], 'unavailable' | undefined>);
};

/** The disk MIND home is on: the volume with the longest mount that contains it, else the one with least free space. */
function diskOf(disks: readonly LiveDisk[], home: string): LiveDisk | undefined {
  const holding = disks.filter((d) => home === d.mount || home.startsWith(d.mount.endsWith('/') ? d.mount : `${d.mount}/`));
  const best = holding.sort((a, b) => b.mount.length - a.mount.length)[0];
  return best ?? [...disks].sort((a, b) => a.freeBytes - b.freeBytes)[0];
}

const mtime = (file: string): Promise<number | undefined> => stat(file).then((s) => s.mtimeMs, () => undefined);

async function parkedAndStuck(ctx: OpsContext): Promise<{ waiting: Job[]; stuck: Job[] }> {
  const { jobs } = await openJobs(ctx.home).list();
  const now = ctx.now.getTime();
  // A copy of a remote job is its worker's to watch.
  const mine = jobs.filter((j) => j.worker === undefined);
  return {
    waiting: mine.filter((j) => j.phase === 'need_human' && now - phaseSince(j) > WAITING_HOURS * HOUR_MS),
    stuck: mine.filter((j) => isActive(j.phase) && j.phase !== 'intake' && now - phaseSince(j) > STUCK_HOURS * HOUR_MS),
  };
}

/**
 * ARCHITECTURE: System steward. The check registry: one row per thing that can go wrong, each a function of the
 * context. Adding a check is adding a row. A row never changes anything.
 */
export const CHECKS: readonly Check[] = [
  {
    id: 'gateway',
    title: 'OpenClaw Gateway',
    area: 'gateway',
    async run(ctx) {
      return (await ctx.probes.gatewayRunning())
        ? ok('The Gateway answers.')
        : { status: 'fail', detail: 'The Gateway is down, so Banner can\'t get messages.', command: 'openclaw gateway start' };
    },
  },
  {
    id: 'channel',
    warnNeedsUser: true,
    title: 'Chat channel',
    area: 'channel',
    async run(ctx) {
      let c;
      try {
        c = await ctx.probes.channel();
      } catch (e) {
        return { status: 'warn', detail: `Couldn't read the chat channel's status: ${e instanceof Error ? e.message : String(e)}`, look: 'openclaw channels status' };
      }
      if (c === null) return ok('No orchestrator has a chat channel.');
      if (!c.configured || !c.linked) return { status: 'fail', detail: `${c.channel} isn't linked, so MIND can't message you.`, command: `openclaw channels login --channel ${c.channel}` };
      if (!c.running || !c.connected) {
        const why = c.lastError ?? c.health;
        return { status: 'fail', detail: `${c.channel} is linked but not connected${why === undefined ? '' : ` (${why})`}, so messages aren't getting through.`, command: 'openclaw gateway restart' };
      }
      return ok(`${c.channel} is connected.`);
    },
  },
  {
    id: 'plugins',
    title: 'MIND plugins',
    area: 'plugins',
    // Loading a plugin to inspect it takes a few seconds each, so the sweep looks hourly.
    minIntervalMinutes: 60,
    timeoutMs: 300_000,
    async run(ctx) {
      const states = await ctx.probes.plugins();
      const problems: string[] = [];
      let command: string | undefined;
      for (const p of states) {
        if (!p.installed) problems.push(`${p.id} is not installed`);
        else if (!p.enabled) {
          problems.push(`${p.id} is disabled`);
          command ??= `openclaw plugins enable ${p.id}`;
        } else if (!p.loaded) problems.push(`${p.id} did not load${p.errors[0] === undefined ? '' : `: ${p.errors[0]}`}`);
        else {
          const missing = p.declaredTools.filter((t) => !p.registeredTools.includes(t));
          if (missing.length > 0) problems.push(`${p.id} did not register ${list(missing)}`);
        }
      }
      if (problems.length === 0) return ok(`${states.length} plugins are loaded with all their tools.`);
      return { status: 'fail', detail: `MIND plugin trouble: ${list(problems, 3)}.`, ...(command === undefined ? { look: 'mind doctor' } : { command }) };
    },
  },
  {
    id: 'watcher',
    title: 'Watcher heartbeat',
    area: 'watcher',
    async run(ctx) {
      const written = await mtime(paths(ctx.home).report);
      const limitMs = Math.max(5 * 60_000, ctx.config.watcher.intervalSeconds * 5_000);
      if (written === undefined) return { status: 'warn', detail: 'The watcher has never swept, so nobody is watching jobs. Start its login service: mind watch --install-service prints how.' };
      const age = ctx.now.getTime() - written;
      return age > limitMs
        ? { status: 'fail', detail: `The watcher stopped ${Math.round(age / 60_000)} min ago, so nobody is watching jobs. Restart its login service: mind watch --install-service prints how.` }
        : ok(`The watcher swept ${Math.max(0, Math.round(age / 60_000))} minutes ago.`);
    },
  },
  {
    id: 'jobs',
    warnNeedsUser: true,
    title: 'Jobs waiting or stuck',
    area: 'jobs',
    async run(ctx) {
      const { waiting, stuck } = await parkedAndStuck(ctx);
      const now = ctx.now.getTime();
      const parts = [
        ...(waiting.length === 0 ? [] : [`${waiting.length} waiting on you for over ${WAITING_HOURS} hours: ${list(waiting.map((j) => `"${titleOf(j)}" (${hours(now - phaseSince(j))} h)`))}`]),
        ...(stuck.length === 0 ? [] : [`${stuck.length} stuck in one phase for over ${STUCK_HOURS} hours: ${list(stuck.map((j) => `"${titleOf(j)}" in ${j.phase.replace(/_/g, ' ')}`))}`]),
      ];
      return parts.length === 0 ? ok('No job has waited or run too long.') : { status: 'warn', detail: `Jobs ${parts.join('; ')}.`, look: 'mind job status' };
    },
  },
  {
    id: 'worktrees',
    title: 'Worktrees of ended jobs',
    area: 'jobs',
    async run(ctx) {
      const found = await ctx.probes.prune({ olderThanDays: ctx.config.pruneWorktreesAfterDays, apply: false });
      return found.length === 0
        ? ok('No ended job has worktrees past the retention.')
        : { status: 'warn', detail: `${found.length} ended job${found.length === 1 ? '' : 's'} still ha${found.length === 1 ? 's' : 've'} worktrees older than ${ctx.config.pruneWorktreesAfterDays} days.`, fixId: 'prune-worktrees', command: `mind job prune --older-than ${ctx.config.pruneWorktreesAfterDays} --apply` };
    },
  },
  {
    id: 'budget',
    title: 'Daily budget',
    area: 'budget',
    async run(ctx) {
      const { today } = await readBudgetReport(ctx.home, ctx.now);
      const share = today.spentUsd / today.capUsd;
      const text = `$${today.spentUsd.toFixed(2)} of the $${today.capUsd.toFixed(2)} daily cap is spent.`;
      if (share >= 1) return { status: 'fail', detail: `${text} Jobs park at their next phase until tomorrow or a higher cap.`, command: 'mind budget set dailyCostUsd <usd>' };
      if (share >= BUDGET_WARN_SHARE) return { status: 'warn', detail: `${Math.round(share * 100)}% of today's budget is gone: ${text}`, look: 'mind budget' };
      return ok(text);
    },
  },
  {
    id: 'disk',
    warnNeedsUser: true,
    title: 'Free disk space',
    area: 'disk',
    async run(ctx) {
      const disks = section(await ctx.probes.live(), 'disks');
      const d = disks === undefined ? undefined : diskOf(disks, ctx.home);
      if (d === undefined) return { status: 'warn', detail: 'The machine would not say how much disk is free.' };
      const free = d.freeBytes / GIB;
      const { diskWarnGb, diskFailGb } = ctx.config.ops;
      const text = `${size(d.freeBytes)} free on ${d.mount}.`;
      if (free < diskFailGb) return { status: 'fail', detail: `Disk is nearly full: only ${text} Below ${diskFailGb} GB, jobs and git can fail, so free some space.`, look: 'mind machine live' };
      if (free < diskWarnGb) return { status: 'warn', detail: `Disk is filling up: ${text} Clear some space before it drops under ${diskFailGb} GB.`, look: 'mind machine live' };
      return ok(text);
    },
  },
  {
    id: 'memory',
    title: 'Memory pressure',
    area: 'memory',
    async run(ctx) {
      const m = section(await ctx.probes.live(), 'memory');
      if (m === undefined) return { status: 'warn', detail: 'The machine would not say how its memory is doing.' };
      const swapGb = (m.swapUsedBytes ?? 0) / GIB;
      const swap = m.swapUsedBytes === undefined ? '' : `, ${size(m.swapUsedBytes)} of swap in use`;
      const advice = 'Jobs will run slow until it eases. Quitting big apps helps.';
      if (m.pressure === 'critical') return { status: 'fail', detail: `Memory is critically short${swap}. ${advice}`, look: 'mind machine live' };
      if (m.pressure === 'warning') return { status: 'warn', detail: `Memory is tight${swap}. ${advice}`, look: 'mind machine live' };
      if (swapGb > SWAP_WARN_GB) return { status: 'warn', detail: `Memory is tight: ${size(m.swapUsedBytes ?? 0)} of swap in use. ${advice}`, look: 'mind machine live' };
      return ok(`Memory pressure is ${m.pressure ?? 'normal'}.`);
    },
  },
  {
    id: 'battery',
    warnNeedsUser: true,
    title: 'Battery',
    area: 'inventory',
    async run(ctx) {
      const b = section(await ctx.probes.live(), 'battery');
      if (b === undefined || !b.present || b.percent === undefined) return ok('No battery to watch.');
      if (b.source !== 'battery') return ok(`Battery is at ${b.percent}% on mains power.`);
      const left = b.remaining === undefined ? '' : `, about ${b.remaining} left`;
      if (b.percent < BATTERY_FAIL_PERCENT) return { status: 'fail', detail: `Battery is at ${b.percent}%${left}. Plug the Mac in now, or it will sleep and jobs will stop.` };
      if (b.percent <= BATTERY_WARN_PERCENT) return { status: 'warn', detail: `Battery is down to ${b.percent}%${left}. Plug the Mac in soon.` };
      return ok(`Battery is at ${b.percent}%${left}.`);
    },
  },
  {
    id: 'reflection',
    title: 'Nightly reflection',
    area: 'learning',
    async run(ctx) {
      if (!ctx.config.learning.enabled) return ok('Reflection is switched off in harness.json.');
      const lines = (await readReflections(ctx.home)).sort((a, b) => a.ts.localeCompare(b.ts));
      const last = lines.at(-1);
      const now = ctx.now.getTime();
      if (last === undefined) {
        const { jobs } = await openJobs(ctx.home).list();
        const oldest = jobs.map((j) => Date.parse(j.createdAt)).sort((a, b) => a - b)[0];
        return oldest !== undefined && now - oldest > REFLECTION_MAX_DAYS * DAY_MS ? { status: 'warn', detail: 'No reflection has ever run.', command: 'mind reflect' } : ok('No reflection is due yet.');
      }
      if (last.outcome === 'failed') return { status: 'warn', detail: `The last reflection (${last.date}) failed${last.error === undefined ? '' : `: ${last.error}`}.`, command: 'mind reflect' };
      const age = now - Date.parse(last.ts);
      return age > REFLECTION_MAX_DAYS * DAY_MS ? { status: 'warn', detail: `The last reflection ran ${Math.floor(age / DAY_MS)} days ago.`, command: 'mind reflect' } : ok(`The last reflection ran on ${last.date}.`);
    },
  },
  {
    id: 'skills',
    title: 'Skills that keep failing',
    area: 'agents',
    async run(ctx) {
      const flagged = await openAgents(ctx.home, () => ctx.now).flagFailingSkills();
      return flagged.length === 0
        ? ok('No library skill is failing.')
        : { status: 'warn', detail: `Skills that keep failing: ${list(flagged.map((f) => `${f.name} (${f.failed} of ${f.total} jobs failed)`))}.`, look: 'mind skills' };
    },
  },
  {
    id: 'residents',
    title: 'Residents doing badly',
    area: 'agents',
    async run(ctx) {
      const [residents, { entries }] = await Promise.all([openAgents(ctx.home, () => ctx.now).roster.list(), openMemory(ctx.home).ledger.read()]);
      const ids = new Set(residents.map((r) => r.id));
      const poor = failingRoles(entries).filter((f) => ids.has(f.name));
      return poor.length === 0
        ? ok('No resident has a poor recent record.')
        : { status: 'warn', detail: `Residents doing badly: ${list(poor.map((f) => `${f.name} (${f.failed} of its last ${f.total} jobs failed)`))}.`, look: `mind ledger --role ${poor[0]?.name ?? '<resident>'}` };
    },
  },
  {
    id: 'locks',
    title: 'Stale locks',
    area: 'locks',
    async run(ctx) {
      const stale = await findStaleLocks(ctx);
      return stale.length === 0
        ? ok('No lock is left behind.')
        : { status: 'warn', detail: `${stale.length} lock${stale.length === 1 ? '' : 's'} left by a process that is gone: ${list(stale.map((l) => l.path.replace(join(ctx.home, 'state'), 'state')))}.`, fixId: 'clear-stale-locks' };
    },
  },
  {
    id: 'logs',
    title: 'Log and state file sizes',
    area: 'logs',
    minIntervalMinutes: 30,
    async run(ctx) {
      const big = await findBigFiles(ctx.home, ctx.now);
      if (big.length === 0) return ok('No log or state file is over its limit.');
      const logs = big.filter((f) => f.kind === 'log');
      const data = big.filter((f) => f.kind === 'data');
      const rel = (p: string): string => p.replace(join(ctx.home, 'state'), 'state');
      const detail = `Big files: ${list(big.map((f) => `${rel(f.path)} (${mb(f.bytes)})`))}.`;
      return logs.length > 0
        ? { status: 'warn', detail: `${detail}${data.length > 0 ? ' The data files are records MIND keeps.' : ''}`, fixId: 'rotate-logs' }
        : { status: 'warn', detail: `${detail} These are records MIND keeps, so it leaves them.`, look: `ls -lh ${data.slice(0, 3).map((f) => `'${f.path}'`).join(' ')}` };
    },
  },
  {
    id: 'machine-scan',
    title: 'Machine scan',
    area: 'inventory',
    minIntervalMinutes: 60,
    async run(ctx) {
      const last = await readRepos(ctx.home);
      const now = ctx.now.getTime();
      if (last === undefined) {
        const installed = await mtime(join(ctx.home, 'mind.config.json'));
        return installed !== undefined && now - installed > DAY_MS ? { status: 'warn', detail: 'No machine scan has ever finished.', fixId: 'rescan-machine', command: 'mind machine scan' } : ok('No scan yet; the watcher runs one daily.');
      }
      const age = now - Date.parse(last.scannedAt);
      return age > SCAN_MAX_HOURS * HOUR_MS
        ? { status: 'warn', detail: `The last machine scan finished ${Math.floor(age / DAY_MS)} days ago, so the daily rescan is failing.`, fixId: 'rescan-machine', command: 'mind machine scan' }
        : ok(`The last machine scan finished ${Math.max(0, Math.round(age / HOUR_MS))} hours ago.`);
    },
  },
];
