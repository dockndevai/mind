import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRecord, UserEvent } from '@openclaw-mind/contracts';
import { createStubRunner, openHarness } from '@openclaw-mind/harness';
import { createDispatcher, createFakeNotifier } from '@openclaw-mind/notify';
import { openPolicy } from '@openclaw-mind/policy';
import { describe, expect, it } from 'vitest';
import { runJob, type JobOptions } from '../src/commands/job.js';
import { runPolicy, type PolicyOptions } from '../src/commands/policy.js';
import { runWatch } from '../src/commands/watch.js';
import { rolesDir } from '../src/paths.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

/**
 * Everything a user's phone would see. The harness announces events as they happen, through the same dispatcher the
 * watcher uses, and the notifier is a fake that keeps what it was given. Time is a clock the test moves.
 */
async function world(progress: 'quiet' | 'checkpoints' = 'quiet', recovery: { autoResume: boolean } = { autoResume: true }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-voice-')));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'harness.json'), JSON.stringify({ notify: { progress }, recovery }));
  let t = Date.UTC(2026, 11, 2, 9, 0);
  const now = (): Date => new Date(t);
  const notifier = createFakeNotifier();
  const dispatcher = createDispatcher({ home, notifier, now });
  const events: UserEvent[] = [];
  const alive = { value: true };
  const makeHarness = (h: string) =>
    openHarness({ home: h, rolesDir, now, runners: { stub: createStubRunner(), claude: createStubRunner() }, onEvent: async (e) => void (events.push(e), await dispatcher.notify(e)) });
  const harness = makeHarness(home);
  const out: string[] = [];
  const base: JobOptions = { home, action: undefined, args: [], repo, title: undefined, type: undefined, project: undefined, tags: undefined, planFirst: false, runner: 'stub', issue: undefined, base: undefined, olderThan: undefined, apply: false };
  return {
    root,
    repo,
    home,
    harness,
    notifier,
    events,
    alive,
    advance: (minutes: number): void => void (t += minutes * 60_000),
    stub: (job: string, config: Record<string, unknown>): Promise<void> => writeFile(join(home, 'state', 'jobs', job, 'stub.json'), JSON.stringify(config)),
    newJob: (title: string, extra: { planFirst?: boolean } = {}) => harness.create({ repo, title, runner: 'stub', ...extra }),
    /** One watcher sweep and what it said, with the same notifier. */
    watch: async (): Promise<string[]> => {
      const lines: string[] = [];
      await runWatch({ home, once: true, notifier, now, isAlive: () => alive.value }, (l) => lines.push(l), () => harness);
      return lines;
    },
    job: (o: Partial<JobOptions>) => runJob({ ...base, ...o }, (l) => out.push(l), makeHarness),
    out,
  };
}

const kinds = (w: { notifier: { sent: string[] } }): string[] => w.notifier.sent.map((m) => m.split('\n')[0] ?? '');

