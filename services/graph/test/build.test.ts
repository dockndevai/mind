import { GRAPH_FILES } from '@openclaw-mind/contracts';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildGraph, collectGraph, graphDir, loadGraph, readMeta, type Extractor } from '../src/index.js';
import { fixtureHome } from './fixture.js';

const at = (iso: string) => () => new Date(iso);
const read = (home: string, name: string): Promise<string> => readFile(join(graphDir(home), name), 'utf8');

describe('building the graph', () => {
  it('writes nodes, edges and a meta file under state/graph, and loads back what it wrote', async () => {
    const home = await fixtureHome();
    const built = await buildGraph(home, { now: at('2026-12-05T10:00:00.000Z') });
    expect((await readdir(graphDir(home))).sort()).toEqual([GRAPH_FILES.edges, GRAPH_FILES.meta, GRAPH_FILES.nodes]);
    const meta = await readMeta(home);
    expect(meta).toMatchObject({ builtAt: '2026-12-05T10:00:00.000Z', skipped: [], droppedEdges: 0 });
    expect(meta?.counts.nodes['Job']).toBe(7);
    expect(meta?.counts.edges['works_on']).toBeGreaterThan(0);
    const loaded = await loadGraph(home);
    expect(loaded.nodes.size).toBe(built.nodes.length);
    expect(loaded.edges).toHaveLength(built.edges.length);
  });

  it('is deterministic: the same state gives the same bytes, even when rebuilt later', async () => {
    const home = await fixtureHome();
    await buildGraph(home, { now: at('2026-12-05T10:00:00.000Z') });
    const first = { nodes: await read(home, GRAPH_FILES.nodes), edges: await read(home, GRAPH_FILES.edges), meta: await read(home, GRAPH_FILES.meta) };
    const before = await stat(join(graphDir(home), GRAPH_FILES.nodes));
    await buildGraph(home, { now: at('2026-12-05T10:00:00.000Z') });
    expect({ nodes: await read(home, GRAPH_FILES.nodes), edges: await read(home, GRAPH_FILES.edges), meta: await read(home, GRAPH_FILES.meta) }).toEqual(first);
    // Idempotent: unchanged bytes are not rewritten.
    expect((await stat(join(graphDir(home), GRAPH_FILES.nodes))).mtimeMs).toBe(before.mtimeMs);
    await buildGraph(home, { now: at('2026-12-05T11:00:00.000Z') });
    expect(await read(home, GRAPH_FILES.nodes)).toBe(first.nodes);
    expect(await read(home, GRAPH_FILES.edges)).toBe(first.edges);
  });

  it('skips a missing source quietly and a corrupt one with its reason, and builds from the rest', async () => {
    const home = await fixtureHome();
    await writeFile(join(home, 'state', 'schedules.json'), '{ not json');
    await writeFile(join(home, 'state', 'roster.json'), 'nope');
    await writeFile(join(home, 'state', 'triage', 'queue.json'), '[]');
    await writeFile(join(home, 'state', 'routing.jsonl'), '{"at":"x"}\nnot json\n');
    const built = await buildGraph(home);
    const skipped = built.meta.skipped;
    expect(skipped.map((s) => s.source).sort()).toEqual(['agents', 'routing', 'schedules', 'triage']);
    expect(skipped.find((s) => s.source === 'schedules')?.reason).toContain('schedules.json');
    expect(skipped.find((s) => s.source === 'routing')?.reason).toContain('2 malformed routing lines');
    expect(built.nodes.some((n) => n.id === 'job:j1')).toBe(true);
    expect(built.nodes.some((n) => n.type === 'Schedule')).toBe(false);
    // What a half-read source had found is not kept.
    expect(built.nodes.some((n) => n.id === 'agent:rosa')).toBe(false);
  });

  it('survives a home with nothing in it and one source that throws', async () => {
    const home = await fixtureHome();
    const boom: Extractor = { id: 'boom', title: 'boom', run: async (_c, emit) => (emit.node({ id: 'project:half' }), Promise.reject(new Error('disk on fire'))) };
    const built = await buildGraph(home, { extractors: [boom] });
    expect(built.nodes).toEqual([]);
    expect(built.meta.skipped).toEqual([{ source: 'boom', reason: 'disk on fire' }]);
    const empty = await collectGraph(`${home}-none`);
    expect(empty.nodes).toEqual([]);
  });

  it('is read-only: an overdue approval stays pending and nothing outside state/graph changes', async () => {
    const home = await fixtureHome();
    const file = join(home, 'state', 'approvals', 'ap_1a2b3c4d.json');
    const before = await readFile(file, 'utf8');
    await buildGraph(home, { now: at('2027-01-01T00:00:00.000Z') });
    expect(await readFile(file, 'utf8')).toBe(before);
    expect((await readdir(join(home, 'state'))).sort()).toContain('graph');
    expect(await readdir(join(home, 'state', 'approvals'))).toEqual(['ap_1a2b3c4d.json']);
  });

  it('drops an edge whose end is not a node, and counts it', async () => {
    const home = await fixtureHome();
    const odd: Extractor = { id: 'odd', title: 'odd', run: async (_c, emit) => (emit.node({ id: 'job:a' }), emit.edge({ from: 'job:a', to: 'repo:/nowhere', relation: 'works_on' }), emit.edge({ from: 'job:a', to: 'job:a', relation: 'works_on' })) };
    const built = await collectGraph(home, { extractors: [odd] });
    expect(built.edges).toEqual([]);
    expect(built.meta.droppedEdges).toBe(2);
  });
});
