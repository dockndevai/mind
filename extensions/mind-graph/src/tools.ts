import { ENTITY_TYPE_NAMES, JOB_TYPES, RELATION_NAMES } from '@openclaw-mind/contracts';
import { find, loadGraph, neighbors, nodeView, readMeta, resolveSince, similarJobs, type Graph } from '@openclaw-mind/graph';
import { knownProblems, learningReport, learningText, openJobs, problemLine } from '@openclaw-mind/harness';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

const since = z.string().trim().min(1).max(40).describe('An ISO date, or a span back from now: 30d, 12h, 2w.');
const limit = z.number().int().min(1).max(100);

export const findInput = z
  .object({
    type: z.enum(ENTITY_TYPE_NAMES).optional(),
    text: z.string().trim().min(1).max(200).optional(),
    where: z.record(z.string().max(60), z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
    since: since.optional(),
    limit: limit.optional(),
  })
  .strict();

export const neighborsInput = z
  .object({
    id: z.string().trim().min(1).max(600),
    relation: z.enum(RELATION_NAMES).optional(),
    direction: z.enum(['out', 'in', 'both']).optional(),
    depth: z.number().int().min(1).max(3).optional(),
    since: since.optional(),
    limit: limit.optional(),
  })
  .strict();

export const similarInput = z
  .object({
    repo: z.string().trim().min(1).max(600).optional(),
    project: z.string().trim().min(1).max(100).optional(),
    type: z.enum(JOB_TYPES).optional(),
    skills: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    text: z.string().trim().min(1).max(500).optional(),
    k: z.number().int().min(1).max(20).optional(),
  })
  .strict()
  .refine((v) => v.repo !== undefined || v.project !== undefined || v.type !== undefined || v.skills !== undefined || v.text !== undefined, 'say something about the job: repo, project, type, skills or text');

export const problemsInput = z.object({ project: z.string().trim().min(1).max(100).optional(), limit: z.number().int().min(1).max(30).optional() }).strict();

const NO_GRAPH = 'MIND has not built its graph yet. The watcher builds it every few minutes once it runs; the user can run `mind graph build` to make it now.';

interface Loaded {
  graph: Graph;
  builtAt: string | null;
}

async function load(home: string): Promise<Loaded | undefined> {
  const graph = await loadGraph(home);
  if (graph.nodes.size === 0) return undefined;
  return { graph, builtAt: (await readMeta(home))?.builtAt ?? null };
}

const sinceOf = (text: string | undefined, now: Date): string | undefined => {
  if (text === undefined) return undefined;
  const at = resolveSince(text, now);
  if (at === undefined) throw new Error(`Invalid input: since: "${text}" is neither a date nor a span like 30d, 12h or 2w`);
  return at;
};

/** Entities by type, words and properties. Read-only. */
export async function graphFind(home: string, input: unknown, now: () => Date = () => new Date()) {
  const q = parseInput(findInput, input);
  const loaded = await load(home);
  if (loaded === undefined) return { nodes: [], total: 0, graphBuiltAt: null, message: NO_GRAPH };
  const r = find(loaded.graph, { type: q.type, text: q.text, where: q.where, since: sinceOf(q.since, now()), limit: q.limit });
  return {
    nodes: r.nodes.map(nodeView),
    total: r.total,
    graphBuiltAt: loaded.builtAt,
    message: `${r.total} match${r.total === 1 ? '' : 'es'}${r.total > r.nodes.length ? `, the first ${r.nodes.length} shown, newest first` : ''}. Ids work in mind_graph_neighbors.`,
  };
}

/** What is connected to an entity within a few hops. Read-only. */
export async function graphNeighbors(home: string, input: unknown, now: () => Date = () => new Date()) {
  const q = parseInput(neighborsInput, input);
  const loaded = await load(home);
  if (loaded === undefined) return { root: null, neighbors: [], truncated: false, graphBuiltAt: null, message: NO_GRAPH };
  const r = neighbors(loaded.graph, q.id, { relation: q.relation, direction: q.direction, depth: q.depth, since: sinceOf(q.since, now()), limit: q.limit });
  if (r.root === undefined) return { root: null, neighbors: [], truncated: false, graphBuiltAt: loaded.builtAt, message: `${q.id} is not in the graph. Find its id with mind_graph_find.` };
  return {
    root: nodeView(r.root),
    neighbors: r.hits.map((h) => ({ depth: h.depth, from: h.from, relation: h.via.relation, direction: h.via.from === h.from ? 'out' : 'in', ...(h.via.props === undefined ? {} : { edge: h.via.props }), ...(h.via.at === undefined ? {} : { at: h.via.at }), node: nodeView(h.node) })),
    truncated: r.truncated,
    graphBuiltAt: loaded.builtAt,
    message: `${r.hits.length} connected${r.truncated ? ' (more exist: narrow with relation, since or a smaller depth)' : ''}.`,
  };
}

/** Past jobs like a described one, with how each ended. Read-only. */
export async function graphSimilarJobs(home: string, input: unknown) {
  const q = parseInput(similarInput, input);
  const loaded = await load(home);
  if (loaded === undefined) return { jobs: [], graphBuiltAt: null, message: NO_GRAPH };
  const found = similarJobs(loaded.graph, { repo: q.repo, project: q.project, type: q.type, skills: q.skills, text: q.text }, q.k ?? 5);
  const ended = found.reduce<Record<string, number>>((n, s) => ({ ...n, [s.outcome]: (n[s.outcome] ?? 0) + 1 }), {});
  return {
    jobs: found.map((s) => ({ score: s.score, outcome: s.outcome, why: s.reasons, job: nodeView(s.job) })),
    graphBuiltAt: loaded.builtAt,
    message: found.length === 0 ? 'No past job shares anything with that.' : `${found.length} past job${found.length === 1 ? '' : 's'}, closest first: ${Object.entries(ended).map(([k, v]) => `${v} ${k}`).join(', ')}.`,
  };
}

/** What stopped past jobs, why and what helped, and how jobs did before and after agents were told. Read-only. */
export async function problemsReport(home: string, input: unknown) {
  const q = parseInput(problemsInput, input);
  const all = (await openJobs(home).list()).jobs;
  const jobs = q.project === undefined ? all : all.filter((j) => j.project === q.project);
  const found = knownProblems(jobs);
  const learning = learningReport(jobs);
  return {
    problems: found.slice(0, q.limit ?? 10).map((p) => ({ kind: p.kind, solved: p.solved, text: problemLine(p) })),
    total: found.length,
    learning: { ...learning, text: learningText(learning) },
    message: found.length === 0 ? `No problems in ${jobs.length} job${jobs.length === 1 ? '' : 's'}.` : `${found.length} problem${found.length === 1 ? '' : 's'} in ${jobs.length} job${jobs.length === 1 ? '' : 's'}, the most common first. Tell the user in your own short words, not as a list of records.`,
  };
}
