import { libraryIndexSchema, type LibrarySkill, type SkillProposal } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { layout, updateJson } from './store.js';

/** First line of prose in the skill, which OpenClaw shows as its description. */
function describe(text: string, fallback: string): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#'));
  return (line ?? fallback).slice(0, 200);
}

/** One line saying what a skill is for. */
export const skillDescription = (skill: Pick<LibrarySkill, 'name' | 'text' | 'description'>): string => skill.description ?? describe(skill.text, skill.name);

/** The file OpenClaw reads: YAML frontmatter with `name` and `description`, then the Markdown procedure. */
export function renderSkillFile(skill: Pick<LibrarySkill, 'name' | 'version' | 'text' | 'description'>): string {
  const head = ['---', `name: ${skill.name}`, `description: ${JSON.stringify(skillDescription(skill))}`, `version: ${skill.version}`, '---'];
  return `${head.join('\n')}\n\n${skill.text.trim()}\n`;
}

const body = (file: string): string => file.replace(/^---\n[\s\S]*?\n---\n/, '').trim();

/**
 * The accepted skills, as `skills/<name>/SKILL.md` plus `skills/index.json`.
 * The index is the commit point: a SKILL.md without an entry is not in the library.
 */
export function openLibrary(home: string) {
  const dir = layout(home).skills;
  const indexFile = join(dir, 'index.json');
  const empty = { skills: [] };

  async function text(name: string): Promise<string> {
    return body(await readFile(join(dir, name, 'SKILL.md'), 'utf8'));
  }
  async function list(): Promise<LibrarySkill[]> {
    const index = await readJsonFile(indexFile, libraryIndexSchema, empty);
    return Promise.all(index.skills.map(async (s) => ({ ...s, text: await text(s.name) })));
  }

  return {
    dir,
    indexFile,
    list,
    async get(name: string): Promise<LibrarySkill | undefined> {
      return (await list()).find((s) => s.name === name);
    },
    /** The file an agent reads to use the skill. */
    fileOf: (name: string): string => join(dir, name, 'SKILL.md'),
    /**
     * Writes an accepted proposal into the library, with its files from `filesDir`. Accepting a name that exists replaces
     * it with the next version, files and all. Adding the same proposal twice changes nothing.
     */
    async add(proposal: SkillProposal, acceptedAt: string, filesDir?: string): Promise<LibrarySkill> {
      return updateJson(indexFile, libraryIndexSchema, empty, async (cur) => {
        const current = cur.skills.find((s) => s.name === proposal.name);
        if (current?.fromProposal === proposal.id) return { next: cur, result: { ...current, text: await text(current.name) } };
        const version = (current?.version ?? 0) + 1;
        const { description, origin, files } = proposal;
        const entry = {
          name: proposal.name,
          version,
          ...(description === undefined ? {} : { description }),
          ...(origin === undefined ? {} : { origin }),
          ...(files === undefined ? {} : { files }),
          acceptedAt,
          fromProposal: proposal.id,
        };
        const skill: LibrarySkill = { ...entry, text: proposal.text.trim() };
        // The whole folder is built beside its place and swapped in, so no file of an older version stays behind.
        const target = join(dir, skill.name);
        const next = join(dir, `.${skill.name}.${randomBytes(4).toString('hex')}.tmp`);
        await mkdir(next, { recursive: true });
        await writeFile(join(next, 'SKILL.md'), renderSkillFile(skill));
        for (const f of files ?? []) {
          if (filesDir === undefined) throw new Error(`proposal ${proposal.id} has files and nobody said where they are`);
          await mkdir(dirname(join(next, f)), { recursive: true });
          await cp(join(filesDir, f), join(next, f));
        }
        const old = `${next}.old`;
        await rename(target, old).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e;
        });
        await rename(next, target);
        await rm(old, { recursive: true, force: true });
        return { next: { skills: [...cur.skills.filter((s) => s.name !== skill.name), entry] }, result: skill };
      });
    },
    /** Takes a skill out of the library. Agents that start from now on do not get it. */
    async remove(name: string): Promise<void> {
      await updateJson(indexFile, libraryIndexSchema, empty, async (cur) => {
        if (!cur.skills.some((s) => s.name === name)) throw new Error(`"${name}" is not in the skill library`);
        return { next: { skills: cur.skills.filter((s) => s.name !== name) }, result: undefined };
      });
      await rm(join(dir, name), { recursive: true, force: true });
    },
  };
}
export type Library = ReturnType<typeof openLibrary>;
