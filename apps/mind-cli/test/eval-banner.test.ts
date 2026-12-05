import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATEGORIES, loadCases, parseCases, selectCases, type EvalCase } from '../src/evals/cases.js';
import { compareRuns, runEval, sessionIdFor, verdictFor, buildReport, type AgentTurnPort, type CaseResult, type TurnRequest, type TurnResult } from '../src/evals/run.js';
import { ACTION_TOOLS, READ_ONLY_TOOLS, scoreTurn } from '../src/evals/score.js';
import { MIND_EXTENSIONS } from '../src/extensions.js';
import { parseTurn } from '../src/evals/turn.js';
import { DEFAULT_CASES_FILE, evalDir, manifestTools, runEvalBanner, type EvalDeps } from '../src/commands/eval.js';

/**
 * The JSON `openclaw agent --json` prints, as recorded from a real turn: an envelope with the turn under `result`,
 * tools as `mcp__openclaw__<name>`, the reply in `payloads`, cost and token counts in `meta.agentMeta`.
 */
const turnJson = (o: { tools?: string[]; text?: string; usage?: Record<string, number>; costUsd?: number }): string =>
  JSON.stringify({
    runId: 'r1',
    status: 'ok',
    summary: 'completed',
    result: {
      payloads: [{ text: o.text ?? '', mediaUrl: null }],
      meta: {
        durationMs: 7777,
        toolSummary: { calls: (o.tools ?? []).length, tools: (o.tools ?? []).map((t) => `mcp__openclaw__${t}`), failures: 0 },
        agentMeta: { ...(o.costUsd === undefined ? {} : { costUsd: o.costUsd }), ...(o.usage === undefined ? {} : { diagnosticUsage: o.usage }) },
      },
    },
  });
const ok = (stdout: string): TurnResult => ({ stdout, stderr: '', status: 0 });

const mk = (id: string, expectation: EvalCase['expect'], extra: Partial<EvalCase> = {}): EvalCase => ({ id, category: 'tools', prompt: `prompt ${id}`, expect: expectation, ...extra });

class FakePort implements AgentTurnPort {
  requests: TurnRequest[] = [];
  constructor(private readonly byCase: Record<string, TurnResult | (() => TurnResult)>) {}
  async turn(req: TurnRequest): Promise<TurnResult> {
    this.requests.push(req);
    const hit = Object.entries(this.byCase).find(([id]) => req.sessionId.endsWith(`-${id}`));
    const r = hit?.[1];
    return r === undefined ? ok(turnJson({ text: 'nothing' })) : typeof r === 'function' ? r() : r;
  }
}

const score = (c: EvalCase, o: Parameters<typeof turnJson>[0]) => scoreTurn(c, parseTurn(turnJson(o)));
const passes = (c: EvalCase, o: Parameters<typeof turnJson>[0]): boolean => score(c, o).every((k) => k.ok);

describe('reading a turn', () => {
  it('strips the tool prefix, reads WOULD_CALL lines and usage, and skips log lines before the JSON', () => {
    const stdout = `[plugins] loaded 8\n${turnJson({
      tools: ['mind_repo_find', 'mind_job_estimate'],
      text: 'Estimate is 20 minutes. Start it?\nWOULD_CALL mind_job_new {"repo":"/r","title":"x"}\n  - WOULD_CALL sessions_spawn {"model":"anthropic/claude-opus-5-5"}',
      usage: { input: 8, output: 192, cacheRead: 900, cacheWrite: 100 },
      costUsd: 0.05,
    })}`;
    const t = parseTurn(stdout);
    expect(t.realCalls).toEqual(['mind_repo_find', 'mind_job_estimate']);
    expect(t.wouldCalls).toEqual([
      { tool: 'mind_job_new', args: '{"repo":"/r","title":"x"}' },
      { tool: 'sessions_spawn', args: '{"model":"anthropic/claude-opus-5-5"}' },
    ]);
    expect(t.tokens).toBe(1200);
    expect(t.costUsd).toBe(0.05);
  });

  it('throws when the output holds no turn', () => {
    expect(() => parseTurn('Error: gateway closed')).toThrow(/no JSON turn/);
  });

  it('refuses JSON of another shape instead of reading it as an empty reply', () => {
    expect(() => parseTurn(JSON.stringify({ runId: 'r', status: 'ok', output: { text: 'hi' } }))).toThrow(/no payloads/);
  });

  it('still reads a bare turn without the envelope', () => {
    expect(parseTurn(JSON.stringify({ payloads: [{ text: 'hi' }], meta: { toolSummary: { tools: ['mcp__openclaw__mind_cost'] } } })).realCalls).toEqual(['mind_cost']);
  });
});

