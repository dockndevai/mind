import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { ESTIMATE_DEFAULTS } from '@openclaw-mind/contracts';
import { buildManifest, openBus } from '@openclaw-mind/agents';
import { describe, expect, it } from 'vitest';
import type { JobRunner } from '../src/runner.js';
import { openPolicy } from '@openclaw-mind/policy';
import { approvalAnswer, jobAnswer, jobBrief, jobCancel, jobEstimate, jobNew, jobRecover, jobStatus, resumeAllTool, stopAllTool, type Execution } from '../src/tools.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-exec-ext-')));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const home = join(root, 'home');
  const started: { id: string; log: string }[] = [];
  const runner: JobRunner = { ensureAvailable: async () => undefined, start: async (id, log) => void started.push({ id, log }) };
  const harness = openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
  const ex: Execution = { home, harness, runner };
  return { root, repo, home, started, harness, ex };
}

describe('mind_job_new with a brief', () => {
  it('stores the brief with the job, and refuses one that is empty or too long', async () => {
    const { ex, repo, harness, home } = await fixture();
    const r = await jobNew(ex, { repo, title: 'Add login', brief: 'The user wants email links, no passwords.' });
    expect(await readFile(join(home, 'state', 'jobs', r.id, 'brief.md'), 'utf8')).toBe('The user wants email links, no passwords.\n');
    await expect(jobNew(ex, { repo, title: 'x', brief: '  ' })).rejects.toThrow(/brief/);
    await expect(jobNew(ex, { repo, title: 'x', brief: 'y'.repeat(20_001) })).rejects.toThrow(/brief/);
    expect((await harness.jobs.list()).jobs).toHaveLength(1);
  });
});

