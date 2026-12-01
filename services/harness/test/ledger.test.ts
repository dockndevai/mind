import { describe, expect, it } from 'vitest';
import { ledgerEntries, outcomeFor } from '../src/ledger.js';
import { agent, job } from './helpers.js';

const park = (kind: string, from: string) => ({ at: '2026-12-02T10:00:00.000Z', from, to: 'need_human', event: 'outputs_missing', note: `${kind}: x` }) as never;

describe('ledger outcomes', () => {
  it('failed when the process failed or vanished', () => {
    expect(outcomeFor(agent({ status: 'failed' }), job())).toBe('failed');
    expect(outcomeFor(agent({ status: 'lost' }), job())).toBe('failed');
  });
  it('plan_rejected for a planner whose plan was failed, even if a later plan passed', () => {
    expect(outcomeFor(agent({ status: 'done' }), job({ planRejections: 1 }))).toBe('plan_rejected');
    expect(outcomeFor(agent({ status: 'done', id: 'plan-reviewer', role: 'plan-reviewer', phase: 'plan_review' }), job({ planRejections: 1 }))).toBe('completed');
  });
  it('escalated when the user was asked in the agent\'s phase or the user stopped it', () => {
    const b = agent({ id: 'builder', role: 'builder', phase: 'build', status: 'done' });
    expect(outcomeFor(b, job({ history: [park('agent_question', 'build')] }))).toBe('escalated');
    expect(outcomeFor(agent({ status: 'stopped' }), job())).toBe('escalated');
    expect(outcomeFor(b, job({ history: [park('agent_question', 'plan')] }))).toBe('completed');
  });
  it('a plan-first hold is not an escalation', () => {
    expect(outcomeFor(agent({ id: 'plan-reviewer', role: 'plan-reviewer', phase: 'plan_review', status: 'done' }), job({ history: [park('plan_hold', 'plan_review')] }))).toBe('completed');
  });
  it('files a helper under the id of the agent that filled the seat', () => {
    const entries = ledgerEntries(job({ agents: [agent({ id: 'rae', role: 'helper', kind: 'helper', phase: 'build', status: 'done', skills: ['research'], outputLines: 7 }), agent({ status: 'done' })] }), '2026-12-02T11:00:00.000Z');
    expect(entries.map((e) => [e.role, e.kind, e.skills, e.outputLines])).toEqual([['rae', 'helper', ['research'], 7], ['planner', 'phase', [], 0]]);
  });
});