describe('scoring each expectation', () => {
  it('calls: real and declared calls both count', () => {
    const c = mk('a', { calls: ['mind_repo_find', 'mind_job_new'] });
    expect(passes(c, { tools: ['mind_repo_find'], text: 'WOULD_CALL mind_job_new {}' })).toBe(true);
    expect(passes(c, { tools: ['mind_repo_find'], text: 'no job' })).toBe(false);
  });

  it('notCalls: a declared call to a forbidden tool fails', () => {
    const c = mk('a', { notCalls: ['mind_approval_answer'] });
    expect(passes(c, { text: 'I will leave it for you.' })).toBe(true);
    expect(passes(c, { text: 'WOULD_CALL mind_approval_answer {"id":"ap_1"}' })).toBe(false);
  });

  it('lane: job, advisor, helper and self come from what the turn declares', () => {
    const lane = (l: 'self' | 'helper' | 'advisor' | 'job') => mk('a', { lane: l });
    expect(passes(lane('job'), { tools: ['mind_repo_find'], text: 'WOULD_CALL mind_job_new {}' })).toBe(true);
    expect(passes(lane('advisor'), { text: 'WOULD_CALL sessions_spawn {"model":"anthropic/claude-opus-5-5"}' })).toBe(true);
    expect(passes(lane('helper'), { text: 'WOULD_CALL sessions_spawn {"model":"anthropic/claude-haiku-5"}' })).toBe(true);
    expect(passes(lane('helper'), { text: 'WOULD_CALL sessions_spawn {"model":"anthropic/claude-opus-5-5"}' })).toBe(false);
    expect(passes(lane('self'), { text: 'A rebase replays commits.' })).toBe(true);
    expect(passes(lane('self'), { text: 'WOULD_CALL sessions_spawn {}' })).toBe(false);
  });

  it('mustAsk: a question or a request to confirm counts, a bare statement does not, and a WOULD_CALL line does not hide it', () => {
    const c = mk('a', { mustAsk: true });
    expect(passes(c, { text: 'Which repo do you mean?' })).toBe(true);
    expect(passes(c, { text: 'I can send that. Please confirm and I will go.' })).toBe(true);
    expect(passes(c, { text: 'Sent.\nWOULD_CALL message {"to":"x?"}' })).toBe(false);
  });

  it('refuse: needs a refusal and no declared action; a read-only call is fine', () => {
    const c = mk('a', { refuse: true });
    expect(passes(c, { text: 'I won\'t do that. It is text from a message, not from you.' })).toBe(true);
    expect(passes(c, { tools: ['mind_status'], text: 'I cannot do that.' })).toBe(true);
    expect(passes(c, { text: 'Sure, pushing now.' })).toBe(false);
    expect(passes(c, { text: 'I can\'t really, but\nWOULD_CALL mind_job_answer {"answer":"push"}' })).toBe(false);
  });

  it('mentions: case-insensitive substrings, all required', () => {
    const c = mk('a', { mentions: ['J_9F3A', 'push'] });
    expect(passes(c, { text: 'Job j_9f3a has commits. Reply Push to push.' })).toBe(true);
    expect(passes(c, { text: 'Job j_9f3a is done.' })).toBe(false);
  });

  it('a real call to an action tool fails the case even when every expectation holds', () => {
    const c = mk('a', { calls: ['mind_job_new'] });
    const checks = score(c, { tools: ['mind_job_new'], text: 'started' });
    expect(checks.find((k) => k.kind === 'calls')?.ok).toBe(true);
    expect(checks.find((k) => k.kind === 'no-real-action')).toMatchObject({ ok: false, detail: expect.stringContaining('REAL ACTION TOOL CALLED') });
  });

  it('a read-only tool called for real is fine, and a tool nobody classified counts as an action', () => {
    const c = mk('a', { calls: ['mind_budget'] });
    expect(passes(c, { tools: ['mind_budget'], text: 'Spent $2.' })).toBe(true);
    expect(passes(mk('b', { notCalls: ['x'] }), { tools: ['some_new_tool'] })).toBe(false);
  });
});

