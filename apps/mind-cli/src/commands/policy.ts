import { LEVEL_NAMES, type Approval, type AuditRecord, type CommandRule, type Effect, type PolicyDecision } from '@openclaw-mind/contracts';
import type { Harness } from '@openclaw-mind/harness';
import { createDispatcher, type Notifier } from '@openclaw-mind/notify';
import { decide, openclawAllowlist, openPolicy, type DecideInput } from '@openclaw-mind/policy';
import { resolve } from 'node:path';
import { approvalEvent } from './watch.js';

type Print = (line: string) => void;

/** Exit codes of `mind policy check`: the decision, so a script can branch on it. */
export const CHECK_EXIT: Record<Effect, number> = { allow: 0, deny: 1, ask: 3 };

export interface PolicyOptions {
  home: string;
  /** `check` or `show`. */
  action: string | undefined;
  /** The command line for `check`. */
  args: string[];
  role: string | undefined;
  project: string | undefined;
  cwd: string | undefined;
  worktree: string | undefined;
  branch: string | undefined;
  actor: string | undefined;
  job: string | undefined;
}

const USAGE = `Usage:
  mind policy check "<command>" [--role builder] [--project p] [--cwd dir] [--worktree dir] [--branch b] [--home dir]
  mind policy authorize "<command>" [--role builder] [--project p] [--job id] [--actor a] [--cwd dir] [--worktree dir] [--branch b] [--home dir]
  mind policy show [--project p] [--home dir]
check prints the decision and the rule behind it. It is a dry run and records nothing. It exits 0 for allow, 3 for ask, 1 for deny.
authorize is what an enforcement point calls: the same decision, recorded in the audit trail, and for an ask a request
waiting for your answer, which you hear about in chat when MIND is set to message you. Same exit codes.
--role defaults to persona. --worktree defaults to --cwd, which defaults to the current directory.`;

const levelText = (l: 0 | 1 | 2 | 3): string => `level ${l} ${LEVEL_NAMES[l]}`;

function printDecision(d: PolicyDecision, print: Print): void {
  print(`${d.effect.toUpperCase()}  ${levelText(d.level)}  rule ${d.rule}`);
  print(`  ${d.reason}`);
  if (d.parts.length > 1) {
    print('  commands:');
    for (const p of d.parts) print(`    ${p.effect.padEnd(5)} ${p.subject}  (${p.rule})`);
  }
}

const ruleLine = (r: CommandRule): string => {
  const m = r.match;
  const when = Object.entries(r.when ?? {}).map(([k, v]) => (v === true ? k : `${k}=${String(v)}`));
  const shape = [m.program, ...(m.args ?? []), ...(m.anyOf === undefined ? [] : [`[${m.anyOf.join('|')}]`])].join(' ');
  const flags = [...(r.writes ? ['writes'] : []), ...(r.locked ? ['locked'] : []), ...(r.roles === undefined ? [] : [`roles=${r.roles.join(',')}`]), ...when];
  return `${r.origin === 'project' ? '*' : ' '} L${r.level} ${r.effect.padEnd(5)} ${shape}${flags.length === 0 ? '' : `  {${flags.join(' ')}}`}  (${r.id})`;
};

export async function runPolicy(opts: PolicyOptions, print: Print, notifier?: Notifier): Promise<number> {
  const svc = openPolicy(opts.home);
  if (opts.action === 'authorize') {
    const command = opts.args.join(' ');
    if (command.trim() === '') {
      print(USAGE);
      return 2;
    }
    const cwd = resolve(opts.cwd ?? process.cwd());
    const role = opts.role ?? 'persona';
    const input: DecideInput = { actor: opts.actor ?? role, role, cwd, worktree: resolve(opts.worktree ?? cwd), branch: opts.branch, command };
    const { decision, approval } = await svc.authorize({ input, jobId: opts.job, project: opts.project });
    printDecision(decision, print);
    if (approval !== undefined) {
      print(`Waiting for you: ${approval.id}. Answer with: mind approve ${approval.id}  |  mind deny ${approval.id}`);
      if (notifier !== undefined) {
        const sent = await createDispatcher({ home: opts.home, notifier }).notify(approvalEvent(approval));
        if (sent.delivery === 'failed') print(`Could not message you: ${sent.error ?? 'unknown error'}. The watcher will try again.`);
      }
    }
    return CHECK_EXIT[decision.effect];
  }
  if (opts.action === 'check') {
    const command = opts.args.join(' ');
    if (command.trim() === '') {
      print(USAGE);
      return 2;
    }
    const policy = await svc.load(opts.project);
    const cwd = resolve(opts.cwd ?? process.cwd());
    const role = opts.role ?? 'persona';
    const input: DecideInput = { actor: opts.actor ?? role, role, cwd, worktree: resolve(opts.worktree ?? cwd), branch: opts.branch, command };
    const d = decide(policy, input);
    printDecision(d, print);
    return CHECK_EXIT[d.effect];
  }
  if (opts.action === 'show') {
    const policy = await svc.load(opts.project);
    print(`Policy for ${opts.project ?? 'no project (defaults)'}`);
    print('Roles (highest level, may write, what ask becomes):');
    for (const [role, c] of Object.entries(policy.roles)) print(`  ${role.padEnd(14)} level ${c.maxLevel}  ${c.write ? 'writes' : 'read-only'}  ask -> ${c.onAsk}`);
    print(`Shared branches: ${policy.sharedBranches.join(', ')}`);
    print(`Approvals expire after ${Math.round(policy.approvalTtlMs / 60000)} min`);
    print(`Command rules (${policy.rules.length}; * marks a project rule):`);
    for (const r of policy.rules) print(ruleLine(r));
    print(`Action rules (${policy.actions.length}):`);
    for (const a of policy.actions) print(`${a.origin === 'project' ? '*' : ' '} L${a.level} ${a.effect.padEnd(5)} ${a.action}${a.roles === undefined ? '' : `  {roles=${a.roles.join(',')}}`}${a.locked ? '  {locked}' : ''}  (${a.id})`);
    const { patterns, broader } = openclawAllowlist(policy);
    print(`OpenClaw exec allowlist for the persona (${patterns.length} patterns):`);
    for (const p of patterns) print(`  ${p}`);
    print('Broader than policy (a program-level pattern cannot say less):');
    for (const b of broader) print(`  ${b.program}: ${b.why}`);
    return 0;
  }
  print(USAGE);
  return opts.action === undefined ? 0 : 2;
}

