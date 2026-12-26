import type { AgentRecord, Job, LedgerEntry } from '@openclaw-mind/contracts';
import { openJobs } from '@openclaw-mind/harness';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SHOP = '/work/shop';
export const BLOG = '/work/blog';

export const agent = (over: Partial<AgentRecord> & Pick<AgentRecord, 'id'>): AgentRecord => ({
  role: over.id, kind: 'phase', phase: 'build', tier: 'mid', model: 'm', scope: 'phase', skills: [], skillsUsed: [], resident: false, status: 'done', attempts: 1, branch: 'b', worktree: 'w', ...over,
});

export const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, type: 'feature', project: 'shop', title: `Title of ${id}`, tags: [], phase: 'done', planRounds: 1, planRejections: 0, planFirst: false, runner: 'claude', repo: SHOP, baseRef: 'abc',
  createdAt: '2026-11-10T08:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z', agents: [], history: [], ...over,
});

export const ledger = (jobId: string, over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  ts: '2026-11-10T09:00:00.000Z', job: jobId, project: 'shop', type: 'feature', outcome: 'completed', planRounds: 1, role: 'builder', kind: 'phase', model: 'm', skills: [], scope: 'phase', outputLines: 3, skillsUsed: [], ...over,
});

const write = async (home: string, rel: string, value: unknown): Promise<void> => {
  const file = join(home, rel);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};
export const writeLines = (home: string, rel: string, values: readonly unknown[]): Promise<void> => write(home, rel, `${values.map((v) => JSON.stringify(v)).join('\n')}\n`);
export { write };

/**
 * A small MIND home with every source the graph reads: a project with two repositories, five jobs (one parked, one failed, one
 * with a fix issue), a resident, a library skill, routing, a decision, both kinds of lesson, a triage item, a schedule that
 * created a job, an approval and a machine scan. No real state, no secrets.
 */