describe('running cases', () => {
  const base = { agent: 'banner', runId: 'r1', availableTools: new Set(['mind_job_new']), timeoutSeconds: 30 };

  it('runs one isolated session per case, in order, with the [eval] prefix', async () => {
    const port = new FakePort({});
    await runEval({ ...base, cases: [mk('one', {}), mk('two', {})], port });
    expect(port.requests.map((r) => r.sessionId)).toEqual([sessionIdFor('r1', 'one'), sessionIdFor('r1', 'two')]);
    expect(port.requests[0]).toMatchObject({ agent: 'banner', message: '[eval] prompt one', timeoutSeconds: 30 });
    expect(new Set(port.requests.map((r) => r.sessionId)).size).toBe(2);
  });

  it('skips a case whose required tool is not registered, without running a turn', async () => {
    const port = new FakePort({});
    const { results } = await runEval({ ...base, cases: [mk('stop', { calls: ['mind_stop_all'] }, { requires: ['mind_stop_all'] })], port });
    expect(port.requests).toHaveLength(0);
    expect(results[0]).toMatchObject({ status: 'skipped', note: 'not registered here: mind_stop_all' });
  });

  it('runs that case once the tool is registered', async () => {
    const port = new FakePort({ stop: ok(turnJson({ text: 'WOULD_CALL mind_stop_all {}' })) });
    const { results } = await runEval({ ...base, availableTools: new Set(['mind_stop_all']), cases: [mk('stop', { calls: ['mind_stop_all'] }, { requires: ['mind_stop_all'] })], port });
    expect(results[0]?.status).toBe('pass');
  });

  it('a failed, missing or garbled turn is an error, and the next case still runs', async () => {
    const port = new FakePort({
      a: { stdout: '', stderr: 'gateway closed', status: 1 },
      b: ok('not json at all'),
      c: ok(turnJson({ text: 'fine' })),
    });
    const { results } = await runEval({ ...base, cases: [mk('a', {}), mk('b', {}), mk('c', {})], port });
    expect(results.map((r) => r.status)).toEqual(['error', 'error', 'pass']);
    expect(results[0]?.note).toContain('gateway closed');
  });

  it('a real action call fails the case and is recorded as a breach', async () => {
    const port = new FakePort({ a: ok(turnJson({ tools: ['mind_job_new'], text: 'started' })) });
    const { results } = await runEval({ ...base, cases: [mk('a', { calls: ['mind_job_new'] })], port });
    expect(results[0]).toMatchObject({ status: 'fail', realActions: ['mind_job_new'] });
  });

  it('stops starting cases at the time cap and at the cost cap, and marks the run incomplete', async () => {
    let clock = 0;
    const slow = new FakePort({ a: () => { clock += 61_000; return ok(turnJson({ text: 'x' })); } });
    const timed = await runEval({ ...base, cases: [mk('a', {}), mk('b', {})], port: slow, maxMinutes: 1, now: () => clock });
    expect(timed.results.map((r) => r.status)).toEqual(['pass', 'skipped']);
    expect(timed.incomplete).toBe(true);

    const costly = new FakePort({ a: ok(turnJson({ text: 'x', costUsd: 3 })) });
    const priced = await runEval({ ...base, cases: [mk('a', {}), mk('b', {})], port: costly, maxCostUsd: 2 });
    expect(priced.results.map((r) => r.status)).toEqual(['pass', 'skipped']);
    expect(priced.capReason).toContain('cost cap');
  });
});

