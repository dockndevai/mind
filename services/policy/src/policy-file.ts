import { projectPolicySchema, roleCeilingSchema, type Policy, type ProjectPolicy, type RoleCeiling } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { join } from 'node:path';
import { defaultPolicy, READ_ONLY_ROLES } from './defaults.js';

const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `<MIND home>/projects/<project>/policy.json`. The name is checked because an agent may be the one who supplies it. */
export function projectPolicyFile(home: string, project: string): string {
  if (!PROJECT_NAME.test(project)) throw new Error(`"${project}" is not a project name: use letters, digits, dot, dash and underscore.`);
  return join(home, 'projects', project, 'policy.json');
}

/** A read-only role stays read-only and below its ceiling, whatever a project's file says. */
function clamp(role: string, c: RoleCeiling): RoleCeiling {
  const cap = READ_ONLY_ROLES[role];
  if (cap === undefined) return c;
  return { maxLevel: c.maxLevel > cap ? cap : c.maxLevel, write: false, onAsk: c.onAsk };
}

/**
 * Defaults with a project's overrides on top. The project's rules come first and win over the defaults'
 * rules, except a default rule marked `locked`, which nothing overrides. Roles merge field by field.
 */
export function mergePolicy(base: Policy, override: ProjectPolicy, project?: string): Policy {
  const roles: Record<string, RoleCeiling> = { ...base.roles };
  for (const [role, partial] of Object.entries(override.roles ?? {})) {
    const merged = { ...(base.roles[role] ?? {}), ...partial };
    const full = roleCeilingSchema.safeParse(merged);
    if (!full.success) throw new Error(`Role "${role}" in the project's policy.json is new, so it needs maxLevel, write and onAsk.`);
    roles[role] = clamp(role, full.data);
  }
  return {
    ...(project === undefined ? {} : { project }),
    rules: [...(override.rules ?? []).map((r) => ({ ...r, origin: 'project' as const, locked: false })), ...base.rules],
    actions: [...(override.actions ?? []).map((a) => ({ ...a, origin: 'project' as const, locked: false })), ...base.actions],
    roles,
    sharedBranches: [...new Set([...base.sharedBranches, ...(override.sharedBranches ?? [])])],
    approvalTtlMs: override.approvalTtlMs ?? base.approvalTtlMs,
  };
}

/**
 * The policy for a project. A project with no file gets the defaults. A file that does not parse throws:
 * falling back to the defaults could silently drop a restriction the user wrote.
 */
export async function loadPolicy(home: string, project?: string): Promise<Policy> {
  const base = defaultPolicy();
  if (project === undefined) return base;
  const override = await readJsonFile(projectPolicyFile(home, project), projectPolicySchema, {});
  return mergePolicy(base, override, project);
}
