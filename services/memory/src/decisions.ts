import { decisionSchema, MEMORY_FILES, type Decision, type NewDecision } from '@openclaw-mind/contracts';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { appendJsonl, readJsonl, type MalformedLine } from './files.js';

/** Decisions that no later decision supersedes, optionally for one project. Oldest first. */
export function activeDecisions(all: readonly Decision[], filter: { project?: string | undefined } = {}): Decision[] {
  const superseded = new Set(all.flatMap((d) => (d.supersedes === undefined ? [] : [d.supersedes])));
  return all.filter((d) => !superseded.has(d.id) && (filter.project === undefined || d.project === filter.project));
}

export function openDecisions(stateDir: string, now: () => Date = () => new Date()) {
  const file = join(stateDir, MEMORY_FILES.decisions);
  const read = async (): Promise<{ decisions: Decision[]; malformed: MalformedLine[] }> => {
    const { items, malformed } = await readJsonl(file, decisionSchema);
    return { decisions: items, malformed };
  };
  const write = async (input: NewDecision, supersedes?: string): Promise<string> => {
    const id = `d_${randomBytes(4).toString('hex')}`;
    await appendJsonl(file, decisionSchema, { ...input, id, ts: now().toISOString(), ...(supersedes === undefined ? {} : { supersedes }) });
    return id;
  };
  return {
    file,
    read,
    /** Appends a decision and returns its id. */
    record: (input: NewDecision): Promise<string> => write(input),
    list: async (filter: { project?: string | undefined } = {}): Promise<Decision[]> => activeDecisions((await read()).decisions, filter),
    /** Records `input` as the replacement for `id`, which then drops out of `list`. Returns the new id. */
    supersede: async (id: string, input: NewDecision): Promise<string> => {
      const { decisions } = await read();
      if (!decisions.some((d) => d.id === id)) throw new Error(`No decision with id ${id}.`);
      if (!activeDecisions(decisions).some((d) => d.id === id)) throw new Error(`Decision ${id} is already superseded.`);
      return write(input, id);
    },
  };
}
export type Decisions = ReturnType<typeof openDecisions>;
