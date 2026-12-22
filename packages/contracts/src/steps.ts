/** Every install step, in apply order. Uninstall walks it in reverse. */
export const STEP_IDS = [
  'mind-home',
  'mind-runtime',
  'persona-workspace',
  'openclaw-agent',
  'mind-extensions',
  'persona-tools',
  'persona-model',
  'orchestrator-delegation',
  'exec-allowlist',
  'telegram-channel',
  'whatsapp-channel',
  'msteams-plugin',
  'msteams-channel',
  'orchestrator-routines',
  'mcp-servers',
  'memory-plugins',
  'web-search',
  'event-hooks',
  'voice-replies',
  'instant-ack',
  'notify-target',
  'mind-config',
  'openhands',
] as const;

export type StepId = (typeof STEP_IDS)[number];

/**
 * The steps that run once for each orchestrator: its workspace, its OpenClaw agent, its tools, its model, how it
 * delegates, its command allowlist and its channel. The rest run once for the whole MIND home.
 */
export const ORCHESTRATOR_STEP_IDS = [
  'persona-workspace',
  'openclaw-agent',
  'persona-tools',
  'persona-model',
  'orchestrator-delegation',
  'exec-allowlist',
  'telegram-channel',
  'whatsapp-channel',
  'msteams-plugin',
  'msteams-channel',
  'orchestrator-routines',
] as const satisfies readonly StepId[];

export type OrchestratorStepId = (typeof ORCHESTRATOR_STEP_IDS)[number];

/** The `restore` keys an orchestrator step writes. The earlier single-persona config kept them next to the rest. */
export const ORCHESTRATOR_RESTORE_KEYS = ['persona-tools', 'orchestrator-delegation', 'whatsapp-channel', 'msteams-channel', 'orchestrator-routines'] as const;
