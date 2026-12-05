import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { SetupAnswers } from '@openclaw-mind/contracts';
import { extensionsDir } from './paths.js';
import { runtimeCliFile } from './runtime.js';

/** One MIND extension that setup installs into OpenClaw (ADR-0003). */
export interface MindExtension {
  /** The plugin id, as in the extension's `openclaw.plugin.json`. */
  name: string;
  /** The extension's package directory. It must be built (`pnpm build`) before setup installs it. */
  path: string;
  /** What setup writes to `plugins.entries.<name>.config`. */
  configFor(answers: SetupAnswers): Record<string, unknown>;
}

/** Every extension setup installs, in install order. Adding an extension means adding a row here. */
export const MIND_EXTENSIONS: readonly MindExtension[] = [
  { name: 'mind-core', path: join(extensionsDir, 'mind-core'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
  { name: 'mind-memory', path: join(extensionsDir, 'mind-memory'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
  { name: 'mind-agents', path: join(extensionsDir, 'mind-agents'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
  { name: 'mind-projects', path: join(extensionsDir, 'mind-projects'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
  { name: 'mind-observability', path: join(extensionsDir, 'mind-observability'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
  { name: 'mind-budget', path: join(extensionsDir, 'mind-budget'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
  // Jobs run in a detached `mind job run`, so this one also needs to know where the CLI is: the copy setup installs in MIND home.
  { name: 'mind-execution', path: join(extensionsDir, 'mind-execution'), configFor: (answers) => ({ mindHome: answers.mindHome, mindCli: runtimeCliFile(answers.mindHome) }) },
  // Reflections run in a detached `mind reflect`, so this one also needs the CLI.
  { name: 'mind-learning', path: join(extensionsDir, 'mind-learning'), configFor: (answers) => ({ mindHome: answers.mindHome, mindCli: runtimeCliFile(answers.mindHome) }) },
  // Triage reads GitHub through gh and starts fix jobs, so this one also needs the CLI that runs them and a triage run.
  { name: 'mind-triage', path: join(extensionsDir, 'mind-triage'), configFor: (answers) => ({ mindHome: answers.mindHome, mindCli: runtimeCliFile(answers.mindHome) }) },
  // `mind_schedule_run_now` starts a schedule's work in a detached `mind` process, so this one also needs the CLI.
  { name: 'mind-schedules', path: join(extensionsDir, 'mind-schedules'), configFor: (answers) => ({ mindHome: answers.mindHome, mindCli: runtimeCliFile(answers.mindHome) }) },
  // The steward's fresh check and its fixes run in `mind ops`, so this one also needs the CLI.
  { name: 'mind-ops', path: join(extensionsDir, 'mind-ops'), configFor: (answers) => ({ mindHome: answers.mindHome, mindCli: runtimeCliFile(answers.mindHome) }) },
  // Only reads `state/graph/`, which the watcher builds, so it needs nothing but the home.
  { name: 'mind-graph', path: join(extensionsDir, 'mind-graph'), configFor: (answers) => ({ mindHome: answers.mindHome }) },
];

const packageSchema = z.object({ version: z.string() });

/** The version setup expects OpenClaw to have installed: the one in the extension's package.json. */
export async function expectedVersion(ext: MindExtension): Promise<string> {
  return packageSchema.parse(JSON.parse(await readFile(join(ext.path, 'package.json'), 'utf8'))).version;
}
