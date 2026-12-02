import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openAgents, parsePreset, seedResidents } from '../src/index.js';
import { clock, tempHome } from './helpers.js';

const shipped = async () => parsePreset(JSON.parse(await readFile(join(import.meta.dirname, '../../../templates/presets/team.json'), 'utf8')), 'team preset');

describe('seeding residents from a preset', () => {
  it('moves in the shipped team with their own personas', async () => {
    const agents = openAgents(await tempHome(), clock());
    const result = await seedResidents(agents.roster, await shipped());
    expect(result.added).toEqual(['architect', 'developer', 'platform-engineer', 'security-reviewer', 'test-author']);
    const sec = await agents.roster.get('security-reviewer');
    expect(sec).toMatchObject({ role: 'security reviewer', tier: 'high', skills: ['security', 'threat-modeling', 'dependency-audit'] });
    expect(await readFile(sec?.persona ?? '', 'utf8')).toContain('what an attacker could do');
  });

  it('is idempotent and never touches a resident who is already here', async () => {
    const agents = openAgents(await tempHome(), clock());
    await agents.roster.moveIn({ name: 'Developer', role: 'my own dev', skills: ['rust'] });
    const preset = await shipped();
    const first = await seedResidents(agents.roster, preset);
    expect(first.kept).toEqual(['developer']);
    const before = await agents.roster.list();
    const second = await seedResidents(agents.roster, preset);
    expect(second).toEqual({ added: [], kept: preset.residents.map((r) => r.name.toLowerCase().replace(' ', '-')) });
    expect(await agents.roster.list()).toEqual(before);
    expect((await agents.roster.get('developer'))?.role).toBe('my own dev');
  });

  it('rejects a preset with a duplicate or unusable resident name', () => {
    const r = { role: 'x', skills: [], tier: 'low', persona: 'p' };
    expect(() => parsePreset({ description: 'd', residents: [{ name: 'A', ...r }, { name: 'a', ...r }] }, 'p')).toThrow(/unique/);
    expect(() => parsePreset({ description: 'd', residents: [{ name: 'Harness', ...r }] }, 'p')).toThrow(/valid id/);
  });
});
