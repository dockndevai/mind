import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { harnessConfigSchema } from '@openclaw-mind/contracts';
import { runBudget } from '../src/commands/budget.js';

async function run(home: string, action: string | undefined, ...args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await runBudget({ home, action, args }, (l) => void lines.push(l));
  return { code, out: lines.join('\n') };
}
const configOf = async (home: string): Promise<unknown> => JSON.parse(await readFile(join(home, 'harness.json'), 'utf8'));

describe('mind budget', () => {
  it('shows the limits with nothing in flight', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-budget-cli-'));
    const { code, out } = await run(home, undefined);
    expect(code).toBe(0);
    expect(out).toContain('of the $30.00 daily cap');
    expect(out).toContain('No job is in flight.');
    expect(out).toContain('1.5x the estimate');
  });

  it('sets a limit in harness.json, keeping the rest, and the schema accepts the result', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-budget-cli-'));
    await writeFile(join(home, 'harness.json'), JSON.stringify({ phaseTimeoutMinutes: 60, budgets: { jobTurns: 100 } }));
    expect((await run(home, 'set', 'dailyCostUsd', '12.5')).code).toBe(0);
    expect((await run(home, 'set', 'dailySummaryHour', 'off')).code).toBe(0);
    const config = await configOf(home);
    expect(config).toEqual({ phaseTimeoutMinutes: 60, budgets: { jobTurns: 100, dailyCostUsd: 12.5, dailySummaryHour: null } });
    expect(harnessConfigSchema.parse(config).budgets).toMatchObject({ dailyCostUsd: 12.5, dailySummaryHour: null, jobTurns: 100 });
    expect((await run(home, undefined)).out).toContain('of the $12.50 daily cap');
  });

  it('refuses a bad key or value and leaves the file as it was', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mind-budget-cli-'));
    expect((await run(home, 'set', 'dailyCostUsd', '-3')).code).toBe(2);
    expect((await run(home, 'set', 'dailyCostUsd', 'lots')).code).toBe(2);
    expect((await run(home, 'set', 'dailySummaryHour', '25')).code).toBe(2);
    expect((await run(home, 'set', 'jobTurns', '1.5')).code).toBe(2);
    expect((await run(home, 'set', 'nope', '1')).out).toContain('Unknown budget');
    expect((await run(home, 'set', 'dailyCostUsd')).code).toBe(2);
    await expect(readFile(join(home, 'harness.json'), 'utf8')).rejects.toThrow();
  });
});
