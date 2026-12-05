import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { learningPaths, triggerReflection, type AgentRunner } from '@openclaw-mind/harness';
import { openRouting } from '@openclaw-mind/memory';
import { describe, expect, it } from 'vitest';
import { runLessons } from '../src/commands/learn.js';
import { runReflect } from '../src/commands/reflect.js';
import { runWatch } from '../src/commands/watch.js';

const at = (h: number, day = 5): Date => new Date(2026, 11, day, h, 0);

async function home(): Promise<string> {
  const h = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-learning-cli-'))), 'mind-home');
  await mkdir(join(h, 'agents', 'banner'), { recursive: true });
  const routing = openRouting(join(h, 'state'), () => at(1, 4));
  for (let i = 0; i < 2; i++) await routing.record({ orchestrator: 'banner', kind: 'research', task: `Task ${i}`, lane: 'helper', model: 'sonnet', outcome: 'worked', corrected: false });
  return h;
}

describe('the watcher and the nightly reflection', () => {
  it('starts one reflection per local day, not before the hour, and never blocks the sweep', async () => {
    const h = await home();
    const launched: string[] = [];
    let clock = at(2);
    const sweep = () => runWatch({ home: h, once: true, now: () => clock, reflect: (home, now) => triggerReflection(home, () => void launched.push(home), now) }, () => undefined);
    await sweep();
    expect(launched).toEqual([]);
    clock = at(3);
    await sweep();
    clock = at(4);
    await sweep();
    await sweep();
    expect(launched).toEqual([h]);
    clock = at(3, 6);
    await sweep();
    expect(launched).toEqual([h, h]);
  });

  it('sweeps even when starting the reflection throws', async () => {
    const h = await home();
    const out: string[] = [];
    const code = await runWatch({ home: h, once: true, now: () => at(3), reflect: () => Promise.reject(new Error('no spawn')) }, (l) => out.push(l));
    expect(code).toBe(0);
    expect(out.join('\n')).not.toBe('');
  });

  it('does nothing about learning when it is not given a hook', async () => {
    const h = await home();
    await runWatch({ home: h, once: true, now: () => at(3) }, () => undefined);
    await expect(readFile(learningPaths(h).trigger, 'utf8')).rejects.toThrow();
  });
});

describe('mind reflect and mind lessons', () => {
  it('runs now, prints what it did, and shows the lessons next to the ones the user taught', async () => {
    const h = await home();
    const runner: AgentRunner = {
      id: 'claude',
      async start(run) {
        await writeFile(run.deliverables[0] as string, JSON.stringify({ lessons: [{ rule: 'Research on a sonnet helper keeps working', evidence: ['route:2026-12-04T01:00:00.000Z'], confidence: 'medium' }], retire: [] }));
        return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'claude-sonnet-5-5', costUsd: 0.1 }) };
      },
    };
    const out: string[] = [];
    expect(await runReflect({ home: h, now: () => at(9) }, (l) => out.push(l), runner)).toBe(0);
    expect(out.join('\n')).toContain('banner: 1 lessons (1 new, 0 updated, 0 retired)');
    const shown: string[] = [];
    await runLessons({ home: h }, (l) => shown.push(l));
    expect(shown.join('\n')).toContain('banner (reflected):');
    expect(shown.join('\n')).toContain('Research on a sonnet helper keeps working');
  });

  it('exits 1 when the run failed', async () => {
    const h = await home();
    const runner: AgentRunner = { id: 'claude', start: async () => ({ pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 1, timedOut: false }) }) };
    const out: string[] = [];
    expect(await runReflect({ home: h, now: () => at(9) }, (l) => out.push(l), runner)).toBe(1);
    expect(out.join('\n')).toContain('failed');
  });
});
