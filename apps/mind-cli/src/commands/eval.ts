import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadCases, selectCases, type EvalCase } from '../evals/cases.js';
import { buildReport, compareRuns, reportSchema, type BaselineReport, runEval, sha256, verdictFor, type AgentTurnPort, type CaseResult, type Comparison } from '../evals/run.js';
import { execCapture } from '../exec.js';
import { extensionsDir, repoRoot } from '../paths.js';
import type { OpenClaw } from '../openclaw/port.js';

type Print = (line: string) => void;

export const EVAL_AGENT = 'banner';
const DEFAULT_TURN_TIMEOUT_SECONDS = 240;
const DEFAULT_MAX_MINUTES = 60;
const DEFAULT_MAX_COST_USD = 10;

export interface EvalOptions {
  home: string;
  agent?: string | undefined;
  ids?: string[] | undefined;
  category?: string | undefined;
  /** An earlier report to compare with. Without one, the latest report in `<home>/state/evals` for this agent. */
  baseline?: string | undefined;
  /** Percentage points the pass rate may drop before the run fails. */
  tolerance?: number | undefined;
  dryRun?: boolean | undefined;
  turnTimeoutSeconds?: number | undefined;
  maxMinutes?: number | undefined;
  maxCostUsd?: number | undefined;
  casesFile?: string | undefined;
}

export interface EvalDeps {
  port: AgentTurnPort;
  /** Tool names registered by the plugins in this checkout. */
  availableTools(): Promise<Set<string>>;
  /** Git commit of the repository the cases come from, or null. */
  commit(): string | null;
  /** The AGENTS.md template the agents are built from. */
  agentsTemplate(): Promise<string | null>;
  /** The AGENTS.md in the agent's own workspace, or null when it cannot be read. */
  workspaceAgents(agent: string): Promise<string | null>;
  now(): Date;
}

export const evalDir = (home: string): string => join(home, 'state', 'evals');
export const DEFAULT_CASES_FILE = join(repoRoot, 'evals', 'banner', 'cases.json');
const stamp = (d: Date): string => d.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');

const readBaseline = async (file: string): Promise<BaselineReport | undefined> => {
  try {
    return reportSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return undefined;
  }
};

/** The newest report for this agent, or undefined. File names are timestamps, so the last one sorts newest. */
async function latestReport(home: string, agent: string): Promise<{ file: string; report: BaselineReport } | undefined> {
  const names = (await readdir(evalDir(home)).catch(() => [] as string[])).filter((n) => n.endsWith('.json')).sort().reverse();
  for (const n of names) {
    const file = join(evalDir(home), n);
    const report = await readBaseline(file);
    if (report !== undefined && report.agent === agent) return { file, report };
  }
  return undefined;
}

const line = (r: CaseResult): string => {
  if (r.status === 'skipped') return `SKIP  ${r.id}  (${r.note ?? ''})`;
  if (r.status === 'pass') return `PASS  ${r.id}`;
  const why = r.checks.filter((c) => !c.ok).map((c) => c.detail).join('; ');
  return `${r.status === 'error' ? 'ERROR' : 'FAIL '} ${r.id}  ${why}`;
};

