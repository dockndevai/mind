import { GRAPH_FILES, type GraphMeta } from '@openclaw-mind/contracts';
import { readHarnessConfig } from '@openclaw-mind/harness';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { collectGraph, writeGraph, writeIfChanged, type BuildOptions, type Built } from './build.js';
import { graphDir, readMeta } from './graph.js';
import { renderWiki, writeWiki } from './wiki.js';

export interface RebuildResult extends Built {
  wiki: { orchestrators: string[]; written: number; removed: number };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Build the graph, write it, and regenerate the memory wiki from it. A wiki that cannot be written is noted in `meta.lastError`, not thrown. */
export async function rebuildGraph(home: string, opts: BuildOptions & { wiki?: boolean } = {}): Promise<RebuildResult> {
  const built = await collectGraph(home, opts);
  let wiki: RebuildResult['wiki'] = { orchestrators: [], written: 0, removed: 0 };
  let wikiError: string | undefined;
  if (opts.wiki !== false) {
    const pages = renderWiki(built.graph);
    built.meta.wikiPages = pages.length;
    try {
      wiki = await writeWiki(home, pages);
    } catch (e) {
      wikiError = `memory wiki: ${messageOf(e)}`.slice(0, 300);
    }
  }
  if (wikiError !== undefined) built.meta.lastError = wikiError;
  await writeGraph(home, built);
  return { ...built, wiki };
}

/** Writes a failed attempt into `meta.json`, keeping what the last good build said, so the next sweep does not try again at once. */
async function noteFailure(home: string, now: Date, error: string): Promise<void> {
  const before = await readMeta(home);
  const meta: GraphMeta = { version: 1, counts: { nodes: {}, edges: {} }, skipped: [], droppedEdges: 0, ...before, attemptedAt: now.toISOString(), lastError: error.slice(0, 300) };
  await mkdir(graphDir(home), { recursive: true });
  await writeIfChanged(join(graphDir(home), GRAPH_FILES.meta), `${JSON.stringify(meta, null, 2)}\n`);
}

const running = new Map<string, Promise<unknown>>();

/**
 * The watcher's call. Rebuilds when the last attempt is `graph.rebuildEveryMinutes` old (15 by default) or there was none, and
 * otherwise does nothing. One build per home at a time in a process. It never throws: a failure is recorded in `meta.json`.
 */
export async function rebuildIfDue(home: string, now: Date = new Date(), opts: BuildOptions & { everyMinutes?: number } = {}): Promise<'built' | 'fresh' | 'failed' | 'busy'> {
  if (running.has(home)) return 'busy';
  const attempt = async (): Promise<'built' | 'fresh' | 'failed'> => {
    try {
      const every = opts.everyMinutes ?? (await readHarnessConfig(home).then((c) => c.graph.rebuildEveryMinutes, () => 15));
      const last = (await readMeta(home))?.attemptedAt;
      if (last !== undefined && now.getTime() - Date.parse(last) < every * 60_000) return 'fresh';
      await rebuildGraph(home, { ...opts, now: () => now });
      return 'built';
    } catch (e) {
      await noteFailure(home, now, messageOf(e)).catch(() => undefined);
      return 'failed';
    }
  };
  const run = attempt();
  running.set(home, run);
  try {
    return await run;
  } finally {
    running.delete(home);
  }
}
