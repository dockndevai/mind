import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openRoster } from '../src/index.js';
import { clock, tempHome } from './helpers.js';

const rosterOf = async () => {
  const home = await tempHome();
  return { home, roster: openRoster(home, clock()) };
};

describe('moving in', () => {
  it('adds a resident with a persona template, a workspace and normalized skills', async () => {
    const { home, roster } = await rosterOf();
    const sam = await roster.moveIn({ name: 'Sam Lee', role: 'reviewer', skills: ['SQL ', 'review', 'sql'], tier: 'high' });
    expect(sam).toMatchObject({ id: 'sam-lee', role: 'reviewer', skills: ['sql', 'review'], equipped: [], tier: 'high', kind: 'resident' });
    expect(sam.persona).toBe(join(home, 'agents', 'sam-lee', 'PERSONA.md'));
    expect(await readFile(sam.persona, 'utf8')).toContain('Role: reviewer');
    await access(sam.workspace);
    expect(await roster.list()).toEqual([sam]);
    expect(JSON.parse(await readFile(join(home, 'state', 'roster.json'), 'utf8')).residents).toHaveLength(1);
  });

  it('refuses a second resident with the same id and bad input, naming the problem', async () => {
    const { roster } = await rosterOf();
    await roster.moveIn({ name: 'Sam', role: 'dev', skills: [] });
    await expect(roster.moveIn({ name: 'sam', role: 'dev', skills: [] })).rejects.toThrow(/already lives here/);
    await expect(roster.moveIn({ name: 'harness', role: 'dev', skills: [] })).rejects.toThrow(/reserved/);
    await expect(roster.moveIn({ name: '!!!', role: 'dev', skills: [] })).rejects.toThrow(/cannot move in/);
    await expect(roster.moveIn({ name: 'kim', role: 'dev', skills: ['has space'] })).rejects.toThrow(/skills/);
    expect(await roster.list()).toHaveLength(1);
  });

  it('never overwrites a persona the user already edited', async () => {
    const { home, roster } = await rosterOf();
    const dir = join(home, 'agents', 'sam');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'PERSONA.md'), 'my words');
    await roster.moveIn({ name: 'sam', role: 'dev', skills: [] });
    expect(await readFile(join(dir, 'PERSONA.md'), 'utf8')).toBe('my words');
  });

  it('survives concurrent move-ins without losing one', async () => {
    const { roster } = await rosterOf();
    await Promise.all(Array.from({ length: 12 }, (_, i) => roster.moveIn({ name: `agent ${i}`, role: 'dev', skills: [] })));
    expect(await roster.list()).toHaveLength(12);
  });
});

describe('moving out', () => {
  it('archives the directory and keeps every file', async () => {
    const { home, roster } = await rosterOf();
    const sam = await roster.moveIn({ name: 'sam', role: 'dev', skills: [] });
    await writeFile(join(sam.workspace, 'notes.md'), 'kept');
    const archived = await roster.moveOut('sam');
    expect(await roster.list()).toEqual([]);
    expect(archived.archivedTo).toBeDefined();
    expect(await readFile(join(archived.archivedTo as string, 'workspace', 'notes.md'), 'utf8')).toBe('kept');
    await expect(access(join(home, 'agents', 'sam'))).rejects.toThrow();
    expect((await roster.archived()).items.map((r) => r.id)).toEqual(['sam']);
    expect(await readdir(join(home, 'agents', '.archive'))).toHaveLength(1);
  });

  it('refuses someone who is not on the roster, and lets a name be reused afterwards', async () => {
    const { roster } = await rosterOf();
    await expect(roster.moveOut('ghost')).rejects.toThrow(/not on the roster/);
    await roster.moveIn({ name: 'sam', role: 'dev', skills: [] });
    await roster.moveOut('sam');
    await roster.moveIn({ name: 'sam', role: 'dev', skills: [] });
    expect(await roster.list()).toHaveLength(1);
  });
});
