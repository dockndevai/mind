import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareNpm } from '../src/index.js';

describe('npm for a job\'s agents', () => {
  it('keeps npm\'s cache in the job directory, where the sandbox lets it write', async () => {
    const jobDir = await realpath(await mkdtemp(join(tmpdir(), 'mind-npm-')));
    const env = await prepareNpm(jobDir);
    expect((await stat(join(jobDir, 'npm'))).isDirectory()).toBe(true);
    expect(execFileSync('npm', ['config', 'get', 'cache'], { env: { ...process.env, ...env }, encoding: 'utf8' }).trim()).toBe(join(jobDir, 'npm'));
  });
});
