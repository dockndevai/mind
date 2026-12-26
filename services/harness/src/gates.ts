import type { AgentRecord, HarnessConfig, Job, ParkApproval, SecretFinding } from '@openclaw-mind/contracts';
import { decide, HARNESS_ACTOR, type openPolicy } from '@openclaw-mind/policy';
import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { upstreamOf } from './checkout.js';
import { paths } from './files.js';
import { git } from './git.js';
import { prepareMaven } from './maven.js';
import { describeFinding, mergeFindings, redactSecrets, runGitleaks, scanDiff, unallowed, type GitleaksPort } from './secrets.js';
import type { NewEvent } from './store.js';
import { evidenceNotes, readEvidence, failureTail, parseTestCommands, readVerifySummary, runVerify, type CommandRunner } from './verify.js';

/**
 * ARCHITECTURE: Jobs and phases (Verified done) and Governance (Secret scan). The two gates the harness runs itself,
 * with no agent in the loop: the secret scan of the work, and the plan's test commands. Both run at the start of the
 * phase that follows the work, so a job that is resumed or retried runs them again from the same place.
 */

export interface GateDeps {
  home: string;
  policy: ReturnType<typeof openPolicy>;
  now: () => Date;
  /** Runs gitleaks over a range of commits. Defaults to the real tool, which does nothing when it is not installed. */
  gitleaks?: GitleaksPort;
  /** Runs a test command. Defaults to `/bin/sh -c`. */
  runner?: CommandRunner;
}

/** The agent whose branch holds the work to be checked before `phase`: the test author's after a test phase, else the builder's. */
const workOf = (job: Job, phase: 'test' | 'review'): AgentRecord | undefined => {
  const builder = job.agents.find((a) => a.role === 'builder');
  return phase === 'review' ? (job.agents.find((a) => a.kind === 'phase' && a.phase === 'test') ?? builder) : builder;
};

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

