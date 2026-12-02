import { TIERS, type Resident, type Tier } from '@openclaw-mind/contracts';
import { openAgents, parsePreset, seedResidents } from '@openclaw-mind/agents';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

type Print = (line: string) => void;

const csv = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const list = (xs: readonly string[]): string => (xs.length === 0 ? 'none' : xs.join(','));

const line = (r: Resident): string => `${r.id}  ${r.role}  tier=${r.tier}  skills=${list(r.skills)}  equipped=${list(r.equipped)}`;

export async function runResidents(opts: { home: string }, print: Print): Promise<number> {
  const residents = await openAgents(opts.home).roster.list();
  if (residents.length === 0) print('Nobody lives here yet. Add someone with: mind move-in <name> --role <role> --skills a,b');
  for (const r of residents) print(line(r));
  return 0;
}

export interface MoveInOptions {
  home: string;
  name: string;
  role: string | undefined;
  /** Comma-separated. */
  skills: string | undefined;
  tier: string | undefined;
}

export async function runMoveIn(opts: MoveInOptions, print: Print): Promise<number> {
  if (opts.name.trim() === '' || opts.role === undefined) {
    print('Usage: mind move-in <name> --role <role> --skills a,b [--tier high|mid|low]');
    return 2;
  }
  if (opts.tier !== undefined && !(TIERS as readonly string[]).includes(opts.tier)) {
    print(`--tier must be one of ${TIERS.join(', ')}, got "${opts.tier}"`);
    return 2;
  }
  const resident = await openAgents(opts.home).roster.moveIn({
    name: opts.name,
    role: opts.role,
    skills: csv(opts.skills),
    ...(opts.tier === undefined ? {} : { tier: opts.tier as Tier }),
  });
  print(`Moved in: ${line(resident)}`);
  print(`Persona: ${resident.persona}`);
  print(`Workspace: ${resident.workspace}`);
  return 0;
}

export async function runMoveOut(opts: { home: string; id: string }, print: Print): Promise<number> {
  if (opts.id === '') {
    print('Usage: mind move-out <id>');
    return 2;
  }
  const archived = await openAgents(opts.home).roster.moveOut(opts.id);
  print(`Moved out: ${archived.id}. Files kept at ${archived.archivedTo ?? '(none, the agent had no directory)'}`);
  return 0;
}

export const DEFAULT_PRESET = 'team';

/**
 * Moves in the residents of a MIND preset (`templates/presets/<name>.json`). OpenClaw's own `agents team create` makes a
 * generic researcher, writer and reviewer in OpenClaw's config, not residents on MIND's roster, so MIND ships its own.
 * Residents who are already here are left alone, so running it twice changes nothing.
 */
export async function runSeed(opts: { home: string; presetsDir: string; preset: string | undefined }, print: Print): Promise<number> {
  const name = opts.preset ?? DEFAULT_PRESET;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    print(`--preset must be a preset name like "team", got "${name}"`);
    return 2;
  }
  const text = await readFile(join(opts.presetsDir, `${name}.json`), 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  });
  if (text === undefined) {
    print(`No preset "${name}" in ${opts.presetsDir}.`);
    return 2;
  }
  const preset = parsePreset(JSON.parse(text), `preset ${name}`);
  const { added, kept } = await seedResidents(openAgents(opts.home).roster, preset);
  print(`Preset ${name}: ${preset.description}`);
  print(`Moved in: ${added.join(', ') || 'nobody new'}`);
  if (kept.length > 0) print(`Already here, unchanged: ${kept.join(', ')}`);
  return 0;
}
