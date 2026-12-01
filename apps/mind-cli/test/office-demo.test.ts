import { parseOfficeSnapshot } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { DEMO_LOOP_SECONDS, createDemoSource, demoSnapshot } from '../src/office/sources/demo.js';
import { diffSnapshots } from '../src/office/web/diff.js';

const at = (s: number) => demoSnapshot(s, 0);
const ids = (s: number) => at(s).agents.map((a) => a.id);

describe('demo source', () => {
  it('starts empty, fills up, and empties again before the loop restarts', () => {
    expect(ids(0)).toEqual([]);
    expect(ids(60).length).toBeGreaterThanOrEqual(5);
    expect(ids(DEMO_LOOP_SECONDS - 1)).toEqual([]);
  });

  it('produces arrivals and departures when consecutive snapshots are diffed over a loop', () => {
    let prev = at(0);
    const kinds = new Set<string>();
    for (let s = 1; s < DEMO_LOOP_SECONDS; s++) {
      for (const c of diffSnapshots(prev, (prev = at(s)))) kinds.add(c.kind);
    }
    expect(kinds).toEqual(new Set(['arrive', 'update', 'leave']));
  });

  it('includes residents, hires and the watcher', () => {
    const kinds = new Set(at(90).agents.map((a) => a.kind));
    expect(kinds).toEqual(new Set(['resident', 'hire', 'watcher']));
  });

  it('has one agent waiting on the human for a while, and everyone else not blocked', () => {
    const waiting = (s: number) => at(s).agents.filter((a) => a.status === 'waiting-human');
    expect(waiting(70).map((a) => a.id)).toEqual(['otto']);
    expect(waiting(70)[0]?.activity).toMatch(/\?$/);
    expect(waiting(100)).toEqual([]);
  });

  it('shows a done agent for a moment before it disappears', () => {
    expect(at(65).agents.find((a) => a.id === 'maren')?.status).toBe('done');
    expect(ids(67)).not.toContain('maren');
  });

  it('only ever emits valid snapshots, labelled demo', () => {
    for (let s = 0; s < DEMO_LOOP_SECONDS; s += 3) {
      const r = parseOfficeSnapshot(at(s));
      expect(r.ok && r.value.source).toBe('demo');
    }
  });

  it('is a pure function of the clock and loops', async () => {
    let now = 1_000_000;
    const source = createDemoSource(() => now);
    now += 70_000;
    const first = (await source.read()).agents.map((a) => `${a.id}:${a.status}`);
    now += DEMO_LOOP_SECONDS * 1000;
    expect((await source.read()).agents.map((a) => `${a.id}:${a.status}`)).toEqual(first);
  });
});
