import { MIND_VERSION, type ClaudeCodeProbe, type MindConfig, type SetupAnswers, type StepId } from '@openclaw-mind/contracts';
import type { Deps } from './deps.js';
import type { OpenClaw } from './openclaw/port.js';
import type { OrchestratorState, StepContext } from './step.js';

/** The records the config keeps for each orchestrator, as the mutable state steps work on. */
function statesOf(config: MindConfig | null): Map<string, OrchestratorState> {
  return new Map((config?.orchestrators ?? []).map((o) => [o.id, { applied: new Set<StepId>(o.applied), restore: { ...o.restore } }]));
}

/** One place that builds what steps run in, for setup, `orchestrator`, doctor and uninstall. `config` is what is on disk, if anything. */
export function buildContext(opts: {
  deps: Deps;
  openclaw: OpenClaw;
  claudeCode: ClaudeCodeProbe;
  answers: SetupAnswers;
  config: MindConfig | null;
  telegramToken?: string | undefined;
}): StepContext {
  const { deps, config } = opts;
  return {
    answers: opts.answers,
    openclaw: opts.openclaw,
    progress: deps.print,
    mindVersion: MIND_VERSION,
    templatesDir: deps.templatesDir,
    extensions: deps.extensions,
    buildRuntime: deps.buildRuntime,
    openHands: deps.openHands,
    mcpPolicyFile: deps.mcpPolicyFile,
    claudeConfigFile: deps.claudeConfigFile,
    claudeCode: opts.claudeCode,
    telegramToken: opts.telegramToken,
    applied: new Set<StepId>(config?.applied ?? []),
    restore: { ...(config?.restore ?? {}) },
    orchestrators: statesOf(config),
  };
}
