import type { EntityType } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { collectGraph, find, LIMITS, neighbors, resolveSince, similarJobs, timeline, type Graph } from '../src/index.js';
import { fixtureHome, SHOP } from './fixture.js';

const graph = async (): Promise<Graph> => (await collectGraph(await fixtureHome())).graph;
const ids = (r: { node: { id: string } }[]): string[] => r.map((h) => h.node.id);

describe('neighbors', () => {
  it('follows one relation in one direction: the jobs that worked on a repository', async () => {
    const g = await graph();
    const r = neighbors(g, `repo:${SHOP}`, { relation: 'works_on', direction: 'in' });
    expect(ids(r.hits).sort()).toEqual(['job:j1', 'job:j2', 'job:j4', 'job:j5', 'job:j6']);
    expect(r.hits.every((h) => h.depth === 1 && h.via.relation === 'works_on')).toBe(true);
    expect(neighbors(g, `repo:${SHOP}`, { relation: 'works_on', direction: 'out' }).hits).toEqual([]);
  });

  it('bounds the depth at three and reports hops', async () => {
    const g = await graph();
    const one = neighbors(g, `repo:${SHOP}`, { depth: 1 });
    const three = neighbors(g, `repo:${SHOP}`, { depth: 3 });
    const huge = neighbors(g, `repo:${SHOP}`, { depth: 99 });
    expect(ids(one.hits)).not.toContain('skill:typescript');
    expect(three.hits.find((h) => h.node.id === 'skill:typescript')?.depth).toBe(2);
    expect(Math.max(...huge.hits.map((h) => h.depth))).toBeLessThanOrEqual(LIMITS.depth);
    expect(huge.hits.map((h) => h.node.id)).toEqual(three.hits.map((h) => h.node.id));
    // Never the same node twice, and never the start.
    expect(new Set(ids(three.hits)).size).toBe(three.hits.length);
    expect(ids(three.hits)).not.toContain(`repo:${SHOP}`);
  });

  it('limits what it returns and says so', async () => {
    const g = await graph();
    const r = neighbors(g, `repo:${SHOP}`, { depth: 3, limit: 4 });
    expect(r.hits).toHaveLength(4);
    expect(r.truncated).toBe(true);
    expect(neighbors(g, `repo:${SHOP}`, { depth: 3, limit: 100000 }).hits.length).toBeLessThanOrEqual(LIMITS.neighbors);
  });

  it('keeps only what happened since a time: "everything that touched repo X last month"', async () => {
    const g = await graph();
    const since = resolveSince('2026-11-15');
    const r = neighbors(g, `repo:${SHOP}`, { relation: 'works_on', direction: 'in', since });
    expect(ids(r.hits).sort()).toEqual(['job:j2', 'job:j4', 'job:j5', 'job:j6']);
  });

  it('an unknown id has no neighbors', async () => {
    expect(neighbors(await graph(), 'job:nope')).toEqual({ root: undefined, hits: [], truncated: false });
  });
});

describe('find', () => {
  it('filters by type, words and properties, newest first', async () => {
    const g = await graph();
    expect(find(g, { type: 'Job', text: 'checkout' }).nodes.map((n) => n.id)).toEqual(['job:j2', 'job:j1']);
    expect(find(g, { type: 'Job', where: { outcome: 'failed' } }).nodes.map((n) => n.id).sort()).toEqual(['job:gone', 'job:j2']);
    expect(find(g, { type: 'Job', where: { tags: 'api' } }).nodes.map((n) => n.id)).toEqual(['job:j1']);
    expect([...new Set(find(g, { text: 'COUPON' }).nodes.map((n) => n.type))].sort()).toEqual(['Issue', 'Job', 'Lesson', 'Route']);
    expect(find(g, { type: 'Skill', where: { library: true } }).nodes.map((n) => n.id)).toEqual(['skill:tdd']);
  });

  it('bounds its output', async () => {
    const g = await graph();
    const r = find(g, { limit: 3 });
    expect(r.nodes).toHaveLength(3);
    expect(r.total).toBeGreaterThan(3);
    expect(find(g, { limit: 99999 }).nodes.length).toBeLessThanOrEqual(LIMITS.find);
  });

  it('every type is findable', async () => {
    const g = await graph();
    const types = new Set([...g.nodes.values()].map((n) => n.type));
    for (const t of types) expect(find(g, { type: t as EntityType }).nodes.length).toBeGreaterThan(0);
  });
});

