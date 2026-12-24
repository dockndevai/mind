import { z } from 'zod';
import { homeAnswersSchema, orchestratorSchema, type HomeAnswers, type Orchestrator, type SetupAnswers } from './answers.js';
import { ORCHESTRATOR_RESTORE_KEYS, ORCHESTRATOR_STEP_IDS, STEP_IDS } from './steps.js';

const stepId = z.enum(STEP_IDS);
const restoreSchema = z.record(z.string(), z.string()).default({});

const recordSchema = z.object({ applied: z.array(stepId).default([]), restore: restoreSchema });

/**
 * One orchestrator as `mind.config.json` keeps it: who it is, and what MIND applied for it and changed that belonged
 * to someone else, so removing it undoes exactly that and nothing it shares with another orchestrator.
 */
export type OrchestratorRecord = Orchestrator & z.output<typeof recordSchema>;

const orchestratorEntry = z.unknown().transform((raw, ctx): OrchestratorRecord => {
  const { applied, restore, ...fields } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const o = orchestratorSchema.safeParse(fields);
  const r = recordSchema.safeParse({ applied, restore });
  if (!o.success || !r.success) {
    for (const issue of [...(o.success ? [] : o.error.issues), ...(r.success ? [] : r.error.issues)]) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
    return z.NEVER;
  }
  return { ...o.data, ...r.data };
});

const pick = (restore: Record<string, string>, keys: readonly string[], inside: boolean): Record<string, string> =>
  Object.fromEntries(Object.entries(restore).filter(([k]) => keys.includes(k) === inside));

/**
 * A config written when MIND had one persona (`answers.persona`, with the channel and model beside it) becomes the
 * same thing with a one-entry orchestrator list. The steps that were applied for the persona move to it.
 */
function migrateSinglePersona(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return input;
  const config = input as { answers?: Record<string, unknown>; applied?: unknown; restore?: unknown; orchestrators?: unknown };
  const answers = config.answers;
  if (answers === undefined || typeof answers !== 'object' || answers === null || !('persona' in answers) || config.orchestrators !== undefined) return input;
  const { persona, channel, model, ...home } = answers;
  const applied = Array.isArray(config.applied) ? (config.applied as string[]) : [];
  const restore = typeof config.restore === 'object' && config.restore !== null ? (config.restore as Record<string, string>) : {};
  const mine = (id: string): boolean => (ORCHESTRATOR_STEP_IDS as readonly string[]).includes(id);
  return {
    ...config,
    answers: home,
    orchestrators: [
      {
        ...(persona as object),
        channel,
        ...(model === undefined ? {} : { model }),
        applied: applied.filter(mine),
        restore: pick(restore, ORCHESTRATOR_RESTORE_KEYS, true),
      },
    ],
    applied: applied.filter((id) => !mine(id)),
    restore: pick(restore, ORCHESTRATOR_RESTORE_KEYS, false),
  };
}

/**
 * Written to `<MIND home>/mind.config.json`. Holds no secrets.
 * `applied` lists the home-wide steps MIND itself applied, so uninstall removes only what MIND added; each
 * orchestrator lists its own.
 */
export const mindConfigSchema = z.preprocess(
  migrateSinglePersona,
  z
    .object({
      mindVersion: z.string(),
      answers: homeAnswersSchema,
      orchestrators: z.array(orchestratorEntry).min(1),
      // `openhands` was a step until ADR-0022.
      applied: z.preprocess((v) => (Array.isArray(v) ? v.filter((id) => id !== 'openhands') : v), z.array(stepId)),
      /** What MIND changed that belonged to someone else, keyed by step, so uninstall can put it back. No secrets. */
      restore: restoreSchema,
    })
    .strict(),
);

export type MindConfig = z.output<typeof mindConfigSchema>;
export const CONFIG_FILE_NAME = 'mind.config.json';

/** The answers that belong to the home, without the orchestrators. */
export function homeOf(answers: SetupAnswers): HomeAnswers {
  return Object.fromEntries(Object.entries(answers).filter(([key]) => key !== 'orchestrators')) as HomeAnswers;
}

/** The answers a config was made from, in the form setup takes them. */
export function answersOf(config: Pick<MindConfig, 'answers' | 'orchestrators'>): SetupAnswers {
  return {
    ...config.answers,
    orchestrators: config.orchestrators.map(({ id, name, role, channel, model, account }) => ({ id, name, role, channel, model, ...(account === undefined ? {} : { account }) })),
  };
}
