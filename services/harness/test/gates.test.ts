import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretFinding, UserEvent } from '@openclaw-mind/contracts';
import { openPolicy } from '@openclaw-mind/policy';
import { describe, expect, it, vi } from 'vitest';
import { formatForUser } from '../../notify/src/format.js';
import { createStubRunner, jobProblems, openHarness, type AgentRun, type AgentRunner } from '../src/index.js';
import { runShell, type CommandRunner } from '../src/verify.js';
import { fixture, git, jobFile, rolesDir, writeStub } from './helpers.js';

// Built from pieces: nothing in this file is a key, and none is real.
const AWS = ['AKIA', 'Q7XM2NB4VLP9RT3W'].join('');
const SECRET_FILE = { 'config.env': `AWS_ACCESS_KEY_ID=${AWS}\n` };
const MASKED = 'config.env:1 aws-access-key AKIA***';

interface Setup {
  config?: Record<string, unknown>;
  tags?: string[];
  gitleaks?: (req: { cwd: string; base: string; head: string }) => Promise<SecretFinding[]>;
  verifyRunner?: CommandRunner;
  /** Give the checkout an `origin` to push to. */
  remote?: boolean;
}

type Script = Record<string, unknown> | ((jobId: string) => Record<string, unknown>);

/** A harness on a fresh repository, its stub scripted per job, remembering the runs it started and the events it announced. */
async function setup(opts: Setup = {}) {
  const fx = await fixture();
  const remote = join(fx.root, 'remote.git');
  if (opts.remote === true) {
    git(fx.root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(fx.repo, 'remote', 'add', 'origin', remote);
    git(fx.repo, 'push', '-q', '-u', 'origin', 'main');
  }
  const stub = createStubRunner();
  const runs: AgentRun[] = [];
  const runner: AgentRunner = { id: 'stub', start: (run) => (runs.push(run), stub.start(run)) };
  const events: UserEvent[] = [];
  await mkdir(fx.home, { recursive: true });
  if (opts.config !== undefined) await writeFile(join(fx.home, 'harness.json'), JSON.stringify(opts.config));
  const h = openHarness({
    home: fx.home,
    rolesDir,
    runners: { stub: runner, claude: runner },
    onEvent: (e) => void events.push(e),
    gitleaks: opts.gitleaks ?? (async () => []),
    ...(opts.verifyRunner === undefined ? {} : { verifyRunner: opts.verifyRunner }),
  });
  const start = async (script: Script = {}) => {
    const job = await h.create({ repo: fx.repo, title: 'Add a thing', runner: 'stub', ...(opts.tags === undefined ? {} : { tags: opts.tags }) });
    await writeStub(fx.home, job.id, typeof script === 'function' ? script(job.id) : script);
    return job;
  };
  const evidence = async (jobId: string, file: string): Promise<Record<string, unknown>> => JSON.parse(await jobFile(fx.home, jobId, join('evidence', file))) as Record<string, unknown>;
  const audit = (jobId: string) => openPolicy(fx.home).audit.query({ jobId });
  const builderRuns = (): AgentRun[] => runs.filter((r) => r.role === 'builder');
  return { ...fx, remote, h, runs, events, start, evidence, audit, builderRuns };
}

/** A plan command that passes once the builder has made its second attempt, and fails before. */
const needsSecondAttempt = (jobId: string): string => `\`node -e "require('fs').accessSync('stub-${jobId}-2.txt')"\``;
const alwaysFails = '`node -e "console.error(\'boom-xyz\'); process.exit(3)"`';

/** Every file under `dir`, as text. */
async function everything(dir: string): Promise<string> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    // stub.json is the test's own script, and holds the secret the stub builder commits.
    if (e.isFile() && e.name !== 'stub.json') out.push(await readFile(join(e.parentPath, e.name), 'utf8').catch(() => ''));
  }
  return out.join('\n');
}

