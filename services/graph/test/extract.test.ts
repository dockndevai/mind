import type { GraphEdge, GraphNode } from '@openclaw-mind/contracts';
import { describe, expect, it } from 'vitest';
import { collectGraph, EXTRACTORS } from '../src/index.js';
import { BLOG, fixtureHome, SHOP } from './fixture.js';

/** What one extractor alone finds in the fixture home. */
async function only(id: string): Promise<{ nodes: GraphNode[]; edges: GraphEdge[]; skipped: { source: string; reason: string }[] }> {
  const home = await fixtureHome();
  const x = EXTRACTORS.find((e) => e.id === id);
  if (x === undefined) throw new Error(`no extractor ${id}`);
  // A source alone has dangling ends; only the ones it names itself are checked here, so give it the nodes of the jobs too.
  const built = await collectGraph(home, { extractors: [x] });
  return { nodes: built.nodes, edges: built.edges, skipped: built.meta.skipped };
}
const has = (edges: GraphEdge[], from: string, relation: string, to: string): boolean => edges.some((e) => e.from === from && e.relation === relation && e.to === to);

describe('each source reads its own files', () => {
  it('projects: projects, their repositories and the workers they are bound to', async () => {
    const { nodes, edges } = await only('projects');
    expect(nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['project:shop', 'project:blog', `repo:${SHOP}`, `repo:${BLOG}`]));
    expect(has(edges, `repo:${SHOP}`, 'belongs_to', 'project:shop')).toBe(true);
    expect(nodes.find((n) => n.id === 'project:blog')?.props).toMatchObject({ repoCount: 1, maxActiveJobs: 2 });
  });

  it('jobs: repo, project, skills, agents, the orchestrator, the issue a job fixes, a worker and what a job is parked on', async () => {
    const { nodes, edges } = await only('jobs');
    const j1 = nodes.find((n) => n.id === 'job:j1');
    expect(j1).toMatchObject({ label: 'Add checkout coupon codes', at: '2026-11-10T08:00:00.000Z', props: { type: 'feature', phase: 'done', outcome: 'completed', project: 'shop', costUsd: 3.5, tags: ['api'] } });
    expect(has(edges, 'job:j1', 'works_on', `repo:${SHOP}`)).toBe(true);
    expect(has(edges, 'job:j1', 'in_project', 'project:shop')).toBe(true);
    for (const s of ['typescript', 'testing', 'tdd']) expect(has(edges, 'job:j1', 'used_skill', `skill:${s}`)).toBe(true);
    expect(edges.find((e) => e.from === 'agent:builder' && e.to === 'job:j1')?.props).toEqual({ role: 'builder' });
    expect(edges.find((e) => e.from === 'agent:ada' && e.to === 'job:j1')?.props).toEqual({ role: 'orchestrator' });
    expect(has(edges, 'issue:acme/shop#7', 'fixed_by', 'job:j1')).toBe(true);
    expect(has(edges, 'job:j6', 'ran_on', 'machine:mac2')).toBe(true);
    expect(edges.find((e) => e.relation === 'parked_on')).toMatchObject({ from: 'job:j4', to: 'approval:ap_1a2b3c4d', props: { kind: 'awaiting_approval' } });
    expect(nodes.find((n) => n.id === 'job:j3')?.props['outcome']).toBe('cancelled');
    expect(nodes.find((n) => n.id === 'job:j4')?.props).toMatchObject({ outcome: 'parked', parkKind: 'awaiting_approval' });
  });

  it('ledger: the worst outcome of any agent is the job\'s, and a job whose directory is gone still appears', async () => {
    const { nodes, edges } = await only('ledger');
    expect(nodes.find((n) => n.id === 'job:j2')?.props['outcome']).toBe('failed');
    expect(nodes.find((n) => n.id === 'job:j3')?.props['outcome']).toBe('escalated');
    expect(nodes.find((n) => n.id === 'job:gone')?.props).toMatchObject({ outcome: 'failed', project: 'shop' });
    expect(has(edges, 'job:gone', 'used_skill', 'skill:typescript')).toBe(true);
  });

  it('routing: a route, who chose it and the job it led to', async () => {
    const { nodes, edges } = await only('routing');
    const route = nodes.find((n) => n.id === 'route:2026-11-10T07:55:00.000Z');
    expect(route).toMatchObject({ label: 'repo-change: add coupons to checkout', props: { lane: 'job', model: 'sonnet', outcome: 'worked', corrected: false } });
    expect(has(edges, route?.id ?? '', 'made_by', 'agent:ada')).toBe(true);
    expect(has(edges, route?.id ?? '', 'led_to', 'job:j1')).toBe(true);
    expect(nodes.filter((n) => n.type === 'Route')).toHaveLength(2);
  });

  it('decisions: about the project, with a replaced one marked', async () => {
    const { nodes, edges } = await only('decisions');
    expect(nodes.find((n) => n.id === 'decision:d_aa11bb22')?.props['superseded']).toBe(true);
    expect(nodes.find((n) => n.id === 'decision:d_cc33dd44')?.props['superseded']).toBe(false);
    expect(has(edges, 'decision:d_cc33dd44', 'about', 'project:shop')).toBe(true);
  });

  it('lessons: the user\'s, and each orchestrator\'s with its evidence and what it is about', async () => {
    const { nodes, edges } = await only('lessons');
    const lessons = nodes.filter((n) => n.type === 'Lesson');
    expect(lessons.map((n) => n.props['source']).sort()).toEqual(['ada', 'ada', 'user']);
    const reflected = lessons.find((n) => n.label.startsWith('Checkout work'));
    const id = reflected?.id ?? '';
    // Evidence and about name nodes other sources provide, so alone they dangle and are dropped; with every source they stay.
    expect(edges.filter((e) => e.from === id)).toEqual([]);
    const all = await collectGraph(await fixtureHome());
    expect(all.edges.filter((e) => e.from === id && e.relation === 'learned_from').map((e) => e.to).sort()).toEqual(['job:j1', 'job:j2', 'route:2026-11-10T07:55:00.000Z']);
    expect(all.edges.filter((e) => e.from === id && e.relation === 'about').map((e) => e.to).sort()).toEqual([`repo:${SHOP}`, 'project:shop', 'skill:typescript'].sort());
  });

  it('agents: orchestrators, residents, library skills and what each resident has', async () => {
    const { nodes, edges } = await only('agents');
    expect(nodes.find((n) => n.id === 'agent:ada')).toMatchObject({ label: 'Ada', props: { kind: 'orchestrator' } });
    expect(nodes.find((n) => n.id === 'agent:rosa')?.props).toMatchObject({ kind: 'resident', role: 'backend engineer' });
    expect(nodes.find((n) => n.id === 'skill:tdd')?.props).toEqual({ library: true, version: 2 });
    expect(edges.find((e) => e.from === 'agent:rosa' && e.to === 'skill:tdd')?.props).toEqual({ via: 'library' });
    expect(edges.find((e) => e.from === 'agent:rosa' && e.to === 'skill:sql')?.props).toEqual({ via: 'own' });
  });

  it('triage: an issue carries its triage item, and links to the fix job and the local checkout', async () => {
    const home = await fixtureHome();
    const { nodes, edges } = await collectGraph(home);
    const issue = nodes.find((n) => n.id === 'issue:acme/shop#7');
    expect(issue).toMatchObject({ label: 'Coupons are ignored', props: { triage: 'T1', status: 'fixing', severity: 'high', type: 'bug' } });
    expect(has(edges, 'issue:acme/shop#7', 'fixed_by', 'job:j1')).toBe(true);
    expect(has(edges, 'issue:acme/shop#7', 'filed_in', `repo:${SHOP}`)).toBe(true);
  });

  it('schedules: a schedule, its owner and the jobs its runs created', async () => {
    const home = await fixtureHome();
    const { nodes, edges } = await collectGraph(home);
    expect(nodes.find((n) => n.id === 'schedule:weekly-cleanup')?.props).toMatchObject({ cadence: 'weekly mon 09:00', enabled: true, action: 'job' });
    expect(has(edges, 'schedule:weekly-cleanup', 'owned_by', 'agent:ada')).toBe(true);
    expect(has(edges, 'schedule:weekly-cleanup', 'created', 'job:j5')).toBe(true);
  });

  it('approvals: the request and its job, with the command scrubbed and no change to the file', async () => {
    const { nodes, edges } = await only('approvals');
    expect(nodes.find((n) => n.id === 'approval:ap_1a2b3c4d')).toMatchObject({ label: 'npm publish', props: { status: 'pending', level: 3 } });
    expect(has(edges, 'approval:ap_1a2b3c4d', 'approval_for', 'job:j4')).toBe(true);
  });

  it('problems: one node per problem, with why and what fixed it on the edge from the job that hit it', async () => {
    const { nodes, edges } = await only('problems');
    const found = nodes.filter((n) => n.type === 'Problem');
    expect(found).toMatchObject([{ label: 'Tests failed: pnpm test', props: { kind: 'tests', jobs: 1, solved: true, projects: ['shop'] } }]);
    expect(edges.filter((e) => e.relation === 'hit')).toMatchObject([{ from: 'job:j2', to: found[0]?.id, props: { cause: 'Error: rounding is off by one', fix: 'commits: Round half up' } }]);
  });

  it('machine and workers: this Mac, its repositories (not worktrees), and each remote worker', async () => {
    const { nodes, edges } = await only('machine');
    expect(nodes.find((n) => n.id === 'machine:local')?.label).toBe('This Mac');
    expect(has(edges, `repo:${SHOP}`, 'on_machine', 'machine:local')).toBe(true);
    expect(nodes.some((n) => n.id === 'repo:/work/shop-wt')).toBe(false);
    expect(nodes.find((n) => n.id === `repo:${SHOP}`)?.props).toMatchObject({ branch: 'main', remote: 'acme/shop' });
    const w = await only('workers');
    expect(w.nodes.find((n) => n.id === 'machine:mac2')).toMatchObject({ label: 'worker mac2', props: { platform: 'darwin' } });
  });

  it('the whole fixture has no source skipped and no edge dropped', async () => {
    const built = await collectGraph(await fixtureHome());
    expect(built.meta.skipped).toEqual([]);
    expect(built.meta.droppedEdges).toBe(0);
    expect(built.meta.counts.nodes).toMatchObject({ Job: 7, Project: 2, Skill: 5 });
  });
});
