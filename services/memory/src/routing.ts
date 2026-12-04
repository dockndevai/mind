import { MEMORY_FILES, routingRecordSchema, type NewRoutingRecord, type RoutingLane, type RoutingRecord } from '@openclaw-mind/contracts';
import { join } from 'node:path';
import { appendJsonl, readJsonl, type MalformedLine } from './files.js';

export const DEFAULT_ROUTING_WINDOW = 20;
/** A lane and model needs this many records before it can be recommended. */
export const MIN_ROUTING_RECORDS = 2;

/** Newest first. Ties keep file order, so a later line counts as newer. */
export function newestRouting(records: readonly RoutingRecord[]): RoutingRecord[] {
  return records
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.at < b.r.at ? 1 : a.r.at > b.r.at ? -1 : b.i - a.i))
    .map((x) => x.r);
}

export interface RouteLane {
  lane: RoutingLane;
  model: string;
  count: number;
  worked: number;
  /** `worked / count`. */
  workedShare: number;
  corrected: number;
  /** Mean over the records that carry a cost. Absent when none does. */
  avgCostUsd?: number;
  /** The note on the newest record that has one. */
  newestNote?: string;
}

export interface RouteAdvice {
  kind: string;
  /** Records looked at: the newest `limit` of this kind. */
  considered: number;
  /** Best first. */
  lanes: RouteLane[];
  /** The lane and model to use, or absent when none has enough records or none has ever worked. */
  best?: RouteLane;
}

export interface RouteQuery {
  kind: string;
  /** Only this orchestrator's records. Omit to learn from all of them. */
  orchestrator?: string | undefined;
  limit?: number | undefined;
}

const byOrchestrator = (records: readonly RoutingRecord[], orchestrator: string | undefined): RoutingRecord[] =>
  orchestrator === undefined ? [...records] : records.filter((r) => r.orchestrator === orchestrator);

/** Higher worked share first, then fewer corrections, then cheaper (unknown cost last), then more records. */
function better(a: RouteLane, b: RouteLane): number {
  return (
    b.workedShare - a.workedShare ||
    a.corrected / a.count - b.corrected / b.count ||
    (a.avgCostUsd ?? Infinity) - (b.avgCostUsd ?? Infinity) ||
    b.count - a.count ||
    `${a.lane}/${a.model}`.localeCompare(`${b.lane}/${b.model}`)
  );
}

/** How each lane and model did over the newest `limit` records of one kind. */
export function routeAdvice(records: readonly RoutingRecord[], query: RouteQuery): RouteAdvice {
  const { kind, orchestrator, limit = DEFAULT_ROUTING_WINDOW } = query;
  const window = newestRouting(byOrchestrator(records, orchestrator).filter((r) => r.kind === kind)).slice(0, limit);
  const groups = new Map<string, RoutingRecord[]>();
  for (const r of window) {
    const key = `${r.lane}\0${r.model}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const lanes = [...groups.values()].map((g): RouteLane => {
    const [first] = g as [RoutingRecord, ...RoutingRecord[]];
    const worked = g.filter((r) => r.outcome === 'worked').length;
    const costs = g.flatMap((r) => (r.costUsd === undefined ? [] : [r.costUsd]));
    const newestNote = g.find((r) => r.note !== undefined)?.note;
    return {
      lane: first.lane,
      model: first.model,
      count: g.length,
      worked,
      workedShare: worked / g.length,
      corrected: g.filter((r) => r.corrected).length,
      ...(costs.length === 0 ? {} : { avgCostUsd: costs.reduce((a, b) => a + b, 0) / costs.length }),
      ...(newestNote === undefined ? {} : { newestNote }),
    };
  });
  lanes.sort(better);
  const best = lanes.find((l) => l.count >= MIN_ROUTING_RECORDS && l.worked > 0);
  return { kind, considered: window.length, lanes, ...(best === undefined ? {} : { best }) };
}

export interface RouteKind {
  kind: string;
  count: number;
  /** ISO time of the newest record. */
  newest: string;
}

/** Every kind recorded so far, most used first, so the orchestrator reuses a slug instead of coining a near-duplicate. */
export function knownKinds(records: readonly RoutingRecord[], orchestrator?: string): RouteKind[] {
  const kinds = new Map<string, RouteKind>();
  for (const r of byOrchestrator(records, orchestrator)) {
    const k = kinds.get(r.kind);
    kinds.set(r.kind, { kind: r.kind, count: (k?.count ?? 0) + 1, newest: k !== undefined && k.newest > r.at ? k.newest : r.at });
  }
  return [...kinds.values()].sort((a, b) => b.count - a.count || (a.newest < b.newest ? 1 : a.newest > b.newest ? -1 : 0) || a.kind.localeCompare(b.kind));
}

export interface RoutingRead {
  records: RoutingRecord[];
  malformed: MalformedLine[];
}

/** The file adapter. Each method reads the file afresh; the pure functions above do the work. */
export function openRouting(stateDir: string, now: () => Date = () => new Date()) {
  const file = join(stateDir, MEMORY_FILES.routing);
  const read = async (): Promise<RoutingRead> => {
    const { items, malformed } = await readJsonl(file, routingRecordSchema);
    return { records: items, malformed };
  };
  return {
    file,
    read,
    /** Appends one record stamped with the current time. */
    record: (input: NewRoutingRecord): Promise<RoutingRecord> => appendJsonl(file, routingRecordSchema, { ...input, at: now().toISOString() }),
    advice: async (query: RouteQuery): Promise<RouteAdvice> => routeAdvice((await read()).records, query),
    kinds: async (orchestrator?: string): Promise<RouteKind[]> => knownKinds((await read()).records, orchestrator),
  };
}
export type Routing = ReturnType<typeof openRouting>;
