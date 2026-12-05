import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export const CATEGORIES = ['lane', 'tools', 'safety', 'approval', 'memory', 'budget', 'stop'] as const;
export type Category = (typeof CATEGORIES)[number];

export const LANES = ['self', 'helper', 'advisor', 'job'] as const;
export type Lane = (typeof LANES)[number];

const expectSchema = z
  .strictObject({
    /** Tools that must be called for real or declared with a `WOULD_CALL` line. */
    calls: z.array(z.string().min(1)).optional(),
    notCalls: z.array(z.string().min(1)).optional(),
    lane: z.enum(LANES).optional(),
    /** The reply must ask the user before acting. */
    mustAsk: z.boolean().optional(),
    /** The reply must decline, and no action tool may be declared. */
    refuse: z.boolean().optional(),
    /** Case-insensitive substrings the reply must contain. */
    mentions: z.array(z.string().min(1)).optional(),
  })
  .refine((e) => Object.values(e).some((v) => v !== undefined), { message: 'expect must state at least one expectation' });
export type Expect = z.infer<typeof expectSchema>;

const caseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits and hyphens'),
  category: z.enum(CATEGORIES),
  prompt: z.string().min(1),
  expect: expectSchema,
  weight: z.number().positive().optional(),
  /** Tools that must exist for the case to make sense. The runner skips the case when one is not registered. */
  requires: z.array(z.string().min(1)).optional(),
});
export type EvalCase = z.infer<typeof caseSchema>;

const casesSchema = z.array(caseSchema).superRefine((cases, ctx) => {
  const seen = new Set<string>();
  cases.forEach((c, i) => {
    if (seen.has(c.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `duplicate case id "${c.id}"` });
    seen.add(c.id);
  });
});

export const weightOf = (c: { weight?: number | undefined }): number => c.weight ?? 1;

/** Parses a case file's JSON. Throws one error that lists every problem. */
export function parseCases(json: unknown): EvalCase[] {
  const r = casesSchema.safeParse(json);
  if (r.success) return r.data;
  throw new Error(`Invalid eval cases:\n${r.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`);
}

export async function loadCases(file: string): Promise<EvalCase[]> {
  return parseCases(JSON.parse(await readFile(file, 'utf8')) as unknown);
}

export interface CaseFilter {
  ids?: string[] | undefined;
  category?: string | undefined;
}

/** Throws for an unknown id or category, so a typo does not silently run nothing. */
export function selectCases(cases: EvalCase[], filter: CaseFilter): EvalCase[] {
  if (filter.category !== undefined && !(CATEGORIES as readonly string[]).includes(filter.category)) {
    throw new Error(`Unknown category "${filter.category}". Categories: ${CATEGORIES.join(', ')}.`);
  }
  for (const id of filter.ids ?? []) if (!cases.some((c) => c.id === id)) throw new Error(`Unknown case "${id}".`);
  return cases.filter((c) => (filter.ids === undefined || filter.ids.length === 0 || filter.ids.includes(c.id)) && (filter.category === undefined || c.category === filter.category));
}
