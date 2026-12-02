import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE_NAME, homeOf, mindConfigSchema, STEP_IDS, type MindConfig, type MindHomeProbe, type StepId } from '@openclaw-mind/contracts';
import type { OrchestratorState, StepContext } from './step.js';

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

/** An empty string marks a record that undo has put back, so it is dropped. */
const liveRecords = (...sources: Array<Record<string, string> | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(Object.assign({}, ...sources.map((s) => s ?? {}))).filter(([, v]) => v !== '')) as Record<string, string>;

/** The state each orchestrator's steps share with the config: the one the context holds, or a fresh one. */
export function orchestratorState(ctx: StepContext, id: string): OrchestratorState {
  let state = ctx.orchestrators.get(id);
  if (state === undefined) {
    state = { applied: new Set(), restore: {} };
    ctx.orchestrators.set(id, state);
  }
  return state;
}

/** The config this run would leave on disk. Applied steps already on disk are never forgotten. */
export function expectedConfig(ctx: StepContext, existing: MindConfig | null): MindConfig {
  return {
    mindVersion: ctx.mindVersion,
    answers: homeOf(ctx.answers),
    orchestrators: ctx.answers.orchestrators.map((o) => {
      const before = existing?.orchestrators.find((e) => e.id === o.id);
      const state = orchestratorState(ctx, o.id);
      return { ...o, applied: inStepOrder([...(before?.applied ?? []), ...state.applied]), restore: liveRecords(before?.restore, state.restore) };
    }),
    applied: inStepOrder([...(existing?.applied ?? []), ...ctx.applied]),
    restore: liveRecords(existing?.restore, ctx.restore),
  };
}

/**
 * The config for what is left after an undo: the records the context holds now, without the orchestrator `without`
 * when it is gone for good. Written after each step is undone, so an interrupted undo resumes where it stopped.
 */
export function remainingConfig(ctx: StepContext, config: MindConfig, without?: string): MindConfig {
  return {
    ...config,
    orchestrators: config.orchestrators
      .filter((o) => o.id !== without)
      .map((o) => {
        const state = orchestratorState(ctx, o.id);
        return { ...o, applied: inStepOrder(state.applied), restore: liveRecords(state.restore) };
      }),
    applied: inStepOrder(ctx.applied),
    restore: liveRecords(ctx.restore),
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
  if (read.kind === 'ok') return { kind: 'configured', orchestratorIds: read.config.orchestrators.map((o) => o.id) };
  if (read.kind === 'invalid') return { kind: 'unreadable-config', reason: read.reason };
  return (await isDirectory(mindHome)) ? { kind: 'unconfigured' } : { kind: 'absent' };
}
