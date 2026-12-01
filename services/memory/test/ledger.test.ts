import { spawn } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openMemory, recentEntries, stateDir } from '../src/index.js';
import { entry, tempHome } from './helpers.js';

const ledgerOf = async () => openMemory(await tempHome()).ledger;

describe('ledger reads', () => {
  it('returns nothing when the file does not exist', async () => {
    const ledger = await ledgerOf();
    expect(await ledger.read()).toEqual({ entries: [], malformed: [] });
  });

  it('matches prior experience by role or by overlapping skills, newest first, capped at n', async () => {
    const ledger = await ledgerOf();
    const byRole = entry({ role: 'reviewer', skills: ['review'] });
    const bySkill = entry({ role: 'helper-a', skills: ['sql', 'review'] });
    const other = entry({ role: 'helper-b', skills: ['css'] });
    const newestRole = entry({ role: 'reviewer', skills: [] });
    for (const e of [byRole, bySkill, other, newestRole]) await ledger.append(e);

    expect((await ledger.priorExperience('reviewer', ['sql'])).map((e) => e.job)).toEqual([newestRole.job, bySkill.job, byRole.job]);
    expect((await ledger.priorExperience('reviewer', ['sql'], 2)).map((e) => e.job)).toEqual([newestRole.job, bySkill.job]);
    expect((await ledger.priorExperience(undefined, ['css'])).map((e) => e.job)).toEqual([other.job]);
    expect(await ledger.priorExperience('nobody', ['none'])).toEqual([]);
  });

  it('orders by timestamp even when lines were appended out of order', async () => {
    const ledger = await ledgerOf();
    const later = entry({ role: 'r' });
    const earlier = entry({ role: 'r', ts: '2020-01-01T00:00:00.000Z' });
    await ledger.append(later);
    await ledger.append(earlier);
    expect((await ledger.priorExperience('r', [])).map((e) => e.job)).toEqual([later.job, earlier.job]);
  });

  it('skips malformed lines, reports them, and keeps the good ones', async () => {
    const home = await tempHome();
    const { ledger } = openMemory(home);
    const good = entry();
    await ledger.append(good);
    await appendFile(ledger.file, 'not json\n{"ts":"yesterday"}\n');
    await ledger.append(entry());
    const { entries, malformed } = await ledger.read();
    expect(entries).toHaveLength(2);
    expect(malformed.map((m) => m.line)).toEqual([2, 3]);
    expect(malformed[0]?.reason).toMatch(/JSON/);
    expect(malformed[1]?.reason).toMatch(/job/);
  });

  it('refuses to write an invalid entry', async () => {
    const ledger = await ledgerOf();
    await expect(ledger.append({ ...entry(), outcome: 'won' } as never)).rejects.toThrow();
    expect((await ledger.read()).entries).toEqual([]);
  });

  it('lists only helper hires, newest first', async () => {
    const ledger = await ledgerOf();
    const h1 = entry({ kind: 'helper' });
    await ledger.append(h1);
    await ledger.append(entry({ kind: 'phase' }));
    const h2 = entry({ kind: 'helper', outcome: 'failed' });
    await ledger.append(h2);
    await ledger.append(entry({ kind: 'watcher' }));
    expect((await ledger.hiringHistory()).map((e) => e.job)).toEqual([h2.job, h1.job]);
    expect((await ledger.hiringHistory(1)).map((e) => e.job)).toEqual([h2.job]);
  });
});

describe('failure detection', () => {
  const fill = async (role: string, outcomes: Array<'completed' | 'failed'>, extra = {}) => {
    const ledger = await ledgerOf();
    for (const outcome of outcomes) await ledger.append(entry({ role, outcome, ...extra }));
    return ledger;
  };

  it('flags a role at the threshold and not below it', async () => {
    const at = await fill('flaky', ['failed', 'failed', 'failed', 'completed', 'completed']);
    expect(await at.failingRoles()).toEqual([{ name: 'flaky', total: 5, failed: 3, rate: 0.6 }]);
    const below = await fill('fine', ['failed', 'failed', 'completed', 'completed', 'completed']);
    expect(await below.failingRoles()).toEqual([]);
  });

  it('ignores a role with fewer entries than min', async () => {
    const ledger = await fill('new', ['failed', 'failed']);
    expect(await ledger.failingRoles()).toEqual([]);
    expect(await ledger.failingRoles({ min: 2 })).toHaveLength(1);
  });

  it('judges only the newest `window` entries, so a recovered role clears', async () => {
    const ledger = await fill('recovering', ['failed', 'failed', 'failed', 'completed', 'completed', 'completed', 'completed']);
    expect(await ledger.failingRoles({ window: 4 })).toEqual([]);
    expect(await ledger.failingRoles({ window: 7 })).toEqual([]);
    expect(await ledger.failingRoles({ window: 7, threshold: 0.4 })).toHaveLength(1);
  });

  it('counts plan_rejected and escalated as failures', async () => {
    const ledger = await ledgerOf();
    for (const outcome of ['plan_rejected', 'escalated', 'completed'] as const) await ledger.append(entry({ role: 'x', outcome }));
    expect((await ledger.failingRoles({ min: 3, threshold: 0.6 }))[0]?.failed).toBe(2);
  });

  it('flags library skills over skillsUsed, not over assigned skills', async () => {
    const ledger = await ledgerOf();
    for (const outcome of ['failed', 'failed', 'failed', 'completed'] as const) {
      await ledger.append(entry({ outcome, skills: ['assigned'], skillsUsed: ['bad-skill'] }));
    }
    await ledger.append(entry({ outcome: 'completed', skillsUsed: ['good-skill'] }));
    expect(await ledger.failingSkills()).toEqual([{ name: 'bad-skill', total: 4, failed: 3, rate: 0.75 }]);
  });
});

describe('concurrent appends', () => {
  it('keeps every line intact when several processes append at once', async () => {
    const file = join(stateDir(await tempHome()), 'concurrent.jsonl');
    const child = fileURLToPath(new URL('./fixtures/append-child.mjs', import.meta.url));
    const workers = 6;
    const each = 60;
    await Promise.all(
      Array.from({ length: workers }, (_, w) =>
        new Promise<void>((resolve, reject) => {
          const p = spawn(process.execPath, [child, file, String(w), String(each)], { stdio: 'inherit' });
          p.on('error', reject);
          p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${w} exited ${code}`))));
        }),
      ),
    );
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
    expect(lines).toHaveLength(workers * each);
    const seen = new Set(lines.map((l) => { const o = JSON.parse(l) as { worker: string; i: number }; return `${o.worker}:${o.i}`; }));
    expect(seen.size).toBe(workers * each);
  }, 30_000);
});

describe('recentEntries', () => {
  const entries = [entry({ role: 'planner', skills: ['sql'] }), entry({ role: 'builder', skills: ['css'] }), entry({ role: 'builder', skills: ['sql'] })];

  it('returns the newest entries when no filter is given, up to the limit', () => {
    expect(recentEntries(entries, { limit: 2 })).toEqual([entries[2], entries[1]]);
  });

  it('filters by role or overlapping skills, newest first', () => {
    expect(recentEntries(entries, { role: 'planner' })).toEqual([entries[0]]);
    expect(recentEntries(entries, { skills: ['sql'] })).toEqual([entries[2], entries[0]]);
  });
});
