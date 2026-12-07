import { readFile } from 'node:fs/promises';
import { answersOf, parseSetupAnswers, type MachineProbe, type MindConfig, type Orchestrator, type SetupAnswers } from '@openclaw-mind/contracts';
import { persistApplied, probeMindHome, readConfig } from '../config-io.js';
import { buildContext } from '../context.js';
import type { Deps } from '../deps.js';
import { expandHome, defaultMindHome } from '../paths.js';
import { buildPlan, machineBlockers, type Blocker } from '../plan.js';
import { minimumOpenClaw, probeMachine } from '../probe.js';
import { describeBlockers, describeProbe, describeReports } from '../report.js';
import { runSteps } from '../step.js';
import { TELEGRAM_TOKEN_ENV } from '../steps/telegram-channel.js';

export interface SetupOptions {
  config: string | undefined;
  profile: string | undefined;
  yes: boolean;
}

export const EXIT_OK = 0;
export const EXIT_INCOMPLETE = 1;
export const EXIT_BAD_INPUT = 2;

export async function readJsonFile(path: string, deps: Deps): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    deps.print(`Cannot read ${path}: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

async function loadConfigFile(path: string, deps: Deps): Promise<SetupAnswers | null> {
  const raw = await readJsonFile(path, deps);
  if (raw === undefined) return null;
  const parsed = parseSetupAnswers(withExpandedHome(raw, deps.homeDir));
  if (!parsed.ok) {
    deps.print(`Invalid answers in ${path}:`);
    for (const e of parsed.errors) deps.print(`  ${e}`);
    return null;
  }
  return parsed.value;
}

/** Probe and show what is on this machine. Returns the probe, or null when something stops setup before it asks anything. */
export async function probeAndShow(deps: Deps, profile: string | undefined): Promise<MachineProbe | null> {
  const machine = await probeMachine({
    openclaw: deps.makeOpenClaw(profile),
    nodeVersion: deps.nodeVersion,
    minimum: minimumOpenClaw(deps.env),
    claudeCode: deps.claudeCode,
  });
  deps.print('Found on this machine:');
  for (const line of describeProbe(machine)) deps.print(`  ${line}`);
  const early = machineBlockers(machine);
  if (early.length > 0) {
    for (const line of describeBlockers(early)) deps.print(line);
    return null;
  }
  return machine;
}

/**
 * The answers to install for a home that may already be set up: what is on disk, with these answers laid over it.
 * Home-wide answers are replaced and the orchestrators are matched by id. The ones on disk that these answers do not
 * name stay as they are, so running setup again with an older answers file never drops an orchestrator added since.
 */
export function mergeAnswers(existing: MindConfig | null, incoming: SetupAnswers): SetupAnswers {
  if (existing === null) return incoming;
  const before = answersOf(existing).orchestrators;
  const named = new Map(incoming.orchestrators.map((o) => [o.id, o]));
  return { ...incoming, orchestrators: [...before.map((o) => named.get(o.id) ?? o), ...incoming.orchestrators.filter((o) => !before.some((b) => b.id === o.id))] };
}

/** The orchestrators these answers would add to a home that is already set up. Setup refuses them: `mind orchestrator add` is the way. */
export function newOrchestrators(existing: MindConfig | null, incoming: SetupAnswers): Orchestrator[] {
  return existing === null ? [] : incoming.orchestrators.filter((o) => !existing.orchestrators.some((e) => e.id === o.id));
}

export interface ConvergeOptions {
  /** Ask before applying. A run from an answers file or with `--yes` does not. */
  confirm: boolean;
  /** Ask for the Telegram token when the environment has none. */
  askToken: boolean;
  profile: string | undefined;
  /** Plan blockers beyond the machine's, from the caller. */
  blockers?: Blocker[];
}

/** Makes OpenClaw and MIND home match `answers`: the plan, the confirmation, the steps, the config. The one path setup and `orchestrator add` share. */
export async function converge(answers: SetupAnswers, machine: MachineProbe, deps: Deps, opts: ConvergeOptions): Promise<number> {
  const openclaw = deps.makeOpenClaw(opts.profile);
  const existing = await readConfig(answers.mindHome);
  const plan = buildPlan(machine, await probeMindHome(answers.mindHome), answers);
  if (plan.kind === 'blocked' || (opts.blockers?.length ?? 0) > 0) {
    for (const line of describeBlockers([...(plan.kind === 'blocked' ? plan.blockers : []), ...(opts.blockers ?? [])])) deps.print(line);
    return EXIT_INCOMPLETE;
  }

  const names = answers.orchestrators.map((o) => `${o.name} (${o.id})`).join(', ');
  deps.print(`\nPlan for ${names} in ${answers.mindHome}:`);
  for (const s of plan.steps) deps.print(`  - ${s.title}`);
  if (opts.confirm && !(await deps.prompts.confirm('Apply this plan?'))) return EXIT_INCOMPLETE;

  let token = deps.env[TELEGRAM_TOKEN_ENV] || undefined;
  if (answers.orchestrators.some((o) => o.channel === 'telegram') && token === undefined && opts.askToken) {
    token = (await deps.prompts.askToken()) ?? undefined;
  }

  const ctx = buildContext({ deps, openclaw, claudeCode: machine.claudeCode, answers, config: existing.kind === 'ok' ? existing.config : null, telegramToken: token });
  deps.print('');
  const reports = await runSteps(plan.steps, ctx);
  await persistApplied(ctx);
  for (const line of describeReports(reports)) deps.print(line);

  const bad = reports.filter((r) => r.result === 'failed' || r.result === 'blocked').length;
  deps.print(bad === 0 ? '\nSetup complete. Run `mind doctor` any time to check it.' : `\nSetup is incomplete: ${bad} step(s) need attention. Run \`mind setup\` again after fixing them.`);
  return bad === 0 ? EXIT_OK : EXIT_INCOMPLETE;
}

