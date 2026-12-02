import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { projectAdd, projectBoard, projects } from './tools.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the harness's project registry (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * Changing a project's policy file is not a tool: the user does that with `mind project add --policy`.
 */
export default defineToolPlugin({
  id: 'mind-projects',
  name: 'MIND projects',
  description: 'Lets the persona see the registered projects and their job boards, and register a repository as a project.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_projects',
      label: 'List projects',
      description: 'List the registered projects: repositories, how many jobs each runs at once, and how many are running, queued or waiting for the user. Use it when the user asks what projects exist.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => projects(config.mindHome, params),
    }),
    tool({
      name: 'mind_project_add',
      label: 'Add a project',
      description:
        'Register a local git repository as a project so jobs started there belong to it. Give the repository path. The name is inferred from the repository folder when omitted. maxActiveJobs sets how many of the project\'s jobs run at once (default 1). Registering a repository again changes nothing.',
      parameters: Type.Object({
        repo: Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of a local git repository.' }),
        name: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: 'Project name: letters, digits and . _ -. Inferred from the folder name when omitted.' })),
        maxActiveJobs: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'Jobs that run at once. Defaults to 1.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => projectAdd(config.mindHome, params),
    }),
    tool({
      name: 'mind_project_board',
      label: 'Project board',
      description: 'Show one project\'s board: its job limit and slots in use, the jobs running, queued and waiting for the user, and the latest finished ones.',
      parameters: Type.Object({ name: Type.String({ minLength: 1, maxLength: 128, description: 'The project name, as mind_projects lists it.' }) }),
      workspaceAccess: false,
      execute: (params, config) => projectBoard(config.mindHome, params),
    }),
  ],
});
