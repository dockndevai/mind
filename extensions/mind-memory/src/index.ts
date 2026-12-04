import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { jsonResult } from 'openclaw/plugin-sdk/tool-results';
import { ROUTING_LANES, ROUTING_OUTCOMES } from '@openclaw-mind/contracts';
import { Type } from 'typebox';
import { decide, decisions, learn, ledger, lessons, routeAdvice, routeRecord } from './tools.js';

const name = { minLength: 1, maxLength: 64 };

const routeRecordParameters = Type.Object({
  kind: Type.String({ minLength: 1, maxLength: 48, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', description: 'The kind of task, as a short kebab-case slug such as research, linkedin-lookup, job-search, repo-change or quick-answer. Reuse a slug from mind_route_advice (with no kind) when one fits.' }),
  task: Type.String({ minLength: 1, maxLength: 200, description: 'The task in one line.' }),
  lane: Type.Union(ROUTING_LANES.map((l) => Type.Literal(l)), { description: 'Who handled it: self (you answered), helper (a background sub-agent on a cheaper model), advisor (a sub-agent on a stronger model for a plan or decision) or job (a MIND job).' }),
  model: Type.String({ minLength: 1, maxLength: 64, description: 'The model that did the work, such as haiku, sonnet or opus.' }),
  outcome: Type.Union(ROUTING_OUTCOMES.map((o) => Type.Literal(o)), { description: 'worked, partial or failed.' }),
  corrected: Type.Boolean({ description: 'True when the user had to correct or redo the result.' }),
  costUsd: Type.Optional(Type.Number({ minimum: 0, description: 'What it cost in US dollars, when you know.' })),
  jobId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: 'The MIND job id, for the job lane.' })),
  note: Type.Optional(Type.String({ minLength: 1, maxLength: 300, description: 'One line: what to do differently next time.' })),
});
const ROUTE_RECORD_DESCRIPTION =
  'Record how a handled task went: which lane (self, helper, advisor, job) and model you chose, and whether it worked. Call it after the task ends, or after a job\'s end notice, so later choices learn from it. Skip trivial chat.';
const routeAdviceParameters = Type.Object({
  kind: Type.Optional(Type.String({ minLength: 1, maxLength: 48, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', description: 'The task kind slug. Omit it to list the kinds recorded so far.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'How many of the newest records of this kind to weigh. Default 20.' })),
});
const ROUTE_ADVICE_DESCRIPTION =
  'Ask which lane and model have worked for a kind of task, before you choose between answering yourself, a background helper, an advisor or a MIND job for anything non-trivial. With a kind it returns how each lane and model did and a recommendation. Without a kind it lists the known kinds, so you reuse a slug.';

/**
 * Thin adapter between OpenClaw's plugin interface and the memory service (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 */
export default defineToolPlugin({
  id: 'mind-memory',
  name: 'MIND memory',
  description: 'Lets the persona record lessons and decisions, read the agent ledger, and keep a record of which lane and model worked for which kind of task.',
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
    tool({
      name: 'mind_route_record',
      label: 'Record how a task was routed',
      description: ROUTE_RECORD_DESCRIPTION,
      parameters: routeRecordParameters,
      workspaceAccess: false,
      // A factory, not a plain execute, because only the tool context knows which agent is calling.
      factory: ({ config, toolContext }) => ({
        name: 'mind_route_record',
        label: 'Record how a task was routed',
        description: ROUTE_RECORD_DESCRIPTION,
        parameters: routeRecordParameters,
        execute: async (_toolCallId, params) => jsonResult(await routeRecord(config.mindHome, params, toolContext.agentId)),
      }),
    }),
    tool({
      name: 'mind_route_advice',
      label: 'Advise on routing',
      description: ROUTE_ADVICE_DESCRIPTION,
      parameters: routeAdviceParameters,
      workspaceAccess: false,
      factory: ({ config, toolContext }) => ({
        name: 'mind_route_advice',
        label: 'Advise on routing',
        description: ROUTE_ADVICE_DESCRIPTION,
        parameters: routeAdviceParameters,
        execute: async (_toolCallId, params) => jsonResult(await routeAdvice(config.mindHome, params, toolContext.agentId)),
      }),
    }),
  ],
});
