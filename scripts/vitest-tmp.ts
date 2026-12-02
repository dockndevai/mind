import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Point every test's `os.tmpdir()` at one folder for this run, and delete it when the run ends.
 * Test workers and the processes they spawn inherit TMPDIR, so no test file has to clean up.
 */
export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'mind-vitest-'));
  process.env.TMPDIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}
