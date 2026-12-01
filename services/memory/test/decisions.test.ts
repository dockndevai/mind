import { describe, expect, it } from 'vitest';
import { openMemory } from '../src/index.js';
import { tempHome } from './helpers.js';

const input = (title: string, project?: string) => ({ title, decision: `${title} decision`, rationale: `${title} why`, ...(project === undefined ? {} : { project }) });

describe('decisions', () => {
  it('records with a fresh id and lists in order, filtered by project', async () => {
    const { decisions } = openMemory(await tempHome());
    const a = await decisions.record(input('A', 'mind'));
    const b = await decisions.record(input('B', 'other'));
    const c = await decisions.record(input('C'));
    expect(new Set([a, b, c]).size).toBe(3);
    expect((await decisions.list()).map((d) => d.title)).toEqual(['A', 'B', 'C']);
    expect((await decisions.list({ project: 'mind' })).map((d) => d.id)).toEqual([a]);
  });

  it('supersede replaces the old decision in the list and keeps it in the file', async () => {
    const { decisions } = openMemory(await tempHome());
    const old = await decisions.record(input('Use SQLite'));
    const next = await decisions.supersede(old, input('Use files'));
    expect((await decisions.list()).map((d) => d.id)).toEqual([next]);
    const all = (await decisions.read()).decisions;
    expect(all).toHaveLength(2);
    expect(all.find((d) => d.id === next)?.supersedes).toBe(old);
  });

  it('rejects superseding an unknown or already superseded decision', async () => {
    const { decisions } = openMemory(await tempHome());
    await expect(decisions.supersede('d_missing', input('x'))).rejects.toThrow(/No decision/);
    const old = await decisions.record(input('A'));
    await decisions.supersede(old, input('B'));
    await expect(decisions.supersede(old, input('C'))).rejects.toThrow(/already superseded/);
  });
});
