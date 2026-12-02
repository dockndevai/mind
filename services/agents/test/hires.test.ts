import type { AgentRecord, Job } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { openAgents } from '../src/index.js';
import { clock, tempHome } from './helpers.js';

const agent = (id: string, over: Partial<AgentRecord> = {}): AgentRecord =>
  ({ id, role: 'helper', kind: 'helper', phase: 'build', tier: 'low', model: 'm', scope: 'phase', skills: ['css'], skillsUsed: [], resident: false, status: 'done', attempts: 1, branch: `b/${id}`, worktree: `/w/${id}`, ...over }) as AgentRecord;

const job = (phase: Job['phase'], agents: AgentRecord[]): Pick<Job, 'id' | 'phase' | 'agents'> => ({ id: 'job-1', phase, agents });

const team = [agent('hire-ui'), agent('hire-docs', { scope: 'job' }), agent('ana', { resident: true }), agent('builder', { kind: 'phase', role: 'builder' })];

describe('ending temporary hires', () => {
  it('ends phase-scoped hires when the job leaves their phase, and keeps job-scoped ones', async () => {
    const agents = openAgents(await tempHome(), clock());
    const ended = await agents.endHires({ phase: 'build' }, job('test', team));
    expect(ended.map((h) => h.id)).toEqual(['hire-ui']);
    expect(ended[0]).toMatchObject({ jobId: 'job-1', scope: 'phase', endedBy: 'phase', endedAtPhase: 'build', skills: ['css'] });
  });

  it('ends every hire, and no resident or phase agent, when the job ends', async () => {
    const agents = openAgents(await tempHome(), clock());
    for (const end of ['done', 'cancelled'] as const) {
      const fresh = openAgents(await tempHome(), clock());
      const ended = await fresh.endHires({ phase: 'review' }, job(end, team));
      expect(ended.map((h) => h.id).sort()).toEqual(['hire-docs', 'hire-ui']);
      expect(ended.every((h) => h.endedBy === 'job' && h.endedAtPhase === end)).toBe(true);
    }
    expect(await agents.endedHires()).toEqual([]);
  });

  it('does not end anything while the phase is unchanged or the job is parked for the user', async () => {
    const agents = openAgents(await tempHome(), clock());
    expect(await agents.endHires({ phase: 'build' }, job('build', team))).toEqual([]);
    expect(await agents.endHires({ phase: 'build' }, job('need_human', team))).toEqual([]);
    expect(await agents.endedHires()).toEqual([]);
  });

  it('files each hire once per job, however often it is called, and keeps the record', async () => {
    const agents = openAgents(await tempHome(), clock());
    await agents.endHires({ phase: 'build' }, job('test', team));
    expect(await agents.endHires({ phase: 'build' }, job('test', team))).toEqual([]);
    await agents.endHires({ phase: 'review' }, job('done', team));
    await agents.endHires({ phase: 'review' }, job('done', team));
    expect((await agents.endedHires()).map((h) => `${h.id}:${h.endedBy}`)).toEqual(['hire-ui:phase', 'hire-docs:job']);
  });
});
