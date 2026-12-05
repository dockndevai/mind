import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { budget } from './tools.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the harness's job records (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * The one tool only reads. No tool here changes a limit: the user does that with `mind budget set`, or by replying
 * "approve" to a parked job.
 */
export default defineToolPlugin({
  id: 'mind-budget',
  name: 'MIND budget',
  description: 'Lets the persona answer what has been spent today and this week, and how close each job is to its estimate and limits. Read-only.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_budget',
      label: 'Budget and spend',
      description:
        'Report spend against the limits: today against the daily cap, this week, each job in flight with its spend, its estimate and its ceilings, which jobs wait on a budget, and the configured limits. Read-only: it cannot change a limit. Use it when the user asks what they have spent or how close a job is to its limit. A job parked on a budget continues only when the user replies "approve"; never work around it.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => budget(config.mindHome, params),
    }),
  ],
});
