import { readMeta, rebuildIfDue } from '@openclaw-mind/graph';
import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runGraph, type GraphOptions } from '../src/commands/graph.js';
import { runWatch } from '../src/commands/watch.js';
import { fixtureHome, SHOP } from '../../../services/graph/test/fixture.js';

const base = (home: string): GraphOptions => ({ home, action: undefined, args: [], depth: undefined, since: undefined, repo: undefined, project: undefined, type: undefined, text: undefined, skills: undefined });
const run = async (opts: GraphOptions): Promise<{ code: number; out: string }> => {
  const lines: string[] = [];
  const code = await runGraph(opts, (l) => lines.push(l));
  return { code, out: lines.join('\n') };
};

describe('mind graph', () => {
  it('builds, then finds, shows and compares from what it built', async () => {
    const home = await fixtureHome();
    const built = await run({ ...base(home), action: 'build' });
    expect(built.code).toBe(0);
    expect(built.out).toMatch(/Built the graph: \d+ nodes, \d+ edges\./);
    expect(built.out).toContain('7 Job');
    expect(built.out).toContain('Memory wiki:');

    const found = await run({ ...base(home), action: 'find', args: ['job', 'checkout'] });
    expect(found.out).toContain('2 matches');
    expect(found.out).toContain('job:j1  Add checkout coupon codes');

    const show = await run({ ...base(home), action: 'show', args: [`repo:${SHOP}`], depth: '2' });
    expect(show.code).toBe(0);
    expect(show.out).toContain(`repo:${SHOP}`);
    expect(show.out).toMatch(/<- works_on {2}job:j1/);
    expect(show.out).toMatch(/-> belongs_to {2}project:shop/);

    const similar = await run({ ...base(home), action: 'similar', repo: SHOP, type: 'feature', text: 'checkout coupon codes' });
    expect(similar.out.split('\n')[0]).toMatch(/completed.*job:j1.*same repository/);
  });

  it('says there is no graph before the first build, and refuses what it cannot read', async () => {
    const empty = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-graph-cli-'))), 'mind-home');
    await mkdir(empty, { recursive: true });
    expect(await run({ ...base(empty), action: 'find', args: ['job'] })).toMatchObject({ code: 1, out: expect.stringContaining('mind graph build') });
    const home = await fixtureHome();
    await run({ ...base(home), action: 'build' });
    expect((await run({ ...base(home), action: 'find', args: ['person'] })).code).toBe(2);
    expect((await run({ ...base(home), action: 'show', args: ['nonsense'] })).code).toBe(2);
    expect((await run({ ...base(home), action: 'show', args: ['job:j1'], depth: '9' })).code).toBe(2);
    expect((await run({ ...base(home), action: 'show', args: ['job:nope'] })).code).toBe(1);
    expect((await run({ ...base(home), action: 'find', args: ['job'], since: 'soon' })).code).toBe(2);
    expect((await run({ ...base(home), action: 'wipe' })).code).toBe(2);
    expect((await run(base(home))).out).toContain('mind graph build');
  });
});

describe('the watcher and the graph', () => {
  const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 5, 10, minutes));

  it('rebuilds at most every interval however often it sweeps', async () => {
    const home = await fixtureHome();
    let clock = at(0);
    const built: string[] = [];
    const graph = async (h: string, now: Date): Promise<void> => {
      if ((await rebuildIfDue(h, now)) === 'built') built.push(now.toISOString());
    };
    const sweep = () => runWatch({ home, once: true, now: () => clock, graph }, () => undefined);
    await sweep();
    clock = at(5);
    await sweep();
    clock = at(14);
    await sweep();
    // The hook is not awaited, so let it settle.
    await new Promise((r) => setTimeout(r, 300));
    expect(built).toEqual([at(0).toISOString()]);
    clock = at(16);
    await sweep();
    await new Promise((r) => setTimeout(r, 300));
    expect(built).toEqual([at(0).toISOString(), at(16).toISOString()]);
    expect((await readMeta(home))?.builtAt).toBe(at(16).toISOString());
  });

  it('never waits for a rebuild and never fails because one did', async () => {
    const home = await fixtureHome();
    const out: string[] = [];
    const hanging = await runWatch({ home, once: true, now: () => at(0), graph: () => new Promise(() => undefined) }, (l) => out.push(l));
    expect(hanging).toBe(0);
    expect(await runWatch({ home, once: true, now: () => at(0), graph: () => Promise.reject(new Error('disk full')) }, () => undefined)).toBe(0);
  });

  it('leaves the graph alone without a hook', async () => {
    const home = await fixtureHome();
    await runWatch({ home, once: true, now: () => at(0) }, () => undefined);
    expect(await readMeta(home)).toBeUndefined();
  });
});
