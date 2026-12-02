import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { CONFIG_FILE_NAME, readStatus } from './status.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the logic in `status.ts` (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 */
export default defineToolPlugin({
  id: 'mind-core',
  name: 'MIND core',
  description: 'Reports the state of the MIND platform on this machine.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_status',
      label: 'MIND status',
      description:
        'Report the MIND version, the MIND home directory, the orchestrators (the agents the user talks to, each for its own role), and which MIND setup steps are applied on this machine.',
      parameters: Type.Object({}),
      outputSchema: Type.Object(
        {
          mindVersion: Type.String(),
          mindHome: Type.String(),
          persona: Type.Object({ id: Type.String(), name: Type.String() }, { additionalProperties: false }),
          orchestrators: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), channel: Type.Optional(Type.String()) }, { additionalProperties: false })),
          appliedSteps: Type.Array(Type.String()),
        },
        { additionalProperties: false },
      ),
      workspaceAccess: false,
      async execute(_params, config) {
        const text = await readFile(join(config.mindHome, CONFIG_FILE_NAME), 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        const result = readStatus(config.mindHome, text);
        if (result.kind === 'error') throw new Error(result.message);
        return result.status;
      },
    }),
  ],
});