describe('verified done: the harness runs the plan\'s test commands itself', () => {
  it('runs them in the job\'s checkout after the build and before the review, and tells the reviewer what it found', async () => {
    const { h, start, evidence, repo, runs, home } = await setup();
    const job = await start({ testCommands: ['`node -e "console.log(process.cwd())"`', 'git status --short'] });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.unverified).toBeUndefined();
    expect(await evidence(job.id, 'verify.json')).toMatchObject({ passed: true, ran: 2, failed: 0, skipped: 0 });
    const first = await evidence(job.id, 'verify-1.json');
    expect(first).toMatchObject({ command: 'node -e "console.log(process.cwd())"', exitCode: 0 });
    expect((first.stdoutTail as string).trim()).toBe(repo);
    const reviewer = runs.find((r) => r.role === 'reviewer');
    expect(await readFile(reviewer?.promptFile ?? '', 'utf8')).toContain("The harness ran the plan's test commands itself. 2 ran, 0 failed, 0 skipped by policy; all that ran passed.");
    expect(await readFile(reviewer?.promptFile ?? '', 'utf8')).toContain('with Docker when it is running: `node -e "console.log(process.cwd())"`, `git status --short`.');
    expect((await readdir(join(home, 'state', 'jobs', job.id, 'evidence'))).sort()).toEqual(['verify-1.json', 'verify-2.json', 'verify.json']);
    const at = (id: string, key: 'startedAt' | 'endedAt'): number => Date.parse(done.agents.find((a) => a.id === id)?.[key] ?? '');
    const verifiedAt = Date.parse((await evidence(job.id, 'verify.json')).at as string);
    expect(verifiedAt).toBeGreaterThanOrEqual(at('builder', 'endedAt'));
    expect(verifiedAt).toBeLessThanOrEqual(at('reviewer', 'startedAt'));
  });

  it('runs after the test phase when the job has one', async () => {
    const { h, start, evidence } = await setup({ tags: ['ui'] });
    const job = await start();
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const verifiedAt = Date.parse((await evidence(job.id, 'verify.json')).at as string);
    expect(verifiedAt).toBeGreaterThanOrEqual(Date.parse(done.agents.find((a) => a.id === 'test-author')?.endedAt ?? ''));
  });

  it('kills a command at its timeout and parks, naming it', async () => {
    const { h, start, evidence } = await setup({ config: { verify: { timeoutMinutes: 0.003, maxRounds: 0 } } });
    const job = await start({ testCommands: ['`node -e "setTimeout(() => {}, 60000)"`'] });
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'verification_failed', from: 'review' });
    expect(parked.park?.reason).toContain('did not finish');
    expect(parked.park?.reason).toContain('setTimeout');
    expect(await evidence(job.id, 'verify-1.json')).toMatchObject({ exitCode: null, timedOut: true });
  });

  it('never runs or asks about what policy denies, and records a declined command as skipped', async () => {
    const real: string[] = [];
    const { h, start, evidence, audit, home } = await setup({ verifyRunner: (req) => (real.push(req.command), runShell(req)) });
    const job = await start({ testCommands: ['curl http://localhost:1/never', 'git status --short', 'rm -rf /'] });
    const parked = await h.run(job.id);
    expect(parked.park?.approvals?.map((a) => a.command)).toEqual(['curl http://localhost:1/never']);
    expect(real).toEqual([]);
    await (await openPolicy(home).approvals(job.project)).resolve(parked.park?.approvals?.[0]?.id as string, 'no');
    await h.resumeApproved();
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(real).toEqual(['git status --short']);
    expect(await evidence(job.id, 'verify-1.json')).toMatchObject({ command: 'curl http://localhost:1/never', exitCode: null, skipped: 'policy' });
    expect(await evidence(job.id, 'verify-3.json')).toMatchObject({ skipped: 'policy' });
    expect(await evidence(job.id, 'verify.json')).toMatchObject({ passed: true, ran: 1, failed: 0, skipped: 2 });
    expect((await audit(job.id)).filter((r) => r.effect === 'deny').map((r) => r.action)).toEqual(expect.arrayContaining(['rm -rf /']));
  });

  describe('a test that needs a command policy would not run', () => {
    // `./make.sh` is on no list, and the check after it needs the file it makes.
    const script = { testCommands: ['./make.sh', '`node -e "require(\'fs\').accessSync(\'made.txt\')"`'], behavior: { builder: { files: { 'make.sh': '#!/bin/sh\necho made > made.txt\n' } } } };
    const ranFor = async () => {
      const real: string[] = [];
      const s = await setup({ verifyRunner: (req) => (real.push(req.command), runShell({ ...req, command: req.command.replace('./make.sh', 'sh make.sh') })) });
      const job = await s.start(script);
      const parked = await s.h.run(job.id);
      return { ...s, job, parked, real };
    };

    it('asks the user before it runs anything, and runs it all after a yes', async () => {
      const { h, job, parked, real, events, home, builderRuns, evidence } = await ranFor();
      expect(parked).toMatchObject({ phase: 'need_human', park: { kind: 'awaiting_approval', from: 'review', approvals: [{ command: './make.sh', status: 'pending', grants: [] }] } });
      expect(real).toEqual([]);
      expect(builderRuns()).toHaveLength(1);
      const asked = events.filter((e) => e.type === 'approval');
      expect(asked).toHaveLength(1);
      expect(formatForUser(asked[0] as UserEvent)).toContain('OK for the test step to run "./make.sh"?');
      expect(formatForUser(asked[0] as UserEvent)).toContain("outside the agents' sandbox");
      await (await openPolicy(home).approvals(job.project)).resolve(parked.park?.approvals?.[0]?.id as string, 'yes');
      await h.resumeApproved();
      const done = await h.run(job.id);
      expect(done.phase).toBe('done');
      expect(done.grants ?? []).toEqual([]);
      expect(real).toContain('./make.sh');
      expect(await evidence(job.id, 'verify.json')).toMatchObject({ passed: true, ran: 2, skipped: 0 });
      expect(builderRuns()).toHaveLength(1);
    });

    it('asks even when the later check would pass on a file the builder left behind', async () => {
      const { h, start } = await setup();
      const job = await start({ ...script, behavior: { builder: { files: { 'make.sh': 'exit 1\n', 'made.txt': 'made up\n' } } } });
      expect((await h.run(job.id)).park).toMatchObject({ kind: 'awaiting_approval', approvals: [{ command: './make.sh' }] });
    });

    it('takes a no: never runs it, does not ask again, and tells the builder what was not run', async () => {
      const { h, job, parked, real, events, home, builderRuns } = await ranFor();
      await (await openPolicy(home).approvals(job.project)).resolve(parked.park?.approvals?.[0]?.id as string, 'no');
      await h.resumeApproved();
      const after = await h.run(job.id);
      expect(after.park?.kind).toBe('verification_failed');
      expect(real).not.toContain('./make.sh');
      expect(events.filter((e) => e.type === 'approval')).toHaveLength(1);
      expect(builderRuns()[1]?.continuation).toContain('Not run before it, because policy or the user did not allow it: ./make.sh');
    });
  });

  it('runs Maven without the user\'s own settings, so a plan that names a publish as a test has no login', async () => {
    const bin = await mkdtemp(join(tmpdir(), 'mind-mvn-'));
    await writeFile(join(bin, 'mvn'), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    try {
      const { h, start, evidence } = await setup();
      const job = await start({ testCommands: ['mvn verify deploy'] });
      expect((await h.run(job.id)).phase).toBe('done');
      expect((await evidence(job.id, 'verify-1.json'))['stdoutTail']).toMatch(/^-s \S+\/maven\/settings\.xml .* verify deploy$/m);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('sends the builder back with the failing command and its output in the same session, then goes on once it passes', async () => {
    const { h, start, builderRuns, evidence } = await setup();
    const job = await start((id) => ({ testCommands: [needsSecondAttempt(id)] }));
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.verifyRounds).toBe(1);
    expect(done.unverified).toBeUndefined();
    const [first, second] = builderRuns();
    expect(first?.session.resume).toBe(false);
    expect(second).toMatchObject({ attempt: 2, session: { id: first?.session.id, resume: true } });
    expect(second?.continuation).toContain(`stub-${job.id}-2.txt`);
    expect(second?.continuation).toContain('exited with code 1');
    expect(second?.continuation).toContain('ENOENT');
    expect(await evidence(job.id, 'verify.json')).toMatchObject({ passed: true, ran: 1 });
  });

  it('keeps why the test failed and what the builder committed, and tells the next job there', async () => {
    const { h, home, start } = await setup();
    const first = await start((id) => ({ testCommands: [needsSecondAttempt(id)] }));
    expect((await h.run(first.id)).phase).toBe('done');
    const [problem] = jobProblems(await h.jobs.read(first.id));
    expect(problem).toMatchObject({ kind: 'tests', solved: true, times: 1, cause: expect.stringContaining('no such file'), fix: expect.stringMatching(/^commits: \S/) });
    const second = await start();
    await h.run(second.id);
    const prompt = await jobFile(home, second.id, 'agents/planner.prompt.md');
    expect(prompt).toContain(`Why: ${problem?.cause}`);
    expect(prompt).toContain(`What fixed it: ${problem?.fix}`);
  });

  it('parks after the configured rounds, naming the command, and goes on unverified when the user says accept', async () => {
    const { h, start, builderRuns, events, evidence } = await setup();
    const job = await start({ testCommands: [alwaysFails] });
    const parked = await h.run(job.id);
    expect(builderRuns()).toHaveLength(3);
    expect(builderRuns()[2]?.continuation).toContain('boom-xyz');
    expect(parked.park).toMatchObject({ kind: 'verification_failed', from: 'review' });
    expect(parked.park?.reason).toBe('"node -e "console.error(\'boom-xyz\'); process.exit(3)"" exited with code 3, after 2 rounds with the builder');
    expect(await evidence(job.id, 'verify-1.json')).toMatchObject({ exitCode: 3 });
    const notice = events.at(-1);
    expect(notice).toMatchObject({ type: 'parked', kind: 'verification_failed' });
    expect(formatForUser(notice as UserEvent)).toContain('reply "accept"');

    await h.answer(job.id, 'Accept.');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.unverified).toMatch(/^the user accepted the job although "node -e/);
    expect(builderRuns()).toHaveLength(3);
    const ended = events.at(-1);
    expect(ended).toMatchObject({ type: 'done', unverified: done.unverified });
    expect(formatForUser(ended as UserEvent)).toContain('Not verified: the user accepted the job although');
  });

  it('sends the builder back for any other reply, with a fresh set of rounds', async () => {
    const { h, start, builderRuns } = await setup({ config: { verify: { maxRounds: 0 } } });
    const job = await start({ testCommands: [alwaysFails] });
    expect((await h.run(job.id)).park?.kind).toBe('verification_failed');
    await h.answer(job.id, 'use the other fixture');
    const again = await h.run(job.id);
    expect(builderRuns()).toHaveLength(2);
    expect(builderRuns()[1]?.continuation).toContain('use the other fixture');
    expect(builderRuns()[1]?.continuation).toContain('exited with code 3');
    expect(again.park).toMatchObject({ kind: 'verification_failed' });
    expect(again.verifyRounds).toBe(0);
  });

  it('goes on unverified, and says why, when the plan has no test commands', async () => {
    const { h, start, events, runs, evidence } = await setup();
    const job = await start({ testCommands: ['none'] });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.unverified).toBe('the plan lists no test commands, so the harness had nothing to run');
    expect(await evidence(job.id, 'verify.json')).toMatchObject({ passed: false, ran: 0 });
    expect(events.at(-1)).toMatchObject({ type: 'done', unverified: done.unverified });
    expect(await readFile(runs.find((r) => r.role === 'reviewer')?.promptFile ?? '', 'utf8')).toContain('This job is marked unverified: the plan lists no test commands');
  });

  it('goes on unverified when policy refuses every command', async () => {
    const { h, start } = await setup();
    const job = await start({ testCommands: ['rm -rf /'] });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.unverified).toMatch(/^policy would not let the harness run any of the plan's 1 test command \("rm -rf \/"/);
  });

  it('does nothing when verify is off', async () => {
    const { h, start, home } = await setup({ config: { verify: { enabled: false } } });
    const job = await start({ testCommands: [alwaysFails] });
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.unverified).toBeUndefined();
    expect(await readdir(join(home, 'state', 'jobs', job.id))).not.toContain('evidence');
  });

  it('does not run the commands again for a commit it already verified', async () => {
    const real: string[] = [];
    const { h, start } = await setup({ verifyRunner: (req) => (real.push(req.command), runShell(req)), remote: true });
    const job = await start();
    expect((await h.run(job.id)).park?.kind).toBe('push_approval');
    expect(real).toEqual(['git status --short']);
    await h.answer(job.id, 'done');
    expect(real).toEqual(['git status --short']);
  });
});

