import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findJavap, prepareJavap } from '../src/index.js';

/** A JDK whose `javap` prints its arguments. */
async function jdk(name = 'jdk'): Promise<string> {
  const home = join(await mkdtemp(join(tmpdir(), "mind javap's-")), name);
  await mkdir(join(home, 'bin'), { recursive: true });
  await writeFile(join(home, 'bin', 'javap'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  return home;
}
const none = async (): Promise<undefined> => undefined;
const run = (env: Record<string, string>, args: string[]) => spawnSync('javap', args, { env, encoding: 'utf8' });

describe('javap for a job\'s agents', () => {
  it('uses the JDK the machine points at, not the macOS placeholder', async () => {
    const system = await jdk();
    expect(await findJavap(process.platform === 'darwin' ? '/usr/bin' : '/nowhere', undefined, async () => system)).toBe(join(system, 'bin', 'javap'));
  });

  it('prefers JAVA_HOME, then a JDK on PATH', async () => {
    const [home, onPath] = [await jdk(), await jdk()];
    expect(await findJavap(join(onPath, 'bin'), home, none)).toBe(join(home, 'bin', 'javap'));
    expect(await findJavap(join(onPath, 'bin'), undefined, none)).toBe(join(onPath, 'bin', 'javap'));
  });

  it('comes first on PATH and passes arguments through, but refuses options for the Java machine', async () => {
    const home = await jdk();
    const env = await prepareJavap(join(home, 'job'), '/usr/bin:/bin', home, none);
    expect(run(env, ['-p', '-cp', 'a b.jar', 'x.Y']).stdout).toBe('-p\n-cp\na b.jar\nx.Y\n');
    const refused = run(env, ['-p', '-J-javaagent:x.jar', 'x.Y']);
    expect([refused.status, refused.stdout]).toEqual([2, '']);
  });
});
