import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openPolicy } from '@openclaw-mind/policy';
import { describe, expect, it } from 'vitest';
import { parseSince, runAnswer, runApprovals, runAudit, runPolicy, type PolicyOptions } from '../src/commands/policy.js';

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-policy-')));
  const home = join(root, 'home');
  const out: string[] = [];
  const print = (l: string): void => void out.push(l);
  const base: PolicyOptions = { home, action: 'check', args: [], role: undefined, project: undefined, cwd: root, worktree: undefined, branch: undefined, actor: undefined, job: undefined };
  const policy = (o: Partial<PolicyOptions>): Promise<number> => runPolicy({ ...base, ...o }, print);
  return { root, home, out, print, policy };
}

describe('mind policy check', () => {
  it('prints the decision, the rule and a reason, and exits by the decision', async () => {
    const { policy, out } = await setup();
    expect(await policy({ args: ['git status'], role: 'builder' })).toBe(0);
    expect(out[0]).toBe('ALLOW  level 0 read  rule git-status');
    out.length = 0;
    expect(await policy({ args: ['git push --force origin main'] })).toBe(1);
    expect(out.join('\n')).toMatch(/^DENY {2}level 3 consequential {2}rule git-push-force\n {2}A forced push/);
    out.length = 0;
    expect(await policy({ args: ['git push origin feat'] })).toBe(3);
    expect(out[0]).toBe('ASK  level 3 consequential  rule git-push');
  });

  it('lists each command of a chain', async () => {
    const { policy, out } = await setup();
    await policy({ args: ['git status && rm -rf /etc'], role: 'builder' });
    expect(out.join('\n')).toMatch(/commands:\n\s+allow\s+git status {2}\(git-status\)\n\s+deny\s+rm -rf \/etc {2}\(rm-outside\)/);
  });

  it('reads the worktree and branch from the options', async () => {
    const { policy, out, root } = await setup();
    expect(await policy({ args: ['rm -rf build'], role: 'builder' })).toBe(0);
    expect(await policy({ args: ['rm -rf build'], role: 'builder', cwd: dirname(root), worktree: root })).toBe(1);
    expect(await policy({ args: ['git reset --hard'], branch: 'main' })).toBe(1);
    expect(await policy({ args: ['git reset --hard'], branch: 'feat/x' })).toBe(0);
    expect(out.length).toBeGreaterThan(0);
  });

  it('applies a project\'s policy.json', async () => {
    const { policy, home } = await setup();
    await mkdir(join(home, 'projects', 'mind'), { recursive: true });
    await writeFile(join(home, 'projects', 'mind', 'policy.json'), JSON.stringify({ rules: [{ id: 'mind-install', match: { program: 'pnpm', args: ['install'] }, level: 1, effect: 'allow', reason: 'Needed.', writes: true }] }));
    expect(await policy({ args: ['pnpm install'], role: 'builder' })).toBe(1);
    expect(await policy({ args: ['pnpm install'], role: 'builder', project: 'mind' })).toBe(0);
  });

  it('is a dry run: nothing is recorded', async () => {
    const { policy, home } = await setup();
    await policy({ args: ['git push origin x'] });
    expect(await openPolicy(home).audit.query()).toEqual([]);
    expect(await (await openPolicy(home).approvals()).pending()).toEqual([]);
  });

  it('shows usage for an empty command and for an unknown action', async () => {
    const { policy, out } = await setup();
    expect(await policy({ args: [] })).toBe(2);
    expect(await policy({ action: 'nope' })).toBe(2);
    expect(await policy({ action: undefined })).toBe(0);
    expect(out.join('\n')).toContain('mind policy check');
  });
});

describe('mind policy show', () => {
  it('prints roles, rules and the OpenClaw allowlist with what it cannot say', async () => {
    const { policy, out } = await setup();
    expect(await policy({ action: 'show' })).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(/builder\s+level 1\s+writes\s+ask -> deny/);
    expect(text).toMatch(/planner\s+level 0\s+read-only/);
    expect(text).toContain('(git-push-force)');
    expect(text).toContain('/opt/homebrew/bin/pnpm');
    expect(text).toMatch(/git: A pattern for git allows every use of it/);
  });
});

