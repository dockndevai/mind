import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { listWork, readWorkNotes, recordWork, renderEarlierWork, saveStands, workName, MAX_STANDS_CHARS } from '@openclaw-mind/harness';
import { z } from 'zod';
import { parseInput } from './tools.js';

/**
 * ARCHITECTURE: Context, Work notes. What an orchestrator's helper is given when it starts and what is kept when it ends.
 * The orchestrator names the work in the helper's label; the rest happens here, so it does not depend on being remembered.
 */

/** The orchestrator a session belongs to, and whether it is a conversation, as opposed to a helper or a scheduled turn. */
async function caller(home: string, sessionKey: string | undefined): Promise<{ id: string; chat: boolean } | undefined> {
  const [, id, kind = ''] = /^agent:([^:]+):(.*)$/.exec(sessionKey ?? '') ?? [];
  if (id === undefined || !/^[\w-]+$/.test(id)) return undefined;
  const ours = await access(join(home, 'agents', id, 'AGENTS.md')).then(() => true, () => false);
  return ours ? { id, chat: !/(^|:)subagent:/.test(kind) && !/^(schedule-|cron:)/.test(kind) } : undefined;
}

/** Names that say what kind of task it is, not what it is about, so unrelated work would share one file. */
const TOO_VAGUE = new Set(['research', 'task', 'helper', 'work', 'misc', 'general', 'search', 'lookup', 'question', 'browser', 'web', 'project', 'topic', 'test']);

/** `keycloak-spi: read the docs` is work `keycloak-spi`, task `read the docs`. */
export function splitLabel(label: unknown): { work: string; what: string } | undefined {
  const [, name = '', what = ''] = /^([^:]{1,64}):\s*(\S.*)$/s.exec(typeof label === 'string' ? label.trim() : '') ?? [];
  const work = workName(name);
  return work === undefined || TOO_VAGUE.has(work) ? undefined : { work, what };
}

const known = (names: readonly string[]): string => (names.length === 0 ? '' : ` Work you have notes on: ${names.join(', ')}. Reuse a name when it is the same work.`);

export type SpawnDecision = { block: true; blockReason: string } | { params: Record<string, unknown> } | undefined;

/**
 * Called before a helper starts. From a chat it must say which work it is for. It is given that work's notes at the end
 * of its task, and its session is archived as soon as it has reported, since what matters is then in the notes.
 */
export async function beforeSpawn(home: string, sessionKey: string | undefined, params: Record<string, unknown>): Promise<SpawnDecision> {
  const by = await caller(home, sessionKey);
  if (by === undefined || (params['runtime'] ?? 'subagent') !== 'subagent') return undefined;
  const label = splitLabel(params['label']);
  if (label === undefined) {
    if (!by.chat) return undefined;
    return { block: true, blockReason: `Say which work this helper is for: set label to "<project or topic>: <task>", such as "gmail: archive promotions" or "coffee-grinder: compare two models", and call again. Name the subject, not the kind of task.${known(await listWork(home, by.id))}` };
  }
  const once = params['mode'] !== 'session' && params['thread'] !== true && params['visible'] !== true;
  const earlier = renderEarlierWork(await readWorkNotes(home, by.id, label.work));
  const task = params['task'];
  return {
    params: {
      ...params,
      ...(once ? { cleanup: params['cleanup'] ?? 'delete' } : {}),
      ...(earlier === undefined || typeof task !== 'string' ? {} : { task: `${task}\n\n---\n\n${earlier}` }),
    },
  };
}

/** The text of the last thing the helper said, which is its report. */
export function lastReply(messages: readonly unknown[]): string {
  for (const m of [...messages].reverse()) {
    const { role, content } = (m ?? {}) as { role?: string; content?: unknown };
    if (role !== 'assistant') continue;
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { type?: string; text?: string }) => (c.type === 'text' ? c.text ?? '' : '')).join('\n') : '';
    if (text.trim() !== '') return text.trim();
  }
  return '';
}

/** Keeps a finished helper's report under the work it was for. */
export async function helperEnded(home: string, h: { childSessionKey: string; label?: string | undefined; outcome: string; at: Date }, messages: () => Promise<readonly unknown[]>): Promise<void> {
  const by = await caller(home, h.childSessionKey);
  const label = splitLabel(h.label);
  if (by === undefined || label === undefined) return;
  const report = lastReply(await messages().catch(() => []));
  await recordWork(home, by.id, label.work, {
    ref: `helper ${h.childSessionKey.split(':').at(-1)?.slice(0, 8) ?? ''}`,
    at: h.at.toISOString(),
    title: label.what,
    outcome: h.outcome === 'ok' ? 'done' : h.outcome,
    text: report === '' ? 'It left no report.' : report,
  });
}

export const workInput = z.object({ work: z.string().trim().min(1).max(64).optional(), stands: z.string().trim().min(1).max(MAX_STANDS_CHARS).optional() }).strict();

/** `mind_work`: the names of all work, one work's notes, or a new "Where it stands". */
export async function work(home: string, input: unknown, orchestrator: string | undefined) {
  const v = parseInput(workInput, input);
  if (orchestrator === undefined) throw new Error('Only an orchestrator has work notes.');
  if (v.work === undefined) {
    if (v.stands !== undefined) throw new Error('Invalid input: work: name the work these notes are for');
    return { work: await listWork(home, orchestrator) };
  }
  const name = workName(v.work);
  if (name === undefined) throw new Error('Invalid input: work: needs letters or digits');
  if (v.stands !== undefined) await saveStands(home, orchestrator, name, v.stands);
  const notes = await readWorkNotes(home, orchestrator, name);
  return notes ?? { work: name, message: `No notes on "${name}" yet.${known(await listWork(home, orchestrator))}` };
}
