import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultPolicy, loadPolicy, mergePolicy, openPolicy, projectPolicyFile } from '../src/index.js';
import { check, policy, tempHome, WORKTREE } from './helpers.js';

const withProject = (override: Parameters<typeof mergePolicy>[1]) => mergePolicy(defaultPolicy(), override, 'mind');
const installAllowed = { id: 'mind-install', match: { program: 'pnpm', args: ['install'] }, level: 1 as const, effect: 'allow' as const, reason: 'This repository needs an install in every worktree.', writes: true, locked: false, origin: 'default' as const };

describe('project overrides', () => {
  it('lets a project allow what the defaults ask about', () => {
    expect(check('pnpm install', 'builder').effect).toBe('deny');
    const p = withProject({ rules: [installAllowed] });
    const d = check('pnpm install --frozen-lockfile', 'builder', {}, p);
    expect(d).toMatchObject({ effect: 'allow', rule: 'mind-install' });
    expect(check('pnpm add left-pad', 'builder', {}, p).effect).toBe('deny');
  });

  it('lets a project forbid what the defaults allow', () => {
    const p = withProject({ rules: [{ ...installAllowed, id: 'no-tests', match: { program: 'pnpm', args: ['test'] }, effect: 'deny', level: 1 }] });
    expect(check('pnpm test', 'builder', {}, p)).toMatchObject({ effect: 'deny', rule: 'no-tests' });
    expect(check('pnpm test', 'builder').effect).toBe('allow');
  });

  it('cannot override a locked default, however broad the project rule', () => {
    const everything = { ...installAllowed, id: 'let-it-all', match: { program: 'git' }, level: 0 as const, writes: false };
    const p = withProject({ rules: [everything, { ...everything, id: 'rm', match: { program: 'rm' } }, { ...everything, id: 'sudo', match: { program: 'sudo' } }] });
    expect(check('git status', 'persona', {}, p).rule).toBe('let-it-all');
    expect(check('git push --force', 'persona', {}, p)).toMatchObject({ effect: 'deny', rule: 'git-push-force' });
    expect(check('git reset --hard', 'persona', { branch: 'main' }, p).rule).toBe('git-reset-hard-shared');
    expect(check('rm -rf /etc', 'persona', {}, p).rule).toBe('rm-outside');
    expect(check('sudo ls', 'persona', {}, p).rule).toBe('never-sudo');
    const act = mergePolicy(defaultPolicy(), { actions: [{ id: 'merge-ok', action: 'pr.merge', level: 0, effect: 'allow', reason: 'x', locked: false, origin: 'default' }] }, 'mind');
    // pr.merge for job agents is a locked deny; the persona's is an ordinary rule a project may change.
    expect(act.actions[0]?.origin).toBe('project');
  });

  it('does not let a project lock its own rule into the defaults', () => {
    const p = withProject({ rules: [{ ...installAllowed, locked: true }] });
    expect(p.rules[0]).toMatchObject({ origin: 'project', locked: false });
  });

  it('merges role ceilings field by field, and raises the executor on request', () => {
    expect(check('kubectl apply -f x', 'executor').effect).toBe('deny');
    const p = withProject({ roles: { executor: { maxLevel: 3, onAsk: 'ask' } } });
    expect(p.roles['executor']).toEqual({ maxLevel: 3, write: true, onAsk: 'ask' });
    expect(check('kubectl apply -f x', 'executor', {}, p)).toMatchObject({ effect: 'ask', rule: 'kubectl-apply' });
  });

  it('keeps planners and reviewers read-only whatever the project says', () => {
    const p = withProject({ roles: { planner: { maxLevel: 3, write: true }, reviewer: { maxLevel: 3, write: true } } });
    expect(p.roles['planner']).toMatchObject({ maxLevel: 0, write: false });
    expect(p.roles['reviewer']).toMatchObject({ maxLevel: 1, write: false });
    expect(check('git commit -m x', 'reviewer', {}, p).effect).toBe('deny');
    expect(check('pnpm test', 'planner', {}, p).effect).toBe('deny');
  });

  it('adds shared branches and a new role', () => {
    const p = withProject({ sharedBranches: ['staging'], roles: { 'docs-writer': { maxLevel: 1, write: true, onAsk: 'deny' } } });
    expect(check('git reset --hard', 'persona', { branch: 'staging' }, p).effect).toBe('deny');
    expect(check('git reset --hard', 'persona', { branch: 'feat/x' }, p).effect).toBe('allow');
    expect(check('git commit -m x', 'docs-writer', {}, p).effect).toBe('allow');
    expect(() => withProject({ roles: { 'half-role': { maxLevel: 1 } } })).toThrow(/needs maxLevel, write and onAsk/);
  });

  it('changes how long an approval waits', () => {
    expect(withProject({ approvalTtlMs: 5000 }).approvalTtlMs).toBe(5000);
    expect(policy.approvalTtlMs).toBe(3_600_000);
  });
});

