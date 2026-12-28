import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UserEvent } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { createDispatcher, createFakeNotifier, RATE_WINDOW_MS, sentLog } from '../src/index.js';

const home = async (): Promise<string> => join(await realpath(await mkdtemp(join(tmpdir(), 'mind-notify-'))), 'mind-home');
/** A clock that moves only when told to. */
const clock = (start = Date.UTC(2026, 11, 2, 9, 0)) => {
  let t = start;
  return { now: (): Date => new Date(t), advance: (ms: number): void => void (t += ms) };
};

const about = (job: string, at: string) => ({ job, title: `Title of ${job}`, at });
const parked = (job: string, at = '2026-12-02T09:00:00.000Z'): UserEvent => ({ type: 'parked', kind: 'agent_failed', from: 'build', reason: 'builder exited with code 1', missing: [], ...about(job, at) });

describe('what the notifier is told about a message', () => {
  const spy = () => {
    const calls: Array<{ text: string; about: unknown }> = [];
    return { calls, id: 'spy', send: async (text: string, about?: unknown) => void calls.push({ text, about }) };
  };

  it('names the job and the kind, so the notice can go through the orchestrator that started the job', async () => {
    const notifier = spy();
    const d = createDispatcher({ home: await home(), notifier });
    await d.notify(parked('j1'));
    expect(notifier.calls.map((c) => c.about)).toEqual([{ job: 'j1', kind: 'parked' }]);
  });

  it('names the request of an approval, and no job when no job asked', async () => {
    const notifier = spy();
    const d = createDispatcher({ home: await home(), notifier });
    await d.notify({ type: 'approval', id: 'ap_1a2b3c4d', role: 'builder', action: 'x', reason: 'x is not on the list.', at: '2026-12-02T09:00:00.000Z' });
    expect(notifier.calls.map((c) => c.about)).toEqual([{ approval: 'ap_1a2b3c4d', kind: 'approval' }]);
  });
});

describe('several events in one message', () => {
  const done = (job: string, outcome = 'All fixed.'): UserEvent => ({ type: 'done', outcome, branch: 'main', costUsd: 0.5, ...about(job, '2026-12-02T09:00:00.000Z') });
  const ask = (n: number, action = 'npm audit'): UserEvent => ({ type: 'approval', id: `ap_0000000${n}`, job: `j${n}`, role: 'executor', action, also: ['npm audit fix'], reason: 'npm is not on the list.', at: '2026-12-02T09:00:00.000Z' });

  it('tells endings once, with a line each and the whole cost', async () => {
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier });
    expect((await d.notifyTogether([done('j1'), done('j2', 'Not done, npm was refused.')])).delivery).toBe('sent');
    expect(notifier.sent).toEqual(['2 jobs ended. Cost $1 in all.\n- "Title of j1": All fixed. Not pushed, on main.\n- "Title of j2": Not done, npm was refused. Not pushed, on main.']);
    expect((await d.notify(done('j1'))).delivery).toBe('duplicate');
    expect((await d.notifyTogether([done('j1'), done('j2')])).delivery).toBe('duplicate');
    expect(notifier.sent).toHaveLength(1);
  });

  it('asks once for jobs that want the same commands, and names every request to the orchestrator', async () => {
    const calls: Array<{ text: string; about: unknown }> = [];
    const d = createDispatcher({ home: await home(), notifier: { id: 'spy', send: async (text, a) => void calls.push({ text, about: a }) } });
    await d.notifyTogether([ask(1), ask(2), ask(3, 'npm ls')]);
    expect(calls).toEqual([
      {
        text: '⏸ 3 jobs need your OK to run commands:\n- 2 jobs: npm audit; npm audit fix\n- 1 job: npm ls; npm audit fix\nReply "yes" or "no" for all of them.',
        about: { job: 'j1', kind: 'approval', approvals: [1, 2, 3].map((n) => ({ job: `j${n}`, approval: `ap_0000000${n}` })) },
      },
    ]);
  });

  it('records nothing when the send fails, so all of them are told later', async () => {
    const notifier = createFakeNotifier({ failures: 1 });
    const d = createDispatcher({ home: await home(), notifier });
    expect((await d.notifyTogether([done('j1'), done('j2')])).delivery).toBe('failed');
    expect(await d.unsent([done('j1'), done('j2')])).toHaveLength(2);
  });
});

