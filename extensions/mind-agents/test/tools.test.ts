import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAgents } from '@openclaw-mind/agents';
import { describe, expect, it } from 'vitest';
import { addSkill, findSkills, hirePreview, moveIn, personaId, proposeSkill, residents, reviewSkill, skills } from '../src/tools.js';

/** A MIND home with a mind.config.json the way setup writes it, for the persona id. */
async function homeWithPersona(id = 'ada'): Promise<string> {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-agents-ext-'))), 'mind-home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'mind.config.json'), JSON.stringify({ mindVersion: '0.1.0', answers: { persona: { id, name: 'Ada', role: 'tester' } }, applied: [], restore: {} }));
  return home;
}

const plan = (seats: string): string => `# Plan\n\n## Goal\nx\n\n## Agents needed\n${seats}\n`;

const HIGH = { tier: 'high', model: 'opus' } as const;

describe('residents', () => {
  it('says so when nobody lives here, then lists whoever moved in', async () => {
    const home = await homeWithPersona();
    expect((await residents(home, {})).message).toBe('Nobody lives here yet.');
    const moved = await moveIn(home, { name: 'Sam Lee', role: 'reviewer', skills: ['SQL', 'review'], tier: 'high' });
    expect(moved.resident).toMatchObject({ id: 'sam-lee', tier: 'high', skills: ['sql', 'review'] });
    expect((await residents(home, {})).residents).toEqual([{ id: 'sam-lee', name: 'Sam Lee', role: 'reviewer', tier: 'high', skills: ['sql', 'review'], equipped: [] }]);
  });

  it('defaults the tier to mid and reports a duplicate', async () => {
    const home = await homeWithPersona();
    expect((await moveIn(home, { name: 'Kim', role: 'dev', skills: [] })).resident.tier).toBe('mid');
    await expect(moveIn(home, { name: 'kim', role: 'dev', skills: [] })).rejects.toThrow(/already lives here/);
  });

  it('rejects a bad tier, missing role and unknown fields', async () => {
    const home = await homeWithPersona();
    await expect(moveIn(home, { name: 'Kim', role: 'dev', skills: [], tier: 'ultra' })).rejects.toThrow(/tier/);
    await expect(moveIn(home, { name: 'Kim', skills: [] })).rejects.toThrow(/role/);
    await expect(moveIn(home, { name: 'Kim', role: 'dev', skills: [], model: 'x' })).rejects.toThrow(/Invalid input/);
  });
});

describe('skill proposals', () => {
  it('files the proposal under the persona and leaves review and acceptance to others', async () => {
    const home = await homeWithPersona('ada');
    const r = await proposeSkill(home, { name: 'release-notes', text: '1. Read the log\n2. Write', evidenceJob: '20261202-x-ab12' });
    expect(r.message).toContain('You cannot accept it yourself');
    const agents = openAgents(home);
    const [p] = await agents.skills.list('proposed');
    expect(p).toMatchObject({ id: r.proposal, proposedBy: 'ada', evidenceJob: '20261202-x-ab12', needsNewTools: [] });
    await expect(agents.skills.review(r.proposal, 'approve', 'ada', HIGH)).rejects.toThrow(/cannot review/);
    expect((await skills(home, {})).proposals).toEqual([
      { id: r.proposal, name: 'release-notes', proposedBy: 'ada', evidenceJob: '20261202-x-ab12', review: 'awaiting review', needsNewTools: [], userApproved: false },
    ]);
  });

  it('rejects a path-like name or job id before anything is written', async () => {
    const home = await homeWithPersona();
    await expect(proposeSkill(home, { name: '../evil', text: 't', evidenceJob: 'j1' })).rejects.toThrow(/name/);
    await expect(proposeSkill(home, { name: 'ok', text: 't', evidenceJob: '../j' })).rejects.toThrow(/evidenceJob/);
    expect(await openAgents(home).skills.list('proposed')).toEqual([]);
  });

  it('tells the user to run setup when there is no persona', async () => {
    const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-agents-ext-'))), 'empty');
    await expect(proposeSkill(home, { name: 'ok', text: 't', evidenceJob: 'j1' })).rejects.toThrow(/mind setup/);
  });
});

