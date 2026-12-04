import { ROUTING_LANES, ROUTING_OUTCOMES, routingKindSchema } from '@openclaw-mind/contracts';
import { failingRoles, failingSkills, knownKinds, openMemory, recentEntries, renderRouteAdvice, routeAdvice as routeAdviceFor } from '@openclaw-mind/memory';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

const text = (max: number) => z.string().trim().min(1).max(max);
const project = text(64);

export const learnInput = z.object({ text: text(500) }).strict();
export const decideInput = z.object({ title: text(120), decision: text(1000), why: text(1000), project: project.optional() }).strict();
export const decisionsInput = z.object({ project: project.optional() }).strict();
export const ledgerInput = z
  .object({ role: text(64).optional(), skills: z.array(text(64)).max(20).optional(), failing: z.boolean().optional() })
  .strict();
export const noInput = z.object({}).strict();

const LEDGER_LIMIT = 20;
const UNKNOWN_ORCHESTRATOR = 'unknown';
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const malformedNote = (n: number): string => (n === 0 ? '' : ` ${plural(n, 'malformed line')} skipped.`);

export async function learn(home: string, input: unknown) {
  const { text } = parseInput(learnInput, input);
  const { lesson, created } = await openMemory(home).lessons.learn(text);
  return { created, lesson: lesson.text, message: created ? `Learned: ${lesson.text}` : `Already known, moved to the front: ${lesson.text}` };
}

export async function lessons(home: string, input: unknown) {
  parseInput(noInput, input);
  const all = (await openMemory(home).lessons.all()).map((l) => ({ text: l.text, addedAt: l.addedAt }));
  return { lessons: all, message: all.length === 0 ? 'No lessons yet.' : `${plural(all.length, 'lesson')}, newest first.` };
}

export async function decide(home: string, input: unknown) {
  const { title, decision, why, project } = parseInput(decideInput, input);
  const id = await openMemory(home).decisions.record({ title, decision, rationale: why, ...(project === undefined ? {} : { project }) });
  return { id, message: `Recorded decision ${id}: ${title}` };
}

export async function decisions(home: string, input: unknown) {
  const { project } = parseInput(decisionsInput, input);
  const store = openMemory(home).decisions;
  const [active, { malformed }] = await Promise.all([store.list({ project }), store.read()]);
  const rows = active.map((d) => ({ id: d.id, date: d.ts.slice(0, 10), title: d.title, decision: d.decision, why: d.rationale, ...(d.project === undefined ? {} : { project: d.project }) }));
  const scope = project === undefined ? '' : ` for ${project}`;
  return { decisions: rows, message: `${rows.length === 0 ? 'No decisions' : plural(rows.length, 'active decision')} recorded${scope}.${malformedNote(malformed.length)}` };
}

export async function ledger(home: string, input: unknown) {
  const { role, skills, failing } = parseInput(ledgerInput, input);
  const { entries, malformed } = await openMemory(home).ledger.read();
  if (failing === true) {
    const roles = failingRoles(entries);
    const skillRows = failingSkills(entries);
    const count = roles.length + skillRows.length;
    return {
      failingRoles: roles,
      failingSkills: skillRows,
      message: `${count === 0 ? 'No role or skill is failing' : `${plural(roles.length, 'role')} and ${plural(skillRows.length, 'skill')} keep failing`}.${malformedNote(malformed.length)}`,
    };
  }
  const shown = recentEntries(entries, { role, skills, limit: LEDGER_LIMIT }).map((e) => ({
    date: e.ts.slice(0, 10),
    job: e.job,
    project: e.project,
    role: e.role,
    outcome: e.outcome,
    model: e.model,
    skills: e.skills,
  }));
  return { entries: shown, message: `${shown.length === 0 ? 'The ledger has no matching entries' : `${plural(shown.length, 'ledger entry')}, newest first`}.${malformedNote(malformed.length)}` };
}

export const routeRecordInput = z
  .object({
    kind: routingKindSchema,
    task: z.string().trim().min(1).max(200),
    lane: z.enum(ROUTING_LANES),
    model: text(64),
    outcome: z.enum(ROUTING_OUTCOMES),
    corrected: z.boolean(),
    costUsd: z.number().nonnegative().optional(),
    jobId: text(128).optional(),
    note: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export const routeAdviceInput = z.object({ kind: routingKindSchema.optional(), limit: z.number().int().min(1).max(100).optional() }).strict();

/** `orchestrator` is the agent that called the tool, as OpenClaw reports it. */
export async function routeRecord(home: string, input: unknown, orchestrator: string | undefined) {
  const { task, note, ...rest } = parseInput(routeRecordInput, input);
  const oneLine = (s: string): string => s.replace(/\s+/g, ' ');
  const record = await openMemory(home).routing.record({
    ...rest,
    task: oneLine(task),
    ...(note === undefined ? {} : { note: oneLine(note) }),
    orchestrator: orchestrator ?? UNKNOWN_ORCHESTRATOR,
  });
  return { recorded: true, message: `Recorded ${record.outcome} for ${record.kind}: ${record.lane} on ${record.model}.` };
}

/** With a kind, how each lane and model did on it. Without one, the kinds recorded so far. */
export async function routeAdvice(home: string, input: unknown, orchestrator: string | undefined) {
  const { kind, limit } = parseInput(routeAdviceInput, input);
  const { records, malformed } = await openMemory(home).routing.read();
  if (kind === undefined) {
    const kinds = knownKinds(records, orchestrator);
    return { kinds, message: `${kinds.length === 0 ? 'No task kinds recorded yet. Pick a short kebab-case slug.' : `${plural(kinds.length, 'known kind')}, most used first. Reuse one of these slugs when it fits.`}${malformedNote(malformed.length)}` };
  }
  const advice = routeAdviceFor(records, { kind, orchestrator, limit });
  return { ...advice, message: `${renderRouteAdvice(advice)}${malformedNote(malformed.length)}` };
}
