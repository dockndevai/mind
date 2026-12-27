import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRunners, openHarness, openSchedules, type ScheduleLaunchers } from '@openclaw-mind/harness';
import type { NoticeAbout, Notifier } from '@openclaw-mind/notify';
import { runSchedule, type ScheduleOptions, type SchedulePorts } from '../src/commands/schedule.js';
import { chooseRoute, type Route } from '../src/notify/orchestrator.js';
import { readTurn, scheduledTurnArgs, type AgentTurn, type AgentTurnResult } from '../src/openclaw/agent-turn.js';

async function setup(reply: AgentTurnResult | (() => AgentTurnResult) = { ok: true, text: 'Three pull requests need review.' }) {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-schedule-cli-'))), 'home');
  const out: string[] = [];
  const sent: { text: string; about: NoticeAbout | undefined }[] = [];
  const turns: AgentTurn[] = [];
  const launched = { command: [] as { name: string; args: string[] }[], agent: [] as string[] };
  const launch: ScheduleLaunchers = { agent: (id, slot) => void launched.agent.push(`${id}@${slot}`), command: (name, args) => void launched.command.push({ name, args }) };
  const notifier: Notifier = { id: 'test', send: async (text, about) => void sent.push({ text, about }) };
  const ports: SchedulePorts = {
    harness: () => openHarness({ home, runners: defaultRunners() }),
    launch,
    turn: async (t) => (turns.push(t), typeof reply === 'function' ? reply() : reply),
    notifier: async () => notifier,
  };
  const base = { home, args: [] as string[] };
  const run = (o: Partial<ScheduleOptions> & Pick<ScheduleOptions, 'action'>): Promise<number> => runSchedule({ ...base, ...o }, (l) => out.push(l), ports);
  const schedules = openSchedules({ home, harness: openHarness({ home, runners: defaultRunners() }), launch });
  return { home, out, sent, turns, launched, run, schedules };
}

const addAgent = (t: Awaited<ReturnType<typeof setup>>) => t.run({ action: 'add', cadence: 'weekdays 9:00', title: 'PR check-in', agent: 'sam', prompt: 'Which pull requests need review?', owner: 'bruce' });

describe('mind schedule add and list', () => {
  it('adds a schedule from flags, shows its next run, and lists it', async () => {
    const t = await setup();
    expect(await addAgent(t)).toBe(0);
    const [s] = await t.schedules.list();
    expect(s).toMatchObject({ title: 'PR check-in', cadence: 'weekdays 09:00', owner: 'bruce', createdBy: 'cli', enabled: true, action: { kind: 'agent', agentId: 'sam' } });
    expect(s?.nextRunAt).toBeDefined();
    t.out.length = 0;
    expect(await t.run({ action: 'list' })).toBe(0);
    expect(t.out.join('\n')).toContain('weekdays 09:00');
    expect(t.out.join('\n')).toContain('notices to bruce');
  });

  it('refuses an unknown command name, a bad cadence and flags of two kinds', async () => {
    const t = await setup();
    await expect(t.run({ action: 'add', cadence: 'daily 09:00', title: 'x', command: 'rm -rf ~', owner: 'bruce' })).rejects.toThrow(/Invalid schedule/);
    await expect(t.run({ action: 'add', cadence: 'every 5m', title: 'x', command: 'reflect', owner: 'bruce' })).rejects.toThrow(/more often than every 15 minutes/);
    await expect(t.run({ action: 'add', cadence: 'daily 09:00', title: 'x', command: 'reflect', agent: 'sam', owner: 'bruce' })).rejects.toThrow(/cannot be combined/);
    await expect(t.run({ action: 'add', cadence: 'daily 09:00', title: 'x', command: 'reflect', project: 'shop', owner: 'bruce' })).rejects.toThrow(/cannot be combined/);
    expect(await t.schedules.list()).toEqual([]);
  });

  it('pauses, resumes, runs a command now and removes', async () => {
    const t = await setup();
    await t.run({ action: 'add', cadence: 'daily 03:00', title: 'Nightly reflection', command: 'reflect', owner: 'bruce' });
    const id = (await t.schedules.list())[0]!.id;
    await t.run({ action: 'pause', args: [id] });
    expect((await t.schedules.list())[0]?.enabled).toBe(false);
    await t.run({ action: 'resume', args: [id] });
    expect(await t.run({ action: 'run', args: [id] })).toBe(0);
    expect(t.launched.command).toEqual([{ name: 'reflect', args: ['reflect'] }]);
    await t.run({ action: 'remove', args: [id] });
    expect(await t.schedules.list()).toEqual([]);
  });
});

