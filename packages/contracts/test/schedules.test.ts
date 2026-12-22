import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commandArgs,
  formatCadence,
  latestDue,
  nextRun,
  parseCadence,
  scheduleActionSchema,
  newScheduleSchema,
  SCHEDULE_COMMAND_NAMES,
  type Cadence,
} from '../src/index.js';

const cadence = (text: string): Cadence => {
  const r = parseCadence(text);
  if (!r.ok) throw new Error(r.error);
  return r.cadence;
};

/** A local wall-clock time, so the tables below read the way a person would say them. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0): Date => new Date(y, mo - 1, d, h, mi);
const wall = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const next = (text: string, after: Date): string => wall(nextRun(cadence(text), after));

describe('parseCadence', () => {
  it.each([
    ['every 15m', 'every 15m'],
    ['Every 90m', 'every 90m'],
    ['every 120m', 'every 2h'],
    ['every 2h', 'every 2h'],
    ['every 30m 8:45-21:45', 'every 30m 08:45-21:45'],
    ['every 60m 09:00-17:00', 'every 1h 09:00-17:00'],
    ['daily 9:05', 'daily 09:05'],
    ['  weekdays   17:30 ', 'weekdays 17:30'],
    ['weekly MON 09:00', 'weekly mon 09:00'],
    ['monthly 28 00:00', 'monthly 28 00:00'],
    ['monthly 1 23:59', 'monthly 1 23:59'],
  ])('accepts %s as %s', (input, canonical) => {
    const r = parseCadence(input);
    expect(r.ok && formatCadence(r.cadence)).toBe(canonical);
  });

  it.each(['every 14m', 'every 5m 09:00-17:00', 'every 30m 21:00-09:00', 'every 30m 09:00', 'every 30m 09:00-17:00-18:00', 'every 30m 09:00-17:00 mon', 'every 0h', 'every 8d', 'every 169h', 'every 15', 'every', 'daily', 'daily 24:00', 'daily 09:60', 'weekdays 9', 'weekly funday 09:00', 'weekly mon', 'monthly 29 09:00', 'monthly 0 09:00', 'monthly 1', '*/5 * * * *', 'hourly', 'daily 09:00 extra', ''])('refuses "%s" and names the grammar', (input) => {
    const r = parseCadence(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('A cadence is every <N>m|h');
  });
});

describe('a cadence with hours', () => {
  const text = 'every 30m 08:45-21:45';
  it('runs from the first hour to the last and starts again the next day', () => {
    expect(next(text, at(2026, 12, 5, 3, 0))).toBe('2026-12-05 08:45');
    expect(next(text, at(2026, 12, 5, 8, 45))).toBe('2026-12-05 09:15');
    expect(next(text, at(2026, 12, 5, 21, 20))).toBe('2026-12-05 21:45');
    expect(next(text, at(2026, 12, 5, 21, 45))).toBe('2026-12-06 08:45');
  });

  it('has only the latest missed slot due, and none overnight once that ran', () => {
    const due = (anchor: Date, now: Date): string | undefined => {
      const d = latestDue(cadence(text), anchor, now);
      return d === undefined ? undefined : wall(d);
    };
    expect(due(at(2026, 12, 1, 9, 0), at(2026, 12, 5, 13, 10))).toBe('2026-12-05 12:45');
    expect(due(at(2026, 12, 5, 9, 15), at(2026, 12, 6, 3, 0))).toBe('2026-12-05 21:45');
    expect(due(at(2026, 12, 5, 21, 45), at(2026, 12, 6, 3, 0))).toBeUndefined();
    const dense = latestDue(cadence('every 15m 00:00-23:59'), at(2026, 12, 1), at(2026, 12, 5, 13, 10));
    expect(dense && wall(dense)).toBe('2026-12-05 13:00');
  });
});

