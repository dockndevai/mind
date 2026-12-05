import { edgeSchema, GRAPH_FILES, graphMetaSchema, nodeSchema, type GraphEdge, type GraphMeta, type GraphNode } from '@openclaw-mind/contracts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A loaded graph: the nodes by id and every edge by its two ends. Immutable once built. */
export interface Graph {
  nodes: ReadonlyMap<string, GraphNode>;
  edges: readonly GraphEdge[];
  out: ReadonlyMap<string, readonly GraphEdge[]>;
  in: ReadonlyMap<string, readonly GraphEdge[]>;
}

export function graphOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Graph {
  const out = new Map<string, GraphEdge[]>();
  const into = new Map<string, GraphEdge[]>();
  for (const e of edges) {
    out.set(e.from, [...(out.get(e.from) ?? []), e]);
    into.set(e.to, [...(into.get(e.to) ?? []), e]);
  }
  return { nodes: new Map(nodes.map((n) => [n.id as string, n])), edges, out, in: into };
}

export const graphDir = (home: string): string => join(home, 'state', GRAPH_FILES.dir);

/** One JSON object per line, keys in a fixed order, so the same graph is always the same bytes. */
export const nodeLine = (n: GraphNode): string => JSON.stringify({ id: n.id, type: n.type, label: n.label, ...(n.at === undefined ? {} : { at: n.at }), props: n.props });
export const edgeLine = (e: GraphEdge): string =>
  JSON.stringify({ from: e.from, to: e.to, relation: e.relation, ...(e.at === undefined ? {} : { at: e.at }), ...(e.props === undefined ? {} : { props: e.props }) });

async function lines<T>(file: string, parse: (raw: unknown) => T | undefined): Promise<T[]> {
  const text = await readFile(file, 'utf8').catch(() => '');
  const out: T[] = [];
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    try {
      const v = parse(JSON.parse(raw));
      if (v !== undefined) out.push(v);
    } catch {
      // A line that is not JSON costs only itself.
    }
  }
  return out;
}

/** The graph the last build wrote. Missing files are an empty graph; a bad line is skipped. */
export async function loadGraph(home: string): Promise<Graph> {
  const dir = graphDir(home);
  const nodes = await lines(join(dir, GRAPH_FILES.nodes), (raw) => {
    const r = nodeSchema.safeParse(raw);
    return r.success ? r.data : undefined;
  });
  const known = new Set(nodes.map((n) => n.id as string));
  const edges = await lines(join(dir, GRAPH_FILES.edges), (raw) => {
    const r = edgeSchema.safeParse(raw);
    return r.success && known.has(r.data.from) && known.has(r.data.to) ? r.data : undefined;
  });
  return graphOf(nodes, edges);
}

/** `state/graph/meta.json`, or undefined when there is none or it does not parse. */
export async function readMeta(home: string): Promise<GraphMeta | undefined> {
  try {
    const r = graphMetaSchema.safeParse(JSON.parse(await readFile(join(graphDir(home), GRAPH_FILES.meta), 'utf8')));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}
