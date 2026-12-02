import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { GROUPS, cost, whoIsDoingWhat } from './tools.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the harness's job records (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * Both tools only read. Sweeping jobs is the watcher's job, not a tool.
 */
export default defineToolPlugin({
  id: 'mind-observability',
  name: 'MIND observability',
  description: 'Lets the persona answer what MIND costs and what everyone is doing right now.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_cost',
      label: 'Cost and tokens',
      description:
        'Report what jobs cost in dollars and tokens, grouped by job (default), by agent role or by day. sinceDays limits it to the last N days and job to one job id. Use it when the user asks what something cost or how much was spent.',
      parameters: Type.Object({
        by: Type.Optional(Type.Union(GROUPS.map((g) => Type.Literal(g)), { description: 'job (default), agent or day.' })),
        sinceDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 365, description: 'Only spend from the last N days. Omit for all time.' })),
        job: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: 'Only this job id.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => cost(config.mindHome, params),
    }),
    tool({
      name: 'mind_whos_doing_what',
      label: 'Who is doing what',
      description:
        'Say who is working on what right now: the agents running, the jobs waiting for the user and why, what is queued, and the watcher\'s open alerts. Use it when the user asks what everyone is doing.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => whoIsDoingWhat(config.mindHome, params),
    }),
  ],
});
