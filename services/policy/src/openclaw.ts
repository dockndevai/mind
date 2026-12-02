import type { Policy } from '@openclaw-mind/contracts';

/**
 * Where each program lives on the machines MIND installs to, macOS and Linux together: OpenClaw matches the resolved
 * binary path, and on a merged-usr Linux `/bin/ls` resolves to `/usr/bin/ls`. A path a machine lacks matches nothing there.
 */
const PROGRAM_PATHS: Readonly<Record<string, readonly string[]>> = {
  ls: ['/bin/ls', '/usr/bin/ls'],
  cat: ['/bin/cat', '/usr/bin/cat'],
  pwd: ['/bin/pwd', '/usr/bin/pwd'],
  echo: ['/bin/echo', '/usr/bin/echo'],
  date: ['/bin/date', '/usr/bin/date'],
  head: ['/usr/bin/head'],
  tail: ['/usr/bin/tail'],
  wc: ['/usr/bin/wc'],
  grep: ['/usr/bin/grep'],
  which: ['/usr/bin/which'],
  diff: ['/usr/bin/diff'],
  stat: ['/usr/bin/stat'],
  du: ['/usr/bin/du'],
  sort: ['/usr/bin/sort'],
  uniq: ['/usr/bin/uniq'],
  basename: ['/usr/bin/basename'],
  dirname: ['/usr/bin/dirname'],
  git: ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'],
  rg: ['/opt/homebrew/bin/rg', '/usr/bin/rg', '/usr/local/bin/rg'],
  node: ['/opt/homebrew/bin/node', '/usr/bin/node', '/usr/local/bin/node'],
  npm: ['/opt/homebrew/bin/npm', '/usr/bin/npm', '/usr/local/bin/npm'],
  pnpm: ['/opt/homebrew/bin/pnpm', '/usr/bin/pnpm', '/usr/local/bin/pnpm'],
};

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
 * the persona and a known path. OpenClaw matches the program, not its arguments, so a program whose rules say
 * `ask` or `deny` for some arguments is listed in `broader`: the pattern allows those too, and the persona's
 * AGENTS.md rule covers them until the policy service sits in front of the persona's shell.
 */
export function openclawAllowlist(policy: Policy): OpenClawAllowlist {
  const forPersona = policy.rules.filter((r) => r.roles === undefined || r.roles.includes('persona'));
  const programs = [...new Set(forPersona.filter((r) => r.effect === 'allow').map((r) => r.match.program))].filter((p) => PROGRAM_PATHS[p] !== undefined).sort();
  const patterns = programs.flatMap((p) => [...(PROGRAM_PATHS[p] as readonly string[])]);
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
