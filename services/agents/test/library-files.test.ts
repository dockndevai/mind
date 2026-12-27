import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openAgents, parseSkillsNeeded } from '../src/index.js';
import { tempHome } from './helpers.js';

const HIGH = { tier: 'high', model: 'opus', verified: true } as const;
const origin = (over: object = {}) => ({ source: 'acme/skills', skill: 'compose', commit: 'a'.repeat(40), hash: 'b'.repeat(64), trusted: true, warnings: [], leftOut: [], ...over });

async function setup() {
  const home = await tempHome();
  return { home, agents: openAgents(home) };
}

describe('a skill with an origin and files', () => {
  it('keeps its description and files, and a new version leaves no old file behind', async () => {
    const { home, agents } = await setup();
    const add = async (hash: string, files: { path: string; text: string }[]) => {
      const p = await agents.skills.propose({ name: 'compose', description: 'Use for Compose.', text: 'Steps.', files, proposedBy: 'job-1', origin: origin({ hash }) });
      await agents.skills.review(p.id, 'approve', 'skill-reviewer', HIGH);
      return agents.skills.accept(p.id);
    };
    await add('b'.repeat(64), [{ path: 'references/old.md', text: 'old' }]);
    expect(await readFile(join(home, 'skills/compose/references/old.md'), 'utf8')).toBe('old');
    const v2 = await add('c'.repeat(64), [{ path: 'references/new.md', text: 'new' }]);
    expect(v2).toMatchObject({ version: 2, description: 'Use for Compose.', origin: { source: 'acme/skills' } });
    await expect(access(join(home, 'skills/compose/references/old.md'))).rejects.toThrow();
    expect(await readFile(join(home, 'skills/compose/references/new.md'), 'utf8')).toBe('new');
    expect(await readFile(agents.library.fileOf('compose'), 'utf8')).toContain('description: "Use for Compose."');
    await agents.library.remove('compose');
    expect(await agents.library.list()).toEqual([]);
    await expect(agents.library.remove('compose')).rejects.toThrow(/not in the skill library/);
  });

  it.each([['an unknown publisher', { trusted: false }], ['an audit warning', { warnings: ['snyk: medium risk'] }]])('is not accepted without the user when it has %s', async (_, over) => {
    const { agents } = await setup();
    const p = await agents.skills.propose({ name: 'compose', text: 'Steps.', proposedBy: 'job-1', origin: origin(over) });
    await agents.skills.review(p.id, 'approve', 'skill-reviewer', HIGH);
    await expect(agents.skills.accept(p.id)).rejects.toThrow(/user has not approved/);
    await agents.skills.approveByUser(p.id);
    await expect(agents.skills.accept(p.id)).resolves.toMatchObject({ name: 'compose' });
  });

  it.each(['../evil.md', '/etc/x.md', 'a/../../b.md', '.git/config', 'SKILL.md'])('refuses a file at %s', async (path) => {
    const { agents } = await setup();
    await expect(agents.skills.propose({ name: 'compose', text: 'x', files: [{ path, text: 'x' }], proposedBy: 'j', origin: origin() })).rejects.toThrow(/cannot propose skill/);
  });

  it('needs a job or an origin', async () => {
    const { agents } = await setup();
    await expect(agents.skills.propose({ name: 'compose', text: 'x', proposedBy: 'j' })).rejects.toThrow(/the job that produced it/);
  });
});

describe('the Skills section of a plan', () => {
  it('reads one agent per line and reports what it cannot use', () => {
    const r = parseSkillsNeeded('## Goal\n- builder: not this\n\n## Skills\n- builder: Jetpack Compose, `room`\n- reviewer: see https://evil.example/x\n- broken\n- test-author: a b c d e f\n\n## Agents needed\n- none\n');
    expect(r.needs).toEqual([{ agent: 'builder', need: 'jetpack compose' }, { agent: 'builder', need: 'room' }]);
    expect(r.problems).toHaveLength(3);
  });

  it('is optional', () => {
    expect(parseSkillsNeeded('## Goal\nx\n')).toEqual({ needs: [], problems: [] });
    expect(parseSkillsNeeded('## Skills\n- none\n')).toEqual({ needs: [], problems: [] });
  });
});
