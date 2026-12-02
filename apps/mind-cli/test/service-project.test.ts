import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { describe, expect, it } from 'vitest';
import { runJob, type JobOptions } from '../src/commands/job.js';
import { runProject, runProjects } from '../src/commands/project.js';
import { installService, renderWatcherPlist, servicePath, WATCHER_LABEL } from '../src/commands/service.js';
import { rolesDir } from '../src/paths.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-svc-')));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, repo, home: join(root, 'home') };
}

describe('the launchd agent', () => {
  const service = { node: '/opt/node/bin/node', mindCli: '/repo/apps/mind-cli/dist/main.js', home: '/Users/me/mind-home', path: '/opt/node/bin:/usr/bin' };

  it('runs the built CLI\'s watcher against this MIND home, at login, and restarts it', () => {
    expect(renderWatcherPlist(service)).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>ai.mind.watcher</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/node/bin/node</string>
    <string>/repo/apps/mind-cli/dist/main.js</string>
    <string>watch</string>
    <string>--home</string>
    <string>/Users/me/mind-home</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/node/bin:/usr/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>/Users/me/mind-home/state/watcher/launchd.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/me/mind-home/state/watcher/launchd.log</string>
</dict>
</plist>
`);
  });

  it('escapes what XML cannot hold, so a path with an ampersand stays one value', () => {
    const plist = renderWatcherPlist({ ...service, home: '/Users/a&b/<home>' });
    expect(plist).toContain('<string>/Users/a&amp;b/&lt;home&gt;</string>');
    expect(plist).not.toContain('a&b');
  });

  it('puts Node\'s folder first on the agent\'s PATH, keeps absolute entries once, and adds the usual places', () => {
    const p = servicePath('/opt/node/bin/node', '/opt/node/bin:relative:/usr/bin:/opt/homebrew/bin').split(':');
    expect(p[0]).toBe('/opt/node/bin');
    expect(p).not.toContain('relative');
    expect(p.filter((x) => x === '/usr/bin')).toHaveLength(1);
    expect(p).toEqual(expect.arrayContaining(['/opt/homebrew/bin', '/usr/local/bin', '/bin']));
  });

  it('writes the plist into the LaunchAgents folder it is given, prints how to load it, and loads nothing', async () => {
    const { root, home } = await fixture();
    const agents = join(root, 'fake-home', 'Library', 'LaunchAgents');
    const out: string[] = [];
    const file = await installService({ home, mindCli: '/repo/dist/main.js', node: '/opt/node/bin/node', env: { PATH: '/usr/bin' }, launchAgentsDir: agents, uid: 501, platform: 'darwin' }, (l) => out.push(l));
    expect(file).toBe(join(agents, `${WATCHER_LABEL}.plist`));
    expect(await readFile(file, 'utf8')).toContain(`<string>${home}</string>`);
    expect(out).toEqual([
      `Wrote ${file}`,
      'It is not loaded yet. To start the watcher now and at every login:',
      `  launchctl bootstrap gui/501 ${file}`,
      'To stop it and keep it from starting again:',
      `  launchctl bootout gui/501 ${file}`,
      `Its output goes to ${join(home, 'state', 'watcher', 'launchd.log')}.`,
    ]);
  });

  it('can be run again: the same file comes out', async () => {
    const { root, home } = await fixture();
    const o = { home, mindCli: '/repo/dist/main.js', node: '/n/node', env: { PATH: '/usr/bin' }, launchAgentsDir: join(root, 'agents'), uid: 501, platform: 'darwin' as const };
    const first = await readFile(await installService(o, () => undefined), 'utf8');
    expect(await readFile(await installService(o, () => undefined), 'utf8')).toBe(first);
  });
});

describe('mind project and mind projects', () => {
  it('registers a repository, says so, and lists the project with its repository', async () => {
    const { home, repo } = await fixture();
    const out: string[] = [];
    expect(await runProject({ home, action: 'add', args: ['mind'], repo, maxActive: '2', policy: undefined }, (l) => out.push(l))).toBe(0);
    expect(out).toEqual(['Created project mind.', `Registered ${repo}. Jobs started there now belong to mind.`, 'It runs 2 jobs at a time.']);
    out.length = 0;
    await runProjects({ home }, (l) => out.push(l));
    expect(out).toEqual(['mind  0/2 running, 0 queued, 0 waiting for you', `    repo ${repo}`]);
  });

  it('says nothing changed when the repository was already registered', async () => {
    const { home, repo } = await fixture();
    await runProject({ home, action: 'add', args: ['mind'], repo, maxActive: undefined, policy: undefined }, () => undefined);
    const out: string[] = [];
    await runProject({ home, action: 'add', args: ['mind'], repo, maxActive: undefined, policy: undefined }, (l) => out.push(l));
    expect(out).toEqual(['Project mind already existed.', `${repo} was already registered. Nothing changed.`, 'It runs 1 job at a time.']);
  });

  it('refuses a bad --max-active and shows usage for a missing name or repo', async () => {
    const { home, repo } = await fixture();
    const out: string[] = [];
    expect(await runProject({ home, action: 'add', args: ['mind'], repo, maxActive: '0', policy: undefined }, (l) => out.push(l))).toBe(2);
    expect(await runProject({ home, action: 'add', args: [], repo, maxActive: undefined, policy: undefined }, (l) => out.push(l))).toBe(2);
    expect(out.join('\n')).toContain('--max-active must be a whole number');
    expect(out.join('\n')).toContain('Usage:');
  });

  it('shows how busy a project is', async () => {
    const { home, repo } = await fixture();
    await runProject({ home, action: 'add', args: ['mind'], repo, maxActive: undefined, policy: undefined }, () => undefined);
    const h = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    await h.create({ repo, title: 'One', runner: 'stub' });
    await h.create({ repo, title: 'Two', runner: 'stub' });
    const out: string[] = [];
    await runProjects({ home }, (l) => out.push(l));
    expect(out[0]).toBe('mind  1/1 running, 1 queued, 0 waiting for you');
  });

  it('says what to do when nothing is registered', async () => {
    const { home } = await fixture();
    const out: string[] = [];
    await runProjects({ home }, (l) => out.push(l));
    expect(out).toEqual(['No projects registered. Add one with: mind project add <name> --repo <path>']);
  });
});

describe('mind job status shows what a job cost', () => {
  it('prints cost and tokens per agent and the total, and the cost in the list', async () => {
    const { home, repo } = await fixture();
    const out: string[] = [];
    const make = (h: string) => openHarness({ home: h, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const base: JobOptions = { home, action: undefined, args: [], repo, title: undefined, type: undefined, project: undefined, tags: undefined, planFirst: false, runner: 'stub', issue: undefined, base: undefined, olderThan: undefined, apply: false };
    const job = (o: Partial<JobOptions>) => runJob({ ...base, ...o }, (l) => out.push(l), make);
    await job({ action: 'new', title: 'Costly' });
    const id = /Created job (\S+)/.exec(out.join('\n'))?.[1] ?? '';
    await writeFile(join(home, 'state', 'jobs', id, 'stub.json'), JSON.stringify({ usage: { costUsd: 0.25, inputTokens: 12_345, outputTokens: 1200 } }));
    await job({ action: 'run', args: [id] });
    out.length = 0;
    await job({ action: 'status', args: [id] });
    const detail = out.join('\n');
    expect(detail).toContain('$0.25 (12.3k in, 1.2k out)');
    expect(detail).toContain('cost $1.00 so far (49.4k in, 4.8k out)');
    out.length = 0;
    await job({ action: 'status' });
    expect(out[0]).toMatch(/Costly.*\$1\.00$/);
  });
});
