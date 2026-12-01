import { z } from 'zod';

/** Name of the file MIND writes into MIND home. Kept in step with `CONFIG_FILE_NAME` in `@openclaw-mind/contracts`. */
export const CONFIG_FILE_NAME = 'mind.config.json';

/**
 * The part of `mind.config.json` this extension reads. It is deliberately looser than the CLI's own schema:
 * a newer `mind` may add step ids or fields, and an older extension must keep reporting instead of failing.
 */
const configViewSchema = z.object({
  mindVersion: z.string(),
  applied: z.array(z.string()),
  answers: z.object({
    mindHome: z.string(),
    persona: z.object({ id: z.string(), name: z.string() }),
  }),
});

export interface MindStatus {
  mindVersion: string;
  mindHome: string;
  persona: { id: string; name: string };
  /** Step ids MIND has applied on this machine, in apply order. */
  appliedSteps: string[];
}

export type StatusResult = { kind: 'ok'; status: MindStatus } | { kind: 'error'; message: string };

/**
 * Turns the text of `<MIND home>/mind.config.json` (null when the file does not exist) into a status.
 * Pure: the caller does the file read.
 */
export function readStatus(mindHome: string, configText: string | null): StatusResult {
  const where = `${mindHome}/${CONFIG_FILE_NAME}`;
  if (configText === null) {
    return { kind: 'error', message: `No ${CONFIG_FILE_NAME} in ${mindHome}. Run \`mind setup\`.` };
  }
  let json: unknown;
  try {
    json = JSON.parse(configText);
  } catch {
    return { kind: 'error', message: `${where} is not valid JSON. Fix it or run \`mind setup\`.` };
  }
  const parsed = configViewSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    return { kind: 'error', message: `${where} is not a MIND config: ${issues}` };
  }
  const { mindVersion, applied, answers } = parsed.data;
  return { kind: 'ok', status: { mindVersion, mindHome: answers.mindHome, persona: answers.persona, appliedSteps: applied } };
}
