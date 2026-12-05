import { join } from 'node:path';

/** Where the steward keeps things under `<MIND home>/state/ops`. */
export const opsPaths = (home: string) => ({
  dir: join(home, 'state', 'ops'),
  health: join(home, 'state', 'ops', 'health.json'),
  fixes: join(home, 'state', 'ops', 'fixes.jsonl'),
  /** The local date the morning report was last offered for. */
  report: join(home, 'state', 'ops', 'report.json'),
});
