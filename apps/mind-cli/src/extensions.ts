import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { SetupAnswers } from '@openclaw-mind/contracts';
import { extensionsDir } from './paths.js';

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
];

const packageSchema = z.object({ version: z.string() });

/** The version setup expects OpenClaw to have installed: the one in the extension's package.json. */
export async function expectedVersion(ext: MindExtension): Promise<string> {
  return packageSchema.parse(JSON.parse(await readFile(join(ext.path, 'package.json'), 'utf8'))).version;
}
