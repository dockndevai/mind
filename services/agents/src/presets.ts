import { residentId, skillName, TIERS } from '@openclaw-mind/contracts';
import { z } from 'zod';
import type { Roster } from './roster.js';
import { residentIdFor } from './roster.js';
import { parse } from './store.js';

/** A named set of residents MIND can seed, read from `templates/presets/<name>.json`. */
export const presetSchema = z.object({
  description: z.string().min(1),
  residents: z
    .array(z.object({ name: z.string().min(1), role: z.string().min(1), skills: z.array(skillName), tier: z.enum(TIERS), persona: z.string().min(1) }))
    .min(1)
    .refine((rs) => new Set(rs.map((r) => residentIdFor(r.name))).size === rs.length, 'resident names must be unique')
    .refine((rs) => rs.every((r) => residentId.safeParse(residentIdFor(r.name)).success), 'a resident name is not a valid id'),
});
export type Preset = z.infer<typeof presetSchema>;

export const parsePreset = (json: unknown, what: string): Preset => parse(presetSchema, json, what);

export interface SeedResult {
  added: string[];
  /** Already on the roster, left exactly as they were. */
  kept: string[];
}

/** Moves in each preset resident who is not already on the roster. Running it again changes nothing. */
export async function seedResidents(roster: Roster, preset: Preset): Promise<SeedResult> {
  const have = new Set((await roster.list()).map((r) => r.id));
  const out: SeedResult = { added: [], kept: [] };
  for (const r of preset.residents) {
    const id = residentIdFor(r.name);
    if (have.has(id)) out.kept.push(id);
    else {
      await roster.moveIn({ name: r.name, role: r.role, skills: r.skills, tier: r.tier, personaText: r.persona });
      out.added.push(id);
    }
  }
  return out;
}