describe('nextRun', () => {
  it('is strictly after the moment it is asked about', () => {
    expect(next('daily 09:00', at(2026, 12, 5, 8, 59))).toBe('2026-12-05 09:00');
    expect(next('daily 09:00', at(2026, 12, 5, 9, 0))).toBe('2026-12-06 09:00');
    expect(next('every 30m', at(2026, 12, 5, 9, 0))).toBe('2026-12-05 09:30');
  });

  it('walks weekdays past a weekend and weekly to the named day', () => {
    // 2026-12-04 is a Friday.
    expect(next('weekdays 09:00', at(2026, 12, 4, 17, 0))).toBe('2026-12-07 09:00');
    expect(next('weekdays 09:00', at(2026, 12, 3, 8, 0))).toBe('2026-12-03 09:00');
    expect(next('weekly mon 09:00', at(2026, 12, 4, 17, 0))).toBe('2026-12-07 09:00');
    expect(next('weekly mon 09:00', at(2026, 12, 7, 9, 0))).toBe('2026-12-14 09:00');
    expect(next('weekly sun 23:30', at(2026, 12, 31, 12, 0))).toBe('2027-01-03 23:30');
  });

  it('handles month ends and the year boundary', () => {
    expect(next('monthly 28 09:00', at(2026, 1, 28, 10, 0))).toBe('2026-02-28 09:00');
    expect(next('monthly 28 09:00', at(2026, 2, 28, 10, 0))).toBe('2026-03-28 09:00');
    expect(next('monthly 28 09:00', at(2026, 12, 28, 10, 0))).toBe('2027-01-28 09:00');
    expect(next('monthly 1 00:00', at(2026, 1, 31, 23, 59))).toBe('2026-02-01 00:00');
    expect(next('daily 00:00', at(2026, 12, 31, 23, 59))).toBe('2027-01-01 00:00');
    // 2028 is a leap year, but monthly stops at the 28th, so every month has the day.
    expect(next('monthly 28 09:00', at(2028, 2, 1, 0, 0))).toBe('2028-02-28 09:00');
  });

  describe('across daylight saving time (America/New_York)', () => {
    const zone = process.env['TZ'];
    beforeAll(() => {
      process.env['TZ'] = 'America/New_York';
    });
    afterAll(() => {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    });

    it('runs a time the clock skips just after the gap, once, and the next day at the usual time', () => {
      // 2026-03-08 02:00 jumps to 03:00, so 02:30 does not exist that day.
      const first = nextRun(cadence('daily 02:30'), at(2026, 3, 7, 12, 0));
      expect(wall(first)).toBe('2026-03-08 03:30');
      const second = nextRun(cadence('daily 02:30'), first);
      expect(wall(second)).toBe('2026-03-09 02:30');
    });

    it('keeps a time that exists on both sides of the change at the same wall-clock time', () => {
      const before = nextRun(cadence('daily 09:00'), at(2026, 3, 7, 12, 0));
      const after = nextRun(cadence('daily 09:00'), before);
      expect([wall(before), wall(after)]).toEqual(['2026-03-08 09:00', '2026-03-09 09:00']);
      // Twenty-three real hours apart: the clock lost an hour.
      expect((after.getTime() - before.getTime()) / 3_600_000).toBe(24);
      expect((nextRun(cadence('daily 09:00'), at(2026, 3, 7, 9, 0)).getTime() - at(2026, 3, 7, 9, 0).getTime()) / 3_600_000).toBe(23);
    });

    it('runs a time the clock repeats once, at its first pass', () => {
      // 2026-11-01 01:00 to 02:00 happens twice.
      const first = nextRun(cadence('daily 01:30'), at(2026, 10, 31, 12, 0));
      expect(wall(first)).toBe('2026-11-01 01:30');
      const second = nextRun(cadence('daily 01:30'), first);
      expect(wall(second)).toBe('2026-11-02 01:30');
      expect((second.getTime() - first.getTime()) / 3_600_000).toBe(25);
    });

    it('counts an interval in real time, not wall time', () => {
      const start = at(2026, 3, 8, 1, 30);
      expect(nextRun(cadence('every 90m'), start).getTime() - start.getTime()).toBe(90 * 60_000);
      expect(wall(nextRun(cadence('every 90m'), start))).toBe('2026-03-08 04:00');
    });

    it('puts weekly and monthly runs at the same wall-clock time across the change', () => {
      expect(next('weekly mon 09:00', at(2026, 3, 2, 9, 0))).toBe('2026-03-09 09:00');
      expect(next('monthly 8 09:00', at(2026, 2, 8, 9, 0))).toBe('2026-03-08 09:00');
    });
  });
});