describe('approvals, approve, deny and audit', () => {
  it('walks a request from ask to answer and leaves a trail', async () => {
    const { home, out, print } = await setup();
    const svc = openPolicy(home);
    const input = { actor: 'persona', role: 'persona', cwd: home, worktree: home, command: 'git push origin feat/x' };
    const { approval } = await svc.authorize({ input, jobId: 'j1', project: 'mind' });
    expect(approval).toBeDefined();
    const id = approval?.id ?? '';

    expect(await runApprovals({ home }, print)).toBe(0);
    expect(out.join('\n')).toContain(id);
    expect(out.join('\n')).toContain('Should it go ahead?');
    expect(out.join('\n')).toContain(`mind approve ${id}`);

    out.length = 0;
    expect(await runAnswer({ home, id, answer: 'approve' }, print)).toBe(0);
    expect(out).toEqual([`${id}: approved`]);
    out.length = 0;
    await runApprovals({ home }, print);
    expect(out).toEqual(['No approvals are waiting.']);

    out.length = 0;
    expect(await runAnswer({ home, id, answer: 'deny' }, print)).toBe(0);
    expect(out[0]).toMatch(/already answered "approve"/);

    out.length = 0;
    await runAudit({ home, job: 'j1', since: '1d', actor: undefined, effect: undefined }, print);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/ask\s+L3\s+persona\s+job j1\s+\[mind\]\s+git push origin feat\/x\s+\(git-push\)/);
    expect(out[1]).toMatch(/allow\s+L3\s+persona\/user\s+job j1.*\(approval:answered\)/);
  });

  it('denies from the terminal', async () => {
    const { home, out, print } = await setup();
    const { approval } = await openPolicy(home).authorize({ input: { actor: 'p', role: 'persona', cwd: home, command: 'terraform apply' } });
    expect(await runAnswer({ home, id: approval?.id, answer: 'deny' }, print)).toBe(1);
    expect(out[0]).toMatch(/: denied$/);
  });

  it('explains a missing id and an unknown request', async () => {
    const { home, out, print } = await setup();
    expect(await runAnswer({ home, id: undefined, answer: 'approve' }, print)).toBe(2);
    expect(out[0]).toContain('mind approve <approval id>');
    await expect(runAnswer({ home, id: 'ap_00000000', answer: 'approve' }, print)).rejects.toThrow(/No approval request/);
  });

  it('filters the audit and rejects a bad filter', async () => {
    const { home, out, print } = await setup();
    const svc = openPolicy(home);
    const base = { cwd: home, worktree: home };
    await svc.authorize({ input: { ...base, actor: 'b', role: 'builder', command: 'git status' }, jobId: 'j1' });
    await svc.authorize({ input: { ...base, actor: 'b', role: 'builder', command: 'git push' }, jobId: 'j2' });
    await runAudit({ home, job: undefined, since: undefined, actor: undefined, effect: 'deny' }, print);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/deny\s+L3\s+builder\/b\s+job j2\s+git push/);
    out.length = 0;
    expect(await runAudit({ home, job: undefined, since: undefined, actor: undefined, effect: 'maybe' }, print)).toBe(2);
    out.length = 0;
    await runAudit({ home, job: 'nobody', since: undefined, actor: undefined, effect: undefined }, print);
    expect(out).toEqual(['No decisions match.']);
  });

  it('parses --since', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(parseSince('30m', now).toISOString()).toBe('2026-12-02T11:30:00.000Z');
    expect(parseSince('1d', now).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect(parseSince('2w', now).toISOString()).toBe('2026-11-18T12:00:00.000Z');
    expect(parseSince('2026-12-01', now).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(() => parseSince('soon', now)).toThrow(/--since must be/);
  });
});
