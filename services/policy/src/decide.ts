import type { ActionRule, CommandRule, Effect, Level, PartDecision, Policy, PolicyDecision, RoleCeiling } from '@openclaw-mind/contracts';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseCommand, programName, renderCommand, type SimpleCommand, type Word } from './parse.js';

/** Who is acting, where, and on what. */
export interface DecideContext {
  actor: string;
  role: string;
  /** Where the command runs. Relative paths in it are read from here. */
  cwd: string;
  /** The agent's own worktree, symlinks resolved. Without one, nothing counts as inside it. */
  worktree?: string | undefined;
  /** The checked-out branch. Unknown counts as shared. */
  branch?: string | undefined;
  /** Where `~` leads. */
  home?: string | undefined;
}
export type DecideInput = DecideContext & ({ command: string; action?: undefined } | { action: string; command?: undefined });

const STRICTNESS: Record<Effect, number> = { allow: 0, ask: 1, deny: 2 };
/** Variables that change which program runs or what it trusts. */
const DANGEROUS_ENV = /^(PATH|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|BASH_ENV|ENV|IFS|SHELL|GIT_.*|NPM_CONFIG_.*|npm_config_.*)$/;
/** Git options that may come before the subcommand and do not change what it runs. */
const GIT_PLAIN_GLOBALS = new Set(['--no-pager', '-P', '-p', '--paginate', '--no-optional-locks', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-advice']);
const SILENT_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);

const part = (subject: string, level: Level, effect: Effect, rule: string, reason: string): PartDecision => ({ subject, level, effect, rule, reason });

const globToRegExp = (pattern: string): RegExp => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
const insidePath = (path: string, root: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

function isShared(policy: Policy, branch: string | undefined): boolean {
  if (branch === undefined || branch === '') return true;
  return policy.sharedBranches.some((p) => (p.endsWith('*') ? branch.startsWith(p.slice(0, -1)) : branch === p));
}

/** Whether a word matches one `anyOf` entry. A word only known at run time matches only when the rule says it might. */
function entryMatches(arg: Word, pattern: string, unknownMatches: boolean): boolean {
  if (arg.dynamic) return unknownMatches;
  if (pattern.startsWith('--')) return arg.text === pattern || arg.text.startsWith(`${pattern}=`);
  if (/^-[^-]$/.test(pattern)) return /^-[A-Za-z0-9]+$/.test(arg.text) && arg.text.includes(pattern.slice(1));
  if (pattern.includes('*')) return globToRegExp(pattern).test(arg.text);
  return arg.text === pattern;
}

/** The arguments that name files: everything not a flag, a flag's `=path` value, and anything after `--`. */
function operands(args: readonly Word[]): Word[] {
  const out: Word[] = [];
  let literal = false;
  for (const a of args) {
    if (!literal && !a.dynamic && a.text === '--') literal = true;
    else if (!literal && !a.dynamic && a.text.startsWith('-')) {
      const v = a.text.split('=').slice(1).join('=');
      if (/^(\/|\.\.|~)/.test(v)) out.push({ text: v, dynamic: false, glob: a.glob });
    } else out.push(a);
  }
  return out;
}

interface Facts {
  inWorktree: boolean;
  /** Every operand is a known path inside the worktree. */
  operandsInside: boolean;
  branchOwn: boolean;
}

function conditionsHold(rule: CommandRule, f: Facts): boolean {
  const w = rule.when;
  if (w === undefined) return true;
  if (w.worktree === true && !f.inWorktree) return false;
  if (w.paths === 'inside' && !f.operandsInside) return false;
  if (w.paths === 'outside' && f.operandsInside) return false;
  if (w.branch === 'own' && !f.branchOwn) return false;
  if (w.branch === 'shared' && f.branchOwn) return false;
  return true;
}

function shapeMatches(rule: CommandRule, args: readonly Word[]): boolean {
  const need = rule.match.args ?? [];
  if (args.length < need.length) return false;
  for (let i = 0; i < need.length; i++) {
    const want = need[i] as string;
    const got = args[i] as Word;
    if (want === '*') continue;
    if (got.dynamic || got.text !== want) return false;
  }
  const any = rule.match.anyOf;
  if (any === undefined) return true;
  const rest = args.slice(need.length);
  const unknown = rule.effect === 'deny' && rule.match.unknownMatches === true;
  return rest.some((a) => any.some((p) => entryMatches(a, p, unknown)));
}

const specificity = (r: CommandRule | ActionRule): number =>
  'match' in r ? (r.match.args?.length ?? 0) * 4 + (r.match.anyOf === undefined ? 0 : 2) + Object.keys(r.when ?? {}).length : r.action.replace('*', '').length;

/**
 * Picks the rule that decides. A matching locked default deny wins over everything. Otherwise a matching project
 * rule beats a default one. Within each group the most specific rule wins, and a tie goes to the stricter.
 */
function pick<R extends CommandRule | ActionRule>(matches: readonly R[]): R | undefined {
  const best = (list: readonly R[]): R | undefined => [...list].sort((a, b) => specificity(b) - specificity(a) || STRICTNESS[b.effect] - STRICTNESS[a.effect])[0];
  const locked = matches.filter((r) => r.origin === 'default' && r.locked && r.effect === 'deny');
  return best(locked) ?? best(matches.filter((r) => r.origin === 'project')) ?? best(matches);
}

interface Candidate {
  id: string;
  level: Level;
  effect: Effect;
  reason: string;
  writes: boolean;
}

/** The role's ceiling applied to what a rule asked for. */
function withCeiling(subject: string, c: Candidate, ceiling: RoleCeiling, role: string): PartDecision {
  if (c.effect === 'deny') return part(subject, c.level, 'deny', c.id, c.reason);
  if (c.level > ceiling.maxLevel) return part(subject, c.level, 'deny', 'ceiling:level', `A ${role} may not go above level ${ceiling.maxLevel}, and this is level ${c.level}: ${c.reason} (${c.id})`);
  if (c.writes && !ceiling.write) return part(subject, c.level, 'deny', 'ceiling:write', `A ${role} does not change files or the repository: ${c.reason} (${c.id})`);
  if (c.effect === 'ask' && ceiling.onAsk === 'deny') return part(subject, c.level, 'deny', 'ceiling:ask', `This needs the user's approval, which a ${role} cannot ask for: ${c.reason} (${c.id})`);
  return part(subject, c.level, c.effect, c.id, c.reason);
}

const stricter = (a: PartDecision, b: PartDecision): PartDecision => (STRICTNESS[b.effect] > STRICTNESS[a.effect] || (b.effect === a.effect && b.level > a.level) ? b : a);

/** git's own options, which may sit between `git` and the subcommand. They can run programs or move the command to another repository. */
function gitGlobals(args: readonly Word[], cwd: string | undefined): { rest: Word[]; cwd: string | undefined } | { deny: string } {
  let at = cwd;
  let i = 0;
  while (i < args.length) {
    const a = args[i] as Word;
    if (a.dynamic) return { deny: 'a git option that is only known when the command runs' };
    if (!a.text.startsWith('-')) break;
    if (GIT_PLAIN_GLOBALS.has(a.text)) i++;
    else if (a.text === '-C') {
      const dir = args[i + 1];
      if (dir === undefined || dir.dynamic) return { deny: 'git -C with a directory that is not known until it runs' };
      at = at === undefined ? undefined : resolve(at, dir.text);
      i += 2;
    } else return { deny: `git ${a.text} can run a program or point git elsewhere` };
  }
  return { rest: args.slice(i), cwd: at };
}

interface State {
  cwd: string | undefined;
}

function decideCommand(policy: Policy, ceiling: RoleCeiling, ctx: DecideContext, st: State, cmd: SimpleCommand): PartDecision {
  const subject = renderCommand(cmd);
  const deny = (rule: string, reason: string): PartDecision => part(subject, 3, 'deny', rule, reason);
  if (cmd.program.dynamic || cmd.program.glob) return deny('parse', 'The program is only known when the command runs.');
  const badEnv = cmd.env.find((n) => DANGEROUS_ENV.test(n));
  if (badEnv !== undefined) return deny('env:dangerous', `Setting ${badEnv} changes what runs or what it trusts.`);

  const name = programName(cmd.program.text);
  let args: readonly Word[] = cmd.args;
  let cwd = st.cwd;
  if (name === 'git') {
    const g = gitGlobals(args, cwd);
    if ('deny' in g) return deny('parse:git-option', g.deny);
    args = g.rest;
    cwd = g.cwd;
  }
  if (name === 'cd') {
    const target = cmd.args.find((a) => a.dynamic || a.text !== '--');
    st.cwd = target === undefined || target.dynamic || target.text === '-' || cwd === undefined ? undefined : resolve(cwd, target.text);
  }

  const root = ctx.worktree === undefined ? undefined : resolve(ctx.worktree);
  const at = (w: Word): string | undefined => (w.dynamic || cwd === undefined ? undefined : resolve(cwd, w.text));
  const ops = operands(args).map(at);
  const facts: Facts = {
    inWorktree: cwd !== undefined && root !== undefined && insidePath(cwd, root),
    operandsInside: root !== undefined && ops.every((p) => p !== undefined && insidePath(p, root)),
    branchOwn: !isShared(policy, ctx.branch),
  };

  if (root !== undefined && (name === 'rm' || name === 'rmdir' || name === 'mv')) {
    const protectedOp = ops.find((p) => p !== undefined && (insidePath(root, p) || insidePath(p, join(root, '.git'))));
    if (protectedOp !== undefined) return deny('delete:protected', 'That removes or moves the worktree itself, or its .git, which the harness owns.');
  }

  const shaped = policy.rules.filter((r) => r.match.program === name && (r.roles === undefined || r.roles.includes(ctx.role)) && shapeMatches(r, args));
  const applying = shaped.filter((r) => conditionsHold(r, facts));
  const chosen = pick(applying);
  // A rule for exactly this command whose conditions fail is closer to what was asked than a general one that holds.
  const near = pick(shaped.filter((r) => !applying.includes(r)));
  let result: PartDecision;
  if (chosen !== undefined && (near === undefined || chosen.effect === 'deny' || specificity(near) <= specificity(chosen))) result = withCeiling(subject, chosen, ceiling, ctx.role);
  else if (near !== undefined) {
    const why = near.when?.worktree === true && !facts.inWorktree ? " It is allowed only inside the agent's worktree." : '';
    result = withCeiling(subject, { id: near.id, level: Math.max(near.level, 2) as Level, effect: 'ask', reason: `${near.reason}${why}`, writes: near.writes }, ceiling, ctx.role);
  } else result = withCeiling(subject, { id: 'default:unlisted', level: 2, effect: 'ask', reason: `${name} is not on the list of commands that run without asking.`, writes: false }, ceiling, ctx.role);

  for (const r of cmd.redirects) {
    if (!r.target.dynamic && SILENT_TARGETS.has(r.target.text)) continue;
    const path = at(r.target);
    const outside = root === undefined || path === undefined || !insidePath(path, root);
    const redirect = withCeiling(
      subject,
      outside
        ? { id: 'redirect:outside', level: 2, effect: 'ask', reason: `It writes to ${r.target.text}, which is not known to be inside the agent's worktree.`, writes: true }
        : { id: 'redirect:inside', level: 1, effect: 'allow', reason: `It writes to ${r.target.text} inside the worktree.`, writes: true },
      ceiling,
      ctx.role,
    );
    result = stricter(result, redirect);
  }
  return result;
}

function decideAction(policy: Policy, ceiling: RoleCeiling, ctx: DecideContext, action: string): PartDecision {
  const matches = policy.actions.filter((r) => (r.roles === undefined || r.roles.includes(ctx.role)) && (r.action.endsWith('*') ? action.startsWith(r.action.slice(0, -1)) : r.action === action));
  const chosen = pick(matches);
  if (chosen === undefined) return withCeiling(action, { id: 'default:unlisted-action', level: 2, effect: 'ask', reason: `${action} is not an action policy knows.`, writes: false }, ceiling, ctx.role);
  return withCeiling(action, { id: chosen.id, level: chosen.level, effect: chosen.effect, reason: chosen.reason, writes: false }, ceiling, ctx.role);
}

const summarize = (parts: PartDecision[]): PolicyDecision => {
  const top = parts.reduce(stricter);
  return { level: top.level, effect: top.effect, rule: top.rule, reason: top.reason, parts };
};

/**
 * Decides whether `role` may run a command line or take a named action. A command line is split into the
 * commands it would run and the strictest decision wins, so `git status && git push` is as strict as the push.
 * Nothing is run, and nothing is read from disk: paths are compared as text, so the caller passes real paths.
 */
export function decide(policy: Policy, input: DecideInput): PolicyDecision {
  const ceiling = policy.roles[input.role];
  const subject = input.action ?? input.command ?? '';
  if (ceiling === undefined) return summarize([part(subject, 3, 'deny', 'role:unknown', `"${input.role}" is not a role policy knows, so nothing is allowed.`)]);
  if (input.action !== undefined) return summarize([decideAction(policy, ceiling, input, input.action)]);

  const parsed = parseCommand(input.command, input.home === undefined ? {} : { home: input.home });
  if (!parsed.ok) return summarize([part(input.command, 3, 'deny', 'parse', `The command line cannot be checked: ${parsed.reason}.`)]);
  const st: State = { cwd: resolve(input.cwd) };
  return summarize(parsed.commands.map((c) => decideCommand(policy, ceiling, input, st, c)));
}
