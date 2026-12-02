/** Every install step, in apply order. Uninstall walks it in reverse. */
export const STEP_IDS = [
  'mind-home',
  'persona-workspace',
  'openclaw-agent',
  'mind-extensions',
  'persona-tools',
  'persona-model',
  'exec-allowlist',
  'telegram-channel',
  'whatsapp-channel',
  'mcp-servers',
  'mind-config',
] as const;

export type StepId = (typeof STEP_IDS)[number];
