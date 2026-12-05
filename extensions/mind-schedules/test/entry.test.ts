import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import entry from '../src/index.js';

type Execute = (id: string, params: unknown) => Promise<{ details: Record<string, unknown> }>;
interface Factory {
  factory: (ctx: { agentId?: string }) => { name: string; execute: Execute };
  name: string;
}
interface Plain {
  name: string;
  execute: Execute;
}

/** Loads the plugin the way the Gateway does, with a recording `registerTool`, so the test sees what OpenClaw would see. */
function load(pluginConfig: { mindHome: string; mindCli: string }) {
  const factories: Factory[] = [];
  const plain: Plain[] = [];
  const api = {
    pluginConfig,
    registerTool: (tool: unknown, options?: { name?: string }) => {
      if (typeof tool === 'function') factories.push({ factory: tool as Factory['factory'], name: options?.name ?? '' });
      else plain.push(tool as Plain);
    },
  };
  (entry as unknown as { register(api: unknown): void }).register(api);
  return { factories, plain, config: pluginConfig };
}

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-sched-ext-')));
  const mindCli = join(root, 'main.js');
  await writeFile(mindCli, '');
  const home = join(root, 'home');
  const loaded = load({ mindHome: home, mindCli });
  const run = async (name: string, params: unknown, agentId?: string): Promise<Record<string, unknown>> => {
    const f = loaded.factories.find((x) => x.name === name);
    if (f !== undefined) return (await f.factory(agentId === undefined ? {} : { agentId }).execute('call', params)).details;
    const p = loaded.plain.find((x) => x.name === name);
    if (p === undefined) throw new Error(`no tool ${name}`);
    return (await p.execute('call', params)).details;
  };
  return { root, home, run, loaded };
}

describe('the schedules plugin as OpenClaw loads it', () => {
  it('registers exactly its five tools', async () => {
    const { loaded } = await setup();
    expect(loaded.factories.map((f) => f.name)).toEqual(['mind_schedule_add']);
    expect(loaded.plain.map((p) => p.name).sort()).toEqual(['mind_schedule_remove', 'mind_schedule_run_now', 'mind_schedule_update', 'mind_schedules']);
  });

  it('adds a schedule owned by the calling agent, lists it with its next run, pauses, edits and removes it', async () => {
    const t = await setup();
    const added = await t.run('mind_schedule_add', { title: 'Nightly health check', cadence: 'Daily 3:30', action: { kind: 'command', name: 'ops-check' } }, 'bruce');
    expect(added).toMatchObject({ cadence: 'daily 03:30', owner: 'bruce', enabled: true, action: 'command' });
    expect(added['message']).toContain('mind schedule pause');
    const stored = JSON.parse(await readFile(join(t.home, 'state', 'schedules.json'), 'utf8')) as { owner: string; createdBy: string }[];
    expect(stored[0]).toMatchObject({ owner: 'bruce', createdBy: 'bruce' });

    const listed = await t.run('mind_schedules', {});
    expect(listed['schedules']).toEqual([expect.objectContaining({ id: added['id'], nextRunAt: expect.any(String), does: 'the ops-check command' })]);

    expect(await t.run('mind_schedule_update', { id: added['id'], enabled: false })).toMatchObject({ enabled: false });
    expect(((await t.run('mind_schedules', {}))['schedules'] as object[])[0]).not.toHaveProperty('nextRunAt');
    expect(await t.run('mind_schedule_update', { id: added['id'], enabled: true, cadence: 'weekdays 08:00' })).toMatchObject({ enabled: true, cadence: 'weekdays 08:00' });

    const ran = await t.run('mind_schedule_run_now', { id: added['id'] });
    expect(ran).toMatchObject({ outcome: 'started', detail: 'started ops-check' });

    await t.run('mind_schedule_remove', { id: added['id'] });
    expect((await t.run('mind_schedules', {}))['schedules']).toEqual([]);
  });

  it('refuses bad input with a message that names the field', async () => {
    const t = await setup();
    const add = (over: Record<string, unknown>, agent: string | null = 'bruce') => t.run('mind_schedule_add', { title: 'x', cadence: 'daily 09:00', action: { kind: 'command', name: 'reflect' }, ...over }, agent ?? undefined);
    await expect(add({ cadence: 'every 5m' })).rejects.toThrow(/cadence.*more often than every 15 minutes/);
    await expect(add({ cadence: '0 9 * * *' })).rejects.toThrow(/cadence/);
    await expect(add({ action: { kind: 'command', name: 'rm -rf /' } })).rejects.toThrow(/action/);
    await expect(add({ action: { kind: 'command', name: 'reflect', args: ['x'] } })).rejects.toThrow(/Invalid input/);
    await expect(add({ action: { kind: 'job', jobType: 'feature', brief: 'x' } })).rejects.toThrow(/Invalid input/);
    await expect(add({ action: { kind: 'agent', agentId: 'Sam Lee', prompt: 'x' } })).rejects.toThrow(/agentId/);
    await expect(add({ surprise: true })).rejects.toThrow(/Invalid input/);
    await expect(add({}, null)).rejects.toThrow(/Cannot tell which agent/);
    await expect(t.run('mind_schedule_update', { id: 'nope' })).rejects.toThrow(/give something to change/);
    await expect(t.run('mind_schedule_update', { id: 'nope', enabled: false })).rejects.toThrow(/There is no schedule nope/);
    await expect(t.run('mind_schedule_remove', { id: '../etc' })).rejects.toThrow(/Invalid input/);
    await expect(t.run('mind_schedule_run_now', {})).rejects.toThrow(/Invalid input/);
    expect((await t.run('mind_schedules', {}))['schedules']).toEqual([]);
  });

  it('will not run a schedule when the mind CLI is missing', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-sched-ext-')));
    const loaded = load({ mindHome: join(root, 'home'), mindCli: join(root, 'absent.js') });
    const add = loaded.factories[0]!.factory({ agentId: 'bruce' });
    const { details } = await add.execute('c', { title: 'x', cadence: 'daily 09:00', action: { kind: 'command', name: 'reflect' } });
    const run = loaded.plain.find((p) => p.name === 'mind_schedule_run_now')!;
    await expect(run.execute('c', { id: details['id'] })).rejects.toThrow(/mind CLI is not at/);
  });
});
