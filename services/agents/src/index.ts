import { failingSkills, openMemory } from '@openclaw-mind/memory';
import { openBus } from './bus.js';
import { openLibrary } from './library.js';
import { openRoster } from './roster.js';
import { openSkills } from './skills.js';
import type { Failing } from '@openclaw-mind/memory';
import type { LibrarySkill, Resident } from '@openclaw-mind/contracts';

export * from './bus.js';
export * from './hiring.js';
export * from './library.js';
export * from './protocol.js';
export * from './roster.js';
export * from './skills.js';
export { parse, updateJson, withLock } from './store.js';

/** A library skill that keeps appearing in failed jobs, with the residents who have it equipped. */
export interface FlaggedSkill extends Failing {
  equippedBy: string[];
}

/** The agent community of one MIND home. */
export function openAgents(home: string, now: () => Date = () => new Date()) {
  const roster = openRoster(home, now);
  const library = openLibrary(home);
  const skills = openSkills(home, library, now);
  const ledger = openMemory(home, now).ledger;

  return {
    roster,
    library,
    skills,
    /** The message bus of one job. */
    bus: (job: string) => openBus(home, job, now),

    /** Equips an accepted library skill on a resident. A skill that is not in the library is refused. */
    async equip(residentId: string, skillName: string): Promise<Resident> {
      const skill: LibrarySkill | undefined = await library.get(skillName);
      if (skill === undefined) throw new Error(`"${skillName}" is not in the skill library. Only accepted skills can be equipped.`);
      return roster.equip(residentId, skill);
    },

    /** Library skills whose recent jobs mostly failed (ADR-0013). Skills that never entered the library are not listed. */
    async flagFailingSkills(): Promise<FlaggedSkill[]> {
      const [{ entries }, inLibrary, residents] = await Promise.all([ledger.read(), library.list(), roster.list()]);
      const names = new Set(inLibrary.map((s) => s.name));
      return failingSkills(entries)
        .filter((f) => names.has(f.name))
        .map((f) => ({ ...f, equippedBy: residents.filter((r) => r.equipped.includes(f.name)).map((r) => r.id) }));
    },
  };
}
export type Agents = ReturnType<typeof openAgents>;
