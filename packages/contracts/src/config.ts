import { z } from 'zod';
import { setupAnswersSchema } from './answers.js';
import { STEP_IDS } from './steps.js';

/**
 * Written to `<MIND home>/mind.config.json`. Holds no secrets.
 * `applied` lists the steps MIND itself applied, so uninstall removes only what MIND added.
 */
export const mindConfigSchema = z
  .object({
    mindVersion: z.string(),
    answers: setupAnswersSchema,
    applied: z.array(z.enum(STEP_IDS)),
    /** What MIND changed that belonged to someone else, keyed by step, so uninstall can put it back. No secrets. */
    restore: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export type MindConfig = z.output<typeof mindConfigSchema>;
export const CONFIG_FILE_NAME = 'mind.config.json';
