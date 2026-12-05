import type { SimilarJobs } from '@openclaw-mind/harness';
import { loadGraph } from './graph.js';
import { similarJobs } from './query.js';

/**
 * The port the harness estimates through: ranked ids of the past jobs most like a described one, from the graph the last
 * build wrote. A home with no graph yet gives none, and the estimate falls back to its own history.
 */
export const graphSimilarJobs = (home: string): SimilarJobs => async (like, k) => {
  const graph = await loadGraph(home);
  if (graph.nodes.size === 0) return [];
  return similarJobs(graph, like, k).map((s) => s.job.id.slice('job:'.length));
};

/** Whether an entity id is in the graph the last build wrote, for checking what a lesson says it is about. */
export async function graphEntityCheck(home: string): Promise<(id: string) => boolean> {
  const graph = await loadGraph(home);
  return (id) => graph.nodes.has(id);
}
