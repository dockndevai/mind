import type { Policy } from '@openclaw-mind/contracts';

/**
 * The programs the persona's allowlist may name. Each goes on the list as a bare command name, which OpenClaw matches
 * only for a command found through the Gateway's PATH, never `./git` or `/tmp/git`. A path pattern would not do:
 * OpenClaw matches a path pattern against the binary's real path, so `/opt/homebrew/bin/git` never matches Homebrew's
 * `Cellar/git/<version>/bin/git`, nor `/usr/local/bin/npm` an nvm install's `lib/node_modules/npm/bin/npm-cli.js`.
 */
const PROGRAMS: ReadonlySet<string> = new Set([
  'ls', 'cat', 'pwd', 'echo', 'date', 'head', 'tail', 'wc', 'grep', 'which', 'diff', 'stat', 'du', 'sort', 'uniq',
  'basename', 'dirname', 'git', 'rg', 'node', 'npm', 'pnpm',
]);

/** A program on the list that policy limits more tightly than a program-level pattern can. */
export interface Broader {
  program: string;
  /** What the pattern lets through that policy would ask about or deny. */
  why: string;
}

export interface OpenClawAllowlist {
  patterns: string[];
  broader: Broader[];
}

/**
 * The program-level patterns for the persona's OpenClaw exec allowlist: every program that has an allow rule for
 * the persona and is in `PROGRAMS`. OpenClaw matches the program, not its arguments, so a program whose rules say
 * `ask` or `deny` for some arguments is listed in `broader`: the pattern allows those too, and the persona's
 * AGENTS.md rule covers them until the policy service sits in front of the persona's shell.
 */
export function openclawAllowlist(policy: Policy): OpenClawAllowlist {
  const forPersona = policy.rules.filter((r) => r.roles === undefined || r.roles.includes('persona'));
  const programs = [...new Set(forPersona.filter((r) => r.effect === 'allow').map((r) => r.match.program))].filter((p) => PROGRAMS.has(p)).sort();
  const patterns = programs;
  const broader: Broader[] = [];
  for (const p of programs) {
    const rules = forPersona.filter((r) => r.match.program === p);
    const limited = rules.filter((r) => r.effect !== 'allow' || r.match.args !== undefined || r.match.anyOf !== undefined || r.when !== undefined);
    if (limited.length === 0) continue;
    const stopped = [...new Set(rules.filter((r) => r.effect !== 'allow').map((r) => (r.match.args ?? []).join(' ') || r.match.program))];
    const policyAllows = stopped.length === 0 ? 'only some subcommands, and only inside a worktree' : `everything except what asks or is denied: ${stopped.slice(0, 6).join(', ')}${stopped.length > 6 ? ', ...' : ''}`;
    broader.push({ program: p, why: `A pattern for ${p} allows every use of it, but policy allows ${policyAllows}.` });
  }
  return { patterns, broader };
}
