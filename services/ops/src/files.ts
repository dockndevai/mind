import { join } from 'node:path';

/** Where the steward keeps things under `<MIND home>/state/ops`. */
export const opsPaths = (home: string) => ({
  dir: join(home, 'state', 'ops'),
  health: join(home, 'state', 'ops', 'health.json'),
  fixes: join(home, 'state', 'ops', 'fixes.jsonl'),
  /** The Docker images the user was last asked about, until the answer is used. */
  dockerCleanup: join(home, 'state', 'ops', 'docker-cleanup.json'),
  /** The local date the morning report was last offered for. */
  report: join(home, 'state', 'ops', 'report.json'),
});
