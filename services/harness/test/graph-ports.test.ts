import { ESTIMATE_DEFAULTS, parseEntityId, type Job } from '@openclaw-mind/contracts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanAbout, estimateJob, estimateNew, MAX_ABOUT, mergeLessons, openHarness, parseLessons, readLessons, renderLessons, createStubRunner, type ReflectedLesson, type SimilarJobs } from '../src/index.js';
import { fixture, job, rolesDir } from './helpers.js';

const done = (id: string, minutes: number, over: Partial<Job> = {}): Job =>
  job({ id, phase: 'done', project: 'p', repo: '/r', createdAt: '2026-12-01T09:00:00.000Z', updatedAt: `2026-12-01T${String(9 + Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00.000Z`, history: [{ at: '2026-12-01T09:00:00.000Z', from: 'intake', to: 'plan', event: 'slot' }, { at: `2026-12-01T09:${String(minutes).padStart(2, '0')}:00.000Z`, from: 'plan', to: 'done', event: 'verdict' }], ...over });

describe('estimates from similar jobs', () => {
  // Same project and type as everything else, so only the graph tells the 10-minute jobs from the 50-minute ones.
  const quick = ['q1', 'q2', 'q3'].map((id) => done(id, 10));
  const slow = ['s1', 's2', 's3', 's4'].map((id) => done(id, 50));
  const all = [...slow, ...quick];

  it('uses the comparable jobs, in the graph\'s order, and says the basis was similar', () => {
    const e = estimateJob(all, { type: 'feature', project: 'p', repo: '/r', similar: ['q2', 'q1', 'q3', 'nope'] });
    expect(e).toMatchObject({ basis: 'similar', basedOn: 3, minutes: { median: 10 } });
    expect(estimateJob(all, { type: 'feature', project: 'p', repo: '/r' })).toMatchObject({ basis: 'project', minutes: { median: 50 } });
  });

  it('keeps only finished jobs of the type among the similar ones, and falls back when fewer than three are left', () => {
    const mixed = [...all, done('c1', 5, { type: 'cleanup' }), job({ id: 'active', phase: 'build', project: 'p' })];
    expect(estimateJob(mixed, { type: 'feature', project: 'p', similar: ['c1', 'active', 'q1', 'q2'] }).basis).toBe('project');
    expect(estimateJob(mixed, { type: 'feature', similar: ['c1', 'active', 'q1', 'q2'] }).basis).toBe('type');
    expect(estimateJob([], { type: 'review', similar: ['x'] })).toEqual({ type: 'review', basis: 'defaults', basedOn: 0, ...ESTIMATE_DEFAULTS.review });
    expect(estimateJob(all, { type: 'feature', project: 'p', similar: [] }).basis).toBe('project');
  });

  it('estimateNew asks the port with what it knows, and falls back when it fails or says nothing', async () => {
    const { home, repo } = await fixture();
    const asked: unknown[] = [];
    const port: SimilarJobs = async (q, k) => (asked.push({ ...q, k }), ['q1', 'q2', 'q3']);
    const e = await estimateNew(home, all, { type: 'feature', repo, project: 'p', title: 'Add coupons' }, port);
    expect(e.basis).toBe('similar');
    expect(asked).toEqual([{ repo, project: 'p', type: 'feature', text: 'Add coupons', k: 30 }]);
    const failing: SimilarJobs = async () => Promise.reject(new Error('no graph'));
    expect((await estimateNew(home, all, { type: 'feature', project: 'p' }, failing)).basis).toBe('project');
    expect((await estimateNew(home, all, { type: 'feature', project: 'p' }, async () => [])).basis).toBe('project');
    expect((await estimateNew(home, all, { type: 'feature', project: 'p' })).basis).toBe('project');
  });

  it('a created job stores the basis it used', async () => {
    const { home, repo } = await fixture();
    await mkdir(home, { recursive: true });
    const finishedJobs = ['q1', 'q2', 'q3'].map((id) => done(id, 10, { repo }));
    const h = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() }, similarJobs: async () => ['q1', 'q2', 'q3'] });
    for (const j of finishedJobs) await h.jobs.create(j);
    const created = await h.create({ repo, title: 'Another one', runner: 'stub', project: 'p', workMode: 'worktree' });
    expect((await h.jobs.read(created.id)).estimate).toMatchObject({ basis: 'similar', minutes: 10 });
    const plain = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const second = await plain.create({ repo, title: 'No graph', runner: 'stub', project: 'p', workMode: 'worktree' });
    expect((await plain.jobs.read(second.id)).estimate?.basis).toBe('project');
  });
});

