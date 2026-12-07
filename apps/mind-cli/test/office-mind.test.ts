import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OFFICE_EVERYONE, OFFICE_USER_ID, parseOfficeSnapshot, type AgentRecord, type Job, type Message } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { mergeSources, mapJobs, readTeamTalk } from '../src/office/sources/mind.js';
import { sourceRegistry } from '../src/office/sources/index.js';
import type { OfficeSource } from '../src/office/source.js';
import { OfficeSourceUnavailable } from '../src/office/source.js';
import { FakeOpenClaw } from './fake-openclaw.js';

const T0 = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString();

const agent = (over: Partial<AgentRecord>): AgentRecord => ({
  id: 'planner', role: 'planner', kind: 'phase', phase: 'plan', tier: 'high', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'running', attempts: 1, branch: 'b', worktree: '/w', startedAt: iso(0), ...over,
});
const job = (over: Partial<Job>): Job => ({
  id: 'j1', type: 'feature', project: 'p', title: 'Add export', tags: [], phase: 'plan', planRounds: 0, planRejections: 0, planFirst: false, runner: 'stub', repo: '/r', baseRef: 'abc', createdAt: iso(0), updatedAt: iso(0), agents: [], history: [], ...over,
});

describe('mapJobs', () => {
  it('shows a running agent as working, with its job on the whiteboard', () => {
    const snap = mapJobs([job({ agents: [agent({})] })], T0 + 5000);
    expect(snap.source).toBe('mind');
    expect(snap.agents).toEqual([{ id: 'j1/planner', name: 'Planner', role: 'Planner', kind: 'resident', status: 'working', activity: 'planner in plan: Add export', jobId: 'j1', since: iso(0) }]);
    expect(snap.jobs).toEqual([{ id: 'j1', title: 'Add export', phase: 'plan' }]);
    expect(parseOfficeSnapshot(snap).ok).toBe(true);
  });

  it('seats a temporary hire as a hire, and a stood-by helper as idle', () => {
    const hire = agent({ id: 'hire-e2e-scout', role: 'helper', kind: 'helper', phase: 'build' });
    const standing = agent({ id: 'hire-docs', role: 'helper', kind: 'helper', phase: 'build', status: 'standing', endedAt: iso(3) });
    const snap = mapJobs([job({ phase: 'build', agents: [hire, standing] })], T0 + 5000);
    expect(snap.agents).toMatchObject([{ name: 'E2e scout', kind: 'hire', role: 'Temporary hire', status: 'working' }, { name: 'Docs', kind: 'hire', status: 'idle' }]);
  });

  it('lets an agent that just finished linger as done, then leave', () => {
    const done = agent({ status: 'done', endedAt: iso(10) });
    expect(mapJobs([job({ agents: [done] })], T0 + 11_000).agents).toMatchObject([{ status: 'done' }]);
    expect(mapJobs([job({ agents: [done] })], T0 + 20_000).agents).toEqual([]);
  });

  it('shows the agent a parked job waits on as waiting for the user, with the reason', () => {
    const j = job({ phase: 'need_human', park: { from: 'build', kind: 'agent_question', reason: 'Which database?', missing: [], asker: 'builder' }, agents: [agent({ id: 'builder', role: 'builder', phase: 'build', status: 'done', endedAt: iso(1) })] });
    const snap = mapJobs([j], T0 + 600_000);
    expect(snap.agents).toMatchObject([{ id: 'j1/builder', status: 'waiting-human', activity: 'Which database?' }]);
    expect(snap.jobs[0]?.phase).toBe('needs you');
  });

  it('puts what a job has cost so far on the whiteboard, and nothing for a job that has cost nothing', () => {
    const spent = job({ id: 'a', agents: [agent({ costUsd: 0.25 }), agent({ id: 'reviewer', role: 'reviewer', costUsd: 0.5 })] });
    const snap = mapJobs([spent, job({ id: 'b', title: 'Free' })], T0 + 1000);
    expect(snap.jobs).toEqual([
      { id: 'a', title: 'Add export', phase: 'plan', costUsd: 0.75 },
      { id: 'b', title: 'Free', phase: 'plan' },
    ]);
    expect(parseOfficeSnapshot(snap).ok).toBe(true);
  });

  it('keeps ended jobs and queued jobs out of the office, listing only queued and live jobs on the board', () => {
    const snap = mapJobs([job({ id: 'a', phase: 'done', agents: [agent({ status: 'done', endedAt: iso(1) })] }), job({ id: 'b', phase: 'queued' }), job({ id: 'c', phase: 'cancelled' })], T0 + 1000);
    expect(snap.agents).toEqual([]);
    expect(snap.jobs).toEqual([{ id: 'b', title: 'Add export', phase: 'queued' }]);
  });

  it('shows two agents of one role on different jobs as different people', () => {
    const snap = mapJobs([job({ id: 'a', agents: [agent({})] }), job({ id: 'b', agents: [agent({})] })], T0);
    expect(snap.agents.map((a) => a.id)).toEqual(['a/planner', 'b/planner']);
  });
});

