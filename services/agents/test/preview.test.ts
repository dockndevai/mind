import { openMemory } from '@openclaw-mind/memory';
import { describe, expect, it } from 'vitest';
import { AgentsNeededError, openAgents } from '../src/index.js';
import { clock, entry, tempHome } from './helpers.js';

const plan = (seats: string): string => `# Plan\n\n## Agents needed\n${seats}\n`;

describe('previewHire', () => {
  it('shows who fills each seat and the recent hires, and writes nothing', async () => {
    const home = await tempHome();
    const agents = openAgents(home, clock());
    await agents.roster.moveIn({ name: 'Ana', role: 'dev', skills: ['sql'] });
    await openMemory(home).ledger.append(entry({ role: 'ana', skills: ['sql'], kind: 'helper' }));
    const before = await agents.roster.list();

    const { decisions, history } = await agents.previewHire(plan('- db: skills=sql\n- ui: skills=css'), 'j1');

    expect(decisions.map((d) => [d.seat.id, d.agent.id])).toEqual([['db', 'ana'], ['ui', 'hire-ui']]);
    expect(history).toHaveLength(1);
    expect(await agents.roster.list()).toEqual(before);
  });

  it('reports a plan that needs no helpers as no decisions', async () => {
    const agents = openAgents(await tempHome(), clock());
    expect((await agents.previewHire(plan('- none'))).decisions).toEqual([]);
  });

  it('throws AgentsNeededError for a bad section', async () => {
    const agents = openAgents(await tempHome(), clock());
    await expect(agents.previewHire(plan('- x: tier=bogus'))).rejects.toBeInstanceOf(AgentsNeededError);
  });
});
