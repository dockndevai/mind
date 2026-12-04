import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mindConfigSchema, reposFileSchema } from '@openclaw-mind/contracts';
import { openProjects } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import { machinePaths, rescanIfStale, runMachineScan, type ScanOptions } from '../src/index.js';
import { fakeRun, MAC_RULES } from './fake.js';

const NOW = new Date('2026-12-05T10:00:00Z');

/** A MIND home with one orchestrator workspace, a fake user home with apps and repositories, and a runner that knows them. */
async function world() {
  const root = await mkdtemp(join(tmpdir(), 'mind-scan-'));
  const home = join(root, 'mind-home');
  const homeDir = join(root, 'user');
  const make = (...p: string[]) => mkdir(join(...p), { recursive: true });
  await make(home, 'agents', 'banner', 'memory');
  await writeFile(join(home, 'mind.config.json'), JSON.stringify({ mindVersion: '0.1.0', answers: { mindHome: home, mcp: 'none' }, orchestrators: [{ id: 'banner', name: 'Banner', role: 'general', channel: 'none', model: 'anthropic/claude-sonnet-5-5', applied: [], restore: {} }, { id: 'ghost', name: 'Ghost', role: 'x', channel: 'none', model: 'anthropic/claude-sonnet-5-5', applied: [], restore: {} }], applied: [], restore: {} }));
  expect(mindConfigSchema.safeParse(JSON.parse(await readFile(join(home, 'mind.config.json'), 'utf8'))).success).toBe(true);
  await make(homeDir, 'Applications', 'Zed.app');
  await make(homeDir, '.nvm', 'versions', 'node', 'v22.1.0');
  await make(homeDir, 'Library', 'big');
  await make(homeDir, 'big');
  await make(homeDir, 'small');
  await make(homeDir, 'code', 'alpha', '.git');
  await make(homeDir, 'code', 'beta', '.git');
  await make(homeDir, 'code', 'beta', 'packages', 'inner', '.git');
  await make(homeDir, 'code', 'beta', 'node_modules', 'dep', '.git');
  await make(homeDir, 'code', 'a', 'b', 'c', 'd', 'e', 'too-deep', '.git');
  await make(homeDir, 'Library', 'Caches', 'hidden', '.git');
  await make(home, 'projects', 'p', 'worktrees', 'job1', 'agent', '.git');
  await writeFile(join(homeDir, 'code', 'wt-checkout.git-file'), 'x');
  await make(homeDir, 'code', 'wt');
  await writeFile(join(homeDir, 'code', 'wt', '.git'), `gitdir: ${join(homeDir, 'code', 'alpha', '.git', 'worktrees', 'wt')}\n`);

  const gitFor = (name: string, over: Record<string, string> = {}) => {
    const dir = (n: string) => new RegExp(`-C \\S*/${n} `);
    return [
      [new RegExp(`${dir(name).source}.*status`), over['status'] ?? `# branch.oid x\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -0\n`],
      [new RegExp(`${dir(name).source}.*log`), over['log'] ?? '2026-12-01T09:00:00+00:00\x1ffeat: thing'],
      [new RegExp(`${dir(name).source}.*config`), over['config'] ?? `remote.origin.url git@github.com:acme/${name}.git\n`],
    ] as Array<[RegExp, string]>;
  };
  const run = fakeRun([
    ...gitFor('alpha', { status: '# branch.head feature/x\n# branch.upstream origin/feature/x\n# branch.ab +3 -1\n1 .M N... 1 1 1 a b f\n? u\n', log: '2026-12-04T09:00:00+00:00\x1fwip' }),
    ...gitFor('beta', { config: 'remote.origin.url https://ghp_TOKEN@github.com/acme/beta.git\n', log: '2026-11-01T09:00:00+00:00\x1fold' }),
    ...gitFor('inner', { log: '', config: '' }),
    ...gitFor('wt', {}),
    [/rev-parse --git-dir/, `${join(homeDir, 'code', 'alpha', '.git', 'worktrees', 'wt')}\n${join(homeDir, 'code', 'alpha', '.git')}\n`],
    ...MAC_RULES,
  ]);
  const options: ScanOptions = { home, homeDir, roots: [homeDir], run, now: () => NOW, platform: 'darwin', applicationDirs: [join(homeDir, 'Applications')] };
  return { root, home, homeDir, run, options };
}