describe('secret scan: a hit in the work parks the job', () => {
  it('stops before the reviewer starts, with masked findings, in the notice, the audit trail and nowhere else', async () => {
    const { h, start, runs, events, audit, home } = await setup();
    const job = await start({ behavior: { builder: { files: SECRET_FILE } } });
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'secret_detected', from: 'review', missing: [MASKED] });
    expect(parked.park?.findings).toHaveLength(1);
    expect(runs.some((r) => r.role === 'reviewer')).toBe(false);
    const notice = events.at(-1) as UserEvent;
    expect(notice).toMatchObject({ type: 'parked', kind: 'secret_detected', missing: [MASKED] });
    const text = formatForUser(notice);
    expect(text).toContain(MASKED);
    expect(text).toContain('Reply "allow"');
    expect(await audit(job.id)).toContainEqual(expect.objectContaining({ actor: 'harness', effect: 'deny', rule: 'secret-scan:aws-access-key', action: `secret scan: ${MASKED}` }));
    // The value is in the user's repository, where they put it. It is in nothing the harness kept.
    expect(await everything(home)).not.toContain(AWS.slice(4));
    expect(text).not.toContain(AWS.slice(4));
  });

  it('scans after the build when the job has a test phase, so the test author never starts on it', async () => {
    const { h, start, runs } = await setup({ tags: ['ui'] });
    const job = await start({ behavior: { builder: { files: SECRET_FILE } } });
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'secret_detected', from: 'test' });
    expect(runs.some((r) => r.role === 'test-author')).toBe(false);
  });

  it('records the fingerprints and goes on when the user says allow, and audits the allow', async () => {
    const { h, start, audit, home } = await setup();
    const job = await start({ behavior: { builder: { files: SECRET_FILE } } });
    const parked = await h.run(job.id);
    const [finding] = parked.park?.findings ?? [];
    await h.answer(job.id, 'allow');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    expect(done.allowedSecrets).toEqual([finding?.fingerprint]);
    expect(await audit(job.id)).toContainEqual(expect.objectContaining({ actor: 'user', effect: 'allow', rule: 'secret-scan:allowed', action: `secret scan allowed: ${MASKED}` }));
    expect(await everything(home)).not.toContain(AWS.slice(4));
  });

  it('sends the builder back to take it out for any other reply, in the same session, and scans again', async () => {
    const { h, start, builderRuns } = await setup();
    const job = await start({ behavior: { builder: { files: SECRET_FILE } } });
    await h.run(job.id);
    await h.answer(job.id, 'read it from the environment instead');
    const done = await h.run(job.id);
    expect(done.phase).toBe('done');
    const [first, second] = builderRuns();
    expect(second).toMatchObject({ attempt: 2, session: { id: first?.session.id, resume: true } });
    expect(second?.continuation).toContain(MASKED);
    expect(second?.continuation).toContain('read it from the environment instead');
    expect(second?.continuation).not.toContain(AWS.slice(4));
    expect(done.allowedSecrets).toBeUndefined();
  });

  it('finds nothing in a clean change', async () => {
    const { h, start, audit } = await setup();
    const job = await start();
    expect((await h.run(job.id)).phase).toBe('done');
    expect((await audit(job.id)).filter((r) => r.rule.startsWith('secret-scan'))).toEqual([]);
  });

  it('merges what an installed gitleaks finds, and passes it the job\'s range', async () => {
    const asked: { cwd: string; base: string; head: string }[] = [];
    const { h, start, repo } = await setup({
      gitleaks: async (req) => (asked.push(req), [{ file: 'src/a.ts', line: 7, rule: 'gitleaks:generic-api-key', preview: '***', fingerprint: 'f'.repeat(16) }]),
    });
    const job = await start();
    const parked = await h.run(job.id);
    expect(parked.park).toMatchObject({ kind: 'secret_detected', missing: ['src/a.ts:7 gitleaks:generic-api-key ***'] });
    expect(asked[0]).toMatchObject({ cwd: repo, head: 'HEAD', base: job.baseRef });
  });

  it('does nothing when the scan is off', async () => {
    const { h, start } = await setup({ config: { secrets: { enabled: false } } });
    const job = await start({ behavior: { builder: { files: SECRET_FILE } } });
    expect((await h.run(job.id)).phase).toBe('done');
  });
});

