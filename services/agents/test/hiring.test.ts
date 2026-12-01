import type { SeatSpec } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { AgentsNeededError, fillSeats, parseAgentsNeeded, renderSeatDecisions } from '../src/index.js';
import { entry, resident } from './helpers.js';

const plan = (section: string): string => `# Plan\n\n## Goal\nx\n\n## Agents needed\n${section}\n\n## Out of scope\n- nothing\n`;
const seat = (id: string, skills: string[], over: Partial<SeatSpec> = {}): SeatSpec => ({ id, skills, tools: [], tier: 'low', scope: 'phase', ...over });

describe('parseAgentsNeeded', () => {
  it('reads every field and applies defaults', () => {
    const seats = parseAgentsNeeded(
      plan('- e2e-scout: skills=Playwright,testing tools=browser tier=mid model=sonnet scope=job feeds=builder\n- docs-scribe: skills=documentation'),
    );
    expect(seats).toEqual([
      { id: 'e2e-scout', skills: ['playwright', 'testing'], tools: ['browser'], tier: 'mid', model: 'sonnet', scope: 'job', feeds: 'builder' },
      { id: 'docs-scribe', skills: ['documentation'], tools: [], tier: 'low', scope: 'phase' },
    ]);
  });

  it('accepts none as no helpers', () => {
    expect(parseAgentsNeeded(plan('- none'))).toEqual([]);
  });

  it('accepts four seats and rejects five with the limit named', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `- h${i}: skills=a`).join('\n');
    expect(parseAgentsNeeded(plan(lines(4)))).toHaveLength(4);
    expect(() => parseAgentsNeeded(plan(lines(5)))).toThrow(/5 helpers and the limit is 4/);
  });

  it('reports a bad tier, an unknown key and a missing skills list together, with line numbers', () => {
    const run = () => parseAgentsNeeded(plan('- a: skills=x tier=huge\n- b: skills=x colour=red\n- c: tier=low'));
    expect(run).toThrow(AgentsNeededError);
    try {
      run();
    } catch (e) {
      const { problems } = e as AgentsNeededError;
      expect(problems).toHaveLength(3);
      expect(problems[0]).toMatch(/line 7 \(a\): tier/);
      expect(problems[1]).toMatch(/line 8 \(b\): "colour=red"/);
      expect(problems[2]).toMatch(/line 9 \(c\): skills/);
    }
  });

  it('rejects duplicate seat ids and feeds other than builder', () => {
    expect(() => parseAgentsNeeded(plan('- a: skills=x\n- a: skills=y'))).toThrow(/unique: a/);
    expect(() => parseAgentsNeeded(plan('- a: skills=x feeds=reviewer'))).toThrow(/feeds/);
  });

  it('fails when the section is missing, and ignores an example inside a code fence', () => {
    expect(() => parseAgentsNeeded('# Plan\n\n## Goal\nx\n')).toThrow(/no "## Agents needed" section/);
    expect(() => parseAgentsNeeded('# Plan\n\n```\n## Agents needed\n- a: skills=x\n```\n')).toThrow(/no "## Agents needed" section/);
  });
});

describe('fillSeats', () => {
  it('prefers the resident with the better recent record, then the more recent one', () => {
    const sam = resident('sam', ['sql']);
    const kim = resident('kim', ['sql']);
    const lou = resident('lou', ['sql']);
    const ledger = [
      entry({ role: 'sam', skills: ['sql'], outcome: 'failed' }),
      entry({ role: 'sam', skills: ['sql'] }),
      entry({ role: 'kim', skills: ['sql'] }),
      entry({ role: 'kim', skills: ['sql'] }),
      entry({ role: 'lou', skills: ['sql'] }),
      entry({ role: 'lou', skills: ['sql'] }),
    ];
    const [d] = fillSeats('j1', [seat('db', ['sql'])], [sam, kim, lou], ledger);
    expect(d?.agent).toMatchObject({ kind: 'resident', id: 'lou' });
    expect(d?.reason).toBe('resident lou covers sql; 2/2 recent jobs completed on sql, latest 2026-12-02');
  });

  it('counts only entries that share the seat skills', () => {
    const sam = resident('sam', ['sql', 'css']);
    const kim = resident('kim', ['sql', 'css']);
    const ledger = [entry({ role: 'sam', skills: ['css'], outcome: 'failed' }), entry({ role: 'sam', skills: ['css'], outcome: 'failed' }), entry({ role: 'kim', skills: ['sql'] })];
    const [d] = fillSeats('j', [seat('db', ['sql'])], [sam, kim], ledger);
    expect(d?.agent.id).toBe('kim');
  });

  it('falls back to a temporary hire built from the seat when no resident covers the skills', () => {
    const [d] = fillSeats('j7', [seat('scribe', ['documentation', 'sql'], { tier: 'high', model: 'opus', scope: 'job' })], [resident('sam', ['documentation'])], []);
    expect(d?.agent).toEqual({ id: 'hire-scribe', jobId: 'j7', skills: ['documentation', 'sql'], tier: 'high', model: 'opus', scope: 'job', kind: 'hire' });
    expect(d?.reason).toBe('temporary hire: no resident covers documentation,sql');
  });

  it('counts equipped library skills as coverage', () => {
    const [d] = fillSeats('j', [seat('x', ['triage'])], [resident('sam', [], { equipped: ['triage'] })], []);
    expect(d?.agent.id).toBe('sam');
  });

  it('never uses a resident twice in one job', () => {
    const sam = resident('sam', ['sql']);
    const decisions = fillSeats('j', [seat('a', ['sql']), seat('b', ['sql'])], [sam], []);
    expect(decisions.map((d) => d.agent.id)).toEqual(['sam', 'hire-b']);
    expect(decisions[1]?.reason).toMatch(/fills another seat/);
  });

  it('gives the only fitting resident to the seat that needs them, whatever the seat order', () => {
    const sam = resident('sam', ['sql', 'css']);
    const kim = resident('kim', ['css']);
    const decisions = fillSeats('j', [seat('styles', ['css']), seat('db', ['sql'])], [kim, sam].reverse(), [entry({ role: 'kim', skills: ['css'] }), entry({ role: 'sam', skills: ['css'] })]);
    expect(decisions.map((d) => [d.seat.id, d.agent.id])).toEqual([
      ['styles', 'kim'],
      ['db', 'sam'],
    ]);
  });

  it('hires instead of a resident who keeps failing on these skills', () => {
    const sam = resident('sam', ['sql']);
    const ledger = [1, 2, 3].map(() => entry({ role: 'sam', skills: ['sql'], outcome: 'escalated' }));
    const [d] = fillSeats('j', [seat('db', ['sql'])], [sam], ledger);
    expect(d?.agent.kind).toBe('hire');
    expect(d?.reason).toBe('temporary hire: sam failed 3 of 3 recent jobs on sql');
  });

  it('renders one line per seat', () => {
    const out = renderSeatDecisions(fillSeats('j', [seat('a', ['sql']), seat('b', ['css'])], [resident('sam', ['sql'])], []));
    expect(out.split('\n')).toEqual([
      'a: sam (resident sam covers sql; no record on these skills yet)',
      'b: hire-b (temporary hire: no resident covers css)',
    ]);
  });
});
