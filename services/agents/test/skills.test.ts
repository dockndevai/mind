import { openMemory } from '@openclaw-mind/memory';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openAgents } from '../src/index.js';
import { clock, entry, tempHome } from './helpers.js';

const TEXT = '# Triage a flaky test\n\nRe-run it three times, then bisect the last green commit.\n';

async function setup() {
  const home = await tempHome();
  const agents = openAgents(home, clock());
  await agents.roster.moveIn({ name: 'ana', role: 'builder', skills: ['typescript'] });
  return { home, agents };
}

const propose = (agents: Awaited<ReturnType<typeof setup>>['agents'], over: Partial<Parameters<typeof agents.skills.propose>[0]> = {}) =>
  agents.skills.propose({ name: 'flaky-triage', text: TEXT, proposedBy: 'ana', evidenceJob: 'job-9', ...over });

describe('proposing and reviewing', () => {
  it('records a proposal with its evidence job', async () => {
    const { agents } = await setup();
    const p = await propose(agents);
    expect(p).toMatchObject({ name: 'flaky-triage', proposedBy: 'ana', evidenceJob: 'job-9', needsNewTools: [], status: 'proposed' });
    expect(await agents.skills.list('proposed')).toEqual([p]);
  });

  it('requires an evidence job and a valid name', async () => {
    const { agents } = await setup();
    await expect(propose(agents, { evidenceJob: '' })).rejects.toThrow(/evidenceJob/);
    await expect(propose(agents, { name: '../escape' })).rejects.toThrow(/name/);
  });

  it('does not let the proposer review their own skill', async () => {
    const { agents } = await setup();
    const p = await propose(agents);
    await expect(agents.skills.review(p.id, 'approve', 'ana')).rejects.toThrow(/cannot review it/);
    expect((await agents.skills.get(p.id))?.review).toBeUndefined();
  });

  it('closes a rejected proposal and refuses a second review', async () => {
    const { agents } = await setup();
    const p = await propose(agents);
    const r = await agents.skills.review(p.id, 'reject', 'bo', 'too vague');
    expect(r).toMatchObject({ status: 'rejected', review: { by: 'bo', verdict: 'reject', notes: 'too vague' } });
    await expect(agents.skills.review(p.id, 'approve', 'cy')).rejects.toThrow(/already rejected/);
    await expect(agents.skills.accept(p.id)).rejects.toThrow(/already rejected/);
  });
});

describe('accepting', () => {
  it('needs an approving review first', async () => {
    const { agents } = await setup();
    const p = await propose(agents);
    await expect(agents.skills.accept(p.id)).rejects.toThrow(/no approving review/);
  });

  it('writes an OpenClaw-style SKILL.md and an index entry', async () => {
    const { home, agents } = await setup();
    const p = await propose(agents);
    await agents.skills.review(p.id, 'approve', 'bo', 'good');
    const skill = await agents.skills.accept(p.id);
    expect(skill).toMatchObject({ name: 'flaky-triage', version: 1, fromProposal: p.id });
    const file = await readFile(join(home, 'skills', 'flaky-triage', 'SKILL.md'), 'utf8');
    expect(file.startsWith('---\nname: flaky-triage\ndescription: "Re-run it three times, then bisect the last green commit."\nversion: 1\n---\n\n# Triage')).toBe(true);
    expect(await agents.library.get('flaky-triage')).toEqual(skill);
    expect((await agents.skills.get(p.id))?.status).toBe('accepted');
    expect(JSON.parse(await readFile(join(home, 'skills', 'index.json'), 'utf8')).skills).toEqual([
      { name: 'flaky-triage', version: 1, acceptedAt: skill.acceptedAt, fromProposal: p.id },
    ]);
  });

  it('blocks a skill that needs new tools until the user approves it', async () => {
    const { agents } = await setup();
    const p = await propose(agents, { needsNewTools: ['browser'] });
    await agents.skills.review(p.id, 'approve', 'bo');
    await expect(agents.skills.accept(p.id)).rejects.toThrow(/needs new tools \(browser\) and the user has not approved/);
    expect(await agents.library.list()).toEqual([]);
    await agents.skills.approveByUser(p.id);
    expect((await agents.skills.accept(p.id)).name).toBe('flaky-triage');
  });

  it('does not let the user approval stand in for a review', async () => {
    const { agents } = await setup();
    const p = await propose(agents, { needsNewTools: ['browser'] });
    await agents.skills.approveByUser(p.id);
    await expect(agents.skills.accept(p.id)).rejects.toThrow(/no approving review/);
  });

  it('versions a skill accepted again under the same name', async () => {
    const { agents } = await setup();
    for (const text of [TEXT, '# Triage v2\n\nBisect first.\n']) {
      const p = await propose(agents, { text });
      await agents.skills.review(p.id, 'approve', 'bo');
      await agents.skills.accept(p.id);
    }
    const all = await agents.library.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ version: 2, text: '# Triage v2\n\nBisect first.' });
  });
});

describe('equipping', () => {
  it('refuses a skill that is only proposed, and an unknown resident', async () => {
    const { agents, home } = await setup();
    const p = await propose(agents);
    await expect(agents.equip('ana', 'flaky-triage')).rejects.toThrow(/not in the skill library/);
    await agents.skills.review(p.id, 'approve', 'bo');
    await agents.skills.accept(p.id);
    await expect(agents.equip('ghost', 'flaky-triage')).rejects.toThrow(/not on the roster/);
    await access(join(home, 'skills', 'flaky-triage', 'SKILL.md'));
  });

  it('records the skill on the resident once, and it counts as coverage', async () => {
    const { agents } = await setup();
    const p = await propose(agents);
    await agents.skills.review(p.id, 'approve', 'bo');
    await agents.skills.accept(p.id);
    await agents.equip('ana', 'flaky-triage');
    const ana = await agents.equip('ana', 'flaky-triage');
    expect(ana.equipped).toEqual(['flaky-triage']);
    expect(ana.skills).toEqual(['typescript']);
    expect((await agents.roster.get('ana'))?.equipped).toEqual(['flaky-triage']);
  });
});

describe('flagging failing skills', () => {
  it('flags a library skill whose jobs keep failing, with who has it equipped', async () => {
    const { agents, home } = await setup();
    const p = await propose(agents);
    await agents.skills.review(p.id, 'approve', 'bo');
    await agents.skills.accept(p.id);
    await agents.equip('ana', 'flaky-triage');
    const { ledger } = openMemory(home);
    for (let i = 0; i < 3; i++) await ledger.append(entry({ outcome: 'failed', skillsUsed: ['flaky-triage', 'not-in-library'] }));
    const flagged = await agents.flagFailingSkills();
    expect(flagged).toEqual([{ name: 'flaky-triage', total: 3, failed: 3, rate: 1, equippedBy: ['ana'] }]);
  });

  it('flags nothing when the record is good', async () => {
    const { agents, home } = await setup();
    const p = await propose(agents);
    await agents.skills.review(p.id, 'approve', 'bo');
    await agents.skills.accept(p.id);
    for (let i = 0; i < 3; i++) await openMemory(home).ledger.append(entry({ skillsUsed: ['flaky-triage'] }));
    expect(await agents.flagFailingSkills()).toEqual([]);
  });
});
