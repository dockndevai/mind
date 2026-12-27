import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import entry from '../src/index.js';

interface Registered {
  factory: (ctx: { agentId?: string }) => { name: string; execute: (id: string, params: unknown) => Promise<{ details: { id: string } }> };
  name: string;
}

/** Loads the plugin the way the Gateway does, with a recording `registerTool`, so the test sees what OpenClaw would see. */
function load(pluginConfig: { mindHome: string; mindCli: string }) {
  const factories: Registered[] = [];
  const plain: string[] = [];
  const api = {
    pluginConfig,
    on: () => undefined,
    registerTool: (tool: unknown, options?: { name?: string }) => {
      if (typeof tool === 'function') factories.push({ factory: tool as Registered['factory'], name: options?.name ?? '' });
      else plain.push((tool as { name: string }).name);
    },
  };
  (entry as unknown as { register(api: unknown): void }).register(api);
  return { factories, plain };
}

describe('mind_job_new as OpenClaw loads it', () => {
  it('is built per call from the tool context, so the job records the agent that is calling', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-exec-entry-')));
    const repo = join(root, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    // The CLI the tool starts in the background is a script that does nothing.
    const mindCli = join(root, 'main.js');
    await writeFile(mindCli, '');
    const home = join(root, 'home');

    const { factories, plain } = load({ mindHome: home, mindCli });
    expect(factories.map((f) => f.name)).toEqual(['mind_work', 'mind_job_new']);
    expect(plain.sort()).toEqual(['mind_approval_answer', 'mind_job_answer', 'mind_job_brief', 'mind_job_cancel', 'mind_job_estimate', 'mind_job_recover', 'mind_job_status', 'mind_resume_all', 'mind_stop_all']);

    const tool = factories[1]!.factory({ agentId: 'bruce' });
    expect(tool.name).toBe('mind_job_new');
    const result = await tool.execute('call-1', { repo, title: 'Triage the new issues' });
    const job = JSON.parse(await readFile(join(home, 'state', 'jobs', result.details.id, 'job.json'), 'utf8')) as { orchestrator?: string; title: string };
    expect(job).toMatchObject({ orchestrator: 'bruce', title: 'Triage the new issues' });

    const other = factories[1]!.factory({}).execute('call-2', { repo, title: 'No agent id' });
    const second = JSON.parse(await readFile(join(home, 'state', 'jobs', (await other).details.id, 'job.json'), 'utf8')) as { orchestrator?: string };
    expect(second.orchestrator).toBeUndefined();
  });
});
