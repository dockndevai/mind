import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { mindCliFile } from '../src/paths.js';
import { bundleRuntime, installRuntime, runtimeCliFile, runtimeDrift } from '../src/runtime.js';

const run = promisify(execFile);
const built = existsSync(mindCliFile);

/** Needs `pnpm build` first, as `pnpm check` does. */
describe.skipIf(!built)('the runtime bundled from the built CLI', () => {
  it('runs a job from MIND home with the role templates it carries, with no node_modules and no checkout beside it', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-runtime-')));
    const home = join(root, 'mind-home');
    const files = await bundleRuntime();
    await installRuntime(home, files);
    expect(await runtimeDrift(home, files)).toEqual([]);
    expect([...files.keys()]).toEqual(expect.arrayContaining(['main.js', 'mind-runtime.json', 'templates/roles/planner.md', 'templates/workspace/AGENTS.md', 'data/mcp-policy.json']));
    expect(files.get('main.js')?.startsWith('#!/usr/bin/env node')).toBe(true);

    // A marker in the runtime's own copy of a role template must reach the agent's prompt: the CLI reads its own templates.
    const planner = join(home, 'runtime', 'templates', 'roles', 'planner.md');
    await writeFile(planner, `RUNTIME-COPY-MARKER\n${await readFile(planner, 'utf8')}`);

    const repo = join(root, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'init');

    // From another directory and with the checkout's node_modules out of reach: node resolves nothing but the bundle.
    const cli = runtimeCliFile(home);
    const mind = async (...args: string[]) => (await run(process.execPath, [cli, ...args, '--home', home], { cwd: root, env: { ...process.env, MIND_NOTIFY_FILE: join(root, 'notices.jsonl') } })).stdout;
    const created = await mind('job', 'new', '--repo', repo, '--title', 'Add a thing', '--project', 'p', '--runner', 'stub', '--orchestrator', 'bruce');
    const id = /Created job (\S+)/.exec(created)?.[1] ?? '';
    await mind('job', 'run', id);
    const job = JSON.parse(await readFile(join(home, 'state', 'jobs', id, 'job.json'), 'utf8')) as { phase: string; orchestrator: string };
    expect(job).toMatchObject({ phase: 'done', orchestrator: 'bruce' });
    expect(await readFile(join(home, 'state', 'jobs', id, 'agents', 'planner.prompt.md'), 'utf8')).toContain('RUNTIME-COPY-MARKER');
    // The notice the job sent was handed over, with no config in this home, to the fake file notifier.
    expect(await readFile(join(root, 'notices.jsonl'), 'utf8')).toContain('is done');
  }, 60_000);

  it('is stable: bundling twice gives the same files, so a current runtime is not rewritten', async () => {
    const a = await bundleRuntime();
    const b = await bundleRuntime();
    expect(b).toEqual(a);
  }, 60_000);

  it('gives the same files from any folder, so doctor does not call a current runtime out of date', async () => {
    const here = process.cwd();
    const a = await bundleRuntime();
    try {
      process.chdir(tmpdir());
      expect((await bundleRuntime()).get('main.js') === a.get('main.js')).toBe(true);
    } finally {
      process.chdir(here);
    }
  }, 60_000);
});
