import { GRAPH_FILES, type GraphEdge, type GraphMeta, type GraphNode } from '@openclaw-mind/contracts';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Collector } from './collector.js';
import { EXTRACTORS, type Extractor } from './extractors/index.js';
import { edgeLine, graphDir, graphOf, nodeLine, type Graph } from './graph.js';

export interface BuildOptions {
  now?: () => Date;
  /** Defaults to the registry. Tests give their own. */
  extractors?: readonly Extractor[];
}

export interface Built {
  nodes: GraphNode[];
  edges: GraphEdge[];
  graph: Graph;
  meta: GraphMeta;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const countBy = <T>(items: readonly T[], key: (t: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
};

/**
 * Runs every extractor over MIND home and merges what they found. An extractor that throws, such as one over a corrupt
 * file, is skipped with its reason and the rest still count: what it had emitted is dropped, so a half-read source never
 * leaves half a picture. Reads only. Deterministic: the same files give the same nodes and edges.
 */
export async function collectGraph(home: string, opts: BuildOptions = {}): Promise<Built> {
  const now = opts.now?.() ?? new Date();
  const all = new Collector();
  const skipped: GraphMeta['skipped'] = [];
  for (const x of opts.extractors ?? EXTRACTORS) {
    const part = new Collector();
    try {
      await x.run({ home }, part);
    } catch (e) {
      skipped.push({ source: x.id, reason: messageOf(e).slice(0, 300) });
      continue;
    }
    all.absorb(part);
    for (const w of part.warnings) skipped.push({ source: x.id, reason: w.slice(0, 300) });
  }
  const { nodes, edges, droppedEdges } = all.finish();
  const meta: GraphMeta = {
    version: 1,
    builtAt: now.toISOString(),
    attemptedAt: now.toISOString(),
    counts: { nodes: countBy(nodes, (n) => n.type), edges: countBy(edges, (e) => e.relation) },
    skipped,
    droppedEdges,
  };
  return { nodes, edges, graph: graphOf(nodes, edges), meta };
}

/** Writes through a temp file and a rename, and not at all when the bytes already there are the same. */
export async function writeIfChanged(file: string, text: string): Promise<boolean> {
  if ((await readFile(file, 'utf8').catch(() => undefined)) === text) return false;
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
  return true;
}

const jsonl = (lines: readonly string[]): string => (lines.length === 0 ? '' : `${lines.join('\n')}\n`);

/** Writes `state/graph/nodes.jsonl`, `edges.jsonl` and `meta.json`, each atomically; meta last, so it never describes files not yet there. */
export async function writeGraph(home: string, built: Pick<Built, 'nodes' | 'edges' | 'meta'>): Promise<void> {
  const dir = graphDir(home);
  await mkdir(dir, { recursive: true });
  await writeIfChanged(join(dir, GRAPH_FILES.nodes), jsonl(built.nodes.map(nodeLine)));
  await writeIfChanged(join(dir, GRAPH_FILES.edges), jsonl(built.edges.map(edgeLine)));
  await writeIfChanged(join(dir, GRAPH_FILES.meta), `${JSON.stringify(built.meta, null, 2)}\n`);
}

/** `buildGraph(home)`: derive the graph from MIND's files and write it under `state/graph/`. */
export async function buildGraph(home: string, opts: BuildOptions = {}): Promise<Built> {
  const built = await collectGraph(home, opts);
  await writeGraph(home, built);
  return built;
}