describe('mapJobs: work passing between agents', () => {
  const move = (from: Job['phase'], to: Job['phase'], at: number) => ({ at: iso(at), from, to, event: 'x' });
  const planner = agent({ status: 'done', endedAt: iso(10) });
  const planReviewer = agent({ id: 'plan-reviewer', role: 'plan-reviewer', phase: 'plan_review', startedAt: iso(11) });
  const builder = agent({ id: 'builder', role: 'builder', phase: 'build', startedAt: iso(30) });
  const reviewer = agent({ id: 'reviewer', role: 'reviewer', phase: 'review', status: 'done', startedAt: iso(40), endedAt: iso(50) });

  it('shows a plan handed to its reviewer while the hand-off is recent, and not after', () => {
    const j = job({ phase: 'plan_review', agents: [planner, planReviewer], history: [move('plan', 'plan_review', 10)] });
    expect(mapJobs([j], T0 + 15_000).links).toEqual([{ id: `j1:${iso(10)}:plan>plan_review`, from: 'j1/planner', to: 'j1/plan-reviewer', kind: 'handoff', label: 'plan', at: iso(10) }]);
    expect(mapJobs([j], T0 + 600_000).links).toEqual([]);
    expect(parseOfficeSnapshot(mapJobs([j], T0 + 15_000)).ok).toBe(true);
  });

  it('shows work sent back by a reviewer as a review link, to the agent who redoes it', () => {
    const j = job({ phase: 'build', agents: [builder, reviewer], history: [move('build', 'review', 40), move('review', 'build', 50)] });
    expect(mapJobs([j], T0 + 52_000).links).toEqual([
      expect.objectContaining({ from: 'j1/builder', to: 'j1/reviewer', kind: 'handoff', label: 'build' }),
      expect.objectContaining({ from: 'j1/reviewer', to: 'j1/builder', kind: 'review', label: 'changes' }),
    ]);
  });

  it('links a helper to the builder it works for, while it runs', () => {
    const helper = agent({ id: 'hire-scout', role: 'helper', kind: 'helper', phase: 'build', feeds: 'builder' });
    const j = job({ phase: 'build', agents: [builder, helper] });
    expect(mapJobs([j], T0 + 600_000).links).toEqual([{ id: 'j1:hire-scout>builder', from: 'j1/hire-scout', to: 'j1/builder', kind: 'feeds', label: 'notes', at: iso(0) }]);
    expect(mapJobs([job({ phase: 'build', agents: [builder, { ...helper, status: 'done', endedAt: iso(5) }] })], T0 + 600_000).links).toEqual([]);
  });

  it('links an agent that waits on the user to the user, and the answer back to it', () => {
    const asking = job({ phase: 'need_human', updatedAt: iso(31), park: { from: 'build', kind: 'agent_question', reason: 'Which database?', missing: [], asker: 'builder' }, agents: [builder], history: [move('build', 'need_human', 31)] });
    expect(mapJobs([asking], T0 + 600_000).links).toEqual([{ id: `j1:asks:${iso(31)}`, from: 'j1/builder', to: OFFICE_USER_ID, kind: 'asks', label: 'question', at: iso(31) }]);
    const answered = job({ phase: 'build', agents: [builder], history: [move('build', 'need_human', 31), move('need_human', 'build', 40)] });
    expect(mapJobs([answered], T0 + 45_000).links).toEqual([expect.objectContaining({ from: OFFICE_USER_ID, to: 'j1/builder', kind: 'handoff', label: 'your answer' })]);
  });
});

describe('mergeSources', () => {
  const src = (id: 'mind' | 'openclaw', read: OfficeSource['read'], intervalMs = 1000): OfficeSource => ({ id, intervalMs, read });
  const own = mapJobs([job({ agents: [agent({})] })], T0);
  const other = { ...own, source: 'openclaw' as const, agents: [{ id: 'main', name: 'Banner', kind: 'resident' as const, status: 'idle' as const, since: iso(0) }], jobs: [] };

  it('adds OpenClaw agents after the job agents under the mind source id', async () => {
    const merged = mergeSources(src('mind', async () => own), src('openclaw', async () => other, 3000));
    const snap = await merged.read();
    expect(merged.id).toBe('mind');
    expect(merged.intervalMs).toBe(1000);
    expect(snap.source).toBe('mind');
    expect(snap.agents.map((a) => a.id)).toEqual(['j1/planner', 'main']);
    expect(snap.jobs).toEqual(own.jobs);
  });

  it('still shows the jobs when OpenClaw is down, and is unavailable when MIND jobs cannot be read', async () => {
    const down = src('openclaw', async () => {
      throw new OfficeSourceUnavailable('gateway down');
    });
    expect((await mergeSources(src('mind', async () => own), down).read()).agents.map((a) => a.id)).toEqual(['j1/planner']);
    const broken = src('mind', async () => {
      throw new OfficeSourceUnavailable('cannot read jobs');
    });
    await expect(mergeSources(broken, src('openclaw', async () => other)).read()).rejects.toThrow('cannot read jobs');
  });

  it('is registered next to openclaw and demo, and can leave OpenClaw out', async () => {
    const fake = new FakeOpenClaw();
    expect(Object.keys(sourceRegistry).sort()).toEqual(['demo', 'mind', 'openclaw']);
    const s = sourceRegistry.mind({ openclaw: fake, home: '/nonexistent-mind-home', withOpenclaw: false });
    expect(s.id).toBe('mind');
    expect((await s.read()).agents).toEqual([]);
  });
});

