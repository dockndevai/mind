import { appendFile, readFile } from 'node:fs/promises';
import type { NewRoutingRecord, RoutingRecord } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { knownKinds, openMemory, renderRouteAdvice, renderRouteKinds, routeAdvice } from '../src/index.js';
import { tempHome } from './helpers.js';

const base: NewRoutingRecord = {
  orchestrator: 'banner',
  kind: 'research',
  task: 'find the pricing page',
  lane: 'helper',
  model: 'haiku',
  outcome: 'worked',
  corrected: false,
};

let n = 0;
/** A worked `research` record from a helper on haiku, one minute after the previous call, overridden by `over`. */
const rec = (over: Partial<RoutingRecord> = {}): RoutingRecord => {
  n++;
  return { at: new Date(Date.UTC(2026, 11, 2, 10, n)).toISOString(), ...base, ...over };
};

describe('routeAdvice', () => {
  it('says the default rule applies when nothing is recorded for the kind', () => {
    const advice = routeAdvice([rec({ kind: 'job-search' })], { kind: 'research' });
    expect(advice).toMatchObject({ considered: 0, lanes: [] });
    expect(renderRouteAdvice(advice)).toBe('No record yet, the default rule applies.');
  });

  it('needs two records before it recommends a lane', () => {
    const advice = routeAdvice([rec()], { kind: 'research' });
    expect(advice.best).toBeUndefined();
    expect(renderRouteAdvice(advice)).toMatch(/^No record yet, the default rule applies\./);
    expect(advice.lanes).toHaveLength(1);
  });

  it('does not recommend a lane that never worked', () => {
    const advice = routeAdvice([rec({ outcome: 'failed' }), rec({ outcome: 'failed' })], { kind: 'research' });
    expect(advice.best).toBeUndefined();
  });

  it('counts per lane and model and recommends the best worked share', () => {
    const records = [
      rec({ costUsd: 0.01 }),
      rec({ costUsd: 0.03, corrected: true, outcome: 'partial', note: 'give it the URL up front' }),
      rec({ lane: 'advisor', model: 'opus', costUsd: 0.5 }),
      rec({ lane: 'advisor', model: 'opus', costUsd: 0.7 }),
      rec({ lane: 'advisor', model: 'opus' }),
    ];
    const advice = routeAdvice(records, { kind: 'research' });
    expect(advice.considered).toBe(5);
    expect(advice.best).toMatchObject({ lane: 'advisor', model: 'opus', count: 3, worked: 3, workedShare: 1, corrected: 0 });
    expect(advice.best?.avgCostUsd).toBeCloseTo(0.6);
    const helper = advice.lanes.find((l) => l.lane === 'helper');
    expect(helper).toMatchObject({ count: 2, worked: 1, workedShare: 0.5, corrected: 1, newestNote: 'give it the URL up front' });
    expect(helper?.avgCostUsd).toBeCloseTo(0.02);
    expect(renderRouteAdvice(advice)).toBe(
      'Use advisor on opus. Over the newest 5 "research" records:\n' +
        '- advisor on opus: 3 of 3 worked (100%), 0 corrected, about $0.60 a task\n' +
        '- helper on haiku: 1 of 2 worked (50%), 1 corrected, about $0.020 a task. Note: give it the URL up front',
    );
  });

  it('breaks a tie on worked share by fewer corrections, then lower cost', () => {
    const corrected = [rec({ lane: 'self', model: 'sonnet', corrected: true }), rec({ lane: 'self', model: 'sonnet' })];
    const clean = [rec(), rec()];
    expect(routeAdvice([...corrected, ...clean], { kind: 'research' }).best).toMatchObject({ lane: 'helper' });
    const dear = [rec({ lane: 'advisor', model: 'opus', costUsd: 1 }), rec({ lane: 'advisor', model: 'opus', costUsd: 1 })];
    const cheap = [rec({ costUsd: 0.01 }), rec({ costUsd: 0.01 })];
    expect(routeAdvice([...dear, ...cheap], { kind: 'research' }).best).toMatchObject({ lane: 'helper' });
  });

  it('weighs only the newest records, so an old failure ages out', () => {
    const old = [rec({ outcome: 'failed' }), rec({ outcome: 'failed' }), rec({ outcome: 'failed' })];
    const recent = [rec(), rec()];
    const advice = routeAdvice([...old, ...recent], { kind: 'research', limit: 2 });
    expect(advice).toMatchObject({ considered: 2, best: { count: 2, workedShare: 1 } });
    expect(routeAdvice([...old, ...recent], { kind: 'research' }).best?.workedShare).toBeCloseTo(0.4);
  });

  it('orders by time even when lines were appended out of order, and takes the newest note', () => {
    const newer = rec({ note: 'newer note' });
    const older = rec({ at: '2020-01-01T00:00:00.000Z', note: 'older note' });
    expect(routeAdvice([newer, older], { kind: 'research' }).lanes[0]?.newestNote).toBe('newer note');
    expect(routeAdvice([older, newer], { kind: 'research' }).lanes[0]?.newestNote).toBe('newer note');
  });

  it('can be limited to one orchestrator', () => {
    const records = [rec({ orchestrator: 'banner' }), rec({ orchestrator: 'banner' }), rec({ orchestrator: 'other', lane: 'job', model: 'opus' })];
    expect(routeAdvice(records, { kind: 'research', orchestrator: 'banner' }).lanes.map((l) => l.lane)).toEqual(['helper']);
    expect(routeAdvice(records, { kind: 'research' }).lanes).toHaveLength(2);
  });
});