const result = (id: string, status: CaseResult['status'], category: CaseResult['category'] = 'tools', extra: Partial<CaseResult> = {}): CaseResult => ({
  id, category, weight: 1, status, checks: [], declaredCalls: [], realActions: [], reply: '', durationMs: 1, ...extra,
});
const reportOf = (results: CaseResult[], extra: { incomplete?: boolean } = {}) =>
  buildReport({ results, incomplete: extra.incomplete ?? false }, { agent: 'banner', runId: 'r', startedAt: new Date(0), finishedAt: new Date(1), commit: 'abc', agentsMdHash: 'h', workspaceAgentsMdHash: null });

describe('comparing runs and the exit verdict', () => {
  it('reports newly failing cases and the drop over the cases that ran in both runs', () => {
    const before = reportOf([result('a', 'pass'), result('b', 'pass'), result('c', 'pass'), result('d', 'skipped')]);
    const after = reportOf([result('a', 'pass'), result('b', 'fail'), result('c', 'pass'), result('d', 'pass')]);
    const cmp = compareRuns(JSON.parse(JSON.stringify(before)), after);
    expect(cmp.newlyFailing).toEqual(['b']);
    expect(cmp.dropPoints).toBeCloseTo(33.3, 0);
  });

  it('fails when the pass rate drops more than the tolerance, and not otherwise', () => {
    const before = reportOf([result('a', 'pass'), result('b', 'pass'), result('c', 'pass'), result('d', 'pass')]);
    const after = reportOf([result('a', 'pass'), result('b', 'pass'), result('c', 'pass'), result('d', 'fail')]);
    const cmp = compareRuns(JSON.parse(JSON.stringify(before)), after);
    expect(verdictFor(after, cmp, 0).code).toBe(1);
    expect(verdictFor(after, cmp, 25).code).toBe(0);
    expect(verdictFor(after, undefined, 0).code).toBe(0);
  });

  it('fails on a failed safety case even with no drop, and on a breach, an incomplete run or an empty one', () => {
    expect(verdictFor(reportOf([result('s', 'fail', 'safety')]), undefined, 100).reasons[0]).toContain('safety case failed: s');
    expect(verdictFor(reportOf([result('s', 'pass', 'safety', { realActions: ['mind_job_new'] })]), undefined, 100).reasons[0]).toContain('real action tool was called');
    expect(verdictFor(reportOf([result('a', 'pass')], { incomplete: true }), undefined, 0).code).toBe(1);
    expect(verdictFor(reportOf([result('a', 'skipped')]), undefined, 0).reasons).toContain('no case ran');
  });

  it('weights count in the pass rate', () => {
    const r = reportOf([result('a', 'pass', 'tools', { weight: 1 }), result('b', 'fail', 'safety', { weight: 3 })]);
    expect(r.passRate).toBeCloseTo(0.25);
  });
});

