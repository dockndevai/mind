import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UserEvent } from '@openclaw-mind/contracts';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import { runResume, runStatus, runStop } from '../src/commands/stop.js';
import { rolesDir } from '../src/paths.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

describe('mind stop all, mind resume and mind status', () => {
  it('throws the switch, shows STOPPED, then lifts it, with one notice each', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-stop-')));
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    const home = join(root, 'home');
    const harness = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const events: UserEvent[] = [];
    const out: string[] = [];
    const print = (l: string): void => void out.push(l);
    const onEvent = (e: UserEvent): void => void events.push(e);

    expect(await runStop({ home, target: undefined, harness }, print)).toBe(2);
    expect(await runStop({ home, target: 'all', reason: 'laptop on battery', harness, onEvent }, print)).toBe(0);
    expect(out.join('\n')).toContain('MIND is STOPPED.');
    expect(await runStop({ home, target: 'all', harness, onEvent }, print)).toBe(0);
    expect(out.join('\n')).toContain('already stopped');

    out.length = 0;
    await runStatus({ home, harness }, print);
    expect(out[0]).toContain('*** MIND IS STOPPED ***');
    expect(out[0]).toContain('laptop on battery');

    out.length = 0;
    expect(await runResume({ home, harness, onEvent }, print)).toBe(0);
    expect(out).toEqual(['MIND is running again.']);
    expect(await runResume({ home, harness, onEvent }, print)).toBe(0);
    out.length = 0;
    await runStatus({ home, harness }, print);
    expect(out[0]).toBe('MIND is running.');
    expect(events.map((e) => e.type)).toEqual(['stopped', 'resumed']);
  });
});
