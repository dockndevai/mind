import { describe, expect, it } from 'vitest';
import { toolScope } from '../../harness/src/tools.js';
import { claudeToolRules, defaultPolicy, editRule, JOB_ROLES, mergePolicy, type ToolRules } from '../src/index.js';

const policy = defaultPolicy();
const WT = '/real/work/wt';
const JOB = '/real/home/state/jobs/j1';
const extras = { jobDir: JOB, deliverables: [`${JOB}/review.md`], team: true };

const bash = (rules: string[]): string[] => rules.filter((r) => r.startsWith('Bash(')).map((r) => r.slice(5, -1));
const words = (pattern: string): string[] => pattern.replace(/ \*$/, '').split(' ');
/** Whether `outer`'s words begin `inner`'s words. */
const startsWith = (outer: string[], inner: string[]): boolean => inner.every((w, i) => outer[i] === w);

describe('claudeToolRules', () => {
  it('gives a reviewer no tool that writes, and no rule that edits the worktree', () => {
    const r = claudeToolRules(policy, 'reviewer', WT);
    expect(r.tools).toEqual(['Read', 'Glob', 'Grep', 'Bash']);
    expect([...r.allow, ...r.deny].filter((x) => x.startsWith('Edit('))).toEqual([]);
    expect(r.allow).not.toContain('Write');
    expect(bash(r.allow)).toContain('pnpm test *');
    expect(bash(r.allow)).not.toContain('git commit *');
    expect(bash(r.allow)).not.toContain('git add *');
  });

  it('lets a reviewer write only its own deliverable', () => {
    const r = claudeToolRules(policy, 'reviewer', WT, extras);
    expect(r.tools).toContain('Write');
    expect(r.tools).not.toContain('Edit');
    expect(r.allow.filter((x) => x.startsWith('Edit('))).toEqual([editRule(`${JOB}/review.md`), editRule(`${JOB}/a2a/**`)]);
  });

  it('keeps a planner to reading', () => {
    const r = claudeToolRules(policy, 'planner', WT);
    expect(bash(r.allow).sort()).toEqual(['git blame *', 'git diff *', 'git grep *', 'git log *', 'git ls-files *', 'git rev-parse *', 'git show *', 'git status *', 'git branch --show-current *', 'diff *', 'find *', 'grep *', 'head *', 'ls *', 'pwd *', 'rg *', 'tail *', 'wc *'].sort());
  });

  it('denies git push and the other ways to publish for a builder', () => {
    const r = claudeToolRules(policy, 'builder', WT);
    expect(r.deny).toContain('Bash(git push *)');
    expect(r.allow.some((x) => x.startsWith('Bash(git push'))).toBe(false);
    for (const c of ['git merge', 'git rebase', 'git reset', 'git checkout', 'git switch', 'gh', 'curl', 'rm', 'sudo', 'docker', 'pnpm install', 'pnpm publish']) expect(r.deny).toContain(`Bash(${c} *)`);
    expect(r.deny).toContain('Bash(git branch -D *)');
    expect(r.deny).toContain('Bash(find * -delete)');
    expect(r.deny).toContain('Bash(git -c *)');
    expect(r.deny).toContain('Bash(git * --output=*)');
  });

  it('confines a builder\'s edits to its worktree and its bus', () => {
    const r = claudeToolRules(policy, 'builder', WT, { jobDir: JOB, deliverables: [], team: true });
    expect(r.tools).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash']);
    expect(r.allow.filter((x) => x.startsWith('Edit('))).toEqual(['Edit(//real/work/wt/**)', 'Edit(//real/home/state/jobs/j1/a2a/**)']);
    expect(r.deny.filter((x) => x.startsWith('Edit('))).toEqual(['job.json', 'notes.md', 'agents/**', 'logs/**'].map((f) => `Edit(/${JOB}/${f})`));
  });

  it('leaves out an allow it cannot state exactly, and never writes a wildcard allow', () => {
    const r = claudeToolRules(policy, 'builder', WT);
    expect(bash(r.allow)).not.toContain('rm *');
    expect(bash(r.allow)).not.toContain('mkdir *');
    expect(bash(r.allow)).not.toContain('git reset *');
    expect(bash(r.allow)).not.toContain('cd *');
    expect(bash(r.allow).filter((p) => p.replace(/ \*$/, '').includes('*'))).toEqual([]);
  });

  it('rejects a role it does not know', () => {
    expect(() => claudeToolRules(policy, 'hacker', WT)).toThrow(/not a role/);
  });

  it('follows a project that raises the executor', () => {
    const p = mergePolicy(policy, { roles: { executor: { maxLevel: 3, onAsk: 'ask' } } }, 'ops');
    const r = claudeToolRules(p, 'executor', WT);
    expect(r.deny).not.toContain('Bash(kubectl apply *)');
    expect(r.allow).not.toContain('Bash(kubectl apply *)');
    expect(claudeToolRules(policy, 'executor', WT).deny).toContain('Bash(kubectl apply *)');
  });
});

describe('claudeToolRules against what the harness gives today', () => {
  const scope = (role: string) => toolScope({ role, worktree: WT, jobDir: JOB, deliverables: [`${JOB}/review.md`], team: true });

  it.each(JOB_ROLES.filter((r) => r !== 'watcher'))('%s: allows nothing the harness does not, and denies everything it denies', (role) => {
    const harness = scope(role);
    const mine: ToolRules = claudeToolRules(policy, role, WT, extras);
    const harnessAllow = bash(harness.allow).map((p) => words(p));
    for (const p of bash(mine.allow)) {
      expect(harnessAllow.some((h) => startsWith(words(p), h)), `${role}: Bash(${p}) is wider than the harness allows`).toBe(true);
    }
    const mineDeny = bash(mine.deny).map((p) => words(p));
    for (const d of bash(harness.deny)) {
      expect(mineDeny.some((m) => startsWith(words(d), m)), `${role}: the harness denies Bash(${d}) and the policy does not`).toBe(true);
    }
    expect(mine.allow.filter((x) => x.startsWith('Edit(') && !harness.allow.includes(x)), `${role}: Edit allow beyond the harness`).toEqual([]);
    for (const d of harness.deny.filter((x) => x.startsWith('Edit('))) expect(mine.deny).toContain(d);
    expect(mine.tools.every((t) => harness.tools.includes(t))).toBe(true);
  });
});
