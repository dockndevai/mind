import { learningPaths, parseLessons, reflect, type AgentRun, type AgentRunner } from '@openclaw-mind/harness';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { estimateNew } from '@openclaw-mind/harness';
import { openJobs } from '@openclaw-mind/harness';
import { graphDir, graphEntityCheck, graphSimilarJobs, rebuildGraph, rebuildIfDue, readMeta } from '../src/index.js';
import { fixtureHome, job, SHOP } from './fixture.js';

const min = (n: number) => new Date(Date.UTC(2026, 11, 5, 10, n));

describe('rebuilding when due', () => {
  it('builds the first time, then not again until the interval has passed', async () => {
    const home = await fixtureHome();
    expect(await rebuildIfDue(home, min(0), { everyMinutes: 15 })).toBe('built');
    const first = await readMeta(home);
    expect(first?.attemptedAt).toBe(min(0).toISOString());
    expect(await rebuildIfDue(home, min(14), { everyMinutes: 15 })).toBe('fresh');
    expect((await readMeta(home))?.attemptedAt).toBe(min(0).toISOString());
    expect(await rebuildIfDue(home, min(15), { everyMinutes: 15 })).toBe('built');
    expect((await readMeta(home))?.attemptedAt).toBe(min(15).toISOString());
  });

  it('follows harness.json graph.rebuildEveryMinutes, 15 when it says nothing', async () => {
    const home = await fixtureHome();
    await rebuildIfDue(home, min(0));
    expect(await rebuildIfDue(home, min(10))).toBe('fresh');
    await writeFile(join(home, 'harness.json'), JSON.stringify({ graph: { rebuildEveryMinutes: 5 } }));
    expect(await rebuildIfDue(home, min(10))).toBe('built');
  });

  it('never throws: a failed build lands in meta.json, keeps the last good one\'s figures, and is not retried at once', async () => {
    const home = await fixtureHome();
    await rebuildIfDue(home, min(0), { everyMinutes: 5 });
    const good = await readMeta(home);
    // A directory where nodes.jsonl must go makes the write fail.
    await rm(join(graphDir(home), 'nodes.jsonl'));
    await mkdir(join(graphDir(home), 'nodes.jsonl'));
    expect(await rebuildIfDue(home, min(6), { everyMinutes: 5 })).toBe('failed');
    const after = await readMeta(home);
    expect(after).toMatchObject({ builtAt: good?.builtAt, attemptedAt: min(6).toISOString(), counts: good?.counts });
    expect(after?.lastError).toBeTruthy();
    expect(await rebuildIfDue(home, min(8), { everyMinutes: 5 })).toBe('fresh');
  });

  it('a memory wiki that cannot be written is noted in meta.json, and the graph is still written', async () => {
    const home = await fixtureHome();
    await writeFile(join(home, 'agents', 'ada', 'memory', 'graph'), 'a file where the wiki folder goes');
    const built = await rebuildGraph(home, { now: () => min(7) });
    expect(built.meta.lastError).toMatch(/^memory wiki:/);
    expect(await readMeta(home)).toMatchObject({ builtAt: min(7).toISOString(), lastError: expect.stringContaining('memory wiki') });
    expect(built.nodes.length).toBeGreaterThan(0);
  });
});

describe('the graph as the estimate and lessons see it', () => {
  it('graphSimilarJobs ranks past jobs by likeness, and gives nothing before a graph exists', async () => {
    const home = await fixtureHome();
    expect(await graphSimilarJobs(home)({ repo: SHOP, type: 'feature' }, 5)).toEqual([]);
    await rebuildGraph(home);
    expect((await graphSimilarJobs(home)({ repo: SHOP, project: 'shop', type: 'feature', text: 'checkout coupon' }, 3))).toEqual(['j1', 'j2', 'j4']);
  });

  it('an estimate for new work in a repository leans on the graph\'s closest finished jobs', async () => {
    const home = await fixtureHome();
    const jobs = openJobs(home);
    // Three more finished jobs, long ones, on the repository, with wording like the new job.
    for (const [i, title] of ['Add coupon stacking', 'Add coupon limits', 'Add coupon expiry'].entries()) {
      await jobs.create(job(`c${i}`, { title, phase: 'done', createdAt: `2026-11-0${i + 1}T08:00:00.000Z`, updatedAt: `2026-11-0${i + 1}T10:00:00.000Z`, history: [{ at: `2026-11-0${i + 1}T08:00:00.000Z`, from: 'intake', to: 'plan', event: 'slot' }, { at: `2026-11-0${i + 1}T10:00:00.000Z`, from: 'plan', to: 'done', event: 'verdict' }] }));
    }
    await rebuildGraph(home);
    const all = (await jobs.list()).jobs;
    const withGraph = await estimateNew(home, all, { type: 'feature', repo: SHOP, project: 'shop', title: 'Add coupon rules' }, graphSimilarJobs(home));
    expect(withGraph).toMatchObject({ basis: 'similar', minutes: { median: 120 } });
    const without = await estimateNew(home, all, { type: 'feature', repo: SHOP, project: 'shop', title: 'Add coupon rules' });
    expect(without.basis).toBe('project');
  });

  it('a reflection keeps a lesson\'s `about` only for entities in the graph, and shows the model which ones to use', async () => {
    const home = await fixtureHome();
    await rebuildGraph(home);
    const prompts: string[] = [];
    const runner: AgentRunner = {
      id: 'claude',
      async start(run: AgentRun) {
        prompts.push(await readFile(run.promptFile, 'utf8'));
        await writeFile(run.deliverables[0] as string, JSON.stringify({ lessons: [{ rule: 'Coupon work on shop goes better with tests first', evidence: ['j1'], confidence: 'medium', about: ['project:shop', 'project:ghost', 'job:j1', 'nonsense'] }], retire: [], skills: [] }));
        return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'm', costUsd: 0.1 }) };
      },
    };
    const report = await reflect(home, { runner, now: () => new Date(2026, 10, 14, 3, 0), orchestrators: ['ada'], knownEntity: graphEntityCheck });
    expect(report.results[0]?.outcome).toBe('ok');
    expect(prompts[0]).toContain('"entities"');
    expect(prompts[0]).toContain('job:j1');
    const added = parseLessons(await readFile(learningPaths(home).lessons('ada'), 'utf8')).find((l) => l.rule.startsWith('Coupon work on shop goes'));
    expect(added?.about).toEqual(['project:shop', 'job:j1']);
    // The next build links the lesson to what it is about.
    const built = await rebuildGraph(home);
    const lesson = built.nodes.find((n) => n.type === 'Lesson' && n.label.startsWith('Coupon work on shop goes'));
    expect(built.edges.filter((e) => e.from === lesson?.id && e.relation === 'about').map((e) => e.to).sort()).toEqual(['job:j1', 'project:shop']);
  });

  it('without a graph to check against, no `about` is kept', async () => {
    const home = await fixtureHome();
    const runner: AgentRunner = {
      id: 'claude',
      async start(run: AgentRun) {
        await writeFile(run.deliverables[0] as string, JSON.stringify({ lessons: [{ rule: 'Coupon work on shop goes better with tests first', evidence: ['j1'], confidence: 'medium', about: ['project:shop'] }], retire: [], skills: [] }));
        return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'm', costUsd: 0.1 }) };
      },
    };
    await reflect(home, { runner, now: () => new Date(2026, 10, 14, 3, 0), orchestrators: ['ada'] });
    expect(parseLessons(await readFile(learningPaths(home).lessons('ada'), 'utf8')).find((l) => l.rule.startsWith('Coupon work on shop goes'))?.about).toBeUndefined();
  });
});
