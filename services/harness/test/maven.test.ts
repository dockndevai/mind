import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mavenSecrets, prepareMaven } from '../src/index.js';

/** A machine with an `mvn` that prints its arguments, and a job directory with a space and a quote in its path. */
async function machine() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-maven-')));
  const bin = join(root, 'real bin');
  await mkdir(bin);
  await writeFile(join(bin, 'mvn'), '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  await chmod(join(bin, 'mvn'), 0o755);
  return { root, path: `${bin}:/usr/bin:/bin`, jobDir: join(root, "it's a job") };
}

const mvn = (env: Record<string, string>, args: string[]): string[] => execFileSync('mvn', args, { env, encoding: 'utf8' }).trim().split('\n');

describe('Maven for a job\'s agents', () => {
  it('puts a wrapper first on PATH that keeps downloads in the job and reads the user\'s repository', async () => {
    const m = await machine();
    const env = await prepareMaven(m.jobDir, m.root, m.path);
    const args = mvn(env, ['-q', 'verify', '-Dname=two words']);
    expect(args.slice(0, 4)).toEqual(['-s', join(m.jobDir, 'maven', 'settings.xml'), `-Dmaven.repo.local=${join(m.jobDir, 'maven', 'repository')}`, `-Dmaven.repo.local.tail=${join(m.root, '.m2', 'repository')}`]);
    expect(args.slice(-3)).toEqual(['-q', 'verify', '-Dname=two words']);
    expect(env['JDK_JAVA_OPTIONS']).toBe(`"-Djava.io.tmpdir=${join(m.jobDir, 'maven', 'tmp')}"`);
  });

  it('writes the sandbox\'s proxy port when the command runs, and leaves the login in the environment', async () => {
    const m = await machine();
    const env = await prepareMaven(m.jobDir, m.root, m.path);
    const settings = (): Promise<string> => readFile(join(m.jobDir, 'maven', 'settings.xml'), 'utf8');
    mvn({ ...env, CLOUDSDK_PROXY_PORT: '55107', CLOUDSDK_PROXY_USERNAME: 'u', CLOUDSDK_PROXY_PASSWORD: 'hunter2' }, ['test']);
    expect(await settings()).toContain('<port>55107</port>');
    expect(await settings()).toContain('<password>${env.CLOUDSDK_PROXY_PASSWORD}</password>');
    expect(await settings()).not.toContain('hunter2');
    mvn(env, ['test']);
    expect(await settings()).toBe('<settings></settings>\n');
  });

  it('does nothing on a machine without Maven', async () => {
    const m = await machine();
    expect(await prepareMaven(m.jobDir, m.root, join(m.root, 'empty'))).toEqual({});
  });

  it('names every copy of the user\'s settings, which can hold passwords, and not the repository', async () => {
    const m = await machine();
    expect(await mavenSecrets(m.root)).toEqual([]);
    await mkdir(join(m.root, '.m2', 'repository'), { recursive: true });
    for (const f of ['settings.xml', 'settings-security.xml', 'settings.xml.backup']) await writeFile(join(m.root, '.m2', f), '');
    expect((await mavenSecrets(m.root)).sort()).toEqual(['settings-security.xml', 'settings.xml', 'settings.xml.backup'].map((f) => join(m.root, '.m2', f)));
  });
});