describe('what the user is told, exactly once', () => {
  it('a job that needs them: one message when it parks, none more from the sweep', async () => {
    const w = await world();
    const job = await w.newJob('Needs help');
    await w.stub(job.id, { behavior: { planner: { omit: ['Goal'] } } });
    await w.harness.run(job.id);
    expect(w.notifier.sent).toHaveLength(1);
    expect(w.notifier.sent[0]).toContain(`Job ${job.id} (Needs help) is paused: the plan phase ended without what it must produce.`);
    expect(w.notifier.sent[0]).toContain('- plan.md: section "Goal"');
    await w.watch();
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
  });

  it('an agent\'s question: one message with the question, and the reply reaches the job', async () => {
    const w = await world();
    const job = await w.newJob('Ask me');
    await w.stub(job.id, { behavior: { builder: { ask: 'Formal or casual?' } } });
    await w.harness.run(job.id);
    expect(w.notifier.sent).toHaveLength(1);
    expect(w.notifier.sent[0]).toContain('the builder has a question for you.');
    expect(w.notifier.sent[0]?.split('\n').at(-1)).toBe(`Formal or casual? Reply with your answer, or: answer ${job.id} <your answer>`);
    expect(await w.job({ action: 'answer', args: [job.id, 'casual'] })).toBe(0);
    const resumed = await w.harness.run(job.id);
    expect(resumed.phase).toBe('done');
    expect(await readFile(join(w.home, 'state', 'jobs', job.id, 'a2a', 'inbox', 'builder.jsonl'), 'utf8')).toContain('casual');
    expect(kinds(w)).toEqual([expect.stringContaining('has a question'), expect.stringContaining('is done.')]);
  });

  it('a plan-first hold: one message, then the done message after the user approves', async () => {
    const w = await world();
    const job = await w.newJob('Careful', { planFirst: true });
    await w.harness.run(job.id);
    expect(w.notifier.sent).toEqual([expect.stringContaining('has a plan that passed review. It is paused before any code is written.')]);
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
    await w.harness.answer(job.id, 'lgtm');
    await w.harness.run(job.id);
    expect(kinds(w)).toEqual([expect.stringContaining('has a plan'), expect.stringContaining('is done.')]);
  });

  it('a finished job: one line with the outcome, the branch and what it cost', async () => {
    const w = await world();
    const job = await w.newJob('Ship it');
    await w.stub(job.id, { usage: { costUsd: 0.1, inputTokens: 500, outputTokens: 50 } });
    await w.harness.run(job.id);
    await w.watch();
    expect(w.notifier.sent).toEqual([`Job ${job.id} (Ship it) is done. The reviewer passed it. Its 1 commit is on branch main in ${w.repo}, not pushed. It cost $0.40.`]);
  });

  it('a cancelled job: one message', async () => {
    const w = await world();
    const job = await w.newJob('Never mind');
    await w.harness.cancel(job.id);
    await w.watch();
    expect(w.notifier.sent).toEqual([`Job ${job.id} (Never mind) was cancelled. It made no commits on branch main in ${w.repo}. Nothing was reset or discarded.`]);
  });

  it('a stall: nothing at 30 minutes, one message at 90, nothing more after', async () => {
    const w = await world();
    const job = await w.newJob('Slow');
    w.advance(31);
    await w.watch();
    expect(w.notifier.sent).toEqual([]);
    w.advance(60);
    await w.watch();
    expect(w.notifier.sent).toEqual([`Job ${job.id} (Slow) has been in plan for 91 minutes without finishing the phase.\nKeep waiting, or stop it? Reply: cancel ${job.id} to stop it, or ignore this to keep waiting.`]);
    w.advance(5);
    await w.watch();
    w.advance(120);
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
  });

  it('a dead agent: one message, and not a second one for the job parking because of it', async () => {
    const w = await world('quiet', { autoResume: false });
    const job = await w.newJob('Crash');
    const agent: AgentRecord = { id: 'planner', role: 'planner', kind: 'phase', phase: 'plan', tier: 'high', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'running', attempts: 1, pid: 4242, branch: 'b', worktree: '/w', startedAt: new Date(Date.UTC(2026, 11, 2, 9, 0)).toISOString() };
    await w.harness.commit(job.id, { type: 'agent_started', agent });
    w.alive.value = false;
    w.advance(3);
    await w.watch();
    expect(w.notifier.sent).toEqual([`The planner on job ${job.id} (Crash) stopped running: its process is gone.\nThe job is paused.\nRetry it? Reply: answer ${job.id} go, or cancel ${job.id}.`]);
    expect(w.events).toEqual([]);
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
  });

  it('a policy approval: one message with both answers, none once it is answered', async () => {
    const w = await world();
    const svc = openPolicy(w.home);
    const { approval } = await svc.authorize({ input: { actor: 'persona', role: 'persona', cwd: w.repo, worktree: w.repo, command: 'curl https://example.com' } });
    expect(approval).toBeDefined();
    await w.watch();
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
    expect(w.notifier.sent[0]).toContain('wants to run "curl https://example.com"');
    expect(w.notifier.sent[0]?.split('\n').at(-1)).toBe(`Should it go ahead? Reply: approve ${approval?.id}, or deny ${approval?.id}.`);
    await (await svc.approvals()).resolve(approval?.id ?? '', 'approve');
    w.advance(30);
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
  });

  it('in quiet mode, nothing for phase changes, a retried plan or a warning: a job that moves along says nothing until it ends', async () => {
    const w = await world();
    const job = await w.newJob('Quiet');
    await w.stub(job.id, { planReviewVerdicts: ['fail', 'pass'] });
    await w.harness.advance(job.id);
    await w.harness.advance(job.id);
    w.advance(35);
    await w.watch();
    expect(w.notifier.sent).toEqual([]);
    await w.harness.run(job.id);
    expect(w.notifier.sent).toHaveLength(1);
  });
});