describe('team talk', () => {
  const msg = (over: Partial<Message> & Pick<Message, 'type' | 'payload'>): Message => ({ id: 'aaaaaaaaaaaa', from: 'builder', to: 'reviewer', jobId: 'j1', ts: iso(5), ...over }) as Message;

  it('shows chat between agents, posts to the team, progress, questions and answers, and leaves out the harness plumbing', () => {
    const talk = new Map([[
      'j1',
      [
        msg({ id: '000000000001', type: 'TeamChat', payload: { text: 'Can you check the export path?' } }),
        msg({ id: '000000000002', type: 'TeamChat', from: 'hire-scout', to: 'all', payload: { text: 'Two flaky tests, both in export.' } }),
        msg({ id: '000000000003', type: 'Progress', to: 'harness', payload: { status: 'working', text: 'Halfway through the store' } }),
        msg({ id: '000000000004', type: 'NeedHuman', to: 'harness', payload: { question: 'Migrate now or later?' } }),
        msg({ id: '000000000005', type: 'HumanAnswer', from: 'user', to: 'builder', payload: { answer: 'Now.' } }),
        msg({ id: '000000000006', type: 'Assign', from: 'harness', to: 'builder', payload: { phase: 'build', instructions: 'Go' } }),
      ],
    ]]);
    const snap = mapJobs([job({ phase: 'build', agents: [agent({ id: 'builder', role: 'builder', phase: 'build' })] })], T0 + 60_000, talk);
    expect(snap.messages).toEqual([
      { id: 'j1:000000000001', from: 'j1/builder', to: 'j1/reviewer', kind: 'chat', text: 'Can you check the export path?', jobId: 'j1', at: iso(5) },
      { id: 'j1:000000000002', from: 'j1/hire-scout', to: OFFICE_EVERYONE, kind: 'chat', text: 'Two flaky tests, both in export.', jobId: 'j1', at: iso(5) },
      { id: 'j1:000000000003', from: 'j1/builder', kind: 'progress', text: 'Halfway through the store', jobId: 'j1', at: iso(5) },
      { id: 'j1:000000000004', from: 'j1/builder', to: OFFICE_USER_ID, kind: 'question', text: 'Migrate now or later?', jobId: 'j1', at: iso(5) },
      { id: 'j1:000000000005', from: OFFICE_USER_ID, to: 'j1/builder', kind: 'answer', text: 'Now.', jobId: 'j1', at: iso(5) },
    ]);
    expect(parseOfficeSnapshot(snap).ok).toBe(true);
  });

  it('keeps only recent talk, the newest few per job, oldest first', () => {
    const many = Array.from({ length: 20 }, (_, i) => msg({ id: String(i).padStart(12, '0'), type: 'TeamChat', ts: iso(i * 10), payload: { text: `line ${i}` } }));
    const texts = mapJobs([job({ phase: 'build' })], T0 + 200_000, new Map([['j1', many]])).messages.map((m) => m.text);
    expect(texts).toEqual(Array.from({ length: 12 }, (_, i) => `line ${i + 8}`));
    expect(mapJobs([job({ phase: 'build' })], T0 + 3_600_000, new Map([['j1', many]])).messages).toEqual([]);
  });

  it('reads a job’s discussion and every inbox, and nothing when the job has no bus', async () => {
    const home = await mkdtemp(join(tmpdir(), 'office-talk-'));
    const a2a = join(home, 'state', 'jobs', 'j1', 'a2a');
    await mkdir(join(a2a, 'inbox'), { recursive: true });
    const line = (m: Message): string => `${JSON.stringify(m)}\n`;
    await writeFile(join(a2a, 'discussion.jsonl'), line(msg({ id: '000000000002', type: 'TeamChat', to: 'all', ts: iso(2), payload: { text: 'to all' } })));
    await writeFile(join(a2a, 'inbox', 'reviewer.jsonl'), line(msg({ id: '000000000001', type: 'TeamChat', ts: iso(1), payload: { text: 'to you' } })) + 'not json\n');
    expect((await readTeamTalk(home, 'j1')).map((m) => m.id)).toEqual(['000000000001', '000000000002']);
    expect(await readTeamTalk(home, 'nobody')).toEqual([]);
  });
});
