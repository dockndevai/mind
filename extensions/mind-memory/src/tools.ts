import { failingRoles, failingSkills, openMemory, recentEntries } from '@openclaw-mind/memory';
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
