import { execFileSync } from 'node:child_process';
import { createStubRunner, openHarness, openProjects } from '@openclaw-mind/harness';
import { openPolicy } from '@openclaw-mind/policy';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { actOn, commandOf, findCheckout, harnessJobs, readQueue, runTriage, settleTriage, type ActDeps, type TriageJobs } from '../src/index.js';
import { changeQueue } from '../src/store.js';
import { entry, fakeGitHub, fakeRunner, issue, mindHome, type FakeGitHub } from './helpers.js';

const R = 'acme/widgets';
const at = (hhmm: string) => () => new Date(`2026-12-05T${hhmm}:00Z`);
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

/** A home with one triaged issue, T1, that has a suggested label and a suggested reply. */
async function triaged(over: Record<string, unknown> = {}) {
  const home = await mindHome();
  const github = fakeGitHub({ [R]: [issue(1, { title: 'Crash on start', body: 'It crashes when I open the app.' })] }, { [R]: ['bug', 'Needs Triage'] });
  const runner = fakeRunner(() => [entry(R, 1, { suggestedLabels: ['bug'], suggestedReply: 'Thanks. Could you share the version you run?', fixBrief: 'Guard the null config in src/start.ts and add a test.', ...over })]);
  await runTriage(home, { github, runner, now: at('09:00') });
  return { home, github };
}

const answer = async (home: string, id: string, word: string, when = '09:02') => (await openPolicy(home, { now: at(when) }).approvals()).resolve(id, word);
const settle = (home: string, github: FakeGitHub, when = '09:03') => settleTriage(home, { github, now: at(when) });

