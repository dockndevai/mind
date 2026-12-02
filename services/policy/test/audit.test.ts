import { appendFile, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { openAudit, openPolicy } from '../src/index.js';
import { tempHome, WORKTREE } from './helpers.js';
import { join } from 'node:path';

const rec = (over: Partial<Parameters<ReturnType<typeof openAudit>['append']>[0]> = {}) => ({
  actor: 'builder',
  role: 'builder',
  action: 'git status',
  level: 0 as const,
  effect: 'allow' as const,
  rule: 'git-status',
  reason: 'Reads the repository.',
  ...over,
});

describe('audit', () => {
  it('appends one line per record with a timestamp, and reads them back', async () => {
    const dir = join(await tempHome(), 'state');
    const audit = openAudit(dir, () => new Date('2026-12-02T10:00:00Z'));
    await audit.append(rec());
    await audit.append(rec({ action: 'git push', effect: 'deny', level: 3, rule: 'ceiling:level', jobId: 'j1', project: 'mind' }));
    const lines = (await readFile(audit.file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] as string)).toMatchObject({ ts: '2026-12-02T10:00:00.000Z', action: 'git push', jobId: 'j1', project: 'mind' });
  });

  it('queries by actor, job, effect and time', async () => {
    const dir = join(await tempHome(), 'state');
    let t = new Date('2026-12-01T00:00:00Z');
    const audit = openAudit(dir, () => t);
    await audit.append(rec({ actor: 'builder', jobId: 'j1' }));
    t = new Date('2026-12-02T00:00:00Z');
    await audit.append(rec({ actor: 'persona', role: 'persona', jobId: 'j2', effect: 'ask', level: 3 }));
    await audit.append(rec({ actor: 'builder', jobId: 'j2', effect: 'deny', level: 3 }));
    expect((await audit.query()).length).toBe(3);
    expect((await audit.query({ actor: 'builder' })).length).toBe(2);
    expect((await audit.query({ jobId: 'j2' })).length).toBe(2);
    expect((await audit.query({ effect: 'ask' })).map((r) => r.actor)).toEqual(['persona']);
    expect((await audit.query({ since: '2026-12-01T12:00:00Z' })).length).toBe(2);
    expect((await audit.query({ since: new Date('2026-12-03T00:00:00Z') })).length).toBe(0);
    expect((await audit.query({ actor: 'builder', jobId: 'j2', effect: 'deny' })).length).toBe(1);
    await expect(audit.query({ since: 'yesterday-ish' })).rejects.toThrow(/not a time/);
  });

  it('skips a damaged line and reports it', async () => {
    const audit = openAudit(join(await tempHome(), 'state'));
    await audit.append(rec());
    await appendFile(audit.file, 'not json\n');
    await audit.append(rec());
    expect((await audit.query()).length).toBe(2);
    expect((await audit.read()).malformed).toEqual([{ line: 2, reason: 'not valid JSON' }]);
  });

  it('keeps every line whole when many decisions are written at once', async () => {
    const audit = openAudit(join(await tempHome(), 'state'));
    await Promise.all(Array.from({ length: 50 }, (_, i) => audit.append(rec({ action: `git log -${i}` }))));
    const { records, malformed } = await audit.read();
    expect(records).toHaveLength(50);
    expect(malformed).toEqual([]);
  });
});

describe('authorize', () => {
  it('records every decision, whatever the answer', async () => {
    const home = await tempHome();
    const policy = openPolicy(home);
    const base = { cwd: WORKTREE, worktree: WORKTREE };
    await policy.authorize({ input: { ...base, actor: 'b1', role: 'builder', command: 'git status' }, jobId: 'j1' });
    await policy.authorize({ input: { ...base, actor: 'b1', role: 'builder', command: 'git push --force' }, jobId: 'j1' });
    await policy.authorize({ input: { ...base, actor: 'p', role: 'persona', command: 'git push origin x' } });
    await policy.authorize({ input: { ...base, actor: 'p', role: 'persona', command: 'echo "x' } });
    const all = await policy.audit.query();
    expect(all.map((r) => [r.action, r.effect, r.rule])).toEqual([
      ['git status', 'allow', 'git-status'],
      ['git push --force', 'deny', 'git-push-force'],
      ['git push origin x', 'ask', 'git-push'],
      ['echo "x', 'deny', 'parse'],
    ]);
    expect(all[0]).toMatchObject({ actor: 'b1', role: 'builder', jobId: 'j1' });
  });

  it('files an approval request for an ask and not for anything else', async () => {
    const policy = openPolicy(await tempHome());
    const base = { cwd: WORKTREE, worktree: WORKTREE, actor: 'p', role: 'persona' };
    const allowed = await policy.authorize({ input: { ...base, command: 'git status' } });
    const asked = await policy.authorize({ input: { ...base, command: 'git push origin x' } });
    const denied = await policy.authorize({ input: { ...base, command: 'git push -f' } });
    expect([allowed.approval, denied.approval]).toEqual([undefined, undefined]);
    expect(asked.approval).toMatchObject({ status: 'pending', action: 'git push origin x' });
    expect(((await (await policy.approvals()).pending())).map((a) => a.id)).toEqual([asked.approval?.id]);
  });

  it('decides for a named action too', async () => {
    const policy = openPolicy(await tempHome());
    const out = await policy.authorize({ input: { actor: 'b', role: 'builder', cwd: WORKTREE, action: 'pr.merge' }, jobId: 'j9' });
    expect(out.decision).toMatchObject({ effect: 'deny', rule: 'action-merge-job' });
    expect((await policy.audit.query({ jobId: 'j9' }))[0]?.action).toBe('pr.merge');
  });
});