describe('the dispatcher', () => {
  it('sends an event once, as the formatter wrote it', async () => {
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier });
    const r = await d.notify(parked('j1'));
    expect(r.delivery).toBe('sent');
    expect(notifier.sent).toEqual([r.text]);
    expect(r.text).toContain('"Title of j1"');
  });

  it('skips an event whose key it already sent, even from another dispatcher and even after the window', async () => {
    const h = await home();
    const c = clock();
    const notifier = createFakeNotifier();
    const first = createDispatcher({ home: h, notifier, now: c.now });
    expect((await first.notify(parked('j1'))).delivery).toBe('sent');
    c.advance(RATE_WINDOW_MS * 6);
    const second = createDispatcher({ home: h, notifier, now: c.now });
    expect((await second.notify(parked('j1'))).delivery).toBe('duplicate');
    expect(notifier.sent).toHaveLength(1);
  });

  it('allows one message per job per kind in ten minutes, and the next kind or job is not held back', async () => {
    const c = clock();
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier, now: c.now });
    expect((await d.notify(parked('j1', '2026-12-02T09:00:00.000Z'))).delivery).toBe('sent');
    c.advance(5 * 60_000);
    expect((await d.notify(parked('j1', '2026-12-02T09:05:00.000Z'))).delivery).toBe('rate_limited');
    expect((await d.notify(parked('j2', '2026-12-02T09:05:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify({ type: 'stalled', phase: 'build', minutes: 90, ...about('j1', '2026-12-02T08:00:00.000Z') })).delivery).toBe('sent');
    expect(notifier.sent).toHaveLength(3);
  });

  it('lets the same kind through again once ten minutes have passed', async () => {
    const c = clock();
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier, now: c.now });
    await d.notify(parked('j1', '2026-12-02T09:00:00.000Z'));
    c.advance(RATE_WINDOW_MS - 1);
    expect((await d.notify(parked('j1', '2026-12-02T09:09:00.000Z'))).delivery).toBe('rate_limited');
    c.advance(2);
    expect((await d.notify(parked('j1', '2026-12-02T09:09:00.000Z'))).delivery).toBe('sent');
  });

  it('does not count a rate-limited event as sent, so a later sweep can still deliver it', async () => {
    const c = clock();
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier, now: c.now });
    await d.notify(parked('j1', '2026-12-02T09:00:00.000Z'));
    const later = parked('j1', '2026-12-02T09:03:00.000Z');
    expect((await d.notify(later)).delivery).toBe('rate_limited');
    c.advance(RATE_WINDOW_MS + 1);
    expect((await d.notify(later)).delivery).toBe('sent');
  });

  it('leaves no record of a send that failed, so the next attempt sends it', async () => {
    const h = await home();
    const notifier = createFakeNotifier({ failures: 1 });
    const d = createDispatcher({ home: h, notifier });
    const failed = await d.notify(parked('j1'));
    expect(failed).toMatchObject({ delivery: 'failed', error: expect.stringContaining('told to fail') });
    expect(await readFile(sentLog(h), 'utf8').catch(() => '')).toBe('');
    expect((await d.notify(parked('j1'))).delivery).toBe('sent');
    expect(notifier.sent).toHaveLength(1);
  });

  it('sends once when two dispatchers race on the same event', async () => {
    const h = await home();
    const notifier = createFakeNotifier();
    const results = await Promise.all([1, 2, 3, 4].map(() => createDispatcher({ home: h, notifier }).notify(parked('j1'))));
    expect(results.filter((r) => r.delivery === 'sent')).toHaveLength(1);
    expect(notifier.sent).toHaveLength(1);
  });

  it('keeps approvals with no job in one bucket per kind', async () => {
    const c = clock();
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier, now: c.now });
    const approval = (id: string): UserEvent => ({ type: 'approval', id, role: 'persona', action: 'x', reason: 'x is not on the list.', at: '2026-12-02T09:00:00.000Z' });
    expect((await d.notify(approval('ap_1'))).delivery).toBe('sent');
    expect((await d.notify(approval('ap_1'))).delivery).toBe('duplicate');
    expect((await d.notify(approval('ap_2'))).delivery).toBe('rate_limited');
  });
});

