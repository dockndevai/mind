import { basename } from 'node:path';
import { edgeSchema, ENTITY_TYPES, nodeSchema, splitEntityId, type EntityType, type GraphEdge, type GraphNode, type NodeProps, type RelationName } from '@openclaw-mind/contracts';

/** What an extractor says about one entity. A node named by several sources is merged: first label wins, later props override. */
export interface NodeInput {
  id: string;
  /** Omit for a stub: a thing only referred to. The label then falls back to the key. */
  label?: string;
  at?: string | undefined;
  props?: NodeProps | undefined;
}

export interface EdgeInput {
  from: string;
  to: string;
  relation: RelationName;
  at?: string | undefined;
  props?: NodeProps | undefined;
}

/** What an extractor writes into. */
export interface Emit {
  node(n: NodeInput): void;
  edge(e: EdgeInput): void;
  /** Something the source could not give, which does not stop the rest of it. */
  warn(reason: string): void;
}

interface Pending {
  type: EntityType;
  label: string;
  at: string | undefined;
  props: NodeProps;
}

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** Drops undefined props and keeps the rest in key order, so two builds write the same bytes. */
export const cleanProps = (props: NodeProps | undefined): NodeProps => {
  const out: NodeProps = {};
  for (const k of Object.keys(props ?? {}).sort()) {
    const v = (props as NodeProps)[k];
    if (v !== undefined) out[k] = typeof v === 'string' ? clip(v, 300) : v;
  }
  return out;
};

/** The nodes and edges one extractor (or the whole build) has gathered. */
export class Collector implements Emit {
  readonly nodes = new Map<string, Pending>();
  readonly edges = new Map<string, EdgeInput>();
  readonly warnings: string[] = [];
  invalid = 0;

  node(n: NodeInput): void {
    const parts = splitEntityId(n.id);
    if (parts === undefined) {
      this.invalid += 1;
      return;
    }
    const old = this.nodes.get(n.id);
    this.nodes.set(n.id, {
      type: parts.type,
      label: old !== undefined && old.label !== '' ? old.label : clip((n.label ?? '').replace(/\s+/g, ' ').trim(), 300),
      at: old?.at ?? n.at,
      props: { ...old?.props, ...cleanProps(n.props) },
    });
  }

  edge(e: EdgeInput): void {
    const key = `${e.from}\0${e.relation}\0${e.to}`;
    const old = this.edges.get(key);
    this.edges.set(key, { ...e, at: old?.at ?? e.at, props: { ...old?.props, ...cleanProps(e.props) } });
  }

  warn(reason: string): void {
    this.warnings.push(reason);
  }

  /** Folds another collector in, as when an extractor finished without failing. */
  absorb(other: Collector): void {
    for (const [id, p] of other.nodes) this.node({ id, label: p.label, at: p.at, props: p.props });
    for (const e of other.edges.values()) this.edge(e);
    this.invalid += other.invalid;
  }

  /** The nodes with their labels settled, and the edges whose ends are nodes and whose relation fits them. Sorted. */
  finish(): { nodes: GraphNode[]; edges: GraphEdge[]; droppedEdges: number } {
    const nodes = [...this.nodes.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, p]) => {
        const key = id.slice(ENTITY_TYPES[p.type].prefix.length + 1);
        const label = p.label !== '' ? p.label : p.type === 'Repo' ? basename(key) : key;
        return nodeSchema.parse({ id, type: p.type, label, ...(p.at === undefined ? {} : { at: p.at }), props: p.props });
      });
    let droppedEdges = 0;
    const edges: GraphEdge[] = [];
    for (const e of this.edges.values()) {
      const parsed = this.nodes.has(e.from) && this.nodes.has(e.to) ? edgeSchema.safeParse({ from: e.from, to: e.to, relation: e.relation, ...(e.at === undefined ? {} : { at: e.at }), ...(e.props === undefined || Object.keys(e.props).length === 0 ? {} : { props: e.props }) }) : undefined;
      if (parsed?.success) edges.push(parsed.data);
      else droppedEdges += 1;
    }
    edges.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.relation < b.relation ? -1 : a.relation > b.relation ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
    return { nodes, edges, droppedEdges };
  }
}