describe('mind_job_brief', () => {
  it('adds an update to a running job\'s brief and says who will see it', async () => {
    const { ex, repo, home } = await fixture();
    const made = await jobNew(ex, { repo, title: 'Add login', brief: 'Email links only.' });
    const r = await jobBrief(ex, { id: made.id, text: 'Also rate limit them.' });
    expect(r).toMatchObject({ id: made.id, phase: 'plan' });
    expect(r.message).toContain('start from now on');
    const brief = await readFile(join(home, 'state', 'jobs', made.id, 'brief.md'), 'utf8');
    expect(brief).toMatch(/^Email links only\.\n\n## Update \S+\n\nAlso rate limit them\.\n$/);
  });

  it('refuses a job that has ended, an unknown job and a call with extra fields', async () => {
    const { ex, repo, harness } = await fixture();
    const made = await jobNew(ex, { repo, title: 'Dropped' });
    await jobCancel(ex, { id: made.id });
    await expect(jobBrief(ex, { id: made.id, text: 'Too late.' })).rejects.toThrow(/has ended \(cancelled\)/);
    await expect(jobBrief(ex, { id: 'nope', text: 'x' })).rejects.toThrow(/no job nope/);
    await expect(jobBrief(ex, { id: made.id, text: 'x', extra: 1 })).rejects.toThrow(/Invalid input/);
    expect(harness).toBeDefined();
  });
});

describe('mind_job_new', () => {
  it('creates a claude job and starts it in the background with its log in the job directory', async () => {
    const { ex, repo, started, harness, home } = await fixture();
    const r = await jobNew(ex, { repo, title: 'Add a thing', tags: ['ui'], planFirst: true });
    expect(r).toMatchObject({ phase: 'plan', project: 'repo', type: 'feature', needsYou: false });
    expect(r.message).toContain('runs in the background');
    expect(r.message).toContain('holds after the plan');
    const job = await harness.jobs.read(r.id);
    expect(job).toMatchObject({ runner: 'claude', planFirst: true, tags: ['ui'], title: 'Add a thing', repo });
    expect(started).toEqual([{ id: r.id, log: join(home, 'state', 'jobs', r.id, 'run.log') }]);
  });

  it('records the agent that called the tool as the job\'s orchestrator, and none when there is no caller', async () => {
    const { ex, repo, harness } = await fixture();
    const byBruce = await jobNew(ex, { repo, title: 'Triage' }, 'bruce');
    expect((await harness.jobs.read(byBruce.id)).orchestrator).toBe('bruce');
    const anonymous = await jobNew(ex, { repo, title: 'No caller' });
    expect((await harness.jobs.read(anonymous.id)).orchestrator).toBeUndefined();
  });

  it('queues a job that finds no free slot, without starting it', async () => {
    const { ex, repo, started, home } = await fixture();
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'harness.json'), JSON.stringify({ maxRunningJobs: 1 }));
    await jobNew(ex, { repo, title: 'First' });
    const second = await jobNew(ex, { repo, title: 'Second' });
    expect(second.phase).toBe('queued');
    expect(second.message).toContain('waiting for a free slot');
    expect(started).toHaveLength(1);
  });

  it('starts a second job in the same repository beside the first, on its own branch', async () => {
    const { ex, repo, started } = await fixture();
    const first = await jobNew(ex, { repo, title: 'First' });
    const second = await jobNew(ex, { repo, title: 'Second' });
    expect(started).toHaveLength(2);
    expect(first.message).not.toContain('its own copy');
    expect(second.message).toContain('its own copy on its own branch');
  });

  it('refuses anything but an absolute path to an existing git repository, and creates nothing', async () => {
    const { ex, root, started, harness } = await fixture();
    const notGit = join(root, 'plain');
    await mkdir(notGit);
    await expect(jobNew(ex, { repo: 'relative/repo', title: 't' })).rejects.toThrow(/absolute path/);
    await expect(jobNew(ex, { repo: 'https://github.com/x/y', title: 't' })).rejects.toThrow(/absolute path/);
    await expect(jobNew(ex, { repo: join(root, 'missing'), title: 't' })).rejects.toThrow(/not a directory/);
    await expect(jobNew(ex, { repo: notGit, title: 't' })).rejects.toThrow(/local git repository/);
    expect(started).toEqual([]);
    expect((await harness.jobs.list()).jobs).toEqual([]);
  });

  it('accepts no shell, no runner and no other field', async () => {
    const { ex, repo, started } = await fixture();
    await expect(jobNew(ex, { repo, title: 't', command: 'rm -rf /' })).rejects.toThrow(/Invalid input/);
    await expect(jobNew(ex, { repo, title: 't', runner: 'stub' })).rejects.toThrow(/Invalid input/);
    await expect(jobNew(ex, { repo, title: 't', type: 'deploy' })).rejects.toThrow(/type/);
    await expect(jobNew(ex, { repo, title: '  ' })).rejects.toThrow(/title/);
    expect(started).toEqual([]);
  });

  it('does not create a job when the mind CLI is missing', async () => {
    const { ex, repo, harness } = await fixture();
    const broken: Execution = { ...ex, runner: { ...ex.runner, ensureAvailable: async () => { throw new Error('The mind CLI is not at /x.'); } } };
    await expect(jobNew(broken, { repo, title: 't' })).rejects.toThrow(/mind CLI/);
    expect((await harness.jobs.list()).jobs).toEqual([]);
  });
});