describe('keeping the user posted while a job runs', () => {
  it('sends a short message at each milestone and a check-in every thirty minutes, each once', async () => {
    const w = await world('checkpoints');
    const job = await w.newJob('Build it');
    await w.harness.advance(job.id);
    w.advance(5);
    await w.harness.advance(job.id);
    expect(w.notifier.sent).toEqual([`Job ${job.id} (Build it): The plan passed review. It is now in build, 5 min in.`]);
    await w.watch();
    expect(w.notifier.sent).toHaveLength(1);
    w.advance(30);
    await w.watch();
    await w.watch();
    expect(w.notifier.sent.slice(1)).toEqual([`MIND check-in: 1 job in flight.\n- ${job.id} (Build it): build, 35 min in, waiting on the harness.\nNothing needs you right now.`]);
    await w.harness.run(job.id);
    expect(kinds(w).slice(2)).toEqual([`Job ${job.id} (Build it): The build is done. It is now in review, 35 min in.`, expect.stringMatching(new RegExp(`^Job ${job.id} \\(Build it\\) is done\\. The reviewer passed it\\. Its 1 commit is on branch main in .*, not pushed\\.$`))]);
  });

  it('says nothing between the start and the end in quiet mode', async () => {
    const w = await world('quiet');
    const job = await w.newJob('Quiet one');
    await w.harness.advance(job.id);
    w.advance(40);
    await w.harness.advance(job.id);
    await w.watch();
    expect(w.notifier.sent).toEqual([]);
  });
});

describe('the flaky path on a home nobody has told yet', () => {
  it('reports the failure, leaves no record, and sends on the next sweep', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-voice-flaky-')));
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    const home = join(root, 'home');
    const silent = openHarness({ home, rolesDir, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const job = await silent.create({ repo, title: 'Flaky', runner: 'stub' });
    await silent.cancel(job.id);
    const flaky = createFakeNotifier({ failures: 1 });
    const lines: string[] = [];
    await runWatch({ home, once: true, notifier: flaky }, (l) => lines.push(l), () => silent);
    expect(lines.join('\n')).toMatch(/Could not tell you \(cancelled\).*It will be tried again/);
    expect(flaky.sent).toEqual([]);
    await runWatch({ home, once: true, notifier: flaky }, () => undefined, () => silent);
    await runWatch({ home, once: true, notifier: flaky }, () => undefined, () => silent);
    expect(flaky.sent).toEqual([`Job ${job.id} (Flaky) was cancelled. It made no commits on branch main in ${repo}. Nothing was reset or discarded.`]);
  });
});

describe('mind policy authorize', () => {
  const opts = (home: string, cwd: string, command: string, role = 'persona'): PolicyOptions => ({ home, action: 'authorize', args: [command], role, project: undefined, cwd, worktree: cwd, branch: undefined, actor: undefined, job: undefined });

  it('records the decision, files a request for an ask, and tells the user once', async () => {
    const w = await world();
    const out: string[] = [];
    const code = await runPolicy(opts(w.home, w.repo, 'curl https://example.com'), (l) => out.push(l), w.notifier);
    expect(code).toBe(3);
    expect(out.join('\n')).toMatch(/Waiting for you: ap_[0-9a-f]{8}/);
    expect(w.notifier.sent).toHaveLength(1);
    await runPolicy(opts(w.home, w.repo, 'curl https://example.com'), () => undefined, w.notifier);
    expect(w.notifier.sent).toHaveLength(1);
    expect((await openPolicy(w.home).audit.query()).map((r) => r.effect)).toEqual(['ask', 'ask']);
  });

  it('says nothing to the user about an allow or a deny', async () => {
    const w = await world();
    expect(await runPolicy(opts(w.home, w.repo, 'ls'), () => undefined, w.notifier)).toBe(0);
    expect(await runPolicy(opts(w.home, w.repo, 'sudo ls'), () => undefined, w.notifier)).toBe(1);
    expect(w.notifier.sent).toEqual([]);
  });
});
