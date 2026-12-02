import { readFile } from 'node:fs/promises';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemory } from '@openclaw-mind/memory';
import { describe, expect, it } from 'vitest';
import { decide, decisions, learn, ledger, lessons } from '../src/tools.js';

const tempHome = async (): Promise<string> => join(await realpath(await mkdtemp(join(tmpdir(), 'mind-memory-ext-'))), 'mind-home');

const ledgerEntry = (over: Record<string, unknown>) => ({
  ts: '2026-12-02T10:00:00.000Z',
  job: 'j1',
  project: 'mind',
  type: 'feature',
  outcome: 'completed',
  planRounds: 1,
  role: 'planner',
  kind: 'phase',
  model: 'opus',
  skills: [],
  scope: 'phase',
  outputLines: 5,
  skillsUsed: [],
  ...over,
});

describe('lessons', () => {
  it('learns a lesson into state/lessons.json and lists it', async () => {
    const home = await tempHome();
    expect(await learn(home, { text: '  Prefer  small PRs ' })).toMatchObject({ created: true, lesson: 'Prefer small PRs', message: 'Learned: Prefer small PRs' });
    const onDisk = JSON.parse(await readFile(join(home, 'state', 'lessons.json'), 'utf8')) as { text: string }[];
    expect(onDisk.map((l) => l.text)).toEqual(['Prefer small PRs']);
    const listed = await lessons(home, {});
    expect(listed.lessons.map((l) => l.text)).toEqual(['Prefer small PRs']);
    expect(listed.message).toBe('1 lesson, newest first.');
  });

  it('says a repeat is already known', async () => {
    const home = await tempHome();
    await learn(home, { text: 'Use pnpm' });
    expect(await learn(home, { text: 'use pnpm' })).toMatchObject({ created: false, message: expect.stringContaining('Already known') });
    expect((await lessons(home, {})).lessons).toHaveLength(1);
  });

  it('reports an empty list plainly', async () => {
    expect((await lessons(await tempHome(), {})).message).toBe('No lessons yet.');
  });

  it('rejects blank text, unknown fields and wrong types', async () => {
    const home = await tempHome();
    await expect(learn(home, { text: '   ' })).rejects.toThrow(/Invalid input: text/);
    await expect(learn(home, { text: 'x', extra: 1 })).rejects.toThrow(/Invalid input/);
    await expect(learn(home, { text: 5 })).rejects.toThrow(/text/);
    await expect(learn(home, 'nope')).rejects.toThrow(/Invalid input/);
    await expect(lessons(home, { text: 'x' })).rejects.toThrow(/Invalid input/);
  });
});

describe('decisions', () => {
  it('records a decision with its reason and lists it, filtered by project', async () => {
    const home = await tempHome();
    const a = await decide(home, { title: 'Use SQLite', decision: 'Store state in SQLite', why: 'one file, no server', project: 'mind' });
    await decide(home, { title: 'Use tabs', decision: 'Indent with tabs', why: 'taste' });
    expect(a.message).toBe(`Recorded decision ${a.id}: Use SQLite`);
    const all = await decisions(home, {});
    expect(all.decisions.map((d) => d.title)).toEqual(['Use SQLite', 'Use tabs']);
    expect(all.decisions[0]).toMatchObject({ why: 'one file, no server', project: 'mind' });
    expect((await decisions(home, { project: 'mind' })).decisions.map((d) => d.title)).toEqual(['Use SQLite']);
    expect((await decisions(home, { project: 'other' })).message).toBe('No decisions recorded for other.');
  });

  it('leaves out decisions a later one superseded', async () => {
    const home = await tempHome();
    const first = await decide(home, { title: 'Old', decision: 'a', why: 'b' });
    await openMemory(home).decisions.supersede(first.id, { title: 'New', decision: 'c', rationale: 'd' });
    expect((await decisions(home, {})).decisions.map((d) => d.title)).toEqual(['New']);
  });

  it('requires title, decision and why', async () => {
    const home = await tempHome();
    await expect(decide(home, { title: 'x', decision: 'y' })).rejects.toThrow(/why/);
    await expect(decide(home, { title: '', decision: 'y', why: 'z' })).rejects.toThrow(/title/);
  });
});

const jobsIn = async (home: string, input: Record<string, unknown>): Promise<string[]> => {
  const r = await ledger(home, input);
  if (!('entries' in r)) throw new Error('expected entries');
  return r.entries.map((e) => e.job);
};

describe('ledger', () => {
  const seed = async () => {
    const home = await tempHome();
    const { ledger: store } = openMemory(home);
    await store.append(ledgerEntry({ ts: '2026-12-02T10:00:00.000Z', job: 'j1', role: 'planner', skills: ['sql'] }) as never);
    await store.append(ledgerEntry({ ts: '2026-12-02T10:01:00.000Z', job: 'j2', role: 'builder', skills: ['css'] }) as never);
    return home;
  };

  it('shows the newest entries, or those matching a role or skills', async () => {
    const home = await seed();
    expect(await jobsIn(home, {})).toEqual(['j2', 'j1']);
    expect(await jobsIn(home, { role: 'planner' })).toEqual(['j1']);
    expect(await jobsIn(home, { skills: ['css'] })).toEqual(['j2']);
  });

  it('names the roles and skills that keep failing', async () => {
    const home = await tempHome();
    const { ledger: store } = openMemory(home);
    for (let i = 0; i < 3; i++) await store.append(ledgerEntry({ ts: `2026-12-02T10:0${i}:00.000Z`, job: `f${i}`, role: 'flaky', outcome: 'failed', skills: ['x'] }) as never);
    const r = await ledger(home, { failing: true });
    expect(('failingRoles' in r ? r.failingRoles : []).map((f) => f.name)).toEqual(['flaky']);
    expect(r.message).toContain('keep failing');
    expect((await ledger(await tempHome(), { failing: true })).message).toBe('No role or skill is failing.');
  });

  it('says so when nothing matches', async () => {
    expect((await ledger(await seed(), { role: 'ghost' })).message).toBe('The ledger has no matching entries.');
  });
});
