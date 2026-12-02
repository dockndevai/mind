import { AGENT_FILES, archivedResidentSchema, residentSchema, rosterFileSchema, type ArchivedResident, type LibrarySkill, type Resident, type Tier } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonFile, readJsonl, type MalformedLine } from '@openclaw-mind/memory';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { layout, parse, updateJson } from './store.js';

export interface MoveInInput {
  name: string;
  role: string;
  skills: readonly string[];
  tier?: Tier;
  model?: string;
  /** An existing persona file to use. Without it a short template is written to `<home>/agents/<id>/PERSONA.md`. */
  persona?: string;
  /** Text for the new persona file, in place of the short template. Ignored when `persona` names an existing file. */
  personaText?: string;
}

/** `Sam Lee` becomes `sam-lee`. */
export const residentIdFor = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const normalizeSkills = (skills: readonly string[]): string[] => [...new Set(skills.map((s) => s.trim().toLowerCase()).filter(Boolean))];

/** The persona a new resident starts with. The user owns the file from then on. */
export const renderPersona = (r: Pick<Resident, 'name' | 'role' | 'skills'>, about?: string): string =>
  [
    `# ${r.name}`,
    '',
    `Role: ${r.role}`,
    `Skills: ${r.skills.join(', ') || 'none yet'}`,
    ...(about === undefined ? [] : ['', about]),
    '',
    '## How I work',
    '- I follow the lead\'s assignments and stay inside my skills.',
    '- I say what I did and what I did not do.',
    '- I escalate design forks to the lead instead of choosing alone.',
    '',
  ].join('\n');

export type { MalformedLine };

/** The roster and its archive. Every write is locked and atomic; a persona file is only ever created, never overwritten. */
export function openRoster(home: string, now: () => Date = () => new Date()) {
  const dirs = layout(home);
  const file = join(dirs.state, AGENT_FILES.roster);
  const archiveFile = join(dirs.state, AGENT_FILES.rosterArchive);
  const empty = { residents: [] };
  const read = async (): Promise<Resident[]> => (await readJsonFile(file, rosterFileSchema, empty)).residents;

  return {
    file,
    list: read,
    get: async (id: string): Promise<Resident | undefined> => (await read()).find((r) => r.id === id),

    async moveIn(input: MoveInInput): Promise<Resident> {
      const id = residentIdFor(input.name);
      const agentDir = join(dirs.agents, id);
      const workspace = join(agentDir, 'workspace');
      const persona = input.persona ?? join(agentDir, 'PERSONA.md');
      const resident = parse(
        residentSchema,
        {
          id,
          name: input.name.trim(),
          role: input.role.trim(),
          persona,
          skills: normalizeSkills(input.skills),
          tier: input.tier ?? 'mid',
          ...(input.model === undefined ? {} : { model: input.model }),
          workspace,
          movedInAt: now().toISOString(),
          kind: 'resident',
        },
        `cannot move in "${input.name}"`,
      );
      return updateJson(file, rosterFileSchema, empty, async (cur) => {
        if (cur.residents.some((r) => r.id === id)) throw new Error(`"${id}" already lives here. Move them out first, or pick another name.`);
        await mkdir(workspace, { recursive: true });
        if (input.persona === undefined) await writeFile(persona, renderPersona(resident, input.personaText), { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw e;
        });
        return { next: { residents: [...cur.residents, resident] }, result: resident };
      });
    },

    /** Removes the resident from the roster and moves their directory to `agents/.archive/`. Nothing is deleted. */
    async moveOut(id: string): Promise<ArchivedResident> {
      return updateJson(file, rosterFileSchema, empty, async (cur) => {
        const resident = cur.residents.find((r) => r.id === id);
        if (resident === undefined) throw new Error(`"${id}" is not on the roster.`);
        const at = now();
        const archivedTo = join(dirs.agents, '.archive', `${id}-${at.toISOString().replace(/[:.]/g, '-')}`);
        await mkdir(join(dirs.agents, '.archive'), { recursive: true });
        const archived = parse(archivedResidentSchema, { ...resident, movedOutAt: at.toISOString(), archivedTo }, 'archive record');
        await appendJsonl(archiveFile, archivedResidentSchema, archived);
        await rename(join(dirs.agents, id), archivedTo).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e;
        });
        return { next: { residents: cur.residents.filter((r) => r.id !== id) }, result: archived };
      });
    },

    /** Equips a library skill. Taking a `LibrarySkill` means only accepted skills can be passed. Equipping twice changes nothing. */
    equip(id: string, skill: LibrarySkill): Promise<Resident> {
      return updateJson(file, rosterFileSchema, empty, (cur) => {
        const resident = cur.residents.find((r) => r.id === id);
        if (resident === undefined) throw new Error(`"${id}" is not on the roster.`);
        const updated = resident.equipped.includes(skill.name) ? resident : { ...resident, equipped: [...resident.equipped, skill.name] };
        return { next: { residents: cur.residents.map((r) => (r.id === id ? updated : r)) }, result: updated };
      });
    },

    archived: async (): Promise<{ items: ArchivedResident[]; malformed: MalformedLine[] }> => readJsonl(archiveFile, archivedResidentSchema),
  };
}
export type Roster = ReturnType<typeof openRoster>;