describe('mind_job_status', () => {
  it('says nothing is there yet, then lists jobs and counts those waiting for the user', async () => {
    const { ex, repo, harness } = await fixture();
    expect((await jobStatus(ex, {})).message).toBe('No jobs yet.');
    const a = await jobNew(ex, { repo, title: 'Parked one' });
    await harness.jobs.apply(a.id, { type: 'timeout' });
    const list = await jobStatus(ex, {});
    expect(list.message).toBe('1 job: 0 working, 1 waiting for you.');
    expect(list.jobs?.[0]).toMatchObject({ id: a.id, needsYou: true, park: { kind: 'timeout' } });
  });

  it('reports one job, with the reason when it needs the user', async () => {
    const { ex, repo, harness } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Parked one' });
    expect((await jobStatus(ex, { id: a.id })).message).toBe(`Job ${a.id} (Parked one) is working, in the plan phase.`);
    await harness.jobs.apply(a.id, { type: 'timeout' });
    const r = await jobStatus(ex, { id: a.id });
    expect(r.message).toContain('needs you: the phase ran past its time limit');
    expect(r).toMatchObject({ timeline: expect.arrayContaining([expect.objectContaining({ to: 'need_human' })]) });
  });

  it('says which test failed when the harness stopped the job over it', async () => {
    const { ex, repo, harness } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Failing one' });
    const evidence = join(harness.jobs.dir(a.id), 'evidence');
    await mkdir(evidence, { recursive: true });
    const stdoutTail = 'building\n[ERROR]   LoginIT.locks:208 expected: <3> but was: <2>\nbye';
    await writeFile(join(evidence, 'verify-1.json'), JSON.stringify({ command: 'mvn -q test', exitCode: 0, durationMs: 1, stdoutTail: 'an ERROR it expected', stderrTail: '' }));
    await writeFile(join(evidence, 'verify-2.json'), JSON.stringify({ command: 'mvn verify', exitCode: 1, durationMs: 1, stdoutTail, stderrTail: '' }));
    expect(await jobStatus(ex, { id: a.id })).not.toHaveProperty('failedTests');
    const file = join(harness.jobs.dir(a.id), 'job.json');
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), verifyRounds: 1 }));
    expect(await jobStatus(ex, { id: a.id })).toMatchObject({ failedTests: [{ command: 'mvn verify', exitCode: 1, output: ['[ERROR]   LoginIT.locks:208 expected: <3> but was: <2>'] }] });
  });

  it('names an unknown job and refuses a path-like id', async () => {
    const { ex } = await fixture();
    await expect(jobStatus(ex, { id: 'nope' })).rejects.toThrow(/no job nope/);
    await expect(jobStatus(ex, { id: '../../etc' })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_job_answer', () => {
  it('passes the answer on and runs the job again', async () => {
    const { ex, repo, harness, started } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Parked one' });
    await harness.jobs.apply(a.id, { type: 'timeout' });
    started.length = 0;
    const r = await jobAnswer(ex, { id: a.id, text: 'go ahead, use the retry' });
    expect(r).toMatchObject({ phase: 'plan', needsYou: false });
    expect(r.message).toBe(`Answer recorded. Job ${a.id} is running again in the plan phase.`);
    expect(started.map((s) => s.id)).toEqual([a.id]);
  });

  it('passes on the smaller amount the user approved, and says the limit now in force', async () => {
    const { ex, repo, harness, home } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Priced', planFirst: true });
    await writeFile(join(home, 'state', 'jobs', a.id, 'stub.json'), JSON.stringify({ planEstimate: '- Cost: $18-30\n- Time: 4-7 h' }));
    const rolesDir = fileURLToPath(new URL('../../../templates/roles/', import.meta.url));
    await openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } }).run(a.id);
    const r = await jobAnswer(ex, { id: a.id, text: 'yes', budgetUsd: 20 });
    expect((await harness.jobs.read(a.id)).approvedUsd).toBe(20);
    expect(r.message).toContain('may now spend up to $20.00');
  });

  it('refuses a job that is not waiting, and an empty answer', async () => {
    const { ex, repo } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Busy' });
    await expect(jobAnswer(ex, { id: a.id, text: 'yes' })).rejects.toThrow();
    await expect(jobAnswer(ex, { id: a.id, text: ' ' })).rejects.toThrow(/text/);
  });
});

describe('mind_job_cancel', () => {
  it('cancels a job and starts nothing', async () => {
    const { ex, repo, started } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Doomed' });
    started.length = 0;
    const r = await jobCancel(ex, { id: a.id });
    expect(r).toMatchObject({ phase: 'cancelled', message: `Job ${a.id} is cancelled.` });
    expect(started).toEqual([]);
    await expect(jobCancel(ex, { id: a.id })).rejects.toThrow();
  });
});

describe('mind_job_recover', () => {
  const planner = (over = {}) => ({ id: 'planner', role: 'planner', kind: 'phase' as const, phase: 'plan' as const, tier: 'high' as const, model: 'm', scope: 'phase' as const, skills: [], skillsUsed: [], resident: false, status: 'running' as const, attempts: 1, branch: 'b', worktree: '/w', pid: 4242, startedAt: new Date().toISOString(), sessionId: 'sess-1', ...over });

  it('resumes a job whose agent died, in its session, and starts the runner once', async () => {
    const { ex, repo, started, harness } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Interrupted' });
    await harness.commit(a.id, { type: 'agent_started', agent: planner() });
    started.length = 0;
    const dead = openHarness({ home: ex.home, runners: { stub: createStubRunner(), claude: createStubRunner() }, isAlive: () => false });
    const r = await jobRecover({ ...ex, harness: dead }, { id: a.id });
    expect(r).toMatchObject({ recovered: true, phase: 'plan' });
    expect(r.message).toContain('resumed from the plan phase');
    expect(started.map((s) => s.id)).toEqual([a.id]);
    expect(await harness.jobs.read(a.id)).toMatchObject({ recoveries: [{ agentId: 'planner' }], agents: [{ status: 'lost' }] });
  });

  it('starts a runner for a working job nobody runs, and leaves a running, parked or cancelled job alone', async () => {
    const { ex, repo, started, harness } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Orphaned' });
    started.length = 0;
    expect(await jobRecover(ex, { id: a.id })).toMatchObject({ recovered: true });
    expect(started.map((s) => s.id)).toEqual([a.id]);

    await harness.commit(a.id, { type: 'agent_started', agent: planner({ pid: process.pid }) });
    started.length = 0;
    expect(await jobRecover(ex, { id: a.id })).toMatchObject({ recovered: false });
    await jobCancel(ex, { id: a.id });
    expect(await jobRecover(ex, { id: a.id })).toMatchObject({ recovered: false, phase: 'cancelled' });
    expect(started).toEqual([]);
    await expect(jobRecover(ex, { id: '' })).rejects.toThrow();
  });
});

