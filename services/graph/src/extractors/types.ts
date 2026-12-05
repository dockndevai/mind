import type { Emit } from '../collector.js';

/** One source of the graph. It reads existing files through their own readers and says what it finds. A throw skips the source. */
export interface Extractor {
  id: string;
  title: string;
  run(ctx: { home: string }, emit: Emit): Promise<void>;
}