describe('mind schedule exec (the agent action)', () => {
  it('runs one turn of the agent in its own session and sends the reply to the schedule\'s owner as a notice', async () => {
    const t = await setup();
    await addAgent(t);
    const id = (await t.schedules.list())[0]!.id;
    expect(await t.run({ action: 'exec', args: [id], slot: '2026-12-02T09:00:00.000Z' })).toBe(0);
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]).toMatchObject({ agentId: 'sam', sessionKey: `agent:sam:schedule-${id}` });
    expect(t.turns[0]?.message).toContain('Which pull requests need review?');
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.text).toContain('Three pull requests need review.');
    expect(t.sent[0]?.about).toMatchObject({ orchestrator: 'bruce', kind: 'schedule_notice' });
    expect((await t.schedules.list())[0]?.lastOutcome).toBe('ok: replied and told the owner');
    // The same slot reported twice is told once.
    await t.run({ action: 'exec', args: [id], slot: '2026-12-02T09:00:00.000Z' });
    expect(t.sent).toHaveLength(1);
  });

  it('sends nothing when the agent has nothing to report', async () => {
    const t = await setup({ ok: true, text: 'NOTHING_TO_REPORT' });
    await addAgent(t);
    const id = (await t.schedules.list())[0]!.id;
    expect(await t.run({ action: 'exec', args: [id], slot: '2026-12-02T09:00:00.000Z' })).toBe(0);
    expect(t.sent).toEqual([]);
    expect((await t.schedules.list())[0]?.lastOutcome).toBe('ok: nothing to report');
  });

  it('goes by the last line, so working notes before the verdict are not sent and news that mentions it is', async () => {
    const run = async (text: string): Promise<number> => {
      const t = await setup({ ok: true, text });
      await addAgent(t);
      await t.run({ action: 'exec', args: [(await t.schedules.list())[0]!.id], slot: '2026-12-02T09:00:00.000Z' });
      return t.sent.length;
    };
    expect(await run('No meetings today. Closing that tab, then Gmail.\n\nNOTHING_TO_REPORT\n')).toBe(0);
    expect(await run('NOTHING_TO_REPORT\n\nWait: the battery is at 4%.')).toBe(1);
    expect(await run('The last run said NOTHING_TO_REPORT, but a job failed.')).toBe(1);
  });

  it('tells the owner when the turn fails, and exits 1', async () => {
    const t = await setup({ ok: false, error: 'Unknown agent id "sam"' });
    await addAgent(t);
    const id = (await t.schedules.list())[0]!.id;
    expect(await t.run({ action: 'exec', args: [id], slot: '2026-12-02T09:00:00.000Z' })).toBe(1);
    expect(t.sent[0]?.text).toContain('failed: Unknown agent id "sam"');
    expect(t.sent[0]?.about?.orchestrator).toBe('bruce');
    expect((await t.schedules.list())[0]?.lastOutcome).toContain('failed: Unknown agent id');
  });

  it('tells a failure of an all-day schedule once a day, not at every slot', async () => {
    const t = await setup({ ok: false, error: 'gateway closed' });
    await t.run({ action: 'add', cadence: 'every 30m 08:45-21:45', title: 'Update', agent: 'sam', prompt: 'Update me', owner: 'bruce' });
    const id = (await t.schedules.list())[0]!.id;
    await t.run({ action: 'exec', args: [id], slot: '2026-12-02T09:15:00.000Z' });
    await t.run({ action: 'exec', args: [id], slot: '2026-12-02T09:45:00.000Z' });
    expect(t.sent).toHaveLength(1);
  });

  it('refuses a schedule that does not run an agent', async () => {
    const t = await setup();
    await t.run({ action: 'add', cadence: 'daily 03:00', title: 'Reflect', command: 'reflect', owner: 'bruce' });
    await expect(t.run({ action: 'exec', args: [(await t.schedules.list())[0]!.id], slot: '2026-12-02T09:00:00.000Z' })).rejects.toThrow(/does not run an agent/);
    expect(t.turns).toEqual([]);
  });
});

describe('routing a schedule notice', () => {
  const route = (id: string): Route => ({ orchestrator: { id, name: id, role: 'r', channel: 'whatsapp', model: 'anthropic/claude-sonnet-5-5' } as Route['orchestrator'], channel: 'whatsapp', account: id });
  it('goes to the orchestrator the notice names, not the first one', async () => {
    const routes = [route('banner'), route('bruce')];
    const noJob = async (): Promise<string | undefined> => undefined;
    expect((await chooseRoute(routes, noJob, { kind: 'schedule_notice', orchestrator: 'bruce' })).orchestrator.id).toBe('bruce');
    expect((await chooseRoute(routes, noJob, { kind: 'schedule_notice' })).orchestrator.id).toBe('banner');
  });
});

describe('the OpenClaw agent turn', () => {
  it('runs the agent without delivering anywhere', () => {
    const args = scheduledTurnArgs({ profile: 'p', agentId: 'sam', sessionKey: 'agent:sam:schedule-x', message: 'Do it' });
    expect(args).toEqual(['--profile', 'p', 'agent', '--agent', 'sam', '--session-key', 'agent:sam:schedule-x', '--message', 'Do it', '--json', '--timeout', '1200']);
    expect(args).not.toContain('--deliver');
  });

  it('reads the reply from the payloads and reports failures', () => {
    const ok = JSON.stringify({ status: 'ok', result: { payloads: [{ text: 'One' }, { text: 'Two' }] } });
    expect(readTurn({ stdout: `log line\n${ok}`, stderr: '', status: 0 })).toEqual({ ok: true, text: 'One\n\nTwo' });
    expect(readTurn({ stdout: JSON.stringify({ status: 'ok', result: {} }), stderr: '', status: 0 })).toEqual({ ok: true, text: '' });
    expect(readTurn({ stdout: '', stderr: 'boom', status: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('failed (1)') });
    expect(readTurn({ stdout: JSON.stringify({ status: 'error', summary: 'no model' }), stderr: '', status: 0 })).toMatchObject({ ok: false, error: expect.stringContaining('no model') });
    expect(readTurn({ stdout: '', stderr: '', status: 'missing' })).toMatchObject({ ok: false, error: expect.stringContaining('not on the PATH') });
    expect(readTurn({ stdout: 'garbage', stderr: '', status: 0 })).toMatchObject({ ok: false });
  });
});