describe('mind_approval_answer', () => {
  /** A request policy filed for the user, as `mind policy authorize` would. */
  async function request(home: string, repo: string) {
    const { approval } = await openPolicy(home).authorize({ input: { actor: 'builder', role: 'persona', cwd: repo, worktree: repo, command: 'curl https://example.com' }, jobId: 'j1' });
    return approval as NonNullable<typeof approval>;
  }

  it('records the user\'s approval of a request that is waiting, and audits it as the user\'s', async () => {
    const { ex, home, repo } = await fixture();
    const ap = await request(home, repo);
    const r = await approvalAnswer(ex, { id: ap.id, answer: 'approve' });
    expect(r).toMatchObject({ id: ap.id, status: 'approved' });
    expect(r.message).toContain(`request ${ap.id} is approved`);
    expect((await (await openPolicy(home).approvals()).get(ap.id))?.status).toBe('approved');
    const audit = await openPolicy(home).audit.query();
    expect(audit.at(-1)).toMatchObject({ actor: 'user via persona', effect: 'allow', rule: 'approval:answered' });
  });

  it('carries on a job that was parked on the request, in the background, once the user says yes', async () => {
    const base = await fixture();
    const { repo, home, started } = base;
    const rolesDir = fileURLToPath(new URL('../../../templates/roles/', import.meta.url));
    const harness = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const ex: Execution = { ...base.ex, harness };
    const made = await jobNew(ex, { repo, title: 'Needs a package' });
    await writeFile(join(home, 'state', 'jobs', made.id, 'stub.json'), JSON.stringify({ behavior: { builder: { needs: 'pnpm add left-pad' } } }));
    const parked = await harness.run(made.id);
    expect(parked.park?.kind).toBe('awaiting_approval');
    started.length = 0;
    const id = parked.park?.approvals?.[0]?.id as string;
    expect(await jobStatus(ex, { id: made.id })).toMatchObject({ waitingApprovals: [{ id, asks: expect.stringContaining('pnpm add left-pad') }] });
    const r = await approvalAnswer(ex, { id, answer: 'approve' });
    expect(r.message).toContain(`Job ${made.id} is running again.`);
    expect(started.map((s) => s.id)).toEqual([made.id]);
    expect((await harness.jobs.read(made.id)).phase).toBe('build');
  });

  it('says the job is still waiting when it asked for more than the user has answered', async () => {
    const { ex, home, repo } = await fixture();
    const first = await request(home, repo);
    const { approval } = await openPolicy(home).authorize({ input: { actor: 'builder', role: 'persona', cwd: repo, worktree: repo, command: 'curl https://example.org' }, jobId: 'j1' });
    const r = await approvalAnswer(ex, { id: first.id, answer: 'approve' });
    expect(r.message).toContain('Job j1 is NOT running yet: it still waits for one more answer');
    expect(r).toMatchObject({ waitingApprovals: [{ id: approval?.id, asks: expect.stringContaining('curl https://example.org') }] });
    const last = await approvalAnswer(ex, { id: approval?.id as string, answer: 'approve' });
    expect(last.message).not.toContain('NOT running');
    expect(last).not.toHaveProperty('waitingApprovals');
  });

  it('records a no', async () => {
    const { ex, home, repo } = await fixture();
    const ap = await request(home, repo);
    expect(await approvalAnswer(ex, { id: ap.id, answer: 'deny' })).toMatchObject({ status: 'denied' });
  });

  it('refuses an id that does not exist, and creates nothing', async () => {
    const { ex, home } = await fixture();
    await expect(approvalAnswer(ex, { id: 'ap_00000000', answer: 'approve' })).rejects.toThrow(/no approval request ap_00000000/);
    expect(await (await openPolicy(home).approvals()).list()).toEqual([]);
  });

  it('leaves a request that was already answered as it is, so a second call cannot flip it', async () => {
    const { ex, home, repo } = await fixture();
    const ap = await request(home, repo);
    await approvalAnswer(ex, { id: ap.id, answer: 'deny' });
    const again = await approvalAnswer(ex, { id: ap.id, answer: 'approve' });
    expect(again).toMatchObject({ status: 'denied', message: `Request ${ap.id} was already denied, so nothing changed.` });
    expect((await (await openPolicy(home).approvals()).get(ap.id))?.status).toBe('denied');
  });

  it('accepts only an approval id shape, and only approve or deny, in no other field', async () => {
    const { ex } = await fixture();
    for (const bad of [{ id: '../x', answer: 'approve' }, { id: 'ap_1', answer: 'approve' }, { id: 'ap_00000000', answer: 'yes' }, { id: 'ap_00000000', answer: 'approve', by: 'user' }, { id: 'ap_00000000' }]) {
      await expect(approvalAnswer(ex, bad)).rejects.toThrow(/Invalid input/);
    }
  });
});