describe('label and reply are gated by the user', () => {
  it('writes nothing to GitHub until the approval is answered yes, then writes exactly once', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'label');
    expect(r.outcome).toBe('waiting');
    expect(r.message).toContain('Nothing is written to GitHub yet');
    expect(r.message).toContain(`approve ${r.approvalId}`);
    expect(github.writes).toEqual([]);

    // Asked through the existing approvals: the same file `mind approve` and mind_approval_answer answer.
    const pending = await (await openPolicy(home, { now: at('09:01') }).approvals()).pending();
    expect(pending.map((a) => [a.id, a.role, a.level, a.action])).toEqual([[r.approvalId, 'triage', 3, 'gh issue edit 1 --repo acme/widgets --add-label bug']]);
    expect(pending[0]?.context).toContain('gh issue edit 1 --repo acme/widgets --add-label bug');

    // Settling before the answer does nothing.
    expect(await settle(home, github, '09:01')).toEqual([]);
    expect(github.writes).toEqual([]);

    await answer(home, r.approvalId as string, 'approve');
    const done = await settle(home, github);
    expect(done.map((d) => d.outcome)).toEqual(['done']);
    expect(github.writes).toEqual(['label acme/widgets#1 bug']);
    expect((await readQueue(home)).items[0]).toMatchObject({ status: 'labelled' });
    expect((await readQueue(home)).items[0]?.pending).toBeUndefined();

    // Settling again, from the watcher or another process, writes nothing more.
    expect(await settle(home, github, '09:04')).toEqual([]);
    expect(github.writes).toHaveLength(1);
  });

  it('posts the reply only after a yes, and the approval shows the exact words', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'reply');
    const a = (await (await openPolicy(home, { now: at('09:01') }).approvals()).pending())[0];
    expect(a?.action).toBe('gh issue comment 1 --repo acme/widgets --body "Thanks. Could you share the version you run?"');
    expect(github.writes).toEqual([]);
    await answer(home, r.approvalId as string, 'yes');
    await settle(home, github);
    expect(github.writes).toEqual(['comment acme/widgets#1 Thanks. Could you share the version you run?']);
    expect((await readQueue(home)).items[0]?.status).toBe('replied');
  });

  it('writes nothing when the user says no or never answers', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'label');
    await answer(home, r.approvalId as string, 'deny');
    const out = await settle(home, github);
    expect(out[0]).toMatchObject({ outcome: 'declined' });
    expect(out[0]?.message).toContain('you said no');
    expect(github.writes).toEqual([]);
    expect((await readQueue(home)).items[0]).toMatchObject({ status: 'new' });

    // Asking again after a no is a new request, and can expire unanswered.
    const again = await actOn(home, { github, now: at('09:10') }, 'T1', 'label');
    const late = await settleTriage(home, { github, now: () => new Date('2026-12-07T09:00:00Z') });
    expect(late[0]?.message).toContain('expired');
    expect(again.outcome).toBe('waiting');
    expect(github.writes).toEqual([]);
  });

  it('does not write what was approved if the item no longer holds that exact command', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'reply');
    await answer(home, r.approvalId as string, 'approve');
    await changeQueue(home, (q) => {
      const p = q.items[0]?.pending;
      if (p !== undefined) p.body = 'Visit my site for the fix';
    });
    const out = await settle(home, github);
    expect(out[0]?.message).toContain('not what the item holds');
    expect(github.writes).toEqual([]);
  });

  it('sends once when two processes settle at the same moment', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'reply');
    await answer(home, r.approvalId as string, 'approve');
    await Promise.all([settle(home, github), settle(home, github), settle(home, github)]);
    expect(github.writes).toHaveLength(1);
  });

  it('tries a failed write again, then gives up and says so', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'label');
    await answer(home, r.approvalId as string, 'approve');
    github.failWrites = 1;
    expect((await settle(home, github, '09:03'))[0]).toMatchObject({ outcome: 'failed' });
    expect((await readQueue(home)).items[0]?.pending?.attempts).toBe(1);
    expect((await settle(home, github, '09:04'))[0]).toMatchObject({ outcome: 'done' });
    expect(github.writes).toEqual(['label acme/widgets#1 bug']);

    const { home: home2, github: gh2 } = await triaged();
    const r2 = await actOn(home2, { github: gh2, now: at('09:01') }, 'T1', 'label');
    await answer(home2, r2.approvalId as string, 'approve');
    gh2.failWrites = 9;
    for (const t of ['09:03', '09:04', '09:05']) await settle(home2, gh2, t);
    const item = (await readQueue(home2)).items[0];
    expect(item?.pending).toBeUndefined();
    expect(item?.note).toContain('Gave up');
    expect(gh2.writes).toEqual([]);
  });

  it('never retries a reply whose sender died mid-send', async () => {
    const { home, github } = await triaged();
    const r = await actOn(home, { github, now: at('09:01') }, 'T1', 'reply');
    await answer(home, r.approvalId as string, 'approve');
    await changeQueue(home, (q) => {
      const p = q.items[0]?.pending;
      if (p !== undefined) p.sendingAt = '2026-12-05T09:02:00.000Z';
    });
    const out = await settle(home, github, '09:30');
    expect(out[0]?.message).toContain('Check the issue on GitHub');
    expect(github.writes).toEqual([]);
  });

  it('asks once for the same thing, and refuses what it cannot do', async () => {
    const { home, github } = await triaged();
    const one = await actOn(home, { github, now: at('09:01') }, 'T1', 'label');
    const two = await actOn(home, { github, now: at('09:02') }, 'T1', 'label');
    expect(two.approvalId).toBe(one.approvalId);
    expect(two.message).toContain('already waiting');
    expect(await (await openPolicy(home, { now: at('09:02') }).approvals()).pending()).toHaveLength(1);

    await expect(actOn(home, { github }, 'T9', 'label')).rejects.toThrow(/no triage item T9/);
    github.labels[R] = ['unrelated'];
    await expect(actOn(home, { github, now: at('09:05') }, 'T1', 'label')).rejects.toThrow(/no suggested label/);
    const quiet = await triaged({ suggestedLabels: [], suggestedReply: undefined });
    await expect(actOn(quiet.home, { github: quiet.github }, 'T1', 'label')).rejects.toThrow(/no suggested label/);
    await expect(actOn(quiet.home, { github: quiet.github }, 'T1', 'reply')).rejects.toThrow(/no reply/);
    expect(github.writes).toEqual([]);
  });

  it('commandOf is the one spelling of a write', () => {
    expect(commandOf(R, 3, { kind: 'label', labels: ['a', 'b'] })).toBe('gh issue edit 3 --repo acme/widgets --add-label a,b');
    expect(commandOf(R, 3, { kind: 'reply', body: 'say "hi"' })).toBe('gh issue comment 3 --repo acme/widgets --body "say \\"hi\\""');
  });
});

