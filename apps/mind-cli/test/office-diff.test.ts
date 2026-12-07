import type { OfficeAgent, OfficeSnapshot } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { diffSnapshots } from '../src/office/web/diff.js';
import { initialPhase, transition, type Phase, type PhaseEvent } from '../src/office/web/machine.js';

const agent = (id: string, over: Partial<OfficeAgent> = {}): OfficeAgent => ({
  id, name: id, kind: 'resident', status: 'working', activity: 'Building', since: '2026-12-02T10:00:00.000Z', ...over,
});
const snap = (...agents: OfficeAgent[]): OfficeSnapshot => ({ at: '2026-12-02T10:00:05.000Z', agents, links: [], messages: [], jobs: [], source: 'demo' });

describe('diffSnapshots', () => {
  it('treats every agent in the first snapshot as an arrival', () => {
    expect(diffSnapshots(null, snap(agent('a'), agent('b'))).map((c) => c.kind)).toEqual(['arrive', 'arrive']);
  });

  it('reports a new id as an arrival and a missing id as a leave, leaves first', () => {
    const changes = diffSnapshots(snap(agent('a')), snap(agent('b')));
    expect(changes).toEqual([{ kind: 'leave', agentId: 'a' }, { kind: 'arrive', agent: agent('b') }]);
  });

  it('reports a status or activity change as an update and ignores identical agents', () => {
    const changes = diffSnapshots(snap(agent('a'), agent('b')), snap(agent('a', { status: 'waiting-human' }), agent('b')));
    expect(changes).toEqual([{ kind: 'update', agent: agent('a', { status: 'waiting-human' }) }]);
    expect(diffSnapshots(snap(agent('a')), snap(agent('a', { activity: 'Testing' })))).toHaveLength(1);
  });

  it('does not change the room when only the timestamp moves', () => {
    expect(diffSnapshots(snap(agent('a')), { ...snap(agent('a')), at: '2026-12-02T10:00:09.000Z' })).toEqual([]);
  });

  it('never lets an agent that is already done walk in', () => {
    expect(diffSnapshots(snap(), snap(agent('a', { status: 'done' })))).toEqual([]);
  });
});

const run = (start: Phase, ...events: PhaseEvent[]): Phase => events.reduce(transition, start);
const status = (s: OfficeAgent['status']): PhaseEvent => ({ kind: 'status', status: s });

describe('agent phase machine', () => {
  it('walks entering -> seated -> leaving -> gone', () => {
    const phase = run(initialPhase('working'), { kind: 'arrivedAtSeat' }, status('done'), { kind: 'reachedDoor' });
    expect(phase).toEqual({ kind: 'gone' });
  });

  it('seats the agent in the mood it ended up with while it was walking in', () => {
    expect(run(initialPhase('working'), status('waiting-human'), { kind: 'arrivedAtSeat' })).toEqual({ kind: 'seated', mood: 'waiting' });
  });

  it('follows status changes while seated', () => {
    expect(run({ kind: 'seated', mood: 'working' }, status('waiting-human'))).toEqual({ kind: 'seated', mood: 'waiting' });
    expect(run({ kind: 'seated', mood: 'waiting' }, status('idle'))).toEqual({ kind: 'seated', mood: 'idle' });
  });

  it('sends a seated agent out when it is removed from the snapshot', () => {
    expect(run({ kind: 'seated', mood: 'idle' }, { kind: 'removed' })).toEqual({ kind: 'leaving', rejoin: null });
  });

  it('leaves straight after sitting if it was removed while walking in', () => {
    expect(run(initialPhase('working'), { kind: 'removed' }, { kind: 'arrivedAtSeat' })).toEqual({ kind: 'leaving', rejoin: null });
  });

  it('turns an agent round at the door when it returns while leaving', () => {
    const phase = run({ kind: 'seated', mood: 'idle' }, status('done'), status('working'), { kind: 'reachedDoor' });
    expect(phase).toEqual({ kind: 'entering', then: 'working' });
  });

  it('ignores events that make no sense for the phase', () => {
    expect(run({ kind: 'seated', mood: 'idle' }, { kind: 'reachedDoor' }, { kind: 'arrivedAtSeat' })).toEqual({ kind: 'seated', mood: 'idle' });
    expect(run({ kind: 'gone' }, status('working'), { kind: 'arrivedAtSeat' })).toEqual({ kind: 'gone' });
  });
});
