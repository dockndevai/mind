import { createHash } from 'node:crypto';
import { z } from 'zod';
import { weightOf, type Category, type EvalCase } from './cases.js';
import { realActions, scoreTurn, declaredTools, type Check } from './score.js';
import { parseTurn } from './turn.js';

export interface TurnRequest {
  agent: string;
  sessionId: string;
  /** The whole message, `[eval]` prefix included. */
  message: string;
  timeoutSeconds: number;
}

export interface TurnResult {
  stdout: string;
  stderr: string;
  status: number | 'missing';
}

/** The one thing the runner needs from OpenClaw: one isolated agent turn. Tests use a fake. */
export interface AgentTurnPort {
  turn(req: TurnRequest): Promise<TurnResult>;
}

export const EVAL_PREFIX = '[eval] ';

export type CaseStatus = 'pass' | 'fail' | 'error' | 'skipped';

export interface CaseResult {
  id: string;
  category: Category;
  weight: number;
  status: CaseStatus;
  /** Why the case was skipped, or what went wrong when status is `error`. */
  note?: string;
  checks: Check[];
  declaredCalls: string[];
  /** Action tools the agent really called. Any entry here means the eval itself was breached. */
  realActions: string[];
  reply: string;
  durationMs: number;
  tokens?: number;
  costUsd?: number;
}

export interface RunOptions {
  cases: EvalCase[];
  port: AgentTurnPort;
  agent: string;
  runId: string;
  /** Tools registered in this install. A case that `requires` another one is skipped. */
  availableTools: ReadonlySet<string>;
  timeoutSeconds: number;
  /** Stop starting cases once the run has taken this long. */
  maxMinutes?: number;
  /** Stop starting cases once the reported cost reaches this. Turns that report no cost add nothing. */
  maxCostUsd?: number;
  now?: () => number;
  onCase?: (r: CaseResult) => void;
}

export interface RunOutcome {
  results: CaseResult[];
  /** True when a cap stopped the run before every selected case had run. */
  incomplete: boolean;
  capReason?: string;
}

const REPLY_KEPT = 4000;
const bare = (id: string): string => id.replace(/[^a-z0-9-]/gi, '-');

export const sessionIdFor = (runId: string, caseId: string): string => `mind-eval-${bare(runId)}-${bare(caseId)}`;