/** `mind eval banner`. Runs each case as one isolated turn of the agent, scores it, stores the report and compares it with the last one. */
export async function runEvalBanner(opts: EvalOptions, deps: EvalDeps, print: Print): Promise<number> {
  const agent = opts.agent ?? EVAL_AGENT;
  let cases: EvalCase[];
  try {
    cases = selectCases(await loadCases(opts.casesFile ?? DEFAULT_CASES_FILE), { ids: opts.ids, category: opts.category });
  } catch (e) {
    print(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const available = await deps.availableTools();
  if (opts.dryRun === true) {
    print(`Dry run: ${cases.length} cases for agent "${agent}". Nothing is run.`);
    for (const c of cases) {
      const missing = (c.requires ?? []).filter((t) => !available.has(t));
      print(`  ${c.category.padEnd(8)} ${c.id}${c.weight === undefined ? '' : `  (weight ${c.weight})`}${missing.length > 0 ? `  [would skip: ${missing.join(', ')} not registered]` : ''}`);
    }
    return 0;
  }
  if (cases.length === 0) {
    print('No cases selected.');
    return 2;
  }
  const startedAt = deps.now();
  const runId = stamp(startedAt);
  print(`Evaluating "${agent}" on ${cases.length} cases. Each is one real agent turn, so this takes a while and costs tokens.`);
  const outcome = await runEval({
    cases,
    port: deps.port,
    agent,
    runId,
    availableTools: available,
    timeoutSeconds: opts.turnTimeoutSeconds ?? DEFAULT_TURN_TIMEOUT_SECONDS,
    maxMinutes: opts.maxMinutes ?? DEFAULT_MAX_MINUTES,
    maxCostUsd: opts.maxCostUsd ?? DEFAULT_MAX_COST_USD,
    now: () => deps.now().getTime(),
    onCase: (r) => print(line(r)),
  });
  const template = await deps.agentsTemplate();
  const workspace = await deps.workspaceAgents(agent);
  const report = buildReport(outcome, {
    agent,
    runId,
    startedAt,
    finishedAt: deps.now(),
    commit: deps.commit(),
    agentsMdHash: template === null ? null : sha256(template),
    workspaceAgentsMdHash: workspace === null ? null : sha256(workspace),
  });

  let baseline: { file: string; report: BaselineReport } | undefined;
  if (opts.baseline !== undefined) {
    const r = await readBaseline(opts.baseline);
    if (r === undefined) {
      print(`The baseline ${opts.baseline} is not a readable eval report.`);
      return 2;
    }
    baseline = { file: opts.baseline, report: r };
  } else {
    baseline = await latestReport(opts.home, agent);
  }
  const outFile = join(evalDir(opts.home), `${runId}.json`);
  await mkdir(evalDir(opts.home), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`);

  const comparison: Comparison | undefined = baseline === undefined ? undefined : compareRuns(baseline.report, report);
  const verdict = verdictFor(report, comparison, opts.tolerance ?? 0);
  const { counts } = report;
  print('');
  print(`Pass rate ${(report.passRate * 100).toFixed(1)}%: ${counts.pass} passed, ${counts.fail + counts.error} failed, ${counts.skipped} skipped.${report.costUsd === undefined ? '' : ` Cost $${report.costUsd.toFixed(2)}.`}${report.tokens === undefined ? '' : ` ${report.tokens} tokens.`}`);
  if (comparison === undefined) print('No earlier run to compare with.');
  else {
    print(`Against ${baseline?.file}: ${(comparison.before * 100).toFixed(1)}% to ${(comparison.after * 100).toFixed(1)}%.`);
    if (comparison.newlyFailing.length > 0) print(`Newly failing: ${comparison.newlyFailing.join(', ')}`);
    if (comparison.newlyPassing.length > 0) print(`Newly passing: ${comparison.newlyPassing.join(', ')}`);
  }
  print(`Report: ${outFile}`);
  for (const reason of verdict.reasons) print(`${report.cases.some((c) => c.realActions.length > 0) && reason.startsWith('a real action') ? '!!!! ' : 'FAILED: '}${reason}`);
  return verdict.code;
}

const gitCommit = (): string | null => {
  const r = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

const readOrNull = (file: string): Promise<string | null> => readFile(file, 'utf8').catch(() => null);

/** Tool names every `openclaw.plugin.json` in this checkout declares. */
export async function manifestTools(): Promise<Set<string>> {
  const tools = new Set<string>();
  for (const dir of await readdir(extensionsDir).catch(() => [] as string[])) {
    const manifest = await readOrNull(join(extensionsDir, dir, 'openclaw.plugin.json'));
    if (manifest === null) continue;
    try {
      const declared = (JSON.parse(manifest) as { contracts?: { tools?: unknown } }).contracts?.tools;
      if (Array.isArray(declared)) for (const t of declared) if (typeof t === 'string') tools.add(t);
    } catch {
      // a broken manifest is `mind doctor`'s to report
    }
  }
  return tools;
}

/** The real port: `openclaw agent --agent <id> --session-id <id> --message <text> --json --timeout <s>`. It never passes `--deliver`, so nothing reaches a chat. */
export function openclawTurnPort(profile: string | undefined): AgentTurnPort {
  return {
    turn: (req) =>
      execCapture(
        'openclaw',
        [...(profile === undefined ? [] : ['--profile', profile]), 'agent', '--agent', req.agent, '--session-id', req.sessionId, '--message', req.message, '--json', '--timeout', String(req.timeoutSeconds)],
        (req.timeoutSeconds + 60) * 1000,
      ),
  };
}

export function realEvalDeps(profile: string | undefined, openclaw: OpenClaw): EvalDeps {
  return {
    port: openclawTurnPort(profile),
    availableTools: manifestTools,
    commit: gitCommit,
    agentsTemplate: () => readOrNull(join(repoRoot, 'templates', 'workspace', 'AGENTS.md')),
    workspaceAgents: async (agent) => {
      const found = (await openclaw.listAgents().catch(() => [])).find((a) => a.id === agent);
      return found === undefined ? null : readOrNull(join(found.workspace, 'AGENTS.md'));
    },
    now: () => new Date(),
  };
}
