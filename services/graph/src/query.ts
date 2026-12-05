import type { EntityType, GraphEdge, GraphNode, NodeProps, RelationName } from '@openclaw-mind/contracts';
import type { Graph } from './graph.js';

/** Every query is bounded, whatever it is asked for. */
export const LIMITS = { depth: 3, neighbors: 100, find: 100, similar: 20, timeline: 100 } as const;

export type Direction = 'out' | 'in' | 'both';

/** A time bound as a person writes it: an ISO date or time, or `30d`, `12h`, `2w` back from now. Undefined when it is neither. */
export function resolveSince(text: string | undefined, now: Date = new Date()): string | undefined {
  if (text === undefined || text.trim() === '') return undefined;
  const rel = /^(\d+)\s*([hdw])$/i.exec(text.trim());
  if (rel !== null) {
    const unit = { h: 3_600_000, d: 86_400_000, w: 604_800_000 }[(rel[2] as string).toLowerCase() as 'h' | 'd' | 'w'];
    return new Date(now.getTime() - Number(rel[1]) * unit).toISOString();
  }
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** When an edge happened: its own time, else its far end's. Undefined for structure that has no time, which a time bound keeps. */
const timeOf = (edge: GraphEdge, other: GraphNode | undefined): string | undefined => edge.at ?? other?.at;
const withinSince = (since: string | undefined, t: string | undefined): boolean => since === undefined || t === undefined || t >= since;

export interface NeighborOptions {
  relation?: RelationName | undefined;
  direction?: Direction | undefined;
  /** At most 3. */
  depth?: number | undefined;
  since?: string | undefined;
  limit?: number | undefined;
}

export interface NeighborHit {
  node: GraphNode;
  /** Hops from the start. */
  depth: number;
  /** The edge that reached it, and the node it came from. */
  via: GraphEdge;
  from: string;
}

export interface NeighborResult {
  root: GraphNode | undefined;
  hits: NeighborHit[];
  /** True when more was reachable than `limit` allows. */
  truncated: boolean;
}

/** What is connected to `id` within `depth` hops, breadth first: nearest first, and in the graph's own order within a hop. */
export function neighbors(g: Graph, id: string, opts: NeighborOptions = {}): NeighborResult {
  const root = g.nodes.get(id);
  if (root === undefined) return { root, hits: [], truncated: false };
  const depth = Math.min(Math.max(Math.floor(opts.depth ?? 1), 1), LIMITS.depth);
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), LIMITS.neighbors);
  const direction = opts.direction ?? 'both';
  const seen = new Set<string>([id]);
  const hits: NeighborHit[] = [];
  let frontier = [id];
  let truncated = false;
  for (let hop = 1; hop <= depth && frontier.length > 0; hop += 1) {
    const next: string[] = [];
    for (const at of frontier) {
      const steps: { edge: GraphEdge; other: string }[] = [
        ...(direction === 'in' ? [] : (g.out.get(at) ?? []).map((edge) => ({ edge, other: edge.to }))),
        ...(direction === 'out' ? [] : (g.in.get(at) ?? []).map((edge) => ({ edge, other: edge.from }))),
      ];
      for (const { edge, other } of steps) {
        const node = g.nodes.get(other);
        if (node === undefined || seen.has(other) || (opts.relation !== undefined && edge.relation !== opts.relation) || !withinSince(opts.since, timeOf(edge, node))) continue;
        if (hits.length >= limit) {
          truncated = true;
          return { root, hits, truncated };
        }
        seen.add(other);
        hits.push({ node, depth: hop, via: edge, from: at });
        next.push(other);
      }
    }
    frontier = next;
  }
  return { root, hits, truncated };
}

export interface FindOptions {
  type?: EntityType | undefined;
  /** Every word must appear in the id, label or a text property. */
  text?: string | undefined;
  /** Properties that must equal these. A list property matches when it holds the value. */
  where?: NodeProps | Record<string, string | number | boolean> | undefined;
  since?: string | undefined;
  limit?: number | undefined;
}

const textOf = (n: GraphNode): string => `${n.id} ${n.label} ${Object.values(n.props).flatMap((v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])).join(' ')}`.toLowerCase();

const propMatches = (n: GraphNode, key: string, want: unknown): boolean => {
  const have = n.props[key];
  return Array.isArray(have) ? have.includes(String(want)) : have === want;
};

export interface FindResult {
  nodes: GraphNode[];
  /** How many matched before the limit. */
  total: number;
}

/** Nodes by type, words and properties, newest first. */
export function find(g: Graph, opts: FindOptions = {}): FindResult {
  const words = (opts.text ?? '').toLowerCase().split(/\s+/).filter((w) => w !== '');
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 25), 1), LIMITS.find);
  const matched = [...g.nodes.values()].filter(
    (n) =>
      (opts.type === undefined || n.type === opts.type) &&
      (opts.since === undefined || n.at === undefined || n.at >= opts.since) &&
      Object.entries(opts.where ?? {}).every(([k, v]) => propMatches(n, k, v)) &&
      (words.length === 0 || words.every((w) => textOf(n).includes(w))),
  );
  matched.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { nodes: matched.slice(0, limit), total: matched.length };
}