describe('similarJobs', () => {
  it('ranks the same repository, project and type above a job that shares only the type, and says why', async () => {
    const g = await graph();
    const r = similarJobs(g, { repo: SHOP, project: 'shop', type: 'feature', text: 'checkout coupon codes' }, 10);
    expect(r[0]?.job.id).toBe('job:j1');
    expect(r[0]?.reasons).toEqual(expect.arrayContaining(['same repository', 'same project', 'similar wording']));
    expect(r.map((s) => s.job.id).slice(0, 2)).toEqual(['job:j1', 'job:j2']);
    const last = r.find((s) => s.job.id === 'job:j3');
    expect(last === undefined || (r[0]?.score ?? 0) > last.score).toBe(true);
    expect(r.map((s) => s.score)).toEqual([...r.map((s) => s.score)].sort((a, b) => b - a));
  });

  it('reports how each ended, so a failure is as visible as a success', async () => {
    const r = similarJobs(await graph(), { repo: SHOP, type: 'feature' }, 10);
    expect(Object.fromEntries(r.map((s) => [s.job.id, s.outcome]))).toMatchObject({ 'job:j1': 'completed', 'job:j2': 'failed', 'job:j4': 'parked' });
  });

  it('uses skills, leaves out the excluded job and bounds k', async () => {
    const g = await graph();
    const bySkill = similarJobs(g, { skills: ['design'] }, 3);
    expect(bySkill.map((s) => s.job.id)).toEqual(['job:j3']);
    expect(similarJobs(g, { project: 'shop', exclude: 'j1' }, 20).map((s) => s.job.id)).not.toContain('job:j1');
    expect(similarJobs(g, { project: 'shop' }, 1)).toHaveLength(1);
    expect(similarJobs(g, { project: 'shop' }, 5000).length).toBeLessThanOrEqual(LIMITS.similar);
  });

  it('finds nothing for a description that shares nothing', async () => {
    expect(similarJobs(await graph(), { repo: '/elsewhere', text: 'zzz qqq' })).toEqual([]);
  });
});

describe('timeline', () => {
  it('lists what touched an entity since a time, newest first', async () => {
    const g = await graph();
    const r = timeline(g, `repo:${SHOP}`, resolveSince('2026-11-15'));
    expect(r.events.map((e) => e.other.id)).toEqual(['machine:local', 'job:j4', 'job:j6', 'job:j5', 'job:j2', expect.stringMatching(/^lesson:ada:/)]);
    expect(r.events.every((e) => e.at >= '2026-11-15')).toBe(true);
    expect(timeline(g, `repo:${SHOP}`, undefined, 2).events).toHaveLength(2);
    expect(timeline(g, `repo:${SHOP}`, undefined, 2).truncated).toBe(true);
  });
});

describe('resolveSince', () => {
  it('reads dates and relative spans, and nothing else', () => {
    const now = new Date('2026-12-05T00:00:00.000Z');
    expect(resolveSince('30d', now)).toBe('2026-11-05T00:00:00.000Z');
    expect(resolveSince('2w', now)).toBe('2026-11-21T00:00:00.000Z');
    expect(resolveSince('2026-11-01', now)).toBe('2026-11-01T00:00:00.000Z');
    expect(resolveSince('soon', now)).toBeUndefined();
    expect(resolveSince(undefined, now)).toBeUndefined();
  });
});
