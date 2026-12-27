import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readWorkNotes } from '@openclaw-mind/harness';
import { beforeSpawn, splitLabel, work } from '../src/helpers.js';
import entry from '../src/index.js';

const CHAT = 'agent:ada:whatsapp:direct:someone';
const CHILD = 'agent:ada:subagent:1f2e3d4c-aaaa';
let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'mind-helpers-'));
  await mkdir(join(home, 'agents', 'ada'), { recursive: true });
  await writeFile(join(home, 'agents', 'ada', 'AGENTS.md'), '');
});

/** The plugin as the Gateway loads it, with its hooks and a helper that said `report`. */
function load(report: string) {
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
  const messages = [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'text', text: report }] }];
  const queued: { sessionKey: string; text: string }[] = [];
  const session = { workflow: { enqueueNextTurnInjection: async (i: { sessionKey: string; text: string }) => void queued.push(i) } };
  const api = { session, pluginConfig: { mindHome: home, mindCli: '/x' }, registerTool: () => undefined, on: (name: string, fn: never) => void hooks.set(name, fn), runtime: { subagent: { getSessionMessages: async () => ({ messages }) } } };
  entry.register(api as never);
  return Object.assign((name: string, event: unknown, ctx: unknown = {}) => hooks.get(name)!(event, ctx), { queued });
}

describe('a helper for some work', () => {
  it('must name the work when a chat starts it, and only then', async () => {
    expect(splitLabel('Gmail: archive promotions')).toEqual({ work: 'gmail', what: 'archive promotions' });
    expect(splitLabel('Research: grinders')).toBeUndefined();
    expect(await beforeSpawn(home, CHAT, { task: 'x' })).toMatchObject({ block: true, blockReason: expect.stringContaining('label') });
    for (const other of [CHILD, 'agent:ada:schedule-ada-brief', 'agent:main:main', undefined]) expect(await beforeSpawn(home, other, { task: 'x' }), other).toBeUndefined();
  });

  it('leaves its report behind, and the next helper on that work starts with it', async () => {
    const run = load('Archived 40 promotions. Two need a yes.');
    const label = 'gmail: archive promotions';
    expect(await run('before_tool_call', { toolName: 'sessions_spawn', params: { task: 'Archive.', label } }, { sessionKey: CHAT })).toEqual({ params: { task: 'Archive.', label, cleanup: 'delete' } });
    await run('subagent_spawned', { childSessionKey: CHILD, label });
    await run('subagent_progress', { phase: 'ended', childSessionKey: CHILD, outcome: 'ok' });
    // By now OpenClaw has archived the session, so this must not record it a second time without its report.
    await run('subagent_ended', { targetSessionKey: CHILD, outcome: 'ok' });
    expect((await readWorkNotes(home, 'ada', 'gmail'))?.entries).toMatchObject([{ ref: 'helper 1f2e3d4c', title: 'archive promotions', outcome: 'done', text: 'Archived 40 promotions. Two need a yes.' }]);

    const next = (await beforeSpawn(home, CHAT, { task: 'Finish it.', label: 'Gmail: finish' })) as { params: { task: string } };
    expect(next.params.task).toMatch(/^Finish it\./);
    expect(next.params.task).toContain('Two need a yes.');
    const other = (await beforeSpawn(home, CHAT, { task: 'Look.', label: 'travel: flights' })) as { params: { task: string } };
    expect(other.params.task).toBe('Look.');
  });

  it('hands its report to the chat that started it, once, for its next turn', async () => {
    const run = load('Both sites are registered.');
    await run('subagent_spawned', { childSessionKey: CHILD, label: 'website: check registration' }, { requesterSessionKey: CHAT });
    // The two events can overlap.
    await Promise.all([run('subagent_progress', { phase: 'ended', childSessionKey: CHILD, outcome: 'ok' }), run('subagent_ended', { targetSessionKey: CHILD, outcome: 'ok' })]);
    await run('subagent_ended', { targetSessionKey: CHILD, outcome: 'ok' });
    expect(run.queued).toMatchObject([{ sessionKey: CHAT, text: expect.stringMatching(/website: check registration[^]*Both sites are registered\.$/) }]);
    expect((await readWorkNotes(home, 'ada', 'website'))?.entries).toHaveLength(1);
  });

  it('queues nothing for a scheduled turn or another agent', async () => {
    for (const requesterSessionKey of ['agent:ada:schedule-ada-brief', CHILD, 'agent:main:main', undefined]) {
      const run = load('Done.');
      await run('subagent_spawned', { childSessionKey: CHILD, label: 'website: look' }, { requesterSessionKey });
      await run('subagent_ended', { targetSessionKey: CHILD, outcome: 'ok' });
      expect(run.queued, String(requesterSessionKey)).toEqual([]);
    }
  });

  it('always tells the user, so a result cannot be returned to the chat alone', async () => {
    const call = { task: 'x', label: 'website: look', completionTarget: 'parent' };
    const { params } = (await beforeSpawn(home, CHAT, call)) as { params: object };
    // OpenClaw merges a hook's parameters over the call's own.
    expect({ ...call, ...params }.completionTarget).toBeUndefined();
  });

  it('keeps its session when the user talks to it directly', async () => {
    expect(await beforeSpawn(home, CHAT, { task: 'x', label: 'a: b', thread: true })).toEqual({ params: { task: 'x', label: 'a: b', thread: true } });
  });
});

describe('mind_work', () => {
  it('lists, reads and updates one work at a time', async () => {
    expect(await work(home, {}, 'ada')).toEqual({ work: [] });
    expect(await work(home, { work: 'Gmail', stands: 'Social is open.' }, 'ada')).toMatchObject({ work: 'gmail', stands: 'Social is open.' });
    expect(await work(home, {}, 'ada')).toEqual({ work: ['gmail'] });
    expect(await work(home, { work: 'gmial' }, 'ada')).toMatchObject({ message: expect.stringContaining('gmail') });
    await expect(work(home, { stands: 'x' }, 'ada')).rejects.toThrow(/name the work/);
    await expect(work(home, {}, undefined)).rejects.toThrow(/orchestrator/);
  });
});
