import { describe, expect, it } from 'vitest';
import { parseOfficeFeedMessage, parseOfficeSnapshot } from '../src/index.js';

const agent = { id: 'a1', name: 'Maren', kind: 'resident', status: 'working', since: '2026-12-02T10:00:00.000Z' };
const snapshot = { at: '2026-12-02T10:00:05.000Z', agents: [agent], jobs: [], source: 'demo' };

describe('parseOfficeSnapshot', () => {
  it('accepts a snapshot and keeps optional fields optional', () => {
    const r = parseOfficeSnapshot({ ...snapshot, agents: [{ ...agent, role: 'planner', activity: 'Reviewing plan', jobId: 'j1' }] });
    expect(r.ok && r.value.agents[0]?.activity).toBe('Reviewing plan');
    expect(parseOfficeSnapshot(snapshot).ok).toBe(true);
  });

  it.each([
    ['unknown status', { ...snapshot, agents: [{ ...agent, status: 'sleeping' }] }, /agents\.0\.status/],
    ['unknown source', { ...snapshot, source: 'jobs' }, /source/],
    ['bad timestamp', { ...snapshot, at: 'yesterday' }, /at/],
    ['missing agents', { at: snapshot.at, jobs: [], source: 'demo' }, /agents/],
    ['empty id', { ...snapshot, agents: [{ ...agent, id: '' }] }, /agents\.0\.id/],
  ])('rejects %s with the failing path', (_n, input, message) => {
    const r = parseOfficeSnapshot(input);
    expect(!r.ok && r.errors.join('; ')).toMatch(message);
  });
});

describe('parseOfficeFeedMessage', () => {
  it('discriminates snapshot and unavailable messages', () => {
    expect(parseOfficeFeedMessage({ type: 'snapshot', snapshot }).ok).toBe(true);
    expect(parseOfficeFeedMessage({ type: 'unavailable', source: 'openclaw', message: 'Gateway is stopped' }).ok).toBe(true);
    expect(parseOfficeFeedMessage({ type: 'noise' }).ok).toBe(false);
  });
});
