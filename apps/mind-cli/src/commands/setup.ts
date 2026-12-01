import { readFile } from 'node:fs/promises';
import { MIND_VERSION, parseSetupAnswers, type SetupAnswers, type StepId } from '@openclaw-mind/contracts';
import { persistApplied, probeMindHome, readConfig } from '../config-io.js';
import type { Deps } from '../deps.js';
import { expandHome, defaultMindHome } from '../paths.js';
import { buildPlan, machineBlockers } from '../plan.js';
import { minimumOpenClaw, probeMachine } from '../probe.js';
import { describeBlockers, describeProbe, describeReports } from '../report.js';
import { runSteps, type StepContext } from '../step.js';
import { TELEGRAM_TOKEN_ENV } from '../steps/telegram-channel.js';

export interface SetupOptions {
  config: string | undefined;
  profile: string | undefined;
  yes: boolean;
}

const EXIT_OK = 0;
const EXIT_INCOMPLETE = 1;
const EXIT_BAD_INPUT = 2;

async function loadConfigFile(path: string, deps: Deps): Promise<SetupAnswers | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    deps.print(`Cannot read ${path}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  const parsed = parseSetupAnswers(raw);
  if (!parsed.ok) {
    deps.print(`Invalid answers in ${path}:`);
    for (const e of parsed.errors) deps.print(`  ${e}`);
    return null;
  }
  return parsed.value;
}

export async function runSetup(opts: SetupOptions, deps: Deps): Promise<number> {
  const fromFile = opts.config === undefined ? null : await loadConfigFile(opts.config, deps);
  if (opts.config !== undefined && fromFile === null) return EXIT_BAD_INPUT;

  const profile = opts.profile ?? fromFile?.profile;
  const openclaw = deps.makeOpenClaw(profile);

  const machine = await probeMachine({
    openclaw,
    nodeVersion: deps.nodeVersion,
    minimum: minimumOpenClaw(deps.env),
    claudeCode: deps.claudeCode,
  });
  deps.print('Found on this machine:');
  for (const line of describeProbe(machine)) deps.print(`  ${line}`);
  const early = machineBlockers(machine);
  if (early.length > 0) {
    for (const line of describeBlockers(early)) deps.print(line);
    return EXIT_INCOMPLETE;
  }

  let answers = fromFile;
  if (answers === null) {
    const raw = await deps.prompts.askAnswers({ mindHome: defaultMindHome() });
    if (raw === null) return EXIT_INCOMPLETE;
    const parsed = parseSetupAnswers(withExpandedHome(raw));
    if (!parsed.ok) {
      for (const e of parsed.errors) deps.print(`  ${e}`);
      return EXIT_BAD_INPUT;
    }
    answers = parsed.value;
  }
  if (profile !== undefined && answers.profile !== profile) answers = { ...answers, profile };

  const plan = buildPlan(machine, await probeMindHome(answers.mindHome), answers);
  if (plan.kind === 'blocked') {
    for (const line of describeBlockers(plan.blockers)) deps.print(line);
    return EXIT_INCOMPLETE;
  }

  deps.print(`\nPlan for ${answers.persona.name} (${answers.persona.id}) in ${answers.mindHome}:`);
  for (const s of plan.steps) deps.print(`  - ${s.title}`);
  if (fromFile === null && !opts.yes && !(await deps.prompts.confirm('Apply this plan?'))) return EXIT_INCOMPLETE;

  let token = deps.env[TELEGRAM_TOKEN_ENV] || undefined;
  if (answers.channel === 'telegram' && token === undefined && fromFile === null) {
    token = (await deps.prompts.askToken()) ?? undefined;
  }

  const existing = await readConfig(answers.mindHome);
  const ctx: StepContext = {
    answers,
    openclaw,
    mindVersion: MIND_VERSION,
    templatesDir: deps.templatesDir,
    extensions: deps.extensions,
    allowlistFile: deps.allowlistFile,
    mcpPolicyFile: deps.mcpPolicyFile,
    claudeConfigFile: deps.claudeConfigFile,
    claudeCode: machine.claudeCode,
    telegramToken: token,
    applied: new Set<StepId>(existing.kind === 'ok' ? existing.config.applied : []),
    restore: existing.kind === 'ok' ? { ...existing.config.restore } : {},
  };

  deps.print('');
  const reports = await runSteps(plan.steps, ctx);
  await persistApplied(ctx);
  for (const line of describeReports(reports)) deps.print(line);

  const bad = reports.filter((r) => r.result === 'failed' || r.result === 'blocked').length;
  deps.print(bad === 0 ? '\nSetup complete. Run `mind doctor` any time to check it.' : `\nSetup is incomplete: ${bad} step(s) need attention. Run \`mind setup\` again after fixing them.`);
  return bad === 0 ? EXIT_OK : EXIT_INCOMPLETE;
}

function withExpandedHome(raw: unknown): unknown {
  if (typeof raw === 'object' && raw !== null && 'mindHome' in raw && typeof raw.mindHome === 'string') {
    return { ...raw, mindHome: expandHome(raw.mindHome) };
  }
  return raw;
}
