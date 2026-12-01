import { libraryIndexSchema, type LibrarySkill, type SkillProposal } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { layout, updateJson } from './store.js';

/** First line of prose in the skill, which OpenClaw shows as its description. */
function describe(text: string, fallback: string): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#'));
  return (line ?? fallback).slice(0, 200);
}

/** The file OpenClaw reads: YAML frontmatter with `name` and `description`, then the Markdown procedure. */
export function renderSkillFile(skill: Pick<LibrarySkill, 'name' | 'version' | 'text'>): string {
  const head = ['---', `name: ${skill.name}`, `description: ${JSON.stringify(describe(skill.text, skill.name))}`, `version: ${skill.version}`, '---'];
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
    /** Writes an accepted proposal into the library. Accepting a name that exists replaces it with the next version. Adding the same proposal twice changes nothing. */
    async add(proposal: SkillProposal, acceptedAt: string): Promise<LibrarySkill> {
      return updateJson(indexFile, libraryIndexSchema, empty, async (cur) => {
        const current = cur.skills.find((s) => s.name === proposal.name);
        if (current?.fromProposal === proposal.id) return { next: cur, result: { ...current, text: await text(current.name) } };
        const version = (current?.version ?? 0) + 1;
        const skill: LibrarySkill = { name: proposal.name, version, text: proposal.text.trim(), acceptedAt, fromProposal: proposal.id };
        await mkdir(join(dir, skill.name), { recursive: true });
        const target = join(dir, skill.name, 'SKILL.md');
        const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
        await writeFile(tmp, renderSkillFile(skill));
        await rename(tmp, target);
        const entry = { name: skill.name, version, acceptedAt, fromProposal: proposal.id };
        return { next: { skills: [...cur.skills.filter((s) => s.name !== skill.name), entry] }, result: skill };
      });
    },
  };
}
export type Library = ReturnType<typeof openLibrary>;
