import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { ENTITY_TYPE_NAMES, JOB_TYPES, RELATION_NAMES } from '@openclaw-mind/contracts';
import { graphFind, graphNeighbors, graphSimilarJobs, problemsReport } from './tools.js';

const oneOf = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });

/**
 * Thin adapter between OpenClaw's plugin interface and MIND's knowledge graph (ADR-0004). The manifest
 * `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`. Every tool only reads
 * `state/graph/`, which the watcher builds from MIND's own files: nothing here records or changes anything.
 */
export default defineToolPlugin({
  id: 'mind-graph',
  name: 'MIND graph',
  description: 'Lets the persona ask what MIND knows across its jobs, repositories, projects, agents, skills, lessons and decisions, and which past jobs were like a new one. Read-only.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_graph_find',
      label: 'Find in the graph',
      description: `Find things MIND knows about by type, words and properties, newest first. Types: ${ENTITY_TYPE_NAMES.join(', ')}. Use it for questions that cross MIND's separate records: "jobs that failed on repo X", "lessons about the shop project", "approvals that waited this month". where matches properties exactly (for jobs: type, phase, outcome, project; for routes: kind, lane, model, outcome). since is a date or a span such as 30d. Read-only. Ids it returns work in mind_graph_neighbors.`,
      parameters: Type.Object({
        type: Type.Optional(oneOf(ENTITY_TYPE_NAMES)),
        text: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Every word must appear in the id, label or a text property.' })),
        where: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), { description: 'Properties that must equal these, such as { "outcome": "failed" }.' })),
        since: Type.Optional(Type.String({ description: 'An ISO date, or 30d, 12h, 2w back from now.' })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }),
      workspaceAccess: false,
      execute: (params, config) => graphFind(config.mindHome, params),
    }),
    tool({
      name: 'mind_graph_neighbors',
      label: 'What is connected',
      description: `Show what is connected to one entity, up to 3 hops, nearest first. An id reads <type>:<key>: job:<job id>, repo:<absolute path>, project:<name>, agent:<id>, skill:<name>, issue:<owner/name>#<n>. Relations: ${RELATION_NAMES.join(', ')}. "Everything that touched repo X last month" is the repo's id with relation works_on, direction in and since 30d; then ask for depth 2 to reach the agents and skills. Read-only.`,
      parameters: Type.Object({
        id: Type.String({ minLength: 1, maxLength: 600, description: 'Entity id such as repo:/Users/me/work/shop.' }),
        relation: Type.Optional(oneOf(RELATION_NAMES)),
        direction: Type.Optional(oneOf(['out', 'in', 'both'] as const)),
        depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 3 })),
        since: Type.Optional(Type.String({ description: 'An ISO date, or 30d, 12h, 2w back from now.' })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }),
      workspaceAccess: false,
      execute: (params, config) => graphNeighbors(config.mindHome, params),
    }),
    tool({
      name: 'mind_graph_similar_jobs',
      label: 'Jobs like this one',
      description:
        'Find past jobs most like a described one, closest first, with how each ended and why it matched (same repository, project, type, shared skills, similar wording). Call it before you estimate or plan work you have not done before, and read how the closest ones ended. Say what you know of the new job: repo (absolute path), project, type, skills, text. Read-only.',
      parameters: Type.Object({
        repo: Type.Optional(Type.String({ minLength: 1, maxLength: 600, description: 'Absolute path of the repository.' })),
        project: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
        type: Type.Optional(oneOf(JOB_TYPES)),
        skills: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 10 })),
        text: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: 'What the job is about, in a sentence.' })),
        k: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
      }),
      workspaceAccess: false,
      execute: (params, config) => graphSimilarJobs(config.mindHome, params),
    }),
    tool({
      name: 'mind_problems',
      label: 'What stopped past jobs',
      description:
        "List what stopped past jobs or sent their work back (failed tests, commands that waited for the user's yes, failed reviews, budgets), with why, what fixed it and how often. Also compares jobs before and after MIND began telling planners and builders about past problems. Call it for \"why do my jobs keep getting stuck\", \"what went wrong on project X\" and \"are the jobs getting better\", and before you brief a job on a project that had trouble. Read-only.",
      parameters: Type.Object({
        project: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: 'Only this project.' })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
      }),
      workspaceAccess: false,
      execute: (params, config) => problemsReport(config.mindHome, params),
    }),
  ],
});