export async function fixtureHome(): Promise<string> {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-graph-'))), 'mind-home');
  await mkdir(join(home, 'agents', 'ada', 'memory'), { recursive: true });
  await write(home, 'mind.config.json', { mindVersion: '0.1.0', answers: { mindHome: home, mcp: 'none' }, orchestrators: [{ id: 'ada', name: 'Ada', role: 'general work', channel: 'none' }], applied: [], restore: {} });
  await write(home, 'projects/shop/project.json', { repos: [SHOP] });
  await write(home, 'projects/blog/project.json', { repos: [BLOG], maxActiveJobs: 2 });

  const jobs = openJobs(home);
  await jobs.create(job('j1', { title: 'Add checkout coupon codes', orchestrator: 'ada', issue: 'https://github.com/acme/shop/issues/7', tags: ['api'], createdAt: '2026-11-10T08:00:00.000Z', agents: [agent({ id: 'planner', phase: 'plan', skills: ['typescript'], costUsd: 1 }), agent({ id: 'builder', skills: ['typescript', 'testing'], skillsUsed: ['tdd'], costUsd: 2.5 })] }));
  await jobs.create(job('j2', { title: 'Add checkout discount codes', createdAt: '2026-11-20T08:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z', history: [
    { at: '2026-11-20T09:00:00.000Z', from: 'review', to: 'build', event: 'verify_failed', note: 'verify round 1: "pnpm test" exited with code 1', detail: 'Error: rounding is off by one' },
    { at: '2026-11-20T09:20:00.000Z', from: 'build', to: 'review', event: 'outputs_ok', detail: 'commits: Round half up' },
  ], agents: [agent({ id: 'builder', skills: ['typescript'], costUsd: 3 })] }));
  await jobs.create(job('j3', { title: 'Review blog theme', type: 'review', project: 'blog', repo: BLOG, phase: 'cancelled', createdAt: '2026-10-01T08:00:00.000Z', agents: [agent({ id: 'executor', skills: ['design'] })] }));
  await jobs.create(job('j4', { title: 'Migrate payments to the new gateway', phase: 'need_human', createdAt: '2026-12-01T08:00:00.000Z', park: { from: 'build', kind: 'awaiting_approval', reason: 'the builder wants to run a command', missing: [], approvals: [{ id: 'ap_1a2b3c4d', command: 'npm publish', grants: [], status: 'pending' }] } }));
  await jobs.create(job('j5', { title: 'Cleanup shop fixtures', type: 'cleanup', createdAt: '2026-11-25T08:00:00.000Z', updatedAt: '2026-11-25T08:30:00.000Z' }));
  await jobs.create(job('j6', { title: 'Remote shop job', worker: 'mac2', createdAt: '2026-11-26T08:00:00.000Z', phase: 'build' }));

  await writeLines(home, 'state/ledger.jsonl', [
    ledger('j1', { skills: ['typescript'], skillsUsed: ['tdd'] }),
    ledger('j2', { outcome: 'failed', skills: ['typescript'] }),
    ledger('j3', { project: 'blog', type: 'review', outcome: 'escalated', skills: ['design'] }),
    ledger('gone', { outcome: 'failed', skills: ['typescript'] }),
  ]);
  await writeLines(home, 'state/routing.jsonl', [
    { at: '2026-11-10T07:55:00.000Z', orchestrator: 'ada', kind: 'repo-change', task: 'add coupons to checkout', lane: 'job', model: 'sonnet', outcome: 'worked', corrected: false, jobId: 'j1' },
    { at: '2026-11-12T10:00:00.000Z', orchestrator: 'ada', kind: 'research', task: 'compare gateways', lane: 'helper', model: 'haiku', outcome: 'partial', corrected: true },
  ]);
  await writeLines(home, 'state/decisions.jsonl', [
    { id: 'd_aa11bb22', ts: '2026-11-11T10:00:00.000Z', title: 'Use stripe', decision: 'Stripe is the gateway', rationale: 'fees', project: 'shop' },
    { id: 'd_cc33dd44', ts: '2026-11-15T10:00:00.000Z', title: 'Use adyen', decision: 'Adyen is the gateway', rationale: 'fees', project: 'shop', supersedes: 'd_aa11bb22' },
  ]);
  await write(home, 'state/lessons.json', [{ text: 'Never push without asking', addedAt: '2026-11-01T10:00:00.000Z' }]);
  await write(
    home,
    'agents/ada/memory/lessons.md',
    ['# Lessons', '', '- Checkout work on shop needs the coupon tests first | evidence: j1, j2, route:2026-11-10T07:55:00.000Z | first seen: 2026-11-16 | confidence: high | about: project:shop, repo:/work/shop, skill:typescript', '- Plain old lesson without about | evidence: j3 | first seen: 2026-11-17 | confidence: low', ''].join('\n'),
  );
  await write(home, 'state/roster.json', { residents: [{ id: 'rosa', name: 'Rosa', role: 'backend engineer', persona: '/x/PERSONA.md', skills: ['typescript', 'sql'], equipped: ['tdd'], tier: 'mid', workspace: '/x/workspace', movedInAt: '2026-10-05T09:00:00.000Z', kind: 'resident' }] });
  await write(home, 'skills/index.json', { skills: [{ name: 'tdd', version: 2, acceptedAt: '2026-10-20T09:00:00.000Z', fromProposal: 'abcdef012345' }] });
  await write(home, 'state/machine/repos.json', {
    version: 1,
    scannedAt: '2026-12-02T06:00:00.000Z',
    roots: ['/work'],
    maxDepth: 4,
    unreadable: 0,
    truncated: false,
    repos: [
      { path: SHOP, name: 'shop', kind: 'repo', remote: 'https://github.com/acme/shop.git', remoteName: 'acme/shop', branch: 'main', dirty: false, lastCommitAt: '2026-12-01T12:00:00.000Z', project: 'shop' },
      { path: BLOG, name: 'blog', kind: 'repo', branch: 'main', project: 'blog' },
      { path: '/work/unused', name: 'unused', kind: 'repo', branch: 'main' },
      { path: '/work/shop-wt', name: 'shop-wt', kind: 'worktree', mainCheckout: SHOP },
    ],
  });
  await write(home, 'state/workers/mac2/worker.json', { id: 'mac2', createdAt: '2026-11-01T09:00:00.000Z', tokenHash: 'a'.repeat(64), info: { platform: 'darwin', node: '24.1.0', mindVersion: '0.1.0' } });
  await write(home, 'state/triage/queue.json', {
    next: 2,
    items: [{ id: 'T1', repo: 'acme/shop', number: 7, url: 'https://github.com/acme/shop/issues/7', title: 'Coupons are ignored', classification: { type: 'bug', severity: 'high', area: 'checkout', summary: 'Coupon codes do nothing', suggestedLabels: [], fixable: true }, status: 'fixing', jobId: 'j1', excerpt: '', issueUpdatedAt: '2026-11-09T10:00:00.000Z', triagedAt: '2026-11-09T11:00:00.000Z', announced: true }],
  });
  await write(home, 'state/schedules.json', [{ id: 'weekly-cleanup', title: 'Weekly cleanup', cadence: 'weekly mon 09:00', action: { kind: 'job', jobType: 'cleanup', repo: SHOP, brief: 'Tidy the fixtures' }, enabled: true, owner: 'ada', createdAt: '2026-11-01T09:00:00.000Z', createdBy: 'ada' }]);
  await writeLines(home, 'state/schedules/runs.jsonl', [{ scheduleId: 'weekly-cleanup', slot: '2026-11-25T09:00:00.000Z', startedAt: '2026-11-25T09:00:05.000Z', outcome: 'started', detail: 'started job j5', jobId: 'j5' }]);
  await write(home, 'state/approvals/ap_1a2b3c4d.json', {
    id: 'ap_1a2b3c4d', ts: '2026-12-01T09:00:00.000Z', expiresAt: '2026-12-02T09:00:00.000Z', status: 'pending', actor: 'builder', role: 'builder', jobId: 'j4', project: 'shop', action: 'npm publish', level: 3, rule: 'publish', reason: 'publishing is outward-facing', context: 'The builder wants to run "npm publish".', question: 'Should it go ahead?',
  });
  return home;
}