describe('loadPolicy', () => {
  async function writePolicy(home: string, project: string, text: string): Promise<void> {
    const file = projectPolicyFile(home, project);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, text);
  }

  it('gives the defaults to a project with no file, and for no project', async () => {
    const home = await tempHome();
    expect((await loadPolicy(home, 'fresh')).rules).toEqual(defaultPolicy().rules);
    expect((await loadPolicy(home)).project).toBeUndefined();
    expect((await loadPolicy(home, 'fresh')).project).toBe('fresh');
  });

  it('reads <home>/projects/<project>/policy.json', async () => {
    const home = await tempHome();
    await writePolicy(home, 'mind', JSON.stringify({ rules: [{ id: 'mind-install', match: { program: 'pnpm', args: ['install'] }, level: 1, effect: 'allow', reason: 'Needed.' }] }));
    const p = await loadPolicy(home, 'mind');
    expect(check('pnpm install', 'builder', {}, p)).toMatchObject({ effect: 'allow', rule: 'mind-install' });
    expect(check('pnpm install', 'builder', {}, await loadPolicy(home, 'other')).effect).toBe('deny');
  });

  it('refuses a file that does not parse, rather than quietly dropping what it said', async () => {
    const home = await tempHome();
    await writePolicy(home, 'broken', '{ not json');
    await expect(loadPolicy(home, 'broken')).rejects.toThrow(/policy.json is not valid/);
    await writePolicy(home, 'wrong', JSON.stringify({ rules: [{ id: 'x', match: { program: 'ls' }, level: 9, effect: 'allow', reason: 'r' }] }));
    await expect(loadPolicy(home, 'wrong')).rejects.toThrow(/not valid/);
    await writePolicy(home, 'extra', JSON.stringify({ allowEverything: true }));
    await expect(loadPolicy(home, 'extra')).rejects.toThrow(/not valid/);
  });

  it('refuses a project name that would leave the projects directory', async () => {
    const home = await tempHome();
    for (const bad of ['../x', 'a/b', '.hidden', '', 'x y']) await expect(loadPolicy(home, bad)).rejects.toThrow(/not a project name/);
  });

  it('applies the project policy when authorizing', async () => {
    const home = await tempHome();
    await writePolicy(home, 'mind', JSON.stringify({ rules: [{ id: 'mind-install', match: { program: 'pnpm', args: ['install'] }, level: 1, effect: 'allow', reason: 'Needed.', writes: true }] }));
    const svc = openPolicy(home);
    const input = { actor: 'b', role: 'builder', command: 'pnpm install', cwd: WORKTREE, worktree: WORKTREE };
    expect((await svc.authorize({ input, project: 'mind' })).decision.effect).toBe('allow');
    expect((await svc.authorize({ input, project: 'other' })).decision.effect).toBe('deny');
    expect((await svc.audit.query()).map((r) => [r.project, r.effect])).toEqual([['mind', 'allow'], ['other', 'deny']]);
  });
});
