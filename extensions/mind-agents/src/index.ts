import { TIERS } from '@openclaw-mind/contracts';
import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { Type } from 'typebox';
import { addSkill, findSkills, hirePreview, moveIn, proposeSkill, residents, reviewSkill, skills } from './tools.js';

/**
 * Thin adapter between OpenClaw's plugin interface and the agents service (ADR-0004).
 * The manifest `openclaw.plugin.json` is generated from this declaration by `openclaw plugins build`.
 * A skill from the public directory is added by its review, and by the user's yes where one is needed (ADR-0023).
 * Accepting or approving a proposal and moving a resident out are not tools: the user does those with `mind` (ADR-0013).
 */
export default defineToolPlugin({
  id: 'mind-agents',
  name: 'MIND agents',
  description: 'Lets the persona see and grow the agent community: residents, skill proposals and hiring previews.',
  configSchema: Type.Object({
    mindHome: Type.String({ minLength: 1, description: 'Absolute path of the MIND home directory.' }),
  }),
  tools: (tool) => [
    tool({
      name: 'mind_residents',
      label: 'List residents',
      description: 'List the agents that live in the MIND community: id, role, tier, skills and equipped library skills.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => residents(config.mindHome, params),
    }),
    tool({
      name: 'mind_move_in',
      label: 'Move an agent in',
      description:
        'Add a resident agent with a role and skills. Pick skills the work needs. The tier is high, mid or low and defaults to mid. Moving a resident out is the user\'s call, not a tool.',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 60, description: 'The resident\'s name. Its id is the lowercase slug of it.' }),
        role: Type.String({ minLength: 1, maxLength: 200, description: 'What the resident does.' }),
        skills: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 20, description: 'Skills, as lowercase words such as sql or playwright.' }),
        tier: Type.Optional(Type.Union(TIERS.map((t) => Type.Literal(t)), { description: 'Model tier. Defaults to mid.' })),
      }),
      workspaceAccess: false,
      execute: (params, config) => moveIn(config.mindHome, params),
    }),
    tool({
      name: 'mind_skill_propose',
      label: 'Propose a skill',
      description:
        'Propose a reusable procedure for the skill library, backed by the job that produced it. Another agent must review it and the user must accept it with the mind CLI. You cannot approve or accept a skill, including your own.',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 64, description: 'Lowercase letters, digits and . _ + -, starting with a letter or digit.' }),
        text: Type.String({ minLength: 1, maxLength: 20_000, description: 'The procedure, in Markdown.' }),
        evidenceJob: Type.String({ minLength: 1, maxLength: 128, description: 'The id of the job that produced the procedure.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => proposeSkill(config.mindHome, params),
    }),
    tool({
      name: 'mind_skill_review',
      label: 'Review a skill proposal',
      description:
        'Have the high-tier reviewer judge a skill proposal and record its verdict. The review runs the high-tier model itself and records the model it ran on; you cannot supply a verdict, model or tier. It takes a few minutes and costs money, so review each proposal once. The user still accepts.',
      parameters: Type.Object({
        proposal: Type.String({ minLength: 1, maxLength: 64, description: 'The proposal id from mind_skills or mind_skill_propose.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => reviewSkill(config.mindHome, params),
    }),
    tool({
      name: 'mind_skills',
      label: 'List skills',
      description: 'List the accepted library skills, the proposals waiting for review or the user, and the skills flagged for failing jobs.',
      parameters: Type.Object({}),
      workspaceAccess: false,
      execute: (params, config) => skills(config.mindHome, params),
    }),
    tool({
      name: 'mind_skill_find',
      label: 'Find skills',
      description: 'Search the public skills directory (skills.sh) for skills that job agents could use. Use one to three plain technology words; they are sent to a public website, so never a project, client or person.',
      parameters: Type.Object({
        words: Type.String({ minLength: 1, maxLength: 80, description: 'What it is about, such as "jetpack compose".' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => findSkills(config.mindHome, params),
    }),
    tool({
      name: 'mind_skill_add',
      label: 'Add a skill',
      description:
        'Add a skill from the public directory to the library, or take its newer version. MIND fetches the text, has the strongest model review it and adds it if it passes. It takes a few minutes and costs up to two dollars. A publisher the user does not trust yet, or a security warning, needs the user\'s yes first: the result says so and gives an approval id. Jobs add what their plan needs by themselves, so use this only when the user asks for a skill.',
      parameters: Type.Object({
        skill: Type.String({ minLength: 3, maxLength: 200, description: 'owner/repo@skill, as mind_skill_find gives it.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => addSkill(config.mindHome, params),
    }),
    tool({
      name: 'mind_hire_preview',
      label: 'Preview hiring',
      description: 'Dry run. Given a plan\'s Markdown with an "Agents needed" section, show who would fill each seat and why. Nothing is written.',
      parameters: Type.Object({
        planText: Type.String({ minLength: 1, maxLength: 50_000, description: 'The plan, as Markdown with a "## Agents needed" section.' }),
      }),
      workspaceAccess: false,
      execute: (params, config) => hirePreview(config.mindHome, params),
    }),
  ],
});
