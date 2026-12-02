import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { decide, decisions, learn, ledger, lessons } from './tools.js';

const name = { minLength: 1, maxLength: 64 };

/**
 * Thin adapter between OpenClaw's plugin interface and the memory service (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 */
export default defineToolPlugin({
  id: 'mind-memory',
  name: 'MIND memory',
  description: 'Lets the persona record lessons and decisions and read the agent ledger.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_learn',
      label: 'Record a lesson',
      description:
        'Record a lesson MIND must remember: a correction or preference the user just gave you, as one short self-contained sentence. A repeat only moves to the front. Use it when the user corrects you.',
      parameters: Type.Object({ text: Type.String({ minLength: 1, maxLength: 500, description: 'The lesson, as one sentence.' }) }),
      workspaceAccess: false,
      execute: (params, config) => learn(config.mindHome, params),
    }),
    tool({
      name: 'mind_lessons',
      label: 'List lessons',
      description: 'List the lessons MIND has recorded, newest first.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => lessons(config.mindHome, params),
    }),
    tool({
      name: 'mind_decide',
      label: 'Record a decision',
      description: 'Record a material decision with the reason for it, so it is not argued again. Use it when the user makes a choice that shapes later work.',
      parameters: Type.Object({
        title: Type.String({ minLength: 1, maxLength: 120, description: 'A short title.' }),
        decision: Type.String({ minLength: 1, maxLength: 1000, description: 'What was decided.' }),
        why: Type.String({ minLength: 1, maxLength: 1000, description: 'Why it was decided.' }),
        project: Type.Optional(Type.String({ ...name, description: 'The project it applies to.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => decide(config.mindHome, params),
    }),
    tool({
      name: 'mind_decisions',
      label: 'List decisions',
      description: 'List the decisions in force (those no later decision replaced), optionally for one project.',
      parameters: Type.Object({ project: Type.Optional(Type.String({ ...name, description: 'Only decisions for this project.' })) }),
      workspaceAccess: false,
      execute: (params, config) => decisions(config.mindHome, params),
    }),
    tool({
      name: 'mind_ledger',
      label: 'Read the agent ledger',
      description:
        'Read how agents did on past jobs. With role or skills, show the matching entries. With failing true, show the roles and skills that keep failing. Without either, show the newest entries.',
      parameters: Type.Object({
        role: Type.Optional(Type.String({ ...name, description: 'Only entries for this role.' })),
        skills: Type.Optional(Type.Array(Type.String(name), { maxItems: 20, description: 'Only entries that share one of these skills.' })),
        failing: Type.Optional(Type.Boolean({ description: 'Show the failing roles and skills instead.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => ledger(config.mindHome, params),
    }),
  ],
});
