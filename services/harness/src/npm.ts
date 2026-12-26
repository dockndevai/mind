import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * npm inside a job agent's sandbox. npm writes everything it downloads to a cache in the user's home, which the sandbox
 * does not let an agent write, so an install the user approved would still fail. Each job gets a cache of its own.
 */
export async function prepareNpm(jobDir: string): Promise<Record<string, string>> {
  const cache = join(jobDir, 'npm');
  await mkdir(cache, { recursive: true });
  return { npm_config_cache: cache };
}
