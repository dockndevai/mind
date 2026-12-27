import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { LIVE_SECTIONS } from '@openclaw-mind/inventory';
import { chatOnly, HELPER_TOOLS } from './chat-only.js';
import { machineLive, machineScan, repoFind } from './machine.js';
import { CONFIG_FILE_NAME, readStatus, readStopped } from './status.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the logic in `status.ts` (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 */
const entry = defineToolPlugin({
  id: 'mind-core',
  name: 'MIND core',
  description: 'Reports the state of the MIND platform on this machine, and what is on the Mac: its tools, its load and where every git repository lives, plus a live read of disk, memory, CPU and battery.',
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
          stopped: Type.Optional(Type.Object({ stoppedAt: Type.String(), by: Type.String(), reason: Type.Optional(Type.String()) }, { additionalProperties: false, description: 'Present when the kill switch is thrown: nothing launches until the user says resume.' })),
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
        const stopText = await readFile(join(config.mindHome, 'state', 'stop.json'), 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        const stopped = readStopped(stopText);
        return stopped === undefined ? result.status : { ...result.status, stopped };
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
      name: 'mind_machine_live',
      label: 'Machine right now',
      description:
        'Read the Mac as it is right now, read-only: free disk per volume, memory pressure and swap, CPU load, the top 5 programs by CPU and by memory, battery and charging state, thermal state and uptime. Use it for anything about the present (free disk, memory, battery, what is hogging the CPU) instead of the scan files, which say what is installed and where repos are. Pass sections to limit the answer. A section the Mac cannot report says unavailable.',
      parameters: Type.Object({
        sections: Type.Optional(Type.Array(Type.Union(LIVE_SECTIONS.map((s) => Type.Literal(s))), { minItems: 1, description: 'Only these sections. Defaults to all of them.' })),
      }),
      workspaceAccess: false,
      execute: (params) => machineLive(params),
    }),
    tool({
      name: 'mind_repo_find',
      label: 'Find a repository',
      description:
        'Find the existing checkout of a project on this Mac by name. Matches the name loosely against folder names, origin repository names and path parts, and returns the best matches with path, branch, whether it has uncommitted changes, and the last commit, plus `unpushed`: read from git now, the branches with commits on no remote (an empty list means everything is pushed). Use it before you say that anything is or is not pushed, and before you clone or create anything for "work on project X".',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 200, description: 'The project or repository name, as the user said it.' }),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'Most matches to return. Defaults to 5.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => repoFind(config.mindHome, params),
    }),
  ],
});

// `defineToolPlugin` declares tools only, so the hook is added to the entry it returns.
const registerTools = entry.register;
entry.register = (api) => {
  registerTools(api);
  const home = (api.pluginConfig as { mindHome?: string } | undefined)?.mindHome;
  if (home === undefined) return;
  api.on(
    'before_tool_call',
    async (event, ctx) => {
      const reason = await chatOnly(home, { toolName: event.toolName, sessionKey: ctx.sessionKey });
      return reason === undefined ? undefined : { block: true, blockReason: reason };
    },
    { matcher: HELPER_TOOLS },
  );
};

export default entry;