describe('the agent cannot approve its own changes (ADR-0013)', () => {
  it('registers no tool that accepts a skill, approves one or moves a resident out', async () => {
    const source = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8');
    const names = [...source.matchAll(/name: '(mind_[a-z_]+)'/g)].map((m) => m[1]);
    expect(names).toEqual(['mind_residents', 'mind_move_in', 'mind_skill_propose', 'mind_skill_review', 'mind_skills', 'mind_skill_find', 'mind_skill_add', 'mind_hire_preview']);
    expect(source).not.toMatch(/approveByUser|\.accept\(|moveOut|\.review\(/);
  });
});

describe('skills from the public directory (ADR-0023)', () => {
  it('says whether jobs add skills by themselves, so an empty library is not read as no skills', async () => {
    const home = await homeWithPersona();
    expect((await skills(home, {})).message).toMatch(/by itself when its build starts/);
    await writeFile(join(home, 'harness.json'), JSON.stringify({ skills: { autoAdd: false } }));
    expect((await skills(home, {})).message).toMatch(/only what is in the library/);
  });

  const origin = { source: 'someone/skills', skill: 'compose', commit: 'a'.repeat(40), hash: 'b'.repeat(64), warnings: [], leftOut: [] };
  const directory = {
    search: () => Promise.resolve([{ source: 'someone/skills', skill: 'compose', installs: 900 }, { source: 'android/skills', skill: 'compose-ui', installs: 5 }]),
    fetch: () => Promise.resolve({ name: 'compose', description: 'Use for Compose.', text: 'Do it well.', files: [], origin }),
  };

  it('lists trusted publishers first, whatever the install counts say', async () => {
    const r = await findSkills(await homeWithPersona(), { words: 'compose' }, directory);
    expect(r.skills.map((s) => [s.skill, s.trusted])).toEqual([['android/skills@compose-ui', true], ['someone/skills@compose', false]]);
  });

  it('asks the user about an unknown publisher and spends nothing before the answer', async () => {
    const home = await homeWithPersona();
    const runner = { id: 'claude' as const, start: () => Promise.reject(new Error('no run may start')) };
    const r = await addSkill(home, { skill: 'someone/skills@compose' }, { directory, runner });
    expect(r).toMatchObject({ outcome: 'needs_user', approvalId: expect.stringMatching(/^ap_/) });
    expect(r.message).toMatch(/someone\/skills is not a publisher you trust.*yes or no/);
    expect(await openAgents(home).library.list()).toEqual([]);
    await expect(addSkill(home, { skill: '../x' }, { directory, runner })).rejects.toThrow(/owner\/repo@skill/);
  });
});

describe('personaId', () => {
  it('reads the id setup wrote', async () => {
    expect(await personaId(await homeWithPersona('banner'))).toBe('banner');
  });
});

describe('hirePreview', () => {
  it('shows who fills each seat and writes nothing', async () => {
    const home = await homeWithPersona();
    await moveIn(home, { name: 'Ana', role: 'dev', skills: ['sql'] });
    const r = await hirePreview(home, { planText: plan('- db: skills=sql\n- ui: skills=css') });
    expect(r.seats).toEqual([
      expect.objectContaining({ seat: 'db', filledBy: 'ana', resident: true }),
      expect.objectContaining({ seat: 'ui', filledBy: 'hire-ui', resident: false }),
    ]);
    expect((await residents(home, {})).residents).toHaveLength(1);
  });

  it('says a plan with no helpers needs none and names what is wrong with a bad section', async () => {
    const home = await homeWithPersona();
    expect((await hirePreview(home, { planText: plan('- none') })).message).toBe('The plan needs no helpers.');
    await expect(hirePreview(home, { planText: plan('- x: tier=bogus') })).rejects.toThrow(/Agents needed/);
    await expect(hirePreview(home, { planText: '' })).rejects.toThrow(/planText/);
  });
});

describe('mind_skill_review', () => {
  it('takes only a proposal id: no model, tier or verdict can be supplied', async () => {
    const home = await homeWithPersona();
    const stub = { id: 'claude', start: () => Promise.reject(new Error('must not run')) } as const;
    for (const extra of [{ model: 'opus' }, { tier: 'high' }, { verdict: 'approve' }]) {
      await expect(reviewSkill(home, { proposal: 'abc', ...extra }, stub)).rejects.toThrow(/Invalid input/);
    }
    await expect(reviewSkill(home, {}, stub)).rejects.toThrow(/proposal/);
  });

  it('records the verdict with the model the run reported and leaves acceptance to the user', async () => {
    const home = await homeWithPersona('ada');
    const { proposal } = await proposeSkill(home, { name: 'release-notes', text: '1. Read the log\n2. Write', evidenceJob: 'job-1' });
    const runner = {
      id: 'claude',
      async start(run: { deliverables: readonly string[] }) {
        await writeFile(run.deliverables[0] as string, 'Verdict: approve\nSpecific and safe.');
        return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'claude-opus-5-5' }) };
      },
    } as unknown as Parameters<typeof reviewSkill>[2];
    const r = await reviewSkill(home, { proposal }, runner);
    expect(r).toMatchObject({ proposal, verdict: 'approve', tier: 'high', model: 'claude-opus-5-5' });
    expect(r.message).toContain('Only the user can accept it');
    expect((await openAgents(home).skills.get(proposal))?.review).toMatchObject({ verified: true, model: 'claude-opus-5-5' });
  });
});