describe('progress notices', () => {
  const checkpoint = (at: string): UserEvent => ({ type: 'checkpoint', milestone: 'The build is done.', from: 'build', to: 'review', elapsedMinutes: 5, costUsd: 0, ...about('j1', at) });

  it('sends every checkpoint of a job, however close together, and each only once', async () => {
    const c = clock();
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier, now: c.now });
    expect((await d.notify(checkpoint('2026-12-02T09:00:00.000Z'))).delivery).toBe('sent');
    c.advance(60_000);
    expect((await d.notify(checkpoint('2026-12-02T09:01:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify(checkpoint('2026-12-02T09:01:00.000Z'))).delivery).toBe('duplicate');
    expect(notifier.sent).toHaveLength(2);
  });

  it('sends digests through the job that names the orchestrator, and does not hold the next one back', async () => {
    const notifier = { calls: [] as unknown[], id: 'spy', send: async (_t: string, about?: unknown) => void notifier.calls.push(about) };
    const d = createDispatcher({ home: await home(), notifier });
    const digest = (at: string): UserEvent => ({ type: 'digest', job: 'j1', jobs: [{ job: 'j1', title: 'T', phase: 'build', elapsedMinutes: 1, costUsd: 0, waitingOn: 'builder', needsUser: false }], at });
    expect((await d.notify(digest('2026-12-02T09:30:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify(digest('2026-12-02T09:35:00.000Z'))).delivery).toBe('sent');
    expect(notifier.calls).toEqual([{ job: 'j1', kind: 'digest' }, { job: 'j1', kind: 'digest' }]);
  });

  it('holds back a second blocked notice about the same job inside ten minutes, so a chatty agent cannot flood the user', async () => {
    const c = clock();
    const d = createDispatcher({ home: await home(), notifier: createFakeNotifier(), now: c.now });
    const blocked = (at: string): UserEvent => ({ type: 'blocked', agent: 'builder', text: 'stuck', ...about('j1', at) });
    expect((await d.notify(blocked('2026-12-02T09:00:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify(blocked('2026-12-02T09:02:00.000Z'))).delivery).toBe('rate_limited');
  });
});

describe('the fake notifier', () => {
  it('records to a file as well when given one', async () => {
    const dir = await home();
    const file = join(dir, 'out', 'sent.jsonl');
    const n = createFakeNotifier({ file });
    await n.send('one');
    await n.send('two\nlines');
    const lines = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { text: string });
    expect(lines.map((l) => l.text)).toEqual(['one', 'two\nlines']);
    expect(n.sent).toEqual(['one', 'two\nlines']);
  });
});

describe('system steward notices', () => {
  const alert = (check: string, at: string): UserEvent => ({ type: 'ops_alert', check, title: check, status: 'fail', detail: 'broken', at });
  it('are not held back by the ten-minute window, because each check is its own subject, and each is sent once', async () => {
    const notifier = createFakeNotifier();
    const d = createDispatcher({ home: await home(), notifier });
    expect((await d.notify(alert('gateway', '2026-12-05T08:00:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify(alert('disk', '2026-12-05T08:01:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify(alert('gateway', '2026-12-05T08:00:00.000Z'))).delivery).toBe('duplicate');
    // The same check breaking again later is a new occurrence.
    expect((await d.notify(alert('gateway', '2026-12-05T09:00:00.000Z'))).delivery).toBe('sent');
    expect((await d.notify({ type: 'ops_report', date: '2026-12-05', jobs: { done: [], cancelled: 0, failed: [] }, spend: { yesterdayUsd: 0, capUsd: 30, weekUsd: 0 }, waiting: { jobs: [], approvals: [], triage: [] }, schedules: [], at: '2026-12-05T08:05:00.000Z' })).delivery).toBe('sent');
    expect((await d.notify({ type: 'ops_report', date: '2026-12-05', jobs: { done: [], cancelled: 0, failed: [] }, spend: { yesterdayUsd: 0, capUsd: 30, weekUsd: 0 }, waiting: { jobs: [], approvals: [], triage: [] }, schedules: [], at: '2026-12-05T08:06:00.000Z' })).delivery).toBe('duplicate');
    expect(notifier.sent).toHaveLength(4);
  });
});
