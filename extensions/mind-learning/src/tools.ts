import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEntityId } from '@openclaw-mind/contracts';
import { orchestratorsWithLessons, readLessons, readReflections } from '@openclaw-mind/harness';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

export const lessonsInput = z
  .object({
    filter: z.string().trim().min(1).max(200).optional(),
    about: z
      .string()
      .trim()
      .refine((id) => parseEntityId(id) !== undefined, 'not an entity id: use <type>:<key>, such as repo:/abs/path, project:<name>, skill:<name> or job:<id>')
      .optional(),
  })
  .strict();
export const noInput = z.object({}).strict();

/**
 * The lessons the calling orchestrator reflected from its own record, optionally only those that contain every word of
 * `filter`. Without a caller id (a call from outside an orchestrator) it reads every orchestrator's file.
 */
export async function lessons(home: string, input: unknown, agentId?: string) {
  const { filter, about } = parseInput(lessonsInput, input);
  const owners = agentId === undefined ? await orchestratorsWithLessons(home) : [agentId];
  const found = (await Promise.all(owners.map(async (id) => (await readLessons(home, id, filter, about)).lessons.map((l) => ({ ...(agentId === undefined ? { orchestrator: id } : {}), ...l }))))).flat();
  const last = (await readReflections(home)).filter((r) => r.outcome !== 'failed').pop();
  const fresh = last === undefined ? 'No reflection has run yet.' : `Last reflected ${last.date}.`;
  return {
    lessons: found,
    lastReflection: last?.date ?? null,
    message:
      found.length === 0
        ? `No lessons${filter === undefined ? '' : ` matching "${filter}"`}${about === undefined ? '' : ` about ${about}`}. ${fresh}`
        : `${found.length} lesson${found.length === 1 ? '' : 's'}${filter === undefined ? '' : ` matching "${filter}"`}${about === undefined ? '' : ` about ${about}`}, strongest first. ${fresh} They are advice from past records: weigh them, and let the user's words win.`,
  };
}

/** Starts `mind reflect` detached from the caller, so it outlives the tool call and the Gateway's turn. */
export type ReflectStarter = (args: string[], logFile: string) => void;

/** `node <mindCli> reflect ...`. The arguments are a fixed array, so nothing from the model reaches a shell. */
export const detachedStarter =
  (opts: { mindCli: string; node?: string }): ReflectStarter =>
  (args, logFile) => {
    const log = openSync(logFile, 'a');
    try {
      const child = spawn(opts.node ?? process.execPath, [opts.mindCli, ...args], { detached: true, stdio: ['ignore', log, log] });
      child.on('error', () => undefined);
      child.unref();
    } finally {
      closeSync(log);
    }
  };

/**
 * Starts a reflection for the calling orchestrator now and returns at once. It takes minutes and a few cents of the
 * mid tier, and writes to `memory/lessons.md` when it ends: say so, and read `mind_reflected_lessons` later.
 */
export async function startReflection(opts: { home: string; mindCli: string; agentId?: string | undefined; start: ReflectStarter }, input: unknown) {
  parseInput(noInput, input);
  await access(opts.mindCli).catch(() => {
    throw new Error(`The mind CLI is not at ${opts.mindCli}. Run \`pnpm build\` in the MIND checkout, then \`mind setup\`.`);
  });
  const dir = join(opts.home, 'state', 'learning');
  mkdirSync(dir, { recursive: true });
  opts.start(['reflect', '--home', opts.home, ...(opts.agentId === undefined ? [] : ['--orchestrator', opts.agentId])], join(dir, 'reflect.log'));
  return { started: true, message: 'A reflection is running in the background. It reads your routing record and finished jobs since the last one and rewrites memory/lessons.md when it ends, usually within a few minutes. Call mind_reflected_lessons then.' };
}