describe('the mind CLI in the background', () => {
  it('is run detached as `job run <id> --home <home>` with its output in the log', async () => {
    const { detachedRunner } = await import('../src/runner.js');
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'mind-exec-ext-cli-')));
    const cli = join(dir, 'fake-mind.js');
    await writeFile(cli, `require('fs').writeFileSync(${JSON.stringify(join(dir, 'argv.json'))}, JSON.stringify(process.argv.slice(2))); console.log('ran');\n`);
    const runner = detachedRunner({ mindCli: cli, home: '/h/mind-home' });
    await runner.ensureAvailable();
    await runner.start('job-1', join(dir, 'logs', 'run.log'));
    const argvFile = join(dir, 'argv.json');
    const deadline = Date.now() + 10_000;
    let argv = '';
    while (Date.now() < deadline && argv === '') argv = await readFile(argvFile, 'utf8').catch(() => '');
    expect(JSON.parse(argv)).toEqual(['job', 'run', 'job-1', '--home', '/h/mind-home']);
    await new Promise((r) => setTimeout(r, 200));
    expect(await readFile(join(dir, 'logs', 'run.log'), 'utf8')).toContain('ran');
  });

  it('reports a missing CLI with the fix', async () => {
    const { detachedRunner } = await import('../src/runner.js');
    await expect(detachedRunner({ mindCli: '/nonexistent/main.js', home: '/h' }).ensureAvailable()).rejects.toThrow(/pnpm build/);
  });
});

describe('mind_job_estimate and the estimate in mind_job_new', () => {
  it('starts with a labelled default when there is no history, in the result of mind_job_new too', async () => {
    const { ex, repo } = await fixture();
    const asked = await jobEstimate(ex, { repo });
    expect(asked.estimate).toEqual({ type: 'feature', basis: 'defaults', basedOn: 0, ...ESTIMATE_DEFAULTS.feature });
    expect(asked.message).toMatch(/^Effort: medium\. No history yet, so this is a rough default for a feature job: about 45 min/);
    const made = await jobNew(ex, { repo, title: 'First' });
    expect(made.estimate).toEqual(asked.estimate);
    expect(made.message).toContain('Tell the user what to expect: Effort: medium. No history yet');
  });

  it('is built from the finished jobs of the type once there are some, by repository or by project', async () => {
    const { ex, repo, harness } = await fixture();
    const done = await jobNew(ex, { repo, title: 'Done once', type: 'cleanup' });
    const rolesDir = fileURLToPath(new URL('../../../templates/roles/', import.meta.url));
    await openHarness({ home: ex.home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } }).run(done.id);
    expect((await harness.jobs.read(done.id)).phase).toBe('done');
    const byRepo = await jobEstimate(ex, { repo, type: 'cleanup' });
    expect(byRepo.estimate).toMatchObject({ type: 'cleanup', basis: 'type', basedOn: 1 });
    expect(byRepo.message).toContain('Based on 1 finished cleanup job:');
    expect((await jobEstimate(ex, { project: 'repo', type: 'cleanup' })).estimate).toEqual(byRepo.estimate);
    expect((await jobEstimate(ex, { repo })).estimate.basis).toBe('defaults');
  });

  it('needs a repository or a project, and takes no other field', async () => {
    const { ex } = await fixture();
    await expect(jobEstimate(ex, {})).rejects.toThrow(/give repo or project/);
    await expect(jobEstimate(ex, { repo: 'relative' })).rejects.toThrow(/absolute path/);
    await expect(jobEstimate(ex, { project: 'p', command: 'x' })).rejects.toThrow(/Invalid input/);
  });
});

