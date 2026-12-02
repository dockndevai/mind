import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { approvalId, openApprovals, openAudit, type ApprovalRequest } from '../src/index.js';
import { tempHome } from './helpers.js';

const req: ApprovalRequest = { actor: 'persona', role: 'persona', jobId: 'j1', project: 'mind', action: 'git push origin feat/x', level: 3, rule: 'git-push', reason: 'Publishes commits to a remote.' };

async function setup(ttlMs = 60_000) {
  const dir = join(await tempHome(), 'state');
  let now = new Date('2026-12-02T10:00:00Z');
  const audit = openAudit(dir, () => now);
  const approvals = openApprovals(dir, audit, { now: () => now, ttlMs });
  return { dir, audit, approvals, advance: (ms: number) => void (now = new Date(now.getTime() + ms)) };
}

describe('approvals', () => {
  it('stores a request with a stable id, one sentence of context and one question', async () => {
    const { approvals, dir } = await setup();
    const a = await approvals.request(req);
    expect(a.id).toBe(approvalId(req));
    expect(a.id).toMatch(/^ap_[0-9a-f]{8}$/);
    expect(a.status).toBe('pending');
    expect(a.context).toBe('The persona on job j1 wants to run "git push origin feat/x", which is consequential level (Publishes commits to a remote).');
    expect(a.context.split(/[.?!]\s/).length).toBe(1);
    expect(a.question).toBe('Should it go ahead?');
    expect(a.expiresAt).toBe('2026-12-02T10:01:00.000Z');
    expect(await readdir(join(dir, 'approvals'))).toEqual([`${a.id}.json`]);
    expect(JSON.parse(await readFile(join(dir, 'approvals', `${a.id}.json`), 'utf8')).action).toBe('git push origin feat/x');
  });

  it('returns the waiting request when the same thing is asked again', async () => {
    const { approvals, advance } = await setup();
    const first = await approvals.request(req);
    advance(1000);
    const second = await approvals.request(req);
    expect(second).toEqual(first);
    expect(await approvals.list()).toHaveLength(1);
    expect(approvalId({ ...req, action: 'git push origin other' })).not.toBe(first.id);
  });

  it.each(['approve', 'yes', 'ok', 'Yes', ' OK ', 'approve.', 'Yes!'])('%j resolves to allow', async (answer) => {
    const { approvals, audit } = await setup();
    const a = await approvals.request(req);
    const done = await approvals.resolve(a.id, answer);
    expect(done).toMatchObject({ status: 'approved', answer });
    expect((await audit.query({ effect: 'allow' }))[0]).toMatchObject({ actor: 'user', action: req.action, rule: 'approval:answered', jobId: 'j1' });
  });

  it.each(['no', 'nope', 'deny', 'yes but not now', 'maybe', 'approved', '', 'go', 'lgtm'])('%j resolves to deny', async (answer) => {
    const { approvals, audit } = await setup();
    const a = await approvals.request(req);
    expect((await approvals.resolve(a.id, answer)).status).toBe('denied');
    expect((await audit.query({ effect: 'deny' })).length).toBe(1);
  });

  it('keeps the first answer', async () => {
    const { approvals, audit } = await setup();
    const a = await approvals.request(req);
    await approvals.resolve(a.id, 'yes');
    const again = await approvals.resolve(a.id, 'no');
    expect(again.status).toBe('approved');
    expect((await audit.query()).length).toBe(1);
  });

  it('expires an unanswered request to a no, once, and records it', async () => {
    const { approvals, audit, advance } = await setup(60_000);
    const a = await approvals.request(req);
    advance(59_000);
    expect((await approvals.pending()).map((x) => x.id)).toEqual([a.id]);
    advance(2_000);
    expect(await approvals.pending()).toEqual([]);
    expect((await approvals.get(a.id))?.status).toBe('expired');
    const late = await approvals.resolve(a.id, 'yes');
    expect(late.status).toBe('expired');
    await approvals.list();
    const records = await audit.query();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ effect: 'deny', rule: 'approval:expired', actor: 'policy' });
  });

  it('asks again after an answer or an expiry', async () => {
    const { approvals, advance } = await setup(1000);
    const a = await approvals.request(req);
    advance(2000);
    const b = await approvals.request(req);
    expect(b.id).toBe(a.id);
    expect(b.status).toBe('pending');
    await approvals.resolve(b.id, 'no');
    expect((await approvals.request(req)).status).toBe('pending');
  });

  it('refuses to resolve a request that does not exist, and lists nothing before the first', async () => {
    const { approvals } = await setup();
    await expect(approvals.resolve('ap_00000000', 'yes')).rejects.toThrow(/No approval request/);
    expect(await approvals.list()).toEqual([]);
  });

  it('lists oldest first', async () => {
    const { approvals, advance } = await setup();
    const a = await approvals.request(req);
    advance(1000);
    const b = await approvals.request({ ...req, action: 'terraform apply' });
    expect((await approvals.list()).map((x) => x.id)).toEqual([a.id, b.id]);
  });
});
