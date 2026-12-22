import type { ClaudeCodeProbe } from '@openclaw-mind/contracts';
import type { MindExtension } from './extensions.js';
import type { OpenHandsInstaller } from './openhands.js';
import type { OpenClaw } from './openclaw/port.js';
import type { BuildRuntime } from './runtime.js';
import type { SandboxProbe } from './sandbox.js';

/** Everything the commands need from the outside world, so tests can substitute it. */
export interface Deps {
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  templatesDir: string;
  extensions: readonly MindExtension[];
  mcpPolicyFile: string;
  /** Bundles the CLI into the files setup installs as the runtime in MIND home. Tests give a small one. */
  buildRuntime: BuildRuntime;
  /** Installs OpenHands into MIND home. */
  openHands: OpenHandsInstaller;
  /** The user's home, for the protected-folder warning. */
  homeDir: string;
  claudeConfigFile: string;
  makeOpenClaw(profile: string | undefined): OpenClaw;
  claudeCode(): Promise<ClaudeCodeProbe>;
  /** The operating system. Defaults to this process's. Tests set it to exercise the other one. */
  platform?: NodeJS.Platform;
  /** Whether Claude Code's sandbox can start here. Only asked on Linux. */
  sandbox?(): Promise<SandboxProbe>;
  print(line: string): void;
  prompts: Prompts;
}

export interface Prompts {
  /** Raw answers, validated afterwards by `parseSetupAnswers`. Returns null when the user cancels. */
  askAnswers(defaults: { mindHome: string }): Promise<unknown | null>;
  /** One orchestrator for `mind orchestrator add`, validated afterwards by `parseOrchestratorAnswers`. Returns null when the user cancels. */
  askOrchestrator(): Promise<unknown | null>;
  /** Hidden input. Returns null when the user cancels. */
  askToken(): Promise<string | null>;
  confirm(question: string): Promise<boolean>;
}
