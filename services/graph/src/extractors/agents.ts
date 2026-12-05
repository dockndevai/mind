import { CONFIG_FILE_NAME, libraryIndexSchema, mindConfigSchema } from '@openclaw-mind/contracts';
import { openRoster } from '@openclaw-mind/agents';
import { readJsonFile } from '@openclaw-mind/memory';
import { join } from 'node:path';
import { idOf, isoOf } from './util.js';
import type { Extractor } from './types.js';

/** `mind.config.json`'s orchestrators, `state/roster.json`'s residents, and the skills in the library. */
export const agents: Extractor = {
  id: 'agents',
  title: 'orchestrators, residents and skill library',
  async run({ home }, emit) {
    const config = await readJsonFile(join(home, CONFIG_FILE_NAME), mindConfigSchema.nullable(), null);
    for (const o of config?.orchestrators ?? []) {
      const id = idOf('Agent', o.id);
      if (id !== undefined) emit.node({ id, label: o.name, props: { kind: 'orchestrator', role: o.role, ...(o.model === undefined ? {} : { model: o.model }) } });
    }
    const library = await readJsonFile(join(home, 'skills', 'index.json'), libraryIndexSchema, { skills: [] });
    for (const s of library.skills) {
      const id = idOf('Skill', s.name);
      if (id !== undefined) emit.node({ id, label: s.name, at: isoOf(s.acceptedAt), props: { library: true, version: s.version } });
    }
    for (const r of await openRoster(home).list()) {
      const id = idOf('Agent', r.id);
      if (id === undefined) continue;
      emit.node({ id, label: r.name, at: isoOf(r.movedInAt), props: { kind: 'resident', role: r.role, tier: r.tier, ...(r.model === undefined ? {} : { model: r.model }) } });
      for (const name of r.equipped) {
        const skill = idOf('Skill', name);
        if (skill === undefined) continue;
        emit.node({ id: skill });
        emit.edge({ from: id, to: skill, relation: 'equipped', props: { via: 'library' } });
      }
      for (const name of r.skills) {
        const skill = idOf('Skill', name);
        if (skill === undefined || r.equipped.includes(name)) continue;
        emit.node({ id: skill });
        emit.edge({ from: id, to: skill, relation: 'equipped', props: { via: 'own' } });
      }
    }
  },
};