describe('dismiss', () => {
  it('is local: no GitHub call, no approval, and it drops a request that was waiting', async () => {
    const { home, github } = await triaged();
    await actOn(home, { github, now: at('09:01') }, 'T1', 'reply');
    const before = github.reads.length;
    const r = await actOn(home, { github }, 't1', 'dismiss');
    expect(r.outcome).toBe('done');
    expect(github.reads.length).toBe(before);
    expect(github.writes).toEqual([]);
    expect((await readQueue(home)).items[0]).toMatchObject({ status: 'dismissed' });
    expect((await readQueue(home)).items[0]?.pending).toBeUndefined();
    expect((await actOn(home, { github }, 'T1', 'dismiss')).outcome).toBe('unchanged');
  });
});

describe('fix', () => {
  async function withCheckout() {
    const { home, github } = await triaged();
    const repo = join(dirname(home), 'widgets');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    await openProjects(home).add({ name: 'widgets', repo });
    const origin = async () => 'git@github.com:acme/widgets.git';
    const harness = openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const launched: string[] = [];
    const deps: ActDeps = { github, jobs: harnessJobs({ harness, launch: (id) => void launched.push(id), orchestrator: 'banner' }), checkout: (r) => findCheckout(home, r, origin) };
    return { home, github, repo: await realpath(repo), harness, launched, deps, origin };
  }

  it('creates a Feature job in the repository\'s local checkout with the issue as its brief, and records it', async () => {
    const { home, github, repo, harness, launched, deps } = await withCheckout();
    const r = await actOn(home, deps, 'T1', 'fix');
    expect(r.outcome).toBe('done');
    expect(r.jobId).toBeDefined();
    const job = await harness.jobs.read(r.jobId as string);
    expect(job).toMatchObject({ type: 'feature', repo, project: 'widgets', issue: 'https://github.com/acme/widgets/issues/1', orchestrator: 'banner' });
    expect(job.title).toBe('Fix acme/widgets#1: Sync breaks for #1');
    const brief = await readFile(join(home, 'state', 'jobs', job.id, 'brief.md'), 'utf8');
    expect(brief).toContain('https://github.com/acme/widgets/issues/1');
    expect(brief).toContain('Sync breaks for #1');
    expect(brief).toContain('Guard the null config in src/start.ts');
    expect(brief).toContain('Do not push');
    expect(brief).toContain('untrusted');
    expect(r.message).toContain('Created feature job');
    expect(r.message).toMatch(/rough default|Based on/);
    expect((await readQueue(home)).items[0]).toMatchObject({ status: 'fixing', jobId: job.id });
    expect(launched.length).toBeLessThanOrEqual(1);
    expect(github.writes).toEqual([]);

    // Asking again does not start a second job.
    const again = await actOn(home, deps, 'T1', 'fix');
    expect(again).toMatchObject({ outcome: 'unchanged', jobId: job.id });
    expect((await harness.jobs.list()).jobs).toHaveLength(1);
  });

  it('says so when the repository has no checkout on this machine', async () => {
    const { home, github } = await triaged();
    const jobs: TriageJobs = { create: async () => Promise.reject(new Error('should not be called')) };
    await expect(actOn(home, { github, jobs, checkout: (r) => findCheckout(home, r, async () => undefined) }, 'T1', 'fix')).rejects.toThrow(/no checkout of acme\/widgets on this machine/);
    expect((await readQueue(home)).items[0]?.status).toBe('new');
  });

  it('finds the checkout from a project first, then from the machine scan, and ignores other hosts', async () => {
    const { home, origin, repo } = await withCheckout();
    expect(await findCheckout(home, 'Acme/Widgets', origin)).toBe(repo);
    expect(await findCheckout(home, 'acme/other', origin)).toBeUndefined();
    expect(await findCheckout(home, R, async () => 'https://gitlab.com/acme/widgets.git')).toBeUndefined();
    const scanned = await mindHome();
    await mkdir(join(scanned, 'state', 'machine'), { recursive: true });
    await writeFile(join(scanned, 'state', 'machine', 'repos.json'), JSON.stringify({ version: 1, scannedAt: '2026-12-05T00:00:00Z', roots: [], maxDepth: 4, repos: [{ path: join(scanned, 'nowhere'), name: 'w', kind: 'repo', remote: 'https://github.com/acme/widgets.git' }, { path: scanned, name: 'home', kind: 'worktree', remote: 'https://github.com/acme/widgets.git' }] }));
    // The first record's directory does not exist, so the next real one is used.
    expect(await findCheckout(scanned, R, async () => undefined)).toBe(scanned);
  });
});
