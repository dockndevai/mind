import { readBudgetReport } from '@openclaw-mind/harness';
import { z } from 'zod';

const noInput = z.object({}).strict();

/** The budget view of a MIND home. Reads job records and `harness.json`; writes nothing. */
export async function budget(home: string, input: unknown, now: () => Date = () => new Date()) {
  const parsed = noInput.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
  return readBudgetReport(home, now());
}
