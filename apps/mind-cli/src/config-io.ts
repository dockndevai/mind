import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE_NAME, mindConfigSchema, STEP_IDS, type MindConfig, type MindHomeProbe, type StepId } from '@openclaw-mind/contracts';
import type { StepContext } from './step.js';

export const configPath = (mindHome: string): string => join(mindHome, CONFIG_FILE_NAME);

export type ReadConfig = { kind: 'absent' } | { kind: 'ok'; config: MindConfig } | { kind: 'invalid'; reason: string };

export async function readConfig(mindHome: string): Promise<ReadConfig> {
  let text: string;
  try {
    text = await readFile(configPath(mindHome), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'invalid', reason: String(e) };
  }
  try {
    const r = mindConfigSchema.safeParse(JSON.parse(text));
    return r.success ? { kind: 'ok', config: r.data } : { kind: 'invalid', reason: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  } catch (e) {
    return { kind: 'invalid', reason: String(e) };
  }
}

const inStepOrder = (ids: Iterable<StepId>): StepId[] => {
  const set = new Set(ids);
  return STEP_IDS.filter((id) => set.has(id));
};

/** The config this run would leave on disk. Applied steps already on disk are never forgotten. */
export function expectedConfig(ctx: StepContext, existing: MindConfig | null, also: StepId[] = []): MindConfig {
  return {
    mindVersion: ctx.mindVersion,
    answers: ctx.answers,
    applied: inStepOrder([...(existing?.applied ?? []), ...ctx.applied, ...also]),
    // An empty string marks a record that undo has put back.
    restore: Object.fromEntries(Object.entries({ ...(existing?.restore ?? {}), ...ctx.restore }).filter(([, v]) => v !== '')),
  };
}

export async function writeConfig(mindHome: string, config: MindConfig): Promise<void> {
  await mkdir(mindHome, { recursive: true });
  const file = configPath(mindHome);
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`);
  await rename(tmp, file);
}

/** Record what MIND has applied so far. Skipped until MIND home exists. */
export async function persistApplied(ctx: StepContext): Promise<void> {
  const read = await readConfig(ctx.answers.mindHome);
  if (read.kind === 'invalid') return;
  if (read.kind === 'absent' && !(await isDirectory(ctx.answers.mindHome))) return;
  await writeConfig(ctx.answers.mindHome, expectedConfig(ctx, read.kind === 'ok' ? read.config : null));
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function probeMindHome(mindHome: string): Promise<MindHomeProbe> {
  const read = await readConfig(mindHome);
  if (read.kind === 'ok') return { kind: 'configured', personaId: read.config.answers.persona.id };
  if (read.kind === 'invalid') return { kind: 'unreadable-config', reason: read.reason };
  return (await isDirectory(mindHome)) ? { kind: 'unconfigured' } : { kind: 'absent' };
}
