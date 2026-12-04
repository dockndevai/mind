import { EVERYONE, HARNESS, USER, jobId as jobIdSchema, messageSchema, teamManifestSchema, type Message, type MessageType, type TeamManifest } from '@openclaw-mind/contracts';
import { appendJsonl, readJsonFile, readJsonl, writeJsonAtomic, type MalformedLine } from '@openclaw-mind/memory';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { layout, parse } from './store.js';

type Party = 'harness' | 'user' | 'member';

/** Who may send and receive each message type (ARCHITECTURE: Meeting). Agents talk to teammates and the harness; only the harness assigns. */
export const ROUTES: Record<MessageType, { from: readonly Party[]; to: readonly Party[] }> = {
  Assign: { from: ['harness'], to: ['member'] },
  TeamChat: { from: ['member'], to: ['member'] },
  PhaseChange: { from: ['harness'], to: ['member'] },
  Teardown: { from: ['harness'], to: ['member'] },
  NeedHuman: { from: ['member'], to: ['harness'] },
  HumanAnswer: { from: ['harness', 'user'], to: ['member'] },
  Progress: { from: ['member'], to: ['harness'] },
};

type Distribute<T> = T extends unknown ? Omit<T, 'id' | 'ts' | 'jobId'> : never;
/** A message before the bus stamps its id, time and job. */
export type NewMessage = Distribute<Message>;

export interface ReadResult {
  messages: Message[];
  malformed: MalformedLine[];
}

/** A team's members plus a lead. The builder leads unless `lead` says otherwise. */
export function buildManifest(job: string, members: readonly { id: string; role: string }[], now: Date, lead?: string): TeamManifest {
  const chosen = lead ?? members.find((m) => m.role === 'builder')?.id;
  if (chosen === undefined) throw new Error(`job ${job} has no builder to lead the team. Name a lead.`);
  return parse(teamManifestSchema, { jobId: job, members, lead: chosen, createdAt: now.toISOString() }, `team for job ${job}`);
}

/**
 * The message bus of one job: `inbox/<agentId>.jsonl`, `discussion.jsonl` and `team.json` under `state/jobs/<job>/a2a/`.
 * The bus belongs to its job, so a message can only reach someone on that job's team.
 */
export function openBus(home: string, job: string, now: () => Date = () => new Date()) {
  parse(jobIdSchema, job, 'job id');
  const dir = join(layout(home).jobDir(job), 'a2a');
  const teamFile = join(dir, 'team.json');
  const inboxFile = (id: string): string => join(dir, 'inbox', `${id}.jsonl`);
  const discussionFile = join(dir, 'discussion.jsonl');

  async function team(): Promise<TeamManifest> {
    const manifest = await readJsonFile(teamFile, teamManifestSchema.nullable(), null);
    if (manifest === null) throw new Error(`job ${job} has no team yet`);
    return manifest;
  }

  const stamp = (m: NewMessage): Message => parse(messageSchema, { ...m, id: randomBytes(6).toString('hex'), jobId: job, ts: now().toISOString() }, 'message');

  function partyOf(id: string, manifest: TeamManifest): Party | undefined {
    if (id === HARNESS) return 'harness';
    if (id === USER) return 'user';
    return manifest.members.some((m) => m.id === id) ? 'member' : undefined;
  }

  async function send(input: NewMessage): Promise<Message> {
    const manifest = await team();
    const message = stamp(input);
    const route = ROUTES[message.type];
    const from = partyOf(message.from, manifest);
    const to = partyOf(message.to, manifest);
    if (from === undefined) throw new Error(`${message.from} is not on job ${job}'s team and cannot send ${message.type}`);
    if (to === undefined) throw new Error(`${message.to} is not on job ${job}'s team. There is no bus between jobs.`);
    if (!route.from.includes(from)) throw new Error(`${message.type} cannot come from ${message.from} (${from})`);
    if (!route.to.includes(to)) throw new Error(`${message.type} cannot go to ${message.to} (${to})`);
    if (message.from === message.to) throw new Error(`${message.from} cannot message itself`);
    await appendJsonl(inboxFile(message.to), messageSchema, message);
    return message;
  }

  /** Returns the messages after the one named by `since`, in file order. An unknown id throws instead of returning everything. */
  async function readFrom(file: string, since: string | undefined): Promise<ReadResult> {
    const { items, malformed } = await readJsonl(file, messageSchema);
    if (since === undefined) return { messages: items, malformed };
    const at = items.findIndex((m) => m.id === since);
    if (at < 0) throw new Error(`no message ${since} in ${file}`);
    return { messages: items.slice(at + 1), malformed };
  }

  return {
    dir,
    team,
    /** Writes `team.json`. A job's team is set once. */
    async createTeam(manifest: TeamManifest): Promise<TeamManifest> {
      const checked = parse(teamManifestSchema, manifest, 'team manifest');
      if (checked.jobId !== job) throw new Error(`manifest is for job ${checked.jobId}, not ${job}`);
      if (await access(teamFile).then(() => true, () => false)) throw new Error(`job ${job} already has a team`);
      await writeJsonAtomic(teamFile, checked);
      return checked;
    },
    send,
    chat: (from: string, to: string, text: string): Promise<Message> => send({ type: 'TeamChat', from, to, payload: { text } }),
    /** Posts to the job's discussion channel, where every member reads. */
    async discuss(from: string, text: string): Promise<Message> {
      const manifest = await team();
      const party = partyOf(from, manifest);
      if (party !== 'member' && party !== 'harness') throw new Error(`${from} is not on job ${job}'s team and cannot post to its discussion`);
      return appendJsonl(discussionFile, messageSchema, stamp({ type: 'TeamChat', from, to: EVERYONE, payload: { text } }));
    },
    /** An agent's inbox. Only a team member or the harness has one. */
    async read(agentId: string, opts: { since?: string } = {}): Promise<ReadResult> {
      const party = partyOf(agentId, await team());
      if (party !== 'member' && party !== 'harness') throw new Error(`${agentId} is not on job ${job}'s team`);
      return readFrom(inboxFile(agentId), opts.since);
    },
    readDiscussion: (opts: { since?: string } = {}): Promise<ReadResult> => readFrom(discussionFile, opts.since),
  };
}
export type Bus = ReturnType<typeof openBus>;