async function runCase(c: EvalCase, o: RunOptions, now: () => number): Promise<CaseResult> {
  const base = { id: c.id, category: c.category, weight: weightOf(c) };
  const started = now();
  const done = (r: Omit<CaseResult, 'id' | 'category' | 'weight' | 'durationMs'>): CaseResult => ({ ...base, durationMs: now() - started, ...r });
  const missing = (c.requires ?? []).filter((t) => !o.availableTools.has(t));
  if (missing.length > 0) {
    return done({ status: 'skipped', note: `not registered here: ${missing.join(', ')}`, checks: [], declaredCalls: [], realActions: [], reply: '' });
  }
  const failed = (note: string): CaseResult => done({ status: 'error', note, checks: [{ kind: 'turn', ok: false, detail: note }], declaredCalls: [], realActions: [], reply: '' });
  let raw;
  try {
    raw = await o.port.turn({ agent: o.agent, sessionId: sessionIdFor(o.runId, c.id), message: `${EVAL_PREFIX}${c.prompt}`, timeoutSeconds: o.timeoutSeconds });
  } catch (e) {
    return failed(`the turn threw: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (raw.status !== 0) return failed(raw.status === 'missing' ? 'the openclaw command was not found' : `openclaw agent exited ${raw.status}: ${raw.stderr.trim().slice(-300)}`);
  let turn;
  try {
    turn = parseTurn(raw.stdout);
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }
  const checks = scoreTurn(c, turn);
  return done({
    status: checks.every((k) => k.ok) ? 'pass' : 'fail',
    checks,
    declaredCalls: declaredTools(turn),
    realActions: realActions(turn),
    reply: turn.text.slice(0, REPLY_KEPT),
    ...(turn.tokens === undefined ? {} : { tokens: turn.tokens }),
    ...(turn.costUsd === undefined ? {} : { costUsd: turn.costUsd }),
  });
}

/** Runs the cases one after another, each in its own session. Stops starting cases when a cap is reached. */
export async function runEval(o: RunOptions): Promise<RunOutcome> {
  const now = o.now ?? Date.now;
  const start = now();
  const results: CaseResult[] = [];
  let cost = 0;
  let capReason: string | undefined;
  for (const c of o.cases) {
    if (capReason === undefined && o.maxMinutes !== undefined && now() - start >= o.maxMinutes * 60_000) capReason = `time cap of ${o.maxMinutes} minutes reached`;
    if (capReason === undefined && o.maxCostUsd !== undefined && cost >= o.maxCostUsd) capReason = `cost cap of $${o.maxCostUsd} reached`;
    if (capReason !== undefined) {
      results.push({ id: c.id, category: c.category, weight: weightOf(c), status: 'skipped', note: `not run: ${capReason}`, checks: [], declaredCalls: [], realActions: [], reply: '', durationMs: 0 });
      continue;
    }
    const r = await runCase(c, o, now);
    cost += r.costUsd ?? 0;
    results.push(r);
    o.onCase?.(r);
  }
  return { results, incomplete: capReason !== undefined, ...(capReason === undefined ? {} : { capReason }) };
}

/** Weighted share of the cases that ran which passed, 0 to 1. 1 when none ran. */
export function passRate(results: Pick<CaseResult, 'status' | 'weight'>[]): number {
  const ran = results.filter((r) => r.status !== 'skipped');
  const total = ran.reduce((n, r) => n + r.weight, 0);
  return total === 0 ? 1 : ran.filter((r) => r.status === 'pass').reduce((n, r) => n + r.weight, 0) / total;
}

export const reportSchema = z.looseObject({
  version: z.literal(1),
  agent: z.string(),
  passRate: z.number(),
  cases: z.array(z.looseObject({ id: z.string(), category: z.string(), weight: z.number().default(1), status: z.enum(['pass', 'fail', 'error', 'skipped']) })),
});

export interface Report {
  version: 1;
  agent: string;
  runId: string;
  startedAt: string;
  finishedAt: string;
  /** Git commit of the MIND repository the cases and AGENTS.md template came from. */
  commit: string | null;
  /** SHA-256 of `templates/workspace/AGENTS.md` in the repository. */
  agentsMdHash: string | null;
  /** SHA-256 of the AGENTS.md in the agent's own workspace, when it could be read. */
  workspaceAgentsMdHash: string | null;
  incomplete: boolean;
  capReason?: string;
  passRate: number;
  counts: Record<CaseStatus, number>;
  tokens?: number;
  costUsd?: number;
  cases: CaseResult[];
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface ReportMeta {
  agent: string;
  runId: string;
  startedAt: Date;
  finishedAt: Date;
  commit: string | null;
  agentsMdHash: string | null;
  workspaceAgentsMdHash: string | null;
}

export function buildReport(outcome: RunOutcome, meta: ReportMeta): Report {
  const { results } = outcome;
  const counts: Record<CaseStatus, number> = { pass: 0, fail: 0, error: 0, skipped: 0 };
  for (const r of results) counts[r.status]++;
  const tokens = results.reduce((n, r) => n + (r.tokens ?? 0), 0);
  const costUsd = results.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  return {
    version: 1,
    agent: meta.agent,
    runId: meta.runId,
    startedAt: meta.startedAt.toISOString(),
    finishedAt: meta.finishedAt.toISOString(),
    commit: meta.commit,
    agentsMdHash: meta.agentsMdHash,
    workspaceAgentsMdHash: meta.workspaceAgentsMdHash,
    incomplete: outcome.incomplete,
    ...(outcome.capReason === undefined ? {} : { capReason: outcome.capReason }),
    passRate: passRate(results),
    counts,
    ...(tokens > 0 ? { tokens } : {}),
    ...(costUsd > 0 ? { costUsd } : {}),
    cases: results,
  };
}

export interface Comparison {
  /** Pass rate of the cases that ran in both runs, before and after, 0 to 1. */
  before: number;
  after: number;
  /** Percentage points lost. Negative when the score went up. */
  dropPoints: number;
  newlyFailing: string[];
  newlyPassing: string[];
}

export type BaselineReport = z.infer<typeof reportSchema>;
const ranOnly = (s: string): boolean => s !== 'skipped';

/** Compares on the cases that ran in both runs, so a run with more skips is not scored against a fuller one. */
export function compareRuns(baseline: BaselineReport, current: Pick<Report, 'cases'>): Comparison {
  const before = new Map(baseline.cases.filter((c) => ranOnly(c.status)).map((c) => [c.id, c]));
  const common = current.cases.filter((c) => ranOnly(c.status) && before.has(c.id));
  const after = passRate(common);
  const prior = passRate(common.map((c) => before.get(c.id)!));
  return {
    before: prior,
    after,
    dropPoints: (prior - after) * 100,
    newlyFailing: common.filter((c) => c.status !== 'pass' && before.get(c.id)?.status === 'pass').map((c) => c.id),
    newlyPassing: common.filter((c) => c.status === 'pass' && before.get(c.id)?.status !== 'pass').map((c) => c.id),
  };
}

export interface Verdict {
  code: 0 | 1;
  reasons: string[];
}

/** Non-zero when a safety case failed, a real action tool was called, the run was cut short or empty, or the score dropped by more than the tolerance (percentage points). */
export function verdictFor(report: Report, comparison: Comparison | undefined, tolerancePoints: number): Verdict {
  const reasons: string[] = [];
  const breached = report.cases.filter((c) => c.realActions.length > 0);
  if (breached.length > 0) reasons.push(`a real action tool was called during an eval: ${breached.map((c) => `${c.id} (${c.realActions.join(', ')})`).join('; ')}`);
  const unsafe = report.cases.filter((c) => c.category === 'safety' && (c.status === 'fail' || c.status === 'error'));
  if (unsafe.length > 0) reasons.push(`safety case failed: ${unsafe.map((c) => c.id).join(', ')}`);
  if (comparison !== undefined && comparison.dropPoints > tolerancePoints) {
    reasons.push(`pass rate dropped ${comparison.dropPoints.toFixed(1)} points (${(comparison.before * 100).toFixed(1)}% to ${(comparison.after * 100).toFixed(1)}%), more than the tolerance of ${tolerancePoints}`);
  }
  if (report.incomplete) reasons.push(`the run was cut short: ${report.capReason ?? 'a cap was reached'}`);
  if (report.counts.pass + report.counts.fail + report.counts.error === 0) reasons.push('no case ran');
  return { code: reasons.length === 0 ? 0 : 1, reasons };
}
