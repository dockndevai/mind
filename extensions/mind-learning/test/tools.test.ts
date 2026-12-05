import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { learningPaths, renderLessons } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import entry from '../src/index.js';
import { lessons, startReflection } from '../src/tools.js';

interface Registered {
  factory: (ctx: { agentId?: string }) => { name: string; execute: (id: string, params: unknown) => Promise<{ details: unknown }> };
  name: string;
}

/** Loads the plugin the way the Gateway does, with a recording `registerTool`. */
function load(pluginConfig: { mindHome: string; mindCli: string }) {
  const factories: Registered[] = [];
  const plain: string[] = [];
  const api = {
    pluginConfig,
    registerTool: (tool: unknown, options?: { name?: string }) => {
      if (typeof tool === 'function') factories.push({ factory: tool as Registered['factory'], name: options?.name ?? '' });
      else plain.push((tool as { name: string }).name);
    },
  };
  (entry as unknown as { register(api: unknown): void }).register(api);
  return { factories, plain };
}

async function home(): Promise<string> {
  const h = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-learning-'))), 'mind-home');
  for (const [id, rule, evidence] of [['banner', 'Use an advisor for billing plans', 'job-1'], ['other', 'Prefer jobs for repo changes', 'job-2']] as const) {
    await mkdir(join(h, 'agents', id, 'memory'), { recursive: true });
    await writeFile(learningPaths(h).lessons(id), renderLessons([{ rule, evidence: [evidence], firstSeen: '2026-12-01', confidence: 'high' }], '2026-12-02'));
  }
  return h;
}

describe('the plugin as OpenClaw loads it', () => {
  it('registers both tools, each built per call from the tool context', async () => {
    const { factories, plain } = load({ mindHome: '/h', mindCli: '/h/runtime/main.js' });
    expect(factories.map((f) => f.name).sort()).toEqual(['mind_reflect', 'mind_reflected_lessons']);
    expect(plain).toEqual([]);
  });

  it('answers mind_reflected_lessons from the calling orchestrator\'s own file', async () => {
    const h = await home();
    const { factories } = load({ mindHome: h, mindCli: '/nowhere' });
    const tool = factories.find((f) => f.name === 'mind_reflected_lessons')!.factory({ agentId: 'banner' });
    const result = (await tool.execute('c1', {})).details as { lessons: { rule: string }[] };
    expect(result.lessons.map((l) => l.rule)).toEqual(['Use an advisor for billing plans']);
  });
});

describe('mind_reflected_lessons', () => {
  it('filters by words and says when nothing matches', async () => {
    const h = await home();
    expect((await lessons(h, { filter: 'BILLING' }, 'banner')).lessons).toHaveLength(1);
    const none = await lessons(h, { filter: 'zebra' }, 'banner');
    expect(none.lessons).toEqual([]);
    expect(none.message).toContain('No lessons matching "zebra"');
  });

  it('filters by the entity a lesson is about, or the job it cites, and refuses an id that is not one', async () => {
    const h = await home();
    await writeFile(learningPaths(h).lessons('banner'), renderLessons([
      { rule: 'Use an advisor for billing plans', evidence: ['job-1'], firstSeen: '2026-12-01', confidence: 'high', about: ['project:shop'] },
      { rule: 'Run tests before saying done', evidence: ['job-5'], firstSeen: '2026-12-01', confidence: 'low' },
    ], '2026-12-02'));
    expect((await lessons(h, { about: 'project:shop' }, 'banner')).lessons.map((l) => l.rule)).toEqual(['Use an advisor for billing plans']);
    expect((await lessons(h, { about: 'job:job-5' }, 'banner')).lessons.map((l) => l.rule)).toEqual(['Run tests before saying done']);
    expect((await lessons(h, { about: 'project:shop' }, 'banner')).lessons[0]).toMatchObject({ about: ['project:shop'] });
    const none = await lessons(h, { about: 'project:other' }, 'banner');
    expect(none.message).toContain('No lessons about project:other');
    await expect(lessons(h, { about: 'the shop' }, 'banner')).rejects.toThrow(/not an entity id/);
  });

  it('reads every orchestrator\'s file when no one is calling, naming whose each is', async () => {
    const h = await home();
    expect((await lessons(h, {})).lessons.map((l) => (l as { orchestrator?: string }).orchestrator).sort()).toEqual(['banner', 'other']);
  });

  it('says there is nothing yet for an orchestrator that has no file, and refuses an id that is not one', async () => {
    const h = await home();
    expect((await lessons(h, {}, 'fresh')).message).toContain('No lessons');
    await expect(lessons(h, {}, '../x')).rejects.toThrow(/not an orchestrator id/);
    await expect(lessons(h, { filter: 1 })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_reflect', () => {
  it('starts a detached reflection for the caller and returns at once', async () => {
    const h = await home();
    const cli = join(h, 'main.js');
    await writeFile(cli, '');
    const started: string[][] = [];
    const result = await startReflection({ home: h, mindCli: cli, agentId: 'banner', start: (args) => void started.push(args) }, {});
    expect(result.started).toBe(true);
    expect(started).toEqual([['reflect', '--home', h, '--orchestrator', 'banner']]);
  });

  it('fails before starting anything when the CLI is not where setup put it', async () => {
    const h = await home();
    const started: string[][] = [];
    await expect(startReflection({ home: h, mindCli: join(h, 'missing.js'), start: (a) => void started.push(a) }, {})).rejects.toThrow(/mind CLI is not at/);
    expect(started).toEqual([]);
  });
});
