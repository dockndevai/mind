import type { ClaudeCodeProbe } from '@openclaw-mind/contracts';
import type { MindExtension } from './extensions.js';
import type { OpenClaw } from './openclaw/port.js';

/** Everything the commands need from the outside world, so tests can substitute it. */
export interface Deps {
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  templatesDir: string;
  extensions: readonly MindExtension[];
  allowlistFile: string;
  mcpPolicyFile: string;
  /** The MIND checkout and the user's home, for the protected-folder warning. */
  repoRoot: string;
  homeDir: string;
  claudeConfigFile: string;
  makeOpenClaw(profile: string | undefined): OpenClaw;
  claudeCode(): Promise<ClaudeCodeProbe>;
  print(line: string): void;
  prompts: Prompts;
}

export interface Prompts {
  /** Raw answers, validated afterwards by `parseSetupAnswers`. Returns null when the user cancels. */
  askAnswers(defaults: { mindHome: string }): Promise<unknown | null>;
  /** Hidden input. Returns null when the user cancels. */
  askToken(): Promise<string | null>;
  confirm(question: string): Promise<boolean>;
}
