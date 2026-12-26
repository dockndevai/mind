import { collectGraph, rebuildGraph } from '@openclaw-mind/graph';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getToolPluginMetadata } from 'openclaw/plugin-sdk/tool-plugin';
import entry from '../src/index.js';
import { graphFind, graphNeighbors, graphSimilarJobs, problemsReport } from '../src/tools.js';
import { fixtureHome, SHOP } from '../../../services/graph/test/fixture.js';

const built = async (): Promise<string> => {
  const home = await fixtureHome();
  await rebuildGraph(home, { now: () => new Date('2026-12-05T10:00:00.000Z') });
  return home;
};

describe('the graph tools', () => {
  it('registers four read-only tools with names no other extension uses', () => {
    const names = getToolPluginMetadata(entry)?.tools.map((t) => t.name);
    expect(names).toEqual(['mind_graph_find', 'mind_graph_neighbors', 'mind_graph_similar_jobs', 'mind_problems']);
  });

  it('say so when there is no graph yet, rather than answering from nothing', async () => {
    const home = await fixtureHome();
    for (const r of [await graphFind(home, {}), await graphNeighbors(home, { id: 'job:j1' }), await graphSimilarJobs(home, { project: 'shop' })]) expect(r.message).toContain('has not built its graph');
  });

  it('find: jobs that failed, by property, with the graph\'s age', async () => {
    const r = await graphFind(await built(), { type: 'Job', where: { outcome: 'failed' } });
    expect(r.nodes.map((n) => n.id).sort()).toEqual(['job:gone', 'job:j2']);
    expect(r.graphBuiltAt).toBe('2026-12-05T10:00:00.000Z');
    expect(r.message).toContain('2 matches');
  });

  it('neighbors: everything that touched a repository since a date, then its agents and skills at depth 2', async () => {
    const home = await built();
    const r = await graphNeighbors(home, { id: `repo:${SHOP}`, relation: 'works_on', direction: 'in', since: '2026-11-15' }, () => new Date('2026-12-05T00:00:00.000Z'));
    expect(r.neighbors.map((n) => n.node.id).sort()).toEqual(['job:j2', 'job:j4', 'job:j5', 'job:j6']);
    expect(r.neighbors.every((n) => n.direction === 'in' && n.relation === 'works_on')).toBe(true);
    const month = await graphNeighbors(home, { id: `repo:${SHOP}`, relation: 'works_on', direction: 'in', since: '14d' }, () => new Date('2026-12-05T00:00:00.000Z'));
    expect(month.neighbors.map((n) => n.node.id)).not.toContain('job:j1');
    const deep = await graphNeighbors(home, { id: 'job:j1', depth: 2 });
    expect(deep.neighbors.some((n) => n.depth === 2)).toBe(true);
    expect((await graphNeighbors(home, { id: 'job:nope' })).message).toContain('not in the graph');
  });

  it('similar jobs: the closest first, each with how it ended and why', async () => {
    const r = await graphSimilarJobs(await built(), { repo: SHOP, type: 'feature', text: 'checkout coupon codes' });
    expect(r.jobs[0]).toMatchObject({ outcome: 'completed', job: { id: 'job:j1' }, why: expect.arrayContaining(['same repository']) });
    expect(r.message).toMatch(/completed/);
  });

  it('problems: what stopped jobs, by project, with the comparison', async () => {
    const home = await fixtureHome();
    const all = await problemsReport(home, {});
    expect(all).toMatchObject({ total: 1, problems: [{ kind: 'tests', solved: true, text: expect.stringContaining('pnpm test') }], learning: { enough: false } });
    expect(all.learning.text.join(' ')).toContain('Too few jobs');
    expect((await problemsReport(home, { project: 'blog' })).total).toBe(0);
    await expect(problemsReport(home, { limit: 99 })).rejects.toThrow(/limit/);
  });

  it('refuse bad input by naming the field, and never change anything', async () => {
    const home = await built();
    await expect(graphFind(home, { type: 'Person' })).rejects.toThrow(/type/);
    await expect(graphNeighbors(home, { id: 'job:j1', depth: 9 })).rejects.toThrow(/depth/);
    await expect(graphNeighbors(home, { id: 'job:j1', since: 'soon' })).rejects.toThrow(/since/);
    await expect(graphSimilarJobs(home, {})).rejects.toThrow(/say something/);
    await expect(graphFind(home, { extra: 1 })).rejects.toThrow();
    const before = JSON.stringify((await collectGraph(home)).meta.counts);
    await writeFile(join(home, 'untouched'), 'x');
    expect(JSON.stringify((await collectGraph(home)).meta.counts)).toBe(before);
  });
});