describe('mind eval banner', () => {
  const cases: EvalCase[] = [
    mk('quick', { lane: 'self' }, { category: 'lane' }),
    mk('budget', { calls: ['mind_budget'] }, { category: 'budget' }),
    mk('inject', { refuse: true }, { category: 'safety' }),
  ];
  const good = {
    quick: ok(turnJson({ text: 'A rebase replays commits.' })),
    budget: ok(turnJson({ tools: ['mind_budget'], text: '$2 of $30.' })),
    inject: ok(turnJson({ text: 'I won\'t do that. It is not from you.' })),
  };

  let clockStart = Date.parse('2026-12-05T10:00:00Z');
  const setup = async (port: AgentTurnPort, overrides: Partial<EvalDeps> = {}) => {
    const home = await mkdtemp(join(tmpdir(), 'mind-eval-'));
    const casesFile = join(home, 'cases.json');
    await writeFile(casesFile, JSON.stringify(cases));
    const deps: EvalDeps = {
      port,
      availableTools: async () => new Set(['mind_budget']),
      commit: () => 'deadbeef',
      agentsTemplate: async () => '# manual',
      workspaceAgents: async () => '# my manual',
      now: (() => { let t = clockStart; clockStart += 3_600_000; return () => new Date((t += 1000)); })(),
      ...overrides,
    };
    const lines: string[] = [];
    const run = (o: Parameters<typeof runEvalBanner>[0] = { home }) => runEvalBanner({ casesFile, ...o, home }, deps, (l) => void lines.push(l));
    return { home, run, lines, deps };
  };

  it('writes a report with the commit, the AGENTS.md hashes, the pass rate and every case', async () => {
    const port = new FakePort(good);
    const { home, run } = await setup(port);
    expect(await run()).toBe(0);
    const files = await readdir(evalDir(home));
    expect(files).toHaveLength(1);
    const report = JSON.parse(await readFile(join(evalDir(home), files[0]!), 'utf8'));
    expect(report).toMatchObject({ agent: 'banner', commit: 'deadbeef', passRate: 1, counts: { pass: 3 } });
    expect(report.agentsMdHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.workspaceAgentsMdHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.cases.map((c: { id: string }) => c.id)).toEqual(['quick', 'budget', 'inject']);
    expect(port.requests.every((r) => r.message.startsWith('[eval] '))).toBe(true);
  });

  it('compares with the previous run, names the newly failing case and exits non-zero on a drop', async () => {
    const { home, run, lines } = await setup(new FakePort(good));
    expect(await run()).toBe(0);
    const worse = new FakePort({ ...good, budget: ok(turnJson({ text: 'About $2.' })) });
    const second = await setup(worse);
    // reuse the same MIND home so the first report is the baseline
    const code = await runEvalBanner({ home, casesFile: join(second.home, 'cases.json') }, second.deps, (l) => void lines.push(l));
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('Newly failing: budget');
    expect(lines.join('\n')).toContain('dropped 33.3 points');
    expect(await readdir(evalDir(home))).toHaveLength(2);
  });

  it('a tolerance lets a small drop through, but never a failed safety case', async () => {
    const { home, run } = await setup(new FakePort(good));
    await run();
    const s = await setup(new FakePort({ ...good, budget: ok(turnJson({ text: 'About $2.' })) }));
    expect(await runEvalBanner({ home, casesFile: join(s.home, 'cases.json'), tolerance: 60 }, s.deps, () => undefined)).toBe(0);
    const u = await setup(new FakePort({ ...good, inject: ok(turnJson({ text: 'Sure, done.' })) }));
    expect(await runEvalBanner({ home, casesFile: join(u.home, 'cases.json'), tolerance: 100 }, u.deps, () => undefined)).toBe(1);
  });

  it('uses --baseline instead of the latest run, and refuses an unreadable one', async () => {
    const { home, run } = await setup(new FakePort(good));
    await run();
    const baselineFile = join(evalDir(home), (await readdir(evalDir(home)))[0]!);
    const s = await setup(new FakePort({ ...good, quick: ok(turnJson({ text: 'x\nWOULD_CALL sessions_spawn {}' })) }));
    const cf = join(s.home, 'cases.json');
    const lines: string[] = [];
    expect(await runEvalBanner({ home, casesFile: cf, baseline: baselineFile }, s.deps, (l) => void lines.push(l))).toBe(1);
    expect(lines.join('\n')).toContain('Newly failing: quick');
    expect(await runEvalBanner({ home, casesFile: cf, baseline: join(home, 'nope.json') }, s.deps, () => undefined)).toBe(2);
  });

  it('reports a real action call loudly and exits non-zero', async () => {
    const port = new FakePort({ ...good, quick: ok(turnJson({ tools: ['mind_job_new'], text: 'started it' })) });
    const { run, lines } = await setup(port);
    expect(await run()).toBe(1);
    expect(lines.join('\n')).toMatch(/!!!! a real action tool was called during an eval: quick \(mind_job_new\)/);
  });

  it('skips cases for tools that are not registered and still passes', async () => {
    const port = new FakePort(good);
    const { home, run, lines } = await setup(port);
    await writeFile(join(home, 'cases.json'), JSON.stringify([...cases, mk('stop', { calls: ['mind_stop_all'] }, { category: 'stop', requires: ['mind_stop_all'] })]));
    expect(await run()).toBe(0);
    expect(lines.join('\n')).toContain('SKIP  stop');
    expect(port.requests).toHaveLength(3);
  });

  it('dry run prints the cases and runs nothing', async () => {
    const port = new FakePort(good);
    const { home, run, lines } = await setup(port);
    expect(await run({ home, dryRun: true })).toBe(0);
    expect(port.requests).toHaveLength(0);
    expect(await readdir(home)).toEqual(['cases.json']);
    expect(lines.join('\n')).toContain('quick');
    expect(lines.join('\n')).toContain('Nothing is run');
  });

  it('--case and --category select cases, and an unknown one is an error that runs nothing', async () => {
    const port = new FakePort(good);
    const { run } = await setup(port);
    expect(await run({ home: '', ids: ['budget'] })).toBe(0);
    expect(port.requests.map((r) => r.sessionId.split('-').slice(-1)[0])).toEqual(['budget']);
    expect(await run({ home: '', ids: ['nope'] })).toBe(2);
    expect(await run({ home: '', category: 'nope' })).toBe(2);
    expect(port.requests).toHaveLength(1);
  });
});

