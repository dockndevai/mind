import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { machineScan, repoFind } from './machine.js';
import { CONFIG_FILE_NAME, readStatus } from './status.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the logic in `status.ts` (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 */
export default defineToolPlugin({
  id: 'mind-core',
  name: 'MIND core',
  description: 'Reports the state of the MIND platform on this machine, and what is on the Mac: its tools, its load and where every git repository lives.',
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
    tool({
      name: 'mind_machine_scan',
      label: 'Scan this machine',
      description:
        'Refresh what MIND knows about the Mac: installed apps and tools, disk use, performance, and where every git repository lives. Writes memory/machine.md and memory/repos.md into each orchestrator workspace and returns the paths and counts. It takes up to a minute. The watcher rescans about once a day, so call this when the user says something changed.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => machineScan(config.mindHome, params),
    }),
    tool({
      name: 'mind_repo_find',
      label: 'Find a repository',
      description:
        'Find the existing checkout of a project on this Mac by name. Matches the name loosely against folder names, origin repository names and path parts, and returns the best matches with path, branch, whether it has uncommitted changes, and the last commit. Use it before you clone or create anything for "work on project X".',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 200, description: 'The project or repository name, as the user said it.' }),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'Most matches to return. Defaults to 5.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => repoFind(config.mindHome, params),
    }),
  ],
});
