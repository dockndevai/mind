import { describe, expect, it } from 'vitest';
import { claudeToolRules, defaultPolicy, editRule, exactBashRule, isEvasive, isLiteral, mergePolicy } from '../src/index.js';

const policy = defaultPolicy();
const WT = '/real/work/wt';
const JOB = '/real/home/state/jobs/j1';
const extras = { jobDir: JOB, deliverables: [`${JOB}/review.md`], team: true };

const bash = (rules: string[]): string[] => rules.filter((r) => r.startsWith('Bash(')).map((r) => r.slice(5, -1));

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
    expect(bash(r.allow).sort()).toEqual(['git blame *', 'git diff *', 'git grep *', 'git log *', 'git ls-files *', 'git rev-parse *', 'git show *', 'git status *', 'git branch --show-current *', 'git check-ignore *', 'diff *', 'ffmpeg -version *', 'ffprobe *', 'find *', 'grep *', 'head *', 'javap *', 'ls *', 'pwd *', 'rg *', 'sed -n *', 'strings *', 'tail *', 'test *', 'unzip -l *', 'unzip -p *', 'wc *'].sort());
  });

  it('denies git push and the other ways to publish for a builder', () => {
    const r = claudeToolRules(policy, 'builder', WT);
    expect(r.deny).toContain('Bash(git push *)');
    expect(r.allow.some((x) => x.startsWith('Bash(git push'))).toBe(false);
    for (const c of ['git merge', 'git rebase', 'git reset', 'git checkout', 'git switch', 'gh', 'curl', 'rm', 'sudo', 'docker', 'pnpm add', 'pnpm publish', 'npm install', 'yarn add']) expect(r.deny).toContain(`Bash(${c} *)`);
    expect(r.deny).toContain('Bash(git branch -D *)');
    expect(r.deny).toContain('Bash(find * -delete)');
    expect(r.deny).toContain('Bash(git -c *)');
    expect(r.deny).toContain('Bash(git * --output=*)');
  });

  it('lets a builder install what the lockfile pins and nothing else, and a planner install nothing', () => {
    const b = claudeToolRules(policy, 'builder', WT);
    for (const c of ['npm ci', 'pnpm install --frozen-lockfile', 'yarn install --immutable']) expect(bash(b.allow)).toContain(`${c} *`);
    // The general install asks, so it is no longer denied by name: the allow for the locked form would lose to it.
    expect(b.deny).not.toContain('Bash(pnpm install *)');
    expect(b.allow).not.toContain('Bash(pnpm install *)');
    expect(b.deny).toContain('Bash(pnpm add *)');
    const planner = claudeToolRules(policy, 'planner', WT);
    expect(planner.allow.some((x) => x.includes('install') || x.startsWith('Bash(npm ci'))).toBe(false);
    expect(planner.deny).toContain('Bash(pnpm install *)');
    expect(bash(claudeToolRules(policy, 'reviewer', WT).allow)).toContain('npm ci *');
  });

  it('confines a builder\'s edits to its worktree and its bus, minus the worktree\'s .git', () => {
    const r = claudeToolRules(policy, 'builder', WT, { jobDir: JOB, deliverables: [], team: true });
    expect(r.tools).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash']);
    expect(r.allow.filter((x) => x.startsWith('Edit('))).toEqual(['Edit(//real/work/wt/**)', 'Edit(//real/home/state/jobs/j1/a2a/**)']);
    expect(r.deny.filter((x) => x.startsWith('Edit('))).toEqual([...['job.json', 'notes.md', 'agents/**', 'logs/**'].map((f) => `Edit(/${JOB}/${f})`), 'Edit(//real/work/wt/.git)', 'Edit(//real/work/wt/.git/**)']);
  });

  it('leaves a read-only role no .git rule, since it may not edit the worktree at all', () => {
    const r = claudeToolRules(policy, 'reviewer', WT, { jobDir: JOB, deliverables: [`${JOB}/review.md`] });
    expect(r.allow).not.toContain('Edit(//real/work/wt/**)');
    expect(r.deny.filter((x) => x.includes('.git'))).toEqual([]);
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

describe('commands the user approved for one job', () => {
  const grants = ['pnpm add left-pad'];

  it('adds an exact allow rule and lifts the deny an ask rule wrote for it', () => {
    const before = claudeToolRules(policy, 'builder', WT);
    expect(before.deny).toContain('Bash(pnpm add *)');
    const after = claudeToolRules(policy, 'builder', WT, { grants });
    expect(after.allow).toContain('Bash(pnpm add left-pad)');
    expect(after.deny).not.toContain('Bash(pnpm add *)');
    // The rest of the policy is untouched: nothing else about the role changed.
    expect(after.deny.filter((d) => d !== 'Bash(pnpm add *)')).toEqual(before.deny.filter((d) => d !== 'Bash(pnpm add *)'));
    expect(after.allow.filter((a) => a !== 'Bash(pnpm add left-pad)')).toEqual(before.allow);
  });

  it('grants each command of a chain and the whole line', () => {
    const r = claudeToolRules(policy, 'builder', WT, { grants: ['pnpm add left-pad && pnpm test'] });
    expect(r.allow).toEqual(expect.arrayContaining(['Bash(pnpm add left-pad && pnpm test)', 'Bash(pnpm add left-pad)', 'Bash(pnpm test)']));
  });

  it('states the command as typed, and says when it cannot be stated exactly', () => {
    expect(exactBashRule("perl -e 'print 42'")).toBe("Bash(perl -e 'print 42')");
    expect(isLiteral('pnpm add left-pad')).toBe(true);
    for (const c of ['rm *.log', 'echo (hi)', 'echo a\\b']) expect(isLiteral(c), c).toBe(false);
  });

  it('never lifts a deny that is a deny, whatever the user approved', () => {
    const r = claudeToolRules(policy, 'builder', WT, { grants: ['git push --force origin main', 'sudo ls'] });
    expect(r.deny).toContain('Bash(sudo *)');
    expect(r.deny).toContain('Bash(git push *)');
  });
});

describe('isEvasive', () => {
  it('recognises the forms a job agent is never offered', () => {
    for (const c of ['git -c core.x=1 status', 'sh -c "pnpm add x"', 'bash script.sh', 'eval "$X"', 'ls | sh']) expect(isEvasive(c), c).toBe(true);
    for (const c of ['pnpm add left-pad', 'npm install lodash']) expect(isEvasive(c), c).toBe(false);
  });
});