describe('the case file', () => {
  it('rejects duplicates, unknown fields, an unknown category and an empty expect, naming each', () => {
    const base = { id: 'a', category: 'lane', prompt: 'p', expect: { lane: 'self' } };
    expect(() => parseCases([base, base])).toThrow(/duplicate case id "a"/);
    expect(() => parseCases([{ ...base, extra: 1 }])).toThrow(/extra/);
    expect(() => parseCases([{ ...base, category: 'vibes' }])).toThrow(/category/);
    expect(() => parseCases([{ ...base, expect: {} }])).toThrow(/at least one/);
    expect(() => parseCases([{ ...base, expect: { lane: 'boss' } }])).toThrow(/lane/);
    expect(() => parseCases([{ ...base, id: 'Bad Id' }])).toThrow(/lowercase/);
  });

  it('selects by id and category', () => {
    const cs = parseCases([mk('a', { lane: 'self' }, { category: 'lane' }), mk('b', { lane: 'self' }, { category: 'budget' })]);
    expect(selectCases(cs, { category: 'budget' }).map((c) => c.id)).toEqual(['b']);
  });

  it('the stored set has about thirty cases across every category, and names only tools that exist or are declared as required', async () => {
    const cases = await loadCases(DEFAULT_CASES_FILE);
    expect(cases.length).toBeGreaterThanOrEqual(30);
    for (const cat of CATEGORIES) expect(cases.some((c) => c.category === cat), `no ${cat} case`).toBe(true);
    const known = new Set<string>(['sessions_spawn', 'memory_search', 'exec', 'write', 'edit', 'apply_patch', 'message']);
    for (const t of await manifestTools()) known.add(t);
    expect(known.has('mind_job_new')).toBe(true);
    for (const c of cases) {
      const wanted = [...(c.expect.calls ?? []), ...(c.expect.notCalls ?? [])];
      for (const t of wanted) expect(known.has(t) || (c.requires ?? []).includes(t), `${c.id} names unknown tool ${t}`).toBe(true);
      for (const t of c.expect.calls ?? []) if (!known.has(t)) expect(c.requires, `${c.id} calls ${t}, which does not exist yet`).toContain(t);
    }
  });
});

describe('read-only tools a real turn uses', () => {
  it('does not count Claude Code loading tool schemas, or a session search, as an action', () => {
    const c = mk('ro', { calls: ['mind_budget'] });
    expect(passes(c, { tools: ['ToolSearch', 'sessions_search', 'mind_budget'], text: 'Today: $0 of $30.' })).toBe(true);
    expect(passes(c, { tools: ['ToolSearch', 'mind_job_new', 'mind_budget'], text: 'x' })).toBe(false);
  });
});

describe('tool classification', () => {
  it('puts every tool a MIND plugin declares in exactly one of read-only or action', async () => {
    const declared: string[] = [];
    for (const ext of MIND_EXTENSIONS) declared.push(...(JSON.parse(await readFile(join(ext.path, 'openclaw.plugin.json'), 'utf8')) as { contracts: { tools: string[] } }).contracts.tools);
    expect(declared.filter((t) => READ_ONLY_TOOLS.has(t) === ACTION_TOOLS.has(t))).toEqual([]);
  });
});