describe('knownKinds', () => {
  it('lists each kind with its count, most used first', () => {
    const records = [rec({ kind: 'job-search' }), rec(), rec(), rec({ kind: 'quick-answer', orchestrator: 'other' })];
    expect(knownKinds(records).map((k) => [k.kind, k.count])).toEqual([['research', 2], ['quick-answer', 1], ['job-search', 1]]);
    expect(knownKinds(records, 'banner').map((k) => k.kind)).toEqual(['research', 'job-search']);
    expect(renderRouteKinds(knownKinds(records))).toMatch(/^research {2}2 records, newest 2026-12-02\nquick-answer {2}1 record, /);
    expect(renderRouteKinds([])).toBe('');
  });
});

describe('routing file', () => {
  const routingOf = async () => openMemory(await tempHome(), () => new Date('2026-12-05T08:00:00.000Z')).routing;

  it('returns nothing when the file does not exist', async () => {
    expect(await (await routingOf()).read()).toEqual({ records: [], malformed: [] });
  });

  it('stamps the time, writes one line to state/routing.jsonl and reads it back', async () => {
    const routing = await routingOf();
    const input = base;
    const saved = await routing.record({ ...input, note: 'worked fine' });
    expect(saved.at).toBe('2026-12-05T08:00:00.000Z');
    expect(routing.file).toMatch(/state\/routing\.jsonl$/);
    expect((await readFile(routing.file, 'utf8')).trim().split('\n')).toHaveLength(1);
    expect((await routing.read()).records).toEqual([saved]);
    expect((await routing.advice({ kind: 'research' })).considered).toBe(1);
    expect((await routing.kinds()).map((k) => k.kind)).toEqual(['research']);
  });

  it('rejects a record that breaks the contract and writes nothing', async () => {
    const routing = await routingOf();
    const input = base;
    await expect(routing.record({ ...input, kind: 'Not A Slug' })).rejects.toThrow(/kebab-case/);
    await expect(routing.record({ ...input, task: 'two\nlines' })).rejects.toThrow(/single line/);
    await expect(routing.record({ ...input, lane: 'intern' as never })).rejects.toThrow();
    await expect(routing.record({ ...input, costUsd: -1 })).rejects.toThrow();
    expect((await routing.read()).records).toEqual([]);
  });

  it('skips malformed lines, reports them, and keeps the good ones', async () => {
    const routing = await routingOf();
    const input = base;
    await routing.record(input);
    await appendFile(routing.file, 'not json\n{"kind":"research"}\n');
    await routing.record(input);
    const { records, malformed } = await routing.read();
    expect(records).toHaveLength(2);
    expect(malformed.map((m) => m.line)).toEqual([2, 3]);
  });
});
