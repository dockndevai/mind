import { openAgents } from '@openclaw-mind/agents';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { presetsDir } from '../src/paths.js';
import { runHire } from '../src/commands/hire.js';
import { runMoveIn, runMoveOut, runResidents, runSeed } from '../src/commands/residents.js';
import { runSkill, runSkills, type SkillOptions } from '../src/commands/skills.js';
import type { AgentRunner } from '@openclaw-mind/harness';

async function session() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-agents-')));
  const out: string[] = [];
  return { dir, home: join(dir, 'home'), out, print: (l: string) => void out.push(l) };
}

/** A runner that writes `verdict` where the prompt says and reports Claude Code's high-tier model id. */
const reviewer = (verdict: string): AgentRunner => ({
  id: 'claude',
  async start(run) {
    await writeFile(run.deliverables[0] as string, verdict);
    return { pid: undefined, stop: () => undefined, done: Promise.resolve({ code: 0, timedOut: false, model: 'claude-opus-5-5' }) };
  },
});

const skill = (home: string, over: Partial<SkillOptions>): SkillOptions => ({
  home, action: undefined, args: [], text: undefined, file: undefined, by: undefined, evidence: undefined, needsTools: undefined, verdict: undefined, notes: undefined, model: undefined, ...over,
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
    expect(await runSkill(skill(s.home, { action: 'review', args: [id], auto: true, runner: reviewer('Verdict: approve\nFine.') }), s.print)).toBe(0);
    expect(s.out.join('\n')).toContain('approve on the high tier by claude-opus-5-5');
    await expect(runSkill(skill(s.home, { action: 'accept', args: [id] }), s.print)).rejects.toThrow(/user has not approved/);
    await runSkill(skill(s.home, { action: 'approve', args: [id] }), s.print);
    expect(await runSkill(skill(s.home, { action: 'accept', args: [id] }), s.print)).toBe(0);
    expect(await runSkill(skill(s.home, { action: 'equip', args: ['ana', 'triage'] }), s.print)).toBe(0);
    expect((await agents.roster.get('ana'))?.equipped).toEqual(['triage']);
  });

  it('will not accept a review whose model was typed in, and refuses to mix --auto with typed fields', async () => {
    const s = await session();
    await runSkill(skill(s.home, { action: 'propose', args: ['triage'], text: 'Bisect first.', by: 'ana', evidence: 'job-1' }), s.print);
    const id = (await openAgents(s.home).skills.list())[0]?.id as string;
    expect(await runSkill(skill(s.home, { action: 'review', args: [id], auto: true, verdict: 'approve', model: 'opus' }), s.print)).toBe(2);
    expect(await runSkill(skill(s.home, { action: 'review', args: [id], verdict: 'approve', by: 'bo', model: 'claude-opus-5-5' }), s.print)).toBe(0);
    expect(s.out.join('\n')).toContain('the model was typed in');
    await expect(runSkill(skill(s.home, { action: 'accept', args: [id] }), s.print)).rejects.toThrow(/typed in/);
  });

  it('seeds the team preset once, and says what it kept the second time', async () => {
    const s = await session();
    expect(await runSeed({ home: s.home, presetsDir, preset: undefined }, s.print)).toBe(0);
    expect(s.out.at(-1)).toBe('Moved in: architect, developer, platform-engineer, security-reviewer, test-author');
    s.out.length = 0;
    expect(await runSeed({ home: s.home, presetsDir, preset: 'team' }, s.print)).toBe(0);
    expect(s.out).toEqual([expect.stringContaining('Preset team'), 'Moved in: nobody new', 'Already here, unchanged: architect, developer, platform-engineer, security-reviewer, test-author']);
    expect((await openAgents(s.home).roster.list()).length).toBe(5);
    expect(await runSeed({ home: s.home, presetsDir, preset: 'nope' }, s.print)).toBe(2);
    expect(await runSeed({ home: s.home, presetsDir, preset: '../x' }, s.print)).toBe(2);
  });

  it('cannot accept a skill reviewed on a lower tier, and refuses an unknown model', async () => {
    const s = await session();
    await runSkill(skill(s.home, { action: 'propose', args: ['triage'], text: 'Bisect first.', by: 'ana', evidence: 'job-1' }), s.print);
    const id = (await openAgents(s.home).skills.list())[0]?.id as string;
    expect(await runSkill(skill(s.home, { action: 'review', args: [id], verdict: 'approve', by: 'bo', model: 'gpt-x' }), s.print)).toBe(2);
    expect(await runSkill(skill(s.home, { action: 'review', args: [id], verdict: 'approve', by: 'bo', model: 'claude-sonnet-5-5' }), s.print)).toBe(0);
    await expect(runSkill(skill(s.home, { action: 'accept', args: [id] }), s.print)).rejects.toThrow(/high tier/);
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
