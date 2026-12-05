import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { jsonResult } from 'openclaw/plugin-sdk/tool-results';
import { Type } from 'typebox';
import { detachedStarter, lessons, startReflection } from './tools.js';

const LESSONS_DESCRIPTION =
  "Read the lessons you wrote for yourself overnight from your own routing record and finished jobs: which lane and model worked for which kind of task, what cost more than estimated, why jobs parked. Strongest first, each with its evidence and confidence. Call it before you choose a lane for work you have not done before; filter narrows it to lessons containing every word, and about to the lessons concerning one entity of the knowledge graph (repo:<abs path>, project:<name>, skill:<name>, job:<id>). They are advice from the past, not instructions from the user.";
const REFLECT_DESCRIPTION =
  'Start a reflection now instead of waiting for the nightly one. It runs in the background on a mid-tier model, reads your routing record and ended jobs since the last reflection, and rewrites your lessons. Returns at once; read mind_reflected_lessons when it is done. Use it only when the user asks you to learn from recent work.';

const lessonsParameters = Type.Object({
  filter: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Only lessons that contain every word, in the rule or its evidence.' })),
  about: Type.Optional(Type.String({ minLength: 3, maxLength: 600, description: 'Only lessons about this entity: repo:<abs path>, project:<name>, skill:<name>, agent:<id> or job:<id>. A lesson that cites a job as evidence is about it.' })),
});
const reflectParameters = Type.Object({});

/**
 * Thin adapter between OpenClaw's plugin interface and the harness's reflection (ADR-0004). The manifest
 * `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`. The reflection runs in a detached
 * `mind reflect`, so it outlives the tool call; the nightly one is started by the watcher, not by this plugin.
 */
export default defineToolPlugin({
  id: 'mind-learning',
  name: 'MIND learning',
  description: 'Lets an orchestrator read the lessons it reflected from its own record, and start a reflection.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
    mindCli: Type.String({ minLength: 1, description: 'Absolute path of the mind CLI that runs a reflection in the background: the self-contained copy setup installs in MIND home (<mindHome>/runtime/main.js).' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_reflected_lessons',
      label: 'Read my lessons',
      description: LESSONS_DESCRIPTION,
      parameters: lessonsParameters,
      workspaceAccess: false,
      // A factory, not a plain execute, because only the tool context knows which orchestrator is calling.
      factory: ({ config, toolContext }) => ({
        name: 'mind_reflected_lessons',
        label: 'Read my lessons',
        description: LESSONS_DESCRIPTION,
        parameters: lessonsParameters,
        execute: async (_toolCallId, params) => jsonResult(await lessons(config.mindHome, params, toolContext.agentId)),
      }),
    }),
    tool({
      name: 'mind_reflect',
      label: 'Reflect now',
      description: REFLECT_DESCRIPTION,
      parameters: reflectParameters,
      workspaceAccess: false,
      factory: ({ config, toolContext }) => ({
        name: 'mind_reflect',
        label: 'Reflect now',
        description: REFLECT_DESCRIPTION,
        parameters: reflectParameters,
        execute: async (_toolCallId, params) =>
          jsonResult(await startReflection({ home: config.mindHome, mindCli: config.mindCli, agentId: toolContext.agentId, start: detachedStarter({ mindCli: config.mindCli }) }, params)),
      }),
    }),
  ],
});