describe('latestDue', () => {
  it('is nothing before the first slot after the anchor', () => {
    expect(latestDue(cadence('daily 09:00'), at(2026, 12, 5, 9, 30), at(2026, 12, 6, 8, 59))).toBeUndefined();
    expect(latestDue(cadence('every 30m'), at(2026, 12, 5, 9, 0), at(2026, 12, 5, 9, 29))).toBeUndefined();
  });

  it('is the one latest slot after downtime, not the backlog', () => {
    const anchor = at(2026, 12, 1, 9, 0);
    const now = at(2026, 12, 5, 14, 0);
    expect(wall(latestDue(cadence('daily 09:00'), anchor, now) as Date)).toBe('2026-12-05 09:00');
    expect(wall(latestDue(cadence('weekdays 09:00'), anchor, at(2026, 12, 6, 14, 0)) as Date)).toBe('2026-12-04 09:00');
    expect(wall(latestDue(cadence('weekly mon 09:00'), at(2026, 11, 20, 12, 0), now) as Date)).toBe('2026-11-30 09:00');
    expect(wall(latestDue(cadence('every 30m'), at(2026, 12, 5, 9, 0), at(2026, 12, 5, 13, 10)) as Date)).toBe('2026-12-05 13:00');
  });

  it('finds a monthly slot from an anchor months old', () => {
    expect(wall(latestDue(cadence('monthly 15 09:00'), at(2025, 6, 1), at(2026, 12, 20, 10, 0)) as Date)).toBe('2026-12-15 09:00');
  });
});

describe('actions', () => {
  const repo = '/Users/x/code/shop';
  it('accepts a job, an agent turn and a registered command', () => {
    expect(scheduleActionSchema.safeParse({ kind: 'job', jobType: 'review', repo, brief: 'Review last week.' }).success).toBe(true);
    expect(scheduleActionSchema.safeParse({ kind: 'job', jobType: 'cleanup', project: 'shop', brief: 'Tidy.' }).success).toBe(true);
    expect(scheduleActionSchema.safeParse({ kind: 'agent', agentId: 'sam-lee', prompt: 'Summarise open PRs.' }).success).toBe(true);
    expect(scheduleActionSchema.safeParse({ kind: 'command', name: 'ops-check' }).success).toBe(true);
  });

  it('refuses a command that is not in the registry, whatever it looks like', () => {
    for (const name of ['rm -rf ~', 'job run', 'machine scan', 'triage run', 'ops-check; ls', '']) {
      expect(scheduleActionSchema.safeParse({ kind: 'command', name }).success, name).toBe(false);
    }
    expect(scheduleActionSchema.safeParse({ kind: 'command', name: 'ops-check', args: ['--x'] }).success).toBe(false);
  });

  it('takes a repo only for triage, and only an absolute one', () => {
    expect(scheduleActionSchema.safeParse({ kind: 'command', name: 'triage', repo }).success).toBe(true);
    expect(scheduleActionSchema.safeParse({ kind: 'command', name: 'triage', repo: 'shop' }).success).toBe(false);
    expect(scheduleActionSchema.safeParse({ kind: 'command', name: 'reflect', repo }).success).toBe(false);
  });

  it('maps each registered name to fixed mind arguments', () => {
    const args = Object.fromEntries(SCHEDULE_COMMAND_NAMES.map((name) => [name, commandArgs({ kind: 'command', name })]));
    expect(args).toEqual({ 'machine-scan': ['machine', 'scan'], reflect: ['reflect'], triage: ['triage', 'run'], 'ops-check': ['ops', 'check'], 'ops-report': ['ops', 'report'] });
    expect(commandArgs({ kind: 'command', name: 'triage', repo })).toEqual(['triage', 'run', '--repo', repo]);
  });

  it('needs a repo or project for a job, and a brief', () => {
    expect(scheduleActionSchema.safeParse({ kind: 'job', jobType: 'feature', brief: 'x' }).success).toBe(false);
    expect(scheduleActionSchema.safeParse({ kind: 'job', jobType: 'feature', repo }).success).toBe(false);
    expect(scheduleActionSchema.safeParse({ kind: 'job', jobType: 'feature', repo: 'relative/path', brief: 'x' }).success).toBe(false);
  });

  it('stores a cadence in its canonical form and refuses a bad one', () => {
    const ok = newScheduleSchema.parse({ title: 'Nightly', cadence: 'Daily 3:00', action: { kind: 'command', name: 'reflect' } });
    expect(ok.cadence).toBe('daily 03:00');
    expect(newScheduleSchema.safeParse({ title: 'Nightly', cadence: 'every 5m', action: { kind: 'command', name: 'reflect' } }).success).toBe(false);
  });
});