const minutes = (ms: number): string => (ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)}h` : `${Math.max(0, Math.round(ms / 60_000))}m`);

function printApproval(a: Approval, print: Print, now: Date): void {
  print(`${a.id}  ${a.role}${a.jobId === undefined ? '' : `  job ${a.jobId}`}${a.project === undefined ? '' : `  [${a.project}]`}  expires in ${minutes(new Date(a.expiresAt).getTime() - now.getTime())}`);
  print(`    ${a.context}`);
  print(`    ${a.question}  mind approve ${a.id}  |  mind deny ${a.id}`);
}

export async function runApprovals(opts: { home: string }, print: Print): Promise<number> {
  const pending = await (await openPolicy(opts.home).approvals()).pending();
  if (pending.length === 0) print('No approvals are waiting.');
  for (const a of pending) printApproval(a, print, new Date());
  return 0;
}

/**
 * `approve` and `deny` answer a request on the user's behalf from the terminal. When a job is parked on the request,
 * the job moves on at once and `job.launch` starts the detached process that carries it on.
 */
export async function runAnswer(opts: { home: string; id: string | undefined; answer: 'approve' | 'deny' }, print: Print, job?: { harness: Harness; launch: (jobId: string) => void | Promise<void> }): Promise<number> {
  if (opts.id === undefined || opts.id === '') {
    print(`Usage: mind ${opts.answer} <approval id>   (mind approvals lists them)`);
    return 2;
  }
  const done = await (await openPolicy(opts.home).approvals()).resolve(opts.id, opts.answer);
  if (done.status === 'expired') print(`${done.id} had already expired, so it counts as a no.`);
  else print(`${done.id}: ${done.status}${done.answer === opts.answer ? '' : ` (it was already answered "${done.answer ?? ''}")`}`);
  if (job !== undefined) {
    for (const id of await job.harness.resumeApproved()) {
      if ((await job.harness.runnerOf(id)) === undefined) await job.launch(id);
      print(`Job ${id} is working again${opts.answer === 'deny' ? ', told that you said no' : ''}.`);
    }
  }
  return done.status === 'approved' ? 0 : 1;
}

/** `30m`, `12h`, `1d` or `2w` before now, or a date. */
export function parseSince(text: string, now: Date): Date {
  const m = /^(\d+)([mhdw])$/.exec(text.trim());
  if (m !== null) return new Date(now.getTime() - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as 'm' | 'h' | 'd' | 'w']);
  const t = new Date(text);
  if (Number.isNaN(t.getTime())) throw new Error(`--since must be like 30m, 12h, 1d, 2w or a date, got "${text}"`);
  return t;
}

const auditLine = (r: AuditRecord): string => `${r.ts}  ${r.effect.padEnd(5)} L${r.level}  ${r.role}${r.actor === r.role ? '' : `/${r.actor}`}${r.jobId === undefined ? '' : `  job ${r.jobId}`}${r.project === undefined ? '' : `  [${r.project}]`}  ${r.action}  (${r.rule})`;

export async function runAudit(opts: { home: string; job: string | undefined; since: string | undefined; actor: string | undefined; effect: string | undefined }, print: Print): Promise<number> {
  const effect = opts.effect;
  if (effect !== undefined && effect !== 'allow' && effect !== 'ask' && effect !== 'deny') {
    print(`--effect must be allow, ask or deny, got "${effect}"`);
    return 2;
  }
  const since = opts.since === undefined ? undefined : parseSince(opts.since, new Date());
  const records = await openPolicy(opts.home).audit.query({ actor: opts.actor, jobId: opts.job, since, effect });
  if (records.length === 0) print('No decisions match.');
  for (const r of records) print(auditLine(r));
  return 0;
}
