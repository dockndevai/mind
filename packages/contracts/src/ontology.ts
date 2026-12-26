import { z } from 'zod';

/**
 * ARCHITECTURE: Ontology and graph. One typed vocabulary over the files MIND already keeps. Nothing here is recorded by
 * hand: `services/graph` derives every node and edge from existing state, so the tables below are the whole schema.
 *
 * Considered and dropped, because no file records them: `Person` (the user is never an entity in any store, and
 * USER.md is free text) and `Tool` (the audit log holds free-text command lines, high in volume and sensitive; no store
 * says which tool a job or skill used).
 */

const slug = /^[a-z0-9][a-z0-9-]*$/;
const name = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface EntityTypeSpec {
  /** The id prefix: ids read `<prefix>:<key>`. */
  prefix: string;
  /** What the key looks like, for people. */
  idFormat: string;
  /** The key must match this. */
  key: RegExp;
  /** Property names a viewer shows beside the label. */
  display: readonly string[];
  /** The files the nodes come from. */
  source: string;
  description: string;
}

export const ENTITY_TYPES = {
  Project: { prefix: 'project', idFormat: 'project:<name>', key: name, display: ['repos'], source: 'projects/<name>/project.json, job and ledger project names', description: 'A registered body of work: its repositories, jobs and decisions.' },
  Repo: { prefix: 'repo', idFormat: 'repo:<absolute path>', key: /^\/.+/, display: ['branch', 'remote'], source: 'job.json repo, project.json repos, state/machine/repos.json', description: 'A git repository, by the real path jobs record.' },
  Job: { prefix: 'job', idFormat: 'job:<job id>', key: name, display: ['type', 'phase', 'outcome', 'costUsd'], source: 'state/jobs/<id>/job.json, state/ledger.jsonl', description: 'One unit of work moving through the phases. `outcome` is the ledger outcome, or the phase for a job that has none.' },
  Agent: { prefix: 'agent', idFormat: 'agent:<id>', key: slug, display: ['kind', 'role'], source: 'mind.config.json orchestrators, state/roster.json, jobs agents', description: 'An orchestrator, a resident, or a temporary hire.' },
  Skill: { prefix: 'skill', idFormat: 'skill:<name>', key: /^[a-z0-9][a-z0-9._+-]*$/, display: ['library', 'version'], source: 'skills/index.json, job agents, state/ledger.jsonl', description: 'A capability: a library skill, or a skill name a job asked for.' },
  Issue: { prefix: 'issue', idFormat: 'issue:<owner/name>#<n>', key: /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+#\d+$/, display: ['status', 'severity', 'triage'], source: 'state/triage/queue.json (a queue item is the issue plus its triage state)', description: 'A GitHub issue triage has looked at.' },
  Schedule: { prefix: 'schedule', idFormat: 'schedule:<id>', key: slug, display: ['cadence', 'enabled'], source: 'state/schedules.json, state/schedules/runs.jsonl', description: 'Work that recurs.' },
  Lesson: { prefix: 'lesson', idFormat: 'lesson:<source>:<10 hex of the normalised rule>', key: /^[a-z0-9][a-z0-9-]*:[0-9a-f]{10}$/, display: ['source', 'confidence'], source: 'state/lessons.json (source user), agents/<id>/memory/lessons.md (source the orchestrator)', description: 'A correction the user taught, or a rule a reflection wrote.' },
  Decision: { prefix: 'decision', idFormat: 'decision:<id>', key: name, display: ['title'], source: 'state/decisions.jsonl', description: 'What was decided and why.' },
  Route: { prefix: 'route', idFormat: 'route:<ISO time>', key: /^\d{4}-\d{2}-\d{2}T.+$/, display: ['kind', 'lane', 'model', 'outcome'], source: 'state/routing.jsonl', description: 'One lane and model choice and how it went. The id is the one reflection evidence already uses.' },
  Approval: { prefix: 'approval', idFormat: 'approval:<ap_id>', key: /^ap_[0-9a-f]{8}$/, display: ['status', 'level'], source: 'state/approvals/*.json', description: 'A request the user was asked to answer.' },
  Problem: { prefix: 'problem', idFormat: 'problem:<kind>-<10 hex of what it is about>', key: /^[a-z]+-[0-9a-f]{10}$/, display: ['kind', 'jobs', 'solved'], source: 'job.json history', description: 'Something that stopped jobs or sent their work back: a failed test, a refused command, a failed review. The same one in two jobs is one node.' },
  Machine: { prefix: 'machine', idFormat: 'machine:local | machine:<worker id>', key: slug, display: ['platform'], source: 'state/machine/repos.json, state/workers/<id>/worker.json', description: 'This Mac, or a remote worker.' },
} as const satisfies Record<string, EntityTypeSpec>;

export type EntityType = keyof typeof ENTITY_TYPES;
export const ENTITY_TYPE_NAMES = Object.keys(ENTITY_TYPES) as [EntityType, ...EntityType[]];
export const entityTypeSchema = z.enum(ENTITY_TYPE_NAMES);

const TYPE_BY_PREFIX = new Map<string, EntityType>(ENTITY_TYPE_NAMES.map((t) => [ENTITY_TYPES[t].prefix, t]));
export const MAX_ENTITY_ID_CHARS = 600;

export type EntityId = string & z.BRAND<'EntityId'>;

/** `type` and `key` of an id, or undefined when it is not an id of the ontology. */
export function splitEntityId(id: string): { type: EntityType; key: string } | undefined {
  const colon = id.indexOf(':');
  if (colon < 1 || id.length > MAX_ENTITY_ID_CHARS || /[\r\n]/.test(id)) return undefined;
  const type = TYPE_BY_PREFIX.get(id.slice(0, colon));
  const key = id.slice(colon + 1);
  return type === undefined || !ENTITY_TYPES[type].key.test(key) ? undefined : { type, key };
}

/** An id parsed at the boundary: its prefix names a type and its key has that type's shape. */
export const entityIdSchema = z
  .string()
  .refine((id) => splitEntityId(id) !== undefined, 'not an entity id: use <type>:<key>, such as job:<id> or repo:/abs/path')
  .brand<'EntityId'>();

/** Builds an id, or throws when the key does not fit the type. */
export function entityId(type: EntityType, key: string): EntityId {
  return entityIdSchema.parse(`${ENTITY_TYPES[type].prefix}:${key}`);
}

/** The id when it is valid, else undefined. */
export const parseEntityId = (id: string): EntityId | undefined => {
  const r = entityIdSchema.safeParse(id);
  return r.success ? r.data : undefined;
};

export interface RelationSpec {
  name: string;
  from: readonly EntityType[];
  to: readonly EntityType[];
  description: string;
  /** Edge properties, when it has any. */
  props?: string;
}

/** Every relation the graph holds. An edge outside its row is refused. */
export const RELATIONS = [
  { name: 'works_on', from: ['Job'], to: ['Repo'], description: 'The job runs in this repository.' },
  { name: 'in_project', from: ['Job'], to: ['Project'], description: 'The job belongs to this project, as it recorded.' },
  { name: 'belongs_to', from: ['Repo'], to: ['Project'], description: 'The project registered this repository.' },
  { name: 'worked_on', from: ['Agent'], to: ['Job'], description: 'The agent took part in the job.', props: 'role' },
  { name: 'used_skill', from: ['Job'], to: ['Skill'], description: 'An agent of the job was hired or equipped for this skill.' },
  { name: 'equipped', from: ['Agent'], to: ['Skill'], description: 'The resident has this skill.', props: 'via: library | own' },
  { name: 'fixed_by', from: ['Issue'], to: ['Job'], description: 'A fix job was started for the issue.' },
  { name: 'filed_in', from: ['Issue'], to: ['Repo'], description: 'The issue belongs to a repository with a local checkout.' },
  { name: 'learned_from', from: ['Lesson'], to: ['Job', 'Route'], description: 'The lesson cites this job or routing record as evidence.' },
  { name: 'about', from: ['Decision', 'Lesson'], to: ['Project', 'Repo', 'Job', 'Agent', 'Skill', 'Issue'], description: 'The decision or lesson concerns this entity.' },
  { name: 'led_to', from: ['Route'], to: ['Job'], description: 'The routing choice started this job.' },
  { name: 'made_by', from: ['Route'], to: ['Agent'], description: 'The orchestrator that chose the lane.' },
  { name: 'created', from: ['Schedule'], to: ['Job'], description: 'A run of the schedule created this job.' },
  { name: 'owned_by', from: ['Schedule'], to: ['Agent'], description: 'The orchestrator that gets the schedule\'s notices.' },
  { name: 'approval_for', from: ['Approval'], to: ['Job'], description: 'The request was made by this job.' },
  { name: 'parked_on', from: ['Job'], to: ['Approval', 'Agent'], description: 'The job waited on this approval, or on the agent that asked a question.', props: 'kind: the park kind' },
  { name: 'hit', from: ['Job'], to: ['Problem'], description: 'The job ran into this problem.', props: 'cause, fix, solved, times, waitedMinutes' },
  { name: 'on_machine', from: ['Repo'], to: ['Machine'], description: 'The checkout lives on this machine.' },
  { name: 'ran_on', from: ['Job'], to: ['Machine'], description: 'A remote worker ran the job.' },
] as const satisfies readonly RelationSpec[];

export type RelationName = (typeof RELATIONS)[number]['name'];
export const RELATION_NAMES = RELATIONS.map((r) => r.name) as [RelationName, ...RelationName[]];
export const relationSchema = z.enum(RELATION_NAMES);
export const relationSpec = (n: RelationName): RelationSpec => RELATIONS.find((r) => r.name === n) as RelationSpec;

const propValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export const propsSchema = z.record(z.string(), propValue);
export type NodeProps = z.infer<typeof propsSchema>;
const isoTime = z.iso.datetime({ offset: true });

export const nodeSchema = z
  .object({
    id: entityIdSchema,
    type: entityTypeSchema,
    label: z.string().max(300),
    /** When the thing happened or was created, for time filters. */
    at: isoTime.optional(),
    props: propsSchema.default({}),
  })
  .refine((n) => splitEntityId(n.id)?.type === n.type, 'the id prefix does not match the type');
export type GraphNode = z.output<typeof nodeSchema>;

export const edgeSchema = z
  .object({
    from: entityIdSchema,
    to: entityIdSchema,
    relation: relationSchema,
    at: isoTime.optional(),
    props: propsSchema.optional(),
  })
  .superRefine((e, ctx) => {
    const spec = relationSpec(e.relation);
    const from = splitEntityId(e.from)?.type;
    const to = splitEntityId(e.to)?.type;
    if (from === undefined || !spec.from.includes(from)) ctx.addIssue({ code: 'custom', message: `${e.relation} does not start at a ${from ?? 'unknown'}` });
    if (to === undefined || !spec.to.includes(to)) ctx.addIssue({ code: 'custom', message: `${e.relation} does not end at a ${to ?? 'unknown'}` });
  });
export type GraphEdge = z.output<typeof edgeSchema>;

/** `state/graph/meta.json`. */
export const graphMetaSchema = z.object({
  version: z.literal(1),
  /** When the files were last written from a successful build. Absent while every build so far has failed. */
  builtAt: isoTime.optional(),
  /** When a build was last tried, so a failing one is not retried every sweep. */
  attemptedAt: isoTime,
  counts: z.object({ nodes: z.record(z.string(), z.number().int()), edges: z.record(z.string(), z.number().int()) }),
  /** Sources an extractor could not read, with why. The graph is built from the rest. */
  skipped: z.array(z.object({ source: z.string(), reason: z.string() })),
  /** Edges dropped because an end was not a node, or did not fit its relation. */
  droppedEdges: z.number().int().nonnegative(),
  /** Memory-wiki pages written, when the build wrote them. */
  wikiPages: z.number().int().nonnegative().optional(),
  lastError: z.string().optional(),
});
export type GraphMeta = z.infer<typeof graphMetaSchema>;

/** Files under `<MIND home>/state/graph/`. */
export const GRAPH_FILES = { dir: 'graph', nodes: 'nodes.jsonl', edges: 'edges.jsonl', meta: 'meta.json' } as const;

/** Where the wiki pages go under an orchestrator's `memory/` folder. */
export const GRAPH_WIKI_DIR = 'graph';