describe('mind machine scan', () => {
  it('writes machine.md and repos.md into each existing workspace, and repos.json', async () => {
    const w = await world();
    const s = await runMachineScan(w.options);
    const p = machinePaths(w.home);
    expect(s.written).toEqual([p.machineMd('banner'), p.reposMd('banner')]);
    expect(s.skipped).toEqual(['ghost']);
    await expect(stat(join(w.home, 'agents', 'ghost'))).rejects.toThrow();

    const machine = await readFile(p.machineMd('banner'), 'utf8');
    expect(machine).toContain('Scanned 2026-12-05 10:00 UTC');
    for (const needle of ['MacBook Pro', 'Apple M3 Pro', 'macOS 15.4', '12 (6 performance, 6 efficiency)', '36 GB', 'Load average (1, 5, 15 min): 2.48, 2.31, 2.2', 'Pressure: normal', 'Free: 54%', '/Volumes/Backup Drive', 'Zed', 'Formulae (2): git, node', 'Casks (1): iterm2', 'node: v24.23.0', 'java: openjdk version "21.0.2"', 'az: 2.70.0', 'git: git version 2.50.0', 'node versions under nvm: v22.1.0', 'Google Chrome']) {
      expect(machine).toContain(needle);
    }
    expect(machine).toMatch(/\| big \| 4\.8 GB \|/);
    expect(machine).not.toMatch(/\| Library \|/);
    expect(machine).toContain('Not installed or not responding:');
    expect(machine).toContain('Uptime: 3d 5h');

    const file = reposFileSchema.parse(JSON.parse(await readFile(p.repos, 'utf8')));
    expect(file.repos.map((r) => r.name)).toEqual(['alpha', 'wt', 'beta', 'inner']);
    expect(file.repos[0]).toMatchObject({ branch: 'feature/x', upstream: 'origin/feature/x', ahead: 3, behind: 1, dirty: true, changedFiles: 2, lastCommitSubject: 'wip', remoteName: 'acme/alpha' });
    expect(file.repos.find((r) => r.name === 'beta')?.remote).toBe('https://github.com/acme/beta.git');
    expect(file.repos.find((r) => r.name === 'inner')).toMatchObject({ nestedIn: join(await realpath(w.homeDir), 'code', 'beta') });
    expect(file.repos.find((r) => r.name === 'wt')).toMatchObject({ kind: 'worktree', mainCheckout: join(w.homeDir, 'code', 'alpha') });
    expect(JSON.stringify(file)).not.toContain('TOKEN');

    const repos = await readFile(p.reposMd('banner'), 'utf8');
    expect(repos).toContain('Scanned 2026-12-05 10:00 UTC');
    expect(repos).toContain('worktree of');
    expect(repos).toContain('nested in');
    expect(repos).not.toContain('TOKEN');
    expect(s.counts).toMatchObject({ repos: 4, apps: 1, brewFormulae: 2, brewCasks: 1 });
  });

  it('skips Library, node_modules, MIND worktrees and anything deeper than 4 levels', async () => {
    const w = await world();
    const file = await runMachineScan(w.options).then(() => readFile(machinePaths(w.home).repos, 'utf8'));
    const paths = reposFileSchema.parse(JSON.parse(file)).repos.map((r) => r.path);
    expect(paths.some((p) => /Library|node_modules|too-deep|worktrees/.test(p))).toBe(false);
  });

  it('marks repositories registered as MIND projects', async () => {
    const w = await world();
    const alpha = join(w.homeDir, 'code', 'alpha');
    await mkdir(join(w.home, 'projects', 'acme'), { recursive: true });
    await writeFile(join(w.home, 'projects', 'acme', 'project.json'), JSON.stringify({ name: 'acme', repos: [alpha], maxActiveJobs: 1 }));
    expect(await openProjects(w.home).list()).toHaveLength(1);
    const s = await runMachineScan(w.options);
    const file = reposFileSchema.parse(JSON.parse(await readFile(machinePaths(w.home).repos, 'utf8')));
    expect(file.repos.find((r) => r.name === 'alpha')?.project).toBe('acme');
    expect(s.counts.registered).toBe(1);
  });

  it('never includes process arguments, environment variables or secrets, and runs only the commands it needs', async () => {
    const w = await world();
    await runMachineScan(w.options);
    const ps = w.run.calls.find((c) => c.startsWith('ps '));
    expect(ps).toBe('ps -A -c -o pcpu= -o pmem= -o comm=');
    expect(w.run.calls.filter((c) => c.startsWith('git ') && !c.includes('--version')).every((c) => /status|log|config|rev-parse/.test(c))).toBe(true);
    expect(w.run.calls.every((c) => !/^(env|printenv)\b/.test(c))).toBe(true);
  });

  it('survives every probe failing', async () => {
    const w = await world();
    const s = await runMachineScan({ ...w.options, run: fakeRun([]) });
    const machine = await readFile(machinePaths(w.home).machineMd('banner'), 'utf8');
    expect(machine).toContain('unavailable');
    expect(s.unavailable).toEqual(expect.arrayContaining(['hardware', 'disks', 'processes']));
    expect(s.counts.repos).toBe(0);
  });

  it('keeps going when a directory cannot be read and when du times out', async () => {
    const w = await world();
    const run = fakeRun([[/^du -skx .*big$/, { stdout: '', stderr: '', status: 'timeout' }], ...MAC_RULES]);
    const s = await runMachineScan({ ...w.options, run, roots: [w.homeDir, join(w.root, 'does-not-exist')] });
    expect(s.written).toHaveLength(2);
    const machine = await readFile(machinePaths(w.home).machineMd('banner'), 'utf8');
    expect(machine).toContain('big (too slow to size)');
    const file = reposFileSchema.parse(JSON.parse(await readFile(machinePaths(w.home).repos, 'utf8')));
    expect(file.unreadable).toBe(1);
  });

  it('does not call git when the developer tools are missing', async () => {
    const w = await world();
    const run = fakeRun([[/^xcode-select/, { stdout: '', stderr: '', status: 2 }], ...MAC_RULES]);
    const s = await runMachineScan({ ...w.options, run });
    expect(run.calls.some((c) => c.startsWith('git '))).toBe(false);
    expect(s.unavailable.join()).toContain('git repositories');
  });

  it('takes roots and depth from machine.json when none are given', async () => {
    const w = await world();
    await writeFile(machinePaths(w.home).config, JSON.stringify({ roots: [join(w.homeDir, 'code', 'alpha')], maxDepth: 1 }));
    const { roots, ...rest } = w.options;
    expect(roots).toBeDefined();
    await runMachineScan(rest);
    const file = reposFileSchema.parse(JSON.parse(await readFile(machinePaths(w.home).repos, 'utf8')));
    expect(file.repos.map((r) => r.name)).toEqual(['alpha']);
  });

  it('is idempotent: a second scan overwrites the first', async () => {
    const w = await world();
    await runMachineScan(w.options);
    const first = await readFile(machinePaths(w.home).reposMd('banner'), 'utf8');
    await runMachineScan(w.options);
    expect(await readFile(machinePaths(w.home).reposMd('banner'), 'utf8')).toBe(first);
  });
});

describe('rescanIfStale', () => {
  it('scans when there is no scan or the last one is older than the limit, and leaves a fresh one alone', async () => {
    const w = await world();
    const at = (hours: number) => () => new Date(NOW.getTime() + hours * 3_600_000);
    expect(await rescanIfStale({ ...w.options })).toBeDefined();
    expect(await rescanIfStale({ ...w.options, now: at(23) })).toBeUndefined();
    const again = await rescanIfStale({ ...w.options, now: at(25) });
    expect(again?.scannedAt).toBe(at(25)().toISOString());
    expect(await rescanIfStale({ ...w.options, now: at(30), maxAgeHours: 1 })).toBeDefined();
  });

  it('runs one scan at a time and never throws', async () => {
    const w = await world();
    const [a, b] = await Promise.all([rescanIfStale(w.options), rescanIfStale(w.options)]);
    expect(a).toBe(b);
    await expect(rescanIfStale({ ...w.options, home: join(w.root, 'nope', '\0bad') })).resolves.toBeUndefined();
  });
});
