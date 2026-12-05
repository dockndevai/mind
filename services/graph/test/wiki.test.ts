import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectGraph, MAX_WIKI_PAGES, rebuildGraph, renderWiki, WIKI_MARKER, writeWiki, graphOf } from '../src/index.js';
import { job, fixtureHome, write } from './fixture.js';
import { openJobs } from '@openclaw-mind/harness';

const wikiDir = (home: string): string => join(home, 'agents', 'ada', 'memory', 'graph');
const files = async (dir: string): Promise<string[]> => (await readdir(dir)).sort();

describe('the memory wiki', () => {
  it('has a page per project, repository, resident, skill and job, linked with [[links]] both ways', async () => {
    const { graph } = await collectGraph(await fixtureHome());
    const pages = renderWiki(graph);
    const byName = new Map(pages.map((p) => [p.name, p.text]));
    expect([...byName.keys()]).toEqual(expect.arrayContaining(['graph-index', 'project-shop', 'project-blog', 'agent-ada', 'agent-rosa', 'skill-typescript', 'skill-tdd', 'job-j1', 'job-j5']));
    // Orchestrators and residents get pages; the roles jobs seat do not. The machine scan's unused checkout has none.
    expect([...byName.keys()].some((n) => n.startsWith('agent-builder'))).toBe(false);
    expect([...byName.keys()].filter((n) => n.startsWith('repo-')).sort()).toEqual([expect.stringMatching(/^repo-blog-/), expect.stringMatching(/^repo-shop-/)]);
    const shop = byName.get('project-shop') ?? '';
    expect(shop.startsWith(WIKI_MARKER)).toBe(true);
    expect(shop).toContain('## ← in_project');
    expect(shop).toContain('[[job-j1|Add checkout coupon codes]]');
    expect(shop).toContain('## ← about');
    const repoName = [...byName.keys()].find((n) => n.startsWith('repo-shop-')) ?? '';
    expect(byName.get(repoName)).toContain('[[project-shop|shop]]');
    expect(byName.get(repoName)).toContain('[[job-j1|');
    const j1 = byName.get('job-j1') ?? '';
    expect(j1).toContain(`[[${repoName}|shop]]`);
    expect(j1).toContain('[[skill-typescript|typescript]]');
    expect(j1).toContain('[[agent-ada|Ada]]');
    expect(j1).toContain('- outcome: completed');
    // A link target is always a page that exists.
    const targets = [...pages.flatMap((p) => [...p.text.matchAll(/\[\[([^|\]]+)\|/g)].map((m) => m[1] as string))];
    for (const t of targets) expect(byName.has(t), `${t} has no page`).toBe(true);
  });

  it('is bounded: many jobs never make more than the page limit, and the oldest jobs go first', async () => {
    const home = await fixtureHome();
    const jobs = openJobs(home);
    for (let i = 0; i < 40; i += 1) await jobs.create(job(`bulk-${String(i).padStart(2, '0')}`, { title: `Bulk ${i}`, createdAt: `2026-09-${String((i % 28) + 1).padStart(2, '0')}T08:00:00.000Z` }));
    const { graph } = await collectGraph(home);
    const some = renderWiki(graph, 25);
    expect(some).toHaveLength(25);
    expect(some.filter((p) => p.name.startsWith('job-'))).not.toHaveLength(0);
    const all = renderWiki(graph);
    expect(all.length).toBeLessThanOrEqual(MAX_WIKI_PAGES);
    const names = new Set(some.map((p) => p.name));
    // j4 is the newest job and stays; an old bulk job is what is cut first.
    expect(names.has('job-j4')).toBe(true);
    expect(names.has('job-bulk-00')).toBe(false);
    for (const p of all) expect(p.text.length).toBeLessThan(17_000);
  });

  it('a graph with thousands of jobs still renders within the bound', () => {
    const nodes = Array.from({ length: 2000 }, (_, i) => ({ id: `job:x${i}`, type: 'Job' as const, label: `Job ${i}`, at: new Date(2026, 0, 1, 0, i).toISOString(), props: {} }));
    expect(renderWiki(graphOf(nodes as never, [])).length).toBe(MAX_WIKI_PAGES);
  });

  it('writes into each orchestrator\'s memory/graph folder and touches nothing else in memory', async () => {
    const home = await fixtureHome();
    const memory = join(home, 'agents', 'ada', 'memory');
    await write(home, 'agents/ada/memory/2026-12-01.md', 'my daily note\n');
    await write(home, 'agents/ada/MEMORY.md', 'durable\n');
    const before = { daily: await readFile(join(memory, '2026-12-01.md'), 'utf8'), lessons: await readFile(join(memory, 'lessons.md'), 'utf8') };
    await mkdir(wikiDir(home), { recursive: true });
    await writeFile(join(wikiDir(home), 'my-own-page.md'), '# mine\n');
    await writeFile(join(wikiDir(home), 'project-shop.md'), '# the user already has a page with this name\n');
    const r = await rebuildGraph(home, { now: () => new Date('2026-12-05T10:00:00.000Z') });
    expect(r.wiki.orchestrators).toEqual(['ada']);
    expect(await readFile(join(memory, '2026-12-01.md'), 'utf8')).toBe(before.daily);
    expect(await readFile(join(memory, 'lessons.md'), 'utf8')).toBe(before.lessons);
    expect(await readFile(join(home, 'agents', 'ada', 'MEMORY.md'), 'utf8')).toBe('durable\n');
    expect(await readFile(join(wikiDir(home), 'my-own-page.md'), 'utf8')).toBe('# mine\n');
    expect(await readFile(join(wikiDir(home), 'project-shop.md'), 'utf8')).toBe('# the user already has a page with this name\n');
    expect(await files(memory)).toEqual(['2026-12-01.md', 'graph', 'lessons.md']);
    expect(await files(wikiDir(home))).toContain('project-blog.md');
    expect(JSON.parse(await readFile(join(home, 'state', 'graph', 'meta.json'), 'utf8')).wikiPages).toBe(r.meta.wikiPages);
  });

  it('removes its own pages when the graph drops them, and only its own', async () => {
    const home = await fixtureHome();
    await rebuildGraph(home);
    expect(await files(wikiDir(home))).toContain('job-j5.md');
    await writeFile(join(wikiDir(home), 'notes.md'), 'not generated\n');
    await write(home, 'state/schedules/runs.jsonl', '');
    await rm_job(home, 'j5');
    await rebuildGraph(home);
    const left = await files(wikiDir(home));
    expect(left).not.toContain('job-j5.md');
    expect(left).toContain('notes.md');
    expect(left).toContain('job-j1.md');
  });

  it('writes nothing when no orchestrator workspace exists, and the same bytes twice', async () => {
    const home = await fixtureHome();
    const { graph } = await collectGraph(home);
    const first = await writeWiki(home, renderWiki(graph));
    expect(first.written).toBeGreaterThan(0);
    const again = await writeWiki(home, renderWiki(graph));
    expect(again).toMatchObject({ written: 0, removed: 0 });
    await write(home, 'mind.config.json', '{}');
    expect(await writeWiki(home, renderWiki(graph))).toEqual({ orchestrators: [], written: 0, removed: 0 });
  });
});

async function rm_job(home: string, id: string): Promise<void> {
  const { rm } = await import('node:fs/promises');
  await rm(join(home, 'state', 'jobs', id), { recursive: true, force: true });
}
