import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { projectAdd, projectBoard, projectCreate, projects, repoCreate } from './tools.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the harness's project registry (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * Changing a project's policy file is not a tool: the user does that with `mind project add --policy`.
 */
export default defineToolPlugin({
  id: 'mind-projects',
  name: 'MIND projects',
  description: 'Lets the persona see the registered projects and their job boards, register a repository as a project, start a new one in an empty folder, and put one on GitHub as a private repository.',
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
      name: 'mind_project_create',
      label: 'Start a new project',
      description:
        "Make a new, empty project on this machine: the folder, a git repository with a first commit on main, and its registration, so a job can start in it at once. Use it when the user asks you to build something that has no repository yet. Look with mind_repo_find first. Put it next to the user's other projects unless they name a place, and tell them where it is. The folder must be new or empty. Never ask the user to make the folder or run git init.",
      parameters: Type.Object({
        path: Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of the new folder. Its last part becomes the project name. Its parent folder must exist.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => projectCreate(config.mindHome, params),
    }),
    tool({
      name: 'mind_repo_create',
      label: 'Create a private GitHub repository',
      description:
        "Create a private repository on the user's own GitHub account for a registered project that has none yet, and push its current branch. Use it only when the user has asked for the repository in this conversation. It uses the gh login on this Mac, so never ask the user to sign in, run gh or create the repository by hand first. It cannot make a public repository, or change or delete one. It refuses when the commits hold something that looks like a secret: tell the user what it reported.",
      parameters: Type.Object({
        repo: Type.String({ minLength: 1, maxLength: 1024, description: 'Absolute path of the local repository, registered as a project.' }),
        name: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: 'Repository name on GitHub, without an owner. The folder name when omitted.' })),
        description: Type.Optional(Type.String({ minLength: 1, maxLength: 350, description: 'One line about the project, shown on GitHub.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => repoCreate(config.mindHome, params),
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