describe('secret scan: the harness does not push a secret', () => {
  /** A job that passed review and waits to push, then a secret committed on the branch before the user says push. */
  async function readyToPush() {
    const s = await setup({ remote: true });
    const job = await s.start();
    expect((await s.h.run(job.id)).park?.kind).toBe('push_approval');
    await writeFile(join(s.repo, 'late.env'), `AWS_ACCESS_KEY_ID=${AWS}\n`);
    git(s.repo, 'add', '.');
    git(s.repo, 'commit', '-q', '-m', 'oops');
    return { ...s, job };
  }

  it('refuses the push, leaves the remote as it was, and parks with the masked finding', async () => {
    const { h, job, remote, repo, events, audit, home } = await readyToPush();
    const before = git(remote, 'rev-parse', 'main');
    const parked = await h.answer(job.id, 'push');
    expect(parked.park).toMatchObject({ kind: 'secret_detected', atPush: true, missing: ['late.env:1 aws-access-key AKIA***'] });
    expect(git(remote, 'rev-parse', 'main')).toBe(before);
    expect(git(repo, 'rev-parse', 'main')).not.toBe(before);
    expect(parked.checkout?.push).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: 'parked', kind: 'secret_detected' });
    expect(await jobFile(home, job.id, 'notes.md')).toContain('git push of main refused: the secret scan found 1 possible secret');
    expect((await audit(job.id)).some((r) => r.rule === 'secret-scan:aws-access-key' && r.effect === 'deny' && r.action.includes('late.env'))).toBe(true);
    expect(await everything(home)).not.toContain(AWS.slice(4));
  });

  it('pushes once the user says allow, and records that they did', async () => {
    const { h, job, remote, repo, audit } = await readyToPush();
    await h.answer(job.id, 'push');
    const done = await h.answer(job.id, 'allow');
    expect(done.phase).toBe('done');
    expect(done.checkout?.push).toMatchObject({ ok: true, commits: 2 });
    expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
    expect((await audit(job.id)).some((r) => r.rule === 'secret-scan:allowed' && r.action.includes('late.env'))).toBe(true);
  });

  it('sends the builder back for any other reply, and pushes nothing', async () => {
    const { h, job, remote } = await readyToPush();
    const before = git(remote, 'rev-parse', 'main');
    await h.answer(job.id, 'push');
    const back = await h.answer(job.id, 'revert that commit');
    expect(back.phase).toBe('build');
    expect(git(remote, 'rev-parse', 'main')).toBe(before);
  });

  it('pushes a clean change as before', async () => {
    const { h, start, remote, repo } = await setup({ remote: true });
    const job = await start();
    await h.run(job.id);
    expect((await h.answer(job.id, 'push')).phase).toBe('done');
    expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
  });
});
