import { openAgents } from '@openclaw-mind/agents';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runHire } from '../src/commands/hire.js';
import { runMoveIn, runMoveOut, runResidents } from '../src/commands/residents.js';
import { runSkill, runSkills, type SkillOptions } from '../src/commands/skills.js';

async function session() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-agents-')));
  const out: string[] = [];
  return { dir, home: join(dir, 'home'), out, print: (l: string) => void out.push(l) };
}

const skill = (home: string, over: Partial<SkillOptions>): SkillOptions => ({
  home, action: undefined, args: [], text: undefined, file: undefined, by: undefined, evidence: undefined, needsTools: undefined, verdict: undefined, notes: undefined, ...over,
});

describe('agent commands', () => {
  it('moves residents in and out and lists them', async () => {
    const s = await session();
    expect(await runMoveIn({ home: s.home, name: 'Sam', role: 'tester', skills: 'testing, playwright', tier: 'high' }, s.print)).toBe(0);
    expect(await runMoveIn({ home: s.home, name: 'Kim', role: undefined, skills: undefined, tier: undefined }, s.print)).toBe(2);
    expect(await runMoveIn({ home: s.home, name: 'Kim', role: 'dev', skills: undefined, tier: 'top' }, s.print)).toBe(2);
    s.out.length = 0;
    await runResidents({ home: s.home }, s.print);
    expect(s.out).toEqual(['sam  tester  tier=high  skills=testing,playwright  equipped=none']);
    await runMoveOut({ home: s.home, id: 'sam' }, s.print);
    expect(await openAgents(s.home).roster.list()).toEqual([]);
  });

  it('takes a skill from proposal to equipped, and shows pending work', async () => {
    const s = await session();
    await runMoveIn({ home: s.home, name: 'ana', role: 'dev', skills: 'ts', tier: undefined }, s.print);
    expect(await runSkill(skill(s.home, { action: 'propose', args: ['triage'], text: 'Bisect first.', by: 'ana' }), s.print)).toBe(2);
    expect(await runSkill(skill(s.home, { action: 'propose', args: ['triage'], text: 'Bisect first.', by: 'ana', evidence: 'job-1', needsTools: 'browser' }), s.print)).toBe(0);
    const agents = openAgents(s.home);
    const [p] = await agents.skills.list();
    const id = p?.id as string;
    s.out.length = 0;
    await runSkills({ home: s.home }, s.print);
    expect(s.out.join('\n')).toContain('awaiting review  needs tools browser (user has not approved)');
    await runSkill(skill(s.home, { action: 'review', args: [id], verdict: 'approve', by: 'bo' }), s.print);
    await expect(runSkill(skill(s.home, { action: 'accept', args: [id] }), s.print)).rejects.toThrow(/user has not approved/);
    await runSkill(skill(s.home, { action: 'approve', args: [id] }), s.print);
    expect(await runSkill(skill(s.home, { action: 'accept', args: [id] }), s.print)).toBe(0);
    expect(await runSkill(skill(s.home, { action: 'equip', args: ['ana', 'triage'] }), s.print)).toBe(0);
    expect((await agents.roster.get('ana'))?.equipped).toEqual(['triage']);
  });

  it('dry-runs hiring for a plan without writing anything', async () => {
    const s = await session();
    await runMoveIn({ home: s.home, name: 'ana', role: 'dev', skills: 'sql', tier: undefined }, s.print);
    const plan = join(s.dir, 'plan.md');
    await writeFile(plan, '## Agents needed\n- db: skills=sql\n- ui: skills=css tier=mid\n');
    s.out.length = 0;
    expect(await runHire({ home: s.home, plan, job: 'j1' }, s.print)).toBe(0);
    expect(s.out).toEqual(['db: ana (resident ana covers sql; no record on these skills yet)\nui: hire-ui (temporary hire: no resident covers css)']);
    expect(await runHire({ home: s.home, plan: undefined, job: undefined }, s.print)).toBe(2);
  });
});