describe('what a lesson is about', () => {
  const known = (ids: string[]) => (id: string) => ids.includes(id);
  const old = (rule: string, over: Partial<ReflectedLesson> = {}): ReflectedLesson => ({ rule, evidence: ['job-1'], firstSeen: '2026-11-01', confidence: 'medium', ...over });

  it('keeps ids the graph holds and drops the rest: unknown, malformed, or unwritable in one line', () => {
    expect(cleanAbout(['project:shop', 'project:ghost', 'skill:tdd', 'not an id', 'repo:/a,b', 'job:j1', 'project:shop'], known(['project:shop', 'skill:tdd', 'repo:/a,b', 'job:j1']))).toEqual(['project:shop', 'skill:tdd', 'job:j1']);
    expect(cleanAbout(['project:shop'], undefined)).toEqual([]);
    expect(cleanAbout(Array.from({ length: 20 }, (_, i) => `job:j${i}`), () => true)).toHaveLength(MAX_ABOUT);
    for (const id of ['project:shop', 'job:j1']) expect(parseEntityId(id)).toBe(id);
  });

  it('a draft lesson keeps only valid, known `about` ids, and a lesson with none merges as it did', () => {
    const k = known(['project:shop', 'repo:/work/shop']);
    const merged = mergeLessons([], { lessons: [{ rule: 'Coupon work on shop needs tests first', evidence: ['j1'], confidence: 'high', about: ['project:shop', 'project:ghost', 'repo:/work/shop'] }, { rule: 'A lesson with no about at all', evidence: ['j2'], confidence: 'low' }], retire: [] }, '2026-12-05', undefined, k);
    expect(merged.lessons.map((l) => [l.rule, l.about])).toEqual([['Coupon work on shop needs tests first', ['project:shop', 'repo:/work/shop']], ['A lesson with no about at all', undefined]]);
    const without = mergeLessons([], { lessons: [{ rule: 'Coupon work on shop needs tests first', evidence: ['j1'], confidence: 'high', about: ['project:shop'] }], retire: [] }, '2026-12-05');
    expect(without.lessons[0]?.about).toBeUndefined();
  });

  it('an update adds to what the lesson was already about', () => {
    const merged = mergeLessons([old('Coupon work needs tests first', { about: ['project:shop'] })], { lessons: [{ id: 'L1', rule: 'Coupon work needs tests first, always', evidence: ['j9'], confidence: 'high', about: ['skill:tdd'] }], retire: [] }, '2026-12-05', undefined, known(['skill:tdd']));
    expect(merged.lessons[0]?.about).toEqual(['skill:tdd', 'project:shop']);
    const quiet = mergeLessons([old('Coupon work needs tests first', { about: ['project:shop'] })], { lessons: [{ id: 'L1', rule: 'Coupon work needs tests first', evidence: ['j9'], confidence: 'high' }], retire: [] }, '2026-12-05');
    expect(quiet.lessons[0]?.about).toEqual(['project:shop']);
  });

  it('writes a file it reads back, and reads the old format as it always did', () => {
    const lessons = [old('Coupon work needs tests first', { about: ['project:shop', 'repo:/work/shop'] }), old('Older lesson, no about')];
    const text = renderLessons(lessons, '2026-12-05');
    expect(text).toContain('| confidence: medium | about: project:shop, repo:/work/shop');
    expect(text.split('\n').find((l) => l.startsWith('- Older'))).toMatch(/confidence: medium$/);
    expect(parseLessons(text)).toEqual(lessons);
    const legacy = '- Ask the user first | evidence: job-1, route:2026-12-04T01:00:00.000Z | first seen: 2026-11-30 | confidence: high\n';
    expect(parseLessons(legacy)).toEqual([{ rule: 'Ask the user first', evidence: ['job-1', 'route:2026-12-04T01:00:00.000Z'], firstSeen: '2026-11-30', confidence: 'high' }]);
    expect(parseLessons('- Ask the user first | evidence: j | first seen: 2026-11-30 | confidence: high | about: nonsense, project:shop\n')[0]?.about).toEqual(['project:shop']);
  });

  it('readLessons filters by entity: what a lesson says it is about, or the job or route it cites', async () => {
    const { home } = await fixture();
    const file = join(home, 'agents', 'ada', 'memory', 'lessons.md');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, renderLessons([old('About the shop project', { evidence: ['j7'], about: ['project:shop'] }), old('Cites a route', { evidence: ['route:2026-12-04T01:00:00.000Z'] }), old('About nothing in particular', { evidence: ['j8'] })], '2026-12-05'));
    const rules = async (about?: string, filter?: string) => (await readLessons(home, 'ada', filter, about)).lessons.map((l) => l.rule).sort();
    expect(await rules()).toHaveLength(3);
    expect(await rules('project:shop')).toEqual(['About the shop project']);
    expect(await rules('job:j7')).toEqual(['About the shop project']);
    expect(await rules('route:2026-12-04T01:00:00.000Z')).toEqual(['Cites a route']);
    expect(await rules('project:other')).toEqual([]);
    expect(await rules('project:shop', 'nothing')).toEqual([]);
    expect((await readFile(file, 'utf8')).includes('about: project:shop')).toBe(true);
  });
});
