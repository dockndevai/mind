import type { SetupAnswers } from '@openclaw-mind/contracts';
import type { Step } from '../step.js';
import { execAllowlist } from './exec-allowlist.js';
import { mcpServers } from './mcp-servers.js';
import { mindConfig } from './mind-config.js';
import { mindExtensions } from './mind-extensions.js';
import { mindHome } from './mind-home.js';
import { openclawAgent } from './openclaw-agent.js';
import { personaModel } from './persona-model.js';
import { personaWorkspace } from './persona-workspace.js';
import { telegramChannel } from './telegram-channel.js';
import { personaTools } from './persona-tools.js';
import { whatsappChannel } from './whatsapp-channel.js';

/** The ordered step list for these answers (ADR-0009). The one place that decides what runs. */
export function stepsFor(answers: SetupAnswers): Step[] {
  return [
    mindHome,
    personaWorkspace,
    openclawAgent,
    mindExtensions,
    personaTools,
    personaModel,
    execAllowlist,
    ...(answers.channel === 'telegram' ? [telegramChannel] : []),
    ...(answers.channel === 'whatsapp' ? [whatsappChannel] : []),
    ...(answers.mcp === 'claude-code' ? [mcpServers] : []),
    mindConfig,
  ];
}