export function openGates(deps: GateDeps) {
  const { policy } = deps;
  const port = (cfg: HarnessConfig): GitleaksPort | undefined => deps.gitleaks ?? (cfg.secrets.gitleaks ? runGitleaks : undefined);

  /** Every hit goes in the audit trail, masked. */
  async function auditHits(job: Job, findings: readonly SecretFinding[], where: string): Promise<void> {
    for (const f of findings) {
      await policy.audit.append({
        actor: 'harness',
        role: 'harness',
        jobId: job.id,
        project: job.project,
        action: `secret scan: ${describeFinding(f)}`,
        level: 2,
        effect: 'deny',
        rule: `secret-scan:${f.rule}`,
        reason: `A possible secret in ${where}. Fingerprint ${f.fingerprint}. The job is parked until the user allows it or the builder removes it.`,
      });
    }
  }

  /** The user said these are not secrets. */
  async function auditAllowed(job: Job, findings: readonly SecretFinding[]): Promise<void> {
    for (const f of findings) {
      await policy.audit.append({
        actor: 'user',
        role: 'user',
        jobId: job.id,
        project: job.project,
        action: `secret scan allowed: ${describeFinding(f)}`,
        level: 2,
        effect: 'allow',
        rule: 'secret-scan:allowed',
        reason: `The user replied allow, so fingerprint ${f.fingerprint} is not held against job ${job.id}.`,
      });
    }
  }

  /** What the scanners find in the commits `base..head` of `cwd`, minus what the user allowed for this job. */
  async function scanRange(job: Job, cwd: string, base: string, head: string, cfg: HarnessConfig): Promise<SecretFinding[]> {
    const diff = await git(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '-U0', `${base}..${head}`]);
    const external = await port(cfg)?.({ cwd, base, head }).catch(() => []);
    return unallowed(mergeFindings(scanDiff(diff), external ?? []), job.allowedSecrets);
  }

  /** The secret scan of the commits a direct-mode push would send. Audited when it hits. */
  async function scanPush(job: Job, cfg: HarnessConfig): Promise<SecretFinding[]> {
    if (!cfg.secrets.enabled || job.checkout === undefined) return [];
    const up = await upstreamOf(job.repo, job.checkout.branch);
    if (up === undefined) return [];
    const found = await scanRange(job, job.repo, up.name, `refs/heads/${job.checkout.branch}`, cfg);
    await auditHits(job, found, `the commits about to be pushed to ${up.name}`);
    return found;
  }

  /** Files a request for each test command a person may approve. One that was answered before is not asked about again. */
  async function askToRun(job: Job, commands: readonly string[], cwd: string, branch: string): Promise<ParkApproval[]> {
    const asked: ParkApproval[] = [];
    for (const command of commands) {
      if (redactSecrets(command) !== command) continue;
      const e = await policy.escalate({ input: { actor: HARNESS_ACTOR, role: 'builder', cwd, worktree: cwd, branch, command }, jobId: job.id, project: job.project });
      // No grants: a yes to the harness lets no agent run it.
      if (e.approval !== undefined) asked.push({ id: e.approval.id, command, grants: [], status: 'pending' });
    }
    return asked;
  }

  async function verifyStep(job: Job, work: AgentRecord, cfg: HarnessConfig): Promise<NewEvent[]> {
    const evidenceDir = join(paths(deps.home).jobDir(job.id), 'evidence');
    const head = (await git(work.worktree, ['rev-parse', 'HEAD'])).trim();
    const prior = await readVerifySummary(evidenceDir);
    // The same commit was already tested, and it passed or the user went on without it: nothing new to learn.
    if (prior?.head === head && (prior.passed || job.unverified !== undefined)) return [];
    const commands = parseTestCommands((await readFile(join(paths(deps.home).jobDir(job.id), 'plan.md'), 'utf8').catch(() => '')) ?? '');
    const cwd = await realpath(work.worktree);
    const policyFile = await policy.load(job.project);
    // The user's yes to the harness is not a yes to an agent, nor the other way round: this runs outside the sandbox.
    const mine = (await (await policy.approvals(job.project)).list()).filter((a) => a.jobId === job.id && a.actor === HARNESS_ACTOR);
    const judge = (command: string): { allow: boolean; d?: ReturnType<typeof decide>; reason: string } => {
      if (mine.some((a) => a.action === command && a.status === 'approved')) return { allow: true, reason: 'The user approved it.' };
      const d = decide(policyFile, { actor: HARNESS_ACTOR, role: 'builder', cwd, worktree: cwd, branch: work.branch, command });
      return { allow: d.effect === 'allow' && d.level <= 1, d, reason: d.reason };
    };
    const authorize = async (command: string): Promise<{ allow: boolean; reason: string }> => {
      const { allow, d, reason } = judge(command);
      // A command that runs is in the evidence. One that does not is a refusal, and the audit trail keeps those.
      if (!allow && d !== undefined) await policy.audit.append({ actor: 'harness', role: 'builder', jobId: job.id, project: job.project, action: redactSecrets(command), level: d.level, effect: d.effect, rule: d.rule, reason: `verify skipped it: ${d.reason}` });
      return { allow, reason };
    };
    // Asked before anything runs: without a skipped command the rest can fail for no fault of the builder's, or pass on a
    // file an earlier check left behind.
    const approvals = await askToRun(job, commands.filter((c) => !judge(c).allow), cwd, work.branch);
    if (approvals.length > 0) return [{ type: 'verify_blocked', approvals }];
    const run = await runVerify({
      commands,
      cwd,
      timeoutMs: cfg.verify.timeoutMinutes * 60_000,
      authorize,
      evidenceDir,
      head,
      // This runs outside the sandbox, so Maven must not find the user's publishing login here either.
      env: { ...process.env, ...(await prepareMaven(await realpath(paths(deps.home).jobDir(job.id)), homedir(), process.env['PATH'] ?? '')) },
      now: deps.now,
      ...(deps.runner === undefined ? {} : { runner: deps.runner }),
    });
    if (run.failure !== undefined) {
      const f = run.failure;
      const skippedFirst = commands.slice(0, run.evidence.indexOf(f)).filter((_, i) => run.evidence[i]?.skipped !== undefined);
      const unrun = skippedFirst.length === 0 ? '' : `\nNot run before it, because policy or the user did not allow it: ${skippedFirst.map((c) => redactSecrets(c)).join('; ')}`;
      return [{ type: 'verify_failed', command: f.command, exitCode: f.exitCode, tail: `${failureTail(f)}${unrun}`, maxRounds: cfg.verify.maxRounds }];
    }
    if (commands.length === 0) return [{ type: 'verify_done', unverified: 'the plan lists no test commands, so the harness had nothing to run' }];
    if (run.summary.ran === 0) {
      const why = oneLine(run.evidence.map((e) => `"${e.command}": ${e.reason ?? 'refused'}`).join('; '));
      return [{ type: 'verify_done', unverified: `policy would not let the harness run any of the plan's ${commands.length} test command${commands.length === 1 ? '' : 's'} (${why})` }];
    }
    return [{ type: 'verify_done' }];
  }

  return {
    scanPush,
    auditAllowed,
    /**
     * What to commit before `phase` starts, in order: the secret scan of the work first, then, before review, the
     * plan's test commands. A blocking event moves the job off the phase; `verify_done` does not.
     */
    async before(job: Job, phase: string, cfg: HarnessConfig): Promise<NewEvent[]> {
      if (phase !== 'test' && phase !== 'review') return [];
      const work = workOf(job, phase);
      if (work === undefined) return [];
      if (cfg.secrets.enabled) {
        const found = await scanRange(job, work.worktree, job.baseRef, 'HEAD', cfg);
        if (found.length > 0) {
          await auditHits(job, found, `the work on ${work.branch}`);
          return [{ type: 'secrets_found', findings: found }];
        }
      }
      return phase === 'review' && cfg.verify.enabled ? verifyStep(job, work, cfg) : [];
    },
    /** What the reviewer is told about the evidence. */
    async reviewerNotes(job: Job): Promise<string[]> {
      const dir = join(paths(deps.home).jobDir(job.id), 'evidence');
      const summary = await readVerifySummary(dir);
      return summary === undefined && job.unverified === undefined ? [] : evidenceNotes(summary, dir, job.unverified, (await readEvidence(dir)).filter((e) => e.exitCode === 0).map((e) => e.command));
    },
  };
}
export type Gates = ReturnType<typeof openGates>;