/** What counts toward two jobs being alike, and how much. Domain data: change a weight here and the ranking follows. */
export const SIMILARITY_WEIGHTS = { repo: 4, project: 2, type: 2, skills: 3, text: 3 } as const;
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'add', 'fix', 'new', 'job', 'use', 'make', 'update']);
const words = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)));
const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const x of a) if (b.has(x)) shared += 1;
  return shared / (a.size + b.size - shared);
};

/** What is known about a job, or described of one that has not started. */
export interface JobLike {
  /** Absolute path. */
  repo?: string | undefined;
  project?: string | undefined;
  type?: string | undefined;
  skills?: readonly string[] | undefined;
  text?: string | undefined;
  /** A job id to leave out, such as the job being described. */
  exclude?: string | undefined;
}

export interface SimilarJob {
  job: GraphNode;
  score: number;
  /** Which signals matched, for the reader. */
  reasons: string[];
  /** How it ended: the ledger's outcome, else where it stands. */
  outcome: string;
}

const outcomeOf = (n: GraphNode): string => String(n.props['outcome'] ?? n.props['phase'] ?? 'unknown');

/** Past jobs ranked by what they share with `like`: repository, project, type, skills and words of the title. Only jobs that share something appear. */
export function similarJobs(g: Graph, like: JobLike, k = 5): SimilarJob[] {
  const repo = like.repo === undefined ? undefined : `repo:${like.repo}`;
  const skills = new Set((like.skills ?? []).map((s) => `skill:${s}`));
  const text = words(like.text ?? '');
  const exclude = like.exclude === undefined ? undefined : `job:${like.exclude}`;
  const found: SimilarJob[] = [];
  for (const job of g.nodes.values()) {
    if (job.type !== 'Job' || job.id === exclude) continue;
    const reasons: string[] = [];
    let score = 0;
    const out = g.out.get(job.id) ?? [];
    if (repo !== undefined && out.some((e) => e.relation === 'works_on' && e.to === repo)) {
      score += SIMILARITY_WEIGHTS.repo;
      reasons.push('same repository');
    }
    if (like.project !== undefined && job.props['project'] === like.project) {
      score += SIMILARITY_WEIGHTS.project;
      reasons.push('same project');
    }
    if (like.type !== undefined && job.props['type'] === like.type) {
      score += SIMILARITY_WEIGHTS.type;
      reasons.push(`same type (${like.type})`);
    }
    if (skills.size > 0) {
      const used = new Set(out.filter((e) => e.relation === 'used_skill').map((e) => e.to as string));
      const j = jaccard(skills, used);
      if (j > 0) {
        score += SIMILARITY_WEIGHTS.skills * j;
        reasons.push(`shared skills ${[...skills].filter((s) => used.has(s)).map((s) => s.slice(6)).join(', ')}`);
      }
    }
    if (text.size > 0) {
      const tags = job.props['tags'];
      const j = jaccard(text, words(`${job.label} ${Array.isArray(tags) ? tags.join(' ') : ''}`));
      if (j > 0) {
        score += SIMILARITY_WEIGHTS.text * j;
        reasons.push('similar wording');
      }
    }
    if (score > 0) found.push({ job, score: Math.round(score * 1000) / 1000, reasons, outcome: outcomeOf(job) });
  }
  found.sort((a, b) => b.score - a.score || (b.job.at ?? '').localeCompare(a.job.at ?? '') || (a.job.id < b.job.id ? -1 : 1));
  return found.slice(0, Math.min(Math.max(Math.floor(k), 1), LIMITS.similar));
}

export interface TimelineEvent {
  at: string;
  relation: RelationName;
  direction: 'out' | 'in';
  other: GraphNode;
}

/** What happened around an entity since a time, newest first: each connection with a time, and the node's own start. */
export function timeline(g: Graph, id: string, since?: string, limit: number = LIMITS.timeline): { root: GraphNode | undefined; events: TimelineEvent[]; truncated: boolean } {
  const root = g.nodes.get(id);
  if (root === undefined) return { root, events: [], truncated: false };
  const events: TimelineEvent[] = [];
  for (const [direction, edges] of [['out', g.out.get(id) ?? []], ['in', g.in.get(id) ?? []]] as const) {
    for (const e of edges) {
      const other = g.nodes.get(direction === 'out' ? e.to : e.from);
      const at = other === undefined ? undefined : timeOf(e, other);
      if (other !== undefined && at !== undefined && withinSince(since, at)) events.push({ at, relation: e.relation, direction, other });
    }
  }
  events.sort((a, b) => b.at.localeCompare(a.at) || (a.other.id < b.other.id ? -1 : 1));
  const cap = Math.min(Math.max(Math.floor(limit), 1), LIMITS.timeline);
  return { root, events: events.slice(0, cap), truncated: events.length > cap };
}