describe('mind_job_status with progress lines', () => {
  it('shows what each agent last said, and the newest line in the message', async () => {
    const { ex, repo, home, harness } = await fixture();
    const made = await jobNew(ex, { repo, title: 'Watched' });
    expect((await jobStatus(ex, { id: made.id })).message).toBe(`Job ${made.id} (Watched) is working, in the plan phase.`);
    const bus = openBus(home, made.id);
    await bus.createTeam(buildManifest(made.id, [{ id: 'builder', role: 'builder' }], new Date()));
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'working', text: 'parser written' } });
    await bus.send({ type: 'Progress', from: 'builder', to: 'harness', payload: { status: 'blocked', text: 'needs the API key' } });
    await harness.commit(made.id, { type: 'agent_started', agent: { id: 'builder', role: 'builder', kind: 'phase', phase: 'build', tier: 'low', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'running', attempts: 1, branch: 'b', worktree: '/w' } });
    const r = await jobStatus(ex, { id: made.id });
    expect('agents' in r && r.agents).toEqual([expect.objectContaining({ role: 'builder', progress: { status: 'blocked', text: 'needs the API key', at: expect.any(String) } })]);
    expect(r.message).toBe(`Job ${made.id} (Watched) is working, in the plan phase. Latest from builder (blocked): needs the API key`);
  });
});

describe('mind_stop_all and mind_resume_all', () => {
  const planner = (over = {}) => ({ id: 'planner', role: 'planner', kind: 'phase' as const, phase: 'plan' as const, tier: 'high' as const, model: 'm', scope: 'phase' as const, skills: [], skillsUsed: [], resident: false, status: 'running' as const, attempts: 1, branch: 'b', worktree: '/w', startedAt: new Date().toISOString(), sessionId: 'sess-1', ...over });

  it('stops the working job with its session kept, holds new launches, and resumes it on the same session', async () => {
    const { ex, repo, started, harness, home } = await fixture();
    const a = await jobNew(ex, { repo, title: 'Working' });
    await harness.commit(a.id, { type: 'agent_started', agent: planner() });
    started.length = 0;

    const r = await stopAllTool(ex, { reason: 'going to bed' });
    expect(r).toMatchObject({ stopped: true, alreadyStopped: false, halted: [{ job: a.id, phase: 'plan' }] });
    expect(await harness.jobs.read(a.id)).toMatchObject({ phase: 'need_human', park: { kind: 'stopped', session: { sessionId: 'sess-1' } } });
    expect(await stopAllTool(ex, {})).toMatchObject({ alreadyStopped: true, halted: [] });

    // A job started now waits, and an answer or recovery does not launch a runner.
    const b = await jobNew(ex, { repo, title: 'New' });
    expect(b).toMatchObject({ phase: 'queued' });
    expect((await jobRecover(ex, { id: a.id })).message).toContain('stopped');
    expect(started).toEqual([]);

    const back = await resumeAllTool(ex, {});
    expect(back).toMatchObject({ wasStopped: true, resumed: [{ job: a.id }] });
    expect(await harness.jobs.read(a.id)).toMatchObject({ phase: 'plan', resume: { sessionId: 'sess-1' } });
    expect(started.map((s) => s.id)).toEqual([a.id]);
    expect(await readFile(join(home, 'state', 'jobs', a.id, 'notes.md'), 'utf8')).toContain('stopped');
    expect(await resumeAllTool(ex, {})).toMatchObject({ wasStopped: false, resumed: [] });
    await expect(stopAllTool(ex, { nope: 1 })).rejects.toThrow(/Invalid input/);
  });
});
