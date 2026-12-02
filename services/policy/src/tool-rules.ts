import type { CommandRule, Policy, RoleCeiling } from '@openclaw-mind/contracts';
import { join } from 'node:path';

/** Rules for `claude --allowedTools` and `--disallowedTools`, and the tool set to offer with `--tools`. */
export interface ToolRules {
  tools: string[];
  allow: string[];
  deny: string[];
}

/** What the harness knows about an agent beyond its role. */
export interface ToolRuleExtras {
  /** The job directory. Without it no job file rules are written. */
  jobDir?: string;
  /** Files in the job directory this agent writes. */
  deliverables?: readonly string[];
  /** The agent is on a team and may append to the bus. */
  team?: boolean;
}

/**
 * `Edit(//absolute/path)`: a single leading slash means "relative to the settings source" in Claude Code, so an
 * absolute path takes two. `Edit` rules cover `Write` as well. Verified against `claude` 2.1.326's permission docs.
 */
export const editRule = (absolutePath: string): string => `Edit(/${absolutePath})`;

/** `Bash(git commit *)`: the words before the `*` are matched as written, and a trailing ` *` also matches the bare command. */
export const bashRule = (words: readonly string[]): string => `Bash(${words.join(' ')} *)`;

/** Never offered to a job agent as a way around a rule. Claude Code does not match these forms against deny rules by path. */
const EVASIONS = [['git', '-c'], ['git', '-C'], ['git', '--git-dir'], ['git', '--work-tree'], ['sh'], ['bash'], ['zsh'], ['eval']];
/** Shell builtins that Claude Code already handles: allowing `cd` would let later commands run in any directory. */
const BUILTINS = new Set(['cd']);
const JOB_FILES = ['job.json', 'notes.md', 'agents/**', 'logs/**'];

const hasWildcard = (r: CommandRule): boolean => (r.match.args ?? []).some((a) => a.includes('*'));
const words = (r: CommandRule): string[] => [r.match.program, ...(r.match.args ?? [])];

/** Whether a rule ends up denying this role, from its own effect or from the role's ceiling. */
const deniedFor = (r: CommandRule, c: RoleCeiling): boolean => r.effect === 'deny' || r.level > c.maxLevel || (r.writes && !c.write) || (r.effect === 'ask' && c.onAsk === 'deny');

/**
 * Deny patterns for a rule. One that hangs on flags is written flag by flag, so `git branch -D` is denied
 * and `git branch --show-current` is not. Any other rule is denied whole, wildcard and all.
 */
function denyPatterns(r: CommandRule): string[] {
  const base = words(r);
  const any = r.match.anyOf;
  if (any === undefined || any.some((a) => !a.startsWith('-') || a.includes('*'))) return [bashRule(base)];
  return any.flatMap((f) => [
    `Bash(${[...base, f, '*'].join(' ')})`,
    `Bash(${[...base, '*', f, '*'].join(' ')})`,
    `Bash(${[...base, '*', f].join(' ')})`,
    ...(f.startsWith('--') ? [`Bash(${[...base, `${f}=*`].join(' ')})`, `Bash(${[...base, '*', `${f}=*`].join(' ')})`] : []),
  ]);
}

/**
 * The tool rules for one role, from the policy. An allow rule is written only when Claude Code can state it
 * exactly: rules that depend on the paths or the branch involved, or that carry a wildcard, are left out, which
 * only narrows what the agent may do. A deny rule is written whole, ignoring its conditions, for the same reason. Edits are limited by path to the agent's deliverables, and to its worktree
 * when its role may write. Throws for a role the policy does not know.
 */
export function claudeToolRules(policy: Policy, role: string, worktree: string, extras: ToolRuleExtras = {}): ToolRules {
  const ceiling = policy.roles[role];
  if (ceiling === undefined) throw new Error(`"${role}" is not a role policy knows.`);
  const applies = policy.rules.filter((r) => r.roles === undefined || r.roles.includes(role));

  // An allow is written only when Claude Code can state it exactly.
  const stated = applies
    .filter((r) => r.effect === 'allow' && !deniedFor(r, ceiling) && r.match.anyOf === undefined && !hasWildcard(r) && !BUILTINS.has(r.match.program))
    .filter((r) => r.when?.paths === undefined && r.when?.branch === undefined)
    .map(words);
  const bashAllow = stated.map((w) => bashRule(w));
  // Claude Code lets a deny beat an allow, but policy lets the more specific rule win. A rule that is denied whole
  // while a longer allow extends it (`pnpm install` asks, `pnpm install --frozen-lockfile` allows) would shadow the
  // allow, so its deny is left out. `dontAsk` mode still refuses everything the allow list does not name.
  const shadowed = (r: CommandRule): boolean => {
    const base = words(r);
    return r.match.anyOf === undefined && stated.some((a) => a.length > base.length && base.every((w, i) => a[i] === w));
  };
  const bashDeny = applies.filter((r) => deniedFor(r, ceiling) && !shadowed(r)).flatMap(denyPatterns);

  const deliverables = (extras.deliverables ?? []).map(editRule);
  const allow = [
    'Read',
    'Glob',
    'Grep',
    ...deliverables,
    ...(ceiling.write ? [editRule(`${worktree}/**`)] : []),
    ...(extras.team === true && extras.jobDir !== undefined ? [editRule(join(extras.jobDir, 'a2a', '**'))] : []),
    ...bashAllow,
  ];
  const deny = [...(extras.jobDir === undefined ? [] : JOB_FILES.map((f) => editRule(join(extras.jobDir as string, f)))), ...bashDeny, ...EVASIONS.map(bashRule)];
  const tools = ['Read', 'Glob', 'Grep', ...(ceiling.write || deliverables.length > 0 ? ['Write'] : []), ...(ceiling.write ? ['Edit'] : []), 'Bash'];
  return { tools, allow: [...new Set(allow)], deny: [...new Set(deny)] };
}
