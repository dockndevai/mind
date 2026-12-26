import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { dockerCleanupTool, nodeRunner, opsFix, systemHealth, systemReport } from './tools.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the system steward (ADR-0004). The manifest
 * `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`. Reading the latest health and
 * the report only reads files. A fresh check and a fix run `mind ops` in a child process, because the checks ask
 * OpenClaw, and the one place that knows how is the CLI. A fix is limited to the steward's safe registry.
 */
export default defineToolPlugin({
  id: 'mind-ops',
  name: 'MIND system steward',
  description: 'Lets the persona say how the system is doing, read the morning system report and apply the steward\'s safe fixes, and remove unused Docker images once the user has said yes.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
    mindCli: Type.String({ minLength: 1, description: 'Absolute path of the mind CLI that runs a fresh check or a fix: the self-contained copy setup installs in MIND home (<mindHome>/runtime/main.js).' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_system_health',
      label: 'System health',
      description:
        'How MIND and the machine are doing: the Gateway, WhatsApp, MIND\'s plugins, the watcher, jobs waiting too long, the daily budget, disk, memory, the nightly reflection, failing skills, stale locks, big logs. Returns the latest result of the steward\'s checks, with every problem, since when, and the exact command or safe fix for it. Pass fresh=true to run the checks now (a few seconds to a minute). Use it when the user asks how things are or something seems off. Read-only.',
      parameters: Type.Object({ fresh: Type.Optional(Type.Boolean({ description: 'Run every check now instead of reading the latest result.' })) }),
      workspaceAccess: false,
      execute: (params, config) => systemHealth({ home: config.mindHome, mindCli: config.mindCli, run: nodeRunner({ mindCli: config.mindCli }) }, params),
    }),
    tool({
      name: 'mind_system_report',
      label: 'System report',
      description:
        'The morning system report as MIND sends it: system health (only what is not fine), yesterday\'s jobs, spend, lessons learned overnight, approvals and triage items waiting on the user, and the last scheduled outcomes. Built now from what is on disk; it sends nothing. Use it when the user asks for the report or a summary of the night.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => systemReport(config.mindHome, params),
    }),
    tool({
      name: 'mind_ops_fix',
      label: 'Apply a safe fix',
      description:
        'Apply one of the steward\'s safe fixes: clear-stale-locks (remove lock files whose owner process is gone), prune-worktrees (remove worktrees of long-ended jobs; branches stay), rotate-logs (cut MIND\'s own oversized logs to their last lines), rescan-machine (run the machine scan again). Only these ids work. It never restarts the Gateway, kills a process, changes OpenClaw config or deletes the user\'s data. For any other problem, give the user the command from mind_system_health and let them run it.',
      parameters: Type.Object({ fix: Type.String({ minLength: 1, description: 'One of clear-stale-locks, prune-worktrees, rotate-logs, rescan-machine.' }) }),
      workspaceAccess: false,
      execute: (params, config) => opsFix({ home: config.mindHome, mindCli: config.mindCli, run: nodeRunner({ mindCli: config.mindCli }) }, params),
    }),
    tool({
      name: 'mind_docker_cleanup',
      label: 'Clean up Docker images',
      description:
        'Free space by removing Docker images that nothing uses. Call it when the user asks to clean up Docker; do not use the shell or give them commands to run. The first call removes nothing: it returns the exact images with sizes, why the others stay, and an approval id. Show the user the list and ask. After they say yes, record it with mind_approval_answer and call this again: it removes only the listed images that are still unused. It never touches containers, volumes, Docker Desktop\'s own images or images built here.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => dockerCleanupTool(config.mindHome, params),
    }),
  ],
});