export async function runSetup(opts: SetupOptions, deps: Deps): Promise<number> {
  const fromFile = opts.config === undefined ? null : await loadConfigFile(opts.config, deps);
  if (opts.config !== undefined && fromFile === null) return EXIT_BAD_INPUT;

  const profile = opts.profile ?? fromFile?.profile;
  const machine = await probeAndShow(deps, profile);
  if (machine === null) return EXIT_INCOMPLETE;

  let answers = fromFile;
  if (answers === null) {
    const raw = await deps.prompts.askAnswers({ mindHome: defaultMindHome() });
    if (raw === null) return EXIT_INCOMPLETE;
    const parsed = parseSetupAnswers(withExpandedHome(raw, deps.homeDir));
    if (!parsed.ok) {
      for (const e of parsed.errors) deps.print(`  ${e}`);
      return EXIT_BAD_INPUT;
    }
    answers = parsed.value;
  }
  if (profile !== undefined && answers.profile !== profile) answers = { ...answers, profile };

  const existing = await readConfig(answers.mindHome);
  const config = existing.kind === 'ok' ? existing.config : null;
  const added = newOrchestrators(config, answers);
  const blockers = added.map((o) => ({
    message: `${answers.mindHome} is already set up with ${config?.orchestrators.map((e) => `"${e.id}"`).join(', ')}, and these answers name "${o.id}".`,
    fix: `Use one of those orchestrators again, or add "${o.id}" with \`mind orchestrator add --answers <file>\`.`,
  }));
  return converge(mergeAnswers(config, answers), machine, deps, { confirm: fromFile === null && !opts.yes, askToken: fromFile === null, profile, blockers });
}

function withExpandedHome(raw: unknown, home: string): unknown {
  if (typeof raw === 'object' && raw !== null && 'mindHome' in raw && typeof raw.mindHome === 'string') {
    return { ...raw, mindHome: expandHome(raw.mindHome, home) };
  }
  return raw;
}
