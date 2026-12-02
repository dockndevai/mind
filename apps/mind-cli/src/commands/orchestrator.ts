import { answersOf, parseOrchestratorAnswers, type MindConfig } from '@openclaw-mind/contracts';
import { readConfig, remainingConfig, writeConfig } from '../config-io.js';
import { buildContext } from '../context.js';
import type { Deps } from '../deps.js';
import { undoSteps } from '../step.js';
import { stepsForOrchestrator } from '../steps/index.js';
import { converge, EXIT_BAD_INPUT, EXIT_INCOMPLETE, EXIT_OK, probeAndShow, readJsonFile } from './setup.js';

export interface OrchestratorOptions {
  home: string;
  action: string | undefined;
  args: string[];
  /** A file holding one orchestrator: name, role, channel, and optionally id, model and account. */
  answers: string | undefined;
  profile: string | undefined;
}

const USAGE = `Usage:
  mind orchestrator add [--answers <file>] [--profile name] [--home dir]
  mind orchestrator list [--home dir]
  mind orchestrator remove <id> [--profile name] [--home dir]
An orchestrator is an agent you talk to for one role (Banner for general work, Bruce for issue triage). Each has its own
workspace, OpenClaw agent, tools, model and channel. add reads a file such as
  { "name": "Bruce", "role": "triage incoming issues", "channel": "telegram" }
and asks questions when there is no file.`;

type Print = (line: string) => void;

async function loadConfig(home: string, print: Print): Promise<MindConfig | null> {
  const read = await readConfig(home);
  if (read.kind === 'ok') return read.config;
  print(read.kind === 'absent' ? `No mind.config.json in ${home}. Run \`mind setup\` first.` : `mind.config.json is invalid: ${read.reason}`);
  return null;
}

async function add(opts: OrchestratorOptions, deps: Deps): Promise<number> {
  const config = await loadConfig(opts.home, deps.print);
  if (config === null) return EXIT_INCOMPLETE;
  const raw = opts.answers === undefined ? await deps.prompts.askOrchestrator() : await readJsonFile(opts.answers, deps);
  if (raw === null || raw === undefined) return opts.answers === undefined ? EXIT_INCOMPLETE : EXIT_BAD_INPUT;
  const parsed = parseOrchestratorAnswers(raw);
  if (!parsed.ok) {
    deps.print('Invalid orchestrator answers:');
    for (const e of parsed.errors) deps.print(`  ${e}`);
    return EXIT_BAD_INPUT;
  }
  const o = parsed.value;
  if (config.orchestrators.some((e) => e.id === o.id)) {
    deps.print(`"${o.id}" is already an orchestrator here. Pick another name, or remove it first with \`mind orchestrator remove ${o.id}\`.`);
    return EXIT_BAD_INPUT;
  }
  const profile = opts.profile ?? config.answers.profile;
  const machine = await probeAndShow(deps, profile);
  if (machine === null) return EXIT_INCOMPLETE;
  const current = answersOf(config);
  return converge({ ...current, orchestrators: [...current.orchestrators, o] }, machine, deps, { confirm: false, askToken: opts.answers === undefined, profile });
}

async function list(opts: OrchestratorOptions, deps: Deps): Promise<number> {
  const config = await loadConfig(opts.home, deps.print);
  if (config === null) return EXIT_INCOMPLETE;
  for (const o of config.orchestrators) {
    const done = o.applied.length;
    deps.print(`${o.id}  ${o.name}  ${o.channel}${o.account === undefined ? '' : `:${o.account}`}  ${o.model}  (${done} steps applied)`);
    deps.print(`    ${o.role}`);
  }
  return EXIT_OK;
}

async function remove(opts: OrchestratorOptions, deps: Deps): Promise<number> {
  const id = opts.args[0];
  if (id === undefined) {
    deps.print(USAGE);
    return EXIT_BAD_INPUT;
  }
  const config = await loadConfig(opts.home, deps.print);
  if (config === null) return EXIT_INCOMPLETE;
  if (!config.orchestrators.some((o) => o.id === id)) {
    deps.print(`There is no orchestrator "${id}". Known: ${config.orchestrators.map((o) => o.id).join(', ')}.`);
    return EXIT_BAD_INPUT;
  }
  if (config.orchestrators.length === 1) {
    deps.print(`"${id}" is the only orchestrator. Use \`mind uninstall\` to remove MIND, or add another orchestrator first.`);
    return EXIT_BAD_INPUT;
  }
  const answers = answersOf(config);
  const ctx = buildContext({ deps, openclaw: deps.makeOpenClaw(opts.profile ?? config.answers.profile), claudeCode: await deps.claudeCode(), answers, config });
  const reports = await undoSteps(stepsForOrchestrator(answers, id), ctx, () => writeConfig(opts.home, remainingConfig(ctx, config)));
  for (const r of reports) deps.print(r.result === 'undone' ? `  removed ${r.title}` : `  FAILED  ${r.title}: ${r.reason}`);
  if (reports.some((r) => r.result === 'failed')) {
    deps.print(`"${id}" is only partly removed. Run the command again after fixing the step above.`);
    return EXIT_INCOMPLETE;
  }
  await writeConfig(opts.home, remainingConfig(ctx, config, id));
  deps.print(`Removed "${id}". Its workspace under ${opts.home}/agents/${id} is kept. Jobs it started now report to ${config.orchestrators.find((o) => o.id !== id)?.id}.`);
  return EXIT_OK;
}

export async function runOrchestrator(opts: OrchestratorOptions, deps: Deps): Promise<number> {
  switch (opts.action) {
    case 'add':
      return add(opts, deps);
    case 'list':
      return list(opts, deps);
    case 'remove':
      return remove(opts, deps);
    default:
      deps.print(USAGE);
      return opts.action === undefined ? EXIT_OK : EXIT_BAD_INPUT;
  }
}
